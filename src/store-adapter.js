'use strict'

const { createHash } = require('crypto')
const {
  TAG, ITEM, METADATA, NOTE, NAV, SELECTION, TRANSCRIPTION, LIST, ONTOLOGY
} = require('./tropy-action-types')
const timers = require('timers') // Node's: see folder-room/room.js
const photoName = require('./photo-name')
const { footerUuid } = require('./note-footer')
const { escapeHtml } = require('./sanitize')
const { pauses } = require('./folder-room/slices')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
// How a round lets others write. See StoreAdapter#_letIn.
const HELD = 1000 // ms of writing, then a gap
const GAP = 150 // ms: longer than SQLite's longest sleep, 100
const QUICK = 20 // ms: after a command that is quicker, the lock is found free soon enough. Some of these ms are not the lock's
const LEFT = 'This project is still opening, or closing. Try again in a moment.'

/** For a command that brings or takes items: Tropy looks again what to list. 1.18 does it only when asked. */
const LISTED = { search: true }

/**
 * StoreAdapter — the one module that changes something in Tropy.
 *
 * Tropy gives a plugin its project window's Redux store and nothing else
 * that can change a project. None of that is a published interface, so
 * every action Troparcel dispatches lives here, and only here. (The state
 * is also read in folder-room/: tropy.js, photos.js, room.js.) The shapes
 * are Tropy's own action creators
 * (src/actions/*.js, src/slices/transcriptions.js), checked against 1.17.3
 * and main; `npm run e2e` checks them against a running Tropy.
 *
 * Three rules every write follows:
 *
 *   1. It is a COMMAND: `meta.cmd` set, `meta.done` unset. Tropy's command
 *      saga runs only then, and only the command writes the database. An
 *      action with `done: true` changes the window and is lost on restart.
 *   2. It carries NO `meta.history`. A collaborator's change is not the
 *      owner's to undo; with no history the command adds no undo entry.
 *   3. It resolves when its EFFECT is visible in the store, and rejects if
 *      the command finishes without it or the effect never comes.
 *
 * `probe()` checks the state shape before anything is written. If it
 * fails, the engine syncs nothing and says why, rather than dispatching
 * actions a different Tropy might misread.
 */
class StoreAdapter {
  static REQUIRED_SLICES = [
    'project', 'items', 'photos', 'selections', 'notes', 'metadata',
    'tags', 'lists', 'ontology', 'activities', 'nav', 'transcriptions'
  ]

  /** What a group can share of a project. */
  static SHARED_SLICES = ['items', 'photos', 'selections', 'notes', 'transcriptions', 'metadata', 'tags', 'lists']

  static TIMEOUT = 15000

  constructor(store, logger) {
    this.store = store
    this.logger = logger
    this.commands = 0 // that Tropy runs for us now
    this.held = 0 // ms that slow commands took since the last gap
    this._endGap = () => {} // Troparcel stops, or the project closes: do not wait
    this._landed = null // see landedState()
  }

  /**
   * Does this store look like the Tropy Troparcel was written for?
   * @returns {{ ok: boolean, problems: string[] }}
   */
  probe() {
    let problems = []
    let state
    try {
      state = this._getState()
    } catch (err) {
      return { ok: false, problems: [`cannot read the store: ${err.message}`] }
    }
    if (!state || typeof state !== 'object') {
      return { ok: false, problems: ['the store has no state'] }
    }
    for (let slice of StoreAdapter.REQUIRED_SLICES) {
      if (!(slice in state)) problems.push(`state.${slice} is missing`)
    }
    if (state.ontology && !state.ontology.template) {
      problems.push('state.ontology.template is missing')
    }
    return { ok: problems.length === 0, problems }
  }

  /**
   * Work on the project that is open now, and on no other, until the next
   * stay(). Once it closes, all that reads it or sends it a command throws, with
   * `left` set: Tropy numbers the photos of every project from 1, so an id from
   * one names something else in the next, and a command sent while a project
   * closes never ends. `left` stays, also if the same project is opened again.
   */
  stay() {
    if (this._unstay) this._unstay()
    let { id } = this.store.getState().project
    this.left = false
    let look = () => {
      let state = this.store.getState()
      let { project } = state
      if (!project || project.id !== id || project.isClosing || project.closed) this.leave()
      else this.lastOpen = state // the last one that shows this project whole
    }
    this._unstay = this.store.subscribe(look)
    look()
  }

  leave() {
    this.left = true
    this._endGap()
    if (this._unstay) this._unstay()
  }

  /** Troparcel stops: send Tropy nothing new. What it is doing is waited for. */
  finish() {
    this.finishing = true
    this._endGap()
  }

  /** If Tropy runs a command that it cannot cancel, for us or for the person: resolves when that has ended. Else null. */
  commandInHand() {
    let isBusy = () => isRunning(this.store.getState(), FAILS_IF_CANCELLED)
    if (!isBusy()) return null
    return new Promise(resolve => {
      let end = () => { clearTimeout(timer); unsub(); resolve() }
      let timer = setTimeout(end, StoreAdapter.TIMEOUT)
      let unsub = this.store.subscribe(() => { if (!isBusy()) end() })
    })
  }

