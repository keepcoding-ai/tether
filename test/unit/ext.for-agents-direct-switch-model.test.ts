// "Switch model?" from the chat, whole: the chat's source, the Direto's service and Claude's own conductor, over a terminal that
// shows the real captures (test/fixtures/claude-asks) as the keys reach it. Idle and in the middle of a turn: the change answers
// `asks` with no error and no key of the tether's on the question, the question comes to the chat in Portuguese, the person's answer
// is the only thing typed on it, and the end is told as it was seen: applied, kept or unconfirmed. No process, no LLM.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { claudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { conductorRegistry } from '../../extensions/for-agents/conductor-api.ts'
import { DIRECT_EVENT, DirectService, type DirectApi } from '../../extensions/for-agents/daemon/direct.ts'
import { directSource, type DirectSource } from '../../extensions/for-agents/renderer/direct-source.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const SLOT = 'm0d3l5w1'
interface Shot { cols: number; rows: number; screen: string[] }
const shot = (name: string): Shot => JSON.parse(readFileSync(new URL(`../fixtures/claude-asks/${name}.json`, import.meta.url), 'utf8')) as Shot
const A4 = shot('A4-depois-do-nao-tecla-2')

interface Scene { idle: string; typed: string; asks: string; yes: Shot; no: Shot; to: string; now: string; busy: boolean }
const IDLE: Scene = {
  idle: 'A0-depois-do-turno', typed: 'A1-caixa-digitada', asks: 'A2-model-sonnet-pergunta-120', no: A4, to: 'sonnet', now: 'Haiku 5.5', busy: false,
  yes: { ...A4, screen: A4.screen.map((r) => r.replace('Kept model as Haiku 5.5', 'Set model to Sonnet 5.5')) },
}
/** A second change right after one that was kept: the old "Kept model as Haiku 5.5" still shows in the conversation and the footer. */
/** The conversation of A4 with Claude's answer to the second change under it (a new command row and its `⎿` row, the box pushed down). */
const answered = (said: string): Shot => ({ ...A4, screen: [...A4.screen.slice(0, 14), '', '❯ /model sonnet', `  ⎿  ${said}`, ...A4.screen.slice(14, -3)] })
const AGAIN: Scene = { ...IDLE, idle: 'A4-depois-do-nao-tecla-2', yes: answered('Set model to Sonnet 5.5'), no: answered('Kept model as Haiku 5.5') }
const TURN: Scene = {
  idle: 'F6-turno-com-ferramenta', typed: 'F7a-digitado-no-meio', asks: 'F7-model-typed-no-meio', no: shot('F8-typed-depois-do-nao'), to: 'haiku', now: 'Sonnet 5.5', busy: true,
  yes: shot('F19-seletor-s-sim-no-meio'),
}

