'use strict'

/** A PDF, and then the PDF split into an item per page, in real Tropy: every page is a photo with the checksum of the file. */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Run, build, sharedIn, until } = require('./harness')

/** A PDF of `n` empty pages. */
function pdf(n) {
  let objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${n} /Kids [${Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(' ')}] >>`,
    ...Array.from({ length: n }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>')
  ]
  let text = '%PDF-1.4\n'
  let offsets = objects.map((o, i) => {
    let at = text.length
    text += `${i + 1} 0 obj\n${o}\nendobj\n`
    return at
  })
  let xref = text.length
  return `${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}

test('a PDF split into its pages arrives as those items, with each note on its page', { timeout: 300000 }, async t => {
  build()
  let run = new Run('pdf')
  t.after(() => run.stop())
  let room = run.room('letters')
  let options = userId => ({
    connection: `troparcel://file${room}?photos=1`, userId, dataDir: path.join(run.dir, `home-${userId}`),
    localDebounce: 300, filePollInterval: 500
  })
  // Alice's first share comes after the split: an item goes out as it is then
  let alice = run.tropy('alice', { ...options('alice'), localDebounce: 5000, filePollInterval: 60000 })
  let bob = run.tropy('bob', options('bob'))
  await alice.start()
  await until('alice’s first round, before the import', () => sharedIn(room).alice)
  let file = path.join(run.dir, 'letters.pdf')
  fs.writeFileSync(file, pdf(3))
  await alice.importPhotos([file])
  let [item] = await alice.api.items()
  let { photos } = await alice.api.item(item.id)
  assert.equal(photos.length, 3)
  await alice.driver.dispatch({ type: 'item.explode', payload: { id: item.id }, meta: { cmd: 'project' } })
  await until('the PDF to be split', async () => (await alice.api.items()).length === 3)
  for (let [i, photo] of photos.entries()) await alice.api.createNote(photo, `<p>On page ${i}</p>`)

  await bob.start() // a new member, with an empty project
  let pages = async who => {
    let found = []
    for (let { id } of await who.api.items()) {
      let { photos } = await who.api.item(id)
      let numbers = []
      for (let p of photos) numbers.push((await who.api.photo(p)).page)
      found.push(`${numbers}: ${(await who.api.notesOf(id)).map(n => n.replace(/\s*— .*/s, ''))}`)
    }
    return found.sort()
  }
  let all = ['0: On page 0', '1: On page 1', '2: On page 2']
  await until('every page and its note', async () => JSON.stringify(await pages(bob)) === JSON.stringify(all), { timeout: 40000 })
    .catch(async err => { throw new Error(`${err.message}; bob has ${JSON.stringify(await pages(bob))}`) })
  assert.deepEqual(await pages(alice), all)
  for (let tropy of run.instances) assert.deepEqual(tropy.problems(), [], tropy.name)
})
