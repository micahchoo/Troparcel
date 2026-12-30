'use strict'

/** When a FolderRoom runs a round, and when it does not need to: every round reads the whole project. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { room } = require('../harness/room')
const Plugin = require('../../src/plugin')
const { FolderRoom } = require('../../src/folder-room/room')
const { unpack } = require('../../src/folder-room/member-file')
const { Changed, Known } = require('../../src/folder-room/changed')
const { Mine } = require('../../src/folder-room/mine')
const { sharedIn } = require('../e2e/harness')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const type = 'http://www.w3.org/2001/XMLSchema#string'
const until = async done => { for (let i = 0; i < 300 && !done(); i++) await wait(10) }
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)) }

/** Members with a FolderRoom each. `m.rounds()`: how many since it was last asked. */
function group(t) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-rounds-'))
  let shared = path.join(dir, 'letters')
  fs.mkdirSync(shared)
  let members = []
  t.after(async () => {
    for (let m of members) await m.room.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  let logger = { info() {}, debug() {}, warn() {} }
  let join = async (userId, { photos = ['c1'], tropy = fakeTropy(), home = userId, opening = () => {}, ...more } = {}) => {
    if (!Object.keys(tropy.state().items).length) {
      tropy.replace({ ...tropy.state(), project: { ...tropy.state().project, id: userId } })
      photos.forEach((c, i) => seedItem(tropy, { id: i + 1, photos: [c] }))
    }
    let plugin = new Plugin({ connection: shared, userId, autoSync: false, syncDeletions: true, dataDir: path.join(dir, `home-${home}`), ...more }, { logger })
    await plugin.unload() // only for its options: it serves a page
    let room = new FolderRoom(plugin.options, logger, tropy.store)
    opening(room) // before the first round, which may take long
    await room.start()
    let { sync } = room, ran = 0, { round } = sync
    sync.round = (...args) => { ran++; return round.apply(sync, args) }
    let m = {
      tropy, room,
      rounds: () => { let n = ran; ran = 0; return n },
      sync: () => room.background(),
      async cmd(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); await tick() },
      note: text => m.cmd('note.create', { text, photo: 101 }),
      type: (text, id = tropy.notes()[0].id) => m.cmd('note.update', { id, text, state: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } } }),
      title: text => m.cmd('metadata.save', { ids: [1], data: { [TITLE]: { text, type } } }),
      click: () => tropy.replace({ ...tropy.state(), nav: { ...tropy.state().nav, items: [1] } }),
      titled: () => (tropy.state().metadata[1] || {})[TITLE]?.text,
      notes: () => tropy.notes().map(n => n.text).sort(),
      file: () => path.join(shared, fs.readdirSync(shared).find(f => f.startsWith(`${userId}~`) && f.endsWith('.troparcel')))
    }
    members.push(m)
    return m
  }
  let settle = async (...people) => { for (let i = 0; i < 3; i++) for (let p of people) await p.sync() }
  return { dir, shared, join, settle }
}

test('sending my own work needs one round, not another for my own file', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  assert.equal(ada.rounds(), 0, 'nothing happened since the first round')
  await ada.note('<p>Mine</p>')
  await ada.sync(); await ada.sync(); await ada.sync()
  assert.equal(ada.rounds(), 1)
  let ben = await g.join('ben')
  assert.deepEqual(ben.notes(), ['Mine— ada'])
})

test('my own file is written again when it was damaged, removed or put back', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.note('<p>One</p>'); await ada.sync()
  let old = fs.readFileSync(ada.file())
  await ada.note('<p>Two</p>'); await ada.sync()
  let file = ada.file()
  let newcomers = ['ben', 'cyn', 'dov']
  for (let harm of [() => fs.writeFileSync(file, 'half'), () => fs.unlinkSync(file), () => fs.writeFileSync(file, old)]) {
    harm()
    await ada.sync()
    let ben = await g.join(newcomers.pop())
    assert.deepEqual(ben.notes(), ['One— ada', 'Two— ada'])
    await ada.sync() // the newcomer’s file
    ada.rounds()
    await ada.sync()
    assert.equal(ada.rounds(), 0)
  }
})

test('a file that arrives while I write mine is read next', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  await ben.note('<p>From ben</p>'); await ben.sync()
  let theirs = ben.file(), late = path.join(g.dir, 'late')
  fs.renameSync(theirs, late)
  let { folder } = ada.room.sync, { write } = folder
  folder.write = (...args) => { fs.renameSync(late, theirs); return write.apply(folder, args) }
  await ada.note('<p>From ada</p>'); await ada.sync()
  folder.write = write
  assert.deepEqual(ada.notes(), ['From ada'])
  await ada.sync()
  assert.deepEqual(ada.notes(), ['From ada', 'From ben— ben'])
})

test('what my other computer wrote is taken in', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.note('<p>Desk</p>'); await ada.sync()
  fs.cpSync(path.join(g.dir, 'home-ada', 'keys'), path.join(g.dir, 'home-laptop', 'keys'), { recursive: true })
  let laptop = await g.join('ada', { home: 'laptop' })
  await laptop.title('Set on the laptop'); await laptop.sync()
  await ada.sync()
  assert.equal(ada.titled(), 'Set on the laptop')
})

test('what someone types while a round runs is shared by the next one', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.note('<p>One</p>')
  let round = ada.sync()
  ada.tropy.store.dispatch({ type: 'note.create', payload: { text: '<p>Two</p>', photo: 101 }, meta: { cmd: 'project' } })
  await round; await tick()
  await ada.sync()
  let ben = await g.join('ben')
  assert.deepEqual(ben.notes(), ['One— ada', 'Two— ada'])
})

test('a colleague’s version that did not go over what was typed meanwhile costs one more round, not many', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ben.note('<p>One</p>'); await g.settle(ada, ben)
  await ben.type('Two'); await ben.sync()
  await ada.title('A title')
  let { folder } = ada.room.sync, { write } = folder
  folder.write = async (...args) => { folder.write = write; let done = write.apply(folder, args); ada.type('Typed meanwhile'); await done }
  ada.rounds()
  for (let i = 0; i < 5; i++) await ada.sync()
  assert.equal(ada.rounds(), 2)
  assert.deepEqual([ada.notes(), ben.notes()], [['Typed meanwhile'], ['Two']])
})

test('what someone types after a round has read Tropy, and before it ends, is shared by the next one', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  let { folder } = ada.room.sync, { write } = folder
  folder.write = async (...args) => { folder.write = write; await ada.note('<p>Late</p>'); return write.apply(folder, args) }
  await ada.note('<p>Early</p>'); await ada.sync()
  await ada.sync()
  let ben = await g.join('ben')
  assert.deepEqual(ben.notes(), ['Early— ada', 'Late— ada'])
})

test('a change that failed is tried once more though nothing changes, and not for ever', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ada.title('Letter'); await g.settle(ada, ben)
  let backups = path.join(g.dir, 'home-ben', 'backups')
  let fails = async title => {
    fs.writeFileSync(backups, 'a file where the folder for copies should be')
    await ada.title(title); await ada.sync()
    ben.rounds()
    await ben.sync()
    assert.equal(ben.titled(), 'Letter')
  }
  await fails('Postcard')
  await ben.sync(); await ben.sync(); await ben.sync()
  assert.equal(ben.rounds(), 2)
  await fails('Telegram')
  fs.rmSync(backups)
  await ben.sync()
  assert.equal(ben.titled(), 'Telegram')
})

test('a check finds what Tropy changed without a new object, and the next round shares it', async t => {
  let r = room(t), ada = r.join('ada', ['c0', 'c1', 'c2']), ben = r.join('ben', ['c0', 'c1', 'c2'])
  await r.settle()
  await ada.field('Letter', 1); await ada.round(); await ada.round()
  let title = ada.tropy.state().metadata[1][TITLE]
  title.text = 'In place'
  assert.equal(await ada.sync.check(() => false, { work: 0 }), false, 'someone clicked: it looks later')
  assert.equal(ada.sync.distrust, false)
  assert.equal(await ada.sync.check(() => true), true)
  assert.equal(ada.sync.distrust, true)
  await ada.round(); await ben.round()
  assert.equal(ben.title(), 'In place')
  assert.equal(r.warnings.length, 1)
})

/** What can fail in ben's Tropy, how ada causes it, and whether it is done. */
const REFUSALS = {
  tag: { type: 'tag.create', cause: ada => ada.cmd('tag.create', { name: 'Evidence', items: [1] }), done: ({ items }) => items[1].tags.length === 1 },
  list: {
    type: 'list.create',
    async cause(ada) {
      await ada.cmd('list.create', { name: 'Letters', parent: 0 })
      await ada.cmd('list.item.add', { id: Object.keys(ada.tropy.state().lists).map(Number).at(-1), items: [1] })
    },
    done: ({ items }) => items[1].lists.length === 1
  },
  removal: {
    type: 'item.tag.delete',
    first: ada => ada.cmd('tag.create', { name: 'Evidence', items: [1] }),
    cause: ada => ada.cmd('item.tag.delete', { id: [1], tags: ada.tropy.state().items[1].tags }),
    done: ({ items }) => items[1].tags.length === 0
  },
  copy: { cause: ada => ada.title('Postcard'), first: ada => ada.title('Letter'), done: ({ metadata }) => metadata[1][TITLE].text === 'Postcard' }
}

