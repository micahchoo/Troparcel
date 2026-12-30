'use strict'

/** Photos that travel with a room: what is read from the shared folder, and when. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { FolderRoom } = require('../../src/folder-room/room')
const { RoomKey, Signer } = require('../../src/folder-room/keys')
const { unpack } = require('../../src/folder-room/member-file')
const { finish } = require('../../src/folder-room/slices')

const KEY = RoomKey.generate()

/** A photo per name, each a file on this computer. */
function group(t, { roomKey = null } = {}) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-photos-'))
  let folder = path.join(dir, 'letters')
  fs.mkdirSync(folder)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let warnings = []
  let logger = { info() {}, debug() {}, warn: m => warnings.push(m), error: m => warnings.push(m) }
  let rk = roomKey && new RoomKey(roomKey)
  let photo = (name, { bytes = Buffer.from(`the photo called ${name}`) } = {}) => {
    let file = path.join(dir, `${name}.jpg`)
    fs.writeFileSync(file, bytes)
    let md5 = crypto.createHash('md5').update(bytes).digest('hex')
    return { name, bytes, file, md5, shared: path.join(folder, 'photos', rk ? rk.photoName(md5) : md5) }
  }
  /** A member whose items hold these photos; rounds only when told. */
  let join = (userId, items = [], { version, ...options } = {}) => {
    let tropy = fakeTropy({}, { version })
    items.forEach((photos, i) => {
      let { photos: ids } = seedItem(tropy, { id: i + 1, photos: photos.map(p => p.md5) })
      let s = tropy.state()
      tropy.replace({ ...s, photos: { ...s.photos, ...Object.fromEntries(ids.map((id, j) => [id, { ...s.photos[id], path: photos[j].file, filename: `${photos[j].name}.jpg`, protocol: 'file', size: photos[j].bytes.length, page: photos[j].page ?? s.photos[id].page }])) } })
    })
    let open = () => new FolderRoom({ syncDir: folder, roomKey, sharePhotos: true, userId, dataDir: path.join(dir, `home-${userId}`), syncMode: 'auto', autoSync: false, ...options }, logger, tropy.store)
    let m = {
      tropy, room: open(), start: () => m.room.start(), sync: () => m.room.background(),
      reopen() { m.room = open() },
      restart() { m.reopen(); return m.start() },
      items: () => Object.keys(tropy.state().items).length,
      note: html => tropy.store.dispatch({ type: 'note.create', payload: { text: html, photo: 101 }, meta: { cmd: 'project' } }),
      waiting: () => m.room.dashboardStatus().photosWaiting,
      /** How many whole rounds the looks of so many seconds take, one every 5 seconds. */
      async looks(seconds) {
        let ran = 0
        let { sync } = m.room, { round } = sync
        sync.round = (...args) => { ran++; return round.apply(sync, args) }
        for (let s = 0; s < seconds; s += 5) { t.mock.timers.tick(5000); await m.room.background({ polled: true }) }
        sync.round = round
        return ran
      }
    }
    return m
  }
  /** Runs `work(file)` before the nth photo is copied out of, or into, the folder. */
  let beforeCopy = work => {
    let n = 0
    for (let name of ['readFile', 'copyFile']) {
      let real = fs.promises[name]
      let reads = p => roomKey && name === 'readFile' && p.endsWith('.jpg') // an original, to seal
      t.mock.method(fs.promises, name, async (p, ...rest) => {
        if (p.startsWith(path.join(folder, 'photos')) || String(rest[0]).startsWith(folder) || reads(p)) await work(++n, p)
        return real.call(fs.promises, p, ...rest)
      })
    }
  }
  /** The entries of the only member's file, or null. */
  let shared = () => {
    let name = fs.readdirSync(folder).find(n => /\.(troparcel|sealed)$/.test(n))
    return name ? Object.values(unpack(fs.readFileSync(path.join(folder, name)), rk).data.entries) : null
  }
  /** What is read, or asked one file at a time, from the folder's photos from now on. */
  let watch = () => {
    let seen = []
    for (let [on, name] of [[fs.promises, 'readFile'], [fs.promises, 'access'], [fs.promises, 'copyFile'], [fs, 'existsSync'], [fs, 'statSync']]) {
      let real = on[name]
      t.mock.method(on, name, (p, ...rest) => {
        if ([p, rest[0]].some(x => typeof x === 'string' && x.startsWith(path.join(folder, 'photos') + path.sep))) seen.push(name)
        return real.call(on, p, ...rest)
      })
    }
    return seen
  }
  return { dir, folder, warnings, photo, join, watch, beforeCopy, shared }
}

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: a photo that is half here is read again only when it changed`, async t => {
    let g = group(t, { roomKey })
    let [a, b, c] = ['a', 'b', 'c'].map(g.photo)
    await g.join('ada', [[a], [b, c]]).start()
    let whole = new Map([a, b, c].map(p => [p, fs.readFileSync(p.shared)]))
    fs.writeFileSync(a.shared, whole.get(a).subarray(0, 9)) // the sync app is half done
    fs.rmSync(b.shared)
    let ben = g.join('ben')
    await ben.start()
    assert.deepEqual([ben.items(), ben.waiting()], [0, 2])

    let seen = g.watch()
    await ben.sync(); await ben.sync()
    ben.tropy.replace({ ...ben.tropy.state(), tags: { 1: { id: 1, name: 'evidence' } } }) // a round for another reason
    await ben.sync()
    assert.deepEqual(seen, [])
    assert.equal(ben.waiting(), 2)

    fs.writeFileSync(a.shared, whole.get(a).subarray(0, 12))
    await ben.sync()
    assert.deepEqual([ben.items(), ben.waiting()], [0, 2])
    fs.writeFileSync(a.shared, whole.get(a))
    await ben.sync()
    assert.deepEqual([ben.items(), ben.waiting()], [1, 1])
    fs.writeFileSync(b.shared, whole.get(b))
    await ben.sync()
    assert.deepEqual([ben.items(), ben.waiting()], [2, 0])
    assert.deepEqual(g.warnings, [])
  })
}

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: while a large scan is checked, sealed or opened, Tropy’s window gets its turns`, async t => {
    let g = group(t, { roomKey })
    let scan = g.photo('scan', { bytes: Buffer.alloc(64 * 1024 * 1024, 'a large scan') })
    let turns = null // since the scan was read: how often a timer ran
    let seen = []
    let { readFile } = fs.promises
    t.mock.method(fs.promises, 'readFile', async (file, ...rest) => {
      let bytes = await readFile(file, ...rest)
      if (bytes.length >= scan.bytes.length) { turns = 0; setTimeout(() => turns++) }
      return bytes
    })
    for (let name of ['mkdir', 'writeFile']) { // what comes after the work on it
      let real = fs.promises[name]
      t.mock.method(fs.promises, name, (...args) => {
        if (turns !== null) seen.push(turns)
        turns = null
        return real.apply(fs.promises, args)
      })
    }
    await g.join('ada', [[scan]]).start() // an open room copies it, and reads nothing
    let ben = g.join('ben')
    await ben.start()
    assert.equal(ben.items(), 1)
    assert.deepEqual(seen, roomKey ? [1, 1] : [1])
  })
}

test('a photo completed without a new size or time arrives all the same, a minute later', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let a = g.photo('a')
  await g.join('ada', [[a]]).start()
  // The sync app made the file at its full size, and has yet to fill it
  let time = new Date(2020, 1, 1)
  let put = bytes => { fs.writeFileSync(a.shared, bytes); fs.utimesSync(a.shared, time, time) }
  put(Buffer.alloc(a.bytes.length))
  let ben = g.join('ben')
  await ben.start()
  put(a.bytes)
  await ben.sync()
  t.mock.timers.tick(60 * 1000)
  await ben.sync()
  assert.equal(ben.items(), 1)
})

test('a photo that is completed just as it is read arrives with the next look', async t => {
  let g = group(t)
  let a = g.photo('a')
  await g.join('ada', [[a]]).start()
  fs.writeFileSync(a.shared, a.bytes.subarray(0, 9))
  let { readFile } = fs.promises
  t.mock.method(fs.promises, 'readFile', async (file, ...rest) => {
    let bytes = await readFile(file, ...rest)
    if (file === a.shared) fs.writeFileSync(a.shared, a.bytes)
    return bytes
  })
  let ben = g.join('ben')
  await ben.start()
  assert.equal(ben.items(), 0)
  await ben.sync()
  assert.equal(ben.items(), 1)
})

test('of several items whose photos are missing, whichever comes first is taken', async t => {
  let g = group(t)
  let photos = ['a', 'b', 'c'].map(g.photo)
  await g.join('ada', photos.map(p => [p])).start()
  for (let p of photos) fs.rmSync(p.shared)
  let ben = g.join('ben')
  await ben.start()
  assert.deepEqual([ben.items(), ben.waiting()], [0, 3])
  for (let [i, p] of [photos[2], photos[0], photos[1]].entries()) {
    fs.writeFileSync(p.shared, p.bytes)
    await ben.sync()
    assert.deepEqual([ben.items(), ben.waiting()], [i + 1, 2 - i])
  }
})

