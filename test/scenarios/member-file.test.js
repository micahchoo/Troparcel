'use strict'

/** What a sync app, a stranger or bad luck can do to the files in a room. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { room } = require('../harness/room')
const { written } = require('../harness/fake-tropy')
const { pack, unpack, tagOf } = require('../../src/folder-room/member-file')
const { Signer, RoomKey } = require('../../src/folder-room/keys')
const { finish } = require('../../src/folder-room/slices')

const KEY = RoomKey.generate()
const MINUTE = 60 * 1000
const fileOf = (r, p) => path.join(r.dir, 'room', p.sync.folder.own)
/** This computer's record as it is now; the function returned puts it back. */
function recordOf(r, p) {
  let files = ['', '.log'].map(end => path.join(r.dir, `${p.me}.state${end}`)).filter(f => fs.existsSync(f)).map(f => [f, fs.readFileSync(f)])
  return () => {
    fs.rmSync(path.join(r.dir, `${p.me}.state.log`), { force: true })
    for (let [f, bytes] of files) fs.writeFileSync(f, bytes)
  }
}
const problems = p => p.sync.folder.problems().join('\n')
/** Sign and write a file as anyone with their own key could. */
async function forge(r, who, name, { roomKey = null, rev = Date.now(), entries = {}, items = {}, file = `${name}-forged.troparcel`, ...more } = {}) {
  let { bytes } = await pack({ name, rev, wrote: new Date().toISOString(), items, entries, ...more }, Signer.load(path.join(r.dir, `keys-${who}`), who), roomKey && new RoomKey(roomKey))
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

test('two members seal one photo to the same bytes, and a photo does not open as a member’s file', async t => {
  let [a, b] = [new RoomKey(KEY), new RoomKey(KEY)]
  let seal = (key, text) => finish(key.sealPhoto(Buffer.from(text)))
  assert.deepEqual(seal(a, 'scan'), seal(b, 'scan'))
  assert.notDeepEqual(seal(a, 'scan'), seal(a, 'scam'))
  assert.deepEqual(finish(b.openPhoto(seal(a, 'scan'))), Buffer.from('scan'))
  assert.throws(() => b.openFile(seal(a, 'scan')))
})

test('a photo of any size seals to the bytes that 7.2.0 wrote, and one changed byte in it is noticed', () => {
  let key = new RoomKey(Buffer.alloc(32, 7).toString('base64url'))
  for (let [size, sum] of [ // SHA-256 of what 7.2.0 made
    [0, '8bcab11ef8cea00bc7a608f5c7c240e0ce1cfd1f7f14f04810e59bfc453a08fc'],
    [4, 'e3cd19085edae858533a4e9a2e780f0e5aa4b2e59efef45d71efd1d68d9df4e0'],
    [1048576, 'd46f93665452451c250690d7b694703414d721919c55d73549172d33b1479ba9'],
    [3145733, '30b2553b932cd018bb94d53edccc4e61e6dc33dd5c5498afb9e7cbb6caa985e5']
  ]) {
    let photo = Buffer.alloc(size, 'scan')
    let sealed = finish(key.sealPhoto(photo))
    assert.equal(crypto.createHash('sha256').update(sealed).digest('hex'), sum, `${size} bytes`)
    assert.deepEqual(finish(key.openPhoto(sealed)), photo)
    sealed[sealed.length - 1] ^= 1
    assert.throws(() => finish(key.openPhoto(sealed)), `${size} bytes`)
  }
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

test('a note arrives without its scripts, and its author’s name as plain text', async t => {
  let r = room(t)
  let ada = r.join('ada')
  await forge(r, 'mallory', '<b>x', { file: 'x.troparcel', entries: { [`note ${tagOf('<b>x')}-1`]: { at: 1, v: { on: 'p:c1', html: '<p onclick="alert(1)">Hi<script>alert(1)</script></p>' } } } })
  let html
  ada.tropy.store.dispatch = (send => a => { if (a.type === 'note.create') html = a.payload.text; return send(a) })(ada.tropy.store.dispatch)
  await r.settle()
  assert.equal(html, `<p>Hi</p><p><sub><a href="troparcel:${tagOf('<b>x')}-1">— &lt;b&gt;x</a></sub></p>`)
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
  let putBack = recordOf(r, ada)
  await ada.note('<p>B</p>'); await ada.field('New'); await r.settle()
  putBack(); ada.restart(); await r.settle()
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
  let { rename } = fs.promises
  fs.promises.rename = async (from, to) => { if (to.endsWith('.troparcel') && when === 'before') throw new Error('crash'); await rename(from, to); if (to.endsWith('.troparcel')) throw new Error('crash') }
  try { await assert.rejects(ada.round(), /crash/) } finally { fs.promises.rename = rename }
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
  await assert.rejects(r.join('Ada').round(), /already here as “ada”/)
  let same = r.join('ada', ['c1'], { keys: 'keys-other', home: 'laptop' })
  await same.round(); await same.round()
  assert.deepEqual(same.notes(), ['A'])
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

test('a newer format asks for an update, and a bomb is refused', async t => {
  let r = room(t)
  let ada = r.join('ada')
  fs.writeFileSync(path.join(r.dir, 'room', 'new.troparcel'), zlib.gzipSync('{"format":2}\nwhatever'))
  fs.writeFileSync(path.join(r.dir, 'room', 'bomb.troparcel'), zlib.gzipSync(Buffer.alloc(257 * 1024 * 1024)))
  await ada.round()
  assert.match(problems(ada), /new.troparcel was written by a newer Troparcel. Update/)
  assert.match(problems(ada), /bomb.troparcel is too large/)
})

test('names that look alike as file names get a file each', async t => {
  let r = room(t)
  for (let n of ['a/b', 'a:b', 'a?b']) { let p = r.join(n); await p.round() }
  let names = fs.readdirSync(path.join(r.dir, 'room'))
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, 3)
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

// --- What a member, or anyone who can write to the folder, could do to the others

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const T = 'http://www.w3.org/2001/XMLSchema#string'
/** The project as it was `days` ago, or put back later: every stamp moves. */
const aged = (s, days) => {
  let old = x => ({ ...x, modified: new Date(Date.now() - days * 24 * 60 * MINUTE), created: new Date(Date.now() - days * 24 * 60 * MINUTE) })
  let all = slice => Object.fromEntries(Object.entries(slice).map(([k, v]) => [k, old(v)]))
  return { ...s, items: all(s.items), photos: all(s.photos), selections: all(s.selections), notes: all(s.notes) }
}

test('a region that its author resizes keeps everyone’s notes on it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  let region = p => p.tropy.state().photos[p.photo()].selections[0]
  await ada.cmd('note.create', { text: '<p>A</p>', photo: ada.photo(), selection: region(ada) }); await r.settle()
  await ben.cmd('note.create', { text: '<p>B</p>', photo: ben.photo(), selection: region(ben) }); await r.settle()
  await ada.cmd('selection.save', { id: region(ada), data: { width: 99 } }); await r.settle()
  assert.equal(ben.tropy.state().selections[region(ben)].width, 99)
  assert.deepEqual([ada.notes(), ben.notes()], [['A', 'B— ben'], ['A— ada', 'B']])
})

for (let shareDeletions of [false, true]) {
  test(`a project put back from a backup takes the group’s newer work, and undoes none of it (deletions ${shareDeletions ? '' : 'not '}shared)`, async t => {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    let set = () => { for (let p of r.group) p.sync.shareDeletions = shareDeletions }
    set()
    await ada.field('Draft'); await ada.note('<p>v1</p>'); await ben.note('<p>w1</p>'); await r.settle()
    let backup = aged(ada.tropy.state(), 1)
    await ben.field('Corrected'); ada.rewrite('v2', 'v1'); ben.rewrite('w2', 'w1')
    await ada.note('<p>new A</p>'); await ben.note('<p>new B</p>'); await r.settle()
    ada.tropy.replace(backup); ada.restart(); set(); await r.settle()
    assert.deepEqual([ada.title(), ben.title()], ['Corrected', 'Corrected'])
    assert.deepEqual(ada.notes(), ['new A', 'new B— ben', 'v2', 'w2— ben'])
    assert.deepEqual(ben.notes(), ['new A— ada', 'new B', 'v2— ada', 'w2'])
    assert.equal(ada.sync.restored, true)
    ada.restart(); await ada.round()
    assert.equal(ada.sync.restored, false)
  })
}

for (let [whose, shareDeletions] of [['ben', false], ['ada', false], ['ada', true]]) {
  test(`a new note that gets the id of ${whose}’s deleted one is a new note (deletions ${shareDeletions ? '' : 'not '}shared)`, async t => {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    for (let p of r.group) p.sync.shareDeletions = shareDeletions
    await (whose === 'ada' ? ada : ben).note('<p>first</p>'); await r.settle()
    let { id } = ada.tropy.notes()[0]
    await ada.cmd('note.delete', [id]); await r.settle()
    let s = ada.tropy.state(), p = ada.photo()
    ada.tropy.replace({ ...s, notes: { ...s.notes, [id]: { id, ...written('<p>second</p>'), photo: p, selection: null, created: new Date() } }, photos: { ...s.photos, [p]: { ...s.photos[p], notes: [id] } } })
    await r.settle()
    assert.deepEqual(ada.notes(), ['second'])
    assert.deepEqual(ben.notes(), whose === 'ben' ? ['first', 'second— ada'] : shareDeletions ? ['second— ada'] : ['first— ada', 'second— ada'])
  })
}

test('undoing a delete brings back the same note, not a second one', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  for (let p of r.group) p.sync.shareDeletions = false
  await ada.note('<p>A</p>'); await ben.note('<p>B</p>'); await r.settle()
  let before = ada.tropy.state()
  await ada.cmd('note.delete', ada.tropy.notes().map(n => n.id)); await r.settle()
  ada.tropy.replace({ ...ada.tropy.state(), photos: before.photos }); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['A', 'B— ben'], ['A— ada', 'B']])
  ada.rewrite('A2', 'A'); ben.rewrite('B2', 'B'); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['A2', 'B2— ben'], ['A2— ada', 'B2']])
})