for (let [what, { type, first, cause, done }] of Object.entries(REFUSALS)) {
  test(`a ${what} that fails is tried less and less often, and succeeds later though nobody edits anything`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let g = group(t)
    let ada = await g.join('ada', { syncLists: true }), ben = await g.join('ben', { syncLists: true })
    if (first) await first(ada)
    await g.settle(ada, ben)
    let backups = path.join(g.dir, 'home-ben', 'backups')
    let broken = true
    if (!type) { fs.rmSync(backups, { recursive: true, force: true }); fs.writeFileSync(backups, 'a file where the folder for copies should be') }
    ben.tropy.fails = a => broken && a.type === type ? 'SQLITE_BUSY' : null
    await cause(ada); await ada.sync()
    ben.rounds()
    let look = async n => { for (let i = 0; i < n; i++) { t.mock.timers.tick(5000); await ben.sync() } }
    await look(120) // 10 minutes
    assert.equal(done(ben.tropy.state()), false)
    assert.ok(ben.rounds() < 11)
    broken = false
    if (!type) fs.rmSync(backups)
    await look(60)
    assert.equal(done(ben.tropy.state()), true)
    await look(1)
    ben.rounds(); await look(60)
    assert.equal(ben.rounds(), 0)
  })
}

test('a file that a sync app fills without a new size or time is read a minute later, with no rounds in between', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  await ada.note('<p>From ada</p>'); await ada.sync()
  let file = ada.file(), whole = fs.readFileSync(file), time = new Date(2020, 1, 1)
  let put = bytes => { fs.writeFileSync(file, bytes); fs.utimesSync(file, time, time) }
  put(Buffer.alloc(whole.length))
  await ben.sync()
  ben.rounds()
  let look = async n => { for (let i = 0; i < n; i++) { t.mock.timers.tick(5000); await ben.sync() } }
  await look(24)
  assert.equal(ben.rounds(), 0)
  put(whole)
  await look(12)
  assert.deepEqual(ben.notes(), ['From ada— ada'])
})

test('a field Tropy cannot save is tried less and less often, with no rounds in between', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  let broken = true
  ben.tropy.fails = a => broken && a.type.startsWith('metadata.') ? 'SQLITE_BUSY' : null
  await ada.title('Letter'); await ada.sync()
  for (let i = 0; i < 6; i++) await ben.sync() // at once, then after 4 s
  ben.rounds()
  await ben.sync(); await ben.sync()
  assert.equal(ben.rounds(), 0)
  t.mock.timers.tick(5000)
  await ben.sync()
  assert.equal(ben.rounds(), 1)
  broken = false
  t.mock.timers.tick(5 * 60 * 1000)
  await ben.sync()
  assert.equal(ben.titled(), 'Letter')
})

/** Ben's Tropy refuses to make ada's note while `ben.broken`. `ben.look(n)`: n looks, 5 s apart. */
async function refusing(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  ben.broken = true
  ben.tropy.fails = a => ben.broken && a.type === 'note.create' ? 'SQLITE_BUSY' : null
  ben.look = async n => { for (let i = 0; i < n; i++) { t.mock.timers.tick(5000); await ben.sync() } }
  await ada.note('<p>From ada</p>'); await ada.sync()
  ben.rounds()
  return { g, ada, ben }
}

test('a note Tropy could not make once is made at the next look', async t => {
  let { ben } = await refusing(t)
  await ben.look(1)
  assert.deepEqual(ben.notes(), [])
  ben.broken = false
  await ben.look(1)
  assert.deepEqual(ben.notes(), ['From ada— ada'])
  await ben.look(1) // what was made is a change
  ben.rounds()
  await ben.look(3)
  assert.equal(ben.rounds(), 0)
})

test('a note Tropy can never make costs few rounds, and is made within 5 minutes once it can be', async t => {
  let { ben } = await refusing(t)
  await ben.look(120) // 10 minutes
  assert.equal(ben.rounds(), 9)
  await ben.look(120)
  assert.ok(ben.rounds() <= 2)
  assert.deepEqual(ben.notes(), [])
  ben.broken = false
  await ben.look(60)
  assert.deepEqual(ben.notes(), ['From ada— ada'])
})

test('a real change tries at once what Tropy could not make', async t => {
  let { ada, ben } = await refusing(t)
  await ben.look(60)
  ben.broken = false
  await ada.title('A letter'); await ada.sync()
  await ben.look(1)
  assert.deepEqual(ben.notes(), ['From ada— ada'])
  assert.equal(ben.titled(), 'A letter')
})

test('a note Tropy was making when it closed is made at the next start, once, though nothing changed', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  ben.tropy.fails = a => a.type === 'note.create' ? 'SQLITE_BUSY' : null
  await ada.note('<p>From ada</p>'); await ada.sync()
  await ben.sync()
  await ben.room.stop()
  ben.tropy.fails = () => null
  let again = await g.join('ben', { tropy: ben.tropy })
  assert.deepEqual(again.notes(), ['From ada— ada'])
  await again.sync(); await again.sync()
  assert.deepEqual(again.notes(), ['From ada— ada'])
})

test('a restore that was interrupted is finished by the next look', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.note('<p>Draft</p>'); await ada.sync()
  let backup = ada.tropy.state()
  await new Promise(r => setTimeout(r, 2100)) // Tropy keeps some times in whole seconds
  ada.tropy.edit(ada.tropy.notes()[0].id, '<p>Final</p>'); await ada.sync()
  await ada.room.stop()
  // The disk fails while the project put back from a backup is brought up to date
  let { writeFileSync } = fs, full = true
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (full && String(file).startsWith(path.join(g.dir, 'home-ada', 'rooms'))) throw new Error('ENOSPC')
    return writeFileSync(file, ...args)
  })
  let again = await g.join('ada', { tropy: fakeTropy(backup) })
  assert.deepEqual(again.notes(), ['Draft'])
  full = false
  await again.sync()
  assert.deepEqual(again.notes(), ['Final'])
})

test('a note that Tropy saves needs no round, but the time is written down', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.note('<p>Draft</p>'); await ada.sync()
  let backup = ada.tropy.state()
  await new Promise(r => setTimeout(r, 2100)) // Tropy keeps some times in whole seconds
  await ada.type('Final')
  await ada.sync()
  ada.rounds()
  await ada.cmd('note.save', { id: ada.tropy.notes()[0].id })
  await ada.sync()
  assert.equal(ada.rounds(), 0)
  // The computer stops here, and the project is put back from the backup
  let again = await g.join('ada', { tropy: fakeTropy(backup) })
  await again.sync()
  assert.deepEqual(again.notes(), ['Final'])
})

test('whatever a round reads in Tropy, a change of it gets a round', async t => {
  let g = group(t)
  let ada = await g.join('ada', { sharePhotos: true, syncPhotoAdjustments: true, syncLists: true })
  await ada.note('<p>Note</p>'); await ada.title('Letter')
  await ada.cmd('tag.create', { name: 'Evidence', items: [1] })
  await ada.cmd('list.create', { name: 'Letters', parent: 0 })
  await ada.cmd('list.item.add', { id: Object.keys(ada.tropy.state().lists).map(Number).at(-1), items: [1] })
  await ada.cmd('selection.create', { photo: 101, x: 1, y: 2, width: 3, height: 4, angle: 0 })
  await ada.cmd('transcriptions/create', { photo: 101, text: 'Dear Sir' })
  // Write down what rounds read: parts of the state, and fields of a note
  let reading = false, parts = new Set(), fields = new Set()
  let watched = (o, seen, wrap = v => v) => new Proxy(o, { get: (o, k) => { if (reading && typeof k === 'string') seen.add(k); return wrap(o[k], k) } })
  let { getState } = ada.tropy.store, last, shown
  let notes = new Map()
  let noteOf = n => { if (!notes.has(n)) notes.set(n, watched(n, fields)); return notes.get(n) }
  ada.tropy.store.getState = () => {
    let s = getState()
    if (s === last) return shown
    let list = last && last.notes === s.notes ? shown.notes : Object.fromEntries(Object.entries(s.notes).map(([id, n]) => [id, noteOf(n)]))
    last = s
    return (shown = watched({ ...s, notes: list }, parts))
  }
  let { sync } = ada.room, { round } = sync
  sync.round = async (...args) => { reading = true; try { return await round.apply(sync, args) } finally { reading = false } }
  let ran = async change => {
    await ada.sync(); await ada.sync(); ada.rounds()
    ada.tropy.replace(change(getState()))
    await ada.sync()
    return ada.rounds()
  }
  await ran(s => ({ ...s, metadata: { ...s.metadata } }))
  for (let known of ['items', 'photos', 'selections', 'notes', 'transcriptions', 'metadata', 'tags', 'lists', 'ontology']) assert.ok(parts.has(known), known)
  // What only shows a person something, or which commands run
  let shows = ['nav', 'qr', 'activities']
  for (let part of [...parts].filter(p => p !== 'notes' && !shows.includes(p))) assert.equal(await ran(s => ({ ...s, [part]: { ...s[part] } })), 1, part)
  assert.ok(fields.has('state') && fields.has('modified'))
  let [id] = Object.keys(getState().notes)
  for (let field of [...fields]) {
    if (['modified', 'changed', 'toJSON'].includes(field)) continue // Tropy saved it: the time is written down without a round
    let { [field]: was } = getState().notes[id]
    assert.equal(await ran(s => ({ ...s, notes: { ...s.notes, [id]: { ...s.notes[id], [field]: 'other' } } })), 1, `a note’s ${field}`)
    ada.tropy.replace({ ...getState(), notes: { ...getState().notes, [id]: { ...getState().notes[id], [field]: was } } })
  }
})

