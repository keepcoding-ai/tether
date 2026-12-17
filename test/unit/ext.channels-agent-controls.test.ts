// The agent's settings by the box (extensions/channels/renderer/agent-controls.ts) on the stand-in page: the strip draws a chip
// per setting the source declares and nothing without one, a choice opens the menu with its options and sets the one picked, a
// toggle flips, a refusal goes to the box's error line, and the reads follow the lines (at most once per READ_EVERY, none out of
// sight). Also the wiring: the Direto's source asks the daemon's `direct.controls`/`direct.control`, and the pair host hands the
// source's controls to the view.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import type { ContextMenuEntry, ContextMenuItem } from '../../app/renderer/ext-api.ts'
import type * as Strip from '../../extensions/channels/renderer/agent-controls.ts'
import type { PairControl, PairControlResult, PairControls, PairSource } from '../../extensions/channels/renderer/pair.ts'
import { pairHost, type PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import { directSource } from '../../extensions/for-agents/renderer/direct-source.ts'
import { type FakeElement, loadView } from './support/channel-dom.ts'

let M: typeof Strip
before(async () => { M = await loadView<typeof Strip>('extensions/channels/renderer/agent-controls.ts') })

const CLAUDE: PairControl[] = [
  { id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }], value: 'opus', display: 'Opus 5.5' },
  { id: 'effort', label: 'Esforço', kind: 'choice', options: [{ value: 'low', label: 'Baixo' }, { value: 'high', label: 'Alto' }], value: 'high' },
  { id: 'mode', label: 'Modo', kind: 'choice', options: [{ value: 'default', label: 'Padrão' }, { value: 'plan', label: 'Plano' }] },
  { id: 'fast', label: 'Rápido', kind: 'toggle', value: false },
]

function rig(o: { controls?: PairControl[]; answer?: PairControlResult; visible?: boolean } = {}) {
  let list = structuredClone(o.controls ?? CLAUDE)
  const sets: Array<[string, string | boolean]> = []
  let reads = 0
  const menus: ContextMenuEntry[][] = []
  const surfaces: unknown[] = []
  const alerts: Array<string | undefined> = []
  const timers = new Map<number, { fn: () => void; at: number }>()
  let now = 10_000
  let seq = 0
  const state = { visible: o.visible ?? true, answer: o.answer ?? { state: 'applied' } as PairControlResult }
  const controls: PairControls = {
    read: async () => { reads++; return structuredClone(list) },
    set: async (id, value) => { sets.push([id, value]); return state.answer },
  }
  const strip = M.createControlsStrip({
    controls,
    menu: (_x, _y, rows, _opener, surface) => { menus.push(rows); surfaces.push(surface) },
    alert: t => { alerts.push(t) },
    visible: () => state.visible,
    clock: { now: () => now, set: (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq }, clear: h => { timers.delete(h as number) } },
  })
  const settle = (): Promise<void> => new Promise(r => setImmediate(r))
  return {
    strip, sets, menus, surfaces, alerts, state, timers,
    get reads() { return reads },
    declare(next: PairControl[]) { list = structuredClone(next) },
    /** Moves the clock and runs the timers that came due. */
    async advance(ms: number) {
      now += ms
      for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn() }
      await settle()
    },
    settle,
    chip: (id: string) => (strip.element as unknown as FakeElement).querySelector(`[data-control="${id}"]`)!,
  }
}

