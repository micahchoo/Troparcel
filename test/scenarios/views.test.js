'use strict'

/** What a person looks at while a colleague's tags and lists come in. */
const test = require('node:test')
const assert = require('node:assert/strict')
const { room } = require('../harness/room')

/** The items `p` sees in a view of those that `belong`. As in Tropy, that is looked up again only after a command that asks for it. */
function look(p, belong) {
  let { store } = p.tropy, { dispatch } = store
  let list = () => Object.values(p.tropy.state().items).filter(belong).map(i => i.id)
  let shown = list()
  let asked = []
  store.dispatch = action => {
    if (action.meta && action.meta.search) asked.push(action)
    return dispatch(action)
  }
  store.subscribe(() => { if (asked.length && !Object.keys(p.tropy.state().activities).length) { asked = []; shown = list() } })
  return () => shown
}

test('a tag that comes, or goes, is seen at once by who looks at the items with that tag', async t => {
  let r = room(t), photos = ['c1', 'c2']
  let ada = r.join('ada', photos), ben = r.join('ben', photos)
  await ada.tag('war'); await r.settle()
  let { id } = Object.values(ben.tropy.state().tags).find(x => x.name === 'war')
  let seen = look(ben, i => (i.tags || []).includes(id))
  assert.deepEqual(seen(), [1])
  await ada.tag('war', 1); await r.settle()
  assert.deepEqual(seen(), [1, 2])
  await ada.untag('war'); await r.settle()
  assert.deepEqual(seen(), [2])
})

test('an item that comes into a list, or leaves it, is seen at once by who looks at that list', async t => {
  let r = room(t), photos = ['c1', 'c2']
  let ada = r.join('ada', photos), ben = r.join('ben', photos)
  let box = p => Object.values(p.tropy.state().lists).find(l => l.name === 'Box').id
  await ada.cmd('list.create', { name: 'Box', parent: 0 })
  await ada.cmd('list.item.add', { id: box(ada), items: [1] }); await r.settle()
  let seen = look(ben, i => (i.lists || []).includes(box(ben)))
  assert.deepEqual(seen(), [1])
  await ada.cmd('list.item.add', { id: box(ada), items: [2] }); await r.settle()
  assert.deepEqual(seen(), [1, 2])
  await ada.cmd('list.item.remove', { id: box(ada), items: [1] }); await r.settle()
  assert.deepEqual(seen(), [2])
})
