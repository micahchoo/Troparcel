'use strict'

let abandoned = 0 // in this window

/**
 * What a round waits for on the shared folder's drive, which may be slow, or
 * never answer. Closing gives up a round that is stuck there. Tropy may load
 * the plugin again at once, and then another room works on this project: so
 * a round that was given up ends where it waited, and changes nothing more.
 */
class Drive {
  constructor() {
    this.asking = null // rounds do not overlap, so there is one at a time
    this.closed = false
    this.turn = abandoned // names this room's temporary file: one given up may still be written
  }

  /** The result of `work`, unless nobody waits for it any more. */
  async ask(work) {
    this.asking = work
    try { return await work } finally {
      this.asking = null
      if (this.closed) throw new Error('Troparcel stopped before the shared folder answered.') // eslint-disable-line no-unsafe-finally
    }
  }

  giveUp() {
    abandoned++
    this.closed = true
  }
}

module.exports = { Drive }
