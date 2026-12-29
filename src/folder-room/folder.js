'use strict'

const fs = require('fs')
const path = require('path')
const { nameOf } = require('./plan')
const { personOf, safeName } = require('./keys')
const { pack, unpack, entryCheck, tagOf, Refused } = require('./member-file')

const OPEN = '.troparcel'
const SEALED = '.sealed'
const PATIENCE = 10 * 60 * 1000 // a sync app may leave a file cut, or old, for a while
const PACE = 25 // bytes per ms: how fast a member may fill the sync app's queue

let abandoned = 0 // writes this window gave up: each may still hold its temporary file open

/**
 * The room: a folder the group already syncs (Nextcloud, Dropbox, a network
 * share). One file per member and project (member-file.js), and only that
 * member writes it, so no write can meet another. `photos/` holds shared
 * photos.
 *
 * Anyone who can edit the folder can put any file in it. So a name belongs
 * to the first key seen for it (`pins`), and a file older than one seen
 * before (`revs`) counts as not there.
 *
 *   saved  what state() gave last time, or null: this project joins now
 */
class Folder {
  constructor({ dir, me, signer, roomKey = null, saved = null, now = Date.now }) {
    Object.assign(this, { dir, me, signer, roomKey, now })
    this.own = roomKey ? `${roomKey.memberName(me)}${SEALED}` : `${safeName(me)}-${tagOf(me)}${OPEN}`
    this.pins = new Map(saved ? saved.pins : [])
    let mine = this.pins.get(personOf(me))
    if (mine && mine !== signer.key) throw new Error(`“${signer.file}” is not the key you used in this room before, so the others would not believe your work is yours. Put your old key file back, or choose another name. Nothing was shared.`)
    this.pins.set(personOf(me), signer.key)
    this.revs = new Map(saved ? saved.revs : []) // member → { rev, sig } of the newest file seen
    this.seen = new Map() // file name → its stamp when read() read it, or write() wrote it
    this.parsed = new Map() // file name → { stamp, file }
    this.best = new Map() // member → their newest file
    this.broken = new Map() // file name → since when it cannot be read
    this.old = new Map() // member → since when only an older file is there
    this.refused = [] // what the page says about files that will not do
    this.last = null // the content of my file, if it is in the folder as I wrote it
    this.wroteAt = this.nextWrite = 0
    this.kept = [] // what of mine cannot be shared
    this.accepts = entryCheck(me)
    this.waiting = false // a change waits for nextWrite
    this.looked = null // file name → { stamp, bytes or err }, from a look that no read() or write() followed yet
    this.writing = null // while the drive takes my file: a promise
    this.closed = false
  }

  state() { return { pins: [...this.pins], revs: [...this.revs] } }

  names() {
    if (!fs.existsSync(this.dir)) throw this.missing()
    return fs.readdirSync(this.dir).filter(isMemberFile)
  }

  missing() { return new Error(`The shared folder “${this.dir}” is not on this computer.`) }

  /**
   * Did a file come, go or change since read() saw it? What write() wrote did
   * not. On a network drive each answer may take long, or never come: this
   * waits without stopping Tropy, and asks one thing at a time, because Node
   * has only four threads for all the files Tropy opens. It also reads what is
   * new, so that the read() after it need not ask the drive anything.
   */
  async changed() {
    let { seen } = this
    let looked = this.looked = new Map()
    let names = await fs.promises.readdir(this.dir).catch(() => { throw this.missing() })
    names = names.filter(isMemberFile)
    let news = names.length !== seen.size
    for (let n of names) {
      let file = path.join(this.dir, n)
      let found = { stamp: await fs.promises.stat(file).then(stampFrom, () => '') } // before the file is read, as in read()
      if (found.stamp !== seen.get(n)) {
        news = true
        await fs.promises.readFile(file).then(bytes => { found.bytes = bytes }, err => { found.err = err })
      }
      looked.set(n, found)
    }
    return news
  }

  /** '' for a file that is gone, or cannot be looked at. */
  stamp(name) {
    try { return stampOf(path.join(this.dir, name)) } catch { return '' }
  }

  /** Is a write due that had to wait? */
  get due() { return this.waiting && !this.mustWait(this.now()) }

  /** Also over when the clock was set back. */
  mustWait(now) { return now < this.nextWrite && now >= this.wroteAt }