  mustStay() {
    if (this.left) throw Object.assign(new Error(LEFT), { left: true })
  }

  _getState() {
    this.mustStay()
    return this.store.getState()
  }

  /** The state as our last command ended. A gap may have followed: what is new since then is not ours. */
  landedState() {
    this.mustStay()
    return this._landed || this.store.getState() // no command yet
  }

  // ------------------------------------------------------------------ Reads

  /**
   * Every item, nested. An item whose inputs are the same objects as last
   * time (Redux state is immutable) comes back as the same object, so a
   * cycle over a large project where little changed costs reference
   * comparisons, not a rebuild of every item.
   */
  getAllItemsFull() { return this._look(this._getState()).items }

  /** Those of these items that are here, as getAllItemsFull() gives them. */
  getItemsFull(ids) {
    this.getAllItemsFull()
    return ids.map(id => (this._itemCache.get(id) || {}).value).filter(Boolean)
  }

  /** Every item, made from the state and not from what was kept of it. May pause after each. */
  * freshItems() {
    let state = this._getState()
    let items = []
    let isPause = pauses()
    for (let key of Object.keys(state.items)) {
      if (isPause()) yield
      let item = this._buildItemFull(state, Number(key))
      if (item) items.push(item)
    }
    return items
  }

  /** Keep nothing of the items: the next look makes them all again. */
  forgetItems() { this._itemCache = this._looked = null }

  /** { items, latest } of a state: every item, nested, and when anything in the project last changed. */
  _look(state) {
    let last = this._looked
    if (last && StoreAdapter.SHARED_SLICES.every(s => last.state[s] === state[s])) return last
    let cache = this._itemCache || (this._itemCache = new Map())
    let items = []
    let latest = 0
    let seen = new Set()
    for (let key of Object.keys(state.items)) {
      let id = Number(key)
      seen.add(id)
      let deps = this._itemInputs(state, id)
      let hit = cache.get(id)
      if (!hit || !sameRefs(hit.deps, deps)) {
        hit = { deps, value: this._buildItemFull(state, id), latest: latestOf(listedIn(state, state.items[key])) }
        cache.set(id, hit)
      }
      if (hit.value) items.push(hit.value)
      if (hit.latest > latest) latest = hit.latest
    }
    for (let id of cache.keys()) if (!seen.has(id)) cache.delete(id)
    if (last && sameRefs(last.items, items)) items = last.items
    this._looked = { state, items: Object.freeze(items), latest } // given out again
    return this._looked
  }

  /** The state objects an item's nested form is built from. */
  _itemInputs(state, id) {
    let item = state.items[id]
    let deps = [item, state.metadata[id]]
    for (let tid of (item && item.tags) || []) deps.push(state.tags[tid]) // only its own: one new tag is no change to every item
    for (let lid of (item && item.lists) || []) deps.push(state.lists[lid]) // not nested, but tropy.js reads its name
    for (let pid of (item && item.photos) || []) {
      let photo = state.photos[pid]
      deps.push(photo, state.metadata[pid])
      if (!photo) continue
      for (let nid of photo.notes || []) deps.push(state.notes[nid])
      for (let tid of photo.transcriptions || []) deps.push(state.transcriptions[tid])
      for (let sid of photo.selections || []) {
        let sel = state.selections[sid]
        deps.push(sel, state.metadata[sid])
        if (!sel) continue
        for (let nid of sel.notes || []) deps.push(state.notes[nid])
        for (let tid of sel.transcriptions || []) deps.push(state.transcriptions[tid])
      }
    }
    return deps
  }

  /** One item with its photos, selections, notes and metadata nested. */
  _buildItemFull(state, itemId) {
    let item = state.items[itemId]
    if (!item) return null

    let enriched = {
      '@id': itemId,
      deleted: !!item.deleted, // in the trash
      template: item.template,
      lists: item.lists || []
    }

    enriched.tag = []
    for (let tid of (item.tags || [])) {
      let tag = state.tags[tid]
      if (tag) enriched.tag.push({ name: tag.name, color: tag.color || null })
    }

    enriched.photo = []
    for (let pid of (item.photos || [])) {
      let photo = state.photos[pid]
      // Tropy 1.17 leaves an item merged into another as it was, with its photos
      if (!photo || (photo.item != null && photo.item !== itemId)) continue

      let ep = {
        '@id': pid,
        checksum: photo.checksum,
        page: photo.page || 0,
        note: [],
        selection: [],
        transcription: [],
        metadata: copyMetadata(state.metadata[pid])
      }

      for (let nid of (photo.notes || [])) {
        let note = state.notes[nid]
        if (note) ep.note.push(this._noteEntry(nid, note))
      }

      for (let txid of (photo.transcriptions || [])) {
        let tx = state.transcriptions[txid]
        if (tx) ep.transcription.push(tx)
      }

      for (let sid of (photo.selections || [])) {
        let sel = state.selections[sid]
        if (!sel) continue

        let es = {
          '@id': sid,
          x: sel.x,
          y: sel.y,
          width: sel.width,
          height: sel.height,
          angle: sel.angle || 0,
          note: [],
          transcription: [],
          metadata: copyMetadata(state.metadata[sid])
        }
        for (let nid of (sel.notes || [])) {
          let note = state.notes[nid]
          if (note) es.note.push(this._noteEntry(nid, note))
        }
        for (let txid of (sel.transcriptions || [])) {
          let tx = state.transcriptions[txid]
          if (tx) es.transcription.push(tx)
        }
        ep.selection.push(es)
      }

      enriched.photo.push(ep)
    }

    return enriched
  }

