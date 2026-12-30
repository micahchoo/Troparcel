'use strict'

/** Much new work arrives, and Tropy takes long to make it: a round makes some of it, and the next one goes on. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { room } = require('../harness/room')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { FolderRoom } = require('../../src/folder-room/room')
const { Journal } = require('../../src/journal')
const { Sync } = require('../../src/folder-room/sync')

const BUSY = 'SQLITE_BUSY: database is locked'
const N = 6
const regions = p => p.tropy.state().photos[p.photo()].selections.map(id => p.tropy.state().selections[id])
const where = p => regions(p).map(s => s.x).sort((a, b) => a - b)
const upTo = n => Array.from({ length: n }, (_, i) => i)

/** ada marked N regions, with a note and a transcription on each. Each region takes ben's Tropy `takes` ms. */
async function marked(t, { takes }) {
  let clock = { ms: 1e12 }
  let r = room(t, { now: () => clock.ms })
  let ada = r.join('ada'), ben = r.join('ben')
  await r.settle(1)
  for (let i of upTo(N)) {
    await ada.cmd('selection.create', { photo: ada.photo(), x: i, y: 2, width: 3, height: 4, angle: 0 })
    let selection = regions(ada)[i].id
    await ada.cmd('note.create', { text: `<p>On ${i}</p>`, photo: ada.photo(), selection })
    await ada.cmd('transcriptions/create', { photo: ada.photo(), selection, text: `Seal ${i}` })
  }
  await ada.round()
  let sent = [], { dispatch } = ben.tropy.store
  ben.tropy.store.dispatch = a => {
    if (a.meta && a.meta.cmd) sent.push(a)
    if (a.type === 'selection.create') clock.ms += takes
    return dispatch(a)
  }
  let texts = p => Object.values(p.tropy.state().transcriptions).map(x => x.text).sort()
  let isWhole = p => {
    let suffix = p === ben ? '— ada' : ''
    assert.deepEqual([where(p), p.notes().filter(x => x.startsWith('On ')), texts(p)], [upTo(N), upTo(N).map(i => `On ${i}${suffix}`), upTo(N).map(i => `Seal ${i}`)])
  }
  return { r, clock, ada, ben, sent, isWhole }
}

test('a round makes regions until its turn is over; the next ones make the rest, once, and nothing counts as failed', async t => {
  let { r, ada, ben, sent, isWhole } = await marked(t, { takes: Sync.TURN / 2 })
  await ben.round()
  assert.deepEqual([regions(ben).length, ben.notes().length, ben.sync.toMake], [2, 2, N - 2])
  assert.deepEqual([ben.sync.failed.size, ben.sync.failures, ben.sync.misses, ben.sync.due, ben.sync.trouble], [0, 0, 0, false, false])
  assert.ok(ben.sync.unfinished, 'no round is skipped while something is to come')
  await ben.round()
  assert.equal(regions(ben).length, 4)
  await ben.round()
  assert.equal(ben.sync.toMake, 0)
  assert.ok(!ben.sync.unfinished)
  let count = sent.length
  assert.equal(count, 3 * N)
  await r.settle(3)
  assert.equal(sent.length, count, 'and that was all')
  isWhole(ada); isWhole(ben)
  assert.deepEqual(r.warnings, [])
})

test('however slow Tropy is, each turn makes something', async t => {
  let { ben, isWhole } = await marked(t, { takes: 10 * Sync.TURN })
  for (let i of upTo(N)) {
    await ben.round()
    assert.equal(regions(ben).length, i + 1)
  }
  await ben.round()
  isWhole(ben)
})

test('between two turns: my note goes out, a colleague’s new note comes in before more regions', async t => {
  let { ada, ben } = await marked(t, { takes: Sync.TURN })
  await ben.round()
  await ben.note('<p>Mine</p>')
  await ada.note('<p>News</p>'); await ada.round()
  await ben.round()
  assert.ok(ben.notes().includes('News— ada'))
  assert.ok(regions(ben).length < N)
  await ada.round()
  assert.ok(ada.notes().includes('Mine— ben'))
})

test('the author deletes a region that is still to come, and moves another: ben gets neither the one nor the old place', async t => {
  let { r, ada, ben } = await marked(t, { takes: Sync.TURN })
  await ben.round()
  let [here] = where(ben)
  let [gone, moved] = regions(ada).filter(s => s.x !== here)
  await ada.cmd('selection.delete', { photo: ada.photo(), selections: [gone.id] })
  await ada.cmd('selection.save', { id: moved.id, data: { x: 50, y: 2, width: 3, height: 4, angle: 0 } })
  await ada.round()
  for (let i = 0; i < N; i++) await ben.round()
  await r.settle(2)
  let expected = [...upTo(N).filter(x => x !== gone.x && x !== moved.x), 50]
  assert.deepEqual([where(ada), where(ben)], [expected, expected])
  assert.equal(ben.notes().length, N - 1)
  assert.equal(ben.sync.toMake, 0)
})

test('a region that Tropy never makes does not use up the turns of the others, and is no reason to go on at once', async t => {
  let { ben, clock } = await marked(t, { takes: Sync.TURN })
  let bad = null
  ben.tropy.fails = a => {
    if (a.type !== 'selection.create') return null
    bad = bad ?? a.payload.x
    return a.payload.x === bad ? BUSY : null
  }
  for (let i = 0; i < N; i++) await ben.round()
  assert.deepEqual(where(ben), upTo(N).filter(x => x !== bad))
  assert.equal(ben.sync.toMake, 0)
  assert.ok(ben.sync.failures <= 2, 'only the rounds that tried it count')
  ben.tropy.fails = () => null
  clock.ms += 1e6
  assert.ok(ben.sync.due)
  await ben.round()
  assert.deepEqual(where(ben), upTo(N))
})

