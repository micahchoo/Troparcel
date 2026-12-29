'use strict'

const WINDOWS = /^([a-zA-Z]:[\\/]|\\\\)/ // C:\, C:/ or \\server

/**
 * An invite: where the group's shared folder is.
 *
 *   troparcel://folder/tropy-letters     a folder of that name in this
 *                                        computer's Nextcloud, Dropbox…
 *                                        (sync-folders.js)
 *   troparcel://file/path/to/folder      a folder at that path
 *   /path/to/folder                      the same, as a bare path
 *
 * Spaces and other special characters are written as in a web address.
 *
 * `?photos=1` makes a project room: photos travel too (`sharePhotos`).
 * `?key=<43 characters>` makes a private room (`roomKey`): anyone with the
 * invite can read it, so send it like a password.
 *
 * @returns {{ syncFolder?, syncDir?, sharePhotos?, roomKey? } | null} null: not an invite
 */
function parseConnectionString(str) {
  str = typeof str === 'string' ? str.trim() : ''
  if (str.startsWith('/') || WINDOWS.test(str)) return { syncDir: str }

  let match = str.match(/^troparcel:\/\/(file|folder)\/([^?]+)(?:\?(.*))?$/i)
  if (!match) return null
  let [, scheme, where, query] = match
  try { where = decodeURIComponent(where) } catch { return null }
  let result = scheme.toLowerCase() === 'folder'
    ? { syncFolder: where.replace(/\/+$/, '') }
    : { syncDir: WINDOWS.test(where) ? where : '/' + where.replace(/^\//, '') }
  let params = new URLSearchParams(query || '')
  if (params.get('photos') === '1') result.sharePhotos = true
  if (params.has('key')) result.roomKey = params.get('key')
  return result
}

// encodeURIComponent leaves ! ' ( ) *, which a sentence around the invite may end with.
const encode = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** The invite for { syncFolder or syncDir, sharePhotos, roomKey }. */
function generateConnectionString({ syncFolder, syncDir, sharePhotos, roomKey }) {
  let where = syncFolder
    ? `folder/${encode(syncFolder)}`
    : `file/${String(syncDir || '').replace(/^\//, '').split('/').map(encode).join('/').replace(/^([a-zA-Z])%3A/, '$1:')}`
  // The key first: an invite cut short then has half a key, which is refused,
  // and never none, which would be an open room.
  let query = [roomKey && `key=${roomKey}`, sharePhotos && 'photos=1'].filter(Boolean).join('&')
  return `troparcel://${where}${query ? `?${query}` : ''}`
}

module.exports = { parseConnectionString, generateConnectionString }
