'use strict'

/**
 * The person quits Tropy, or opens a project, while a colleague's work is
 * arriving. Tropy numbers the photos of every project from 1, so what is
 * meant for one project fits any other.
 *
 * EVERY=1 cuts the round at every change of Tropy's store; the default takes
 * one in 9, each kind of cut other ones. SLOW=2 makes every answer of the
 * shared folder take 2 ms.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { sharedIn } = require('../e2e/harness')
const { FolderRoom } = require('../../src/folder-room/room')
const { StoreAdapter } = require('../../src/store-adapter')
const TroparcelPlugin = require('../../src/plugin')
const { Journal } = require('../../src/journal')
const { unpack } = require('../../src/folder-room/member-file')
const { Changed } = require('../../src/folder-room/changed')
const { pace } = require('../../src/folder-room/slices')

const DC = 'http://purl.org/dc/elements/1.1/'
const type = 'http://www.w3.org/2001/XMLSchema#string'
const EVERY = Number(process.env.EVERY) || 9
const SLOW = Number(process.env.SLOW) || 0
const ITEMS = 5

/** A window with one project, whose items hold these photos, one each. */
function open(files, id, { version } = {}) {
  let tropy = fakeTropy({ project: { id, name: id, path: `/${id}.tropy`, ...(version ? { isReady: true } : {}) } }, { version })
  files.forEach((file, i) => {
    let { photos: [p] } = seedItem(tropy, { id: i + 1, photos: [path.basename(file, '.jpg')] })
    let s = tropy.state()
    tropy.replace({ ...s, photos: { ...s.photos, [p]: { ...s.photos[p], path: file, filename: `IMG_${i}.jpg`, protocol: 'file', mimetype: 'image/jpeg' } } })
  })
  let run = async (type, payload) => {
    tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } })
    while (Object.keys(tropy.state().activities.busy || tropy.state().activities).length) await new Promise(r => setImmediate(r))
  }
  return Object.assign(tropy, { run })
}

/** What a person sees in a project, without Tropy's ids. */
function seen(state) {
  let store = { getState: () => state, subscribe() {} }
  let bare = metadata => Object.fromEntries(Object.entries(metadata || {}).filter(([k, v]) => k !== 'id' && v && v.text).map(([k, v]) => [k.replace(DC, ''), v.text]))
  let on = x => ({ notes: x.note.map(n => n.html.replace(/<p><sub>.*/, '')).sort(), transcriptions: x.transcription.map(t => t.text).sort(), fields: bare(x.metadata) })
  return new StoreAdapter(store, console).getAllItemsFull().map(i => ({
    fields: bare(state.metadata[i['@id']]),
    tags: i.tag.map(t => t.name).sort(),
    lists: i.lists.map(l => state.lists[l].name).sort(),
    photos: i.photo.map(p => ({
      checksum: p.checksum, ...on(p), selections: p.selection.map(s => ({ at: [s.x, s.y, s.width, s.height].join(), ...on(s) })).sort((a, b) => a.at < b.at ? -1 : 1)
    })).sort((a, b) => a.checksum < b.checksum ? -1 : 1)
  })).filter(i => i.photos.length).sort((a, b) => a.photos[0].checksum < b.photos[0].checksum ? -1 : 1)
}

const PROJECT = ['items', 'photos', 'selections', 'notes', 'transcriptions', 'metadata', 'tags', 'lists']
const all = s => Object.fromEntries(PROJECT.map(k => [k, s[k]]))

/**
 * ada and ben are in step, and ben's Tropy is closed. Then ada does one of
 * everything. `ben()` gives each time a new copy of ben's Tropy and disk, just
 * before he opens it again.
 */
