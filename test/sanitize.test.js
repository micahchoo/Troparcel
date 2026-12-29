'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

describe('sanitize', () => {
  const { sanitizeHtml, escapeHtml } = require('../src/sanitize')

  describe('sanitizeHtml', () => {
    it('returns empty string for null/undefined', () => {
      assert.equal(sanitizeHtml(null), '')
      assert.equal(sanitizeHtml(undefined), '')
      assert.equal(sanitizeHtml(''), '')
    })

    it('passes through plain text', () => {
      assert.equal(sanitizeHtml('Hello world'), 'Hello world')
    })

    it('keeps safe HTML tags', () => {
      assert.equal(sanitizeHtml('<p>Hello</p>'), '<p>Hello</p>')
      assert.equal(sanitizeHtml('<em>italic</em>'), '<em>italic</em>')
      assert.equal(sanitizeHtml('<strong>bold</strong>'), '<strong>bold</strong>')
    })

    it('strips script tags and their content', () => {
      let result = sanitizeHtml('<p>Hello</p><script>alert("xss")</script><p>World</p>')
      assert.equal(result, '<p>Hello</p><p>World</p>')
    })

    it('strips style tags and their content', () => {
      let result = sanitizeHtml('<style>body{display:none}</style><p>ok</p>')
      assert.equal(result, '<p>ok</p>')
    })

    it('strips iframe tags', () => {
      let result = sanitizeHtml('<iframe src="evil.com"></iframe><p>ok</p>')
      assert.equal(result, '<p>ok</p>')
    })

    it('strips unknown tags but keeps text content', () => {
      let result = sanitizeHtml('<custom>Hello</custom>')
      assert.equal(result, 'Hello')
    })

    it('strips event handler attributes', () => {
      let result = sanitizeHtml('<p onclick="alert(1)">Hello</p>')
      assert.equal(result, '<p>Hello</p>')
    })

    it('strips data- attributes', () => {
      let result = sanitizeHtml('<p data-evil="payload">Hello</p>')
      assert.equal(result, '<p>Hello</p>')
    })

    it('allows safe href attributes on links', () => {
      let result = sanitizeHtml('<a href="https://example.com">link</a>')
      assert.ok(result.includes('href'))
      assert.ok(result.includes('https://example.com'))
    })

    it('blocks javascript: protocol in href', () => {
      let result = sanitizeHtml('<a href="javascript:alert(1)">link</a>')
      assert.ok(!result.includes('javascript'))
    })

    it('blocks entity-encoded javascript: in href', () => {
      let result = sanitizeHtml('<a href="&#x6A;avascript:alert(1)">link</a>')
      assert.ok(!result.includes('javascript'))
    })

    it('handles HTML comments', () => {
      let result = sanitizeHtml('Hello <!-- comment --> World')
      assert.equal(result, 'Hello  World')
    })

    it('handles self-closing tags', () => {
      let result = sanitizeHtml('Hello<br />World')
      assert.ok(result.includes('<br'))
    })

    it('handles nested dangerous tags', () => {
      let result = sanitizeHtml('<script><script>alert(1)</script></script><p>ok</p>')
      assert.ok(!result.includes('script'))
      assert.ok(!result.includes('alert'))
    })

    it('allows class attribute on safe tags', () => {
      let result = sanitizeHtml('<p class="highlight">Hello</p>')
      assert.ok(result.includes('class'))
    })

    it('preserves list structure', () => {
      let result = sanitizeHtml('<ul><li>one</li><li>two</li></ul>')
      assert.ok(result.includes('<ul>'))
      assert.ok(result.includes('<li>'))
    })
  })

  // --------------------------------------------------------
  //  Adversarial XSS vectors (OWASP cheat sheet + mutation XSS)
  // --------------------------------------------------------
  describe('sanitizeHtml — XSS vectors', () => {

    // --- Script injection variants ---

    it('strips script with mixed case', () => {
      let result = sanitizeHtml('<ScRiPt>alert(1)</ScRiPt>')
      assert.ok(!result.includes('alert'))
      assert.ok(!result.toLowerCase().includes('script'))
    })

    it('strips script with spaces in tag', () => {
      let result = sanitizeHtml('<script >alert(1)</script >')
      assert.ok(!result.includes('alert'))
    })

    it('strips script with tab in tag name', () => {
      let result = sanitizeHtml('<script\t>alert(1)</script>')
      assert.ok(!result.includes('alert'))
    })

    it('strips script with newline in tag name', () => {
      let result = sanitizeHtml('<script\n>alert(1)</script>')
      assert.ok(!result.includes('alert'))
    })

    it('strips unclosed script tag (strips rest of document)', () => {
      let result = sanitizeHtml('<script>alert(1)')
      assert.ok(!result.includes('alert'))
    })

    it('strips SVG with onload', () => {
      let result = sanitizeHtml('<svg onload="alert(1)"><p>ok</p></svg>')
      assert.ok(!result.includes('alert'))
      assert.ok(!result.includes('onload'))
    })

    it('strips math tag', () => {
      let result = sanitizeHtml('<math><maction actiontype="statusline#http://evil.com">ok</maction></math>')
      assert.ok(!result.includes('math'))
      assert.ok(!result.includes('maction'))
    })

    it('strips template tag', () => {
      let result = sanitizeHtml('<template><script>alert(1)</script></template>')
      assert.ok(!result.includes('alert'))
    })

    it('strips object/embed tags', () => {
      let r1 = sanitizeHtml('<object data="data:text/html,<script>alert(1)</script>"></object>')
      let r2 = sanitizeHtml('<embed src="javascript:alert(1)">')
      assert.ok(!r1.includes('object'))
      assert.ok(!r2.includes('embed'))
    })

    // --- Event handler variants ---

    it('strips all on* event handlers', () => {
      let handlers = [
        'onclick', 'onerror', 'onload', 'onmouseover', 'onfocus',
        'onblur', 'onsubmit', 'onmouseenter', 'oninput', 'onchange'
      ]
      for (let h of handlers) {
        let result = sanitizeHtml(`<p ${h}="alert(1)">ok</p>`)
        assert.ok(!result.includes(h), `${h} should be stripped`)
      }
    })

    it('strips event handler with entity-encoded name', () => {
      // on&#x63;lick → onclick after entity decode
      let result = sanitizeHtml('<p on&#x63;lick="alert(1)">ok</p>')
      assert.ok(!result.includes('alert'))
    })

    // --- Protocol bypass attempts ---

    it('blocks javascript: with tab characters', () => {
      let result = sanitizeHtml('<a href="java\tscript:alert(1)">link</a>')
      assert.ok(!result.includes('javascript'))
    })

    it('blocks javascript: with newline characters', () => {
      let result = sanitizeHtml('<a href="java\nscript:alert(1)">link</a>')
      assert.ok(!result.includes('javascript'))
    })

    it('blocks javascript: with carriage return', () => {
      let result = sanitizeHtml('<a href="java\rscript:alert(1)">link</a>')
      assert.ok(!result.includes('javascript'))
    })

    it('blocks javascript: with null bytes', () => {
      let result = sanitizeHtml('<a href="java\x00script:alert(1)">link</a>')
      assert.ok(!result.includes('alert'))
    })

    it('blocks vbscript: protocol', () => {
      let result = sanitizeHtml('<a href="vbscript:alert(1)">link</a>')
      assert.ok(!result.includes('vbscript'))
    })

    it('blocks data: protocol', () => {
      let result = sanitizeHtml('<a href="data:text/html,<script>alert(1)</script>">link</a>')
      assert.ok(!result.includes('data:'))
    })

    it('blocks protocol-relative URLs', () => {
      let result = sanitizeHtml('<a href="//evil.com/steal">link</a>')
      assert.ok(!result.includes('evil.com'))
    })

    it('blocks decimal entity-encoded javascript:', () => {
      // &#106;avascript:
      let result = sanitizeHtml('<a href="&#106;avascript:alert(1)">link</a>')
      assert.ok(!result.includes('javascript'))
    })

    it('blocks hex entity-encoded javascript: (full)', () => {
      // &#x6A;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3A;
      let result = sanitizeHtml('<a href="&#x6A;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3A;alert(1)">link</a>')
      assert.ok(!result.includes('alert'))
    })

    // --- CSS attack vectors ---

    it('strips CSS expression()', () => {
      let result = sanitizeHtml('<p style="width: expression(alert(1))">ok</p>')
      assert.ok(!result.includes('expression'))
    })

    it('strips CSS url() in style', () => {
      let result = sanitizeHtml('<p style="background: url(javascript:alert(1))">ok</p>')
      assert.ok(!result.includes('javascript'))
      assert.ok(!result.includes('background'))
    })

    it('strips -moz-binding CSS', () => {
      let result = sanitizeHtml('<p style="-moz-binding: url(evil.xml#xss)">ok</p>')
      assert.ok(!result.includes('binding'))
    })

    it('strips behavior CSS property', () => {
      let result = sanitizeHtml('<p style="behavior: url(xss.htc)">ok</p>')
      assert.ok(!result.includes('behavior'))
    })

    it('strips position/z-index UI redress', () => {
      let result = sanitizeHtml('<div style="position: fixed; z-index: 9999; top: 0; left: 0">overlay</div>')
      assert.ok(!result.includes('position'))
      assert.ok(!result.includes('z-index'))
    })

    it('allows only safe CSS values for text-decoration', () => {
      let ok = sanitizeHtml('<span style="text-decoration: underline">ok</span>')
      assert.ok(ok.includes('underline'))

      let bad = sanitizeHtml('<span style="text-decoration: underline; background: red">bad</span>')
      assert.ok(!bad.includes('background'))
      assert.ok(bad.includes('underline'))
    })

    it('allows only safe CSS values for text-align', () => {
      let ok = sanitizeHtml('<p style="text-align: center">ok</p>')
      assert.ok(ok.includes('center'))

      // Reject non-allowlisted text-align value
      let bad = sanitizeHtml('<p style="text-align: expression(alert(1))">bad</p>')
      assert.ok(!bad.includes('expression'))
    })

    // --- Malformed HTML ---

    it('handles unclosed tags safely', () => {
      let result = sanitizeHtml('<p>Hello<script')
      assert.ok(!result.toLowerCase().includes('script'))
      assert.ok(result.includes('Hello'))
    })

    it('handles tags with no closing >', () => {
      let result = sanitizeHtml('<p>ok</p><img src=x onerror=alert(1)')
      assert.ok(!result.includes('onerror'))
      assert.ok(!result.includes('alert'))
    })

    it('handles deeply nested tags', () => {
      let deep = '<p>'.repeat(100) + 'text' + '</p>'.repeat(100)
      let result = sanitizeHtml(deep)
      assert.ok(result.includes('text'))
    })

    it('escapes bare < that is not a valid tag', () => {
      let result = sanitizeHtml('1 < 2 and 3 > 1')
      assert.ok(result.includes('&lt;'))
    })

    it('handles attribute injection via unquoted values', () => {
      let result = sanitizeHtml('<p class=foo onclick=alert(1)>ok</p>')
      assert.ok(!result.includes('onclick'))
      assert.ok(!result.includes('alert'))
    })

    it('handles tag name exceeding 32-char limit', () => {
      let longTag = 'a'.repeat(40)
      let result = sanitizeHtml(`<${longTag}>text</${longTag}>`)
      // Should be treated as malformed and escaped
      assert.ok(!result.includes(`<${longTag}>`))
    })

    // --- Dangerous tag content stripping ---

    it('strips noscript content', () => {
      let result = sanitizeHtml('<noscript><img src=x onerror=alert(1)></noscript>')
      assert.ok(!result.includes('alert'))
    })

    it('strips xmp content', () => {
      let result = sanitizeHtml('<xmp><script>alert(1)</script></xmp>')
      assert.ok(!result.includes('alert'))
    })

    it('strips plaintext tag content', () => {
      let result = sanitizeHtml('<plaintext><script>alert(1)</script>')
      assert.ok(!result.includes('alert'))
    })

    // --- Tropy-specific safe content preservation ---

    it('preserves Tropy note structure through sanitization', () => {
      let troparcelNote = [
        '<p>Descriptive paragraph</p>',
        '<blockquote><p><em>troparcel:n_abc123:alice</em></p></blockquote>',
        '<p style="text-align: end">Right-aligned</p>',
        '<ul><li>Item 1</li><li>Item 2</li></ul>',
        '<ol><li>First</li><li>Second</li></ol>',
        '<p><strong>Bold</strong> and <em>italic</em></p>',
        '<p><span style="text-decoration: underline">Underlined</span></p>',
        '<p><span style="text-decoration: line-through">Struck</span></p>',
        '<p><a href="https://example.com">Link</a></p>',
        '<p><sup>Super</sup> and <sub>Sub</sub></p>',
        '<span class="line-break"><br></span>',
        '<h1>Heading</h1>',
        '<hr>',
        '<pre><code>let x = 1</code></pre>'
      ].join('')

      let result = sanitizeHtml(troparcelNote)
      assert.ok(result.includes('<blockquote>'))
      assert.ok(result.includes('<em>'))
      assert.ok(result.includes('text-align: end'))
      assert.ok(result.includes('<ul>'))
      assert.ok(result.includes('<ol>'))
      assert.ok(result.includes('<strong>'))
      assert.ok(result.includes('text-decoration: underline'))
      assert.ok(result.includes('text-decoration: line-through'))
      assert.ok(result.includes('href'))
      assert.ok(result.includes('<sup>'))
      assert.ok(result.includes('<sub>'))
      assert.ok(result.includes('line-break'))
      assert.ok(result.includes('<hr>'))
      // Tropy's editor schema has no heading or code nodes: the tags go,
      // the words stay.
      assert.ok(!result.includes('<h1>'))
      assert.ok(!result.includes('<pre>'))
      assert.ok(result.includes('Heading'))
      assert.ok(result.includes('let x = 1'))
    })
  })

  describe('escapeHtml', () => {
    it('returns empty string for null/undefined', () => {
      assert.equal(escapeHtml(null), '')
      assert.equal(escapeHtml(undefined), '')
    })

    it('escapes HTML special characters', () => {
      assert.equal(escapeHtml('<script>'), '&lt;script&gt;')
      assert.equal(escapeHtml('"hello"'), '&quot;hello&quot;')
      assert.equal(escapeHtml("it's"), "it&#x27;s")
      assert.equal(escapeHtml('a&b'), 'a&amp;b')
    })

    it('passes through safe text', () => {
      assert.equal(escapeHtml('Hello world'), 'Hello world')
    })
  })
})

