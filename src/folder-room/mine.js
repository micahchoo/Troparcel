'use strict'

/**
 * What this member's file holds: the entries they were the last to change,
 * sorted by key. A large project has tens of thousands and one edit changes
 * one of them, so the others are kept from round to round.
 */
class Mine {
  constructor(me) {
    this.me = me
    this.of = new Map() // key → what `known` had when its entry was made
    this.entries = Object.freeze({}) // key → { at, v }
  }

  /**
   * { key: entry }, the same object again if nothing changed. `known` must hold
   * a new object where something changed, as record.js needs too. All of it is
   * frozen: it is given out again.
   */
  from(known) {
    let of = new Map(), more = false
    for (let [key, k] of known) {
      if (k.by !== this.me) continue
      of.set(key, k)
      if (this.of.get(key) !== k) more = true
    }
    if (!more && of.size === this.of.size) return this.entries
    let entries = {}
    for (let key of [...of.keys()].sort()) {
      let k = of.get(key)
      entries[key] = this.of.get(key) === k ? this.entries[key] : Object.freeze({ at: k.at, v: k.v })
    }
    this.of = of
    return (this.entries = Object.freeze(entries))
  }
}

module.exports = { Mine }
