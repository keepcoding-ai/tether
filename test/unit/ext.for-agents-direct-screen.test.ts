// The questions of an agent's screen in the Direto: the pure rules (extensions/for-agents/daemon/direct-screen.ts) on a clock the
// test moves, and the service around them (direct.ts) on a fake conductor whose screen the test draws. No tetherd, no pipe.
//   - a question has a name; an answer or a key for another one types nothing (`changed`) and the one there is sent again
//   - output is read after it settles and at most every 500 ms; one subscription per open Direto, none after it closes
//   - a screen nobody knows is shown only after it stayed for a second, and never in what only looks like one
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { ConductError, conductorRegistry, type Conductor, type ControlOutcome, type Detected, type DetectedCard, type ScreenText } from '../../extensions/for-agents/conductor-api.ts'
import { DIRECT_EVENT, DirectService, PENDING_MS, type DirectApi, type DirectCard } from '../../extensions/for-agents/daemon/direct.ts'
import {
  ANSWERED_MS, AskIdentity, contentOf, FLOW_MS, KEYS_TEXT_MAX, keyInput, OutputPace, REBUILD_MS, SETTLE_MS, START_MS, steadyRow,
  UNKNOWN_MS, UnknownWatch, viewOfUnknown, type DirectClock,
} from '../../extensions/for-agents/daemon/direct-screen.ts'
import { MAX_READERS } from '../../extensions/for-agents/screen/readers.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const T0 = Date.parse('2026-12-17T10:00:00.000Z')

/** A clock the test moves; `timers` says how many are alive. */
function fakeClock(): DirectClock & { advance(ms: number): void; readonly timers: number } {
  let now = T0
  let n = 0
  const set = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    set: (fn, ms) => { set.set(++n, { at: now + ms, fn }); return n },
    clear: (h) => { set.delete(h as number) },
    advance(ms) {
      const end = now + ms
      for (;;) {
        const next = [...set].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        set.delete(next[0])
        now = Math.max(now, next[1].at)
        next[1].fn()
      }
      now = end
    },
    get timers() { return set.size },
  }
}

const question = (title: string, over: Partial<DetectedCard> = {}): Detected =>
  ({ state: 'dialog', card: { title, text: 'texto', options: [{ id: '1', label: 'Sim' }, { id: '2', label: 'Não' }], ...over } })
const rowsOf = (rows: string[], cols = 100, height = 30): ScreenText =>
  ({ screen: [...rows, ...Array.from({ length: Math.max(0, height - rows.length) }, () => '')], history: [], cols, rows: height, end: 0 }) as unknown as ScreenText

