'use strict'

/**
 * A round plans only what changed (changed.js). Random groups do here what
 * could make it miss something: merge, split, undo that, add and delete items and
 * photos, put one photo in two items, write on regions, rename tags, lists
 * and files, use an id again, paste a note with its footer, put back a
 * backup, lose the record, type or close the project while a round runs. Each round is planned
 * both ways (harness/both-ways.js), and must come out the same.
 *
 * SEEDS=2000 FROM=1001 runs seeds 1001 to 3000: more groups, side by side.
 */
const { count } = require('../harness/both-ways')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { room } = require('../harness/room')
const { written } = require('../harness/fake-tropy')
const TITLE = 'http://purl.org/dc/elements/1.1/title', type = 'http://www.w3.org/2001/XMLSchema#string'

/** What changes how the photos are grouped: after it everything is planned. */
const REGROUPS = new Set(['merge', 'split', 'explode', 'undo', 'addPhoto', 'consolidate', 'backup', 'lose', 'restart'])

async function group(t, seed) {
  let x = seed * 2654435761 >>> 0
  let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  let pick = xs => xs[rand(xs.length)]
  let r = room(t)
  let names = ['ada', 'ben', 'cyn']
  for (let n of names) fs.mkdirSync(path.join(r.dir, n))
  let shapes = [[['c0', 'c1'], 'c2', 'c3'], [['c1', 'c0'], 'c2', 'c4'], ['c1', 'c0', ['c2', 'c3', 'c5']]]
  let people = names.map((n, i) => r.join(n, shapes[i], { folder: n }))
  let lists = !rand(2), only = rand(4) ? null : pick(['note ', 'selection ', 'field ', 'tag '])
  let open = p => { p.sync.shares = key => (lists || !key.startsWith('list ')) && !(only && key.startsWith(only)); p.sync.shareDeletions = p.me !== 'ben' }
  people.forEach(open)
  let carry = (a, b, how) => {
    for (let f of fs.readdirSync(path.join(r.dir, a)).filter(f => f.startsWith(`${a}-`) && f.endsWith('.troparcel'))) {
      let body = fs.readFileSync(path.join(r.dir, a, f)), to = path.join(r.dir, b, f)
      if (how === 0) fs.writeFileSync(to, body.subarray(0, body.length >> 1))
      else if (how === 1 && a !== b) fs.rmSync(to, { force: true })
      else fs.writeFileSync(to, body)
    }
  }
  let backups = new Map(), undo = new Map(), n = 0, nid = 50000
  for (let step = 0; step < 70; step++) {
    let p = pick(people), s = p.tropy.state()
    let set = more => p.tropy.replace({ ...p.tropy.state(), ...more })
    let items = Object.values(s.items).filter(i => i.photos.length && !i.deleted), item = pick(items)
    if (!item) continue
    let photo = s.photos[pick(item.photos)], sels = (photo.selections || []).map(id => s.selections[id]), sel = pick(sels)
    let notes = p.tropy.notes(), note = pick(notes)
    let on = sel && rand(2) ? { photo: photo.id, selection: sel.id } : { photo: photo.id }
    let acts = {
      note: () => p.cmd('note.create', { text: `<p>${pick(['same', 'other', `n${++n}`])}</p>`, ...on }),
      rewrite: () => note && p.tropy.edit(note.id, `<p>${pick(['same', '', `n${++n}`])}</p>`),
      unnote: () => note && p.cmd('note.delete', [note.id]),
      touch: () => note && set({ notes: { ...s.notes, [note.id]: { ...note, modified: new Date() } } }),
      select: () => p.cmd('selection.create', { photo: photo.id, x: rand(2), y: 0, width: 5, height: 5, angle: 0 }),
      resize: () => sel && p.cmd('selection.save', { id: sel.id, data: { x: rand(9), y: 1, width: 5, height: 5, angle: 0 } }),
      unselect: () => sel && p.cmd('selection.delete', { photo: photo.id, selections: [sel.id] }),
      transcribe: () => p.cmd('transcriptions/create', { ...on, text: pick(['tx', `t${++n}`]), data: null }),
      untranscribe: () => { let t = Object.keys(s.transcriptions); return t.length && p.cmd('transcriptions/remove', [Number(pick(t))]) },
      title: () => p.cmd('metadata.save', { ids: [pick([item.id, photo.id, ...(sel ? [sel.id] : [])])], data: { [pick([TITLE, 'dc:x'])]: { text: pick(['', 'A', `v${++n}`, 'IMG_0']), type } } }),
      tag: () => { let t = Object.values(s.tags); return t.length && rand(3) ? p.cmd('item.tag.create', { id: [item.id], tags: [pick(t).id] }) : p.cmd('tag.create', { name: `g${rand(4)}x${t.length}`, items: [item.id] }) },
      untag: () => item.tags.length && p.cmd('item.tag.delete', { id: [item.id], tags: [pick(item.tags)] }),
      retag: () => { let t = pick(Object.values(s.tags)); if (t) set({ tags: { ...s.tags, [t.id]: { ...t, name: rand(2) ? t.name : `r${++n}`, color: pick(['red', 'blue']) } } }) },
      dropTag: () => { let t = pick(Object.values(s.tags)); if (t) { let tags = { ...s.tags }; delete tags[t.id]; set({ tags }) } },
      list: () => { let l = Object.values(s.lists).filter(l => l.id); return l.length && rand(3) ? p.cmd('list.item.add', { id: pick(l).id, items: [item.id] }) : p.cmd('list.create', { name: `l${rand(3)}`, parent: 0 }) },
      relist: () => { let l = pick(Object.values(s.lists).filter(l => l.id)); if (l) set({ lists: { ...s.lists, [l.id]: { ...l, name: `m${++n}` } } }) },
      merge: async () => {
        let b = pick(items), { id, ...data } = s.metadata[item.id] || {}
        if (b === item) return
        await p.cmd('item.merge', [item.id, b.id])
        undo.set(p, () => p.cmd('item.split', { item, items: [b], data }))
      },
      explode: async () => { // every photo gets an item, with the fields, tags and lists of the whole
        if (item.photos.length < 2) return
        await p.cmd('item.explode', { id: item.id })
        let made = Object.keys(p.tropy.state().items).filter(i => !s.items[i]).map(Number)
        undo.set(p, () => p.cmd('item.implode', { item, items: made }))
      },
      undo: async () => { let back = undo.get(p); undo.delete(p); if (back) await back().catch(() => {}) }, // what it was of may be gone
      split: () => {
        if (item.photos.length < 2) return
        let id = ++nid, gone = item.photos.at(-1)
        set({ items: { ...s.items, [item.id]: { ...item, photos: item.photos.slice(0, -1) }, [id]: { id, photos: [gone], tags: [], lists: [], template: item.template } }, photos: { ...s.photos, [gone]: { ...s.photos[gone], item: id } } })
      },
      addPhoto: () => { let id = ++nid; set({ photos: { ...s.photos, [id]: { id, item: item.id, checksum: `c${rand(7)}`, page: rand(5) ? 0 : 1, notes: [], selections: [], transcriptions: [] } }, items: { ...s.items, [item.id]: { ...item, photos: [...item.photos, id] } } }) },
      addItem: () => { let id = ++nid, q = ++nid; set({ photos: { ...s.photos, [q]: { id: q, item: id, checksum: `c${rand(7)}`, filename: 'IMG_0.jpg', notes: [], selections: [], transcriptions: [] } }, items: { ...s.items, [id]: { id, photos: [q], tags: [], lists: [], template: item.template } } }) },
      dropItem: () => { if (rand(3)) return; let all = { ...s.items }; delete all[item.id]; set({ items: all }) },
      trash: () => { let i = pick(Object.values(s.items)); set({ items: { ...s.items, [i.id]: { ...i, deleted: !i.deleted } } }) },
      rename: () => set({ photos: { ...s.photos, [photo.id]: { ...photo, filename: pick(['A.jpg', 'IMG_0.jpg', undefined]) } } }),
      consolidate: () => set({ photos: { ...s.photos, [photo.id]: { ...photo, checksum: `c${rand(7)}` } } }),
      reuse: () => { // pruned: a new note gets a deleted one's id, on any photo
        let gone = Object.values(s.notes).filter(q => !notes.includes(q)), q = pick(gone)
        if (q) set({ notes: { ...s.notes, [q.id]: { id: q.id, ...(rand(2) ? { text: q.text, state: q.state } : written(`<p>n${++n}</p>`)), photo: photo.id, selection: null } }, photos: { ...s.photos, [photo.id]: { ...photo, notes: [...photo.notes, q.id] } } })
      },
      paste: () => { // a received note, with its footer, copied to another photo
        if (!note) return
        let id = ++nid
        set({ notes: { ...s.notes, [id]: { ...note, id, photo: photo.id, selection: null } }, photos: { ...s.photos, [photo.id]: { ...photo, notes: [...photo.notes, id] } } })
      },
      restart: () => { p.sync.close(); if (rand(2)) p.tropy.reopen(); p.restart(); open(p) },
      lose: () => { if (rand(3)) return; for (let f of ['', '.log']) fs.rmSync(path.join(r.dir, `${p.me}.state${f}`), { force: true }); p.restart(); open(p) },
      backup: () => { if (!backups.has(p) || rand(2)) backups.set(p, p.tropy.state()); else { p.tropy.replace({ ...backups.get(p), activities: {} }); backups.delete(p); p.restart(); open(p) } },
      settle: () => { let d = pick(p.sync.differences); return d && p.sync.settle(d, pick(['mine', 'theirs'])).catch(() => {}) },
      breaks: () => { p.tropy.fails = rand(2) ? null : a => rand(3) ? null : 'SQLITE_BUSY'; p.tropy.fails = p.tropy.fails || (() => null) }
    }
    let name = rand(2) ? 'round' : pick(Object.keys(acts))
    if (step > 34 && REGROUPS.has(name)) continue // from here on they stay as they are, also where they differ
    if (name !== 'round') { await acts[name](); continue }
    let half = rand(8), how = half === 0 ? { receive: false } : half === 1 ? { send: false } : {}
    if (!rand(6)) how.whole = true
    let { folder: file } = p.sync, isPutOff = !rand(6) // my file was large: its next write waits, and `known` runs ahead of it
    if (isPutOff) Object.assign(file, { wroteAt: 0, nextWrite: Infinity }); else if (file.nextWrite === Infinity) file.nextWrite = 0
    if (!rand(4)) { // the drive is slow, and someone groups or edits items while the file is written: the round plans again
      let { sync } = p, { folder, tropy } = sync, act = pick(step > 34 ? ['title', 'tag'] : ['merge', 'explode', 'undo', 'title', 'tag'])
      folder.write = async (...args) => {
        delete folder.write
        await folder.write(...args)
        let before = tropy.items(), { parts } = sync
        await acts[act]()
        if (tropy.items() !== before && how.receive !== false) setImmediate(() => { if (sync.parts > parts) count.again++ })
      }
    }
    let round = p.sync.round(how).catch(err => { if (!err.left && !/still saving|ENOENT/.test(err.message)) throw err })
    if (!rand(5)) { // someone types while it runs
      for (let i = rand(4); i > 0; i--) await new Promise(resolve => setImmediate(resolve))
      let mid = p.tropy.notes()
      if (mid.length) p.tropy.edit(pick(mid).id, `<p>typed ${++n}</p>`)
    }
    if (!rand(12)) { // the project closes while it runs, and opens again
      for (let i = rand(6); i > 0; i--) await new Promise(resolve => setImmediate(resolve))
      p.sync.tropy.adapter.leave()
      await round
      p.restart(); open(p)
    }
    await round
    if (!rand(3)) { // in a quiet moment
      let steps = rand(3) ? Infinity : rand(40) // or someone clicks after so many
      if (await p.sync.check(() => steps-- > 0, steps < 40 ? { work: 0, rest: 0 } : {})) count.checks++; else count.stopped++
      assert.equal(p.sync.distrust, false, `seed ${seed}: a check found what was not overlooked`)
    }
    if (half !== 1) carry(p.me, pick(names), rand(9))
  }
  // In the end nothing changes, and nothing must be left to plan
  for (let p of people) { p.tropy.fails = () => null; p.sync.folder.nextWrite = 0 }
  for (let k = 0; k < 4; k++) { for (let p of people) { p.sync.tryAt = 0; await p.round() } for (let a of names) for (let b of names) carry(a, b, 9) }
  fs.rmSync(r.dir, { recursive: true, force: true })
}

