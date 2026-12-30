'use strict'

/** In a room that shares photos, regions come in with the photo they are on, in one command; and each stays its author's. */
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { Sync } = require('../../src/folder-room/sync')
const { Signer } = require('../../src/folder-room/keys')
const { StoreAdapter } = require('../../src/store-adapter')
const { unpack } = require('../../src/folder-room/member-file')

function group(t) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-regions-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'room'))
  let warnings = []
  let logger = { info() {}, debug() {}, warn: m => warnings.push(m), error: m => warnings.push(m) }
  /** `items`: per item the names of its photos; 'x.1' is page 1 of x. */
  let join = (me, items = [], { photos = true, ...options } = {}) => {
    let tropy = fakeTropy()
    items.forEach((names, i) => {
      let files = names.map(name => {
        let [stem, page = 0] = name.split('.'), file = path.join(dir, `${stem}.jpg`), bytes = Buffer.from(`the photo ${stem}`)
        fs.writeFileSync(file, bytes)
        return { path: file, filename: `${stem}.jpg`, protocol: 'file', mimetype: 'image/jpeg', page: Number(page), checksum: crypto.createHash('md5').update(bytes).digest('hex') }
      })
      let { photos: ids } = seedItem(tropy, { id: i + 1, photos: files.map(f => f.checksum) })
      let s = tropy.state()
      tropy.replace({ ...s, photos: { ...s.photos, ...Object.fromEntries(ids.map((id, j) => [id, { ...s.photos[id], ...files[j] }])) } })
    })
    let sent = [] // the commands Tropy got
    let { dispatch } = tropy.store
    tropy.store.dispatch = action => { sent.push(action); return dispatch(action) }
    let open = () => new Sync({
      adapter: new StoreAdapter(tropy.store, logger), logger, dir: path.join(dir, 'room'), me, signer: Signer.load(path.join(dir, `keys-${me}`), me),
      stateFile: path.join(dir, `${me}.state`), photosDir: photos ? path.join(dir, `photos-${me}`) : null, ...options
    })
    let live = () => Object.values(tropy.state().photos).flatMap(p => p.selections.map(id => tropy.state().selections[id]))
    let m = {
      me, tropy, sync: open(), restart() { m.sync = open() },
      sent: type => sent.filter(a => a.type === type).length,
      round: () => m.sync.round({ urgent: true }),
      async cmd(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)) },
      photo: name => Object.values(tropy.state().photos).find(p => p.filename === `${name.split('.')[0]}.jpg` && p.page === Number(name.split('.')[1] || 0)).id,
      async draw(name, x, more = {}) { await m.cmd('selection.create', { photo: m.photo(name), x, y: 2, width: 30, height: 40, angle: 0, ...more }); return live().at(-1).id },
      /** x of each region here, in Tropy's order on that photo. */
      on: name => tropy.state().photos[m.photo(name)].selections.map(id => tropy.state().selections[id].x),
      regions: live,
      notes: () => tropy.notes().filter(n => n.selection).map(n => `${tropy.state().selections[n.selection].x}: ${n.text.replace(/\s*— .*/, '')}`).sort(),
      /** The regions this member's own file holds. */
      own() {
        let f = fs.readdirSync(path.join(dir, 'room')).find(f => f.startsWith(`${me}-`))
        return f ? Object.keys(unpack(fs.readFileSync(path.join(dir, 'room', f)), null).data.entries).filter(k => k.startsWith('selection ')) : []
      }
    }
    return m
  }
  return { dir, join, warnings }
}

test('a new member gets the regions with their photos: no command for each, and the notes on them come next', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a'], ['b', 'pdf', 'pdf.1']])
  for (let [name, x, more] of [['a', 5], ['a', 3.25, { width: 10.5, angle: 12.5 }], ['b', 7], ['pdf.1', 9]]) {
    let id = await ada.draw(name, x, more)
    await ada.cmd('note.create', { selection: id, photo: ada.photo(name), text: `on ${x}` })
  }
  await ada.round()
  let ben = g.join('ben')
  let done = await ben.round()
  assert.equal(done.filter(d => d.key.startsWith('selection ')).length, 4, 'told as something that arrived')
  assert.deepEqual([ben.on('a').sort(), ben.on('b'), ben.on('pdf'), ben.on('pdf.1')], [[3.25, 5], [7], [], [9]])
  assert.deepEqual(ben.regions().filter(r => r.x === 3.25).map(r => [r.width, r.angle]), [[10.5, 12.5]])
  assert.equal(ben.sent('selection.create'), 0)
  await ben.round(); await ben.round()
  assert.deepEqual(ben.notes(), ['3.25: on 3.25', '5: on 5', '7: on 7', '9: on 9'])
  assert.deepEqual([ben.regions().length, ben.sent('selection.create'), ben.own(), g.warnings], [4, 0, [], []])
})

