'use strict'

const { planSteps, recognise, findSelections, after, HIDDEN, OWNED, itemsOf, digest, kindOf, placeOf, nameOf } = require('./plan')
const { Folder } = require('./folder')
const { isDue } = require('./due')
const { finish, inSlices, pauses, wait } = require('./slices')
const { Record } = require('./record')
const { tagOf } = require('./member-file')
const { Tropy } = require('./tropy')
const { Photos } = require('./photos')
const { Copies } = require('./copies')
const { Mine } = require('./mine')
const { Changed, Known, isSame } = require('./changed')

const SLACK = 2000 // Tropy reads some times back without their milliseconds
const BATCH = 100 // items whose fields one command changes; more hold Tropy up longer and save no time
const TOGETHER = { tag: 50, list: 100, note: 100, transcription: 100 } // how many of a kind one command takes away; Tropy shows tags item by item
const LONGEST = 5 * 60000 // between two tries at what Tropy cannot save
const GIVE_UP = 3 // items refused one after another: each costs a wait, and an error message in Tropy
const TITLE = 'http://purl.org/dc/elements/1.1/title'

/**
 * Keeps one Tropy project and one shared folder in step. One round: read,
 * plan, write.
 *
 *   signer           this person's key (keys.js)
 *   roomKey          set: a private room
 *   shares(key)      false for entries this member's settings keep apart
 *   shareDeletions   false: what is deleted here stays for the others
 *   copiesFile       where what a round replaces or removes is copied first
 *   photosDir        set: photos travel too; received ones are kept there
 */
class Sync {
  /**
   * Regions that come in with one item. Tropy saves an item in one go, and all
   * else that writes waits for that, 5 s at most. Each region adds about 0.3 ms.
   */
  static WITH_ITEM = 1500
  static TURN = 2000 // ms: after so long a round makes no more regions; what this person writes meanwhile waits for its end

  constructor({ adapter, logger, dir, me, signer, roomKey = null, now = Date.now, stateFile, hear = work => work, shares = () => true, shareDeletions = true, copiesFile = `${stateFile}.copies`, photosDir = null }) {
    Object.assign(this, { logger, me, hear, shares, shareDeletions, took: Infinity, differences: [], waiting: new Set(), apart: [], files: [], hold: false })
    adapter.stay() // this record is of the project open now
    this.tropy = new Tropy(adapter, tagOf(me))
    this.record = new Record(stateFile)
    let saved = this.record.load()
    this.fresh = !saved
    // This Tropy project was put back from a backup. Asked before anyone edits it.
    this.old = this.restored = !!saved && (saved.old || isOlder(adapter, saved))
    this.known = new Known(saved ? saved.known : [])
    this.grouped = saved ? saved.grouped : undefined // how the photos were grouped when `known` was decided; 7.1.0 did not save it
    this.folder = new Folder({ dir, me, signer, roomKey, saved, now })
    this.photos = photosDir && new Photos({ adapter, logger, room: dir, dir: photosDir, roomKey, had: saved && saved.had, joining: saved && saved.joining })
    this.copies = new Copies(copiesFile)
    this.warned = new Set()
    this.mine = new Mine(me)
    this.changed = new Changed(me)
    this.parts = 0 // rounds that planned only what changed, since everything was planned
    this.distrust = false // was a change overlooked? Then every round plans everything
    this.now = now
    this.failed = new Map() // what Tropy could not save or make: key → for a field, the digest already copied
    this.failures = 0 // rounds in a row
    this.tryAt = 0
    this.tired = new Set() // fields refused alone, the latest last: the others go first
    this.toMake = 0 // how many regions the last round left, because its turn was over: the next one goes on
    this.missed = false // did anything else fail in this round?
    this.misses = 0 // rounds in a row
    this.missedAt = 0 // when to try again
  }

  /**
   * One round. `send` writes this member's file, `receive` changes Tropy;
   * what one leaves out, a later round does. `urgent`: send now, however
   * large the file. `whole`: plan everything, not only what changed. Returns
   * what changed here: [{ do, key, by }].
   */
  async round(how = {}) {
    try { return await this.runRound(how) } catch (err) {
      this.changed.reset() // it stopped somewhere: trust nothing it left
      throw err
    }
  }

