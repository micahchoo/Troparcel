'use strict'

const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { StoreAdapter } = require('../store-adapter')
const { Journal } = require('../journal')
const { findRoomFolder } = require('../sync-folders')
const { Sync } = require('./sync')
const { Signer, RoomKey, checkName } = require('./keys')
const { kindOf, placeOf, nameOf } = require('./plan')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const SETTING = {
  field: 'syncMetadata', tag: 'syncTags', list: 'syncLists', note: 'syncNotes',
  selection: 'syncSelections', transcription: 'syncTranscriptions'
}
const SLICES = ['project', 'items', 'photos', 'selections', 'notes', 'transcriptions', 'metadata', 'tags', 'lists', 'qr', 'ontology']

/**
 * A room in a shared folder: runs rounds (sync.js) while Tropy is open, and
 * tells the setup page how it goes.
 *
 *   let room = new FolderRoom(options, logger, store)
 *   await room.start()
 *   await room.share()     // send now, whatever the mode
 *   await room.receive()   // receive now, whatever the mode
 *   await room.stop()
 */
class FolderRoom {
  constructor(options, logger, store) {
    if (!store) throw new Error('FolderRoom needs the project window’s Redux store')
    Object.assign(this, { options, logger, store })
    this.journal = options.journal || new Journal()
    this.adapter = new StoreAdapter(store, logger)
    this.dataDir = options.dataDir || path.join(os.homedir(), '.troparcel')
    this.user = String(options.userId || os.userInfo().username).normalize('NFC').trim()
    this.state = 'idle'
    this.lastSync = null
    this.queue = Promise.resolve()
    this.more = false // the last round left photos that can travel now
    this.arrived = []
  }

  get name() { return this.options.syncFolder || path.basename(this.options.syncDir || '') }
  get photos() { return this.sync && this.sync.photos }
  get ready() { return this.state !== 'idle' }

  async start({ skipInitialSync = false } = {}) {
    let probe = this.adapter.probe()
    if (!probe.ok) {
      throw new Error(`this Tropy does not look like one Troparcel supports — ${probe.problems.join('; ')}. Nothing was synced.`)
    }
    this.state = 'connecting'
    await this.adapter.whenLoaded()
    if (this.options.sharePhotos) await this.adapter.whenTemplates()
    if (skipInitialSync || this.stopping) return
    await this.background()
    if (!this.options.autoSync || this.stopping) return
    this.unsubscribe = this.adapter.subscribe(() => {
      if (this.isOpen()) this.lastOpen = this.store.getState()
      clearTimeout(this.debounce)
      this.debounce = setTimeout(() => this.background(), this.options.localDebounce)
    })
    this.poll = setInterval(() => this.background(), this.options.filePollInterval)
  }

  /** Finishes the round in progress, and sends what waited for its turn. */
  async stop() {
    if (this.photos) this.photos.stop()
    if (this.sync && this.sync.folder.waiting) await this.share().catch(() => {})
    this.stopping = true
    clearTimeout(this.next)
    clearTimeout(this.debounce)
    clearInterval(this.poll)
    if (this.unsubscribe) this.unsubscribe()
    await this.queue
    if (this.sync && this.isOpen()) this.lastOpen = this.store.getState()
    if (this.sync && this.lastOpen && this.lastOpen.project.id === this.project) this.sync.close(this.lastOpen)
    this.state = 'idle'
  }

  /** While Tropy opens or closes a project, what is missing is not deleted. */
  isOpen() {
    let { project } = this.store.getState()
    return !!project && !!project.path && !project.isClosing && !project.closed && this.adapter.isLoaded()
  }

  /** A round as the mode says. Never throws: the next one tries again. */
  async background() {
    let { syncMode, autoSync } = this.options
    let what = { send: syncMode !== 'pull', receive: syncMode === 'auto' }
    await this.run(() => this.round(what, true)).catch(() => {})
    if (!autoSync || this.stopping || !this.more) return
    clearTimeout(this.next)
    this.next = setTimeout(() => this.background(), 0)
  }

  share() { return this.now({ send: true, receive: false, urgent: true }) }
  receive() { return this.now({ send: false, receive: true }) }

