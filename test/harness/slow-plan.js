'use strict'

/**
 * plan() as it was before it looked things up in maps: for each note it
 * searches through all the others. Too slow for a large project, and simple
 * enough to read. test/plan.test.js holds src/folder-room/plan.js to the same
 * answers. Changing what plan() decides? Change it here too, in the plain way.
 * Everything is explained in src/folder-room/plan.js.
 */

// An entry's number may not pass this, or one bad number would shut out
// everyone who corrects it. Two entries at the limit are a tie.
const MAX_AT = 2 ** 48
const after = at => Math.min(at + 1, MAX_AT)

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

const plain = html => String(html).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()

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
 * Tropy may close while something is being made in it, before its id is written
 * down. Taken for new, it would get no later change of its author's, or go out
 * as this person's own work. So: look what became of it.
 */
function arrived(known, local) {
  let ids = new Map([...known].map(([key, k]) => [`${kindOf(key)} ${k.id}`, key]))
  let result = new Map()
  for (let [key, { coming, ...k }] of known) {
    let kind = kindOf(key)
    let isIts = e => e.kind === kind && (ids.get(`${kind} ${e.id}`) || key) === key
    let still = coming && local.owned.find(e => isIts(e) && e.id === k.id)
    if (still && kind === 'selection' && digest(kind, still.v) === digest(kind, coming)) { // changed in place
      result.set(key, { ...k, on: coming.on, seen: digest(kind, still.v), src: digest(kind, coming) })
      continue
    }
    if (!coming || still) { result.set(key, k); continue } // not begun
    let made = local.owned.find(e => isIts(e) && (e.source === key.slice(kind.length + 1) || sameThing(kind, e.v, coming, k.by)))
    if (made) {
      ids.set(`${kind} ${made.id}`, key)
      result.set(key, { ...k, id: made.id, on: coming.on, seen: digest(kind, made.v), src: digest(kind, coming) })
    } // else the old one is gone and the new one was not made: make it
  }
  return result
}

/** What this member calls the item that holds each photo, in a plain object. */
function theirGroups(entries, items) {
  let groups = {}
  for (let rep in items) for (let photo of items[rep]) groups[photo] = rep
  for (let key in entries) {
    let place = placeOf(key)
    if (place.startsWith('i:') && !(place.slice(2) in groups)) groups[place.slice(2)] = place.slice(2)
  }
  return groups
}

/** Do we and they put any two photos of my item `rep`, or of one of theirs that reaches into it, together differently? */
function isApart(rep, groups, items) {
  let both = Object.keys(groups).filter(p => items.has(p))
  return both.some(p => items.get(p) === rep && both.some(q => (items.get(q) === rep) !== (groups[q] === groups[p])))
}