test('an entry that Tropy or the page could choke on refuses its file, and stops nobody', async t => {
  let mt = tagOf('mallory')
  let deep = JSON.parse('['.repeat(1000) + ']'.repeat(1000))
  let photo = { checksum: '0'.repeat(32) }
  let bad = {
    'a field with no address': { entries: { 'field i:c1 lists': { at: 1, v: { text: 'x', type: 't' } } } },
    'a field called @id': { entries: { 'field i:c1 @id': { at: 1, v: { text: 'x', type: 't' } } } },
    'an angle that is no number': { entries: { [`selection ${mt}-1`]: { at: 1, v: { on: 'p:c1', x: 1, y: 1, width: 1, height: 1, angle: { toString: 1, valueOf: 1 } } } } },
    'a deep value': { entries: { [`transcription ${mt}-1`]: { at: 1, v: { on: 'p:c1', text: 't', data: deep } } } },
    'a file name that is no text': { entries: { 'item zz': { at: 1, v: { photos: [{ ...photo, filename: 5 }] } } } },
    'a template with no fields': { entries: { 'item zz': { at: 1, v: { photos: [photo], template: 'urn:x', definition: {} } } } },
    'a time that is no text': { wrote: { toString: 1, valueOf: 1 } },
    'an endless note': { entries: { [`note ${mt}-1`]: { at: 1, v: { on: 'p:c1', html: 'a'.repeat(2 ** 20 + 1) } } } }
  }
  for (let [what, more] of Object.entries(bad)) {
    let r = room(t)
    let ada = r.join('ada', ['c1'], { photosDir: 'pa' }), ben = r.join('ben', ['c1'], { photosDir: 'pb' })
    await r.settle(1); await forge(r, 'mallory', 'mallory', more)
    await ada.note('<p>A</p>'); await r.settle()
    assert.deepEqual(ben.notes(), ['A— ada'], what)
    assert.match(problems(ben), /mallory-forged/, what)
    assert.deepEqual(r.warnings.filter(w => !/could not share photo/.test(w)), [], what) // these photos have no file
  }
})

