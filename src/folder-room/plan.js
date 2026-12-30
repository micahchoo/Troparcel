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
 * photo, `p:<md5>` the photo (`p:<md5>.<page>`: a PDF's later pages),
 * `s:<uuid>` a selection.
 *
 * Each member writes one file: the entries they were the last to change.
 * plan() compares three things: `local` (Tropy now), `known` (what this
 * computer and the group last agreed on) and `files` (what each member says).
 */

const { finish, pauses } = require('./slices')

// An entry's number may not pass this, or one bad number would shut out
// everyone who corrects it. Two entries at the limit are a tie.
const MAX_AT = 2 ** 48
const after = at => Math.min(at + 1, MAX_AT)

// `gone`, of a note Tropy took from the window and not from its database: it is back when Tropy opens again
const HIDDEN = 'hidden'

const OWNED = ['selection', 'note', 'transcription'] // selections first: the others sit on them
const kindOf = key => key.slice(0, key.indexOf(' '))
const placeOf = key => key.split(' ', 2)[1]
/** The photo that names the item a field, tag or list is on, or null. */
function itemPhoto(key) {
  let at = key.indexOf(' ') + 1
  return key.startsWith('i:', at) ? key.slice(at + 2, key.indexOf(' ', at)) : null
}
/** The same field, tag or list, on another item. */
const onItem = (key, photo) => key.replace(placeOf(key), `i:${photo}`)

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

const plain = html => String(html).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()

/** A member's name: their id is `<name>~<project>`, one per project they share. */
const nameOf = id => id.replace(/~[^~]*$/, '')

/**
 * Same thing made on two computers, or received here before our record was lost?
 * One thing is compared with many, so what it says is read once.
 */
function comparer() {
  let read = new Map()
  let content = (kind, v) => {
    if (!read.has(v)) read.set(v, kind === 'note' ? plain(v.html) : digest(kind, v))
    return read.get(v)
  }
  return (kind, mine, theirs, by) => {
    if (mine.on !== theirs.on) return false
    let a = content(kind, mine)
    let b = content(kind, theirs)
    return a === b || (kind === 'note' && a.length > b.length && a === `${b} — ${nameOf(by)}`)
  }
}

/** Finds the first of `things` under a key that is still `left`, without looking at them all. */
function finder(things, left, keyOf) {
  let lists = new Map()
  for (let e of things) {
    let list = lists.get(keyOf(e))
    if (list) list.push(e); else lists.set(keyOf(e), [e])
  }
  return (key, fits = () => true) => (lists.get(key) || []).find(e => left.has(e) && fits(e))
}

/**
 * Once a project is pruned, a new note can get a deleted one's id. So: what was missing
 * and is back unchanged was undeleted; anything else under its id is new. A HIDDEN
 * note never left the database: whatever it says now, it is the same one.
 * @returns the local things, `<kind> <id>`, that our record was wrong about
 */
function recognise(known, local) {
  let here = new Map(local.owned.map(e => [`${e.kind} ${e.id}`, e]))
  let strangers = []
  for (let [key, k] of known) {
    if (k.id == null || k.parked || k.coming) continue
    let at = `${kindOf(key)} ${k.id}`
    let e = here.get(at)
    if (!e) {
      // With its photo gone too, nobody deleted this one
      if (!k.gone && (k.on.startsWith('s:') || local.items.has(k.on.slice(2)))) known.set(key, { ...k, gone: true })
    } else if (k.gone) {
      let { gone, ...back } = k
      let same = k.gone === HIDDEN || (e.v.on === k.on && digest(e.kind, e.v) === k.seen)
      known.set(key, same ? back : { ...back, id: null })
      if (!same) strangers.push(at)
    }
  }
  return strangers
}

/**
 * After a lost record, a selection here has a new uuid, and what sits on it
 * would look like something else than what the files say. So selections are
 * found again before anything is read on them.
 * @returns whether `known` has more of them now
 */
function findSelections(known, local, files) {
  let ids = new Set([...known].map(([key, k]) => `${kindOf(key)} ${k.id}`))
  let free = new Set(local.owned.filter(e => e.kind === 'selection' && !ids.has(`selection ${e.id}`)))
  if (!free.size) return false
  let same = finder(free, free, e => digest('selection', e.v))
  let before = free.size
  for (let { name, me, entries } of files) {
    for (let [key, { at, v }] of Object.entries(entries)) {
      if (kindOf(key) !== 'selection' || !v || known.has(key)) continue
      let src = digest('selection', v)
      let e = same(src)
      if (!e) continue
      free.delete(e)
      known.set(key, { by: name, at, id: e.id, on: v.on, seen: src, src, ...(me ? { v } : {}) })
    }
  }
  return free.size < before
}

/**
 * Tropy may close while something is being made in it, before its id is written
 * down. Taken for new, it would get no later change of its author's, or go out
 * as this person's own work. So: look what became of it.
 */
function arrived(known, local) {
  if (![...known.values()].some(k => k.coming)) return known
  let ids = new Map([...known].map(([key, k]) => [`${kindOf(key)} ${k.id}`, key]))
  let here = new Map(local.owned.map(e => [`${e.kind} ${e.id}`, e]))
  let position = new Map([...here.keys()].map((at, i) => [at, i]))
  let free = new Set(local.owned.filter(e => !ids.has(`${e.kind} ${e.id}`)))
  let bySource = finder([...free].filter(e => e.source), free, e => `${e.kind} ${e.source}`)
  let byPlace = finder(free, free, e => `${e.kind} ${e.v.on}`)
  let sameThing = comparer()
  let result = new Map()
  for (let [key, { coming, ...k }] of known) {
    let kind = kindOf(key)
    let at = `${kind} ${k.id}`
    if (!coming || k.gone === HIDDEN) { result.set(key, k); continue }
    if (here.has(at) && ids.get(at) === key) {
      // Only a region is changed in place: is that done, or was it not begun?
      let now = digest(kind, here.get(at).v)
      result.set(key, kind === 'selection' && now === digest(kind, coming) ? { ...k, on: coming.on, seen: now, src: now } : k)
      continue
    }
    let [made] = [bySource(key), byPlace(`${kind} ${coming.on}`, e => sameThing(kind, e.v, coming, k.by))].filter(Boolean)
      .sort((a, b) => position.get(`${kind} ${a.id}`) - position.get(`${kind} ${b.id}`)) // the first in Tropy
    if (made) {
      free.delete(made)
      result.set(key, { ...k, id: made.id, on: coming.on, seen: digest(kind, made.v), src: digest(kind, coming) })
    } // else the old one is gone and the new one was not made: make it
  }
  return result
}

/**
 * How a member groups the photos: Map photo → a name for their item. A photo
 * that has a field, tag or list there (`keys`), and is named in no group, is alone.
 */
function groupingOf(keys, items) {
  let groups = new Map(Object.entries(items).flatMap(([rep, photos]) => photos.map(photo => [photo, rep])))
  for (let key of keys) {
    let photo = itemPhoto(key)
    if (photo && !groups.has(photo)) groups.set(photo, photo)
  }
  return groups
}

/**
 * The items here whose photos that member groups otherwise: what they say of an
 * item is about another thing. A photo they do not name tells nothing.
 */
function apartFrom(groups, items) {
  let apart = new Set()
  let mine = new Map() // their item → mine
  let their = new Map() // my item → theirs
  for (let [photo, group] of groups) {
    let rep = items.get(photo)
    if (!rep) continue
    let other = mine.get(group) || rep
    if (other !== rep) apart.add(other).add(rep)
    if ((their.get(rep) || group) !== group) apart.add(rep)
    mine.set(group, other)
    their.set(rep, group)
  }
  return apart
}

/** In most rounds no item was regrouped, and a large project has tens of thousands of keys to look at. */
function isRegrouped(known, local, former) {
  for (let [rep, photos] of Object.entries(former || {})) {
    if (photos.some(p => (local.items.get(p) || rep) !== rep)) return true
  }
  for (let [rep, photos] of Object.entries(former ? local.groups : {})) {
    let was = former[rep] || [rep] // both are sorted
    if (photos.length !== was.length || photos.some((p, i) => p !== was[i])) return true
  }
  for (let key of known.keys()) {
    let photo = itemPhoto(key)
    if (!photo) continue
    let rep = local.items.get(photo)
    if (rep ? rep !== photo : former && former[photo]) return true
    if ((local.shared.get(key) || {}).auto) return true // it may have come with a photo
  }
  return false
}

/**
 * What is known, under the items as they are now. `former`: how my photos were
 * grouped when that was decided.
 * @returns { known, joined }  joined: the items whose photos were in several
 */
function regroup({ me, known, local, former, canon }) {
  let joined = new Set()
  if (!isRegrouped(known, local, former)) return { known, joined }
  let found = new Map() // key → [{ k, moved }]
  let add = (key, k, moved) => {
    let list = found.get(key)
    if (list) list.push({ k, moved }); else found.set(key, [{ k, moved }])
  }
  let changed = new Set() // the items that were split, or merged from several with something known
  let named = new Map() // item → the photo that named it
  for (let [key, k] of known) {
    let now = canon(key, former)
    add(now, k, now !== key)
    let item = itemPhoto(now)
    if (item && named.has(item) && named.get(item) !== itemPhoto(key)) changed.add(item)
    named.set(item, itemPhoto(key))
  }
  let parts = new Map() // the photo that named an item → what was split from it
  for (let [rep, photos] of Object.entries(former || {})) {
    let [first, ...others] = new Set([rep, ...photos].map(p => local.items.get(p)).filter(Boolean))
    if (!others.length) continue
    parts.set(rep, others)
    for (let item of [first, ...others]) changed.add(item)
  }
  if (parts.size) {
    let placed = new Set([...found.keys()].map(itemPhoto))
    for (let [key, k] of known) {
      for (let part of parts.get(itemPhoto(key)) || []) {
        if (placed.has(part)) continue
        // Nobody typed the copy: it gets the lowest number, so that it replaces nothing
        add(onItem(key, part), { ...k, at: 1 }, true)
      }
    }
  }
  let groups = groupingOf([], former || {})
  let from = new Map() // item → a group its photos were in
  for (let [photo, item] of former ? local.items : []) {
    let group = groups.get(photo) || photo
    if ((from.get(item) || group) !== group) joined.add(item)
    from.set(item, group)
  }
  let result = new Map()
  for (let [key, list] of found) {
    let isChanged = changed.has(itemPhoto(key))
    let v = local.shared.get(key)
    let now = isChanged || list[0].moved || list.length > 1 || (v && v.auto) ? digest(kindOf(key), v) : null
    // Of several that are one item now, the one Tropy shows: another would make it look like an edit
    let shown = list.filter(({ k }) => k.seen === now)
    if (now !== null && !shown.length && v && v.auto && itemPhoto(key) && (list.every(e => e.moved) || joined.has(itemPhoto(key)))) continue // the file-name title came with a photo
    let [{ k }] = (shown.length ? shown : list).sort((a, b) => b.k.at - a.k.at)
    // Its author said it of the item as it was, and may say it of none like this one: from now on I do
    if (isChanged && shown.length) k = { ...k, by: me, v: v ? { ...v, auto: undefined } : null, src: k.seen }
    result.set(key, k)
  }
  return { known: result, joined }
}

/**
 * @param me      this member's id
 * @param local   { shared: Map key → value, owned: [{ kind, id, v }], items: Map checksum → rep, groups: { rep: [checksum] } }
 *                `rep` is the checksum that stands for the item: its smallest. groups: only items with several.
 *                An owned entry's `source` is the uuid in a received note's
 *                footer: someone else wrote it, whatever our record says.
 * @param known   Map key → { by, at, seen, src, id?, on?, v? }
 *                seen/src: digests of the value as Tropy holds it / as its author
 *                wrote it. v: only on my own entries, and what my file holds.
 *                parked: mine, but not in this Tropy (yet): kept in my file.
 *                gone: deleted here (recognise), or HIDDEN: Tropy failed to delete it.
 *                coming: the version that was being made here when we last wrote
 *                this down (arrived).
 * @param files   [{ name, entries: { key: { at, v } }, items: { rep: [checksum] } }]
 * @param former  how my photos were grouped when `known` was decided: { rep: [checksum] }
 * @param restore my own file may hold work this computer has no record of: bring it back
 * @param old     this Tropy project is older than what the group knows (put back from
 *                a backup): where they differ, the group is right
 * @param shareDeletions  false: what I delete stays in my file, so others keep it
 * @returns { known, ops, differences, waiting, apart, skipped }
 *                apart: [{ place, by }], the items that a member groups otherwise
 *                skipped: { key: { at, v } } of my own file, on such an item
 */
const plan = what => finish(planSteps(what))

/** plan(), which may pause (slices.js): in a large project it takes long enough to be felt. */
function* planSteps({ me, local, known: before, files, former, restore = false, old = false, shareDeletions = true }) {
  let isPause = pauses()
  let known = new Map()
  let ops = []
  let differences = []
  let waiting = new Set()

  // An item is found by any of its photos, so adding or removing
  // photos never loses it. Rename every i: place to the item's current one.
  let canon = (key, items = {}) => {
    let photo = itemPhoto(key)
    if (!photo) return key
    let rep = local.items.get(photo) || (items[photo] || []).map(p => local.items.get(p)).find(Boolean)
    return rep && rep !== photo ? onItem(key, rep) : key
  }
  let parked = {}
  for (let [key, k] of arrived(before, local)) {
    if (isPause()) yield
    if (k.parked) parked[key] = { at: k.at, v: k.v }
    else known.set(key, k)
  }
  let regrouped = regroup({ me, known, local, former, canon })
  let { joined } = regrouped
  known = regrouped.known
  /** Mine, and not in this Tropy: it must stay in my file, or others would delete it. */
  let park = (key, r) => { if (r && r.by === me && !known.has(key)) known.set(key, { by: me, at: r.at, v: r.v, on: r.v ? r.v.on : undefined, parked: true }) }

  let mine = (key, at, v, more) => {
    let d = digest(kindOf(key), v)
    known.set(key, { by: me, at, v, seen: d, src: d, ...more })
  }

  let theirs = new Map() // key → the latest { at, v, by }
  let authors = new Set()
  let said = files.filter(f => f.name !== me || restore)
  let apart = []
  let skipped = {}
  let highest = new Map() // key → the highest number that was skipped
  let groupsOf = new Map() // member → how they group the photos
  let itemsBy = new Map(files.map(f => [f.name, f.items || {}]))
  let lowered = new Set() // what its author now says with a lower number: they split or merged the item meanwhile
  for (let { name, entries, items = {} } of [...said, { name: me, entries: parked }]) {
    authors.add(name)
    let groups = entries === parked ? new Map() : groupingOf(Object.keys(entries), items)
    let others = apartFrom(groups, local.items)
    if (joined.size) groupsOf.set(name, groups)
    if (name !== me) for (let rep of others) apart.push({ place: `i:${rep}`, by: name })
    for (let [raw, e] of Object.entries(entries)) {
      if (isPause()) yield
      let key = canon(raw, items)
      if (others.size && others.has(itemPhoto(key))) {
        if (name === me) skipped[raw] = e
        let photo = itemPhoto(raw)
        for (let rep of new Set([photo, ...(items[photo] || [])].map(p => local.items.get(p)))) {
          let at = rep && onItem(raw, rep)
          if (rep && e.at > (highest.get(at) || 0)) highest.set(at, e.at)
        }
        continue
      }
      let k = known.get(key)
      if (k && k.by === name && e.at < k.at) lowered.add(key)
      let now = theirs.get(key)
      // Everyone must see the same one of those that tie; a tag someone adds beats one that others remove
      let wins = now && (kindOf(key) === 'field' || !e.v === !now.v ? name > now.by : !!e.v)
      if (!now || e.at > now.at || (e.at === now.at && wins)) theirs.set(key, { ...e, by: name })
    }
  }

  let knownIds = new Map()
  for (let [key, k] of known) if (k.id != null) knownIds.set(`${kindOf(key)} ${k.id}`, key)

  let here = new Map(local.owned.map(e => [`${e.kind} ${e.id}`, e]))
  // Drawn here since the last round: known at the end of this one, and what is said on it goes out with it
  let drawn = new Set(local.owned.filter(e => e.kind === 'selection' && !knownIds.has(`selection ${e.id}`)).map(e => e.uuid))
  let live = key => { let k = known.get(key); return k && k.id != null && here.has(`${kindOf(key)} ${k.id}`) }
  /** 'here', 'gone' (deleted from a photo that is here) or 'absent' (no such photo). */
  let placeState = place => {
    if (place.startsWith('s:')) {
      let key = `selection ${place.slice(2)}`
      if (live(key) || drawn.has(place.slice(2))) return 'here'
      let k = known.get(key)
      return k ? (placeState(k.on) === 'absent' ? 'absent' : 'gone') : (theirs.has(key) ? 'absent' : 'gone')
    }
    return local.items.has(place.slice(2)) ? 'here' : 'absent'
  }

  /** Does their file name all photos of my item as one item? */
  let hasWhole = (name, rep) => {
    let groups = groupsOf.get(name)
    return groups.has(rep) && local.groups[rep].every(p => groups.get(p) === groups.get(rep))
  }

  /** Does their file name my item, with the same photos? Then it says all they say of it. */
  let isNamedAlike = (name, rep) => {
    let photos = (itemsBy.get(name) || {})[rep]
    return !!photos && photos.join() === (local.groups[rep] || [rep]).join()
  }

  // --- What anyone may change: the latest change wins; a tie is shown, not settled
  let shared = new Set([...known.keys(), ...local.shared.keys(), ...theirs.keys()].filter(k => !OWNED.includes(kindOf(k)) && kindOf(k) !== 'item'))
  for (let key of shared) {
    if (isPause()) yield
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
    // Its author left what they said, or will when they merge as I did. If nobody said it, they and I would differ, and never be told
    let isJoined = joined.size > 0 && joined.has(itemPhoto(key))
    let isSaid = r && k && (r.at > k.at || (r.at === k.at && !(isJoined && digest(kind, r.v) === k.src && !hasWhole(r.by, itemPhoto(key)))))
    if (k && k.by !== me && now === k.seen && !isSaid && (lowered.has(key) || isJoined || isNamedAlike(k.by, itemPhoto(key)))) {
      known.set(key, k = { ...k, by: me, v: v && { ...v, auto: undefined }, src: k.seen })
    }
    let edited = k ? now !== k.seen : v !== null && !(old && r)
    if (!v && kind !== 'field' && !shareDeletions) edited = false
    let tie = r && k && r.at === k.at && digest(kind, r.v) !== k.src
    let ahead = r && (!k || r.at > k.at)

    if (ahead && now === digest(kind, r.v)) known.set(key, { by: r.by, at: r.at, seen: now, src: now, ...(r.by === me ? { v: r.v } : {}) })
    else if (ahead && !edited) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at })
    else if (edited) {
      // Later than what those apart say too: who groups the photos alike again gets the latest.
      // Without `former`, a value seen first may be an old one
      let last = Math.max(k ? k.at : 0, (former && highest.get(key)) || 0)
      let at = ahead || tie ? (r.by === me ? after(r.at) : r.at) : after(last)
      // I took it off, and someone put it on with the same number: adding beats removing. Now, for no other round may come
      if (kind !== 'field' && !v && r && r.v && r.by !== me && r.at === at) ops.push({ do: 'set', key, v: r.v, by: r.by, at })
      else mine(key, at, v && { ...v, auto: undefined })
    }
    // The two who tie each keep their own; everyone else follows the same one of them.
    // A tie with my own file is another computer of mine: follow it.
    else if (tie && (k.by !== me || r.by === me)) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at })
    else if (tie && kind !== 'field' && r.v && !v) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at }) // adding beats removing

    let kept = known.get(key)
    if (kind === 'field' && r && r.by !== me && kept && kept.by === me && r.at === kept.at && digest(kind, r.v) !== kept.src) {
      differences.push({ key, mine: v && v.text, theirs: r.v && r.v.text, v: r.v, by: r.by, at: r.at })
    }
  }

  // --- What only its author changes
  // A joining project may hold tens of thousands of these, and Tropy's window
  // waits for this: look things up, never search through all of them.
  let unclaimed = new Set(local.owned.filter(e => !knownIds.has(`${e.kind} ${e.id}`)))
  let bySource = finder([...unclaimed].filter(e => e.source), unclaimed, e => `${e.kind} ${e.source}`)
  let byPlace = finder(unclaimed, unclaimed, e => `${e.kind} ${e.v.on}`)
  let sameThing = comparer()
  let created = new Set() // the selections this round creates
  let create = (key, r) => {
    ops.push({ do: 'create', key, v: r.v, by: r.by, at: r.at })
    if (kindOf(key) === 'selection') created.add(`s:${key.slice(10)}`)
  }
  let places = null // where my notes and transcriptions sit, and others' that I changed; most rounds never ask
  let holdsMine = place => {
    if (!places) {
      let isMine = e => {
        let k = known.get(knownIds.get(`${e.kind} ${e.id}`))
        return k ? digest(e.kind, e.v) !== k.seen : !e.source // written since the last round
      }
      places = new Set([...[...known.values()].filter(k => k.by === me), ...local.owned.filter(isMine).map(e => e.v)].map(k => k.on))
    }
    return places.has(place)
  }
  for (let kind of OWNED) {
    for (let [key, r] of theirs) {
      if (isPause()) yield
      if (kindOf(key) !== kind || r.v == null) continue
      let k = known.get(key)
      if (k && k.by !== me && !here.has(`${kind} ${k.id}`)) {
        // Replaced here, and closed before that was written down: this is it.
        let e = bySource(key)
        if (e) {
          unclaimed.delete(e)
          here.set(`${kind} ${e.id}`, e)
          known.set(key, k = { ...k, gone: undefined, id: e.id, seen: digest(kind, e.v), src: null })
        }
      }
      if (k) {
        let e = here.get(`${kind} ${k.id}`)
        // Changed here, or deleted here: that is this person's own affair.
        if (digest(kind, r.v) !== k.src && (e ? digest(kind, e.v) === k.seen : k.gone === HIDDEN)) {
          ops.push({ do: 'replace', key, id: k.id, v: r.v, by: r.by, at: r.at })
        }
        continue
      }
      let state = placeState(r.v.on)
      if (state === 'absent') {
        // It may sit on a selection that this same round creates
        if (created.has(r.v.on)) create(key, r)
        else { waiting.add(r.v.on); park(key, r) }
        continue
      }
      if (state === 'gone') continue
      let e = bySource(key) || byPlace(`${kind} ${r.v.on}`, e => sameThing(kind, e.v, r.v, r.by))
      if (e) {
        unclaimed.delete(e)
        known.set(key, {
          by: r.by, at: r.at, id: e.id, on: r.v.on, seen: digest(kind, e.v), src: digest(kind, r.v), ...(r.by === me ? { v: r.v } : {})
        })
        if (old && !sameThing(kind, e.v, r.v, r.by)) ops.push({ do: 'replace', key, id: e.id, v: r.v, by: r.by, at: r.at })
      } else create(key, r)
    }

    for (let [key, k] of [...known]) {
      if (isPause()) yield
      if (kindOf(key) !== kind) continue
      let e = here.get(`${kind} ${k.id}`)
      if (k.parked) continue
      if (k.by === me) {
        if (e && digest(kind, e.v) !== k.seen) mine(key, after(k.at), e.v, { id: k.id, on: e.v.on })
        else if (!e && shareDeletions && placeState(k.on) !== 'absent') known.delete(key)
      } else if (!theirs.has(key) && authors.has(k.by)) {
        // Its author's file no longer holds it: they deleted it.
        let mineOnIt = kind === 'selection' && holdsMine(`s:${key.slice(10)}`)
        if (!e && k.gone !== HIDDEN) known.delete(key)
        else if (!e || (digest(kind, e.v) === k.seen && !mineOnIt)) ops.push({ do: 'delete', key, id: k.id, by: k.by })
      }
    }

    for (let e of [...unclaimed].filter(e => e.kind === kind && !e.source)) {
      if (kind === 'note' && !plain(e.v.html)) continue
      if (kind === 'transcription' && !e.v.text && !e.v.data) continue
      // `on` names a local selection until that selection has its uuid
      mine(`${kind} ${e.uuid}`, 1, e.v, { id: e.id, on: e.v.on })
    }
  }

  for (let op of ops) park(op.key, op) // until it is done
  return { known, ops, differences, waiting, apart, skipped }
}

/**
 * The items this member's file names: those with several photos, and a photo
 * that is alone here and was, or is for someone else, one of several. Without its
 * name it would look like an item with fewer photos.
 */
function itemsOf(me, { groups, items }, files) {
  let alone = new Set()
  for (let f of files) {
    for (let photos of Object.values(f.items)) {
      if (f.name !== me && photos.length < 2) continue
      for (let p of photos) if (items.get(p) === p && !groups[p]) alone.add(p)
    }
  }
  return { ...groups, ...Object.fromEntries([...alone].sort().map(p => [p, [p]])) }
}

module.exports = { plan, planSteps, recognise, findSelections, MAX_AT, after, HIDDEN, OWNED, itemsOf, digest, kindOf, placeOf, nameOf }
