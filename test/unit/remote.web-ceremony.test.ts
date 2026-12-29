// One ceremony of the device at a time (remote/web/src/presence.ts): a browser refuses a second `credentials.get` while the
// first still waits for the person, for up to two minutes. So the one before is aborted when its session ends and when another
// is asked for, and what it answers late is never sent.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { assertionChallenge, opByName, RES_STATUS, toHex, type Bytes, type UvProof } from '../../src/remote/index.ts'
import { elevate, proveAct, stopCeremony, withPresence } from '../../remote/web/src/presence.ts'

const op = (n: string): number => opByName(n as never)!.code
const CRED = new Uint8Array([7])
const turn = (): Promise<void> => new Promise((r) => setImmediate(r))
const error = (name: string): Error => Object.assign(new Error(name), { name })

interface Prompt { challenge: string; aborted: boolean; answer(): void }
/** As Chrome: one ceremony at a time; an abort frees it only in a later turn. `deaf`: it does not heed the abort in time and answers. */
class Browser {
  prompts: Prompt[] = []
  refused = 0
  deaf = false
  #busy = false
  get(o: { signal?: AbortSignal; publicKey: { challenge: ArrayBuffer } }): Promise<unknown> {
    if (this.#busy) { this.refused++; return Promise.reject(error('OperationError')) }
    if (o.signal?.aborted) return Promise.reject(error('AbortError'))
    this.#busy = true
    return new Promise((resolve, reject) => {
      const over = (f: () => void): void => { this.#busy = false; f() }
      const b = new Uint8Array([1]).buffer
      const p: Prompt = {
        challenge: toHex(new Uint8Array(o.publicKey.challenge)), aborted: false,
        answer: () => over(() => resolve(Object.assign(new (globalThis as any).PublicKeyCredential(), { response: { authenticatorData: b, clientDataJSON: b, signature: b } }))),
      }
      this.prompts.push(p)
      o.signal?.addEventListener('abort', () => { p.aborted = true; if (!this.deaf) setImmediate(() => over(() => reject(error('AbortError')))) })
    })
  }
}

class Session {
  ended: unknown
  #end!: () => void
  over = new Promise<void>((go) => { this.#end = go })
  sent: { op: number; proof?: UvProof }[] = []
  sessionId: Bytes
  #ctr = 0
  constructor(n: number) { this.sessionId = new Uint8Array(16).fill(n) as Bytes }
  async request(o: number, _body?: unknown, x: { uvProof?: UvProof } = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    if (this.ended) return { status: -1, body: {} }
    this.sent.push({ op: o, ...(x.uvProof ? { proof: x.uvProof } : {}) })
    return { status: RES_STATUS.ok, body: o === op('uv.challenge') ? { uvCtr: ++this.#ctr } : {} }
  }
  end(): void { this.ended = { by: 'route' }; this.#end() }
  get proofs(): number { return this.sent.filter((s) => s.proof).length }
}

let browser: Browser
const g = globalThis as Record<string, unknown>
const kept = { pk: g.PublicKeyCredential, nav: Object.getOwnPropertyDescriptor(globalThis, 'navigator') }
beforeEach(() => {
  browser = new Browser()
  g.PublicKeyCredential = class {}
  Object.defineProperty(globalThis, 'navigator', { value: { credentials: browser }, configurable: true })
})
afterEach(async () => {
  stopCeremony()
  await turn()
  if (kept.pk === undefined) delete g.PublicKeyCredential; else g.PublicKeyCredential = kept.pk
  if (kept.nav) Object.defineProperty(globalThis, 'navigator', kept.nav)
})

const unlock = (s: Session) => withPresence({ live: s as never, credentialId: CRED, ask: { purpose: 'unlock' } })
const prompt = async (n: number): Promise<Prompt> => { for (let i = 0; i < 100 && browser.prompts.length < n; i++) await turn(); assert.equal(browser.prompts.length, n); return browser.prompts[n - 1]! }

describe('one ceremony at a time', () => {
  test('the session ends with the prompt open: it is closed, and the next session unlocks at once', async () => {
    const [a, b] = [new Session(1), new Session(2)]
    const first = unlock(a)
    await prompt(1)
    a.end()
    assert.deepEqual(await first, { ok: false, fail: 'cut' })
    const second = unlock(b)
    const p = await prompt(2)
    assert.equal(p.challenge, toHex(await assertionChallenge(b.sessionId, 1, { purpose: 'unlock' })))
    p.answer()
    assert.equal((await second).ok, true)
    assert.deepEqual([browser.refused, a.proofs, b.proofs], [0, 0, 1])
  })

  test('asked again while the device says nothing: the first gives way, and the browser is never asked for two', async () => {
    const s = new Session(1)
    const tries = [unlock(s)]
    await prompt(1)
    // Two more in a row: the one between never reaches the browser.
    tries.push(unlock(s), unlock(s))
    ;(await prompt(2)).answer()
    const [first, between, last] = await Promise.all(tries)
    assert.deepEqual([first, between], [{ ok: false, fail: 'cancelled' }, { ok: false, fail: 'cancelled' }])
    assert.equal(last!.ok, true)
    assert.deepEqual([browser.refused, s.proofs], [0, 1])
  })

  test('an answer that comes after the abort is not sent, neither for another try nor for a session that ended', async () => {
    browser.deaf = true
    const [a, b] = [new Session(1), new Session(2)]
    const first = unlock(a)
    const p = await prompt(1)
    const second = unlock(a)
    p.answer()
    assert.deepEqual(await first, { ok: false, fail: 'cancelled' })
    const q = await prompt(2)
    a.end()
    q.answer()
    assert.deepEqual(await second, { ok: false, fail: 'cut' })
    const third = unlock(b)
    ;(await prompt(3)).answer()
    assert.equal((await third).ok, true)
    assert.deepEqual([a.proofs, b.proofs], [0, 1])
  })

  test('the proof of an act and the window share the turn: the last one asked is the one the device is asked for', async () => {
    const [a, b] = [new Session(1), new Session(2)]
    const act = { actId: new Uint8Array(16).fill(4) as Bytes, body: new TextEncoder().encode('{"name":"api"}') as Bytes }
    const prove = (s: Session) => proveAct({ live: s, credentialId: CRED, op: op('procs.forget'), ...act })
    const lost = prove(a)
    await prompt(1)
    a.end()
    assert.deepEqual(await lost, { ok: false, fail: 'cut' })
    const window = elevate({ live: b, credentialId: CRED, deviceId: new Uint8Array(16) })
    await prompt(2)
    const again = prove(b)
    const p = await prompt(3)
    assert.equal(p.challenge, toHex(await assertionChallenge(b.sessionId, 2, { purpose: 'act', op: op('procs.forget'), ...act })))
    p.answer()
    const r = await again
    assert.equal(r.ok && r.uvProof.uvCtr, 2)
    assert.deepEqual(await window, { ok: false, fail: 'cancelled' })
    assert.deepEqual([browser.refused, b.proofs], [0, 0])
  })
})
