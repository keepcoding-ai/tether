// "Liberar edição" on the device (remote/web/src/unlock-rules.ts, unlock-view.ts, unlock.ts, presence.ts, manage.ts) against
// every state and error of docs/remote/liberar-edicao.md: what is offered for each answer of `uv.ways` (a PC of before
// included), the code as it goes on the wire (never the digits), each refusal in words that say what to do, and an act asked
// again, with why, under the same actId. The house here is a stand-in that checks the code's answer as the portal does.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { assertionChallenge, isCodeProof, opByName, OPS, RES_STATUS, toHex, type Bytes, type PresenceContext, type UvProof, type WaysView } from '../../src/remote/index.ts'
import { codeAnswer } from '../../src/remote/totp.ts'
import { createManager, type ManageSession } from '../../remote/web/src/manage.ts'
import { actStepOf, refusalWords } from '../../remote/web/src/manage-rules.ts'
import { readWays, withPresence, type PresenceFail } from '../../remote/web/src/presence.ts'
import { actWords, blockText, canProve, codeDigits, NONE_TEXT, offerOf, PROOF_FAIL, type Offer } from '../../remote/web/src/unlock-rules.ts'
import type { BoxAsk, Chosen } from '../../remote/web/src/unlock.ts'
import type { UnlockParts } from '../../remote/web/src/unlock-view.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const NOW = new Date(2026, 11, 28, 14, 0).getTime()
const at = (h: number, m: number): number => new Date(2026, 11, 28, h, m).getTime() / 1000
type S = WaysView['lock']
const ways = (lock: S | S['state'], code: S | S['state']): WaysView => ({ lock: typeof lock === 'string' ? { state: lock } : lock, code: typeof code === 'string' ? { state: code } : code })
const op = (n: string): number => opByName(n as never)!.code
const CRED = new Uint8Array([7])

describe('what is offered', () => {
  test('only what is ready; none ready says what is missing on the PC', () => {
    assert.deepEqual(offerOf(ways('ready', 'off')), { lock: true, code: false })
    assert.deepEqual(offerOf(ways('ready', 'absent')), { lock: true, code: false })
    assert.deepEqual(offerOf(ways('absent', 'ready')), { lock: false, code: true })
    assert.deepEqual(offerOf(ways('ready', 'ready')), { lock: true, code: true })
    assert.equal(offerOf(ways('off', 'absent')).none, 'code-gone')
    assert.equal(offerOf(ways('absent', 'off')).none, 'nothing')
    assert.match(NONE_TEXT['code-gone'], /No computador|no computador/)
  })
  test('blocked: the hour, for the device or for the code alone', () => {
    const all = offerOf(ways({ state: 'ready', retryAt: at(14, 5) }, { state: 'ready', retryAt: at(15, 0) }))
    assert.deepEqual([all.lock, all.code, blockText(all, NOW)], [false, false, 'Tentativas erradas demais. Nenhuma é aceita até 14:05. Tente de novo depois disso.'])
    const code = offerOf(ways('ready', { state: 'ready', retryAt: at(15, 0) }))
    assert.deepEqual([code.lock, code.code], [true, false])
    assert.match(blockText(code, NOW)!, /^O código do autenticador está parado até 15:00/)
    assert.match(blockText(offerOf(ways('off', { state: 'ready', retryAt: at(15, 0) })), NOW)!, /até 15:00/)
    assert.equal(blockText(offerOf(ways({ state: 'off', retryAt: at(15, 0) }, 'ready')), NOW), undefined, 'a way that is off blocks nothing')
  })
  test('a device writes with any way ready; before the PC says, with a registered lock', () => {
    assert.deepEqual([canProve(undefined, true), canProve(undefined, false), canProve(ways('off', 'ready'), false), canProve(ways('off', 'absent'), true)], [true, false, true, false])
  })
  test('six digits, typed or pasted', () => {
    assert.deepEqual(codeDigits('123 456'), { digits: '123456', full: true, over: false })
    assert.deepEqual(codeDigits('12-3'), { digits: '123', full: false, over: false })
    assert.equal(codeDigits('1234567').over, true)
  })
})

