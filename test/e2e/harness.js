'use strict'

/**
 * End-to-end harness: real Tropy instances (Flatpak or TROPY_BIN, under Xvfb), each with
 * its own data folder and project, sharing a real folder.
 *
 * Nothing here touches the owner's own Tropy profile: every instance gets
 * `--data`, `--logs` and `--cache` inside one run folder under `.e2e/`. The folder is
 * inside the repo because the Flatpak sandbox cannot see /tmp.
 *
 * Tests see a running Tropy through its HTTP API, the driver plugin (its
 * state) and the observer (its timeline). The API's legacy
 * `/project/<collection>` URLs work on 1.17 and are redirected (308, method
 * kept) on 1.18, but some take other fields there: see Api.
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { createServer } = require('node:net')
const { DatabaseSync } = require('node:sqlite')

const { Folder } = require('../../src/folder-room/folder')
const { nameOf } = require('../../src/folder-room/plan')
const { tagOf } = require('../../src/folder-room/member-file')
const { Signer, RoomKey } = require('../../src/folder-room/keys')

const ROOT = path.resolve(__dirname, '..', '..')
const SCHEMA = fs.readFileSync(path.join(__dirname, 'project.sql'), 'utf8')

// The Troparcel each Tropy gets; build() writes it.
let bundle = process.env.TROPARCEL_BUNDLE || path.join(ROOT, 'index.js')

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// A signal (a time limit, Ctrl+C) ends Node without its 'exit' event, and then every Tropy would stay open.
// A program with a handler of its own, such as film.js, ends in its own way.
for (let [signal, number] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) {
  process.on(signal, () => { if (process.listenerCount(signal) === 1) process.exit(128 + number) })
}

/** A server listening on `where`, or null when something else has it. */
function listen(where) {
  return new Promise(resolve => {
    let srv = createServer()
    srv.unref()
    srv.on('error', () => resolve(null))
    srv.listen(where, () => resolve(srv))
  })
}

/**
 * A port no other test process will pick. Tropy listens on it only seconds
 * later, so until this process ends an abstract socket named after the port
 * claims it. Below 32768, no outgoing connection is given it meanwhile.
 */
async function freePort() {
  for (;;) {
    let port = crypto.randomInt(20000, 32768)
    let claim = await listen(`\0troparcel-e2e-port-${port}`)
    if (!claim) continue
    let srv = await listen(port)
    if (srv) {
      await new Promise(r => srv.close(r))
      return port
    }
    claim.close()
  }
}

async function until(what, fn, { timeout = 30000, every = 250 } = {}) {
  let deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await fn()
      if (last) return last
    } catch (err) {
      last = err
    }
    await sleep(every)
  }
  throw new Error(`timed out waiting for ${what} (last: ${
    last instanceof Error ? last.message : JSON.stringify(last)})`)
}

/** Create an empty managed project exactly as Tropy 1.17 does. */
function createProject(dir, name) {
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  let db = new DatabaseSync(path.join(dir, 'project.tpy'))
  db.enableDefensive(false) // the schema dump writes sqlite_master
  db.exec(SCHEMA)
  db.exec('PRAGMA journal_mode=WAL')
  db.prepare('INSERT INTO project (project_id, name, base, store) VALUES (?, ?, ?, ?)')
    .run(crypto.randomUUID(), name, 'project', 'assets')
  db.close()
  return dir
}

/** Kill every process whose command line contains `marker`, or only those that `is` accepts, by their arguments. */
function killMatching(marker, signal = 'SIGTERM', is = () => true) {
  let killed = 0
  for (let pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue
    let cmd
    try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8') } catch { continue }
    if (cmd.includes(marker) && is(cmd.split('\0'))) {
      try { process.kill(Number(pid), signal); killed++ } catch { /* gone */ }
    }
  }
  return killed
}

/**
 * Kill a process group and the children its members started in groups of their
 * own. Flatpak's portal starts one of Tropy's helpers so, without the marker
 * in its arguments; once the portal is gone, nothing leads to it, and it stays.
 */
