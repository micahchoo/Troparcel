'use strict'

/**
 * Drift check: every action type Troparcel dispatches still exists in Tropy.
 *
 * src/tropy-action-types.js copies Tropy's literals, because a plugin
 * cannot import them. If Tropy renames one, Troparcel's dispatch becomes a
 * silent no-op. This test compares each copy with a Tropy checkout.
 *
 * It needs Tropy's source: set TROPY_SRC (CI checks out the release users
 * run and main). Without it the tests skip. The payload SHAPES are checked
 * by test/harness/fake-tropy.js and, against a running Tropy, by
 * `npm run e2e`.
 */

const nodeTest = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const TROPY_ROOT = process.env.TROPY_SRC || path.resolve(__dirname, '..', '..', '..', 'tropy')
const SRC = path.join(TROPY_ROOT, 'src')
// Asked for by name, a checkout without src/constants is drift: fail, do not skip.
const test = process.env.TROPY_SRC || fs.existsSync(path.join(SRC, 'constants')) ? nodeTest : nodeTest.skip

// Tropy 1.18 moved the view, the search result and commands into src/slices.
const MODERN = fs.existsSync(path.join(SRC, 'slices', 'qr.js'))
const read = (...file) => fs.readFileSync(path.join(SRC, ...file), 'utf8')

const MIRROR = require('../../src/tropy-action-types')

// Constant files are pure data with no imports; load each one directly.
async function upstream(file) {
  return (await import(path.join(SRC, 'constants', file))).default
}

test('every mirrored constant matches Tropy', async () => {
  let pairs = [
    [MIRROR.TAG.CREATE, (await upstream('tag.js')).CREATE],
    [MIRROR.ITEM.IMPORT, (await upstream('item.js')).IMPORT],
    [MIRROR.ITEM.MERGE, (await upstream('item.js')).MERGE],
    [MIRROR.ITEM.TAG.CREATE, (await upstream('item.js')).TAG.CREATE],
    [MIRROR.ITEM.TAG.DELETE, (await upstream('item.js')).TAG.DELETE],
    [MIRROR.METADATA.RESTORE, (await upstream('metadata.js')).RESTORE],
    [MIRROR.METADATA.SAVE, (await upstream('metadata.js')).SAVE],
    [MIRROR.NOTE.CREATE, (await upstream('note.js')).CREATE],
    [MIRROR.NOTE.DELETE, (await upstream('note.js')).DELETE],
    ...(MODERN ? [] : [[MIRROR.NAV.UPDATE, (await upstream('nav.js')).UPDATE]]),
    [MIRROR.SELECTION.CREATE, (await upstream('selection.js')).CREATE],
    [MIRROR.SELECTION.SAVE, (await upstream('selection.js')).SAVE],
    [MIRROR.SELECTION.DELETE, (await upstream('selection.js')).DELETE],
    [MIRROR.LIST.CREATE, (await upstream('list.js')).CREATE],
    [MIRROR.LIST.ITEM.ADD, (await upstream('list.js')).ITEM.ADD],
    [MIRROR.LIST.ITEM.REMOVE, (await upstream('list.js')).ITEM.REMOVE],
    [MIRROR.ONTOLOGY.TEMPLATE.CREATE, (await upstream('ontology.js')).TEMPLATE.CREATE]
  ]
  for (let [ours, theirs] of pairs) assert.equal(ours, theirs)
})

