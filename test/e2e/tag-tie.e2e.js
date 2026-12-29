'use strict'

/** A tag taken off just as a colleague puts it on again: it ends up on for both, with nothing more to do. */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Run, build, until, sleep } = require('./harness')

test('a tag taken off before hearing that a colleague put it on again comes back', { timeout: 150000 }, async t => {
  build()
  let run = new Run('tag-tie')
  t.after(() => run.stop())
  let room = run.room('letters')
  // bob looks at the folder every 20 s only: time to act before he hears of alice's change
  let [alice, bob] = [['alice', 500], ['bob', 20000]].map(([userId, filePollInterval]) => run.tropy(userId, {
    connection: `troparcel://file${room}`, userId, dataDir: path.join(run.dir, `home-${userId}`), localDebounce: 500, filePollInterval, syncDeletions: true
  }))
  await Promise.all([alice.start(), bob.start()])
  await Promise.all([alice, bob].map(who => who.importPhotos([run.photo(1)])))
  await sleep(4000)

  let command = (who, type, payload) => who.driver.dispatch({ type, payload, meta: { cmd: 'project' } })
  let item = async who => Object.values(await who.driver.state('items'))[0]
  let tag = async (who, name) => Object.values(await who.driver.state('tags')).find(x => x.name === name)
  let has = async (who, name) => { let x = await tag(who, name); return !!x && (await item(who)).tags.includes(x.id) }
  let turn = async (who, on) => {
    await command(who, on ? 'item.tag.create' : 'item.tag.delete', { id: [(await item(who)).id], tags: [(await tag(who, 'Seals')).id] })
    await until(`the tag ${on ? 'on' : 'off'}`, async () => await has(who, 'Seals') === on, { every: 20 })
  }
  let written = () => fs.readdirSync(room, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => fs.statSync(path.join(f.parentPath || f.path, f.name))).map(s => `${s.mtimeMs} ${s.size}`).sort().join()
  let share = async action => { let before = written(); await action(); await until('alice’s file', () => written() !== before, { every: 50 }); await sleep(300) }

  await command(alice, 'tag.create', { name: 'Seals', items: [(await item(alice)).id] })
  await until('the tag at bob’s', () => has(bob, 'Seals'), { timeout: 40000 })
  await sleep(1000)
  await share(() => command(alice, 'tag.create', { name: 'Now', items: [] }).then(async () => command(alice, 'item.tag.create', { id: [(await item(alice)).id], tags: [(await tag(alice, 'Now')).id] })))
  await until('bob’s look', () => has(bob, 'Now'), { timeout: 40000, every: 50 })
  await sleep(1500) // his own answer to it is written

  await share(() => turn(alice, false))
  await share(() => turn(alice, true))
  assert.equal(await has(bob, 'Seals'), true, 'bob has not looked')
  await turn(bob, false)
  await sleep(27000) // he shares, and looks once more; nobody does anything more
  assert.deepEqual([await has(alice, 'Seals'), await has(bob, 'Seals')], [true, true])
})
