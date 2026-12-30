'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { nameOf } = require('./plan')
const { isDue } = require('./due')
const { AtOnce } = require('./at-once')
const { inSlices, pieces } = require('./slices')
const { toJsonLd, pickPhotoFields, extension } = require('./item-jsonld')
const photoName = require('../photo-name')

const BATCH = 20
const PAUSE = 500 // ms between two imports: an item is not kept waiting for a full batch
// ms at a time, so that notes travel between two turns. Longer for imports:
// a round after one writes the notes of the new items, and that is slow in Tropy.
const COPY_TURN = 2000
const IMPORT_TURN = 10000
const CHECK_TURN = 500 // ms in each look: on a slow drive, thousands of questions must not hold up notes
const SETTLED = 10 * 60 * 1000 // ms without a change: then no sync app is still writing it
const PATIENCE = 5 * 60 * 1000 // ms, at most, between two tries at a folder that takes no photo: it may be full
const RECHECK = 60 * 1000 // ms: a drive with a coarse clock may not show that a file changed; an original may be on a disk that is away
const LONGEST = 60 * 60 * 1000 // ms, at most, between two tries at an item Tropy refuses: it shows an error message each time
const RETRY = 4000 // ms, when a file could not be read at all: the next look, 5 s later, tries again

// The templates Tropy ships (db/migrate/ontology/*.default-templates.sql):
// every Tropy has them, so they do not travel with an item.
const SHIPPED = new Set(['correspondence', 'dc', 'generic', 'photo', 'selection'].map(name => `https://tropy.org/v1/templates/${name}`))
const isShipped = uri => !uri || SHIPPED.has(uri)

/**
 * Photos that travel with the room, so that a member who lacks an item gets
 * it. One member's file describes each item, in an entry `item <photo>`;
 * the photo itself is `photos/<md5>`, named as Tropy names it, or sealed
 * under a name that says nothing in a private room. The item's
 * notes, tags and fields follow by the ordinary rounds.
 *
 * Photos added to an item later have an entry of their own, which says what
 * photos they are `with`. They are imported as an item, then joined to that one.
 *
 * Copying takes minutes where notes take a moment. So copy() and
 * importMissing() stop after a turn, and `toSend` and `toFetch` say that
 * there is more to do at once.
 */
class Photos {
  constructor({ adapter, logger, room, dir, roomKey = null, had, joining }) {
    Object.assign(this, { adapter, logger, roomKey, room: path.join(room, 'photos'), dir })
    this.had = new Set(had || []) // every photo this project ever held: never import one again
    this.joining = joining || [] // imported, or about to be, and not yet in their item: { photos, with }
    this.copied = new Set()
    this.copies = new AtOnce()
    this.unchecked = new Map() // checksum → { photo, stamp, until }: was in the room before this start. Is it whole?
    this.damaged = new Set() // checksums: in the room, but not whole
    this.queue = new Map() // checksum → the photo of mine that is not in the room yet
    this.toSend = this.toFetch = this.stopped = false
    this.away = new Map() // checksum → when to look again for an original that is not there
    this.failed = new Set()
    this.refused = new Map() // key of an item that could not be imported → { tries, until }
    this.landing = new Set() // photos that Tropy is still importing, though we stopped waiting: imported again, they would be here twice
    this.pause = this.tryAt = 0 // ms, and when: after the folder would not take a photo
    this.lacking = [] // per item that cannot be imported yet: the photos it waits for
    this.incomplete = new Map() // name in the room → { stamp, until }: do not read it again before
  }

  /** Can an item that could not be imported be tried again? */
  get due() { return [...this.refused.values()].some(({ until }) => isDue(until, Date.now(), LONGEST)) }

  /** How many items wait for the sync app. */
  get waiting() { return this.lacking.length }

  /** End the turn after the photos in hand. */
  stop() { this.stopped = true }

