'use strict'

/** A region that gets a title and a note at once, before Troparcel looks: all of it reaches the others. */

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Run, build, until, sleep } = require('./harness')

const TITLE = 'http://purl.org/dc/elements/1.1/title'

test('a region drawn, titled and annotated in one go arrives with its title and its note', { timeout: 150000 }, async t => {
  build()
  let run = new Run('region')
  t.after(() => run.stop())
  let room = run.room('letters')
  let [alice, bob] = ['alice', 'bob'].map(userId => run.tropy(userId, {
    connection: `troparcel://file${room}`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 2000, filePollInterval: 500, syncPhotoAdjustments: true
  }))
  await Promise.all([alice.start(), bob.start()])
  await Promise.all([alice, bob].map(who => who.importPhotos([run.photo(1)])))
  await sleep(4000) // in step

  let command = (type, payload) => alice.driver.dispatch({ type, payload, meta: { cmd: 'project' } })
  let [photo] = Object.values(await alice.driver.state('photos'))
  await command('selection.create', { photo: photo.id, x: 1, y: 2, width: 30, height: 40, angle: 0 })
  let [region] = await until('the region', async () => { let all = Object.values(await alice.driver.state('selections')); return all.length && all }, { every: 20 })
  await Promise.all([
    command('metadata.save', { ids: [region.id], data: { [TITLE]: { text: 'The seal', type: 'http://www.w3.org/2001/XMLSchema#string' } } }),
    command('note.create', { photo: photo.id, selection: region.id, text: '<p>Red wax</p>' })
  ])

  let his = async () => {
    let [s] = Object.values(await bob.driver.state('selections'))
    if (!s) return []
    let notes = await bob.driver.state('notes')
    return [((await bob.driver.state('metadata'))[s.id] || {})[TITLE]?.text, ...s.notes.map(n => /seal|Red wax/.exec(notes[n].text)?.[0])]
  }
  await until('the note on the region', async () => (await his()).length === 2, { timeout: 30000 })
  await sleep(6000) // nobody does anything more
  assert.deepEqual(await his(), ['The seal', 'Red wax'])
})