test('the transcriptions slice still creates with "transcriptions/create"', () => {
  let src = read('slices', 'transcriptions.js')
  assert.match(src, /name: 'transcriptions'/)
  assert.match(src, /^\s+create: cmdReducer\(/m)
  assert.match(src, /^\s+remove: cmdReducer\(/m)
  assert.equal(MIRROR.TRANSCRIPTION.CREATE, 'transcriptions/create')
  assert.equal(MIRROR.TRANSCRIPTION.REMOVE, 'transcriptions/remove')
})

test('a project that is opening still has no id, and one that closes says so (stay)', () => {
  let reducer = read('reducers', 'project.js')
  assert.match(reducer, /case PROJECT\.OPEN:\s+return \{\s+\.\.\.init,\s+path: payload,/)
  assert.doesNotMatch(reducer.split('export')[0], /\bid:/)
  assert.match(reducer, /case PROJECT\.CLOSE:[^}]*isClosing: true/)
})

test('Tropy still marks a loaded project (whenLoaded)', () => {
  if (MODERN) {
    assert.match(read('slices', 'qr.js'), /^\s+matches: null,/m)
    assert.match(read('reducers', 'project.js'), /case PROJECT\.READY:\s+return \{ \.\.\.state, isReady: true \}/)
    // Commands are taken before `ready`, so none sent after it is dropped
    let open = read('sagas', 'project.js')
    assert.ok(open.indexOf("actionChannel(commands('project'))") < open.indexOf('act.project.ready(project)'))
    return
  }
  assert.match(read('reducers', 'qr.js'), /const init = \{ items: \[\] \}/)
  assert.match(read('models', 'item.js'), /return \{ items: Object\.freeze\(items\) \}/)
  assert.match(read('sagas', 'search.js'), /put\(act\.qr\.update\(result\)\)/)
})

test('Tropy still lists what an import or a merge brings when the command says `search` (LISTED)', () => {
  let actions = read('actions', 'item.js')
  for (let type of ['IMPORT', 'MERGE']) assert.match(actions, new RegExp(`type: ITEM\\.${type},[^}]*?search: true`), type)
})

test('Tropy still runs a command only without meta.done, and lists it while it runs', () => {
  assert.match(MODERN ? read('slices', 'cmd.js') : read('sagas', 'cmd.js'), /!meta\.done && meta\.cmd === scope/,
    'store-adapter.js relies on this; see its header')
  if (MODERN) assert.match(read('slices', 'activities.js'), /busy\[meta\.rel\] = \{/)
})

test('Tropy still makes a new object of what changes in its state (store-adapter.js#_look, changed.js)', () => {
  for (let name of ['items', 'photos', 'selections', 'notes', 'metadata', 'tags', 'lists', 'util']) {
    let source = read('reducers', `${name}.js`)
    assert.doesNotMatch(source, /\b(state|original|parent|current)(\[[^\]]+\]|\.\w+)+\s*([+-]|\?\?|\|\|)?=[^=>]|delete state|Object\.assign\(state|state(\[[^\]]+\]|\.\w+)*\.(push|pop|shift|unshift|splice|sort|reverse|set|add|delete)\(/, name)
  }
  assert.equal(read('reducers', 'util.js').match(/\.\.\.state\b/g).length >= 9, true, 'the helpers copy the state')
  // Written as if they changed it, but Redux Toolkit gives them a draft
  assert.match(read('slices', 'transcriptions.js'), /const transcriptions = createSlice\(\{/)
  assert.match(read('slices', 'transcriptions.js'), /createNextState\(state, draft =>/)
})

test('Tropy still puts a selection back as selectAction asks', () => {
  if (!MODERN) return // nav.update, checked above
  assert.ok(read('slices', 'nav', 'actions.js').includes(`createAction('${MIRROR.NAV.SELECT_ITEM}'`))
  let select = read('slices', 'nav', 'select.js')
  assert.match(select, /state\.item = payload\.item/)
  assert.match(select, /if \(photo\)\s+return photo/)
  assert.match(select, /if \(note !== undefined\)\s+return note/)
})

test('Tropy still deletes a note only from its parent, leaving it in state.notes (liveNote)', () => {
  let reducer = read('reducers', 'notes.js')
  assert.doesNotMatch(reducer, /NOTE\.DELETE/, 'store-adapter.js#liveNote reads a delete from the parent list only')
  let cmd = read('commands', 'note', 'create.js')
  assert.match(cmd, /put\(act\[type\]\.notes\.remove\(\{ id, notes \}\)\)/)
})

test('Tropy still selects a new note in the turn its command ends (_newNote)', () => {
  let exec = read('commands', 'note', 'create.js').split('this.undo')[0]
  let [, after] = exec.split('.notes.add(')
  assert.match(after, /yield put\(act\.(note\.select|nav\.select\.note)\(/)
  assert.doesNotMatch(after, /yield (call|delay|take|race|select)/, 'React would draw the note before the view goes back')
  assert.match(read('reducers', 'notes.js'), /case NOTE\.CREATE:[^}]*?meta\.done && !error/)
})

test('Tropy still saves fields of many subjects in one metadata.restore, and takes them back if it fails', () => {
  let [, restore] = read('commands', 'metadata', 'save.js').split('class Restore')
  assert.match(restore, /Restore\.register\(METADATA\.RESTORE\)/)
  assert.match(restore, /let ids = Object\.keys\(payload\)/)
  // Shown first, saved after: why saveMetadata waits for the command to end
  assert.match(restore, /act\.merge\(payload\)[\s\S]*db\.transaction[\s\S]*\*abort ?\(\)[\s\S]*act\.merge\(this\.original\)/)
})

test('Tropy still moves a selection in place from { id, data }', () => {
  assert.match(read('commands', 'selection', 'save.js'), /let \{ id, data \} = payload/)
})

test('Tropy still says that the window closes before it unloads the plugins (plugin.js#unload)', () => {
  let window = read('window.js')
  assert.match(window, /this\.isUnloading = true[\s\S]*unload of|this\.isUnloading = true[\s\S]*this\.unloaders\.map/)
  let [, reload] = window.split("'plugins-reload'")
  assert.doesNotMatch(reload.slice(0, 200), /isUnloading/)
})

test('Tropy still lists again what has a tag, or is in a list, when the command says `search` (LISTED)', () => {
  for (let [file, types] of [['item.js', ['ITEM.TAG.CREATE', 'ITEM.TAG.DELETE']], ['list.js', ['LIST.ITEM.ADD', 'LIST.ITEM.REMOVE']]]) {
    for (let type of types) assert.match(read('actions', file), new RegExp(`type: ${type.replaceAll('.', '\\.')}\\b(?:(?!type:)[^])*?search: true`), type)
  }
})

test('Tropy’s import still makes an item and its regions in one transaction, in their order, from what we send (item-jsonld.js)', () => {
  let [, item] = read('commands', 'item', 'import.js').split('*importJSONItem')
  let [, transaction] = item.split('db.transaction, async tx => {')
  let regions = transaction.indexOf('of obj.photos[i].selections) {')
  assert.ok(regions > 0 && regions < transaction.indexOf('this.result.push(item.id)'), 'killed in between, Tropy has all of it or nothing')
  assert.match(transaction.slice(regions), /^[^]{0,120}mod\.selection\.create\(tx, \{\s+\.\.\.s,[^]*?photo\.selections\.push\(selection\.id\)/)
  let parse = read('common', 'import.js'), names = read('common', 'export.js')
  assert.match(parse, /selections: flatten\(data\[tropy\.selection\]\)\.map\(getSelection\)/)
  assert.match(parse, /const getSelection = [^]*?\.\.\.getProps\(data, 'selection'\)/)
  for (let [of, props] of [['selection', ['x', 'y']], ['image', ['width', 'height', 'angle']]]) {
    let [, list] = names.match(new RegExp(`^  ${of}: \\[([^\\]]*)\\]`, 'm'))
    for (let prop of props) assert.ok(list.includes(`'${prop}'`), `${of} ${prop}`)
  }
})
