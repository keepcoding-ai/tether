// Protecting a freshly paired device (remote/web/src/presence.ts, guard-rules.ts, main.ts): the browser's "is there a
// biometric?" is a hint, never the verdict. Only a browser with no WebAuthn reads only at once; with it, the ceremony inside
// the person's tap decides, and a failure leaves the offer standing (with the reason) for as long as the window lasts.
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { biometricsAvailable, registerPresence, webauthnPresent } from '../../remote/web/src/presence.ts'
import { PROOF_FAIL } from '../../remote/web/src/unlock-rules.ts'
import { bioWords, diagLine, readOnlyWhy, registerFailText } from '../../remote/web/src/guard-rules.ts'
import { conversationRows, type Chats } from '../../remote/web/src/bolso-rules.ts'
import { RES_STATUS } from '../../src/remote/index.ts'

type G = Record<string, unknown>
const g = globalThis as unknown as G
const saved = { pk: g.PublicKeyCredential, nav: Object.getOwnPropertyDescriptor(globalThis, 'navigator') }

/** A browser: `uvpaa` is what the availability check answers; `create` is the ceremony (a function, to script each try). */
function browser(o: { uvpaa?: boolean | 'throws'; create?: (calls: number) => unknown; noApi?: 'class' | 'credentials' } = {}): { creates: () => number } {
  let n = 0
  class PKC {
    rawId = new Uint8Array([1, 2, 3]).buffer
    response = { clientDataJSON: new Uint8Array([9]).buffer, attestationObject: new Uint8Array([8]).buffer }
    static async isUserVerifyingPlatformAuthenticatorAvailable(): Promise<boolean> { // secret-guard:allow
      if (o.uvpaa === 'throws') throw new Error('x')
      return o.uvpaa ?? true
    }
  }
  if (o.noApi === 'class') delete g.PublicKeyCredential
  else g.PublicKeyCredential = PKC
  const credentials = o.noApi === 'credentials' ? undefined : {
    create: (): Promise<unknown> => {
      n++
      const r = (o.create ?? ((): unknown => new PKC()))(n)
      if (r instanceof Error) return Promise.reject(r)
      return Promise.resolve(r === 'ok' ? new PKC() : r)
    },
  }
  Object.defineProperty(globalThis, 'navigator', { value: { credentials }, configurable: true })
  return { creates: () => n }
}
afterEach(() => {
  if (saved.pk === undefined) delete g.PublicKeyCredential; else g.PublicKeyCredential = saved.pk
  if (saved.nav) Object.defineProperty(globalThis, 'navigator', saved.nav)
})

const fresh = (ended?: object): any => ({ ended, sessionId: new Uint8Array(16), request: async () => ({ status: RES_STATUS.ok, body: {} }) })
const reg = (f: unknown) => registerPresence({ fresh: f as never, challenge: new Uint8Array(32), houseName: 'casa' })
const dom = (name: string): Error => Object.assign(new Error(name), { name })

