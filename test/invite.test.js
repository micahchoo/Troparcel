'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const { parseConnectionString, generateConnectionString } = require('../src/connection-string')

describe('an invite', () => {

  it('names a folder by path', () => {
    assert.deepEqual(parseConnectionString('troparcel://file/home/a/sync'), { syncDir: '/home/a/sync' })
    assert.deepEqual(parseConnectionString('/home/a/sync'), { syncDir: '/home/a/sync' })
    assert.deepEqual(parseConnectionString('troparcel://file/C:/Users/a/Dropbox/sync'), { syncDir: 'C:/Users/a/Dropbox/sync' })
  })

  it('is written as it was read', () => {
    let key = 'k'.repeat(43)
    for (let s of ['troparcel://file/home/a/sync?photos=1', 'troparcel://file/C:/Users/a/sync', `troparcel://folder/old%20letters?key=${key}&photos=1`, 'troparcel://file/mnt/Letters%201890%3F']) {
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
    let file = 'troparcel://file/mnt/share/letters?photos=1'
    let secret = `troparcel://file/mnt/share/letters?key=${'k'.repeat(42)}A&photos=1`
    for (let [pasted, invite] of [
      ['troparcel://folder/tropy-letters', 'troparcel://folder/tropy-letters'],
      ['  <troparcel://folder/tropy-letters>  ', 'troparcel://folder/tropy-letters'],
      ['"troparcel://folder/tropy-letters".', 'troparcel://folder/tropy-letters'],
      ['`' + file + '`', file],
      [`Here is the invite: ${file}\nsee you there`, file],
      [`"${secret}", he wrote`, secret]
    ]) assert.equal(readInvite(pasted, roots), invite, pasted)
  })

  it('says what a wrong address is, and what to paste instead', () => {
    assert.throws(() => readInvite('', roots), /Paste the invite/)
    assert.throws(() => readInvite('http://127.0.0.1:41234/9f8e7d/', roots), /address of this page/)
    assert.throws(() => readInvite('https://cloud.example.org/s/aB3dE', roots), /share link.*accept the share/s)
    assert.throws(() => readInvite('https://troparcel.example.org', roots), /web address, not an invite/)
    assert.throws(() => readInvite('tropy-letters', roots), /starts with troparcel:\/\//)
  })

  it('refuses a private invite that was cut short, wherever it was cut', () => {
    let key = 'k'.repeat(42) + 'A'
    let whole = generateConnectionString({ syncFolder: 'tropy-letters', roomKey: key, sharePhotos: true })
    assert.equal(parseConnectionString(readInvite(whole, roots)).roomKey, key)
    let from = whole.indexOf('key=') + 4
    for (let end = from; end < from + 43; end++) assert.throws(() => readInvite(whole.slice(0, end), roots), /not complete/, `${end}`)
  })

  it('takes a path with a space, whole', () => {
    let key = 'k'.repeat(42) + 'A'
    let c = parseConnectionString(readInvite(generateConnectionString({ syncDir: '/mnt/share/Letters 1890', roomKey: key }), roots))
    assert.deepEqual(c, { syncDir: '/mnt/share/Letters 1890', roomKey: key })
  })

  it('finds the folder again, whatever is in its name, in whatever the invite is wrapped', () => {
    for (let name of ['letters (2)', "ada's letters", 'a?b', 'wow!', '50% *new*', 'Büro #3', 'a & b']) {
      fs.mkdirSync(path.join(home, 'Nextcloud', name))
      for (let where of [{ syncFolder: name }, { syncDir: path.join(home, 'Nextcloud', name) }]) {
        let text = generateConnectionString({ ...where, sharePhotos: true })
        for (let pasted of [text, `“${text}”`, `‘${text}’`, `(${text}).`, `«${text}»`]) {
          assert.deepEqual(parseConnectionString(readInvite(pasted, roots)), { ...where, sharePhotos: true }, pasted)
        }
      }
    }
  })

  it('keeps a Windows path', () => {
    for (let syncDir of ['C:\\Users\\Ada L\\letters (2)', 'D:/letters', '\\\\nas\\share\\letters']) {
      assert.deepEqual(parseConnectionString(readInvite(generateConnectionString({ syncDir }), roots)), { syncDir })
      assert.deepEqual(parseConnectionString(syncDir), { syncDir })
    }
  })

  it('refuses a folder room this computer does not have yet', () => {
    assert.throws(() => readInvite('troparcel://folder/tropy-ledgers', roots), /no folder named “tropy-ledgers” in Nextcloud/)
  })
})

describe('starting a room from the setup page', () => {
  const fs = require('fs'), os = require('os'), path = require('path')
  const { newRoom } = require('../src/control')
  const { syncRoots, findRoomFolder } = require('../src/sync-folders')
  let home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
  fs.mkdirSync(path.join(home, 'Nextcloud'), { recursive: true })
  let roots = syncRoots(home)
  let nextcloud = path.join(home, 'Nextcloud')

  it('makes the folder in the chosen sync folder; the invite names it', () => {
    let r = newRoom({ root: nextcloud, room: 'tropy-letters' }, roots)
    assert.ok(fs.statSync(path.join(nextcloud, 'tropy-letters')).isDirectory())
    assert.equal(r.connection, 'troparcel://folder/tropy-letters')
  })

  it('in a second sync app: the room is the new folder, not one of that name elsewhere', () => {
    fs.mkdirSync(path.join(home, 'Dropbox'))
    for (let [first, second] of [['Dropbox', 'Nextcloud'], ['Nextcloud', 'Dropbox']]) {
      let room = `diaries of ${first}`
      fs.mkdirSync(path.join(home, first, room))
      let root = path.join(home, second)
      let c = parseConnectionString(newRoom({ root, room, photos: true, encrypt: true }, syncRoots(home)).connection)
      assert.equal(c.syncDir || findRoomFolder(c.syncFolder, syncRoots(home)), path.join(root, room))
      assert.ok(c.sharePhotos && c.roomKey)
    }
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