  /** Describe the items nobody describes yet. copy() brings the photos. */
  share({ known, files, me, restore }) {
    let described = new Set()
    for (let f of files) {
      for (let [key, e] of Object.entries(f.entries)) {
        if (!key.startsWith('item ')) continue
        if (f.name === me && restore) known.set(key, { by: me, at: e.at, v: e.v })
        if (f.name !== me || restore) for (let p of e.v.photos) described.add(photoName(p))
      }
    }
    for (let [key, k] of known) if (key.startsWith('item ')) for (let p of k.v.photos) described.add(photoName(p))

    let templates = this.adapter.readTemplates()
    let claimed = new Set() // a photo in two items belongs to the first (tropy.js)
    for (let { '@id': id, template, photo: entries } of this.adapter.getAllItemsFull()) {
      let all = entries.map(p => this.adapter.getPhoto(p['@id'])).filter(p => p && p.checksum && !claimed.has(photoName(p)))
      for (let p of all) { this.had.add(photoName(p)); claimed.add(photoName(p)) }
      let photos = all.filter(p => !described.has(photoName(p)))
      if (!photos.length) continue
      let key = `item ${photos.map(photoName).sort()[0]}`
      let v = { photos: photos.map(p => ({ ...pickPhotoFields(p), title: this.adapter.getTitle(p.id) })) }
      if (photos.length < all.length) {
        v.with = all.map(photoName).filter(name => described.has(name))
        known.set(key, { by: me, at: 1, v })
        continue
      }
      v.template = template
      // The title Tropy made from a file name is no field anyone wrote, so
      // no field entry carries it. A title someone wrote has one.
      let title = this.adapter.getTitle(id)
      if (photos.some(p => p.filename && [p.filename, path.parse(p.filename).name].includes(title))) v.title = title
      if (!isShipped(template) && templates[template]) v.definition = templates[template]
      known.set(key, { by: me, at: 1, v })
    }

    let mine = new Set()
    for (let [key, k] of known) if (key.startsWith('item ')) for (let p of k.v.photos) mine.add(p.checksum)
    this.queue = new Map(Object.values(this.adapter._getState().photos)
      .filter(p => mine.has(p.checksum) && !this.copied.has(p.checksum) && !(p.protocol && p.protocol !== 'file'))
      .map(p => [p.checksum, p]))
  }

  /** Copy photos of mine to the room, for one turn. `urgent`: also when the folder took none just before. */
  async copy({ urgent = false } = {}) {
    this.toSend = false
    await this.sendTurn(urgent)
    if (!this.toSend) await this.check() // after the copies: a drive that dies then keeps one thread, not three
  }

  async sendTurn(urgent) {
    let now = Date.now()
    let queue = [...this.queue].filter(([checksum]) => urgent || isDue(this.away.get(checksum) || 0, now, RECHECK))
    if (!queue.length || this.stopped || (!isDue(this.tryAt, now, PATIENCE) && !urgent)) return
    let there = await this.names()
    let end = Date.now() + COPY_TURN // after that question: on a slow drive it may take longer than a turn
    let isListed = this.hasFolder = there.size > 0 // else there is no folder yet, or it could not be listed
    let refused = false // the folder takes nothing: no more in this turn
    let send = async (checksum, p) => {
      let to = this.shared(checksum)
      let isThere = there.has(path.basename(to)) || (!isListed && await exists(to)) // another member may have shared it
      try {
        let isCopied = !isThere
        if (this.damaged.has(checksum)) {
          isCopied = await this.isOriginal(p)
          if (isCopied) await this.put(p.path, to)
          this.damaged.delete(checksum) // once for each start: something may damage it each time
        } else if (isThere) this.unchecked.set(checksum, { photo: p })
        else await this.put(p.path, to)
        this.copied.add(checksum)
        this.queue.delete(checksum)
        if (!refused) this.pause = 0
        return isCopied
      } catch (err) {
        if (!await exists(p.path)) {
          this.away.set(checksum, Date.now() + RECHECK)
          this.warn(checksum, `could not share photo ${p.filename || checksum}: ${err.message}`)
          return false
        }
        // The next try starts with another photo: this one may be the trouble
        this.queue.delete(checksum)
        this.queue.set(checksum, p)
        let isFirst = !refused // those copied beside it fail too: that is one failure
        refused = true
        if (!isFirst || !await exists(path.dirname(this.room))) return false // rounds wait for the folder themselves
        this.warn(`folder ${err.code}`, `could not copy photos to the shared folder, and tries again later: ${err.message}`)
        this.pause = Math.min(Math.max(this.pause * 2, 10000), PATIENCE)
        this.tryAt = Date.now() + this.pause
        return false
      }
    }
    try {
      for (let [checksum, p] of queue) {
        await this.copies.whenFree()
        this.adapter.mustStay()
        if (this.stopped || refused) break
        if (Date.now() >= end) { this.toSend = true; break }
        this.copies.start(() => send(checksum, p))
      }
    } finally { await this.copies.idle() } // the project opened next may copy the same photo
    if (refused) this.toSend = false
  }

