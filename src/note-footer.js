'use strict'

/**
 * A collaborator's note ends, in the reader's Tropy, with one small line
 * naming its author: "— alice". The line is a link whose address holds the
 * note's uuid, so a member whose record was lost still knows that the note
 * is not theirs. iiif.js reads the author from it.
 */

/** `author` must already be HTML-escaped. */
const noteFooter = (uuid, author) => `<p><sub><a href="troparcel:${uuid}">— ${author}</a></sub></p>`

/** The uuid in a note's footer, or null. */
function footerUuid(html) {
  let m = String(html || '').match(/href=["']troparcel:([\w-]+)/)
  return m && m[1]
}

module.exports = { noteFooter, footerUuid }
