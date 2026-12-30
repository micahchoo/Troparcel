'use strict'

const timers = require('node:timers')

/**
 * The database of a fake Tropy, on a disk where a write takes long, with
 * SQLite's lock: one connection writes, and who finds it taken sleeps, looks
 * again, and gives up after Tropy's `busy_timeout`. There is no queue. The
 * steps of the sleep were seen in the real Tropy 1.17.3 (its calls of nanosleep).
 *
 * It has a time of its own, so a test of minutes takes a moment, and is the
 * same each time. Node's `timers` and performance.now() follow it. The global
 * setTimeout does not: in a hidden window Chromium holds that up for 1 s.
 *
 *   let disk = slowDisk(t, tropy, { takes: action => 170 })  // ms with the lock;
 *                                                         // `reads`: ms before that, without it
 *   disk.write('access', 170).then(error => …)               // by another connection
 *   await disk.until(promise)                                // time goes on until then
 *   disk.waits                                               // { what, ms, error } of each write
 */
const SLEEPS = [1, 2, 5, 10, 15, 20, 25, 25, 25, 50, 50, 100]
const BUSY_TIMEOUT = 5000
const BETWEEN = 2 // ms that Tropy needs before it asks for the lock, and again after it

function slowDisk(t, tropy, { takes, reads = () => 0 }) {
  let now = 0, due = [], isLocked = false
  let at = (ms, fn) => { let timer = { at: now + ms, fn }; due.push(timer); return timer }
  let sleep = ms => new Promise(resolve => at(ms, resolve))
  t.mock.method(performance, 'now', () => now)
  t.mock.method(timers, 'setTimeout', (fn, ms) => at(ms, fn))
  t.mock.method(timers, 'clearTimeout', timer => { due = due.filter(x => x !== timer) })

  let disk = {
    waits: [],
    get now() { return now },
    sleep,
    /** Resolves with the error, or null. */
    async write(what, ms) {
      let from = now, error = null
      for (let n = 0; isLocked && !error; n++) {
        let step = Math.min(SLEEPS[n] ?? 100, from + BUSY_TIMEOUT - now)
        if (step > 0) await sleep(step)
        else error = 'SQLITE_BUSY: database is locked'
      }
      disk.waits.push({ what, ms: now - from, error })
      if (error) return error
      isLocked = true
      await sleep(ms)
      isLocked = false
      return null
    },
    /** The longest that a write of `what` waited, and how many failed. */
    of(what) {
      let waits = disk.waits.filter(w => w.what === what)
      return { count: waits.length, longest: Math.max(0, ...waits.map(w => w.ms)), failed: waits.filter(w => w.error).length }
    },
    async until(work) {
      let done = false
      work = Promise.resolve(work).finally(() => { done = true })
      work.catch(() => {})
      while (!done) {
        for (let i = 0; i < 5 && !done; i++) await new Promise(resolve => setImmediate(resolve)) // all that needs no time
        if (done || !due.length) continue // real files are read meanwhile
        due.sort((a, b) => a.at - b.at)
        let timer = due.shift()
        now = timer.at
        timer.fn()
      }
      return work
    }
  }

  let failed = new Map()
  tropy.fails = action => failed.get(action.meta.seq)
  tropy.perform = async (action, end) => {
    await sleep(BETWEEN + reads(action))
    let error = await disk.write(action.type, takes(action))
    if (error) failed.set(action.meta.seq, error)
    await sleep(BETWEEN)
    end()
  }
  return disk
}

module.exports = { slowDisk }
