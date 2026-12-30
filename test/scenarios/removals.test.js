'use strict'

/** What a colleague removes from many items at once. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { room } = require('../harness/room')
const { fakeTropy } = require('../harness/fake-tropy')

const N = 250
const BUSY = 'SQLITE_BUSY: database is locked'
const all = p => Object.keys(p.tropy.state().items).map(Number)
const listOf = p => Object.values(p.tropy.state().lists).find(l => l.name === 'Gone').id
const texts = p => all(p).flatMap(i => p.tropy.state().photos[p.photo(i - 1)].transcriptions)

const KINDS = {
  tag: {
    type: 'item.tag.delete', in: a => a.payload.id, sizes: [50, 50, 50, 50, 50],
    make: p => p.cmd('tag.create', { name: 'Gone', items: all(p) }),
    remove: async p => { for (let i of all(p)) await p.untag('Gone', i - 1) },
    left: p => all(p).filter(i => p.tropy.state().items[i].tags.length)
  },
  list: {
    type: 'list.item.remove', in: a => a.payload.items, sizes: [100, 100, 50],
    make: async p => { await p.cmd('list.create', { name: 'Gone', parent: 0 }); await p.cmd('list.item.add', { id: listOf(p), items: all(p) }) },
    remove: p => p.cmd('list.item.remove', { id: listOf(p), items: all(p) }),
    left: p => all(p).filter(i => p.tropy.state().items[i].lists.length)
  },
  note: {
    type: 'note.delete', in: a => a.payload, sizes: [1, 100, 100, 49],
    make: async p => { for (let i of all(p)) await p.note(`<p>n ${i}</p>`, i - 1) },
    remove: p => p.cmd('note.delete', p.tropy.notes().map(n => n.id)),
    left: p => p.tropy.notes().map(n => n.id)
  },
  transcription: {
    type: 'transcriptions/remove', in: a => a.payload, sizes: [100, 100, 50],
    make: async p => { for (let i of all(p)) await p.cmd('transcriptions/create', { photo: p.photo(i - 1), text: `t ${i}` }) },
    remove: p => p.cmd('transcriptions/remove', texts(p)),
    left: texts
  }
}

/** ada and ben have N of a kind; ada removed hers, and ben is about to hear. `sent`: what Tropy is then asked to remove. */
async function removed(t, kind, { version } = {}) {
  let clock = { ms: Date.now() }
  let r = room(t, { now: () => clock.ms })
  let photos = Array.from({ length: N }, (_, i) => `c${i}`)
  let ada = r.join('ada', photos), ben = r.join('ben', photos, { tropy: fakeTropy({}, { version }) })
  let K = KINDS[kind]
  await K.make(ada); await r.settle(2)
  assert.equal(K.left(ben).length, N)
  await K.remove(ada); await ada.round()
  let sent = [], { dispatch } = ben.tropy.store
  ben.tropy.store.dispatch = a => { if (a.type === K.type) sent.push(K.in(a)); return dispatch(a) }
  let copies = () => { try { return fs.readFileSync(path.join(r.dir, 'ben.state.copies'), 'utf8').trim().split('\n').map(l => JSON.parse(l).key) } catch { return [] } }
  return { r, clock, ada, ben, K, sent, copies }
}

