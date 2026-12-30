'use strict'

/**
 * Much new work arrives, and each thing takes long to reach the disk. What the
 * person changes, and what Tropy writes by itself, need the same database: they
 * must get it too, or the change is lost and Tropy 1.17 closes the project.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { room, TITLE, type } = require('../harness/room')
const { slowDisk } = require('../harness/slow-disk')

const HARD_DISK = 170 // ms that a note takes in a .tpy project there, measured in Tropy 1.17.3
const upTo = n => Array.from({ length: n }, (_, i) => i)
const settled = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)))

/** ada wrote `n` notes; ben, whose disk needs `takes(action)` ms, gets them in `arrive()`. */
async function arriving(t, n, takes) {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben', ['c1', 'c2'])
  await r.settle(1)
  for (let i of upTo(n)) await ada.note(`<p>Note ${i}</p>`)
  await ada.round()
  let disk = slowDisk(t, ben.tropy, { takes })
  return { r, ada, ben, disk, arrive: () => disk.until(ben.round()) }
}

/** Run `act` each time ben's Tropy has made a note, until it says true. */
function onNote(ben, act) {
  let seen = 0
  let stop = ben.tropy.store.subscribe(() => {
    let { length } = ben.notes()
    if (length === seen) return
    seen = length
    if (act(length)) stop()
  })
}

/** Until `stop()`, ben changes the title of the second item, a second after the last change was saved. */
function keepsEditing(ben, disk) {
  let stopped = false, n = 0
  let again = async () => {
    await disk.sleep(1000)
    if (stopped) return
    let text = `Mine ${++n}`
    ben.tropy.store.dispatch({ type: 'metadata.save', payload: { ids: [2], data: { [TITLE]: { text, type } } }, meta: { cmd: 'project' } })
    while (Object.values(ben.tropy.state().activities).includes('metadata.save')) await disk.sleep(10)
    assert.equal(ben.title(1), text, 'what ben typed is not lost')
    return again()
  }
  let done = again()
  done.catch(() => {})
  return () => { stopped = true; return done }
}

for (let ms of [60, 130, HARD_DISK, 400]) {
  test(`${ms} ms for each note: the person’s changes and Tropy’s own write get in between`, async t => {
    let { ben, disk, arrive } = await arriving(t, 120, () => ms)
    let access
    onNote(ben, () => { access = disk.write('access', ms); return true })
    let stop = keepsEditing(ben, disk)
    await arrive()
    await disk.until(stop())
    await disk.until(access)
    assert.equal(ben.notes().length, 120)
    let own = disk.of('metadata.save')
    assert.ok(own.count > 3)
    assert.deepEqual([own.failed, disk.of('access').failed], [0, 0])
    let longest = Math.max(own.longest, disk.of('access').longest)
    assert.ok(longest < 2500, `half of the 5 s that Tropy waits; it was ${longest} ms`)
  })
}

test('30 to 39 ms for each of 1,500 notes, and the person changes something all the time: no change waits long', async t => {
  let seed = 1
  let random = n => (seed = seed * 48271 % 2147483647) % n
  let { disk, arrive } = await arriving(t, 1500, () => 30 + random(10))
  let isOver = false
  let own = (async () => {
    for (; !isOver; await disk.sleep(random(100))) await disk.write('own', 30 + random(10))
  })()
  await arrive()
  isOver = true
  await disk.until(own)
  let { count, longest } = disk.of('own')
  assert.ok(count > 100, `${count} changes`)
  assert.ok(longest < 1500, `the longest wait was ${longest} ms`)
})

test('one thing that takes more than a second: the next one lets others in first', async t => {
  let { ben, disk, arrive } = await arriving(t, 10, () => 1500)
  let stop = keepsEditing(ben, disk)
  await arrive()
  await disk.until(stop())
  assert.equal(disk.of('metadata.save').failed, 0)
  assert.ok(disk.of('metadata.save').longest <= 1600)
})

test('a quick disk: the notes follow each other as before', async t => {
  let { ben, disk, arrive } = await arriving(t, 400, () => 15)
  let from = disk.now
  await arrive()
  assert.equal(ben.notes().length, 400)
  assert.equal(disk.now - from, 400 * (15 + 2 * 2))
})

