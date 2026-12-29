'use strict'

/** FolderRoom as the plugin runs it, over fake Tropys 1.17 and 1.18. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const Plugin = require('../../src/plugin')
const { FolderRoom } = require('../../src/folder-room/room')
const control = require('../../src/control')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const type = 'http://www.w3.org/2001/XMLSchema#string'
const tick = () => new Promise(r => setImmediate(r))

// Each plugin serves its setup page until Tropy unloads it.
const loaded = []
class TroparcelPlugin extends Plugin {
  constructor(...args) { super(...args); loaded.push(this) }
}
test.after(() => Promise.all(loaded.map(p => p.unload())))

function group(t, version = '1.17') {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-room-'))
  let room = path.join(dir, 'letters')
  fs.mkdirSync(room)
  let warnings = []
  let logger = { info() {}, debug() {}, warn: m => warnings.push(m), error: m => warnings.push(m) }
  t.after(async () => {
    for (let p of loaded) await p.unload()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  /** A member, set up through the plugin; background rounds only when told. */
  let join = async (userId, { photos = ['c1'], tropy = fakeTropy({}, { version }), project = userId, prepare = () => {}, connection = `troparcel://file${room}`, ...options } = {}) => {
    tropy.replace({ ...tropy.state(), project: { ...tropy.state().project, id: project } })
    photos.forEach((c, i) => seedItem(tropy, { id: i + 1, photos: [c] }))
    prepare(tropy)
    let plugin = new TroparcelPlugin({
      connection, userId, dataDir: path.join(dir, `home-${userId}`), autoSync: false, syncLists: true, syncDeletions: true, ...options
    }, { logger, window: { store: tropy.store } })
    await plugin.startBackgroundSync()
    let m = {
      tropy, plugin, room: plugin.engine,
      sync: () => plugin.engine.background(),
      async cmd(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); await tick(); await tick() },
      note: (text, i = 0) => m.cmd('note.create', { text, photo: (i + 1) * 100 + 1 }),
      title: text => m.cmd('metadata.save', { ids: [1], data: { [TITLE]: { text, type } } }),
      notes: () => tropy.notes().map(n => n.text).sort(),
      status: () => plugin.engine.dashboardStatus()
    }
    return m
  }
  let settle = async (...people) => { for (let i = 0; i < 3; i++) for (let p of people) await p.sync() }
  return { dir, room, join, settle, warnings }
}

