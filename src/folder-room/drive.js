'use strict'

const SILENCE = 30 * 1000 // ms: a drive that has not answered for so long is a problem to show

// What the rooms of this window asked of their folders and is not answered yet: { drive, folder, work }.
const open = new Set()

/**
 * What is asked of the shared folder's drive, which may be slow, or never
 * answer. Closing gives up a round that is stuck there: when the drive answers
 * after all, that round ends where it waited, as one whose project was closed
 * does (`mustStay` throws).
 *
 * Tropy may load the plugin again at once. The new room asks nothing until
 * the drive has answered the one before it. Each question holds one of the 4
 * threads that Node has for files, and Tropy saves with the same ones. It also
 * keeps the two from writing the same file.
 */
class Drive {
  constructor(folder, mustStay = () => {}) {
    Object.assign(this, { folder, mustStay })
    this.asking = new Set() // what the round waits for
    this.ended = false // the room stopped
    this.onSilence = () => {}
  }

  /** The result of `work`, unless the project was closed meanwhile. */
  async ask(work) {
    this.asking.add(work)
    try { return await this.track(work) } finally {
      this.asking.delete(work)
      this.mustStay()
    }
  }

  /** The answer to `question`; if it takes very long, the page tells. Not for photos: a large one may. */
  async hear(question) {
    this.hush()
    let silence = this.silence = setTimeout(() => this.onSilence(), SILENCE)
    try {
      let before = [...open].filter(o => o.folder === this.folder && o.drive.ended)
      if (before.length) {
        await Promise.allSettled(before.map(o => o.work))
        this.mustStay()
      }
      return await this.track(question())
    } finally { clearTimeout(silence) }
  }

  async track(work) {
    let asked = { drive: this, folder: this.folder, work }
    open.add(asked)
    try { return await work } finally { open.delete(asked) }
  }

  hush() { clearTimeout(this.silence) }
}

module.exports = { Drive }
