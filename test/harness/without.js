'use strict'

/**
 * Loads one source file with a piece taken out, to see that a test notices:
 *
 *   WITHOUT='["changed.js", "<piece>", "<instead>"]' node --import ./test/harness/without.js …
 */
const Module = require('node:module')
const path = require('node:path')
const [file, piece, instead] = JSON.parse(process.env.WITHOUT)
const { _compile } = Module.prototype
Module.prototype._compile = function (text, name) {
  if (path.basename(name) === file && name.includes('folder-room')) {
    if (text.split(piece).length !== 2) throw new Error(`${file} must have this once: ${piece}`)
    text = text.replace(piece, () => instead)
  }
  return _compile.call(this, text, name)
}
