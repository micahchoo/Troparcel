'use strict'

/**
 * What says that a part of a project must be planned again (changed.js), taken
 * out piece by piece: each time the random groups of only-changes.test.js must
 * find a round that then decides something else than planning everything, or
 * Sync.check() must find what the rounds overlooked. Not here: the two rules on
 * photos regrouped in Tropy itself. They only make sure: without them, 3,000
 * groups came out the same.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { promisify } = require('node:util')
const run = promisify(require('node:child_process').execFile)
const HARNESS = path.join(__dirname, '../harness')

const PIECES = {
  'a photo and the item here that has it': 'for (let photo of photos) this.link(id, photo)',
  'a field, tag or list, from its place': "if (kindOf(key) !== 'item') this.linkTo(nodeOf(placeOf(key)), key) // its key says the place: reach()",
  'a field, tag or list, to its place': "if (!OWNED.includes(kindOf(node)) && kindOf(node) !== 'item') seen.add(nodeOf(placeOf(node)))",
  'a note, region or transcription and its place': 'if (place) this.link(key, nodeOf(place))',
  'a thing here and the entry that it is': 'if (key && !(k && photos.has(k.on))) this.link(id, key)',
  'a received note, pasted elsewhere, and the one it was': 'if (source && `${kind} ${source}` !== key) this.link(id, `${kind} ${source}`)',
  'what only a file says': 'if (!k || (v && v.on !== k.on)) this.linkEntry(key, f.entries[key]) // most are known, and linked',
  'the photos of one item at another member': 'for (let photo in f.items) this.linkGroup(photo, f.items[photo])',
  'a region that the settings keep apart, and its photo': "for (let e of local.owned) if (e.kind === 'selection') this.link(`selection ${e.uuid}`, nodeOf(e.v.on))",
  'what is new in a file': ['      this.linkEntry(key, e)\n      yield key', ''],
  'what is no longer in a file': 'for (let key in before.entries) if (!(key in file.entries)) yield key',
  'what was wanted, and is not done yet': ['...this.todo, ', ''],
  'what was set since': [', ...known.touched]', ']'],
  'an item that is gone': ['        from.add(id)\n      }\n    }', '      }\n    }'],
  'photos regrouped by another member': [' || others.some(f => !isSame(f.items, this.files.get(f.name).items))', ''],
  'photos regrouped in my own file, or not yet in it': ['if (!this.isWritten || !isSame(former, this.former) ||', 'if (']
}

// Random groups meet these too seldom: a test of only-changes.test.js that needs just this piece
const OWN_TEST = {
  'a received note, pasted elsewhere, and the one it was': 'copied to another',
  'a region that the settings keep apart, and its photo': 'settings keep apart'
}

test('each piece is needed', { concurrency: 8 }, async t => {
  await Promise.all(Object.entries(PIECES).map(([what, piece]) => t.test(`missed without: ${what}`, async () => {
    let [from, to] = [piece, ''].flat()
    let { NODE_TEST_CONTEXT, ...env } = process.env
    let failure = await run(process.execPath, [
      '--test-name-pattern', OWN_TEST[what] || 'planning only', ...['../setup.js', 'without.js'].flatMap(f => ['--import', path.join(HARNESS, f)]), path.join(__dirname, 'only-changes.test.js')
    ], { env: { ...env, SEEDS: env.SEEDS || '400', WITHOUT: JSON.stringify(['changed.js', from, to]) }, maxBuffer: 1e9 }).then(() => null, err => err)
    assert.ok(failure, 'no round decided anything else')
    assert.match(failure.stderr + failure.stdout, /AssertionError/)
    if (env.COUNT) console.error(what, (failure.stderr + failure.stdout).match(/seed \d+|$/)[0])
  })))
})
