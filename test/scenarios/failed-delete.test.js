'use strict'

/**
 * Tropy's database refuses to remove something. Tropy takes a note from the
 * window first, and does not put it back: it is there again when the project
 * is opened. What an author deleted must go in the end, for everyone.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { room } = require('../harness/room')

const BUSY = 'SQLITE_BUSY: database is locked'
const refuse = (p, ...types) => { p.tropy.fails = a => types.includes(a.type) ? BUSY : null }
const works = p => { p.tropy.fails = () => null }
const reopen = p => { p.sync.close(p.tropy.state()); p.tropy.reopen(); p.restart() }
const count = (p, type) => {
  let n = { sent: 0 }, { dispatch } = p.tropy.store
  p.tropy.store.dispatch = a => { if (a.type === type) n.sent++; return dispatch(a) }
  return n
}

/** ada wrote notes, and ben has them. */
async function letters(t, ...texts) {
  let clock = { ms: Date.now() }
  let r = room(t, { now: () => clock.ms })
  let ada = r.join('ada'), ben = r.join('ben')
  for (let text of texts) await ada.note(`<p>${text}</p>`)
  await r.settle(2)
  return { r, clock, ada, ben, remove: text => ada.cmd('note.delete', [ada.tropy.notes().find(n => n.text === text).id]) }
}

/** Nothing of ada's ever goes out as ben's. */
const bensOwn = r => Object.keys((r.group[0].sync.files.find(f => f.name === 'ben') || { entries: {} }).entries).filter(k => /^note /.test(k))

for (let [what, ...types] of [['Tropy failed to delete', 'note.delete'], ['Tropy failed to delete and to show again', 'note.delete', 'note.restore'], ['Tropy failed to delete and to look for', 'note.delete', 'note.load']]) {
  test(`a note ${what}: it is deleted after Tropy opens again, for everyone`, async t => {
    let { r, ada, ben, remove } = await letters(t, 'a', 'b')
    await remove('a'); await ada.round()
    refuse(ben, ...types)
    let done = await ben.round()
    assert.deepEqual(done.filter(op => op.do === 'delete'), [], 'not counted as done')
    works(ben); reopen(ben)
    assert.deepEqual(ben.notes(), ['a— ada', 'b— ada'], 'the database still had it')
    await r.settle(2)
    assert.deepEqual([ada.notes(), ben.notes()], [['b'], ['b— ada']])
    assert.deepEqual(bensOwn(r), [])
    reopen(ben); await r.settle(2)
    assert.deepEqual([ada.notes(), ben.notes()], [['b'], ['b— ada']])
    assert.equal(r.warnings.length, 1)
  })

  test(`a note ${what}: it is deleted while Tropy stays open`, async t => {
    let { r, ada, ben, remove } = await letters(t, 'a')
    await remove('a'); await ada.round()
    refuse(ben, ...types); await ben.round(); await ben.round()
    works(ben); await r.settle(2); reopen(ben)
    assert.deepEqual([ada.notes(), ben.notes()], [[], []])
  })

  test(`an older version ${what}: it does not come back beside the new one`, async t => {
    for (let open of [false, true]) {
      let { r, ada, ben } = await letters(t, 'a')
      ada.rewrite('a2'); await ada.round()
      refuse(ben, ...types); await ben.round()
      works(ben)
      if (open) reopen(ben)
      await r.settle(2); reopen(ben); await r.settle(2)
      assert.deepEqual([ada.notes(), ben.notes()], [['a2'], ['a2— ada']])
      assert.deepEqual(bensOwn(r), [])
    }
  })

  test(`a note ${what}, and its reader then writes in it: that stays`, async t => {
    for (let change of ['delete', 'edit']) {
      let { r, ada, ben, remove } = await letters(t, 'a')
      if (change === 'delete') await remove('a'); else ada.rewrite('a2')
      await ada.round()
      refuse(ben, ...types); await ben.round()
      works(ben); reopen(ben)
      ben.rewrite('my remark— ada')
      await r.settle(3); reopen(ben); await r.settle(2)
      assert.deepEqual(ben.notes(), ['my remark— ada'])
      assert.deepEqual(ada.notes(), change === 'delete' ? [] : ['a2'])
    }
  })
}