  async runRound({ send = true, receive = true, urgent = false, whole = false }) {
    this.trouble = this.missed = false // did something fail that the next round may do?
    if (this.photos) this.photos.failing = false
    let { files, newer, hold } = this.folder.read({ joining: this.fresh })
    this.files = files
    this.hold = hold
    if (hold) return [] // never join half a room
    let own = files.find(f => f.name === this.me)
    // My file may be behind `known`: its write can be put off, or cut short
    this.former = own && !newer && !this.fresh && !this.old ? this.grouped || own.items : undefined
    if (newer) { // take in what my file knows and my record does not, before I write it again
      this.elsewhere = true
      await this.tropy.adapter.whenSaved()
      let { ops, local } = this.plan(files, { restore: true })
      await this.apply(ops.filter(op => op.by === this.me), local)
    }
    await this.tropy.adapter.whenSaved()
    let { old } = this
    if (old) this.forget()
    let restore = this.fresh || old
    let { ops, local, skipped } = this.plan(files, { restore, old, whole })
    let { known } = this
    if (send) {
      // My file says it no more after this: keep it for me
      if (restore) for (let [key, { at, v }] of Object.entries(skipped)) if (v) this.copies.keep(this.describe({ do: 'set', key, by: this.me, at }, v, local))
      if (this.photos) this.photos.share({ known, files, me: this.me, restore: this.fresh || newer || old })
      this.fresh = false
      let mine = { entries: this.mine.from(known), items: itemsOf(this.me, this.local, files) }
      let before = this.tropy.items()
      await this.hear(this.folder.write(mine, { urgent, save: () => this.save() }))
      // A slow drive leaves time to merge items meanwhile: decide again what to receive.
      // What is typed meanwhile is looked at before each change.
      if (this.tropy.items() !== before && receive) {
        this.former = this.grouped
        files = files.map(f => f === own ? { ...f, ...mine } : f) // not what I said before: the parts would get it back
        ;({ ops, local } = this.plan(files, { restore, old }))
        ;({ known } = this)
      }
    }
    let making = receive ? ops.filter(op => op.by !== this.me && (op.do === 'create' || op.do === 'replace')) : []
    for (let { key, by, at, v } of making) known.set(key, { by, at, ...known.get(key), coming: v })
    let going = receive ? ops.filter(isTakenAway).map(op => `${kindOf(op.key)} ${op.id}`) : []
    if (making.length || going.length || old) this.save(going)
    try {
      let done = []
      if (receive) {
        let left = new Set()
        if (ops.length || this.failed.size) done = await this.apply(ops, local, { end: this.now() + Sync.TURN, left })
        this.toMake = [...left].filter(key => kindOf(key) === 'selection' && !this.failed.has(key)).length // what failed waits for its time
        this.misses = this.missed ? this.misses + 1 : 0
        this.missedAt = this.now() + pauseAfter(this.misses)
      }
      this.old = false
      // Photos last: a large one takes longer than everything above
      if (send && this.photos) await this.photos.copy({ urgent })
      if (receive && this.photos) done.push(...await this.photos.importMissing(files, { save: () => this.save(), urgent, withRegions: this.regionsWith(files) }))
      if (this.photos && this.photos.failing) this.trouble = true
      return done
    } finally { this.save() } // cut short, too: the next round goes on from there
  }

  /**
   * For photos that are imported (photos.js): the regions others drew on them
   * come in with them. Made one by one, Tropy reads the whole photo again for
   * each (regionsLast); an import reads none, and Tropy makes the small
   * pictures when someone looks at the photo. Only what is plain, and not too
   * many: the next rounds make the rest, and what is written on the regions.
   * `items`: for each, the names of its photos.
   */
  regionsWith(files) {
    let on = null // photo name → [{ key, by, at, v }]
    return async (items, work) => {
      on = on || this.plainRegions(files)
      let coming = new Map()
      for (let names of items) {
        let room = Sync.WITH_ITEM
        for (let name of new Set(names)) {
          let regions = coming.has(name) ? [] : (on.get(name) || []).filter(({ key }) => !this.known.has(key)).slice(0, room)
          if (regions.length) coming.set(name, regions)
          room -= regions.length
        }
      }
      let all = [...coming.values()].flat()
      for (let { key, by, at, v } of all) this.known.set(key, { by, at, coming: v })
      if (all.length) this.save() // killed after that, the next start finds them (plan.js, arrived)
      await work(new Map([...coming].map(([name, regions]) => [name, regions.map(({ v }) => v)])))
      // As the import ended: since then the person may have changed one
      let done = []
      let here = this.tropy.regionsOn(coming)
      for (let [name, regions] of coming) {
        let ids = here.get(name) || []
        if (ids.length < regions.length) continue // the next round looks what became of them
        let made = pairUp(regions.map(({ v }) => digest('selection', v)), ids.map(id => ({ id, seen: this.tropy.digestThen('selection', id) || '' })))
        for (let [i, { key, by, at, v }] of regions.entries()) {
          this.known.set(key, { by, at, ...made[i], on: v.on, src: digest('selection', v) })
          done.push({ do: 'create', key, by })
        }
      }
      return done
    }
  }

  /**
   * The regions that plan() would make, on each photo. Not one that several
   * files name, or mine: plan() knows which counts. Nor one that Tropy's
   * tables refuse: its item would not come.
   */
  plainRegions(files) {
    let found = new Map()
    for (let { name, entries } of files) {
      for (let [key, { at, v }] of Object.entries(entries)) {
        if (kindOf(key) !== 'selection' || !this.shares(key)) continue
        let isPlain = !found.has(key) && name !== this.me && v && v.on.startsWith('p:') && v.width >= 0 && v.height >= 0 && !(v.angle < 0 || v.angle > 360)
        found.set(key, isPlain ? { key, by: name, at, v } : null)
      }
    }
    return Map.groupBy([...found.values()].filter(Boolean), ({ v }) => v.on.slice(2))
  }

