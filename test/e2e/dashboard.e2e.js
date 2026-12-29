'use strict'

/**
 * The dashboard in real Tropy: a newcomer sets up through it, it reports
 * the room, a conflict is settled from it, and only this computer,
 * with the secret address, can use it.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { Run, ScriptedMember, sharedIn, build, until } = require('./harness')

/** A GET with a Host header of our choosing (fetch will not send one). */
function getWithHost(url, host) {
  return new Promise((resolve, reject) => {
    let u = new URL(url)
    http.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: { Host: host } }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
  })
}

const TITLE = 'http://purl.org/dc/elements/1.1/title'

/** The dashboard address a Tropy saved in its data folder. */
async function dashboardOf(dir) {
  let file = path.join(dir, 'dashboard.json')
  let saved = await until('the dashboard to start', () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
  }, { timeout: 30000 })
  let base = `http://127.0.0.1:${saved.port}/${saved.secret}/`
  return {
    base,
    status: async () => (await fetch(base + 'api/status')).json(),
    act: async (name, input) => (await fetch(base + 'api/' + name, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
    })).json()
  }
}

test('the dashboard: setup, status, conflicts, and only for this computer', { timeout: 400000 }, async (t) => {
  build()
  let run = new Run('dashboard')
  t.after(() => run.stop())
  let room = run.room('letters')
  let connection = `troparcel://file${room}`

  await t.test('a newcomer sets Troparcel up from the dashboard, no restart', async () => {
    let dir = path.join(run.dir, 'dave-data')
    let dave = run.tropy('dave', { dataDir: dir }) // not set up: no connection, no name
    await dave.start()
    let dash = await dashboardOf(dir)
    let s = await dash.status()
    assert.equal(s.configured, false)

    let bad = await dash.act('setup', { connection: 'nonsense', userId: 'dave' })
    assert.equal(bad.ok, false)
    assert.match(bad.error, /That is not an invite/)

    let ok = await dash.act('setup', { connection, userId: 'dave' })
    assert.equal(ok.ok, true, JSON.stringify(ok))
    await until('dave to join the room', () => 'dave' in sharedIn(room), { timeout: 60000 })
    let after = await until('the dashboard to report it', async () => {
      try { let st = await (await dashboardOf(dir)).status(); return st.engine ? st : null } catch { return null }
    }, { timeout: 30000 })
    assert.equal(after.configured, true)
    assert.equal(after.engine.room, 'letters')
    assert.equal(after.engine.user, 'dave')
    let config = JSON.parse(fs.readFileSync(path.join(dave.dataDir, 'plugins', 'config.json'), 'utf8'))
    assert.equal(config[0].options.connection, connection)
    await dave.stop()
  })

  await t.test('a newcomer starts a private project room in a folder of their choosing', async () => {
    let dir = path.join(run.dir, 'erin-data')
    let share = path.join(run.dir, 'share')
    fs.mkdirSync(share, { recursive: true })
    let erin = run.tropy('erin', { dataDir: dir })
    await erin.start()
    let dash = await dashboardOf(dir)
    let res = await dash.act('create-room', { path: share, room: 'tropy-ledgers', userId: 'erin', photos: true, encrypt: true })
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.ok(fs.statSync(path.join(share, 'tropy-ledgers')).isDirectory())
    let s = await until('the page to offer the invite', async () => {
      try { let st = await (await dashboardOf(dir)).status(); return st.invite ? st : null } catch { return null }
    }, { timeout: 30000 })
    assert.match(s.invite.text, /^troparcel:\/\/folder\/tropy-ledgers\?key=[A-Za-z0-9_-]{43}&photos=1$/)
    assert.match(s.invite.how, /as you would a password/)
    let files = await until('erin’s file', () => { let l = fs.readdirSync(path.join(share, 'tropy-ledgers')); return l.length ? l : null })
    assert.ok(files.every(f => /^[0-9a-f]{32}\.sealed$/.test(f)), files.join())
    assert.match(s.invite.how, /troparcel:\/\/file\//, 'says how a member whose copy is elsewhere names it')
    await erin.stop()
  })

  let dir = path.join(run.dir, 'alice-data')
  let alice = run.tropy('alice', { connection, userId: 'alice', dataDir: dir, localDebounce: 300, filePollInterval: 500 })
  await alice.start()
  await alice.importPhotos([run.photo(1)])
  let [item] = await alice.api.items()
  let photo = (await alice.api.item(item.id)).photos[0]
  let checksum = (await alice.api.photo(photo)).checksum
  await alice.driver.exportItems([item.id], 0) // File > Export > Troparcel opens the dashboard
  let dash = await dashboardOf(dir)

  await t.test('it reports the connection and the room', async () => {
    let s = await until('connected', async () => { let st = await dash.status(); return st.engine && st.engine.state === 'connected' ? st : null }, { timeout: 30000 })
    assert.equal(s.engine.room, 'letters')
    assert.equal(s.invite.text, 'troparcel://folder/letters')
    assert.deepEqual(s.engine.members.map(m => m.name), ['dave'])
  })

  await t.test('a conflict appears there, and "use theirs" settles it', async () => {
    let title = () => sharedIn(room).alice[`field i:${checksum} ${TITLE}`]
    await alice.api.saveData(item.id, { [TITLE]: 'Letter, page 1 (alice)' })
    let { at } = await until('alice’s title in the folder', title)
    // carol saw the same title and changed it at the same moment as alice
    await alice.api.saveData(item.id, { [TITLE]: 'Letter, first page (alice again)' })
    await until('her second title', () => title().at === at + 1)
    let carol = new ScriptedMember(room, 'carol')
    for (let n = 0; n <= at; n++) carol.setField(checksum, TITLE, 'Letter to Castlereagh (carol)')
    await carol.save()
    let c = await until('the conflict to show', async () => (await dash.status()).engine.conflicts[0], { timeout: 30000 })
    assert.equal(c.field, TITLE)
    assert.match(c.remoteValue, /carol/)

    let res = await dash.act('resolve', { identity: c.identity, field: c.field, choice: 'theirs' })
    assert.equal(res.ok, true, JSON.stringify(res))
    await until('alice to have carol\'s title', async () =>
      ((await alice.api.data(item.id))[TITLE] || {}).text === 'Letter to Castlereagh (carol)', { timeout: 20000 })
    assert.deepEqual((await dash.status()).engine.conflicts, [])
  })

  await t.test('only this computer, with the secret address, gets in', async () => {
    assert.equal(await getWithHost(dash.base + 'api/status', 'evil.example:80'), 403)
    let noSecret = await fetch(dash.base.replace(/\/[^/]+\/$/, '/guess/') + 'api/status')
    assert.equal(noSecret.status, 404)
    let form = await fetch(dash.base + 'api/share', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=b' })
    assert.equal(form.status, 415)
  })

  await t.test('Tropy logged no warnings or errors', () => {
    assert.deepEqual(alice.problems().filter(p => !/conflict/i.test(p)), [])
  })
})