  _noteEntry(id, note) {
    let html = this.htmlOf(note)
    return { '@id': id, html, source: footerUuid(html) } // source: someone else wrote it
  }

  getAllTags() {
    let { tags } = this._getState()
    return Object.values(tags || {}).map(t => ({
      id: t.id, name: t.name, color: t.color || null
    }))
  }

  /** The tag with this name, compared as Tropy does (case-insensitively). */
  findTag(name) {
    let lower = String(name).toLowerCase()
    return this.getAllTags().find(t => t.name && t.name.toLowerCase() === lower) || null
  }

  getAllLists() {
    let { lists } = this._getState()
    return Object.values(lists || {}).map(l => ({
      id: l.id, name: l.name, parent: l.parent ?? null
    }))
  }

  /** Raw `state.ontology.template`: URI → definition, as createTemplate() takes it. */
  readTemplates() {
    let state = this.store.getState()
    return (state.ontology && state.ontology.template) || {}
  }

  /** A note, while its photo or selection still lists it. */
  getNote(id, state = this._getState()) {
    return liveNote(state, id)
  }

  /** What a note says, from the document its editor shows. */
  htmlOf(note) {
    let doc = note.state && note.state.doc
    // Typed since the project was opened: the editor's own object, not yet JSON
    if (doc) return renderNode(doc.toJSON ? doc.toJSON() : doc)
    return note.text ? `<p>${escapeHtml(note.text)}</p>` : ''
  }

  /**
   * Resolves once Tropy has loaded the project into its state.
   *
   * On opening a project Tropy runs item.load, photo.load, note.load and
   * the rest, then searches, and puts the result in `state.qr` (sagas/
   * project.js, sagas/search.js). The search result's `items` is a frozen
   * array; the initial `qr.items` is a plain []. So "qr.items is frozen and
   * no load is running" means loaded, whenever we first look. Timing
   * cannot: in a small project the loads end ~50 ms after it opens, before
   * Troparcel has started, and in a 10,000-item one they start ~2 s after.
   * Tropy 1.18 (known by `qr.matches`) freezes the initial array too, but
   * sets `project.isReady` once it takes commands; it drops earlier ones.
   * While another project opens, 1.17 still has the result of the one before;
   * the project has no id then, and no items yet.
   * test/scenarios/tropy-drift.test.js checks Tropy still works this way.
   */
  isLoaded() {
    return isLoaded(this.store.getState())
  }

  /**
   * Call `callback` when Tropy has loaded another project than the one that is
   * open now, or this one again; each time. Returns an unsubscribe function.
   *
   * isLoaded() alone would say so too early in 1.17: for a moment, it has the
   * new project's id, nothing in it, and still the search result of the one
   * before. 1.18 says when a project is ready, and may keep that result.
   */
  onOpened(callback) {
    let before = null // while a project opens: that search result
    return this.store.subscribe(() => {
      let { project, qr } = this.store.getState()
      if (!project || project.id == null) before = qr
      else if (before && (qr !== before || 'matches' in qr) && this.isLoaded()) {
        before = null
        callback()
      }
    })
  }

  whenLoaded({ fallback = 15000 } = {}) {
    return this._when(() => this.isLoaded(), fallback, () =>
      this.logger.warn(`[troparcel] Tropy did not finish loading the project in ${fallback / 1000} s; starting anyway`))
  }

  /** Resolves once Tropy has its templates, or after `limit` ms: it loads them after the project, and cannot import before. */
  whenTemplates(limit = 5000) {
    return this._when(() => Object.keys(this.readTemplates()).length > 0, limit)
  }

  _when(ready, limit, late = () => {}) {
    if (ready()) return Promise.resolve()
    return new Promise(resolve => {
      let unsub = () => {}
      let finish = () => {
        clearTimeout(timer)
        unsub()
        resolve()
      }
      let timer = setTimeout(() => { late(); finish() }, limit)
      unsub = this.store.subscribe(() => { if (ready()) finish() })
    })
  }

  /** A photo as Tropy holds it, with its absolute `path` and file facts. */
  getPhoto(id) {
    return this._getState().photos[id] || null
  }

