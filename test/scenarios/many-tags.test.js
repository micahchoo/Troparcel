'use strict'

/** A tag that a colleague puts on many items at once. */
const test = require('node:test')
const assert = require('node:assert/strict')
const { room } = require('../harness/room')

const N = 230
const BUSY = 'SQLITE_BUSY: database is locked'
const tagged = p => Object.values(p.tropy.state().items).filter(i => i.tags.length).length

/** ada and ben have the tag on one item (`known`), or not at all; then ada puts it on all. Returns what Tropy is sent for ben: [type, items]. */
async function letters(t, { known }) {
  let clock = { ms: Date.now() }
  let r = room(t, { now: () => clock.ms })
  let photos = Array.from({ length: N }, (_, i) => `c${i}`)
  let ada = r.join('ada', photos), ben = r.join('ben', photos)
  if (known) await ada.tag('Seen')
  await r.settle(2)
  for (let i = known ? 1 : 0; i < N; i++) await ada.tag('Seen', i)
  await ada.round()
  let sent = [], { dispatch } = ben.tropy.store
  ben.tropy.store.dispatch = a => { if (/tag/.test(a.type)) sent.push([a.type, (a.payload.id || a.payload.items).length]); return dispatch(a) }
  return { r, clock, ada, ben, sent }
}

test('a tag that Tropy has: 50 items at a time, so that Tropy never stops for all of them', async t => {
  let { r, ben, sent } = await letters(t, { known: true })
  let done = await ben.round()
  assert.deepEqual(sent, [50, 50, 50, 50, 29].map(n => ['item.tag.create', n]))
  assert.deepEqual([tagged(ben), done.length], [N, N - 1])
  await r.settle(2)
  assert.equal(sent.length, 5, 'and that was all')
  assert.deepEqual(r.warnings, [])
})

test('a tag that is new to Tropy: made on all its items, with one command', async t => {
  let { ben, sent } = await letters(t, { known: false })
  await ben.round()
  assert.deepEqual(sent, [['tag.create', N]])
  assert.equal(tagged(ben), N)
})

test('Tropy fails half way: the rest comes later, and what was saved is still the author’s', async t => {
  let { r, clock, ada, ben, sent } = await letters(t, { known: true })
  let left = 2
  ben.tropy.fails = a => a.type === 'item.tag.create' && left-- <= 0 ? BUSY : null
  assert.equal((await ben.round()).length, 100)
  assert.deepEqual([tagged(ben), sent.length], [101, 3], 'nothing more is asked of a database that fails')
  assert.ok(ben.sync.due)
  // ada takes it off again before ben has the rest: on no item is it ben’s own
  for (let i = 0; i < N; i++) await ada.untag('Seen', i)
  ben.tropy.fails = () => null
  await r.settle(3)
  assert.deepEqual([tagged(ada), tagged(ben)], [0, 0])
  assert.equal(r.warnings.length, 1)
  await ada.tag('Seen', 5); await r.settle(2); clock.ms += 1e6
  assert.deepEqual([tagged(ada), tagged(ben), ben.sync.due], [1, 1, false])
})

test('another project opens half way: nothing goes into it, and the rest comes when this one is open again', async t => {
  let { r, ada, ben, sent } = await letters(t, { known: true })
  let mine = null
  ben.tropy.store.subscribe(() => {
    if (mine || tagged(ben) <= 100) return
    mine = ben.tropy.state()
    ben.tropy.replace({ ...mine, project: { ...mine.project, id: 'other', path: '/other.tropy' } })
  })
  await assert.rejects(ben.round(), err => err.left)
  assert.deepEqual([tagged(ben), sent.length], [101, 2])
  ben.tropy.replace(mine); ben.restart()
  await r.settle(2)
  assert.deepEqual([tagged(ada), tagged(ben), r.warnings], [N, N, []])
  for (let i = 0; i < N; i++) await ada.untag('Seen', i)
  await r.settle(2)
  assert.deepEqual([tagged(ada), tagged(ben)], [0, 0], 'on no item is it ben’s own')
})
