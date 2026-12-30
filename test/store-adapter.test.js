'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const { StoreAdapter } = require('../src/store-adapter')
const { fakeTropy, seedItem } = require('./harness/fake-tropy')

describe('store-adapter', () => {
  const quiet = { debug() {}, info() {}, warn() {}, error() {} }
  const TITLE = 'http://purl.org/dc/elements/1.1/title'
  const text = (text, ...marks) => ({ type: 'text', text, marks: marks.map(m => typeof m === 'string' ? { type: m } : m) })
  const node = (type, content, attrs) => ({ type, content, attrs })

  /** One item, tagged, with a photo; on the photo a selection and `notes`. */
  function project(...notes) {
    let tropy = fakeTropy()
    seedItem(tropy, { id: 1, photos: ['abc123'], tags: [100] })
    let s = tropy.state()
    tropy.replace({
      ...s,
      tags: { 100: { id: 100, name: 'Important', color: '#ff0000' } },
      metadata: { 1: { id: 1, [TITLE]: { text: 'Test Item', type: 'string' } } },
      photos: { 101: { ...s.photos[101], selections: [20], notes: notes.map((_, i) => 30 + i) } },
      selections: { 20: { id: 20, photo: 101, x: 10, y: 20, width: 100, height: 50, angle: 0, notes: [], transcriptions: [] } },
      notes: Object.fromEntries(notes.map((n, i) => [30 + i, { id: 30 + i, photo: 101, ...n }]))
    })
    return tropy
  }
  const html = note => new StoreAdapter(project(note).store, quiet).getAllItemsFull()[0].photo[0].note.map(n => n.html)

  it('nests an item: its fields, tags, photos and selections', () => {
    let [item] = new StoreAdapter(project().store, quiet).getAllItemsFull()
    assert.equal(item['@id'], 1)
    assert.deepEqual(item.tag.map(t => t.name), ['Important'])
    assert.deepEqual(item.photo.map(p => p.checksum), ['abc123'])
    assert.equal(item.photo[0].selection[0].x, 10)
  })

  it('leaves out a photo that is not in the state', () => {
    let tropy = project()
    tropy.replace({ ...tropy.state(), photos: {} })
    assert.deepEqual(new StoreAdapter(tropy.store, quiet).getAllItemsFull()[0].photo, [])
  })

  it('sees every change, and when it was, though it keeps what did not change', () => {
    let tropy = project({ text: 'one', modified: new Date(5000) }, { text: 'two', modified: new Date(1000) })
    seedItem(tropy, { id: 2, photos: ['def456'] })
    let kept = new StoreAdapter(tropy.store, quiet)
    let change = (slice, id, more) => { let s = tropy.state(); tropy.replace({ ...s, [slice]: { ...s[slice], [id]: { ...s[slice][id], ...more } } }) }
    let without = (slice, id) => { let s = tropy.state(), { [id]: _, ...rest } = s[slice]; tropy.replace({ ...s, [slice]: rest }) }
    let steps = [
      [5000, () => {}],
      [7000, () => change('selections', 20, { x: 11, modified: new Date(7000) })],
      [7000, () => change('tags', 100, { name: 'Renamed' })],
      [8000, () => { change('transcriptions', 40, { id: 40, parent: 20, text: 't', created: new Date(8000) }); change('selections', 20, { transcriptions: [40] }) }],
      [8000, () => change('metadata', 1, { [TITLE]: { text: 'Other', type: 'string' } })],
      [5000, () => change('photos', 101, { selections: [] })],
      [1000, () => change('photos', 101, { notes: [31] })], // deleted, though still in state.notes
      [9000, () => change('items', 2, { modified: new Date(9000) })],
      [1000, () => change('items', 2, { deleted: true })],
      [1000, () => without('items', 2)],
      [0, () => without('items', 1)]
    ]
    for (let [latest, act] of steps) {
      act()
      let fresh = new StoreAdapter(tropy.store, quiet)
      assert.deepEqual(kept.getAllItemsFull(), fresh.getAllItemsFull(), String(act))
      assert.equal(kept.latestChange(tropy.state()), latest, String(act))
    }
  })

  it('writes a note as HTML, with every node and mark Tropy has', () => {
    let doc = node('doc', [
      node('paragraph', [text('a < b & "c"')]),
      node('paragraph', [text('right')], { align: 'right' }),
      node('paragraph', [text('middle')], { align: 'center' }),
      node('blockquote', [node('paragraph', [text('quote')], { align: 'left' })]),
      node('bullet_list', [node('list_item', [node('paragraph', [text('dot')])])]),
      node('ordered_list', [node('list_item', [node('paragraph', [text('one')])])]),
      node('horizontal_rule'),
      node('paragraph', [text('x'), node('hard_break'), text('y')]),
      node('paragraph', [text('all', 'bold', 'italic', { type: 'link', attrs: { href: 'https://ex.org/?a=1&b=2' } })]),
      node('paragraph', ['superscript', 'subscript', 'underline', 'overline', 'strikethrough'].map(m => text(m, m)))
    ])
    assert.deepEqual(html({ state: { doc }, text: 'not this' }), [[
      '<p>a &lt; b &amp; &quot;c&quot;</p>',
      '<p style="text-align: end">right</p>',
      '<p style="text-align: center">middle</p>',
      '<blockquote><p>quote</p></blockquote>',
      '<ul><li><p>dot</p></li></ul>',
      '<ol><li><p>one</p></li></ol>',
      '<hr>',
      '<p>x<span class="line-break"><br></span>y</p>',
      '<p><a href="https://ex.org/?a=1&amp;b=2"><em><strong>all</strong></em></a></p>',
      '<p><sup>superscript</sup><sub>subscript</sub>',
      '<span style="text-decoration: underline">underline</span>',
      '<span style="text-decoration: overline">overline</span>',
      '<span style="text-decoration: line-through">strikethrough</span></p>'
    ].join('')])
  })

  it('falls back to the plain text of a note without a document', () => {
    assert.deepEqual(html({ text: '1 < 2' }), ['<p>1 &lt; 2</p>'])
  })

  it('tells of a change in what is shared, and of nothing else', () => {
    let tropy = project()
    let calls = 0
    let stop = new StoreAdapter(tropy.store, quiet).subscribe(() => { calls++ })
    tropy.replace({ ...tropy.state(), nav: { photo: 101 } })
    assert.equal(calls, 0)
    tropy.replace({ ...tropy.state(), notes: { 99: { id: 99 } } })
    assert.equal(calls, 1)
    stop()
    tropy.replace({ ...tropy.state(), notes: {} })
    assert.equal(calls, 1)
  })

  it('accepts a complete Tropy state', () => {
    assert.deepEqual(new StoreAdapter(fakeTropy().store, quiet).probe(), { ok: true, problems: [] })
  })

  it('names every missing slice, and refuses', () => {
    let { ok, problems } = new StoreAdapter({ getState: () => ({ items: {}, photos: {} }) }, quiet).probe()
    assert.equal(ok, false)
    for (let slice of ['notes', 'metadata', 'tags', 'activities', 'transcriptions']) {
      assert.ok(problems.some(p => p.includes(`state.${slice}`)), slice)
    }
  })
})