describe('sanitizer evasion', () => {
  const { sanitizeHtml, escapeHtml } = require('../src/sanitize')

  // 5.6: noteKey injection — validates the apply.js fix
  it('noteKey with HTML metacharacters is escaped in footer pattern', () => {
    let maliciousKey = 'n_<img src=x onerror=alert(1)>'
    let authorLabel = escapeHtml('alice')
    let footer = `<p><sub>[troparcel:${escapeHtml(maliciousKey)} from ${authorLabel}]</sub></p>`
    assert.ok(!footer.includes('<img'), 'HTML tag should be escaped in footer')
    assert.ok(footer.includes('&lt;img'), 'Should contain escaped version')
  })

  // 5.1: Mutation XSS — noscript
  it('handles noscript mutation XSS vector', () => {
    let result = sanitizeHtml('<noscript><p title="</noscript><img src=x onerror=alert(1)>">')
    assert.ok(!result.includes('onerror'))
  })

  // 5.2: Unicode fullwidth — documents gap: sanitizer does NOT normalize fullwidth
  it('Unicode fullwidth brackets do not create real HTML tags (safe)', () => {
    let result = sanitizeHtml('\uFF1Cscript\uFF1Ealert(1)\uFF1C/script\uFF1E')
    // Fullwidth < > (\uFF1C \uFF1E) are NOT real HTML delimiters.
    // Browsers don't parse them as tags, so this is safe — text passes through.
    assert.ok(typeof result === 'string')
    assert.ok(!result.includes('<script>'), 'Should not contain real script tag')
  })

  // 5.3: Double encoding
  it('double-encoded entities do not produce real script tags', () => {
    let result = sanitizeHtml('&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;')
    assert.ok(!result.includes('<script>'))
  })

  // 5.4: SVG foreignObject
  it('strips SVG foreignObject injection', () => {
    let result = sanitizeHtml('<svg><foreignObject><body onload="alert(1)"></body></foreignObject></svg>')
    assert.ok(!result.includes('onload'))
    assert.ok(!result.includes('alert'))
  })

  // 5.5: CSS @import
  it('strips CSS @import in style attribute', () => {
    let result = sanitizeHtml('<p style="@import url(evil.css)">ok</p>')
    assert.ok(!result.includes('@import'))
  })

  // 5.7: RTL override
  it('handles RTL override characters without crash', () => {
    let result = sanitizeHtml('Hello \u202Escript\u202C world')
    assert.ok(typeof result === 'string')
  })

  // 5.9: Entity-encoded attribute name
  it('strips entity-encoded onclick', () => {
    let result = sanitizeHtml('<p &#111;nclick="alert(1)">ok</p>')
    assert.ok(!result.includes('alert'))
  })

  // 5.10: Control char prefix in href
  it('blocks control char prefix in javascript: href', () => {
    let result = sanitizeHtml('<a href="\x01javascript:alert(1)">link</a>')
    assert.ok(!result.includes('javascript'))
  })

  // 5.11: escapeHtml completeness
  it('escapeHtml handles all critical characters', () => {
    assert.equal(escapeHtml('<>&"\''), '&lt;&gt;&amp;&quot;&#x27;')
  })
})