test('Tropy refuses two regions, and takes a whole turn for each: no round follows at once, and both get their try', async t => {
  let { ben, clock } = await marked(t, { takes: Sync.TURN })
  let bad = new Set(), tries = []
  ben.tropy.fails = a => {
    if (a.type !== 'selection.create') return null
    if (bad.size < 2) bad.add(a.payload.x)
    if (!bad.has(a.payload.x)) return null
    tries.push(a.payload.x)
    return BUSY
  }
  for (let i = 0; i < 2 * N; i++) await ben.round()
  assert.deepEqual(where(ben), upTo(N).filter(x => !bad.has(x)))
  tries = []
  for (let i = 0; i < 4; i++) {
    clock.ms += 1e6
    await ben.round()
    assert.equal(ben.sync.toMake, 0)
  }
  assert.deepEqual(new Set(tries), bad)
})

test('Tropy closed between two turns: the next start makes the rest', async t => {
  let { ada, ben, isWhole } = await marked(t, { takes: Sync.TURN })
  for (let i = 0; i < N; i++) {
    await ben.round()
    ben.sync.close(); ben.restart()
  }
  await ben.round(); await ada.round()
  isWhole(ben); isWhole(ada)
})

/** ada marked N regions; ben has a FolderRoom, whose Tropy needs a whole turn for each region. */
async function opened(t, { autoSync }) {
  let { TURN } = Sync
  Sync.TURN = 0 // one region in each round
  t.after(() => { Sync.TURN = TURN })
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-turns-'))
  let shared = path.join(dir, 'letters')
  fs.mkdirSync(shared)
  let open = async (userId, tropy, more) => {
    let journal = new Journal()
    let folderRoom = new FolderRoom({ syncDir: shared, userId, dataDir: path.join(dir, `home-${userId}`), journal, syncMode: 'auto', autoSync: false, filePollInterval: 1e6, localDebounce: 20, ...more }, { info() {}, debug() {}, warn() {}, error() {} }, tropy.store)
    t.after(() => folderRoom.stop())
    return Object.assign(folderRoom, { tropy, journal })
  }
  let tropy = id => {
    let it = fakeTropy({ project: { id, name: id, path: `/${id}.tropy` } })
    seedItem(it, { id: 1, photos: ['c1'] })
    return it
  }
  let ada = await open('ada', tropy('a')), ben = await open('ben', tropy('b'), { autoSync })
  await ada.start()
  for (let x of upTo(N)) ada.tropy.store.dispatch({ type: 'selection.create', payload: { photo: 101, x, y: 2, width: 3, height: 4, angle: 0 }, meta: { cmd: 'project' } })
  await until(() => made(ada) === N)
  await ada.background()
  return { ada, ben }
}
const made = m => Object.keys(m.tropy.state().selections).length
const until = async done => { for (let i = 0; i < 500 && !done(); i++) await wait(10); assert.ok(done(), 'in time') }

test('the rounds go on by themselves, without waiting for the poll, and the page says it in one line', async t => {
  let { ben } = await opened(t, { autoSync: true })
  await ben.start()
  assert.equal(made(ben), 1)
  assert.equal(ben.dashboardStatus().toMake, N - 1)
  await until(() => made(ben) === N && !ben.dashboardStatus().toMake)
  await until(() => ben.journal.recent().length)
  await wait(50)
  assert.equal(ben.journal.recent().length, 1)
  assert.equal(made(ben), N)
})

test('“Receive now” brings all; “Share now” sends, and leaves the rest to come', async t => {
  let { ben } = await opened(t, { autoSync: false })
  await ben.start()
  await ben.share()
  assert.deepEqual([made(ben), ben.dashboardStatus().toMake], [1, N - 1])
  await ben.receive()
  assert.deepEqual([made(ben), ben.dashboardStatus().toMake], [N, 0])
})

test('Tropy closes while regions are still to come: it does not wait for them', async t => {
  let { ben } = await opened(t, { autoSync: true })
  await ben.start()
  await ben.stop()
  let there = made(ben)
  assert.ok(there < N)
  await wait(50)
  assert.equal(made(ben), there)
})

for (let isLost of [false, true]) {
  test(`a project is put back from a backup${isLost ? ', and the record is lost' : ''}: my own regions all come back`, async t => {
    let clock = { ms: 1e12 }
    let r = room(t, { now: () => clock.ms })
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.note('<p>Early</p>')
    await r.settle(1)
    let before = ada.tropy.state()
    for (let x of upTo(N)) await ada.cmd('selection.create', { photo: ada.photo(), x, y: 2, width: 3, height: 4, angle: 0 })
    await wait(2100) // Tropy keeps some times in whole seconds
    await ada.note('<p>Late</p>') // a region has no date: this shows that the project went back
    await r.settle(2)
    ada.tropy.replace(before)
    if (isLost) for (let end of ['', '.log']) fs.rmSync(path.join(r.dir, `ada.state${end}`), { force: true })
    ada.restart()
    let { dispatch } = ada.tropy.store
    ada.tropy.store.dispatch = a => { if (a.type === 'selection.create') clock.ms += Sync.TURN; return dispatch(a) }
    await r.settle(N)
    assert.deepEqual([where(ada), where(ben)], [upTo(N), upTo(N)])
  })
}