describe('which question is on the screen', () => {
  test('the same name while it stays; another when it changes, or leaves and comes back equal', () => {
    const a = new AskIdentity()
    const one = a.see('A', 0)
    assert.match(one!, /^[0-9a-f]{8}-1$/)
    assert.equal(a.see('A', 10), one)
    const two = a.see('B', 20)
    assert.notEqual(two, one)
    assert.equal(a.see(undefined, 30), undefined)
    const again = a.see('B', 40)
    assert.ok(again !== two && again !== one, 'an equal question that came later is another one')
    assert.notEqual(new AskIdentity().see('A', 0), one, 'another life of the daemon repeats no name')
  })

  test('answered: it keeps its name while the answer is on its way, and is asked again when it stays', () => {
    const a = new AskIdentity()
    const one = a.see('A', 0)
    a.answered(100)
    assert.equal(a.settling, true)
    assert.equal(a.see('A', 100 + ANSWERED_MS - 1), one)
    assert.equal(a.settling, true)
    assert.notEqual(a.see('A', 100 + ANSWERED_MS), one)
    assert.equal(a.settling, false)
  })

  test('a list is the same wherever its cursor is and whatever runs under it; a view is not', () => {
    assert.equal(contentOf(question('Q', { text: '❯ 1. Sim\n  2. Não' })), contentOf(question('Q', { text: '  1. Sim\n❯ 2. Não' })))
    assert.equal(contentOf(question('Q', { busy: true })), contentOf(question('Q')))
    assert.notEqual(contentOf(question('Q')), contentOf(question('Q', { options: [{ id: '1', label: 'Sim' }] })))
    assert.notEqual(contentOf(question('Q')), contentOf(question('R')))
    const view = (rows: string[]): string | undefined => contentOf(question('Q', { options: [], view: { rows, keys: [] } }))
    assert.notEqual(view(['❯ a', '  b']), view(['  a', '❯ b']), 'the marked row counts')
    assert.equal(view(['✻ Pensando… (12s · ↓ 1.2k tokens)']), view(['✶ Pensando… (1m 3s · ↓ 3.4k tokens)']), 'what moves by itself does not')
    assert.equal(contentOf({ state: 'idle' }), undefined)
    assert.equal(contentOf({ state: 'unknown' }), undefined)
    assert.ok(contentOf({ state: 'unknown' }, { rows: ['x'], keys: [] }))
  })

  test('steadyRow leaves the words and the marks of a choice', () => {
    assert.equal(steadyRow('❯ 2. Haiku 5.5   '), '❯ 2. Haiku 5.5')
    assert.equal(steadyRow('⠋ Carregando'), steadyRow('⠙ Carregando'))
    assert.notEqual(steadyRow('[ ] um'), steadyRow('[x] um'))
  })
})

describe('when to read again', () => {
  const rig = (costly = false) => {
    const clock = fakeClock()
    const at: number[] = []
    const pace = new OutputPace(clock, () => { at.push(clock.now() - T0) }, () => costly)
    return { clock, at, pace }
  }

  test('soon after the output settles, once, and no timer stays', () => {
    const { clock, at, pace } = rig()
    assert.equal(clock.timers, 0)
    pace.output(); clock.advance(50); pace.output(); clock.advance(50); pace.output()
    assert.equal(clock.timers, 1, 'a burst is one timer')
    clock.advance(2000)
    assert.deepEqual(at, [100 + SETTLE_MS])
    assert.equal(clock.timers, 0)
  })

  test('while it flows, at most every 500 ms', () => {
    const { clock, at, pace } = rig()
    for (let i = 0; i < 100; i++) { pace.output(); clock.advance(20) }
    clock.advance(2000)
    assert.ok(at.length >= 3 && at.length <= 5, `readings: ${at}`)
    at.reduce((a, b) => { assert.ok(b - a >= FLOW_MS - 20, `${a} -> ${b}`); return b }, at[0]! - FLOW_MS)
    assert.equal(clock.timers, 0)
  })

  test('a reading that rebuilds the terminal waits its own pace; the first one does not', () => {
    const { clock, at, pace } = rig(true)
    for (let i = 0; i < 400; i++) { pace.output(); clock.advance(20) }
    clock.advance(REBUILD_MS + 1000)
    assert.equal(at[0], FLOW_MS)
    assert.ok(at.length <= 3, `readings: ${at}`)
    assert.ok(at[1]! - at[0]! >= REBUILD_MS)
  })

  test('disposed: nothing fires', () => {
    const { clock, at, pace } = rig()
    pace.output(); pace.dispose(); clock.advance(5000)
    assert.deepEqual(at, [])
  })
})