  /** The title field of an item, photo or selection, or null. */
  getTitle(id) {
    let meta = this._getState().metadata[id]
    let title = meta && meta[TITLE]
    return (title && title.text) || null
  }

  /** The name (photo-name.js) of every photo in the project. */
  getPhotoNames() {
    return Object.values(this._getState().photos).filter(p => p.checksum).map(photoName)
  }

  /**
   * Import items given as Tropy JSON-LD nodes. `names`: one for each photo
   * they have. Done when that many are here: the pages of a PDF are photos
   * with one checksum, and one item arrives after another.
   */
  async importItems(nodes, names) {
    let want = new Set(names)
    let keepView = this._keepView()
    let counted = null // Tropy tells ten things for each item, and there may be thousands of photos to count
    await this._command(this._cmd(ITEM.IMPORT, { data: nodes }, LISTED), s => {
      keepView(s)
      if (s.photos === counted) return false
      counted = s.photos
      let found = 0
      for (let p of Object.values(s.photos)) if (want.has(photoName(p))) found++
      return found >= names.length
    }, { timeout: Math.max(StoreAdapter.TIMEOUT, nodes.length * 2000), more: true }) // the photo in hand
  }

  /**
   * Put the photos of `others` at the end of `item`; the others go. Tropy
   * also selects `item`, between moving the photos and ending the command, in
   * one turn. The view goes back there, before React draws (as in _newNote).
   */
  mergeItems(item, others) {
    let moved = others.flatMap(i => this._getState().items[i].photos)
    let view = this._getState().nav
    let done = false
    return this._command(this._cmd(ITEM.MERGE, [item, ...others], LISTED), (s, ended) => {
      let selects = s.nav !== view && moved.every(p => s.photos[p].item === item)
      if (selects && !done) {
        done = true // before the dispatch, which notifies again
        if (!others.includes(selectedItem(view))) this._select(view)
      } else if (!done) view = s.nav
      return ended && moved.every(p => s.items[item].photos.includes(p))
    })
  }

  /**
   * As an import starts, Tropy 1.17 leaves item view and clears the search.
   * Put those two back inside the notification that brings it, before React
   * draws (as _newNote does). Tropy does it once, and first: the same change
   * later is the owner's. Tropy 1.18 leaves the view alone.
   */
  _keepView() {
    let last = this._getState().nav
    let done = !!last.select
    return ({ nav }) => {
      if (done || nav === last) return
      let { mode, query } = last
      last = nav
      if (nav.mode !== 'project' || nav.query !== '') return
      done = true // before the dispatch, which notifies again
      if (nav.mode !== mode || nav.query !== query) this.store.dispatch({ type: NAV.UPDATE, payload: { mode, query } })
    }
  }

  // ----------------------------------------------------------------- Writes

