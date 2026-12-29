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
    this.end = null // the sum that the next line continues; null: write a whole record
    this.size = 0 // of the log
    this.left = null // both files' stamps, as this window left them
  }

  /** { known: Map, ...rest } as last saved, or null the first time here. */
  load() {
    this.left = this.stamps()
    let saved
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { /* first time here */ }
    if (!saved) return null
    let { id = null, known, ...rest } = saved // no id: from before there was a log
    this.end = id
    this.known = new Map(known)
    let text = ''
    try { text = fs.readFileSync(this.log, 'utf8') } catch { /* nothing since */ }
    for (let line of text.split('\n')) {
      let json = line.slice(line.indexOf(' ') + 1)
      let sum = sumOf(this.end, json)
      if (line !== `${sum} ${json}`) break
      let { known: changed, ...more } = JSON.parse(json)
      for (let [key, k] of changed) if (k) this.known.set(key, k); else this.known.delete(key)
      Object.assign(rest, more)
      this.end = sum
      this.size += line.length + 1
    }
    // Nothing may follow a line that does not fit. If none fits, the first save empties the log.
    if (this.size && this.size !== text.length) this.end = null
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
      let json = JSON.stringify(v)
      if (json !== this.rest[name]) more[name] = v
      this.rest[name] = json
    }

    // Another window on this project may have saved since: a line of mine would not fit its record.
    let mayAdd = this.end !== null && !dropped && this.stamps() === this.left
    if (mayAdd && !changed.length && !Object.keys(more).length) return
    let { end } = this
    this.end = null // if this write fails, part of it may be there: the next is whole
    this.end = (mayAdd && this.addLine(end, { known: changed, ...more })) || this.writeWhole(known, rest)
    this.left = this.stamps()
  }

  /** The new end, or null if the log is full. */
  addLine(end, change) {
    let json = JSON.stringify(change)
    let sum = sumOf(end, json)
    let line = `${sum} ${json}\n`
    if (this.size + line.length > FOLD_AT) return null
    fs.writeFileSync(this.log, line, { flag: this.size ? 'a' : 'w' })
    this.size += line.length
    return sum
  }

  /** The old log stays until the next save: its lines do not fit the new id. */
  writeWhole(known, rest) {
    let id = randomUUID()
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ id, ...rest, known: [...known] }))
    fs.renameSync(`${this.file}.tmp`, this.file)
    this.rest = Object.fromEntries(Object.entries(rest).map(([name, v]) => [name, JSON.stringify(v)]))
    this.size = 0
    return id
  }

  stamps() {
    return [this.file, this.log].map(file => {
      try {
        let { mtimeMs, size, ino } = fs.statSync(file)
        return `${mtimeMs}:${size}:${ino}`
      } catch { return '' }
    }).join()
  }
}

const sumOf = (before, json) => createHash('sha256').update(`${before} ${json}`).digest('hex').slice(0, 32)

/** Most values are the same object in both, so this seldom compares text. */
function isSame(a, b) {
  let names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every(n => a[n] === b[n] || JSON.stringify(a[n]) === JSON.stringify(b[n]))
}

module.exports = { Record }