test('photos already in the folder are not asked for one by one, nor copied again', async t => {
  let g = group(t)
  let ada = g.join('ada', ['a', 'b', 'c'].map(n => [g.photo(n)]))
  await ada.start()
  let seen = g.watch()
  await ada.restart()
  assert.deepEqual(seen, [])
  let d = g.photo('d')
  seedItem(ada.tropy, { id: 9, photos: [d.md5] })
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, photos: { ...s.photos, 901: { ...s.photos[901], path: d.file } } })
  await ada.sync()
  assert.deepEqual(fs.readFileSync(d.shared), d.bytes)
  assert.deepEqual(g.warnings, [])
})

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: notes are shared before photos, and the first item arrives before the last photo`, async t => {
    let g = group(t, { roomKey })
    let photos = ['a', 'b', 'c'].map(g.photo)
    let ada = g.join('ada', photos.map(p => [p]))
    ada.note('<p>Read the postmark</p>')
    await isDone(() => ada.tropy.notes().length)
    let ben = g.join('ben')
    let atFirst, atLast
    g.beforeCopy(n => {
      if (n === 1) atFirst = g.shared()
      if (n === 6) atLast = ben.items()
    })
    await ada.start()
    assert.ok(atFirst && atFirst.some(e => /postmark/.test(e.v.html)))
    await ben.start()
    assert.ok(atLast > 0, `${atLast} items`)
    assert.equal(ben.items(), 3)
    assert.deepEqual(g.warnings, [])
  })
}

/** Each photo takes `ms`, by the clock that Troparcel reads. */
const slowly = (t, g, ms, work = () => {}) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  g.beforeCopy(async (n, file) => { t.mock.timers.tick(ms); await work(n, file) })
}
/** What this member's file says, in an open room. */
const entriesOf = (g, member) => {
  let name = fs.readdirSync(g.folder).find(n => n.startsWith(member) && n.endsWith('.troparcel'))
  return name ? Object.values(unpack(fs.readFileSync(path.join(g.folder, name))).data.entries) : []
}
/** The photos that this member's computer keeps: file name → bytes. */
const keptBy = (g, member) => {
  let dir = path.join(g.dir, `home-${member}`, 'photos', 'letters')
  return new Map((fs.existsSync(dir) ? fs.readdirSync(dir) : []).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]))
}
const isDone = async check => { while (!check()) await new Promise(r => setTimeout(r, 5)) }

test('a note written while many photos are copied does not wait for them, either way', { timeout: 10000 }, async t => {
  let g = group(t)
  let photos = ['a', 'b', 'c', 'd'].map(g.photo)
  let auto = { autoSync: true, localDebounce: 5, filePollInterval: 60000 }
  let ada = g.join('ada', photos.map(p => [p]), auto)
  let ben = g.join('ben', [], auto)
  let sent, got
  slowly(t, g, 6000, n => {
    if (n === 1) ada.note('<p>Read the postmark</p>')
    if (n === 4) sent = g.shared().some(e => /postmark/.test(e.v.html))
    if (n === 8) got = ben.tropy.notes().length
  })
  await ada.start()
  await isDone(() => photos.every(p => fs.existsSync(p.shared)))
  await ada.room.stop()
  assert.equal(sent, true)
  await ben.start()
  await isDone(() => ben.items() === 4)
  await ben.room.stop()
  assert.equal(got, 1)
  let said = ben.room.journal.recent().map(e => e.text)
  assert.equal(said.length, 1, said.join('; '))
  assert.match(said[0], /^ada added 4 items and .*note/)
  assert.deepEqual(g.warnings, [])
})

test('sharing or receiving because someone asked ends when the photos are there', async t => {
  let g = group(t)
  let photos = ['a', 'b', 'c'].map(g.photo)
  let ada = g.join('ada', photos.map(p => [p]), { syncMode: 'pull' })
  let ben = g.join('ben', [], { syncMode: 'review' })
  slowly(t, g, 6000)
  await ada.start(); await ben.start()
  await ada.room.share()
  assert.ok(photos.every(p => fs.existsSync(p.shared)))
  await ben.room.receive()
  assert.equal(ben.items(), 3)
})

test('closing Tropy ends the copying after the photo in hand; the next start goes on', async t => {
  let g = group(t)
  let photos = ['a', 'b', 'c'].map(g.photo)
  let ada = g.join('ada', photos.map(p => [p]))
  let stopped
  g.beforeCopy(n => { if (n === 1) stopped = ada.room.stop() })
  await ada.start(); await stopped
  assert.deepEqual(fs.readdirSync(path.join(g.folder, 'photos')), [photos[0].md5])
  await ada.restart()
  assert.deepEqual(photos.map(p => fs.readFileSync(p.shared)), photos.map(p => p.bytes))

  let ben = g.join('ben')
  t.mock.restoreAll()
  g.beforeCopy(n => { if (n === 1) stopped = ben.room.stop() })
  await ben.start(); await stopped
  assert.equal(ben.items(), 1)
  await ben.restart()
  assert.equal(ben.items(), 3)
})

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: Tropy closes though the drive never answers while a photo is sent; the next start sends it whole`, async t => {
    let g = group(t, { roomKey })
    let photos = ['a', 'b', 'c'].map(g.photo)
    let ada = g.join('ada', photos.map(p => [p]))
    let name = roomKey ? 'writeFile' : 'copyFile', real = fs.promises[name], held = []
    t.mock.method(fs.promises, name, async (...args) => {
      let part = args.find(x => String(x).endsWith('.part'))
      if (!part || !fs.existsSync(photos[0].shared)) return real.apply(fs.promises, args)
      fs.writeFileSync(part, 'half') // of the second photo
      return new Promise((resolve, reject) => held.push(reject))
    })
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }) // now: a timer of the real clock would keep the test alive
    let started = ada.start()
    while (!held.length) await new Promise(resolve => setImmediate(resolve))
    let stopped = false
    ada.room.stop({ isClosing: true }).then(() => { stopped = true })
    let pass = async s => { for (; s; s--) { for (let i = 0; i < 9; i++) await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(1000) } }
    await pass(9)
    assert.ok(!stopped, 'a slow drive has time to end the photo in hand')
    await pass(3)
    assert.ok(stopped)
    t.mock.timers.reset(); t.mock.restoreAll()

    await ada.restart(); await ada.sync()
    let ben = g.join('ben')
    await ben.start(); await ben.sync()
    assert.deepEqual([ben.items(), ben.waiting()], [3, 0])
    assert.deepEqual(fs.readdirSync(path.join(g.folder, 'photos')).sort(), photos.map(p => path.basename(p.shared)).sort())
    assert.deepEqual(g.warnings, [])
    for (let end of held) end(new Error('the old process is gone')) // here it is the same one, and the next test copies, too
    await started
  })
}

