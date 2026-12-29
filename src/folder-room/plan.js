'use strict'

/**
 * What to do so that one Tropy and the group agree. A pure function: no
 * Tropy, no files, no clock.
 *
 * Everything a group shares is an ENTRY, a key and a value:
 *
 *   field  <place> <property>   { text, type }        anyone may change it
 *   tag    <place> <name>       { name, color }       anyone may change it
 *   list   <place> <name>       { name }              anyone may change it
 *   note          <uuid>        { on, html }          only its author
 *   selection     <uuid>        { on, x, y, width, height, angle }
 *   transcription <uuid>        { on, text, data }
 *   item          <checksum>    { template, photos }  only if photos are shared (photos.js)
 *
 * A PLACE is what an entry is about, named by a photo's checksum because
 * Tropy's ids differ on every computer: `i:<md5>` the item holding that
 * photo, `p:<md5>` the photo, `s:<uuid>` a selection.
 *
 * Each member writes one file: the entries they were the last to change.
 * plan() compares three things: `local` (Tropy now), `known` (what this
 * computer and the group last agreed on) and `files` (what each member says).
 */

const OWNED = ['selection', 'note', 'transcription'] // selections first: the others sit on them
const kindOf = key => key.slice(0, key.indexOf(' '))
const placeOf = key => key.split(' ', 2)[1]

function digest(kind, v) {
  if (v == null) return ''
  switch (kind) {
    case 'field': return `${v.text}|${v.type}`
    case 'tag':
    case 'list': return 'on'
    case 'note': return v.html
    case 'selection': return [v.on, v.x, v.y, v.width, v.height, v.angle || 0].join()
    case 'transcription': return JSON.stringify([v.text || '', v.data || null])
    case 'item': return 'here'
    default: throw new Error(`unknown kind ${kind}`)
  }
}

const plain = html => String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

/** A member's name: their id is `<name>~<project>`, one per project they share. */
const nameOf = id => id.replace(/~[^~]*$/, '')

/** Same thing made on two computers, or received here before our record was lost. */
function sameThing(kind, mine, theirs, by) {
  if (mine.on !== theirs.on) return false
  if (kind !== 'note') return digest(kind, mine) === digest(kind, theirs)
  let a = plain(mine.html)
  let b = plain(theirs.html)
  return a === b || a === `${b} — ${nameOf(by)}`
}

/**
 * @param me      this member's id
 * @param local   { shared: Map key → value, owned: [{ kind, id, v }], items: Map checksum → rep }
 *                `rep` is the checksum that stands for the item: its smallest.
 *                An owned entry's `source` is the uuid in a received note's
 *                footer: someone else wrote it, whatever our record says.
 * @param known   Map key → { by, at, seen, src, id?, on?, v? }
 *                seen/src: digests of the value as Tropy holds it / as its author
 *                wrote it. v: only on my own entries, and what my file holds.
 *                parked: mine, but not in this Tropy (yet): kept in my file.
 * @param files   [{ name, entries: { key: { at, v } }, items: { rep: [checksum] } }]
 * @param restore my own file may hold work this computer has no record of: bring it back
 * @param shareDeletions  false: what I delete stays in my file, so others keep it
 * @returns { known, ops, differences, waiting }
 */
