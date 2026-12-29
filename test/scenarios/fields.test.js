'use strict'

/**
 * Fields that arrive, when Tropy's database fails or is slow. Tropy shows a
 * field before it is saved, and takes it back if saving fails.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { room } = require('../harness/room')
const { fakeTropy } = require('../harness/fake-tropy')

const DATE = 'http://purl.org/dc/elements/1.1/date'
const STRING = 'http://www.w3.org/2001/XMLSchema#string'
const BUSY = 'SQLITE_BUSY: database is locked'
const idsOf = ({ payload }) => payload.ids || Object.keys(payload).map(Number)
const isSave = ({ type }) => type === 'metadata.save' || type === 'metadata.restore'
const saves = p => p.sent.filter(isSave)

/** Rounds with time between them, as in Tropy: a command that failed has ended by the next one. */
async function inStep(r) {
  for (let i = 0; i < 3; i++) {
    await r.settle(1)
    await new Promise(setImmediate)
  }
}

/** ada titled `n` letters, and ben has them; then she corrects every title. */
async function letters(t, n, tropyOfBen) {
  let clock = { ms: Date.now() }
  let r = room(t, { now: () => clock.ms })
  let photos = Array.from({ length: n }, (_, i) => `c${i}`)
  let join = (me, how) => {
    let tropy = fakeTropy({
      items: Object.fromEntries(photos.map((_, i) => [i + 1, { id: i + 1, photos: [10001 + i], tags: [], lists: [] }])),
      photos: Object.fromEntries(photos.map((checksum, i) => [10001 + i, { id: 10001 + i, item: i + 1, checksum, notes: [], selections: [], transcriptions: [] }]))
    }, how)
    let { dispatch } = tropy.store
    let sent = []
    tropy.store.dispatch = action => { sent.push(action); return dispatch(action) }
    return Object.assign(r.join(me, photos, { tropy }), { sent })
  }
  let ada = join('ada'), ben = join('ben', tropyOfBen)
  let all = f => photos.map((_, i) => f(i))
  for (let i of all(i => i)) await ada.field(`old ${i}`, i)
  await inStep(r)
  for (let i of all(i => i)) await ada.field(`new ${i}`, i)
  await ada.round()
  ben.sent.length = 0
  let backups = () => {
    let file = path.join(r.dir, 'ben.state.copies')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l).was.text) : []
  }
  return { r, clock, ada, ben, titles: p => all(i => p.title(i)), want: all(i => `new ${i}`), backups }
}

test('a field Tropy could not save never replaces its author’s', async t => {
  let { r, ada, ben, titles, want } = await letters(t, 3)
  let busy = 2 // the batch, then one item alone
  ben.tropy.fails = a => isSave(a) && idsOf(a).includes(2) && busy-- > 0 ? BUSY : null
  await ben.round()
  let now = titles(ben)
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
  assert.deepEqual(ada.sync.files.find(f => f.name === 'ben').entries, {}, 'the old value never went out as ben’s own edit')
  assert.deepEqual(now, ['new 0', 'old 1', 'new 2'])
  assert.equal(r.warnings.length, 1)
})

test('fields of many items arrive in few commands; one that fails holds up no other, is reported once, and is tried less and less', async t => {
  let { r, clock, ada, ben, titles, want, backups } = await letters(t, 250)
  let broken = true
  ben.tropy.fails = a => broken && isSave(a) && idsOf(a).includes(7) ? BUSY : null
  let before = backups().length
  for (let i = 0; i < 9; i++) await ben.round()
  assert.equal(saves(ben).filter(a => idsOf(a).includes(7)).length, 3, 'with the others, alone, and once more at once')
  assert.deepEqual(titles(ben), want.map((v, i) => i === 6 ? 'old 6' : v))
  assert.equal(r.warnings.length, 1)
  assert.deepEqual(backups().slice(before).sort(), want.map((_, i) => `old ${i}`).sort(), 'each old value is kept once')
  broken = false
  assert.equal(ben.sync.due, false)
  clock.ms += 4000
  assert.equal(ben.sync.due, true)
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
  ben.sent.length = 0
  for (let i = 0; i < 250; i++) await ada.field(`newer ${i}`, i)
  await r.settle(1)
  assert.equal(ben.title(249), 'newer 249')
  assert.ok(saves(ben).length <= 4, `${saves(ben).length} commands`)
})

