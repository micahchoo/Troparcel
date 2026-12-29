'use strict'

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
  if (str.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(str)) return { syncDir: str }

  let match = str.match(/^troparcel:\/\/(file|folder)\/([^?]+)(?:\?(.*))?$/i)
  if (!match) return null
  let [, scheme, where, query] = match
  try { where = decodeURIComponent(where) } catch { return null }
  let result = scheme.toLowerCase() === 'folder'
    ? { syncFolder: where.replace(/\/+$/, '') }
    : { syncDir: /^[a-zA-Z]:[\\/]/.test(where) ? where : '/' + where.replace(/^\//, '') }
  let params = new URLSearchParams(query || '')
  if (params.get('photos') === '1') result.sharePhotos = true
  if (params.has('key')) result.roomKey = params.get('key')
  return result
}

/** The invite for { syncFolder or syncDir, sharePhotos, roomKey }. */
function generateConnectionString({ syncFolder, syncDir, sharePhotos, roomKey }) {
  let where = syncFolder ? `folder/${encodeURIComponent(syncFolder)}` : `file/${encodeURI(String(syncDir || '').replace(/^\//, '')).replace(/[?#]/g, encodeURIComponent)}`
  // The key first: an invite cut short then has half a key, which is refused,
  // and never none, which would be an open room.
  let query = [roomKey && `key=${roomKey}`, sharePhotos && 'photos=1'].filter(Boolean).join('&')
  return `troparcel://${where}${query ? `?${query}` : ''}`
}

module.exports = { parseConnectionString, generateConnectionString }