test('looking at another list, or searching, needs no round', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync(); ada.rounds()
  ada.tropy.replace({ ...ada.tropy.state(), qr: { items: Object.freeze([1]) } })
  await ada.sync()
  assert.equal(ada.rounds(), 0)
})

for (let [choice, title] of [['theirs', 'BEN'], ['mine', 'ADA']]) {
  test(`choosing “${choice}” reaches the others, and no round is skipped before it does`, async t => {
    let g = group(t)
    let ada = await g.join('ada'), ben = await g.join('ben')
    await ada.title('Letter'); await g.settle(ada, ben)
    await ada.title('ADA'); await ben.title('BEN'); await g.settle(ada, ben)
    let [c] = ada.room.conflicts()
    assert.equal(ben.room.conflicts().length, 1)
    // The folder is away just when the choice is to be written
    let { folder } = ada.room.sync, { write } = folder
    folder.write = async () => { throw new Error('ENOENT') }
    await assert.rejects(ada.room.resolveConflict(c.key, choice), /ENOENT/)
    ada.rounds()
    await ada.sync()
    assert.equal(ada.rounds(), 1)
    folder.write = write
    await ada.sync()
    assert.equal(ada.rounds(), 1)
    await ben.sync()
    assert.deepEqual([ada.titled(), ben.titled()], [title, title])
    assert.deepEqual([ada.room.conflicts(), ben.room.conflicts()], [[], []])
  })

  test(`a look that comes between choosing “${choice}” and sending it is not skipped`, async t => {
    let g = group(t)
    let ada = await g.join('ada'), ben = await g.join('ben')
    await ada.title('Letter'); await g.settle(ada, ben)
    await ada.title('ADA'); await ben.title('BEN'); await g.settle(ada, ben)
    let [c] = ada.room.conflicts()
    ada.rounds()
    let chosen = ada.room.resolveConflict(c.key, choice)
    await Promise.all([chosen, ada.sync()])
    assert.equal(ada.rounds(), 2)
    await ben.sync()
    assert.deepEqual([ben.titled(), ben.room.conflicts()], [title, []])
  })
}

test('the room is in step again when its folder comes back unchanged', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  fs.renameSync(g.shared, `${g.shared}-away`)
  await ada.sync()
  assert.equal(ada.room.getStatus().state, 'offline')
  fs.renameSync(`${g.shared}-away`, g.shared)
  await ada.sync()
  assert.equal(ada.room.getStatus().state, 'connected')
})

test('“share now” does not hide what others sent', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  await ben.note('<p>From ben</p>'); await ben.sync()
  await ada.room.share()
  assert.deepEqual(ada.notes(), [])
  await ada.sync()
  assert.deepEqual(ada.notes(), ['From ben— ben'])
})

test('typing without a pause: shared after 30 s, while others’ work still arrives', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let g = group(t)
  let ada = await g.join('ada', { autoSync: true }), ben = await g.join('ben')
  let pass = async ms => { t.mock.timers.tick(ms); await tick(); await ada.room.looking; await ada.room.queue }
  await ada.note('<p>.</p>'); await pass(2000); await pass(5000)
  ada.rounds()
  for (let s = 1; s < 30; s++) { await ada.type(`word ${s}`); await pass(1000) }
  assert.equal(ada.rounds(), 0)
  await ada.type('word 30'); await pass(1000)
  assert.equal(ada.rounds(), 1)
  await ben.sync()
  assert.deepEqual(ben.notes(), ['word 30— ada'])

  await ben.title('From ben'); await ben.sync()
  for (let s = 0; s < 6; s++) { await ada.type(`more ${s}`); await pass(1000) }
  assert.equal(ada.titled(), 'From ben')
  await pass(2000)
  ben.rounds(); await ben.sync()
  assert.deepEqual(ben.notes(), ['more 5— ada'])
})

test('Tropy’s window is hidden, and Chromium hardly runs its timers: work comes and goes as before, until the end', async t => {
  let g = group(t)
  let ben = await g.join('ben')
  for (let name of ['setTimeout', 'setInterval']) t.mock.method(globalThis, name, () => 0)
  let ada = await g.join('ada', { autoSync: true, filePollInterval: 20, localDebounce: 20 })
  await ben.note('<p>From ben</p>'); await ben.sync()
  await until(() => ada.notes().length)
  assert.deepEqual(ada.notes(), ['From ben— ben'])
  await ada.title('From ada')
  await until(() => sharedIn(g.shared).ada[`field i:c1 ${TITLE}`])
  await ben.sync()
  assert.equal(ben.titled(), 'From ada')

  await ada.room.stop()
  let looks = t.mock.method(fs.promises, 'readdir')
  await ada.title('After the end'); await wait(100)
  assert.equal(looks.mock.callCount(), 0)
})

/** The folder is on a network drive that stops answering, until `answer()`. */
function stuck(t, folder) {
  let asked = 0, answer, reach
  let wait = new Promise(resolve => { answer = resolve })
  let reached = new Promise(resolve => { reach = resolve })
  let { stat } = fs.promises
  t.mock.method(fs.promises, 'stat', async file => {
    if (path.dirname(file) === folder) { asked++; reach(); await wait }
    return stat(file)
  })
  return { answer, reached, asked: () => asked }
}

/**
 * A round that changed nothing in Tropy is followed by none: what a second plan
 * would still send or do, nobody gets. One exception: a note that Tropy could
 * not delete, on a region that is gone. Nobody sees it, and it goes when the
 * project is opened again.
 */
function nothingLeft({ room: { sync } }, message) {
  if (sync.trouble || sync.hold || sync.failed.size) return // tried again, now or later
  let everything = Object.assign(Object.create(sync), { known: new Known(sync.known), changed: new Changed(sync.me) })
  let { ops } = everything.plan(sync.files)
  let sent = new Mine(sync.me).from(sync.known), now = new Mine(sync.me).from(everything.known)
  assert.deepEqual([ops.filter(op => !(op.do === 'delete' && sync.known.get(op.key).gone)), now], [[], sent], message)
}

