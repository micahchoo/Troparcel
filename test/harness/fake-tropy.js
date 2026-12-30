'use strict'

/**
 * A fake Tropy project window store: getState, dispatch, subscribe.
 *
 * Tests drive the REAL StoreAdapter over this store, so the action shapes
 * the adapter sends are checked here. The rules below are Tropy's, read
 * from its source (1.17.3 and main) and confirmed by `npm run e2e`:
 *
 *   - A command runs only with `meta.cmd` set and `meta.done` unset. An
 *     action with `done: true` changes nothing here, because in Tropy it
 *     changes the window and never reaches the database.
 *   - Payloads are the action creators' shapes. A wrong one throws, as the
 *     command would, and the effect never appears.
 *   - A command with `meta.history` adds an undo entry (`undo`).
 *   - A note is kept as the editor's document, not as the HTML it came from.
 *   - note.create tells the store three times, in one turn: the parent lists
 *     the new note, the note is selected (moves `nav`), then the note itself
 *     arrives as the command ends.
 *
 * Commands finish asynchronously, like sagas: the effect lands on a later
 * tick, while `activities[seq]` is set. metadata.save and metadata.restore
 * show theirs at once, before the database has it, and take it back if the
 * database then fails (`tropy.fails`).
 *
 *   let tropy = fakeTropy({ items: {...} })
 *   new StoreAdapter(tropy.store, logger)
 *   tropy.undo       // undo entries commands added
 *   tropy.fails = action => 'SQLITE_BUSY'   // asked as each one commits
 *   tropy.perform = (action, end) => …          // how long each one takes (slow-disk.js)
 *   tropy.open(project), tropy.close()      // File > Open, and quitting
 *
 * fakeTropy(initial, { version: '1.18' }) keeps the view, the search result
 * and the running commands where Tropy 1.18 keeps them. `without: [type]`: a
 * Tropy that does not have that command.
 */

const GENERIC = 'https://tropy.org/v1/templates/generic'
const TROPY = 'https://tropy.org/v1/tropy#'

function defaultState() {
  return {
    project: { id: 'p1', name: 'Test', path: '/tmp/test.tropy' },
    items: {},
    photos: {},
    selections: {},
    notes: {},
    transcriptions: {},
    metadata: {},
    tags: {},
    lists: { 0: { id: 0, parent: null, name: '', children: [] } },
    // Tropy always has its preset templates once the ontology has loaded.
    ontology: { template: { [GENERIC]: { id: GENERIC, name: 'Tropy Generic', fields: [] } } },
    activities: {},
    // Tropy's search result: a frozen array. The initial qr.items is a
    // plain [], and frozen means the project has loaded (whenLoaded).
    qr: { items: Object.freeze([]) },
    nav: { items: [], photo: null, selection: null, note: null }
  }
}

/** What Tropy 1.18 (src/slices/{qr,activities,nav}) keeps elsewhere. */
function state118() {
  let none = { selected: {}, anchor: null, cursor: null, past: [] }
  return {
    project: { ...defaultState().project, isReady: true },
    activities: { busy: {}, past: {} },
    qr: { items: Object.freeze([]), matches: {}, order: [], sort: null },
    nav: { mode: 'project', search: { view: { name: 'project' }, query: '', tags: [], sort: {} }, select: { item: none, photo: none, note: none, last: {} } }
  }
}

/** Tropy dates each region it makes. */
const dated = () => ({ created: new Date(), modified: new Date() })

const focused = id => ({ selected: id == null ? {} : { [id]: true }, anchor: id ?? null, cursor: id ?? null, past: [] })