  /**
   * The project went back in time, so the record is of a later one. Fields
   * and tags are asked of the group again. A note that is here is brought to
   * the version in its author's file; one that is not here is made again.
   */
  forget() {
    let here = new Map(this.tropy.read(this.known).owned.map(e => [`${e.kind} ${e.id}`, digest(e.kind, e.v)]))
    for (let [key, k] of this.known) {
      if (k.parked) continue
      let seen = OWNED.includes(kindOf(key)) && here.get(`${kindOf(key)} ${k.id}`)
      if (!seen) this.known.delete(key)
      else if (seen !== k.seen) this.known.set(key, { ...k, seen, src: null })
    }
    if (this.photos) this.photos.had = new Set()
  }

  /**
   * Read Tropy, and decide. Only where something changed (changed.js), unless
   * `whole`: the rest of `known`, `local`, `differences` and `waiting` stays.
   * Returns what to do, and what Tropy holds there.
   */
  plan(files, { restore = false, old = false, whole = false } = {}) {
    let { known, changed, former } = this
    if (this.distrust) {
      whole = true
      this.tropy.adapter.forgetItems()
    }
    let items = this.tropy.adapter.getAllItemsFull()
    let isNew = whole && !this.parts // nothing to compare it with
    let part = restore || old || isNew ? null : changed.part({ known, items, files, former })
    let result = finish(this.decideSteps(whole ? null : part, files, { restore, old, items }))
    let { local, ops, skipped } = result
    if (part && !whole) {
      this.merge(part, result)
      this.parts++
    } else {
      if (part && !this.distrust) this.compare(part, result)
      this.known = new Known(result.known)
      this.known.touched = result.touched
      this.local = { items: local.items, ids: local.ids, groups: byName(Object.entries(local.groups)) }
      this.differences = result.differences
      this.waiting = result.waiting
      this.apart = result.apart
      this.parts = 0
    }
    this.grouped = this.local.groups
    // With `restore` or `old`, plan() asks something else than the next round will
    if (restore || old) changed.reset(); else changed.planned(whole ? null : part, {
      known: this.known, items, files, former, ops, local
    })
    if (changed.linking) this.link(changed.linking)
    return { ops, local, skipped }
  }

  /** After the round, and between what else happens in the window: make the links that the next change needs. */
  async link(linking) {
    try {
      await wait()
      await inSlices(linking, () => this.changed.linking === linking)
    } catch (err) { // links are missing: plan everything
      this.changed.reset()
      this.warn('links', `links: ${err.message}`)
    }
  }

  /**
   * Did the rounds since everything was planned overlook a change? For a moment
   * when nothing happens: plans everything as well, from what Tropy holds and
   * not from what earlier rounds kept of it, a few ms at a time. It changes
   * nothing. Gives up, and returns false, when `goOn` says so. `distrust` tells
   * what it found.
   */
  async check(goOn, slices) {
    let { known, files, grouped } = this
    let { adapter } = this.tropy
    let part = this.changed.part({ known, items: adapter.getAllItemsFull(), files, former: grouped }) // as the next round would ask
    if (!part) return false // the next round plans everything
    let touched = known.touched.size
    let self = this
    let steps = (function* () { return yield* self.decideSteps(null, files, { items: yield* adapter.freshItems() }) })()
    try {
      let result = await inSlices(steps, () => goOn() && known.touched.size === touched, slices)
      if (!result) return false
      this.compare(part, result)
    } catch { // the next round plans everything, fails as well, and tells
      this.changed.reset()
      return false
    }
    this.parts = 0
    return true
  }

  /** Everything was planned, and `part` is all that should come out other than it was. If more did, say so once, and never plan a part again. */
  compare({ keys, photos }, { known, local, ops, touched, ...told }) {
    let isAt = place => {
      let selection = place.startsWith('s:') && local.owned.find(e => e.kind === 'selection' && e.uuid === place.slice(2))
      return photos.has((selection ? selection.v.on : place).slice(2)) || keys.has(`selection ${place.slice(2)}`)
    }
    let isIn = key => keys.has(key) || isAt(OWNED.includes(kindOf(key)) ? (known.get(key) || this.known.get(key) || {}).on || '' : placeOf(key)) // new, or under a new name: its place is in the part
    let toldOf = ({ waiting, apart, differences }) => new Set([
      ...[...waiting].filter(place => !isAt(place)), ...apart.filter(d => !isAt(d.place)).map(d => `${d.place} (${d.by})`), ...differences.map(d => d.key).filter(key => !isIn(key))
    ])
    let overlooked = [...touched, ...ops.map(op => op.key)].filter(key => !isIn(key))
    overlooked.push(...toldOf(told).symmetricDifference(toldOf(this)))
    if (!overlooked.length) return
    this.distrust = true
    this.logger.warn(`Troparcel: found what earlier rounds overlooked (${overlooked.length}): ${overlooked.slice(0, 3).join(', ')}. Until Tropy is closed, each round looks at the whole project.`)
  }

