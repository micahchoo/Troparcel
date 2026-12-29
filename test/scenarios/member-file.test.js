'use strict'

/** What a sync app, a stranger or bad luck can do to the files in a room. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { room } = require('../harness/room')
const { pack, unpack, tagOf } = require('../../src/folder-room/member-file')
const { Signer, RoomKey } = require('../../src/folder-room/keys')

const KEY = RoomKey.generate()
const MINUTE = 60 * 1000
const fileOf = (r, p) => path.join(r.dir, 'room', p.sync.folder.own)
const problems = p => p.sync.folder.problems().join('\n')
/** Sign and write a file as anyone with their own key could. */
async function forge(r, who, name, { rev = Date.now(), entries = {}, items = {}, file = `${name}-forged.troparcel`, ...more } = {}) {
  let { bytes } = await pack({ name, rev, wrote: new Date().toISOString(), items, entries, ...more }, Signer.load(path.join(r.dir, `keys-${who}`), who))
  fs.writeFileSync(path.join(r.dir, 'room', file), bytes)
}

for (let [kind, roomKey] of [['open', null], ['private', KEY]]) {
  test(`${kind}: a file cut anywhere, or with one byte changed, deletes nothing; the whole file is taken later`, async t => {
    let r = room(t, { roomKey })
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.note('<p>A</p>'); await r.settle()
    await ada.note('<p>B</p>'); await ada.round()
    let whole = fs.readFileSync(fileOf(r, ada))
    let bad = [0, 1, 11, 12, 13, 40, 41, whole.length >> 1, whole.length - 1].map(n => whole.subarray(0, n))
    for (let at of [0, 5, 20, 30, whole.length >> 1, whole.length - 1]) { let b = Buffer.from(whole); b[at] ^= 1; bad.push(b) }
    for (let bytes of bad) {
      fs.writeFileSync(fileOf(r, ada), bytes)
      ben.restart()
      // the header's key id says "another room" when changed: also nothing written
      await ben.round().catch(err => assert.match(err.message, /different key/))
      let seen = ben.notes()
      assert.ok(seen.includes('A— ada'), `cut to ${bytes.length}`)
    }
    fs.writeFileSync(fileOf(r, ada), whole)
    await r.settle()
    assert.deepEqual(ben.notes(), ['A— ada', 'B— ada'])
  })
}

test('an invite that does not fit the room writes nothing and says why', async t => {
  for (let [has, gives, says] of [[KEY, null, /private room/], [KEY, RoomKey.generate(), /different key/], [null, KEY, /not private/]]) {
    let r = room(t, { roomKey: has })
    let ada = r.join('ada'); await ada.note('<p>A</p>'); await ada.round()
    let before = fs.readdirSync(path.join(r.dir, 'room'))
    let ben = r.join('ben', ['c1'], { key: gives })
    await assert.rejects(ben.round(), says)
    assert.deepEqual(fs.readdirSync(path.join(r.dir, 'room')), before)
    assert.deepEqual(ben.notes(), [])
  }
})

test('a private room ignores a file that is not encrypted', async t => {
  let r = room(t, { roomKey: KEY })
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  await forge(r, 'mallory', 'mallory', { entries: { [`note ${tagOf('mallory')}-1`]: { at: 1, v: { on: 'p:c1', html: '<p>Trust me</p>' } } } })
  await r.settle()
  assert.deepEqual(ben.notes(), ['A— ada'])
  assert.match(problems(ben), /mallory-forged.troparcel is not encrypted/)
})

