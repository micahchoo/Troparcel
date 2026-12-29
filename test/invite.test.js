'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

describe('an invite', () => {
  const { parseConnectionString, generateConnectionString } = require('../src/connection-string')

  it('names a folder by path', () => {
    assert.deepEqual(parseConnectionString('troparcel://file/home/a/sync'), { syncDir: '/home/a/sync' })
    assert.deepEqual(parseConnectionString('/home/a/sync'), { syncDir: '/home/a/sync' })
    assert.deepEqual(parseConnectionString('troparcel://file/C:/Users/a/Dropbox/sync'), { syncDir: 'C:/Users/a/Dropbox/sync' })
  })

  it('is written as it was read', () => {
    let key = 'k'.repeat(43)
    for (let s of ['troparcel://file/home/a/sync?photos=1', 'troparcel://file/C:/Users/a/sync', `troparcel://folder/old%20letters?photos=1&key=${key}`]) {
      assert.equal(generateConnectionString(parseConnectionString(s)), s)
    }
  })

  it('is null for anything else', () => {
    for (let s of ['', null, undefined, 'letters', 'ws://host:2468', 'troparcel://ws/host:2468/letters', 'troparcel://ftp/host/room']) {
      assert.equal(parseConnectionString(s), null)
    }
  })
})

describe('folder-first rooms', () => {
  const fs = require('fs'), os = require('os'), path = require('path')
  const { parseConnectionString, generateConnectionString } = require('../src/connection-string')
  const { findRoomFolder, syncRoots } = require('../src/sync-folders')

  it('troparcel://folder/<name> names a folder, not a path', () => {
    let c = parseConnectionString('troparcel://folder/tropy-letters?photos=1')
    assert.equal(c.syncFolder, 'tropy-letters')
    assert.equal(c.sharePhotos, true)
    assert.equal(generateConnectionString(c), 'troparcel://folder/tropy-letters?photos=1')
  })

  it('finds the folder in whichever sync client this computer has', () => {
    let home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
    fs.mkdirSync(path.join(home, 'Dropbox', 'Research', 'tropy-letters'), { recursive: true })
    fs.mkdirSync(path.join(home, 'Nextcloud'), { recursive: true })
    let roots = syncRoots(home)
    assert.deepEqual(roots.map(r => r[0]).sort(), ['Dropbox', 'Nextcloud'])
    assert.equal(findRoomFolder('tropy-letters', roots), path.join(home, 'Dropbox', 'Research', 'tropy-letters'))
    assert.equal(findRoomFolder('missing', roots), null)
  })
})

describe('reading a pasted invite', () => {
  const fs = require('fs'), os = require('os'), path = require('path')
  const { readInvite } = require('../src/control')
  const { syncRoots } = require('../src/sync-folders')
  let home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
  fs.mkdirSync(path.join(home, 'Nextcloud', 'tropy-letters'), { recursive: true })
  let roots = syncRoots(home)

  it('takes the invite out of what a chat or an email wraps around it', () => {
    for (let pasted of [
      'troparcel://folder/tropy-letters',
      '  <troparcel://folder/tropy-letters>  ',
      '"troparcel://folder/tropy-letters".',
      '`troparcel://file/mnt/share/letters?photos=1`',
      'Here is the invite: troparcel://file/mnt/share/letters?photos=1\nsee you there'
    ]) assert.match(readInvite(pasted, roots), /^troparcel:\/\/[^\s"`<>]+[^.\s"`<>]$/, pasted)
  })

  it('says what a wrong address is, and what to paste instead', () => {
    assert.throws(() => readInvite('', roots), /Paste the invite/)
    assert.throws(() => readInvite('http://127.0.0.1:41234/9f8e7d/', roots), /address of this page/)
    assert.throws(() => readInvite('https://cloud.example.org/s/aB3dE', roots), /share link.*accept the share/s)
    assert.throws(() => readInvite('https://troparcel.example.org', roots), /web address, not an invite/)
    assert.throws(() => readInvite('tropy-letters', roots), /starts with troparcel:\/\//)
  })

  it('refuses a folder room this computer does not have yet', () => {
    assert.throws(() => readInvite('troparcel://folder/tropy-ledgers', roots), /no folder named “tropy-ledgers” in Nextcloud/)
  })
})

describe('starting a room from the setup page', () => {
  const fs = require('fs'), os = require('os'), path = require('path')
  const { newRoom } = require('../src/control')
  const { parseConnectionString } = require('../src/connection-string')
  const { syncRoots } = require('../src/sync-folders')
  let home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
  fs.mkdirSync(path.join(home, 'Nextcloud'), { recursive: true })
  let roots = syncRoots(home)
  let nextcloud = path.join(home, 'Nextcloud')

  it('makes the folder in the chosen sync folder; the invite names it', () => {
    let r = newRoom({ root: nextcloud, room: 'tropy-letters' }, roots)
    assert.ok(fs.statSync(path.join(nextcloud, 'tropy-letters')).isDirectory())
    assert.equal(r.connection, 'troparcel://folder/tropy-letters')
  })

  it('a project room carries photos=1', () => {
    let r = newRoom({ root: nextcloud, room: 'tropy-ledgers', photos: true }, roots)
    assert.equal(parseConnectionString(r.connection).sharePhotos, true)
  })

  it('another folder: any folder on this computer, named by its path', () => {
    let share = fs.mkdtempSync(path.join(os.tmpdir(), 'share-'))
    let r = newRoom({ path: share, room: 'tropy-letters', photos: true }, roots)
    assert.ok(fs.statSync(path.join(share, 'tropy-letters')).isDirectory())
    let c = parseConnectionString(r.connection)
    assert.equal(c.syncDir, path.join(share, 'tropy-letters'))
    assert.equal(c.sharePhotos, true)
  })

  it('says what is wrong with the folder', () => {
    assert.throws(() => newRoom({ path: '/no/such/folder', room: 'x' }, roots), /There is no folder at “\/no\/such\/folder”/)
    assert.throws(() => newRoom({ path: 'Documents/share', room: 'x' }, roots), /full path, starting with \//)
    assert.throws(() => newRoom({ root: '/somewhere/else', room: 'x' }, roots), /Choose one of the folders listed/)
    assert.throws(() => newRoom({ root: nextcloud, room: '' }, roots), /Give the room a name/)
    assert.throws(() => newRoom({ root: nextcloud, room: 'a/b' }, roots), /cannot contain/)
  })
})