describe('the words', () => {
  test('each error says what to do; none speaks of biometrics', () => {
    for (const [f, w] of [['code-wrong', /espere o próximo/], ['code-used', /Espere o próximo/], ['code-off', /desligado no computador/], ['code-blocked', /mais tarde/], ['code-spent', /Espere o próximo/], ['blocked', /Espere alguns minutos/], ['stale', /Confirme de novo/], ['no-way', /No computador/]] as const) {
      assert.match(PROOF_FAIL[f], w)
      const r = refusalWords(f)
      assert.ok(!r.includes(f) && r.length > 20, r)
    }
    for (const t of [...Object.values(PROOF_FAIL), refusalWords('cancelled'), refusalWords('no-credential'), refusalWords('house-refused')]) assert.doesNotMatch(t, /biometri/i)
  })
  test('every act that takes a proof of its own, or the window, has its words', () => {
    for (const l of OPS) if (l.presence === 'per-act' || (l.presence === 'window' && l.name !== 'peek.terminal.input')) assert.ok(actWords(l.name, {}), l.name)
    assert.equal(actWords('procs.forget', { name: 'api' }), 'esquecer o processo “api”')
    assert.equal(actWords('desks.close', { seen: 'Obra' }), 'fechar a mesa “Obra”')
  })
  test('an answer of the code sends the act to be proved again, with why', () => {
    for (const e of ['code-wrong', 'code-used', 'code-off'] as const) assert.deepEqual(actStepOf({ status: RES_STATUS.presenceRequired, body: { error: e } }, 'act'), { do: 'prove', again: e })
    assert.deepEqual(actStepOf({ status: RES_STATUS.limit, body: { error: 'code-blocked' } }, 'act'), { do: 'prove', again: 'code-blocked' })
    assert.deepEqual(actStepOf({ status: RES_STATUS.limit, body: {} }, 'act'), { do: 'fail', code: 'busy' })
  })
})

// ---------------------------------------------------------------- a house that checks a code as the portal does

interface Sent { op: number; actId: string; proof?: UvProof; body: string }
type Answer = { status: number; body: Record<string, unknown> }
class FakeHouse implements ManageSession {
  ended: unknown
  sessionId = new Uint8Array(16).fill(3) as Bytes
  code = '123456'
  used = new Set<string>()
  view: WaysView = ways('off', 'ready')
  sent: Sent[] = []
  /** Answers taken before the house's own, by op. */
  first = new Map<number, Answer[]>()
  private ctr = 0
  private purpose = ''
  async request(o: number, body: Record<string, unknown> | Bytes = {}, x: { actId?: Bytes; uvProof?: UvProof } = {}): Promise<Answer> {
    const bytes = body instanceof Uint8Array ? body : new TextEncoder().encode(JSON.stringify(body))
    const text = new TextDecoder().decode(bytes)
    this.sent.push({ op: o, actId: x.actId ? toHex(x.actId) : '', body: text, ...(x.uvProof ? { proof: x.uvProof } : {}) })
    const early = this.first.get(o)?.shift()
    if (early) return early
    if (o === op('session.info')) return { status: 0, body: { scopes: ['manage:destructive', 'manage:agents'], deviceId: 'ab'.repeat(16) } }
    if (o === op('uv.ways')) return { status: 0, body: this.view as unknown as Record<string, unknown> }
    if (o === op('uv.challenge')) { this.purpose = (JSON.parse(text) as { purpose: string }).purpose; return { status: 0, body: { uvCtr: ++this.ctr } } }
    if (!x.uvProof) return { status: RES_STATUS.presenceRequired, body: {} }
    const ctx: PresenceContext = this.purpose === 'act' ? { purpose: 'act', op: o, actId: x.actId!, body: bytes as Bytes } : this.purpose === 'elevate' ? { purpose: 'elevate', deviceId: new Uint8Array(16).fill(0xab) } : { purpose: 'unlock' }
    const good = toHex(await codeAnswer(await assertionChallenge(this.sessionId, x.uvProof.uvCtr, ctx), this.code))
    if (!isCodeProof(x.uvProof) || toHex(x.uvProof.signature) !== good) return { status: RES_STATUS.presenceRequired, body: { error: 'code-wrong' } }
    if (this.used.has(this.code)) return { status: RES_STATUS.presenceRequired, body: { error: 'code-used' } }
    this.used.add(this.code)
    return { status: 0, body: { state: 'done' } }
  }
  of(name: string): Sent[] { return this.sent.filter((s) => s.op === op(name)) }
}