test('what someone types while fields are being saved stays, saved or not', async t => {
  for (let fails of [false, true]) {
    let { r, ada, ben, titles } = await letters(t, 5)
    let typed = false
    ben.tropy.fails = a => {
      if (typed || !isSave(a)) return null
      typed = true
      ben.field('typed', 2)
      return fails ? BUSY : null
    }
    await ben.round()
    assert.deepEqual(titles(ben), ['new 0', 'new 1', 'typed', 'new 3', 'new 4'])
    await inStep(r)
    assert.equal(ada.title(2), 'new 2')
    assert.deepEqual(ada.sync.differences.map(d => [d.mine, d.theirs]), [['new 2', 'typed']])
    assert.deepEqual(r.warnings, [])
  }
})

test('what someone types before its turn comes is not replaced', async t => {
  let { ben, titles, want } = await letters(t, 250)
  let typed = false
  let last = want.map((_, i) => i).sort((a, b) => `c${a}` < `c${b}` ? -1 : 1).at(-1)
  ben.tropy.fails = a => {
    if (!typed && isSave(a)) { typed = true; ben.field('typed', last) } // while the first hundred are saved
    return null
  }
  await ben.round()
  assert.deepEqual(titles(ben), want.map((v, i) => i === last ? 'typed' : v))
})

test('an item destroyed while the round runs does not stop the others', async t => {
  let { r, ben } = await letters(t, 5)
  let gone = false
  ben.tropy.fails = a => {
    if (gone || !isSave(a)) return null
    gone = true
    let { items: { 3: item, ...items }, metadata: { 3: fields, ...metadata }, ...s } = ben.tropy.state()
    ben.tropy.replace({ ...s, items, metadata })
    return null // the database then finds no item 3
  }
  await ben.round()
  assert.deepEqual([0, 1, 3, 4].map(i => ben.title(i)), ['new 0', 'new 1', 'new 3', 'new 4'])
  assert.deepEqual(r.warnings, [])
})

test('a database that takes nothing is asked four times a round, not once an item: Tropy shows an error message each time', async t => {
  let { r, ada, ben, titles, want } = await letters(t, 250)
  ben.tropy.fails = a => isSave(a) ? 'SQLITE_FULL' : null
  await ben.round()
  assert.equal(saves(ben).length, 4)
  ben.tropy.fails = () => null
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
})

test('items that Tropy never takes, one after another, do not hold up the rest for long', async t => {
  let { r, clock, ada, ben, titles, want } = await letters(t, 120)
  let first = want.map((_, i) => i).sort((a, b) => `c${a}` < `c${b}` ? -1 : 1).slice(0, 7) // as a round takes them
  let never = id => first.includes(id - 1)
  ben.tropy.fails = a => isSave(a) && idsOf(a).some(never) ? BUSY : null
  for (let i = 0; i < 6; i++) { await ben.round(); clock.ms += 5 * 60 * 1000 }
  assert.deepEqual(titles(ben), want.map((v, i) => never(i + 1) ? `old ${i}` : v))
  ben.tropy.fails = () => null
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
})

test('a field that failed is tried again also when the clock was set back', async t => {
  let { clock, ben, titles, want } = await letters(t, 2)
  ben.tropy.fails = a => isSave(a) ? BUSY : null
  for (let i = 0; i < 4; i++) { await ben.round(); clock.ms += 10000 }
  ben.tropy.fails = () => null
  clock.ms -= 24 * 3600 * 1000
  assert.equal(ben.sync.due, true)
  await ben.round()
  assert.deepEqual(titles(ben), want)
})