function killGroup(group, signal) {
  let all = []
  for (let pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    try {
      let stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      let [, parent, its] = stat.slice(stat.lastIndexOf(')') + 2).split(' ').map(Number) // a name can contain spaces
      all.push({ pid: Number(pid), parent, group: its })
    } catch { /* gone */ }
  }
  let members = new Set(all.filter(p => p.group === group).map(p => p.pid))
  let children = all.filter(p => p.group !== group && members.has(p.parent))
  for (let pid of [-group, ...children.map(p => p.pid)]) {
    try { process.kill(pid, signal) } catch { /* gone */ }
  }
}

/** Tropy's own HTTP API: that of 1.17, or the one 1.18 replaced it with. */
class Api {
  constructor(port) {
    this.isNew = false // known when the project is open
    this.base = `http://localhost:${port}`
  }

  async get(url) {
    let res = await fetch(this.base + url)
    if (!res.ok) throw new Error(`GET ${url} → ${res.status}`)
    return res.json()
  }

  async post(url, body, form = false, method = 'POST') {
    let res = await fetch(this.base + url, {
      method,
      headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body)
    })
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`)
    let text = await res.text()
    return text ? JSON.parse(text) : null
  }

  /** The open project. Tropy 1.17 names it in its status; 1.18 has a list. */
  async openProject() {
    let { project, apiVersion } = await this.get('/')
    this.isNew = !!apiVersion
    return this.isNew ? (await this.get('/projects?open=true'))[0] : project
  }
  items() { return this.get('/project/items') }
  item(id) { return this.get(`/project/items/${id}`) }
  photo(id) { return this.get(`/project/photos/${id}`) }
  tags(item) { return this.get(`/project/items/${item}/tags`) }
  data(id) { return this.get(`/project/data/${id}`) }
  transcriptions(item) { return this.get(`/project/items/${item}/transcriptions`) }

  importFiles(files) {
    if (this.isNew) return this.post('/project/import', { files })
    let body = new URLSearchParams()
    for (let f of files) body.append('file', f)
    return fetch(this.base + '/project/import', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    }).then(r => r.json())
  }

  createTag(name, items) { return this.post('/project/tags', { name, [this.isNew ? 'items' : 'item']: items }) }
  saveData(id, data) { return this.post(`/project/data/${id}`, data, false, this.isNew ? 'PATCH' : 'POST') }
  createNote(photo, html) { return this.post('/project/notes', { photo, html }) }
  // Tropy 1.17's POST /project/transcriptions reads act.transcriptions from
  // actions/api, which has none, so it always answers 500. Use
  // tropy.driver.createTranscription.

  /** Notes on an item's photos, as plain text. */
  async notesOf(item) {
    let texts = []
    for (let pid of (await this.item(item)).photos) {
      for (let nid of ((await this.photo(pid)).notes || [])) {
        let res = await fetch(`${this.base}/project/notes/${nid}?format=text`, { headers: { accept: 'text/plain' } })
        if (res.ok) texts.push(await res.text())
      }
    }
    return texts
  }
}

class TropyInstance {
  constructor(run, name, options, extraEntries = []) {
    this.extraEntries = extraEntries
    this.run = run
    this.name = name
    this.dir = path.join(run.dir, name)
    this.dataDir = path.join(this.dir, 'data')
    this.logDir = path.join(this.dir, 'logs')
    this.project = path.join(this.dir, `${name}.tropy`)
    // What happened inside the project window, one JSON object per line
    // (test/e2e/observer); read it with `node test/e2e/timeline.js <file>`.
    this.timelineFile = path.join(this.dir, 'timeline.jsonl')
    this.options = options
    this.proc = null
  }

  /**
   * Plugin entries, in order: Troparcel (#0), the test driver (#1), the
   * test observer (#2, writes `timelineFile`), then any `extraEntries` given
   * to run.tropy() — e.g. a second Troparcel entry that publishes IIIF (#3).
   * File > Export names an entry by that number.
   */
  installPlugin() {
    let dest = path.join(this.dataDir, 'plugins', 'troparcel')
    fs.mkdirSync(dest, { recursive: true })
    for (let f of ['index.js', 'package.json', 'icon.svg']) {
      fs.copyFileSync(f === 'index.js' ? bundle : path.join(ROOT, f), path.join(dest, f))
    }
    for (let [from, name] of [['driver', 'troparcel-test-driver'], ['observer', 'troparcel-test-observer']]) {
      let dir = path.join(this.dataDir, 'plugins', name)
      fs.mkdirSync(dir, { recursive: true })
      for (let f of ['index.js', 'package.json']) {
        fs.copyFileSync(path.join(__dirname, from, f), path.join(dir, f))
      }
    }
    fs.writeFileSync(path.join(this.dataDir, 'plugins', 'config.json'), JSON.stringify([
      { plugin: 'troparcel', name: 'Troparcel', options: this.options },
      { plugin: 'troparcel-test-driver', name: 'Test driver', options: { port: this.driverPort } },
      { plugin: 'troparcel-test-observer', name: 'Test observer', options: { file: this.timelineFile } },
      ...this.extraEntries
    ], null, 2))
  }

  async start() {
    fs.mkdirSync(this.logDir, { recursive: true })
    if (!fs.existsSync(this.project)) createProject(this.project, `Project ${this.name}`)
    this.driverPort = await freePort()
    this.driver = new Driver(this.driverPort)
    this.installPlugin()
    this.port = await freePort()
    this.api = new Api(this.port)

    let out = fs.openSync(path.join(this.dir, 'stdout.log'), 'a')
    // Without Wayland, Tropy can only draw on the Xvfb display: nothing
    // (no window, no error dialog) reaches the owner's desktop. The Flatpak
    // launcher asks Electron for Wayland when XDG_SESSION_TYPE says so.
    let env = { ...process.env, XDG_SESSION_TYPE: 'x11' }
    delete env.WAYLAND_DISPLAY
    let app = [
      // No document portal: every session mounts its own at one shared path,
      // so one that starts or ends takes it from a Tropy that is starting
      // ("bwrap: Can't find source path /run/user/.../doc/by-app/..."). Tropy
      // needs it only for files outside its sandbox, and no test opens one.
      'flatpak', 'run', '--no-documents-portal', '--nosocket=wayland', '--socket=x11', '--env=TROPARCEL_NO_BROWSER=1',
      'org.tropy.Tropy'
    ]
    // TROPY_BIN: an unpacked Tropy, such as a beta. Outside Flatpak's sandbox,
    // a home of its own keeps it from the owner's files.
    if (process.env.TROPY_BIN) {
      app = [process.env.TROPY_BIN]
      env.TROPARCEL_NO_BROWSER = '1'
      env.HOME = path.join(this.dir, 'home')
      for (let name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) delete env[name]
      fs.mkdirSync(env.HOME, { recursive: true })
    }
    let tropy = [
      'dbus-run-session', '--', ...app,
      `--data=${this.dataDir}`, `--logs=${this.logDir}`,
      `--cache=${path.join(this.dir, 'cache')}`, // or Tropy fills, and cleans, the owner's
      `--port=${this.port}`, this.project
    ]
    // `display` set (e.g. ':91'): run on that X display, to record it.
    // Otherwise a private Xvfb, which nobody sees.
    if (this.display) env.DISPLAY = this.display
    this.proc = this.display
      ? spawn(tropy[0], tropy.slice(1), { detached: true, env, stdio: ['ignore', out, out] })
      : spawn('xvfb-run', ['-a', ...tropy], { detached: true, env, stdio: ['ignore', out, out] })
    let dataDir = this.dataDir
    process.on('exit', () => {
      if (this.proc) killGroup(this.proc.pid, 'SIGKILL')
      killMatching(`--data=${dataDir}`, 'SIGKILL')
    })

    await until(`${this.name} to open its project`, async () => {
      return await this.api.openProject()
    }, { timeout: 60000, every: 500 })

    // A fresh data folder seeds its ontology after the project opens; an
    // import before the project window has the templates fails inside Tropy.
    await until(`${this.name} to load its templates`, async () => {
      let templates = await this.driver.state('ontology.template')
      return ['generic', 'photo'].every(id => templates[`https://tropy.org/v1/templates/${id}`])
    }, { timeout: 60000 })
    await until(`${this.name} to load its project`, () => this.driver.isLoaded(), { timeout: 60000, every: 50 })
    return this
  }

  /**
   * Import photos one by one (Tropy answers when an import has finished),
   * then let Troparcel take them in. Tropy titles an item after its file; an
   * edit made before every member's Troparcel has read that title is a
   * conflict, by design. Nothing outside Tropy shows when it has, so: wait
   * well past `localDebounce`.
   */
  async importPhotos(files) {
    for (let file of files) {
      let before = (await this.api.items()).length
      await this.api.importFiles([file])
      await until(`${this.name} to import ${path.basename(file)}`, async () =>
        (await this.api.items()).length > before)
    }
    await sleep(1500)
  }

  async stop() {
    if (!this.proc) return
    let marker = `--data=${this.dataDir}`
    let isTropy = ([program, ...args]) => /^tropy/.test(path.basename(program)) && !args.some(a => a.startsWith('--type='))
    // Tropy alone first, and it stops its own helpers. When they go with it, it cannot shut down, and dumps core.
    killMatching(marker, 'SIGTERM', isTropy)
    await until(`${this.name} to quit`, () => killMatching(marker, 0, isTropy) === 0, { timeout: 2000, every: 50 }).catch(() => {})
    killGroup(this.proc.pid, 'SIGTERM')
    killMatching(marker, 'SIGTERM')
    await until(`${this.name} to close`, () => killMatching(marker, 0) === 0, { timeout: 2000, every: 100 }).catch(() => {})
    killMatching(marker, 'SIGKILL')
    this.proc = null
  }

  /** Warnings and errors from Tropy's log (level 40+), Troparcel's or not. */
  problems() {
    let out = []
    for (let f of fs.readdirSync(this.logDir)) {
      for (let line of fs.readFileSync(path.join(this.logDir, f), 'utf8').split('\n')) {
        try {
          let j = JSON.parse(line)
          if (j.level >= 40 && !/^SLOW|^slow db query|^slow search|gio set|custom-icon/.test(`${j.msg || ''}${j.stack || ''}`)) {
            out.push(`${j.level} ${j.msg || ''} ${String(j.stack || (j.err && j.err.stack) || '').split('\n')[0]}`)
          }
        } catch { /* not JSON */ }
      }
    }
    return out
  }

  /** Troparcel's lines from Tropy's log. */
  log() {
    let out = ''
    for (let f of fs.readdirSync(this.logDir)) {
      out += fs.readFileSync(path.join(this.logDir, f), 'utf8')
    }
    return out.split('\n').filter(l => /troparcel/i.test(l)).join('\n')
  }
}

