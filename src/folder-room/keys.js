'use strict'

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { nameOf } = require('./plan')

/** Who `ada~1a2b3c4d` is: names compare without case, in one Unicode form. */
const personOf = member => nameOf(member).normalize('NFC').toLowerCase()

/** `text` as a file name on every system. Two texts may give the same one. */
const safeName = text => text.replace(/[^\p{L}\p{N}_.@~-]/gu, '_').slice(0, 80)

const hash16 = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)

// DER prefix of an ed25519 SubjectPublicKeyInfo; the 32-byte key follows it.
const SPKI = Buffer.from('302a300506032b6570032100', 'hex')

/** Did the holder of `key` (base64url) sign `bytes`? */
function verify(key, bytes, sig) {
  try {
    let raw = Buffer.from(key, 'base64url')
    if (raw.length !== 32 || raw.toString('base64url') !== key) return false
    let pub = crypto.createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' })
    return crypto.verify(null, bytes, pub, Buffer.from(sig, 'base64url'))
  } catch { return false }
}

/**
 * One person's ed25519 key: it proves that a file is theirs. All their
 * projects use it, and a second computer needs a copy of its file.
 */
class Signer {
  constructor(file, privateKey) {
    this.file = file
    this.private = privateKey
    this.key = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(SPKI.length).toString('base64url')
  }

  /** The key of `member` in `dir`, made on first use. */
  static load(dir, member) {
    let person = personOf(member)
    let safe = safeName(person)
    let file = path.join(dir, `${safe}${safe === person ? '' : `-${hash16(person)}`}.json`)
    if (!fs.existsSync(file)) {
      let { privateKey } = crypto.generateKeyPairSync('ed25519')
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      try {
        fs.writeFileSync(file, JSON.stringify({ name: person, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600, flag: 'wx' })
      } catch (err) { if (err.code !== 'EEXIST') throw err } // another window was first
    }
    // A new key here would shut this person out of their own work.
    try { return new Signer(file, crypto.createPrivateKey(JSON.parse(fs.readFileSync(file, 'utf8')).privateKey)) } catch (err) {
      throw new Error(`Your key file “${file}” cannot be read (${err.message}). Put back a copy of it. Nothing was shared.`)
    }
  }

  sign(bytes) { return crypto.sign(null, bytes, this.private).toString('base64url') }
}

/**
 * The key of a private room, from its invite: what the sync service stores
 * says nothing about names, notes or photos.
 *
 *   sealed = "TPS1" | key id (8) | iv (12) | tag (16) | AES-256-GCM
 *
 * The first 12 bytes are associated data. Each use has a key of its own.
 */
class RoomKey {
  constructor(secret) {
    let raw = Buffer.from(String(secret), 'base64url')
    if (raw.length !== 32) throw new Error('The key in this invite is not complete. Copy the whole invite again.')
    let derive = (label, n = 32) => Buffer.from(crypto.hkdfSync('sha256', raw, Buffer.alloc(0), `troparcel ${label}`, n))
    this.keys = { file: derive('file'), photo: derive('photo'), photoIv: derive('photo iv'), name: derive('name') }
    this.head = Buffer.concat([Buffer.from('TPS1'), derive('key id', 8)])
  }

  static generate() { return crypto.randomBytes(32).toString('base64url') }

  /** Was this sealed with another room's key? A cut file does not say. */
  isForeign(sealed) {
    return sealed.length >= 12 && sealed.subarray(0, 4).equals(this.head.subarray(0, 4)) && !sealed.subarray(0, 12).equals(this.head)
  }

  memberName(member) { return this.hidden(`member\n${member}`) }
  photoName(checksum) { return this.hidden(`photo\n${checksum}`) }
  hidden(text) { return crypto.createHmac('sha256', this.keys.name).update(text).digest('hex').slice(0, 32) }

  sealFile(bytes) { return this.seal(this.keys.file, crypto.randomBytes(12), bytes) }
  openFile(sealed) { return this.open(this.keys.file, sealed) }

  /** The same photo seals to the same bytes, so two members who share it make no conflicted copy. */
  sealPhoto(bytes) { return this.seal(this.keys.photo, crypto.createHmac('sha256', this.keys.photoIv).update(bytes).digest().subarray(0, 12), bytes) }
  openPhoto(sealed) { return this.open(this.keys.photo, sealed) }

  seal(key, iv, bytes) {
    let cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(this.head)
    let body = Buffer.concat([cipher.update(bytes), cipher.final()])
    return Buffer.concat([this.head, iv, cipher.getAuthTag(), body])
  }

  /** Throws when the bytes are cut, changed, or sealed with another key. */
  open(key, sealed) {
    if (sealed.length < 40 || !sealed.subarray(0, 12).equals(this.head)) throw new Error('not sealed with this key')
    let decipher = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(12, 24))
    decipher.setAAD(this.head)
    decipher.setAuthTag(sealed.subarray(24, 40))
    return Buffer.concat([decipher.update(sealed.subarray(40)), decipher.final()])
  }
}

module.exports = { Signer, RoomKey, verify, personOf, safeName, hash16 }
