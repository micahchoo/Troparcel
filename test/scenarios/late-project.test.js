'use strict'

/** Tropy is open with no project, or not even its window is there yet; later the person opens one. */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy } = require('../harness/fake-tropy')
const TroparcelPlugin = require('../../src/plugin')

function start(t, { hasStore = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-late-'))
  let tropy = fakeTropy()
  let { project } = tropy.state()
  tropy.replace({ ...tropy.state(), project: { name: '' } })
  let warnings = []
  let window = hasStore ? { store: tropy.store } : {}
  let looks = 0
  let { getState } = tropy.store
  tropy.store.getState = () => { looks++; return getState() }
  let plugin = new TroparcelPlugin({ connection: `troparcel://file${dir}`, userId: 'ada', dataDir: path.join(dir, 'home') }, { logger: { info() {}, warn: m => warnings.push(m) }, window })
  t.after(async () => { await plugin.unload(); fs.rmSync(dir, { recursive: true, force: true }) })
  return {
    plugin, tropy, window, warnings, looks: () => looks,
    openProject: () => tropy.replace({ ...tropy.state(), project }),
    /** The first round reads and writes real files, and those take their time. */
    async connected() {
      for (let end = performance.now() + 10000; performance.now() < end;) {
        if ((plugin.getStatus().engine || {}).state === 'connected') return
        await new Promise(r => setImmediate(r))
      }
      assert.fail('no round ran')
    },
    async pass(seconds) { for (let i = 0; i < seconds * 2; i++) { t.mock.timers.tick(500); await new Promise(r => setImmediate(r)) } }
  }
}

test('a project opened an hour after Tropy is synced, and nothing is asked of Tropy until then', async t => {
  let s = start(t)
  await s.pass(1)
  let looks = s.looks()
  await s.pass(3600)
  assert.equal(s.looks(), looks)
  assert.deepEqual([s.warnings, s.plugin.journal.problems()], [[], []])
  s.tropy.replace({ ...s.tropy.state(), project: { name: '', path: '/letters.tropy' } }) // it opens
  await s.pass(5)
  assert.equal(s.plugin.getStatus().engine, null)
  s.openProject()
  await s.connected()
})

test('a window that is not ready for two minutes is waited for', async t => {
  let s = start(t, { hasStore: false })
  await s.pass(120)
  s.window.store = s.tropy.store
  await s.pass(1)
  s.openProject()
  await s.connected()
})

test('settings saved while no project is open: the old plugin does not start when one opens', async t => {
  let s = start(t)
  await s.pass(1)
  await s.plugin.unload()
  s.openProject()
  await s.pass(5)
  assert.equal(s.plugin.getStatus().engine, null)
})
