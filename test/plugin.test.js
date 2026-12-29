'use strict'

const { describe, it, after } = require('node:test')
const assert = require('node:assert/strict')
const Plugin = require('../src/plugin')

// Each plugin serves its setup page until Tropy unloads it.
const loaded = []
class TroparcelPlugin extends Plugin {
  constructor(...args) { super(...args); loaded.push(this) }
}
after(() => Promise.all(loaded.map(p => p.unload())))

describe('plugin', () => {

  function mockContext(overrides = {}) {
    return {
      logger: {
        info: () => {},
        warn: () => {},
        error: () => {},
        debug: () => {},
        chindings: overrides.chindings || '',
        bindings: () => overrides.bindings || {}
      },
      window: overrides.window || {}
    }
  }

  describe('prefs window detection', () => {
    it('skips sync in prefs window (chindings)', () => {
      let logs = []
      let ctx = mockContext({ chindings: ',"name":"prefs"' })
      ctx.logger.info = (msg) => logs.push(msg)

      let plugin = new TroparcelPlugin({ autoSync: false }, ctx)
      assert.ok(!logs.some(m => m.startsWith('Troparcel —')))
      assert.equal(plugin.engine, null)
    })

    it('skips sync in prefs window (bindings)', () => {
      let logs = []
      let ctx = mockContext({ bindings: { name: 'prefs' } })
      ctx.logger.info = (msg) => logs.push(msg)

      new TroparcelPlugin({ autoSync: false }, ctx)
      assert.ok(!logs.some(m => m.startsWith('Troparcel —')))
    })

    it('does not skip in project window', () => {
      let logs = []
      let ctx = mockContext({ chindings: ',"name":"project"' })
      ctx.logger.info = (msg) => logs.push(msg)

      new TroparcelPlugin({ autoSync: false }, ctx)
      assert.ok(logs.some(m => m.startsWith('Troparcel —')))
    })
  })

  describe('mergeOptions', () => {
    it('applies defaults', () => {
      let ctx = mockContext()
      let plugin = new TroparcelPlugin({ autoSync: false }, ctx)

      assert.equal(plugin.options.syncMode, 'auto')
      assert.equal(plugin.options.autoSync, false)
      assert.equal(plugin.options.syncMetadata, true)
      assert.equal(plugin.options.syncTags, true)
      assert.equal(plugin.options.syncNotes, true)
      assert.equal(plugin.options.syncSelections, true)
      assert.equal(plugin.options.syncTranscriptions, true)
      assert.equal(plugin.options.syncPhotoAdjustments, false)
      assert.equal(plugin.options.syncLists, false)
    })

    it('validates sync mode', () => {
      let ctx = mockContext()

      let plugin = new TroparcelPlugin({
        autoSync: false,
        syncMode: 'invalid'
      }, ctx)
      assert.equal(plugin.options.syncMode, 'auto')

      let plugin2 = new TroparcelPlugin({
        autoSync: false,
        syncMode: 'push'
      }, ctx)
      assert.equal(plugin2.options.syncMode, 'push')

      let plugin3 = new TroparcelPlugin({
        autoSync: false,
        syncMode: 'pull'
      }, ctx)
      assert.equal(plugin3.options.syncMode, 'pull')
    })

    it('handles granular sync toggles', () => {
      let ctx = mockContext()
      let plugin = new TroparcelPlugin({
        autoSync: false,
        syncMetadata: false,
        syncTags: false,
        syncNotes: false,
        syncSelections: false,
        syncTranscriptions: false,
        syncPhotoAdjustments: true,
        syncLists: true
      }, ctx)

      assert.equal(plugin.options.syncMetadata, false)
      assert.equal(plugin.options.syncTags, false)
      assert.equal(plugin.options.syncNotes, false)
      assert.equal(plugin.options.syncSelections, false)
      assert.equal(plugin.options.syncTranscriptions, false)
      assert.equal(plugin.options.syncPhotoAdjustments, true)
      assert.equal(plugin.options.syncLists, true)
    })

    it('takes a bare folder path as a shared folder', () => {
      let plugin = new TroparcelPlugin({
        autoSync: false, connection: '/home/alice/Nextcloud/tropy'
      }, mockContext())
      assert.equal(plugin.options.syncDir, '/home/alice/Nextcloud/tropy')
    })

  })

  describe('getStatus', () => {
    it('returns status with version', () => {
      let ctx = mockContext()
      let plugin = new TroparcelPlugin({ autoSync: false }, ctx)
      let status = plugin.getStatus()

      assert.equal(status.version, require('../package.json').version)
      assert.equal(status.engine, null)
    })

  })

  describe('export with sync modes', () => {
    it('blocks export in pull mode', async () => {
      let logs = []
      let ctx = mockContext()
      ctx.logger.warn = (msg) => logs.push(msg)

      let plugin = new TroparcelPlugin({
        autoSync: false,
        syncMode: 'pull',
        connection: '/tmp/no-such-room'
      }, ctx)

      await plugin.export([{ id: 1 }])
      assert.ok(logs.some(m => m.includes('pull')))
    })
  })

  describe('import with sync modes', () => {
    it('blocks import in push mode', async () => {
      let logs = []
      let ctx = mockContext()
      ctx.logger.warn = (msg) => logs.push(msg)

      let plugin = new TroparcelPlugin({
        autoSync: false,
        syncMode: 'push'
      }, ctx)

      await plugin.import({})
      assert.ok(logs.some(m => m.includes('push')))
    })
  })

  describe('an invite it cannot use', () => {
    const { fakeTropy } = require('./harness/fake-tropy')
    let fs = require('node:fs'), os = require('node:os'), path = require('node:path')

    it('is a problem on the page, and nothing is written', async () => {
      let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-refused-'))
      for (let [connection, says] of [
        [`troparcel://file${dir}?key=tooshort`, /not complete/],
        ['troparcel://ws/host:2468/letters', /not an invite to a shared folder/]
      ]) {
        let plugin = new TroparcelPlugin({ autoSync: false, userId: 'ada', connection }, mockContext({ window: { store: fakeTropy().store } }))
        await plugin.startBackgroundSync()
        assert.equal(plugin.engine, null)
        assert.match(plugin.journal.problems()[0].text, says)
        await plugin.export([])
        await plugin.unload()
      }
      assert.deepEqual(fs.readdirSync(dir), [])
      fs.rmSync(dir, { recursive: true })
    })
  })

  describe('unload', () => {
    it('cleans up without error', () => {
      let ctx = mockContext()
      let plugin = new TroparcelPlugin({ autoSync: false }, ctx)
      plugin.unload()
      assert.equal(plugin.engine, null)
    })

    it('leaves no setup page behind, however soon it comes', async () => {
      let warned = []
      let ctx = mockContext()
      ctx.logger.warn = m => warned.push(m)
      let plugin = new TroparcelPlugin({ autoSync: false }, ctx)
      let started = plugin.dashboard.start() // still starting
      await plugin.unload()
      await assert.rejects(started, /stopped/)
      assert.equal(plugin.dashboard.server, null)
      assert.deepEqual(warned, [])
    })
  })
})

describe('plugin: File > Export as IIIF', () => {
  const fs = require('fs'), os = require('os'), path = require('path')

  it('an entry with a IIIF folder publishes instead of sharing', async () => {
    let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iiif-plugin-'))
    let photo = path.join(dir, 'p.jpg')
    fs.writeFileSync(photo, 'jpeg')
    let logs = []
    let logger = { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m), debug() {} }
    let plugin = new TroparcelPlugin({ autoSync: false, iiifFolder: path.join(dir, 'site'), iiifBaseUrl: 'https://ex.edu/x' },
      { logger, window: {} })
    await plugin.export({ '@graph': [{ '@type': 'Item', title: 'T', photo: [{ checksum: 'c1', path: photo, filename: 'p.jpg', mimetype: 'image/jpeg' }] }] })
    assert.ok(fs.existsSync(path.join(dir, 'site', 'collection.json')), logs.join(' | '))
    assert.equal(plugin.engine, null, 'no room was joined')
  })
})
