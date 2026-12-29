'use strict'

const QUICK = 1000 // ms

// Node has 4 threads for files, and Tropy saves with the same ones. A drive
// that no longer answers keeps the thread of each copy, and a look at the
// folder keeps one more. With all 4 gone, Tropy cannot save. So there is one
// second copy, for all rooms together.
let second = null

/**
 * Copies files one at a time, or two at once while each is quick. On a drive
 * that answers late, that hides much of the waiting. On a slow line, two at
 * once would only both arrive later.
 *
 *   await copies.whenFree()
 *   copies.start(async () => ...)   // false: this one says nothing about the drive. It must not reject.
 *   await copies.idle()
 */
class AtOnce {
  constructor() {
    this.running = new Set()
    this.quick = false
  }

  get free() { return !this.running.size || (this.quick && !second && this.running.size < 2) }

  start(work) {
    let began = Date.now()
    let run = work().then(did => {
      this.running.delete(run)
      if (second === this && this.running.size < 2) second = null
      if (did !== false) this.quick = Date.now() - began < QUICK
      return did
    })
    if (this.running.size) second = this
    this.running.add(run)
    return run
  }

  async whenFree() { while (!this.free) await Promise.race(this.running) }

  async idle() { while (this.running.size) await Promise.all(this.running) }
}

module.exports = { AtOnce }
