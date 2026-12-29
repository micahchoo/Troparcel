'use strict'

/** A shared item split, and shared items merged, in real Tropy: its explode, merge and undo decide which part gets which title and tag. */

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Run, build, sleep, until } = require('./harness')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const type = 'http://www.w3.org/2001/XMLSchema#string'

test('an item split by one, and items merged by one: no title or tag lands on a wrong part, and sharing resumes', { timeout: 300000 }, async t => {
  build()
  let run = new Run('split')
  t.after(() => run.stop())
  let room = run.room('letters')
  let [alice, bob] = ['alice', 'bob'].map(userId => run.tropy(userId, {
    connection: `troparcel://file${room}?photos=1`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 300, filePollInterval: 500
  }))
  await Promise.all([alice.start(), bob.start()])

  let dispatch = (who, type, payload) => who.driver.dispatch({ type, payload, meta: { cmd: 'project' } })
  /** { '1+2': 'title | tags' }, by the numbers of the photos in each item, and the items' ids */
  let read = async who => {
    let [items, photos, tags, metadata] = await Promise.all(['items', 'photos', 'tags', 'metadata'].map(s => who.driver.state(s)))
    let says = {}, ids = {}
    for (let i of Object.values(items)) {
      let mine = i.photos.filter(p => photos[p] && photos[p].item === i.id)
      if (i.deleted || !mine.length) continue
      let on = mine.map(p => photos[p].filename.match(/\d+/)[0]).sort().join('+')
      ids[on] = i.id
      says[on] = `${metadata[i.id]?.[TITLE]?.text || ''} | ${i.tags.map(g => tags[g]?.name).sort().join(' ')}`
    }
    return { says: Object.fromEntries(Object.entries(says).sort()), ids, items }
  }
  let title = async (who, on, text) => dispatch(who, 'metadata.save', { ids: [(await read(who)).ids[on]], data: { [TITLE]: { text, type } } })
  let tag = async (who, on, name) => who.api.createTag(name, [(await read(who)).ids[on]])
  let show = async (who, says, what) => {
    let last
    await until(`${who.name} to have ${what}`, async () => JSON.stringify(last = (await read(who)).says) === JSON.stringify(says), { timeout: 40000 })
      .catch(err => { throw new Error(`${err.message}; ${who.name} has ${JSON.stringify(last)}, not ${JSON.stringify(says)}`) })
  }
  let grouped = async (who, on) => { await until(`${who.name} to have ${on.join(' and ')}`, async () => { let { ids } = await read(who); return on.every(o => ids[o]) }); return read(who) }
  let merge = async (who, on) => {
    let { ids, items } = await read(who)
    await dispatch(who, 'item.merge', on.map(o => ids[o]))
    await grouped(who, [on.join('+')])
    return { item: items[ids[on[0]]], items: on.slice(1).map(o => items[ids[o]]) }
  }

  await alice.importPhotos([1, 2, 3, 4, 5].map(n => run.photo(n)))
  await grouped(bob, ['1', '2', '3', '4', '5'])
  for (let who of [alice, bob]) await merge(who, ['1', '2', '3'])
  await title(alice, '1+2+3', 'Whole'); await tag(alice, '1+2+3', 't0')
  await title(alice, '4', 'Four'); await title(alice, '5', 'Five'); await tag(alice, '5', 't5')
  let start = { '1+2+3': 'Whole | t0', 4: 'Four | ', 5: 'Five | t5' }
  let sorted = says => Object.fromEntries(Object.entries(says).sort())
  await show(bob, sorted(start), 'all')

  // Alice splits one and merges two; both go on working
  await dispatch(alice, 'item.explode', { id: (await read(alice)).ids['1+2+3'] })
  await grouped(alice, ['1', '2', '3'])
  let before = (await read(alice)).items
  let { item, items } = await merge(alice, ['4', '5'])
  let data = { [TITLE]: { text: 'Four', type } }
  await title(alice, '1', 'Part 1'); await title(alice, '2', 'Part 2'); await tag(alice, '2', 't2')
  await title(alice, '4+5', 'Both')
  await title(bob, '5', 'Five, by bob'); await tag(bob, '1+2+3', 'tb')
  for (let who of [alice, bob]) await who.api.createNote(Number(Object.values((await read(who)).items).find(i => i.photos.length).photos[0]), `<p>last by ${who.name}</p>`)
  let has = async (who, text) => { for (let { id } of await who.api.items()) if ((await who.api.notesOf(id)).some(n => n.includes(text))) return true; return false }
  // A note goes out with, or after, what was typed before it
  await until('each other’s last note', async () => await has(alice, 'last by bob') && await has(bob, 'last by alice'), { timeout: 40000 })
  await sleep(2000)
  let hers = { 1: 'Part 1 | t0', 2: 'Part 2 | t0 t2', 3: 'Whole | t0', '4+5': 'Both | t5' }
  assert.deepEqual((await read(alice)).says, sorted(hers))
  assert.deepEqual((await read(bob)).says, sorted({ ...start, '1+2+3': 'Whole | t0 tb', 5: 'Five, by bob | t5' }))

  // Bob splits too, and edited none of the parts: hers arrive
  await dispatch(bob, 'item.explode', { id: (await read(bob)).ids['1+2+3'] })
  let parts = { 1: 'Part 1 | t0 tb', 2: 'Part 2 | t0 t2 tb', 3: 'Whole | t0 tb' }
  await show(bob, sorted({ ...parts, 4: 'Four | ', 5: 'Five, by bob | t5' }), 'the parts as alice has them')
  await show(alice, sorted({ ...parts, '4+5': 'Both | t5' }), 'bob’s tag on the parts')

  // Bob merges as she did: her title for both is later than his for one
  await merge(bob, ['4', '5'])
  await show(bob, sorted({ ...parts, '4+5': 'Both | t5' }), 'the merged item as alice has it')

  // Alice undoes her merge, and has two items again
  assert.ok(before[item.id])
  await dispatch(alice, 'item.split', { item, items, data, lists: [], tags: item.tags.length ? [] : items.flatMap(i => i.tags) })
  await grouped(alice, ['4', '5'])
  await sleep(3000)
  assert.deepEqual((await read(alice)).says, sorted({ ...parts, 4: 'Four | ', 5: 'Five | t5' }))
  await show(bob, sorted({ ...parts, '4+5': 'Both | t5' }), 'his merged item untouched')
  for (let who of [alice, bob]) assert.deepEqual(who.problems(), [], who.name)
})