function fakeTropy(initial = {}, { version = '1.17', without = [] } = {}) {
  let modern = version === '1.18'
  let state = { ...defaultState(), ...(modern ? state118() : {}), ...initial }
  let listeners = []
  let seq = 0
  let nextId = 1000
  let tropy = { undo: [], fails: () => null, perform: (action, end) => setImmediate(end) }

  let flying = new Map() // the commands that run: seq → end it
  let quiet = false
  let isListening = () => state.project.id != null && !state.project.isClosing && !state.project.closed

  let set = (next) => {
    state = next
    if (quiet) return
    for (let fn of listeners.slice()) fn()
  }

  let need = (cond, msg) => { if (!cond) throw new Error(msg) }

  // Each handler validates, then returns the next state.
  let handlers = {
    'note.create'({ text, photo, selection }) {
      need(text != null, 'note.create: text missing')
      // Without a photo, 1.17 ignores `selection` too, and takes what is on screen.
      if (photo == null && (!modern || selection == null)) {
        ({ photo, selection } = modern ? {} : state.nav)
      }
      need(photo != null || selection != null, 'note.create: no parent')
      let owner = selection ? 'selections' : 'photos'
      let on = selection || photo
      need(state[owner][on], `note.create: no ${owner} ${on}`)
      let id = nextId++
      set({ ...state, [owner]: { ...state[owner], [on]: { ...state[owner][on], notes: [...(state[owner][on].notes || []), id] } } })
      // Tropy's command selects the new note.
      let item = (state.photos[photo] || {}).item
      set({ ...state, nav: modern
        ? { ...state.nav, select: { ...state.nav.select, item: focused(item), photo: focused(selection || photo), note: focused(id) } }
        : { ...state.nav, items: [item], photo, selection, note: id } })
      return { ...state, notes: { ...state.notes, [id]: {
        id, created: new Date(), ...written(text), photo: selection ? null : photo, selection: selection || null
      } } }
    },

    // Typing: `state` is the editor's document. Tropy saves the note 5 s
    // after the last key, and only then stamps it (saga autosave).
    'note.update'({ id, state: pm, text }) {
      need(state.notes[id], `note.update: note ${id} not found`)
      return { ...state, notes: { ...state.notes, [id]: { ...state.notes[id], state: pm, text, changed: true } } }
    },

    'note.save'({ id }) {
      let note = state.notes[id]
      if (!note.changed || !note.text) return state
      return { ...state, notes: { ...state.notes, [id]: { ...note, modified: new Date(), changed: false } } }
    },

    'note.delete'(ids) {
      need(Array.isArray(ids), 'note.delete: payload must be an array of ids')
      // As Tropy's commands/note/create.js#Delete: the note leaves its
      // parent's list and the database, but stays in state.notes, unmarked
      // (reducers/notes.js has no case for NOTE.DELETE).
      let notes = state.notes
      let photos = { ...state.photos }
      let selections = { ...state.selections }
      for (let id of ids) {
        let n = notes[id]
        if (!n) continue
        if (n.photo && photos[n.photo]) {
          photos[n.photo] = { ...photos[n.photo], notes: photos[n.photo].notes.filter(x => x !== id) }
        }
        if (n.selection && selections[n.selection]) {
          selections[n.selection] = { ...selections[n.selection], notes: selections[n.selection].notes.filter(x => x !== id) }
        }
      }
      return { ...state, notes, photos, selections }
    },

    // Into the trash: the item stays in the state, with its photos.
    'item.delete': ids => ({ ...state, items: { ...state.items, ...Object.fromEntries(ids.map(i => [i, { ...state.items[i], deleted: true }])) } }),
    'item.restore': ids => ({ ...state, items: { ...state.items, ...Object.fromEntries(ids.map(i => [i, { ...state.items[i], deleted: false }])) } }),

    // Notes as the database has them: what a failed note.delete took from the window is among them.
    'note.load'(ids) {
      let there = ids.filter(id => kept.has(id) || listed(id))
      return { ...state, notes: { ...state.notes, ...Object.fromEntries(there.map(id => [id, { ...state.notes[id] }])) } }
    },

    'note.restore'(ids) {
      let s = { ...state, notes: { ...state.notes }, photos: { ...state.photos }, selections: { ...state.selections } }
      for (let id of ids) {
        let n = s.notes[id] = { ...s.notes[id] }
        kept.delete(id)
        let [slice, parent] = n.selection ? ['selections', n.selection] : ['photos', n.photo]
        let o = s[slice][parent]
        s[slice][parent] = { ...o, notes: [...new Set([...o.notes, id])] }
      }
      return s
    },

    // As commands/item/merge.js: moves the photos, selects the item, and only
    // then puts the photos in its list. 1.17 leaves the others as they were.
    'item.merge'([id, ...others]) {
      need(state.items[id] && others.length && others.every(i => state.items[i]), 'item.merge: unknown item')
      need(!modern || [id, ...others].every(i => !state.items[i].deleted), 'item.merge: unknown item') // 1.17 does not look
      let moved = others.flatMap(i => state.items[i].photos)
      set({ ...state,
        photos: { ...state.photos, ...Object.fromEntries(moved.map(p => [p, { ...state.photos[p], item: id }])) },
        metadata: { ...state.metadata, [id]: Object.assign({}, ...[...others].reverse().map(i => state.metadata[i]), state.metadata[id], { id }) } })
      if (modern) set({ ...state, items: { ...state.items, ...Object.fromEntries(others.map(i => [i, { ...state.items[i], deleted: true, photos: [] }])) } })
      set({ ...state, nav: modern
        ? { ...state.nav, select: { ...state.nav.select, item: focused(id) } }
        : { ...state.nav, items: [id], photo: undefined, selection: undefined, note: undefined } })
      let union = k => [...new Set([id, ...others].flatMap(i => state.items[i][k] || []))]
      return { ...state, items: { ...state.items, [id]: { ...state.items[id], photos: [...state.items[id].photos, ...moved], tags: union('tags') } } }
    },

    /** Undoes a merge, with the items as they were before it. */
    'item.split'({ item, items, data }) {
      need(state.items[item.id] && items.length, 'item.split: unknown item')
      let back = Object.fromEntries(items.map(i => [i.id, i]))
      let photos = Object.fromEntries(items.flatMap(i => i.photos.map(p => [p, { ...state.photos[p], item: i.id }])))
      set({ ...state, photos: { ...state.photos, ...photos }, metadata: { ...state.metadata, [item.id]: { id: item.id, ...data } } })
      return { ...state, items: { ...state.items, ...back, [item.id]: item } }
    },

    /** The first photo stays; each other one gets a copy of the item: its fields, tags and lists. */
    'item.explode'({ id, photos = state.items[id].photos.slice(1) }) {
      let item = state.items[id], made = {}, moved = {}, fields = {}
      for (let p of photos) {
        need(item.photos.includes(p), `item.explode: photo ${p} is not in item ${id}`)
        let copy = nextId++
        made[copy] = { ...item, id: copy, photos: [p] }
        moved[p] = { ...state.photos[p], item: copy }
        fields[copy] = { ...state.metadata[id], id: copy }
      }
      set({ ...state, metadata: { ...state.metadata, ...fields } })
      set({ ...state, photos: { ...state.photos, ...moved } })
      return { ...state, items: { ...state.items, ...made, [id]: { ...item, photos: item.photos.filter(p => !photos.includes(p)) } } }
    },

    /** Undoes a split: `item` as it was before, its fields as they are now. */
    'item.implode'({ item, items }) {
      need(state.items[item.id] && items.every(i => state.items[i]), 'item.implode: unknown item')
      set({ ...state, photos: { ...state.photos, ...Object.fromEntries(item.photos.map(p => [p, { ...state.photos[p], item: item.id }])) } })
      let left = { ...state.items, [item.id]: item }
      for (let i of items) delete left[i]
      return { ...state, items: left }
    },

    'selection.create'({ photo, x, y, width, height, angle }) {
      need(state.photos[photo], `selection.create: photo ${photo} not found`)
      need([x, y, width, height].every(Number.isFinite), 'selection.create: bad region')
      let id = nextId++
      let p = state.photos[photo]
      return {
        ...state,
        selections: { ...state.selections, [id]: { id, photo, ...dated(), x, y, width, height, angle, notes: [], transcriptions: [] } },
        photos: { ...state.photos, [photo]: { ...p, selections: [...(p.selections || []), id] } }
      }
    },

    // Tropy's JSON-LD import, for the shape item-jsonld.js writes: full
    // IRIs, one tropy#photo list per item. Like Tropy, it needs each photo's
    // file to exist, takes the checksum from the JSON.
    'item.import'({ data }) {
      need(Array.isArray(data), 'item.import: payload.data must be JSON-LD nodes')
      need(Object.keys(state.ontology.template).length, 'item.import: templates not loaded yet')
      let s = { ...state, items: { ...state.items }, photos: { ...state.photos }, selections: { ...state.selections } }
      for (let node of data) {
        let list = (node[`${TROPY}photo`] || [])[0]
        need(list && Array.isArray(list['@list']), 'item.import: an item without photos')
        let id = nextId++
        let photoIds = []
        for (let p of list['@list']) {
          let val = k => p[`${TROPY}${k}`] && p[`${TROPY}${k}`][0]['@value']
          need(val('checksum'), 'item.import: a photo without a checksum')
          need(require('node:fs').existsSync(val('path')), `item.import: no file at ${val('path')}`)
          let pid = nextId++
          s.photos[pid] = {
            id: pid, item: id, checksum: val('checksum'), path: val('path'),
            mimetype: val('mimetype'), filename: val('filename'), page: val('page') || 0,
            notes: [], selections: [], transcriptions: []
          }
          // One region that its tables do not take, and the whole item is skipped
          for (let r of p[`${TROPY}selection`] ? p[`${TROPY}selection`][0]['@list'] : []) {
            let [x, y, width, height, angle = 0] = ['x', 'y', 'width', 'height', 'angle'].map(k => r[`${TROPY}${k}`] && r[`${TROPY}${k}`][0]['@value'])
            need([x, y].every(Number.isFinite) && width >= 0 && height >= 0 && angle >= 0 && angle <= 360, 'item.import: bad region')
            let sid = nextId++
            s.selections[sid] = { id: sid, photo: pid, ...dated(), x, y, width, height, angle, notes: [], transcriptions: [] }
            s.photos[pid].selections.push(sid)
          }
          // Tropy's import keeps keys it does not know as photo metadata
          let title = p['http://purl.org/dc/elements/1.1/title']
          if (title) s.metadata = { ...s.metadata, [pid]: { id: pid, 'http://purl.org/dc/elements/1.1/title': { text: title[0]['@value'], type: 'http://www.w3.org/2001/XMLSchema#string' } } }
          photoIds.push(pid)
        }
        let template = node[`${TROPY}template`] && node[`${TROPY}template`][0]['@id']
        s.items[id] = { id, photos: photoIds, tags: [], lists: [], template: template || GENERIC }
        let itemTitle = node['http://purl.org/dc/elements/1.1/title']
        if (itemTitle) s.metadata = { ...s.metadata, [id]: { id, 'http://purl.org/dc/elements/1.1/title': { text: itemTitle[0]['@value'], type: 'http://www.w3.org/2001/XMLSchema#string' } } }
      }
      return s
    },

    'selection.save'({ id, data }) {
      need(state.selections[id], `selection.save: selection ${id} not found`)
      return { ...state, selections: { ...state.selections, [id]: { ...state.selections[id], ...data, modified: new Date() } } }
    },

    'selection.delete'({ photo, selections }) {
      need(state.photos[photo], `selection.delete: photo ${photo} not found`)
      need(Array.isArray(selections), 'selection.delete: payload.selections must be an array')
      // Tropy's selections reducer has no DELETE case: the selection stays
      // in state.selections, and only its photo's list loses it.
      let p = state.photos[photo]
      return {
        ...state,
        photos: { ...state.photos, [photo]: { ...p, selections: (p.selections || []).filter(id => !selections.includes(id)) } }
      }
    },

    'transcriptions/remove'(ids) {
      need(Array.isArray(ids), 'transcriptions/remove: payload must be an array of ids')
      let transcriptions = { ...state.transcriptions }
      let s = { ...state, photos: { ...state.photos }, selections: { ...state.selections } }
      for (let id of ids) {
        let tr = transcriptions[id]
        if (!tr) continue
        delete transcriptions[id]
        for (let owner of ['photos', 'selections']) {
          let o = s[owner][tr.parent]
          if (o) s[owner][tr.parent] = { ...o, transcriptions: (o.transcriptions || []).filter(x => x !== id) }
        }
      }
      return { ...s, transcriptions }
    },

    // Tropy stamps what the fields belong to, once they are saved.
    'metadata.save': ({ ids }) => touch(ids),
    'metadata.restore': payload => touch(Object.keys(payload)),

    'tag.create'({ name, color, items }) {
      need(name != null, 'tag.name missing')
      let id = nextId++
      let s = { ...state, tags: { ...state.tags, [id]: { id, name, color: color || null } } }
      if (items && items.length) s = addTags(s, items, [id])
      return s
    },

    'item.tag.create'({ id, tags }) {
      need(Array.isArray(id), 'item.tag.create: payload.id must be an array')
      return addTags(state, id, tags)
    },

    'item.tag.delete'({ id, tags }) {
      need(Array.isArray(id), 'item.tag.delete: payload.id must be an array')
      let items = { ...state.items }
      for (let i of id) items[i] = { ...items[i], tags: (items[i].tags || []).filter(t => !tags.includes(t)) }
      return { ...state, items }
    },

    'transcriptions/create'({ photo, selection, text, data }) {
      need(text != null || data != null, 'transcription: text or data missing')
      let parent = selection || photo
      let id = nextId++
      let owner = selection ? 'selections' : 'photos'
      let o = state[owner][parent]
      need(o, `transcription: parent ${parent} not found`)
      return {
        ...state,
        transcriptions: { ...state.transcriptions, [id]: { id, parent, text, data } },
        [owner]: { ...state[owner], [parent]: { ...o, transcriptions: [...(o.transcriptions || []), id] } }
      }
    },

    'list.create'({ name, parent }) {
      let p = state.lists[parent]
      need(p, `list.create: parent ${parent} not found`)
      let id = nextId++
      return {
        ...state,
        lists: {
          ...state.lists,
          [id]: { id, name, parent, children: [] },
          [parent]: { ...p, children: [...p.children, id] }
        }
      }
    },

    'list.item.add'({ id, items }) {
      let next = { ...state.items }
      for (let i of items) next[i] = { ...next[i], lists: [...new Set([...(next[i].lists || []), id])] }
      return { ...state, items: next }
    },

    'list.item.remove'({ id, items }) {
      let next = { ...state.items }
      for (let i of items) next[i] = { ...next[i], lists: (next[i].lists || []).filter(l => l !== id) }
      return { ...state, items: next }
    },

    'ontology.template.create'(payload) {
      let template = { ...state.ontology.template }
      for (let [uri, def] of Object.entries(payload)) {
        need(def && def.name, 'template: name missing')
        template[uri] = { id: uri, ...def }
      }
      return { ...state, ontology: { ...state.ontology, template } }
    }
  }

  for (let type of without) delete handlers[type]

  let kept = new Set() // notes the window lost and the database did not
  let listed = id => {
    let n = state.notes[id]
    let parent = n && (n.selection ? state.selections[n.selection] : state.photos[n.photo])
    return !!parent && (parent.notes || []).includes(id)
  }

  let touch = ids => {
    let next = { ...state }
    for (let id of ids) {
      let slice = ['items', 'photos', 'selections'].find(k => state[k][id])
      need(slice, `FOREIGN KEY constraint failed: no subject ${id}`)
      next[slice] = { ...next[slice], [id]: { ...next[slice][id], modified: new Date() } }
    }
    return next
  }

  /** The fields a metadata command changes, { id: { property: value } }, or null. */
  let fieldsOf = ({ type, payload }) => {
    if (type === 'metadata.restore' && handlers[type]) return payload
    if (type !== 'metadata.save') return null
    need(Array.isArray(payload.ids), 'metadata.save: payload.ids must be an array')
    let data = Object.fromEntries(Object.entries(payload.data).map(([prop, v]) => [prop, typeof v === 'string' ? { text: v, type: 'text' } : v]))
    return Object.fromEntries(payload.ids.map(id => [id, data]))
  }

  let merge = (fields) => {
    let metadata = { ...state.metadata }
    for (let [id, data] of Object.entries(fields)) metadata[id] = { id: Number(id), ...metadata[id], ...data }
    set({ ...state, metadata })
  }

  let store = {
    getState: () => state,
    subscribe(fn) {
      listeners.push(fn)
      return () => { listeners = listeners.filter(l => l !== fn) }
    },
    dispatch(action) {
      let meta = { ...(action.meta || {}), seq: ++seq, now: Date.now() }
      action = { ...action, meta }

      if (modern && action.type === 'nav/select/itemSelected') {
        let { item, photo, note } = action.payload
        set({ ...state, nav: { ...state.nav, select: { ...state.nav.select, item, photo: focused(photo), note: focused(note) } } })
        return action
      }
      if (!modern && action.type === 'nav.update') {
        set({ ...state, nav: { ...state.nav, ...action.payload } })
        return action
      }
      if (!meta.cmd || meta.done) return action

      let handler = handlers[action.type]
      let running = modern ? state.activities.busy : state.activities
      let withRunning = (s, r) => ({ ...s, activities: modern ? { ...s.activities, busy: r } : r })
      set(withRunning(state, { ...running, [meta.seq]: modern ? { id: meta.seq, type: action.type } : action.type }))

      // Tropy 1.17 leaves item view and clears the search as an import starts
      if (!modern && action.type === 'item.import') set({ ...state, nav: { ...state.nav, mode: 'project', query: '' } })

      let fields = fieldsOf(action)
      let original = {}
      for (let [id, data] of Object.entries(fields || {})) {
        original[id] = Object.fromEntries(Object.keys(data).map(prop => [prop, (state.metadata[id] || {})[prop]]))
      }
      if (fields) merge(fields)
      // As in Tropy: gone from the window first, and not put back if the database fails
      let deletes = action.type === 'note.delete' && handler
      if (deletes) set(handler(action.payload))

      // Tropy imports one item after another, and skips one that fails
      let imports = action.type === 'item.import' && handler && !tropy.fails(action) ? [].concat(action.payload.data) : null
      let importNext = () => {
        if (!flying.has(meta.seq)) return
        if (!imports.length) return land()
        try { set(handler({ data: [imports.shift()] })) } catch { /* skipped */ }
        setImmediate(importNext)
      }

      if (!isListening()) return action // nobody runs it, now or later
      let land = ({ lost = false } = {}) => {
        if (!flying.delete(meta.seq)) return // the project was closed
        let next = state
        try {
          let error = lost || tropy.fails(action)
          if (error) throw new Error(error)
          if (!handler) throw new Error(`fake Tropy: no command ${action.type}`)
          if (!imports && !deletes) next = handler(action.payload)
          if (meta.history) tropy.undo.push(action.type)
        } catch { // as in Tropy: the command fails, and its effect never comes
          if (fields) merge(original) // back, also over what was typed since
          if (deletes) for (let id of action.payload) kept.add(id)
          next = state
        }
        let left = { ...(modern ? next.activities.busy : next.activities) }
        delete left[meta.seq]
        set(withRunning(next, left))
        // 1.18 looks what to list only after a command that asks for it
        if (modern && meta.search) {
          let items = Object.freeze(Object.values(state.items).filter(i => !i.deleted && i.photos.length).map(i => i.id))
          set({ ...state, qr: { ...state.qr, items, matches: Object.fromEntries(items.map(id => [id, true])) } })
        }
      }
      flying.set(meta.seq, land)
      tropy.perform(action, imports ? importNext : land)
      return action
    }
  }

  tropy.store = store
  /** Close and open the project: the window shows what the database has. */
  tropy.reopen = () => { if (kept.size) set(handlers['note.restore']([...kept])) }
  tropy.state = () => state

  /** The project closes under the commands that run. `saved`: the database has what they did. The window never hears of it. */
  let drop = saved => {
    let { activities } = state
    quiet = true
    for (let land of [...flying.values()]) land({ lost: !saved })
    if (kept.size) state = handlers['note.restore']([...kept])
    quiet = false
    let whole = state
    state = { ...state, activities }
    return whole
  }

  /** The window closes: Tropy runs no command from now on. Returns the project, for open(). */
  tropy.close = ({ saved = false } = {}) => {
    let whole = drop(saved)
    set({ ...state, project: { ...state.project, isClosing: true, isReadOnly: true } })
    return whole
  }

  /**
   * File > Open: `next` is a state such as close() and open() return, of
   * another project or of this one. As sagas/project.js and the reducers do:
   * first a project with a path and no id, and nothing in it, while the search
   * result (1.17), the fields and the transcriptions are still the old ones;
   * then the id; then what is in it. Returns the project that was open;
   * `opened` resolves when the next one is loaded.
   */
  tropy.open = (next, { saved = false } = {}) => {
    let whole = drop(saved)
    let { id, name, path } = next.project
    let tick = () => new Promise(resolve => setImmediate(resolve))
    set({ ...state, project: { name: '', path }, items: {}, photos: {}, selections: {}, notes: {}, tags: {}, lists: {} })
    let opened = (async () => {
      await tick()
      // Nothing loads yet: 1.17 looks loaded, and empty
      set({ ...state, project: { id, name, path }, metadata: {}, activities: modern ? { ...state.activities, busy: {} } : {} })
      if (!modern) set({ ...state, activities: { load: 'item.load' } })
      await tick()
      let { items, photos, selections, notes, transcriptions, metadata, tags, lists } = next
      // Every project counts its own ids.
      nextId = Math.max(999, ...[items, photos, selections, notes, transcriptions, tags, lists].flatMap(Object.keys).map(Number)) + 1
      set({ ...state, items, photos, selections, notes, transcriptions, metadata, tags, lists })
      // 1.18 may keep the search result it had
      set({ ...state, ...(modern ? { project: { ...state.project, isReady: true } } : { qr: { ...state.qr, items: Object.freeze([]) }, activities: {} }) })
    })()
    return { ...whole, opened }
  }
  /** The notes a person sees: those their photo or selection still lists. */
  tropy.notes = () => Object.values(state.notes).filter(n => {
    let sel = n.selection && state.selections[n.selection]
    if (sel && !state.photos[sel.photo].selections.includes(sel.id)) return false
    let parent = sel || state.photos[n.photo]
    return parent && (parent.notes || []).includes(n.id)
  })
  tropy.replace = (next) => set(next)
  /** Change a note as Tropy's editor does: same id, new document. */
  tropy.edit = (id, html) => set({ ...state, notes: { ...state.notes, [id]: { ...state.notes[id], ...written(html), modified: new Date() } } })
  return tropy
}