test('a private room’s folder says nothing about names, titles, notes, tags or photos; an open one does', async t => {
  let bytes = Buffer.from('a photo of a letter')
  let md5 = crypto.createHash('md5').update(bytes).digest('hex')
  for (let roomKey of [KEY, null]) {
    let r = room(t, { roomKey })
    fs.writeFileSync(path.join(r.dir, 'scan.jpg'), bytes)
    // no name that hex digits could spell
    let ada = r.join('Wilhelmina', [md5], { photosDir: 'photos-ada' })
    let s = ada.tropy.state(), id = ada.photo()
    ada.tropy.replace({ ...s, photos: { ...s.photos, [id]: { ...s.photos[id], path: path.join(r.dir, 'scan.jpg'), protocol: 'file' } } })
    await ada.note('<p>postmark</p>'); await ada.field('Castlereagh'); await ada.cmd('tag.create', { name: 'Evidence', items: [1] })
    await r.settle()
    let files = fs.readdirSync(path.join(r.dir, 'room'), { recursive: true }).map(n => [n, path.join(r.dir, 'room', n)])
    let all = files.map(([n, f]) => {
      if (fs.statSync(f).isDirectory()) return n
      let b = fs.readFileSync(f)
      try { b = zlib.gunzipSync(b) } catch { /* a photo, or sealed */ }
      return `${n}\n${b.toString('latin1')}`
    }).join('\n')
    for (let secret of ['Wilhelmina', 'postmark', 'Castlereagh', 'Evidence', md5, 'a photo of a letter']) assert.equal(all.includes(secret), !roomKey, secret)
  }
})

test('two members seal one photo to the same bytes, and a photo under another’s name is not opened as it', async t => {
  let [a, b] = [new RoomKey(KEY), new RoomKey(KEY)]
  assert.deepEqual(a.sealPhoto(Buffer.from('scan')), b.sealPhoto(Buffer.from('scan')))
  assert.notDeepEqual(a.sealPhoto(Buffer.from('scan')), a.sealPhoto(Buffer.from('scam')))
  assert.deepEqual(b.openPhoto(a.sealPhoto(Buffer.from('scan'))), Buffer.from('scan'))
  assert.throws(() => b.openFile(a.sealPhoto(Buffer.from('scan'))))
})

test('private photos reach an empty project; two swapped files are imported as neither', async t => {
  let r = room(t, { roomKey: KEY })
  let photos = ['one', 'two'].map(x => { let bytes = Buffer.from(`photo ${x}`); return { bytes, md5: crypto.createHash('md5').update(bytes).digest('hex') } })
  let ada = r.join('ada', photos.map(p => p.md5), { photosDir: 'photos-ada' })
  photos.forEach((p, i) => {
    let file = path.join(r.dir, `${i}.png`), s = ada.tropy.state(), id = ada.photo(i)
    fs.writeFileSync(file, p.bytes)
    ada.tropy.replace({ ...s, photos: { ...s.photos, [id]: { ...s.photos[id], path: file, protocol: 'file', mimetype: 'image/png' } } })
  })
  await ada.round()
  let rk = new RoomKey(KEY), [a, b] = photos.map(p => path.join(r.dir, 'room', 'photos', rk.photoName(p.md5)))
  let swap = () => { fs.renameSync(a, `${a}.x`); fs.renameSync(b, a); fs.renameSync(`${a}.x`, b) }
  swap()
  let ben = r.join('ben', [], { photosDir: 'photos-ben' })
  await r.settle()
  assert.equal(Object.keys(ben.tropy.state().items).length, 0)
  swap()
  await r.settle()
  assert.equal(Object.keys(ben.tropy.state().items).length, 2)
})

test('nobody can speak for Ada: not with her entries, not with her name', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>')
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  await ada.cmd('transcriptions/create', { photo: ada.photo(), text: 'Dear Sir' })
  await r.settle()
  let hers = unpack(fs.readFileSync(fileOf(r, ada))).data.entries
  let state = () => { let s = ben.tropy.state(); return [ben.notes(), Object.values(s.transcriptions).map(x => x.text), s.photos[ben.photo()].selections.length, ada.notes()] }
  let before = state()
  for (let [key, e] of Object.entries(hers)) {
    if (!/^(note|selection|transcription) /.test(key)) continue
    let v = { ...e.v, html: '<p>Forged</p>', text: 'Forged', x: 9 }
    await forge(r, 'mallory', 'mallory', { entries: { [key]: { at: 99, v } } })
    await r.settle()
    assert.deepEqual(state(), before, key)
  }
  assert.match(problems(ben), /mallory-forged/)
  for (let file of ['ada-forged.troparcel', path.basename(fileOf(r, ada)).replace('.troparcel', ' (conflicted copy).troparcel')]) {
    await forge(r, 'mallory', 'ada', { rev: Date.now() + 9e9, file })
    await r.settle()
    assert.deepEqual(state(), before)
    assert.match(problems(ben), /says it is from ada, but it is signed with a different key/)
    assert.match(problems(ada), /signed with a different key/)
  }
})

