// The terminal's tab (app/renderer/terminal-tab.ts): what a slot, or the layout's hint before the daemon answers, shows on it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { AFAR_TYPING_MS } from '../../app/renderer/afar-rules.ts'
import { renamed, TabLife, tabPlan, type PaneTabPane, type PaneTabView, type TabPlan } from '../../app/renderer/pane-tab-rules.ts'
import { UNSAFE_TOOLTIP } from '../../app/renderer/slot-text.ts'
import { SUSPENDED_TIP } from '../../app/renderer/suspend.ts'
import { slotTabLetter, slotTabView, terminalTab, type SlotTabState } from '../../app/renderer/terminal-tab.ts'
import { agentHue } from '../../app/shared/agent-color.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

registerAgentUi({ name: 'tab-agent', label: 'Agente', icon: 'sparkle', keywords: [], argsPlaceholder: '' })

const pane: PaneTabPane = { id: 'a1b2c3d4', title: 'Minha sessão', params: {} }
const slot = (extra: Partial<SlotState> = {}): SlotState => ({ slotId: 'a1b2c3d4', kind: 'tab-agent', cwd: '/work/tether', status: 'running', ...extra })
const state = (extra: Partial<SlotTabState> = {}): SlotTabState => ({ slot: slot(), daemonReady: true, asleep: false, suspended: false, noSuspend: false, ...extra })
const view = (extra: Partial<SlotTabState> = {}, p = pane, now = 0): PaneTabView => slotTabView(p, state(extra), now)
const kinds = (v: PaneTabView): string[] => (v.marks ?? []).map(m => m.kind)

describe('slotTabView: without a slot', () => {
  const hinted = (hint: unknown): PaneTabPane => ({ ...pane, params: { slotId: pane.id, hint } })

  test('before the daemon answers, the layout\'s hint and a "starting" dot', () => {
    const v = view({ slot: undefined, daemonReady: false, asleep: true, noSuspend: true }, hinted({ kind: 'tab-agent', unsafe: true }))
    assert.deepEqual(v, { icon: 'sparkle', tooltip: 'Minha sessão\nConectando ao serviço…', status: { kind: 'starting' }, marks: [{ kind: 'unsafe' }] })
    assert.deepEqual(kinds(view({ slot: undefined, daemonReady: false }, hinted({ kind: 'tab-agent' }))), [])
  })

  test('a slot that waits here: its own icon and what it waits for, never "desconhecido"', () => {
    const v = view({ slot: undefined, waiting: 'Espera uma pasta' }, hinted({ kind: 'tab-agent' }))
    assert.deepEqual(v, { icon: 'sparkle', tooltip: 'Minha sessão\nEspera uma pasta', status: { kind: 'unconfirmed', tip: 'Espera uma pasta' } })
  })

  test('an agent nobody describes is a terminal window; no hint (or a broken one) is a question mark', () => {
    const icon = (hint: unknown): string | undefined => view({ slot: undefined, daemonReady: false }, hinted(hint)).icon
    assert.equal(icon({ kind: 'nobody' }), 'terminal-window')
    assert.equal(icon({ kind: 'shell' }), 'terminal-window')
    assert.equal(icon(undefined), 'question')
    assert.equal(icon({ kind: 7 }), 'question')
    assert.equal(view({ slot: undefined, daemonReady: false }, { ...pane, title: undefined }).tooltip, 'a1b2c3d4\nConectando ao serviço…')
  })

  test('once the daemon answered, the slot is unknown, whatever the hint says', () => {
    assert.deepEqual(view({ slot: undefined }, hinted({ kind: 'tab-agent', unsafe: true })), { icon: 'question', tooltip: 'Slot a1b2c3d4 (desconhecido)', status: { kind: 'error' } })
  })
})

