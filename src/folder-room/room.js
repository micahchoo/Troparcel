'use strict'

const os = require('os')
const path = require('path')
const timers = require('timers') // Node's: Chromium runs a hidden window's own as rarely as once a minute
const { StoreAdapter, LEFT, TITLE } = require('../store-adapter')
const { Journal } = require('../journal')
const { findRoomFolder } = require('../sync-folders')
const { Sync } = require('./sync')
const { isDue } = require('./due')
const { Signer, RoomKey, checkName, hash16 } = require('./keys')
const { kindOf, placeOf, nameOf } = require('./plan')

const SLICES = ['project', 'ontology', ...StoreAdapter.SHARED_SLICES]
const PATIENCE = 2000 // ms: how long closing waits for a folder that does not answer
const LAST_WAIT = 10 * 1000 // ms: how long closing waits for a round that such a folder holds up
const SILENCE = 30 * 1000 // ms: a folder that has not answered for so long is a problem to show
const SETTLE = 200 // ms: a sync app may write a file in pieces
const QUIET = 4000 // ms without a click or a key: less than from one poll to the next
const SPARE = 20 // checking what earlier rounds did takes at most one part in so many of the time
const LONGEST_REST = 10 * 60 * 1000 // ms: between two such checks
const LONGEST_WAIT = 30 * 1000 // ms: someone who types without a pause is shared this often
const SOON = 250 // ms: the shortest wait after one act, such as a tag, before it is sent
const SHARE = 10 // and at least so many times as long as the last round, which stops Tropy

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
    this.user = String(options.userId || os.userInfo().username).normalize('NFC').trim()
    this.state = 'idle'
    this.lastSync = null
    this.queue = Promise.resolve()
    this.asked = 0 // looks and rounds, ever
    this.checkAt = 0 // from when check() may work again
    this.checking = false
    this.arrived = [] // while photos are still coming: what to say at the end
  }

  get name() { return this.options.syncFolder || path.basename(this.options.syncDir || '') }
  get photos() { return this.sync && this.sync.photos }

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
    let unsubscribes = [
      this.adapter.subscribe(change => this.sendLater(change)),
      this.adapter.onOpened(() => this.sendNow()) // that it was loaded is no edit to wait for the end of
    ]
    this.unsubscribe = () => unsubscribes.forEach(f => f())
    this.poll = timers.setInterval(() => {
      if (this.checking) return // it would never end in a project where it takes longer than this
      this.mayHurry = true
      this.background({ polled: true })
    }, this.options.filePollInterval)
  }

  /**
   * Something changed in Tropy: send it after a pause in the changes, because
   * what is typed comes key by key. One act after a pause goes out soon,
   * unless `more` of it is to come. Acts that follow within `localDebounce`
   * wait for a pause, too: a round for each would hold up someone who tags
   * item after item.
   */
  sendLater({ more }) {
    let { localDebounce } = this.options
    let isFirst = !this.busy
    timers.clearTimeout(this.busy)
    this.busy = timers.setTimeout(() => { this.busy = null }, localDebounce)
    let pause = () => this.sendNow()
    this.limit = this.limit || timers.setTimeout(pause, LONGEST_WAIT)
    if (this.soon && !more) return // goes out with the act before it
    let wait = this.sync ? Math.max(SOON, SHARE * this.sync.took) : localDebounce // no room is open just after a project closed
    // What changes during a round is mostly what Troparcel puts there itself.
    // A large file rests after a write: sent soon, one act would hold up the next ones.
    this.soon = isFirst && !more && !this.running && wait < localDebounce && this.sync.folder.rest <= 2 * localDebounce
    timers.clearTimeout(this.debounce)
    this.debounce = timers.setTimeout(pause, this.soon ? wait : localDebounce)
  }

  sendNow() {
    this.forgetTimers()
    this.background()
  }

  /** What had to wait for its turn (Folder.write) is sent when that comes, not at the next poll after it. */
  sendWaiting() {
    timers.clearTimeout(this.turn)
    let { wait } = this.sync.folder
    if (this.stopping || wait === null) return
    this.turn = timers.setTimeout(() => {
      if (!this.debounce) this.background({ polled: true }) // else the pause that is waited for sends it
    }, wait + 1) // a timer may be 1 ms early
  }

  /**
   * Sends what waited for its turn. Tropy does not close before this ends, and
   * a first join takes minutes: the round in progress stops after the command
   * that Tropy is running. As after a crash, the next start does the rest.
   *
   * `isClosing`: this process ends now, so a round that the folder holds up can
   * be left where it is. Else it could go on later, and write over the work of
   * the room that is started next.
   */
  async stop({ isClosing = false } = {}) {
    let late = isClosing && this.isLate()
    let wait = work => late ? Promise.race([work, late]) : work
    this.adapter.finish()
    if (this.photos) this.photos.stop()
    if (this.sync && this.sync.folder.waiting && await this.answers()) await wait(this.run({ send: true, receive: false, urgent: true }).catch(() => {}))
    this.stopping = true
    timers.clearTimeout(this.next)
    timers.clearTimeout(this.turn)
    timers.clearTimeout(this.busy)
    this.forgetTimers()
    timers.clearInterval(this.poll)
    timers.clearTimeout(this.silence)
    if (this.sync) this.sync.folder.unwatch()
    timers.clearTimeout(this.hurry)
    if (this.unsubscribe) this.unsubscribe()
    await wait(this.queue)
    if (this.sync) this.sync.close()
    this.adapter.leave()
    this.state = 'idle'
  }

  commandInHand() { return this.adapter.commandInHand() }

  /** Ends when only the folder can still hold up a round, and has for long enough. */
  async isLate() {
    do await new Promise(resolve => timers.setTimeout(resolve, LAST_WAIT).unref())
    while (this.adapter.commands)
  }

  /** Is no look at the folder stuck? A write would then stop Tropy, too. */
  async answers() {
    if (!this.looking) return true
    let timer
    let late = new Promise(resolve => { timer = timers.setTimeout(resolve, PATIENCE, false) })
    let answer = await Promise.race([this.looking.then(() => true), late])
    timers.clearTimeout(timer)
    return answer
  }

  forgetTimers() {
    timers.clearTimeout(this.debounce)
    timers.clearTimeout(this.limit)
    this.debounce = this.limit = null
    this.soon = false
  }

  /** While Tropy opens or closes a project, what is missing is not deleted. */
  isOpen() {
    let { project } = this.store.getState()
    return !!project && !!project.path && !project.isClosing && !project.closed && this.adapter.isLoaded()
  }

  /**
   * A round as the mode says, if there is something to do. Never throws: the
   * next one tries again. It looks at the folder first, outside the queue: a
   * folder that does not answer holds up neither Tropy nor stop(), and there
   * is never a second look beside it.
   */
  background({ polled = false } = {}) {
    if (!this.looking) {
      this.asked++
      this.looking = this.queue.then(() => this.look()).catch(err => err).then(async news => {
        this.looking = null
        let { syncMode, autoSync } = this.options
        let what = { send: syncMode !== 'pull', receive: syncMode === 'auto' }
        await this.run(what, { news, polled: this.polled })
        if (!this.hasMore(what)) this.check()
        if (!autoSync || !this.hasMore(what)) return
        timers.clearTimeout(this.next)
        this.next = timers.setTimeout(() => this.background({ polled: true }), 0)
      }).catch(() => {})
      this.polled = true
    }
    if (!polled) this.polled = false // an edit is among what this look is for
    return this.looking
  }

  /** Is there something new in the folder? */
  async look() {
    if (this.stopping || !this.sync) return true
    let { folder, photos } = this.sync
    let { syncMode, autoSync } = this.options
    let changed = await this.hear(folder.changed())
    let isOurs = !this.stopping && !!this.sync && this.sync.folder === folder // still, after that wait
    if (autoSync && syncMode === 'auto' && isOurs) folder.watch(() => this.lookSoon())
    return changed || (syncMode === 'auto' && !!photos && (photos.toFetch || await photos.arrived()))
  }

  /** The answer to `work`, which asks the shared folder. If it takes very long, the page tells. */
  hear(work) {
    let { dir } = this.sync.folder
    let silence = this.silence = timers.setTimeout(() => {
      this.state = 'offline'
      this.seen = null // in step again only after a whole round
      this.journal.problem(`The shared folder “${dir}” does not answer. Tropy keeps what you do, and it is shared when the folder answers.`)
    }, SILENCE)
    return work.finally(() => timers.clearTimeout(silence))
  }

  /**
   * The folder says that a file changed: do not wait for the poll. But only
   * once between two polls, or a sync app that touches a file all the time
   * would keep Tropy busy.
   */
  lookSoon() {
    timers.clearTimeout(this.hurry)
    if (!this.mayHurry) return
    this.hurry = timers.setTimeout(() => {
      this.mayHurry = false
      this.background({ polled: true })
    }, SETTLE)
  }

  share() { return this.now({ send: true, receive: false, urgent: true, whole: true }) }
  receive() { return this.now({ send: false, receive: true, urgent: true, whole: true }) }

  /** Rounds someone asked for, until all has travelled. Say so if they could not run. */
  async now(what) {
    let done = await this.run(what)
    while (this.hasMore(what)) done.push(...await this.run({ ...what, whole: false }))
    if (!this.sync || this.notNow) throw new Error(LEFT)
    if (this.sync.hold) throw new Error('Your sync app is still copying the others’ files. Nothing was shared or received yet. Troparcel does it by itself when they are here.')
    return done
  }

  run(what, when = {}) {
    this.asked++ // a check gives way
    let round = this.queue.then(() => this.stopping ? [] : this.round(what, when))
    this.queue = round.catch(() => {})
    return round
  }

  async round(what, { news = null, polled = false }) {
    try {
      this.notNow = !this.isOpen()
      if (this.notNow) return []
      let { project } = this.store.getState()
      if (!this.sync || this.adapter.left) this.open(project)

      if (news instanceof Error) throw news
      let ifChanged = news !== null // nobody asked for this round

      let now = this.store.getState()
      let typing = polled && !!this.debounce // what is typed waits for a pause; the poll does not cut in
      let edited = !this.seen || (!typing && isEdited(this.seen, now))
      let changed = edited || this.sync.hold || this.sync.folder.due || news
      let retry = this.again || (what.receive && (this.sync.toMake || this.sync.due || (!!this.photos && this.photos.due))) || this.sync.unfinished
      if (ifChanged && !changed && !retry) {
        if (what.send && this.photos) await this.photos.copy()
        if (typing) return []
        // Tropy saved a note: write down when, as at closing, or a backup from
        // before it would not look older if Tropy crashes.
        if (now.notes !== this.seen.notes) this.sync.close()
        this.seen = now
        this.lastSync = new Date()
        return []
      }
      await this.hear(this.sync.folder.ready(ifChanged))
      let began = Date.now()
      this.running = true
      let done = await this.sync.round(what).finally(() => { this.running = false })
      this.sync.took = Date.now() - began
      this.sendWaiting()
      // Changes made in Tropy during the round are not in `now`: seen next time.
      // A round someone asked for does half the work: the next one does the rest.
      this.seen = ifChanged ? now : null
      this.again = changed && this.sync.trouble // once: then it waits for a change
      this.arrived.push(...done)
      if (!this.hasMore({ receive: true })) this.say(this.arrived.splice(0)) // one line, however many turns it took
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
      this.seen = null
      if (err.left) { // cut short, not failed: the record says how far it came
        if (this.sync) {
          this.say(this.arrived.splice(0))
          this.sync.folder.unwatch()
        }
        this.sync = null
        return []
      }
      if (this.state !== 'offline') this.logger.warn(`Troparcel: ${err.message}`)
      this.state = 'offline'
      this.journal.problem(err.message)
      throw err
    }
  }

  /**
   * If nothing at all has happened in Tropy for some seconds, check what the
   * rounds that planned only a part did (sync.js). It has a turn of its own, and
   * gives way to all else: a click, a key, a look at the folder, a round. A
   * later look then begins it again.
   */
  check() {
    let turn = this.queue.then(async () => {
      let now = this.store.getState()
      if (this.still !== now) Object.assign(this, { still: now, stillSince: Date.now() })
      let isQuiet = Date.now() - this.stillSince >= QUIET && !this.debounce
      if (!isQuiet || this.stopping || !this.isOpen() || !this.sync || !this.sync.parts || !isDue(this.checkAt, Date.now(), LONGEST_REST)) return
      let { asked, sync } = this, from = performance.now()
      this.checking = true
      let ended = await sync.check(() => !this.stopping && this.asked === asked && this.store.getState() === now)
      this.checking = false
      this.checkAt = Date.now() + Math.min(SPARE * (performance.now() - from), LONGEST_REST)
      if (!ended || !sync.distrust || this.stopping) return
      this.again = true
      this.background()
    })
    this.queue = turn.catch(() => { this.checking = false })
  }

  /** Did the last round leave something that can travel at once? */
  hasMore({ send, receive }) {
    if (!this.sync || this.stopping || this.notNow || this.sync.hold || this.state === 'offline') return false
    let { toMake, photos } = this.sync
    return (receive && toMake) || (!!photos && ((send && photos.toSend) || (receive && photos.toFetch)))
  }

  open(project) {
    let { syncFolder, sharePhotos, syncDeletions, roomKey, dataDir } = this.options
    let dir = syncFolder ? findRoomFolder(syncFolder) : this.options.syncDir
    if (!dir) throw new Error(`There is no folder named “${syncFolder}” in a sync folder on this computer.`)
    checkName(this.user)
    // One person may share several projects in one room: a file for each.
    let me = `${this.user}~${String(project.id).slice(0, 8)}`
    let place = hash16([dir, me, project.id].join('\n'))
    if (this.sync) { // another project's, or an earlier opening of this one
      this.say(this.arrived.splice(0))
      this.sync.close()
      this.sync.folder.unwatch()
    }
    this.sync = null
    this.sync = new Sync({
      adapter: this.adapter,
      logger: this.logger,
      hear: work => this.hear(work),
      dir,
      me,
      signer: Signer.load(path.join(dataDir, 'keys'), me),
      roomKey: roomKey ? new RoomKey(roomKey) : null,
      stateFile: path.join(dataDir, 'rooms', `${place}.json`),
      shares: key => this.shares(key),
      shareDeletions: syncDeletions,
      copiesFile: path.join(dataDir, 'backups', `${path.basename(dir)}-${place}.jsonl`),
      photosDir: sharePhotos ? path.join(dataDir, 'photos', path.basename(dir)) : null
    })
    this.seen = null
  }

  /** Do the settings let this entry travel? */
  shares(key) {
    let kind = kindOf(key)
    if (kind === 'list') return this.options.syncLists
    return kind !== 'field' || placeOf(key).startsWith('i:') || this.options.syncPhotoAdjustments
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
      this.journal.event(`${nameOf(by)} ${parts.length ? `${parts.join(', ')} and ` : ''}${last}`)
    }
  }

  /** `key` as dashboardStatus() gave it. */
  async resolveConflict(key, choice) {
    this.asked++
    let turn = this.queue.then(async () => {
      let d = this.sync && this.sync.differences.find(d => d.key === key)
      if (!d) throw new Error('That is already settled.')
      this.seen = null // the choice is mine to publish, and “mine” changes nothing in Tropy: no round may be skipped before it is out
      await this.sync.settle(d, choice)
    })
    this.queue = turn.catch(() => {})
    await turn
    await this.run({ send: this.options.syncMode !== 'pull', receive: false, urgent: true })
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
        key,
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

  /** Items here whose photos a colleague groups otherwise. */
  regrouped() {
    let { apart } = this.sync // each round makes a new one
    if (!this.listed || this.listed.apart !== apart) this.listed = { apart, answer: this.listRegrouped() }
    return this.listed.answer
  }

  listRegrouped() {
    let people = new Map()
    for (let { place, by } of this.sync.apart) people.set(place, (people.get(place) || new Set()).add(nameOf(by)))
    let examples = [...people].slice(0, 5).map(([place, names]) => ({ title: this.titleOf(place), people: [...names].sort() }))
    return { count: people.size, examples }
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
      syncMode: this.options.syncMode
    }
  }

  dashboardStatus() {
    let open = this.sync && this.sync.local
    let files = this.sync ? this.sync.folder.problems().map(text => ({ at: Date.now(), count: 1, text })) : []
    return {
      ...this.getStatus(),
      members: open ? this.members() : [],
      recent: this.journal.recent(),
      problems: [...files, ...this.journal.problems()],
      conflicts: open ? this.conflicts() : [],
      unmatched: open ? this.unmatched() : { count: 0, examples: [] },
      regrouped: open ? this.regrouped() : { count: 0, examples: [] },
      toMake: open ? this.sync.toMake : 0,
      photosWaiting: open && this.sync.photos ? this.sync.photos.waiting : 0
    }
  }
}

/**
 * Did anything a round reads change? Not when Tropy saves a note some seconds
 * after the last key: that sets only `modified` and `changed`.
 */
function isEdited(before, now) {
  return SLICES.some(s => before[s] !== now[s] && !(s === 'notes' && sameNotes(before.notes, now.notes)))
}

function sameNotes(before, now) {
  let ids = Object.keys(now)
  return ids.length === Object.keys(before).length && ids.every(id => before[id] === now[id] || sameNote(before[id], now[id]))
}

function sameNote(before, now) {
  return !!before && [...new Set([...Object.keys(before), ...Object.keys(now)])].every(k => k === 'modified' || k === 'changed' || before[k] === now[k])
}

module.exports = { FolderRoom }