test('an item with very many regions: some come with it, so that Tropy saves it soon, and the rest after it; each once, with its note', async t => {
  let g = group(t), { WITH_ITEM } = Sync
  t.after(() => { Sync.WITH_ITEM = WITH_ITEM })
  Sync.WITH_ITEM = 3
  let ada = g.join('ada', [['a', 'b'], ['c']])
  for (let [name, x] of [['a', 1], ['a', 2], ['b', 3], ['b', 4], ['b', 5], ['c', 6]]) {
    await ada.cmd('note.create', { selection: await ada.draw(name, x), photo: ada.photo(name), text: `on ${x}` })
  }
  await ada.round()
  let ben = g.join('ben')
  await ben.round()
  assert.deepEqual([ben.regions().length, ben.sent('selection.create')], [4, 0], 'three with the first item, and that of the other item')
  for (let i = 0; i < 3; i++) await ben.round()
  assert.deepEqual([ben.on('a').sort(), ben.on('b').sort(), ben.on('c')], [[1, 2], [3, 4, 5], [6]])
  assert.deepEqual(ben.notes(), [1, 2, 3, 4, 5, 6].map(x => `${x}: on ${x}`))
  assert.deepEqual([ben.sent('selection.create'), ben.own(), g.warnings], [2, [], []])
})

test('two regions of one place and size are two, each with its own note', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  for (let text of ['first', 'second']) await ada.cmd('note.create', { selection: await ada.draw('a', 5), photo: ada.photo('a'), text })
  await ada.round()
  let ben = g.join('ben')
  await ben.round(); await ben.round(); await ben.round()
  assert.deepEqual([ben.on('a'), ben.notes(), ben.own()], [[5, 5], ['5: first', '5: second'], []])
  assert.equal(new Set(ben.tropy.notes().map(n => n.selection)).size, 2)
})

test('what its author does to a region after it came is done here, too', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  let [moved, gone] = [await ada.draw('a', 5), await ada.draw('a', 6)]
  await ada.round()
  let ben = g.join('ben')
  await ben.round()
  await ada.cmd('selection.save', { id: moved, data: { x: 50 } })
  await ada.cmd('selection.delete', { photo: ada.photo('a'), selections: [gone] })
  await ada.round(); await ben.round(); await ben.round()
  assert.deepEqual([ben.on('a'), ben.own()], [[50], []])
})

test('only regions that a round would make: none that were deleted, none that this member does not share, and none twice', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.draw('a', 5)
  let gone = await ada.draw('a', 6)
  await ada.round()
  await ada.cmd('selection.delete', { photo: ada.photo('a'), selections: [gone] })
  await ada.round()
  let ben = g.join('ben')
  let cyn = g.join('cyn', [], { shares: key => !key.startsWith('selection ') })
  for (let i = 0; i < 3; i++) { await ben.round(); await cyn.round() }
  assert.deepEqual([ben.on('a'), cyn.on('a')], [[5], []])
})

test('several people’s regions on one photo all come, each still its author’s', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.draw('a', 1)
  await ada.round()
  let ben = g.join('ben')
  await ben.round()
  await ben.draw('a', 2)
  await ben.round(); await ada.round()
  let cyn = g.join('cyn')
  await cyn.round(); await cyn.round()
  assert.deepEqual([cyn.on('a').sort(), cyn.own(), cyn.sent('selection.create'), ada.own().length, ben.own().length], [[1, 2], [], 0, 1, 1])
})

test('regions on photos that were added to an item later come with those', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.draw('a', 1)
  await ada.round()
  let ben = g.join('ben')
  await ben.round()
  // A second photo for the same item
  let more = g.join('more', [['b']]).tropy.state().photos[101]
  let s = ada.tropy.state()
  ada.tropy.replace({ ...s, items: { ...s.items, 1: { ...s.items[1], photos: [101, 900] } }, photos: { ...s.photos, 900: { ...more, id: 900, item: 1, selections: [] } } })
  await ada.draw('b', 8)
  await ada.round()
  let cyn = g.join('cyn')
  for (let i = 0; i < 3; i++) { await ben.round(); await cyn.round() }
  for (let m of [ben, cyn]) assert.deepEqual([new Set(Object.values(m.tropy.state().photos).map(p => p.item)).size, m.on('a'), m.on('b'), m.sent('selection.create'), m.own()], [1, [1], [8], 0, []], m.me)
})

