// "Ler o QR" in the installed app and the copy of the six digits (remote/web/src/qr-rules.ts, qr-decode.ts, vendor/jsqr):
// when the button shows, which text the camera reads is taken as a pairing link and which is refused (never echoed), that the
// vendored decoder reads a QR the house's own encoder draws, that its bytes are the ones vendored, and that the decoder is a
// script of its own, out of the first load.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { encodeQrBlob, qrFragment } from '../../src/remote/index.ts'
import { encodeQr } from '../../extensions/remote/renderer/qr.ts'
import { entryPlan, type EntryEnv } from '../../remote/web/src/entry-rules.ts'
import { copyOffered, pairFragmentOf, scanFailOf, scanOffered, SCAN_TEXT } from '../../remote/web/src/qr-rules.ts'
import { decodeQr } from '../../remote/web/src/qr-decode.ts'
// @ts-expect-error a plain .mjs module of the build, with no types
import { bundle, webDir } from '../../remote/web/bundle.mjs'

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
}
const env = (ua: string, o: Partial<EntryEnv> = {}): EntryEnv => ({ ua, touchPoints: 0, installed: false, ...o })
const dir = webDir as string
// A made-up pairing blob: no real house, relay or secret.
const fake = { maxVer: 1, relayHost: 'relay.example.test', houseId: new Uint8Array(32).fill(7), R: new Uint8Array(16).fill(1), S: new Uint8Array(16).fill(2) }
const link = `https://app.example.test/${qrFragment(fake)}`

describe('remote.web-qr: when "Ler o QR" shows', () => {
  test('only in the app installed on an iPhone or iPad (the entry with the code and no camera)', () => {
    const iphone = env(UA.iphone, { touchPoints: 5 })
    assert.equal(scanOffered(entryPlan({ ...iphone, installed: true })), true)
    assert.equal(scanOffered(entryPlan({ ...iphone, installed: true }, 'bad-code')), true)
    assert.equal(scanOffered(entryPlan(iphone)), false, 'iPhone in Safari: the install steps, and its camera reaches the page')
    assert.equal(scanOffered(entryPlan(env(UA.android, { touchPoints: 5 }))), false)
    assert.equal(scanOffered(entryPlan(env(UA.windows))), false)
  })
})

describe('remote.web-qr: what the camera read', () => {
  test('a pairing link goes on as the fragment, the same one a link opened carries', () => {
    assert.equal(pairFragmentOf(link), qrFragment(fake))
    assert.equal(pairFragmentOf(`http://localhost:8780/${qrFragment(fake)}`), qrFragment(fake))
  })

  test('anything else is refused: no fragment, a broken one, another scheme, a login in the address, too long, empty', () => {
    const frag = qrFragment(fake)
    for (const text of [
      '', 'hello', 'https://app.example.test/', 'https://app.example.test/#pair=', 'https://app.example.test/#pair=AAAA',
      `https://app.example.test/?x=1#other=${frag.slice(6)}`, `javascript:alert(1)//${frag}`, `https://u:p@app.example.test/${frag}`,
      `ftp://app.example.test/${frag}`, `https://app.example.test/${frag}${'A'.repeat(3000)}`, '000 000 000 000 000',
    ]) assert.equal(pairFragmentOf(text), undefined, text.slice(0, 40))
    // The line the person reads never holds what was read.
    assert.ok(!SCAN_TEXT.notPairing.includes('http'))
  })

  test('the camera\'s errors become one clear line, the name only', () => {
    assert.equal(scanFailOf('NotAllowedError'), 'denied')
    assert.equal(scanFailOf('NotFoundError'), 'none')
    assert.equal(scanFailOf('AbortError'), 'failed')
    for (const k of ['denied', 'none', 'unsupported', 'failed'] as const) assert.match(SCAN_TEXT.fail[k], /código/)
  })
})

describe('remote.web-qr: the six digits can be copied on a computer only', () => {
  test('desktop yes; phone, tablet and the iPad that says it is a Mac, no', () => {
    assert.equal(copyOffered(env(UA.windows)), true)
    assert.equal(copyOffered(env(UA.mac)), true)
    assert.equal(copyOffered(env(UA.windows, { touchPoints: 10 })), true)
    assert.equal(copyOffered(env(UA.iphone, { touchPoints: 5 })), false)
    assert.equal(copyOffered(env(UA.mac, { touchPoints: 5 })), false)
    assert.equal(copyOffered(env(UA.android, { touchPoints: 5 })), false)
  })

  test('the sources never send the digits to a log, and the screen asks for the button only when told', () => {
    for (const f of ['qr-view.ts', 'qr-scan.ts', 'qr-rules.ts']) assert.doesNotMatch(readFileSync(join(dir, 'src', f), 'utf8'), /console\.|localStorage|sessionStorage/, f)
    const screens = readFileSync(join(dir, 'src', 'screens.ts'), 'utf8')
    assert.match(screens, /o\.canCopy && copyControl\(o\.sas\)/)
  })
})

describe('remote.web-qr: the decoder', () => {
  test('the vendored jsQR is the file that was vendored', () => {
    const sha = createHash('sha256').update(readFileSync(join(dir, 'vendor', 'jsqr', 'jsQR.js'))).digest('hex')
    assert.equal(sha, '73785d9b7045a338d1125789cad28696ea95afdec01df598bf964b48b68b131f') // secret-guard:allow (a file's sha256)
    assert.match(readFileSync(join(dir, 'vendor', 'jsqr', 'LICENSE'), 'utf8'), /Apache License/)
  })

  test('it reads what the house\'s own encoder draws (and the text then passes the rule)', () => {
    const m = encodeQr(link)
    const scale = 6, quiet = 4, side = (m.size + quiet * 2) * scale
    const px = new Uint8ClampedArray(side * side * 4).fill(255)
    for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) {
      if (!m.cells[y * m.size + x]) continue
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const o = (((y + quiet) * scale + dy) * side + (x + quiet) * scale + dx) * 4
        px[o] = px[o + 1] = px[o + 2] = 0
      }
    }
    const text = decodeQr(px, side, side)
    assert.equal(text, link)
    assert.equal(pairFragmentOf(text!), qrFragment(fake))
    assert.equal(decodeQr(new Uint8ClampedArray(side * side * 4).fill(255), side, side), undefined)
    void encodeQrBlob
  })

  test('it is a script of its own: out of app.js, in qr.js, which passes the guard of the bundles', async () => {
    const make = bundle as (entry: string, out?: string, define?: unknown, o?: unknown) => Promise<{ js: string; inputs: string[]; refusal?: string }>
    const app = await make(join(dir, 'src', 'main.ts'))
    assert.equal(app.refusal, undefined)
    assert.ok(!app.inputs.some((p) => p.replaceAll('\\', '/').includes('vendor/jsqr')), 'app.js does not hold jsQR')
    assert.ok(!app.inputs.some((p) => p.replaceAll('\\', '/').endsWith('src/qr-decode.ts')), 'nor the decoder\'s module')
    assert.match(app.js, /qr\.js/, 'it names the script it loads')
    const qr = await make(join(dir, 'src', 'qr-decode.ts'), undefined, undefined, { minify: true })
    assert.equal(qr.refusal, undefined)
    assert.ok(qr.inputs.some((p) => p.replaceAll('\\', '/').endsWith('vendor/jsqr/jsQR.js')))
  })
})