test('a number at the limit does not shut out whoever corrects it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await forge(r, 'mallory', 'mallory', { entries: { [`field i:c1 ${TITLE}`]: { at: 2 ** 48, v: { text: 'x', type: T } } } })
  await r.settle()
  await ada.field('Letter'); await ada.note('<p>A</p>'); await r.settle()
  assert.deepEqual(ben.notes(), ['A— ada'])
  await ada.field('Letter, again'); await r.settle()
  assert.deepEqual([problems(ada), problems(ben)], ['', ''])
  assert.equal(ada.title(), 'Letter, again')
})

test('a junk file, or one of the other kind, does not stop the members of a room', async t => {
  for (let [roomKey, name, bytes] of [[null, 'x.sealed', ''], [KEY, 'x.troparcel', ''], [KEY, 'x.sealed', 'TPS1' + '0'.repeat(20)]]) {
    let r = room(t, { roomKey })
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.note('<p>A</p>'); await r.settle()
    let dir = path.join(r.dir, 'room')
    for (let n of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, n))
    fs.writeFileSync(path.join(dir, name), bytes)
    await ada.note('<p>B</p>'); await r.settle()
    assert.deepEqual(ben.notes(), ['A— ada', 'B— ada'])
  }
})

test('a note made only of “<” takes no time', async t => {
  let r = room(t)
  let ben = r.join('ben'); await r.settle(1)
  await forge(r, 'mallory', 'mallory', { entries: { [`note ${tagOf('mallory')}-1`]: { at: 1, v: { on: 'p:c1', html: '<'.repeat(200000) } } } })
  await ben.note('<p>B</p>')
  let from = Date.now(); await ben.round()
  assert.ok(Date.now() - from < 2000)
})