/** The terminal of one scene: the command typed, its Enter, and then the digit of the question; anything else is kept to be seen. */
function bench(s: Scene) {
  let screen = shot(s.idle)
  const onQuestion: unknown[] = []
  let step: 'idle' | 'typed' | 'asks' | 'done' = 'idle'
  const hears = new Set<() => void>()
  const show = (next: Shot): void => { screen = next; for (const l of [...hears]) l() }
  const took = (data: unknown): void => {
    if (step === 'idle' && String(data).includes('/model ')) { step = 'typed'; show(shot(s.typed)); return }
    if (step === 'typed' && data === '\r') { step = 'asks'; show(shot(s.asks)); return }
    if (step === 'asks') { onQuestion.push(data); if (data === '1' || data === '2') { step = 'done'; show(data === '1' ? s.yes : s.no) } }
  }
  const api = {
    slots: {
      get: () => ({ slotId: SLOT, kind: 'claude', status: 'running', turn: s.busy ? 'busy' : 'idle' }) as unknown as SlotState,
      userFree: () => true, awake: async () => undefined, readScreen: () => ({ data: '', end: 0, cols: 120, rows: 40 }),
      write: async (_id: string, data: string) => { took(data) },
      keys: async (_id: string, keys: readonly string[]) => { for (const k of keys) took(k) },
      onOutput: (_id: string, l: () => void) => { hears.add(l); return { dispose: () => { hears.delete(l) } } },
    },
    desks: { map: () => undefined },
    delivery: { claim: () => ({ release() {} }), quiet: () => true },
    agents: { get: () => undefined }, profiles: { get: () => undefined },
    io: { tryReadText: async (p: string) => (/context/.test(p) ? JSON.stringify({ model: { id: s.now, display_name: s.now } }) : undefined) },
    home: 'C:/home', log: () => {},
  } as unknown as DirectApi
  let source!: DirectSource
  const service = new DirectService(api, {
    emit: (name, p) => { const e = p as { card?: unknown }; if (name === DIRECT_EVENT.card) source.cardEvent(e.card); if (name === DIRECT_EVENT.control) source.controlEvent(p) },
    readers: { read: async () => ({ screen: screen.screen, history: [], cols: screen.cols, rows: screen.rows, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 } as never,
    locate: async () => undefined,
  })
  const calls: Record<string, (a: Record<string, unknown>) => unknown> = {
    'direct.open': () => service.openFor(SLOT, 1), 'direct.card': () => service.card(SLOT), 'direct.close': () => service.closeFor(SLOT, 1),
    'direct.answer': (a) => service.answer(SLOT, String(a.choice), a.id as string), 'direct.control': (a) => service.control(SLOT, String(a.id), a.value),
  }
  source = directSource(SLOT, { request: async (name, args) => await calls[name]!(args) as never, name: () => 'ana', controls: true, keys: true })
  const ends: unknown[] = []
  source.controls!.onChange!((c) => { ends.push(c) })
  return { source, service, onQuestion, ends, show, get step() { return step } }
}

async function until<T>(get: () => T | undefined, what: string): Promise<T> {
  for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) { const v = get(); if (v !== undefined) return v }
  throw new Error(`timeout: ${what}`)
}

describe('"Switch model?" from the chat', () => {
  let registered: { dispose(): void }
  before(() => { registered = conductorRegistry.register(claudeConductor) })
  after(() => registered.dispose())

  for (const [when, scene] of [['idle', IDLE], ['in the middle of a turn', TURN]] as const) {
    for (const [choice, end] of [['1', 'applied'], ['2', 'kept']] as const) {
      test(`${when}: asked, answered ${choice}, ${end}`, async () => {
        const b = bench(scene)
        await b.source.open()
        assert.deepEqual(await b.source.controls!.set('model', scene.to), { state: 'asks' })
        const q = await until(() => b.source.card!.now(), 'the question in the chat')
        const wanted = scene === IDLE ? 'Sonnet 5.5' : 'Haiku 5.5'
        assert.equal(q.title, `Trocar para o ${wanted}?`)
        assert.deepEqual(q.options, [{ id: '1', label: 'Trocar' }, { id: '2', label: `Continuar no ${scene.now}` }])
        assert.equal(q.view, undefined)
        assert.equal(await b.source.card!.answer(choice, '00000000-9'), 'A tela mudou. Veja a pergunta de novo.', 'another name types nothing')
        assert.deepEqual(b.onQuestion, [])
        assert.equal(await b.source.card!.answer(choice, b.source.card!.now()!.id), undefined)
        assert.deepEqual(b.onQuestion, [choice], 'one key, the person\'s, and never an esc')
        await until(() => b.ends[0], 'the end of the change')
        assert.deepEqual(b.ends, [{ id: 'model', state: end, ...(end === 'kept' && scene === IDLE ? { reason: 'Continuou no Haiku 5.5' } : {}), ...(end === 'kept' && scene === TURN ? { reason: 'Continuou no Sonnet 5.5' } : {}) }])
        assert.equal(b.source.card!.now(), undefined, 'the question left the chat')
        b.service.dispose()
      })
    }
  }

  for (const [choice, end] of [['1', 'applied'], ['2', 'kept']] as const) {
    test(`again after a kept: the old "Kept" is not the answer, the question comes; answered ${choice}, ${end}`, async () => {
      const b = bench(AGAIN)
      await b.source.open()
      assert.deepEqual(await b.source.controls!.set('model', 'sonnet'), { state: 'asks' })
      const q = await until(() => b.source.card!.now(), 'the question in the chat')
      assert.equal(q.title, 'Trocar para o Sonnet 5.5?')
      assert.equal(await b.source.card!.answer(choice, q.id), undefined)
      await until(() => b.ends[0], 'the end of the change')
      assert.deepEqual(b.ends, [{ id: 'model', state: end, ...(end === 'kept' ? { reason: 'Continuou no Haiku 5.5' } : {}) }])
      b.service.dispose()
    })
  }

  test('answered in the terminal with nothing said: unconfirmed, never applied', async () => {
    const b = bench(IDLE)
    await b.source.open()
    assert.deepEqual(await b.source.controls!.set('model', 'sonnet'), { state: 'asks' })
    await until(() => b.source.card!.now(), 'the question in the chat')
    b.show(shot('A0-depois-do-turno'))
    await until(() => b.ends[0], 'the end of the change')
    assert.deepEqual(b.ends, [{ id: 'model', state: 'unconfirmed' }])
    assert.deepEqual(b.onQuestion, [])
    b.service.dispose()
  })
})