test('a file changed by someone else, under its author’s own signature, is refused', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  let text = zlib.gunzipSync(fs.readFileSync(fileOf(r, ada))).toString()
  fs.writeFileSync(fileOf(r, ada), zlib.gzipSync(text.replace('<p>A</p>', '<p>Z</p>').replace(/"rev":\d+/, `"rev":${Date.now() + 1e6}`)))
  await ben.round()
  assert.deepEqual(ben.notes(), ['A— ada'])
  assert.match(problems(ben), /changed by someone other than its author/)
})

test('two keys for a name nobody knew yet: neither is trusted', async t => {
  let r = room(t)
  await forge(r, 'x', 'ada', { file: 'one.troparcel', entries: { 'tag i:c1 x': { at: 1, v: { name: 'X' } } } })
  await forge(r, 'y', 'Ada', { file: 'two.troparcel', entries: { 'tag i:c1 y': { at: 1, v: { name: 'Y' } } } })
  let ben = r.join('ben'); await ben.round()
  assert.deepEqual(ben.tags(), [])
  assert.match(problems(ben), /one.troparcel[^]*two.troparcel/)
})

test('Ada’s older file coming back changes nothing, before and after a restart, and is reported if it stays', async t => {
  let clock = Date.now()
  let r = room(t, { now: () => clock })
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  let old = fs.readFileSync(fileOf(r, ada))
  clock += MINUTE
  await ada.note('<p>B</p>'); await ada.field('Newer'); await r.settle()
  fs.writeFileSync(fileOf(r, ada), old)
  await ben.round(); ben.restart(); await ben.round()
  assert.deepEqual([ben.notes(), ben.title()], [['A— ada', 'B— ada'], 'Newer'])
  assert.equal(problems(ben), '')
  clock += 11 * MINUTE
  assert.match(problems(ben), /ada in the folder is older/)
  await ada.round() // her own Troparcel puts it right
  await ben.round()
  assert.equal(problems(ben), '')
  assert.notDeepEqual(fs.readFileSync(fileOf(r, ada)), old)
})

test('conflicted copies, as four sync apps name them: the newest version wins', async t => {
  for (let rename of [
    n => n.replace('.', ' (conflicted copy 2026-12-28 101500).'), // Nextcloud
    n => n.replace('.', ' (Ada’s conflicted copy 2026-12-28).'), // Dropbox
    n => n.replace('.', '.sync-conflict-20261228-101500-ABCDEFG.'), // Syncthing
    n => n.replace('.', '-LAPTOP.') // OneDrive
  ]) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.note('<p>A</p>'); await ada.round()
    let old = fs.readFileSync(fileOf(r, ada))
    await ada.note('<p>B</p>'); await ada.round()
    let copy = path.join(r.dir, 'room', rename(path.basename(fileOf(r, ada))))
    // the newest is the copy, the older one has the real name
    fs.writeFileSync(copy, fs.readFileSync(fileOf(r, ada)))
    fs.writeFileSync(fileOf(r, ada), old)
    await ben.round()
    assert.deepEqual(ben.notes(), ['A— ada', 'B— ada'])
    assert.equal(problems(ben), '')
  }
})

test('my record put back from a backup loses nothing for anyone', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await ada.field('Old'); await r.settle()
  let state = fs.readFileSync(path.join(r.dir, 'ada.state'))
  await ada.note('<p>B</p>'); await ada.field('New'); await r.settle()
  fs.writeFileSync(path.join(r.dir, 'ada.state'), state)
  ada.restart(); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['A', 'B'], ['A— ada', 'B— ada']])
  assert.deepEqual([ada.title(), ben.title()], ['New', 'New'])
  await ada.field('Newest'); await r.settle()
  assert.equal(ben.title(), 'Newest')
})

