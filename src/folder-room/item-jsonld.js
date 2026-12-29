'use strict'

const path = require('path')

/** An item and its photos in the form Tropy's import reads. */

const TROPY = 'https://tropy.org/v1/tropy#'
// The photo fields Tropy's JSON-LD import reads (src/common/export.js).
const PHOTO_FIELDS = [
  'checksum', 'mimetype', 'filename', 'width', 'height', 'size',
  'orientation', 'page', 'density', 'color'
]
const DC_TITLE = 'http://purl.org/dc/elements/1.1/title'

function pickPhotoFields(photo) {
  let out = {}
  for (let f of PHOTO_FIELDS) if (photo[f] != null) out[f] = photo[f]
  return out
}

function extension(photo) {
  let ext = photo.filename && path.extname(photo.filename)
  if (ext) return ext.toLowerCase()
  let sub = String(photo.mimetype || '').split('/')[1] || 'bin'
  return '.' + sub.replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '')
}

/** One item in Tropy's JSON-LD export form, with full IRIs. */
function toJsonLd({ record, files }) {
  let lit = value => [{ '@value': value }]
  let node = {
    '@type': [`${TROPY}Item`],
    [`${TROPY}photo`]: [{
      '@list': record.photos.map((p, i) => {
        let photo = {
          '@type': [`${TROPY}Photo`],
          [`${TROPY}path`]: lit(files[i]),
          [`${TROPY}protocol`]: lit('file')
        }
        for (let f of PHOTO_FIELDS) if (p[f] != null) photo[`${TROPY}${f}`] = lit(p[f])
        // Any other key is photo metadata to Tropy's import: the photo's name
        if (p.title) photo[DC_TITLE] = lit(p.title)
        return photo
      })
    }]
  }
  if (record.title) node[DC_TITLE] = lit(record.title)
  if (record.template) node[`${TROPY}template`] = [{ '@id': record.template }]
  return node
}

module.exports = { toJsonLd, pickPhotoFields, extension }
