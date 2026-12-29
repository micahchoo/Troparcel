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
const { RoomKey } = require('../../src/folder-room/keys')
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
      tropy.replace({ ...s, photos: { ...s.photos, ...Object.fromEntries(ids.map((id, j) => [id, { ...s.photos[id], path: photos[j].file, filename: `${photos[j].name}.jpg`, protocol: 'file' }])) } })
    })
    let open = () => new FolderRoom({ syncDir: folder, roomKey, sharePhotos: true, userId, dataDir: path.join(dir, `home-${userId}`), syncMode: 'auto', autoSync: false, syncNotes: true, syncMetadata: true, ...options }, logger, tropy.store)
    let m = {
      tropy, room: open(), start: () => m.room.start(), sync: () => m.room.background(),
      restart() { m.room = open(); return m.start() },
      items: () => Object.keys(tropy.state().items).length,
      note: html => tropy.store.dispatch({ type: 'note.create', payload: { text: html, photo: 101 }, meta: { cmd: 'project' } }),
      waiting: () => m.room.dashboardStatus().photosWaiting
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