  /**
   * plan() over a part, or (null) all `items`. Changes nothing but the uuids of
   * strangers. May pause (slices.js). `known`: what is known of it, if not
   * as the last round left it.
   */
  * decideSteps(part, files, { restore = false, old = false, items }, known = null) {
    let before = this.known
    if (part) {
      before = new Map() // in the same order: of two entries that become one, plan() keeps the first
      for (let [key, k] of this.known) if (part.keys.has(key)) before.set(key, k)
    }
    known = known || new Map(before)
    let read = () => this.tropy.readSteps(known, part ? this.tropy.adapter.getItemsFull(part.items) : items)
    let local = yield* read()
    let strangers = recognise(known, local)
    if (strangers.length) {
      this.tropy.rename(strangers)
      local = yield* read()
    }
    if (part) files = files.map(f => ({ ...f, entries: pick(f.entries, part.keys) }))
    let said = files.map(f => ({ ...f, me: f.name === this.me })).filter(f => !f.me || restore)
    if (this.shares('selection ') && findSelections(known, local, said)) local = yield* read()
    // What the settings keep apart is not read, and what is known of it is
    // kept: a setting turned off must not look like everything deleted.
    let shared = entries => [...entries].filter(([key]) => this.shares(key))
    let apart = [...known].filter(([key]) => !this.shares(key))
    yield
    let shown = { ...local, shared: new Map(shared(local.shared)), owned: local.owned.filter(e => this.shares(`${e.kind} ${e.uuid}`)) }
    let theirs = []
    for (let f of files) {
      yield
      theirs.push({ ...f, entries: Object.fromEntries(shared(Object.entries(f.entries))) })
    }
    yield
    let result = yield* planSteps({
      me: this.me,
      local: shown,
      known: new Map(shared(known)),
      files: theirs,
      former: this.former,
      restore,
      old,
      shareDeletions: this.shareDeletions
    })
    for (let [key, k] of apart) result.known.set(key, k)
    // Made just before the last round was cut short, and known only now: read again what sits on it. Of
    // that, nothing in `result` is right: a transcription there looks like this person's own.
    let found = []
    for (let [key, { coming }] of known) {
      let k = coming && kindOf(key) === 'selection' && result.known.get(key)
      if (k && !k.coming && !local.ids.has(`s:${key.slice(10)}`) && local.owned.some(e => e.kind === 'selection' && e.id === k.id)) found.push([key, k])
    }
    // This ends: each time, fewer in `known` are `coming`
    if (found.length) return yield* this.decideSteps(part, files, { restore, old, items }, new Map([...known, ...found]))

    let touched = new Set([...before.keys()].filter(key => !result.known.has(key)))
    let isPause = pauses()
    for (let [key, k] of result.known) {
      if (isPause()) yield
      let was = before.get(key)
      if (was === k) continue
      if (was && isSame(was, k)) result.known.set(key, was); else touched.add(key)
    }
    return { ...result, local, touched }
  }

  /** Put what plan() said of a part in its place. */
  merge({ keys, photos }, { known, local, differences, waiting, apart, touched }) {
    this.known.touched = new Set()
    for (let key of touched) if (known.has(key)) this.known.set(key, known.get(key)); else this.known.delete(key)

    let places = [...photos].flatMap(name => [`i:${name}`, `p:${name}`])
    for (let key of keys) if (key.startsWith('selection ')) places.push(`s:${key.slice(10)}`)
    let { items, ids, groups } = this.local
    for (let place of places) ids.delete(place)
    for (let [place, id] of local.ids) ids.set(place, id)
    for (let name of photos) items.delete(name)
    for (let [name, rep] of local.items) items.set(name, rep)
    if ([...photos].some(name => !isSame(groups[name], local.groups[name]))) {
      this.local.groups = byName([...Object.entries(groups).filter(([name]) => !photos.has(name)), ...Object.entries(local.groups)])
    }

    let isHere = d => keys.has(d.key) || photos.has(placeOf(d.key).slice(2))
    if (this.differences.some(isHere) || differences.length) this.differences = [...this.differences.filter(d => !isHere(d)), ...differences]
    let isApart = d => photos.has(d.place.slice(2))
    if (apart.length || this.apart.some(isApart)) this.apart = [...this.apart.filter(d => !isApart(d)), ...apart]
    if (waiting.size || places.some(place => this.waiting.has(place))) { // a new one: room.js counts it again
      let here = new Set(places)
      this.waiting = new Set([...[...this.waiting].filter(place => !here.has(place)), ...waiting])
    }
  }

