'use strict'

/** A colleague's deletion arrives while another program holds this person's project database. */

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { Run, build, until } = require('./harness')

test('a note that a colleague deletes while Tropy’s database is locked is gone, also after a restart', { timeout: 200000 }, async t => {
  build()
  let run = new Run('locked')
  t.after(() => run.stop())
  let room = run.room('letters')
  let [alice, bob] = ['alice', 'bob'].map(userId => run.tropy(userId, {
    connection: `troparcel://file${room}`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 300, filePollInterval: 500, syncDeletions: true
  }))
  await Promise.all([alice.start(), bob.start()])
  await Promise.all([alice, bob].map(who => who.importPhotos([run.photo(1)])))
  let [mine] = await alice.api.items(), [his] = await bob.api.items()
  let photo = (await alice.api.item(mine.id)).photos[0]
  for (let text of ['stays', 'goes']) await alice.api.createNote(photo, `<p>${text}</p>`)
  let notes = async () => (await bob.api.notesOf(his.id)).map(n => /stays|goes/.exec(n)?.[0]).sort().join()
  await until('both notes', async () => await notes() === 'goes,stays', { timeout: 40000 })

  let db = new DatabaseSync(path.join(bob.project, 'project.tpy'))
  let inDatabase = () => db.prepare('SELECT count(*) AS n FROM notes WHERE deleted IS NULL').get().n
  assert.equal(inDatabase(), 2)
  let all = await alice.driver.state('notes')
  let goes = Object.values(all).find(n => n.text.startsWith('goes')).id
  db.exec('BEGIN IMMEDIATE')
  await alice.driver.dispatch({ type: 'note.delete', payload: [goes], meta: { cmd: 'project' } })
  await new Promise(r => setTimeout(r, 12000)) // Tropy gives up after 5 s
  db.exec('ROLLBACK')
  await until('it to be gone from the database', async () => inDatabase() === 1, { timeout: 40000 })
  db.close()
  await bob.stop(); await bob.start()
  assert.equal(await notes(), 'stays')
})