describe('uv.ways', () => {
  const read = (a: Answer, cred: boolean) => readWays({ request: async () => a }, cred)
  test('a PC of before does not know it: the device\'s own lock alone', async () => {
    assert.deepEqual(await read({ status: RES_STATUS.unknownOp, body: { error: 'unknown-op' } }, true), ways('ready', 'off'))
    assert.deepEqual(await read({ status: RES_STATUS.unknownOp, body: {} }, false), ways('absent', 'off'))
  })
  test('a lock this browser does not hold is not offered; no answer, or an odd one, is not an answer', async () => {
    assert.deepEqual(await read({ status: 0, body: ways('ready', 'ready') as never }, false), ways('absent', 'ready'))
    assert.deepEqual(await read({ status: 0, body: ways({ state: 'ready', retryAt: 9 }, 'off') as never }, true), ways({ state: 'ready', retryAt: 9 }, 'off'))
    for (const a of [{ status: -1, body: {} }, { status: RES_STATUS.limit, body: {} }, { status: 0, body: { lock: { state: 'x' } } }]) assert.equal(await read(a, true), undefined)
  })
})

describe('unlocking with a code', () => {
  const go = (h: FakeHouse, code = '123456') => withPresence({ live: h as never, credentialId: undefined, ask: { purpose: 'unlock' }, code })
  test('a good one opens, with no lock registered; the digits are nowhere on the wire', async () => {
    const h = new FakeHouse()
    assert.equal((await go(h)).ok, true)
    assert.equal(h.sent.some((s) => s.body.includes('123456') || JSON.stringify(s.proof ?? {}).includes('123456')), false)
  })
  test('each answer of the contract is its own failure', async () => {
    const h = new FakeHouse()
    const fail = async (a?: Answer, on = 'uv.assert', code?: string): Promise<PresenceFail | undefined> => {
      if (a) h.first.set(op(on), [a])
      const r = await go(h, code)
      return r.ok ? undefined : r.fail
    }
    assert.equal(await fail(undefined, '', '000000'), 'code-wrong')
    await go(h)
    assert.equal(await fail(), 'code-used')
    assert.equal(await fail({ status: RES_STATUS.presenceRequired, body: { error: 'code-off' } }), 'code-off')
    assert.equal(await fail({ status: RES_STATUS.limit, body: { error: 'code-blocked' } }), 'code-blocked')
    assert.equal(await fail({ status: RES_STATUS.failed, body: { error: 'failed' } }), 'code-spent')
    assert.equal(await fail({ status: -1, body: {} }), 'cut')
    assert.equal(await fail({ status: RES_STATUS.limit, body: {} }, 'uv.challenge'), 'blocked')
  })
})

// ---------------------------------------------------------------- an act, and the window, through the box

let createProver: typeof import('../../remote/web/src/unlock.ts').createProver
let view: typeof import('../../remote/web/src/unlock-view.ts')
before(async () => {
  createProver = (await loadView<typeof import('../../remote/web/src/unlock.ts')>('remote/web/src/unlock.ts')).createProver
  view = await loadView('remote/web/src/unlock-view.ts')
  Object.assign(page, { querySelector: (s: string) => page.body.querySelector(s) })
})

/** A manager over a made-up house; `answers` are what the person does with each box, in order. */
function bench(answers: (Chosen | undefined | (() => Chosen))[], o: { cred?: boolean } = {}) {
  const h = new FakeHouse()
  const boxes: BoxAsk[] = []
  const m = createManager({
    credential: true, setTimer: (fn) => { setImmediate(fn); return 0 },
    prover: createProver({ credentialId: () => (o.cred ? CRED : undefined), ask: async (a) => { boxes.push(a); const x = answers.shift(); return typeof x === 'function' ? x() : x } }),
  })
  m.attach(h)
  return { h, m, boxes, forget: () => m.act('procs.forget', { name: 'api' }, { proof: 'act' }) }
}
const code = (c: string): Chosen => ({ by: 'code', code: c })

