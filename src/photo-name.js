'use strict'

/** A photo's name in every Tropy: its checksum, and for the later pages of a PDF, which all have that of the file, their page. */
module.exports = p => p.page ? `${p.checksum}.${p.page}` : p.checksum