test('a region that Tropy’s tables refuse does not keep its item away', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.draw('a', 5)
  await ada.draw('a', 6, { angle: 400 })
  await ada.draw('a', 7, { width: -30 })
  await ada.round()
  let ben = g.join('ben')
  await ben.round()
  assert.deepEqual(ben.on('a'), [5])
})

test('a region that this person moves right after it came is not made again, nor shared as theirs', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.draw('a', 5)
  await ada.round()
  let ben = g.join('ben')
  await ben.round()
  await ben.cmd('selection.save', { id: ben.regions()[0].id, data: { x: 99 } })
  await ben.round(); await ben.round()
  assert.deepEqual([ben.on('a'), ben.own()], [[99], []])
})

for (let when of ['before Tropy has the items', 'after Tropy has them']) {
  test(`killed ${when}, and the author moves a region meanwhile: it is here once, and not as mine`, async t => {
    let g = group(t)
    let ada = g.join('ada', [['a'], ['b']])
    let ids = [await ada.draw('a', 5), await ada.draw('b', 6)]
    await ada.round()
    let ben = g.join('ben')
    let { adapter } = ben.sync.tropy, { importItems } = adapter
    // Nothing more is written after the kill: not by save(), not in Tropy
    let kill = () => { ben.sync.save = () => {}; throw new Error('killed') }
    adapter.importItems = async (...args) => { if (when.startsWith('after')) await importItems.apply(adapter, args); kill() }
    await ben.round()
    ben.restart()
    await ada.cmd('selection.save', { id: ids[0], data: { x: 50 } })
    await ada.round()
    for (let i = 0; i < 4; i++) await ben.round()
    assert.deepEqual([ben.on('a'), ben.on('b'), ben.own(), Object.keys(ben.tropy.state().items).length], [[50], [6], [], 2])
  })
}

test('an import that Tropy refuses once: the item and its region come with the next try, once', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.draw('a', 5)
  await ada.round()
  let ben = g.join('ben')
  ben.tropy.fails = action => action.type === 'item.import' && 'SQLITE_BUSY'
  await ben.round()
  assert.deepEqual(ben.regions(), [])
  ben.tropy.fails = () => null
  for (let i = 0; i < 3; i++) await ben.round()
  assert.deepEqual([ben.on('a'), ben.own(), ben.sync.unfinished], [[5], [], false])
})

// What Troparcel expects of Tropy's import, each time broken
const TROPY = 'https://tropy.org/v1/tropy#'
const drawnIn = nodes => nodes.flatMap(node => node[`${TROPY}photo`][0]['@list']).filter(p => p[`${TROPY}selection`])
const eachList = change => nodes => { for (let p of drawnIn(nodes)) change(p[`${TROPY}selection`][0]['@list']) }
let imports = {
  'makes the regions in another order': eachList(list => list.reverse()),
  'leaves one out': eachList(list => list.shift()),
  'leaves one out, and makes the rest in another order': eachList(list => list.reverse().pop()),
  'knows no regions': nodes => { for (let p of drawnIn(nodes)) delete p[`${TROPY}selection`] },
  'refuses an item with regions': nodes => { for (let node of nodes) if (drawnIn([node]).length) node[`${TROPY}photo`] = [] }
}
for (let [what, change] of Object.entries(imports)) {
  test(`a Tropy whose import ${what}: every region is here once, with its own note`, async t => {
    let g = group(t)
    let ada = g.join('ada', [['a'], ['b']])
    for (let [name, x] of [['a', 5.5], ['a', 6], ['a', 7], ['b', 8]]) {
      await ada.cmd('note.create', { selection: await ada.draw(name, x), photo: ada.photo(name), text: `on ${x}` })
    }
    await ada.round()
    let ben = g.join('ben'), { dispatch } = ben.tropy.store
    ben.tropy.store.dispatch = action => {
      if (action.type === 'item.import') change((action = structuredClone(action)).payload.data)
      return dispatch(action)
    }
    for (let i = 0; i < 6; i++) await ben.round()
    assert.deepEqual([ben.notes(), ben.regions().length, ben.own()], [['5.5: on 5.5', '6: on 6', '7: on 7', '8: on 8'], 4, []])
    await ada.round()
    assert.deepEqual([ada.notes(), ada.regions().length], [ben.notes(), 4])
  })
}