describe('slotTabView: a slot', () => {
  test('the agent\'s icon, its state and its tooltip; the title is the pane\'s', () => {
    const v = view({ slot: slot({ name: 'Nome', title: 'Título', profileName: 'Dev' }) })
    assert.deepEqual([v.icon, v.title, v.status], ['sparkle', undefined, { kind: 'running' }])
    assert.equal(v.tooltip, 'Nome\nAgente · rodando\nPasta: /work/tether\nSlot: a1b2c3d4\nTítulo: Título\nPerfil: Dev')
    assert.equal(view({ slot: slot({ kind: 'shell' }) }).icon, 'terminal-window')
  })

  test('hibernated beats suspended, and both speak only of an ended slot', () => {
    const ended = slot({ status: 'exited' })
    assert.deepEqual(view({ slot: ended, asleep: true, suspended: true }).status, { kind: 'asleep', tip: 'Guia hibernada' })
    assert.deepEqual(view({ slot: ended, suspended: true }).status, { kind: 'suspended', tip: SUSPENDED_TIP })
    assert.deepEqual(view({ slot: ended }).status, { kind: 'exited' })
    assert.deepEqual(view({ asleep: true, suspended: true }).status, { kind: 'running' })
  })

  test('every other state is its dot', () => {
    for (const status of ['queued', 'starting', 'error'] as const) assert.deepEqual(view({ slot: slot({ status }) }).status, { kind: status })
  })

  test('the shield, and its line in the tooltip', () => {
    const v = view({ slot: slot({ unsafe: true }) })
    assert.deepEqual(kinds(v), ['unsafe'])
    assert.ok(v.tooltip?.includes(UNSAFE_TOOLTIP))
  })

  test('the ronda\'s tooltip does not promise the click of the status bar', () => {
    const ronda = { intervalMs: 1_200_000, nextAt: new Date(600_000).toISOString(), nudge: 'olhe os testes' } as NonNullable<SlotState['ronda']>
    const [m] = view({ slot: slot({ ronda }) }).marks ?? []
    assert.ok(m?.kind === 'ronda')
    assert.match(m.tip, /^Ronda ligada:.*20 min/)
    assert.match(m.tip, /em 10 min\.\nCutucão extra: olhe os testes$/)
    assert.doesNotMatch(m.tip, /Clique para desligar/)
  })

  test('"Não suspender" shows on an agent and never on a shell', () => {
    assert.deepEqual(kinds(view({ noSuspend: true })), ['no-suspend'])
    assert.deepEqual(kinds(view({ slot: slot({ kind: 'shell' }), noSuspend: true })), [])
  })

  test('seen from afar, then typed into: the plan wears the badge of the moment', () => {
    const badge = (afar: SlotState['afar'], now: number): string | undefined => {
      const v = view({ slot: slot({ afar }) })
      const m = tabPlan({ id: 'terminal', icon: 'terminal' }, pane, v, { attention: { lines: [] } }, now).marks[0]
      return m?.kind === 'afar' ? m.badge.kind : undefined
    }
    assert.equal(badge(undefined, 0), undefined)
    assert.equal(badge({}, 0), 'watched')
    assert.equal(badge({ typedAt: 1000 }, 1000), 'typing')
    assert.equal(badge({ typedAt: 1000 }, 1000 + AFAR_TYPING_MS), 'watched')
  })
})

test('slotTabLetter: a known slot, or the hint before the daemon answers; never an unknown slot', () => {
  const letter = { letter: 'M', hue: agentHue(pane.id) }
  const hinted = { ...pane, params: { hint: { kind: 'tab-agent' } } }
  assert.deepEqual(slotTabLetter(pane, slot(), true), letter)
  assert.deepEqual(slotTabLetter(hinted, undefined, false), letter)
  assert.equal(slotTabLetter(pane, undefined, false), undefined, 'no hint: any pane without a slot')
  assert.equal(slotTabLetter(hinted, undefined, true), undefined)
})

describe('terminalTab', () => {
  const harness = (s: SlotState | undefined) => {
    const ran: string[] = []
    const now = { slot: s }
    const spec = terminalTab({ stateOf: () => state({ slot: now.slot }), close: id => { ran.push(`close ${id}`) }, rename: (id, name) => { ran.push(`rename ${id} "${name}"`) } })
    return { ran, spec, now }
  }

  test('the × is the pane\'s own close, under its own label', () => {
    const h = harness(slot())
    assert.equal(h.spec.close?.label, 'Fechar painel')
    h.spec.close?.run('a1b2c3d4')
    assert.deepEqual(h.ran, ['close a1b2c3d4'])
  })

  test('the rename edits the custom name over the session\'s title (else the folder); empty takes the name away', () => {
    const from = harness(slot({ name: 'Nome', title: 'Título' })).spec.rename?.begin('a1b2c3d4')
    assert.deepEqual(from, { value: 'Nome', placeholder: 'Título', hint: 'Enter salva, Esc cancela; vazio volta ao título da sessão', aria: 'Nome do painel' })
    assert.equal(renamed(from!, '', true), '')
    const bare = harness(slot())
    assert.deepEqual([bare.spec.rename?.begin('x')?.value, bare.spec.rename?.begin('x')?.placeholder], ['', 'tether'])
    bare.spec.rename?.commit('a1b2c3d4', '')
    assert.deepEqual(bare.ran, ['rename a1b2c3d4 ""'])
    assert.equal(harness(undefined).spec.rename?.begin('x'), undefined, 'an unknown slot has no name to change')
  })

  test('the same slot read again draws nothing', () => {
    const h = harness(slot())
    const painted: TabPlan[] = []
    const life = new TabLife({ mount: () => () => {}, paint: p => { painted.push(p) } }, () => ({ attention: { lines: [] } }))
    life.init({ id: 'terminal', icon: 'terminal', tab: h.spec }, pane, () => ({ dispose() {} }))
    h.now.slot = slot()
    life.refresh()
    assert.equal(painted.length, 1)
    h.now.slot = slot({ status: 'exited' })
    life.refresh()
    assert.deepEqual(painted.map(p => p.status?.kind), ['running', 'exited'])
    life.dispose()
  })
})