for (let version of ['1.17', '1.18']) {
  test(`${version}: the plugin runs a folder room, says what arrived, and settles a conflict from the page`, async t => {
    let g = group(t, version)
    let ada = await g.join('ada')
    let ben = await g.join('ben')
    assert.ok(ada.room instanceof FolderRoom)
    await ada.note('<p>Read the postmark</p>')
    await ada.title('Letter')
    await g.settle(ada, ben)
    assert.deepEqual(ben.notes(), ['Read the postmark— ada'])
    assert.equal(ben.status().state, 'connected')
    assert.match(ben.status().recent.map(r => r.text).join('; '), /ada .*added a note/)

    await ada.title('ADA'); await ben.title('BEN')
    await g.settle(ada, ben)
    let [c] = ada.status().conflicts
    assert.deepEqual([c.title, c.localValue, c.remoteValue, c.remoteAuthor, c.field], ['ADA', 'ADA', 'BEN', 'ben', TITLE])
    await ada.room.resolveConflict(c.identity, c.field, 'theirs')
    await g.settle(ada, ben)
    assert.equal(ada.tropy.state().metadata[1][TITLE].text, 'BEN')
    assert.deepEqual(ada.status().conflicts, [])
    assert.deepEqual(g.warnings, [])
  })

  test(`${version}: a received note leaves the reader where they were`, async t => {
    let g = group(t, version)
    let ada = await g.join('ada', { photos: ['c1', 'c2'] })
    let ben = await g.join('ben', { photos: ['c1', 'c2'] })
    await ben.note('<p>Mine, open</p>', 1) // ben now has this note selected
    let view = JSON.stringify(ben.tropy.state().nav)
    await ada.note('<p>From ada</p>')
    await g.settle(ada, ben)
    assert.equal(ben.notes().length, 2)
    assert.equal(JSON.stringify(ben.tropy.state().nav), view)
  })

  test(`${version}: a project that is still loading, closing or closed deletes nothing`, async t => {
    let g = group(t, version)
    let ada = await g.join('ada')
    let ben = await g.join('ben')
    await ada.note('<p>Keep me</p>')
    await g.settle(ada, ben)
    let full = ada.tropy.state()
    let emptyNotes = { ...full, photos: { 101: { ...full.photos[101], notes: [] } }, notes: {} }
    let loading = version === '1.18'
      ? { project: { ...full.project, isReady: false } }
      : { qr: { items: [] } }
    for (let state of [loading, { project: { ...full.project, isClosing: true } }, { project: { ...full.project, closed: new Date() } }]) {
      ada.tropy.replace({ ...emptyNotes, ...state })
      await g.settle(ada, ben)
      assert.deepEqual(ben.notes(), ['Keep me— ada'])
    }
  })

  test(`${version}: photos travel once to an empty project, and an item deleted there stays deleted`, async t => {
    let g = group(t, version)
    let bytes = Buffer.from(`a photo ${version}`)
    let md5 = crypto.createHash('md5').update(bytes).digest('hex')
    let file = path.join(g.dir, 'scan.png')
    fs.writeFileSync(file, bytes)
    let connection = `troparcel://file${g.room}?photos=1`
    let ada = await g.join('ada', {
      photos: [md5],
      connection,
      prepare(tropy) {
        let s = tropy.state()
        tropy.replace({ ...s, photos: { 101: { ...s.photos[101], path: file, filename: 'scan.png', mimetype: 'image/png' } } })
      }
    })
    await ada.note('<p>On the scan</p>')
    await ada.sync()
    let shared = path.join(g.room, 'photos', md5)
    fs.writeFileSync(shared, bytes.subarray(0, 3)) // the sync app is half done
    let dov = await g.join('dov', { photos: [], connection })
    await dov.sync()
    assert.equal(Object.keys(dov.tropy.state().items).length, 0)
    assert.equal(dov.status().photosWaiting, 1)
    fs.writeFileSync(shared, bytes)
    let { ontology } = dov.tropy.state()
    dov.tropy.replace({ ...dov.tropy.state(), ontology: { template: {} } }) // a new Tropy, still loading them
    await dov.sync()
    assert.equal(Object.keys(dov.tropy.state().items).length, 0)
    dov.tropy.replace({ ...dov.tropy.state(), ontology })
    await g.settle(dov, ada)
    assert.deepEqual(dov.notes(), ['On the scan— ada'])
    assert.equal(Object.keys(ada.tropy.state().items).length, 1)

    dov.tropy.replace({ ...dov.tropy.state(), items: {}, photos: {}, notes: {} })
    await dov.room.receive(); await g.settle(dov, ada)
    assert.equal(Object.keys(dov.tropy.state().items).length, 0)
    assert.deepEqual(ada.notes(), ['On the scan'])
    assert.deepEqual(g.warnings, [])
  })
}

test('an item that travels keeps the title Tropy made from its file name', async t => {
  let g = group(t)
  let bytes = Buffer.from('a photo')
  let md5 = crypto.createHash('md5').update(bytes).digest('hex')
  fs.writeFileSync(path.join(g.dir, 'letter-07.jpg'), bytes)
  let connection = `troparcel://file${g.room}?photos=1`
  let title = m => (Object.values(m.tropy.state().items).map(i => (m.tropy.state().metadata[i.id] || {})[TITLE])[0] || {}).text
  let ada = await g.join('ada', {
    photos: [md5], connection, prepare: tropy => {
      let s = tropy.state()
      tropy.replace({
        ...s,
        photos: { 101: { ...s.photos[101], path: path.join(g.dir, 'letter-07.jpg'), filename: 'letter-07.jpg', protocol: 'file' } },
        metadata: { ...s.metadata, 1: { id: 1, [TITLE]: { text: 'letter-07', type } } }
      })
    }
  })
  let ben = await g.join('ben', { photos: [], connection })
  await g.settle(ada, ben)
  assert.equal(title(ben), 'letter-07')
  await ada.title('Letter to the mayor')
  await g.settle(ada, ben)
  assert.equal(title(ben), 'Letter to the mayor')
  assert.deepEqual([ada.status().conflicts, ben.status().conflicts, g.warnings], [[], [], []])
})