  /**
   * Do `ops`. At `end`, the regions still to be made, and what is on them, are
   * `left` (their keys) for the next round, so that what this person writes goes
   * out, and other work comes in. Each turn makes one, or it might never end.
   */
  async apply(ops, local, { end = Infinity, left = new Set() } = {}) {
    let done = []
    let assign = new Map() // few commands per tag or list, however many items
    let settled = (op, more) => {
      let mine = op.by === this.me ? { v: op.v } : {}
      let src = digest(kindOf(op.key), op.v)
      this.known.set(op.key, { by: op.by, at: op.at, seen: src, src, ...mine, ...more })
      done.push(op)
    }
    let isField = op => kindOf(op.key) === 'field'
    let early = !isDue(this.tryAt, this.now(), LONGEST)
    let failed = await this.applyFields(ops.filter(isField), local, settled, early)
    let read = new Map(ops.some(op => op.id != null) ? local.owned.map(e => [`${e.kind} ${e.id}`, e]) : [])
    let stuck = false // the database takes nothing: other notes stay in the window, and wait
    let away = new Map() // what goes next, and can go together
    let takeAway = async () => {
      let groups = [...away.values()]
      away.clear()
      for (let things of groups) stuck = await this.takeAway(things, { local, read, stuck, done, settled }) || stuck
    }
    let one = async op => {
      let kind = kindOf(op.key)
      let thing = goesAway(op, local)
      if (thing) {
        let group = `${kind} ${thing.name || ''}`
        if (away.has(group)) away.get(group).push(thing); else away.set(group, [thing])
        return
      }
      if (op.do !== 'set') await takeAway() // in the order of `ops`; what is set waits until the end
      if (stuck && kind === 'note' && op.id != null) {
        if (op.do === 'replace') failed.push([op.key, null])
        this.trouble = this.missed = true
        return
      }
      try {
        if (op.id != null && !this.isUntouched(op, read)) { this.leave(op, local); return }
        this.copy(op, local) // no await from the check to the command: nothing can be typed in between
        if (op.do === 'set') {
          let place = placeOf(op.key)
          let id = local.ids.get(place)
          let rest = op.key.slice(kind.length + place.length + 2)
          let group = assign.get(`${kind} ${rest}`) || { kind, v: op.v, ids: [], ops: [] }
          assign.set(`${kind} ${rest}`, group)
          group.ids.push(id)
          group.ops.push(op)
        } else if (op.do === 'delete') {
          await this.tropy.remove(kind, [op.id])
          this.known.delete(op.key)
          done.push(op)
        } else {
          if (op.do === 'replace' && kind === 'selection') { // in place: notes sit on it
            await this.tropy.adapter.saveSelection(op.id, op.v)
            settled(op, { id: op.id, on: op.v.on, seen: this.tropy.digestThen(kind, op.id) || '' })
            return
          }
          if (op.do === 'replace') await this.tropy.remove(kind, [op.id])
          let uuid = op.key.slice(kind.length + 1)
          let id = await this.tropy.create(kind, uuid, op.v, local.ids.get(op.v.on), op.by === this.me ? null : op.by)
          if (kind === 'selection') local.ids.set(`s:${uuid}`, id)
          // Tropy rewrites a note's HTML: what counts as unedited is what it
          // stored, and not what the person typed since.
          settled(op, { id, on: op.v.on, seen: this.tropy.digestThen(kind, id) || '' })
        }
      } catch (err) {
        if (err.left) throw err
        if (op.do === 'create' || op.do === 'replace') failed.push([op.key, null])
        else this.missed = true
        if (err.kept && this.isHidden(op)) stuck = true
        this.warn(op.key, `${op.do} ${op.key}: ${err.message}`)
      }
    }
    let [soon, late] = regionsLast(ops.filter(op => !isField(op)), this.failed)
    for (let op of soon) await one(op)
    await takeAway()
    for (let [name, { kind, v, ids, ops }] of assign) {
      try {
        let most = this.tropy.mostAtOnce(kind, v.name)
        for (let i = 0; i < ids.length; i += most) {
          await this.tropy.assign(kind, v, ids.slice(i, i + most))
          for (let op of ops.slice(i, i + most)) settled(op) // these are saved, whatever comes of the rest
        }
      } catch (err) {
        if (err.left) throw err
        this.missed = true
        this.warn(name, `${kind} “${v.name}”: ${err.message}`)
      }
    }
    for (let [i, op] of late.entries()) {
      if (i && kindOf(op.key) === 'selection' && this.now() >= end) {
        for (let { key } of late.slice(i)) left.add(key)
        break
      }
      await one(op)
    }
    this.retryLater(failed, early, left)
    return done
  }