test('random groups that look every 5 s, and skip what they can, end in step, whatever people edit', async t => {
  // SEEDS=300 FROM=301 runs seeds 301 to 600
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 25
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let skipped = 0
  for (let seed = from; seed < from + seeds; seed++) {
    let x = seed * 2654435761 >>> 0
    let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
    let g = group(t)
    let busy = true, n = 0
    let people = []
    for (let name of ['ada', 'ben', 'cyn']) {
      let m = await g.join(name, { photos: ['c1', 'c2'], syncPhotoAdjustments: true, syncLists: true })
      m.name = name
      m.tropy.fails = () => busy && rand(8) === 0 ? 'SQLITE_BUSY' : null
      people.push(m)
    }
    let edit = async (m, what) => {
      let s = m.tropy.state(), i = 1 + rand(2), photo = i * 100 + 1
      let made = m.made = m.made || { notes: new Set(), selections: new Set(), transcriptions: new Set() }
      let mine = (kind, ids) => ids.filter(id => made[kind].has(id))
      let notes = mine('notes', m.tropy.notes().map(q => q.id)), note = notes[rand(notes.length || 1)]
      let selections = mine('selections', s.photos[photo].selections), selection = selections[rand(selections.length || 1)]
      let transcriptions = mine('transcriptions', s.photos[photo].transcriptions), transcription = transcriptions[rand(transcriptions.length || 1)]
      let create = async (kind, type, payload) => {
        let before = new Set(Object.keys(s[kind]))
        await m.cmd(type, payload)
        for (let id of Object.keys(m.tropy.state()[kind])) if (!before.has(id)) made[kind].add(Number(id))
      }
      let lists = Object.values(s.lists).filter(l => l.name), list = lists[rand(lists.length || 1)]
      let tags = Object.values(s.tags), tag = tags[rand(tags.length || 1)]
      let field = id => m.cmd('metadata.save', { ids: [id], data: { [TITLE]: { text: `t${++n} by ${m.name}`, type } } })
      let edits = {
        async note() { await create('notes', 'note.create', { text: `<p>n${++n}</p>`, photo, ...(selection && rand(2) ? { selection } : {}) }) },
        async type() { if (note) await m.type(`n${++n}`, note) },
        async saveNote() { if (note) await m.cmd('note.save', { id: note }) },
        async deleteNote() { if (note) await m.cmd('note.delete', [note]) },
        async title() { await field(i) },
        async photoTitle() { await field(photo) },
        async selectionTitle() { if (selection) await field(selection) },
        async select() { await create('selections', 'selection.create', { photo, x: ++n, y: 1, width: 2, height: 3, angle: 0 }) },
        async move() { if (selection) await m.cmd('selection.save', { id: selection, data: { x: ++n } }) },
        async deselect() { if (selection) await m.cmd('selection.delete', { photo, selections: [selection] }) },
        async transcribe() { await create('transcriptions', 'transcriptions/create', { photo, text: `x${++n}` }) },
        async untranscribe() { if (transcription) await m.cmd('transcriptions/remove', [transcription]) },
        async newTag() { await m.cmd('tag.create', { name: `g${++n}`, items: [i] }) },
        async tag() { if (tag) await m.cmd('item.tag.create', { id: [i], tags: [tag.id] }) },
        async untag() { if (tag) await m.cmd('item.tag.delete', { id: [i], tags: [tag.id] }) },
        async renameTag() { if (tag) m.tropy.replace({ ...s, tags: { ...s.tags, [tag.id]: { ...tag, name: `g${++n}` } } }) },
        async newList() { await m.cmd('list.create', { name: `l${++n}`, parent: 0 }) },
        async list() { if (list) await m.cmd('list.item.add', { id: list.id, items: [i] }) },
        async unlist() { if (list) await m.cmd('list.item.remove', { id: list.id, items: [i] }) },
        async renameList() { if (list) m.tropy.replace({ ...s, lists: { ...s.lists, [list.id]: { ...list, name: `l${++n}` } } }) },
        async look() { m.tropy.replace({ ...s, nav: { ...s.nav, items: [i] }, qr: { items: Object.freeze([i]) } }) }
      }
      let names = Object.keys(edits)
      let name = what || names[rand(names.length)]
      await edits[name]()
      return name
    }
    let last = ''
    let look = async m => {
      t.mock.timers.tick(5000)
      let before = m.tropy.state()
      await m.room.background({ polled: true })
      if (!m.rounds()) skipped++
      else if (m.tropy.state() === before) nothingLeft(m, `seed ${seed}: ${m.name}, last edit ${last}`)
    }
    for (let step = 0; step < 60; step++) {
      let m = people[rand(3)]
      if (rand(2)) await look(m)
      else last = await edit(m)
    }
    busy = false
    let quiet = async (times = 6) => { for (let k = 0; k < times; k++) for (let m of people) { t.mock.timers.tick(5 * 60 * 1000); await look(m) } }
    await quiet()
    for (let tries = 0; tries < 20; tries++) {
      let m = people.find(m => m.room.conflicts().length)
      if (!m) break
      let [c] = m.room.conflicts()
      await m.room.resolveConflict(c.key, rand(2) ? 'mine' : 'theirs')
      await quiet()
    }
    let view = ({ tropy }) => {
      let s = tropy.state()
      let titleOf = id => (s.metadata[id] || {})[TITLE]?.text || ''
      let texts = ids => ids.map(id => s.notes[id].text.replace(/— \w+$/, '')).sort()
      let said = p => ({ title: titleOf(p.id), notes: texts(p.notes), transcriptions: p.transcriptions.map(id => s.transcriptions[id].text).sort() })
      return Object.values(s.items).map(i => ({
        title: titleOf(i.id),
        tags: i.tags.map(id => s.tags[id].name).sort(),
        lists: i.lists.map(id => s.lists[id].name).sort(),
        ...said(s.photos[i.photos[0]]),
        selections: s.photos[i.photos[0]].selections.map(id => ({ x: s.selections[id].x, ...said(s.selections[id]) })).sort((a, b) => a.x - b.x)
      }))
    }
    let inStep = () => { for (let m of people) assert.deepEqual(view(m), view(people[0]), `seed ${seed}: ${m.name} differs from ada, last edit ${last}`) }
    inStep()
    // Now every look is skipped. One edit alone must reach the others
    for (let m of [...people, ...people]) { last = `${await edit(m)} by ${m.name}`; await quiet(2); inStep() }
    for (let m of people) await m.room.stop()
    fs.rmSync(g.dir, { recursive: true })
  }
  assert.ok(skipped > seeds * 10, `${skipped} looks skipped`)
})

test('on a disk that answers at once, nothing is asked of it that was not before: a look, then my record, my file whole, its new name', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ben.note('<p>From ben</p>'); await g.settle(ada, ben)
  let asked = []
  let note = (name, file) => {
    let where = String(file)
    if (where.startsWith(g.shared)) asked.push(`${name} ${path.basename(where).replace(/~.*?(\.troparcel|$)/, '')}`)
    else if (where.includes('rooms') && /^(write|append)/.test(name) && asked.at(-1) !== 'record') asked.push('record')
  }
  for (let from of [fs, fs.promises]) for (let name of ['readdir', 'stat', 'readFile', 'writeFile', 'appendFile', 'rename', 'utimes', 'copyFile', 'mkdir', 'access']) {
    let key = from === fs ? `${name}Sync` : name
    if (!from[key]) continue
    let real = from[key]
    t.mock.method(from, key, (file, ...rest) => { note(key, file); return real.call(from, file, ...rest) })
  }
  let write = ['record', 'writeFile ada.tmp', 'stat ada', 'stat ada.tmp', 'stat ada.tmp', 'rename ada.tmp']
  let look = ['readdir letters', 'stat ada', 'stat ben']
  let does = async (what, work, expected) => { asked.length = 0; await work(); assert.deepEqual(asked, expected, what) }

  // Two files of one size would need one question more (Folder.setApart): text that gzip cannot shorten keeps them apart
  let long = bytes => crypto.randomBytes(bytes).toString('hex')
  await does('nothing new', () => ada.sync(), look)
  await ada.title(long(100))
  await does('my edit', () => ada.sync(), [...look, ...write])
  await ada.title(long(200))
  await does('“share now”', () => ada.room.share(), [...look, ...write])
  await ben.title('His'); await ben.sync()
  await does('a colleague’s edit', () => ada.sync(), [...look, 'readFile ben', 'record'])
})

test('no round stops Tropy for the folder: not the first, not one that was asked for, not at closing, not for a cut file', async t => {
  let g = group(t)
  let ben = await g.join('ben')
  await ben.note('<p>From ben</p>'); await ben.sync()
  let stops = []
  for (let name of ['existsSync', 'readdirSync', 'statSync', 'readFileSync', 'writeFileSync', 'renameSync', 'utimesSync']) {
    let real = fs[name]
    t.mock.method(fs, name, (file, ...args) => {
      if (String(file).startsWith(g.shared)) stops.push(name)
      return real(file, ...args)
    })
  }
  let ada = await g.join('ada')
  await ada.note('<p>From ada</p>'); await ada.sync()
  await ben.type('More from ben'); await g.settle(ben, ada)
  assert.deepEqual([ada.notes(), ben.notes()], [['From ada', 'More from ben— ben'], ['From ada— ada', 'More from ben']])

  await fs.promises.writeFile(path.join(g.shared, 'cut.troparcel'), 'half')
  await ada.sync(); await ada.title('Shared at once')
  await ada.room.share(); await ben.room.receive()
  assert.equal(ben.titled(), 'Shared at once')
  let large = () => ada.note(`<p>${require('node:crypto').randomBytes(100000).toString('base64')}</p>`)
  await large(); await ada.sync(); await large(); await ada.sync()
  assert.ok(ada.room.sync.folder.waiting, 'the second waits for its turn')
  await ada.room.stop(); await ben.sync()
  assert.equal(ben.notes().length, 4)
  assert.deepEqual(stops, [])
})

test('a drive that does not answer: one look at a time, and what is typed meanwhile is shared after', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  let drive = stuck(t, g.shared)
  let first = ada.room.background({ polled: true })
  await drive.reached
  await ada.note('<p>Typed meanwhile</p>')
  let second = ada.sync()
  ada.room.background({ polled: true })
  await tick()
  assert.equal(drive.asked(), 1)
  assert.equal(ada.rounds(), 0)
  drive.answer()
  await first; await second
  assert.equal(ada.rounds(), 1)
  let ben = await g.join('ben')
  assert.deepEqual(ben.notes(), ['Typed meanwhile— ada'])
})

test('a drive that does not answer: Tropy can still close, and nothing runs afterwards', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  // Large files wait for their turn, so there is something to send at the end
  let large = () => ada.note(`<p>${require('node:crypto').randomBytes(100000).toString('base64')}</p>`)
  await large(); await ada.sync()
  await large(); await ada.sync()
  let before = fs.readFileSync(ada.file())
  ada.rounds()
  let drive = stuck(t, g.shared)
  let look = ada.sync()
  await drive.reached
  await ada.note('<p>Typed just before closing</p>')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let stopped = ada.room.stop()
  t.mock.timers.tick(2000)
  await stopped
  drive.answer()
  await look
  assert.equal(ada.rounds(), 0)
  assert.deepEqual(fs.readFileSync(ada.file()), before)
})

test('a project that closes while the drive is slow deletes nothing', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ada.note('<p>Keep me</p>'); await g.settle(ada, ben)
  let drive = stuck(t, g.shared)
  await ben.note('<p>News</p>')
  let look = ada.sync()
  await drive.reached
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, project: { ...s.project, isClosing: true }, photos: { 101: { ...s.photos[101], notes: [] } }, notes: {} })
  drive.answer()
  await look
  await ben.sync()
  assert.deepEqual(ben.notes(), ['Keep me— ada', 'News'])
})

test('a file that is replaced while a round reads it is read again', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  let before = fs.readFileSync(ada.file())
  await ada.note('<p>From ada</p>'); await ada.sync()
  let file = ada.file(), after = fs.readFileSync(file)
  fs.writeFileSync(file, before)
  let { readFile } = fs.promises
  let mock = t.mock.method(fs.promises, 'readFile', async (from, ...rest) => {
    let bytes = await readFile(from, ...rest)
    if (from === file) fs.writeFileSync(file, after)
    return bytes
  })
  await ben.sync()
  mock.mock.restore()
  assert.deepEqual(ben.notes(), [])
  await ben.sync()
  assert.deepEqual(ben.notes(), ['From ada— ada'])
})