describe('an act that asks for its own proof', () => {
  test('names the act; a wrong code asks again with why, the same act, more times than a lock would', async () => {
    const b = bench([code('000000'), code('000001'), code('000002'), code('123456')])
    assert.deepEqual(await b.forget(), { ok: true, body: { state: 'done' } })
    assert.deepEqual(b.boxes.map((x) => [x.what, x.fail, x.lasts]), [undefined, 'code-wrong', 'code-wrong', 'code-wrong'].map((f) => ['esquecer o processo “api”', f, undefined]))
    const acts = b.h.of('procs.forget')
    assert.equal(acts.length, 4)
    assert.equal(new Set(acts.map((s) => s.actId)).size, 1)
  })
  test('two acts in a row: the second is told the code was used, and waits for the next', async () => {
    const b = bench([code('123456'), code('123456'), () => { b.h.code = '654321'; return code('654321') }])
    assert.equal((await b.forget()).ok, true)
    assert.equal((await b.forget()).ok, true)
    assert.deepEqual(b.boxes.map((x) => x.fail), [undefined, undefined, 'code-used'])
  })
  test('closed: nothing is sent', async () => {
    const b = bench([undefined])
    assert.deepEqual(await b.forget(), { ok: false, code: 'cancelled' })
    assert.equal(b.h.of('procs.forget').length, 0)
  })
  test('turned off on the PC meanwhile: the box comes back with what is left', async () => {
    const b = bench([() => { b.h.first.set(op('procs.forget'), [{ status: RES_STATUS.presenceRequired, body: { error: 'code-off' } }]); b.h.view = ways('off', 'off'); return code('123456') }, undefined])
    assert.deepEqual(await b.forget(), { ok: false, code: 'cancelled' })
    assert.deepEqual([b.boxes[1]!.fail, b.boxes[1]!.offer.none], ['code-off', 'nothing'])
  })
  test('blocked: the box says until when', async () => {
    const b = bench([() => { b.h.first.set(op('procs.forget'), [{ status: RES_STATUS.limit, body: { error: 'code-blocked' } }]); b.h.view = ways('off', { state: 'ready', retryAt: at(15, 0) }); return code('123456') }, undefined])
    await b.forget()
    assert.match(blockText(b.boxes[1]!.offer, NOW)!, /até 15:00/)
  })
  test('the PC failed after it took the code: said as spent, not sent again', async () => {
    const b = bench([() => { b.h.first.set(op('procs.forget'), [{ status: RES_STATUS.failed, body: { error: 'failed' } }]); return code('123456') }])
    const r = await b.forget()
    assert.equal(!r.ok && r.code, 'code-spent')
    assert.equal(b.h.of('procs.forget').length, 1)
  })
  test('the session changed under the code: it is asked again as a cut, not as a mistake', async () => {
    const next = new FakeHouse()
    next.sessionId = new Uint8Array(16).fill(9) as Bytes
    const b = bench([() => { b.h.first.set(op('procs.forget'), [{ status: -1, body: {} }]); queueMicrotask(() => { b.m.attach(next) }); return code('123456') }, code('123456')])
    assert.equal((await b.forget()).ok, true)
    assert.deepEqual(b.boxes.map((x) => x.fail), [undefined, 'stale'])
  })
  test('the device\'s own lock alone goes straight to it, with no box; also with a PC of before', async () => {
    for (const first of [undefined, { status: RES_STATUS.unknownOp, body: {} }]) {
      const b = bench([], { cred: true })
      b.h.view = ways('ready', 'absent')
      if (first) b.h.first.set(op('uv.ways'), [first, first, first])
      // No WebAuthn in this process: the ceremony is reached and fails, which is all this asks.
      assert.equal((await b.forget()).ok, false)
      assert.equal(b.boxes.length, 0)
      assert.equal(b.h.of('uv.challenge').length, 1)
    }
  })
  test('both ways: the box, with the two', async () => {
    const b = bench([code('123456')], { cred: true })
    b.h.view = ways('ready', 'ready')
    assert.equal((await b.forget()).ok, true)
    assert.deepEqual([b.boxes[0]!.offer.lock, b.boxes[0]!.offer.code], [true, true])
  })
})

describe('the window of 15 minutes', () => {
  test('typing in a terminal: named, its time said, asked again on a wrong code', async () => {
    const b = bench([code('000000'), code('123456')])
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(await b.m.window(), { ok: true })
    assert.deepEqual(b.boxes.map((x) => [x.what, x.lasts, x.fail]), [['digitar no terminal de longe', 'Vale por 15 minutos.', undefined], ['digitar no terminal de longe', 'Vale por 15 minutos.', 'code-wrong']])
  })
  test('for an act that gives power, the act is named', async () => {
    const b = bench([undefined])
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(await b.m.act('owners.give', { deskId: 'd', seen: 'Obra', to: 'a' }, { proof: 'window' }), { ok: false, code: 'cancelled' })
    assert.match(b.boxes[0]!.what, /“Obra”/)
  })
})

// ---------------------------------------------------------------- the drawing

function draw(o: Partial<UnlockParts> & { offer: Offer | undefined }) {
  const did: string[] = []
  const root = new FakeElement('div')
  page.body.replaceChildren(root)
  const paint = (p: Partial<UnlockParts> = {}): void => {
    const parts = view.unlockParts({ device: 'desktop', now: NOW, onLock: () => did.push('lock'), onCode: (c) => did.push(c), onAgain: () => did.push('again'), ...o, ...p })
    root.replaceChildren(...parts as unknown as FakeElement[])
  }
  paint()
  const q = (uv: string): FakeElement | null => root.querySelector(`[data-uv="${uv}"]`)
  return { did, q, paint, root, type: (t: string): void => { const i = q('code')!; i.value = t; i.fire('input') } }
}