  /**
   * Has each photo in the room the size it must have? One question for each,
   * once for each start, for a moment in each look. What is cut short stays
   * so: a member who waits for it cannot say so, and its name is there.
   */
  async check() {
    let end = Date.now() + CHECK_TURN
    for (let [checksum, seen] of this.unchecked) {
      if (seen.until && !isDue(seen.until, Date.now(), SETTLED)) continue
      this.adapter.mustStay()
      if (this.stopped || Date.now() >= end) return
      let { photo } = seen
      try {
        let there = await fs.promises.stat(this.shared(checksum))
        let size = photo.size || (await fs.promises.stat(photo.path)).size // an old project does not know it
        if (there.size !== (this.roomKey ? this.roomKey.sealedSize(size) : size)) {
          let stamp = stampFrom(there)
          if (seen.stamp !== stamp) { this.unchecked.set(checksum, { photo, stamp, until: Date.now() + SETTLED }); continue }
          this.damaged.add(checksum)
          this.copied.delete(checksum)
          this.queue.set(checksum, photo)
        }
      } catch { /* it, or the original, is away: the next start asks again */ }
      this.unchecked.delete(checksum)
    }
  }

  async isOriginal({ path: file, checksum }) {
    return await unhurried(sumOf(await fs.promises.readFile(file))) === checksum
  }

  async put(from, to) {
    if (!this.hasFolder) { // Not recursive: a drive that dropped must not come back as a plain folder
      await fs.promises.mkdir(this.room).catch(async err => { if (!await exists(this.room)) throw err })
      this.hasFolder = true
    }
    try {
      if (this.roomKey) await fs.promises.writeFile(`${to}.part`, await unhurried(this.roomKey.sealPhoto(await fs.promises.readFile(from))))
      else await fs.promises.copyFile(from, `${to}.part`)
      await fs.promises.rename(`${to}.part`, to)
    } catch (err) {
      await fs.promises.rm(`${to}.part`, { force: true }).catch(() => {})
      throw err
    }
  }

  /**
   * Import the items this project lacks and never had, for one turn. Returns
   * what arrived. `urgent`: also what Tropy refused just before. `withRegions`:
   * see Sync.regionsWith().
   */
  async importMissing(files, options) {
    // Photos to copy next; local file → does it come, and is it here?; did a copy end well?
    let turn = { ahead: [], brought: new Map(), copied: false }
    try { return await this.importTurn(files, turn, options) } finally {
      turn.ahead = []
      await this.copies.idle() // the project opened next may copy the same photo
    }
  }

