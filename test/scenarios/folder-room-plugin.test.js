'use strict'

/** FolderRoom as the plugin runs it, over fake Tropys 1.17 and 1.18. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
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
      tags: () => tropy.state().items[1].tags.map(id => tropy.state().tags[id].name),
      status: () => plugin.engine.dashboardStatus()
    }
    return m
  }
  let settle = async (...people) => { for (let i = 0; i < 3; i++) for (let p of people) await p.sync() }
  return { dir, room, join, settle, warnings }
}

/** A node as Tropy's editor holds it: of its own class, with the children in a Fragment that is no array. */
class LiveNode {
  constructor(name, content, more) { Object.assign(this, { type: { name }, content: { content }, ...more }) }
  toJSON() {
    let { type, content, text, marks } = this
    return { type: type.name, ...(text ? { text } : { content: content.content.map(n => n.toJSON()) }), ...(marks && { marks: marks.map(m => ({ type: m.type.name })) }) }
  }
}

test('a note typed in Tropy’s editor is shared before the project is opened again', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  let ben = await g.join('ben')
  await ada.note('<p>Read</p>')
  let text = 'Read the postmark'
  let doc = new LiveNode('doc', [new LiveNode('paragraph', [new LiveNode('text', [], { text, marks: [{ type: { name: 'bold' } }] })])])
  await ada.cmd('note.update', { id: ada.tropy.notes()[0].id, state: { doc }, text })
  await g.settle(ada, ben)
  assert.deepEqual(ben.notes(), ['Read the postmark— ada'])
  assert.match(zlib.gunzipSync(fs.readFileSync(path.join(g.room, fs.readdirSync(g.room).find(f => f.startsWith('ada'))))).toString(), /<strong>Read the postmark<\/strong>/)
  assert.deepEqual(g.warnings, [])
})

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
    await ada.room.resolveConflict(c.key, 'theirs')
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
  let g = group(t)
  let ada = await g.join('ada', { syncMode: 'push' }), ben = await g.join('ben', { syncMode: 'pull' }), cyn = await g.join('cyn', { syncMode: 'review' })
  for (let p of [ada, ben, cyn]) await p.note(`<p>${p.room.options.userId}</p>`)
  await g.settle(ada, ben, cyn)
  assert.deepEqual([ada, ben, cyn].map(p => p.notes().length), [1, 1, 1])
  assert.deepEqual(fs.readdirSync(g.room).filter(f => f.endsWith('.troparcel')).map(f => f.split('~')[0]).sort(), ['ada', 'cyn'])
  await ben.room.receive()
  assert.equal(ben.notes().length, 3)
  await ben.room.share(); await cyn.room.receive()
  assert.equal(cyn.notes().length, 3)
})

test('one person’s two projects share one room without erasing each other', async t => {
  let g = group(t)
  let one = await g.join('ada', { project: 'one' }), two = await g.join('ada', { project: 'two', photos: ['c2'] }), ben = await g.join('ben', { photos: ['c1', 'c2'] })
  await one.note('<p>One</p>'); await two.note('<p>Two</p>')
  await g.settle(one, two, ben)
  assert.deepEqual(ben.notes(), ['One— ada', 'Two— ada'])
  assert.deepEqual([one.notes(), two.notes()], [['One'], ['Two']])
})

test('settings: a deletion not shared stays with the others; lists and photo adjustments travel only when turned on', async t => {
  let g = group(t)
  let ada = await g.join('ada', { syncDeletions: false, syncLists: false }), ben = await g.join('ben', { syncPhotoAdjustments: true })
  let lists = p => Object.values(p.tropy.state().lists).map(l => l.name).filter(Boolean)
  let caption = p => (p.tropy.state().metadata[101]?.[TITLE] || {}).text
  let fill = async (p, name) => {
    await p.cmd('list.create', { name, parent: 0 })
    let { id } = Object.values(p.tropy.state().lists).find(l => l.name === name)
    await p.cmd('list.item.add', { id, items: [1] })
    await p.cmd('metadata.save', { ids: [101], data: { [TITLE]: { text: `${name}’s photo`, type } } })
  }
  await ada.note('<p>A</p>')
  await ada.cmd('tag.create', { name: 'Evidence', items: [1] })
  await fill(ada, 'ada')
  await g.settle(ada, ben)
  assert.deepEqual([lists(ben), caption(ben)], [[], undefined])
  await ada.cmd('note.delete', [ada.tropy.notes()[0].id])
  await ada.cmd('item.tag.delete', { id: [1], tags: ada.tropy.state().items[1].tags })
  await g.settle(ada, ben)
  assert.deepEqual([ada.notes(), ben.notes(), ben.tags()], [[], ['A— ada'], ['Evidence']])
  let cyn = await g.join('cyn', { syncPhotoAdjustments: true })
  await fill(cyn, 'cyn')
  await g.settle(cyn, ben)
  assert.deepEqual([lists(ben), caption(ben)], [['cyn'], 'cyn’s photo'])
})

test('a missing folder is a problem on the page, and the room starts when it appears', async t => {
  let g = group(t)
  let late = path.join(g.dir, 'late')
  let ada = await g.join('ada', { connection: `troparcel://file${late}` })
  assert.equal(ada.status().state, 'offline')
  assert.match(ada.status().problems[0].text, /not on this computer/)
  fs.mkdirSync(late)
  await ada.sync()
  assert.equal(ada.status().state, 'connected')
})

test('a title Tropy could not save is tried again by itself, though nothing changed since', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  let title = () => ben.tropy.state().metadata[1]?.[TITLE]?.text
  let broken = true
  ben.tropy.fails = a => broken && a.type.startsWith('metadata.') ? 'SQLITE_BUSY' : null
  await ada.title('Letter')
  for (let i = 0; i < 5; i++) { await g.settle(ada, ben); await tick() }
  assert.ok(!title())
  broken = false
  t.mock.timers.tick(5 * 60 * 1000)
  await ben.sync()
  assert.equal(title(), 'Letter')
})

test('unloading the plugin stops its room: a later change is not shared', async t => {
  let g = group(t)
  let ada = await g.join('ada', { autoSync: true, localDebounce: 5 })
  let shared = () => fs.readdirSync(g.room).map(f => fs.readFileSync(path.join(g.room, f), 'base64')).join()
  let wait = () => new Promise(r => setTimeout(r, 60))
  let before = shared()
  await ada.note('<p>One</p>'); await wait()
  let running = shared()
  assert.notEqual(running, before, 'while it runs, a change is shared')
  await ada.plugin.unload()
  let left = shared()
  await ada.note('<p>Two</p>'); await wait()
  assert.equal(shared(), left)
})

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

test('the page’s list of missing items is made once a round, and follows the rounds', async t => {
  let g = group(t)
  let ada = await g.join('ada', { photos: ['c1', 'c2'] })
  let ben = await g.join('ben')
  let missing = () => ben.status().unmatched
  assert.deepEqual(missing(), { count: 0, examples: [] })
  await ada.cmd('metadata.save', { ids: [2], data: { [TITLE]: { text: 'Not here', type } } })
  await g.settle(ada, ben)
  assert.deepEqual(missing(), { count: 1, examples: [{ title: 'Not here', from: 'ada' }] })
  assert.equal(missing(), missing())
  seedItem(ben.tropy, { id: 2, photos: ['c2'] })
  await g.settle(ada, ben)
  assert.deepEqual(missing(), { count: 0, examples: [] })
})