  /**
   * Take away `things` (goesAway), many in a command. If one fails, those still
   * here go alone, so one that Tropy refuses holds up no other; three refused
   * one after another end it until the next try, when they go last. Only what
   * Tropy took away is `settled` or `done`. Returns whether a note is hidden:
   * then no other note may go in this round.
   */
  async takeAway(things, { local, read, stuck, done, settled }) {
    let { kind } = things[0]
    let turn = new Map([...this.tired].map((key, i) => [key, i + 1]))
    let queue = [...things].sort((a, b) => (turn.get(a.op.key) || 0) - (turn.get(b.op.key) || 0))
    let inRow = 0 // refused alone, one after another
    let ends = () => inRow >= GIVE_UP || (kind === 'note' && stuck)

    /** Returns those still here. No await until the command: what is checked and copied is what goes. */
    let take = async batch => {
      let error = null
      try {
        batch = batch.filter(({ op }) => op.id == null || this.isUntouched(op, read) || this.leave(op, local))
        if (!batch.length) return []
        let fresh = batch.filter(t => !t.copied)
        this.copies.keep(...fresh.map(t => this.copyOf(t.op, local)).filter(Boolean))
        for (let t of fresh) t.copied = true
        await this.tropy.takeAway(batch)
      } catch (err) {
        if (err.left) throw err
        error = err
      }
      if (error && error.running) inRow = GIVE_UP // Tropy may still do it: ask nothing more
      return batch.filter(t => {
        let { op } = t
        if (this.tropy.isGone(t, error)) {
          this.tired.delete(op.key)
          if (op.do === 'set') settled(op)
          else { this.known.delete(op.key); done.push(op) }
          return false
        }
        t.error = error
        if (error && error.kept && this.isHidden(op)) stuck = true
        return true
      })
    }
    let alone = async t => {
      let refused = (await take([t])).length > 0
      inRow = refused ? inRow + 1 : 0
      if (!refused) return
      this.missed = true
      this.tired.delete(t.op.key); this.tired.add(t.op.key)
      this.warn(t.op.key, `${t.op.do} ${t.op.key}: ${t.error ? t.error.message : 'it is still here'}`)
    }

    // The first note goes alone: if the database takes nothing, only that one is hidden
    if (kind === 'note' && !ends()) await alone(queue.shift())
    while (queue.length && !ends()) {
      let batch = queue.splice(0, TOGETHER[kind])
      let apart = batch.filter(t => this.tropy.goesAlone(t))
      if (apart.length === batch.length) {
        queue.unshift(...batch.slice(1))
        await alone(batch[0])
        continue
      }
      queue.push(...apart)
      let left = await take(batch.filter(t => !apart.includes(t)))
      if (!left.length) { inRow = 0; continue }
      while (left.length && !ends()) await alone(left.shift())
      for (let { op, error } of left.slice(0, 1)) this.warn(op.key, `${op.do} ${op.key}, and others: ${error ? error.message : 'still here'}`)
      queue.unshift(...left)
    }
    if (queue.length) this.trouble = this.missed = true
    return stuck
  }

  /** Did Tropy take a note from the window, and could not delete it? Then write that down (plan.js). */
  isHidden({ key, id }) {
    if (this.tropy.digestNow('note', id) !== null) return false
    this.known.set(key, { ...this.known.get(key), gone: HIDDEN })
    return true
  }

  /** Is what `op` replaces or deletes still as this round read it, with all that sits on it? */
  isUntouched(op, read) {
    let isSame = (kind, id) => {
      let e = read.get(`${kind} ${id}`)
      return !!e && this.tropy.digestNow(kind, id) === digest(kind, e.v)
    }
    let k = this.known.get(op.key)
    if (k && k.gone === HIDDEN && !read.has(`${kindOf(op.key)} ${op.id}`)) return this.tropy.digestNow(kindOf(op.key), op.id) === null
    return isSame(kindOf(op.key), op.id) &&
      (kindOf(op.key) !== 'selection' || op.do !== 'delete' || this.tropy.whatIsOn(op.id).every(([kind, id]) => isSame(kind, id)))
  }

  /**
   * The person changed it while this round was running. The next round sees
   * that, and keeps it, as any change of a reader's. The version that did not
   * go in is the others' to keep, but my own (from a backup's future, or my
   * other computer) would be written over by what was typed: copy it.
   */
  leave(op, local) {
    let k = this.known.get(op.key)
    if (k && k.coming) {
      let { coming, ...rest } = k
      this.known.set(op.key, rest)
    }
    if (op.by === this.me && op.v) this.copies.keep(this.describe(op, op.v, local))
  }