test('a folder that drops out while photos are copied gets the rest when it is back', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let photos = ['a', 'b', 'c'].map(g.photo)
  let away = `${g.folder}-away`
  let ada = g.join('ada', photos.map(p => [p]))
  let drop = 2
  g.beforeCopy(n => { if (n === drop) fs.renameSync(g.folder, away) })
  await ada.start()
  await ada.sync()
  assert.equal(fs.existsSync(g.folder), false, 'no plain folder takes the place of the drive')
  assert.equal(ada.room.getStatus().state, 'offline')
  fs.renameSync(away, g.folder)
  await ada.sync()
  assert.deepEqual(photos.map(p => fs.readFileSync(p.shared)), photos.map(p => p.bytes))

  let ben = g.join('ben')
  drop = 7 // the second that ben reads
  await ben.start()
  assert.equal(ben.items(), 1)
  await ben.sync()
  fs.renameSync(away, g.folder)
  t.mock.timers.tick(5000)
  await ben.sync()
  assert.equal(ben.items(), 3)
})

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: a PDF travels once, with all its pages, and each note is on its own page`, async t => {
    let g = group(t, { roomKey })
    let [pdf, a, b] = ['pdf', 'a', 'b'].map(g.photo)
    let ada = g.join('ada', [[a], [pdf, pdf, pdf], [b]])
    let copies = 0
    g.beforeCopy((n, p) => { if (p === pdf.file || p === pdf.shared) copies++ })
    let write = (m, text, photo) => m.tropy.store.dispatch({ type: 'note.create', payload: { text: `<p>${text}</p>`, photo }, meta: { cmd: 'project' } })
    for (let page of [0, 1, 2]) write(ada, `page ${page}`, 201 + page)
    await isDone(() => ada.tropy.notes().length === 3)
    await ada.start()
    let ben = g.join('ben')
    await ben.start(); await ben.sync()

    let pages = m => {
      let { items, photos, notes } = m.tropy.state()
      let item = Object.values(items).find(i => photos[i.photos[0]].checksum === pdf.md5)
      return item.photos.map(id => [photos[id].page, ...photos[id].notes.map(n => notes[n].text)])
    }
    assert.equal(ben.items(), 3)
    assert.deepEqual(pages(ben), [0, 1, 2].map(n => [n, `page ${n}— ada`]))
    assert.equal(copies, 2, 'once into the folder, once out of it')
    let page3 = Object.values(ben.tropy.state().photos).find(p => p.page === 2)
    write(ben, 'an answer', page3.id)
    await isDone(() => ben.tropy.notes().length === 4)
    await ben.sync(); await ada.sync()
    assert.deepEqual(pages(ada), [[0, 'page 0'], [1, 'page 1'], [2, 'page 2', 'an answer— ben']])
    assert.deepEqual(fs.readdirSync(path.join(g.folder, 'photos')).length, 3)
  })
}

/** Each page a member has: its item's number, its title, and what is written on it. */
function pagesOf(m) {
  let { items, photos, notes, metadata } = m.tropy.state()
  return Object.values(photos).sort((a, b) => a.page - b.page || a.item - b.item)
    .map(p => [p.page, Object.keys(items).indexOf(String(p.item)), (metadata[p.item] || {})[TITLE]?.text, ...p.notes.map(n => notes[n].text)])
}
const TITLE = 'http://purl.org/dc/elements/1.1/title'
const split = pdf => [0, 1, 2].map(page => [{ ...pdf, page }])
async function describe(m, photoOf) {
  for (let n of [0, 1, 2]) {
    let photo = photoOf(n)
    m.tropy.store.dispatch({ type: 'note.create', payload: { text: `<p>on page ${n}</p>`, photo }, meta: { cmd: 'project' } })
    await isDone(() => m.tropy.notes().length === n + 1)
  }
}

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: a PDF split into an item per page arrives as those items`, async t => {
    let g = group(t, { roomKey })
    let pdf = g.photo('pdf')
    let ada = g.join('ada', split(pdf))
    await describe(ada, n => (n + 1) * 100 + 1)
    let titles = Object.fromEntries([1, 2, 3].map(id => [id, { id, [TITLE]: { text: `Letter ${id}`, type: 'http://www.w3.org/2001/XMLSchema#string' } }]))
    ada.tropy.replace({ ...ada.tropy.state(), metadata: { ...ada.tropy.state().metadata, ...titles } })
    await ada.start()
    let ben = g.join('ben')
    await ben.start(); await ben.sync(); await ben.sync()
    let all = by => [0, 1, 2].map(n => [n, n, `Letter ${n + 1}`, `on page ${n}${by}`])
    assert.deepEqual(pagesOf(ben), all('— ada'))
    assert.equal(ben.waiting(), 0)
    // And nobody gets them twice, or another's back
    await ada.sync(); await ben.restart(); await ben.sync(); await ada.sync()
    assert.deepEqual([pagesOf(ada), pagesOf(ben)], [all(''), all('— ada')])
    assert.equal(fs.readdirSync(path.join(g.folder, 'photos')).length, 1)
  })
}

test('one member split a PDF and another did not: each keeps their items, and notes find their page', async t => {
  for (let first of ['split', 'whole']) {
    let g = group(t)
    let pdf = g.photo('pdf')
    let ada = g.join('ada', split(pdf))
    let ben = g.join('ben', [[pdf, pdf, pdf]])
    await describe(ada, n => (n + 1) * 100 + 1)
    for (let m of first === 'split' ? [ada, ben] : [ben, ada]) await m.start()
    ben.tropy.store.dispatch({ type: 'note.create', payload: { text: '<p>an answer</p>', photo: 103 }, meta: { cmd: 'project' } })
    await isDone(() => ben.tropy.notes().some(n => n.text === 'an answer'))
    for (let i = 0; i < 3; i++) { await ben.sync(); await ada.sync() }
    let notes = m => pagesOf(m).map(([page, item, , ...texts]) => [page, item, ...texts.sort()])
    assert.deepEqual(notes(ada), [[0, 0, 'on page 0'], [1, 1, 'on page 1'], [2, 2, 'an answer— ben', 'on page 2']], first)
    assert.deepEqual(notes(ben), [[0, 0, 'on page 0— ada'], [1, 0, 'on page 1— ada'], [2, 0, 'an answer', 'on page 2— ada']], first)
  }
})

test('a new member whose Tropy is still loading its templates gets the first item with the first round', async t => {
  let g = group(t)
  await g.join('ada', [[g.photo('a')]]).start()
  let ben = g.join('ben')
  let { ontology } = ben.tropy.state()
  ben.tropy.replace({ ...ben.tropy.state(), ontology: { template: {} } })
  let started = ben.start()
  await new Promise(r => setTimeout(r, 20))
  ben.tropy.replace({ ...ben.tropy.state(), ontology })
  await started
  assert.equal(ben.items(), 1)
})

/**
 * Rounds in which Tropy is killed at the `n`th thing they do, in Tropy or to a
 * file, and that thing is half done. Nothing happens from then on, until Tropy
 * starts again. Returns whether it came to that.
 */
async function killed(m, n) {
  let dead = false
  let count = 0
  let undo = []
  let mortal = (on, name, half) => {
    let real = on[name]
    undo.push(() => { on[name] = real })
    on[name] = (...args) => {
      if (!dead && ++count < n) return real.apply(on, args)
      if (!dead) half(real.bind(on), ...args)
      dead = true
      throw new Error('killed')
    }
  }
  let cut = body => body.slice(0, body.length >> 1)
  // Tropy imports one item after another, each in its own transaction
  mortal(m.tropy.store, 'dispatch', (real, a) => { if (a.type === 'item.import') real({ ...a, payload: { ...a.payload, data: cut(a.payload.data) } }) })
  for (let name of ['writeFileSync', 'appendFileSync']) mortal(fs, name, (real, to, body, o) => real(to, cut(body), o))
  mortal(fs, 'renameSync', () => {})
  mortal(fs.promises, 'writeFile', (_, to, body) => { fs.closeSync(fs.openSync(to, 'w')); fs.truncateSync(to, body.length >> 1) })
  mortal(fs.promises, 'copyFile', (_, from, to) => fs.cpSync(__filename, to))
  for (let name of ['rename', 'rm', 'mkdir']) mortal(fs.promises, name, () => {})
  try {
    await m.start().catch(() => {})
    for (let i = 0; i < 8 && !dead; i++) await m.sync()
  } finally { for (let back of undo) back() }
  await new Promise(r => setTimeout(r, 5))
  return dead
}

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) for (let who of ['sends', 'joins', 'is put back from a backup']) {
  test(`${kind} room: Tropy killed at any moment while a member ${who} loses nothing, and makes nothing twice`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let moments = 0
    for (let n = 1, more = true; more; n++) {
      let g = group(t, { roomKey })
      let photos = ['a', 'b', 'c', 'd', 'e'].map(g.photo)
      let ada = g.join('ada', photos.slice(0, 4).map(p => [p]))
      let ben = g.join('ben', [[photos[4]]])
      let write = (m, text, photo) => m.tropy.store.dispatch({ type: 'note.create', payload: { text: `<p>${text}</p>`, photo }, meta: { cmd: 'project' } })
      for (let i = 0; i < 4; i++) write(ada, `on ${i}`, (i + 1) * 100 + 1)
      write(ben, 'mine', 101)
      await isDone(() => ada.tropy.notes().length === 4 && ben.tropy.notes().length)
      let settle = async () => { for (let i = 0; i < 6; i++) for (let m of [ada, ben]) { t.mock.timers.tick(5000); await m.sync() } }
      let victim = who === 'sends' ? ada : ben
      for (let me of ['ada', 'ben']) Signer.load(path.join(g.dir, `home-${me}`, 'keys'), me) // not killed while it makes its key
      let backup = { ...structuredClone(ben.tropy.state()), qr: ben.tropy.state().qr }
      if (who !== 'sends') await ada.start()
      if (who.startsWith('is put back')) {
        await ben.start(); await settle(); await ben.room.stop()
        t.mock.timers.tick(3600000)
        ben.tropy.replace(backup)
        ben.reopen()
      }
      // Every photo takes 6 seconds: a turn ends after one or two, and other rounds come between
      let slow = ['copyFile', 'readFile'].map(name => {
        let real = fs.promises[name]
        fs.promises[name] = (...args) => { t.mock.timers.tick(6000); return real.apply(fs.promises, args) }
        return () => { fs.promises[name] = real }
      })
      more = await killed(victim, n)
      for (let back of slow) back()
      if (more) moments++
      if (who !== 'sends') { // what the author does before Tropy starts again
        ada.tropy.edit(ada.tropy.notes().find(q => q.text === 'on 0').id, '<p>on 0, again</p>')
        await ada.sync()
      }
      let texts = ['on 0', 'on 1', 'on 2', 'on 3']
      if (who !== 'sends') texts[0] = 'on 0, again'
      if (more) await victim.restart()
      await (victim === ada ? ben : ada).start()
      await settle()

      let at = `killed at ${n}; ${g.warnings.join("; ")}`
      let notes = m => m.tropy.notes().map(q => q.text).sort()
      assert.deepEqual([ada.items(), ben.items()], [5, 5], at)
      assert.deepEqual(notes(ada), ['mine— ben', ...texts].sort(), at)
      assert.deepEqual(notes(ben), ['mine', ...texts.map(x => `${x}— ada`)].sort(), at)
      let rk = roomKey && new RoomKey(roomKey)
      for (let p of photos) assert.deepEqual(rk ? finish(rk.openPhoto(fs.readFileSync(p.shared))) : fs.readFileSync(p.shared), p.bytes, at)
      assert.equal(fs.readdirSync(path.join(g.folder, 'photos')).length, 5, at)
    }
    assert.ok(moments > 10, `${moments} moments`)
  })
}