async function arriving(t, { version } = {}) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-leaving-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'letters'))
  let photo = name => {
    let bytes = `the photo called ${name}`
    let file = path.join(dir, `${crypto.createHash('md5').update(bytes).digest('hex')}.jpg`)
    fs.writeFileSync(file, bytes)
    return file
  }
  let mine = Array.from({ length: ITEMS }, (_, i) => photo(`c${i}`))
  let start = (tropy, userId, home, letters, options = {}) => {
    let warnings = []
    let logger = { info() {}, debug() {}, warn: m => warnings.push(m), error: m => warnings.push(m) }
    let room = new FolderRoom({ syncDir: letters, sharePhotos: true, userId, dataDir: home, journal: new Journal(), syncMode: 'auto', autoSync: false, syncLists: true, syncDeletions: true, syncPhotoAdjustments: true, ...options }, logger, tropy.store)
    return Object.assign(room, { warnings })
  }
  let letters = path.join(dir, 'letters')
  let ada = open(mine, 'ada-project', { version }), ben = open(mine, 'mine', { version })
  let p = i => i * 100 + 1
  let note = (text, on) => ada.run('note.create', { text: `<p>${text}</p>`, photo: p(1), ...on })
  let field = (id, prop, text) => ada.run('metadata.save', { ids: [id], data: { [DC + prop]: { text, type } } })
  let find = (slice, fits) => Object.values(ada.state()[slice]).find(fits).id
  for (let i of [1, 2, 3]) await note(`Old ${i}`, { photo: p(i) })
  await ada.run('note.create', { text: '<p>To delete</p>', photo: p(1) })
  await ada.run('note.create', { text: '<p>To delete too</p>', photo: p(2) })
  for (let x of [1, 2, 3]) await ada.run('selection.create', { photo: p(1), x, y: 1, width: 10, height: 10, angle: 0 })
  let region = x => find('selections', s => s.x === x)
  await note('On a region', { selection: region(1) })
  for (let text of ['Read this', 'And this']) await ada.run('transcriptions/create', { photo: p(2), text })
  await field(1, 'title', 'First'); await field(2, 'title', 'Second')
  await ada.run('tag.create', { name: 'Kept', items: [1, 2] }); await ada.run('tag.create', { name: 'Dropped', items: [1, 3] })
  await ada.run('list.create', { name: 'Box 1', parent: 0 })
  await ada.run('list.item.add', { id: find('lists', l => l.name === 'Box 1'), items: [1, 2] })

  let homes = { ada: path.join(dir, 'home-ada'), ben: path.join(dir, 'home-ben') }
  let share = async (tropy, who, times = 1) => {
    let room = start(tropy, who, homes[who], letters)
    await room.start()
    while (--times > 0) await room.background()
    await room.stop()
    assert.deepEqual(room.warnings, [])
  }
  await share(ada, 'ada'); await share(ben, 'ben', 2); await share(ada, 'ada')

  // One of everything
  for (let i of [1, 2]) ada.edit(find('notes', n => n.text === `Old ${i}`), `<p>Newer ${i}</p>`)
  await ada.run('note.delete', [find('notes', n => n.text === 'To delete'), find('notes', n => n.text === 'To delete too')])
  for (let i = 1; i <= ITEMS; i++) await note(`New ${i}`, { photo: p(i) })
  await ada.run('selection.save', { id: region(2), data: { x: 20 } })
  await ada.run('selection.delete', { photo: p(1), selections: [region(3)] })
  await ada.run('selection.create', { photo: p(4), x: 4, y: 1, width: 10, height: 10, angle: 0 })
  await note('On the new region', { photo: p(4), selection: region(4) })
  await ada.run('transcriptions/remove', [find('transcriptions', x => x.text === 'And this')])
  await ada.run('transcriptions/create', { photo: p(3), text: 'Read this as well' })
  for (let i = 1; i <= ITEMS; i++) await field(i, 'title', `Letter ${i}`)
  await field(p(2), 'description', 'Torn')
  await ada.run('item.tag.delete', { id: [1], tags: [find('tags', x => x.name === 'Dropped')] })
  await ada.run('tag.create', { name: 'New', items: [2, 3] })
  await ada.run('list.item.remove', { id: find('lists', l => l.name === 'Box 1'), items: [1] })
  await ada.run('list.create', { name: 'Box 2', parent: 0 })
  await ada.run('list.item.add', { id: find('lists', l => l.name === 'Box 2'), items: [3, 4] })
  let more = open([...mine, photo('new item'), photo('added')], 'ada-project', { version }).state()
  let { photos, items } = ada.state()
  ada.replace({ ...ada.state(),
    items: { ...items, 5: { ...items[5], photos: [501, 701] }, 6: more.items[6] },
    photos: { ...photos, 601: more.photos[601], 701: { ...more.photos[701], item: 5 } } })
  await note('On the new item', { photo: 601 })
  await share(ada, 'ada')

  let closed = ben.state(), then = seen(ada.state())
  // The record belongs to a place, so every run is in the same one.
  let kept = path.join(dir, 'kept')
  let renew = (from, to) => { fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(from, to, { recursive: true, preserveTimestamps: true }) }
  renew(letters, path.join(kept, 'letters')); renew(homes.ben, path.join(kept, 'home'))
  // What ada does later: he follows only if he knows what is hers.
  ada.edit(find('notes', n => n.text === 'New 1'), '<p>Newest 1</p>')
  await ada.run('note.delete', [find('notes', n => n.text === 'New 2')])
  await ada.run('selection.save', { id: region(4), data: { x: 40 } })
  await field(3, 'title', 'Last')
  await share(ada, 'ada')
  renew(letters, path.join(kept, 'later'))
  return {
    letters, rooms: path.join(homes.ben, 'rooms'), photo, then, atLast: seen(ada.state()),
    later: () => { for (let f of fs.readdirSync(letters).filter(f => f.startsWith('ada'))) fs.copyFileSync(path.join(kept, 'later', f), path.join(letters, f)) },
    async ben() {
      renew(path.join(kept, 'letters'), letters); renew(path.join(kept, 'home'), homes.ben)
      let tropy = open([], 'mine', { version })
      await tropy.open(closed).opened
      return { tropy, start: options => start(tropy, 'ben', homes.ben, letters, options) }
    }
  }
}

