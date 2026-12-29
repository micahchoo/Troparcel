'use strict'

/**
 * The person opens another project while a colleague's work is still arriving.
 * Tropy numbers what is in a project from 1, so the two projects here hold
 * photos under the same numbers.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { Run, build, until, sleep, ScriptedMember, sharedIn } = require('./harness')

const PHOTOS = 12
const NOTES = 240
const TITLE = 'http://purl.org/dc/elements/1.1/title'

/** One question to a project's database, opened by Tropy or not. */
function ask({ project }, sql) {
  let db = new DatabaseSync(path.join(project, 'project.tpy'), { readOnly: true })
  try { return db.prepare(sql).all().map(row => ({ ...row })) } finally { db.close() }
}
const texts = who => ask(who, 'SELECT text FROM notes WHERE deleted IS NULL').map(n => n.text.replace(/\s*— ada\s*$/, '')).sort()
/** All a round could change in it. */
const content = who => Object.fromEntries(['notes', 'selections', 'transcriptions', 'tags', 'taggings', 'lists', 'list_items', 'metadata', 'subjects', 'photos', 'images', 'trash']
  .map(table => [table, ask(who, `SELECT * FROM ${table}`).map(row => JSON.stringify(row)).sort()]))

test('work that is arriving does not go into another project that is opened meanwhile, and arrives once when the first is open again', { timeout: 300000 }, async t => {
  build()
  let run = new Run('switch')
  t.after(() => run.stop())
  let room = run.room('letters')
  let options = { connection: `troparcel://file${room}`, userId: 'bob', dataDir: path.join(run.dir, 'home-bob'), syncDeletions: true, syncLists: true, localDebounce: 300, filePollInterval: 500 }
  let bob = run.tropy('bob', options), other = run.tropy('other', { ...options, connection: '' })
  let photos = from => Array.from({ length: PHOTOS }, (_, i) => run.photo(from + i))
  await other.start(); await other.importPhotos(photos(101))
  for (let { id } of await other.api.items()) await other.api.createNote((await other.api.item(id)).photos[0], '<p>Not yours</p>')
  await sleep(1000); await other.stop()
  await bob.start(); await bob.importPhotos(photos(1))
  let checksums = Object.values(await bob.driver.state('photos')).map(p => p.checksum)
  assert.deepEqual(ask(bob, 'SELECT id FROM photos ORDER BY id'), ask(other, 'SELECT id FROM photos ORDER BY id'), 'the two have photos under the same numbers')

  let ada = new ScriptedMember(room, 'ada')
  let on = i => checksums[i % PHOTOS]
  for (let i = 0; i < 20; i++) ada.setNote(on(i), `old${i}`, `<p>Old ${i}</p>`)
  await ada.save()
  await until('the old notes', () => texts(bob).length === 20, { timeout: 40000 })
  await sleep(2000)

  // Of everything something, and enough notes to be in the middle of it
  for (let i = 0; i < 10; i++) { ada.removeNote(`old${i}`); ada.setNote(on(i), `old${i + 10}`, `<p>Newer ${i}</p>`) }
  for (let i = 0; i < NOTES; i++) ada.setNote(on(i), `n${i}`, `<p>Note ${i}</p>`)
  for (let i = 0; i < PHOTOS; i++) { ada.setField(on(i), TITLE, `Letter ${i}`); ada.setTag(on(i), 'Letters'); ada.setTranscription(on(i), `t${i}`, `Text ${i}`) }
  let want = [...Array.from({ length: 10 }, (_, i) => `Newer ${i}`), ...Array.from({ length: NOTES }, (_, i) => `Note ${i}`)].sort()
  await ada.save()

  let open = async who => {
    let id = ask(who, 'SELECT project_id FROM project')[0].project_id
    await bob.driver.dispatch({ type: 'project.open', payload: who.project, meta: {} })
    // Tropy 1.18.0-beta.10 never opens a project when the one before it was still loading, also without Troparcel
    let isOpen = async () => { let p = await bob.driver.state('project'); return p.id === id && (!bob.api.isNew || p.isReady) }
    await until(`${who.name}’s project`, isOpen, { every: 50 })
  }
  let before = content(other)
  // How long the other project stays open. A command that Tropy dropped with the
  // first project times out after 15 s; the third time he comes back at once.
  for (let [some, wait] of [[30, 25000], [90, 3000], [150, 0]]) {
    await until(`${some} new notes`, () => texts(bob).filter(n => /^Note/.test(n)).length >= some, { timeout: 60000, every: 20 })
    await open(other)
    await sleep(wait)
    let now = content(other)
    for (let table of Object.keys(before)) assert.deepEqual(now[table], before[table], table)
    let missing = want.length - texts(bob).length
    t.diagnostic(`opened at ${some} notes; ${missing} fewer than in the end`)
    await open(bob)
  }
  await until('everything', () => texts(bob).length >= want.length && !texts(bob).some(n => /^Old/.test(n)), { timeout: 100000 })
  await sleep(4000) // time enough for a second copy
  assert.deepEqual(texts(bob), want)
  assert.deepEqual(ask(bob, 'SELECT count(*) AS n FROM transcriptions'), [{ n: PHOTOS }])
  assert.equal((await bob.api.items()).length, PHOTOS)

  let mine = fs.readdirSync(room).filter(f => f.startsWith('bob'))
  assert.equal(mine.length, 2, `a file for each project: ${mine}`)
  let said = Object.keys(sharedIn(room).bob).filter(k => k.startsWith('note '))
  assert.ok(said.length === 0 || said.length === PHOTOS, `${said.length} notes`)
  assert.deepEqual(bob.problems(), [])
})
