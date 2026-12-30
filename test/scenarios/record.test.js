'use strict'

/** This computer's record (record.js) under whole rounds, with someone else in the room. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { room } = require('../harness/room')

const files = (r, p) => ['', '.log'].map(end => path.join(r.dir, `${p.me}.state${end}`))

/**
 * Tropy stops at the `n`th change to a file from now: just before it, half way
 * through, or just after. Nothing is written after that. Returns whether it came to that.
 */
async function stopped(n, when, round) {
  let names = ['writeFileSync', 'appendFileSync', 'renameSync']
  let real = Object.fromEntries(names.map(name => [name, fs[name]]))
  let count = 0
  for (let name of names) {
    fs[name] = (to, body, options) => {
      if (++count < n) return real[name](to, body, options)
      if (count === n && when === 'after') real[name](to, body, options)
      if (count === n && when === 'half way' && name !== 'renameSync') real[name](to, body.slice(0, body.length >> 1), options)
      throw new Error('stopped')
    }
  }
  try { await round() } catch (err) { if (err.message !== 'stopped') throw err } finally { Object.assign(fs, real) }
  return count >= n
}

for (let who of ['ada', 'ben']) for (let whole of [false, true]) {
  test(`Tropy stopped at any moment of ${who}’s round loses, doubles and brings back nothing (${whole ? 'a whole record' : 'a line in its log'})`, async t => {
    let moments = 0
    for (let when of ['before', 'half way', 'after']) {
      for (let n = 1, more = true; more; n++) {
        let r = room(t)
        let ada = r.join('ada', ['c1', 'c2']), ben = r.join('ben', ['c1', 'c2'])
        for (let text of ['edited', 'deleted', 'kept']) await ada.note(`<p>${text}</p>`)
        await ada.field('Old'); await ben.note('<p>ben’s</p>'); await r.settle()

        ada.rewrite('edited twice', 'edited')
        await ada.cmd('note.delete', [ada.tropy.notes().find(q => q.text === 'deleted').id])
        await ada.field('New'); await ada.note('<p>new</p>')
        await ben.field('Other', 1); await ben.note('<p>ben’s new</p>')
        let p = who === 'ada' ? ada : ben
        if (p === ada) await ben.round(); else await ada.round() // something to take in, too
        // Something else is in the log: this window writes a whole record.
        if (whole) fs.appendFileSync(files(r, p)[1], 'x')
        more = await stopped(n, when, p.round)
        if (more) moments++
        p.restart(); await r.settle()

        let at = `${when} change ${n}`
        assert.deepEqual(ada.notes(), ['ben’s new— ben', 'ben’s— ben', 'edited twice', 'kept', 'new'].sort(), at)
        assert.deepEqual(ben.notes(), ['ben’s', 'ben’s new', 'edited twice— ada', 'kept— ada', 'new— ada'].sort(), at)
        for (let q of [ada, ben]) assert.deepEqual([q.title(0), q.title(1)], ['New', 'Other'], at)
        assert.ok(!p.sync.elsewhere, `${at}: the own file is not another computer’s`)

        // ... and what comes later still arrives
        await ada.field('Newest'); ada.rewrite('thrice', 'edited twice'); await r.settle()
        assert.equal(ben.title(0), 'Newest', at)
        assert.ok(ben.notes().includes('thrice— ada'), at)
      }
    }
    assert.ok(moments >= 12, `${moments} moments`)
  })
}

test('one edit in a large project does not write the whole record, for its author or for a peer', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  for (let i = 0; i < 300; i++) await ada.note(`<p>${i} ${'x'.repeat(300)}</p>`)
  await r.settle()
  let written = 0
  let write = fs.writeFileSync
  fs.writeFileSync = (to, body, options) => { if (to.includes('.state')) written += body.length; write(to, body, options) }
  try {
    await ada.field('New'); await r.settle()
    assert.equal(ben.title(), 'New')
    assert.ok(written > 0 && written < 3000, `${written} characters`)
    written = 0
    await r.settle()
    assert.equal(written, 0, 'nothing changed')
  } finally { fs.writeFileSync = write }
})