describe('channels: the agent\'s settings by the box', () => {
  test('a chip per setting, reading its value: the display, the option\'s label, the name with a dash, a toggle\'s name dim when off', async () => {
    const r = rig()
    await r.strip.read()
    const s = r.strip.snapshot()
    assert.equal(s.hidden, false)
    assert.deepEqual(s.chips.map(c => [c.id, c.text, c.off]), [['model', 'Opus 5.5', false], ['effort', 'Alto', false], ['mode', 'Modo —', false], ['fast', 'Rápido', true]])
    assert.equal(r.chip('fast').classList.contains('off'), true)
    assert.equal(r.chip('fast').getAttribute('aria-pressed'), 'false')
    assert.match((r.chip('effort') as unknown as { title: string }).title, /Esforço: Alto/)
  })

  test('an agent that declares nothing draws nothing', async () => {
    const r = rig({ controls: [] })
    await r.strip.read()
    assert.equal(r.strip.snapshot().hidden, true)
    assert.equal((r.strip.element as unknown as FakeElement).childElementCount, 0)
  })

  test('a choice opens the menu with its options, the current one checked; picking one sets it, then reads again now and a moment later', async () => {
    const r = rig()
    await r.strip.read()
    r.chip('effort').click()
    const rows = r.menus.at(-1)! as ContextMenuItem[]
    assert.deepEqual(rows.map(x => [x.id, x.label, x.checked === true, x.dynamic === true]), [
      ['channels.agent-control:effort:low', 'Baixo', false, true], ['channels.agent-control:effort:high', 'Alto', true, true],
    ])
    const readsBefore = r.reads
    rows[0]!.run()
    assert.equal(r.strip.snapshot().chips.find(c => c.id === 'effort')!.busy, true, 'busy while it applies')
    await r.settle()
    assert.deepEqual(r.sets, [['effort', 'low']])
    assert.equal(r.reads, readsBefore + 1, 'read right after')
    await r.advance(M.READ_LATE)
    assert.equal(r.reads, readsBefore + 2, 'and again a moment later')
    assert.deepEqual(r.alerts, [undefined])
  })

  test('the menu is a plain list of the values, opened upward from the chip (no pins, no quick actions)', async () => {
    const r = rig()
    await r.strip.read()
    r.chip('model').click()
    assert.deepEqual(r.surfaces, [{ menu: 'agent-control', plain: true, above: true }])
    assert.equal(r.surfaces[0], M.CONTROL_MENU)
  })

  test('every change that did not hold reads as words, with or without a reason, a code in Portuguese', () => {
    const c = { label: 'Rápido' }
    assert.equal(M.refusalOf(c, { state: 'applied' }), undefined)
    assert.equal(M.refusalOf(c, { state: 'unavailable', reason: 'o modo rápido pede créditos de uso' }), 'Rápido: indisponível agora (o modo rápido pede créditos de uso).')
    assert.equal(M.refusalOf(c, { state: 'unavailable' }), 'Rápido: indisponível agora.')
    assert.equal(M.refusalOf(c, { state: 'unsent', reason: 'not-taken' }), 'Rápido: não chegou ao agente (o comando ficou na caixa).')
    assert.equal(M.refusalOf(c, { state: 'unsent' }), 'Rápido: não chegou ao agente.')
    assert.equal(M.refusalOf(c, { state: 'refused', reason: 'with-user' }), 'Rápido: o agente recusou (você está usando o terminal dele).')
    assert.equal(M.refusalOf(c, { state: 'refused' }), 'Rápido: o agente recusou.')
    assert.equal(M.refusalOf(c, { state: 'failed' }), 'Rápido: não foi possível mudar.')
  })

  test('picking the option that already holds sets nothing', async () => {
    const r = rig()
    await r.strip.read()
    r.chip('effort').click()
    ;(r.menus.at(-1)![1] as ContextMenuItem).run()
    await r.settle()
    assert.deepEqual(r.sets, [])
  })

  test('a toggle flips on click', async () => {
    const r = rig()
    await r.strip.read()
    r.chip('fast').click()
    await r.settle()
    assert.deepEqual(r.sets, [['fast', true]])
    assert.equal(r.menus.length, 0, 'no menu for a toggle')
  })

  test('a change that did not hold says why on the box\'s error line', async () => {
    const r = rig({ answer: { state: 'refused', reason: 'em plano não dá' } })
    await r.strip.read()
    r.chip('mode').click()
    ;(r.menus.at(-1)![1] as ContextMenuItem).run()
    await r.settle()
    assert.equal(r.alerts.at(-1), 'Modo: o agente recusou (em plano não dá).')
    assert.equal(r.strip.snapshot().chips.find(c => c.id === 'mode')!.busy, false)
    const u = rig({ answer: { state: 'unavailable' } })
    await u.strip.read()
    u.chip('fast').click()
    await u.settle()
    assert.equal(u.alerts.at(-1), 'Rápido: indisponível agora.')
  })

  test('lines read again at most once per READ_EVERY; out of sight they only mark the strip stale', async () => {
    const r = rig()
    await r.strip.read()
    const n = r.reads
    r.strip.linesArrived(); r.strip.linesArrived(); r.strip.linesArrived()
    await r.settle()
    assert.equal(r.reads, n, 'a read just went: the burst waits')
    assert.equal(r.timers.size, 1, 'one timer for the burst')
    await r.advance(M.READ_EVERY)
    assert.equal(r.reads, n + 1)
    r.state.visible = false
    await r.advance(M.READ_EVERY)
    r.strip.linesArrived()
    await r.settle()
    assert.equal(r.reads, n + 1, 'nothing read out of sight')
    assert.equal(r.strip.snapshot().stale, true)
    assert.equal(r.timers.size, 0, 'no timer out of sight')
    r.state.visible = true
    ;(r.strip.element as unknown as FakeElement).fire('pointerenter')
    await r.settle()
    assert.equal(r.reads, n + 2, 'the pointer over a stale strip reads')
  })

  test('a newer read wins, and the strip drawn from it follows what the agent declares', async () => {
    const r = rig()
    await r.strip.read()
    r.declare([CLAUDE[0]!])
    await r.strip.read()
    assert.deepEqual(r.strip.snapshot().chips.map(c => c.id), ['model'])
  })

  test('dispose lets the timers go and reads nothing after', async () => {
    const r = rig()
    await r.strip.read()
    r.chip('fast').click()
    await r.settle()
    r.strip.linesArrived()
    r.strip.dispose()
    assert.equal(r.timers.size, 0)
    const n = r.reads
    await r.strip.read()
    assert.equal(r.reads, n)
  })
})