  async importTurn(files, turn, { save = () => {}, urgent = false, withRegions } = {}) {
    if (!this.adapter.isImporting()) this.landing.clear()
    let here = new Set(this.adapter.getPhotoNames())
    for (let name of here) this.had.add(name)
    this.lacking = []
    this.toFetch = false
    // A new Tropy loads its templates after the project; an import before fails
    if (!Object.keys(this.adapter.readTemplates()).length) return []
    await this.join() // what a Tropy that was killed left
    let isMissing = ({ photos }) => !photos.map(photoName).some(name => here.has(name) || this.had.has(name) || this.landing.has(name))
    let missing = files.flatMap(f => Object.entries(f.entries)
      .filter(([key, { v }]) => key.startsWith('item ') && isMissing(v))
      .map(([key, { v }]) => ({ key, by: f.name, record: v, files: v.photos.map(p => this.local(p)) })))
    for (let key of this.refused.keys()) if (!missing.some(m => m.key === key)) this.refused.delete(key)
    let waits = key => this.refused.has(key) && !isDue(this.refused.get(key).until, Date.now(), LONGEST)
    if (!urgent) missing = missing.filter(({ key }) => !waits(key))
    for (let { key } of missing) if (this.refused.has(key)) this.refuse(key, 0) // whatever keeps it now, no look asks for it at once
    if (!missing.length) return []
    // Whole items first: what was added later needs them. And one that Tropy
    // would not import must not hold up the rest.
    missing.sort((a, b) => !!a.record.with - !!b.record.with || this.failed.has(a.key) - this.failed.has(b.key))

    let there = await this.names()
    let end = Date.now() + IMPORT_TURN
    Object.assign(turn, { there, end })
    let next = 0 // the first item goes at once
    let batch = []
    let done = []
    let flush = async () => {
      let added = batch.filter(b => b.record.with).map(b => ({ photos: b.record.photos.map(photoName), with: b.record.with }))
      this.joining = [...this.joining.filter(j => !added.some(a => a.photos.includes(j.photos[0]))), ...added]
      if (added.length) save() // before they are here: killed after that, the next start joins them
      done.push(...await this.import(batch, withRegions))
      if (added.length) await this.join()
      batch = []
    }
    let later = laterPhotos(missing.filter(({ key }) => !this.failed.has(key))) // what failed goes alone: it may be the trouble
    turn.ahead = missing.filter(item => !item.record.with).flatMap(item => [item, ...(later.get(item) || [])]).flatMap(item => item.record.photos)
    for (let item of missing) {
      let { photos } = item.record
      this.adapter.mustStay()
      if (!isMissing(item.record)) continue // another member describes it too
      if (this.stopped) break
      if (item.record.with) {
        if (batch.some(b => !b.record.with)) await flush()
        if (!this.find(item.record.with)) continue // I deleted that item, or it is still to come
      }
      if (Date.now() >= end) {
        if (!await this.isReady(photos, there)) this.lacking.push(photos)
        else if (!this.failed.has(item.key)) this.toFetch = true
        continue
      }
      let lacks
      try { lacks = await this.fetch(photos, turn) } catch (err) { // this computer's disk may be full
        this.refuse(item.key)
        this.warn(`fetch ${err.code}`, `could not keep a photo from the shared folder on this computer: ${err.message}`)
        continue
      }
      if (!lacks) { this.toFetch = !this.stopped; continue } // the next turn, or start, copies the rest
      if (lacks.length) { this.lacking.push(lacks); continue }
      for (let p of photos) here.add(photoName(p))
      // What was added to it later comes with it, if it is here in full: then nothing needs joining
      for (let more of later.get(item) || []) {
        if (this.stopped || Date.now() >= end) break
        let { photos } = more.record
        if (!isMissing(more.record)) continue
        let lacks = await this.fetch(photos, turn).catch(() => photos)
        if (!lacks || lacks.length) continue // the loop comes to it
        for (let p of photos) here.add(photoName(p))
        item = { ...item, record: { ...item.record, photos: [...item.record.photos, ...photos] }, files: [...item.files, ...more.files], more: [...(item.more || []), more] }
      }
      batch.push(item)
      if (batch.length < BATCH && Date.now() < next) continue
      await flush()
      next = Date.now() + PAUSE
    }
    if (batch.length) await flush()
    return done
  }

  /** The first item here with one of these photos. Not one in the trash: nobody sees it, and Tropy 1.18 joins nothing to it. */
  find(names) {
    let { items, photos } = this.adapter._getState()
    if (!this.index || this.index.items !== items || this.index.photos !== photos) { // asked for each added photo, in a project of thousands
      let live = this.adapter.getAllItemsFull().filter(i => !i.deleted)
      let first = new Map() // photo → the number of its item in `live`
      live.forEach((item, n) => { for (let p of item.photo) if (!first.has(photoName(p))) first.set(photoName(p), n) })
      this.index = { items, photos, live, first }
    }
    let { live, first } = this.index
    return live[Math.min(...names.map(name => first.get(name) ?? Infinity))]
  }

