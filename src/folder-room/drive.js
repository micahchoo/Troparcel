'use strict'

const SILENCE = 30 * 1000 // ms: a drive that has not answered for so long is a problem to show

let abandoned = 0 // in this window

/**
 * What a round waits for on the shared folder's drive, which may be slow, or
 * never answer. Closing gives up a round that is stuck there. Tropy may load
 * the plugin again at once, and then another room works on this project: so
 * a round that was given up ends where it waited, as one whose project was
 * closed does (`mustStay` throws), and writes nothing more.
 */
class Drive {
  constructor(mustStay = () => {}) {
    this.mustStay = mustStay
    this.asking = null // rounds do not overlap, so there is one at a time
    this.givenUp = false
    this.onSilence = () => {}
    this.turn = abandoned // names this room's temporary files: one given up may still be written
  }

  /** The result of `work`, unless the project was closed meanwhile. */
  async ask(work) {
    this.asking = work
    try { return await work } finally {
      this.asking = null
      this.mustStay()
    }
  }

  /** The result of `work`; if it takes very long, the page tells. Not for photos: a large one may. */
  async hear(work) {
    this.hush()
    let silence = this.silence = setTimeout(() => this.onSilence(), SILENCE)
    try { return await work } finally { clearTimeout(silence) }
  }

  hush() { clearTimeout(this.silence) }

  giveUp() {
    abandoned++
    this.givenUp = true
  }
}

module.exports = { Drive }
