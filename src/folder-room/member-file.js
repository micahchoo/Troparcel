'use strict'

const zlib = require('zlib')
const { promisify } = require('util')
const { kindOf, nameOf, MAX_AT } = require('./plan')
const { verify, hash16, personOf } = require('./keys')

const gzip = promisify(zlib.gzip)

/**
 * The bytes of one member's file, format 1: gzip of
 *
 *   {"format":1,"key":"<ed25519 public key>","sig":"…"}
 *   {"name","rev","wrote","items","entries"}
 *
 * and in a private room that gzip sealed (keys.js). The signature covers
 * the second line and which private room it is for. A file that fails any check is as good as not there:
 * skipping one bad entry would read as "its author deleted it".
 */
const FORMAT = 1
const LIMIT = 256 * 1024 * 1024 // unpacked: a small file must not fill the memory
const LONGEST = 1024 * 1024 // characters in one note, transcription or field
const DEEPEST = 64 // levels in one value
const NEWLINE = 10

/** The file is whole, and will never be accepted; waiting does not help. */
class Refused extends Error {
  /** `foreign`: it belongs to a room with another key. */
  constructor(why, foreign = false) { super(why); this.foreign = foreign }
}

/** What an author's own entries start with, so nobody else can claim them. */
const tagOf = member => hash16(member)

/** What is signed. A file from a private room proves nothing in another one. */
const signed = (body, roomKey) => Buffer.concat([Buffer.from(`troparcel member file ${FORMAT}\n${roomKey ? roomKey.id.toString('hex') : 'open'}\n`), body])

async function pack(data, signer, roomKey) {
  let body = Buffer.from(JSON.stringify(data))
  let sig = signer.sign(signed(body, roomKey))
  let header = Buffer.from(JSON.stringify({ format: FORMAT, key: signer.key, sig }) + '\n')
  let bytes = await gzip(Buffer.concat([header, body]))
  return { bytes: roomKey ? roomKey.sealFile(bytes) : bytes, sig }
}

/** { data, rev, key, sig }; throws Refused, or another error for a file cut or damaged. */
function unpack(bytes, roomKey) {
  if (roomKey && roomKey.isForeign(bytes)) throw new Refused('is encrypted with a different key', true)
  let plain
  try {
    plain = zlib.gunzipSync(roomKey ? roomKey.openFile(bytes) : bytes, { maxOutputLength: LIMIT })
  } catch (err) {
    if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new Refused('is too large')
    throw err
  }
  let end = plain.indexOf(NEWLINE)
  let { format, key, sig } = JSON.parse(plain.subarray(0, end))
  if (format > FORMAT) throw new Refused('was written by a newer Troparcel. Update Troparcel to read it')
  let body = plain.subarray(end + 1)
  if (format !== FORMAT || !verify(key, signed(body, roomKey), sig)) throw new Refused('was changed by someone other than its author')
  let data = JSON.parse(body)
  let wrong = check(data)
  if (wrong) throw new Refused(`holds something Troparcel does not know (${wrong})`)
  // Looked up by other members' words: "constructor" must find nothing
  data.items = Object.assign(Object.create(null), data.items)
  return { data, rev: data.rev, key, sig }
}

const isText = v => typeof v === 'string' && v.length <= LONGEST
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isPlace = v => isText(v) && /^[ips]:\S+$/.test(v)
const nothing = v => v === null || v === undefined // a field emptied, a tag removed
const maybe = is => v => nothing(v) || is(v)
const isShallow = (v, levels = DEEPEST) => v === null || typeof v !== 'object' || (levels > 0 && Object.values(v).every(x => isShallow(x, levels - 1)))
const PHOTO_TEXT = ['mimetype', 'filename', 'title', 'color']
const PHOTO_NUMBER = ['width', 'height', 'size', 'orientation', 'page', 'density']
const isPhoto = p => isObject(p) && isText(p.checksum) && PHOTO_TEXT.every(f => maybe(isText)(p[f])) && PHOTO_NUMBER.every(f => maybe(Number.isFinite)(p[f]))
const VALUE = {
  field: maybe(v => isText(v.text) && isText(v.type)),
  tag: maybe(v => isText(v.name) && maybe(isText)(v.color)),
  list: maybe(v => isText(v.name)),
  note: v => isObject(v) && isPlace(v.on) && isText(v.html),
  selection: v => isObject(v) && isPlace(v.on) && [v.x, v.y, v.width, v.height, v.angle || 0].every(Number.isFinite),
  transcription: v => isObject(v) && isPlace(v.on) && isText(v.text),
  item: v => isObject(v) && Array.isArray(v.photos) && v.photos.length > 0 && v.photos.every(isPhoto) &&
    maybe(w => Array.isArray(w) && w.every(isText))(v.with) && maybe(isText)(v.title) && maybe(isText)(v.template) && maybe(d => isObject(d) && Array.isArray(d.fields))(v.definition)
}
// A field is named by its property's address; "lists" or "id" is Tropy's own
const SHARED_KEY = /^(field [ips]:\S+ [a-z][a-z0-9+.-]*:\S+|(tag|list) [ips]:\S+ [^]+)$/i
const ITEM_KEY = /^item \S+$/

/** What is wrong with a member file's content, or null. */
function check(data) {
  if (!isObject(data) || !isObject(data.entries) || !isObject(data.items)) return 'no entries'
  if (!isText(data.name) || data.name.length > 200 || !personOf(data.name) || nameOf(data.name).trim() !== nameOf(data.name)) return 'its name'
  if (!isText(data.wrote)) return 'its time'
  if (!Number.isSafeInteger(data.rev) || data.rev < 1) return 'its number'
  if (!Object.values(data.items).every(l => Array.isArray(l) && l.every(isText))) return 'its items'
  let accepts = entryCheck(data.name)
  let wrong = Object.entries(data.entries).find(([key, e]) => !accepts(key, e))
  return wrong ? wrong[0] : null
}

/** May this member's file hold (key, entry)? One that may not refuses the whole file. */
function entryCheck(member) {
  let own = new RegExp(`^(note|selection|transcription) ${tagOf(member)}-[\\w-]+$`)
  return (key, e) => (SHARED_KEY.test(key) || ITEM_KEY.test(key) || own.test(key)) &&
    isObject(e) && Number.isSafeInteger(e.at) && e.at >= 1 && e.at <= MAX_AT && isShallow(e.v) && VALUE[kindOf(key)](e.v)
}

module.exports = { pack, unpack, entryCheck, tagOf, Refused }