/** The test driver plugin in one Tropy (test/e2e/driver): its state, its commands. */
class Driver {
  constructor(port) {
    this.base = `http://127.0.0.1:${port}`
  }

  async state(p = '') {
    let res = await fetch(`${this.base}/state?path=${encodeURIComponent(p)}`)
    if (!res.ok) throw new Error(`driver: ${res.status} ${await res.text()}`)
    return res.json()
  }

  async isLoaded() { return (await fetch(`${this.base}/loaded`)).json() }

  async post(route, body) {
    let res = await fetch(this.base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    if (!res.ok) throw new Error(`driver ${route}: ${res.status} ${await res.text()}`)
    return res.json()
  }

  dispatch(action) { return this.post('/dispatch', { action }) }

  /** A transcription, made as Tropy's own panel makes one (see Api above). */
  createTranscription(photo, text) {
    return this.dispatch({ type: 'transcriptions/create', payload: { photo, text }, meta: { cmd: 'project' } })
  }

  /** File > Export with plugin entry #plugin (see installPlugin). */
  exportItems(items, plugin) { return this.post('/export', { items, plugin }) }
}

/**
 * A member with no Tropy: writes their file in the shared folder as
 * FolderRoom does (src/folder-room/plan.js lists the entries). Call the
 * setters, then save(). `photo` is a photo's checksum; a uuid is unique
 * within this member. Their signing key is new in every run.
 */
class ScriptedMember {
  constructor(folder, name, { roomKey = null } = {}) {
    this.name = name
    let me = `${name}~scripted`
    let keys = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-keys-'))
    this.folder = new Folder({ dir: folder, me, signer: Signer.load(keys, me), roomKey: roomKey && new RoomKey(roomKey) })
    fs.rmSync(keys, { recursive: true })
    this.own = uuid => `${tagOf(me)}-${uuid}`
    this.entries = {}
  }