test('modes: push never receives, pull never sends, and asking does either', async t => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-modes-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let logger = { info() {}, warn() {}, debug() {} }
  let make = async (userId, syncMode) => {
    let tropy = fakeTropy()
    seedItem(tropy, { id: 1, photos: ['c1'] })
    tropy.replace({ ...tropy.state(), project: { ...tropy.state().project, id: userId } })
    let options = new TroparcelPlugin({ connection: dir, userId, syncMode, autoSync: false, dataDir: path.join(dir, 'home', userId) }, { logger }).options
    let r = new FolderRoom(options, logger, tropy.store)
    tropy.store.dispatch({ type: 'note.create', payload: { text: `<p>${userId}</p>`, photo: 101 }, meta: { cmd: 'project' } })
    await tick(); await tick()
    await r.start()
    return { r, notes: () => tropy.notes().length }
  }
  let ada = await make('ada', 'push'), ben = await make('ben', 'pull'), cyn = await make('cyn', 'review')
  for (let i = 0; i < 2; i++) for (let p of [ada, ben, cyn]) await p.r.background()
  assert.deepEqual([ada.notes(), ben.notes(), cyn.notes()], [1, 1, 1])
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.troparcel')).map(f => f.split('~')[0]).sort(), ['ada', 'cyn'])
  await ben.r.receive()
  assert.equal(ben.notes(), 3)
  await ben.r.share(); await cyn.r.receive()
  assert.equal(cyn.notes(), 3)
})

test('one person’s two projects share one room without erasing each other', async t => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-two-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let { member, settle } = simple(dir)
  let one = await member('ada', 'p-one', ['c1']), two = await member('ada', 'p-two', ['c2']), ben = await member('ben', 'p-ben', ['c1', 'c2'])
  await one.note('<p>One</p>'); await two.note('<p>Two</p>')
  await settle(one, two, ben)
  assert.deepEqual(ben.notes(), ['One— ada', 'Two— ada'])
  assert.deepEqual([one.notes(), two.notes()], [['One'], ['Two']])
})

test('settings: a deletion not shared stays with the others; a kind turned off is left alone', async t => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-settings-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let { member, settle } = simple(dir)
  let ada = await member('ada', 'p-ada', ['c1'], { syncDeletions: false }), ben = await member('ben', 'p-ben', ['c1'])
  await ada.note('<p>A</p>')
  await ada.cmd('tag.create', { name: 'Evidence', items: [1] })
  await settle(ada, ben)
  await ada.cmd('note.delete', [ada.tropy.notes()[0].id])
  await ada.cmd('item.tag.delete', { id: [1], tags: ada.tropy.state().items[1].tags })
  await settle(ada, ben)
  assert.deepEqual([ada.notes(), ben.notes(), ben.tags()], [[], ['A— ada'], ['Evidence']])
  ada.room.options.syncNotes = ada.room.options.syncTags = false
  await settle(ada, ben)
  await ada.cmd('metadata.save', { ids: [1], data: { [TITLE]: { text: 'Still shared', type } } })
  await settle(ada, ben)
  assert.deepEqual([ben.notes(), ben.tags(), ben.tropy.state().metadata[1][TITLE].text], [['A— ada'], ['Evidence'], 'Still shared'])
})

test('a missing folder is a problem on the page, and the room starts when it appears', async t => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-late-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let late = path.join(dir, 'late')
  let { member } = simple(late, dir)
  let ada = await member('ada', 'p-ada', ['c1'])
  assert.equal(ada.room.state, 'offline')
  assert.match(ada.room.dashboardStatus().problems[0].text, /not on this computer/)
  fs.mkdirSync(late)
  await ada.room.background()
  assert.equal(ada.room.state, 'connected')
})