describe('store-adapter: whenLoaded', () => {
  // whenLoaded reacts inside the store's own dispatch; one turn lets its promise run.
  const settled = () => new Promise(setImmediate)
  const opening = tropy => tropy.replace({ ...tropy.state(), qr: { items: [] } })
  const searched = (tropy, ids = []) => tropy.replace({ ...tropy.state(), qr: { items: Object.freeze(ids) } })

  it('waits through the pause before Tropy starts loading (seen in real Tropy: about 2 s)', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let tropy = fakeTropy()
    opening(tropy)
    let adapter = new StoreAdapter(tropy.store, { warn() {}, debug() {} })
    let done = false
    let wait = adapter.whenLoaded().then(() => { done = true })
    t.mock.timers.tick(3500)
    await settled()
    assert.equal(done, false, 'an open project with nothing loaded yet is not loaded')
    tropy.replace({ ...tropy.state(), activities: { 2: { id: 2, type: 'note.load' } }, items: { 1: { id: 1, photos: [] } } })
    await settled()
    assert.equal(done, false, 'items are in, notes are not')
    tropy.replace({ ...tropy.state(), activities: {} })
    searched(tropy, [1])
    await wait
  })

  it('resolves at once when the loads ended before Troparcel started (a small project: ~50 ms)', async () => {
    let tropy = fakeTropy()
    searched(tropy) // an empty project, already loaded and searched
    let adapter = new StoreAdapter(tropy.store, { warn() {}, debug() {} })
    let t0 = Date.now()
    await adapter.whenLoaded()
    assert.ok(Date.now() - t0 < 50)
  })

  it('does not take a search during a load for the end of loading', async () => {
    let tropy = fakeTropy()
    searched(tropy)
    tropy.replace({ ...tropy.state(), activities: { 3: { id: 3, type: 'metadata.load' } } })
    let adapter = new StoreAdapter(tropy.store, { warn() {}, debug() {} })
    let done = false
    let wait = adapter.whenLoaded().then(() => { done = true })
    await settled()
    assert.equal(done, false)
    tropy.replace({ ...tropy.state(), activities: {} })
    await wait
  })
})