test('what my other computer puts there just after I wrote is taken in', async t => {
  let start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  let g = group(t)
  let ada = await g.join('ada')
  await ada.note('<p>Desk</p>'); await ada.sync()
  fs.cpSync(path.join(g.dir, 'home-ada', 'keys'), path.join(g.dir, 'home-laptop', 'keys'), { recursive: true })
  let laptop = await g.join('ada', { home: 'laptop' })
  await ada.sync(); await laptop.sync()
  let file = ada.file(), mine = fs.readFileSync(file)
  t.mock.timers.tick(10000)
  await laptop.title('Set on the laptop'); await laptop.sync()
  let theirs = fs.readFileSync(file)
  fs.writeFileSync(file, mine)
  t.mock.timers.setTime(start + 1000)
  let { rename } = fs.promises
  let mock = t.mock.method(fs.promises, 'rename', async (from, to) => { await rename(from, to); if (to === file) fs.writeFileSync(file, theirs) })
  await ada.note('<p>Desk again</p>'); await ada.sync()
  mock.mock.restore()
  await ada.sync()
  assert.equal(ada.titled(), 'Set on the laptop')
})

test('another project opened in the window while the drive is slow: nothing of the first is deleted', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ada.note('<p>Keep me</p>'); await g.settle(ada, ben)
  let drive = stuck(t, g.shared)
  let look = ada.sync()
  await drive.reached
  let other = fakeTropy()
  seedItem(other, { id: 1, photos: ['c1'] })
  ada.tropy.replace({ ...other.state(), project: { ...other.state().project, id: 'second-project' } })
  drive.answer()
  await look; await ada.sync()
  await ben.sync()
  assert.deepEqual(ben.notes(), ['Keep me— ada'])
})

test('a folder that goes away during a look is a problem on the page, until it is back', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  let drive = stuck(t, g.shared)
  let look = ada.sync()
  await drive.reached
  fs.renameSync(g.shared, `${g.shared}-away`)
  drive.answer()
  await look
  let { state, problems } = ada.room.dashboardStatus()
  assert.equal(state, 'offline')
  assert.match(problems[0].text, /not on this computer/)
  fs.renameSync(`${g.shared}-away`, g.shared)
  await ada.sync()
  assert.equal(ada.room.getStatus().state, 'connected')
})

/** The next write of a member's file: `reached` when it starts, and it ends once `answer(error)` is called. */
function slowWrite(t) {
  let answer, reach
  let reached = new Promise(resolve => { reach = resolve })
  let wait = new Promise((resolve, reject) => { answer = err => err ? reject(err) : resolve() })
  let { writeFile } = fs.promises, caught = false
  t.mock.method(fs.promises, 'writeFile', async (file, ...args) => {
    if (caught || !String(file).includes('.troparcel.tmp')) return writeFile(file, ...args)
    caught = true; reach()
    await wait
    return writeFile(file, ...args)
  })
  return { answer, reached }
}

test('“share now” on a drive that says nothing for half a minute is a problem on the page, until it answers', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  let drive = stuck(t, g.shared)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let share = ada.room.share()
  await drive.reached
  t.mock.timers.tick(30 * 1000)
  assert.equal(ada.room.getStatus().state, 'offline')
  assert.match(ada.room.dashboardStatus().problems[0].text, /does not answer/)
  drive.answer()
  await share
  assert.equal(ada.room.getStatus().state, 'connected')
})

test('a project that closes while “share now” waits for a slow drive deletes nothing', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ada.note('<p>Keep me</p>'); await g.settle(ada, ben)
  let drive = stuck(t, g.shared)
  let share = ada.room.share().catch(err => err.message)
  await drive.reached
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, project: { ...s.project, isClosing: true }, photos: { 101: { ...s.photos[101], notes: [] } }, notes: {} })
  drive.answer()
  assert.match(await share, /closing/)
  await ben.sync()
  assert.deepEqual(ben.notes(), ['Keep me— ada'])
})

test('a write that the drive has not taken for half a minute is a problem on the page, until it does', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  let drive = slowWrite(t)
  await ada.note('<p>One</p>')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let round = ada.sync()
  await drive.reached
  t.mock.timers.tick(30 * 1000)
  assert.equal(ada.room.getStatus().state, 'offline')
  assert.match(ada.room.dashboardStatus().problems[0].text, /does not answer/)
  drive.answer()
  await round
  assert.equal(ada.room.getStatus().state, 'connected')
})

test('closing waits for a write that is only slow', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  let drive = slowWrite(t)
  await ada.note('<p>Last words</p>')
  let round = ada.sync()
  await drive.reached
  let stopping = ada.room.stop()
  setTimeout(drive.answer, 100)
  await stopping; await round
  assert.deepEqual((await g.join('ben')).notes(), ['Last words— ada'])
})

test('a drive that dies during a write is a problem on the page; back again, it gets what was typed before and since', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  let drive = slowWrite(t)
  await ada.note('<p>One</p>')
  let round = ada.sync()
  await drive.reached
  await ada.title('Typed meanwhile')
  drive.answer(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }))
  await round
  assert.equal(ada.room.getStatus().state, 'offline')
  assert.match(ada.room.dashboardStatus().problems[0].text, /EIO/)
  await g.settle(ada, ben)
  assert.equal(ada.room.getStatus().state, 'connected')
  assert.deepEqual([ben.notes(), ben.titled()], [['One— ada'], 'Typed meanwhile'])
  assert.ok(!ada.room.sync.elsewhere, 'her own file is not another computer’s')
})

test('a file that changes between the look and the round is read by the next one', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await ben.note('<p>One</p>'); await g.settle(ada, ben)
  await ben.type('Two'); await ben.sync()
  let { folder } = ada.room.sync, { changed } = folder
  folder.changed = async () => {
    folder.changed = changed
    let news = await changed.call(folder)
    await ben.type('Three'); await ben.sync()
    return news
  }
  await ada.sync()
  assert.deepEqual(ada.notes(), ['Two— ben'])
  await ada.sync()
  assert.deepEqual(ada.notes(), ['Three— ben'])
})

test('“share now” during a slow look: nobody’s work is lost, and my file is not taken for an older one', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  await ben.note('<p>From ben</p>'); await ben.sync()
  let drive = stuck(t, g.shared)
  let look = ada.sync()
  await drive.reached
  await ada.note('<p>From ada</p>')
  let share = ada.room.share()
  await tick()
  drive.answer()
  await share; await look
  let sent = fs.readFileSync(ada.file())
  await ada.sync(); await ada.sync()
  assert.deepEqual(fs.readFileSync(ada.file()), sent)
  await ben.sync()
  assert.deepEqual([ada.notes(), ben.notes()], [['From ada', 'From ben— ben'], ['From ada— ada', 'From ben']])
})

test('a member’s file that another program holds just as it is read is read once it is free, though it looks the same', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  await ada.note('<p>From ada</p>'); await ada.sync()
  let file = ada.file(), held = true, { readFileSync } = fs, { readFile } = fs.promises
  let check = from => { if (held && from === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) }
  t.mock.method(fs, 'readFileSync', (from, ...rest) => { check(from); return readFileSync(from, ...rest) })
  t.mock.method(fs.promises, 'readFile', async (from, ...rest) => { check(from); return readFile(from, ...rest) })
  await ben.sync()
  ben.rounds()
  for (let i = 0; i < 24; i++) { t.mock.timers.tick(5000); await ben.sync() }
  assert.equal(ben.rounds(), 0, 'no rounds while it is held')
  held = false
  t.mock.timers.tick(5000)
  await ben.sync()
  assert.deepEqual(ben.notes(), ['From ada— ada'])
})

test('a member’s file that is listed, gone, and there again is read', async t => {
  let g = group(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  await ada.note('<p>From ada</p>'); await ada.sync()
  let file = ada.file(), { readFile } = fs.promises, away = true
  t.mock.method(fs.promises, 'readFile', async (from, ...rest) => {
    if (away && from === file) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return readFile(from, ...rest)
  })
  await ben.sync()
  assert.deepEqual(ben.notes(), [])
  away = false
  await ben.sync()
  assert.deepEqual(ben.notes(), ['From ada— ada'])
})

/** A drive with FAT's clock, that numbers no files. */
function coarseDrive(t) {
  let coarse = s => s && Object.assign(s, { mtimeMs: Math.floor(s.mtimeMs / 2000) * 2000, ino: 0 })
  let { statSync } = fs, { stat } = fs.promises
  t.mock.method(fs, 'statSync', (...args) => coarse(statSync(...args)))
  t.mock.method(fs.promises, 'stat', async (...args) => coarse(await stat(...args)))
}

test('changes within one tick of a drive’s clock all arrive, also when the file has a size it had before', async t => {
  let g = group(t)
  coarseDrive(t)
  let ada = await g.join('ada'), ben = await g.join('ben')
  await g.settle(ada, ben)
  let n = 1000, sizeNow = () => fs.statSync(ada.file()).size
  let save = async () => { await ada.title(`Letter ${++n}`); await ada.sync() }
  for (let i = 0; i < 40; i++) { // ben looks after each
    await save(); await ben.sync()
    assert.equal(ben.titled(), `Letter ${n}`)
  }
  let again = 0
  for (let known = sizeNow(), i = 0; i < 200; i++) { // ben looks only when the file has the size again that he knows
    await save()
    if (sizeNow() !== known && i % 40 < 39) continue
    if (sizeNow() === known) again++
    known = sizeNow()
    await ben.sync()
    assert.equal(ben.titled(), `Letter ${n}`)
  }
  assert.ok(again > 5, `${again} times`)
})

test('files saved quickly keep their true time, and one that needs another time is less than 4 s ahead', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  let ahead = () => fs.statSync(ada.file()).mtimeMs - Date.now()
  let sizes = new Set(), text = ''
  for (let i = 0; i < 12; i++) {
    await ada.title(text += require('node:crypto').randomBytes(60).toString('base64')); await ada.sync()
    sizes.add(fs.statSync(ada.file()).size)
    assert.ok(ahead() < 10, `${ahead()} ms ahead`)
  }
  assert.equal(sizes.size, 12)
  let most = 0
  for (let i = 0; i < 100; i++) {
    await ada.title(`Letter ${1000 + i}`); await ada.sync()
    most = Math.max(most, ahead())
  }
  assert.ok(most > 1000 && most < 4010, /* the clock here has whole ms */ `${most} ms ahead`)
})