describe('a screen nobody knows', () => {
  const unknown: Detected = { state: 'unknown' }
  const slot = (over: Record<string, unknown> = {}): SlotState => ({ slotId: 's', kind: 'x', status: 'running', turn: 'idle', ...over }) as unknown as SlotState
  const shown = rowsOf(['Uma tela', '❯ algo'])

  test('it has to stay for a second, at one size', () => {
    const w = new UnknownWatch()
    assert.deepEqual(w.see(0, unknown, slot(), shown), { waitMs: UNKNOWN_MS })
    assert.deepEqual(w.see(400, unknown, slot(), shown), { waitMs: UNKNOWN_MS - 400 })
    assert.equal(w.see(UNKNOWN_MS, unknown, slot(), shown), 'show')
    assert.deepEqual(w.see(1100, unknown, slot(), rowsOf(['Uma tela'], 80)), { waitMs: UNKNOWN_MS }, 'a resize starts the second again')
    assert.equal(w.see(1200, { state: 'idle' }, slot(), shown), 'no')
    assert.deepEqual(w.see(1300, unknown, slot(), shown), { waitMs: UNKNOWN_MS }, 'a known screen in between too')
  })

  test('never: in a turn, blank, small, starting, exited, asleep, or with no screen', () => {
    const cases: [string, SlotState | undefined, ScreenText | undefined][] = [
      ['in a turn', slot({ turn: 'busy' }), shown],
      ['starting', slot({ status: 'starting' }), shown],
      ['exited', slot({ status: 'exited' }), shown],
      ['asleep', slot({ status: 'hibernated' }), shown],
      ['gone', undefined, shown],
      ['blank', slot(), rowsOf([])],
      ['narrow', slot(), rowsOf(['Uma tela'], 39)],
      ['short', slot(), rowsOf(['Uma tela'], 100, 9)],
      ['no screen', slot(), undefined],
    ]
    for (const [name, s, screen] of cases) {
      const w = new UnknownWatch()
      w.see(0, unknown, s, screen)
      assert.equal(w.see(60_000, unknown, s, screen), 'no', name)
    }
  })

  test('in a turn it shows when the agent itself said that it waits', () => {
    const w = new UnknownWatch()
    const s = slot({ turn: 'busy', attention: 'waiting' })
    w.see(0, unknown, s, shown)
    assert.equal(w.see(UNKNOWN_MS, unknown, s, shown), 'show')
  })

  test('the first seconds of a session, and after a turn, wait longer', () => {
    const w = new UnknownWatch()
    const s = slot({ idleSince: new Date(T0).toISOString() })
    assert.deepEqual(w.see(T0 + 100, unknown, s, shown), { waitMs: START_MS - 100 })
    assert.equal(w.see(T0 + START_MS, unknown, s, shown), 'show')
  })

  test('after what the person submitted was typed, an unknown screen waits START_MS from then; a known question does not', () => {
    const w = new UnknownWatch()
    const s = slot()
    const asked: Detected = { state: 'asks', card: { title: 'Q', options: [] } } as unknown as Detected
    assert.equal(new UnknownWatch().see(101_500, asked, s, shown), 'no', 'a known question is not the net: it shows at once')
    w.hold(100_000)
    assert.deepEqual(w.see(101_000, unknown, s, shown), { waitMs: START_MS - 1000 })
    assert.deepEqual(w.see(104_999, unknown, s, shown), { waitMs: 1 })
    assert.equal(w.see(105_000, unknown, s, shown), 'show', 'still unknown when the wait ends')
  })

  test('the process gone before the wait ends: never shown, and the wait is forgotten', () => {
    const w = new UnknownWatch()
    w.hold(100_000)
    assert.equal(w.see(101_000, unknown, slot({ status: 'exited' }), shown), 'no')
    assert.deepEqual(w.see(102_000, unknown, slot(), shown), { waitMs: UNKNOWN_MS })
  })

  test('with no hold (keys inside an unknown view) the next view shows after the second only', () => {
    const w = new UnknownWatch()
    w.see(0, unknown, slot(), shown)
    assert.equal(w.see(UNKNOWN_MS, unknown, slot(), shown), 'show')
    assert.equal(w.see(UNKNOWN_MS + 50, unknown, slot(), shown), 'show')
  })

  test('the rows: the region the conductor gives, else the last ones with something on them', () => {
    const six = ['', 'a', 'b  ', 'c', 'd', 'e', 'f', '']
    assert.deepEqual(viewOfUnknown(six, shown), { rows: ['a', 'b', 'c', 'd', 'e', 'f'], keys: [] })
    const many = rowsOf(Array.from({ length: 28 }, (_, i) => `linha ${i}`))
    const v = viewOfUnknown(undefined, many)
    assert.equal(v.rows.length, 24)
    assert.equal(v.rows.at(-1), 'linha 27')
  })

  test('a region of fewer than 6 rows gives the last rows of the screen: the conversation above, the footer last', () => {
    const footer = 'Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all'
    const screen = rowsOf([...Array.from({ length: 40 }, (_, i) => `linha ${i}`), footer, ''])
    const v = viewOfUnknown([footer], screen)
    assert.equal(v.rows.length, 24)
    assert.equal(v.rows[0], 'linha 17')
    assert.equal(v.rows.at(-1), footer)
  })

  test('a short screen with a one-row region gives all it has', () => {
    const v = viewOfUnknown(['rodapé'], rowsOf(['', 'a', 'b', 'rodapé', '']))
    assert.deepEqual(v.rows, ['a', 'b', 'rodapé'])
  })
})

