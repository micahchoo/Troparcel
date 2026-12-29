'use strict'

/** What a person writes while a round is running: no version from a file may go over it. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { room } = require('../harness/room')
const { fakeTropy } = require('../harness/fake-tropy')

/** Run `act` once: just after `p`'s round sends Tropy the first command `type`. */
function after(p, type, act) {
  let { store } = p.tropy, { dispatch } = store
  store.dispatch = action => {
    let sent = dispatch(action)
    if (action.type === type) { store.dispatch = dispatch; act() }
    return sent
  }
}

/** Run `act` once: while `p`'s file is being written. */
function whileWriting(p, act) {
  let { folder } = p.sync, { write } = folder
  folder.write = async (...args) => { folder.write = write; let done = write.apply(folder, args); act(); await done }
}

const copies = (r, p) => {
  try { return fs.readFileSync(path.join(r.dir, `${p.me}.state.copies`), 'utf8') } catch { return '' }
}
const none = p => assert.ok([...p.sync.known.values()].every(k => !k.coming), 'nothing is said to be coming')
const region = p => p.tropy.state().photos[p.photo()].selections

test('typed in a colleague’s note while my file is written: it stays, though their newer version came', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ben.note('<p>First</p>'); await r.settle()
  ben.rewrite('Second'); await ben.round()
  await ada.field('A title') // so that ada's round writes
  whileWriting(ada, () => ada.rewrite('Typed meanwhile'))
  await ada.round(); none(ada)
  assert.deepEqual(ada.notes(), ['Typed meanwhile'])
  await r.settle(); ada.restart(); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['Typed meanwhile'], ['Second']])
})

test('typed in a colleague’s note that they deleted, while my file is written: it stays', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ben.note('<p>First</p>'); await r.settle()
  await ben.cmd('note.delete', [ben.tropy.notes()[0].id]); await ben.round()
  await ada.field('A title')
  whileWriting(ada, () => ada.rewrite('Typed meanwhile'))
  await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['Typed meanwhile'], []])
})

test('typed in one note while a long round replaces others: it stays, and the others arrive', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  for (let n of ['a', 'b', 'c']) await ben.note(`<p>${n}</p>`)
  await r.settle()
  for (let n of ['a', 'b', 'c']) ben.rewrite(`${n}2`, n)
  await ben.round()
  after(ada, 'note.create', () => {
    let last = ada.tropy.notes().filter(n => /^[abc]— /.test(n.text)).at(-1)
    ada.rewrite('Typed meanwhile', last.text)
  })
  await ada.round(); none(ada); await r.settle()
  assert.equal(ada.notes().length, 3)
  assert.equal(ada.notes().filter(n => /^[abc]2— ben$/.test(n)).length, 2)
  assert.ok(ada.notes().includes('Typed meanwhile'))
  assert.deepEqual(ben.notes(), ['a2', 'b2', 'c2'])
})

test('typed in a note that a long round has just made: the author’s next version does not replace it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ben.note('<p>a</p>'); await ben.note('<p>b</p>'); await ben.round()
  after(ada, 'note.create', () => after(ada, 'note.create', () => ada.rewrite('Typed meanwhile', ada.tropy.notes()[0].text)))
  await ada.round()
  ben.rewrite('a2', 'a'); ben.rewrite('b2', 'b'); await r.settle()
  assert.equal(ada.notes().length, 2)
  assert.ok(ada.notes().includes('Typed meanwhile'), ada.notes().join())
})

test('typed while a project from a backup gets the newer work back: it stays, and my own newer version is in the copies', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ben.note('<p>Ben 1</p>'); await ada.note('<p>Ada 1</p>'); await r.settle()
  let backup = structuredClone(ada.tropy.state())
  for (let slice of ['items', 'photos', 'selections', 'notes']) {
    for (let x of Object.values(backup[slice])) for (let when of ['created', 'modified']) if (x[when]) x[when] = new Date(Date.now() - 3600000)
  }
  ben.rewrite('Ben 2'); ada.rewrite('Ada 2', 'Ada 1'); await r.settle()
  ada.tropy.replace(backup); ada.restart()
  assert.ok(ada.sync.old)
  whileWriting(ada, () => { ada.rewrite('On Ben', 'Ben 1— ben'); ada.rewrite('On Ada', 'Ada 1') })
  await ada.round(); none(ada); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['On Ada', 'On Ben'], ['Ben 2', 'On Ada— ada']])
  assert.match(copies(r, ada), /Ada 2/)
})

test('typed while the version from my other computer comes in: it stays, and the other is in the copies', async t => {
  let r = room(t)
  let desk = r.join('ada'), ben = r.join('ben')
  await desk.note('<p>One</p>'); await r.settle()
  let state = structuredClone(desk.tropy.state())
  fs.copyFileSync(path.join(r.dir, 'ada.state'), path.join(r.dir, 'laptop.state'))
  try { fs.copyFileSync(path.join(r.dir, 'ada.state.log'), path.join(r.dir, 'laptop.state.log')) } catch { /* all is in the record */ }
  let laptop = r.join('ada', [], { home: 'laptop', tropy: fakeTropy(state) })
  laptop.rewrite('Laptop'); await laptop.round()
  after(desk, 'note.delete', () => assert.fail('the note was replaced'))
  let { plan } = desk.sync, typed = false
  desk.sync.plan = (...args) => { let planned = plan.apply(desk.sync, args); if (!typed) { typed = true; desk.rewrite('Desk') } return planned }
  await desk.round()
  assert.deepEqual(desk.notes(), ['Desk'])
  assert.match(copies(r, desk), /Laptop/)
  await ben.round()
  assert.deepEqual(ben.notes(), ['Desk— ada'])
})

for (let what of ['a new note on it', 'a change to their note on it', 'a new size']) {
  test(`a colleague deletes a region while I am at work there (${what}): it stays`, async t => {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    await ben.cmd('selection.create', { photo: ben.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
    await ben.cmd('note.create', { text: '<p>The seal</p>', photo: ben.photo(), selection: region(ben)[0] })
    await r.settle()
    let [id] = region(ada)
    await ben.cmd('selection.delete', { photo: ben.photo(), selections: region(ben) }); await ben.round()
    await ada.field('A title')
    whileWriting(ada, () => {
      let s = ada.tropy.state(), sel = s.selections[id]
      if (what === 'a new size') ada.tropy.replace({ ...s, selections: { ...s.selections, [id]: { ...sel, width: 9 } } })
      else if (what === 'a new note on it') ada.tropy.replace({ ...s, notes: { ...s.notes, 7: { ...s.notes[sel.notes[0]], id: 7, state: null, text: 'Mine' } }, selections: { ...s.selections, [id]: { ...sel, notes: [...sel.notes, 7] } } })
      else ada.rewrite('My remark')
    })
    await r.settle()
    assert.deepEqual(region(ada), [id])
    if (what === 'a new note on it') assert.ok(ada.notes().includes('Mine'))
    if (what === 'a change to their note on it') assert.deepEqual(ada.notes(), ['My remark'])
  })
}
