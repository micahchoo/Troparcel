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
  await ada.cmd('note.create', { text: '<p>On the region</p>', photo: ada.photo(), selection: sel })
  await ada.cmd('transcriptions/create', { photo: ada.photo(), text: 'Dear Sir' })
  await r.settle()
  await ben.note('<p>From ben</p>')
  await r.settle()
  assert.deepEqual(ben.notes(), ['From ada— ada', 'From ben', 'On the region— ada'])
  assert.deepEqual(ada.notes(), ['From ada', 'From ben— ben', 'On the region'])
  assert.deepEqual(ben.tags(), ['Evidence'])
  assert.equal(Object.keys(ben.tropy.state().transcriptions).length, 1)
  assert.deepEqual([ada.tropy.undo, ben.tropy.undo], [[], []], 'nobody’s “undo” takes back what another did')
  ada.rewrite('Edited', 'On the region'); await r.settle()
  assert.deepEqual(ben.notes(), ['Edited— ada', 'From ada— ada', 'From ben'])
  await ada.untag('Evidence')
  await ada.cmd('note.delete', [ada.tropy.notes().find(n => n.text === 'From ada').id])
  await ada.cmd('selection.delete', { photo: ada.photo(), selections: [sel] })
  ada.sync.close(ada.tropy.state()); ada.restart() // a deletion just before Tropy closes must still travel
  await r.settle()
  assert.deepEqual(ben.notes(), ['From ben'])
  assert.deepEqual(ben.tropy.state().photos[ben.photo()].selections, [])
  assert.deepEqual(ben.tags(), [])
  assert.deepEqual(r.warnings, [])
})

test('a region with someone else’s note on it stays with them when its author deletes it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  let region = p => p.tropy.state().photos[p.photo()].selections[0]
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 }); await r.settle()
  await ben.cmd('note.create', { text: '<p>B</p>', photo: ben.photo(), selection: region(ben) }); await ben.round() // ada has not seen it yet
  await ada.cmd('selection.delete', { photo: ada.photo(), selections: [region(ada)] }); await r.settle()
  assert.deepEqual([region(ada), ben.notes()], [undefined, ['B']])
  assert.deepEqual(r.warnings, [], 'and ada is not told of a note that has no place there')
})

test('a copy that a reader changed is theirs: the author’s delete leaves it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>A</p>'); await r.settle()
  ben.rewrite('A, and my own remark'); await r.settle()
  await ada.cmd('note.delete', [ada.tropy.notes()[0].id]); await r.settle()
  assert.deepEqual([ada.notes(), ben.notes()], [[], ['A, and my own remark']])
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
test('random groups always end in step, and nobody publishes a title they did not type, though Tropy fails to save one in four', async t => {
  // SEEDS=300 FROM=301 runs seeds 301 to 600: more groups, side by side
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 40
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
    let breaks = p => { p.tropy.fails = a => shaky && a.type.startsWith('metadata.') && rand(4) === 0 ? 'SQLITE_BUSY' : null }
    let people = names.slice(0, 2).map(n => r.join(n, ['c0', 'c1', 'c2'], { folder: n }))
    let shaky = true, typed = new Set()
    for (let p of people) breaks(p)
    let expect = new Set(), own = new Map(), n = 0
    for (let step = 0; step < 60; step++) {
      if (step === 20 || step === 40) people.push(r.join(names[people.length], ['c0', 'c1', 'c2'], { folder: names[people.length] })), breaks(people.at(-1))
      let p = people[rand(people.length)], i = rand(3)
      let mine = p.tropy.notes().filter(q => own.get(q.text) === p.me), q = mine[rand(mine.length || 1)]
      let say = text => { expect.add(text); own.set(text, p.me) }
      switch (rand(12)) {
        case 0: case 1: say(`n${++n}`); await p.note(`<p>n${n}</p>`, i); break
        case 2: typed.add(`${p.me} t${++n}`); await p.field(`t${n}`, i); break
        case 3: case 4: await p.tag(`g${rand(2)}`, i); break
        case 5: await p.untag(`g${rand(2)}`, i); break
        case 6: if (q) { await p.cmd('note.delete', [q.id]); expect.delete(q.text) } break
        case 7: if (q) { say(`n${++n}`); expect.delete(q.text); p.rewrite(`n${n}`, q.text) } break
        case 8: p.sync.close(p.tropy.state()); p.restart(); break
        default:
          await p.round()
          for (let [key, k] of p.sync.known) {
            if (!key.startsWith('field ') || k.by !== p.me || !/^t\d/.test(k.v?.text)) continue
            assert.ok(typed.has(`${p.me} ${k.v.text}`), `seed ${seed}, step ${step}: ${p.me} publishes ${k.v.text}, which someone else typed`)
          }
          carry(p.me, names[rand(4)], rand(5) === 0)
      }
    }
    let quiet = async () => { for (let k = 0; k < 6; k++) { for (let p of people) await p.round(); for (let a of names) for (let b of names) if (a !== b) carry(a, b) } }
    shaky = false
    for (let p of people) { p.sync.close(p.tropy.state()); p.restart() } // a field that failed is tried at once, not minutes later
    await quiet()
    for (let p; (p = people.find(q => q.sync.differences.length));) { await p.sync.settle(p.sync.differences[0], rand(2) ? 'mine' : 'theirs'); await quiet() }
    let view = p => [0, 1, 2].map(i => [p.title(i), p.tags(i)])
    for (let p of people) {
      assert.deepEqual(p.notes().map(q => q.replace(/— \w+$/, '')).sort(), [...expect].sort(), `seed ${seed}: ${p.me}'s notes`)
      assert.deepEqual(view(p), view(people[0]), `seed ${seed}: ${p.me} differs from ${people[0].me}`)
      assert.equal(p.sync.differences.length, 0, `seed ${seed}: differences left`)
    }
    assert.deepEqual(r.warnings.filter(w => !/metadata\.\w+ finished without effect/.test(w)), [], `seed ${seed}`)
    fs.rmSync(r.dir, { recursive: true }) // a thousand seeds leave too many files to keep until the end
  }
})

