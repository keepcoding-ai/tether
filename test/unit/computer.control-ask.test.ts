// The person's hands no longer refuse in silence: the control asks her leave through the core's corner card (the door's
// `person.ask`, faked here). "Liberar" opens a use window for that slot (1 min, 5 min or the session), "Recusar" refuses,
// no answer within ASK_WAIT_MS refuses while the question stays open (a new action rejoins it, never a second question),
// the pause never asks, and without a queue the old refusal stands. A clock the test moves by hand: nothing really waits.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { AskAnswer } from '../../app/shared/ask-rules.ts'
import {
  ASK_GRANT, ASK_WAIT_MS, ASK_WINDOW_FIELD, ComputerControl, ControlRefusal, REFUSAL_DECLINED, REFUSAL_NO_ANSWER, REFUSAL_PAUSED,
  REFUSAL_PERSON, refusalReplied, USE_QUESTION, type InputProbe,
} from '../../extensions/computer/control.ts'
import type { PersonQuestion } from '../../src/daemon/door/types.ts'
import { ComputerMcp, type ComputerExecutor } from '../../extensions/computer/server.ts'

/** A clock whose sleeps end only when the test advances it. */
function manualClock(start = 1_000_000) {
  let t = start
  const sleeps: Array<{ at: number; resolve: () => void }> = []
  return {
    now: () => t,
    sleep: (ms: number) => new Promise<void>(resolve => { sleeps.push({ at: t + ms, resolve }) }),
    async advance(ms: number) {
      t += ms
      for (const s of sleeps.splice(0)) { if (s.at <= t) s.resolve(); else sleeps.push(s) }
      await flush()
    },
  }
}

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve() }

/** The fake queue: each question waits for the test to answer it. */
function fakeAsk() {
  const asked: Array<{ slotId: string; question: PersonQuestion; answer(a: Omit<AskAnswer, 'id'>): void }> = []
  const ask = (slotId: string, question: PersonQuestion): Promise<AskAnswer> => new Promise(resolve => {
    const id = `ask-${asked.length + 1}`
    asked.push({ slotId, question, answer: a => resolve({ id, ...a }) })
  })
  return { asked, ask }
}

const grant = (values?: Record<string, string>): Omit<AskAnswer, 'id'> => ({ outcome: 'answered', actionId: ASK_GRANT, ...(values ? { values } : {}) })

/** The person's hands: `idleMs` since her last input, as the executor's hook reports it. */
function hands(idleMs: number | null = 100): { probe: InputProbe; set(ms: number | null): void } {
  let idle = idleMs
  return { probe: async () => ({ hook: 'on', idleMs: idle }), set: ms => { idle = ms } }
}

function setup(o: { ask?: boolean; session?: () => string | undefined } = {}) {
  const k = manualClock()
  const q = fakeAsk()
  const told: Array<{ slotId: string; text: string }> = []
  const control = new ComputerControl({
    now: k.now, sleep: k.sleep, tell: (slotId, text) => { told.push({ slotId, text }) },
    ...(o.ask === false ? {} : { ask: q.ask }),
    ...(o.session ? { sessionOf: o.session } : {}),
  })
  return { k, q, control, told, h: hands() }
}

/** The outcome of an admit: 'ok' or the refusal's message. */
const outcome = (p: Promise<void>): Promise<string> => p.then(() => 'ok', (e: unknown) => (e instanceof ControlRefusal ? e.message : `other: ${String(e)}`))

