'use strict'

/** One member splits or merges an item that others have as it was. Their fields, tags and lists are about different things until both group the photos alike. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { fakeTropy, seedItem } = require('../harness/fake-tropy')
const { room, TITLE, type } = require('../harness/room')
const { pack, unpack } = require('../../src/folder-room/member-file')
const { Signer } = require('../../src/folder-room/keys')
const { FolderRoom } = require('../../src/folder-room/room')

const PHOTOS = {
  'single photos': ['a', 'b', 'c'],
  'the pages of a PDF': ['a', 'a.1', 'a.2']
}

/**
 * Members whose items are found by their photos: `m.title('b', 'B')` titles the
 * item that holds photo b, however the photos are grouped by then.
 */
function group(t) {
  let r = room(t)
  let join = (me, items, { folder = 'room' } = {}) => {
    let tropy = fakeTropy()
    items.forEach((photos, i) => {
      let { photos: ids } = seedItem(tropy, { id: i + 1, photos: photos.map(p => p.split('.')[0]) })
      let s = tropy.state()
      tropy.replace({ ...s, photos: { ...s.photos, ...Object.fromEntries(ids.map((id, j) => [id, { ...s.photos[id], page: Number(photos[j].split('.')[1] || 0), filename: `${photos[j]}.jpg` }])) } })
    })
    let m = r.join(me, [], { folder, tropy })
    let s = () => tropy.state()
    let nameOf = p => s().photos[p].checksum + (s().photos[p].page ? `.${s().photos[p].page}` : '')
    let photo = name => Number(Object.keys(s().photos).find(p => nameOf(p) === name))
    let item = name => s().items[s().photos[photo(name)].item]
    let byName = (slice, name) => Object.values(s()[slice]).find(x => x.name === name)
    return Object.assign(m, {
      item,
      title: (on, text) => m.cmd('metadata.save', { ids: [item(on).id], data: { [TITLE]: { text, type } } }),
      tag: (on, name) => byName('tags', name) ? m.cmd('item.tag.create', { id: [item(on).id], tags: [byName('tags', name).id] }) : m.cmd('tag.create', { name, items: [item(on).id] }),
      untag: (on, name) => m.cmd('item.tag.delete', { id: [item(on).id], tags: [byName('tags', name).id] }),
      async list(on, name) {
        if (!byName('lists', name)) await m.cmd('list.create', { name, parent: 0 })
        await m.cmd('list.item.add', { id: byName('lists', name).id, items: [item(on).id] })
      },
      note: (on, text) => m.cmd('note.create', { text: `<p>${text}</p>`, photo: photo(on) }),
      /** split() and merge() return what undoes them, as Tropy's Undo does. */
      async split(on) {
        let was = item(on), before = new Set(Object.keys(s().items))
        await m.cmd('item.explode', { id: was.id })
        let items = Object.keys(s().items).filter(i => !before.has(i)).map(Number)
        return () => m.cmd('item.implode', { item: was, items })
      },
      async merge(...on) {
        let [was, ...others] = [...new Set(on.map(item))], { id, ...data } = s().metadata[was.id] || {}
        await m.cmd('item.merge', [was.id, ...others.map(i => i.id)])
        return () => m.cmd('item.split', { item: was, items: others, data })
      },
      /** What each item says: { 'a+b': 'Title | tags | lists' }. */
      see() {
        let items = Object.values(s().items).filter(i => i.photos.length && i.photos.every(p => s().photos[p].item === i.id))
        let all = (slice, ids) => ids.map(x => s()[slice][x].name).sort().join(' ')
        return Object.fromEntries(items.map(i => [
          i.photos.map(nameOf).sort().join('+'),
          [(s().metadata[i.id] || {})[TITLE]?.text || '', all('tags', i.tags), all('lists', i.lists)].join(' | ').replace(/[ |]+$/, '')
        ]).sort())
      },
      says: on => Object.entries(m.see()).find(([k]) => k.split('+').includes(on))[1],
      page: () => FolderRoom.prototype.listRegrouped.call({ sync: m.sync, store: tropy.store, titleOf: FolderRoom.prototype.titleOf }),
      file: () => path.join(r.dir, folder, m.sync.folder.own),
      copies: () => { try { return fs.readFileSync(path.join(r.dir, `${me}.state.copies`), 'utf8').trim().split('\n').map(l => JSON.parse(l)) } catch { return [] } }
    })
  }
  return { ...r, join }
}

const WHOLE = 'Whole | t0 | l0'
/** Ada's item of three photos, with a title, a tag and a list, and the others who have it too. */
async function shared(t, [a, b, c], ...others) {
  let r = group(t)
  let ada = r.join('ada', [[a, b, c]])
  await ada.title(a, 'Whole'); await ada.tag(a, 't0'); await ada.list(a, 'l0')
  let rest = others.map(n => r.join(n, [[a, b, c]]))
  await r.settle()
  for (let m of rest) assert.deepEqual(Object.values(m.see()), [WHOLE])
  return [r, ada, ...rest]
}