  /**
   * Dispatch a command and wait until `effect(state, ended)` returns
   * something. Resolves with that value. `ended`: the command is not running
   * any more. Commands that show their effect before the database has it
   * (metadata, note.delete) must wait for that: a second one sent sooner
   * waits for the same database, and fails when it is busy. `more`: it
   * completes what we were doing, so it is sent even when we finish.
   */
  _command(action, effect, { timeout = StoreAdapter.TIMEOUT, more = false } = {}) {
    let started = performance.now()
    let dispatched
    this._landed = this.store.getState() // if it does not even start
    try {
      this.mustStay()
      if (this.finishing && !more) throw Object.assign(new Error(LEFT), { left: true })
      dispatched = this.store.dispatch(action)
    } catch (err) {
      return Promise.reject(err)
    }
    let seq = dispatched && dispatched.meta && dispatched.meta.seq

    let ended = new Promise((resolve, reject) => {
      let settled = false
      let unsub = () => {}
      let finish = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        unsub()
        fn(value)
      }
      let check = () => {
        let result
        try {
          let state = this._getState()
          running = !!seq && seq in runningCommands(state)
          if (running) seenActivity = true
          result = effect(state, !seq || (seenActivity && !running))
        } catch (err) {
          return finish(reject, err)
        }
        if (result) return finish(resolve, result)
        // The command ran to the end without its effect: it failed.
        if (seq && !running && seenActivity) {
          finish(reject, new Error(`${action.type} finished without effect`))
        }
      }
      let running = false
      let seenActivity = false
      let timer = setTimeout(() => {
        let late = Object.assign(new Error(`${action.type} timed out after ${timeout}ms`), { running })
        if (running) reject(late) // `effect` still sees it land
        else finish(reject, late)
      }, timeout)
      unsub = this.store.subscribe(check)
      check()
    })
    this.commands++
    let end = () => {
      this.commands-- // now: closing does not wait for the gap
      this._landed = this.store.getState()
      return this._letIn(action, performance.now() - started)
    }
    return ended.then(async value => { await end(); return value }, async err => { await end(); throw err })
  }

  /**
   * Leave the database alone for a moment, if our commands kept it busy.
   *
   * What this person changes, and what Tropy writes by itself, goes through
   * another connection. SQLite has no queue for its lock: who finds it taken
   * sleeps and looks again, after 1 ms at first, but soon only every 100 ms,
   * and gives up after 5 s (Tropy's `busy_timeout`). Our commands follow each
   * other within a few ms. Where each takes long (a hard disk, a .tpy project,
   * many fields at once), all those looks can miss: the person's change is
   * lost with an error, or Tropy 1.17 closes the project.
   *
   * So a gap must be longer than one sleep, and there must be some within any
   * 5 s: that is why time counts, and not how many commands there were. Two
   * can wait (Tropy has three connections), and each gap lets in one at least.
   */
  _letIn({ type }, took) {
    // To make a region, Tropy reads the photo first: the lock is free meanwhile
    if (took > QUICK && type !== SELECTION.CREATE) this.held += took
    if (this.held < HELD || this.finishing || this.left) return
    this.held = 0
    return new Promise(resolve => {
      let timer = timers.setTimeout(resolve, GAP)
      this._endGap = () => { timers.clearTimeout(timer); resolve() }
    })
  }

  /**
   * An effect for a create command: the first id that appears in a
   * parent's child list (`listOf`) and exists in its slice (`slice`).
   * Looking only at the parent keeps a create O(children), not O(slice):
   * scanning the slice made N creates cost O(N²).
   */
  _newChild(listOf, slice) {
    let before = new Set(listOf(this._getState()) || [])
    return s => {
      for (let id of (listOf(s) || [])) {
        if (!before.has(id) && slice(s)[id]) return Number(id)
      }
      return null
    }
  }

  _cmd(type, payload, more) {
    return { type, payload, meta: { cmd: 'project', ...more } }
  }

  /** Create a note, without moving the owner's view to it. */
  async createNote({ photo, selection, html }) {
    let notesOf = selection
      ? s => s.selections[selection] && s.selections[selection].notes
      : s => s.photos[photo] && s.photos[photo].notes

    // Always the photo too: without it, Tropy 1.17 ignores `selection` and puts
    // the note on whatever the person is looking at.
    let payload = { text: html || '', photo: selection ? this._getState().selections[selection].photo : photo }
    if (selection) payload.selection = selection

    return { id: await this._command(this._cmd(NOTE.CREATE, payload), this._newNote(notesOf)) }
  }

  /**
   * An effect for note.create: the new note's id. It is the note that arrives
   * as this command ends; one the owner makes on the same photo meanwhile
   * arrives as theirs ends.
   *
   * Tropy selects the new note just before that, in the same turn. So the
   * view goes back here, inside the store's notification: React draws in a
   * later microtask, and never draws the other note. What the owner selected
   * while the command ran is the view that comes back.
   */
  _newNote(notesOf) {
    let last = this._getState()
    let view = last.nav // before the selected note last changed
    let made = null
    return (s, ended) => {
      if (made) return made // selecting, below, notifies again
      if (selectedNote(s.nav) !== selectedNote(last.nav)) view = last.nav
      let id = ended && (notesOf(s) || []).find(id => s.notes[id] && !last.notes[id])
      last = s
      if (!id) return null
      made = Number(id)
      if (selectedNote(s.nav) === made) this._select(view)
      return made
    }
  }

  /** Select what `nav` has selected. */
  _select(nav) {
    let { items, photo, selection, note } = nav
    this.store.dispatch(nav.select ? selectAction(nav.select)
      : { type: NAV.UPDATE, payload: { items, photo, selection, note } })
  }

  /**
   * Delete notes. Tropy takes them from the window first, and leaves it so when
   * the database then fails: they are back when the project is opened again. So
   * ask the database (note.load brings what it has), and show what is still
   * there. The error's `kept`: those not deleted, as far as we know. One that
   * is not in the window either could not be shown, or we could not ask.
   */
  async deleteNotes(ids) {
    let kept = ids.map(Number).filter(id => this._getState().notes[id]) // others went with their selection, before Tropy last opened
    if (!kept.length) return
    let areLive = s => kept.filter(id => liveNote(s, id))
    try {
      await this._command(this._cmd(NOTE.DELETE, kept), (s, ended) => ended && !areLive(s).length)
      let { notes } = this._getState()
      await this._command(this._cmd(NOTE.LOAD, kept), (s, ended) => ended && s.notes !== notes, { more: true })
      kept = kept.filter(id => this._getState().notes[id] !== notes[id])
      if (!kept.length) return
      await this._command(this._cmd(NOTE.RESTORE, kept), (s, ended) => ended && areLive(s).length === kept.length, { more: true })
    } catch (err) {
      if (err.left) throw err
      throw Object.assign(err, { kept })
    }
    throw Object.assign(new Error('Tropy could not save that it is deleted'), { kept })
  }

  isSelectedNote(id) { return selectedNote(this._getState().nav) === Number(id) }

  async createSelection({ photo, x, y, width, height, angle }) {
    let id = await this._command(
      this._cmd(SELECTION.CREATE, { photo, x, y, width, height, angle: angle || 0 }),
      this._newChild(s => s.photos[photo] && s.photos[photo].selections, s => s.selections))
    return { id }
  }

  /** Move or resize a selection. What sits on it stays. */
  saveSelection(id, { x, y, width, height, angle }) {
    let data = { x, y, width, height, angle: angle || 0 }
    return this._command(this._cmd(SELECTION.SAVE, { id, data }), s =>
      s.selections[id] && Object.keys(data).every(k => (s.selections[id][k] || 0) === data[k]))
  }

  /**
   * When anything in this project last changed, in ms, as Tropy stamps it.
   * It goes back only when the project is put back from a backup, or when
   * the thing changed last is deleted.
   */
  latestChange(state) { return this._look(state).latest }

  /**
   * The project as it is once the things in `gone` (`note 5`) are taken away:
   * when it last changed, and a sum over what is in it.
   */
  without(gone, state) {
    let away = new Set(gone)
    let listed = Object.values(state.items).flatMap(item => listedIn(state, item, away))
    let sum = createHash('md5').update(listed.map(([name]) => name).sort().join()).digest('hex')
    return { gone, latest: latestOf(listed), sum }
  }

  /**
   * Save fields of items, photos or selections, all or none of them.
   * `changes`: { [id]: { [propertyUri]: { text, type } } }. Resolves when they
   * are in the database; rejects if any is not there when the command ends.
   *
   * Tropy shows fields before it saves them and, if saving fails, puts back
   * what was there, also over what the person typed since. That is in the
   * database, so it is shown again here.
   */
  async saveMetadata(changes, how = {}) {
    let ids = Object.keys(changes).map(Number)
    let before = this._getState()
    let fields = ids.flatMap(id => Object.entries(changes[id]).map(([prop, v]) => ({ id, prop, v, was: textOf(before, id, prop) })))
    let typed = new Map()
    let seen = before.metadata
    // metadata.restore is what Tropy's undo sends: many subjects, each with its own values.
    let action = ids.length === 1
      ? this._cmd(METADATA.SAVE, { ids, data: changes[ids[0]] })
      : this._cmd(METADATA.RESTORE, changes)
    try {
      await this._command(action, (s, ended) => {
        if (s.metadata !== seen) {
          seen = s.metadata
          for (let f of fields) {
            let now = textOf(s, f.id, f.prop)
            if (now !== f.was && now !== f.v.text) typed.set(f, s.metadata[f.id][f.prop])
          }
        }
        return ended && fields.every(({ id, prop, v }) => this.holds(id, prop, v, s))
      }, how)
    } catch (err) {
      for (let [{ id, prop, was }, v] of typed) {
        if (v && textOf(this._getState(), id, prop) === was) {
          await this.saveMetadata({ [id]: { [prop]: v } }, { more: true }).catch(e => e.left || this.logger.warn(`[troparcel] ${e.message}`))
        }
      }
      throw err
    }
  }

  /** Is an import running, whoever started it? */
  isImporting() { return isRunning(this.store.getState(), /^item\.import$/) }

  /** Does the field hold exactly this value? */
  holds(id, prop, { text, type }, s = this._getState()) {
    let now = s.metadata[id] && s.metadata[id][prop]
    return !!now && now.text === text && now.type === type
  }

  /** Resolves when Tropy is saving no fields: what it shows until then, it may take back. */
  whenSaved() {
    let saving = () => !this.left && isRunning(this.store.getState(), /^metadata\.(save|restore)$/)
    if (!saving()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      let unsub = this.store.subscribe(() => {
        if (saving()) return
        clearTimeout(timer)
        unsub()
        resolve()
      })
      let timer = setTimeout(() => {
        unsub()
        reject(new Error('Tropy is still saving. Troparcel tries again by itself.'))
      }, StoreAdapter.TIMEOUT)
    })
  }

  /**
   * Sort the item list again if it is sorted by one of `props`. metadata.save
   * does this itself; metadata.restore only when asked, and once is enough.
   * Tropy 1.18 always does.
   */
  async sortAgain(props) {
    let { nav } = this._getState()
    if (nav.select) return // 1.18
    let { column } = (nav.sort && nav.sort[nav.list || 0]) || {}
    if (column && !props.has(column)) return
    let action = this._cmd(METADATA.RESTORE, {})
    action.meta.search = true
    await this._command(action, (s, ended) => ended)
  }

  /** Create a tag, assigning it to `items` in the same command. */
  async createTag({ name, color, items = [] }) {
    let payload = { name }
    if (color) payload.color = color
    if (items.length) payload.items = items
    return this._command(this._cmd(TAG.CREATE, payload), s => {
      let tag = Object.values(s.tags).find(t => t.name === name)
      if (!tag) return null
      if (items.some(i => !(s.items[i]?.tags || []).includes(tag.id))) return null
      return { id: tag.id, name: tag.name, color: tag.color || null }
    })
  }

  /** Give one item, or many, these tags: one command however many. */
  addTags(itemIds, tagIds) {
    let ids = [].concat(itemIds)
    return this._command(this._cmd(ITEM.TAG.CREATE, { id: ids, tags: tagIds }, LISTED), s =>
      ids.every(i => tagIds.every(t => (s.items[i]?.tags || []).includes(t))))
  }

  removeTags(itemIds, tagIds) {
    let ids = [].concat(itemIds)
    return this._command(this._cmd(ITEM.TAG.DELETE, { id: ids, tags: tagIds }, LISTED), s =>
      ids.every(i => tagIds.every(t => !(s.items[i]?.tags || []).includes(t))))
  }

  /**
   * Delete selections of one photo. Done when the photo's list no longer
   * holds them: Tropy leaves a deleted selection in `state.selections`.
   */
  deleteSelections(photo, ids) {
    let selections = ids.map(Number)
    return this._command(this._cmd(SELECTION.DELETE, { photo, selections }), s =>
      !selections.some(id => (s.photos[photo]?.selections || []).includes(id)))
  }

  /** Remove transcriptions. Done when no parent's list holds them. */
  removeTranscriptions(ids) {
    let list = ids.map(Number)
    let before = this._getState()
    let parents = list.map(id => before.transcriptions[id]?.parent)
    let holds = (s, id, parent) =>
      (s.photos[parent]?.transcriptions || []).includes(id) ||
      (s.selections[parent]?.transcriptions || []).includes(id)
    return this._command(this._cmd(TRANSCRIPTION.REMOVE, list), s =>
      !list.some((id, i) => parents[i] != null && holds(s, id, parents[i])))
  }

  /**
   * Add a transcription. Tropy keeps a photo's transcriptions as versions,
   * newest active; a changed remote transcription arrives as a new version.
   */
  async createTranscription({ photo, selection, text, data }) {
    let payload = { photo, text: text || '' }
    if (selection) payload.selection = selection
    if (data) payload.data = data
    let parentOf = selection
      ? s => s.selections[selection] && s.selections[selection].transcriptions
      : s => s.photos[photo] && s.photos[photo].transcriptions
    let id = await this._command(this._cmd(TRANSCRIPTION.CREATE, payload),
      this._newChild(parentOf, s => s.transcriptions))
    return { id }
  }

  async createList({ name, parent = 0 }) {
    let id = await this._command(this._cmd(LIST.CREATE, { name, parent }),
      this._newChild(s => s.lists[parent] && s.lists[parent].children, s => s.lists))
    return { id }
  }

  addItemsToList(listId, itemIds) {
    return this._command(this._cmd(LIST.ITEM.ADD, { id: listId, items: itemIds }, LISTED), s =>
      itemIds.every(i => (s.items[i]?.lists || []).includes(listId)))
  }

  removeItemsFromList(listId, itemIds) {
    return this._command(this._cmd(LIST.ITEM.REMOVE, { id: listId, items: itemIds }, LISTED), s =>
      itemIds.every(i => !(s.items[i]?.lists || []).includes(listId)))
  }

  /** Create a template in the owner's ontology (shared by all projects). */
  createTemplate(uri, def) {
    return this._command(this._cmd(ONTOLOGY.TEMPLATE.CREATE, { [uri]: def }, { cmd: 'ontology' }),
      s => !!(s.ontology.template && s.ontology.template[uri]))
  }

  // ------------------------------------------------------- Change detection

  /**
   * Call `callback({ more })` when any of SHARED_SLICES changes. `more`: this is
   * likely not all of it yet. Tropy changes a note or a transcription at every
   * key, and an import or a merge puts photos in items one step at a time.
   * Returns an unsubscribe function.
   */
  subscribe(callback) {
    this._prevState = this.store.getState()
    return this.store.subscribe(() => {
      let state = this.store.getState()
      let before = this._prevState
      this._prevState = state
      let changed = StoreAdapter.SHARED_SLICES.filter(s => state[s] !== before[s])
      if (!changed.length) return
      try {
        callback({ more: changed.includes('notes') || changed.includes('transcriptions') || isRegrouped(before.items, state.items) })
      } catch (err) {
        this.logger.warn(`subscribe callback error: ${String(err.message || err)}`)
      }
    })
  }

}

