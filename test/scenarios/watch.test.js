'use strict'

/**
 * The folder tells Tropy that a file changed, so that Tropy does not wait for
 * its next look. The looks every 5 s stay: many a folder tells nothing.
 * Files and what the folder tells are real; time passes only as a test says.
 *
 * SLOW=20 makes every answer of the folder take 20 ms.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises') // real, whatever a test does to the others
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { ScriptedMember, sharedIn } = require('../e2e/harness')
const { FolderRoom } = require('../../src/folder-room/room')
const { Journal } = require('../../src/journal')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const POLL = 5000
const SOON = 200
const SLOW = Number(process.env.SLOW) || 0

/** Ada's Tropy, open and in step, with ben's file beside hers. */
async function open(t, options = {}, tells = fs.watch, called = folder => folder) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-watch-'))
  let folder = path.join(dir, 'letters')
  fs.mkdirSync(folder)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let watch = t.mock.method(fs, 'watch', tells)
  let looks = 0, { readdir } = fs.promises
  t.mock.method(fs.promises, 'readdir', (d, ...rest) => { if (d === folder) looks++; return readdir(d, ...rest) })

  if (SLOW) for (let name of ['readdir', 'stat', 'readFile', 'writeFile', 'rename', 'utimes']) {
    let real = fs.promises[name]
    t.mock.method(fs.promises, name, async (file, ...rest) => { if (String(file).startsWith(folder)) await wait(SLOW); return real(file, ...rest) })
  }

  let tropy = fakeTropy({ project: { id: 'one', name: 'one', path: '/one.tropy' } })
  seedItem(tropy, { id: 1, photos: ['c1'] })
  let warnings = []
  let room = new FolderRoom({
    syncDir: called(folder), userId: 'ada', dataDir: path.join(dir, 'home'), syncMode: 'auto', autoSync: true, filePollInterval: POLL, localDebounce: 2000,
    syncNotes: true, syncMetadata: true, syncTags: true, journal: new Journal(), ...options
  }, { info() {}, debug() {}, warn: m => warnings.push(m) }, tropy.store)
  t.after(async () => { await room.stop(); fs.rmSync(dir, { recursive: true, force: true }) })

  let ben = new ScriptedMember(folder, 'ben')
  let benFile = path.join(folder, ben.folder.own)
  let rounds = 0
  let { round } = room
  let ada = {
    room, tropy, folder, dir, watch, warnings, ben, benFile,
    /** What the folder tells arrives in real time, before `ms` pass. */
    async pass(ms) { await wait(60); t.mock.timers.tick(ms); await new Promise(r => setImmediate(r)); await room.looking; await room.queue },
    looks: () => { let n = looks; looks = 0; return n },
    rounds: () => { let n = rounds; rounds = 0; return n },
    title: () => (tropy.state().metadata[1] || {})[TITLE]?.text,
    async edit(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)) },
    /** ben's file, once it says `text`; the folder keeps the one it had. */
    async next(text) {
      let was = fs.readFileSync(benFile)
      ben.setField('c1', TITLE, text); await ben.save()
      let bytes = fs.readFileSync(benFile)
      fs.writeFileSync(benFile, was)
      return bytes
    },
    async says(text) { ben.setField('c1', TITLE, text); await ben.save() },
    /** Whole rounds count, not looks that found nothing. */
    count() { let { sync } = room, { round } = sync; sync.round = (...a) => { rounds++; return round.apply(sync, a) } }
  }
  await ada.says('First')
  await room.start()
  await ada.pass(POLL); await ada.pass(POLL)
  assert.equal(ada.title(), 'First')
  ada.count(); ada.looks()
  return ada
}

test('a colleague’s work shows at once; however many events a burst has, they make one look', async t => {
  let ada = await open(t)
  for (let i = 0; i < 8; i++) await ada.says(`Version ${i}`)
  await ada.pass(SOON)
  assert.equal(ada.title(), 'Version 7')
  assert.deepEqual([ada.looks(), ada.rounds()], [1, 1])
})

test('what I write myself makes no look and no round', async t => {
  let ada = await open(t)
  await ada.edit('note.create', { text: '<p>Mine</p>', photo: 101 })
  await ada.pass(2000)
  assert.equal(Object.keys(sharedIn(ada.folder).ada).filter(k => k.startsWith('note ')).length, 1)
  assert.deepEqual([ada.looks(), ada.rounds()], [1, 1])
  await ada.pass(SOON); await ada.pass(SOON)
  assert.deepEqual([ada.looks(), ada.rounds()], [0, 0])
})

