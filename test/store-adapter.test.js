'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

describe('store-adapter', () => {
  const { StoreAdapter } = require('../src/store-adapter')
  const quiet = { debug() {}, info() {}, warn() {}, error() {} }
  const ms = () => ({ items: {}, photos: {}, selections: {}, notes: {}, metadata: {}, tags: {}, lists: {}, activities: {}, transcriptions: {}, ontology: { template: {} } })

  function mockStore(state) {
    let listeners = []
    return {
      getState: () => state,
      dispatch: (action) => {
        action.meta = action.meta || {}
        action.meta.seq = Date.now()
        action.meta.now = Date.now()
        return action
      },
      subscribe: (fn) => {
        listeners.push(fn)
        return () => {
          listeners = listeners.filter(l => l !== fn)
        }
      },
      _listeners: listeners,
      _notify: () => listeners.forEach(fn => fn())
    }
  }

  function mockState() {
    return {
      items: {
        1: { id: 1, photos: [10], tags: [100], lists: [200], template: 'generic' },
        2: { id: 2, photos: [11], tags: [], lists: [], template: 'letter' }
      },
      photos: {
        10: { id: 10, item: 1, checksum: 'abc123', selections: [20], notes: [30], transcriptions: [] },
        11: { id: 11, item: 2, checksum: 'def456', selections: [], notes: [], transcriptions: [] }
      },
      selections: {
        20: { id: 20, photo: 10, x: 10, y: 20, width: 100, height: 50, angle: 0, notes: [31], transcriptions: [] }
      },
      notes: {
        30: { id: 30, photo: 10, state: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }] } }, text: 'Hello world' },
        31: { id: 31, selection: 20, state: { doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Selection note', marks: [{ type: 'bold' }] }] }] } }, text: 'Selection note' }
      },
      metadata: {
        1: { id: 1, 'http://purl.org/dc/elements/1.1/title': { text: 'Test Item', type: 'string' } }
      },
      tags: {
        100: { id: 100, name: 'Important', color: '#ff0000' }
      },
      lists: {
        200: { id: 200, name: 'Research', parent: null, children: [] }
      },
      activities: {},
      transcriptions: {},
      ontology: { template: {}, vocab: {} }
    }
  }

  it('nests an item: its fields, tags, photos and selections', () => {
    let [item] = new StoreAdapter(mockStore(mockState()), quiet).getAllItemsFull()
    assert.equal(item['@id'], 1)
    assert.deepEqual(item.tag.map(t => t.name), ['Important'])
    assert.deepEqual(item.photo.map(p => p.checksum), ['abc123'])
    assert.equal(item.photo[0].selection[0].x, 10)
  })

  it('leaves out a photo that is not in the state', () => {
    let state = { ...mockState(), photos: {} }
    assert.deepEqual(new StoreAdapter(mockStore(state), quiet).getAllItemsFull()[0].photo, [])
  })

  it('converts ProseMirror state to HTML', () => {
    let store = mockStore(mockState())
    let adapter = new StoreAdapter(store, quiet)
    let state = mockState()
    let html = adapter._noteStateToHtml(state.notes[30])

    assert.equal(html, '<p>Hello world</p>')
  })

  it('converts bold marks', () => {
    let store = mockStore(mockState())
    let adapter = new StoreAdapter(store, quiet)
    let state = mockState()
    let html = adapter._noteStateToHtml(state.notes[31])

    assert.equal(html, '<p><strong>Selection note</strong></p>')
  })

  it('falls back to text when no state', () => {
    let store = mockStore(mockState())
    let adapter = new StoreAdapter(store, quiet)
    let html = adapter._noteStateToHtml({ text: 'Plain text' })

    assert.equal(html, '<p>Plain text</p>')
  })

  it('calls callback when state changes', () => {
    let state = mockState()
    let listeners = []
    let store = {
      getState: () => state,
      subscribe: (fn) => {
        listeners.push(fn)
        return () => { listeners = listeners.filter(l => l !== fn) }
      }
    }
    let adapter = new StoreAdapter(store, quiet)

    let called = false
    let unsub = adapter.subscribe(() => { called = true })

    // Mutate state and trigger listener
    state = { ...state, notes: { ...state.notes, 99: { id: 99 } } }
    listeners.forEach(fn => fn())

    assert.ok(called)
    unsub()
  })

  it('accepts a complete Tropy state', () => {
    let full = { ...mockState(), project: {}, nav: {} }
    let adapter = new StoreAdapter(mockStore(full), quiet)
    assert.deepEqual(adapter.probe(), { ok: true, problems: [] })
  })

  it('names every missing slice, and refuses', () => {
    let adapter = new StoreAdapter(mockStore({ items: {}, photos: {} }), quiet)
    let { ok, problems } = adapter.probe()
    assert.equal(ok, false)
    for (let slice of ['notes', 'metadata', 'tags', 'activities', 'transcriptions']) {
      assert.ok(problems.some(p => p.includes(`state.${slice}`)), slice)
    }
  })

  it('getAllItemsFull returns [] on empty state', () => {
    let adapter = new StoreAdapter(mockStore(ms()), quiet)
    let items = adapter.getAllItemsFull()
    assert.ok(Array.isArray(items))
    assert.equal(items.length, 0)
  })

  it('_noteStateToHtml returns empty for note with no state or text', () => {
    let adapter = new StoreAdapter(mockStore(ms()), quiet)
    assert.equal(adapter._noteStateToHtml({}), '')
  })

  it('_noteStateToHtml renders all ProseMirror node types', () => {
    let adapter = new StoreAdapter(mockStore(ms()), quiet)

    let doc = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] },
      { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quote' }] }] },
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'H1' }] },
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'H3' }] },
      { type: 'bullet_list', content: [
        { type: 'list_item', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'bullet' }] }] }
      ] },
      { type: 'ordered_list', content: [
        { type: 'list_item', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ordered' }] }] }
      ] },
      { type: 'code_block', content: [{ type: 'text', text: 'let x = 1' }] },
      { type: 'horizontal_rule' },
      { type: 'paragraph', content: [{ type: 'text', text: 'before' }, { type: 'hard_break' }, { type: 'text', text: 'after' }] }
    ] }
    let html = adapter._noteStateToHtml({ state: { doc } })
    assert.ok(html.includes('<p>Hello</p>'))
    assert.ok(html.includes('<blockquote>'))
    assert.ok(html.includes('<h1>H1</h1>'))
    assert.ok(html.includes('<h3>H3</h3>'))
    assert.ok(html.includes('<ul>'))
    assert.ok(html.includes('<ol>'))
    assert.ok(html.includes('<pre><code>'))
    assert.ok(html.includes('<hr>'))
    assert.ok(html.includes('line-break'))
  })

  it('_noteStateToHtml renders nested bold+italic+link marks', () => {
    let adapter = new StoreAdapter(mockStore(ms()), quiet)
    let doc = { type: 'doc', content: [
      { type: 'paragraph', content: [
        { type: 'text', text: 'styled', marks: [
          { type: 'bold' },
          { type: 'italic' },
          { type: 'link', attrs: { href: 'https://example.com' } }
        ] }
      ] }
    ] }
    let html = adapter._noteStateToHtml({ state: { doc } })
    assert.ok(html.includes('<strong>'))
    assert.ok(html.includes('<em>'))
    assert.ok(html.includes('href'))
    assert.ok(html.includes('example.com'))
  })
})

describe('store-adapter: whenLoaded', () => {
  const { StoreAdapter } = require('../src/store-adapter')
  const { fakeTropy } = require('./harness/fake-tropy')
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

for (let version of ['1.17', '1.18']) describe(`store-adapter ${version}: createNote and the owner's view`, () => {
  const { StoreAdapter } = require('../src/store-adapter')
  const { fakeTropy, seedItem } = require('./harness/fake-tropy')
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
})
