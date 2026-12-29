'use strict'

/**
 * What the fake Tropy cannot vouch for: that Tropy stamps its changes, and
 * that it moves a region in place, with its notes. alice's project is put
 * back from a copy; bob's stays.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Run, build, until } = require('./harness')

const TITLE = 'http://purl.org/dc/elements/1.1/title'

test('a region moves under its notes, and a project put back from a copy catches up', { timeout: 300000 }, async t => {
  build()
  let run = new Run('restore')
  t.after(() => run.stop())
  let room = run.room('letters')
  let options = userId => ({
    connection: `troparcel://file${room}`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 300, filePollInterval: 500
  })
  let alice = run.tropy('alice', options('alice')), bob = run.tropy('bob', options('bob'))
  await Promise.all([alice.start(), bob.start()])
  let file = run.photo(1)
  await Promise.all([alice.importPhotos([file]), bob.importPhotos([file])])
  let look = async tropy => {
    let [item] = await tropy.api.items()
    let photo = (await tropy.api.item(item.id)).photos[0]
    return { item: item.id, photo, region: (await tropy.api.photo(photo)).selections[0], title: (await tropy.api.data(item.id))[TITLE]?.text }
  }
  let note = (tropy, parent, text) => tropy.driver.dispatch({ type: 'note.create', payload: { ...parent, text: `<p>${text}</p>` }, meta: { cmd: 'project' } })
  /** The notes a person sees, on the photo or its region. */
  let notes = async tropy => {
    let { photo, region } = await look(tropy)
    let all = await tropy.driver.state('notes')
    let ids = [...(await tropy.driver.state('photos'))[photo].notes, ...(region ? (await tropy.driver.state('selections'))[region].notes : [])]
    return ids.map(id => all[id].text.replace(/\s+/g, ' ').trim()).sort()
  }
  let shows = (tropy, want) => until(`${tropy.name} to show ${want}`, async () => JSON.stringify(await notes(tropy)) === JSON.stringify(want))
    .catch(async err => assert.deepEqual(await notes(tropy), want, err.message))

  let a = await look(alice)
  await alice.driver.dispatch({ type: 'selection.create', payload: { photo: a.photo, x: 1, y: 2, width: 30, height: 40, angle: 0 }, meta: { cmd: 'project' } })
  let aRegion = await until('alice’s region', async () => (await look(alice)).region)
  await note(alice, { photo: a.photo, selection: aRegion }, 'On the region')
  let b = await until('bob’s region', async () => { let l = await look(bob); return l.region && l })
  await note(bob, { photo: b.photo, selection: b.region }, 'Bob on it')
  await shows(alice, ['Bob on it — bob', 'On the region'])

  await alice.driver.dispatch({ type: 'selection.save', payload: { id: aRegion, data: { width: 99 } }, meta: { cmd: 'project' } })
  await until('the new width at bob’s', async () => (await bob.driver.state('selections'))[b.region]?.width === 99)
  await shows(bob, ['Bob on it', 'On the region — alice'])

  await alice.api.saveData(a.item, { [TITLE]: 'Draft' })
  await until('the draft', async () => (await look(bob)).title === 'Draft')
  await alice.stop()
  let copy = `${alice.project}.copy`
  fs.cpSync(alice.project, copy, { recursive: true })

  await alice.start()
  await bob.api.saveData(b.item, { [TITLE]: 'Corrected' })
  // A copy less than 2 s older than the last change passes for the project itself (SLACK in sync.js)
  await new Promise(r => setTimeout(r, 2500))
  await note(alice, { photo: a.photo }, 'After the copy')
  await shows(bob, ['After the copy — alice', 'Bob on it', 'On the region — alice'])
  await until('the correction', async () => (await look(alice)).title === 'Corrected')
  await alice.stop()

  fs.rmSync(alice.project, { recursive: true })
  fs.renameSync(copy, alice.project)
  await alice.start()
  await shows(alice, ['After the copy', 'Bob on it — bob', 'On the region'])
  await until('the correction again', async () => (await look(alice)).title === 'Corrected')
  assert.equal((await look(bob)).title, 'Corrected')

  // bob’s newest note goes at alice’s, she reopens, and writes one of her own
  await note(bob, { photo: b.photo }, 'Bob’s newest')
  await shows(alice, ['After the copy', 'Bob on it — bob', 'Bob’s newest — bob', 'On the region'])
  let gone = Object.values(await alice.driver.state('notes')).find(n => /newest/.test(n.text)).id
  await alice.driver.dispatch({ type: 'note.delete', payload: [gone], meta: { cmd: 'project' } })
  await new Promise(r => setTimeout(r, 1500))
  await alice.stop(); await alice.start()
  await note(alice, { photo: a.photo }, 'Alice’s own')
  await shows(bob, ['After the copy — alice', 'Alice’s own — alice', 'Bob on it', 'Bob’s newest', 'On the region — alice'])
  await shows(alice, ['After the copy', 'Alice’s own', 'Bob on it — bob', 'On the region'])

  for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
})