/** Another project, which holds something under each number that ben's own has, and as many more. */
function otherProject(g, version) {
  let files = Array.from({ length: ITEMS + 3 }, (_, i) => g.photo(`other ${i}`))
  let tropy = open(files, 'else', { version })
  let s = tropy.state()
  let own = {}
  let doc = { state: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Not yours' }] }] } }, text: 'Not yours' }
  let photos = { ...s.photos }
  let into = (p, slice, id) => { photos[p] = { ...photos[p], [slice]: [...photos[p][slice], id] } }
  for (let slice of ['selections', 'notes', 'transcriptions']) own[slice] = {}
  for (let id = 1000; id < 1040; id++) { // its notes, selections and tags have the numbers of ben's
    let p = (id % 5 + 1) * 100 + 1
    let created = new Date(1e12)
    own.notes[id] = { id, photo: p, selection: null, created, ...doc }; into(p, 'notes', id)
    own.selections[id] = { id, photo: p, x: id, y: 1, width: 10, height: 10, angle: 0, notes: [], transcriptions: [], created }; into(p, 'selections', id)
    own.transcriptions[id] = { id, parent: p, text: 'Not yours', created }; into(p, 'transcriptions', id)
  }
  let tags = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [1000 + i, { id: 1000 + i, name: `other ${i}` }]))
  let lists = { 0: { ...s.lists[0], children: Object.keys(tags).map(Number) }, ...Object.fromEntries(Object.values(tags).map(x => [x.id, { ...x, parent: 0, children: [] }])) }
  let items = Object.fromEntries(Object.entries(s.items).map(([id, i]) => [id, { ...i, tags: [1000, 1001], lists: [1000, 1001] }]))
  return { ...s, ...own, photos, tags, lists, items }
}

/** Tropy starts again: what ben has, says and is told. */
async function startsAgain(g, b) {
  let ben = b.start()
  await ben.start(); await ben.background(); await ben.background()
  let now = seen(b.tropy.state())
  g.later()
  await ben.background(); await ben.background()
  await ben.stop()
  return { now, atLast: seen(b.tropy.state()), claims: Object.keys(sharedIn(g.letters).ben || {}), problems: ben.journal.problems(), warnings: ben.warnings }
}

const wholeOf = g => ({ now: g.then, atLast: g.atLast, claims: [], problems: [], warnings: [] })