for (let [what, [a, b, c]] of Object.entries(PHOTOS)) {
  for (let between of [true, false]) {
    test(`${what}, split${between ? '' : ' and edited in one round'}: a part's title, tag and list stay with those who have the part, and the whole's with the others`, async t => {
      let [r, ada, ben] = await shared(t, [a, b, c], 'ben')
      await ada.split(a)
      if (between) {
        await r.settle()
        assert.deepEqual([ada.see(), ben.see()], [{ [a]: WHOLE, [b]: WHOLE, [c]: WHOLE }, { [[a, b, c].join('+')]: WHOLE }])
      }
      for (let [i, p] of [a, b, c].entries()) { await ada.title(p, `Part ${i}`); await ada.tag(p, `t${i + 1}`); await ada.list(p, `l${i + 1}`); await ada.note(p, `on ${i}`) }
      await ada.untag(a, 't0')
      let parts = { [a]: 'Part 0 | t1 | l0 l1', [b]: 'Part 1 | t0 t2 | l0 l2', [c]: 'Part 2 | t0 t3 | l0 l3' }
      await r.settle()
      assert.deepEqual([ada.see(), Object.values(ben.see())], [parts, [WHOLE]])
      assert.deepEqual(ben.notes(), ['on 0— ada', 'on 1— ada', 'on 2— ada'])

      await ben.title(a, 'Whole, by ben'); await ben.tag(a, 'tb'); await ben.untag(a, 't0'); await ben.note(b, 'by ben')
      await r.settle()
      assert.deepEqual([ada.see(), Object.values(ben.see())], [parts, ['Whole, by ben | tb | l0']])
      assert.ok(ada.notes().includes('by ben— ben'))
      assert.deepEqual([ada, ben].map(m => m.sync.differences), [[], []])
    })
  }
}

test('merged: the title, tags and lists of the merged item and those of the single ones stay apart', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b'], ['c']]), ben = r.join('ben', [['a'], ['b'], ['c']])
  for (let p of ['a', 'b', 'c']) { await ada.title(p, `Item ${p}`); await ada.tag(p, `t${p}`); await ada.list(p, `l${p}`) }
  await r.settle()
  let single = { a: 'Item a | ta | la', b: 'Item b | tb | lb', c: 'Item c | tc | lc' }
  assert.deepEqual(ben.see(), single)
  await ada.merge('a', 'b', 'c'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b+c': 'Item a | ta tb tc | la' }, single])
  await ada.title('a', 'All three'); await ada.tag('a', 'both'); await ada.untag('a', 'ta'); await r.settle()
  await ben.title('c', 'C, by ben'); await ben.untag('b', 'tb'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b+c': 'All three | both tb tc | la' }, { ...single, b: 'Item b |  | lb', c: 'C, by ben | tc | lc' }])
  assert.deepEqual([...ada.copies(), ...ben.copies()], [], 'nothing was replaced')
})

for (let titles of [1, 2]) {
  test(`single photos shared before the colleague’s item of all three was seen, ${titles} with a title: ${titles > 1 ? 'nothing goes over' : 'a limit, until that item is seen'}`, async t => {
    let r = group(t)
    fs.mkdirSync(path.join(r.dir, 'away'))
    let ada = r.join('ada', [['a', 'b', 'c']]), ben = r.join('ben', [['a'], ['b'], ['c']], { folder: 'away' })
    let carry = (from, to) => fs.copyFileSync(from.file(), path.join(r.dir, to, path.basename(from.file())))
    await ada.tag('a', 't0'); await ada.round()
    for (let p of ['b', 'c'].slice(0, titles)) await ben.title(p, `Item ${p}`)
    await ben.round(); carry(ben, 'room'); await ada.round()
    let had = ada.see()
    assert.deepEqual(had, { 'a+b+c': titles > 1 ? ' | t0' : 'Item b | t0' })
    carry(ada, 'away'); await ben.round()
    assert.deepEqual({ ...unpack(fs.readFileSync(ben.file())).data.items }, { a: ['a'], b: ['b'], c: ['c'] })
    await ben.title('b', 'Later'); await ben.round(); carry(ben, 'room'); await ada.round()
    assert.deepEqual([ada.see(), ben.see()], [had, { a: '', b: 'Later', c: titles > 1 ? 'Item c' : '' }])
  })
}

for (let lost of [false, true]) {
  test(`two members have the parts and two the whole: nothing passes through any of them${lost ? ', also after they lost their record' : ''}`, async t => {
    let [r, ada, ben, cyn, dov] = await shared(t, ['a', 'b', 'c'], 'ben', 'cyn', 'dov')
    await ada.split('a'); await cyn.split('a'); await r.settle()
    for (let p of ['a', 'b', 'c']) { await ada.title(p, `Part ${p}`); await ada.tag(p, `t${p}`) }
    await r.settle()
    await dov.title('a', 'Whole, by dov'); await dov.tag('a', 'td'); await r.settle()
    if (lost) {
      for (let m of [cyn, dov]) { fs.rmSync(path.join(r.dir, `${m.me}.state`)); m.restart() }
      await r.settle()
    }
    let see = () => [ada, cyn, ben, dov].map(m => m.see())
    let parts = { a: 'Part a | t0 ta | l0', b: 'Part b | t0 tb | l0', c: 'Part c | t0 tc | l0' }, whole = { 'a+b+c': 'Whole, by dov | t0 td | l0' }
    assert.deepEqual(see(), [parts, parts, whole, whole])
    await cyn.title('b', 'Part b, by cyn'); await ben.title('a', 'Whole, by ben'); await cyn.untag('c', 't0'); await r.settle()
    parts = { ...parts, b: 'Part b, by cyn | t0 tb | l0', c: 'Part c | tc | l0' }
    whole = { 'a+b+c': 'Whole, by ben | t0 td | l0' }
    assert.deepEqual(see(), [parts, parts, whole, whole])
  })
}

test('the other splits too: what was typed on the parts arrives, and untouched copies replace nothing', async t => {
  let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
  await ada.split('a')
  for (let p of ['a', 'b']) await ada.title(p, `Part ${p}`)
  await ada.untag('b', 't0'); await ada.tag('c', 'tc')
  await r.settle()
  await ben.split('a'); await r.settle()
  let parts = { a: 'Part a | t0 | l0', b: 'Part b |  | l0', c: 'Whole | t0 tc | l0' }
  assert.deepEqual([ada.see(), ben.see()], [parts, parts])
  assert.deepEqual([ada.sync.differences, ben.sync.differences], [[], []])
  await ben.title('c', 'Part c, by ben'); await r.settle()
  assert.equal(ada.says('c'), 'Part c, by ben | t0 tc | l0')
})

test('a title typed on a part stays, however often the other edited the whole before splitting it too', async t => {
  let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
  await ada.split('a'); await ada.title('b', 'Part b'); await r.settle()
  for (let n of [2, 3, 4]) { await ben.title('a', `Whole, ${n}`); await r.settle() }
  await ben.split('a'); await r.settle()
  assert.deepEqual([ada, ben].map(m => m.says('b')), ['Part b | t0 | l0', 'Part b | t0 | l0'])
  // Two copies that nobody typed, of an older and a newer title of the whole: the two are asked
  assert.deepEqual([ada, ben].map(m => m.sync.differences.map(d => [d.mine, d.theirs])), [[['Whole', 'Whole, 4']], [['Whole, 4', 'Whole']]])
})

test('a limit: a tag taken off the whole, while the other had it split, comes back on the later parts when both have it split', async t => {
  let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
  await ada.split('a'); await r.settle()
  await ben.untag('a', 't0'); await r.settle()
  await ben.split('a'); await r.settle()
  // Two copies nobody typed, one with the tag and one without: adding beats removing
  let parts = { a: 'Whole |  | l0', b: WHOLE, c: WHOLE }
  assert.deepEqual([ada.see(), ben.see()], [parts, parts])
})

test('both merge: sharing goes on, and the title typed last wins', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  for (let p of ['a', 'b']) { await ada.title(p, `Item ${p}`); await ada.tag(p, `t${p}`) }
  await ada.title('b', 'Item b again'); await r.settle()
  await ada.merge('a', 'b'); await r.settle()
  for (let n of [1, 2, 3]) { await ada.title('a', `All, ${n}`); await r.settle() }
  await ben.title('b', 'B, typed last'); await r.settle()
  await ben.merge('b', 'a'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b': 'B, typed last | ta tb' }, { 'a+b': 'B, typed last | ta tb' }])
  await ada.untag('a', 'tb'); await r.settle()
  assert.equal(ben.says('a'), 'B, typed last | ta')
})

test('each merges the same two items the other way round: they differ, and are asked', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  await ada.title('a', 'A, by ada'); await ben.title('b', 'B, by ben'); await r.settle()
  await ada.merge('b', 'a'); await ben.merge('a', 'b'); await r.settle()
  assert.deepEqual([ada, ben].map(m => m.sync.differences.length), [1, 1])
  await ada.sync.settle(ada.sync.differences[0], 'mine'); await r.settle()
  assert.deepEqual([ada.see(), ben.see(), ben.sync.differences], [{ 'a+b': 'B, by ben' }, { 'a+b': 'B, by ben' }, []])
})