test('a Tropy without metadata.restore gets the fields one item at a time', async t => {
  let { r, ada, ben, titles, want } = await letters(t, 250, { version: '1.18', without: ['metadata.restore'] })
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
  assert.deepEqual(r.warnings, [])
})

test('a field emptied by its author, and a new one, arrive together', async t => {
  let { r, ada, ben } = await letters(t, 2)
  await ada.field('', 0); await ada.field('1801', 0, DATE); await ada.field('1802', 1, DATE)
  await inStep(r)
  assert.deepEqual([ben.title(0), ben.tropy.state().metadata[1][DATE], ben.tropy.state().metadata[2][DATE].text], ['', { text: '1801', type: STRING }, '1802'])
  assert.deepEqual(ben.tropy.undo, [])
})

test('the item list is sorted again only when a field it is sorted by changed', async t => {
  let { ada, ben } = await letters(t, 3)
  let s = ben.tropy.state()
  ben.tropy.replace({ ...s, nav: { ...s.nav, sort: { 0: { column: DATE, asc: true } } } })
  let searches = () => ben.sent.filter(a => a.meta?.search).length
  await ben.round()
  assert.equal(searches(), 0)
  for (let i of [0, 1, 2]) await ada.field(`180${i}`, i, DATE)
  await ada.round(); await ben.round()
  assert.equal(searches(), 1)
})

test('settling a difference that Tropy cannot save says so, and leaves it to settle', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.field('First'); await inStep(r)
  await ada.field('ADA'); await ben.field('BEN'); await inStep(r)
  ada.tropy.fails = a => isSave(a) ? BUSY : null
  await assert.rejects(ada.sync.settle(ada.sync.differences[0], 'theirs'), /could not save/)
  assert.equal(ada.sync.differences.length, 1)
  ada.tropy.fails = () => null
  await ada.sync.settle(ada.sync.differences[0], 'theirs')
  await inStep(r)
  assert.deepEqual([ada.title(), ben.title(), ada.sync.differences.length], ['BEN', 'BEN', 0])
})

test('a round waits for a save that is still running, and believes nothing it may take back', async t => {
  let { r, ada, ben, titles, want } = await letters(t, 2)
  // Tropy shows both titles, and its database is not done
  let { store } = ben.tropy
  let data = Object.fromEntries(want.map((text, i) => [i + 1, { 'http://purl.org/dc/elements/1.1/title': { text, type: STRING } }]))
  let once = true
  ben.tropy.fails = a => { let bad = once && isSave(a); once = false; return bad ? BUSY : null }
  store.dispatch({ type: 'metadata.restore', payload: data, meta: { cmd: 'project' } })
  await ben.round()
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
})

test('a save that takes longer than Troparcel waits, and then fails, does not replace the author’s values', async t => {
  let { r, ada, ben, titles, want } = await letters(t, 2)
  let { dispatch } = ben.tropy.store
  let end
  ben.tropy.store.dispatch = action => {
    if (end || !isSave(action)) return dispatch(action)
    let real = global.setImmediate
    global.setImmediate = work => { end = work } // the database is not done until we say so
    try { return dispatch(action) } finally { global.setImmediate = real }
  }
  ben.tropy.fails = a => { ben.tropy.fails = () => null; return BUSY }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let round = ben.round()
  while (!end) await new Promise(setImmediate)
  t.mock.timers.tick(15000)
  await round
  assert.deepEqual(titles(ben), want, 'Tropy shows them, though they are not saved')
  end()
  assert.deepEqual(titles(ben), ['old 0', 'old 1'])
  t.mock.timers.reset()
  await inStep(r)
  assert.deepEqual([titles(ada), titles(ben)], [want, want])
})