test('planning only what changed decides what planning everything does', async t => {
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 60
  for (let seed = from; seed < from + seeds; seed++) {
    process.env.SEED = seed // both-ways.js names it
    await group(t, seed)
  }
  assert.ok(count.parts > count.rounds / 2 && count.partsWithWork > seeds && count.partsApart > seeds && count.again > seeds / 2, JSON.stringify(count))
})

// Each of these needs one piece of changed.js, and random groups meet it seldom: links.test.js runs it without the piece.
// both-ways.js compares in each round

/** A round of this member's that plans only what changed. */
async function part(m) {
  let { parts } = m.sync
  await m.round()
  assert.equal(m.sync.parts, parts + 1, 'only what changed was planned')
}

test('a note that was new in the last round is written again', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2']), ben = r.join('ben', ['c0', 'c1', 'c2'])
  await r.settle()
  await ada.note('<p>Letter</p>'); await part(ada)
  await ada.rewrite('Postcard'); await part(ada)
  await ben.round()
  assert.deepEqual(ben.notes(), ['Postcard— ada'])
})

test('a colleague deletes a note, and changes nothing else', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2']), ben = r.join('ben', ['c0', 'c1', 'c2'])
  await ben.note('<p>Letter</p>'); await r.settle()
  assert.deepEqual(ada.notes(), ['Letter— ben'])
  await ben.cmd('note.delete', [ben.tropy.notes()[0].id]); await ben.round()
  await part(ada)
  assert.deepEqual(ada.notes(), [])
})

