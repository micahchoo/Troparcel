'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fakeTropy, seedItem } = require('./fake-tropy')
const { Sync } = require('../../src/folder-room/sync')
const { Signer, RoomKey } = require('../../src/folder-room/keys')
const { StoreAdapter } = require('../../src/store-adapter')

const TITLE = 'http://purl.org/dc/elements/1.1/title'
const type = 'http://www.w3.org/2001/XMLSchema#string'

/** A group over fake Tropys and real folders: `join` a member, `settle` everyone. */
function room(t, { roomKey = null, now } = {}) {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), 'troparcel-next-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'room'))
  let warnings = []
  let logger = { info() {}, warn: m => warnings.push(m) }
  let group = []
  let join = (me, photos = ['c1'], { tropy = fakeTropy(), folder = 'room', home = me, keys = 'keys', key = roomKey, photosDir = null } = {}) => {
    if (!Object.keys(tropy.state().items).length) photos.forEach((c, i) => {
      let { item, photos: [p] } = seedItem(tropy, { id: i + 1, photos: [].concat(c) })
      let s = tropy.state()
      tropy.replace({ ...s, photos: { ...s.photos, [p]: { ...s.photos[p], filename: `IMG_${i}.jpg` } }, metadata: { ...s.metadata, [item]: { id: item, [TITLE]: { text: `IMG_${i}`, type } } } })
    })
    let open = () => new Sync({ adapter: new StoreAdapter(tropy.store, logger), logger, dir: path.join(dir, folder), me, signer: Signer.load(path.join(dir, keys), me), roomKey: key && new RoomKey(key), now, photosDir: photosDir && path.join(dir, photosDir), stateFile: path.join(dir, `${home}.state`) })
    let p = {
      me, tropy, sync: open(), restart() { p.sync = open() },
      round: () => p.sync.round(),
      async cmd(type, payload) { tropy.store.dispatch({ type, payload, meta: { cmd: 'project' } }); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r)) },
      photo: (i = 0) => tropy.state().items[i + 1].photos[0],
      field: (v, i = 0, prop = TITLE) => p.cmd('metadata.save', { ids: [i + 1], data: { [prop]: { text: v, type } } }),
      note: (html, i = 0) => p.cmd('note.create', { text: html, photo: p.photo(i) }),
      /** Put a tag on an item, or take it off, by name: Tropy has one tag for each. */
      tag(name, i = 0) {
        let tag = Object.values(tropy.state().tags).find(x => x.name === name)
        return tag ? p.cmd('item.tag.create', { id: [i + 1], tags: [tag.id] }) : p.cmd('tag.create', { name, items: [i + 1] })
      },
      untag: (name, i = 0) => p.cmd('item.tag.delete', { id: [i + 1], tags: Object.values(tropy.state().tags).filter(x => x.name === name).map(x => x.id) }),
      /** Edit the note that says `was` (or the only one), as Tropy's editor does. */
      rewrite: (text, was = tropy.notes()[0].text) => tropy.edit(tropy.notes().find(n => n.text === was).id, `<p>${text}</p>`),
      title: (i = 0) => tropy.state().metadata[i + 1][TITLE].text,
      notes: () => tropy.notes().map(n => n.text).sort(),
      tags: (i = 0) => (tropy.state().items[i + 1].tags || []).map(x => tropy.state().tags[x].name).sort()
    }
    group.push(p)
    return p
  }
  let settle = async (n = 3) => { for (let i = 0; i < n; i++) for (let p of group) await p.round() }
  return { dir, join, settle, warnings, group }
}

module.exports = { room, TITLE, type }