  /**
   * Every member's newest file that passes all checks: `files`, as
   * [{ name, rev, wrote, items, entries }].
   *
   *   newer  my own file is newer than my record: another computer wrote it,
   *          or the record came from a backup
   *   hold   joining, and a file is still being copied: do nothing yet
   *
   * `looked`: changed() has just ended; take what it saw. What changed since
   * has another stamp, and the next look finds it.
   *
   * Throws when this invite does not fit the room that it joins. Later, a
   * file of the wrong kind is one more file to ignore: anyone could add it.
   */
  read({ joining = false, looked = false } = {}) {
    let look = looked && this.looked
    this.looked = null
    let names = look ? [...look.keys()] : this.names()
    let sealed = names.filter(n => n.endsWith(SEALED))
    if (joining && !this.roomKey && sealed.length) throw new Error('This is a private room. Ask for the full invite, with key= in it. Nothing was shared.')
    if (joining && this.roomKey && names.length && !sealed.length) throw new Error('This room is not private, but your invite says it is. Ask for the right invite. Nothing was shared.')

    this.refused = []
    let foreign = 0
    let found = []
    this.seen = new Map()
    for (let name of names) {
      let { stamp, ...got } = look ? look.get(name) : { stamp: this.stamp(name) } // before the file is read: what changes after this is seen next time
      this.seen.set(name, stamp)
      if (name.endsWith(SEALED) !== !!this.roomKey) { this.refuse(name, this.roomKey ? 'is not encrypted' : 'is encrypted, and this room is not'); continue }
      try {
        found.push({ file: name, ...this.parse(name, stamp, got) })
        this.broken.delete(name)
      } catch (err) {
        if (err.code === 'ENOENT') continue
        if (err instanceof Refused) {
          this.refuse(name, err.message)
          this.broken.delete(name)
          if (err.foreign) foreign++
        } else if (!this.broken.has(name)) this.broken.set(name, this.now())
      }
    }
    for (let name of this.broken.keys()) if (!names.includes(name)) this.broken.delete(name)
    if (joining && foreign && foreign === sealed.length) throw new Error('Your invite has a different key from this room. Ask for the invite again. Nothing was shared.')
    if (joining && [...this.broken.values()].some(since => this.now() - since < PATIENCE)) return { files: [], newer: false, hold: true }

    let trusted = this.trust(found, joining)
    let there = new Map()
    for (let f of trusted) {
      let { name } = f.data
      if (!there.has(name) || isLater(f, there.get(name))) there.set(name, f)
      if (!this.best.has(name) || isLater(f, this.best.get(name))) this.best.set(name, f)
    }
    let mine = this.best.get(this.me)
    let had = this.revs.get(this.me)
    let newer = !!mine && !joining && (!had || isLater(mine, had))

    let files = []
    for (let [name, f] of this.best) {
      let seen = this.revs.get(name)
      if (seen && isLater(seen, f)) continue
      this.revs.set(name, { rev: revOf(f), sig: f.sig })
      files.push(f.data)
    }
    for (let [name, f] of there) {
      if (name === this.me || !isLater(this.revs.get(name), f)) this.old.delete(name)
      else if (!this.old.has(name)) this.old.set(name, this.now())
    }

    // Damaged, gone, or put back to an older version by a sync app: write it again.
    let own = found.find(f => f.file === this.own)
    if (!own || own.sig !== (this.revs.get(this.me) || {}).sig) this.last = null
    else if (this.last === null) this.last = JSON.stringify({ entries: own.data.entries, items: own.data.items })
    return { files, newer, hold: false }
  }

  parse(name, stamp, { bytes, err: failed } = {}) {
    let hit = this.parsed.get(name)
    if (!hit || !stamp || hit.stamp !== stamp) {
      if (failed) throw failed
      hit = { stamp }
      try { hit.file = unpack(bytes || fs.readFileSync(path.join(this.dir, name)), this.roomKey) } catch (err) {
        if (!(err instanceof Refused)) throw err
        hit.refused = err
      }
      this.parsed.set(name, hit)
    }
    if (hit.refused) throw hit.refused
    return hit.file
  }

  /** The files whose key belongs to the name in them. A new name is pinned. */
  trust(found, joining) {
    let keys = new Map() // person → the keys that sign as them
    for (let f of found) {
      let person = personOf(f.data.name)
      keys.set(person, (keys.get(person) || new Set()).add(f.key))
    }
    let self = personOf(this.me)
    if (joining && keys.has(self) && !keys.get(self).has(this.signer.key)) {
      let name = nameOf(this.me)
      throw new Error(`Someone called ${name} is already here. Choose another name, such as ${name}-laptop. If ${name} is you, copy “${this.signer.file}” from your other computer to the same place on this one. Nothing was shared.`)
    }
    let other = joining && found.find(f => f.key === this.signer.key && f.data.name !== this.me && personOf(f.data.name) === self && projectOf(f.data.name) === projectOf(this.me))
    if (other) throw new Error(`You are already here as “${nameOf(other.data.name)}”. Write your name that way again, or your earlier notes would count as someone else’s. Nothing was shared.`)
    for (let [person, ks] of keys) if (!this.pins.has(person) && ks.size === 1) this.pins.set(person, [...ks][0])
    return found.filter(f => {
      let who = nameOf(f.data.name)
      let pin = this.pins.get(personOf(f.data.name))
      if (pin === f.key) return true
      this.refuse(f.file, pin ? `says it is from ${who}, but it is signed with a different key` : `says it is from ${who}, and so does a file with another key`)
      return false
    })
  }