test('a file that is written in pieces is read when it is whole', async t => {
  let ada = await open(t)
  let bytes = await ada.next('Second'), half = bytes.length >> 1
  await ada.pass(POLL); ada.looks()
  fs.writeFileSync(ada.benFile, bytes.subarray(0, half))
  await ada.pass(SOON / 2)
  fs.appendFileSync(ada.benFile, bytes.subarray(half))
  await ada.pass(SOON / 2)
  assert.equal(ada.looks(), 0)
  await ada.pass(SOON / 2)
  assert.equal(ada.title(), 'Second')
  assert.equal(ada.looks(), 1)
})

test('a file that is read half-written loses nothing, and is read again when it is whole', async t => {
  let ada = await open(t)
  let bytes = await ada.next('Second')
  await ada.pass(POLL)
  // Its full size from the start, and one time for both: a drive that keeps times in seconds
  let time = new Date(Math.floor(Date.now() / 1000) * 1000)
  let put = b => { fs.writeFileSync(ada.benFile, b); fs.utimesSync(ada.benFile, time, time) }
  put(Buffer.concat([bytes.subarray(0, bytes.length >> 1), Buffer.alloc(bytes.length - (bytes.length >> 1))]))
  await ada.pass(SOON)
  assert.equal(ada.title(), 'First')
  put(bytes)
  await ada.pass(POLL)
  assert.equal(ada.title(), 'Second')
  assert.deepEqual(ada.warnings, [])
})

test('a folder that went away and came back, or was replaced, tells again', async t => {
  let ada = await open(t)
  let away = path.join(ada.dir, 'away')
  fs.renameSync(ada.folder, away)
  await ada.pass(POLL)
  assert.equal(ada.room.getStatus().state, 'offline')
  fs.renameSync(away, ada.folder)
  await ada.pass(POLL)
  await ada.says('Back'); await ada.pass(SOON)
  assert.equal(ada.title(), 'Back')

  await ada.pass(POLL)
  fs.renameSync(ada.folder, away)
  fs.cpSync(away, ada.folder, { recursive: true, preserveTimestamps: true })
  await ada.pass(POLL); await ada.pass(POLL)
  await ada.says('Replaced'); await ada.pass(SOON)
  assert.equal(ada.title(), 'Replaced')
})

test('a folder that is known by a link, with a slash at the end, tells too, also after it was replaced', async t => {
  let ada = await open(t, {}, fs.watch, folder => {
    fs.symlinkSync(folder, `${folder}-link`)
    return `${folder}-link/`
  })
  await ada.says('Second'); await ada.pass(SOON)
  assert.equal(ada.title(), 'Second')
  let away = path.join(ada.dir, 'away')
  fs.renameSync(ada.folder, away)
  fs.cpSync(away, ada.folder, { recursive: true, preserveTimestamps: true })
  await ada.pass(POLL); await ada.pass(POLL)
  await ada.says('Replaced'); await ada.pass(SOON)
  assert.equal(ada.title(), 'Replaced')
})