for (let kind of Object.keys(KINDS)) {
  test(`${kind}: ${N} go in a few commands, with a copy of each`, async t => {
    let { r, ada, ben, K, sent, copies } = await removed(t, kind)
    let done = await ben.round()
    assert.deepEqual(sent.map(ids => ids.length), K.sizes)
    assert.deepEqual([K.left(ben).length, done.length, copies().length, new Set(copies()).size], [0, N, N, N])
    await r.settle(2)
    assert.deepEqual([K.left(ada).length, K.left(ben).length], [0, 0])
    assert.deepEqual(r.warnings, [])
  })

  test(`${kind}: one that Tropy refuses holds up no other, and goes when Tropy lets it`, async t => {
    let { r, ben, K, sent, copies } = await removed(t, kind)
    let bad = K.left(ben)[120]
    ben.tropy.fails = a => a.type === K.type && K.in(a).includes(bad) ? BUSY : null
    let done = await ben.round()
    assert.deepEqual([K.left(ben), done.length, copies().length], [[bad], N - 1, N])
    assert.equal(r.warnings.length, 1)
    assert.ok(ben.sync.due)
    ben.tropy.fails = () => null
    await r.settle(2)
    assert.deepEqual(K.left(ben), [])
  })

  test(`${kind}: a database that takes nothing is asked a few times, and all go later`, async t => {
    let { r, ben, K, sent } = await removed(t, kind)
    ben.tropy.fails = a => a.type === K.type ? BUSY : null
    assert.deepEqual(await ben.round(), [])
    assert.ok(sent.length <= 5, `${sent.length} commands`)
    assert.equal(K.left(ben).length, N)
    let first = sent.filter(ids => ids.length === 1).flat()
    sent.length = 0; await ben.round()
    assert.ok(!sent.filter(ids => ids.length === 1).flat().some(id => first.includes(id)), 'others have their turn')
    ben.tropy.fails = () => null
    await r.settle(2)
    assert.equal(K.left(ben).length, 0)
  })

  test(`${kind}: without a copy nothing goes`, async t => {
    let { r, ben, K, sent } = await removed(t, kind)
    let { copies } = ben.sync, { keep } = copies
    copies.keep = () => { throw new Error('ENOSPC') }
    await ben.round()
    assert.deepEqual([sent.length, K.left(ben).length], [0, N])
    copies.keep = keep; await r.settle(1)
    assert.equal(K.left(ben).length, 0)
  })
}

test('written in some of the notes while others go: those stay', async t => {
  let { r, ben, sent } = await removed(t, 'note')
  let { dispatch } = ben.tropy.store, mine = []
  ben.tropy.store.dispatch = a => {
    let was = sent.length, out = dispatch(a)
    // as each command runs, the person writes in a note that is still there
    if (sent.length > was) { let n = ben.tropy.notes().find(n => !/^mine/.test(n.text)); if (n && !sent.at(-1).includes(n.id)) { mine.push(`mine ${n.id}`); ben.rewrite(`mine ${n.id}`, n.text) } }
    return out
  }
  await ben.round()
  assert.equal(mine.length, 3)
  assert.deepEqual(ben.notes(), [...mine].sort())
  await r.settle(2)
  assert.deepEqual(ben.notes(), [...mine].sort())
})

for (let version of ['1.17', '1.18']) {
  test(`Tropy ${version}: the selected note goes alone, also one selected meanwhile`, async t => {
    let { ben, sent } = await removed(t, 'note', { version })
    let look = id => { let s = ben.tropy.state(); ben.tropy.replace({ ...s, nav: s.nav.select ? { ...s.nav, select: { ...s.nav.select, note: { cursor: id, items: [id] } } } : { ...s.nav, note: id } }) }
    let { dispatch } = ben.tropy.store, looked = []
    ben.tropy.store.dispatch = a => {
      let was = sent.length, out = dispatch(a)
      if (sent.length > was && sent.length < 4) { let n = ben.tropy.notes()[0]; if (n) { looked.push(n.id); look(n.id) } }
      return out
    }
    await ben.round()
    assert.equal(ben.tropy.notes().length, 0)
    assert.equal(looked.length, 3)
    assert.deepEqual(sent.filter(ids => ids.length > 1 && ids.includes(looked.at(-1))), [])
  })
}

test('several transcriptions of one photo go one at a time: Tropy chooses the next to show', async t => {
  let r = room(t)
  let ada = r.join('ada', ['c1', 'c2', 'c3']), ben = r.join('ben', ['c1', 'c2', 'c3'])
  for (let i of [0, 0, 0, 1, 2]) await ada.cmd('transcriptions/create', { photo: ada.photo(i), text: `t${i} ${Math.random()}` })
  await r.settle(2)
  await ada.cmd('transcriptions/remove', texts(ada)); await ada.round()
  let sizes = []
  ben.tropy.fails = a => { if (a.type === 'transcriptions/remove') sizes.push(a.payload.length); return null }
  await ben.round()
  assert.deepEqual([texts(ben), sizes.sort()], [[], [1, 1, 1, 2]])
})