test('one project on two computers: the newer value reaches both, and the files come to rest', async t => {
  let r = room(t)
  let desk = r.join('ada'); await desk.note('<p>A</p>'); await desk.field('One'); await desk.round()
  let laptop = r.join('ada', ['c1'], { home: 'laptop' }), ben = r.join('ben')
  await r.settle()
  await laptop.field('Two'); await laptop.note('<p>B</p>'); await laptop.round(); await r.settle()
  assert.deepEqual([desk, laptop, ben].map(p => p.title()), ['Two', 'Two', 'Two'])
  assert.deepEqual([desk, laptop, ben].map(p => p.notes().length), [2, 2, 2])
  await desk.field('D'); await laptop.field('L'); await r.settle(4)
  assert.equal(new Set([desk, laptop, ben].map(p => p.title())).size, 1)
  let rest = fs.readFileSync(fileOf(r, desk)); await r.settle()
  assert.deepEqual(fs.readFileSync(fileOf(r, desk)), rest)
})

test('one project changed on two computers before either sees the other: both end with one value', async t => {
  let r = room(t)
  for (let d of ['desk', 'lap']) fs.mkdirSync(path.join(r.dir, d))
  let desk = r.join('ada', ['c1'], { folder: 'desk' }), lap = r.join('ada', ['c1'], { folder: 'lap', home: 'laptop' })
  let file = d => path.join(r.dir, d, desk.sync.folder.own)
  await desk.field('One'); await desk.round()
  fs.copyFileSync(file('desk'), file('lap')); await lap.round()
  await desk.field('D'); await lap.field('L')
  await desk.round(); await new Promise(r => setTimeout(r, 3)); await lap.round() // lap wrote last
  for (let [from, to, p] of [['lap', 'desk', desk], ['desk', 'lap', lap]]) { fs.copyFileSync(file(from), file(to)); await p.round() }
  assert.deepEqual([desk.title(), lap.title()], ['L', 'L'])
  assert.deepEqual([...desk.sync.differences, ...lap.sync.differences], [])
  let rest = fs.readFileSync(file('desk')); await desk.round()
  assert.deepEqual(fs.readFileSync(file('desk')), rest)
})

for (let when of ['before', 'after']) test(`a crash just ${when} the file is written loses and doubles nothing`, async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  await ada.note('<p>B</p>')
  let rename = fs.renameSync
  fs.renameSync = (from, to) => { if (to.endsWith('.troparcel') && when === 'before') throw new Error('crash'); rename(from, to); if (to.endsWith('.troparcel')) throw new Error('crash') }
  try { await assert.rejects(ada.round(), /crash/) } finally { fs.renameSync = rename }
  ada.restart(); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['A', 'B'], ['A— ada', 'B— ada']])
  assert.ok(!ada.sync.elsewhere, 'her own file is not another computer’s')
})

test('a name that is taken writes nothing, until its key is copied here', async t => {
  let r = room(t)
  let ada = r.join('ada'); await ada.note('<p>A</p>'); await ada.round()
  let before = fs.readdirSync(path.join(r.dir, 'room'))
  let other = r.join('Ada', ['c1'], { keys: 'keys-other' })
  await assert.rejects(other.round(), /Someone called Ada is already here.*Ada-laptop/)
  assert.deepEqual(fs.readdirSync(path.join(r.dir, 'room')), before)
  fs.copyFileSync(path.join(r.dir, 'keys', 'ada.json'), path.join(r.dir, 'keys-other', 'ada.json'))
  other.restart(); await r.settle()
  assert.deepEqual(other.notes(), ['A— ada'])
})

test('a damaged key file is never replaced by a new key', async t => {
  let r = room(t)
  r.join('ada')
  let file = path.join(r.dir, 'keys', 'ada.json')
  assert.equal(fs.statSync(file).mode & 0o077, 0)
  fs.writeFileSync(file, 'half')
  assert.throws(() => Signer.load(path.join(r.dir, 'keys'), 'ada'), /cannot be read/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'half')
})

test('after a clock that ran a year ahead, later changes still arrive', async t => {
  let clock = Date.now() + 365 * 24 * 60 * MINUTE
  let r = room(t, { now: () => clock })
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  clock = Date.now()
  await ada.note('<p>B</p>'); await r.settle(); ada.restart()
  await ada.note('<p>C</p>'); await r.settle()
  assert.deepEqual(ben.notes(), ['A— ada', 'B— ada', 'C— ada'])
})