test('on Windows the folder is not asked to tell, and work arrives with the next look', async t => {
  let real = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { ...real, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', real))
  let ada = await open(t)
  await ada.says('Second'); await ada.pass(SOON)
  assert.equal(ada.title(), 'First')
  await ada.pass(POLL)
  assert.equal(ada.title(), 'Second')
  assert.equal(ada.watch.mock.callCount(), 0)
})

test('a folder that tells nothing: work arrives with the next look, and the folder is asked again', async t => {
  let real = fs.watch
  let quiet = []
  let how = {
    refuses() { throw Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' }) },
    silent() { let w = Object.assign(new EventEmitter(), { close() { w.closed = true } }); quiet.push(w); return w }
  }
  for (let kind of ['refuses', 'silent']) await t.test(kind, async t => {
    let ada = await open(t, {}, how[kind])
    await ada.says('Second')
    await ada.pass(SOON)
    assert.equal(ada.title(), 'First')
    await ada.pass(POLL)
    assert.equal(ada.title(), 'Second')
    assert.deepEqual(ada.warnings, [])

    ada.watch.mock.mockImplementation(real)
    if (kind === 'silent') { quiet[0].emit('error', new Error('EPERM')); assert.ok(quiet[0].closed) }
    await ada.pass(POLL)
    await ada.says('Third'); await ada.pass(SOON)
    assert.equal(ada.title(), 'Third')
  })
})

test('it stops with the room, and moves with the project', async t => {
  let ada = await open(t)
  let still = () => ada.watch.mock.calls.filter(c => c.result && !c.result.gone).length
  for (let { result } of ada.watch.mock.calls) result.on('close', () => { result.gone = true })
  assert.equal(still(), 1)
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, project: { ...s.project, id: 'two', path: '/two.tropy' } })
  await ada.pass(POLL); await ada.pass(POLL)
  assert.equal(ada.watch.mock.callCount(), 2)
  assert.equal(still(), 1)
  let last = ada.watch.mock.calls[1].result
  last.on('close', () => { last.gone = true })
  await ada.says('For the second project'); await ada.pass(SOON)
  assert.equal(ada.title(), 'For the second project')

  await ada.pass(POLL)
  await ada.says('Too late')
  await wait(60)
  await ada.room.stop()
  ada.looks()
  await ada.pass(SOON); await ada.pass(POLL)
  assert.equal(still(), 0)
  assert.equal(ada.looks(), 0)
})

test('while a drive does not answer a look, what the folder tells starts nothing', async t => {
  let ada = await open(t)
  let versions = []
  for (let i = 0; i < 4; i++) versions.push(await ada.next(`Second ${i}`))
  await ada.pass(POLL); await ada.pass(POLL); ada.looks(); ada.rounds()
  let answer, asked = 0, { stat } = fs.promises
  let answered = new Promise(resolve => { answer = resolve })
  let slow = t.mock.method(fs.promises, 'stat', async file => { asked++; await answered; return stat(file) })
  let watched = ada.watch.mock.callCount()
  fs.writeFileSync(ada.benFile, versions[0])
  await wait(60)
  t.mock.timers.tick(POLL)
  await wait(60)
  assert.equal(asked, 1)
  for (let i = 0; i < 3; i++) { fs.writeFileSync(ada.benFile, versions[i + 1]); await wait(60); t.mock.timers.tick(SOON); await wait(10) }
  assert.deepEqual([ada.looks(), asked, ada.rounds(), ada.watch.mock.callCount() - watched], [1, 1, 0, 0])
  answer(); slow.mock.restore()
  await ada.room.looking; await ada.room.queue
  await ada.pass(POLL)
  assert.equal(ada.title(), 'Second 3')
})

test('a drive that does not answer is not asked to tell: that question would stop Tropy', async t => {
  let ada = await open(t)
  ada.watch.mock.calls[0].result.emit('error', new Error('EIO'))
  let answer, { stat } = fs.promises
  let answered = new Promise(resolve => { answer = resolve })
  let slow = t.mock.method(fs.promises, 'stat', async file => { await answered; return stat(file) })
  t.mock.timers.tick(POLL); await wait(60)
  assert.equal(ada.watch.mock.callCount(), 1)
  answer(); slow.mock.restore()
  await ada.pass(0)
  assert.equal(ada.watch.mock.callCount(), 2)
})

test('it stops when the project closes in the middle of a round', async t => {
  let ada = await open(t)
  let bytes = await ada.next('Second'), closed = 0
  await ada.pass(POLL)
  ada.watch.mock.calls[0].result.on('close', () => closed++)
  let s = ada.tropy.state(), { writeFile } = fs.promises
  let mine = t.mock.method(fs.promises, 'writeFile', (file, ...rest) => {
    ada.tropy.replace({ ...ada.tropy.state(), project: { ...s.project, isClosing: true } })
    return writeFile(file, ...rest)
  })
  await ada.edit('note.create', { text: '<p>Mine</p>', photo: 101 })
  fs.writeFileSync(ada.benFile, bytes); await ada.pass(2000)
  await wait(10)
  assert.equal(mine.mock.callCount(), 1)
  assert.equal(closed, 1)
  assert.equal(ada.title(), 'First')
  await ada.pass(POLL)
  assert.equal(ada.watch.mock.callCount(), 1)
})