/** The nth thing asked of the shared folder waits for `answer()`; `reached` when it is asked. `slow`: ms for each. */
function hold(t, folder, n = Infinity, slow = 0) {
  let answer, reach, count = 0
  let wait = new Promise(resolve => { answer = resolve }), reached = new Promise(resolve => { reach = resolve })
  let mocks = ['access', 'copyFile', 'mkdir', 'readdir', 'readFile', 'rename', 'stat', 'utimes', 'writeFile'].map(name => {
    let real = fs.promises[name]
    return t.mock.method(fs.promises, name, async (...args) => {
      let far = args.slice(0, 2).some(x => typeof x === 'string' && x.startsWith(folder))
      if (far && ++count === n) { reach(); await wait }
      if (far && slow) await new Promise(resolve => setTimeout(resolve, slow))
      return real.apply(fs.promises, args)
    })
  })
  return { answer, reached, count: () => count, off: () => mocks.forEach(m => m.mock.restore()) }
}

/** Runs `cut` in the nth change of the store. */
function atChange(tropy, n, cut) {
  let count = 0
  let un = tropy.store.subscribe(() => { if (++count === n) { un(); cut() } })
  return { count: () => count, off: un }
}

/** After the nth change, but not inside it. */
const cutAt = (b, n, how) => atChange(b.tropy, n, () => queueMicrotask(how))

for (let version of [undefined, '1.18']) {
  test(`work that arrives is cut short: nothing is lost, doubled or put elsewhere (Tropy ${version || '1.17'})`, async t => {
    let g = await arriving(t, { version })
    let other = otherProject(g, version)

    if (SLOW) hold(t, g.letters, Infinity, SLOW)
    let first = await g.ben()
    let watch = atChange(first.tropy, 0)
    let room = first.start()
    await room.start()
    let changes = watch.count()
    await room.stop()
    assert.ok(changes > 60, `${changes} changes`)

    let whole = wholeOf(g)
    let end = b => startsAgain(g, b)
    assert.deepEqual(await end(await g.ben()), whole)

    let ways = {
      async 'Troparcel stops, and Tropy stays'(b, ben, n) {
        let stopped
        atChange(b.tropy, n, () => { stopped = ben.stop() })
        await ben.start(); await stopped
      }
    }
    // The command that ran when the project closed: its database has it, or not. Nobody says which.
    for (let saved of [true, false]) {
      let last = `the last command is ${saved ? 'saved' : 'lost'}`
      ways[`Tropy closes, ${last}`] = async (b, ben, n) => {
        let stopped, mine
        cutAt(b, n, () => { mine = b.tropy.close({ saved }); stopped = ben.stop() })
        await ben.start(); await stopped
        await b.tropy.open(mine).opened
      }
      ways[`another project, ${last}`] = async (b, ben, n) => {
        let mine
        let { off } = cutAt(b, n, () => { mine = b.tropy.open(other, { saved }) })
        await ben.start()
        off()
        if (!mine) return ben.stop() // this round had fewer changes than that
        await mine.opened
        await new Promise(resolve => setTimeout(resolve, 2)) // for what may still be on its way
        assert.deepEqual(all(b.tropy.state()), all(other), 'the other project is as it was')
        await b.tropy.open(mine).opened
        await ben.background(); await ben.stop()
      }
      ways[`another project and at once back, ${last}`] = async (b, ben, n) => {
        let back
        cutAt(b, n, () => { let mine = b.tropy.open(other, { saved }); back = mine.opened.then(() => b.tropy.open(mine).opened) })
        await ben.start(); await back
        await ben.background(); await ben.stop()
      }
      ways[`the same project again, ${last}`] = async (b, ben, n) => {
        let again
        cutAt(b, n, () => { again = b.tropy.open(b.tropy.close({ saved })).opened })
        await ben.start(); await again
        await ben.background(); await ben.stop()
      }
    }
    ways['another project, while the database can delete no note'] = async (b, ben, n) => {
      b.tropy.fails = ({ type }) => type === 'note.delete' && 'SQLITE_BUSY'
      atChange(b.tropy, n, () => queueMicrotask(() => { b.tropy.fails = () => null }))
      await ways['another project, the last command is lost'](b, ben, n)
      let expected = ben.warnings.splice(0).filter(m => !/could not save that it is deleted/.test(m))
      assert.deepEqual(expected, [])
    }
    let turn = 0
    for (let [way, cut] of Object.entries(ways)) {
      let from = 1 + turn++ % EVERY
      await t.test(way, async () => {
        for (let n = from; n <= changes; n += EVERY) {
          let b = await g.ben()
          let ben = b.start()
          try {
            await cut(b, ben, n)
            assert.deepEqual([ben.warnings, ben.journal.problems()], [[], []])
            assert.deepEqual(await end(b), whole)
          } catch (err) {
            err.message = `cut at change ${n} of ${changes}: ${err.message}`
            throw err
          }
        }
      })
    }
  })
}