function addTags(state, itemIds, tagIds) {
  let items = { ...state.items }
  for (let i of itemIds) {
    if (!items[i]) throw new Error(`item ${i} not found`)
    items[i] = { ...items[i], tags: [...new Set([...(items[i].tags || []), ...tagIds])] }
  }
  return { ...state, items }
}

const MARKS = { strong: 'bold', em: 'italic', sup: 'superscript', sub: 'subscript', a: 'link' }
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" }

/** What Tropy keeps of a note's HTML: `state` (a ProseMirror document) and `text`. */
function written(html) {
  let paragraphs = [], marks = [], text = ''
  let say = raw => {
    if (!raw) return
    let t = raw.replace(/&(\w+|#x27);/g, (all, name) => ENTITIES[name] ?? all)
    if (!paragraphs.length) paragraphs.push({ type: 'paragraph', content: [] })
    paragraphs.at(-1).content.push({ type: 'text', text: t, marks: [...marks] })
    text += t
  }
  for (let [, close, tag, attrs, raw] of html.matchAll(/<(\/?)(\w+)([^<>]*)>|([^<]+|<)/g)) {
    if (!tag) say(raw)
    else if (tag === 'p') { if (!close) paragraphs.push({ type: 'paragraph', content: [] }) }
    else if (!MARKS[tag]) throw new Error(`fake Tropy: its notes know no <${tag}>`)
    else if (close) marks.shift()
    else marks.unshift({ type: MARKS[tag], attrs: tag === 'a' ? { href: /href="([^"]*)"/.exec(attrs)?.[1] } : undefined })
  }
  return { state: { doc: { type: 'doc', content: paragraphs } }, text }
}

/**
 * Seed one item whose photos have these checksums.
 * Returns { item, photos: [photo ids] }.
 */
function seedItem(tropy, { id, photos = [], tags = [], lists = [] }) {
  let s = tropy.state()
  let photoIds = photos.map((checksum, i) => id * 100 + i + 1)
  let next = {
    ...s,
    items: { ...s.items, [id]: { id, photos: photoIds, tags, lists, template: 'https://tropy.org/v1/templates/generic' } },
    photos: { ...s.photos }
  }
  photoIds.forEach((pid, i) => {
    // The pages of a PDF are photos with one checksum
    let page = photos.slice(0, i).filter(c => c === photos[i]).length
    next.photos[pid] = { id: pid, item: id, checksum: photos[i], page, notes: [], selections: [], transcriptions: [] }
  })
  tropy.replace(next)
  return { item: id, photos: photoIds }
}

module.exports = { fakeTropy, seedItem, written }
