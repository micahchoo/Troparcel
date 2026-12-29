'use strict'

const timers = require('timers') // Node's: see room.js

/**
 * Long work that need not hold up Tropy's window: a generator does it, and
 * may be stopped at each `yield`. finish() does all of it at once,
 * inSlices() a few ms at a time.
 */
const WORK = 8, REST = 16 // ms
const pace = { every: 64 } // steps; to pause at each one makes a whole plan a fifth slower. Tests do, to stop anywhere.

/** For `if (isPause()) yield` in a loop over many small things. */
function pauses() {
  let n = 0
  return () => n++ % pace.every === 0
}

/** All of it now. Returns what the generator returns. */
function finish(steps) {
  for (;;) {
    let { done, value } = steps.next()
    if (done) return value
  }
}

const wait = (ms = REST) => new Promise(resolve => timers.setTimeout(resolve, ms))

/** The same, without holding up the window. null once `goOn`, asked before each slice, says no. */
async function inSlices(steps, goOn, { work = WORK, rest = REST } = {}) {
  while (goOn()) {
    let end = performance.now() + work
    do {
      let { done, value } = steps.next()
      if (done) return value
    } while (performance.now() < end)
    await wait(rest)
  }
  return null
}

module.exports = { pace, pauses, finish, inSlices, wait }