test('a power cut that takes the last saves from the log, one or all of them: nothing is lost, doubled or brought back', async t => {
  for (let who of ['ada', 'ben']) for (let lost = 1, more = true; more; lost++) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    for (let text of ['edited', 'deleted', 'kept']) await ada.note(`<p>${text}</p>`)
    await ada.field('Old'); await ben.note('<p>ben’s</p>'); await r.settle()
    let p = who === 'ada' ? ada : ben, [file, log] = files(r, p)
    let whole = fs.readFileSync(file)
    ada.rewrite('edited twice', 'edited'); await ada.round(); await ben.round()
    await ada.field('New'); await ben.note('<p>ben’s new</p>'); await ada.round(); await ben.round()
    await ada.cmd('note.delete', [ada.tropy.notes().find(q => q.text === 'deleted').id]); await ada.note('<p>new</p>')
    await ada.round(); await ben.round()
    assert.deepEqual(fs.readFileSync(file), whole, 'all of that is in the log')
    let lines = fs.readFileSync(log, 'utf8').split('\n').slice(0, -1)
    more = lost < lines.length
    fs.writeFileSync(log, lines.slice(0, -lost).map(line => `${line}\n`).join(''))
    p.restart(); await r.settle()

    let at = `${who}, ${lost} of ${lines.length} lines lost`
    assert.deepEqual(ada.notes(), ['ben’s new— ben', 'ben’s— ben', 'edited twice', 'kept', 'new'].sort(), at)
    assert.deepEqual(ben.notes(), ['ben’s', 'ben’s new', 'edited twice— ada', 'kept— ada', 'new— ada'].sort(), at)
    assert.deepEqual([ada.title(), ben.title()], ['New', 'New'], at)
  }
})

test('a settled difference stays settled when Tropy closes at once', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.field('First'); await r.settle()
  await ada.field('ADA'); await ben.field('BEN'); await r.settle()
  await ada.sync.settle(ada.sync.differences[0], 'mine')
  ada.restart(); await r.settle()
  assert.deepEqual([ada.title(), ben.title()], ['ADA', 'ADA'])
})

test('two windows on one project: each may write, and nothing is lost for the other member', async t => {
  let r = room(t)
  let one = r.join('ada'), ben = r.join('ben')
  await one.note('<p>A</p>'); await r.settle()
  let two = r.join('ada', [], { tropy: one.tropy })
  for (let i = 0; i < 6; i++) {
    let p = i % 3 ? one : two
    await p.field(`t${i}`); await p.note(`<p>n${i}</p>`)
    await p.round(); if (i % 2) await ben.round()
  }
  await r.settle()
  two.restart(); await r.settle()
  assert.deepEqual([one.title(), ben.title()], ['t5', 't5'])
  assert.deepEqual(ben.notes(), ['A', 'n0', 'n1', 'n2', 'n3', 'n4', 'n5'].map(n => `${n}— ada`))
  assert.deepEqual(one.notes(), ['A', 'n0', 'n1', 'n2', 'n3', 'n4', 'n5'])
})

/** Tropy is killed at the `n`th thing the round does, in Tropy or to a file: nothing happens from then on. */
async function killed(p, n) {
  let { store } = p.tropy
  let real = { dispatch: store.dispatch, writeFileSync: fs.writeFileSync, appendFileSync: fs.appendFileSync, renameSync: fs.renameSync }
  let count = 0
  let mortal = work => (...args) => { if (++count >= n) throw new Error('killed'); return work(...args) }
  store.dispatch = mortal(real.dispatch)
  for (let name of ['writeFileSync', 'appendFileSync', 'renameSync']) fs[name] = mortal(real[name])
  try { await p.round() } catch (err) { if (err.message !== 'killed') throw err } finally {
    let { dispatch, ...files } = real
    store.dispatch = dispatch; Object.assign(fs, files)
  }
  p.restart()
  return count >= n
}

