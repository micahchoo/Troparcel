'use strict'

/** In real Tropy, a new member gets regions together with the photos they are on, as they were drawn, and Tropy makes their pictures. */

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Run, build, sleep, until } = require('./harness')

test('regions arrive with their photos, once, and still belong to who drew them', { timeout: 300000 }, async t => {
  build()
  let run = new Run('regions-with-photos')
  t.after(() => run.stop())
  let room = run.room('letters')
  let [alice, bob] = ['alice', 'bob'].map(userId => run.tropy(userId, {
    connection: `troparcel://file${room}?photos=1`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 300, filePollInterval: 500
  }))
  let regionsOf = async who => {
    let photos = Object.values(await who.driver.state('photos')), selections = await who.driver.state('selections')
    return photos.flatMap(p => p.selections.map(id => ({ on: p.checksum, ...selections[id] })))
  }
  let shape = r => [r.on, r.x, r.y, r.width, r.height, r.angle].join()
  let shapes = async who => (await regionsOf(who)).map(shape).sort()

  await alice.start()
  await alice.importPhotos([run.photo(1), run.photo(2)])
  let photos = Object.values(await alice.driver.state('photos')).map(p => p.id)
  let draw = async (photo, v) => {
    let before = (await regionsOf(alice)).length
    await alice.driver.dispatch({ type: 'selection.create', payload: { photo, ...v }, meta: { cmd: 'project' } })
    await until('a region', async () => (await regionsOf(alice)).length > before)
  }
  // One turned, and two of one place and size
  await draw(photos[0], { x: 1, y: 2, width: 10, height: 12, angle: 0 })
  await draw(photos[0], { x: 3, y: 4, width: 10, height: 12, angle: 12.5 })
  await draw(photos[1], { x: 5, y: 5, width: 8, height: 8, angle: 0 })
  await draw(photos[1], { x: 5, y: 5, width: 8, height: 8, angle: 0 })
  let [first] = await regionsOf(alice)
  await alice.driver.dispatch({ type: 'note.create', payload: { photo: first.photo, selection: first.id, text: '<p>The seal</p>' }, meta: { cmd: 'project' } })
  await sleep(3000)

  await bob.start()
  await until('bob’s regions', async () => (await regionsOf(bob)).length >= 4, { timeout: 60000 })
  await until('the note on one', async () => Object.values(await bob.driver.state('notes')).some(n => n.selection && /The seal/.test(n.text)), { timeout: 40000 })
  assert.deepEqual(await shapes(bob), await shapes(alice))
  await until('their pictures', async () => Object.values(await bob.driver.state('photos')).every(p => p.consolidated && !p.broken), { timeout: 40000 })

  // Still alice's: what she does to one is done at bob's, also after he started again
  await bob.stop(); await bob.start()
  await alice.driver.dispatch({ type: 'selection.save', payload: { id: first.id, data: { x: 20 } }, meta: { cmd: 'project' } })
  await until('the move', async () => (await regionsOf(bob)).some(r => r.x === 20), { timeout: 40000 })
  await sleep(2000)
  assert.deepEqual(await shapes(bob), await shapes(alice))
  assert.equal((await shapes(bob)).length, 4)
  for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
})