test('new notes still come before others go, as the plan says', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  for (let n of ['a', 'b', 'c']) await ada.note(`<p>${n}</p>`)
  await r.settle(2)
  await ada.cmd('note.delete', ada.tropy.notes().map(n => n.id)); await ada.note('<p>new</p>'); await ada.round()
  let types = []
  ben.tropy.fails = a => { if (/^note\.(create|delete)$/.test(a.type)) types.push(a.type); return null }
  await ben.round()
  assert.deepEqual(types, ['note.create', 'note.delete', 'note.delete'])
  assert.deepEqual(ben.notes(), ['new— ada'])
})

test('a removal that Tropy is still busy with is not asked again', async t => {
  let { r, ben, K, sent } = await removed(t, 'tag')
  let { adapter } = ben.sync.tropy, { removeTags } = adapter
  adapter.removeTags = () => { sent.push(['slow']); return Promise.reject(Object.assign(new Error('timed out'), { running: true })) }
  assert.deepEqual(await ben.round(), [])
  assert.equal(sent.length, 1)
  assert.equal(r.warnings.length, 1)
  adapter.removeTags = removeTags
  await r.settle(2)
  assert.equal(K.left(ben).length, 0)
})

test('the database fails for good while notes go: what is hidden goes when the project is opened again', async t => {
  let { r, ben, sent } = await removed(t, 'note')
  ben.tropy.fails = a => /^note\.(delete|restore)$/.test(a.type) && sent.length > 1 ? BUSY : null
  assert.equal((await ben.round()).length, 1)
  assert.deepEqual(sent.map(ids => ids.length), [1, 100], 'the rest waits, and stays in the window')
  assert.equal(ben.tropy.notes().length, N - 101)
  ben.tropy.fails = () => null
  ben.sync.close(ben.tropy.state()); ben.tropy.reopen(); ben.restart()
  assert.equal(ben.tropy.notes().length, N - 1)
  await r.settle(2); ben.tropy.reopen()
  assert.equal(ben.tropy.notes().length, 0)
})

for (let kind of Object.keys(KINDS)) {
  test(`${kind}: another project opens while they go: the batch in hand ends it, and the rest goes when this one is open again`, async t => {
    let { r, ben, K, sent } = await removed(t, kind)
    let mine = null, first = null
    ben.tropy.store.subscribe(() => {
      if (sent.length === 1) first = K.left(ben).length
      if (mine || sent.length < 2 || K.left(ben).length === first) return
      mine = ben.tropy.state() // the second batch is gone
      ben.tropy.replace({ ...mine, project: { ...mine.project, id: 'other', path: '/other.tropy' } })
    })
    await assert.rejects(ben.round(), err => err.left)
    assert.equal(sent.length, 2, 'nothing more is sent, not even one by one')
    let left = K.left(ben).length
    assert.ok(left > 0 && left < N, `${left} are left`)
    ben.tropy.replace(mine); ben.restart()
    await r.settle(2)
    assert.deepEqual([K.left(ben).length, r.warnings], [0, []])
  })
}

test('a colleague takes a tag off, and my copy of it cannot be written just after Tropy started: it goes in a later round', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.tag('seal'); await r.settle()
  await ada.untag('seal'); await ada.round()
  ben.restart()
  let { keep } = ben.sync.copies
  ben.sync.copies.keep = () => { throw new Error('ENOSPC: no space left on device') }
  await ben.round()
  assert.deepEqual(ben.tags(), ['seal'])
  ben.sync.copies.keep = keep
  await ben.round()
  assert.deepEqual(ben.tags(), [])
})