test('an author who merges two items and splits them again still ends as the others are', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  await ben.title('a', 'A'); for (let n of [1, 2, 3]) { await ben.title('b', `B, ${n}`); await r.settle() }
  await ben.merge('a', 'b'); await r.settle()
  await ben.split('a'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ a: 'A', b: 'B, 3' }, { a: 'A', b: 'B, 3' }])
})

test('a tag that was taken off one item, and put on the one it is merged with before all knew, is on or off for everyone', async t => {
  let r = group(t)
  let [ada, ben, cyn] = ['ada', 'ben', 'cyn'].map(n => r.join(n, [['a'], ['b']]))
  await ada.tag('a', 'g'); await r.settle()
  for (let k = 0; k < 2; k++) { await cyn.untag('a', 'g'); await r.settle(); if (!k) { await cyn.tag('a', 'g'); await r.settle() } }
  await ada.tag('b', 'g'); await ada.round(); await cyn.round()
  await ada.untag('b', 'g'); await ada.round(); await ada.tag('b', 'g'); await ada.round()
  for (let m of [ada, ben, cyn]) await m.merge('a', 'b')
  await r.settle()
  assert.deepEqual([ben.see(), cyn.see()], [ada.see(), ada.see()])
})

test('a title goes to a colleague’s item though its author merged it away under a file name', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  for (let m of [ada, ben]) { let s = m.tropy.state(); m.tropy.replace({ ...s, metadata: { ...s.metadata, 2: { id: 2, [TITLE]: { text: 'b', type } } } }) }
  await ben.title('a', 'Typed'); await r.settle()
  await ada.merge('a', 'b'); await ben.merge('b', 'a'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b': 'Typed' }, { 'a+b': 'Typed' }])
})

