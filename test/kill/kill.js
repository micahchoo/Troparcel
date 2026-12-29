'use strict'

/**
 * Random groups in which Tropy is killed at a random change to a file.
 * See README.md. SEEDS=<n> FROM=<first> [TRACE=1] [REPO=<another checkout>]
 */
const fs = require('node:fs')
const path = require('node:path')
const { room } = require(path.join(process.env.REPO || path.join(__dirname, '../..'), 'test/harness/room'))

const from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 100
const total = { groups: 0, kills: 0, failed: 0, missing: 0, deletedStays: 0, twice: 0, differ: 0 }
const real = Object.fromEntries(['writeFileSync', 'appendFileSync', 'renameSync'].map(name => [name, fs[name]]))
const later = Object.fromEntries(['writeFile', 'rename'].map(name => [name, fs.promises[name]]))

/** Run `round` and stop everything at the `left`th change to a file. Returns where, or null. */
async function killed(p, round, left, when, cut) {
  let where = null
  for (let name of Object.keys(real)) {
    fs[name] = (to, body, o) => {
      if (where) throw new Error('killed')
      if (--left) return real[name](to, body, o)
      where = `${['before', 'half way', 'after'][when]} ${name} ${path.basename(name === 'renameSync' ? body : to)}`
      if (when === 1 && name !== 'renameSync') real[name](to, body.slice(0, Math.floor(body.length * cut)), o)
      if (when === 2) real[name](to, body, o)
      throw new Error('killed')
    }
  }
  for (let name of Object.keys(later)) {
    fs.promises[name] = async (to, body, o) => {
      if (where) throw new Error('killed')
      if (--left) return later[name](to, body, o)
      where = `${['before', 'half way', 'after'][when]} ${name} ${path.basename(name === 'rename' ? body : to)}`
      if (when === 1 && name !== 'rename') await later[name](to, body.slice(0, Math.floor(body.length * cut)), o)
      if (when === 2) await later[name](to, body, o)
      throw new Error('killed')
    }
  }
  let { dispatch } = p.tropy.store
  p.tropy.store.dispatch = action => { if (where) throw new Error('killed'); return dispatch(action) } // a dead Tropy changes nothing
  try { await round() } catch (err) { if (err.message !== 'killed') throw err } finally { Object.assign(fs, real); Object.assign(fs.promises, later); p.tropy.store.dispatch = dispatch }
  return where
}

async function group(seed) {
  let trace = process.env.TRACE ? (...a) => console.log(...a) : () => {}
  let x = seed * 2654435761 >>> 0
  let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  let r = room({ after() {} })
  let names = ['ada', 'ben', 'cyn', 'dov']
  for (let n of names) fs.mkdirSync(path.join(r.dir, n))
  let carry = (from, to, half) => {
    for (let f of fs.readdirSync(path.join(r.dir, from)).filter(n => n.startsWith(`${from}-`) && n.endsWith('.troparcel'))) {
      let body = fs.readFileSync(path.join(r.dir, from, f))
      fs.writeFileSync(path.join(r.dir, to, f), half ? body.subarray(0, body.length >> 1) : body)
    }
  }
  // As the plugin runs a round: after a look
  let join = n => { let p = r.join(n, ['c0', 'c1', 'c2'], { folder: n }); p.round = async () => { await p.sync.folder.changed(); return p.sync.round() }; return p }
  let people = names.slice(0, 2).map(join)
  let expect = new Set(), own = new Map(), n = 0
  let texts = p => p.notes().map(q => q.replace(/— \w+$/, ''))
  for (let step = 0; step < 60; step++) {
    if (step === 20 || step === 40) people.push(join(names[people.length]))
    let p = people[rand(people.length)], i = rand(3)
    let mine = p.tropy.notes().filter(q => own.get(q.text) === p.me), q = mine[rand(mine.length || 1)]
    let say = text => { expect.add(text); own.set(text, p.me) }
    let did = ''
    switch (rand(12)) {
      case 0: case 1: say(`n${++n}`); await p.note(`<p>n${n}</p>`, i); did = `writes n${n}`; break
      case 2: await p.field(`t${++n}`, i); did = `title t${n}`; break
      case 3: case 4: await p.tag(`g${rand(2)}`, i); did = 'tag'; break
      case 5: await p.untag(`g${rand(2)}`, i); did = 'untag'; break
      case 6: if (q) { await p.cmd('note.delete', [q.id]); expect.delete(q.text); did = `deletes ${q.text}` } break
      case 7: if (q) { say(`n${++n}`); expect.delete(q.text); p.rewrite(`n${n}`, q.text); did = `edits ${q.text} to n${n}` } break
      case 8: p.sync.close(p.tropy.state()); p.restart(); did = 'closes and opens'; break
      case 9: {
        let where = await killed(p, p.round, 1 + rand(8), rand(3), rand(1000) / 1000)
        if (where) total.kills++
        p.restart()
        let to = names[rand(4)]; carry(p.me, to)
        did = `round, ${where ? `KILLED ${where}` : 'not killed'}; its file goes to ${to}`
        break
      }
      default: {
        let done = await p.round()
        let to = names[rand(4)], half = rand(5) === 0; carry(p.me, to, half)
        did = `round [${done.map(o => `${o.do} ${o.key.slice(0, 40)}`)}]; its file${half ? ', cut,' : ''} goes to ${to}`
      }
    }
    trace(`${step} ${p.me} ${did}   {${texts(p)}}`)
  }
  let quiet = async () => { for (let k = 0; k < 6; k++) { for (let p of people) await p.round(); for (let a of names) for (let b of names) if (a !== b) carry(a, b) } }
  await quiet()
  for (let p; (p = people.find(q => q.sync.differences.length));) { await p.sync.settle(p.sync.differences[0], rand(2) ? 'mine' : 'theirs'); await quiet() }
  let view = p => JSON.stringify([0, 1, 2].map(i => [p.title(i), p.tags(i)]))
  let wrong = []
  let say = (kind, text) => { total[kind]++; wrong.push(text) }
  for (let p of people) {
    let has = texts(p)
    for (let e of expect) if (!has.includes(e)) say('missing', `${p.me} lacks ${own.get(e)}'s ${e}`)
    for (let h of new Set(has)) if (!expect.has(h)) say('deletedStays', `${p.me} still has ${own.get(h)}'s ${h}`)
    if (new Set(has).size !== has.length) say('twice', `${p.me} has a note twice: ${has}`)
    if (view(p) !== view(people[0])) say('differ', `${p.me} and ${people[0].me} differ`)
  }
  total.groups++
  if (wrong.length) { total.failed++; console.log(`seed ${seed}: ${wrong.join('; ')}`) }
  if (process.env.TRACE) for (let w of r.warnings) console.log('warning', w)
  fs.rmSync(r.dir, { recursive: true, force: true })
}

(async () => {
  for (let seed = from; seed < from + seeds; seed++) await group(seed)
  console.log(JSON.stringify(total))
})()
