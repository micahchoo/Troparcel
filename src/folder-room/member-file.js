'use strict'

const zlib = require('zlib')
const { promisify } = require('util')
const { kindOf } = require('./plan')
const { verify, hash16 } = require('./keys')

const gzip = promisify(zlib.gzip)

/**
 * The bytes of one member's file, format 1: gzip of
 *
 *   {"format":1,"key":"<ed25519 public key>","sig":"…"}
 *   {"name","rev","wrote","items","entries"}
 *
 * and in a private room that gzip sealed (keys.js). The signature covers
 * the second line. A file that fails any check is as good as not there:
 * skipping one bad entry would read as "its author deleted it".
 */
const FORMAT = 1
const LIMIT = 256 * 1024 * 1024 // unpacked: a small file must not fill the memory
const SIGNED = Buffer.from(`troparcel member file ${FORMAT}\n`)
const NEWLINE = 10

/** The file is whole, and will never be accepted; waiting does not help. */
class Refused extends Error {
  /** `foreign`: it belongs to a room with another key. */
  constructor(why, foreign = false) { super(why); this.foreign = foreign }
}

/** What an author's own entries start with, so nobody else can claim them. */
const tagOf = member => hash16(member)

async function pack(data, signer, roomKey) {
  let body = Buffer.from(JSON.stringify(data))
  let sig = signer.sign(Buffer.concat([SIGNED, body]))
  let header = Buffer.from(JSON.stringify({ format: FORMAT, key: signer.key, sig }) + '\n')
  let bytes = await gzip(Buffer.concat([header, body]))
  return { bytes: roomKey ? roomKey.sealFile(bytes) : bytes, sig }
}

/** { data, key, sig }; throws Refused, or another error for a file cut or damaged. */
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
  if (end < 0 || format !== FORMAT || !verify(key, Buffer.concat([SIGNED, body]), sig)) throw new Refused('was changed by someone other than its author')
  let data = JSON.parse(body)
  let wrong = check(data)
  if (wrong) throw new Refused(`holds something Troparcel does not know (${wrong})`)
  // Looked up by other members' words: "constructor" must find nothing
  data.items = Object.assign(Object.create(null), data.items)
  return { data, key, sig }
}

const isText = v => typeof v === 'string'
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isPlace = v => isText(v) && /^[ips]:\S+$/.test(v)
const nothing = v => v === null || v === undefined // a field emptied, a tag removed
const VALUE = {
  field: v => nothing(v) || (isText(v.text) && isText(v.type)),
  tag: v => nothing(v) || isText(v.name),
  list: v => nothing(v) || isText(v.name),
  note: v => isObject(v) && isPlace(v.on) && isText(v.html),
  selection: v => isObject(v) && isPlace(v.on) && [v.x, v.y, v.width, v.height].every(Number.isFinite),
  transcription: v => isObject(v) && isPlace(v.on) && isText(v.text),
  item: v => isObject(v) && Array.isArray(v.photos) && v.photos.length > 0 && v.photos.every(p => isObject(p) && isText(p.checksum))
}
const SHARED_KEY = /^(field|tag|list) [ips]:\S+ [^]+$/
const ITEM_KEY = /^item \S+$/

/** What is wrong with a member file's content, or null. */
function check(data) {
  if (!isObject(data) || !isObject(data.entries) || !isObject(data.items)) return 'no entries'
  if (!isText(data.name) || !data.name || data.name.length > 200) return 'its name'
  if (!Number.isSafeInteger(data.rev) || data.rev < 1) return 'its number'
  if (!Object.values(data.items).every(l => Array.isArray(l) && l.every(isText))) return 'its items'
  let own = new RegExp(`^(note|selection|transcription) ${tagOf(data.name)}-[\\w-]+$`)
  for (let [key, e] of Object.entries(data.entries)) {
    if (!SHARED_KEY.test(key) && !ITEM_KEY.test(key) && !own.test(key)) return key
    if (!isObject(e) || !Number.isSafeInteger(e.at) || e.at < 1 || e.at > 2 ** 48 || !VALUE[kindOf(key)](e.v)) return key
  }
  return null
}

module.exports = { pack, unpack, tagOf, Refused }