test('a note Tropy failed to delete is in the window again at once, and what is written in it stays', async t => {
  let { r, ada, ben, remove } = await letters(t, 'a')
  await remove('a'); await ada.round()
  refuse(ben, 'note.delete'); await ben.round()
  assert.deepEqual(ben.notes(), ['a— ada'])
  ben.rewrite('my remark')
  works(ben); await r.settle(3)
  assert.deepEqual(ben.notes(), ['my remark'])
})

test('a deletion that fails is tried again less and less often', async t => {
  let { clock, ada, ben, remove } = await letters(t, 'a')
  await remove('a'); await ada.round()
  refuse(ben, 'note.delete')
  await ben.round(); assert.ok(ben.sync.due, 'at once')
  await ben.round(); assert.ok(!ben.sync.due)
  clock.ms += 3999; assert.ok(!ben.sync.due)
  clock.ms += 1; assert.ok(ben.sync.due)
  await ben.round(); clock.ms += 4000; assert.ok(!ben.sync.due)
  clock.ms += 4000; assert.ok(ben.sync.due)
  works(ben); await ben.round()
  assert.deepEqual(ben.notes(), [])
  clock.ms += 1e6; assert.ok(!ben.sync.due, 'and then no more')
})

test('a database that takes nothing hides one note at most in a round', async t => {
  let { r, ada, ben, remove } = await letters(t, 'a', 'b', 'c')
  for (let text of ['a', 'b', 'c']) await remove(text)
  await ada.round()
  let tries = count(ben, 'note.delete')
  refuse(ben, 'note.delete', 'note.restore'); await ben.round()
  assert.equal(tries.sent, 1)
  assert.equal(ben.notes().length, 2)
  works(ben); await r.settle(2); reopen(ben); await r.settle(2)
  assert.deepEqual(ben.notes(), [])
})

test('a transcription Tropy failed to remove or replace: gone in the end, never twice', async t => {
  for (let change of ['delete', 'edit']) {
    let { r, ada, ben } = await letters(t)
    let texts = p => p.tropy.state().photos[p.photo()].transcriptions.map(id => p.tropy.state().transcriptions[id].text)
    await ada.cmd('transcriptions/create', { photo: ada.photo(), text: 'Dear Sir' }); await r.settle(2)
    let [id] = ada.tropy.state().photos[ada.photo()].transcriptions
    if (change === 'delete') await ada.cmd('transcriptions/remove', [id])
    else { let s = ada.tropy.state(); ada.tropy.replace({ ...s, transcriptions: { ...s.transcriptions, [id]: { ...s.transcriptions[id], text: 'Dear Madam' } } }) }
    await ada.round()
    refuse(ben, 'transcriptions/remove'); await ben.round()
    assert.deepEqual(texts(ben), ['Dear Sir'])
    works(ben); reopen(ben); await r.settle(2)
    assert.deepEqual([texts(ada), texts(ben)], change === 'delete' ? [[], []] : [['Dear Madam'], ['Dear Madam']])
  }
})

test('a region with a note on it: whichever of the two Tropy failed to delete, both go in the end', async t => {
  for (let types of [['selection.delete'], ['note.delete'], ['note.delete', 'note.restore'], ['selection.delete', 'note.delete', 'note.restore']]) {
    let { r, ada, ben } = await letters(t)
    let regions = p => p.tropy.state().photos[p.photo()].selections
    await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
    await ada.cmd('note.create', { text: '<p>The seal</p>', photo: ada.photo(), selection: regions(ada)[0] })
    await r.settle(2)
    assert.deepEqual(ben.notes(), ['The seal— ada'])
    await ada.cmd('selection.delete', { photo: ada.photo(), selections: regions(ada) }); await ada.round()
    refuse(ben, ...types); await ben.round()
    works(ben); reopen(ben); await r.settle(2)
    assert.deepEqual([regions(ada), ada.notes(), regions(ben), ben.notes()], [[], [], [], []], types.join())
    assert.deepEqual(bensOwn(r), [])
    ben.sync.now = () => Date.now() + 1e7
    assert.ok(!ben.sync.due, 'nothing is tried for ever')
  }
})