test('what an author changes after a colleague’s Tropy was killed while it arrived still arrives', async t => {
  let moments = 0
  for (let n = 1, more = true; more; n++) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    let idOf = text => ada.tropy.notes().find(q => q.text === text).id
    for (let text of ['c', 'd', 'e']) await ada.note(`<p>${text}</p>`)
    await r.settle()
    for (let text of ['a', 'b', 'f']) await ada.note(`<p>${text}</p>`) // new
    for (let text of ['c', 'd', 'e']) ada.rewrite(`${text}2`, text) // replaced
    await ada.cmd('selection.create', { photo: ada.photo(), x: 1, y: 1, width: 5, height: 5 })
    await ada.round()

    more = await killed(ben, n)
    if (more) moments++
    ada.rewrite('a3', 'a'); ada.rewrite('c3', 'c2')
    for (let text of ['b', 'd2']) await ada.cmd('note.delete', [idOf(text)])
    let { id } = Object.values(ada.tropy.state().selections)[0]
    await ada.cmd('selection.save', { id, data: { x: 9, y: 1, width: 5, height: 5, angle: 0 } })
    await ada.round(); await r.settle()

    let at = `killed at ${n}`
    assert.deepEqual(ben.notes(), ['a3— ada', 'c3— ada', 'e2— ada', 'f— ada'], at)
    assert.deepEqual(ada.notes(), ['a3', 'c3', 'e2', 'f'], at)
    for (let p of [ada, ben]) {
      let { photos, selections } = p.tropy.state()
      assert.deepEqual(photos[p.photo()].selections.map(s => selections[s].x), [9], `${at}, ${p.me}`)
    }
  }
  assert.ok(moments > 15, `${moments} moments`)
})

test('a colleague’s region that was moved here when Tropy was killed still follows its author', async t => {
  let moments = 0
  for (let n = 1, more = true; more; n++) for (let then of ['moves it again', 'deletes it']) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    let region = x => ({ x, y: 1, width: 5, height: 5, angle: 0 })
    await ada.cmd('selection.create', { photo: ada.photo(), ...region(1) })
    await r.settle()
    let { id } = Object.values(ada.tropy.state().selections)[0]
    await ada.cmd('selection.save', { id, data: region(2) })
    await ada.note('<p>new</p>') // so that more comes after the move
    await ada.round()

    more = await killed(ben, n)
    if (more) moments++
    if (then === 'deletes it') await ada.cmd('selection.delete', { photo: ada.photo(), selections: [id] })
    else await ada.cmd('selection.save', { id, data: region(3) })
    await ada.round(); await r.settle()

    for (let p of [ada, ben]) {
      let { photos, selections } = p.tropy.state()
      assert.deepEqual(photos[p.photo()].selections.map(s => selections[s].x), then === 'deletes it' ? [] : [3], `killed at ${n}, ada ${then}: ${p.me}`)
    }
  }
  assert.ok(moments > 8, `${moments} moments`)
})

test('a colleague’s region that was moved here when Tropy was killed, and that this person moved then, stays where they put it', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  let region = x => ({ x, y: 1, width: 5, height: 5, angle: 0 })
  let ofBen = () => Object.values(ben.tropy.state().selections)
  await ada.cmd('selection.create', { photo: ada.photo(), ...region(1) })
  await r.settle()
  await ada.cmd('selection.save', { id: Object.keys(ada.tropy.state().selections)[0], data: region(2) })
  await ada.note('<p>new</p>')
  await ada.round()
  for (let n = 1; ofBen()[0].x === 1; n++) await killed(ben, n)
  await ben.cmd('selection.save', { id: ofBen()[0].id, data: region(7) })
  await ada.cmd('selection.save', { id: Object.keys(ada.tropy.state().selections)[0], data: region(3) })
  await ada.round(); await r.settle()
  assert.deepEqual(ofBen().map(s => s.x), [7])
})