  refuse(name, why) { this.refused.push(`${name} ${why}. It was ignored.`) }

  /** What the page says about the files, now. */
  problems() {
    let late = since => this.now() - since >= PATIENCE
    let texts = [...this.refused]
    let copying = [...this.broken].filter(([, since]) => !late(since)).map(([name]) => name)
    let damaged = [...this.broken].filter(([, since]) => late(since)).map(([name]) => name)
    if (copying.length) texts.push(`Your sync app is still copying: ${copying.join(', ')}.`)
    if (this.kept.length) texts.push(`Too large, or of a form Troparcel does not know, so the others do not see it: ${this.kept.join('; ')}.`)
    if (damaged.length) texts.push(`Still being copied, or damaged: ${damaged.join(', ')}. The others do not lose anything by it.`)
    for (let [name, since] of this.old) if (late(since)) texts.push(`The file of ${nameOf(name)} in the folder is older than one seen before. It was ignored.`)
    return texts
  }

  /**
   * One entry the others cannot take would make them refuse this whole file.
   * Leave it out, or keep what they have of it: they would take a missing
   * note for a deleted one.
   */
  acceptable(entries) {
    let before = this.best.has(this.me) ? this.best.get(this.me).data.entries : {}
    this.kept = []
    let out = {}
    for (let [key, e] of Object.entries(entries)) {
      if (this.accepts(key, e)) out[key] = e
      else {
        let { html, text, name } = e.v || {}
        this.kept.push(`${key.split(' ')[0]} “${String(html || text || name || '').replace(/<[^<>]*>/g, ' ').trim().slice(0, 40)}”`)
        if (before[key]) out[key] = before[key]
      }
    }
    return out
  }

  /**
   * Publish { entries, items } if it changed. A large file is not written
   * again at once, unless `urgent`: every write is a whole upload.
   * `save` must keep state() on disk: a file newer than the record would
   * look like another computer's.
   *
   * A slow drive holds up only this round, not Tropy. Until it is done, `last`
   * is null and `revs` is ahead of the file: as after a crash there, the next
   * round writes again.
   */
  async write(content, { urgent = false, save }) {
    content = { ...content, entries: this.acceptable(content.entries) }
    let body = JSON.stringify(content)
    this.waiting = body !== this.last
    if (!this.waiting) return
    let now = this.now()
    if (!urgent && this.mustWait(now)) return
    let data = { name: this.me, rev: Math.max(now, (this.revs.get(this.me) || { rev: 0 }).rev + 1), wrote: new Date(now).toISOString(), items: content.items, entries: content.entries }
    let { bytes, sig } = await pack(data, this.signer, this.roomKey)
    this.last = this.looked = null
    this.revs.set(this.me, { rev: data.rev, sig })
    save()
    this.writing = this.put(bytes)
    let stamp
    try { stamp = await this.writing } finally { this.writing = null }
    let file = { data, key: this.signer.key, sig }
    this.seen.set(this.own, stamp)
    this.parsed.set(this.own, { stamp, file })
    this.best.set(this.me, file)
    this.last = body
    this.waiting = false
    // Small files need no pause: rounds are seconds apart already.
    this.wroteAt = now
    this.nextWrite = bytes.length / PACE > 2000 ? now + bytes.length / PACE : 0
  }

  /** Make `bytes` my file, whole or not at all. Returns its stamp. */
  async put(bytes) {
    let to = path.join(this.dir, this.own)
    let part = `${to}.tmp${abandoned || ''}`
    let still = done => { if (this.closed) throw new Error('Troparcel stopped before the shared folder took your file. It is sent the next time.'); return done }
    await fs.promises.writeFile(part, bytes).catch(err => { throw err.code === 'ENOENT' ? this.missing() : err }).then(still)
    // A rename keeps the stamp. Taken after it, it could be of a file that
    // this person's other computer put there in between.
    let stamp = await fs.promises.stat(part).then(stampFrom).then(still)
    await fs.promises.rename(part, to).then(still)
    return stamp
  }

  /**
   * Nobody waits for the write in progress any more. When the drive answers,
   * the round that wrote must not go on: another may run on this project.
   */
  close() {
    if (this.writing) abandoned++
    this.closed = true
  }
}

const projectOf = member => member.slice(nameOf(member).length)
const revOf = f => f.data ? f.data.rev : f.rev

/** Of two versions with one number, everyone must choose the same. */
const isLater = (a, b) => revOf(a) > revOf(b) || (revOf(a) === revOf(b) && a.sig > b.sig)

const isMemberFile = name => name.endsWith(OPEN) || name.endsWith(SEALED)

const stampOf = file => stampFrom(fs.statSync(file))
const stampFrom = ({ mtimeMs, size, ino }) => `${mtimeMs}:${size}:${ino}`

module.exports = { Folder }