describe('the keys the person may send', () => {
  test('a fixed list, a digit, or a short line', () => {
    for (const k of ['up', 'down', 'left', 'right', 'enter', 'esc', 'tab', 'space', 'backspace']) assert.deepEqual(keyInput(k, undefined), { key: k })
    assert.deepEqual(keyInput('3', undefined), { text: '3' })
    assert.deepEqual(keyInput(undefined, 'olá, é 1'), { text: 'olá, é 1' })
    for (const k of ['ctrl+c', 'f1', 'pageup', 'delete', '12', '', 3, null]) assert.equal(keyInput(k, undefined), undefined, String(k))
    for (const t of ['', 'a\rb', 'a\nb', '\x1b[A', 'a\tb', '\x7f', '\x9b1m', 'x'.repeat(KEYS_TEXT_MAX + 1), 3]) assert.equal(keyInput(undefined, t), undefined, JSON.stringify(t))
    assert.equal(keyInput('enter', 'a'), undefined, 'one or the other')
    assert.equal(keyInput(undefined, undefined), undefined)
  })
})

// ---- the service -------------------------------------------------------------------------------------------------------------------

const SLOT = 'a5k5cr33'
const KIND = 'askfake'

describe('the Direto and the questions of the screen', () => {
  let clock: ReturnType<typeof fakeClock>
  let slot: SlotState
  let free: boolean
  let seen: Detected
  let screen: ScreenText
  let detects: number
  /** What the conductor does between its reading and its key. */
  let onAnswer: (() => void) | undefined
  let outcome: ControlOutcome
  let typed: unknown[]
  let emitted: { name: string; payload: any }[]
  let logs: string[]
  let hears: Set<() => void>
  let heard: number
  let size: number
  let service: DirectService
  let registered: { dispose(): void }

  const conductor: Conductor = {
    id: KIND,
    match: (t) => (t.slot?.kind === KIND ? 10 : undefined),
    capabilities: [],
    showsUnknown: true,
    detect: async (ctx) => { detects++; await ctx.screen(); return seen },
    answer: async (ctx, choice, still) => {
      onAnswer?.()
      if (still && !still(seen)) throw new ConductError('changed', 'a tela mudou')
      await ctx.write([{ data: choice }])
      return { value: undefined, proven: true }
    },
    controls: {
      list: [{ id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }],
      read: async () => ({}),
      apply: async () => outcome,
    },
  }

  const api = (): DirectApi => ({
    slots: {
      get: (id: string) => (id === SLOT ? slot : undefined),
      userFree: () => free,
      awake: async () => slot,
      write: async (_id: string, data: string) => { typed.push(data) },
      keys: async (_id: string, keys: unknown) => { typed.push(keys) },
      readScreen: () => ({ data: '', end: 0, cols: 100, rows: 30 }),
      onOutput: (_id: string, l: () => void) => { heard++; hears.add(l); return { dispose: () => { hears.delete(l) } } },
    },
    desks: { map: () => undefined },
    delivery: { claim: () => ({ release() {} }), quiet: () => true },
    agents: { get: () => undefined },
    profiles: { get: () => undefined },
    io: {},
    home: '',
    log: (m: string) => { logs.push(m) },
  }) as unknown as DirectApi

  const cards = (): DirectCard[] => emitted.filter((e) => e.name === DIRECT_EVENT.card).map((e) => e.payload.card)
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) { await service.idle(); await new Promise((r) => setImmediate(r)) } }
  /** The screen drew something: its output, and the reading after it. */
  const drew = async (next?: Detected): Promise<void> => { if (next) seen = next; for (const l of [...hears]) l(); clock.advance(SETTLE_MS); await settle() }

  beforeEach(() => {
    clock = fakeClock()
    slot = { slotId: SLOT, kind: KIND, status: 'running', turn: 'idle' } as unknown as SlotState
    free = true; seen = { state: 'idle' }; screen = rowsOf(['Uma tela', '❯ algo']); detects = 0; onAnswer = undefined; size = 0; heard = 0
    outcome = { value: undefined, proven: true }
    typed = []; emitted = []; logs = []; hears = new Set()
    registered = conductorRegistry.register(conductor)
    service = new DirectService(api(), {
      clock,
      emit: (name, payload) => { emitted.push({ name, payload }) },
      readers: { read: async () => screen, since: () => undefined, drop: () => {}, dispose: () => {}, get size() { return size } } as never,
      locate: async () => undefined,
    })
  })
  afterEach(() => { service.dispose(); registered.dispose() })

  test('one subscription however many read it, none before, none after the last one; output with nobody reads nothing', async () => {
    assert.equal(hears.size, 0)
    await service.openFor(SLOT, 1); await service.openFor(SLOT, 2); await service.openFor(SLOT, 2)
    assert.deepEqual([hears.size, heard], [1, 1])
    service.closeFor(SLOT, 1); service.closeFor(SLOT, 2)
    assert.equal(hears.size, 1)
    for (const l of hears) l()
    assert.equal(clock.timers, 1)
    service.closeFor(SLOT, 2)
    assert.deepEqual([hears.size, clock.timers], [0, 0])
    await service.openFor(SLOT, 3)
    service.slotRemoved(SLOT)
    assert.equal(hears.size, 0)
  })

  test('a question that comes with no line and no state change reaches the chat, once, with its name', async () => {
    await service.openFor(SLOT, 1); await settle()
    assert.deepEqual(cards(), [{ state: 'idle' }])
    await drew(question('Trocar?'))
    await drew(); await drew()
    assert.equal(cards().length, 2)
    const [, card] = cards()
    assert.equal(card!.state, 'dialog')
    assert.match(card!.id!, /^[0-9a-f]{8}-1$/)
    await drew({ state: 'idle' })
    assert.deepEqual(cards().at(-1), { state: 'idle' })
    assert.equal(clock.timers, 0)
  })

  test('with more chats than terminals kept, the flow is read at the slow pace', async () => {
    size = MAX_READERS
    await service.openFor(SLOT, 1); await settle()
    detects = 0
    for (let i = 0; i < 200; i++) { for (const l of hears) l(); clock.advance(20); await service.idle() }
    assert.ok(detects <= 2, `${detects} readings in 4 s`)
  })

  test('the answer names its question: no name, another one, or one that left type nothing', async () => {
    await service.openFor(SLOT, 1)
    await drew(question('Primeira?'))
    const first = cards().at(-1)!.id!
    assert.deepEqual(await service.answer(SLOT, '1'), { ok: false, reason: 'no-id' })
    seen = question('Segunda?')
    emitted.length = 0
    assert.deepEqual(await service.answer(SLOT, '1', first), { ok: false, reason: 'changed' })
    const second = cards().at(-1)!
    assert.equal((second as { card: { title: string } }).card.title, 'Segunda?', 'the one there is sent')
    assert.notEqual(second.id, first)
    seen = { state: 'idle' }
    assert.deepEqual(await service.answer(SLOT, '1', second.id), { ok: false, reason: 'no-request' })
    assert.deepEqual(typed, [])
    seen = question('Segunda?')
    assert.deepEqual(await service.answer(SLOT, '1', second.id), { ok: false, reason: 'changed' }, 'an equal one that came later is another')
    assert.deepEqual(typed, [])
    assert.deepEqual(await service.answer(SLOT, '1', cards().at(-1)!.id), { ok: true, card: 'Sim', proven: true })
    assert.deepEqual(typed, ['1'])
  })

  test('the screen that changes under the conductor: nothing typed, the new one sent', async () => {
    seen = question('Primeira?')
    const { id } = await service.card(SLOT)
    onAnswer = () => { seen = question('Segunda?') }
    assert.deepEqual(await service.answer(SLOT, '1', id), { ok: false, reason: 'changed' })
    assert.deepEqual(typed, [])
    assert.equal((cards().at(-1) as { card: { title: string } }).card.title, 'Segunda?')
  })

  test('a second answer while the first is on its way is refused; the question that stays is asked again', async () => {
    seen = question('Q?')
    const { id } = await service.card(SLOT)
    assert.equal((await service.answer(SLOT, '1', id)).ok, true)
    assert.deepEqual(await service.answer(SLOT, '1', id), { ok: false, reason: 'busy' })
    clock.advance(ANSWERED_MS)
    assert.deepEqual(await service.answer(SLOT, '1', id), { ok: false, reason: 'changed' })
    assert.deepEqual(typed, ['1'])
    assert.equal((await service.answer(SLOT, '2', cards().at(-1)!.id)).ok, true)
    free = false
    assert.deepEqual(await service.answer(SLOT, '1', id), { ok: false, reason: 'with-user' })
  })

  test('two answers at once: one is typed', async () => {
    seen = question('Q?')
    const { id } = await service.card(SLOT)
    const both = await Promise.all([service.answer(SLOT, '1', id), service.answer(SLOT, '2', id)])
    assert.deepEqual(both.map((r) => (r.ok ? 'ok' : r.reason)), ['ok', 'busy'])
    assert.equal(typed.length, 1)
  })

  test('keys: only on a view, only the one seen; a row that moved is another view; what is typed is not logged', async () => {
    const list = (mark: number): Detected => question('Escolha', { options: [], view: { rows: ['um', 'dois'].map((r, i) => `${i === mark ? '❯' : ' '} ${r}`), keys: [{ key: 'enter', does: 'confirmar' }] } })
    seen = question('Q?')
    assert.deepEqual(await service.keys(SLOT, (await service.card(SLOT)).id, 'down', undefined), { ok: false, reason: 'unsupported' })
    seen = list(0)
    const { id } = await service.card(SLOT)
    assert.deepEqual(await service.keys(SLOT, undefined, 'down', undefined), { ok: false, reason: 'no-id' })
    assert.deepEqual(await service.keys(SLOT, id, 'down', undefined), { ok: true })
    assert.deepEqual(await service.keys(SLOT, id, 'space', undefined), { ok: true })
    assert.deepEqual(await service.keys(SLOT, id, '2', undefined), { ok: true })
    assert.deepEqual(await service.keys(SLOT, id, undefined, 'senha-x'), { ok: true })
    assert.deepEqual(typed, [['down'], ' ', '2', 'senha-x'])
    assert.equal(logs.join('\n').includes('senha-x'), false)
    seen = list(1)
    assert.deepEqual(await service.keys(SLOT, id, 'enter', undefined), { ok: false, reason: 'changed' })
    assert.equal(typed.length, 4)
    await assert.rejects(service.keys(SLOT, id, 'ctrl+c', undefined), (e: { code?: string }) => e.code === 'bad-request')
    free = false
    assert.deepEqual(await service.keys(SLOT, id, 'enter', undefined), { ok: false, reason: 'with-user' })
  })

  test('the net: a screen nobody knows shows after a second with no output, answers keys by its name, and leaves', async () => {
    await service.openFor(SLOT, 1)
    await drew({ state: 'unknown', region: ['Uma tela', '❯ algo'] })
    assert.deepEqual(cards().at(-1), { state: 'unknown' }, 'not yet, and the region does not go')
    assert.equal(clock.timers, 1)
    clock.advance(UNKNOWN_MS); await settle()
    const card = cards().at(-1)!
    assert.deepEqual(card.view, { rows: ['Uma tela', '❯ algo'], keys: [] })
    assert.equal(clock.timers, 0, 'shown: no timer stays')
    assert.deepEqual(await service.keys(SLOT, card.id, 'enter', undefined), { ok: true })
    await drew({ state: 'idle' })
    assert.deepEqual(cards().at(-1), { state: 'idle' })
  })

  test('the net only for a conductor that says it has it', async () => {
    registered.dispose()
    const { showsUnknown: _, ...plain } = conductor
    registered = conductorRegistry.register(plain)
    await service.openFor(SLOT, 1)
    await drew({ state: 'unknown' })
    clock.advance(60_000); await settle()
    assert.deepEqual(cards().at(-1), { state: 'unknown' })
  })

  test('after what the person submitted, a screen nobody knows waits START_MS: send, answer, a control, keys on a known panel', async () => {
    registered.dispose()
    registered = conductorRegistry.register({
      ...conductor,
      send: async () => ({ value: undefined, proven: true }),
    })
    const unknown: Detected = { state: 'unknown', region: ['Uma tela', '❯ algo'] }
    const panel = question('Painel', { options: [], view: { rows: ['um'], keys: [] } })
    const acts: [string, () => Promise<unknown>][] = [
      ['send', () => service.send(SLOT, 'oi')],
      ['answer', async () => { await drew(question('Q?')); return service.answer(SLOT, '1', cards().at(-1)!.id) }],
      ['control', () => service.control(SLOT, 'model', 'b')],
      ['keys', async () => { await drew(panel); return service.keys(SLOT, cards().at(-1)!.id, 'enter', undefined) }],
    ]
    await service.openFor(SLOT, 1); await settle()
    for (const [name, act] of acts) {
      clock.advance(60_000); await settle()
      await drew({ state: 'idle' })
      assert.equal((await act() as { ok?: boolean }).ok ?? true, true, name)
      await drew(unknown)
      clock.advance(START_MS - SETTLE_MS - 1); await settle()
      assert.equal(cards().at(-1)!.view, undefined, `${name}: not before`)
      clock.advance(SETTLE_MS + 1); await settle()
      assert.ok(cards().at(-1)!.view, `${name}: shown after`)
    }
  })

  test('keys on a screen nobody knows do not start that wait', async () => {
    await service.openFor(SLOT, 1)
    await drew({ state: 'unknown' })
    clock.advance(UNKNOWN_MS); await settle()
    assert.deepEqual(await service.keys(SLOT, cards().at(-1)!.id, 'down', undefined), { ok: true })
    screen = rowsOf(['Outra tela', '❯ algo'])
    await drew()
    assert.deepEqual(cards().at(-1)!.view?.rows, ['Outra tela', '❯ algo'], 'at once')
  })

  test('a card whose data may still come is read again with the screen unchanged; the data keeps its name', async () => {
    const ask = { id: 'abc', questions: [] }
    await service.openFor(SLOT, 1)
    await drew(question('Q?', { pending: true }))
    const poor = cards().at(-1)!
    assert.equal('pending' in (poor as { card: DetectedCard }).card, false)
    assert.equal(clock.timers, 1)
    const sent = cards().length
    detects = 0
    clock.advance(PENDING_MS - 1); await settle()
    assert.equal(detects, 0)
    clock.advance(1); await settle()
    assert.deepEqual([detects, cards().length, clock.timers], [1, sent, 1], 'the same card is not sent again')
    seen = question('Q?', { ask })
    clock.advance(PENDING_MS); await settle()
    const full = cards().at(-1)! as { id?: string; card: DetectedCard }
    assert.deepEqual([cards().length, full.card.ask, full.id, clock.timers], [sent + 1, ask, poor.id, 0])
  })

  test('that timer ends with the window and with the Direto, and leaves the net\'s wait working', async () => {
    await service.openFor(SLOT, 1)
    await drew(question('Q?', { pending: true }))
    seen = question('Q?')
    clock.advance(PENDING_MS); await settle()
    assert.equal(clock.timers, 0, 'the conductor stopped waiting')
    await drew(question('R?', { pending: true }))
    assert.equal(clock.timers, 1)
    await drew({ state: 'unknown', region: ['Uma tela', '❯ algo'] })
    clock.advance(UNKNOWN_MS); await settle()
    assert.ok(cards().at(-1)!.view)
    assert.equal(clock.timers, 0)
    await drew(question('S?', { pending: true }))
    service.closeFor(SLOT, 1)
    assert.equal(clock.timers, 0)
    detects = 0
    await service.card(SLOT)
    assert.deepEqual([detects, clock.timers], [1, 0], 'no timer with the Direto closed')
  })

  test('reply: all the answers go to the conductor, even while she types; one act at a time; refusals by code', async () => {
    const got: unknown[] = []
    let fail: ConductError | undefined
    registered.dispose()
    registered = conductorRegistry.register({
      ...conductor,
      reply: async (_ctx, askId, answers) => {
        if (fail) throw fail
        got.push([askId, answers])
        return { value: undefined, proven: true }
      },
    })
    free = false
    const answers = [{ choices: [0] }, { choices: [], text: 'segredo-y' }]
    const both = await Promise.all([service.reply(SLOT, 'abc', answers), service.reply(SLOT, 'abc', answers)])
    assert.deepEqual(both, [{ ok: true }, { ok: false, reason: 'busy' }])
    assert.deepEqual(got, [['abc', answers]])
    for (const code of ['changed', 'bad-request', 'unsent']) {
      fail = new ConductError(code, 'recusado')
      assert.deepEqual(await service.reply(SLOT, 'abc', answers), { ok: false, reason: code })
    }
    for (const [ask, list] of [['', answers], ['a/b', answers], ['abc', []], ['abc', [{ choices: ['0'] }]], ['abc', [{ choices: [0], text: 3 }]], ['abc', 'x']]) {
      await assert.rejects(service.reply(SLOT, ask, list), (e: { code?: string }) => e.code === 'bad-request')
    }
    assert.equal(logs.join('\n').includes('segredo-y'), false)
    assert.deepEqual(typed, [])
  })

  test('a change that waits on a question: the chat hears how it ended', async () => {
    await service.openFor(SLOT, 1); await settle()
    let end: ControlOutcome | undefined
    outcome = { value: undefined, proven: false, state: 'asks', follow: async () => end }
    assert.deepEqual(await service.control(SLOT, 'model', 'b'), { state: 'asks' })
    await drew(question('Trocar?'))
    const changes = (): unknown[] => emitted.filter((e) => e.name === DIRECT_EVENT.control).map((e) => e.payload)
    assert.deepEqual(changes(), [], 'it waits')
    end = { value: undefined, proven: false, state: 'kept', reason: 'Continuou no A' }
    await drew({ state: 'idle' })
    assert.deepEqual(changes(), [{ slot: SLOT, id: 'model', value: 'b', state: 'kept', reason: 'Continuou no A' }])
    await drew()
    assert.equal(changes().length, 1, 'once')
    outcome = { value: undefined, proven: false }
    assert.deepEqual(await service.control(SLOT, 'model', 'b'), { state: 'unconfirmed' }, 'without proof nothing is applied')
    outcome = { value: undefined, proven: true }
    assert.deepEqual(await service.control(SLOT, 'model', 'b'), { state: 'applied' })
  })
})