test('an item is deleted, and nothing else changes', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2'])
  await ada.field('Letter', 1); await r.settle()
  let { 2: gone, ...items } = ada.tropy.state().items
  ada.tropy.replace({ ...ada.tropy.state(), items })
  await part(ada)
  assert.deepEqual([...ada.sync.local.items.keys()], ['c0', 'c2'])
})

test('a new note gets the id of a received one that was deleted, on another photo', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2']), ben = r.join('ben', ['c0', 'c1', 'c2'])
  await ben.note('<p>Letter</p>', 0); await r.settle()
  let [{ id }] = ada.tropy.notes()
  await ada.cmd('note.delete', [id]); await part(ada); await part(ada) // that it is gone is no news any more
  let s = ada.tropy.state(), photo = s.photos[ada.photo(1)]
  ada.tropy.replace({ ...s, notes: { ...s.notes, [id]: { id, ...written('<p>Hers</p>'), photo: photo.id, selection: null } }, photos: { ...s.photos, [photo.id]: { ...photo, notes: [id] } } })
  await part(ada)
  await ben.round()
  assert.deepEqual(ben.notes(), ['Hers— ada', 'Letter'], 'it is a note of her own')
})

test('a colleague merges two items that nobody wrote on', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2']), ben = r.join('ben', ['c0', 'c1', 'c2'])
  await ben.field('Letter', 2); await r.settle()
  await ben.cmd('item.merge', [1, 2]); await ben.round()
  await ada.round()
  assert.deepEqual(ada.sync.apart.map(d => d.place), ['i:c0', 'i:c1'])
})