  /** Rounds someone asked for, until the photos have travelled too. Say so if they could not run. */
  async now(what) {
    let done = await this.run(async () => {
      let done = await this.round(what)
      while (this.more) done.push(...await this.round(what))
      return done
    })
    if (!this.sync || this.notNow) throw new Error('This project is still opening, or closing. Try again in a moment.')
    if (this.sync.hold) throw new Error('Your sync app is still copying the others’ files. Nothing was shared or received yet. Troparcel does it by itself when they are here.')
    return done
  }

  run(work) {
    let round = this.queue.then(() => this.stopping ? [] : work())
    this.queue = round.catch(() => {})
    return round
  }

  async round(what, ifChanged = false) {
    this.more = false
    try {
      this.notNow = !this.isOpen()
      if (this.notNow) return []
      let { project } = this.store.getState()
      if (!this.sync || this.project !== project.id) this.open(project)

      let stamp = this.sync.folder.stamp()
      let now = this.store.getState()
      let photosComing = what.receive && this.photos && (this.photos.toFetch || await this.photos.arrived()) // the stamp does not cover photos
      let waiting = this.sync.hold || this.sync.folder.due || (what.receive && this.sync.due)
      if (ifChanged && !photosComing && !waiting && stamp === this.stamp && SLICES.every(s => now[s] === this.seen[s])) {
        if (what.send && this.photos) await this.photos.copy()
        this.more = this.hasMore(what)
        this.lastSync = new Date()
        return []
      }
      let done = await this.sync.round(what)
      // Changes made in Tropy during the round are not in `now`: seen next time.
      this.stamp = stamp
      this.seen = now
      this.more = this.hasMore(what)
      this.arrived.push(...done)
      if (!this.photos || !this.photos.toFetch) this.say(this.arrived.splice(0)) // one line, however many turns it took
      if (this.sync.elsewhere && !this.saidElsewhere) {
        this.saidElsewhere = true
        this.journal.problem(`Your file in the shared folder was newer than what this computer knew: you also use this project on another computer, or it was put back from a backup. The two were joined. What you deleted on one of them may be back.`)
      }
      if (this.sync.restored && !this.saidRestored) {
        this.saidRestored = true
        this.journal.problem('This Tropy project is older than what you shared: it was probably put back from a backup. The group’s newer work was brought back into it. Older values are in ~/.troparcel/backups.')
      }
      if (this.state !== 'connected') this.logger.info(`Troparcel: in step with ${this.sync.folder.dir}`)
      this.state = 'connected'
      this.lastSync = new Date()
      return done
    } catch (err) {
      if (this.state !== 'offline') this.logger.warn(`Troparcel: ${err.message}`)
      this.state = 'offline'
      this.journal.problem(err.message)
      throw err
    }
  }

  hasMore({ send, receive }) {
    return !!this.photos && !this.sync.hold && ((send && this.photos.toSend) || (receive && this.photos.toFetch))
  }

  open(project) {
    let { syncFolder, sharePhotos, syncDeletions, roomKey } = this.options
    let dir = syncFolder ? findRoomFolder(syncFolder) : this.options.syncDir
    if (!dir) throw new Error(`There is no folder named “${syncFolder}” in a sync folder on this computer.`)
    checkName(this.user)
    // One person may share several projects in one room: a file for each.
    let me = `${this.user}~${String(project.id).slice(0, 8)}`
    let place = crypto.createHash('sha256').update([dir, me, project.id].join('\n')).digest('hex').slice(0, 16)
    this.sync = new Sync({
      adapter: this.adapter,
      logger: this.logger,
      dir,
      me,
      signer: Signer.load(path.join(this.dataDir, 'keys'), me),
      roomKey: roomKey ? new RoomKey(roomKey) : null,
      stateFile: path.join(this.dataDir, 'rooms', `${place}.json`),
      shares: key => this.shares(key),
      shareDeletions: syncDeletions,
      copiesFile: path.join(this.dataDir, 'backups', `${path.basename(dir)}-${place}.jsonl`),
      photosDir: sharePhotos ? path.join(this.dataDir, 'photos', path.basename(dir)) : null
    })
    this.project = project.id
    this.stamp = null
  }

  shares(key) {
    let kind = kindOf(key)
    if (kind === 'item') return true
    if (kind === 'field' && !placeOf(key).startsWith('i:') && !this.options.syncPhotoAdjustments) return false
    return this.options[SETTING[kind]]
  }

