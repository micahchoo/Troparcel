'use strict'

const { OWNED, kindOf, placeOf } = require('./plan')
const { finish, pauses } = require('./slices')
const photoName = require('../photo-name')

/**
 * `known` (plan.js), which remembers what was set or deleted in it, by anyone.
 * Values are frozen: one changed in place would be a change that nobody sees.
 */
class Known extends Map {
  touched = new Set()

  set(key, k) {
    Object.freeze(k.v)
    if (this.touched) this.touched.add(key) // not yet, while Map's constructor fills it
    return super.set(key, Object.freeze(k))
  }

  delete(key) {
    this.touched.add(key)
    return super.delete(key)
  }
}

/**
 * Which part of a project a round must plan again.
 *
 * What plan() says about an item depends on nothing but that item: its
 * photos, and the entries that sit on them, here and in the members' files.
 * So where nothing changed since plan() last looked, and it then had nothing
 * to do and nothing to write down, it would say the same again.
 *
 * How each member groups the photos into items is the exception: it is
 * compared as a whole, and a split or a merge moves entries between items. When
 * any grouping changed, or mine is not in my file yet, everything is planned.
 * An item that someone groups otherwise for good is an item like any other.
 *
 * `links` says what belongs together: a photo (`p:<name>`, as places are
 * named in plan.js), the local items that have it (their ids), and the
 * entries on it (their keys). An entry on a selection hangs on the
 * selection's entry. A link stays until everything is planned again: one too
 * many plans a little more, one too few would miss a change.
 */
class Changed {
  static MOST = 1 / 4 // of a project; with more to plan than this, planning all of it costs less

  constructor(me) {
    this.me = me
    this.reset()
  }

  /** Next time, plan everything. */
  reset() {
    this.links = null
    this.linking = null // what still makes the links: linkAll()
    this.ids = new Map() // `<kind> <local id>` → the key of the entry that it is
    this.all = null // the adapter's items, when they were last planned…
    this.items = new Map() // …and each by its id
    this.files = new Map() // the others' files, by member, when they were last planned
    this.former = undefined // plan()'s: how my own file grouped the photos then
    this.isWritten = true // …and is that how they are grouped here?
    this.todo = new Set() // the keys of what plan() wanted done: until it is, plan() must say so again
  }

  /**
   * { keys, items, photos }: all that changed, and all that hangs together
   * with it. null: plan everything. `items` as the adapter nests them: the same
   * object if nothing in it changed.
   */
  part({ known, items, files, former }) {
    let others = files.filter(f => f.name !== this.me)
    if (!this.links || others.length !== this.files.size || !others.every(f => this.files.has(f.name))) return null
    if (!this.isWritten || !isSame(former, this.former) || others.some(f => !isSame(f.items, this.files.get(f.name).items))) return null
    if (this.linking) finish(this.linking) // no time for it since
    let from = new Set([...this.todo, ...known.touched])
    for (let key of from) this.linkEntry(key, known.get(key))
    if (items !== this.all) {
      let left = new Set(this.items.keys())
      for (let item of items) {
        let id = item['@id']
        left.delete(id)
        let was = this.items.get(id)
        if (was === item) continue
        if (isRegrouped(was, item)) return null
        this.linkItem(item, known)
        from.add(id)
      }
      for (let id of left) {
        if (isRegrouped(this.items.get(id))) return null
        from.add(id)
      }
    }
    for (let f of others) if (this.files.get(f.name) !== f) for (let node of this.newIn(f, this.files.get(f.name))) from.add(node)
    return from.size > (known.size + items.length) * Changed.MOST ? null : this.reach(from)
  }

  /** plan() has looked at `part` (null: at everything), and wants `ops` done. */
  planned(part, { known, items, files, former, ops, local, toWrite }) {
    let others = files.filter(f => f.name !== this.me)
    if (!part) {
      this.reset()
      this.links = new Map()
      this.linking = this.linkAll(new Map(known), items, others) // `known` as it is now: what is done next, part() links
    }
    // A selection that the settings keep apart is in no record, but what sits on it may be
    for (let e of local.owned) if (e.kind === 'selection') this.link(`selection ${e.uuid}`, nodeOf(e.v.on))
    if (items !== this.all) this.items = new Map(items.map(i => [i['@id'], i]))
    this.all = items
    this.files = new Map(others.map(f => [f.name, f]))
    this.former = former
    this.isWritten = !former || isSame(former, toWrite)
    this.todo = new Set(ops.map(op => op.key))
  }