test('a file from another room, or taken out of a private one, is not believed', async t => {
  let other = RoomKey.generate()
  for (let [here, there] of [[KEY, other], [null, KEY], [KEY, null]]) {
    let r = room(t, { roomKey: here })
    fs.mkdirSync(path.join(r.dir, 'there'))
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.note('<p>A</p>'); await r.settle()
    let away = r.join('ada', ['c1'], { folder: 'there', home: 'away', key: there })
    await away.note('<p>Secret</p>'); await away.round(); r.group.pop()
    let bytes = fs.readFileSync(path.join(r.dir, 'there', away.sync.folder.own))
    if (there) bytes = new RoomKey(there).openFile(bytes)
    fs.writeFileSync(path.join(r.dir, 'room', here ? 'z.sealed' : 'z.troparcel'), here ? new RoomKey(here).sealFile(bytes) : bytes)
    await r.settle()
    assert.deepEqual([ada.notes(), ben.notes()], [['A'], ['A— ada']])
  }
})

test('a signature written another way is not the signature', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  let plain = zlib.gunzipSync(fs.readFileSync(fileOf(r, ada))), end = plain.indexOf(10), head = JSON.parse(plain.subarray(0, end))
  head.sig = '~' + head.sig
  fs.writeFileSync(fileOf(r, ada), zlib.gzipSync(Buffer.concat([Buffer.from(JSON.stringify(head) + '\n'), plain.subarray(end + 1)])))
  await ben.round()
  assert.match(problems(ben), /changed by someone other than its author/)
})

test('an edit still arrives after a crash between a change in Tropy and its record', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>v1</p>'); await r.settle()
  let putBack = recordOf(r, ben)
  ada.rewrite('v2'); await ada.round(); await ben.round()
  putBack(); ben.restart(); await r.settle()
  ada.rewrite('v3'); await r.settle()
  assert.deepEqual(ben.notes(), ['v3— ada'])
})

test('a lost key says so before anything is shared under a new one', async t => {
  let r = room(t)
  let ada = r.join('ada'); await ada.note('<p>A</p>'); await r.settle()
  fs.rmSync(path.join(r.dir, 'keys'), { recursive: true })
  assert.throws(() => ada.restart(), /not the key you used in this room before/)
})

