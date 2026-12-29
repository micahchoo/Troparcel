'use strict'

/** Whole groups over fake Tropys and a real folder. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { room } = require('../harness/room')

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
  await ada.note('<p>A</p>'); await ada.field('Letter'); await ben.note('<p>B</p>'); await r.settle()
  fs.rmSync(path.join(r.dir, 'ada.state')); ada.restart(); await r.settle()
  assert.deepEqual([ada.title(), ben.title()], ['Letter', 'Letter'])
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

test('after a lost record, notes that read the same are matched one to one', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  for (let i = 0; i < 3; i++) await ada.note('<p>Illegible</p>')
  await r.settle()
  await ben.note('<p>Illegible</p>'); await r.settle()
  let file = () => Object.keys(ada.sync.folder.best.get('ada').data.entries).sort()
  let before = file()
  fs.rmSync(path.join(r.dir, 'ada.state')); ada.restart(); await r.settle()
  assert.deepEqual(file(), before)
  assert.deepEqual(ada.notes(), ['Illegible', 'Illegible', 'Illegible', 'Illegible— ben'])
  assert.deepEqual(ben.notes(), ['Illegible', 'Illegible— ada', 'Illegible— ada', 'Illegible— ada'])
})

test('a selection arrives with what sits on it; its author deletes it: it stays only where I wrote on it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben'), cyn = r.join('cyn')
  let region = p => p.tropy.state().photos[p.photo()].selections
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  await ada.cmd('note.create', { text: '<p>The seal</p>', photo: ada.photo(), selection: region(ada)[0] })
  await ada.round()
  await ben.round(); await cyn.round()
  assert.deepEqual([ben.notes(), cyn.notes()], Array(2).fill(['The seal— ada']))
  await ben.cmd('note.create', { text: '<p>Not his seal</p>', photo: ben.photo(), selection: region(ben)[0] })
  await ben.round()
  await ada.cmd('selection.delete', { photo: ada.photo(), selections: region(ada) })
  await r.settle()
  assert.deepEqual([region(ada).length, region(ben).length, region(cyn).length], [0, 1, 0])
  assert.ok(ben.notes().includes('Not his seal'))
})

test('a half-copied file and a conflicted copy change nothing', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  let file = path.join(r.dir, 'room', ada.sync.folder.own), old = fs.readFileSync(file)
  await ada.note('<p>A2</p>'); await r.settle()
  fs.writeFileSync(path.join(r.dir, 'room', 'ada (conflicted copy).troparcel'), old)
  let now = fs.readFileSync(file)
  fs.writeFileSync(file, now.subarray(0, 80))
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
  // SEEDS=300 FROM=301 runs seeds 301 to 600: more groups, side by side
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 150
  for (let seed = from; seed < from + seeds; seed++) {
    let x = seed * 2654435761 >>> 0
    let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
    let r = room(t)
    let names = ['ada', 'ben', 'cyn', 'dov']
    for (let n of names) fs.mkdirSync(path.join(r.dir, n))
    let carry = (from, to, half) => {
      for (let f of fs.readdirSync(path.join(r.dir, from)).filter(n => n.startsWith(`${from}-`))) {
        let src = path.join(r.dir, from, f)
        let body = fs.readFileSync(src)
        fs.writeFileSync(path.join(r.dir, to, f), half ? body.subarray(0, body.length >> 1) : body)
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
        case 5: p.sync.close(p.tropy.state()); p.restart(); break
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
