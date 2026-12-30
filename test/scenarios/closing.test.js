'use strict'

/**
 * Tropy 1.17 does not close while it makes a region, a transcription and more: it cancels
 * the command, and fails on its empty result. So the command in hand ends before Tropy hears of the close.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { sharedIn } = require('../e2e/harness')
const Plugin = require('../../src/plugin')

const N = 3
const upTo = n => Array.from({ length: n }, (_, i) => i)
/** On whose empty result the reducers of the real Tropy 1.17.3 throw, each tried there. An import has its result from the start. */
const FAILS = ['item.merge', 'item.split', 'item.implode', 'item.open', 'list.item.add', 'list.item.remove', 'list.item.restore',
  'metadata.save', 'metadata.restore', 'note.save', 'note.update', 'note.open', 'photo.save', 'selection.create', 'selection.save',
  'tag.create', 'transcriptions/create', 'transcriptions/remove', 'transcriptions/restore']
const isMaking = tropy => Object.values(tropy.state().activities).includes('selection.create')

/** The object that plugins get as `window`, and how it closes: handleUnload() in src/window.js of 1.17.3, and the steps that its views add. */
function windowOf(tropy, unload) {
  let win = {
    store: tropy.store, isUnloading: false, hasFinishedUnloading: false,
    unloaders: [
      async () => {},
      async () => unload(),
      () => {
        if (Object.values(tropy.state().activities).some(type => FAILS.includes(type))) throw new TypeError("Cannot read properties of undefined (reading 'id')")
        tropy.close()
        return Promise.resolve()
      }
    ]
  }
  let done, closed = new Promise(resolve => { done = resolve })
  let ask = () => {
    if (win.isUnloading) return
    win.isUnloading = true
    try {
      Promise.all(win.unloaders.map(step => step())).finally(() => { win.hasFinishedUnloading = true; done('closed') })
    } catch { done('it hangs') }
  }
  return { win, closed, ask }
}

/** ada marked N regions, with a note and a transcription on each. `ben()` opens his Tropy; what he has stays. */
async function letters(t) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-closing-'))
  let shared = path.join(dir, 'letters')
  fs.mkdirSync(shared)
  let plugins = []
  t.after(async () => {
    for (let p of plugins) await p.unload()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  let warnings = []
  let logger = { info() {}, debug() {}, warn: m => warnings.push(m), error: m => warnings.push(m) }
  let start = (userId, tropy, options = {}) => {
    let w = windowOf(tropy, () => plugin.unload())
    let plugin = new Plugin({ connection: `troparcel://file${shared}`, userId, dataDir: path.join(dir, `home-${userId}`), autoSync: false, ...options }, { logger, window: w.win })
    plugins.push(plugin)
    return { ...w, tropy, plugin, round: () => plugin.engine.background() }
  }
  let project = id => {
    let tropy = fakeTropy({ project: { id, name: id, path: `/${id}.tropy` } })
    seedItem(tropy, { id: 1, photos: ['c1'] })
    return tropy
  }
  let ada = start('ada', project('a'))
  let run = async (type, payload) => {
    ada.tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } })
    while (Object.keys(ada.tropy.state().activities).length) await new Promise(resolve => setImmediate(resolve))
  }
  for (let x of upTo(N)) {
    await run('selection.create', { photo: 101, x, y: 2, width: 3, height: 4, angle: 0 })
    let selection = ada.tropy.state().photos[101].selections[x]
    await run('note.create', { text: `<p>On ${x}</p>`, photo: 101, selection })
    await run('transcriptions/create', { photo: 101, selection, text: `Seal ${x}` })
  }
  await ada.plugin.startBackgroundSync()
  return { shared, warnings, start, ada, project }
}

/** Do `how` as Tropy begins with the nth command. Says if there were so many. */
function atCommand(tropy, n, how) {
  let { dispatch } = tropy.store, done = false
  tropy.store.dispatch = action => {
    let result = dispatch(action)
    if (action.meta && action.meta.cmd && n-- === 0) { done = true; how() }
    return result
  }
  return { off() { tropy.store.dispatch = dispatch; return done } }
}

