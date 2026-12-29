'use strict'

/** plan() decides what is created, replaced and deleted. Whatever it is given, it must answer as the slow, plain version does. */
const test = require('node:test')
const assert = require('node:assert/strict')
const { isDeepStrictEqual } = require('node:util')
const { plan, digest } = require('../src/folder-room/plan')
const slow = require('./harness/slow-plan')

const ME = 'ada~1'
const NAMES = [ME, 'ben~1', 'cyn~2', 'cyn~3']
const OWNED = ['selection', 'note', 'transcription']
const kindOf = key => key.split(' ')[0]

/** The same `seed` gives the same input. Few words, places and uuids, so that much is equal, or nearly. */
function world(seed) {
  let x = seed * 2654435761 >>> 0 || 1
  let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  let pick = list => list[rand(list.length)]
  let some = (most, make) => Array.from({ length: rand(most + 1) }, make)

  let uuids = Array.from({ length: 8 }, (_, i) => `u${i}`)
  let photos = ['a', 'b', 'c', 'd'].slice(0, 1 + rand(4))
  let narrow = !rand(3) // everything on one photo, and most of it equal
  let on = (kind, ours) => narrow ? 'p:a' : (kind === 'selection' && (ours || rand(12))) || rand(2) ? `p:${pick(['a', 'b', 'c', 'd'])}` : `s:${pick(uuids)}`
  let word = () => pick(narrow ? ['one', 'one — ben'] : ['', 'one', 'two', 'one — ben', 'one — ben — ben', 'two — cyn', 'three'])
  let value = (kind, ours) => kind === 'note' ? { on: on(kind), html: pick([w => `<p>${w}</p>`, w => `<p><b>${w}</b></p>`, w => w])(word()) }
    : kind === 'selection' ? { on: on(kind, ours), x: rand(2), y: 0, width: 1, height: 1, ...(rand(2) ? { angle: 0 } : {}) }
      : { on: on(kind), text: word(), data: rand(4) ? null : { a: rand(2) } }
  let sharedKey = () => {
    let place = pick(['i:a', 'i:b', 'i:c', 'p:a', 'p:d', `s:${pick(uuids)}`])
    return pick([`field ${place} t`, `field ${place} d`, `tag i:${pick(photos)} x`, `list i:${pick(photos)} l`])
  }
  let sharedValue = key => key.startsWith('field') ? { text: pick(['A', 'B', 'C']), type: 's' } : { name: 'x', color: null }
  let key = () => rand(3) ? `${pick(OWNED)} ${pick(uuids)}` : sharedKey()
  /** Only a file may put a selection on another one; `ours`: what this computer took in never does. */
  let entry = (key, ours) => ({ at: 1 + rand(3), v: OWNED.includes(kindOf(key)) ? value(kindOf(key), ours) : (rand(5) ? sharedValue(key) : null) })

  let grouped = () => pick([{}, {}, { a: ['a', 'b'] }, { a: ['a', 'b', 'c'] }, { b: ['b', 'c'] }, { a: ['a'], b: ['b'] }, { a: ['a'], b: ['b', 'c', 'd'] }])

  let id = 0
  let owned = some(14, () => {
    let kind = pick(OWNED)
    return { kind, id: ++id, uuid: rand(3) ? `l${id}` : pick(uuids), v: value(kind, true), ...(kind === 'note' ? { source: rand(narrow ? 9 : 3) ? null : pick(uuids) } : {}) }
  })
  let shared = new Map(some(5, () => { let k = sharedKey(); return [k, { ...sharedValue(k), ...(rand(4) ? {} : { auto: true }) }] }))
  let known = new Map(some(rand(3) ? 10 : 24, () => {
    let k = key(), kind = kindOf(k), by = pick(NAMES), e = entry(k, true)
    if (!rand(12)) return [k, { by: ME, at: e.at, v: e.v, on: e.v ? e.v.on : undefined, parked: true }]
    let d = digest(kind, e.v)
    let mine = by === ME ? { v: e.v } : {}
    if (!OWNED.includes(kind)) return [k, { by, at: e.at, seen: rand(3) ? d : 'z', src: d, ...mine }]
    let such = owned.filter(o => o.kind === kind)
    let o = rand(4) && such.length ? pick(such) : null
    let coming = by !== ME && rand(3) ? { coming: value(kind) } : {}
    let gone = !o && rand(2) ? { gone: true } : {}
    return [k, { by, at: e.at, id: o ? o.id : rand(6) ? 900 + rand(5) : rand(2) ? null : undefined, on: e.v.on, seen: o && rand(3) ? digest(kind, o.v) : d, src: rand(8) ? d : null, ...gone, ...coming, ...mine }]
  }))
  let files = NAMES.slice(rand(2)).slice(0, rand(6)).map(name => ({
    name, entries: Object.fromEntries(some(14, () => { let k = key(); return [k, entry(k, name === ME)] })), items: grouped()
  }))
  let items = new Map(photos.map(p => [p, rand(3) ? p : photos[0]]))
  if (photos.length > 2 && !rand(4)) items.delete('b') // so that `former` a+b can be a+c now
  let groups = {}
  for (let [p, rep] of items) if (p !== rep) groups[rep] = [...(groups[rep] || [rep]), p]
  return { me: ME, local: { shared, owned, items, groups }, known, files, former: rand(3) ? grouped() : undefined, restore: !rand(3), old: !rand(4), shareDeletions: !!rand(4) }
}

/** The order counts too: ops run in it, and it settles which of two equal notes is matched. */
const flat = ({ known, waiting, apart, ...rest }) => ({ ...rest, known: [...known], waiting: [...waiting], apart: apart.map(a => `${a.place} ${a.by}`).sort() })

test('plan() decides exactly what searching through everything would', () => {
  // SEEDS=400 FROM=100001 tries 40,000 others
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) * 100 || 20000
  let did = {}
  for (let seed = from; seed < from + seeds; seed++) {
    let input = world(seed)
    let want = flat(slow.plan(input)), got = flat(plan(input))
    if (!isDeepStrictEqual(got, want)) assert.deepEqual(got, want, `seed ${seed}`)
    assert.deepEqual(input, world(seed), `seed ${seed}: the input was changed`)
    for (let op of got.ops) did[op.do] = (did[op.do] || 0) + 1
  }
  for (let what of ['set', 'create', 'replace', 'delete']) assert.ok(did[what] > seeds / 100, `${what}: ${did[what]}`)
})