  /**
   * Fields of many items go in one command. If it fails, none of them is
   * saved, and each item goes alone. A field is settled only once it is saved:
   * settled sooner and then taken back by Tropy, the old value would look like
   * this person's own edit, and replace the author's for everyone.
   * `early`: those that failed before still wait. Returns those to try again.
   */
  async applyFields(ops, local, settled, early) {
    if (early) ops = ops.filter(op => !this.failed.has(op.key))
    let fields = ops.map(op => {
      let place = placeOf(op.key)
      let was = local.shared.get(op.key)
      return { op, v: op.v, was, id: local.ids.get(place), prop: op.key.slice('field '.length + place.length + 1), copied: this.failed.get(op.key) === digest('field', was) }
    })
    let turn = new Map([...this.tired].map((key, i) => [key, i + 1]))
    fields.sort((a, b) => (turn.get(a.op.key) || 0) - (turn.get(b.op.key) || 0))
    let isStill = f => this.tropy.isStill(f.id, f.prop, f.was)
    let byItem = fields => [...Map.groupBy(fields, f => f.id).values()]

    /** Returns those that Tropy could not save. */
    let save = async fields => {
      fields = fields.filter(f => {
        // Typed while this round was running: the next one compares it.
        if (!isStill(f)) return false
        try {
          if (!f.copied) this.copy(f.op, local)
          return (f.copied = true)
        } catch (err) { this.warn(f.op.key, `set ${f.op.key}: ${err.message}`) }
        f.uncopied = this.missed = true // every round tries: that costs Tropy nothing
        return false
      })
      if (!fields.length) return []
      // No await since the check: nothing can have been typed in between.
      let error = await this.tropy.setFields(fields).then(() => null, err => err)
      if (error && (error.running || error.left)) throw error // what Tropy shows is not saved yet
      return fields.filter(f => {
        if (this.tropy.isSet(f)) {
          settled(f.op)
          this.tired.delete(f.op.key)
          return false
        }
        f.error = error
        return error && isStill(f)
      })
    }

    let items = byItem(fields)
    let batched = new Set()
    let refused = 0 // batches in a row; after two, this Tropy may not know the command
    let inRow = 0 // items refused alone, one after another
    let alone = async item => {
      let left = await save(item)
      inRow = left.length ? inRow + 1 : 0
      for (let { op: { key } } of left) { this.tired.delete(key); this.tired.add(key) }
      return left
    }
    try {
      while (items.length && inRow < GIVE_UP) { // it takes nothing now: the next round tries
        let batch = items.splice(0, refused < 2 ? BATCH : 1)
        let left = await (batch.length > 1 ? save(batch.flat()) : alone(batch[0]))
        if (batch.length > 1) {
          refused = left.length ? refused + 1 : 0
          if (left.length) {
            let each = byItem(left)
            left = []
            while (each.length && inRow < GIVE_UP) left.push(...await alone(each.shift()))
          } else for (let f of batch.flat()) batched.add(f.prop)
        }
        for (let f of left) this.warn(f.op.key, `set ${f.op.key}: ${f.error.message}`)
      }
      if (batched.size) await this.tropy.adapter.sortAgain(batched)
    } catch (err) {
      if (err.left) throw err
      this.missed = true
      this.warn('fields', `fields: ${err.message}`)
    }

    return fields.filter(f => !f.uncopied && isStill(f)).map(f => [f.op.key, f.copied ? digest('field', f.was) : null])
  }

  /**
   * At once the first time: the database was busy. Then less and less often.
   * A round that runs `early`, for another reason, tries what must be made too,
   * but not the fields: many of them hold Tropy up. What was `left` was not tried.
   */
  retryLater(failed, early, left) {
    let waiting = [...this.failed].filter(([key]) => left.has(key) || (early && kindOf(key) === 'field'))
    this.failed = new Map([...waiting, ...failed])
    if (this.failed.size && (early || !failed.length)) return
    this.failures = failed.length ? this.failures + 1 : 0
    this.tryAt = this.now() + pauseAfter(this.failures)
  }

  /**
   * A restore, or something being made in Tropy, that no round has finished:
   * never skip the next one. What Tropy refused to make waits until it is `due`.
   */
  get unfinished() { return this.old || [...this.known].some(([key, k]) => k.coming && !this.failed.has(key)) }

  /** What failed can be tried again, though nothing changed. */
  get due() {
    let now = this.now()
    return (this.failed.size > 0 && isDue(this.tryAt, now, LONGEST)) || (this.misses > 0 && isDue(this.missedAt, now, LONGEST))
  }

  /** Before `op` replaces or removes something here, copy what is here. */
  copy(op, local) {
    let copy = this.copyOf(op, local)
    if (copy) this.copies.keep(copy)
  }

  copyOf(op, local) {
    let kind = kindOf(op.key)
    let owned = op.id != null && local.owned.find(e => e.kind === kind && e.id === op.id)
    let was = owned ? owned.v : local.shared.get(op.key)
    if (!was || (op.do === 'set' && digest(kind, was) === digest(kind, op.v))) return null
    return this.describe(op, was, local)
  }

  describe(op, was, local) {
    let kind = kindOf(op.key)
    let place = was.on || placeOf(op.key)
    let sel = place.startsWith('s:') && local.owned.find(e => e.kind === 'selection' && e.uuid === place.slice(2))
    let rep = local.items.get((sel ? sel.v.on : place).slice(2))
    let title = local.shared.get(`field i:${rep} ${TITLE}`)
    return { by: nameOf(op.by), change: op.do, kind, item: title ? title.text : null, key: op.key, was }
  }

