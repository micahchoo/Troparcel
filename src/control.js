'use strict'

const fs = require('fs')
const path = require('path')
const { parseConnectionString, generateConnectionString } = require('./connection-string')
const { RoomKey, checkName } = require('./folder-room/keys')
const { syncRoots, findRoomFolder, createRoomFolder } = require('./sync-folders')

/**
 * What the dashboard shows and does, for one Troparcel plugin instance.
 *
 *   status(plugin)                 → the JSON the page renders
 *   perform(plugin, action, input) → a message, or throws one
 *
 * Settings are changed the way Preferences > Plugins changes them: by
 * writing this plugin's entry in Tropy's plugin config.json. Tropy notices
 * and re-creates the plugin with them, no restart needed.
 */

function configured(options) {
  return !!(options.connectionGiven && options.userId)
}

/** What to send a new member, and what they must do first. */
function invite({ syncFolder, syncDir, sharePhotos, roomKey }) {
  let name = syncFolder || (syncDir && path.basename(syncDir))
  if (!name) return null
  let text = generateConnectionString({ syncFolder: name, sharePhotos, roomKey })
  let client = syncDir ? (syncRoots().find(([, root]) => syncDir.startsWith(root)) || [])[0] : null
  // Outside every sync folder Troparcel knows, a member's copy may sit
  // anywhere: tell them how to name theirs (readInvite accepts it).
  let elsewhere = syncDir && !client
    ? ` Troparcel looks for it in their Nextcloud, Dropbox or other sync folder; if their copy is somewhere else, they write file and its path in place of folder/${name}, for example ${text.replace(/folder\/[^?]*/, generateConnectionString({ syncDir }).slice('troparcel://'.length))}`
    : ''
  return {
    text,
    how: `First share the folder “${name}” with them${client ? ` in ${client}` : ''}. Then send them this invite, to paste into Troparcel’s setup page.${roomKey ? ' Anyone who has it can read the room, so send it as you would a password.' : ''}${elsewhere}`
  }
}

function status(plugin) {
  let o = plugin.options
  return {
    version: require('../package.json').version,
    configured: configured(o),
    options: { connection: o.connectionGiven || '', userId: o.userId || '' },
    syncRoots: syncRoots(),
    invite: configured(o) ? invite(o) : null,
    engine: plugin.engine && plugin.engine.ready ? plugin.engine.dashboardStatus() : null,
    problems: plugin.journal.problems()
  }
}

/**
 * The invite in what someone pasted, or an error that says what they
 * pasted instead and what to do. A chat or an email client wraps the
 * invite in quotes, angle brackets or a sentence; the people most likely
 * to paste the wrong thing paste a web address: the sync service's share
 * link, or this page's own address.
 */