test('photos that wait need no whole rounds, and are not forgotten though nobody edits anything', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let [a, b, c, d] = ['a', 'b', 'c', 'd'].map(g.photo)
  let ada = g.join('ada', [[a], [b]])
  fs.renameSync(a.file, `${a.file}.away`) // an original on a disk that is not here
  await ada.start()
  assert.deepEqual([fs.existsSync(a.shared), fs.existsSync(b.shared)], [false, true])
  assert.ok(await ada.looks(3600) < 3)
  assert.equal(g.warnings.length, 1, g.warnings.join())
  fs.renameSync(`${a.file}.away`, a.file)
  assert.equal(await ada.looks(60), 0)
  assert.deepEqual(fs.readFileSync(a.shared), a.bytes)

  let cyn = g.join('cyn', [[c], [d]])
  let full = true
  let real = fs.promises.copyFile
  t.mock.method(fs.promises, 'copyFile', async (...args) => {
    if (full) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    return real(...args)
  })
  await cyn.start()
  assert.ok(await cyn.looks(3600) < 4)
  full = false
  assert.equal(await cyn.looks(300), 0)
  assert.ok(fs.existsSync(c.shared) && fs.existsSync(d.shared))
})

test('turns go on by themselves: every photo is sent, and every item arrives, though nobody edits anything', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let photos = ['a', 'b', 'c', 'd'].map(g.photo)
  let turns = { autoSync: true, filePollInterval: 1e6, localDebounce: 1e6 } // no look but the one a turn asks for
  g.beforeCopy(() => t.mock.timers.tick(11000)) // one photo ends any turn
  let ada = g.join('ada', photos.map(p => [p]), turns)
  await ada.start()
  await isDone(() => photos.every(p => fs.existsSync(p.shared)))
  let ben = g.join('ben', [], turns)
  await ben.start()
  await isDone(() => ben.items() === 4)
  await ada.room.stop(); await ben.room.stop()
})

test('templates that load only after the first round: the items arrive with the next look', async t => {
  let g = group(t)
  await g.join('ada', [[g.photo('a')]]).start()
  let ben = g.join('ben')
  let { ontology } = ben.tropy.state()
  ben.tropy.replace({ ...ben.tropy.state(), ontology: { template: {} } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let started = ben.start()
  await new Promise(r => setImmediate(r))
  t.mock.timers.tick(5000)
  t.mock.timers.reset()
  await started
  assert.equal(ben.items(), 0)
  ben.tropy.replace({ ...ben.tropy.state(), ontology })
  await ben.sync()
  assert.equal(ben.items(), 1)
})

test('an import that takes longer than Troparcel waits does not bring the item twice', async t => {
  let g = group(t)
  await g.join('ada', [[g.photo('a')]]).start()
  let ben = g.join('ben')
  let { dispatch } = ben.tropy.store
  let imports = 0, end
  ben.tropy.store.dispatch = action => {
    if (action.type !== 'item.import' || imports++) return dispatch(action)
    let real = global.setImmediate
    global.setImmediate = work => { end = work } // a slow disk: not done until we say so
    try { return dispatch(action) } finally { global.setImmediate = real }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let started = ben.start()
  while (!end) await new Promise(setImmediate)
  t.mock.timers.tick(15000)
  await started
  t.mock.timers.reset()
  await ben.sync(); await ben.sync()
  assert.equal(ben.items(), 0)
  end()
  await isDone(() => ben.items() === 1)
  await isDone(() => !Object.keys(ben.tropy.state().activities).length)
  await ben.sync(); await ben.sync()
  assert.deepEqual([ben.items(), imports], [1, 1])
})

for (let slow of ['the item', 'the added photo']) {
  test(`an import of ${slow} that takes longer than Troparcel waits: one item, with the added photo and all notes`, async t => {
    let g = group(t)
    let [a, b] = ['a', 'b'].map(g.photo)
    let ada = g.join('ada', [[a]]), ben = g.join('ben')
    await ada.start()
    if (slow === 'the added photo') { await ben.start(); await rounds(ada, ben) }
    let { dispatch } = ben.tropy.store
    let imports = 0, end
    ben.tropy.store.dispatch = action => {
      if (action.type !== 'item.import' || imports++) return dispatch(action)
      let real = global.setImmediate
      global.setImmediate = work => { end = work }
      try { return dispatch(action) } finally { global.setImmediate = real }
    }
    await add(ada, [b]); await ada.sync()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let round = slow === 'the item' ? ben.start() : ben.sync()
    while (!end) await new Promise(setImmediate)
    t.mock.timers.tick(15000)
    await round
    t.mock.timers.reset()
    await rounds(ben)
    end()
    await isDone(() => !Object.keys(ben.tropy.state().activities).length)
    await rounds(ada, ben)
    assert.deepEqual(itemsOf(ben), [[a.md5.slice(0, 4), `${b.md5.slice(0, 4)} on b— ada`]])
    await ben.restart(); await rounds(ben, ada)
    assert.deepEqual([itemsOf(ben).length, itemsOf(ada).length, imports], [1, 1, 1])
  })
}

test('an item Tropy refuses is tried less and less often, whatever else people do, and arrives when Tropy takes it', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let ada = g.join('ada', [[g.photo('a')], [g.photo('b')]])
  await ada.start()
  let ben = g.join('ben')
  let tries = 0, refuses = true
  ben.tropy.fails = a => a.type === 'item.import' && refuses && ++tries ? 'no' : null
  await ben.start()
  for (let i = 0; i < 120; i++) { // 10 minutes in which ada writes all the time
    ada.note(`<p>${i}</p>`)
    await isDone(() => ada.tropy.notes().length > i)
    await ada.sync()
    await ben.looks(5)
  }
  assert.ok(tries > 3 && tries < 30, `${tries} tries in 10 minutes`)
  refuses = false
  assert.ok(await ben.looks(3600) < 6)
  assert.equal(ben.items(), 2)
})

test('a full disk on this computer: what others wrote still arrives, and the photos do when there is room', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let b = g.photo('b')
  await g.join('ada', [[g.photo('a')]]).start()
  let ben = g.join('ben', [[b]])
  let real = fs.promises.writeFile, full = true
  t.mock.method(fs.promises, 'writeFile', async (to, ...rest) => {
    if (full && String(to).includes('home-ben')) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    return real(to, ...rest)
  })
  await ben.start()
  assert.equal(ben.room.getStatus().state, 'connected')
  assert.ok(await ben.looks(600) < 12)
  assert.equal(g.warnings.length, 1, g.warnings.join())
  full = false
  await ben.looks(600)
  assert.equal(ben.items(), 2)
})

test('a drive that drops just before a photo is copied does not come back as a plain folder', async t => {
  let g = group(t)
  let ada = g.join('ada', [[g.photo('a')]])
  let real = fs.promises.readdir
  t.mock.method(fs.promises, 'readdir', async (dir, ...rest) => {
    if (path.basename(dir) !== 'photos') return real(dir, ...rest)
    fs.renameSync(g.folder, `${g.folder}-away`)
    throw new Error('ENOENT')
  })
  await ada.start()
  assert.equal(fs.existsSync(g.folder), false)
})

test('photos travel also when listing the shared folder takes longer than a turn', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let photos = ['a', 'b'].map(g.photo)
  let ada = g.join('ada', photos.map(p => [p]))
  let real = fs.promises.readdir
  t.mock.method(fs.promises, 'readdir', async (dir, ...rest) => {
    if (path.basename(dir) === 'photos') t.mock.timers.tick(3000)
    return real(dir, ...rest)
  })
  await ada.start(); await ada.looks(10)
  assert.ok(photos.every(p => fs.existsSync(p.shared)))
})

test('a full folder is tried less and less often, and leaves no half file', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let photos = ['a', 'b'].map(g.photo)
  let ada = g.join('ada', photos.map(p => [p]))
  let full = true, tries = 0
  let real = fs.promises.copyFile
  t.mock.method(fs.promises, 'copyFile', async (from, to) => {
    tries++
    if (!full) return real(from, to)
    fs.writeFileSync(to, 'half')
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  })
  await ada.start()
  for (let s = 0; s < 3600; s += 5) { t.mock.timers.tick(5000); await ada.sync() }
  assert.ok(tries > 10 && tries < 20, `${tries} tries in an hour`)
  assert.deepEqual(fs.readdirSync(path.join(g.folder, 'photos')), [])
  assert.equal(g.warnings.length, 1, g.warnings.join())
  full = false
  await ada.room.share() // someone made room, and asks
  assert.deepEqual(photos.map(p => fs.readFileSync(p.shared)), photos.map(p => p.bytes))
})

