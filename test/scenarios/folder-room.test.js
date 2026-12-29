'use strict'

/** Whole groups over fake Tropys and a real folder. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { Sync } = require('../../src/folder-room/sync')
const { StoreAdapter } = require('../../src/store-adapter')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const type = 'http://www.w3.org/2001/XMLSchema#string'

function room(t) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-next-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'room'))
  let warnings = []
  let logger = { info() {}, warn: m => warnings.push(m) }
  let group = []
  let join = (me, photos = ['c1'], { tropy = fakeTropy(), folder = 'room' } = {}) => {
    if (!Object.keys(tropy.state().items).length) photos.forEach((c, i) => {
      let { item, photos: [p] } = seedItem(tropy, { id: i + 1, photos: [].concat(c) })
      let s = tropy.state()
      tropy.replace({ ...s, photos: { ...s.photos, [p]: { ...s.photos[p], filename: `IMG_${i}.jpg` } }, metadata: { ...s.metadata, [item]: { id: item, [TITLE]: { text: `IMG_${i}`, type } } } })
    })
    let open = () => new Sync({ adapter: new StoreAdapter(tropy.store, logger), logger, dir: path.join(dir, folder), me, stateFile: path.join(dir, `${me}.state`) })
    let p = {
      me, tropy, sync: open(), restart() { p.sync = open() },
      round: () => p.sync.round(),
      async cmd(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r)) },
      photo: (i = 0) => tropy.state().items[i + 1].photos[0],
      field: (v, i = 0, prop = TITLE) => p.cmd('metadata.save', { ids: [i + 1], data: { [prop]: { text: v, type } } }),
      note: (html, i = 0) => p.cmd('note.create', { text: html, photo: p.photo(i) }),
      title: (i = 0) => tropy.state().metadata[i + 1][TITLE].text,
      notes: () => tropy.notes().map(n => n.text).sort(),
      tags: (i = 0) => (tropy.state().items[i + 1].tags || []).map(x => tropy.state().tags[x].name).sort()
    }
    group.push(p)
    return p
  }
  let settle = async (n = 3) => { for (let i = 0; i < n; i++) for (let p of group) await p.round() }
  return { dir, join, settle, warnings, group }
}

test('a newcomer’s file-name titles never replace titles people typed', async t => {
  let r = room(t)
  let ada = r.join('ada')
  await ada.round()
  await ada.field('Letter to Lord Castlereagh, 1801')
  await r.settle()
  let ben = r.join('ben')
  await r.settle()
  assert.deepEqual([ada.title(), ben.title()], Array(2).fill('Letter to Lord Castlereagh, 1801'))
})

test('notes, tags, selections and what sits on them travel both ways, once; edits and deletions follow', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>From ada</p>')
  await ada.cmd('tag.create', { name: 'Evidence', items: [1] })
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  let sel = ada.tropy.state().photos[ada.photo()].selections[0]
  await ada.cmd('note.create', { text: '<p>On the region</p>', selection: sel })
  await ada.cmd('transcriptions/create', { photo: ada.photo(), text: 'Dear Sir' })
  await r.settle()
  await ben.note('<p>From ben</p>')
  await r.settle()
  assert.deepEqual(ben.notes(), ['From ada— ada', 'From ben', 'On the region— ada'])
  assert.deepEqual(ada.notes(), ['From ada', 'From ben— ben', 'On the region'])
  assert.deepEqual(ben.tags(), ['Evidence'])
  assert.equal(Object.keys(ben.tropy.state().transcriptions).length, 1)
  await ada.cmd('item.tag.delete', { id: [1], tags: [ada.tropy.state().items[1].tags[0]] })
  await ada.cmd('note.delete', [ada.tropy.notes().find(n => n.text === 'From ada').id])
  await ada.cmd('selection.delete', { photo: ada.photo(), selections: [sel] })
  ada.restart() // a deletion just before a restart must still travel
  await r.settle()
  assert.deepEqual(ben.notes().filter(n => n !== 'On the region— ada'), ['From ben'])
  assert.deepEqual(ben.tropy.state().photos[ben.photo()].selections, [])
  assert.deepEqual(ben.tags(), [])
  assert.deepEqual(r.warnings, [])
})

test('two people change one title at once: both keep theirs, both are told, either can settle it', async t => {
  for (let [whose, want] of [['mine', 'ADA'], ['theirs', 'BEN']]) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.field('First'); await r.settle()
    await ada.field('ADA'); await ben.field('BEN'); await r.settle()
    assert.deepEqual([ada.title(), ben.title()], ['ADA', 'BEN'])
    assert.equal(ada.sync.differences.length + ben.sync.differences.length, 2)
    await ada.sync.settle(ada.sync.differences[0], whose)
    await r.settle()
    assert.deepEqual([ada.title(), ben.title()], [want, want])
    assert.equal(ada.sync.differences.length + ben.sync.differences.length, 0)
  }
})

test('a lost record, a new computer, and an emptied project never delete or double anyone’s work', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await ben.note('<p>B</p>'); await r.settle()
  fs.rmSync(path.join(r.dir, 'ada.state')); ada.restart(); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [['A', 'B— ben'], ['A— ada', 'B']])
  // ada's new laptop: same name, same photos, nothing else
  r.group.splice(r.group.indexOf(ada), 1); fs.rmSync(path.join(r.dir, 'ada.state'))
  let laptop = r.join('ada'); await r.settle()
  assert.deepEqual([laptop.notes(), ben.notes()], [['A', 'B— ben'], ['A— ada', 'B']])
  // ... and with no photos at all
  r.group.splice(r.group.indexOf(laptop), 1); fs.rmSync(path.join(r.dir, 'ada.state'))
  r.join('ada', []); await r.settle()
  assert.deepEqual(ben.notes(), ['A— ada', 'B'])
})

test('a half-copied file and a conflicted copy change nothing', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  let file = path.join(r.dir, 'room', 'ada.json'), old = fs.readFileSync(file, 'utf8')
  await ada.note('<p>A2</p>'); await r.settle()
  fs.writeFileSync(path.join(r.dir, 'room', 'ada (conflicted copy).json'), old)
  let now = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, now.slice(0, 80))
  await ben.round(); ben.restart(); await ben.round()
  fs.writeFileSync(file, now); await r.settle()
  assert.deepEqual(ben.notes(), ['A2— ada', 'A— ada'])
})

test('items whose photos were added, merged or split still find each other', async t => {
  let r = room(t)
  let ada = r.join('ada', [['m1', 'm5']]), ben = r.join('ben', [['m5']])
  await ada.field('Both pages'); await r.settle()
  assert.equal(ben.title(), 'Both pages')
  let s = ben.tropy.state()
  ben.tropy.replace({ ...s, photos: { ...s.photos, 900: { id: 900, item: 1, checksum: 'a0', notes: [], selections: [], transcriptions: [] } }, items: { ...s.items, 1: { ...s.items[1], photos: [...s.items[1].photos, 900] } } })
  await r.settle(); await ben.field('Ben’s title'); await r.settle()
  assert.equal(ada.title(), 'Ben’s title')
})

/** A sync app between four folders: late, out of order, half-written. */
test('random groups always end in step', async t => {
  let seeds = Number(process.env.SEEDS) || 150
  for (let seed = 1; seed <= seeds; seed++) {
    let x = seed * 2654435761 >>> 0
    let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
    let r = room(t)
    let names = ['ada', 'ben', 'cyn', 'dov']
    for (let n of names) fs.mkdirSync(path.join(r.dir, n))
    let carry = (from, to, half) => {
      for (let f of [`${from}.json`]) {
        let src = path.join(r.dir, from, f)
        if (!fs.existsSync(src)) continue
        let body = fs.readFileSync(src, 'utf8')
        fs.writeFileSync(path.join(r.dir, to, f), half ? body.slice(0, body.length >> 1) : body)
      }
    }
    let people = names.slice(0, 2).map(n => r.join(n, ['c0', 'c1', 'c2'], { folder: n }))
    let expect = new Set(), own = new Map(), n = 0
    for (let step = 0; step < 60; step++) {
      if (step === 20 || step === 40) people.push(r.join(names[people.length], ['c0', 'c1', 'c2'], { folder: names[people.length] }))
      let p = people[rand(people.length)], i = rand(3)
      switch (rand(8)) {
        case 0: case 1: { let text = `n${++n}`; await p.note(`<p>${text}</p>`, i); expect.add(text); own.set(text, p.me); break }
        case 2: await p.field(`t${++n}`, i); break
        case 3: await p.cmd('tag.create', { name: `g${++n}`, items: [i + 1] }); break
        case 4: { let mine = p.tropy.notes().filter(q => own.get(q.text) === p.me); if (mine.length) { let q = mine[rand(mine.length)]; await p.cmd('note.delete', [q.id]); expect.delete(q.text) } break }
        case 5: p.restart(); break
        default: await p.round(); carry(p.me, names[rand(4)], rand(5) === 0)
      }
    }
    let quiet = async () => { for (let k = 0; k < 4; k++) { for (let p of people) await p.round(); for (let a of names) for (let b of names) if (a !== b) carry(a, b) } }
    await quiet()
    for (let p; (p = people.find(q => q.sync.differences.length));) { await p.sync.settle(p.sync.differences[0], rand(2) ? 'mine' : 'theirs'); await quiet() }
    let view = p => [0, 1, 2].map(i => [p.title(i), p.tags(i)])
    for (let p of people) {
      assert.deepEqual(p.notes().map(q => q.replace(/— \w+$/, '')).sort(), [...expect].sort(), `seed ${seed}: ${p.me}'s notes`)
      assert.deepEqual(view(p), view(people[0]), `seed ${seed}: ${p.me} differs from ${people[0].me}`)
      assert.equal(p.sync.differences.length, 0, `seed ${seed}: differences left`)
    }
    assert.deepEqual(r.warnings, [], `seed ${seed}`)
  }
})