  /** Put imported photos in the item they were added to. Photos this person moved since stay where they are. */
  async join() {
    let groups = new Map() // item → what goes into it
    let left = []
    for (let j of this.joining) {
      let from = this.find(j.photos)
      let to = this.find(j.with)
      if (!from && to) left.push(j) // a slow import may still bring them
      if (!from || !to || from === to || !from.photo.every(p => j.photos.includes(photoName(p)))) continue
      groups.set(to['@id'], [...(groups.get(to['@id']) || []), { from: from['@id'], j }])
    }
    for (let [to, parts] of groups) {
      try {
        await this.adapter.mergeItems(to, [...new Set(parts.map(p => p.from))])
      } catch (err) {
        if (err.left) throw err
        left.push(...parts.map(p => p.j))
        this.warn(`join ${to}`, `could not add ${parts.length} photo(s) to their item: ${err.message}`)
      }
    }
    this.joining = left // only now: Tropy may close, and save this, meanwhile
  }

  async import(items, withRegions = (names, work) => work()) {
    let batch = []
    for (let item of items) {
      try { await this.addTemplate(item.record); batch.push(item) } catch (err) { if (err.left) throw err; this.refuse(item.key); this.warn(item.key, `could not add ${nameOf(item.by)}’s template: ${err.message}`) }
    }
    if (!batch.length) return []
    try {
      let names = batch.map(b => b.record.photos.map(photoName))
      // An item that Tropy refused comes without its regions: they may be why. Later rounds make them.
      let drawn = await withRegions(names.map((of, i) => this.failed.has(batch[i].key) ? [] : of), regions => this.adapter.importItems(batch.map(b => toJsonLd(b, regions)), names.flat())) || []
      return batch.flatMap(item => [item, ...(item.more || [])])
        .map(({ key, by, record }) => ({ do: 'create', key: record.with ? key.replace('item', 'photo') : key, by })).concat(drawn)
    } catch (err) {
      if (err.left) throw err
      this.warn(batch[0].key, `could not import ${batch.length} item(s): ${err.message}`)
      for (let { key, record } of batch) {
        this.failed.add(key)
        if (err.running) for (let p of record.photos) this.landing.add(photoName(p))
        else this.refuse(key)
      }
      return []
    }
  }

  /** When to try this item again. */
  refuse(key, more = 1) {
    let tries = (this.refused.get(key) || { tries: 0 }).tries + more
    this.refused.set(key, { tries, until: tries < 2 && more ? 0 : Date.now() + Math.min(5000 * 2 ** tries, LONGEST) })
  }

  shared(checksum) { return path.join(this.room, this.roomKey ? this.roomKey.photoName(checksum) : checksum) }
  local(photo) { return path.join(this.dir, photo.checksum + extension(photo)) }

  /** What the room's photos folder holds: one question to a drive that may be slow, however many photos. */
  async names() {
    try { return new Set(await fs.promises.readdir(this.room)) } catch { return new Set() }
  }

  /** Did the sync app bring what an item waits for? Cheap: asked every few seconds. */
  async arrived() {
    if (this.landing.size && !this.adapter.isImporting()) return true
    if (!this.waiting) return false
    let there = await this.names()
    for (let photos of this.lacking) if (await this.isReady(photos, there)) return true
    return false
  }

  async isReady(photos, there) {
    for (let p of photos) if (!await this.isNew(p, there)) return false
    return true
  }

  /** Is this photo in the room, and not the incomplete file read before? */
  async isNew({ checksum }, there) {
    let file = this.shared(checksum)
    let name = path.basename(file)
    if (!there.has(name)) return false
    let seen = this.incomplete.get(name)
    return !seen || isDue(seen.until, Date.now(), RECHECK) || await stampOf(file) !== seen.stamp
  }

  /**
   * Make local copies of the photos. Returns those the sync app still has to
   * bring, or null if the turn ended first: a volume of 1,000 pages is one item,
   * and neither notes nor closing Tropy may wait for all of it.
   */
  async fetch(photos, turn) {
    if (!photos.every(isNamed)) return photos
    let lacks = []
    for (let p of photos) {
      let came = await this.bring(p, turn)
      if (came === null) return null
      if (!came) lacks.push(p)
    }
    return lacks
  }

  /** Is it time to end? At least one photo comes in each turn, or an item might never be here in full. */
  isOver({ end, copied }) { return this.stopped || (copied && Date.now() >= end) }

