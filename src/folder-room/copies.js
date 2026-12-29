'use strict'

const fs = require('fs')
const path = require('path')

const FULL = 5e6 // bytes; then the file becomes `.old`, and the `.old` before it goes

/**
 * What this project held before the group changed it: one line of JSON for
 * each value a round replaces or removes, newest last. For a person who
 * wants something back.
 */
class Copies {
  constructor(file) { this.file = file }

  /** Throws when it cannot write: then the change must not happen either. */
  keep(...copies) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    let size = 0
    try { size = fs.statSync(this.file).size } catch { /* the first copy */ }
    if (size > FULL) fs.renameSync(this.file, `${this.file}.old`)
    fs.appendFileSync(this.file, copies.map(copy => JSON.stringify({ at: new Date().toISOString(), ...copy }) + '\n').join(''))
  }
}

module.exports = { Copies }