test('the shared folder answers late, and the project is left meanwhile: nothing is lost, doubled or put elsewhere', async t => {
  let g = await arriving(t)
  let other = otherProject(g)
  let settled = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)) }
  /** ben has something to write, too. */
  let begin = async () => {
    let b = await g.ben()
    let { id } = Object.values(b.tropy.state().photos)[0]
    await b.tropy.run('note.create', { text: '<p>From ben</p>', photo: id })
    return b
  }
  let looks // the first questions are the look's, the others the round's
  let ways = {
    async 'another project is opened'(b, ben, drive, round) {
      let mine = b.tropy.open(other)
      await mine.opened
      drive.answer(); await round; await settled()
      assert.deepEqual(all(b.tropy.state()), all(other), 'the other project is as it was')
      await b.tropy.open(mine).opened
      await ben.background(); await ben.stop()
      return startsAgain(g, b)
    },
    async 'another project is opened, and then Tropy quits'(b, ben, drive, round) {
      let mine = b.tropy.open(other)
      await mine.opened
      let stopped = ben.stop()
      await settled()
      drive.answer(); await round; await stopped; await settled()
      assert.deepEqual(all(b.tropy.state()), all(other), 'the other project is as it was')
      await b.tropy.open(mine).opened
      let got = await startsAgain(g, b)
      // Closing may have shared the other project too, from a file of its own: those items are no part of this one's
      let own = items => items.filter(i => !i.tags.includes('other 0'))
      return { ...got, now: own(got.now), atLast: own(got.atLast) }
    },
    async 'Troparcel stops, and starts again'(b, ben, drive, round) {
      let stopped = ben.stop() // Tropy waits for this before it starts another
      await settled()
      drive.answer(); await round; await stopped
      return startsAgain(g, b)
    },
    async 'Tropy quits'(b, ben, drive, round) {
      let mine = b.tropy.close()
      let stopped = ben.stop()
      await settled()
      drive.answer(); await round; await stopped
      await b.tropy.open(mine).opened
      return startsAgain(g, b)
    }
  }
  // Tropy 1.17 closes the project beside the plugin, 1.18 after it
  for (let first of ['project', 'plugin']) {
    ways[`Tropy quits, the ${first} first, and the drive never answers`] = async (b, ben, drive) => {
      let mine = first === 'project' && b.tropy.close()
      t.mock.timers.enable({ apis: ['setTimeout'] })
      let stopped = false
      ben.stop({ isClosing: true }).then(() => { stopped = true })
      for (let s = 0; s < 15 && !stopped; s++) { await settled(); t.mock.timers.tick(1000) }
      await settled()
      t.mock.timers.reset()
      assert.ok(stopped, 'Tropy can close')
      mine = mine || b.tropy.close()
      drive.off(); clearTimeout(ben.silence) // the process ends: the old round does not go on
      await b.tropy.open(mine).opened
      return startsAgain(g, b)
    }
  }
  let b = await begin(), ben = b.start(), drive = hold(t, g.letters)
  let { run } = ben
  ben.run = (...args) => { looks = looks || drive.count(); return run.apply(ben, args) }
  await ben.start(); await ben.stop()
  drive.off()
  let asked = drive.count()
  assert.ok(asked > 10, `asked ${asked} times`)
  let want = await startsAgain(g, await begin())
  assert.deepEqual([want.claims.length, want.problems, want.warnings], [1, [], []])
  want.claims = 1
  for (let [way, leave] of Object.entries(ways)) {
    await t.test(way, async () => {
      // Opened during the look, another project gets a round of its own, as it should
      for (let n = way === 'another project is opened' ? looks + 1 : 1; n <= asked; n++) {
        let b = await begin(), ben = b.start(), drive = hold(t, g.letters, n)
        try {
          let round = ben.start()
          await drive.reached
          let got = await leave(b, ben, drive, round, n)
          assert.deepEqual([ben.warnings, ben.journal.problems()], [[], []])
          assert.deepEqual({ ...got, claims: got.claims.length }, want)
        } catch (err) {
          err.message = `question ${n} of ${asked}: ${err.message}`
          throw err
        } finally { drive.off(); t.mock.timers.reset() }
      }
    })
  }

})