test('what comes in while I write my file to a slow drive is looked at right after', async t => {
  let ada = await open(t)
  let bytes = await ada.next('Second')
  await ada.pass(POLL)
  let go, { writeFile } = fs.promises, held = new Promise(resolve => { go = resolve })
  let slow = t.mock.method(fs.promises, 'writeFile', async (...args) => { await held; return writeFile(...args) })
  await ada.edit('note.create', { text: '<p>Mine</p>', photo: 101 })
  t.mock.timers.tick(2000)
  await wait(60 + 10 * SLOW)
  assert.equal(slow.mock.callCount(), 1)
  ada.looks(); ada.rounds()
  fs.writeFileSync(ada.benFile, bytes)
  await wait(60); t.mock.timers.tick(SOON); await wait(20)
  assert.deepEqual([ada.looks(), ada.title()], [0, 'First'])
  go(); slow.mock.restore()
  await ada.room.looking; await ada.room.queue
  assert.equal(ada.title(), 'Second')
  assert.deepEqual([ada.looks(), ada.rounds()], [1, 1])
  assert.equal(Object.keys(sharedIn(ada.folder).ada).filter(k => k.startsWith('note ')).length, 1)
})

test('a file that becomes whole between reading and taking it, with the stamp it had, is read again', async t => {
  let ada = await open(t)
  let bytes = await ada.next('Second')
  await ada.pass(POLL)
  let time = new Date(Math.floor(Date.now() / 1000) * 1000)
  let put = b => { fs.writeFileSync(ada.benFile, b); fs.utimesSync(ada.benFile, time, time) }
  let { readFile } = fs.promises, whole = false
  t.mock.method(fs.promises, 'readFile', async (file, ...rest) => {
    let cut = await readFile(file, ...rest)
    if (file === ada.benFile && !whole) { whole = true; put(bytes); await wait(60) }
    return cut
  })
  put(Buffer.concat([bytes.subarray(0, bytes.length >> 1), Buffer.alloc(bytes.length - (bytes.length >> 1))]))
  await ada.pass(SOON)
  assert.equal(ada.title(), 'First')
  await ada.pass(POLL)
  assert.equal(ada.title(), 'Second')
})

test('someone who types is not interrupted, unless there is news', async t => {
  let ada = await open(t)
  await ada.edit('note.create', { text: '<p>.</p>', photo: 101 })
  await ada.pass(2000); await ada.pass(POLL - 2000) // a poll has just been: the next is 5 s away
  let [{ id }] = ada.tropy.notes()
  let type = text => ada.edit('note.update', { id, text, state: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } } })
  ada.looks(); ada.rounds()
  for (let i = 0; i < 4; i++) {
    await type(`word ${i}`)
    fs.chmodSync(ada.benFile, i % 2 ? 0o644 : 0o600) // told, and nothing new
    await ada.pass(1000)
  }
  assert.equal(ada.looks(), 1)
  assert.equal(ada.rounds(), 0)
  await ada.pass(POLL)
  await ada.says('News')
  await type('word 5'); await ada.pass(SOON)
  assert.equal(ada.title(), 'News')
  assert.equal(ada.tropy.notes()[0].text, 'word 5')
})

test('a sync app that is never still gets one look more between two polls, and its own files none', async t => {
  let ada = await open(t)
  for (let i = 0; i < 10; i++) {
    fs.writeFileSync(path.join(ada.folder, '.sync_1234.db-wal'), String(i))
    fs.writeFileSync(path.join(ada.folder, `.${path.basename(ada.benFile)}.~tmp`), String(i))
    await ada.pass(300)
  }
  assert.equal(ada.looks(), 0)
  await ada.pass(POLL - 3000); ada.looks() // the poll
  for (let i = 0; i < 12; i++) { fs.chmodSync(ada.benFile, i % 2 ? 0o644 : 0o600); await ada.pass(300) }
  assert.equal(ada.looks(), 1)
  assert.equal(ada.rounds(), 0)
})

test('a room with photos: the photos that come in start no looks, and the notes do not wait for them', async t => {
  let ada = await open(t, { sharePhotos: true })
  fs.mkdirSync(path.join(ada.folder, 'photos'), { recursive: true })
  await ada.pass(SOON); await ada.pass(POLL); ada.looks()
  for (let i = 0; i < 5; i++) { fs.writeFileSync(path.join(ada.folder, 'photos', String(i).repeat(32)), 'photo'); await ada.pass(300) }
  assert.equal(ada.looks(), 0)
  await ada.says('Second'); await ada.pass(SOON)
  assert.equal(ada.title(), 'Second')
})