test('a note that Tropy failed to make is made in the next round, and its later changes still arrive', async t => {
  let r = room(t)
  let ada = r.join('ada'), ben = r.join('ben')
  await ada.note('<p>a</p>'); await r.settle()
  ada.rewrite('a2'); await ada.note('<p>b</p>'); await ada.round()
  ben.tropy.fails = action => action.type === 'note.create' ? 'SQLITE_BUSY' : null
  await ben.round()
  assert.deepEqual(ben.notes(), [], 'the old one is gone, and neither new one is made')
  ben.tropy.fails = () => null
  await ben.round()
  assert.deepEqual(ben.notes(), ['a2— ada', 'b— ada'])
  ben.restart()
  assert.ok([...ben.sync.known.values()].every(k => !k.coming), 'nothing is said to be coming any more')
  ada.rewrite('a3', 'a2'); ada.rewrite('b2', 'b'); await r.settle()
  assert.deepEqual(ben.notes(), ['a3— ada', 'b2— ada'])
  assert.deepEqual(ada.notes(), ['a3', 'b2'])
})

test('a project put back from a backup, and killed while the newer work comes back, still gets all of it', async t => {
  for (let n = 1, more = true; more; n++) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    await ada.field('Old'); await ada.note('<p>A</p>'); await ben.note('<p>B</p>'); await r.settle()
    let backup = structuredClone(ben.tropy.state())
    let anHourAgo = new Date(Date.now() - 3600000)
    for (let slice of ['items', 'photos', 'selections', 'notes']) {
      for (let x of Object.values(backup[slice])) for (let when of ['created', 'modified']) if (x[when]) x[when] = anHourAgo
    }
    await ada.field('New'); await ben.note('<p>B2</p>'); await r.settle()
    ben.tropy.replace(backup); ben.restart()
    more = await killed(ben, n); await r.settle()
    assert.deepEqual([ada.title(), ben.title()], ['New', 'New'], `killed at ${n}`)
    assert.deepEqual([ada.notes(), ben.notes()], [['A', 'B2— ben', 'B— ben'], ['A— ada', 'B', 'B2']], `killed at ${n}`)
  }
})

