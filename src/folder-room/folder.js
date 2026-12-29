'use strict'

const fs = require('fs')
const path = require('path')

/**
 * The room: a folder the group already syncs (Nextcloud, Dropbox, a network
 * share). One JSON file per member and project, and only that member writes
 * it, so no write can meet another. `photos/<md5>` holds shared photos.
 */
class Folder {
  constructor(dir, me, device) {
    Object.assign(this, { dir, me, device, rev: 0, last: null, good: new Map() })
    this.own = path.join(dir, `${me.replace(/[^\p{L}\p{N}_.@~-]/gu, '_')}.json`)
  }

  mustExist() {
    if (!fs.existsSync(this.dir)) throw new Error(`The shared folder “${this.dir}” is not on this computer.`)
  }

  /** Changes when any member's file does. */
  stamp() {
    this.mustExist()
    return fs.readdirSync(this.dir).filter(n => n.endsWith('.json')).map(n => {
      try { return `${n}:${stampOf(path.join(this.dir, n))}` } catch { return n }
    }).join('|')
  }

  /**
   * Every member's file, the newest where a sync app left a conflicted copy.
   * A file still being copied does not parse: its last good version stands
   * in, and until there is one the member is listed in `unreadable`.
   */
  read() {
    this.mustExist()
    let files = new Map()
    let unreadable = []
    for (let name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue
      let file = path.join(this.dir, name)
      try {
        let stamp = stampOf(file)
        let hit = this.good.get(name)
        if (!hit || hit.stamp !== stamp) {
          let data = JSON.parse(fs.readFileSync(file, 'utf8'))
          if (typeof data.name !== 'string' || !data.entries) throw new Error('not a member file')
          this.good.set(name, { stamp, data })
        }
      } catch {
        if (file === this.own) this.last = null
        if (!this.good.has(name)) { unreadable.push(name); continue }
      }
      let { data } = this.good.get(name)
      let other = files.get(data.name)
      if (!other || data.rev > other.rev) files.set(data.name, data)
    }
    let mine = files.get(this.me)
    // Damaged or put back to an older version by a sync app: write it again.
    if (!mine || mine.rev !== this.rev) this.last = null
    if (mine) this.rev = Math.max(this.rev, mine.rev)
    return { files: [...files.values()], unreadable, elsewhere: !!mine && mine.device !== this.device }
  }

  write(content) {
    let body = JSON.stringify(content)
    if (body === this.last) return false
    let tmp = `${this.own}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ name: this.me, device: this.device, rev: ++this.rev, wrote: new Date().toISOString(), ...content }))
    fs.renameSync(tmp, this.own)
    this.last = body
    return true
  }
}

function stampOf(file) {
  let { mtimeMs, size, ino } = fs.statSync(file)
  return `${mtimeMs}:${size}:${ino}`
}

module.exports = { Folder }