// What works beside the rounds, a few ms at a time (slices.js), needs no drive and must not keep Tropy open either
for (let what of ['earlier rounds are checked', 'the links for the next change are made']) {
  test(`Tropy quits while ${what}, and the drive never answers: it closes, and the next start shares the rest`, async t => {
    let g = await arriving(t), b = await g.ben(), ben = b.start()
    let settled = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)) }
    let { id } = Object.values(b.tropy.state().photos)[0]
    let write = text => b.tropy.run('note.create', { text: `<p>${text}</p>`, photo: id })
    await ben.start(); await write('Shared'); await ben.background(); await ben.background()
    let { sync } = ben
    Object.assign(sync.folder, { wroteAt: 0, nextWrite: Date.now() + 1e6 }) // a large file, written just now
    await write('Waits'); await ben.background()
    assert.ok(sync.parts && sync.folder.waiting)
    let every = pace.every, slow = f => function (...args) { let end = performance.now() + 3; while (performance.now() < end); return f.apply(this, args) }
    pace.every = 1; t.after(() => { pace.every = every })
    let slowed = [[StoreAdapter.prototype, '_buildItemFull'], [Changed.prototype, 'linkItem']].map(([of, name]) => t.mock.method(of, name, slow(of[name])))

    t.mock.timers.enable({ apis: ['setTimeout'] })
    let isBusy, drive
    if (what.includes('checked')) {
      Object.assign(ben, { still: b.tropy.state(), stillSince: 0, checkAt: 0, debounce: null })
      ben.check(); await settled()
      drive = hold(t, g.letters, 1)
      isBusy = () => ben.checking
    } else {
      sync.folder.nextWrite = 0
      let reached = new Promise(resolve => { // the round has planned everything, and writes
        let mock = t.mock.method(fs.promises, 'writeFile', () => { resolve(); return new Promise(() => {}) })
        drive = { off: () => mock.mock.restore() }
      })
      ben.share().catch(() => {}); await reached
      isBusy = () => !!sync.changed.linking
    }
    t.mock.timers.tick(20); await settled()
    assert.ok(isBusy(), 'it is in the middle of it')
    let stopped = false
    ben.stop({ isClosing: true }).then(() => { stopped = true })
    let s = 0
    for (; s < 15 && !stopped; s++) { await settled(); t.mock.timers.tick(1000) }
    await settled()
    assert.ok(stopped && s >= 10, `Tropy can close, after ${s} s`)
    assert.equal(ben.checking, false)
    t.mock.timers.reset(); slowed.forEach(m => m.mock.restore())
    let mine = b.tropy.close()
    drive.off(); clearTimeout(ben.silence); clearTimeout(ben.turn) // the process ends: the old round does not go on
    await b.tropy.open(mine).opened
    let got = await startsAgain(g, b)
    assert.match(JSON.stringify(sharedIn(g.letters).ben), /Shared.*Waits|Waits.*Shared/)
    assert.deepEqual([got.claims.length, got.problems, got.warnings, ben.warnings], [2, [], [], []])
  })
}

test('only when Tropy closes is a silent drive given up: a round that is left could write over the work of the next one', async t => {
  let g = await arriving(t)
  for (let isUnloading of [undefined, true]) {
    let { tropy } = await g.ben()
    let window = { store: tropy.store }
    let logger = { info() {}, debug() {}, warn() {}, error() {} }
    let plugin = new TroparcelPlugin({ connection: `troparcel://file${g.letters}`, userId: 'ben', dataDir: path.join(g.letters, '../home-ben'), autoSync: false }, { logger, window })
    let drive = hold(t, g.letters, 3)
    let starting = plugin.startBackgroundSync()
    await drive.reached
    t.mock.timers.enable({ apis: ['setTimeout'] })
    window.isUnloading = isUnloading // as Tropy does before it unloads the plugins to close, and not to load them again
    let ended = false
    let unloading = plugin.unload().then(() => { ended = true })
    for (let s = 0; s < 60; s++) { await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(1000) }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ended, !!isUnloading)
    t.mock.timers.reset()
    drive.answer(); await unloading; await starting
    drive.off()
  }
})