/** A node of a note's document (Tropy's src/editor/schema.js) as HTML. */
function renderNode(node) {
  let children = (node.content || []).map(renderNode).join('')
  switch (node.type) {
    case 'paragraph': {
      // Tropy writes 'left' as no style and 'right' as 'end'.
      let align = node.attrs && node.attrs.align
      if (align && align !== 'left') {
        return `<p style="text-align: ${align === 'right' ? 'end' : align}">${children}</p>`
      }
      return `<p>${children}</p>`
    }
    case 'blockquote': return `<blockquote>${children}</blockquote>`
    case 'ordered_list': return `<ol>${children}</ol>`
    case 'bullet_list': return `<ul>${children}</ul>`
    case 'list_item': return `<li>${children}</li>`
    case 'horizontal_rule': return '<hr>'
    case 'hard_break': return '<span class="line-break"><br></span>'
    case 'text': return (node.marks || []).reduce(renderMark, escapeHtml(node.text))
    default: return children // the document itself
  }
}

function renderMark(html, { type, attrs }) {
  switch (type) {
    case 'bold': return `<strong>${html}</strong>`
    case 'italic': return `<em>${html}</em>`
    case 'link': return `<a href="${escapeHtml(attrs.href || '')}">${html}</a>`
    case 'superscript': return `<sup>${html}</sup>`
    case 'subscript': return `<sub>${html}</sub>`
    case 'strikethrough': return `<span style="text-decoration: line-through">${html}</span>`
    case 'underline': return `<span style="text-decoration: underline">${html}</span>`
    case 'overline': return `<span style="text-decoration: overline">${html}</span>`
    default: return html
  }
}