describe('remote.web-biometrics: the hint does not decide', () => {
  test('API absent: no WebAuthn means read only at once (the only case that skips the offer)', async () => {
    browser({ noApi: 'class' })
    assert.equal(webauthnPresent(), false)
    assert.equal(await biometricsAvailable(), undefined)
    browser({ noApi: 'credentials' })
    assert.equal(webauthnPresent(), false)
    browser({ uvpaa: false })
    assert.equal(webauthnPresent(), true, 'with the API the offer shows, whatever the check says')
  })

  test('the check says false and create() works: the device registers', async () => {
    const b = browser({ uvpaa: false, create: () => 'ok' })
    assert.equal(await biometricsAvailable(), false)
    const r = await reg(fresh())
    assert.equal(r.ok, true)
    assert.equal(b.creates(), 1)
  })

  test('the check says false and create() fails: the failure carries the name of the browser error, for the diagnosis line', async () => {
    browser({ uvpaa: false, create: () => dom('NotSupportedError') })
    const r = await reg(fresh())
    assert.deepEqual(r, { ok: false, fail: 'no-biometrics', error: 'NotSupportedError' })
    browser({ uvpaa: false, create: () => dom('NotAllowedError') })
    assert.deepEqual(await reg(fresh()), { ok: false, fail: 'cancelled', error: 'NotAllowedError' })
  })

  test('cancelled, then tried again: the second try is a fresh ceremony and works', async () => {
    const b = browser({ create: (n) => (n === 1 ? dom('NotAllowedError') : 'ok') })
    const f = fresh()
    assert.equal((await reg(f)).ok, false)
    assert.equal((await reg(f)).ok, true)
    assert.equal(b.creates(), 2)
  })

  test('window over: no ceremony at all, and the answer is "too-late"', async () => {
    const b = browser()
    assert.deepEqual(await reg(fresh({ why: 'closed' })), { ok: false, fail: 'too-late' })
    assert.equal(b.creates(), 0)
  })

  test('create() leaves from the tap itself: called before the first await of registerPresence', () => {
    const b = browser({ create: () => 'ok' })
    void reg(fresh())
    assert.equal(b.creates(), 1, 'create() was called synchronously, inside the user activation')
  })

  test('by reading: protect() awaits nothing before registerPresence, and startPair does not let the check decide', () => {
    const main = readFileSync('remote/web/src/main.ts', 'utf8')
    const protect = main.slice(main.indexOf('async function protect()'), main.indexOf('registerPresence({')).replace(/const r = await $/, '')
    assert.ok(protect.length > 50)
    assert.doesNotMatch(protect, /\bawait\b/)
    const pair = main.slice(main.indexOf('async function startPair'), main.indexOf('// ---- presence (spec 7.4)'))
    assert.match(pair, /webauthnPresent\(\)\s*\?\s*\{ s: 'offer' \}/)
    assert.doesNotMatch(pair, /await biometricsAvailable/)
    // A failure other than "too late" leaves the offer (the person tries again); only "too late" ends it.
    assert.match(main, /r\.fail === 'too-late' \? \{ s: 'read-only'/)
  })
})

describe('remote.web-biometrics: the words', () => {
  test('each device names its own way of confirming; the iPhone button says Face ID or code', () => {
    assert.equal(bioWords('ios').protect, 'Proteger com Face ID ou código')
    assert.match(bioWords('ios').with, /Face ID ou o código/)
    assert.match(bioWords('android').with, /digital/)
    assert.equal(bioWords('desktop').protect, 'Proteger com PIN, digital ou rosto')
  })

  test('"no biometrics": on the iPhone it says what to check, in plain words', () => {
    const t = registerFailText('no-biometrics', 'ios')
    for (const w of [/código de bloqueio/, /Senhas do iCloud/, /Safari/, /Tente de novo/]) assert.match(t, w)
    assert.match(registerFailText('cancelled', 'ios'), /Tente de novo/)
    for (const f of Object.keys(PROOF_FAIL) as (keyof typeof PROOF_FAIL)[]) assert.ok(registerFailText(f, 'desktop').length > 20, f)
    assert.match(registerFailText('no-webauthn', 'ios'), /só vê/)
  })

  test('the diagnosis line: the error name and what the browser answered, nothing else', () => {
    assert.equal(diagLine({ error: 'NotAllowedError', available: false }), 'erro do navegador: NotAllowedError; o navegador disse que não há PIN, digital nem rosto')
    assert.equal(diagLine({ available: true }), 'o navegador disse que há PIN, digital ou rosto')
    assert.equal(diagLine(undefined), undefined)
    assert.equal(diagLine({ error: 'Err or: key=abc123' }), 'erro do navegador: Errorkeyabc')
  })

  test('read only is never mute: the reason and the way out, per device; the Direto row says it too', () => {
    assert.match(readOnlyWhy('ios'), /só acompanha.*pareie de novo e proteja com Face ID.*Aparelhos.*Código do autenticador/)
    const chats = { direct: false, directs: [{ id: 's1', name: 'a', engine: 'claude', state: 'idle' }], rooms: [], directsMore: 0, roomsMore: 0 } as unknown as Chats
    const row = (ro: boolean) => conversationRows(chats, [], ro).directs[0]!
    assert.match(row(true).state, /só leitura/)
    assert.doesNotMatch(row(true).state, /permissão/)
    assert.match(row(false).state, /permissão/)
  })
})