  set(key, v) { this.entries[key] = { at: ((this.entries[key] || {}).at || 0) + 1, v } }
  setNote(photo, uuid, html) { this.set(`note ${this.own(uuid)}`, { on: `p:${photo}`, html }) }
  removeNote(uuid) { delete this.entries[`note ${this.own(uuid)}`] }
  setField(photo, prop, text) { this.set(`field i:${photo} ${prop}`, { text, type: 'http://www.w3.org/2001/XMLSchema#string' }) }
  setTag(photo, name) { this.set(`tag i:${photo} ${name.toLowerCase()}`, { name, color: null }) }
  setTranscription(photo, uuid, text) { this.set(`transcription ${this.own(uuid)}`, { on: `p:${photo}`, text, data: null }) }

  save() { return this.folder.write({ entries: this.entries, items: {} }, { urgent: true, save() {} }) }
}

/** What each member's file in `folder` says: name → entries. */
function sharedIn(folder) {
  let nobody = { key: 'none' }
  return Object.fromEntries(new Folder({ dir: folder, me: 'reader', signer: nobody }).read().files.map(f => [nameOf(f.name), f.entries]))
}

class Run {
  constructor(label = 'run') {
    // E2E_DIR moves the runs, e.g. off a busy disk: each Tropy writes its
    // database there, and a timing measures that disk as much as Troparcel.
    let runs = process.env.E2E_DIR || path.join(ROOT, '.e2e')
    fs.mkdirSync(runs, { recursive: true })
    this.dir = fs.mkdtempSync(path.join(runs, `${label}-${Date.now()}-`)) // two may start in one millisecond
    this.photosDir = path.join(this.dir, 'photos')
    this.instances = []
    fs.mkdirSync(this.photosDir, { recursive: true })
  }

  /** A new shared folder. */
  room(name) {
    let dir = path.join(this.dir, name)
    fs.mkdirSync(dir)
    return dir
  }

  tropy(name, options, extraEntries) {
    let t = new TropyInstance(this, name, options, extraEntries)
    this.instances.push(t)
    return t
  }

  photo(seed) {
    return require('./png').writePng(path.join(this.photosDir, `photo-${seed}.png`), seed)
  }

  async stop() {
    await Promise.all(this.instances.map(t => t.stop()))
  }
}

/**
 * Bundle the plugin: into TROPARCEL_BUNDLE when set, else into a file of this
 * process's own, so that test files running side by side do not overwrite the
 * bundle another is installing.
 */
function build() {
  if (!process.env.TROPARCEL_BUNDLE) {
    bundle = path.join(ROOT, '.e2e', `bundle-${process.pid}.js`)
    process.on('exit', () => fs.rmSync(bundle, { force: true }))
  }
  execFileSync('node', ['esbuild.config.mjs', `--outfile=${bundle}`], { cwd: ROOT, stdio: 'ignore' })
}

module.exports = { Run, ScriptedMember, sharedIn, build, until, sleep }