test('a file with one wrong thing in it is as good as not there', async t => {
  let r = room(t)
  let ada = r.join('ada'); await ada.note('<p>A</p>')
  let good = { 'tag i:c1 bad': { at: 1, v: { name: 'Bad' } } }
  let tag = tagOf('mallory')
  let cases = {
    'unknown kind': { 'poem i:c1 x': { at: 1, v: {} } },
    'at 0': { 'tag i:c1 x': { at: 0, v: { name: 'x' } } },
    'at 1.5': { 'tag i:c1 x': { at: 1.5, v: { name: 'x' } } },
    'at 2^50': { 'tag i:c1 x': { at: 2 ** 50, v: { name: 'x' } } },
    'note without text': { [`note ${tag}-1`]: { at: 1, v: { on: 'p:c1' } } },
    'note without a place': { [`note ${tag}-1`]: { at: 1, v: { html: 'x' } } },
    'region without size': { [`selection ${tag}-1`]: { at: 1, v: { on: 'p:c1', x: 1 } } },
    'item without photos': { 'item c9': { at: 1, v: { photos: [] } } }
  }
  for (let [what, entries] of Object.entries(cases)) {
    await forge(r, 'mallory', 'mallory', { entries: { ...good, ...entries } })
    await r.settle()
    assert.deepEqual(ada.tags(), [], what)
  }
  await forge(r, 'mallory', 'mallory', { entries: good })
  await r.settle()
  assert.deepEqual(ada.tags(), ['Bad'], 'and the same file without it is accepted')
  // names every object answers to
  await forge(r, 'mallory', 'mallory', { rev: Date.now() + 1000, entries: { ...good, 'tag i:constructor x': { at: 1, v: { name: 'x' } }, 'tag i:__proto__ x': { at: 1, v: { name: 'x' } } } })
  await r.settle()
  assert.deepEqual(r.warnings, [])
})

test('a newer format asks for an update, and a bomb does not fill the memory', async t => {
  let r = room(t)
  let ada = r.join('ada')
  fs.writeFileSync(path.join(r.dir, 'room', 'new.troparcel'), zlib.gzipSync('{"format":2}\nwhatever'))
  fs.writeFileSync(path.join(r.dir, 'room', 'bomb.troparcel'), zlib.gzipSync(Buffer.alloc(257 * 1024 * 1024)))
  let before = process.memoryUsage().rss
  await ada.round()
  assert.match(problems(ada), /new.troparcel was written by a newer Troparcel. Update/)
  assert.match(problems(ada), /bomb.troparcel is too large/)
  assert.ok(process.memoryUsage().rss - before < 700 * 1024 * 1024)
})

test('names that look alike as file names get a file each', async t => {
  let r = room(t)
  for (let n of ['a/b', 'a:b', 'Ada', 'ada']) { let p = r.join(n); await p.round() }
  let names = fs.readdirSync(path.join(r.dir, 'room'))
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, 4)
})

test('a newcomer waits for a file still being copied, but not for ever', async t => {
  let clock = Date.now()
  let r = room(t, { now: () => clock })
  let ada = r.join('ada'); await ada.note('<p>A</p>'); await ada.round()
  fs.writeFileSync(path.join(r.dir, 'room', 'cyn-1.troparcel'), 'half')
  let ben = r.join('ben'); await ben.note('<p>B</p>'); await ben.round()
  assert.deepEqual(ben.notes(), ['B'])
  assert.match(problems(ben), /still copying: cyn-1.troparcel/)
  clock += 11 * MINUTE
  await ben.round()
  assert.deepEqual(ben.notes(), ['A— ada', 'B'])
  assert.match(problems(ben), /damaged: cyn-1.troparcel/)
})

test('a large file waits before it is written again; “share now” does not', async t => {
  let clock = Date.now()
  let r = room(t, { now: () => clock })
  let ada = r.join('ada')
  await ada.note(`<p>${crypto.randomBytes(200000).toString('base64')}</p>`); await ada.round()
  let size = () => Object.keys(unpack(fs.readFileSync(fileOf(r, ada))).data.entries).length
  await ada.note('<p>A</p>'); await ada.round()
  assert.equal(size(), 1)
  assert.equal(ada.sync.folder.due, false)
  await ada.sync.round({ urgent: true })
  assert.equal(size(), 2)
  await ada.note('<p>B</p>'); await ada.round()
  clock += MINUTE
  assert.equal(ada.sync.folder.due, true)
  await ada.round()
  assert.equal(size(), 3)
})