test('regions on a large photo, on a quick disk: Tropy reads the photo without the lock, and nothing waits', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  for (let x of upTo(20)) await ada.cmd('selection.create', { photo: ada.photo(), x, y: 2, width: 3, height: 4, angle: 0 })
  await ada.round()
  let disk = slowDisk(t, ben.tropy, { takes: () => 2, reads: () => 300 })
  await disk.until(ben.round())
  assert.equal(disk.now, 20 * (300 + 2 + 2 * 2))
})

for (let how of ['finish', 'leave']) {
  test(`Troparcel stops (${how}) while it lets others in: it does not wait for the end of that`, async t => {
    let { ben, disk, arrive } = await arriving(t, 20, () => 1200)
    let at
    onNote(ben, () => { settled().then(() => { at = disk.now; ben.sync.tropy.adapter[how]() }); return true })
    await arrive().catch(err => assert.ok(err.left, err.message))
    assert.equal(ben.notes().length, 1)
    assert.equal(disk.now, at)
  })
}

test('typed in a colleague’s new note while others are let in: it is the person’s edit', async t => {
  let { r, ada, ben, disk, arrive } = await arriving(t, 1, () => 1200)
  onNote(ben, () => { settled().then(() => ben.rewrite('Typed meanwhile')); return true })
  await arrive()
  ada.rewrite('Newer'); await ada.round()
  await disk.until(r.settle())
  assert.ok(ben.notes().includes('Typed meanwhile'), ben.notes().join())
})

test('a colleague’s region moved while others are let in: it is the person’s edit', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  let where = p => p.tropy.state().selections[p.tropy.state().photos[p.photo()].selections[0]]
  let move = (p, x) => p.tropy.store.dispatch({ type: 'selection.save', payload: { id: where(p).id, data: { x } }, meta: { cmd: 'project' } })
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  await r.settle()
  move(ada, 5); await settled(); await ada.round()
  let disk = slowDisk(t, ben.tropy, { takes: () => 1200 })
  let stop = ben.tropy.store.subscribe(() => {
    if (where(ben).x !== 5) return
    stop()
    settled().then(() => { ben.tropy.perform = (_, end) => setImmediate(end); move(ben, 9) })
  })
  await disk.until(ben.round())
  assert.equal(where(ben).x, 9)
  move(ada, 7); await settled(); await ada.round()
  await disk.until(r.settle())
  assert.equal(where(ben).x, 9, 'a newer place does not go over it')
})

test('a colleague’s region, come with its photo, is moved while others are let in: it is the person’s edit', async t => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-let-in-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let r = room(t)
  let file = path.join(dir, 'a.jpg'), bytes = Buffer.from('the photo a')
  fs.writeFileSync(file, bytes)
  let ada = r.join('ada', [crypto.createHash('md5').update(bytes).digest('hex')], { photosDir: 'photos-ada' })
  let s = ada.tropy.state(), id = ada.photo()
  ada.tropy.replace({ ...s, photos: { ...s.photos, [id]: { ...s.photos[id], path: file, protocol: 'file', mimetype: 'image/jpeg' } } })
  await ada.cmd('selection.create', { photo: id, x: 1, y: 2, width: 3, height: 4, angle: 0 })
  let ben = r.join('ben', [], { photosDir: 'photos-ben' })
  let region = p => Object.values(p.tropy.state().selections)[0]
  let move = (p, x) => p.tropy.store.dispatch({ type: 'selection.save', payload: { id: region(p).id, data: { x } }, meta: { cmd: 'project' } })
  await ada.round(); await ada.round()
  let disk = slowDisk(t, ben.tropy, { takes: () => 1200 })
  let stop = ben.tropy.store.subscribe(() => {
    if (!region(ben)) return
    stop()
    settled().then(() => { ben.tropy.perform = (_, end) => setImmediate(end); move(ben, 9) })
  })
  await disk.until(ben.round())
  assert.equal(region(ben).x, 9)
  move(ada, 7); await settled(); await ada.round()
  for (let i = 0; i < 3; i++) await disk.until(ben.round())
  assert.equal(region(ben).x, 9, 'a newer place does not go over it')
})