  /** What fails is tried again; it is reported once. */
  warn(key, text) {
    this.trouble = true
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.logger.warn(`Troparcel: ${text}`)
  }

  /** Settle a field two people changed at once. */
  async settle({ key, v, by, at }, whose) {
    this.tropy.adapter.mustStay()
    let k = this.known.get(key)
    if (whose === 'mine') {
      this.known.set(key, { ...k, at: after(at) })
    } else {
      this.tryAt = 0
      await this.tropy.adapter.whenSaved()
      let done = await this.apply([{ do: 'set', key, v, by, at }], this.tropy.read(this.known))
      if (!done.length) throw new Error('Tropy could not save it. Try again in a moment.')
      // I say it now, and later than both: if they chose mine meanwhile, we see that we still differ.
      this.known.set(key, { ...this.known.get(key), by: this.me, at: after(at), v })
    }
    this.differences = this.differences.filter(d => d.key !== key)
    this.save()
  }

  /**
   * The project closes. Write down when it last changed: a note deleted since
   * the last round would make it look like an older copy next time.
   */
  close() {
    if (!this.fresh && !this.old) this.save()
  }

  /** Also when the project is closed by now: it asks only what Tropy showed last with it open. */
  save(going = []) {
    let { adapter } = this.tropy
    this.record.save(this.known, {
      ...this.folder.state(), latest: adapter.latestChange(adapter.lastOpen), going: going.length ? adapter.without(going, adapter.lastOpen) : null, old: this.old, grouped: this.grouped, ...(this.photos ? { had: [...this.photos.had], joining: this.photos.joining } : {})
    })
  }
}

/**
 * Is the project older than its record, so put back from a backup? It also looks
 * older if Tropy was killed while it took away what came last. Then all the
 * rest is there, and nothing else; in a backup, what came or went since differs.
 */
function isOlder(adapter, { latest, going }) {
  let { lastOpen } = adapter
  if (latest <= adapter.latestChange(lastOpen) + SLACK) return false
  if (!going) return true
  let now = adapter.without(going.gone, lastOpen)
  return now.sum !== going.sum || going.latest > now.latest + SLACK
}

/**
 * Which of the regions that Tropy `made` is which of the `wanted`: the one with
 * the same place and size, whatever order Tropy made them in, or notes would go
 * to other regions. Of those that Tropy changed a little, the order tells.
 */
function pairUp(wanted, made) {
  let alike = Map.groupBy(made, ({ seen }) => seen)
  let pairs = wanted.map(src => (alike.get(src) || []).shift())
  let taken = new Set(pairs), left = made.filter(m => !taken.has(m))
  return pairs.map(m => m || left.shift())
}

/** Does `op` take something out of Tropy? A note is replaced by a new one; a region is changed where it is. */
const isTakenAway = op => op.id != null && (op.do === 'delete' || (op.do === 'replace' && kindOf(op.key) !== 'selection'))

/** What `op` takes away together with others (tropy.js), or null. A region goes alone: few photos have many. */
function goesAway(op, local) {
  let kind = kindOf(op.key)
  if (op.do === 'delete') return kind === 'selection' ? null : { op, kind, id: op.id }
  if (op.do !== 'set' || op.v) return null
  let place = placeOf(op.key)
  return { op, kind, id: local.ids.get(place), name: op.key.slice(kind.length + place.length + 2) }
}

/**
 * `ops` in two parts: the new regions, each with what is on it, are the second.
 * For each region Tropy reads its whole photo again and makes small pictures of
 * it: about 0.3 s for one of 12 megapixels. A note takes a few ms. Those
 * that `failed` before come last, the latest at the end, or they could use up every turn.
 */
function regionsLast(ops, failed) {
  let on = new Map(ops.filter(op => op.do === 'create' && kindOf(op.key) === 'selection').map(op => [`s:${op.key.slice(10)}`, [op]]))
  let soon = []
  for (let op of ops) {
    if (op.do === 'create' && kindOf(op.key) === 'selection') continue
    let region = op.v && on.get(op.v.on)
    if (region) region.push(op); else soon.push(op)
  }
  let last = new Map([...failed.keys()].map((key, i) => [key, i + 1]))
  return [soon, [...on.values()].sort(([a], [b]) => (last.get(a.key) || 0) - (last.get(b.key) || 0)).flat()]
}

/** ms until the next try, after so many that failed. */
const pauseAfter = failures => failures < 2 ? 0 : Math.min(1000 * 2 ** failures, LONGEST)

/** Frozen: record.js then sees at once that it is the same. */
const byName = groups => Object.freeze(Object.fromEntries(groups.sort(([a], [b]) => a < b ? -1 : 1)))

/** In the order of a member's file, which is sorted. */
const pick = (entries, keys) => Object.fromEntries([...keys].filter(key => Object.hasOwn(entries, key)).sort().map(key => [key, entries[key]]))

module.exports = { Sync }
