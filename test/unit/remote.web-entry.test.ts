// The entry page of the remote web client (remote/web/src/entry-rules.ts): which version each device gets, and the room the
// keyboard takes. Also what main.ts and the page promise about the title (the iPhone names the home screen's icon with it).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { entryDevice, entryPlan, homeScreenItem, keyboardInset, scrollToShow, type EntryEnv } from '../../remote/web/src/entry-rules.ts'
import type { PairNotice } from '../../remote/web/src/screens.ts'

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
}
const env = (ua: string, o: Partial<EntryEnv> = {}): EntryEnv => ({ ua, touchPoints: 0, installed: false, ...o })
const iphone = env(UA.iphone, { touchPoints: 5 })

describe('remote.web-entry: the version of the entry page', () => {
  test('the device: an iPad says it is a Mac, and its touch screen tells them apart', () => {
    assert.equal(entryDevice(iphone), 'ios')
    assert.equal(entryDevice(env(UA.mac, { touchPoints: 5 })), 'ios')
    assert.equal(entryDevice(env(UA.mac)), 'desktop')
    assert.equal(entryDevice(env(UA.android, { touchPoints: 5 })), 'android')
    assert.equal(entryDevice(env(UA.windows, { touchPoints: 10 })), 'desktop', 'a Windows PC with a touch screen')
  })

  test('iPhone and iPad in the browser: the home screen first, pairing here still possible by QR or code', () => {
    for (const e of [iphone, env(UA.mac, { touchPoints: 5 })]) {
      assert.deepEqual(entryPlan(e), { device: 'ios', path: 'install', camera: true, compact: false })
    }
  })

  test('the app installed on an iPhone: the code, never the QR', () => {
    const app = { ...iphone, installed: true }
    assert.deepEqual(entryPlan(app), { device: 'ios', path: 'code', camera: false, compact: false })
    for (const n of ['bad-code', 'used-code', 'revoked', 'signed-out'] as const) assert.equal(entryPlan(app, n).camera, false, n)
  })

  test('Android and the desktop: the camera first, installed or not', () => {
    for (const [ua, device] of [[UA.android, 'android'], [UA.windows, 'desktop'], [UA.mac, 'desktop']] as const) {
      for (const installed of [false, true]) assert.deepEqual(entryPlan(env(ua, { installed })), { device, path: 'camera', camera: true, compact: false })
    }
  })

  test('the share item is named in the phone\'s language: English, or Portuguese for any other', () => {
    for (const l of ['en', 'en-US', 'EN-gb']) assert.deepEqual(homeScreenItem(l), { text: 'Add to Home Screen', lang: 'en' }, l)
    for (const l of ['pt-BR', 'pt', 'es-ES', 'enm', '']) assert.deepEqual(homeScreenItem(l), { text: 'Adicionar à Tela de Início', lang: 'pt-BR' }, l)
  })

  test('after a code that failed the field comes up on every device; the other notices keep the whole page', () => {
    const after: PairNotice[] = ['bad-code', 'used-code', 'unreachable', 'not-accepted']
    const calm: PairNotice[] = ['revoked', 'pending-failed', 'signed-out']
    for (const e of [iphone, env(UA.android), env(UA.windows)]) {
      for (const n of after) assert.deepEqual({ ...entryPlan(e, n), device: '' }, { device: '', path: 'code', camera: true, compact: true }, n)
      for (const n of calm) assert.deepEqual(entryPlan(e, n), entryPlan(e), n)
    }
  })
})

describe('remote.web-entry: the keyboard', () => {
  test('a browser bar is not a keyboard', () => {
    assert.equal(keyboardInset(844, 844), 0)
    assert.equal(keyboardInset(844, 760), 0)
    assert.equal(keyboardInset(844, 508), 336)
  })

  test('the form ends above the keyboard, and its top never leaves the screen', () => {
    assert.equal(scrollToShow({ top: 100, bottom: 250 }, { top: 0, height: 500 }), 0, 'already in sight')
    assert.equal(scrollToShow({ top: 500, bottom: 650 }, { top: 0, height: 500 }), 162)
    assert.equal(scrollToShow({ top: 500, bottom: 650 }, { top: 100, height: 500 }), 62, 'the visible part may be shifted')
    assert.equal(scrollToShow({ top: 80, bottom: 250 }, { top: 0, height: 120 }), 68, 'too little room: the top stays')
    assert.equal(scrollToShow({ top: 5, bottom: 250 }, { top: 0, height: 120 }), 0)
  })
})

describe('remote.web-entry: the page', () => {
  const read = (f: string): string => readFileSync(new URL(`../../remote/web/${f}`, import.meta.url), 'utf8')
  test('the title is "Tether" on every screen; the screen\'s name goes to a live region', () => {
    assert.match(read('index.html'), /<title>Tether<\/title>/)
    const main = read('src/main.ts')
    assert.doesNotMatch(main, /document\.title\s*=/)
    assert.match(main, /'aria-live': 'polite'/)
    assert.match(main, /announce\(v\)/)
  })

  test('the code field fills itself from a message and is named and described', () => {
    const screens = read('src/screens.ts')
    assert.match(screens, /id: 'pair-code'[^}]*autocomplete: 'one-time-code'[^}]*'aria-describedby': 'pair-help'/s)
    assert.doesNotMatch(screens, /autofocus/)
  })
})