function plan({ me, local, known: before, files, former, restore = false, old = false, shareDeletions = true }) {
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
  let last = new Map()
  for (let [key, k] of arrived(before, local)) if (k.parked) parked[key] = { at: k.at, v: k.v }; else last.set(key, k)
  /** Were the photos of my item in several items when I wrote my last file? */
  let isJoined = place => {
    let groups = theirGroups({}, former || {})
    let photos = [...local.items.keys()].filter(p => `i:${local.items.get(p)}` === place)
    return !!former && new Set(photos.map(p => groups[p] || p)).size > 1
  }
  let was = [...last].map(([key, k]) => ({ from: key, key: canon(key, former), k }))
  for (let { from, k } of [...was]) {
    let photo = placeOf(from).slice(2)
    if (!placeOf(from).startsWith('i:') || !former || !former[photo]) continue
    let now = [...new Set([photo, ...former[photo]].map(p => local.items.get(p)).filter(Boolean))]
    for (let part of now.slice(1)) {
      if (was.some(w => !w.copy && placeOf(w.key) === `i:${part}`)) continue
      let key = from.replace(placeOf(from), `i:${part}`)
      was.push({ from, key, copy: true, k: { ...k, at: 1 } })
    }
  }
  for (let { key } of was) {
    if (known.has(key)) continue
    let all = was.filter(w => w.key === key)
    let v = local.shared.get(key)
    let best = list => list.reduce((a, b) => b.k.at > a.k.at ? b : a).k
    let asShown = all.filter(w => w.k.seen === digest(kindOf(key), v))
    let rep = placeOf(key).slice(2)
    let isSplit = Object.entries(former || {}).some(([first, photos]) => {
      let items = [first, ...photos].map(p => local.items.get(p)).filter(Boolean)
      return items.includes(rep) && items.some(item => item !== rep)
    })
    let isMerged = new Set(was.filter(w => !w.copy && placeOf(w.key) === placeOf(key)).map(w => placeOf(w.from))).size > 1
    let changed = placeOf(key).startsWith('i:') && (isSplit || isMerged)
    if (asShown.length && changed) {
      let k = best(asShown)
      known.set(key, { ...k, by: me, src: k.seen, v: v ? { ...v, auto: undefined } : null })
    } else if (asShown.length) known.set(key, best(asShown))
    else {
      let isNew = placeOf(key).startsWith('i:') && (isJoined(placeOf(key)) || all.every(w => w.from !== key))
      if (!(v && v.auto && isNew)) known.set(key, best(all))
    }
  }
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
  let passed = [] // [key, number] of what was skipped
  let regrouped = [] // [key, author]: said with a lower number than when we agreed
  for (let { name, entries, items = {} } of [...said, { name: me, entries: parked }]) {
    authors.add(name)
    let groups = theirGroups(entries, items)
    let differ = new Set(entries === parked ? [] : [...local.items.values()].filter(rep => isApart(rep, groups, local.items)))
    if (name !== me) for (let rep of differ) apart.push({ place: `i:${rep}`, by: name })
    for (let [raw, e] of Object.entries(entries)) {
      let key = canon(raw, items)
      let place = placeOf(key)
      if (place.startsWith('i:') && differ.has(place.slice(2))) {
        if (name === me) skipped[raw] = e
        let photo = placeOf(raw).slice(2)
        for (let p of [photo, ...(items[photo] || [])]) if (local.items.has(p)) passed.push([raw.replace(placeOf(raw), `i:${local.items.get(p)}`), e.at])
        continue
      }
      if (known.has(key) && known.get(key).by === name && e.at < known.get(key).at) regrouped.push([key, name])
      let now = theirs.get(key)
      // Everyone must see the same one of those that tie; a tag someone adds beats one that others remove
      let wins = now && (kindOf(key) === 'field' || !e.v === !now.v ? name > now.by : !!e.v)
      if (!now || e.at > now.at || (e.at === now.at && wins)) theirs.set(key, { ...e, by: name })
    }
  }

  /** Does a file of theirs name exactly the photos of my item as an item? */
  let isNamed = (name, place) => {
    let mine = [...local.items.keys()].filter(p => `i:${local.items.get(p)}` === place).sort()
    let file = files.find(f => f.name === name)
    return Object.values((file && file.items) || {}).some(photos => mine.length && String([...photos].sort()) === String(mine))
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
      if (local.owned.some(e => e.kind === 'selection' && e.uuid === place.slice(2) && !knownIds.has(`selection ${e.id}`))) return 'here' // drawn since the last round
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
    let isSaid = r && k && r.at >= k.at
    if (isSaid && r.at === k.at && digest(kind, r.v) === k.src && isJoined(placeOf(key))) {
      let groups = r.by === me ? {} : theirGroups(...(({ entries, items }) => [entries, items])(files.find(f => f.name === r.by)))
      let mine = [...local.items.keys()].filter(p => `i:${local.items.get(p)}` === placeOf(key))
      isSaid = new Set(mine.map(p => groups[p])).size === 1 && mine.every(p => p in groups)
    }
    let isDropped = k && k.by !== me && (isJoined(placeOf(key)) || regrouped.some(([what, by]) => by === k.by && what === key) || isNamed(k.by, placeOf(key))) && !isSaid
    if (isDropped && now === k.seen) {
      k = { ...k, by: me, v: v && { ...v, auto: undefined }, src: k.seen }
      known.set(key, k)
    }
    let edited = k ? now !== k.seen : v !== null && !(old && r)
    if (!v && kind !== 'field' && !shareDeletions) edited = false
    let tie = r && k && r.at === k.at && digest(kind, r.v) !== k.src
    let ahead = r && (!k || r.at > k.at)
    // Taken off here, while someone else says it is on, and my number would not be higher than theirs
    let staysOn = ['tag', 'list'].includes(kind) && edited && v === null && r && r.v !== null && r.by !== me &&
      (r.at > k.at || (r.at === k.at && (k.src !== 'on' || k.at === MAX_AT)))

    if (ahead && now === digest(kind, r.v)) known.set(key, { by: r.by, at: r.at, seen: now, src: now, ...(r.by === me ? { v: r.v } : {}) })
    else if (ahead && !edited) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at })
    else if (staysOn) ops.push({ do: 'set', key, v: r.v, by: r.by, at: r.at })
    else if (edited) mine(key, ahead || tie ? (r.by === me ? after(r.at) : r.at) : after(Math.max(k ? k.at : 0, ...(former ? passed.filter(([to]) => to === key).map(([, at]) => at) : []))), v && { ...v, auto: undefined })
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
  let unclaimed = local.owned.filter(e => !knownIds.has(`${e.kind} ${e.id}`))
  for (let kind of OWNED) {
    for (let [key, r] of theirs) {
      if (kindOf(key) !== kind || r.v == null) continue
      let k = known.get(key)
      let uuid = key.slice(kind.length + 1)
      if (k && k.by !== me && !here.has(`${kind} ${k.id}`)) {
        // Replaced here, and closed before that was written down: this is it.
        let i = unclaimed.findIndex(e => e.kind === kind && e.source === uuid)
        if (i >= 0) {
          let [e] = unclaimed.splice(i, 1)
          here.set(`${kind} ${e.id}`, e)
          known.set(key, k = { ...k, gone: undefined, id: e.id, seen: digest(kind, e.v), src: null })
        }
      }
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
      let i = unclaimed.findIndex(e => e.kind === kind && e.source === uuid)
      if (i < 0) i = unclaimed.findIndex(e => e.kind === kind && sameThing(kind, e.v, r.v, r.by))
      if (i >= 0) {
        let [e] = unclaimed.splice(i, 1)
        known.set(key, {
          by: r.by, at: r.at, id: e.id, on: r.v.on, seen: digest(kind, e.v), src: digest(kind, r.v), ...(r.by === me ? { v: r.v } : {})
        })
        if (old && !sameThing(kind, e.v, r.v, r.by)) ops.push({ do: 'replace', key, id: e.id, v: r.v, by: r.by, at: r.at })
      } else ops.push({ do: 'create', key, v: r.v, by: r.by, at: r.at })
    }

    for (let [key, k] of [...known]) {
      if (kindOf(key) !== kind) continue
      let e = here.get(`${kind} ${k.id}`)
      if (k.parked) continue
      if (k.by === me) {
        if (e && digest(kind, e.v) !== k.seen) mine(key, after(k.at), e.v, { id: k.id, on: e.v.on })
        else if (!e && shareDeletions && placeState(k.on) !== 'absent') known.delete(key)
      } else if (!theirs.has(key) && authors.has(k.by)) {
        // Its author's file no longer holds it: they deleted it.
        let place = `s:${key.slice(10)}`
        let isMine = e => { // written since the last round, or a change of mine to someone else's
          let o = known.get(knownIds.get(`${e.kind} ${e.id}`))
          return o ? digest(e.kind, e.v) !== o.seen : !e.source
        }
        let mineOnIt = kind === 'selection' && ([...known].some(([, o]) => o.by === me && o.on === place) || local.owned.some(e => e.v.on === place && isMine(e)))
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
  return { known, ops, differences, waiting, apart, skipped }
}

module.exports = { plan }