test('closing waits for a command that Tropy runs, however long, and then no longer than for any silent drive', async t => {
  let g = await arriving(t)
  let b = await g.ben(), ben = b.start()
  let pass = async s => { for (; s; s--) { for (let i = 0; i < 9; i++) await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(1000) } }
  ben.queue = new Promise(() => {}) // a round that the drive holds up as soon as Tropy is done
  let isDone = false, stopped = false
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let command = ben.adapter._command({ type: 'nav.update', payload: {} }, () => isDone, { timeout: 1e6 })
  ben.stop({ isClosing: true }).then(() => { stopped = true })
  await pass(60)
  assert.ok(!stopped, 'the record must say what the command did')
  isDone = true
  b.tropy.store.dispatch({ type: 'nav.update', payload: {} }); await command
  await pass(11)
  assert.ok(stopped)
  t.mock.timers.reset()
})

test('“share now” while the project closes during the write: they are told to try again, and nothing is called a problem or done', async t => {
  let g = await arriving(t)
  for (let leave of ['open', 'close']) {
    let b = await g.ben()
    let ben = b.start({ sharePhotos: false })
    await ben.start(); await ben.background()
    await b.tropy.run('note.create', { text: '<p>From ben</p>', photo: Object.values(b.tropy.state().photos)[0].id })
    let answer, reach
    let wait = new Promise(resolve => { answer = resolve }), reached = new Promise(resolve => { reach = resolve })
    let { writeFile } = fs.promises
    let mock = t.mock.method(fs.promises, 'writeFile', async (...args) => { reach(); await wait; return writeFile(...args) })
    let asked = ben.share()
    asked.catch(() => {})
    await reached
    let mine = leave === 'open' ? b.tropy.open(otherProject(g)) : b.tropy.close()
    await mine.opened
    answer()
    await assert.rejects(asked, /still opening, or closing/)
    mock.mock.restore()
    await ben.stop()
    assert.deepEqual([ben.journal.problems(), ben.warnings], [[], []])
    assert.equal(Object.keys(sharedIn(g.letters).ben).length, 1, 'what the drive took is there')
  }
})

test('another project of the same person in the same room starts clean, and gets only what is for it', async t => {
  let g = await arriving(t)
  let other = otherProject(g)
  let options = { sharePhotos: false }
  /** What ben's file for a project says, without the names it made up. */
  let says = project => {
    let file = fs.readdirSync(g.letters).find(f => f.startsWith(`ben~${project}`))
    let { entries } = unpack(fs.readFileSync(path.join(g.letters, file)), null).data
    return Object.entries(entries).map(([key, e]) => `${key.replace(/-[0-9a-f-]{36}/, '')} ${JSON.stringify({ ...e.v, on: undefined })}`).sort()
  }
  let alone = await g.ben()
  await alone.tropy.open(other).opened
  let ben = alone.start(options)
  await ben.start(); await ben.stop()
  let want = says('else')
  assert.ok(want.length > 100)

  let b = await g.ben()
  ben = b.start(options)
  let mine
  cutAt(b, 20, () => { mine = b.tropy.open(other) })
  await ben.start(); await mine.opened
  await ben.background(); await ben.background()
  assert.deepEqual(says('else'), want)
  assert.deepEqual(all(b.tropy.state()), all(other))
  await ben.stop() // with the other one open: the first one's record must not take its time from it
  await b.tropy.open(mine).opened
  ben = b.start(options)
  await ben.start(); await ben.background()
  assert.deepEqual([ben.journal.problems(), ben.warnings], [[], []])
  assert.deepEqual(says('mine'), [])
  await ben.stop()
})

