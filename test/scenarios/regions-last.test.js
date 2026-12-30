'use strict'

/** Tropy reads the whole photo again for each region it makes. What else a colleague shared does not wait for that. */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { room } = require('../harness/room')
const { Record } = require('../../src/folder-room/record')

const BUSY = 'SQLITE_BUSY: database is locked'
const regions = (p, i = 0) => p.tropy.state().photos[p.photo(i)].selections

/** ada marked a region on each of two letters, wrote on them, and only then on the letters. ben is about to hear. `sent`: what Tropy is then asked to do. */
async function letters(t) {
  let clock = { ms: Date.now() }
  let r = room(t, { now: () => clock.ms })
  let ada = r.join('ada', ['c0', 'c1']), ben = r.join('ben', ['c0', 'c1'])
  await r.settle(1)
  for (let i of [0, 1]) {
    await ada.cmd('selection.create', { photo: ada.photo(i), x: i, y: 2, width: 3, height: 4, angle: 0 })
    let [selection] = regions(ada, i)
    await ada.cmd('note.create', { text: `<p>On region ${i}</p>`, photo: ada.photo(i), selection })
    await ada.cmd('transcriptions/create', { photo: ada.photo(i), selection, text: `Seal ${i}` })
  }
  for (let i of [0, 1]) {
    await ada.note(`<p>On letter ${i}</p>`, i)
    await ada.cmd('transcriptions/create', { photo: ada.photo(i), text: `Dear ${i}` })
    await ada.field(`Letter ${i}`, i)
    await ada.tag('Read', i)
  }
  await ada.round()
  let sent = [], { dispatch } = ben.tropy.store
  ben.tropy.store.dispatch = a => { if (a.meta && a.meta.cmd) sent.push(a); return dispatch(a) }
  return { r, clock, ada, ben, sent }
}

const LETTERS = ['On letter 0— ada', 'On letter 1— ada']
const ALL = [...LETTERS, 'On region 0— ada', 'On region 1— ada']

test('notes, transcriptions, fields and tags come before the first region; each region brings what is on it', async t => {
  let { r, ben, sent } = await letters(t)
  await ben.round()
  let first = sent.findIndex(a => a.type === 'selection.create')
  let before = [...new Set(sent.slice(0, first).map(a => a.type))].sort()
  assert.deepEqual(before, ['metadata.restore', 'note.create', 'tag.create', 'transcriptions/create'])
  let after = sent.slice(first).map(a => a.type)
  let one = ['selection.create', 'note.create', 'transcriptions/create']
  assert.deepEqual(after, [...one, ...one])
  let count = sent.length
  await r.settle(3)
  assert.equal(sent.length, count, 'and that was all')
  assert.deepEqual(ben.notes(), ALL)
  assert.deepEqual([ben.tags(0), ben.tags(1), ben.title(0), ben.title(1)], [['Read'], ['Read'], 'Letter 0', 'Letter 1'])
  assert.deepEqual(r.warnings, [])
})

test('Tropy refuses the regions: all else is there, and the regions come later, once', async t => {
  let { r, clock, ben } = await letters(t)
  ben.tropy.fails = a => a.type === 'selection.create' ? BUSY : null
  await ben.round()
  assert.deepEqual(ben.notes(), LETTERS)
  assert.deepEqual([ben.tags(0), ben.tags(1)], [['Read'], ['Read']])
  ben.tropy.fails = () => null
  clock.ms += 1e6
  await r.settle(3)
  assert.deepEqual(ben.notes(), ALL)
  assert.deepEqual([regions(ben, 0).length, regions(ben, 1).length], [1, 1])
})

test('Tropy killed at any moment while they arrive: the next start brings the rest, and nothing twice', async t => {
  for (let n = 0, killed = true; killed; n++) {
    let { r, ada, ben } = await letters(t)
    let { dispatch } = ben.tropy.store, { save } = ben.sync, left = n
    killed = false
    ben.tropy.store.dispatch = a => {
      if (a.meta && a.meta.cmd && left-- <= 0) killed = true
      if (killed) throw new Error('killed')
      return dispatch(a)
    }
    ben.sync.save = () => killed || save.call(ben.sync) // a dead Tropy writes nothing
    await ben.round()
    ben.tropy.store.dispatch = dispatch
    ben.restart()
    await r.settle(3)
    for (let p of [ada, ben]) {
      let texts = Object.values(p.tropy.state().transcriptions).map(x => x.text).sort()
      let of = p === ben ? ALL : ALL.map(text => text.replace('— ada', ''))
      assert.deepEqual([p.notes(), texts, regions(p, 0).length, regions(p, 1).length, p.tags(0), p.tags(1)],
        [of, ['Dear 0', 'Dear 1', 'Seal 0', 'Seal 1'], 1, 1, ['Read'], ['Read']], `${p.me}, killed at command ${n}`)
    }
  }
})

test('a record that gives two regions one id, while something is still to be made, does not stop Tropy', async t => {
  let { r, ada, ben } = await letters(t)
  await r.settle(2)
  await ada.note('<p>Late</p>'); await ada.round()
  ben.tropy.fails = a => a.type === 'note.create' ? BUSY : null
  await ben.round() // the record says that this note is being made
  ben.tropy.fails = () => null
  // Nothing is known to write such a record: this writes the file itself
  let record = new Record(path.join(r.dir, 'ben.state')), { known, ...rest } = record.load()
  let [[one, k], [, { id }]] = [...known].filter(([key]) => key.startsWith('selection '))
  assert.ok([...known.values()].some(k => k.coming) && k.id !== id)
  record.save(known.set(one, { ...k, id }), rest)
  ben.restart()
  let { store } = ben.tropy, { getState } = store, asked = 0
  store.getState = () => { if (++asked > 1e4) throw new Error('it goes on for ever'); return getState() }
  await ben.round()
  store.getState = getState
  assert.ok(ben.notes().includes('Late— ada'))
})