const all = ({ tropy }) => {
  let { selections, notes, transcriptions } = tropy.state()
  let where = Object.values(selections).map(s => s.x).sort()
  let on = kind => Object.values(kind).map(x => x.text.replace(/\s*— ada\s*$/, '')).sort()
  return { where, notes: on(notes), transcriptions: on(transcriptions) }
}
const WHOLE = { where: upTo(N), notes: upTo(N).map(i => `On ${i}`), transcriptions: upTo(N).map(i => `Seal ${i}`) }

test('Tropy closes at any command while regions arrive: it does close, and the next start brings the rest, nothing twice', async t => {
  let g = await letters(t), regions = 0
  for (let n = 0, more = true; more; n++) {
    let tropy = g.project(`b${n}`), ben = g.start('ben', tropy)
    let cut = atCommand(tropy, n, () => { if (isMaking(tropy)) regions++; ben.ask() })
    await ben.plugin.startBackgroundSync()
    more = cut.off()
    if (!more) ben.ask()
    assert.equal(await ben.closed, 'closed', `at command ${n}`)

    await tropy.open({ ...tropy.state(), project: { id: `b${n}`, name: 'b', path: `/b${n}.tropy` } }).opened
    let again = g.start('ben', tropy)
    await again.plugin.startBackgroundSync(); await again.round(); await again.round()
    assert.deepEqual(all(again), WHOLE, `closed at command ${n}`)
    again.ask(); await again.closed
    let mine = Object.keys(sharedIn(g.shared).ben || {}).filter(key => /^(selection|note|transcription) /.test(key))
    assert.deepEqual(mine, [], 'nothing of ada’s goes out as ben’s')
  }
  assert.equal(regions, N, 'at each region once')
  assert.deepEqual(g.warnings, [])
})

test('each command that Tropy cannot cancel is waited for, also one of the person; an import, which may be long, is not', async t => {
  let g = await letters(t), ben = g.start('ben', g.project('b'))
  await ben.plugin.startBackgroundSync()
  let { getState } = ben.tropy.store, waits = type => {
    ben.tropy.store.getState = () => ({ ...getState(), activities: { 1: { id: 1, type } } })
    return !!ben.plugin.engine.commandInHand()
  }
  assert.deepEqual([...FAILS, 'item.import', 'note.create'].filter(waits), FAILS)
  ben.tropy.store.getState = getState
})

test('the region in hand is the last one', async t => {
  let g = await letters(t), ben = g.start('ben', g.project('b'))
  let cut = atCommand(ben.tropy, 0, ben.ask)
  await ben.plugin.startBackgroundSync()
  assert.equal(await ben.closed, 'closed')
  cut.off()
  assert.equal(Object.keys(ben.tropy.state().selections).length, 1)
})

test('no such command in hand: Tropy’s own steps begin at once, as without Troparcel', async t => {
  let g = await letters(t), ben = g.start('ben', g.project('b'))
  await ben.plugin.startBackgroundSync()
  ben.ask()
  assert.ok(ben.tropy.state().project.isClosing)
  assert.equal(await ben.closed, 'closed')
})

test('settings changed: the old plugin leaves the window as it was', async t => {
  let g = await letters(t), ben = g.start('ben', g.project('b'))
  let steps = ben.win.unloaders
  await ben.plugin.startBackgroundSync()
  assert.notEqual(ben.win.unloaders, steps)
  await ben.plugin.unload()
  assert.equal(ben.win.unloaders, steps)
})

test('Tropy’s own steps, which save what the person typed, wait for the region and not for the shared drive', async t => {
  let g = await letters(t), ben = g.start('ben', g.project('b'))
  let drive, answers = new Promise(resolve => { drive = resolve })
  let { unload } = ben.plugin
  ben.plugin.unload = async () => { await unload.call(ben.plugin); await answers }
  let cut = atCommand(ben.tropy, 0, ben.ask)
  await ben.plugin.startBackgroundSync()
  cut.off()
  await new Promise(resolve => setTimeout(resolve, 20))
  let then = [!!ben.tropy.state().project.isClosing, ben.win.hasFinishedUnloading]
  drive()
  assert.deepEqual(then, [true, false], 'the project closes; the window waits for Troparcel, as ever')
  assert.equal(await ben.closed, 'closed')
})