/**
 * An item and what is on it: [name, thing]. Only what is listed: Tropy keeps a
 * deleted note in its state until it closes. Nor what is in `gone`, by name.
 */
function listedIn(s, item, gone = new Set()) {
  let found = []
  let see = (kind, ids, then = () => {}) => {
    for (let id of ids || []) {
      let thing = s[`${kind}s`][id], name = `${kind} ${id}`
      if (!thing || gone.has(name)) continue
      found.push([name, thing])
      then(thing)
    }
  }
  let written = thing => { see('note', thing.notes); see('transcription', thing.transcriptions) }
  if (!item.deleted) see('item', [item.id], () => see('photo', item.photos, photo => { written(photo); see('selection', photo.selections, written) }))
  return found
}

/** When the last of `listed` changed, in ms. */
function latestOf(listed) {
  let latest = 0
  for (let [, { created, modified }] of listed) {
    latest = Math.max(latest, new Date(modified || 0).getTime() || 0, new Date(created || 0).getTime() || 0)
  }
  return latest
}

function sameRefs(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function textOf(state, id, prop) {
  let v = state.metadata[id] && state.metadata[id][prop]
  return String((v && v.text) || '')
}

function copyMetadata(meta) {
  if (!meta) return null
  let out = {}
  for (let [key, value] of Object.entries(meta)) {
    if (key !== 'id') out[key] = value
  }
  return out
}

/**
 * A note in Tropy's state, or null once it is deleted. Tropy's note.delete
 * takes the id out of the parent's `notes` and leaves the note itself in
 * `state.notes`, unmarked (reducers/notes.js has no NOTE.DELETE case), so
 * the parent's list is the only sign of a delete.
 */
function liveNote(state, id) {
  let note = state.notes[id]
  if (!note) return null
  let parent = note.selection ? state.selections[note.selection] : state.photos[note.photo]
  return parent && (parent.notes || []).includes(Number(id)) ? note : null
}

/** Does an item hold other photos than before, or is it new? */
function isRegrouped(before, now) {
  if (before === now) return false
  for (let id in now) if (now[id] !== before[id] && now[id].photos !== before[id]?.photos) return true
  return false
}

/** What is selected, in Tropy 1.18 (`nav.select`) and before: its id. */
function selectedItem({ select, items }) {
  return select ? select.item.cursor : (items || [])[0]
}

function selectedNote({ select, note }) {
  return select ? select.note.cursor : note
}

function isLoaded(state) {
  let qr = state && state.qr
  if (!qr || !state.project || state.project.id == null || isLoading(state)) return false
  if ('matches' in qr) return !!(state.project && state.project.isReady) // 1.18
  return Array.isArray(qr.items) && Object.isFrozen(qr.items)
}

/** Commands now running, by sequence number. 1.18 keeps past ones beside them. */
function runningCommands(state) {
  let activities = (state && state.activities) || {}
  return activities.busy || activities
}

/**
 * Cancelled, a command ends without a result, and on these the reducers of
 * Tropy 1.17.3 throw. `item.import` has its result from the start: no harm.
 */
const FAILS_IF_CANCELLED = /^(item\.(merge|split|implode|open)|list\.item\.(add|remove|restore)|metadata\.(save|restore)|note\.(save|update|open)|photo\.save|selection\.(create|save)|tag\.create|transcriptions\/(create|remove|restore))$/

function isRunning(state, types) {
  return Object.values(runningCommands(state)).some(a => types.test(String((a && a.type) || a)))
}

function isLoading(state) { return isRunning(state, /load$/i) }

/**
 * Select again what was selected (Tropy 1.18). The reducer takes the item
 * selection whole, and `photo` may name a photo or a selection. `photos` and
 * `notes` are its defaults for a missing cursor: none, so none is chosen.
 */
function selectAction({ item, photo, note }) {
  return {
    type: NAV.SELECT_ITEM,
    payload: { item, photo: photo.cursor, note: note.cursor, photos: [null], notes: {} }
  }
}

module.exports = { StoreAdapter, LEFT, TITLE }
