'use strict'

/**
 * Troparcel — collaboration for Tropy.
 *
 * Shares notes, tags, metadata, selections, transcriptions and lists
 * between Tropy projects through a folder the group already syncs
 * (folder-room/). Items are matched by their photos' checksums, so each
 * researcher keeps their own photos and only the annotations travel, unless
 * the group shares its photos too.
 *
 * Modes:
 *   auto   — share and receive continuously
 *   review — share continuously, receive on File > Import > Troparcel
 *   push   — share only
 *   pull   — receive only, on import
 */

const { FolderRoom } = require('./folder-room/room')
const { RoomKey } = require('./folder-room/keys')
const { parseConnectionString } = require('./connection-string')
const { findRoomFolder } = require('./sync-folders')
const { Journal } = require('./journal')
const { Dashboard } = require('./dashboard')
const control = require('./control')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { writeIIIF } = require('./iiif')

const VALID_SYNC_MODES = new Set(['auto', 'review', 'push', 'pull'])

const flag = (v, fallback) =>
  v === true || v === 'true' ? true : (v === false || v === 'false' ? false : fallback)

const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== '' && v != null) ? Number(v) : fallback

class TroparcelPlugin {
  constructor(options, context) {
    // One journal per plugin instance, shared with its engine: the
    // dashboard shows what happened, including before an engine exists.
    this.journal = new Journal()
    this.context = context
    this.rawOptions = options
    this.options = this.mergeOptions(options)
    this.options.journal = this.journal
    this.engine = null
    this.dashboard = null

    // The preferences window loads plugins too; it must never sync.
    if (this._isPrefsWindow()) return

    this.context.logger.info(
      `Troparcel — ${this.options.syncFolder || this.options.syncDir || 'not set up'}, ` +
      `mode: ${this.options.syncMode}, user: ${this.options.userId || '(anonymous)'}`)

    if (this.options.autoSync && this.options.connectionGiven) this._waitForProjectAndStart()
    // Serve the dashboard from the start, on the address it had before: a
    // page left open survives Tropy re-creating the plugin (settings saved).
    this._dashboard().start().catch(err => this._unloading || this.context.logger.warn(`Troparcel: dashboard unavailable: ${err.message}`))
    if (!this.options.connectionGiven || !this.options.userId) this._welcome()
  }

  /** Tropy's plugin settings file, next to the installed plugin. */
  configFile() {
    return this.options._configFile || path.join(__dirname, '..', 'config.json')
  }