test('a photo that cannot be shared or imported does not hold up the others', async t => {
  let g = group(t)
  let photos = ['a', 'b', 'c'].map(g.photo)
  let ada = g.join('ada', photos.map(p => [p]))
  let original = fs.readFileSync(photos[0].file)
  fs.rmSync(photos[0].file) // on a disk that is not plugged in
  await ada.start()
  assert.deepEqual(photos.map(p => fs.existsSync(p.shared)), [false, true, true])
  assert.match(g.warnings.join(), /could not share photo a\.jpg/)
  fs.writeFileSync(photos[0].file, original)
  await ada.room.share()
  assert.ok(fs.existsSync(photos[0].shared))

  let ben = g.join('ben', [], { syncMode: 'review' })
  await ben.start()
  let real = ben.room.adapter.importItems
  t.mock.method(ben.room.adapter, 'importItems', function (nodes, checksums) {
    if (checksums.includes(photos[0].md5)) return Promise.reject(new Error('Tropy said no'))
    return real.call(this, nodes, checksums)
  })
  slowly(t, g, 6000)
  await ben.room.receive()
  assert.equal(ben.items(), 2)
})

/** Ada shared items; then she adds these photos to her first one, and writes on each. */
async function add(m, photos) {
  for (let [i, p] of photos.entries()) {
    let id = 150 + m.tropy.state().items[1].photos.length + i
    let s = m.tropy.state()
    m.tropy.replace({ ...s,
      items: { ...s.items, 1: { ...s.items[1], photos: [...s.items[1].photos, id] } },
      photos: { ...s.photos, [id]: { id, item: 1, checksum: p.md5, page: p.page || 0, path: p.file, filename: `${p.name}.jpg`, protocol: 'file', notes: [], selections: [], transcriptions: [] } } })
    let had = m.tropy.notes().length
    m.tropy.store.dispatch({ type: 'note.create', payload: { text: `<p>on ${p.name}</p>`, photo: id }, meta: { cmd: 'project' } })
    await isDone(() => m.tropy.notes().length === had + 1)
  }
}
/** Each item a member sees: its photos, each with what is written on it. */
function itemsOf(m, which = () => true) {
  let { items, photos, notes } = m.tropy.state()
  return Object.entries(items).filter(([, i]) => which(i)).map(([id, i]) => i.photos.filter(p => photos[p].item === Number(id)).map(p => [photos[p].checksum.slice(0, 4) + (photos[p].page || ''), ...photos[p].notes.map(n => notes[n].text)].join(' '))).filter(i => i.length)
}
const rounds = async (...members) => { for (let i = 0; i < 3; i++) for (let m of members) await m.sync() }

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: a photo added to an item that is shared already goes into everyone's copy of it`, async t => {
    let g = group(t, { roomKey })
    let [a, b, c, d] = ['a', 'b', 'c', 'd'].map(g.photo)
    let ada = g.join('ada', [[a], [b]]), ben = g.join('ben')
    await ada.start(); await ben.start(); await rounds(ada, ben)
    assert.equal(ben.items(), 2)
    await add(ada, [c, d]); await rounds(ada, ben)
    let n = p => p.md5.slice(0, 4)
    let all = [[n(a), `${n(c)} on c— ada`, `${n(d)} on d— ada`], [n(b)]]
    assert.deepEqual(itemsOf(ben), all)
    // A new member gets the same; and nothing comes twice, or goes back out
    let cyn = g.join('cyn')
    await cyn.start(); await rounds(cyn, ada, ben)
    assert.deepEqual(itemsOf(cyn), all)
    await ben.restart(); await rounds(ben, cyn, ada)
    assert.deepEqual([itemsOf(ben), itemsOf(cyn)], [all, all])
    assert.deepEqual(itemsOf(ada), all.map(i => i.map(p => p.replace('— ada', ''))))
    assert.deepEqual(g.warnings, [])
  })
}

test('a photo that ben adds to an item of ada reaches her, and pages of a PDF stay apart', async t => {
  let g = group(t)
  let [a, pdf] = ['a', 'pdf'].map(g.photo)
  let ada = g.join('ada', [[a]]), ben = g.join('ben', [[a]])
  await ada.start(); await ben.start()
  await add(ben, [{ ...pdf, page: 2 }]); await rounds(ben, ada)
  assert.deepEqual(itemsOf(ada), [[a.md5.slice(0, 4), `${pdf.md5.slice(0, 4)}2 on pdf— ben`]])
})

test('a photo added to an item I deleted does not come', async t => {
  let g = group(t)
  let [a, b, c] = ['a', 'b', 'c'].map(g.photo)
  let ada = g.join('ada', [[a], [b]]), ben = g.join('ben')
  await ada.start(); await ben.start(); await rounds(ada, ben)
  let s = ben.tropy.state()
  let [first, second] = Object.keys(s.items)
  let gone = s.items[first].photos
  ben.tropy.replace({ ...s, items: { [second]: s.items[second] }, photos: Object.fromEntries(Object.entries(s.photos).filter(([id]) => !gone.includes(Number(id)))) })
  await ben.sync()
  await add(ada, [c]); await rounds(ada, ben)
  assert.deepEqual(itemsOf(ben), [[b.md5.slice(0, 4)]])
})

for (let version of ['1.17', '1.18']) {
  test(`Tropy ${version}: a photo added to an item in my trash waits until I put the item back`, async t => {
    let g = group(t)
    let [a, b, c] = ['a', 'b', 'c'].map(g.photo)
    let ada = g.join('ada', [[a], [b]]), ben = g.join('ben', [], { version })
    await ada.start(); await ben.start(); await rounds(ada, ben)
    let item = Number(Object.keys(ben.tropy.state().items)[0])
    let command = (type, payload) => { ben.tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); return isDone(() => ben.tropy.state().items[item].deleted === (type === 'item.delete')) }
    let live = () => itemsOf(ben, i => !i.deleted)
    await command('item.delete', [item])
    await add(ada, [c]); await rounds(ada, ben)
    let sent = []
    let { dispatch } = ben.tropy.store
    ben.tropy.store.dispatch = a => { sent.push(a.type); return dispatch(a) }
    await ben.room.receive()
    assert.deepEqual(live(), [[b.md5.slice(0, 4)]])
    assert.deepEqual(sent, [])
    await command('item.restore', [item])
    await rounds(ben)
    assert.deepEqual(live(), [[a.md5.slice(0, 4), `${c.md5.slice(0, 4)} on c— ada`], [b.md5.slice(0, 4)]])
  })

  test(`Tropy ${version}: an added photo goes into the item I kept, not into its twin in my trash`, async t => {
    let g = group(t)
    let [a, c] = ['a', 'c'].map(g.photo)
    let ada = g.join('ada', [[a]]), ben = g.join('ben', [[a], [a]], { version })
    await ada.start(); await ben.start(); await rounds(ada, ben)
    ben.tropy.store.dispatch({ type: 'item.delete', payload: [1], meta: { cmd: 'project' } })
    await isDone(() => ben.tropy.state().items[1].deleted)
    await add(ada, [c]); await rounds(ada, ben)
    assert.deepEqual(itemsOf(ben, i => !i.deleted).map(i => i.length), [2])
  })
}

test('Tropy killed while an added photo arrives: the next start puts it in its item', async t => {
  let g = group(t)
  let [a, b] = ['a', 'b'].map(g.photo)
  let ada = g.join('ada', [[a]]), ben = g.join('ben')
  await ada.start(); await ben.start(); await rounds(ada, ben)
  await add(ada, [b]); await ada.sync()
  ben.tropy.fails = action => action.type === 'item.merge' ? 'killed' : null
  await ben.sync()
  assert.equal(itemsOf(ben).length, 2) // imported, not joined
  ben.tropy.fails = () => null
  await ben.restart(); await rounds(ben, ada)
  assert.deepEqual(itemsOf(ben), [[a.md5.slice(0, 4), `${b.md5.slice(0, 4)} on b— ada`]])
  // And one that ben then takes out of the item himself stays out
  let s = ben.tropy.state(), id = Number(Object.keys(s.photos).find(p => s.photos[p].checksum === b.md5))
  let item = s.photos[id].item
  ben.tropy.replace({ ...s, items: { ...s.items, [item]: { ...s.items[item], photos: s.items[item].photos.filter(p => p !== id) }, 9000: { id: 9000, photos: [id], tags: [], lists: [] } }, photos: { ...s.photos, [id]: { ...s.photos[id], item: 9000 } } })
  await rounds(ben, ada); await ben.restart(); await rounds(ben, ada)
  assert.equal(itemsOf(ben).length, 2)
  assert.equal(itemsOf(ada).length, 1)
})