test('untouched, a merged item takes what was typed on a colleague’s', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  await ben.title('a', 'Item a'); for (let n of [1, 2, 3]) { await ben.title('b', `Item b, ${n}`); await r.settle() }
  await ada.merge('a', 'b'); await ada.title('a', 'Both'); await r.settle()
  await ben.merge('a', 'b'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b': 'Both' }, { 'a+b': 'Both' }])
})

test('a title Tropy made from a file name is nobody’s edit after a merge', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  for (let m of [ada, ben]) { let s = m.tropy.state(); m.tropy.replace({ ...s, metadata: { ...s.metadata, 1: { id: 1, [TITLE]: { text: 'a', type } } } }) }
  await ada.title('b', 'Item b'); await r.settle()
  for (let m of [ada, ben]) await m.merge('a', 'b')
  await ben.title('a', 'Both'); await ada.round(); await r.settle()
  assert.deepEqual([ada.see(), ben.see(), ada.sync.differences], [{ 'a+b': 'Both' }, { 'a+b': 'Both' }, []])
})

test('a typed title wins over the file name of the item it was merged into', async t => {
  let r = group(t)
  let ada = r.join('ada', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']])
  for (let m of [ada, ben]) { let s = m.tropy.state(); m.tropy.replace({ ...s, metadata: { ...s.metadata, 2: { id: 2, [TITLE]: { text: 'b', type } } } }) }
  await ada.title('a', 'Typed'); await r.settle()
  await ada.merge('a', 'b'); await ben.merge('b', 'a'); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b': 'Typed' }, { 'a+b': 'Typed' }])
})

test('a split that is undone: the later title of the whole arrives, and an older one does not', async t => {
  let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
  let undo = await ada.split('a'); await ada.title('b', 'Part b'); await r.settle()
  await ben.title('a', 'Whole, by ben'); await ben.untag('a', 't0'); await r.settle()
  await undo(); await r.settle()
  let whole = { 'a+b+c': 'Whole, by ben |  | l0' }
  assert.deepEqual([ada.see(), ben.see()], [whole, whole])

  undo = await ada.split('a'); await r.settle()
  await ben.title('a', 'Older'); await r.settle()
  await ada.title('a', 'Newer'); await r.settle(); await undo(); await r.settle()
  assert.deepEqual([ada.says('a'), ben.says('a')], ['Newer |  | l0', 'Newer |  | l0'])
})

test('a limit: a merge is undone after a colleague gave a part another title: the two are asked, and what they choose is everyone’s', async t => {
  let r = group(t)
  let zoe = r.join('zoe', [['a'], ['b']]), ben = r.join('ben', [['a'], ['b']]), cyn = r.join('cyn', [['a'], ['b']])
  for (let p of ['a', 'b']) { await zoe.title(p, `Item ${p}`); await zoe.tag(p, `t${p}`) }
  await r.settle()
  let undo = await zoe.merge('a', 'b'); await r.settle()
  await ben.title('b', 'B, by ben'); await ben.untag('a', 'ta'); await r.settle()
  await undo(); await r.settle()
  assert.deepEqual([zoe, ben].map(m => m.sync.differences.map(d => [d.mine, d.theirs])), [[['Item b', 'B, by ben']], [['B, by ben', 'Item b']]])
  await ben.sync.settle(ben.sync.differences[0], 'mine'); await r.settle()
  assert.deepEqual([zoe, ben, cyn].map(m => m.sync.differences), [[], [], []])
  let all = { a: 'Item a', b: 'B, by ben | tb' }
  assert.deepEqual([zoe.see(), ben.see(), cyn.see()], [all, all, all])
})

for (let titles of [1, 2]) {
  test(`a member with 7.0.0 splits, and titles ${titles === 1 ? 'one part: a limit, it still goes to the whole' : 'two parts: they stay off the whole'}`, async t => {
    let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
    await ada.split('a')
    for (let more of ['', ' again']) {
      for (let p of ['b', 'c'].slice(0, titles)) await ada.title(p, `Part ${p}${more}`)
      await ada.round()
    }
    // As 7.0.0 writes it: no photo that is alone is named, and an untouched copy is not told from one typed
    let { data } = unpack(fs.readFileSync(ada.file()))
    let entries = Object.fromEntries(Object.entries(data.entries).filter(([key]) => titles > 1 || !/ i:/.test(key) || /^field i:b/.test(key)))
    let { bytes } = await pack({ ...data, rev: data.rev + 1, items: {}, entries }, Signer.load(path.join(r.dir, 'keys'), 'ada'))
    fs.writeFileSync(ada.file(), bytes)
    await ben.round()
    assert.equal(ben.says('a'), titles === 1 ? 'Part b again | t0 | l0' : WHOLE)
  })
}

test('the page names the item and who groups it otherwise, until all group it alike', async t => {
  let [r, ada, ben, cyn] = await shared(t, ['a', 'b', 'c'], 'ben', 'cyn')
  assert.deepEqual(ben.page(), { count: 0, examples: [] })
  await ada.split('a'); await ada.title('b', 'Part b'); await r.settle()
  assert.deepEqual(ben.page(), { count: 1, examples: [{ title: 'Whole', people: ['ada'] }] })
  assert.deepEqual(ada.page(), { count: 3, examples: ['Whole', 'Part b', 'Whole'].map(title => ({ title, people: ['ben', 'cyn'] })) })
  await ben.split('a'); await r.settle()
  assert.deepEqual(ben.page().examples.map(e => e.people), [['cyn'], ['cyn'], ['cyn']])
  await cyn.split('a'); await r.settle()
  assert.deepEqual([ada, ben, cyn].map(m => m.page().count), [0, 0, 0])
})

test('the photo that names an item is removed: the item keeps what is known of it', async t => {
  let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
  await ben.title('a', 'Whole, 2'); await r.settle()
  let s = ada.tropy.state(), { id, photos: [first, ...rest] } = ada.item('a'), { [first]: gone, ...photos } = s.photos
  ada.tropy.replace({ ...s, photos, items: { ...s.items, [id]: { ...s.items[id], photos: rest } } })
  await ada.round()
  assert.deepEqual(Object.keys(unpack(fs.readFileSync(ada.file())).data.entries).filter(k => k.startsWith('field')), [], 'the title is ben’s')
  await ben.title('b', 'Whole, 3'); await r.settle()
  assert.deepEqual([ada.says('b'), ada.sync.differences], ['Whole, 3 | t0 | l0', []])
})

test('a project put back from before a split: what my file held of the parts is copied first, once', async t => {
  let [r, ada, ben] = await shared(t, ['a', 'b', 'c'], 'ben')
  let before = ada.tropy.state()
  await ada.split('a'); for (let p of ['a', 'b', 'c']) await ada.title(p, `Part ${p}`)
  await ada.round()
  ada.tropy.replace(before)
  fs.rmSync(path.join(r.dir, 'ada.state'))
  ada.restart(); await r.settle()
  assert.deepEqual([ada.see(), ben.see()], [{ 'a+b+c': WHOLE }, { 'a+b+c': WHOLE }])
  assert.deepEqual(ada.copies().filter(c => c.kind === 'field').map(c => c.was.text).sort(), ['Part a', 'Part b', 'Part c'])
})

test('a tag goes on for one and off for another while each reads an older file of the other: on or off for both', async t => {
  let r = group(t)
  for (let n of ['ada', 'ben']) fs.mkdirSync(path.join(r.dir, n))
  let [ada, ben] = ['ada', 'ben'].map(n => r.join(n, [['a'], ['b', 'c']], { folder: n }))
  let send = (p, to) => fs.copyFileSync(p.file(), path.join(r.dir, to.me, path.basename(p.file())))
  await ada.round(); send(ada, ben)
  await ben.split('b'); await ben.tag('b', 'g'); await ben.round(); send(ben, ada)
  await ben.untag('b', 'g'); await ben.round()
  await ada.tag('b', 'g'); await ada.round(); await ada.split('b'); await ada.round(); send(ada, ben)
  send(ben, ada); await ben.round() // ben takes ada's “on”, and says his “off” no more
  await ada.merge('a', 'b'); await ada.round(); await ada.split('a'); await ada.round() // and ada takes his “off”
  for (let k = 0; k < 4; k++) for (let [p, to] of [[ada, ben], [ben, ada]]) { await p.round(); send(p, to) }
  assert.deepEqual(ben.see(), ada.see())
})

// What it can mean that a member's file does not say what I know from them
const REGROUPED = {
  'an item of two photos': async () => {},
  'items that were split': async (r, people) => { for (let p of people) await p.split('a'); await r.settle() },
  'items that were merged': async (r, people) => { for (let p of people) { await p.split('a'); await p.merge('a', 'b') } await r.settle() }
}
for (let [what, regroup] of Object.entries(REGROUPED)) {
  let start = async (t, ...names) => {
    let r = group(t)
    let people = names.map(n => r.join(n, [['a', 'b']]))
    await regroup(r, people)
    return [r, ...people]
  }

  test(`${what}: an author’s file is missing, damaged or older for a while, and nothing changes`, async t => {
    let [r, ada, ben, cyn] = await start(t, 'ada', 'ben', 'cyn')
    await ada.title('a', 'First'); await ada.tag('a', 'g0'); await ada.note('a', 'Mine'); await r.settle()
    let older = fs.readFileSync(ada.file())
    await ada.title('a', 'Second'); await ada.untag('a', 'g0'); await ada.tag('a', 'g1'); await r.settle()
    let file = fs.readFileSync(ada.file()), before = ada.see()
    assert.equal(ada.says('a'), 'Second | g1')
    let states = { missing: null, 'half copied': file.subarray(0, file.length / 2), damaged: Buffer.from('not a file'), older }
    for (let [state, bytes] of Object.entries(states)) {
      if (bytes) fs.writeFileSync(ada.file(), bytes)
      else fs.rmSync(ada.file())
      for (let k = 0; k < 3; k++) for (let p of [ben, cyn]) await p.round()
      for (let p of [ben, cyn]) p.restart()
      for (let p of [ben, cyn]) await p.round()
      assert.deepEqual([ben.see(), cyn.see()], [before, before], state)
      fs.writeFileSync(ada.file(), file); await r.settle()
      for (let p of [ada, ben, cyn]) assert.deepEqual([p.see(), p.notes().length, p.sync.differences], [before, 1, []], `after ${state}: ${p.me}`)
    }
  })

  for (let shareDeletions of [true, false]) {
    test(`${what}: what is taken off on purpose stays off, also for who was away (deletions are ${shareDeletions ? '' : 'not '}shared)`, async t => {
      for (let first of ['ada', 'ben']) { // whose file reaches cyn first
        let r = group(t), names = ['ada', 'ben', 'cyn']
        for (let n of names) fs.mkdirSync(path.join(r.dir, n))
        let [ada, ben, cyn] = names.map(n => r.join(n, [['a', 'b']], { folder: n })), all = [ada, ben, cyn]
        ben.sync.shareDeletions = shareDeletions
        let send = (p, to) => fs.copyFileSync(p.file(), path.join(r.dir, to.me, path.basename(p.file())))
        let quiet = async (people = all) => { for (let k = 0; k < 4; k++) for (let p of people) { await p.round(); for (let to of people) if (to !== p) send(p, to) } }
        await quiet(); await regroup({ settle: quiet }, all)
        await ada.title('a', 'Old'); await ada.tag('a', 'g'); await quiet()
        await ben.title('a', ''); await ben.untag('a', 'g'); await quiet([ada, ben])
        for (let p of first === 'ada' ? [ada, ben] : [ben, ada]) { send(p, cyn); await cyn.round(); send(cyn, ada); send(cyn, ben); await ada.round(); await ben.round() }
        await quiet()
        let others = shareDeletions ? '' : ' | g'
        assert.deepEqual(all.map(p => p.says('a')), [others, '', others], `${first} first`)
        assert.deepEqual(all.flatMap(p => p.sync.differences), [])
        fs.rmSync(r.dir, { recursive: true })
      }
    })
  }

  for (let lost of [false, true]) {
    test(`${what}: a project put back from a backup${lost ? ', its record lost,' : ''} replaces nothing newer`, async t => {
      let [r, ada, ben, cyn] = await start(t, 'ada', 'ben', 'cyn')
      await ada.title('a', 'Old'); await ada.tag('a', 'g0'); await r.settle()
      let backup = structuredClone(ada.tropy.state())
      for (let slice of ['items', 'photos', 'selections', 'notes']) {
        for (let x of Object.values(backup[slice])) for (let when of ['created', 'modified']) if (x[when]) x[when] = new Date(Date.now() - 3600000)
      }
      await ben.title('a', 'New'); await ben.untag('a', 'g0'); await ben.tag('a', 'g1'); await r.settle()
      ada.sync.close(); ada.tropy.replace(backup)
      if (lost) for (let f of fs.readdirSync(r.dir)) if (f.startsWith('ada.state')) fs.rmSync(path.join(r.dir, f))
      ada.restart()
      assert.ok(lost ? ada.sync.fresh : ada.sync.old)
      await r.settle(4)
      // Without its record nobody can tell what she typed later: her title is asked about, and a tag that was taken off is back
      assert.deepEqual([ben, cyn].map(p => p.says('a')), lost ? ['New | g0 g1', 'New | g0 g1'] : ['New | g1', 'New | g1'])
      assert.deepEqual([ada, ben, cyn].map(p => p.sync.differences.length), lost ? [1, 1, 0] : [0, 0, 0])
      if (!lost) assert.equal(ada.says('a'), 'New | g1')
    })
  }

  test(`${what}: four who hold the same value end alike, and soon write no more`, async t => {
    let [r, ...people] = await start(t, 'ada', 'ben', 'cyn', 'dov')
    let [ada, ben] = people
    await ada.title('a', 'One'); await ada.tag('a', 'g'); await r.settle()
    for (let p of people) await p.split('a')
    await r.settle(1)
    for (let p of people) await p.merge('a', 'b')
    await ben.title('a', 'Two')
    let writes = people.map(() => 0), last = 0
    for (let k = 1; k <= 12; k++) {
      for (let [i, p] of people.entries()) {
        let was = fs.readFileSync(p.file())
        await p.round()
        if (!was.equals(fs.readFileSync(p.file()))) { writes[i]++; last = k }
      }
    }
    assert.ok(Math.max(...writes) <= 3 && last <= 3, `${writes} writes, the last in round ${last}`)
    assert.deepEqual(people.map(p => p.see()), people.map(() => ada.see()))
    assert.deepEqual(people.flatMap(p => p.sync.differences), [])
    assert.match(ada.says('a'), /^Two/)
  })

  test(`${what}: a note, a region and a transcription are said by their author only`, async t => {
    let [r, ada, ben, cyn] = await start(t, 'ada', 'ben', 'cyn')
    let photo = Number(Object.keys(ada.tropy.state().photos)[0])
    await ada.note('a', 'Mine'); await ada.title('a', 'Hers')
    await ada.cmd('selection.create', { photo, x: 1, y: 2, width: 3, height: 4, angle: 0 })
    await ada.cmd('transcriptions/create', { photo, text: 'Read' })
    await r.settle()
    let { data } = unpack(fs.readFileSync(ada.file()))
    let owned = p => Object.keys(unpack(fs.readFileSync(p.file())).data.entries).filter(k => /^(note|selection|transcription) /.test(k)).length
    assert.deepEqual([ada, ben, cyn].map(owned), [3, 0, 0])
    let { bytes } = await pack({ ...data, rev: data.rev + 1, entries: {} }, Signer.load(path.join(r.dir, 'keys'), 'ada'))
    fs.writeFileSync(ada.file(), bytes)
    for (let k = 0; k < 3; k++) for (let p of [ben, cyn]) await p.round()
    assert.deepEqual([ben, cyn].map(owned), [0, 0])
  })
}

/** A sync app between their folders, late and out of order, as in folder-room.test.js. */
test('random groups that split, merge and undo: nothing typed on one grouping shows on another, and once all group alike, all agree', async t => {
  // SEEDS=400 FROM=401 runs seeds 401 to 800
  let from = Number(process.env.FROM) || 1, seeds = Number(process.env.SEEDS) || 40
  let arrived = 0
  for (let seed = from; seed < from + seeds; seed++) {
    let x = seed * 2654435761 >>> 0
    let rand = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
    let r = group(t), names = ['ada', 'ben', 'cyn', 'dov'], photos = ['a', 'b', 'c', 'd']
    for (let n of names) fs.mkdirSync(path.join(r.dir, n))
    let people = names.map(n => r.join(n, [['a', 'b'], ['c', 'd']], { folder: n }))
    let carry = (p, to) => fs.copyFileSync(p.file(), path.join(r.dir, to, path.basename(p.file())))
    let held = new Set() // `<who> <photos> <tag or title>`, as someone shared, and after
    let say = p => {
      for (let [on, says] of Object.entries(p.see())) {
        let [title = '', tags = ''] = says.split(' | ')
        held.add(`${p.me} ${on} ${title}`)
        for (let g of ['g0', 'g1']) held.add(`${p.me} ${on} ${g} ${tags.split(' ').includes(g)}`)
      }
    }
    let round = async (p, step) => {
      let before = p.see()
      say(p)
      for (let { key, by, do: what } of await p.round()) {
        if (what !== 'set') continue
        let [kind, place, name] = key.split(' ')
        let on = p.item(place.slice(2)).photos.map(i => p.tropy.state().photos[i].checksum).sort().join('+')
        let [title = '', tags = ''] = p.see()[on].split(' | ')
        let value = kind === 'field' ? title : `${name} ${tags.split(' ').includes(name)}`
        assert.ok(held.has(`${by} ${on} ${value}`), `seed ${seed}, step ${step}: ${p.me} has ${on} together, and got “${value}” from ${by}, who never had that on it (before: ${before[on]})`)
        arrived++
      }
      say(p)
    }
    let quiet = async step => { for (let k = 0; k < 6; k++) for (let p of people) { await round(p, step); for (let to of names) if (to !== p.me) carry(p, to) } }
    await quiet('start')
    let n = 0, undo = new Map()
    for (let step = 0; step < 60; step++) {
      let p = people[rand(4)], on = photos[rand(4)]
      switch (rand(12)) {
        case 0: case 1: await p.title(on, `t${++n}`); break
        case 2: await p.tag(on, `g${rand(2)}`); break
        case 3: { let g = `g${rand(2)}`; if (p.says(on).includes(g)) await p.untag(on, g); break }
        case 4: if (p.item(on).photos.length > 1) undo.set(p, await p.split(on)); break
        case 5: { let other = photos[rand(4)]; if (p.item(on) !== p.item(other)) undo.set(p, await p.merge(on, other)); break }
        case 6: if (undo.has(p)) { await undo.get(p)(); undo.delete(p) } break
        case 7: p.sync.close(); p.restart(); break
        case 8: { // regrouped while the file is written, or waits
          let { folder } = p.sync, other = photos[rand(4)]
          if (rand(2)) Object.assign(folder, { wroteAt: 0, nextWrite: Infinity })
          whileWriting(p, async () => { say(p); if (p.item(on) !== p.item(other)) undo.set(p, await p.merge(on, other)); else if (p.item(on).photos.length > 1) undo.set(p, await p.split(on)); say(p) })
          await round(p, step); carry(p, names[rand(4)])
          folder.nextWrite = 0
          break
        }
        default: await round(p, step); carry(p, names[rand(4)])
      }
    }
    await quiet('quiet')
    let whole = rand(2)
    for (let p of people) {
      for (let on of photos.filter(() => !whole)) if (p.item(on).photos.length > 1) await p.split(on)
      let [first, ...rest] = photos.map(q => [rand(100), q]).sort(([a], [b]) => a - b).map(([, q]) => q)
      for (let on of rest) if (whole && p.item(first) !== p.item(on)) await p.merge(first, on)
    }
    await quiet('alike')
    for (let p; (p = people.find(q => q.sync.differences.length));) { await p.sync.settle(p.sync.differences[0], rand(2) ? 'mine' : 'theirs'); await quiet('settled') }
    for (let p of people) {
      assert.deepEqual(p.see(), people[0].see(), `seed ${seed}: ${p.me} differs from ada`)
      assert.equal(p.page().count, 0, `seed ${seed}`)
    }
    assert.deepEqual(r.warnings, [], `seed ${seed}`)
    fs.rmSync(r.dir, { recursive: true })
  }
  assert.ok(arrived > seeds, `${arrived} values arrived`)
})

// While a slow drive takes the file, Tropy goes on: what arrives in the same round must not go to the items as they were
for (let [what, come] of Object.entries({
  title: ben => ben.title('b', 'Bens'),
  tag: ben => ben.tag('b', 'new'),
  list: ben => ben.list('b', 'new'),
  'removed tag': ben => ben.untag('b', 'old')
})) {
  test(`items are merged while my file is written, and a colleague's ${what} arrives: as if they were merged before`, async t => {
    let ends = []
    for (let when of ['before', 'during']) {
      let g = group(t)
      let [ada, ben] = ['ada', 'ben'].map(me => g.join(me, [['a'], ['b'], ['c']]))
      await ada.tag('b', 'old'); await g.settle()
      await come(ben); await ben.round()
      await ada.title('c', 'Mine')
      if (when === 'before') await ada.merge('a', 'b')
      let merging = when === 'during', { rename } = fs.promises
      t.mock.method(fs.promises, 'rename', async (...args) => {
        await rename(...args)
        if (merging && args[1] === ada.file()) { merging = false; await ada.merge('a', 'b') }
      })
      await ada.round()
      assert.ok(!merging)
      await g.settle()
      ends.push([ada.see(), ben.see()])
    }
    assert.deepEqual(ends[1], ends[0])
  })
}

test('a title is typed and items are merged while my file is written: the next round sends the title, once, as mine', async t => {
  let g = group(t)
  let [ada, ben] = ['ada', 'ben'].map(me => g.join(me, [['a'], ['b'], ['c']]))
  await g.settle()
  let said = m => Object.entries(unpack(fs.readFileSync(m.file())).data.entries).filter(([key]) => key.endsWith(TITLE)).map(([key, { v }]) => [key.split(' ')[1], v.text]).sort()
  let place = name => `i:${ada.tropy.state().photos[ada.item(name).photos[0]].checksum}`
  let [ab, c] = ['a', 'c'].map(place)
  await ben.tag('b', 'bens'); await ben.round() // arrives in the same round: it is decided again
  await ada.title('c', 'Before')
  let { rename } = fs.promises, writes = 0
  t.mock.method(fs.promises, 'rename', async (...args) => {
    await rename(...args)
    if (args[1] !== ada.file() || ++writes > 1) return
    await ada.title('c', 'Typed')
    await ada.merge('a', 'b')
    await ada.title('a', 'Typed on both')
  })
  await ada.round()
  assert.deepEqual([writes, said(ada)], [1, [[c, 'Before']]])
  await ada.round()
  assert.deepEqual([writes, said(ada)], [2, [[ab, 'Typed on both'], [c, 'Typed']].sort()])
  await ada.round()
  assert.equal(writes, 2, 'said once')

  await ben.round()
  assert.equal(ben.says('c'), 'Typed')
  await ben.merge('a', 'b'); await g.settle()
  assert.deepEqual([ada.see(), ben.see()], Array(2).fill({ 'a+b': 'Typed on both | bens', c: 'Typed' }))
  assert.deepEqual(said(ben), [], 'ben claims none of it')
  assert.deepEqual(g.warnings, [])
})

/** Do `act` while this member's next file is written. */
function whileWriting(m, act) {
  let { folder } = m.sync, { write } = folder
  folder.write = async (...args) => { folder.write = write; let done = write.apply(folder, args); await act(); await done }
}

// My items were regrouped, and are again before anyone, or my own next round, saw the first
for (let when of ['while my file is written', 'while my file has to wait for its turn', 'and the project opens again before my file had its turn']) {
  test(`merged and split ${when}: a tag I took off stays off, and a colleague's title goes to its part`, async t => {
    let r = group(t)
    let [ada, ben] = ['ada', 'ben'].map(n => r.join(n, [['a'], ['b']]))
    await ada.title('a', 'A'); await ada.title('b', 'B'); await ada.tag('b', 'g'); await r.settle()
    await ben.title('b', 'Bens'); await ben.round()
    await ada.merge('a', 'b'); await ada.untag('a', 'g')
    if (when.startsWith('while my file is')) whileWriting(ada, () => ada.split('a'))
    else {
      Object.assign(ada.sync.folder, { wroteAt: 0, nextWrite: Infinity })
      await ada.sync.round({ receive: false })
      if (when.startsWith('and')) { ada.sync.close(); ada.restart(); Object.assign(ada.sync.folder, { wroteAt: 0, nextWrite: Infinity }) }
      await ada.split('a')
    }
    await ada.round()
    ada.sync.folder.nextWrite = 0
    await r.settle()
    assert.deepEqual([ada.see(), ben.see()], [{ a: 'A', b: 'Bens' }, { a: 'A', b: 'Bens' }])
    assert.deepEqual([ada, ben].flatMap(m => m.sync.differences), [])
  })
}

for (let lost of [true, false]) {
  test(`a project from a backup${lost ? ', without its record,' : ''} merges two items, and splits them while its first file is written: what was typed last stays, and what was missing comes`, async t => {
    let r = group(t)
    let [ada, ben] = ['ada', 'ben'].map(n => r.join(n, [['a'], ['b'], ['c']]))
    await ada.title('a', 'A'); await ada.title('b', 'B'); await r.settle()
    let before = structuredClone(ada.tropy.state())
    for (let slice of ['items', 'photos']) for (let x of Object.values(before[slice])) for (let when of ['created', 'modified']) if (x[when]) x[when] = new Date(Date.now() - 3600000)
    await ada.note('b', 'Hers'); await ada.title('c', 'C'); await ada.tag('c', 'g'); await r.settle()
    ada.sync.close(); ada.tropy.replace(before)
    if (lost) for (let f of fs.readdirSync(r.dir)) if (f.startsWith('ada.state')) fs.rmSync(path.join(r.dir, f))
    ada.restart()
    assert.equal(lost ? ada.sync.fresh : ada.sync.old, true)
    await ada.merge('a', 'b'); await ada.title('a', 'Last')
    whileWriting(ada, () => ada.split('a'))
    await r.settle()
    let all = { a: 'Last', b: 'Last', c: 'C | g' }
    assert.deepEqual([ada.see(), ben.see()], [all, all])
    assert.deepEqual(ada.notes(), ['Hers'])
  })
}