for (let version of [undefined, '1.18']) {
  test(`another project, and then the first again, is in step as soon as Tropy has loaded it (Tropy ${version || '1.17'})`, async t => {
    let g = await arriving(t, { version })
    let b = await g.ben()
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }) // no pause ends, and no poll comes
    let ben = b.start({ autoSync: true, sharePhotos: false })
    await ben.start()
    let looks = [], { background } = ben
    ben.background = (...how) => { looks.push(Object.keys(b.tropy.state().items).length); return background.apply(ben, how) }
    let isInStep = async id => {
      for (let end = performance.now() + 5000; performance.now() < end; await new Promise(r => setImmediate(r))) {
        if (ben.sync?.folder.me === `ben~${id}` && ben.seen) return true
      }
      return false
    }
    let mine = b.tropy.open(otherProject(g, version)); await mine.opened
    assert.ok(await isInStep('else'))
    g.later()
    await b.tropy.open(mine).opened
    assert.ok(await isInStep('mine'))
    let whole = g.atLast.filter(item => seen(mine).some(i => i.photos[0].checksum === item.photos[0].checksum))
    assert.deepEqual(seen(b.tropy.state()).map(i => [i.fields, i.photos[0].notes]), whole.map(i => [i.fields, i.photos[0].notes]))
    await b.tropy.run('tag.create', { name: 'Mine', items: [1] })
    assert.deepEqual(looks, [ITEMS + 3, ITEMS], 'one look for each, once all of it is there; and an edit waits for its pause')
    t.mock.timers.reset()
    await ben.stop()
    assert.deepEqual([ben.journal.problems(), ben.warnings], [[], []])
  })
}

test('while Tropy opens another project, no round runs: it has no name yet, and nothing in it', async t => {
  let g = await arriving(t)
  let b = await g.ben()
  let ben = b.start()
  await ben.start(); await ben.background()
  let files = fs.readdirSync(g.letters)
  let { opened } = b.tropy.open(otherProject(g))
  await assert.rejects(ben.share(), /still opening, or closing/)
  await ben.background()
  await opened; await ben.background(); await ben.stop()
  assert.deepEqual(fs.readdirSync(g.letters).filter(f => !f.startsWith('ben~else')), files)
})

test('what someone asks for on the setup page as the project closes: they are told to try again, and nothing is called a problem', async t => {
  let g = await arriving(t)
  for (let ask of ['share', 'receive']) {
    let b = await g.ben()
    let ben = b.start()
    let asked
    cutAt(b, 5, () => { asked = ben[ask](); b.tropy.close() })
    await ben.start()
    await assert.rejects(asked, /still opening, or closing/)
    assert.deepEqual([ben.journal.problems(), ben.warnings], [[], []])
    await ben.stop()
  }
})

test('a choice between two titles made after another project was opened changes neither', async t => {
  let g = await arriving(t)
  let b = await g.ben()
  let ben = b.start()
  await ben.start(); await ben.background()
  let place = `i:${Object.values(b.tropy.state().photos)[0].checksum}`
  let differs = { key: `field ${place} ${DC}title`, v: { text: 'Theirs', type }, by: 'ada~x', at: 9 }
  ben.sync.differences = [differs]
  let other = otherProject(g)
  let mine = b.tropy.open(other)
  await mine.opened
  for (let choice of ['mine', 'theirs']) await assert.rejects(ben.resolveConflict(differs.key, choice), /still opening, or closing/)
  assert.deepEqual(all(b.tropy.state()), all(other))
  await ben.stop()
})

test('Tropy quits during the first round: the plugin lets it close, and logs nothing', async t => {
  let g = await arriving(t)
  let { tropy } = await g.ben()
  let warnings = []
  let logger = { info() {}, debug() {}, warn: m => warnings.push(m), error: m => warnings.push(m) }
  let plugin = new TroparcelPlugin({ connection: `troparcel://file${g.letters}`, userId: 'ben', dataDir: path.join(g.letters, '../home-ben'), autoSync: false }, { logger, window: { store: tropy.store } })
  let closed
  cutAt({ tropy }, 5, () => { closed = plugin.unload(); tropy.close() })
  await plugin.startBackgroundSync(); await closed
  assert.deepEqual([warnings, plugin.journal.problems()], [[], []])
})
