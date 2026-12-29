'use strict'

/**
 * Settings apply without restarting Tropy: Tropy watches the plugin config
 * and re-creates plugins when it changes (main/tropy.js 'plugins-reload').
 * Troparcel must stop its old engine and start the new one cleanly.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Run, sharedIn, build, until } = require('./harness')

test('changing Troparcel\'s settings takes effect without a restart', { timeout: 300000 }, async (t) => {
  build()
  let run = new Run('settings')
  t.after(() => run.stop())
  let first = run.room('first'), second = run.room('second')
  let alice = run.tropy('alice', { connection: first, userId: 'alice', dataDir: run.dir, localDebounce: 300, filePollInterval: 500 })
  await alice.start()
  await until('alice to join the first room', () => 'alice' in sharedIn(first), { timeout: 60000 })

  // What Preferences > Plugins writes: the plugin's entry in config.json
  let file = path.join(alice.dataDir, 'plugins', 'config.json')
  let config = JSON.parse(fs.readFileSync(file, 'utf8'))
  config[0].options = { ...config[0].options, connection: second, userId: 'alice2' }
  fs.writeFileSync(file, JSON.stringify(config, null, 2))

  await until('alice to move to the second room', () => 'alice2' in sharedIn(second), { timeout: 60000 })
  // Work done now goes to the second room only
  let before = JSON.stringify(sharedIn(first))
  await alice.importPhotos([run.photo(1)])
  let [item] = await alice.api.items()
  await alice.api.createTag('evidence', [item.id])
  await until('her tag in the second room', () => Object.keys(sharedIn(second).alice2).some(k => k.endsWith('evidence')))
  assert.equal(JSON.stringify(sharedIn(first)), before)

  await alice.stop()
  // Tropy's log can reach its file after the process has gone
  await until('Tropy\'s log to show the new settings', () => /in step with [^"]*second/.test(alice.log()), { timeout: 20000 })
  let log = alice.log()
  assert.match(log, /user: alice2/)
  assert.equal((log.match(/in step with [^"]*second/g) || []).length, 1)
  assert.deepEqual(alice.problems(), [])
})
