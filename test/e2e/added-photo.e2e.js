'use strict'

/** A photo added to an item that is shared already, in real Tropy: it goes into everyone's copy, and stays there. */

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Run, build, until } = require('./harness')

test('a photo added to a shared item goes into everyone’s copy of it, and moves nobody’s view', { timeout: 300000 }, async t => {
  build()
  let run = new Run('added')
  t.after(() => run.stop())
  let room = run.room('letters')
  let [alice, bob] = ['alice', 'bob'].map(userId => run.tropy(userId, {
    connection: `troparcel://file${room}?photos=1`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 300, filePollInterval: 500
  }))
  await Promise.all([alice.start(), bob.start()])
  await alice.importPhotos([run.photo(1), run.photo(2)])
  await until('both items', async () => (await bob.api.items()).length === 2, { timeout: 40000 })

  // Bob looks at the other item
  let photosOf = async (who, id) => Promise.all((await who.api.item(id)).photos.map(p => who.api.photo(p)))
  let [first, second] = await alice.api.items()
  let md5 = (await photosOf(alice, first.id))[0].checksum
  let find = async () => {
    for (let { id } of await bob.api.items()) if ((await photosOf(bob, id)).some(p => p.checksum === md5)) return id
  }
  let mine = await find()
  let other = (await bob.api.items()).find(i => i.id !== mine)
  let photo = (await bob.api.item(other.id)).photos[0]
  let nav = await bob.driver.state('nav')
  await bob.driver.dispatch(nav.select
    ? { type: 'nav/select/itemSelected', payload: { item: { selected: { [other.id]: true }, anchor: other.id, cursor: other.id, past: [] }, photo, note: null, photos: [null], notes: {} } }
    : { type: 'nav.update', payload: { items: [other.id], photo, selection: null, note: null } })
  let looksAt = async () => {
    let nav = await bob.driver.state('nav')
    return nav.select ? [nav.select.item.cursor, nav.select.photo.cursor] : [nav.items[0], nav.photo]
  }
  assert.deepEqual(await looksAt(), [other.id, photo])

  await alice.driver.dispatch({ type: 'photo.create', payload: { item: first.id, files: [run.photo(3)] }, meta: { cmd: 'project' } })
  await until('alice’s photo', async () => (await alice.api.item(first.id)).photos.length === 2)
  await alice.api.createNote((await alice.api.item(first.id)).photos[1], '<p>The back of the letter</p>')
  let added = (await photosOf(alice, first.id))[1]

  let arrived = async () => {
    let photos = await photosOf(bob, await find())
    return photos.length === 2 && photos[1].checksum === added.checksum && /The back of the letter/.test((await bob.api.notesOf(await find())).join())
  }
  await until('it in bob’s copy, with its note', arrived, { timeout: 40000 })
  assert.deepEqual(await looksAt(), [other.id, photo])
  assert.equal((await photosOf(bob, other.id)).length, 1)

  await bob.stop(); await bob.start()
  assert.ok(await arrived(), 'saved')
  assert.equal((await bob.api.items()).length, 2, 'no item is left over')
  assert.equal((await alice.api.items()).length, 2)
  assert.equal((await photosOf(alice, second.id)).length, 1)
  for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
})