describe('computer control: asking the person instead of refusing', () => {
  test('the person active → one question "Posso usar a máquina?"; Liberar lets it through and the window lets the next ones in', async () => {
    const t = setup()
    const first = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 1)
    assert.equal(t.q.asked[0]!.slotId, 'A')
    assert.equal(t.q.asked[0]!.question.title, 'Posso usar a máquina?')
    assert.deepEqual(t.q.asked[0]!.question.actions?.map(a => a.label), ['Liberar'])
    assert.deepEqual((t.q.asked[0]!.question.advanced?.options?.[0] as { choices: Array<{ id: string }> }).choices.map(c => c.id), ['1m', '5m', 'session'])
    t.q.asked[0]!.answer(grant())
    assert.equal(await first, 'ok')
    t.control.done('A')
    // Her hands are still on the mouse: the window (5 min by default) lets the next action through without a new question.
    await t.k.advance(60_000)
    assert.equal(await outcome(t.control.admit('A', t.h.probe)), 'ok')
    assert.equal(t.q.asked.length, 1)
    assert.equal(t.control.hasWindow('A'), true)
    // Another agent has no window of its own: it asks for itself.
    const b = outcome(t.control.admit('B', t.h.probe))
    await t.k.advance(3_000)
    assert.equal(t.q.asked.length, 2)
    assert.equal(t.q.asked[1]!.slotId, 'B')
    t.q.asked[1]!.answer({ outcome: 'declined' })
    assert.equal(await b, REFUSAL_DECLINED)
    // Past the window, A asks again.
    await t.k.advance(5 * 60_000)
    assert.equal(t.control.hasWindow('A'), false)
    const again = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 3)
    t.q.asked[2]!.answer({ outcome: 'declined' })
    assert.equal(await again, REFUSAL_DECLINED)
  })

  test('Recusar → "the person declined"', async () => {
    const t = setup()
    const p = outcome(t.control.admit('A', t.h.probe))
    await flush()
    t.q.asked[0]!.answer({ outcome: 'declined' })
    assert.equal(await p, REFUSAL_DECLINED)
    assert.equal(t.control.hasWindow('A'), false)
  })

  test('her own text → refused with the text, no window even with a changed term, and only a "Liberar" lets the slot in later', async () => {
    const t = setup()
    const p = outcome(t.control.admit('A', t.h.probe))
    await flush()
    t.q.asked[0]!.answer({ outcome: 'replied', text: 'Tira o print pela janela.', values: { [ASK_WINDOW_FIELD]: 'session' } })
    const message = await p
    assert.equal(message, refusalReplied('Tira o print pela janela.'))
    assert.match(message, /did not grant.*\nTira o print pela janela\.$/s)
    assert.equal(t.control.hasWindow('A'), false)
    assert.deepEqual(t.told, [], 'the refusal carried it')
    // Her hands leave the mouse: the silence is not a grant either.
    t.h.set(10 * 60_000)
    await t.k.advance(60_000)
    const again = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 2)
    t.q.asked[1]!.answer(grant())
    assert.equal(await again, 'ok')
  })

  test('her text after the action stopped waiting is told to the agent, once, and grants nothing', async () => {
    const t = setup()
    const p = outcome(t.control.admit('A', t.h.probe))
    await flush()
    await t.k.advance(ASK_WAIT_MS)
    assert.equal(await p, REFUSAL_NO_ANSWER)
    t.q.asked[0]!.answer({ outcome: 'replied', text: 'usa a janela' })
    await flush()
    assert.deepEqual(t.told, [{ slotId: 'A', text: refusalReplied('usa a janela') }])
    assert.equal(t.control.hasWindow('A'), false)
    assert.equal(t.control.isRefused('A'), true)
  })

  test('declining one agent\'s card refuses only that request: the computer is not paused and another agent is admitted', async () => {
    const t = setup()
    const a = outcome(t.control.admit('A', t.h.probe))
    await flush()
    t.q.asked[0]!.answer({ outcome: 'declined' })
    assert.equal(await a, REFUSAL_DECLINED)
    // A decline is not a pause: the control stays with the agents.
    assert.equal(t.control.state().control, 'agent')
    // Her hands leave the mouse; the turn is free, so B passes without a question.
    t.h.set(10 * 60_000)
    await t.k.advance(1_000)
    await t.control.admit('B', t.h.probe)
    assert.equal(t.control.state().turn?.slotId, 'B')
    assert.equal(t.q.asked.length, 1)
    t.control.done('B')
    // Once B's hold lapses, A is still marked by the decline: it asks again, and only a "Liberar" lets it in.
    await t.k.advance(60_000)
    const again = t.control.admit('A', t.h.probe)
    await flush()
    assert.equal(t.q.asked.length, 2)
    t.q.asked[1]!.answer(grant())
    await again
    assert.equal(t.control.state().turn?.slotId, 'A')
    t.control.done('A')
  })

  test('only the explicit pause refuses every agent with REFUSAL_PAUSED; resume lets them back in', async () => {
    const t = setup()
    t.h.set(10 * 60_000)
    assert.equal(t.control.pause(), true)
    assert.equal(t.control.state().control, 'paused')
    for (const slot of ['A', 'B']) {
      await assert.rejects(t.control.admit(slot, t.h.probe), (e: unknown) => e instanceof ControlRefusal && e.reason === 'paused' && e.message === REFUSAL_PAUSED)
    }
    assert.equal(t.q.asked.length, 0)
    assert.equal(t.control.resume(), true)
    assert.equal(t.control.state().control, 'agent')
    await t.control.admit('A', t.h.probe)
    t.control.done('A')
    await t.k.advance(60_000)
    await t.control.admit('B', t.h.probe)
    t.control.done('B')
  })

  test('no answer within the wait → "no answer"; the question stays, a late Liberar opens the window for the next attempt', async () => {
    const t = setup()
    const p = outcome(t.control.admit('A', t.h.probe))
    await flush()
    await t.k.advance(ASK_WAIT_MS)
    assert.equal(await p, REFUSAL_NO_ANSWER)
    // A new attempt while the question is still open rejoins it: no second question.
    const p2 = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 1)
    await t.k.advance(ASK_WAIT_MS)
    assert.equal(await p2, REFUSAL_NO_ANSWER)
    // She answers late: the window opens with nobody waiting, and the next attempt passes without asking.
    t.q.asked[0]!.answer(grant({ [ASK_WINDOW_FIELD]: '1m' }))
    await flush()
    assert.equal(t.control.hasWindow('A'), true)
    assert.equal(await outcome(t.control.admit('A', t.h.probe)), 'ok')
    assert.equal(t.q.asked.length, 1)
    await t.k.advance(60_000)
    assert.equal(t.control.hasWindow('A'), false, 'the 1 min window chosen in Ampliar ended')
  })

  test('paused → REFUSAL_PAUSED and no question, even with her hands on the mouse', async () => {
    const t = setup()
    t.control.pause()
    assert.equal(await outcome(t.control.admit('A', t.h.probe)), REFUSAL_PAUSED)
    assert.equal(t.q.asked.length, 0)
  })

  test('two admits while one question is open → one question; both pass on Liberar', async () => {
    const t = setup()
    const a = outcome(t.control.admit('A', t.h.probe))
    const b = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 1)
    t.q.asked[0]!.answer(grant())
    assert.deepEqual(await Promise.all([a, b]), ['ok', 'ok'])
    assert.equal(t.q.asked.length, 1)
  })

  test('no queue → the old REFUSAL_PERSON; a queue that will not ask → REFUSAL_PERSON too', async () => {
    const none = setup({ ask: false })
    assert.equal(await outcome(none.control.admit('A', none.h.probe)), REFUSAL_PERSON)
    const k = manualClock()
    const refusing = new ComputerControl({ now: k.now, sleep: k.sleep, ask: () => Promise.reject(new Error('too many open')) })
    assert.equal(await outcome(refusing.admit('A', hands().probe)), REFUSAL_PERSON)
  })

  test('the window ends with the computer session it was used in; "até o fim da sessão" lasts as long as that session', async () => {
    let session: string | undefined = 'cs-1'
    const t = setup({ session: () => session })
    const p = outcome(t.control.admit('A', t.h.probe))
    await flush()
    t.q.asked[0]!.answer(grant({ [ASK_WINDOW_FIELD]: 'session' }))
    assert.equal(await p, 'ok')
    t.control.done('A')
    await t.k.advance(3 * 60 * 60_000)
    assert.equal(t.control.hasWindow('A'), true, 'no clock on a session window')
    session = 'cs-2'
    assert.equal(t.control.hasWindow('A'), false, 'a new session: the window is gone')
    const again = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 2)
    t.q.asked[1]!.answer({ outcome: 'declined' })
    assert.equal(await again, REFUSAL_DECLINED)
  })

  test('the question is the one the control declares', () => {
    assert.equal(USE_QUESTION.title, 'Posso usar a máquina?')
    assert.ok(USE_QUESTION.body && /mouse/.test(USE_QUESTION.body))
  })

  test('through the server: a click with her hands on the mouse waits for Liberar and then reaches the executor', async () => {
    const k = manualClock()
    const q = fakeAsk()
    const control = new ComputerControl({ now: k.now, sleep: k.sleep, ask: q.ask })
    const calls: string[] = []
    const ex = {
      call: async (op: string) => { calls.push(op); return op === 'input' ? { hook: 'on', idleMs: 100 } : { ok: true } },
      screenshot: async () => { throw new Error('no screen here') },
      toScreen: () => { throw new Error('no shot') },
      geometryOf: () => undefined,
    } as unknown as ComputerExecutor
    const mcp = new ComputerMcp({ executor: () => ex, now: k.now, sleep: k.sleep, control })
    const r = mcp.call('A', 'ComputerKey', { keys: 'enter' })
    await flush()
    assert.equal(q.asked.length, 1)
    assert.ok(!calls.includes('key'), 'nothing typed before her answer')
    q.asked[0]!.answer(grant())
    const res = await r
    assert.ok(!res.isError, String(res.content[0]?.text))
    assert.ok(calls.includes('key'), `the key reached the executor (${calls.join(',')})`)
  })
})

