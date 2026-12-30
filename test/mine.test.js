'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { Mine } = require('../src/folder-room/mine')

test('what is kept from round to round is what a first look at the record gives', () => {
  let x = 7
  let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  let kept = new Mine('ada'), known = new Map()
  for (let round = 0; round < 500; round++) {
    let before = kept.from(known), said = JSON.stringify(before)
    for (let i = rand(4); i > 0; i--) {
      let key = `note ${rand(12)}`
      if (rand(3)) known.set(key, Object.freeze({ by: rand(3) ? 'ada' : 'ben', at: 1 + rand(3), v: { html: `${rand(5)}` } }))
      else known.delete(key)
    }
    if (!rand(9)) known = new Map([...known].reverse()) // the order in the record says nothing
    let now = kept.from(known)
    assert.deepEqual(Object.entries(now), [...known].filter(([, k]) => k.by === 'ada').map(([key, k]) => [key, { at: k.at, v: k.v }]).sort(([a], [b]) => a < b ? -1 : 1))
    assert.equal(JSON.stringify(before), said, 'what was given out before is as it was')
    assert.equal(kept.from(known), now, 'nothing changed: nothing is made again')
    assert.throws(() => { now.more = 1 }, TypeError)
    for (let e of Object.values(now)) assert.throws(() => { e.at = 9 }, TypeError)
  }
})