test('a record that is locked just as Tropy opens does not bring back what I deleted from my project', async t => {
  for (let end of ['', '.log']) {
    let r = room(t)
    let ada = r.join('ada'), ben = r.join('ben')
    await ben.note('<p>Theirs</p>'); await r.settle()
    await ada.cmd('note.delete', [ada.tropy.notes()[0].id]); await r.settle()
    assert.deepEqual(ada.notes(), [])
    let { readFileSync } = fs
    fs.readFileSync = (from, ...rest) => {
      if (from === path.join(r.dir, `ada.state${end}`)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      return readFileSync(from, ...rest)
    }
    let opened = true
    try { ada.restart() } catch (err) { assert.match(err.message, /EBUSY/); opened = false } finally { fs.readFileSync = readFileSync }
    if (!opened) ada.restart() // as FolderRoom does at the next look
    await r.settle()
    assert.deepEqual(ada.notes(), [], `ada.state${end}`)
  }
})

const MINUTE = 60000

/** Everything `p` has now was last changed so many minutes ago. */
function age(p, minutes) {
  let at = new Date(Date.now() - minutes * MINUTE), s = p.tropy.state()
  let old = things => Object.fromEntries(Object.entries(things).map(([id, x]) => [id, x.created > at || !x.created ? { ...x, created: at, modified: at } : x]))
  p.tropy.replace({ ...s, ...Object.fromEntries(['items', 'photos', 'notes', 'selections'].map(name => [name, old(s[name])])) })
}
const idOf = (p, text) => p.tropy.notes().find(q => q.text.startsWith(text)).id
const forget = (p, text) => p.cmd('note.delete', [idOf(p, text)])
const draw = p => p.cmd('selection.create', { photo: p.photo(), x: 1, y: 1, width: 9, height: 9, angle: 0 })

/** Ada takes back what came last, a note or a region with a note, and Ben's Tropy is killed at the `n`th thing of the round that takes it away. */
async function takenBack(t, n, kind, before = async () => {}) {
  let r = room(t), ada = r.join('ada'), ben = r.join('ben')
  await ben.note('<p>mine</p>'); await ben.note('<p>given up</p>'); await r.settle(); age(ben, 9)
  let backup = ben.tropy.state()
  await before(ada, ben, r)
  if (kind === 'region') await draw(ada)
  let region = Object.keys(ada.tropy.state().selections)[0]
  await ada.cmd('note.create', { text: '<p>newest</p>', photo: ada.photo(), ...(region ? { selection: Number(region) } : {}) })
  await r.settle()
  if (region) await ada.cmd('selection.delete', { photo: ada.photo(), selections: [Number(region)] }); else await forget(ada, 'newest')
  await ada.round()
  let more = n && await killed(ben, n)
  return { r, ada, ben, backup, more }
}

test('killed in a round that takes away the newest region and makes another, both with a note: that is no backup', async t => {
  let bad = [], moments = 0
  for (let n = 1, more = true; more; n++) {
    let r = room(t), ada = r.join('ada'), ben = r.join('ben')
    await r.settle(); age(ben, 9)
    let drawn = async text => {
      await draw(ada)
      let id = Math.max(...Object.keys(ada.tropy.state().selections))
      await ada.cmd('note.create', { text: `<p>${text}</p>`, photo: ada.photo(), selection: id })
      return id
    }
    let old = await drawn('old'); await r.settle()
    await ada.cmd('selection.delete', { photo: ada.photo(), selections: [old] })
    await drawn('new'); await ada.round()
    more = await killed(ben, n)
    if (more) moments++
    if (ben.sync.old) bad.push(n)
    await r.settle()
    assert.equal(ben.tropy.state().photos[ben.photo()].selections.length, 1, `killed at ${n}`)
    assert.deepEqual(ben.notes(), ['new— ada'], `killed at ${n}`)
  }
  assert.deepEqual(bad, [])
  assert.ok(moments > 4, `${moments} moments`)
})

for (let kind of ['note', 'region']) {
  test(`killed while a colleague’s deletion of the newest ${kind} came in: that is no backup, and my own deletions stay`, async t => {
    let bad = []
    for (let n = 1, more = true; more; n++) {
      let k = await takenBack(t, n, kind)
      ;({ more } = k)
      if (k.ben.sync.old) bad.push(n)
      await forget(k.ben, 'mine'); await k.r.settle()
      assert.ok(!k.ben.notes().includes('mine') && !k.ada.notes().some(q => /mine/.test(q)), `killed at ${n}`)
      assert.ok(!k.ben.notes().some(q => /newest/.test(q)), `killed at ${n}`)
    }
    assert.deepEqual(bad, [])
  })

  // What happened between the backup and the thing that was taken away
  let since = {
    'a note came': async (ada, ben, r) => { await ada.note('<p>later</p>'); await r.settle(); age(ben, 5) },
    'I deleted a note': async (ada, ben, r) => { await forget(ben, 'given up'); await r.settle() },
    'I edited a note': async (ada, ben, r) => { ben.rewrite('mine, edited', 'mine'); await r.settle(); age(ben, 5) }
  }
  for (let [what, before] of Object.entries(since)) {
    test(`a real backup is seen, put back after a kill at any step while the newest ${kind} was taken away: since it, ${what}`, async t => {
      for (let n = 1, more = true; more; n++) {
        let k = await takenBack(t, n, kind, before)
        ;({ more } = k)
        if (!more) break // nothing was killed: the round ended, as below
        k.ben.tropy.replace(k.backup); k.ben.restart()
        assert.equal(k.ben.sync.restored, true, `killed at ${n}`)
        await k.r.settle()
        for (let p of [k.ada, k.ben]) assert.equal(p.notes().some(q => /later/.test(q)), what === 'a note came', `killed at ${n}`)
      }
    })
  }

  test(`a real backup is seen after a clean close, too: the newest ${kind} was taken away before`, async t => {
    let k = await takenBack(t, 0, kind, since['a note came'])
    await k.ben.round(); k.ben.sync.close(); k.ben.restart()
    assert.equal(k.ben.sync.restored, false)
    k.ben.tropy.replace(k.backup); k.ben.restart()
    assert.equal(k.ben.sync.restored, true)
    await k.r.settle()
    assert.ok(k.ben.notes().includes('later— ada'))
  })
}
