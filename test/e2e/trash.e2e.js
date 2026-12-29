'use strict'

/** A colleague adds a photo to an item that this person has in the trash. */

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Run, build, until } = require('./harness')

test('a photo added to an item in my trash waits, and arrives when I take the item out', { timeout: 200000 }, async t => {
  build()
  let run = new Run('trash')
  t.after(() => run.stop())
  let room = run.room('letters')
  let [alice, bob] = ['alice', 'bob'].map(userId => run.tropy(userId, {
    connection: `troparcel://file${room}?photos=1`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 300, filePollInterval: 500
  }))
  await Promise.all([alice.start(), bob.start()])
  await alice.importPhotos([run.photo(1)])
  /** Bob's items: is it in the trash, and how many photos does it hold? */
  let items = async () => Object.values(await bob.driver.state('items')).map(i => `${i.deleted ? 'trash' : 'kept'} ${i.photos.length}`)
  await until('the item', async () => (await items()).join() === 'kept 1', { timeout: 40000 })
  let [{ id }] = Object.values(await bob.driver.state('items'))
  let command = (type, payload) => bob.driver.dispatch({ type, payload, meta: { cmd: 'project' } })
  await command('item.delete', [id])
  await until('it in the trash', async () => (await items()).join() === 'trash 1')

  let [first] = await alice.api.items()
  await alice.driver.dispatch({ type: 'photo.create', payload: { item: first.id, files: [run.photo(2)] }, meta: { cmd: 'project' } })
  await until('alice’s photo', async () => (await alice.api.item(first.id)).photos.length === 2)
  await new Promise(r => setTimeout(r, 5000)) // time enough for it to arrive
  assert.deepEqual(await items(), ['trash 1'])

  await command('item.restore', [id])
  await until('the photo in the item', async () => (await bob.api.items()).length === 1 && (await bob.api.item(id)).photos.length === 2, { timeout: 40000 })
  for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
})