  /** The dashboard, created on first use; same address across plugin reloads. */
  _dashboard() {
    if (!this.dashboard) {
      let file = path.join(this.options.dataDir || path.join(os.homedir(), '.troparcel'), 'dashboard.json')
      let saved = {}
      try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* first time */ }
      this.dashboard = new Dashboard({
        status: () => control.status(this),
        act: (name, input) => control.perform(this, name, input),
        logger: this.context.logger,
        secret: saved.secret,
        port: saved.port,
        onStart: ({ port, secret }) => {
          try {
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, JSON.stringify({ ...saved, port, secret }), { mode: 0o600 })
          } catch { /* the address will change next time */ }
        }
      })
    }
    return this.dashboard
  }

  /**
   * Not set up yet: open the dashboard once, so a newcomer sees what to do
   * without looking for it. Once per computer, not on every start.
   */
  _welcome() {
    let file = path.join(this.options.dataDir || path.join(os.homedir(), '.troparcel'), 'dashboard.json')
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* first time */ }
    if (saved.welcomed) return
    this._welcomeTimer = setTimeout(async () => {
      try {
        let url = await this._dashboard().open()
        this.context.logger.info(`Troparcel: set up at ${url}`)
        let now = {}
        try { now = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* new */ }
        fs.writeFileSync(file, JSON.stringify({ ...now, welcomed: true }), { mode: 0o600 })
      } catch (err) {
        this.context.logger.warn(`Troparcel: could not open its dashboard: ${err.message}`)
      }
    }, 2000)
  }

  /** The prefs window's logger is named "prefs". */
  _isPrefsWindow() {
    try {
      let logger = this.context.logger
      if (logger.chindings && logger.chindings.includes('"name":"prefs"')) return true
      if (typeof logger.bindings === 'function' && logger.bindings().name === 'prefs') return true
    } catch { /* ignore */ }
    return false
  }

  /**
   * Record a sync event in Tropy's log.
   *
   * Never `context.dialog.notify`: it opens a MODAL message box and looks
   * its text up under `dialog.notify.<key>` in Tropy's own strings, where
   * no plugin key exists — so every call showed an empty modal. The
   * setup page shows the owner what arrived.
   */
  notify(event, params) {
    try {
      this.context.logger.info({ event, ...(params || {}) }, `Troparcel: ${event}`)
    } catch { /* ignore */ }
  }

  _store() {
    try {
      return (this.context.window && this.context.window.store) || null
    } catch {
      return null
    }
  }

  /** The options Tropy stored for this plugin, the invite read, defaults filled in. */
  mergeOptions(options = {}) {
    let syncMode = String(options.syncMode || 'auto').trim().toLowerCase()
    if (!VALID_SYNC_MODES.has(syncMode)) syncMode = 'auto'

    let conn = parseConnectionString(options.connection) || {}

    return {
      // What the person entered; empty means Troparcel is not set up.
      connectionGiven: options.connection || '',
      // troparcel://folder/<name>: that folder in this computer's sync client
      syncFolder: conn.syncFolder || null,
      syncDir: conn.syncDir || (conn.syncFolder ? findRoomFolder(conn.syncFolder) : null),
      sharePhotos: flag(options.sharePhotos, conn.sharePhotos === true),
      roomKey: conn.roomKey ?? null,
      iiifFolder: options.iiifFolder || null,
      iiifBaseUrl: options.iiifBaseUrl || null,
      userId: options.userId || '',
      // Where records, backups and received photos go (tests, embedders).
      dataDir: options.dataDir || null,
      _configFile: options._configFile || null,

      autoSync: flag(options.autoSync, true),
      syncMode,
      syncMetadata: flag(options.syncMetadata, true),
      syncTags: flag(options.syncTags, true),
      syncNotes: flag(options.syncNotes, true),
      syncSelections: flag(options.syncSelections, true),
      syncTranscriptions: flag(options.syncTranscriptions, true),
      syncPhotoAdjustments: flag(options.syncPhotoAdjustments, false),
      syncLists: flag(options.syncLists, false),
      syncDeletions: flag(options.syncDeletions, false),

      localDebounce: num(options.localDebounce, 2000),
      filePollInterval: num(options.filePollInterval, 5000),

      debug: flag(options.debug, false)
    }
  }

  /**
   * The store exists once the window has loaded; the project once
   * PROJECT.OPENED has run. Someone may look at Tropy's list of projects for
   * an hour before they open one, and Tropy does not make its plugins again then.
   */
  async _waitForProjectAndStart() {
    let store
    while (!(store = this._store())) {
      await new Promise(r => setTimeout(r, 500))
      if (this._unloading) return
    }
    await new Promise(resolve => {
      let look = () => {
        let { project } = store.getState()
        if (project && project.id != null) resolve() // a path alone: still opening
      }
      this._stopWaiting = store.subscribe(look)
      look()
    })
    this._stopWaiting()
    await this.startBackgroundSync()
  }

  /** FolderRoom keeps trying by itself; what throws here will not mend. */
  async startBackgroundSync() {
    if (this.engine || this._unloading) return
    try {
      this.engine = this._newEngine()
      await this.engine.start()
      if (this._unloading) return // Tropy closed during the first round
      this.notify('sync.started', { room: this.engine.name, mode: this.options.syncMode })
    } catch (err) {
      if (this.engine) await this.engine.stop()
      this.engine = null
      this.context.logger.warn(`Troparcel: not syncing — ${err.message}`)
      this.journal.problem(`Not syncing: ${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}`)
    }
  }

  _newEngine() {
    let { connectionGiven, syncFolder, syncDir, roomKey } = this.options
    if (roomKey !== null) new RoomKey(roomKey) // an invite cut short is no private room
    if (!syncFolder && !syncDir) throw new Error(`“${connectionGiven}” is not an invite to a shared folder. It starts with troparcel://folder/ or troparcel://file/.`)
    return new FolderRoom(this.options, this.context.logger, this._store())
  }

  /** An engine for one hook call when background sync is not running. */
  async _withEngine(fn) {
    if (this.engine) return fn(this.engine)
    let engine = this._newEngine()
    await engine.start({ skipInitialSync: true })
    try {
      return await fn(engine)
    } finally {
      await engine.stop()
    }
  }

  /** File > Export > Troparcel: share now, and open the setup page. */
  async export(data) {
    if (this._isPrefsWindow()) return
    if (this.options.iiifFolder) return this._publishIIIF(data)
    this._dashboard().open().catch(err => this.context.logger.warn(`Troparcel: could not open its dashboard: ${err.message}`))
    if (!this.options.connectionGiven) return
    if (this.options.syncMode === 'pull') {
      this.context.logger.warn('Troparcel Export: mode is "pull" — nothing is shared')
      return
    }
    try {
      await this._withEngine(engine => engine.share())
      this.notify('sync.complete', { op: 'export' })
    } catch (err) {
      this.context.logger.error(`Troparcel Export: failed — ${err.message}`)
      this.notify('sync.error', { op: 'export', message: err.message })
    }
  }

  /**
   * File > Export with an entry whose "Publish as IIIF to" is set: the
   * selected items, as Tropy exports them, become IIIF manifests with web
   * annotations (src/iiif.js). Nothing is shared with the room.
   */
  async _publishIIIF(data) {
    let log = this.context.logger
    if (!this.options.iiifBaseUrl) {
      log.warn('Troparcel IIIF: set "IIIF web address" to where the folder will be published')
      return
    }
    try {
      let out = await writeIIIF(data, this.options.iiifFolder, { baseUrl: this.options.iiifBaseUrl })
      log.info(`Troparcel IIIF: wrote ${out.manifests.length} manifest(s) and ${out.images.length} image(s) to ${this.options.iiifFolder}`)
    } catch (err) {
      log.error(`Troparcel IIIF: failed — ${err.message}`)
    }
  }

  /** File > Import > Troparcel: apply everything waiting in the room. */
  async import() {
    if (this._isPrefsWindow()) return
    if (this.options.syncMode === 'push') {
      this.context.logger.warn('Troparcel Import: mode is "push" — nothing is received')
      return
    }
    try {
      let arrived = await this._withEngine(engine => engine.receive())
      this.notify('sync.complete', { op: 'import', count: arrived.length })
    } catch (err) {
      this.context.logger.error(`Troparcel Import: failed — ${err.message}`)
      this.notify('sync.error', { op: 'import', message: err.message })
    }
  }

  getStatus() {
    let options = { ...this.options }
    if (options.roomKey) options.roomKey = options.connectionGiven = '***'
    delete options.journal
    return {
      version: require('../package.json').version,
      options,
      engine: this.engine ? this.engine.getStatus() : null
    }
  }

  /**
   * Tropy calls this before re-creating plugins with changed settings, so
   * it must always finish: an engine left running keeps the old room open.
   */
  async unload() {
    this._unloading = true
    clearTimeout(this._welcomeTimer)
    if (this._stopWaiting) this._stopWaiting()
    if (this.dashboard) this.dashboard.stop()
    let engine = this.engine
    this.engine = null
    if (engine) {
      try {
        await engine.stop({ isClosing: !!this.context.window && !!this.context.window.isUnloading })
      } catch (err) {
        this.context.logger.warn(`Troparcel: stopping the old connection failed: ${err.message}`)
      }
    }
  }
}

module.exports = TroparcelPlugin