test('a quiet moment right after items were merged: the next round plans everything, and only then is there something to check', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2'])
  await r.settle()
  await ada.cmd('item.merge', [1, 2]); await ada.round()
  assert.equal(await ada.sync.check(() => true), false, 'what is known was decided with the items as they were')
  await ada.round(); await part(ada)
  assert.equal(await ada.sync.check(() => true), true)
  assert.equal(ada.sync.distrust, false)
})

test('a received note that was copied to another item is found there when the first one is deleted', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2']), ben = r.join('ben', ['c0', 'c1', 'c2'])
  await ada.note('<p>Seen</p>', 0); await r.settle()
  let s = ben.tropy.state(), [note] = ben.tropy.notes(), photo = Object.values(s.photos).find(p => p.checksum === 'c1')
  ben.tropy.replace({ ...s, notes: { ...s.notes, 900: { ...note, id: 900, photo: photo.id } }, photos: { ...s.photos, [photo.id]: { ...photo, notes: [900] } } })
  await ben.round()
  await ben.cmd('note.delete', [note.id]); await ben.round() // both-ways.js compares
  let notesOn = c => Object.values(ben.tropy.state().photos).find(p => p.checksum === c).notes.length
  assert.deepEqual([notesOn('c0'), notesOn('c1')], [1, 0], 'the copy is Ada’s note, and goes back to her photo')
})