test('a region that Tropy’s import changes a little is still that region', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  for (let x of [5.5, 6, 7.5]) await ada.cmd('note.create', { selection: await ada.draw('a', x), photo: ada.photo('a'), text: `on ${x}` })
  await ada.round()
  let ben = g.join('ben'), { dispatch } = ben.tropy.store
  ben.tropy.store.dispatch = action => {
    if (action.type === 'item.import') eachList(list => { for (let r of list) r[`${TROPY}x`][0]['@value'] = Math.floor(r[`${TROPY}x`][0]['@value']) })((action = structuredClone(action)).payload.data)
    return dispatch(action)
  }
  for (let i = 0; i < 4; i++) await ben.round()
  assert.deepEqual([ben.notes(), ben.regions().length, ben.own()], [['5: on 5.5', '6: on 6', '7: on 7.5'], 3, []])
})

test('this person imports the same photo while it comes: the note is here once, and no region is taken for theirs', async t => {
  let g = group(t)
  let ada = g.join('ada', [['a']])
  await ada.cmd('note.create', { selection: await ada.draw('a', 5), photo: ada.photo('a'), text: 'on 5' })
  await ada.round()
  let ben = g.join('ben'), { dispatch } = ben.tropy.store, first = true
  ben.tropy.store.dispatch = action => {
    if (action.type === 'item.import' && first) {
      first = false
      let own = structuredClone(action)
      imports['knows no regions'](own.payload.data)
      dispatch({ ...own, meta: { cmd: 'project' } })
    }
    return dispatch(action)
  }
  for (let i = 0; i < 4; i++) await ben.round()
  ben.restart(); await ben.round()
  assert.deepEqual([ben.notes(), ben.own(), Object.keys(ben.tropy.state().items).length], [['5: on 5'], [], 2])
  await ada.round()
  assert.deepEqual([ada.regions().length, ada.notes()], [1, ['5: on 5']])
})

/** Rounds in which Tropy is killed at the `n`th command or write to disk, which is half done. Returns whether it came to that. */
async function killed(m, n) {
  let dead = false, count = 0, undo = []
  let mortal = (on, name, half) => {
    let real = on[name]
    undo.push(() => { on[name] = real })
    on[name] = (...args) => {
      if (!dead && ++count < n) return real.apply(on, args)
      if (!dead) half(real.bind(on), ...args)
      dead = true
      throw new Error('killed')
    }
  }
  let cut = body => body.slice(0, body.length >> 1)
  // Tropy imports one item after another, each with its regions in one transaction
  mortal(m.tropy.store, 'dispatch', (real, a) => { if (a.type === 'item.import') real({ ...a, payload: { ...a.payload, data: cut(a.payload.data) } }) })
  for (let name of ['writeFileSync', 'appendFileSync']) mortal(fs, name, (real, to, body, o) => real(to, cut(body), o))
  mortal(fs, 'renameSync', () => {})
  for (let name of ['writeFile', 'rename', 'copyFile']) mortal(fs.promises, name, () => {})
  try { for (let i = 0; i < 4 && !dead; i++) await m.round().catch(() => {}) } finally { for (let back of undo) back() }
  await new Promise(r => setTimeout(r, 5))
  return dead
}

test('Tropy killed at any moment of a join, while the author moves one region and deletes another: each is here once, as its author has it', async t => {
  let moments = 0
  for (let n = 1, more = true; more; n++) {
    let g = group(t)
    let ada = g.join('ada', [['a'], ['b'], ['c'], ['d']])
    let ids = {}
    for (let [i, name] of ['a', 'b', 'c', 'd'].entries()) {
      for (let j of [1, 2]) {
        let id = ids[name + j] = await ada.draw(name, 10 * i + j)
        await ada.cmd('note.create', { selection: id, photo: ada.photo(name), text: `on ${name}${j}` })
      }
    }
    await ada.round()
    let ben = g.join('ben')
    more = await killed(ben, n)
    if (more) moments++
    ben.restart()
    await ada.cmd('selection.save', { id: ids.a1, data: { x: 500 } })
    await ada.cmd('selection.delete', { photo: ada.photo('b'), selections: [ids.b1] })
    for (let i = 0; i < 5; i++) { await ada.round(); await ben.round() }
    let at = m => ['a', 'b', 'c', 'd'].map(name => m.on(name).sort((x, y) => x - y))
    assert.deepEqual([at(ben), ben.own(), ben.notes()], [at(ada), [], ada.notes()], `killed at ${n}`)
  }
  assert.ok(moments > 20, `${moments}`)
})