/** Members with a FolderRoom each and no plugin around it. */
function simple(dir, home = dir) {
  let logger = { info() {}, warn() {}, debug() {} }
  let member = async (userId, project, photos, more = {}) => {
    let tropy = fakeTropy()
    tropy.replace({ ...tropy.state(), project: { ...tropy.state().project, id: project } })
    photos.forEach((c, i) => seedItem(tropy, { id: i + 1, photos: [c] }))
    let { options } = new TroparcelPlugin({
      connection: dir, userId, autoSync: false, syncDeletions: true, dataDir: path.join(home, 'home', userId), ...more
    }, { logger })
    let room = new FolderRoom(options, logger, tropy.store)
    await room.start()
    let m = {
      tropy, room,
      async cmd(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); await tick(); await tick() },
      note: text => m.cmd('note.create', { text, photo: 101 }),
      notes: () => tropy.notes().map(n => n.text).sort(),
      tags: () => tropy.state().items[1].tags.map(id => tropy.state().tags[id].name)
    }
    return m
  }
  let settle = async (...people) => { for (let i = 0; i < 3; i++) for (let p of people) await p.room.background() }
  return { member, settle }
}

test('what a round replaces or removes is copied first, so a person can put it back', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  let ben = await g.join('ben')
  await ada.title('Letter')
  await ada.note('<p>Read the postmark</p>')
  await g.settle(ada, ben)
  let copies = () => {
    let dir = path.join(g.dir, 'home-ben', 'backups')
    return fs.existsSync(dir)
      ? fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map(l => JSON.parse(l))) : []
  }
  assert.deepEqual(copies(), [], 'new things replace nothing')

  await ada.title('Postcard')
  await ada.cmd('note.delete', ada.tropy.notes().map(n => n.id))
  await g.settle(ada, ben)
  assert.deepEqual(ben.notes(), [])
  let [field, note] = copies()
  assert.deepEqual([field.by, field.change, field.kind, field.item, field.was.text], ['ada', 'set', 'field', 'Letter', 'Letter'])
  assert.deepEqual([note.by, note.change, note.kind], ['ada', 'delete', 'note'])
  assert.match(note.was.html, /Read the postmark/)
  assert.ok(Date.parse(note.at))
})

test('without room for the copy, the change waits', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  let ben = await g.join('ben')
  await ada.title('Letter')
  await g.settle(ada, ben)
  let backups = path.join(g.dir, 'home-ben', 'backups')
  fs.rmSync(backups, { recursive: true, force: true })
  fs.writeFileSync(backups, 'a file where the folder should be')
  await ada.title('Postcard')
  await g.settle(ada, ben)
  assert.equal(ben.tropy.state().metadata[1][TITLE].text, 'Letter')
  fs.rmSync(backups)
  await ada.note('<p>Another change</p>') // a round runs when something changes
  await g.settle(ada, ben)
  assert.equal(ben.tropy.state().metadata[1][TITLE].text, 'Postcard')
})

test('the page says when each person last shared, once per person', async t => {
  let g = group(t)
  let before = Date.now()
  let ada = await g.join('ada')
  let again = await g.join('ada', { project: 'ada-two' })
  let ben = await g.join('ben')
  await ada.note('<p>Hello</p>')
  await g.settle(ada, again, ben)
  let { members } = ben.status()
  assert.deepEqual(members.map(m => m.name), ['ada'])
  assert.ok(members[0].at >= before && members[0].at <= Date.now())
})

test('“share now” says so when nothing could be shared', async t => {
  let g = group(t)
  fs.writeFileSync(path.join(g.room, 'cyn-1.troparcel'), 'half')
  let ada = await g.join('ada')
  let share = () => control.perform(ada.plugin, 'share', {})
  await assert.rejects(share(), /still copying/)
  fs.unlinkSync(path.join(g.room, 'cyn-1.troparcel'))
  await share()
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, project: { ...s.project, isClosing: true } })
  await assert.rejects(share(), /opening, or closing/)
})

test('a note deleted just before Tropy closes stays deleted', async t => {
  let g = group(t)
  let ada = await g.join('ada', { autoSync: true })
  await ada.note('A'); await ada.sync()
  await ada.cmd('note.delete', [ada.tropy.notes()[0].id])
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, project: { ...s.project, isClosing: true } })
  await ada.plugin.unload()
  // Tropy reads the project again: what was deleted is not in it
  let again = await g.join('ada', { tropy: fakeTropy({ ...s, notes: {} }), photos: [] })
  await again.sync(); await again.sync()
  assert.deepEqual(again.notes(), [])
})
