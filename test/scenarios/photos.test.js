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
  let photo = name => {
    let bytes = Buffer.from(`the photo called ${name}`)
    let file = path.join(dir, `${name}.jpg`)
    fs.writeFileSync(file, bytes)
    let md5 = crypto.createHash('md5').update(bytes).digest('hex')
    return { name, bytes, file, md5, shared: path.join(folder, 'photos', rk ? rk.photoName(md5) : md5) }
  }
  /** A member whose items hold these photos; rounds only when told. */
  let join = (userId, items = [], options = {}) => {
    let tropy = fakeTropy()
    items.forEach((photos, i) => {
      let { photos: ids } = seedItem(tropy, { id: i + 1, photos: photos.map(p => p.md5) })
      let s = tropy.state()
      tropy.replace({ ...s, photos: { ...s.photos, ...Object.fromEntries(ids.map((id, j) => [id, { ...s.photos[id], path: photos[j].file, filename: `${photos[j].name}.jpg`, protocol: 'file', page: photos[j].page ?? s.photos[id].page }])) } })
    })
    let open = () => new FolderRoom({ syncDir: folder, roomKey, sharePhotos: true, userId, dataDir: path.join(dir, `home-${userId}`), syncMode: 'auto', autoSync: false, syncNotes: true, syncMetadata: true, ...options }, logger, tropy.store)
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
  drop = 6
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
      for (let p of photos) assert.deepEqual(rk ? rk.openPhoto(fs.readFileSync(p.shared)) : fs.readFileSync(p.shared), p.bytes, at)
      assert.equal(fs.readdirSync(path.join(g.folder, 'photos')).length, 5, at)
    }
    assert.ok(moments > 15, `${moments} moments`)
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