test('a name that only looks like someone else’s is taken', async t => {
  for (let name of ['ada\u200b~x', 'a da~x', 'ＡDA~x']) {
    let r = room(t)
    let ada = r.join('ada~1'), ben = r.join('ben~2')
    await ada.note('<p>A</p>'); await r.settle()
    await forge(r, 'mallory', name, { entries: { [`note ${tagOf(name)}-1`]: { at: 1, v: { on: 'p:c1', html: '<p>I resign</p>' } } }, file: 'm.troparcel' })
    await r.settle()
    assert.deepEqual(ben.notes(), ['A— ada'], JSON.stringify(name))
  }
})

test('a note too large to share stays here, says so, and does not take the rest with it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  let huge = 'x'.repeat(2 ** 20 + 1)
  await ada.note('<p>A</p>'); await r.settle()
  await ada.note(`<p>Long ${huge}</p>`); await ada.note('<p>B</p>'); await r.settle()
  assert.deepEqual(ben.notes(), ['A— ada', 'B— ada'])
  assert.match(problems(ada), /do not see it: note “Long xxx/)
  ada.rewrite(huge, 'A'); await r.settle()
  assert.deepEqual(ben.notes(), ['A— ada', 'B— ada'])
})

test('a clock set back a year does not hold changes back', async t => {
  let clock = Date.now() + 365 * 24 * 60 * MINUTE
  let r = room(t, { now: () => clock })
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note(`<p>${crypto.randomBytes(200000).toString('base64')}</p>`); await ada.round()
  clock = Date.now()
  await ada.note('<p>B</p>'); await r.settle()
  assert.ok(ben.notes().includes('B— ada'))
})

test('one edit beside much text: none of that is gone through again until the file is due, and then never all in one go', async t => {
  let clock = Date.now()
  let r = room(t, { now: () => clock })
  let ada = r.join('ada'), ben = r.join('ben')
  for (let i = 0; i < 8; i++) await ada.note(`<p>${crypto.randomBytes(200000).toString('base64')}</p>`)
  await ada.round()
  let made = []
  let { stringify } = JSON
  t.mock.method(JSON, 'stringify', (...args) => {
    let text = stringify(...args)
    made.push((text || '').length)
    return text
  })
  await ada.field('Letters'); await ada.round()
  assert.ok(ada.sync.folder.waiting, 'a large file rests after a write')
  assert.ok(made.reduce((a, b) => a + b) < 100000)
  clock += 10 * MINUTE; made = []
  await ada.round()
  assert.ok(!ada.sync.folder.waiting)
  assert.ok(Math.max(...made) < 500000)
  t.mock.restoreAll()
  await r.settle()
  assert.equal(ben.title(), 'Letters')
  assert.equal(ben.notes().length, 8)
})

test('a key that was half written when Tropy stopped does not shut its owner out', t => {
  let r = room(t)
  let keys = path.join(r.dir, 'new-keys')
  let write = fs.writeFileSync
  t.mock.method(fs, 'writeFileSync', (file, body, options) => {
    write(file, body.slice(0, 40), options)
    throw new Error('no space left')
  })
  assert.throws(() => Signer.load(keys, 'ada'), /no space left/)
  t.mock.restoreAll()
  let { key } = Signer.load(keys, 'ada')
  assert.equal(Signer.load(keys, 'ada').key, key)
  assert.equal(fs.readdirSync(keys).length, 1)
})

test('two windows that make the same person’s key at once use one key', t => {
  for (let links of [true, false]) {
    let r = room(t)
    let keys = path.join(r.dir, 'new-keys')
    let other = null
    let link = fs.linkSync
    t.mock.method(fs, 'linkSync', (from, to) => {
      if (!other) { other = 'on its way'; other = Signer.load(keys, 'ada').key }
      if (!links) throw Object.assign(new Error('not supported'), { code: 'EPERM' })
      return link(from, to)
    })
    assert.equal(Signer.load(keys, 'ada').key, other)
    assert.equal(Signer.load(keys, 'ada').key, other)
    t.mock.restoreAll()
  }
})