describe('computer control: a declined slot stays refused until "Liberar"', () => {
  /** A asks while her hands are on the mouse and she declines: A is marked, then her hands leave the mouse for good. */
  async function declineA() {
    const t = setup()
    const first = outcome(t.control.admit('A', t.h.probe))
    await flush()
    t.q.asked[0]!.answer({ outcome: 'declined' })
    assert.equal(await first, REFUSAL_DECLINED)
    t.h.set(10 * 60_000)
    await t.k.advance(5_000)
    return t
  }

  test('declined, the person idle, a new session: A asks again, B passes without a question', async () => {
    let session = 's1'
    const t = setup({ session: () => session })
    const first = outcome(t.control.admit('A', t.h.probe))
    await flush()
    t.q.asked[0]!.answer({ outcome: 'declined' })
    assert.equal(await first, REFUSAL_DECLINED)
    assert.equal(t.control.isRefused('A'), true)
    t.h.set(10 * 60_000)
    session = 's2'
    await t.k.advance(5_000)
    const again = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 2)
    assert.equal(t.q.asked[1]!.slotId, 'A')
    await t.control.admit('B', t.h.probe)
    assert.equal(t.q.asked.length, 2)
    t.q.asked[1]!.answer({ outcome: 'declined' })
    assert.equal(await again, REFUSAL_DECLINED)
  })

  test('Liberar clears the mark: A then passes without a question while the person is idle', async () => {
    const t = await declineA()
    const again = outcome(t.control.admit('A', t.h.probe))
    await flush()
    assert.equal(t.q.asked.length, 2)
    t.q.asked[1]!.answer(grant())
    assert.equal(await again, 'ok')
    assert.equal(t.control.isRefused('A'), false)
    t.control.done('A')
    await t.k.advance(10 * 60_000)
    assert.equal(await outcome(t.control.admit('A', t.h.probe)), 'ok')
    assert.equal(t.q.asked.length, 2)
  })

  test('forget clears the mark', async () => {
    const t = await declineA()
    t.control.forget('A')
    assert.equal(t.control.isRefused('A'), false)
    assert.equal(await outcome(t.control.admit('A', t.h.probe)), 'ok')
    assert.equal(t.q.asked.length, 1)
  })

  test('markRefused marks a slot that never asked; its batch asks before taking the turn', async () => {
    const t = setup()
    t.h.set(10 * 60_000)
    t.control.markRefused('A')
    assert.equal(t.control.isRefused('A'), true)
    const b = outcome(t.control.beginBatch('A'))
    await flush()
    assert.equal(t.q.asked.length, 1)
    t.q.asked[0]!.answer({ outcome: 'declined' })
    assert.equal(await b, REFUSAL_DECLINED)
    assert.equal(t.control.state().turn, null)
  })

  test('a paused control refuses a marked slot before asking', async () => {
    const t = await declineA()
    t.control.pause()
    assert.equal(await outcome(t.control.admit('A', t.h.probe)), REFUSAL_PAUSED)
    assert.equal(await outcome(t.control.beginBatch('A')), REFUSAL_PAUSED)
    assert.equal(t.q.asked.length, 1)
  })
})