test('a note is deleted from a region that the settings keep apart', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2'])
  ada.sync.shares = key => !key.startsWith('selection ')
  await r.settle() // what is made after everything was planned
  await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 2, width: 3, height: 4, angle: 0 })
  let [region] = Object.keys(ada.tropy.state().selections)
  await ada.cmd('note.create', { text: '<p>On a region</p>', photo: ada.photo(), selection: Number(region) })
  await ada.round(); await ada.round()
  await ada.cmd('note.delete', [ada.tropy.notes()[0].id])
  let { parts } = ada.sync
  await ada.round() // both-ways.js compares
  assert.equal(ada.sync.parts, parts + 1)
  assert.deepEqual([...ada.sync.known].filter(([key, k]) => key.startsWith('note ') && k.v), [])
})

test('links that a round began to make are left when a later round makes them anew', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2'])
  await r.settle()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await ada.sync.round({ whole: true })
  t.mock.timers.tick(10)
  await ada.note('<p>Letter</p>')
  for (let name of ['ben', 'cyn']) { // who joins makes ada plan everything
    await r.join(name, ['c0', 'c1', 'c2']).round()
    await ada.round()
  }
  t.mock.timers.tick(10) // only the first goes on
  await new Promise(resolve => setImmediate(resolve))
  await ada.rewrite('Postcard') // both-ways.js compares
  await ada.round()
  assert.equal(ada.sync.parts, 1)
})

test('what Tropy refused, or was not asked because it had refused others, is planned again though nothing there changed', async t => {
  let clock = { ms: Date.now() }
  let r = room(t, { now: () => clock.ms })
  let photos = Array.from({ length: 40 }, (_, i) => `c${i}`)
  let ada = r.join('ada', photos), ben = r.join('ben', photos)
  await ada.note('<p>Deleted</p>', 22)
  await ada.note('<p>Old</p>', 23)
  await r.settle()
  let { parts } = ben.sync

  let titles = [...Array(10).keys()] // more than a round tries: it gives up after three
  for (let i of titles) await ada.field(`new ${i}`, i)
  await ada.tag('Evidence', 20)
  await ada.note('<p>From ada</p>', 21)
  await ada.cmd('note.delete', [ada.tropy.notes().find(n => n.text === 'Deleted').id]) // Tropy hides it, and fails to delete it
  await ada.rewrite('New', 'Old')
  await ada.round()
  let refuses = true, asked = 0
  ben.tropy.fails = ({ type }) => {
    if (!refuses || !/^(metadata\.(save|restore)|tag\.create|note\.(create|delete|restore))$/.test(type)) return null
    asked++
    return 'SQLITE_BUSY'
  }
  let here = () => [titles.filter(i => ben.title(i) === `new ${i}`).length, ben.tags(20).length, ben.notes()]
  for (let i = 0; i < 6; i++) {
    clock.ms += 5 * 60000
    await ada.field(`later ${i}`, 30) // other work comes in between, and is all that changed
    await ada.round()
    let before = asked
    await ben.round()
    assert.ok(asked > before)
    assert.deepEqual(here().slice(0, 2), [0, 0])
    assert.deepEqual(ben.notes().filter(n => /From|New/.test(n)), [])
    assert.ok(ben.notes().length < 2, 'one is hidden; after that no other is tried in that round')
  }
  clock.ms += 5 * 60000
  assert.equal(ben.sync.due, true)
  refuses = false
  for (let i = 0; i < 2; i++) await ben.round()
  ben.tropy.reopen() // what was only hidden would come back
  assert.deepEqual(here(), [10, 1, ['From ada— ada', 'New— ada']])
  assert.equal(ben.title(30), 'later 5')
  assert.ok(ben.sync.parts >= parts + 8, 'no round planned everything: it was the rule that found them')
})
