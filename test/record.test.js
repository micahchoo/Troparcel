'use strict'

/** The record of what was agreed: whatever stops a save, load() gives something that was saved. */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { Record } = require('../src/folder-room/record')

const MB = 1 << 20

function place(t) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-record-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let file = path.join(dir, 'rooms', 'x.json')
  return { file, log: `${file}.log` }
}
const plain = saved => saved && JSON.parse(JSON.stringify({ ...saved, known: Object.fromEntries([...saved.known].sort()) }))
const read = file => plain(new Record(file).load())
const bytes = file => fs.existsSync(file) ? fs.readFileSync(file) : null
const put = (file, body) => body === null ? fs.rmSync(file, { force: true }) : fs.writeFileSync(file, body)
const note = (html, at = 1) => ({ by: 'ada', at, v: { on: 'p:c1', html }, seen: html })

/** Saves of every sort. After each: what was saved, and both files. */
function history(file, record = new Record(file)) {
  record.load()
  let known = new Map([['note a', note('<p>A</p>')], ['note b', note('<p>B</p>')]])
  let rest = { pins: [], revs: [['ada', { rev: 1 }]], latest: 1 }
  let states = []
  let save = () => {
    record.save(known, rest)
    states.push({ saved: plain({ ...rest, known }), whole: bytes(file), log: bytes(`${file}.log`) })
  }
  save()
  known = new Map(known).set('note a', note('<p>Æsop’s 手紙</p>', 2)); save()
  known = new Map(known); known.delete('note b'); known.set('note c', note('line\nbreak')); save()
  rest = { ...rest, revs: [['ada', { rev: 2 }]], latest: 5 }; save()
  known = new Map(known).set('note b', note('<p>B again</p>')); rest = { ...rest, latest: 6 }; save()
  return { record, known, rest, states }
}

test('a small change does not write the whole record, and no change writes nothing', t => {
  let { file, log } = place(t)
  let { record, known, rest, states } = history(file)
  for (let s of states) assert.deepEqual(s.whole, states[0].whole)
  let before = fs.statSync(log).mtimeMs
  record.save(new Map([...known].map(([key, k]) => [key, { ...k }])), { ...rest })
  assert.equal(fs.statSync(log).mtimeMs, before)
  assert.deepEqual(read(file), states.at(-1).saved)
})

test('a log cut at any byte, or with any byte spoiled, gives the last save before that', t => {
  let { file, log } = place(t)
  let { states } = history(file)
  let whole = states.at(-1).whole
  let full = states.at(-1).log
  let ends = states.map(s => s.log ? s.log.length : 0)
  let savedBy = n => states[ends.findLastIndex(end => end <= n)].saved
  for (let n = 0; n <= full.length; n++) {
    let zeros = Buffer.concat([full.subarray(0, n), Buffer.alloc(full.length - n)]) // as a power cut may leave it
    let flipped = Buffer.from(full)
    if (n < full.length) flipped[n] ^= 1
    for (let [what, body] of Object.entries({ cut: full.subarray(0, n), zeros, flipped })) {
      put(file, whole); put(log, body)
      let record = new Record(file)
      let saved = record.load()
      // Cut just before its newline, a line is all there.
      let lineIsThere = ends.includes(n + 1) && what === 'cut'
      assert.deepEqual(plain(saved), n === full.length ? states.at(-1).saved : savedBy(lineIsThere ? n + 1 : n), `${what} at ${n}`)
      if (n % 9 && !lineIsThere) continue // each of these goes to the disk itself, and that is slow
      saved.known.set('note z', note('later'))
      let { known, ...rest } = saved
      record.save(known, rest)
      assert.deepEqual(read(file), plain(saved), `saved again after ${what} at ${n}`)
    }
  }
})

test('stopped anywhere while a new whole record is written, or at the first line after it, nothing is mixed', t => {
  let { file, log } = place(t)
  let { record, known, rest, states } = history(file)
  let old = states.at(-1)
  known = new Map(known).set('note big', note('x'.repeat(MB)))
  record.save(known, rest)
  let folded = bytes(file)
  let foldedState = plain({ ...rest, known })
  assert.notDeepEqual(folded, old.whole)

  put(file, old.whole); put(log, old.log); put(`${file}.tmp`, folded.subarray(0, 5000))
  assert.deepEqual(read(file), old.saved, 'before the rename')
  put(file, folded)
  assert.deepEqual(read(file), foldedState, 'after the rename, beside the old log')

  record = new Record(file)
  known = record.load().known.set('note a', note('after'))
  record.save(known, rest)
  let first = bytes(log)
  assert.ok(first.length < 1000, 'the old log is gone')
  for (let n = 0; n < first.length - 1; n += 7) {
    put(log, first.subarray(0, n))
    assert.deepEqual(read(file), foldedState, `first line cut at ${n}`)
  }
  put(log, first)
  assert.deepEqual(read(file), plain({ ...rest, known }))
})