for (let who of ['has the item', 'is put back from a backup', 'is new']) {
  test(`Tropy killed at any moment while added photos arrive at a member who ${who}: each is in its item, once`, async t => {
    let moments = 0
    for (let n = 1, more = true; more; n++) {
      let g = group(t)
      let [a, b, c, d] = ['a', 'b', 'c', 'd'].map(g.photo)
      let ada = g.join('ada', [[a], [b]]), ben = g.join('ben')
      Signer.load(path.join(g.dir, 'home-ben', 'keys'), 'ben')
      await ada.start()
      if (who !== 'is new') { await ben.start(); await rounds(ada, ben) }
      let backup = { ...structuredClone(ben.tropy.state()), qr: ben.tropy.state().qr }
      await add(ada, [c, d]); await ada.sync()
      if (who.startsWith('is put back')) { await rounds(ben, ada); await ben.room.stop(); ben.tropy.replace(backup); ben.reopen() }
      more = await killed(ben, n)
      if (more) { moments++; await ben.restart() }
      await rounds(ada, ben)
      let m = p => p.md5.slice(0, 4)
      let all = [[m(a), `${m(c)} on c`, `${m(d)} on d`], [m(b)]]
      assert.deepEqual(itemsOf(ben).map(i => i.sort()).sort(), all.map(i => i.map(p => / on /.test(p) ? `${p}— ada` : p).sort()).sort(), `killed at ${n}; ${g.warnings.join('; ')}`)
      assert.deepEqual(itemsOf(ada), all, `ada, killed at ${n}`)
    }
    assert.ok(moments > 10, `${moments} moments`)
  })
}