function plan({ me, local, known: before, files, restore = false, shareDeletions = true }) {
  let known = new Map()
  let ops = []
  let differences = []
  let waiting = new Set()

  // An item is found by any of its photos, so adding, merging or splitting
  // photos never loses it. Rename every i: place to the item's current one.
  let canon = (key, items = {}) => {
    let place = placeOf(key)
    if (!place.startsWith('i:')) return key
    let photo = place.slice(2)
    let rep = [photo, ...(items[photo] || [])].map(p => local.items.get(p)).find(Boolean)
    return rep ? key.replace(place, `i:${rep}`) : key
  }
  let parked = {}
  for (let [key, k] of before) {
    if (k.parked) { parked[key] = { at: k.at, v: k.v }; continue }
    let c = canon(key)
    if (!known.has(c) || known.get(c).at < k.at) known.set(c, k)
  }
  /** Mine, and not in this Tropy: it must stay in my file, or others would delete it. */
  let park = (key, r) => { if (r && r.by === me && !known.has(key)) known.set(key, { by: me, at: r.at, v: r.v, parked: true }) }

  let mine = (key, at, v, more) => {
    let d = digest(kindOf(key), v)
    known.set(key, { by: me, at, v, seen: d, src: d, ...more })
  }

  let theirs = new Map() // key → the latest { at, v, by }
  let authors = new Set()
  let said = files.filter(f => f.name !== me || restore)
  for (let { name, entries, items } of [...said, { name: me, entries: parked }]) {
    authors.add(name)
    for (let [raw, e] of Object.entries(entries)) {
      let key = canon(raw, items)
      let now = theirs.get(key)
      if (!now || e.at > now.at || (e.at === now.at && name > now.by)) theirs.set(key, { ...e, by: name })
    }
  }

  let knownIds = new Map()
  for (let [key, k] of known) if (k.id != null) knownIds.set(`${kindOf(key)} ${k.id}`, key)

  let here = new Map(local.owned.map(e => [`${e.kind} ${e.id}`, e]))
  let live = key => { let k = known.get(key); return k && k.id != null && here.has(`${kindOf(key)} ${k.id}`) }
  /** 'here', 'gone' (deleted from a photo that is here) or 'absent' (no such photo). */
  let placeState = place => {
    if (place.startsWith('s:')) {
      let key = `selection ${place.slice(2)}`
      if (live(key)) return 'here'
      let k = known.get(key)
      return k ? (placeState(k.on) === 'absent' ? 'absent' : 'gone') : (theirs.has(key) ? 'absent' : 'gone')
    }
    return local.items.has(place.slice(2)) ? 'here' : 'absent'
  }

  // --- What anyone may change: the latest change wins; a tie is shown, not settled
  let shared = new Set([...known.keys(), ...local.shared.keys(), ...theirs.keys()].filter(k => !OWNED.includes(kindOf(k)) && kindOf(k) !== 'item'))
  for (let key of shared) {
    if (placeState(placeOf(key)) !== 'here') {
      if (theirs.has(key)) { waiting.add(placeOf(key)); park(key, theirs.get(key)) }
      continue
    }
    let kind = kindOf(key)
    let k = known.get(key)
    let r = theirs.get(key)
    let v = local.shared.get(key) || null
    // Tropy fills in a title from the file name. Nobody said that; ignore it.
    if (v && v.auto && !k) v = null
    let now = digest(kind, v)
    let edited = k ? now !== k.seen : v !== null
    if (!v && kind !== 'field' && !shareDeletions) edited = false
    let tie = r && k && r.at === k.at && digest(kind, r.v) !== k.src
    let ahead = r && (!k || r.at > k.at)

    if (ahead && now === digest(kind, r.v)) known.set(key, { by: r.by, at: r.at, seen: now, src: now, ...(r.by === me ? { v: r.v } : {}) })
    else if (ahead && !edited) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at })
    else if (edited) mine(key, ahead || tie ? r.at + (r.by === me ? 1 : 0) : (k ? k.at : 0) + 1, v && { ...v, auto: undefined })
    // The two who tie each keep their own; everyone else follows the same one of them.
    // A tie with my own file is another computer of mine: follow it.
    else if (tie && (k.by !== me || r.by === me)) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at })
    else if (tie && kind !== 'field' && r.v && !v) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at }) // adding beats removing

    let after = known.get(key)
    if (kind === 'field' && r && r.by !== me && after && after.by === me && r.at === after.at && digest(kind, r.v) !== after.src) {
      differences.push({ key, mine: v && v.text, theirs: r.v && r.v.text, by: r.by, at: r.at })
    }
  }

  // --- What only its author changes
  let unclaimed = local.owned.filter(e => !knownIds.has(`${e.kind} ${e.id}`))
  for (let kind of OWNED) {
    for (let [key, r] of theirs) {
      if (kindOf(key) !== kind || r.v == null) continue
      let k = known.get(key)
      if (k) {
        let e = here.get(`${kind} ${k.id}`)
        // Changed here, or deleted here: that is this person's own affair.
        if (e && digest(kind, r.v) !== k.src && digest(kind, e.v) === k.seen) {
          ops.push({ do: 'replace', key, id: k.id, v: r.v, by: r.by, at: r.at })
        }
        continue
      }
      let state = placeState(r.v.on)
      if (state === 'absent') {
        // It may sit on a selection that this same round creates
        if (r.v.on.startsWith('s:') && ops.some(o => o.do === 'create' && o.key === `selection ${r.v.on.slice(2)}`)) {
          ops.push({ do: 'create', key, v: r.v, by: r.by, at: r.at })
        } else { waiting.add(r.v.on); park(key, r) }
        continue
      }
      if (state === 'gone') continue
      let uuid = key.slice(kind.length + 1)
      let i = unclaimed.findIndex(e => e.kind === kind && e.source === uuid)
      if (i < 0) i = unclaimed.findIndex(e => e.kind === kind && sameThing(kind, e.v, r.v, r.by))
      if (i >= 0) {
        let [e] = unclaimed.splice(i, 1)
        known.set(key, {
          by: r.by, at: r.at, id: e.id, on: r.v.on, seen: digest(kind, e.v), src: digest(kind, r.v), ...(r.by === me ? { v: r.v } : {})
        })
      } else ops.push({ do: 'create', key, v: r.v, by: r.by, at: r.at })
    }

    for (let [key, k] of [...known]) {
      if (kindOf(key) !== kind) continue
      let e = here.get(`${kind} ${k.id}`)
      if (k.parked) continue
      if (k.by === me) {
        if (e && digest(kind, e.v) !== k.seen) mine(key, k.at + 1, e.v, { id: k.id, on: e.v.on })
        else if (!e && shareDeletions && placeState(k.on) !== 'absent') known.delete(key)
      } else if (!theirs.has(key) && authors.has(k.by)) {
        // Its author's file no longer holds it: they deleted it.
        let mineOnIt = kind === 'selection' && [...known].some(([, o]) => o.by === me && o.on === `s:${key.slice(10)}`)
        if (!e) known.delete(key)
        else if (digest(kind, e.v) === k.seen && !mineOnIt) ops.push({ do: 'delete', key, id: k.id, by: k.by })
      }
    }

    for (let e of unclaimed.filter(e => e.kind === kind && !e.source)) {
      if (kind === 'note' && !plain(e.v.html)) continue
      if (kind === 'transcription' && !e.v.text && !e.v.data) continue
      // `on` names a local selection until that selection has its uuid
      mine(`${kind} ${e.uuid}`, 1, e.v, { id: e.id, on: e.v.on })
    }
  }

  for (let op of ops) park(op.key, op) // until it is done
  return { known, ops, differences, waiting }
}

/** The file this member publishes: the entries they were the last to change. */
function fileOf(me, known) {
  let entries = {}
  for (let [key, k] of [...known].sort(([a], [b]) => a < b ? -1 : 1)) if (k.by === me) entries[key] = { at: k.at, v: k.v }
  return entries
}

module.exports = { plan, fileOf, digest, kindOf, placeOf, nameOf }
