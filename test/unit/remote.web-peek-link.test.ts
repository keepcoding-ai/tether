// The link of the terminal of "Espiar" (RR6, B-3): a touch never opens it; the sheet names the real host first.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import { isTap, linkVerdict, rangeText } from '../../remote/web/src/peek-link-rules.ts'

// What a program prints: the visible text is one address, the destination another.
const OSC8 = '\x1b]8;;https://login-micr0soft.example/\x1b\\https://login.microsoftonline.com \x1b]8;;\x1b\\'

/** The destination and the text of the OSC 8 sequence, as the terminal would hand them over. */
function parts(seq: string): { uri: string; text: string } {
  const m = /\x1b\]8;;([^\x1b]*)\x1b\\([^\x1b]*)\x1b\]8;;\x1b\\/.exec(seq)
  assert.ok(m)
  return { uri: m[1]!, text: m[2]! }
}

describe('the verdict of a link', () => {
  test('the disguised link of the report: the sheet names the real host and marks the disguise', () => {
    const { uri, text } = parts(OSC8)
    const v = linkVerdict(uri, text.trim())
    assert.equal(v.openable, true)
    assert.equal(v.host, 'login-micr0soft.example')
    assert.equal(v.address, 'https://login-micr0soft.example/')
    assert.deepEqual(v.disguised, { shown: 'https://login.microsoftonline.com', real: 'https://login-micr0soft.example/' })
  })

  test('a text that spells the same host is no disguise; a plain word is none either', () => {
    assert.equal(linkVerdict('https://docs.example/a', 'https://docs.example/a').disguised, undefined)
    assert.equal(linkVerdict('https://docs.example/a', 'docs.example').disguised, undefined)
    assert.equal(linkVerdict('https://docs.example/a', 'ler a documentação').disguised, undefined)
    assert.equal(linkVerdict('https://docs.example/a', '').disguised, undefined)
  })

  test('a host-like text without scheme for another host is a disguise', () => {
    assert.ok(linkVerdict('https://evil.example/', 'banco.example/login').disguised)
  })

  test('invisible or fullwidth characters in the text do not hide the disguise (N-4)', () => {
    assert.ok(linkVerdict('https://evil.example/', 'https://login.microsoftonline.com​').disguised, 'U+200B at the end')
    assert.ok(linkVerdict('https://evil.example/', 'banco．example/login').disguised, 'fullwidth dot U+FF0E')
    assert.equal(linkVerdict('https://docs.example/a', 'docs.example').disguised, undefined)
  })

  test('a name before the host is reported and left out of the address (N-5)', () => {
    const v = linkVerdict('https://login.microsoftonline.com@mau.example/x', 'entrar')
    assert.equal(v.openable, true)
    assert.equal(v.host, 'mau.example')
    assert.equal(v.address, 'https://mau.example/x')
    assert.equal(v.userinfo, 'login.microsoftonline.com')
    // a name that does not read as an address may be a token: it is not quoted
    assert.equal(linkVerdict('https://u:p@mau.example/', 'x').userinfo, '')
    assert.equal(linkVerdict('https://ghp_abc123@github.com', 'x').userinfo, '')
    // a password or token before the host never reaches the verdict, so never the sheet
    const secret = linkVerdict('https://user:segredo@mau.example', 'x')
    assert.equal(secret.userinfo, '')
    assert.equal(JSON.stringify(secret).includes('segredo'), false)
    assert.equal(JSON.stringify(linkVerdict('https://ghp_abc123@github.com', 'x')).includes('ghp_abc123'), false)
    const onlyPass = linkVerdict('https://:segredo@mau.example', 'x')
    assert.equal(onlyPass.userinfo, '')
    assert.equal(JSON.stringify(onlyPass).includes('segredo'), false)
    assert.equal(linkVerdict('https://mau.example/', 'x').userinfo, undefined)
  })

  test('an IDN host shows as the browser reads it', () => {
    assert.equal(linkVerdict('https://xn--e1afmkfd.example/', 'x').host, 'xn--e1afmkfd.example')
    assert.match(linkVerdict('https://пример.example/', 'x').host, /^xn--/)
  })

  test('only the web: http and https, as before; the rest is refused', () => {
    assert.equal(linkVerdict('http://a.example/', 'a').openable, true)
    for (const uri of ['javascript:alert(1)', 'file:///c:/x', 'ftp://a.example/', 'tether://x', 'data:text/html,x', 'https://', 'nope', '']) {
      assert.equal(linkVerdict(uri, 'a').openable, false, uri)
    }
  })
})

describe('the visible text and the touch', () => {
  test('the text is read from the buffer by the range (1-based, the end inclusive)', () => {
    const lines = ['xx https://a.example yy']
    assert.equal(rangeText({ start: { x: 4, y: 1 }, end: { x: 21, y: 1 } }, y => lines[y - 1]), 'https://a.example')
  })

  test('a link over two lines joins its lines', () => {
    const lines = ['ab https://a.exa', 'mple/x cd']
    assert.equal(rangeText({ start: { x: 4, y: 1 }, end: { x: 7, y: 2 } }, y => lines[y - 1]), 'https://a.example/x')
  })

  test('a touch that stays put is a tap; a drag is a scroll', () => {
    assert.equal(isTap({ x: 10, y: 10 }, { x: 12, y: 13 }), true)
    assert.equal(isTap({ x: 10, y: 10 }, { x: 10, y: 60 }), false)
  })
})

describe('nothing opens without the second touch', () => {
  const src = readFileSync(new URL('../../remote/web/src/peek-term.ts', import.meta.url), 'utf8')

  test('the only window.open of the terminal is the answer "Abrir" of the sheet', () => {
    assert.equal(src.match(/window\.open\(/g)?.length, 1)
    assert.ok(src.indexOf('confirmLink(') < src.indexOf('window.open('))
    assert.match(src, /confirmLink\([^)]*\)\s*\.then\(yes => \{ if \(yes\) window\.open\(verdict\.address, '_blank', 'noopener,noreferrer'\)/)
  })

  test('the sheet shows the real host, the whole address and a danger warning for a disguise', () => {
    const view = readFileSync(new URL('../../remote/web/src/peek-link-view.ts', import.meta.url), 'utf8')
    assert.match(view, /el\('b', 'rr-link-host', v\.host\)/)
    assert.match(view, /el\('p', 'rr-link-full', v\.address\)/)
    assert.match(view, /v\.disguised/)
    assert.match(view, /'Cancelar'/)
  })
})