test('a tag that one adds while two others remove it ends the same for everyone', async t => {
  let r = room(t)
  let names = ['ada', 'ben', 'cyn']
  for (let n of names) fs.mkdirSync(path.join(r.dir, n))
  let [ada, ben, cyn] = names.map(n => r.join(n, ['c1'], { folder: n }))
  let carry = () => { for (let a of names) for (let b of names) if (a !== b) for (let f of fs.readdirSync(path.join(r.dir, a)).filter(f => f.startsWith(`${a}-`))) fs.copyFileSync(path.join(r.dir, a, f), path.join(r.dir, b, f)) }
  await ben.tag('letter'); await ben.round(); carry(); await cyn.round(); carry()
  await ben.untag('letter'); await cyn.untag('letter')
  await ben.round(); await cyn.round(); carry() // neither saw the other
  await ada.tag('letter')
  for (let i = 0; i < 4; i++) { await r.settle(1); carry() }
  assert.deepEqual([ada.tags(), ben.tags(), cyn.tags()], [['letter'], ['letter'], ['letter']])
})

const TITLE = 'http://purl.org/dc/elements/1.1/title'

const onRegion = async (p, text) => {
  await p.cmd('selection.create', { photo: p.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  let selection = p.tropy.state().photos[p.photo()].selections.at(-1)
  await p.cmd('note.create', { text: `<p>${text}</p>`, photo: p.photo(), selection })
}
const regions = p => p.tropy.state().photos[p.photo()].selections.length

test('after a lost record, what is on a region is not doubled', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await onRegion(ada, 'The seal'); await r.settle()
  let selection = ben.tropy.state().photos[ben.photo()].selections[0]
  await ben.cmd('note.create', { text: '<p>Not his</p>', photo: ben.photo(), selection })
  await ada.cmd('metadata.save', { ids: [ada.tropy.state().photos[ada.photo()].selections[0]], data: { [TITLE]: { text: 'Seal', type: 'http://www.w3.org/2001/XMLSchema#string' } } })
  await r.settle()
  for (let p of [ada, ben]) {
    for (let end of ['', '.log']) fs.rmSync(path.join(r.dir, `${p.me}.state${end}`), { force: true })
    p.restart(); await r.settle(4)
    assert.deepEqual([ada.notes(), ben.notes()], [['Not his— ben', 'The seal'], ['Not his', 'The seal— ada']], `${p.me} lost it`)
    assert.deepEqual([regions(ada), regions(ben)], [1, 1])
    let said = [ada, ben].flatMap(q => Object.keys(q.sync.folder.best.get(q.me).data.entries))
    assert.equal(said.length, 4, said.join('\n'))
  }
  await ada.rewrite('Her seal', 'The seal'); await r.settle()
  assert.deepEqual(ben.notes(), ['Her seal— ada', 'Not his'])
})

test('a second computer without the photo syncs the rest, and keeps my note on a region of that photo', async t => {
  let r = room(t)
  let ada = r.join('ada', ['c1', 'c2']), ben = r.join('ben', ['c1', 'c2'])
  await onRegion(ada, 'The seal'); await r.settle()
  let laptop = r.join('ada', ['c2'], { home: 'laptop' })
  await r.settle()
  await laptop.note('<p>From the laptop</p>'); await r.settle()
  assert.deepEqual(ben.notes(), ['From the laptop— ada', 'The seal— ada'])
  assert.deepEqual(ada.notes(), ['From the laptop', 'The seal'])
  assert.equal(regions(ben), 1)
})

test('what is on a page of a PDF arrives on that page', async t => {
  let r = room(t)
  let ada = r.join('ada', [['pdf', 'pdf', 'pdf']]), ben = r.join('ben', [['pdf', 'pdf', 'pdf']])
  let pages = p => p.tropy.state().items[1].photos
  for (let [i, photo] of pages(ada).entries()) {
    await ada.cmd('note.create', { text: `<p>page ${i + 1}</p>`, photo })
    await ada.cmd('selection.create', { photo, x: i, y: 0, width: 5, height: 5 })
    await ada.cmd('metadata.save', { ids: [photo], data: { [TITLE]: { text: `folio ${i + 1}`, type: 'http://www.w3.org/2001/XMLSchema#string' } } })
  }
  await r.settle()
  let { photos, notes, selections, metadata } = ben.tropy.state()
  assert.deepEqual(pages(ben).map(id => [photos[id].notes.map(n => notes[n].text), photos[id].selections.map(s => selections[s].x), metadata[id][TITLE].text]),
    [0, 1, 2].map(i => [[`page ${i + 1}— ada`], [i], `folio ${i + 1}`]))
  // Deleted on one page only
  await ben.round(); await ada.cmd('note.delete', [ada.tropy.notes().find(n => n.text === 'page 2').id]); await r.settle()
  assert.deepEqual(ben.notes(), ['page 1— ada', 'page 3— ada'])
})

test('“use theirs” keeps what I wrote on my other computer, whoever saw the difference first', async t => {
  for (let laptopSawIt of [false, true]) for (let deskRound of [false, true]) {
    let r = room(t)
    let desk = r.join('ada'), ben = r.join('ben'), laptop = r.join('ada', ['c1'], { home: 'laptop' })
    await desk.field('First'); await r.settle()
    await desk.field('ADA'); await ben.field('BEN')
    await desk.round(); await ben.round(); await desk.round()
    if (laptopSawIt) await laptop.round()
    await laptop.note('<p>From the laptop</p>'); await laptop.round()
    if (deskRound) await desk.round()
    await desk.sync.settle(desk.sync.differences[0], 'theirs'); await r.settle(4)
    let at = `laptop saw it: ${laptopSawIt}, desk round: ${deskRound}`
    assert.deepEqual([desk.notes(), laptop.notes(), ben.notes()], [['From the laptop'], ['From the laptop'], ['From the laptop— ada']], at)
    assert.deepEqual([desk.title(), laptop.title(), ben.title()], ['BEN', 'BEN', 'BEN'], at)
  }
})

test('“use theirs” works when the item has other photos there', async t => {
  let r = room(t)
  let ada = r.join('ada', [['m1', 'm5']]), ben = r.join('ben', [['m5']])
  await ada.field('First'); await r.settle()
  await ada.field('ADA'); await ben.field('BEN'); await r.settle()
  await ada.sync.settle(ada.sync.differences[0], 'theirs'); await r.settle()
  assert.deepEqual([ada.title(), ben.title(), ada.sync.differences.length, ben.sync.differences.length], ['BEN', 'BEN', 0, 0])
})

test('when both choose the other’s value at the same time, the difference stays to be settled', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.field('First'); await r.settle()
  await ada.field('ADA'); await ben.field('BEN'); await r.settle()
  let [a, b] = [ada, ben].map(p => p.sync.differences[0])
  await ada.sync.settle(a, 'theirs'); await ben.sync.settle(b, 'theirs'); await r.settle(4)
  assert.deepEqual([ada.sync.differences.length, ben.sync.differences.length], [1, 1])
  await ada.sync.settle(ada.sync.differences[0], 'mine'); await r.settle(4)
  assert.equal(ada.title(), ben.title())
  assert.deepEqual([ada.sync.differences.length, ben.sync.differences.length], [0, 0])
})