test('a new member gets an item and what others added to it in one go, whoever’s file is read first', async t => {
  let g = group(t)
  let [a, b] = ['a', 'b'].map(g.photo)
  let zoe = g.join('zoe', [[a]]), ada = g.join('ada')
  await zoe.start(); await ada.start(); await rounds(zoe, ada)
  let s = ada.tropy.state(), [item] = Object.keys(s.items)
  ada.tropy.replace({ ...s,
    items: { [item]: { ...s.items[item], photos: [...s.items[item].photos, 5000] } },
    photos: { ...s.photos, 5000: { id: 5000, item: Number(item), checksum: b.md5, page: 0, path: b.file, filename: 'b.jpg', protocol: 'file', notes: [], selections: [], transcriptions: [] } } })
  await ada.sync()
  let ben = g.join('ben')
  await ben.start()
  assert.deepEqual(itemsOf(ben), [[a, b].map(p => p.md5.slice(0, 4))])
})

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: a new member’s Tropy imports an item and its later photos at once, without those that are not here yet`, async t => {
    let g = group(t, { roomKey })
    let [a, b, c, d] = ['a', 'b', 'c', 'd'].map(g.photo)
    let ada = g.join('ada', [[a]]), ben = g.join('ben')
    await ada.start()
    for (let p of [b, c, d]) { await add(ada, [p]); await rounds(ada) }
    fs.renameSync(c.shared, `${c.shared}.late`)
    let sent = []
    let { dispatch } = ben.tropy.store
    ben.tropy.store.dispatch = x => { sent.push(x.type); return dispatch(x) }
    await ben.start()
    let names = () => itemsOf(ben).map(([first, ...more]) => [first, more.sort()].flat().map(p => p.slice(0, 4)))
    let [m, n, o, q] = [a, b, c, d].map(p => p.md5.slice(0, 4))
    assert.deepEqual(names(), [[m, ...[n, q].sort()]])
    assert.deepEqual(sent.filter(type => type.startsWith('item.')), ['item.import'])
    assert.deepEqual([ben.waiting(), ben.room.dashboardStatus().recent[0].text], [1, 'ada added an item and added 2 photos'])
    fs.renameSync(`${c.shared}.late`, c.shared)
    await rounds(ben)
    assert.deepEqual(names(), [[m, ...[n, o, q].sort()]])
  })
}

test('what Tropy refused with its later photos is tried without them', async t => {
  let g = group(t)
  let [a, b] = ['a', 'b'].map(g.photo)
  let ada = g.join('ada', [[a]]), ben = g.join('ben')
  await ada.start(); await add(ada, [b]); await rounds(ada)
  ben.tropy.fails = x => x.type === 'item.import' && x.payload.data.length === 1 && x.payload.data[0]['https://tropy.org/v1/tropy#photo'][0]['@list'].length > 1 ? 'no' : null
  await ben.start(); await ben.room.receive(); await rounds(ben)
  assert.deepEqual(itemsOf(ben), [[a.md5.slice(0, 4), `${b.md5.slice(0, 4)} on b— ada`]])
})

test('an item that I delete while photos arrive gets none of those that are still to come', async t => {
  let g = group(t)
  let N = 25
  let fronts = Array.from({ length: N }, (_, i) => g.photo(`front ${i}`)), backs = Array.from({ length: N }, (_, i) => g.photo(`back ${i}`))
  let ada = g.join('ada', fronts.map(p => [p])), ben = g.join('ben')
  await ada.start(); await ben.start(); await rounds(ada, ben)
  let s = ada.tropy.state()
  let photos = { ...s.photos }, items = { ...s.items }
  backs.forEach((p, i) => {
    let id = 9000 + i, item = i + 1
    photos[id] = { id, item, checksum: p.md5, page: 0, path: p.file, filename: `${p.name}.jpg`, protocol: 'file', notes: [], selections: [], transcriptions: [] }
    items[item] = { ...items[item], photos: [...items[item].photos, id] }
  })
  ada.tropy.replace({ ...s, photos, items }); await ada.sync()
  let imports = 0, gone = null
  let { dispatch } = ben.tropy.store
  ben.tropy.store.dispatch = x => {
    if (x.type === 'item.import' && ++imports === 2) { // some are here, some are not: the last ones come with the third
      let sent = JSON.stringify(x.payload)
      let here = Object.values(ben.tropy.state().photos).map(p => p.checksum)
      gone = backs.findIndex(p => !sent.includes(p.md5) && !here.includes(p.md5))
      let { item } = Object.values(ben.tropy.state().photos).find(p => p.checksum === fronts[gone].md5)
      dispatch({ type: 'item.delete', payload: [item], meta: { cmd: 'project' } })
    }
    return dispatch(x)
  }
  await rounds(ben)
  assert.ok(gone >= 0)
  let live = itemsOf(ben, i => !i.deleted)
  assert.deepEqual([live.length, live.filter(i => i.length === 2).length], [N - 1, N - 1])
  assert.ok(!Object.values(ben.tropy.state().photos).some(p => p.checksum === backs[gone].md5))
})

test('a photo that is in two items does not bring the second one’s photos into the first', async t => {
  let g = group(t)
  let [a, b] = ['a', 'b'].map(g.photo)
  let ada = g.join('ada', [[a], [a, b]]), ben = g.join('ben')
  await ada.start(); await ben.start(); await rounds(ada, ben)
  assert.deepEqual(itemsOf(ben), [a, b].map(p => [p.md5.slice(0, 4)]))
})

test('an added photo joins its item also when Tropy imports it late, and not when ben has put it elsewhere', async t => {
  for (let late of [true, false]) {
    let g = group(t)
    let [a, b, c] = ['a', 'b', 'c'].map(g.photo)
    let ada = g.join('ada', [[a]]), ben = g.join('ben')
    await ada.start(); await ben.start(); await rounds(ada, ben)
    await add(ada, [b]); await ada.sync()
    ben.tropy.fails = action => /^item\.(import|merge)$/.test(action.type) ? 'not now' : null
    await ben.sync()
    ben.tropy.fails = () => null
    let s = ben.tropy.state()
    let photo = (id, p) => ({ id, item: 9000, checksum: p.md5, page: 0, path: p.file, filename: `${p.name}.jpg`, protocol: 'file', notes: [], selections: [], transcriptions: [] })
    ben.tropy.replace({ ...s, items: { ...s.items, 9000: { id: 9000, photos: late ? [9001] : [9001, 9002], tags: [], lists: [] } }, photos: { ...s.photos, 9001: photo(9001, b), ...(late ? {} : { 9002: photo(9002, c) }) } })
    await rounds(ben)
    let [m, n, o] = [a, b, c].map(p => p.md5.slice(0, 4))
    assert.deepEqual(itemsOf(ben), late ? [[m, `${n} on b— ada`]] : [[m], [`${n} on b— ada`, o]])
  }
})

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) for (let speed of ['answers late', 'is slow']) {
  test(`${kind} room on a drive that ${speed}: ${speed === 'is slow' ? 'one photo at a time' : 'at most two photos at once'}, sent and received, and each arrives once`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let g = group(t, { roomKey })
    let photos = Array.from({ length: 12 }, (_, i) => g.photo(`p${i}`))
    let ada = g.join('ada', photos.map(p => [p])), ben = g.join('ben')
    let now = 0, most = 0, copies = 0
    for (let name of ['copyFile', 'writeFile', 'readFile']) {
      let real = fs.promises[name]
      t.mock.method(fs.promises, name, async (...args) => {
        if (!args.slice(0, 2).some(p => typeof p === 'string' && p.startsWith(path.join(g.folder, 'photos')))) return real.apply(fs.promises, args)
        copies++
        most = Math.max(most, ++now)
        await new Promise(r => setTimeout(r, 5))
        if (speed === 'is slow') t.mock.timers.tick(1200)
        try { return await real.apply(fs.promises, args) } finally { now-- }
      })
    }
    let travel = async (m, done) => { await m.start(); for (let i = 0; i < 9 && !done(); i++) await m.sync() }
    await travel(ada, () => photos.every(p => fs.existsSync(p.shared)))
    assert.deepEqual([most, copies], [speed === 'is slow' ? 1 : 2, 12])
    most = copies = 0
    await travel(ben, () => ben.items() === 12)
    assert.deepEqual([most, copies, ben.items()], [speed === 'is slow' ? 1 : 2, 12, 12])
    assert.deepEqual(fs.readdirSync(path.join(g.folder, 'photos')).length, 12)
  })
}

test('closing Tropy waits for the photos in hand, and no more', async t => {
  let g = group(t)
  let photos = Array.from({ length: 12 }, (_, i) => g.photo(`p${i}`))
  let ada = g.join('ada', photos.map(p => [p])), ben = g.join('ben')
  let stopping = null, begun = 0
  let slow = m => (name => {
    let real = fs.promises[name]
    return t.mock.method(fs.promises, name, async (...args) => {
      if (!args.slice(0, 2).some(p => typeof p === 'string' && p.startsWith(path.join(g.folder, 'photos')))) return real.apply(fs.promises, args)
      if (++begun === 5) stopping = m.room.stop()
      await new Promise(r => setTimeout(r, 5))
      return real.apply(fs.promises, args)
    })
  })
  let copying = slow(ada)('copyFile')
  await ada.start(); await stopping
  copying.mock.restore()
  assert.ok(begun <= 7, `${begun}`)
  let there = fs.readdirSync(path.join(g.folder, 'photos'))
  assert.deepEqual([there.length, there.filter(f => f.endsWith('.part'))], [begun, []])
  await ada.restart()
  assert.ok(photos.every(p => fs.existsSync(p.shared)))
  begun = 0; stopping = null
  let reading = slow(ben)('readFile')
  await ben.start(); await stopping
  reading.mock.restore()
  assert.ok(begun <= 7, `${begun}`)
  assert.deepEqual(fs.readdirSync(path.join(g.dir, 'home-ben', 'photos', 'letters')).filter(f => f.endsWith('.part')), [])
  await ben.restart(); await rounds(ben)
  assert.equal(ben.items(), 12)
})

test('a note written while an item of many photos arrives does not wait for the last one', { timeout: 10000 }, async t => {
  let g = group(t)
  let pages = ['a', 'b', 'c', 'd', 'e'].map(g.photo)
  await g.join('ada', [pages]).start()
  let ben = g.join('ben', [[g.photo('mine')]], { autoSync: true, localDebounce: 5, filePollInterval: 60000 })
  let come = 0, sent
  slowly(t, g, 6000, (n, file) => {
    if (!pages.some(p => p.shared === file)) return
    if (++come === 1) ben.note('<p>Read the postmark</p>')
    if (come === pages.length) sent = entriesOf(g, 'ben').some(e => /postmark/.test(e.v.html))
  })
  await ben.start()
  await isDone(() => ben.items() === 2)
  await ben.room.stop()
  assert.deepEqual([sent, come], [true, pages.length])
  assert.deepEqual(g.warnings, [])
})

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) {
  test(`${kind} room: closing Tropy while an item of many photos arrives waits for those in hand; the next start brings the rest`, async t => {
    let g = group(t, { roomKey })
    let pages = Array.from({ length: 12 }, (_, i) => g.photo(`p${i}`))
    let ada = g.join('ada', [pages])
    await ada.start(); await ada.room.share()
    let ben = g.join('ben')
    let read = [], running = 0, most = 0, stopping, stopped = false, late = []
    for (let name of ['readFile', 'writeFile', 'rename']) {
      let real = fs.promises[name]
      t.mock.method(fs.promises, name, async (...args) => {
        let shared = pages.find(p => p.shared === args[0])
        if (!shared && !String(args[0]).includes(path.join('home-ben', 'photos'))) return real.apply(fs.promises, args)
        if (stopped) late.push(name)
        most = Math.max(most, ++running)
        if (shared && read.push(shared.name) === 5) stopping = ben.room.stop().then(() => { stopped = true; return running })
        await new Promise(r => setTimeout(r, 5))
        try { return await real.apply(fs.promises, args) } finally { running-- }
      })
    }
    await ben.start()
    assert.equal(await stopping, 0, 'no copy is left running')
    await new Promise(r => setTimeout(r, 40))
    assert.deepEqual([ben.items(), late, most], [0, [], 2])
    assert.ok(read.length <= 7, `${read.length}`)
    assert.deepEqual([keptBy(g, 'ben').size, [...keptBy(g, 'ben').keys()].filter(f => f.endsWith('.part'))], [read.length, []])
    stopped = false
    await ben.restart(); await rounds(ben)
    assert.deepEqual(Object.values(ben.tropy.state().items).map(i => i.photos.length), [12])
    assert.deepEqual(read.toSorted(), pages.map(p => p.name).sort(), 'each is read once')
    assert.deepEqual(g.warnings, [])
  })

  test(`${kind} room: turns end among photos that come and photos the sync app still has to bring`, async t => {
    let g = group(t, { roomKey })
    let pages = Array.from({ length: 9 }, (_, i) => g.photo(`p${i}`))
    let ada = g.join('ada', [pages])
    await ada.start(); await ada.room.share()
    let [gone, half] = [pages[1], pages[4]]
    let bytes = new Map([gone, half].map(p => [p, fs.readFileSync(p.shared)]))
    fs.rmSync(gone.shared)
    fs.writeFileSync(half.shared, bytes.get(half).subarray(0, 9))
    let ben = g.join('ben')
    let read = []
    slowly(t, g, 6000, (n, file) => { read.push(pages.find(p => p.shared === file).name) })
    await ben.start()
    let turns = 1
    while (ben.room.photos.toFetch) { await ben.sync(); assert.ok(++turns < 9) }
    assert.ok(turns > 2, `${turns} turns`)
    assert.deepEqual([ben.items(), ben.waiting()], [0, 1])
    let whole = pages.filter(p => p !== gone && p !== half)
    assert.deepEqual([...keptBy(g, 'ben').values()].sort(), whole.map(p => String(p.bytes)).sort())
    assert.deepEqual(read.filter(name => name !== half.name).sort(), whole.map(p => p.name).sort(), 'each is read once')
    let before = read.length
    await ben.sync(); await ben.sync()
    assert.equal(read.length, before, 'and what lacks is not read again until it changes')

    for (let [p, b] of bytes) fs.writeFileSync(p.shared, b)
    await rounds(ben)
    assert.deepEqual(Object.values(ben.tropy.state().items).map(i => i.photos.length), [9])
    assert.deepEqual([ben.waiting(), g.warnings], [0, []])
  })

  test(`${kind} room: Tropy killed at any moment while an item of many photos arrives: what is half written counts for nothing`, async t => {
    let moments = 0
    for (let n = 1, more = true; more; n++) {
      let g = group(t, { roomKey })
      let pages = ['a', 'b', 'c', 'd'].map(g.photo)
      let ada = g.join('ada', [pages]), ben = g.join('ben')
      Signer.load(path.join(g.dir, 'home-ben', 'keys'), 'ben')
      await ada.start(); await ada.room.share()
      let there = pages.map(p => fs.readFileSync(p.shared))
      let whole = () => { for (let [f, text] of keptBy(g, 'ben')) if (!f.endsWith('.part')) assert.equal(text, String(pages.find(p => f.startsWith(p.md5)).bytes), `killed at ${n}`) }
      more = await killed(ben, n)
      whole()
      if (more) { moments++; await ben.restart() }
      await rounds(ben, ada)
      whole()
      assert.deepEqual(Object.values(ben.tropy.state().items).map(i => i.photos.length), [4], `killed at ${n}`)
      assert.deepEqual(pages.map(p => fs.readFileSync(p.shared)), there, 'the shared photos are as they were')
    }
    assert.ok(moments > 10, `${moments} moments`)
  })
}

test('two photos that a full folder refuses at once count as one failure', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let photos = Array.from({ length: 9 }, (_, i) => g.photo(`p${i}`))
  let ada = g.join('ada', photos.map(p => [p]))
  let real = fs.promises.copyFile, tries = 0, room = 2
  t.mock.method(fs.promises, 'copyFile', async (from, to) => {
    tries++
    await new Promise(r => setTimeout(r, 5))
    if (!room) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    room--
    return real.call(fs.promises, from, to)
  })
  await ada.start()
  assert.ok(tries <= 5, `${tries}`)
  let before = tries
  t.mock.timers.tick(9000); await ada.sync()
  assert.equal(tries, before)
  t.mock.timers.tick(1000); await ada.sync() // 10 seconds after the first failure, not 40
  assert.ok(tries > before)
  room = Infinity
  t.mock.timers.tick(20000); await ada.sync()
  assert.ok(photos.every(p => fs.existsSync(p.shared)))
})

test('photos that are in the shared folder are not sent again when it cannot be listed', async t => {
  let g = group(t)
  let photos = ['a', 'b', 'c'].map(g.photo)
  let ada = g.join('ada', photos.map(p => [p]))
  await ada.start(); await ada.sync()
  assert.ok(photos.every(p => fs.existsSync(p.shared)))
  let { readdir } = fs.promises, sent = 0
  t.mock.method(fs.promises, 'readdir', async (dir, ...rest) => {
    if (path.basename(dir) === 'photos') throw Object.assign(new Error('EIO'), { code: 'EIO' })
    return readdir(dir, ...rest)
  })
  g.beforeCopy(() => { sent++ })
  await ada.restart(); await ada.sync()
  assert.equal(sent, 0)
})

test('a drive that no longer answers keeps at most two copies, and another room still copies', async t => {
  let g = group(t), other = group(t)
  let photos = Array.from({ length: 12 }, (_, i) => g.photo(`p${i}`)), others = ['x', 'y', 'z'].map(other.photo)
  let ada = g.join('ada', photos.map(p => [p])), ben = other.join('ben', others.map(p => [p]))
  let real = fs.promises.copyFile, begun = 0, answer = []
  t.mock.method(fs.promises, 'copyFile', async (from, to) => {
    if (to.startsWith(g.folder) && ++begun > 4) await new Promise(r => answer.push(r))
    return real.call(fs.promises, from, to)
  })
  let started = ada.start()
  await isDone(() => answer.length === 2)
  await ben.start(); await ben.sync()
  assert.ok(others.every(p => fs.existsSync(p.shared)))
  assert.equal(answer.length, 2)
  t.mock.restoreAll()
  for (let go of answer) go()
  await started; await ada.sync()
  assert.ok(photos.every(p => fs.existsSync(p.shared)))
})

for (let way of ['sent', 'received']) {
  test(`another project is opened while photos are ${way}: the round ends only when no copy is left running`, async t => {
    let g = group(t)
    let photos = Array.from({ length: 12 }, (_, i) => g.photo(`p${i}`))
    let ada = g.join('ada', photos.map(p => [p])), m = ada
    if (way === 'received') { await ada.start(); await rounds(ada); m = g.join('ben') }
    let running = 0, begun = 0
    let name = way === 'sent' ? 'copyFile' : 'readFile', real = fs.promises[name]
    t.mock.method(fs.promises, name, async (...args) => {
      if (!args.slice(0, 2).some(p => typeof p === 'string' && p.startsWith(path.join(g.folder, 'photos')))) return real.apply(fs.promises, args)
      running++
      if (++begun === 5) {
        let s = m.tropy.state()
        m.tropy.replace({ ...s, project: { ...s.project, id: 'another' } })
      }
      await new Promise(r => setTimeout(r, 5 + 20 * (begun % 2)))
      try { return await real.apply(fs.promises, args) } finally { running-- }
    })
    let ended = null, { round } = m.room
    m.room.round = async (...args) => { try { return await round.apply(m.room, args) } finally { ended ??= running } }
    await m.start()
    assert.ok(begun >= 5 && begun <= 7, `${begun}`)
    assert.equal(ended, 0)
  })
}

for (let [kind, roomKey] of [['an open', null], ['a private', KEY]]) for (let [harm, left] of [['cut short', 9], ['empty', 0]]) {
  test(`${kind} room: a shared photo that is ${harm} is put right by its owner, and the item arrives`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let g = group(t, { roomKey })
    let [a, b] = ['a', 'b'].map(g.photo)
    let ada = g.join('ada', [[a], [b]])
    await ada.start(); await ada.sync()
    let whole = fs.readFileSync(a.shared)
    fs.writeFileSync(a.shared, whole.subarray(0, left))
    await ada.restart()
    let ben = g.join('ben')
    await ben.start()
    assert.deepEqual([ben.items(), ben.waiting()], [1, 1])
    for (let s = 0; s < 1200; s += 5) { t.mock.timers.tick(5000); await ada.sync(); await ben.sync() }
    assert.deepEqual(fs.readFileSync(a.shared), whole)
    assert.deepEqual([ben.items(), ben.waiting()], [2, 0])
    assert.deepEqual(g.warnings, [])
  })
}

/** ada shared a photo, and starts again. How often is it written in the time that `each` is called every 5 seconds? */
async function writes(t, { before = () => {}, each = () => {}, seconds = 3600 }) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t), a = g.photo('a'), ada = g.join('ada', [[a]]), n = 0
  await ada.start(); await ada.sync()
  before(a, ada)
  g.beforeCopy((_, p) => { if (p === a.file) n++ })
  await ada.restart()
  for (let s = 0; s < seconds; s += 5) { t.mock.timers.tick(5000); each(a, s); await ada.sync() }
  return { n, whole: a.bytes.equals(fs.readFileSync(a.shared)) }
}

test('a shared photo that a sync app is still writing is left alone', async t => {
  let grow = (a, s) => { if (s % 300 === 0) fs.writeFileSync(a.shared, a.bytes.subarray(0, s / 300)) }
  assert.deepEqual(await writes(t, { before: a => fs.writeFileSync(a.shared, ''), each: grow }), { n: 0, whole: false })
})

test('a shared photo that something cuts after each repair is written once for each start', async t => {
  let cut = a => { if (fs.statSync(a.shared).size !== 4) fs.writeFileSync(a.shared, 'half') }
  assert.deepEqual(await writes(t, { before: cut, each: cut }), { n: 1, whole: false })
})

test('a photo that its owner changed on disk since does not replace a shared one', async t => {
  let before = a => { fs.writeFileSync(a.shared, 'half'); fs.writeFileSync(a.file, 'edited') }
  assert.deepEqual(await writes(t, { before }), { n: 0, whole: false })
})

test('a project from before Tropy kept the size of a photo: whole photos are left alone, a damaged one is put right', async t => {
  let old = (a, ada) => { let s = ada.tropy.state(); ada.tropy.replace({ ...s, photos: { ...s.photos, 101: { ...s.photos[101], size: 0 } } }) }
  await t.test('whole', async t => assert.deepEqual(await writes(t, { before: old }), { n: 0, whole: true }))
  await t.test('damaged', async t => assert.deepEqual(await writes(t, { before: (a, ada) => { old(a, ada); fs.writeFileSync(a.shared, 'half') } }), { n: 1, whole: true }))
})

test('whether shared photos are whole is asked once for each, a few in a look, and no photo is read', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t), photos = Array.from({ length: 40 }, (_, i) => g.photo(`p${i}`))
  let ada = g.join('ada', photos.map(p => [p]))
  await ada.start(); await rounds(ada)
  let asked = [], inLook = 0, most = 0, read = 0, { stat } = fs.promises
  g.beforeCopy(() => { read++ })
  t.mock.method(fs.promises, 'stat', async (file, ...rest) => {
    if (path.dirname(String(file)) === path.join(g.folder, 'photos')) { asked.push(file); inLook++; t.mock.timers.tick(50) }
    return stat(file, ...rest)
  })
  await ada.restart()
  for (let s = 0; s < 1800; s += 5) { t.mock.timers.tick(5000); most = Math.max(most, inLook); inLook = 0; await ada.sync() }
  assert.deepEqual([asked.length, new Set(asked).size, read], [40, 40, 0])
  assert.ok(most <= 11, `${most} in one look`)
})

test('looking whether photos are whole, and writing them again, takes no more of the drive than copying', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let rooms = [group(t), group(t)].map((g, r) => {
    let photos = Array.from({ length: 12 }, (_, i) => g.photo(`r${r}p${i}`))
    return { g, photos, m: g.join(`m${r}`, photos.map(p => [p])) }
  })
  for (let { m, photos } of rooms) {
    await m.start(); await rounds(m)
    for (let p of photos) fs.writeFileSync(p.shared, 'half')
  }
  let now = rooms.map(() => 0), most = [0, 0, 0], did = new Set()
  for (let name of ['copyFile', 'writeFile', 'readFile', 'rename', 'stat', 'access', 'readdir']) {
    let real = fs.promises[name]
    t.mock.method(fs.promises, name, async (...args) => {
      let r = rooms.findIndex(({ g }) => args.slice(0, 2).some(p => typeof p === 'string' && p.startsWith(path.join(g.folder, 'photos'))))
      if (r < 0) return real.apply(fs.promises, args)
      did.add(name)
      now[r]++
      most = [Math.max(most[0], now[0]), Math.max(most[1], now[1]), Math.max(most[2], now[0] + now[1])]
      await new Promise(done => setTimeout(done, 2))
      try { return await real.apply(fs.promises, args) } finally { now[r]-- }
    })
  }
  await Promise.all(rooms.map(({ m }) => m.restart()))
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(5 * 60 * 1000); await Promise.all(rooms.map(({ m }) => m.sync())) }
  assert.ok(rooms.every(({ photos }) => photos.every(p => p.bytes.equals(fs.readFileSync(p.shared)))))
  assert.ok(did.has('stat') && did.has('copyFile'))
  assert.ok(most[0] <= 2 && most[1] <= 2 && most[2] <= 3, `${most}`)
})

test('Tropy 1.18 lists the items that arrive, and not one whose photos went to another', async t => {
  let g = group(t)
  let ada = g.join('ada', [[g.photo('a')], [g.photo('b')]])
  await ada.start()
  let ben = g.join('ben', [], { version: '1.18' })
  let listed = () => [...ben.tropy.state().qr.items]
  await ben.start()
  await isDone(() => ben.items() === 2)
  await isDone(() => !Object.keys(ben.tropy.state().activities.busy).length)
  assert.deepEqual(listed(), Object.values(ben.tropy.state().items).map(i => i.id))
  let [one, other] = listed()
  await ben.room.adapter.mergeItems(one, [other])
  assert.deepEqual(listed(), [one])
})