describe('channels: the controls travel from the Direto to the view', () => {
  test('the Direto\'s source asks direct.controls and direct.control, only when it offers them', async () => {
    const asked: Array<[string, Record<string, unknown>]> = []
    const request = async <R>(name: string, args: Record<string, unknown>): Promise<R> => {
      asked.push([name, args])
      return (name === 'direct.controls' ? { controls: CLAUDE } : { state: 'applied' }) as R
    }
    assert.equal(directSource('s1', { request, name: () => 'ana' }).controls, undefined, 'the phone: none')
    const s = directSource('s1', { request, name: () => 'ana', controls: true })
    assert.deepEqual((await s.controls!.read()).map(c => c.id), ['model', 'effort', 'mode', 'fast'])
    assert.deepEqual(await s.controls!.set('model', 'sonnet'), { state: 'applied' })
    assert.deepEqual(asked, [['direct.controls', { slot: 's1' }], ['direct.control', { slot: 's1', id: 'model', value: 'sonnet' }]])
  })

  test('the pair host hands the source\'s controls to the view by the channel', () => {
    const place = { files: {}, follow() {}, linkMenu() {}, menu() {}, writeClipboard() {}, keyTable: () => ({}), ask: async () => ({}), run: async () => undefined, peek() {} } as unknown as PairPlace
    const controls: PairControls = { read: async () => [], set: async () => ({ state: 'applied' }) }
    const none = () => ({ dispose() {} })
    const base = { other: { id: 'a1', name: () => 'ana' }, open: async () => ({}), newest: async () => ({ lines: [], more: false }), before: async () => ({ lines: [], more: false }), say: async () => {}, onLines: none, onReset: none, close() {} }
    const h = pairHost(place)
    h.add({ ...base, id: 'direct:a1', controls } as PairSource)
    h.add({ ...base, id: 'direct:a2' } as PairSource)
    assert.equal(h.host.pair!.controls!('direct:a1'), controls)
    assert.equal(h.host.pair!.controls!('direct:a2'), undefined)
  })
})
