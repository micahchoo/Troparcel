'use strict'

const { randomUUID } = require('crypto')
const { sanitizeHtml, escapeHtml } = require('../sanitize')
const { noteFooter } = require('../note-footer')
const { nameOf, digest } = require('./plan')
const { finish, pauses } = require('./slices')
const photoName = require('../photo-name')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const STRING = 'http://www.w3.org/2001/XMLSchema#string'
const TAGGED = 50 // items; Tropy stops for some tens of ms in a project of 10,000
const EMPTY = { text: '', type: STRING }
const stem = name => String(name || '').replace(/\.[^.]*$/, '')

/** One Tropy project, read and written as the entries plan.js works on. */
class Tropy {
  /** `tag` marks what this member makes as theirs (member-file.js). */
  constructor(adapter, tag) {
    Object.assign(this, { adapter, tag })
    this.uuids = new Map() // local id → the uuid it gets if it is published
  }

  /** `known` tells which local selection is which `s:<uuid>`. */
  read(known) { return finish(this.readSteps(known, this.adapter.getAllItemsFull())) }

  /** read() of these items, as the adapter nests them. May pause after each. */
  * readSteps(known, all) {
    let state = this.adapter._getState()
    let selections = new Map()
    for (let [key, k] of known) if (key.startsWith('selection ') && k.id != null) selections.set(Number(k.id), key.slice(10))
    let uuid = (kind, id) => {
      let at = `${kind} ${id}`
      if (!this.uuids.has(at)) this.uuids.set(at, `${this.tag}-${randomUUID()}`)
      return this.uuids.get(at)
    }

    let shared = new Map()
    let owned = []
    let items = new Map()
    let ids = new Map()
    let groups = {} // the photos of each item that has several
    let fields = (place, metadata, auto) => {
      for (let [prop, value] of Object.entries(metadata || {})) {
        if (prop === 'id' || !value || !value.text) continue
        shared.set(`field ${place} ${prop}`, {
          text: String(value.text), type: value.type || STRING, ...(prop === TITLE && auto.has(value.text) ? { auto: true } : {})
        })
      }
    }
    let written = (on, thing) => {
      for (let n of thing.note) owned.push({ kind: 'note', id: n['@id'], uuid: uuid('note', n['@id']), source: n.source, v: { on, html: n.html } })
      for (let t of thing.transcription) owned.push({ kind: 'transcription', id: t.id, uuid: uuid('transcription', t.id), v: { on, text: t.text || '', data: t.data || null } })
    }

    let isPause = pauses()
    for (let item of all) {
      if (isPause()) yield
      let photos = item.photo.filter(p => p.checksum && !items.has(photoName(p)))
      if (!photos.length) continue
      let names = [...new Set(photos.map(photoName))].sort()
      let [rep] = names
      let place = `i:${rep}`
      if (names.length > 1) groups[rep] = names
      let auto = new Set(photos.flatMap(p => { let f = (state.photos[p['@id']] || {}).filename; return [f, stem(f)] }))
      ids.set(place, item['@id'])
      fields(place, state.metadata[item['@id']], auto)
      for (let tag of item.tag) shared.set(`tag ${place} ${tag.name.toLowerCase()}`, { name: tag.name, color: tag.color })
      for (let l of item.lists) if (state.lists[l]) shared.set(`list ${place} ${state.lists[l].name}`, { name: state.lists[l].name })
      for (let p of photos) {
        items.set(photoName(p), rep)
        let on = `p:${photoName(p)}`
        ids.set(on, p['@id'])
        fields(on, p.metadata, auto)
        written(on, p)
        for (let s of p.selection) {
          let u = selections.get(s['@id']) || uuid('selection', s['@id'])
          ids.set(`s:${u}`, s['@id'])
          owned.push({ kind: 'selection', id: s['@id'], uuid: u, v: { on, x: s.x, y: s.y, width: s.width, height: s.height, angle: s.angle } })
          fields(`s:${u}`, s.metadata, auto)
          written(`s:${u}`, s)
        }
      }
    }
    return { shared, owned, items, ids, groups }
  }

  /** These ids now name something new, which needs a name of its own. */
  rename(things) { for (let at of things) this.uuids.delete(at) }

  /** The state's own object: another one means that something about the items changed. */
  items() { return this.adapter._getState().items }

  /**
   * How many items assign() should take. Tropy shows a tag it already has on one
   * item after another, and does nothing else until all have it: 10,000 items
   * stopped it for 6 s. A new tag, or a list, it shows on all of them at once.
   */
  mostAtOnce(kind, name) { return kind === 'tag' && this.adapter.findTag(name) ? TAGGED : Infinity }

  /** Give many items one tag, or put them in one list, with one command. */
  async assign(kind, v, itemIds) {
    if (kind === 'tag') {
      let tag = this.adapter.findTag(v.name)
      return tag ? this.adapter.addTags(itemIds, [tag.id]) : this.adapter.createTag({ ...v, items: itemIds })
    }
    let list = this.adapter.getAllLists().find(l => l.name === v.name)
    return this.adapter.addItemsToList(list ? list.id : (await this.adapter.createList(v)).id, itemIds)
  }