test('a drive that has not answered for half a minute is a problem on the page, until it answers', async t => {
  let g = group(t)
  let ada = await g.join('ada')
  await ada.sync()
  let drive = stuck(t, g.shared)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let look = ada.sync()
  await drive.reached
  t.mock.timers.tick(29 * 1000)
  assert.equal(ada.room.getStatus().state, 'connected')
  t.mock.timers.tick(1000)
  let { state, problems } = ada.room.dashboardStatus()
  assert.equal(state, 'offline')
  assert.match(problems[0].text, /does not answer/)
  drive.answer()
  await look
  assert.equal(ada.room.getStatus().state, 'connected')
})

/**
 * Ada works while time passes and her drive is slow. `g.pass(ms)`: only the
 * clock moves. `g.hold()`: from now on the drive does not answer a look, until
 * `g.answer(error)`. `g.isShared()`: is all that Tropy shows in her file?
 */
async function slowDrive(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  let g = group(t)
  let { readdir } = fs.promises
  let held = null, lost = null, asked = 0
  t.mock.method(fs.promises, 'readdir', async (dir, ...rest) => {
    if (dir !== g.shared) return readdir(dir, ...rest)
    asked++
    let error = held && await held.answer
    if (error) throw error
    return readdir(dir, ...rest)
  })
  g.hold = () => { if (!held) { held = {}; held.answer = new Promise(resolve => { held.end = resolve }) } }
  g.lose = () => { lost = held; held = null } // what was asked gets no answer; what is asked from now on does
  g.answer = async error => { for (let h of [held, lost]) if (h) h.end(error); held = lost = null; await g.pass(0) }
  g.asked = () => { let n = asked; asked = 0; return n }
  g.pass = async ms => {
    for (let end = false; !end; ms -= 500) {
      end = ms <= 500
      t.mock.timers.tick(Math.min(ms, 500))
      for (let i = 0; i < 3; i++) { await tick(); await (held ? Promise.race([g.ada.room.queue, tick()]) : g.ada.room.queue); if (!held) await g.ada.room.looking }
    }
  }
  g.ada = await g.join('ada', { autoSync: true })
  await g.ada.note('<p>word 0</p>'); await g.ada.title('Title 0'); await g.pass(20000)
  g.isShared = () => {
    let texts = Object.values(unpack(fs.readFileSync(g.ada.file()), null).data.entries).map(e => e.v.html || e.v.text)
    return [g.ada.titled(), g.ada.notes()[0]].every(text => texts.some(shared => shared.replace(/<[^<>]*>/g, '') === text.replace(/<[^<>]*>/g, '')))
  }
  assert.ok(g.isShared())
  g.asked()
  return g
}

for (let [ends, error] of [['well', null], ['with an error, and the folder is there again unchanged', new Error('EIO')]]) {
  for (let look of ['the poll', 'an edit']) for (let kind of ['title', 'type']) {
    test(`${kind === 'title' ? 'a field' : 'a note'} edited around a slow look that ${look} began, and that ends ${ends}, is shared with nobody touching anything`, async t => {
      for (let when of ['just before', 'during', 'during, while the poll looks again', 'as it ends', 'in the round right after', 'just after that round has read Tropy']) {
        let g = await slowDrive(t)
        let edit = () => g.ada[kind](`${kind} ${when}`)
        g.hold()
        if (when === 'just before') await edit()
        if (look === 'an edit') { await g.ada.title('Something else'); await g.pass(2000) } else await g.pass(5000)
        assert.equal(g.asked(), 1, 'one look')
        if (when.startsWith('during')) await edit()
        if (when.endsWith('looks again')) await g.pass(25000)
        if (when === 'as it ends') { await edit(); await g.pass(500) }
        let { sync } = g.ada.room, { round } = sync, { write } = sync.folder, done = false
        let once = async () => { if (!done) { done = true; await edit() } }
        if (when === 'in the round right after') { await g.ada.title('A round to run'); sync.round = async (...args) => { await once(); return round.apply(sync, args) } }
        if (when.startsWith('just after')) { await g.ada.title('A round to run'); sync.folder.write = async (...args) => { await once(); return write.apply(sync.folder, args) } }
        await g.answer(error)
        await g.pass(15000)
        assert.ok(g.isShared(), when)
        if (when.includes('round')) assert.ok(done, when)
        await g.ada.room.stop()
        t.mock.restoreAll(); t.mock.timers.reset()
      }
    })
  }
}

test('an edit during a look that never ends is shared at the next start, or by “share now”', async t => {
  for (let how of ['closed and opened', 'share now']) {
    let g = await slowDrive(t)
    g.hold()
    await g.pass(5000)
    await g.ada.title('Typed meanwhile')
    await g.pass(120000)
    assert.ok(!g.isShared())
    assert.match(g.ada.room.dashboardStatus().problems[0].text, /does not answer/)
    g.lose()
    if (how === 'share now') await g.ada.room.share()
    else {
      await g.ada.room.stop()
      assert.ok(!g.isShared())
      g.ada = await g.join('ada', { tropy: g.ada.tropy })
    }
    assert.ok(g.isShared(), how)
    await g.ada.room.stop()
    await g.answer()
    t.mock.restoreAll(); t.mock.timers.reset()
  }
})

test('while the whole drive is silent, “share now” and opening again stop nothing and say so; when it answers, the edit is shared with nobody touching anything', async t => {
  for (let how of ['closed and opened', 'share now']) {
    let g = await slowDrive(t)
    let blocking = []
    for (let name of ['existsSync', 'readdirSync', 'statSync', 'readFileSync', 'writeFileSync', 'renameSync', 'utimesSync']) {
      let real = fs[name]
      t.mock.method(fs, name, (file, ...args) => {
        if (String(file).startsWith(g.shared)) blocking.push(name)
        return real(file, ...args)
      })
    }
    g.hold()
    await g.pass(5000)
    await g.ada.title('Typed meanwhile')
    await g.pass(5000)
    let asked, starting
    if (how === 'share now') asked = g.ada.room.share()
    else {
      let { tropy } = g.ada
      let stopped = false
      let stopping = g.ada.room.stop().then(() => { stopped = true })
      for (let i = 0; i < 20 && !stopped; i++) { await tick(); t.mock.timers.tick(500) }
      assert.ok(stopped, 'Tropy can close')
      await stopping
      starting = g.join('ada', { tropy, autoSync: true, opening: room => { g.ada = { room } } })
    }
    await g.pass(40000)
    let { state, problems } = g.ada.room.dashboardStatus()
    assert.equal(state, 'offline', how)
    assert.match(problems[0].text, /does not answer/)
    assert.deepEqual(blocking, [], how)

    await g.answer()
    await asked
    if (starting) g.ada = await starting
    await g.pass(15000)
    assert.deepEqual(blocking, [], how)
    assert.ok(g.isShared(), how)
    assert.equal(g.ada.room.getStatus().state, 'connected')
    await g.ada.room.stop()
    t.mock.restoreAll(); t.mock.timers.reset()
  }
})

test('however edits, slow looks and errors fall together, everything is shared 15 s after the drive answers', async t => {
  // SEEDS=400 FROM=1001 tries others
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 40
  for (let seed = from; seed < from + seeds; seed++) {
    let x = seed * 2654435761 >>> 0
    let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
    let g = await slowDrive(t), n = 0, did = []
    let { sync } = g.ada.room, { write } = sync.folder
    sync.folder.write = async (...args) => { if (!rand(4)) { did.push('edit in a round'); await g.ada.title(`Title ${++n}`) } return write.apply(sync.folder, args) }
    for (let step = 0; step < 25; step++) {
      let what = ['title', 'type', 'hold', 'answer', 'error', 'wait', 'wait', 'long wait'][rand(8)]
      did.push(what)
      if (what === 'title' || what === 'type') await g.ada[what](`${what} ${++n}`)
      if (what === 'hold') g.hold()
      if (what === 'answer') await g.answer()
      if (what === 'error') await g.answer(new Error('EIO'))
      if (what.endsWith('wait')) await g.pass(what === 'wait' ? 500 * rand(6) : 40000)
    }
    sync.folder.write = write
    await g.answer()
    await g.pass(15000)
    assert.ok(g.isShared(), `seed ${seed}: ${did.join(', ')}`)
    await g.ada.room.stop()
    fs.rmSync(g.dir, { recursive: true, force: true })
    t.mock.restoreAll(); t.mock.timers.reset()
  }
})

