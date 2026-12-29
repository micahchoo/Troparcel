'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { nameOf } = require('./plan')
const { toJsonLd, pickPhotoFields, extension } = require('./item-jsonld')

const BATCH = 20

// The templates Tropy ships (db/migrate/ontology/*.default-templates.sql):
// every Tropy has them, so they do not travel with an item.
const SHIPPED = new Set(['correspondence', 'dc', 'generic', 'photo', 'selection'].map(name => `https://tropy.org/v1/templates/${name}`))
const isShipped = uri => !uri || SHIPPED.has(uri)

/**
 * Photos that travel with the room, so that a member who lacks an item gets
 * it. One member's file describes each item, in an entry `item <checksum>`;
 * the photo itself is `photos/<md5>`, named as Tropy names it, or sealed
 * under a name that says nothing in a private room. The item's
 * notes, tags and fields follow by the ordinary rounds.
 */
class Photos {
  constructor({ adapter, logger, room, dir, roomKey = null, had }) {
    Object.assign(this, { adapter, logger, roomKey, room: path.join(room, 'photos'), dir, waiting: 0 })
    this.had = new Set(had || []) // every photo this project ever held: never import one again
    this.copied = new Set()
    this.failed = new Set()
  }

  /** Describe the items nobody describes yet, and copy the photos of mine. */
  async share({ known, files, me, restore }) {
    let described = new Set()
    for (let f of files) {
      for (let [key, e] of Object.entries(f.entries)) {
        if (!key.startsWith('item ')) continue
        if (f.name === me && restore) known.set(key, { by: me, at: e.at, v: e.v })
        if (f.name !== me || restore) for (let p of e.v.photos) described.add(p.checksum)
      }
    }
    for (let [key, k] of known) if (key.startsWith('item ')) for (let p of k.v.photos) described.add(p.checksum)

    let templates = this.adapter.readTemplates()
    for (let { '@id': id } of this.adapter.getAllItemsFull()) {
      let { photos: ids, template } = this.adapter.getItem(id)
      let photos = ids.map(p => this.adapter.getPhoto(p)).filter(p => p && p.checksum)
      for (let p of photos) this.had.add(p.checksum)
      if (!photos.length || photos.some(p => described.has(p.checksum))) continue
      let v = { template, photos: photos.map(p => ({ ...pickPhotoFields(p), title: this.adapter.getPhotoTitle(p.id) })) }
      // The title Tropy made from a file name is no field anyone wrote, so
      // no field entry carries it. A title someone wrote has one.
      let title = this.adapter.getPhotoTitle(id)
      if (photos.some(p => p.filename && [p.filename, path.parse(p.filename).name].includes(title))) v.title = title
      if (!isShipped(template) && templates[template]) v.definition = templates[template]
      known.set(`item ${photos.map(p => p.checksum).sort()[0]}`, { by: me, at: 1, v })
    }

    let mine = new Set()
    for (let [key, k] of known) if (key.startsWith('item ')) for (let p of k.v.photos) mine.add(p.checksum)
    for (let p of Object.values(this.adapter._getState().photos)) {
      if (!mine.has(p.checksum) || this.copied.has(p.checksum) || (p.protocol && p.protocol !== 'file')) continue
      let to = this.shared(p.checksum)
      try {
        if (!fs.existsSync(to)) {
          await fs.promises.mkdir(this.room, { recursive: true })
          if (this.roomKey) await fs.promises.writeFile(`${to}.part`, this.roomKey.sealPhoto(await fs.promises.readFile(p.path)))
          else await fs.promises.copyFile(p.path, `${to}.part`)
          await fs.promises.rename(`${to}.part`, to)
        }
        this.copied.add(p.checksum)
      } catch (err) { this.warn(p.checksum, `could not share photo ${p.filename || p.checksum}: ${err.message}`) }
    }
  }

  /** Import the items this project lacks and never had. Returns what arrived. */
  async importMissing(files) {
    let here = new Set(this.adapter.getAllChecksums())
    for (let c of here) this.had.add(c)
    let ready = []
    this.waiting = 0
    // A new Tropy loads its templates after the project; an import before fails
    if (!Object.keys(this.adapter.readTemplates()).length) return []
    for (let f of files) {
      for (let [key, { v }] of Object.entries(f.entries)) {
        if (!key.startsWith('item ') || v.photos.some(p => here.has(p.checksum) || this.had.has(p.checksum))) continue
        let paths = await this.fetch(v.photos)
        if (!paths) { this.waiting++; continue }
        for (let p of v.photos) here.add(p.checksum)
        ready.push({ key, by: f.name, record: v, files: paths })
      }
    }
    let done = []
    for (let i = 0; i < ready.length; i += BATCH) {
      let batch = []
      for (let r of ready.slice(i, i + BATCH)) {
        try { await this.addTemplate(r.record); batch.push(r) } catch (err) { this.warn(r.key, `could not add ${nameOf(r.by)}’s template: ${err.message}`) }
      }
      if (!batch.length) continue
      try {
        await this.adapter.importItems(batch.map(toJsonLd), batch.flatMap(b => b.record.photos.map(p => p.checksum)))
        for (let { key, by } of batch) done.push({ do: 'create', key, by })
      } catch (err) { this.warn(batch[0].key, `could not import ${batch.length} item(s): ${err.message}`) }
    }
    return done
  }

  shared(checksum) { return path.join(this.room, this.roomKey ? this.roomKey.photoName(checksum) : checksum) }

  /** Local copies of the photos, or null while the sync app still brings one. */
  async fetch(photos) {
    let paths = []
    for (let p of photos) {
      if (!/^[0-9a-f]{32}$/.test(p.checksum)) return null // it names a file
      let to = path.join(this.dir, p.checksum + extension(p))
      if (!fs.existsSync(to)) {
        let bytes
        try {
          bytes = await fs.promises.readFile(this.shared(p.checksum))
          if (this.roomKey) bytes = this.roomKey.openPhoto(bytes)
        } catch { return null }
        if (crypto.createHash('md5').update(bytes).digest('hex') !== p.checksum) return null
        await fs.promises.mkdir(this.dir, { recursive: true })
        await fs.promises.writeFile(`${to}.part`, bytes)
        await fs.promises.rename(`${to}.part`, to)
      }
      paths.push(to)
    }
    return paths
  }

  async addTemplate({ template, definition }) {
    if (!definition || isShipped(template) || this.adapter.readTemplates()[template]) return
    let { id, ...rest } = definition
    await this.adapter.createTemplate(template, rest)
  }

  warn(key, text) {
    this.failing = true
    if (this.failed.has(key)) return
    this.failed.add(key)
    this.logger.warn(`Troparcel: ${text}`)
  }
}

module.exports = { Photos }