test('a log that belongs to another record is not read, and does not grow into this one', t => {
  let one = place(t), two = place(t)
  let { states } = history(one.file)
  history(two.file)
  put(one.log, bytes(two.log))
  let record = new Record(one.file)
  let { known, ...rest } = record.load()
  assert.deepEqual(plain({ ...rest, known }), states[0].saved)
  known.set('note a', note('mine'))
  record.save(known, rest)
  assert.deepEqual(read(one.file), plain({ ...rest, known }))
})

test('a full disk: the save fails aloud, and the next one that works holds everything', t => {
  for (let part of [0, 10, 60]) {
    let { file } = place(t)
    let { record, known, rest, states } = history(file)
    known = new Map(known).set('note a', note('while the disk was full'))
    let write = fs.writeFileSync
    fs.writeFileSync = (to, body, options) => {
      write(to, String(body).slice(0, part), options)
      throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    }
    try {
      for (let i = 0; i < 3; i++) assert.throws(() => record.save(known, rest), /no space/)
    } finally { fs.writeFileSync = write }
    assert.deepEqual(read(file), states.at(-1).saved)
    record.save(known, rest)
    assert.deepEqual(read(file), plain({ ...rest, known }))
  }
})

test('two windows on one project: the last to save wins, whole', t => {
  // Every order of six saves by two windows, one of them large enough for a new whole record.
  for (let order = 0; order < 64; order++) {
    let { file } = place(t)
    history(file)
    let windows = [0, 1].map(() => { let record = new Record(file); let { known, ...rest } = record.load(); return { record, known, rest } })
    for (let i = 0; i < 6; i++) {
      let w = windows[order >> i & 1]
      w.known = new Map(w.known).set(`note ${order >> i & 1}`, note(i === 2 ? 'x'.repeat(MB) : `save ${i}`))
      w.record.save(w.known, w.rest)
      assert.deepEqual(read(file), plain({ ...w.rest, known: w.known }), `order ${order}, save ${i}`)
    }
  }
})

test('two windows save at the same moment: no save after that is lost', t => {
  // `other` saves just before the `n`th file change of a save, or just after it; as a line, or whole.
  let between = (n, when, work, save) => {
    let names = ['writeFileSync', 'renameSync'], count = 0, busy = false
    let real = Object.fromEntries(names.map(name => [name, fs[name]]))
    for (let name of names) fs[name] = (...args) => {
      let now = !busy && ++count === n
      busy ||= now
      if (now && when === 'before') work()
      real[name](...args)
      if (now && when === 'after') work()
      if (now) busy = false
    }
    // Both write `<file>.tmp`: one may take the other's, which then fails aloud
    let failed = false
    try { save() } catch (err) { if (err.code !== 'ENOENT') throw err; failed = true } finally { Object.assign(fs, real) }
    return { more: count >= n, failed }
  }
  let moments = 0
  for (let mine of ['small', 'x'.repeat(MB)]) for (let theirs of ['small', 'x'.repeat(MB)]) for (let when of ['before', 'after']) {
    for (let n = 1, more = true; more; n++) {
      let { file } = place(t)
      history(file)
      let [one, two] = [0, 1].map(() => { let record = new Record(file); let { known, ...rest } = record.load(); return { record, known, rest } })
      let save = (w, key, text) => { w.known = new Map(w.known).set(key, note(text)); w.record.save(w.known, w.rest) }
      let failed
      ({ more, failed } = between(n, when, () => save(two, 'note two', theirs), () => save(one, 'note one', mine)))
      if (more) moments++
      let [mineNow, theirsNow] = [one, two].map(w => plain({ ...w.rest, known: w.known }))
      let now = read(file)
      if (when === 'before' && !failed) assert.deepEqual(now, mineNow, `${mine.length}, ${theirs.length}, before ${n}`)
      else assert.ok([mineNow, theirsNow].some(s => isDeepStrictEqual(now, s)), `${mine.length}, ${theirs.length}, ${when} ${n}: neither’s`)
      // The other window closes; this one goes on
      for (let text of ['later', 'later still']) {
        save(one, 'note one', text)
        assert.deepEqual(read(file), plain({ ...one.rest, known: one.known }), `${mine.length}, ${theirs.length}, ${when} ${n}: ${text}`)
      }
    }
  }
  assert.ok(moments >= 12, `${moments} moments`)
})