  /**
   * What one command can take away: `{ kind, name, id }`, an item from the tag
   * or list `name`, or `{ kind, id }`, a note or transcription. All of `things`
   * are of one kind, and one name. Rejects if it did not all go: ask isGone().
   */
  async takeAway(things) {
    let [{ kind, name }] = things
    let ids = things.map(t => t.id)
    if (kind === 'note' || kind === 'transcription') return this.remove(kind, ids)
    let from = this.named(kind, name)
    if (!from) return // it went, with all its items
    return kind === 'tag' ? this.adapter.removeTags(ids, [from.id]) : this.adapter.removeItemsFromList(from.id, ids)
  }

  /** Was it gone as takeAway() ended, with this error or none? The person may have put it back since. */
  isGone({ kind, name, id }, err) {
    if (kind === 'note') return !err || (!!err.kept && !err.kept.includes(Number(id)))
    if (kind === 'transcription') return this.digestThen(kind, id) === null
    let from = this.named(kind, name)
    let item = from && this.adapter.landedState().items[id]
    return !item || !(item[`${kind}s`] || []).includes(from.id)
  }

  /**
   * Must it go in a command of its own? A selected note: Tropy then selects the
   * next, which could be one that goes too. One of several transcriptions:
   * Tropy 1.18 chooses the next version to show, for one photo in a command.
   */
  goesAlone({ kind, id }) {
    if (kind === 'note') return this.adapter.isSelectedNote(id)
    if (kind !== 'transcription') return false
    let { photos, selections, transcriptions } = this.adapter._getState()
    let { parent } = transcriptions[id] || {}
    return ((photos[parent] || selections[parent] || {}).transcriptions || []).length > 1
  }

  named(kind, name) {
    return kind === 'tag' ? this.adapter.findTag(name) : this.adapter.getAllLists().find(l => l.name === name)
  }

  /** Is the thing still here, its field as read() found it (`v`, or nothing)? */
  isStill(id, prop, v) {
    let { items, photos, selections, metadata } = this.adapter._getState()
    let now = (metadata[id] || {})[prop]
    return !!(items[id] || photos[id] || selections[id]) && String((now && now.text) || '') === (v ? v.text : '')
  }

  /**
   * What a note, selection or transcription says at this moment (plan.js,
   * digest), or null if it is not here any more. Tropy's editor puts every key
   * in the store at once, except while an input method composes a word.
   */
  digestNow(kind, id) { return this.digestIn(this.adapter._getState(), kind, id) }

  /** The same, as our last command ended: what the person changed since is an edit of theirs. */
  digestThen(kind, id) { return this.digestIn(this.adapter.landedState(), kind, id) }

  digestIn(state, kind, id) {
    let { photos, selections, transcriptions } = state
    let lists = (things, parent) => parent && (parent[things] || []).includes(Number(id))
    if (kind === 'note') {
      let note = this.adapter.getNote(id, state)
      return note && digest(kind, { html: this.adapter.htmlOf(note) })
    }
    if (kind === 'transcription') {
      let t = transcriptions[id]
      return t && (lists('transcriptions', photos[t.parent]) || lists('transcriptions', selections[t.parent])) ? digest(kind, t) : null
    }
    let s = selections[id]
    let photo = s && photos[s.photo]
    return lists('selections', photo) ? digest(kind, { ...s, on: `p:${photoName(photo)}` }) : null
  }

  /** The selections on the photos of these names, as our last command ended: photo name → ids, in order. `names`: a Map or Set. */
  regionsOn(names) {
    let on = new Map()
    if (names.size) for (let p of Object.values(this.adapter.landedState().photos)) {
      if (p.checksum && names.has(photoName(p)) && !on.has(photoName(p))) on.set(photoName(p), p.selections || [])
    }
    return on
  }

  /** The notes and transcriptions on a selection now, as [kind, id]. */
  whatIsOn(id) {
    let { notes = [], transcriptions = [] } = this.adapter._getState().selections[id] || {}
    return [...notes.map(n => ['note', n]), ...transcriptions.map(t => ['transcription', t])]
  }

  /** `fields`: [{ id, prop, v }], in one command. Rejects when not all of them are saved. */
  setFields(fields) {
    let changes = {}
    for (let { id, prop, v } of fields) (changes[id] = changes[id] || {})[prop] = v || EMPTY
    return this.adapter.saveMetadata(changes)
  }

  isSet({ id, prop, v }) { return this.adapter.holds(id, prop, v || EMPTY, this.adapter.landedState()) }

  /** Make a note, selection or transcription; returns its id. `by`: who wrote it, if not us. */
  async create(kind, uuid, v, placeId, by) {
    let parent = v.on.startsWith('s:') ? { selection: placeId, photo: this.photoOf(placeId) } : { photo: placeId }
    switch (kind) {
      case 'note': return (await this.adapter.createNote({ ...parent, html: sanitizeHtml(v.html) + (by ? noteFooter(uuid, escapeHtml(nameOf(by))) : '') })).id
      case 'selection': return (await this.adapter.createSelection({ ...v, photo: placeId })).id
      case 'transcription': return (await this.adapter.createTranscription({ ...parent, text: v.text, data: v.data })).id
    }
  }

  photoOf(selection) { return this.adapter._getState().selections[selection].photo }

  /** `ids`: one selection, or many of the others. */
  remove(kind, ids) {
    switch (kind) {
      case 'note': return this.adapter.deleteNotes(ids)
      case 'selection': return this.adapter.deleteSelections(this.photoOf(ids[0]), ids)
      case 'transcription': return this.adapter.removeTranscriptions(ids)
    }
  }
}

module.exports = { Tropy }