  /** Make a local copy of one photo, and meanwhile of those that come after it. False: the sync app still has to bring it. Null: the turn is over. */
  async bring(photo, turn) {
    let to = this.local(photo)
    if (!turn.brought.has(to)) {
      await this.copies.whenFree()
      if (!turn.brought.has(to) && this.isOver(turn) && !fs.existsSync(to)) return null
      this.start(photo, turn)
      this.goAhead(turn)
    }
    let { came, error } = await turn.brought.get(to)
    if (error) throw error
    return came
  }

  goAhead(turn) {
    while (turn.ahead.length && this.copies.free && !this.stopped && Date.now() < turn.end) {
      let photo = turn.ahead.shift()
      if (isNamed(photo) && !turn.brought.has(this.local(photo))) this.start(photo, turn)
    }
  }

  start(photo, turn) {
    let to = this.local(photo)
    if (turn.brought.has(to)) return // pages of one PDF
    if (fs.existsSync(to)) return void turn.brought.set(to, { came: true })
    let result
    let copy = async () => {
      try {
        let bytes = await this.isNew(photo, turn.there) && await this.read(photo.checksum)
        result = { came: !!bytes }
        if (!bytes) return false
        await fs.promises.mkdir(this.dir, { recursive: true })
        await fs.promises.writeFile(`${to}.part`, bytes)
        await fs.promises.rename(`${to}.part`, to)
        turn.copied = true
      } catch (error) {
        result = { error }
        return false
      }
    }
    turn.brought.set(to, this.copies.start(copy).then(() => { this.goAhead(turn); return result }))
  }

  /** The photo from the room, or null. */
  async read(checksum) {
    let file = this.shared(checksum)
    let name = path.basename(file)
    let stamp = await stampOf(file) // before reading: it may grow meanwhile
    let bytes
    try { bytes = await fs.promises.readFile(file) } catch {
      this.incomplete.set(name, { stamp, until: Date.now() + RETRY })
      return null
    }
    try {
      if (this.roomKey) bytes = await unhurried(this.roomKey.openPhoto(bytes))
      if (await unhurried(sumOf(bytes)) === checksum) return bytes
    } catch { /* cut, or not sealed with this key */ }
    this.incomplete.set(name, { stamp, until: Date.now() + RECHECK })
    return null
  }

  async addTemplate({ template, definition }) {
    if (!definition || isShipped(template) || this.adapter.readTemplates()[template]) return
    let { id, ...rest } = definition
    await this.adapter.createTemplate(template, rest)
  }

  warn(key, text) {
    this.failing = true
    if (this.failed.has(key)) return
    this.failed.add(key)
    this.logger.warn(`Troparcel: ${text}`)
  }
}

/** For each item, what was added to it later: item → entries. */
function laterPhotos(missing) {
  let later = new Map()
  let itemOf = new Map() // photo → its item
  for (let entry of missing) { // whole items first
    let { photos, with: others } = entry.record
    let item = others ? others.map(name => itemOf.get(name)).find(Boolean) : entry
    if (!item) continue
    if (others) later.set(item, [...(later.get(item) || []), entry])
    for (let p of photos) if (!itemOf.has(photoName(p))) itemOf.set(photoName(p), item)
  }
  return later
}

/** The MD5 of a photo. May pause (slices.js). */
function* sumOf(bytes) {
  let hash = crypto.createHash('md5')
  for (let piece of pieces(bytes)) { hash.update(piece); yield }
  return hash.digest('hex')
}

/** Work on the bytes of a photo without holding up Tropy's window: a scan of 300 MB takes half a second, or more. Little rest, for there may be hundreds. */
const unhurried = steps => inSlices(steps, () => true, { rest: 4 })

/** Its checksum names a file. */
const isNamed = p => /^[0-9a-f]{32}$/.test(p.checksum)

const exists = file => fs.promises.access(file).then(() => true, () => false)

const stampFrom = ({ mtimeMs, size, ino }) => `${mtimeMs}:${size}:${ino}`
const stampOf = file => fs.promises.stat(file).then(stampFrom, () => null)

module.exports = { Photos }
