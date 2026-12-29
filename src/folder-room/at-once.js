'use strict'

const MOST = 3 // Node has 4 threads for files, and Tropy's database uses the same ones
const QUICK = 500 // ms

/**
 * Copies files one at a time, and up to three at once while each is quick.
 * On a drive that answers late, that hides most of the waiting. On a slow
 * line, three at once would only all arrive later.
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

  get free() { return this.running.size < (this.quick ? MOST : 1) }

  start(work) {
    let began = Date.now()
    let run = work().then(did => {
      this.running.delete(run)
      if (did !== false) this.quick = Date.now() - began < QUICK
      return did
    })
    this.running.add(run)
    return run
  }

  async whenFree() { while (!this.free) await Promise.race(this.running) }

  async idle() { while (this.running.size) await Promise.all(this.running) }
}

module.exports = { AtOnce }