  /**
   * All links there are. In a large project it takes long enough to be felt, and
   * nobody needs them before the next change: it may pause (slices.js), and
   * part() does the rest if it comes first.
   */
  * linkAll(known, items, others) {
    let isPause = pauses()
    for (let [key, k] of known) {
      if (isPause()) yield
      this.linkEntry(key, k)
    }
    for (let item of items) {
      if (isPause()) yield
      this.linkItem(item, known)
    }
    for (let f of others) {
      for (let key in f.entries) {
        if (isPause()) yield
        let k = known.get(key)
        let { v } = f.entries[key]
        if (!k || (v && v.on !== k.on)) this.linkEntry(key, f.entries[key]) // most are known, and linked
      }
      for (let photo in f.items) this.linkGroup(photo, f.items[photo])
    }
    this.linking = null
  }

  /** What is not the same in `file` as in the version `before` it. */
  * newIn(file, before) {
    for (let key in file.entries) {
      let e = file.entries[key]
      let was = before.entries[key]
      if (was && was.at === e.at && isSame(was.v, e.v)) continue
      this.linkEntry(key, e)
      yield key
    }
    for (let key in before.entries) if (!(key in file.entries)) yield key
  }

  /** The photos of one item, at another member. */
  linkGroup(photo, photos = []) { for (let other of photos) this.link(`p:${photo}`, `p:${other}`) }

  /** An entry of `known` or of a file: where it sits, in each version we have of it. */
  linkEntry(key, { v, on, coming, id } = {}) {
    if (!OWNED.includes(kindOf(key))) {
      if (kindOf(key) !== 'item') this.linkTo(nodeOf(placeOf(key)), key) // its key says the place: reach()
      return
    }
    for (let place of new Set([on, v && v.on, coming && coming.on])) if (place) this.link(key, nodeOf(place))
    if (id != null) this.ids.set(`${kindOf(key)} ${id}`, key)
  }

  linkItem(item, known) {
    let id = item['@id']
    let photos = new Set(item.photo.filter(p => p.checksum).map(p => `p:${photoName(p)}`))
    for (let photo of photos) this.link(id, photo)
    // An id can be used again, on another photo; a note can be pasted there, with its footer
    let own = (kind, thing, source) => {
      let key = this.ids.get(`${kind} ${thing}`)
      let k = key && known.get(key)
      if (key && !(k && photos.has(k.on))) this.link(id, key)
      if (source && `${kind} ${source}` !== key) this.link(id, `${kind} ${source}`)
    }
    let written = thing => {
      for (let n of thing.note) own('note', n['@id'], n.source)
      for (let t of thing.transcription) own('transcription', t.id)
    }
    for (let p of item.photo) {
      written(p)
      for (let s of p.selection) {
        own('selection', s['@id'])
        written(s)
      }
    }
  }

  link(a, b) {
    this.linkTo(a, b)
    this.linkTo(b, a)
  }

  /** One neighbour is kept bare: a large project has tens of thousands of nodes, and most have one or two. */
  linkTo(a, b) {
    let to = this.links.get(a)
    if (to === undefined) this.links.set(a, b)
    else if (to instanceof Set) to.add(b)
    else if (to !== b) this.links.set(a, new Set([to, b]))
  }

  reach(from) {
    let keys = new Set(), items = [], photos = new Set()
    let seen = new Set(from)
    for (let node of seen) { // it grows while we walk it
      if (typeof node === 'number') items.push(node)
      else if (node.startsWith('p:')) photos.add(node.slice(2))
      else {
        keys.add(node)
        if (!OWNED.includes(kindOf(node)) && kindOf(node) !== 'item') seen.add(nodeOf(placeOf(node)))
      }
      let next = this.links.get(node)
      if (next instanceof Set) for (let one of next) seen.add(one)
      else if (next !== undefined) seen.add(next)
    }
    return { keys, items: items.sort((a, b) => a - b), photos }
  }
}

const nodeOf = place => place.startsWith('s:') ? `selection ${place.slice(2)}` : `p:${place.slice(2)}`

const namesOf = item => item.photo.filter(p => p.checksum).map(photoName).sort().join()

/** Was the item (then, now) split, merged, or given another photo? A new or deleted item of one photo regroups nothing. */
function isRegrouped(was, now) {
  if (was && now) return namesOf(was) !== namesOf(now)
  return (was || now).photo.length > 1
}

/** Do two values made of JSON say the same? */
function isSame(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  let left = 0
  for (let _ in b) left++ // no lists of names: a file has tens of thousands of values
  for (let name in a) {
    if (!Object.hasOwn(b, name) || !isSame(a[name], b[name])) return false
    left--
  }
  return left === 0
}

module.exports = { Changed, Known, isSame }
