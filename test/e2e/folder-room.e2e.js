'use strict'

/**
 * A shared folder in real Tropy. alice and bob hold the same
 * photos; dave starts empty in a room where photos travel. Tropy's own
 * database must hold what arrived, so each check reads its HTTP API.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { Run, build, until } = require('./harness')
const { RoomKey } = require('../../src/folder-room/keys')

const TITLE = 'http://purl.org/dc/elements/1.1/title'

test('a shared folder', { timeout: 300000 }, async t => {
  build()
  let run = new Run('folder')
  t.after(() => run.stop())
  let room = run.room('letters')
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

  await t.test('a list arrives, and a field changed again', async () => {
    let id = 1 + Math.max(...Object.keys(await alice.driver.state('lists')).map(Number))
    await alice.driver.dispatch({ type: 'list.create', payload: { name: 'To transcribe', parent: 0 }, meta: { cmd: 'project' } })
    let list = await until('alice’s list', async () => Object.values(await alice.driver.state('lists')).find(l => l.name === 'To transcribe'))
    assert.ok(list.id >= id)
    await alice.driver.dispatch({ type: 'list.item.add', payload: { id: list.id, items: [a] }, meta: { cmd: 'project' } })
    await alice.api.saveData(a, { [TITLE]: 'Letter to the mayor' })
    await until('both at bob’s', async () => {
      let lists = await bob.driver.state('lists')
      let its = (await bob.driver.state('items'))[b].lists
      return its.some(l => lists[l]?.name === 'To transcribe') && (await bob.api.data(b))[TITLE]?.text === 'Letter to the mayor'
    })
  })

  await t.test('a selection and a transcription their author deletes go', async () => {
    let { selections, transcriptions } = await alice.api.photo(aPhoto)
    await alice.driver.dispatch({ type: 'selection.delete', payload: { photo: aPhoto, selections }, meta: { cmd: 'project' } })
    await alice.driver.dispatch({ type: 'transcriptions/remove', payload: transcriptions, meta: { cmd: 'project' } })
    await until('them to go from bob’s', async () =>
      (await bob.api.photo(bPhoto)).selections.length === 0 && (await bob.api.transcriptions(b)).length === 0)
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
    // the same photos, each with its name
    let photosOf = async tropy => (await Promise.all((await tropy.api.items()).map(async i => {
      let id = (await tropy.api.item(i.id)).photos[0]
      return `${(await tropy.api.photo(id)).checksum} ${(await tropy.api.data(id))[TITLE]?.text}`
    }))).sort()
    assert.deepEqual((await photosOf(dave)).map(p => p.split(' ')[0]), files.map(f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex')).sort())
    assert.deepEqual(await photosOf(dave), await photosOf(alice))
    assert.equal((await alice.api.items()).length, 2, 'nobody imports their own items again')
  })

  await t.test('Tropy logged no warnings or errors', () => {
    for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
  })
})

test('a private room: an empty project gets everything, and the folder shows nothing', { timeout: 300000 }, async t => {
  build()
  let run = new Run('private')
  t.after(() => run.stop())
  let room = run.room('letters')
  let options = userId => ({
    connection: `troparcel://file${room}?photos=1&key=${RoomKey.generate()}`, userId, dataDir: path.join(run.dir, `home-${userId}`),
    localDebounce: 300, filePollInterval: 500
  })
  let shared = options('alice')
  let alice = run.tropy('alice', shared)
  let dave = run.tropy('dave', { ...options('dave'), connection: shared.connection })
  await Promise.all([alice.start(), dave.start()])
  let file = run.photo(1)
  await alice.importPhotos([file])
  let [item] = await alice.api.items()
  await alice.api.createNote((await alice.api.item(item.id)).photos[0], '<p>Read the postmark</p>')
  await until('dave’s note', async () => {
    let [got] = await dave.api.items()
    return got && /Read the postmark[\s\S]*— alice/.test((await dave.api.notesOf(got.id)).join())
  }, { timeout: 60000 })

  let photo = fs.readFileSync(file)
  let md5 = crypto.createHash('md5').update(photo).digest('hex')
  for (let e of fs.readdirSync(room, { recursive: true, withFileTypes: true })) {
    assert.doesNotMatch(e.name, new RegExp(`alice|dave|${md5}`))
    if (!e.isFile()) continue
    let bytes = fs.readFileSync(path.join(e.parentPath, e.name))
    assert.equal(bytes.subarray(0, 4).toString(), 'TPS1', e.name)
    assert.equal(bytes.indexOf(photo.subarray(100, 140)), -1)
  }
  for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
})