/** ada draws a region, and puts a note, a transcription and this title on it before the next look. */
async function drawn(t, title) {
  let g = group(t), settings = { syncPhotoAdjustments: true }
  let ada = await g.join('ada', settings), ben = await g.join('ben', settings)
  let region = m => m.tropy.state().selections[m.tropy.state().photos[101].selections[0]]
  let look = async (m, times) => { m.rounds(); for (let i = 0; i < times; i++) await m.room.background({ polled: true }); return m.rounds() }
  let titleRegion = (m, text) => m.cmd('metadata.save', { ids: [region(m).id], data: { [TITLE]: { text, type } } })
  let says = m => {
    let { metadata, notes, transcriptions } = m.tropy.state(), { id, notes: n, transcriptions: x } = region(m)
    return [metadata[id]?.[TITLE]?.text, n.map(i => notes[i].text), x.map(i => transcriptions[i].text)]
  }
  await g.settle(ada, ben)
  await ada.cmd('selection.create', { photo: 101, x: 1, y: 2, width: 3, height: 4, angle: 0 })
  if (title) await titleRegion(ada, title)
  await ada.cmd('note.create', { text: '<p>Red wax</p>', photo: 101, selection: region(ada).id })
  await ada.cmd('transcriptions/create', { selection: region(ada).id, text: 'SIGILLUM' })
  return { ada, ben, look, says, titleRegion }
}

test('what is put on a region just drawn goes out with it, in one round', async t => {
  let { ada, ben, look, says } = await drawn(t, 'The seal')
  assert.equal(await look(ada, 5), 1)
  assert.equal(await look(ben, 5), 3, 'the region with what sits on it, its title, and a look at that')
  assert.deepEqual(says(ben), ['The seal', ['Red wax— ada'], ['SIGILLUM']])
  assert.deepEqual([await look(ada, 5), await look(ben, 5)], [0, 0])
})

test('a title written on a colleague’s region that just arrived goes out in the next round', async t => {
  let { ada, ben, look, says, titleRegion } = await drawn(t)
  await look(ada, 1); await look(ben, 1)
  await titleRegion(ben, 'The seal of Bern')
  assert.equal(await look(ben, 5), 1)
  assert.equal(await look(ada, 5), 2, 'the title, and a look at it')
  assert.deepEqual([says(ada)[0], says(ben)[0]], ['The seal of Bern', 'The seal of Bern'])
  assert.deepEqual([await look(ada, 5), await look(ben, 5)], [0, 0])
})

for (let kind of ['tag', 'list']) {
  test(`a ${kind} taken off while a colleague puts it on again is on for everyone, whoever looks first, and then all is quiet`, async t => {
    let on = m => m.tropy.state().items[1][`${kind}s`].length === 1
    let put = async (m, isOn) => {
      let made = Object.values(m.tropy.state()[`${kind}s`]).find(x => x.name === 'Seals')
      if (kind === 'tag') await m.cmd(!made ? 'tag.create' : isOn ? 'item.tag.create' : 'item.tag.delete', made ? { id: [1], tags: [made.id] } : { name: 'Seals', items: [1] })
      else {
        if (!made) await m.cmd('list.create', { name: 'Seals', parent: 0 })
        made = Object.values(m.tropy.state().lists).find(x => x.name === 'Seals')
        await m.cmd(isOn ? 'list.item.add' : 'list.item.remove', { id: made.id, items: [1] })
      }
      assert.equal(on(m), isOn)
    }
    let look = m => m.room.background({ polled: true })
    // What ada does look by look, then what ben and cyn do before they hear of it
    for (let [start, adas, bens, cyns] of [
      [true, [false, true], false, null],
      [true, [false, true], false, false],
      [true, [false, true, false, true], false, false],
      [false, [true, false], true, null],
      [false, [true, false], true, true]
    ]) {
      for (let order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
        let g = group(t), people = []
        for (let name of ['ada', 'ben', 'cyn']) people.push(await g.join(name, { syncLists: true }))
        let [ada, ben, cyn] = people
        await put(ada, true); await g.settle(...people)
        if (!start) { await put(ada, false); await g.settle(...people) }
        for (let isOn of adas) { await put(ada, isOn); await look(ada) }
        await put(ben, bens)
        if (cyns !== null) await put(cyn, cyns)
        for (let i = 0; i < 6; i++) for (let k of order) await look(people[k])
        let said = `${JSON.stringify([start, adas, bens, cyns])}, order ${order}`
        assert.deepEqual(people.map(on), [true, true, true], said)
        for (let m of people) m.rounds()
        for (let k of order) await look(people[k])
        assert.deepEqual(people.map(m => m.rounds()), [0, 0, 0], said)
        await put(ben, false) // now that he has seen it
        for (let i = 0; i < 3; i++) for (let k of order) await look(people[k])
        assert.deepEqual(people.map(on), [false, false, false], said)
      }
    }
  })
}

// A round plans only what changed (changed.js). If that ever overlooks a change…
const overlooked = [
  ['“share now”', m => m.room.share()],
  ['“receive now”', async m => { await m.room.receive(); await m.sync() }],
  ['a round that fails', async m => {
    let { folder } = m.room.sync, { write } = folder
    folder.write = async () => { throw new Error('ENOSPC') }
    await m.title('The disk is full'); await m.sync()
    folder.write = write
    await m.sync()
  }],
  ['a new start', async m => { await m.room.stop(); await m.again() }],
  ['a look, when nothing happens in Tropy', async m => {
    let look = async () => {
      m.clock.tick(5000)
      await m.room.background({ polled: true })
      await m.room.queue // the check
      await m.room.looking
      return m.rounds()
    }
    m.rounds()
    m.click()
    assert.equal(await look(), 0, 'someone is busy')
    assert.equal(await look(), 1)
    assert.equal(await look(), 0)
  }]
]
for (let [what, act] of overlooked) {
  test(`a change that a round overlooked is found by ${what}`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    let g = group(t)
    let ada = await g.join('ada', { photos: ['c1', 'c2'] }), ben = await g.join('ben', { photos: ['c1', 'c2'] })
    await g.settle(ada, ben)
    ada.clock = t.mock.timers
    ada.again = () => g.join('ada', { tropy: ada.tropy })
    let warnings = []
    ada.room.sync.logger = { ...ada.room.sync.logger, warn: text => warnings.push(text) }
    await ada.cmd('metadata.save', { ids: [2], data: { [TITLE]: { text: 'Overlooked', type } } })
    let { sync } = ada.room, { changed, tropy } = sync
    changed.all = tropy.adapter.getAllItemsFull() // as if a round had planned it
    changed.items = new Map(changed.all.map(i => [i['@id'], i]))
    await ada.sync(); await ben.sync()
    assert.equal(ben.tropy.state().metadata[2]?.[TITLE]?.text, undefined, 'it is overlooked')
    await act(ada)
    await ben.sync()
    assert.equal(ben.tropy.state().metadata[2]?.[TITLE]?.text, 'Overlooked')
    if (/fails|start/.test(what)) return
    assert.match(warnings.join('\n'), /^Troparcel: found what earlier rounds overlooked \(1\): field i:c2/)
    await ada.title('And from now on'); await ada.sync()
    assert.deepEqual([sync.distrust, sync.parts, warnings.length], [true, 0, 1], 'everything is planned')
  })
}

test('a check of earlier rounds gives way to a look at the folder, and waits for one that the drive does not answer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let g = group(t)
  let photos = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']
  let ada = await g.join('ada', { photos }), ben = await g.join('ben', { photos })
  await g.settle(ada, ben)
  await ada.title('Letter'); await ada.sync()
  let { room } = ada, { sync } = room, checks = 0
  assert.ok(sync.parts, 'something to check')
  sync.check = async goOn => { checks++; while (goOn()) await tick(); return false } // of a very large project
  let look = () => { t.mock.timers.tick(5000); return room.background({ polled: true }) }
  ada.click()
  await look() // someone is busy

  let { folder } = sync, { changed } = folder, answer
  folder.changed = async () => { await new Promise(resolve => { answer = resolve }); return changed.call(folder) }
  let late = look()
  await tick(); await tick()
  assert.equal(checks, 0)
  folder.changed = changed
  answer(); await late; await tick()
  assert.deepEqual([checks, room.checking], [1, true])

  await ben.note('<p>From ben</p>'); await ben.sync()
  await room.background({ polled: true })
  assert.deepEqual(ada.notes(), ['From ben— ben'])
})

/** So many characters that make a file about as large. */
const long = chars => [...crypto.randomBytes(chars)].map(b => String.fromCharCode(97 + b % 26)).join('')

/**
 * ada works alone, with a clock that only `pass` moves. `ada.says(text)`: is
 * it in her file? Her window is hidden: Chromium hardly runs its own timers.
 * `g.slow`: how many ms each round takes.
 */
async function working(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  for (let name of ['setTimeout', 'setInterval']) t.mock.method(globalThis, name, () => 0)
  let g = group(t)
  let ada = await g.join('ada', { autoSync: true, photos: ['c1', 'c2'] })
  let pass = async ms => {
    for (; ms > 0; ms -= 50) {
      t.mock.timers.tick(Math.min(ms, 50))
      for (let i = 0; i < 3; i++) { await tick(); await ada.room.looking; await ada.room.queue }
    }
  }
  let { sync } = ada.room, { round } = sync
  sync.round = (...args) => { t.mock.timers.setTime(Date.now() + (g.slow || 0)); return round.apply(sync, args) }
  ada.tag = (name, item = 1) => ada.cmd('tag.create', { name, color: null, items: [item] })
  ada.says = text => JSON.stringify(unpack(fs.readFileSync(ada.file()), null).data.entries).includes(text)
  await ada.note('<p>word 0</p>'); await ada.title('Title 0'); await pass(20000)
  assert.ok(ada.says('word 0') && ada.says('Title 0'))
  ada.rounds()
  return Object.assign(g, { ada, pass })
}