test('two windows, where the disk’s clock and file numbers show no change: the last to save still wins', t => {
  let { statSync } = fs
  t.mock.method(fs, 'statSync', (...args) => Object.assign(statSync(...args), { mtimeMs: 0, ino: 0 }))
  for (let order = 0; order < 64; order++) {
    let { file } = place(t)
    history(file)
    let windows = [0, 1].map(() => { let record = new Record(file); let { known, ...rest } = record.load(); return { record, known, rest } })
    for (let i = 0; i < 6; i++) {
      let who = order >> i & 1, w = windows[who]
      w.known = new Map(w.known).set(`note ${who}`, note(`save ${i}`)) // every save has the same size
      w.record.save(w.known, w.rest)
      assert.deepEqual(read(file), plain({ ...w.rest, known: w.known }), `order ${order}, save ${i}`)
    }
  }
})

test('a record that cannot be read just now is not taken for a new or an older one', t => {
  let { file, log } = place(t)
  let { states } = history(file)
  for (let locked of [file, log]) {
    let { readFileSync } = fs
    fs.readFileSync = (from, ...rest) => {
      if (from === locked) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      return readFileSync(from, ...rest)
    }
    try { assert.throws(() => new Record(file).load(), /cannot be read.*EBUSY/) } finally { fs.readFileSync = readFileSync }
    assert.deepEqual(read(file), states.at(-1).saved)
  }
})

test('a power cut just after a new whole record: it is on the disk before it takes the old one’s place', t => {
  let { file } = place(t)
  let { record, known, rest } = history(file)
  let { writeFileSync, renameSync, fsyncSync, openSync } = fs
  let safe = new Set(), opened = new Map()
  t.mock.method(fs, 'openSync', (name, ...args) => { let fd = openSync(name, ...args); opened.set(fd, name); return fd })
  t.mock.method(fs, 'fsyncSync', fd => { fsyncSync(fd); safe.add(opened.get(fd)) })
  t.mock.method(fs, 'writeFileSync', (to, body, options) => { writeFileSync(to, body, options); if (options && options.flush) safe.add(to); else safe.delete(to) })
  t.mock.method(fs, 'renameSync', (from, to) => { renameSync(from, to); if (!safe.has(from)) writeFileSync(to, '') }) // what a power cut may leave
  known = new Map(known).set('note big', note('x'.repeat(MB)))
  record.save(known, rest)
  assert.deepEqual(read(file), plain({ ...rest, known }))
})

test('a record deleted while Tropy runs is written again', t => {
  let { file, log } = place(t)
  let { record, known, rest, states } = history(file)
  fs.rmSync(file)
  record.save(known, rest)
  assert.deepEqual(read(file), states.at(-1).saved)
  fs.rmSync(log, { force: true })
  record.save(known, rest)
  assert.deepEqual(read(file), states.at(-1).saved)
})

test('no record, or one that cannot be read, is the first time here', t => {
  let { file } = place(t)
  assert.equal(new Record(file).load(), null)
  fs.mkdirSync(path.dirname(file))
  for (let body of ['', '{"known":[', 'null', '{"known":[]}']) {
    put(file, body)
    assert.equal(new Record(file).load(), null)
  }
})

test('the log never passes 1 MB, and what is read back is right on both sides of a fold', t => {
  let { file, log } = place(t)
  let { record, known, rest } = history(file)
  let folds = 0
  for (let i = 0; i < 100; i++) {
    let before = bytes(file)
    known = new Map(known).set(`note ${i % 7}`, note(`${i} `.repeat(10000)))
    record.save(known, rest)
    if (!before.equals(bytes(file))) folds++
    assert.ok(fs.statSync(log).size <= MB)
    assert.deepEqual(read(file), plain({ ...rest, known }))
  }
  assert.ok(folds > 1 && folds < 10, `${folds} folds`)
})

test('something no longer said is forgotten', t => {
  let { file } = place(t)
  let { record, known, rest } = history(file)
  record.save(known, { ...rest, had: ['c1'] })
  assert.deepEqual(read(file).had, ['c1'])
  record.save(known, rest)
  assert.equal(read(file).had, undefined)
})

test('a value changed in place, which the record could not see, is an error', t => {
  let { file } = place(t)
  let { known } = history(file)
  assert.throws(() => { known.get('note a').at = 7 }, TypeError)
  assert.throws(() => { new Record(file).load().known.get('note a').at = 7 }, TypeError)
})
