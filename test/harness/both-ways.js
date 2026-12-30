'use strict'

/**
 * From here on, whenever a round plans only what changed, everything is
 * planned too, with a Troparcel that kept nothing from earlier rounds. The two
 * must decide the same. A test of whole groups gets this by loading it:
 *
 *   node --import ./test/setup.js --import ./test/harness/both-ways.js test/scenarios/photos.test.js
 */
const assert = require('node:assert/strict')
const { Sync } = require('../../src/folder-room/sync')
const { pace } = require('../../src/folder-room/slices')
const { Changed, Known } = require('../../src/folder-room/changed')
const { StoreAdapter } = require('../../src/store-adapter')

Changed.MOST = Infinity // the projects of tests are small
const count = { rounds: 0, parts: 0, partsWithWork: 0, partsApart: 0, again: 0, checks: 0, stopped: 0 }

/** Uuids made since Tropy started are random. Call them by the thing they were made for. */
const namer = tropy => {
  let names = new Map([...tropy.uuids].map(([at, uuid]) => [uuid, `<${at}>`]))
  return things => [...things].map(x => JSON.stringify(x).replace(/[0-9a-f]{16}-[0-9a-f]{8}-[0-9a-f-]{27}/g, u => names.get(u) || u)).sort()
}

function decided(sync, ops) {
  let name = namer(sync.tropy)
  let { items, ids, groups } = sync.local
  return {
    known: name(sync.known), ops: name(ops), differences: name(sync.differences), waiting: name(sync.waiting), apart: name(sync.apart),
    items: name(items), ids: name([...ids].filter(([place]) => !place.startsWith('s:'))), groups: Object.entries(groups), // `ids` keeps selections that went
    latest: sync.tropy.adapter.latestChange(sync.tropy.adapter.store.getState())
  }
}

let { plan } = Sync.prototype
pace.every = 1 // stop anywhere
Sync.prototype.plan = function (files, how = {}) {
  let everything = Object.assign(Object.create(this), {
    known: new Known(this.known), changed: new Changed(this.me),
    tropy: Object.assign(Object.create(this.tropy), { uuids: new Map(this.tropy.uuids), adapter: new StoreAdapter(this.tropy.adapter.store, this.logger) })
  })
  let parts = this.parts
  let result = plan.call(this, files, how)
  count.rounds++
  if (this.parts > parts) {
    count.parts++
    if (result.ops.length) count.partsWithWork++
    if (result.ops.length && this.apart.length) count.partsApart++ // someone groups an item otherwise
  }
  try {
    assert.deepEqual(decided(this, result.ops), decided(everything, plan.call(everything, files, how).ops))
    assert.ok(!this.distrust, 'a round overlooked a change')
  } catch (err) {
    process.exitCode = 1 // whoever catches it
    console.error(`${process.env.SEED ? `seed ${process.env.SEED}: ` : ''}${err.stack}`)
    throw err
  }
  return result
}

if (process.env.COUNT) process.on('exit', () => { if (count.rounds) console.error(`both ways: ${JSON.stringify(count)}`) })
module.exports = { count }
