'use strict'

/**
 * What Troparcel did recently, kept for the dashboard: a few hundred
 * events in memory, newest first. Nothing here is saved or shared.
 *
 *   let journal = new Journal()
 *   journal.event('alice added 3 notes, on one item')
 *   journal.problem('The shared folder is not on this computer')
 *   journal.recent()          // [{ at, text }]
 *
 * Problems are written for the person reading the dashboard, where each
 * one happens; technical detail stays in Tropy's log. (Recording every
 * log warning showed people lines like "applyTemplates failed".)
 */
class Journal {
  constructor(size = 200) {
    this.size = size
    this._events = []
    this._problems = []
  }

  event(text, detail = {}) {
    this._push(this._events, { at: Date.now(), text, ...detail })
  }

  problem(text) {
    // Repeated problems (a folder missing for an hour) are one line with a count.
    let last = this._problems[0]
    if (last && last.text === text) {
      last.count++
      last.at = Date.now()
      return
    }
    this._push(this._problems, { at: Date.now(), text, count: 1 })
  }

  recent(n = 30) {
    return this._events.slice(0, n)
  }

  problems(n = 20) {
    return this._problems.slice(0, n)
  }

  _push(list, entry) {
    list.unshift(entry)
    if (list.length > this.size) list.length = this.size
  }
}

module.exports = { Journal }
