'use strict'

const fs = require('fs')
const path = require('path')
const { createHash, randomUUID } = require('crypto')

const FOLD_AT = 1 << 20 // read in about 10 ms, and hundreds of edits long

/**
 * What this computer and the group last agreed on, kept between runs. For a
 * large project that is megabytes, and one edit changes a few hundred bytes of
 * it. So `<file>` holds a whole record, and `<file>.log` a line for each save
 * since; a log that grew long is folded into a new whole record.
 *
 * Each line starts with a sum over itself and the sum before it, and the
 * first continues the `id` of the whole record. So a line that was cut off, or
 * that follows another record, does not fit, and reading stops there: what
 * load() returns was saved exactly so, now or earlier.
 */
class Record {
  constructor(file) {
    Object.assign(this, { file, log: `${file}.log` })
    this.known = new Map() // as saved
    this.rest = {} // as saved: name → JSON
    this.from = {} // name → the value that JSON was made of
    this.id = null // of the whole record
    this.end = null // the sum that the next line continues; null: write a whole record
    this.size = 0 // of the log, in bytes
    this.last = 0 // where its last line starts
    this.left = null // what marks() said, as this window left the files
  }

  /** { known: Map, ...rest } as last saved, or null the first time here. Throws if it is there and cannot be read. */
  load() {
    let saved
    try { saved = JSON.parse(this.read(this.file)) } catch (err) { if (!(err instanceof SyntaxError)) throw err }
    if (!saved || !saved.id) return null
    let { id, known, ...rest } = saved
    this.id = this.end = id
    this.known = new Map(known)
    let bytes = this.read(this.log)
    for (let line of String(bytes).split('\n')) {
      let json = line.slice(line.indexOf(' ') + 1)
      let sum = sumOf(this.end, json)
      if (line !== `${sum} ${json}`) break
      let { known: changed, ...more } = JSON.parse(json)
      for (let [key, k] of changed) if (k) this.known.set(key, k); else this.known.delete(key)
      Object.assign(rest, more)
      this.end = sum
      this.last = this.size
      this.size += Buffer.byteLength(line) + 1
    }
    // Nothing may follow a line that does not fit: such a log is longer than I say here, and
    // the next save is whole. If no line fits, the next save empties the log.
    this.left = marks(id, this.size || bytes.length, bytes.toString('latin1', this.last, this.last + SUM))
    for (let k of this.known.values()) Object.freeze(k)
    for (let [name, v] of Object.entries(rest)) this.rest[name] = JSON.stringify(v)
    return { ...rest, known: new Map(this.known) }
  }

  /**
   * On disk when this returns. Freezes the values in `known`: what changed is
   * found by comparing objects, so one changed in place would never be saved.
   */
  save(known, rest) {
    let changed = []
    for (let [key, k] of known) {
      let was = this.known.get(key)
      if (was === k) continue
      if (!was || !isSame(was, k)) changed.push([key, k])
      this.known.set(key, Object.freeze(k))
    }
    if (this.known.size > known.size) {
      for (let key of this.known.keys()) if (!known.has(key)) { changed.push([key, null]); this.known.delete(key) }
    }
    let more = {}
    let dropped = Object.keys(this.rest).some(name => rest[name] === undefined)
    for (let [name, v] of Object.entries(rest)) {
      if (v === this.from[name] && Object.isFrozen(v)) continue // how the photos are grouped can be a megabyte
      let json = JSON.stringify(v)
      if (json !== this.rest[name]) more[name] = v
      this.rest[name] = json
      this.from[name] = v
    }

    // Another window on this project may have saved since: a line of mine would not fit its record.
    let mayAdd = this.end !== null && !dropped && this.isAsLeft()
    if (mayAdd && !changed.length && !Object.keys(more).length) return
    let { end } = this
    this.end = null // if this write fails, part of it may be there: the next is whole
    let sum = mayAdd && this.addLine(end, { known: changed, ...more })
    // ... or just now, before my line
    this.end = sum && this.isAsLeft() ? sum : this.writeWhole(known, rest)
  }

  /** A file that is not there is empty. One that is locked, say, must not look so: it would be written over. */
  read(file) {
    try { return fs.readFileSync(file) } catch (err) {
      if (err.code === 'ENOENT') return Buffer.alloc(0)
      throw new Error(`Troparcel’s record of this project cannot be read, so nothing is shared or received until it can: ${err.message}`)
    }
  }

  /** The new end, or null if the log is full. */
  addLine(end, change) {
    let json = JSON.stringify(change)
    let sum = sumOf(end, json)
    let line = `${sum} ${json}\n`
    let length = Buffer.byteLength(line)
    if (this.size + length > FOLD_AT) return null
    fs.writeFileSync(this.log, line, { flag: this.size ? 'a' : 'w' })
    this.last = this.size
    this.size += length
    this.left = marks(this.id, this.size, sum)
    return sum
  }

  /**
   * The old log stays until the next save: its lines do not fit the new id.
   * `flush`: after a power cut, some disks have the new name and not yet what is in it.
   */
  writeWhole(known, rest) {
    let id = randomUUID()
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ id, ...rest, known: [...known] }), { flush: true })
    let log = at(this.log, 0, SUM) // before the rename: what another window adds after it shows
    fs.renameSync(`${this.file}.tmp`, this.file)
    this.rest = Object.fromEntries(Object.entries(rest).map(([name, v]) => [name, JSON.stringify(v)]))
    this.id = id
    this.size = this.last = 0
    this.left = marks(id, log.size, log.text)
    return id
  }

  /**
   * Did no other window save? Both files are asked for what is in them, as
   * a disk's clock may be too coarse to show it. A line's sum stands for
   * every line before it.
   */
  isAsLeft() {
    let log = at(this.log, this.last, SUM)
    return marks(at(this.file, ID_AT, ID).text, log.size, log.text) === this.left
  }
}

const SUM = 32 // characters
const ID = 36
const ID_AT = '{"id":"'.length
const marks = (id, size, sum) => `${id} ${size} ${sum}`

/** So much of a file from there on, and the size of the whole; nothing if it cannot be read. */
function at(file, start, length) {
  let fd
  try {
    fd = fs.openSync(file)
    let bytes = Buffer.alloc(length)
    return { text: bytes.toString('latin1', 0, fs.readSync(fd, bytes, 0, length, start)), size: fs.fstatSync(fd).size }
  } catch { return { text: '', size: 0 } } finally { if (fd !== undefined) fs.closeSync(fd) }
}

const sumOf = (before, json) => createHash('sha256').update(`${before} ${json}`).digest('hex').slice(0, SUM)

/** Most values are the same object in both, so this seldom compares text. */
function isSame(a, b) {
  let names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every(n => a[n] === b[n] || JSON.stringify(a[n]) === JSON.stringify(b[n]))
}

module.exports = { Record }