for (let version of ['1.17', '1.18']) describe(`store-adapter ${version}: the owner's view`, () => {
  const one = id => ({ selected: id == null ? {} : { [id]: true }, anchor: id ?? null, cursor: id ?? null, past: [] })

  /** Two items with a photo each, a window that draws as React does, and an owner. */
  function project() {
    let tropy = fakeTropy({}, { version })
    seedItem(tropy, { id: 1, photos: ['c1'] })
    seedItem(tropy, { id: 2, photos: ['c2'] })
    let { store } = tropy
    let click = item => store.dispatch(version === '1.18'
      ? { type: 'nav/select/itemSelected', payload: { item: one(item), photo: item * 100 + 1, note: null } }
      // As Tropy's item.select: no note is `undefined`, not null
      : { type: 'nav.update', payload: { items: [item], photo: item * 100 + 1, selection: undefined, note: undefined } })
    let view = () => {
      let { nav } = store.getState()
      return nav.select
        ? [nav.select.item.cursor, nav.select.photo.cursor, nav.select.note.cursor]
        : [nav.items[0], nav.photo, nav.note ?? null]
    }
    click(1)
    let drawn = []
    let due = false
    store.subscribe(() => {
      if (due) return
      due = true
      queueMicrotask(() => { due = false; drawn.push(view().join()) })
    })
    return { tropy, store, click, view, drawn, adapter: new StoreAdapter(store, { warn() {} }) }
  }
  const turn = () => new Promise(resolve => setImmediate(resolve))

  it('never draws the new note', async () => {
    let { adapter, tropy, view, drawn } = project()
    let { id } = await adapter.createNote({ photo: 201, html: '<p>From ada</p>' })
    assert.deepEqual(tropy.state().photos[201].notes, [id])
    assert.deepEqual(view(), [1, 101, null])
    assert.deepEqual([...new Set(drawn)], ['1,101,'])
  })

  it('keeps what the owner selects while it runs, also from inside a notification', async () => {
    let { adapter, store, click, view, drawn } = project()
    let note = adapter.createNote({ photo: 101, html: '<p>From ada</p>' })
    click(2)
    await note
    assert.deepEqual(view(), [2, 201, null])
    let unsub = store.subscribe(() => {
      if (store.getState().photos[201].notes.length) { unsub(); click(1) }
    })
    await adapter.createNote({ photo: 201, html: '<p>From ada</p>' })
    assert.deepEqual(view(), [1, 101, null])
    assert.ok(drawn.every(v => v.endsWith(',')), `drew a note: ${drawn.join('; ')}`)
  })

  it('tells its note from one the owner makes on the same photo, and leaves theirs open', async () => {
    for (let first of ['owner', 'troparcel']) {
      let { adapter, store, tropy, view } = project()
      let own = () => store.dispatch({ type: 'note.create', payload: { text: '<p>Mine</p>', photo: 101 }, meta: { cmd: 'project' } })
      if (first === 'owner') own()
      let note = adapter.createNote({ photo: 101, html: '<p>From ada</p>' })
      if (first !== 'owner') own()
      let { id } = await note
      await turn()
      assert.equal(tropy.state().notes[id].text, 'From ada')
      let mine = tropy.notes().find(n => n.text === 'Mine')
      assert.deepEqual(view(), [1, 101, mine.id], `${first} first`)
    }
  })

  it('says a command failed, and moves nothing', async () => {
    let { adapter, view } = project()
    await assert.rejects(adapter.createNote({ photo: 999, html: '<p>x</p>' }), /finished without effect/)
    assert.deepEqual(view(), [1, 101, null])
  })

  it('puts the view back when the note arrives after the timeout', async t => {
    let { adapter, tropy, view, drawn } = project()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let note = adapter.createNote({ photo: 201, html: '<p>From ada</p>' })
    t.mock.timers.tick(StoreAdapter.TIMEOUT)
    await assert.rejects(note, /timed out/)
    await turn()
    assert.equal(tropy.notes().length, 1)
    assert.deepEqual(view(), [1, 101, null])
    assert.deepEqual([...new Set(drawn)], ['1,101,'])
  })

  describe('while items are imported', () => {
    let node = (checksum, pages = 1) => ({ 'https://tropy.org/v1/tropy#photo': [{ '@list': Array.from({ length: pages }, (_, page) => ({
      'https://tropy.org/v1/tropy#checksum': [{ '@value': checksum }],
      'https://tropy.org/v1/tropy#path': [{ '@value': __filename }],
      'https://tropy.org/v1/tropy#page': [{ '@value': page }]
    })) }] })

    it('is done when every item is here, though the pages of a PDF have one checksum', async () => {
      let { adapter, tropy } = project()
      await adapter.importItems([node('pdf', 3), node('c3'), node('c4')], ['pdf', 'pdf.1', 'pdf.2', 'c3', 'c4'])
      assert.deepEqual(Object.values(tropy.state().photos).slice(2).map(p => [p.checksum, p.page]), [['pdf', 0], ['pdf', 1], ['pdf', 2], ['c3', 0], ['c4', 0]])
      await assert.rejects(adapter.importItems([node('pdf2', 2), node('c5')], ['pdf2', 'pdf2.1', 'pdf2.2', 'c5']), /finished without effect/) // a page is missing
      await assert.rejects(adapter.importItems([node('c6')], ['pdf.3']), /finished without effect/) // the other pages are here
    })

    /** An owner in item view, with a search. */
    function reading() {
      let p = project()
      let { store, tropy } = p
      let set = (mode, query) => {
        let { nav } = store.getState()
        if (version !== '1.18') return store.dispatch({ type: 'nav.update', payload: { mode, query } })
        tropy.replace({ ...store.getState(), nav: { ...nav, mode, search: { ...nav.search, query } } })
      }
      let look = () => {
        let { nav } = store.getState()
        return [nav.mode, nav.search ? nav.search.query : nav.query, ...p.view()].join()
      }
      set('item', 'mayor')
      let drawn = new Set()
      store.subscribe(() => queueMicrotask(() => drawn.add(look())))
      return { ...p, set, look, drawn, take: checksum => p.adapter.importItems([node(checksum)], [checksum]) }
    }

    it('never draws another view', async () => {
      let { take, look, drawn, tropy } = reading()
      await take('c3')
      await take('c4')
      assert.equal(Object.keys(tropy.state().items).length, 4)
      assert.equal(look(), 'item,mayor,1,101,')
      assert.deepEqual([...drawn], ['item,mayor,1,101,'])
    })

    it('joins an item to another without drawing another view', async () => {
      for (let clicked of [false, true]) {
        let { adapter, take, look, click, drawn, tropy } = reading()
        await take('c3')
        let { photos } = tropy.state()
        let taken = Object.values(photos).find(p => p.checksum === 'c3')
        let joined = adapter.mergeItems(2, [taken.item])
        if (clicked) click(2)
        await joined
        assert.deepEqual(tropy.state().items[2].photos, [201, taken.id])
        assert.equal(look(), clicked ? 'item,mayor,2,201,' : 'item,mayor,1,101,')
        if (!clicked) assert.deepEqual([...drawn], ['item,mayor,1,101,'])
      }
    })

    it('keeps what the owner does meanwhile: a click, another search, leaving item view', async () => {
      let { take, look, click, set } = reading()
      let taken = take('c3')
      click(2)
      set('item', 'postmark')
      await taken
      assert.equal(look(), 'item,postmark,2,201,')
      taken = take('c4')
      set('project', '')
      await taken
      assert.equal(look(), 'project,,2,201,')
      taken = take('c5')
      set('item', '') // opened, and closed again
      set('project', '')
      await taken
      assert.equal(look(), 'project,,2,201,')
    })
  })
})