function readInvite(pasted, roots = syncRoots()) {
  let text = String(pasted || '').trim()
  if (!text) throw new Error('Paste the invite someone in your group sent you. It starts with troparcel://')
  let found = text.match(/troparcel:\/\/[^\s"'`<>“”„‘’‚«»‹›]+/i)
  if (found) text = found[0].replace(/[.,;:!?)\]]+$/, '')
  else text = text.replace(/^["'`<]+|["'`>.]+$/g, '')

  let web = text.match(/^https?:\/\/([^/:]+)/i)
  if (web) {
    if (/^(127\.0\.0\.1|localhost)$/i.test(web[1])) {
      throw new Error('That is the address of this page, not an invite. Paste the invite someone in your group sent you. It starts with troparcel://')
    }
    if (/dropbox\.com|drive\.google\.com|1drv\.ms|onedrive|sharepoint|\/s\/|\/f\//i.test(text)) {
      throw new Error('That is a share link from a sync service. Open it and accept the share, so the folder is on this computer. Then paste the invite, which starts with troparcel://')
    }
    throw new Error('That is a web address, not an invite. Ask the person who invited you for the invite. It starts with troparcel://')
  }
  let options = parseConnectionString(text)
  if (!options) throw new Error('That is not an invite. An invite starts with troparcel://, for example troparcel://folder/tropy-letters')
  if (options.roomKey !== undefined) new RoomKey(options.roomKey) // throws when the invite was cut

  if (options.syncFolder && !findRoomFolder(options.syncFolder, roots)) {
    let where = roots.length ? `in ${[...new Set(roots.map(r => r[0]))].join(' or ')}` : 'on this computer, and no Nextcloud, Dropbox or other sync folder either'
    throw new Error(`There is no folder named “${options.syncFolder}” ${where}. Accept the share in your sync app and wait until the folder appears, then paste the invite again. If your copy of the folder is somewhere else, write file and its path in place of folder/${options.syncFolder}, for example troparcel://file/mnt/share/${options.syncFolder}.`)
  }
  return text
}

/**
 * Make a new room's folder and the connection that names it.
 *
 *   newRoom({ root, room, photos, encrypt })  // in a sync folder listed on the page
 *   newRoom({ path, room, photos, encrypt })  // in any folder on this computer
 *
 * `photos` makes a project room, `encrypt` a private one.
 * A room in a sync folder is named by its folder's name, which finds it on
 * every member's computer; one elsewhere, by its path on this computer.
 */
function newRoom({ root, path: where, room, photos = false, encrypt = false }, roots = syncRoots()) {
  let kind = { sharePhotos: photos, roomKey: encrypt ? RoomKey.generate() : null }
  let name = String(room || '').trim()
  if (!name) throw new Error('Give the room a name, such as tropy-letters.')
  if (/[\\/]/.test(name)) throw new Error('A room name cannot contain / or \\.')
  let dir
  if (where) {
    where = String(where).trim()
    if (!path.isAbsolute(where)) throw new Error('Give the folder’s full path, starting with / (or a drive letter, such as C:\\, on Windows).')
    let stat = null
    try { stat = fs.statSync(where) } catch { /* below */ }
    if (!stat || !stat.isDirectory()) throw new Error(`There is no folder at “${where}” on this computer.`)
    dir = createRoomFolder(where, name)
    return { name, dir, connection: generateConnectionString({ syncDir: dir, ...kind }) }
  }
  if (!roots.some(([, r]) => r === root)) throw new Error('Choose one of the folders listed, or Another folder.')
  dir = createRoomFolder(root, name)
  // By its name alone, a folder of the same name in another sync app may be found first.
  let place = findRoomFolder(name, roots) === dir ? { syncFolder: name } : { syncDir: dir }
  return { name, dir, connection: generateConnectionString({ ...place, ...kind }) }
}

async function perform(plugin, action, input) {
  let engine = plugin.engine
  switch (action) {
    case 'setup': {
      let connection = readInvite(input.connection)
      let userId = String(input.userId || '').trim()
      checkName(userId)
      writeSettings(plugin, { connection, userId })
      return 'Saved. Troparcel is connecting…'
    }
    case 'create-room': {
      let userId = String(input.userId || plugin.options.userId || '').trim()
      if (!userId) throw new Error('Fill in “Your name” first: others see it on your work.')
      checkName(userId)
      let { connection, name } = newRoom(input)
      writeSettings(plugin, { connection, userId })
      return `Room “${name}” created. Share its folder with your group, then send them the invite below.`
    }
    case 'resolve':
      if (!engine) throw new Error('Troparcel is not connected yet.')
      await engine.resolveConflict(input.identity, input.field, input.choice)
      return input.choice === 'theirs' ? 'Their value is in your project now.' : 'Your value is being sent to the group.'
    case 'share':
      if (!engine) throw new Error('Troparcel is not connected yet.')
      await engine.share()
      return 'Your changes were shared.'
    case 'receive':
      if (!engine) throw new Error('Troparcel is not connected yet.')
      await engine.receive()
      return 'Received what the group shared.'
    default:
      throw new Error(`Unknown action: ${action}`)
  }
}

/**
 * Change this plugin's settings in Tropy's plugin config.json. The entry
 * is the Troparcel one whose options are this instance's, so a second
 * Troparcel entry (one that publishes IIIF) is never touched.
 */
function writeSettings(plugin, changes) {
  let file = plugin.configFile()
  if (!file || !fs.existsSync(file)) throw new Error('Could not find Tropy’s plugin settings. Change them in Preferences › Plugins instead.')
  let config = JSON.parse(fs.readFileSync(file, 'utf8'))
  let mine = JSON.stringify(plugin.rawOptions || {})
  let entry = config.find(e => e.plugin === 'troparcel' && JSON.stringify(e.options || {}) === mine) ||
    config.find(e => e.plugin === 'troparcel' && !(e.options || {}).iiifFolder)
  if (!entry) throw new Error('Could not find Troparcel in Tropy’s plugin settings.')
  entry.options = { ...(entry.options || {}), ...changes }
  // Tropy lists the entry under File › Export by this name; give an
  // unnamed one a recognisable name, never rename one the owner chose.
  if (!entry.name) entry.name = 'Troparcel'
  let tmp = `${file}.troparcel-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2))
  fs.renameSync(tmp, file)
}

module.exports = { status, perform, invite, readInvite, newRoom, writeSettings }
