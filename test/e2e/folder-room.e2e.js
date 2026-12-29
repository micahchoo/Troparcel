'use strict'

/**
 * A shared folder in real Tropy, no server. alice and bob hold the same
 * photos; dave starts empty in a room where photos travel. Tropy's own
 * database must hold what arrived, so each check reads its HTTP API.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Run, build, until } = require('./harness')

const TITLE = 'http://purl.org/dc/elements/1.1/title'

test('a shared folder', { timeout: 300000 }, async t => {
  build()
  let run = new Run('folder')
  t.after(() => run.stop())
  let room = path.join(run.dir, 'letters')
  fs.mkdirSync(room)
  let options = (userId, photos = '') => ({
    connection: `troparcel://file${room}${photos}`, userId, dataDir: path.join(run.dir, `home-${userId}`),
    localDebounce: 300, filePollInterval: 500, syncDeletions: true, syncLists: true
  })
  let alice = run.tropy('alice', options('alice', '?photos=1'))
  let bob = run.tropy('bob', options('bob'))
  await Promise.all([alice.start(), bob.start()])
  let files = [run.photo(1), run.photo(2)]
  await Promise.all([alice.importPhotos(files), bob.importPhotos(files)])
  let first = async tropy => (await tropy.api.items()).sort((a, b) => a.id - b.id)[0].id
  let a = await first(alice), b = await first(bob)
  let aPhoto = (await alice.api.item(a)).photos[0], bPhoto = (await bob.api.item(b)).photos[0]
  let textOf = async (tropy, item) => (await tropy.api.notesOf(item)).join('\n')

  await t.test('a title, a tag, a note, a transcription and a selection arrive', async () => {
    await alice.api.saveData(a, { [TITLE]: 'Letter to the editor' })
    await alice.api.createTag('evidence', [a])
    await alice.api.createNote(aPhoto, '<p>Read the postmark</p>')
    await alice.driver.createTranscription(aPhoto, 'Dear Sir')
    await alice.driver.dispatch({ type: 'selection.create', payload: { photo: aPhoto, x: 1, y: 2, width: 30, height: 40, angle: 0 }, meta: { cmd: 'project' } })
    await until('all of it in bob’s project', async () => {
      let photo = await bob.api.photo(bPhoto)
      return (await bob.api.data(b))[TITLE]?.text === 'Letter to the editor' &&
        (await bob.api.tags(b)).some(x => x.name === 'evidence') &&
        /Read the postmark[\s\S]*— alice/.test(await textOf(bob, b)) &&
        (await bob.api.transcriptions(b)).length === 1 && photo.selections.length === 1
    })
  })

  await t.test('a note arriving does not move bob’s view', async () => {
    await bob.api.createNote(bPhoto, '<p>Bob is writing here</p>')
    let view = async () => { let { photo, note, selection } = await bob.driver.state('nav'); return { photo, note, selection } }
    let before = await view()
    await alice.api.createNote(aPhoto, '<p>Second thought</p>')
    await until('it to arrive', async () => /Second thought/.test(await textOf(bob, b)))
    assert.deepEqual(await view(), before)
    await until('bob’s note at alice’s', async () => /Bob is writing here[\s\S]*— bob/.test(await textOf(alice, a)))
  })

  await t.test('a deleted note goes, once', async () => {
    let photo = await alice.api.photo(aPhoto)
    for (let id of photo.notes) {
      let text = await (await fetch(`${alice.api.base}/project/notes/${id}?format=text`)).text()
      if (/Second thought/.test(text)) await alice.driver.dispatch({ type: 'note.delete', payload: [id], meta: { cmd: 'project' } })
    }
    await until('it to go from bob’s', async () => !/Second thought/.test(await textOf(bob, b)))
    assert.equal((await textOf(bob, b)).match(/Read the postmark/g).length, 1)
  })

  await t.test('closed and opened again, nothing is lost or doubled', async () => {
    await bob.stop()
    await alice.api.createNote(aPhoto, '<p>While bob was away</p>')
    await bob.start()
    await until('what bob missed', async () => /While bob was away/.test(await textOf(bob, b)))
    let text = await textOf(bob, b)
    for (let once of [/Read the postmark/g, /While bob was away/g, /Bob is writing here/g]) assert.equal(text.match(once).length, 1, `${once} in ${text}`)
  })

  await t.test('an empty project gets the items, photos and notes', async () => {
    let dave = run.tropy('dave', options('dave', '?photos=1'))
    await dave.start()
    await until('both items', async () => (await dave.api.items()).length === 2, { timeout: 60000 })
    await until('the notes', async () => {
      let all = await Promise.all((await dave.api.items()).map(i => textOf(dave, i.id)))
      return /Read the postmark/.test(all.join()) && /Bob is writing here/.test(all.join())
    }, { timeout: 60000 })
    assert.equal((await alice.api.items()).length, 2, 'nobody imports their own items again')
  })

  await t.test('Tropy logged no warnings or errors', () => {
    for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
  })
})