describe('the panel', () => {
  test('one way ready: only it; two: both; the field is a one-time code with the numeric keyboard', () => {
    const lock = draw({ offer: { lock: true, code: false } })
    assert.deepEqual([lock.q('lock')?.textContent, lock.q('code')], ['Usar PIN, digital ou rosto deste aparelho', null])
    const both = draw({ offer: { lock: true, code: true } })
    assert.ok(both.q('lock') && both.q('code'))
    const one = draw({ offer: { lock: false, code: true } })
    assert.equal(one.q('lock'), null)
    assert.deepEqual(['inputmode', 'autocomplete', 'maxlength'].map((a) => one.q('code')!.getAttribute(a)), ['numeric', 'one-time-code', null])
  })
  test('the sixth digit sends, once; a paste with a space too; seven are not a code', () => {
    const d = draw({ offer: { lock: false, code: true } })
    d.type('12345')
    assert.deepEqual(d.did, [])
    d.type('123456')
    d.root.querySelector('form')!.fire('submit')
    assert.deepEqual(d.did, ['123456'])
    const p = draw({ offer: { lock: false, code: true } })
    p.type('1234567')
    assert.deepEqual([p.did, p.q('hint')!.textContent.includes('6 números')], [[], true])
    p.type('654 321')
    assert.deepEqual(p.did, ['654321'])
  })
  test('sent short: it says so and nothing goes', () => {
    const d = draw({ offer: { lock: false, code: true } })
    d.type('12')
    d.root.querySelector('form')!.fire('submit')
    assert.deepEqual([d.did, d.q('code')!.getAttribute('aria-invalid')], [[], 'true'])
  })
  test('a repaint keeps what was typed; a refusal empties it and says why', () => {
    const d = draw({ offer: { lock: false, code: true } })
    d.type('123')
    d.paint()
    assert.equal(d.q('code')!.value, '123')
    d.paint({ fail: 'code-wrong' })
    assert.equal(d.q('code')!.value, '')
    assert.equal(d.q('said')!.textContent, PROOF_FAIL['code-wrong'])
  })
  test('while it is checked nothing can be sent again', () => {
    const d = draw({ offer: { lock: true, code: true }, busy: 'code' })
    assert.deepEqual([d.q('code')!.disabled, d.q('go')!.disabled, d.q('lock')!.disabled], [true, true, true])
  })
  test('waiting for the device: the lock is busy, and asking again is right there, with the keyboard', () => {
    const d = draw({ offer: { lock: true, code: true }, busy: 'lock' })
    assert.deepEqual([d.q('lock')!.disabled, d.q('lock')!.textContent, d.q('retry')!.textContent], [true, 'Esperando o aparelho…', 'Tentar de novo'])
    assert.equal(view.unlockFocus(d.root as never, { offer: { lock: true, code: true }, busy: 'lock', device: 'desktop' }), d.q('retry'))
    d.q('retry')!.click()
    assert.deepEqual(d.did, ['lock'])
    d.paint({ busy: 'code' })
    assert.equal(d.q('retry'), null)
  })
  test('blocked, the key gone, no answer: what to do, and "Tentar de novo"', () => {
    const b = draw({ offer: { lock: false, code: false, blockedUntil: at(14, 5) * 1000 }, fail: 'code-blocked' })
    assert.match(b.q('said')!.textContent, /^Tentativas erradas demais\. Nenhuma é aceita até 14:05/)
    b.q('again')!.click()
    assert.deepEqual(b.did, ['again'])
    const gone = draw({ offer: { lock: false, code: false, none: 'code-gone' }, fail: 'code-off' })
    assert.match(gone.q('said')!.textContent, /desligado no computador.*faça uma chave nova/)
    assert.ok(draw({ offer: undefined }).q('again'))
  })
  test('the authenticator\'s own lock is recommended on a phone only', () => {
    assert.equal(draw({ offer: { lock: false, code: true } }).q('tip'), null)
    for (const device of ['ios', 'android'] as const) assert.match(draw({ offer: { lock: false, code: true }, device }).q('tip')!.textContent, /trava do próprio app/)
    assert.equal(draw({ offer: { lock: true, code: false }, device: 'ios' }).q('tip'), null)
  })
})