/** ada's file has to rest for 2.6 to 3 s, and `text` waits for that. The next poll is well after the rest. */
async function resting(t, text) {
  let g = await working(t), { ada, pass } = g
  await ada.note(`<p>${long(110000)}</p>`); await pass(20000)
  let { size } = fs.statSync(ada.file())
  assert.ok(size > 65000 && size < 75000, `${size} bytes`)
  await ada.title('One'); await pass(300)
  assert.ok(ada.says('One'))
  await ada.title(text); await pass(2200)
  assert.ok(!ada.says(text), 'every write is a whole upload')
  ada.rounds()
  return g
}

test('a file that has to rest after a write is written again when the rest is over, not at a later poll', async t => {
  let { ada, pass } = await resting(t, 'Two')
  await pass(800)
  assert.ok(ada.says('Two'))
  await pass(20000)
  assert.equal(ada.rounds(), 1)
})

test('whoever types when that rest is over is not cut short', async t => {
  let { ada, pass } = await resting(t, 'Two')
  for (let i = 0; i < 2; i++) { await ada.type(`word ${i}`); await pass(400) }
  assert.equal(ada.rounds(), 0)
  await pass(1600)
  assert.ok(ada.says('Two') && ada.says('word 1'))
})

test('Tropy closes while a file rests: what waits is sent, and nothing runs afterwards', async t => {
  let { ada, pass } = await resting(t, 'Two')
  await ada.room.stop()
  assert.ok(ada.says('Two'))
  let looks = t.mock.method(fs.promises, 'readdir')
  await pass(20000)
  assert.equal(looks.mock.callCount(), 0)
})

test('one act after a pause is shared at once: a tag, a field, a region, a deletion', async t => {
  let g = await working(t), { ada, pass } = g
  let acts = {
    'a tag': [() => ada.tag('seal'), () => ada.says('seal')],
    'a field': [() => ada.title('Letter'), () => ada.says('Letter')],
    'a region': [() => ada.cmd('selection.create', { photo: 101, x: 1, y: 2, width: 3, height: 4, angle: 0 }), () => ada.says('"selection ')],
    'a deleted note': [() => ada.cmd('note.delete', [ada.tropy.notes()[0].id]), () => !ada.says('word 0')]
  }
  for (let [what, [act, isShared]] of Object.entries(acts)) {
    await act()
    await pass(300)
    assert.ok(isShared(), what)
    await pass(20000)
    assert.equal(ada.rounds(), 1, `${what}: one round`)
  }
})

test('someone who tags item after item: the first tag at once, the others in one round after a pause, or after 30 s', async t => {
  let { ada, pass } = await working(t)
  for (let i = 0; i < 20; i++) { await ada.tag(`tag ${i}`, 1 + i % 2); await pass(400) }
  assert.equal(ada.rounds(), 1)
  await pass(2000)
  assert.equal(ada.rounds(), 1)
  assert.ok(ada.says('tag 19'))
  await pass(20000)
  for (let i = 0; i < 32; i++) { await ada.tag(`more ${i}`); await pass(1000) }
  assert.equal(ada.rounds(), 2)
  assert.ok(ada.says('more 29'))
})

test('photos that are grouped into items wait for a pause of 2 s: a split may follow an import', async t => {
  let { ada, pass } = await working(t)
  let { items, metadata } = ada.tropy.state()
  let regroup = {
    merge: () => ada.cmd('item.merge', [1, 2]),
    'its undo': () => ada.cmd('item.split', { item: items[1], items: [items[2]], data: metadata[1] }),
    'a new item': async () => { seedItem(ada.tropy, { id: 9, photos: ['c9'] }); await tick() }
  }
  for (let [what, act] of Object.entries(regroup)) {
    await act()
    await pass(1900)
    assert.equal(ada.rounds(), 0, what)
    await pass(100)
    assert.equal(ada.rounds(), 1, what)
    await pass(20000)
    ada.rounds()
  }
})

test('writing in a transcription is typing', async t => {
  let { ada, pass } = await working(t)
  await ada.cmd('transcriptions/create', { photo: 101, text: 'S' }); await pass(20000); ada.rounds()
  let [id] = Object.keys(ada.tropy.state().transcriptions)
  for (let text of ['SI', 'SIG', 'SIGI']) {
    let s = ada.tropy.state()
    ada.tropy.replace({ ...s, transcriptions: { ...s.transcriptions, [id]: { ...s.transcriptions[id], text } } })
    await pass(1900)
  }
  assert.equal(ada.rounds(), 0)
  await pass(100)
  assert.ok(ada.says('SIGI'))
})

test('acts that come together go out together', async t => {
  let { ada, pass } = await working(t)
  await ada.tag('seal'); await pass(100)
  await ada.title('Letter'); await pass(200)
  assert.ok(ada.says('seal') && ada.says('Letter'))
  await pass(20000)
  assert.equal(ada.rounds(), 1)
})

test('what is typed waits for a pause of 2 s, whatever is done just before or meanwhile', async t => {
  for (let act of ['nothing', 'a tag just before', 'a tag meanwhile', 'a new note']) {
    let { ada, pass } = await working(t)
    if (act === 'a tag just before') { await ada.tag('seal'); await pass(100) }
    if (act === 'a new note') await ada.note('<p>word</p>')
    for (let i = 1; i <= 20; i++) {
      await ada.type(`word ${i}`, ada.tropy.notes().at(-1).id)
      if (act === 'a tag meanwhile' && i === 10) { await pass(200); await ada.tag('seal') }
      await pass(500)
    }
    await pass(1400)
    assert.equal(ada.rounds(), 0, act)
    await pass(100)
    assert.equal(ada.rounds(), 1, act)
    assert.ok(ada.says('word 20'), act)
    await ada.room.stop()
    t.mock.restoreAll(); t.mock.timers.reset()
  }
})

test('what a colleague changed here is not an act of mine: no sooner round', async t => {
  let g = await working(t), { ada, pass } = g
  let ben = await g.join('ben')
  await ben.title('From ben'); await ben.sync(); await ben.sync()
  while (ada.titled() !== 'From ben') await pass(50)
  assert.equal(ada.rounds(), 1)
  await pass(1800)
  assert.equal(ada.rounds(), 0)
  await pass(20000)
  assert.equal(ada.rounds(), 1, 'a look at what the first one did')
})

test('the longer the last round took, the longer an act waits, up to 2 s', async t => {
  for (let [took, wait] of [[50, 500], [120, 1200], [700, 2000]]) {
    let g = await working(t), { ada, pass } = g
    g.slow = took
    await ada.tag('seal'); await pass(20000); ada.rounds()
    await ada.tag('wax'); await pass(wait - 50)
    assert.equal(ada.rounds(), 0, `${took} ms`)
    await pass(50)
    assert.equal(ada.rounds(), 1, `${took} ms`)
    await ada.room.stop()
    t.mock.restoreAll(); t.mock.timers.reset()
  }
})

test('rounds that take long: as many as if no act were sent soon', async t => {
  let g = await working(t), { ada, pass } = g
  g.slow = 300
  await ada.tag('seal'); await pass(20000); ada.rounds()
  for (let i = 0; i < 10; i++) { await ada.tag(`tag ${i}`); await pass(1000) }
  await pass(20000)
  assert.equal(ada.rounds(), 1)
})

test('a file that rests long is not sent soon: the acts after it would wait for that rest', async t => {
  let { ada, pass } = await working(t)
  await ada.note(`<p>${long(300000)}</p>`); await pass(30000) // about 8 s of rest
  ada.rounds()
  await ada.tag('one'); await pass(1000)
  await ada.tag('two'); await pass(1900)
  assert.equal(ada.rounds(), 0)
  await pass(100)
  assert.ok(ada.says('"one"') && ada.says('"two"'))
})

test('an act made just before Tropy closes is shared at the next start', async t => {
  let g = await working(t), { ada } = g
  await ada.title('last')
  await ada.room.stop()
  assert.ok(!ada.says('last'))
  await g.join('ada', { tropy: ada.tropy })
  assert.ok(ada.says('last'))
})

test('an act just after a round was cut short by the project closing is shared, with no error in the log', async t => {
  let g = await working(t), { ada, pass } = g
  let warned = t.mock.method(ada.room.logger, 'warn')
  let project = ada.tropy.state().project, set = more => ada.tropy.replace({ ...ada.tropy.state(), project: { ...project, ...more } })
  let ben = await g.join('ben')
  await ben.title('From ben'); await ben.sync(); await ben.sync()
  let { sync } = ada.room, { round } = sync
  sync.round = async (...args) => { set({ isClosing: true }); await round.apply(sync, args); throw Object.assign(new Error('left'), { left: true }) }
  await pass(5000)
  assert.equal(ada.room.sync, null)
  set({})
  await ada.tag('seal')
  await pass(2000)
  assert.ok(ada.says('seal'))
  assert.deepEqual(warned.mock.calls.map(c => c.arguments[0]), [])
})