  /** Tell the setup page what arrived: "ben added 2 notes and changed a field". */
  say(done) {
    let people = new Map()
    for (let op of done) {
      if (op.by === this.sync.me) continue
      let kind = kindOf(op.key)
      let verb = op.do === 'delete' || (op.do === 'set' && !op.v) ? 'removed'
        : op.do === 'replace' ? 'edited' : kind === 'field' ? 'changed' : 'added'
      let did = people.get(op.by) || new Map()
      people.set(op.by, did)
      did.set(`${verb} ${kind}`, (did.get(`${verb} ${kind}`) || 0) + 1)
    }
    for (let [by, did] of people) {
      let parts = [...did].map(([what, n]) => {
        let [verb, kind] = what.split(' ')
        return `${verb} ${n === 1 ? (kind === 'item' ? 'an' : 'a') : n} ${kind}${n === 1 ? '' : 's'}`
      })
      let last = parts.pop()
      this.journal.event(`${nameOf(by)} ${parts.length ? `${parts.join(', ')} and ` : ''}${last}`, { kind: 'received' })
    }
  }

  /** `identity` and `field` as dashboardStatus() gave them. */
  async resolveConflict(identity, field, choice) {
    let turn = this.queue.then(async () => {
      let d = this.sync && this.sync.differences.find(d => d.key === `field ${identity} ${field}`)
      if (!d) throw new Error('That is already settled.')
      await this.sync.settle(d, choice)
    })
    this.queue = turn.catch(() => {})
    await turn
    await this.run(() => this.round({ send: this.options.syncMode !== 'pull', receive: false, urgent: true }))
  }

  titleOf(place) {
    let id = this.sync.local.ids.get(place)
    let title = id != null && (this.store.getState().metadata[id] || {})[TITLE]
    return (title && title.text) || 'An untitled item'
  }

  conflicts() {
    return this.sync.differences.map(({ key, mine, theirs, by }) => {
      let place = placeOf(key)
      return {
        identity: place,
        field: key.slice('field '.length + place.length + 1),
        title: this.titleOf(place),
        localValue: mine,
        remoteValue: theirs,
        remoteAuthor: nameOf(by)
      }
    })
  }

  /** The setup page asks every 2 s; only a round changes the answer. */
  unmatched() {
    let { waiting } = this.sync // each round makes a new one
    if (!this.counted || this.counted.waiting !== waiting) this.counted = { waiting, answer: this.countUnmatched() }
    return this.counted.answer
  }

  /** Items others wrote about whose photos are not in this project. */
  countUnmatched() {
    let places = [...this.sync.waiting].filter(p => p.startsWith('i:'))
    if (this.sync.photos) places = []
    let examples = places.slice(0, 5).map(place => {
      let title = null
      let from = null
      for (let f of this.sync.files) {
        for (let key of Object.keys(f.entries)) if (placeOf(key) === place) from = nameOf(f.name)
        let e = f.entries[`field ${place} ${TITLE}`]
        if (e && e.v) title = e.v.text
      }
      return { title, from }
    })
    return { count: places.length, examples }
  }

  /** The others, and when each last shared: [{ name, at }], latest first. */
  members() {
    let last = new Map()
    for (let { name, wrote } of this.sync.files) {
      let who = nameOf(name)
      let at = Math.min(Date.parse(wrote) || 0, Date.now()) // their clock may run ahead
      if (who !== this.user && at >= (last.get(who) || 0)) last.set(who, at)
    }
    return [...last].map(([name, at]) => ({ name, at })).sort((a, b) => b.at - a.at)
  }

  getStatus() {
    return {
      state: this.state,
      lastSync: this.lastSync,
      room: this.name,
      address: this.sync ? this.sync.folder.dir : this.options.syncDir,
      syncMode: this.options.syncMode,
      localItems: this.sync && this.sync.local ? new Set(this.sync.local.items.values()).size : 0
    }
  }

  dashboardStatus() {
    let open = this.sync && this.sync.local
    let files = this.sync ? this.sync.folder.problems().map(text => ({ at: Date.now(), count: 1, text })) : []
    return {
      ...this.getStatus(),
      user: this.user,
      members: open ? this.members() : [],
      recent: this.journal.recent(),
      problems: [...files, ...this.journal.problems()],
      conflicts: open ? this.conflicts() : [],
      unmatched: open ? this.unmatched() : { count: 0, examples: [] },
      photosWaiting: open && this.sync.photos ? this.sync.photos.waiting : 0,
      projectRoom: !!this.options.sharePhotos
    }
  }
}

module.exports = { FolderRoom }
