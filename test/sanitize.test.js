'use strict'

/**
 * What a member's note may bring into another's Tropy, whose window can
 * reach Node. Every row compares the whole output: a check for a missing
 * word also passes when nothing was cleaned.
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const { sanitizeHtml, escapeHtml } = require('../src/sanitize')

const table = (title, rows) => test(title, () => {
  for (let [html, want] of rows) assert.equal(sanitizeHtml(html), want, String(html))
})
const same = rows => rows.map(html => [html, html])

table('what Tropy’s editor writes passes unchanged', same([
  'Hello world',
  '<p>Hello</p><hr><blockquote><p><em>i</em> <strong>b</strong></p></blockquote>',
  '<ul><li>one</li></ul><ol><li>two</li></ol>',
  '<p><sup>up</sup> and <sub>down</sub></p>',
  '<p style="text-align: end">right</p>',
  '<p style="text-align: center">middle</p>',
  '<span style="text-decoration: underline">u</span>',
  '<span style="text-decoration: line-through">s</span>',
  '<span class="line-break"><br></span>',
  '<a href="https://example.com">link</a>',
  'one<br />two'
]))

table('a tag Tropy has no node for goes; its words stay', [
  ...['u', 's', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'code', 'pre', 'div', 'custom'].map(tag => [`<${tag}>words</${tag}>`, 'words']),
  ['<img src="data:image/svg+xml;base64,x">', ''],
  ['Hello <!-- comment --> World', 'Hello  World']
])

table('a dangerous tag goes with everything in it', [
  ['<p>a</p><script>alert(1)</script><p>b</p>', '<p>a</p><p>b</p>'],
  ['<ScRiPt>alert(1)</ScRiPt>', ''],
  ['<script\t>alert(1)</script >', ''],
  ['<script\n>alert(1)</script>', ''],
  ['<script>alert(1)', ''],
  ['<script><script>alert(1)</script></script><p>ok</p>', '<p>ok</p>'],
  ['<style>body{display:none}</style><p>ok</p>', '<p>ok</p>'],
  ['<iframe src="evil.com"></iframe><p>ok</p>', '<p>ok</p>'],
  ['<svg onload="alert(1)"><foreignObject><body onload="alert(1)"></body></foreignObject></svg>', ''],
  ['<math><maction actiontype="statusline#http://evil.com">x</maction></math>', ''],
  ['<template><script>alert(1)</script></template>', ''],
  ['<object data="data:text/html,<script>alert(1)</script>"></object>', ''],
  ['<embed src="javascript:alert(1)">', ''],
  ['<noscript><img src=x onerror=alert(1)></noscript>', ''],
  ['<noscript><p title="</noscript><img src=x onerror=alert(1)>">', '">'],
  ['<xmp><script>alert(1)</script></xmp>', ''],
  ['<plaintext><script>alert(1)</script>', '']
])

table('an attribute not on the list goes', [
  ...['onclick', 'onerror', 'onfocus', 'on&#x63;lick', '&#111;nclick', 'data-evil', 'id'].map(a => [`<p ${a}="alert(1)">ok</p>`, '<p>ok</p>']),
  ['<p class=foo onclick=alert(1)>ok</p>', '<p class="foo">ok</p>'],
  ...['width: expression(alert(1))', 'background: url(javascript:alert(1))', '-moz-binding: url(evil.xml#xss)', 'behavior: url(xss.htc)',
    'position: fixed; z-index: 9999', 'text-align: expression(alert(1))', '@import url(evil.css)'].map(css => [`<p style="${css}">ok</p>`, '<p>ok</p>']),
  ['<span style="text-decoration: underline; background: red">x</span>', '<span style="text-decoration: underline">x</span>']
])

table('a link to anything but the web or an address loses its target', [
  'javascript:alert(1)', '&#x6A;avascript:alert(1)', '&#106;avascript:alert(1)',
  '&#x6A;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3A;alert(1)',
  'java\tscript:alert(1)', 'java\nscript:alert(1)', 'java\rscript:alert(1)', 'java\x00script:alert(1)', '\x01javascript:alert(1)',
  'vbscript:alert(1)', 'data:text/html,<script>alert(1)</script>', '//evil.com/steal'
].map(url => [`<a href="${url}">link</a>`, '<a>link</a>']))

table('broken HTML stays harmless', [
  [null, ''],
  ['<p>Hello<script', '<p>Hello'],
  ['<p>ok</p><img src=x onerror=alert(1)', '<p>ok</p>'],
  ['1 < 2 and 3 > 1', '1 &lt; 2 and 3 > 1'],
  [`<${'a'.repeat(40)}>text`, `&lt;${'a'.repeat(40)}>text`]
])

test('escapeHtml leaves nothing HTML could read', () => {
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml('<a href="x">it\'s & so</a>'), '&lt;a href=&quot;x&quot;&gt;it&#x27;s &amp; so&lt;/a&gt;')
})
