// The agent's settings by the box (extensions/channels/renderer/agent-controls.ts) on the stand-in page: one pill sums them up
// (the declared tones colored, a toggle only while on, an unknown value as the name with a dash) and nothing without them; a
// click opens the card with every setting in the declared order (segmented or list by the rule), a choice sets the one picked
// and the card stays, a toggle flips, a refusal shows in the card and on the box's error line, Esc and a click outside close
// it, and the reads follow the lines (at most once per READ_EVERY, none out of sight). Also the wiring: the Direto's source
// asks the daemon's `direct.controls`/`direct.control`, and the pair host hands the source's controls to the view.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import type * as Strip from '../../extensions/channels/renderer/agent-controls.ts'
import type { PairControl, PairControlChange, PairControlResult, PairControls, PairSource } from '../../extensions/channels/renderer/pair.ts'
import { pairHost, type PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import { directSource } from '../../extensions/for-agents/renderer/direct-source.ts'
import { CLAUDE_CONTROLS } from '../../extensions/conductor-claude/controls.ts'
import { type FakeElement, loadView, page } from './support/channel-dom.ts'

let M: typeof Strip

/** Settings whose options declare all they can: the words under each, an icon, a level, a tone. */
const DESCRIBED: PairControl[] = [
  { id: 'model', label: 'Modelo', kind: 'choice', value: 'opus', options: [{ value: 'opus', label: 'Opus', tone: 'strong', description: 'Para o trabalho difícil' }, { value: 'haiku', label: 'Haiku', description: 'O mais rápido, para respostas curtas' }] },
  { id: 'effort', label: 'Esforço', kind: 'choice', value: 'high', options: ['low', 'medium', 'high', 'xhigh', 'max'].map((value, i) => ({ value, label: value, level: i + 1 })) },
  { id: 'mode', label: 'Modo', kind: 'choice', value: 'plan', options: [{ value: 'plan', label: 'Plano', icon: 'list-checks' }, { value: 'bypassPermissions', label: 'Sem permissões', tone: 'warn', icon: 'shield-warning' }] },
  { id: 'fast', label: 'Rápido', kind: 'toggle', mark: '⚡', icon: 'lightning', value: false },
]
before(async () => { M = await loadView<typeof Strip>('extensions/channels/renderer/agent-controls.ts') })

const MODES = [
  { value: 'default', label: 'Perguntar' }, { value: 'acceptEdits', label: 'Aceitar edições' }, { value: 'plan', label: 'Planejar' },
  { value: 'auto', label: 'Automático' }, { value: 'bypassPermissions', label: 'Sem permissões' },
]
const CLAUDE: PairControl[] = [
  { id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'opus', label: 'Opus', tone: 'strong' }, { value: 'sonnet', label: 'Sonnet' }, { value: 'fable', label: 'Fable', tone: 'max' }], value: 'opus', display: 'Opus 5.5' },
  { id: 'effort', label: 'Esforço', kind: 'choice', options: [{ value: 'low', label: 'Baixo' }, { value: 'high', label: 'Alto', tone: 'strong' }, { value: 'xhigh', label: 'Muito alto', tone: 'strong' }, { value: 'max', label: 'Máximo', tone: 'max' }], value: 'max' },
  { id: 'mode', label: 'Modo', kind: 'choice', options: MODES, value: 'auto' },
  { id: 'fast', label: 'Rápido', kind: 'toggle', mark: '⚡', value: false },
]

function rig(o: { controls?: PairControl[]; answer?: PairControlResult; visible?: boolean; asking?: boolean } = {}) {
  let list = structuredClone(o.controls ?? CLAUDE)
  const sets: Array<[string, string | boolean]> = []
  let reads = 0
  const alerts: Array<string | undefined> = []
  const changes = new Set<(c: PairControlChange) => void>()
  const others = new Set<() => void>()
  const timers = new Map<number, { fn: () => void; at: number }>()
  const docListeners = new Set<(ev: Event) => void>()
  const keyListeners = new Set<(ev: Event) => void>()
  let now = 10_000
  let seq = 0
  const state = { asking: o.asking ?? false, visible: o.visible ?? true, answer: o.answer ?? { state: 'applied' } as PairControlResult }
  const controls: PairControls = {
    read: async () => { reads++; return structuredClone(list) },
    set: async (id, value) => { sets.push([id, value]); return state.answer },
    onChange: l => { changes.add(l); return { dispose: () => { changes.delete(l) } } },
    onDidChange: l => { others.add(l); return { dispose: () => { others.delete(l) } } },
  }
  const strip = M.createControlsStrip({
    controls,
    alert: t => { alerts.push(t) },
    visible: () => state.visible,
    asking: () => state.asking,
    clock: { now: () => now, set: (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq }, clear: h => { timers.delete(h as number) } },
    doc: { addEventListener: (t, fn) => { (t === 'keydown' ? keyListeners : docListeners).add(fn) }, removeEventListener: (t, fn) => { (t === 'keydown' ? keyListeners : docListeners).delete(fn) } },
  })
  const root = strip.element as unknown as FakeElement
  page.body.append(root)
  const settle = (): Promise<void> => new Promise(r => setImmediate(r))
  return {
    strip, sets, alerts, changes, others, change: (c: PairControlChange) => { for (const l of changes) l(c) }, state, timers, docListeners, keyListeners, root,
    get reads() { return reads },
    declare(next: PairControl[]) { list = structuredClone(next) },
    /** Moves the clock and runs the timers that came due. */
    async advance(ms: number) {
      now += ms
      for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn() }
      await settle()
    },
    settle,
    pill: () => root.querySelector('.ch-ctl-pill')!,
    card: () => root.querySelector('.ch-ctl-card')!,
    option: (id: string, value: string) => root.querySelectorAll(`.ch-ctl-card [data-control="${id}"]`).find(b => b.dataset.value === value)!,
    tabs: () => root.querySelectorAll('.ch-ctl-tab'),
    /** The controls whose panel is seen. */
    seen: () => root.querySelectorAll('.ch-ctl-panel').filter(p => !p.classList.contains('off')).map(p => p.dataset.panel),
    toggle: (id: string) => root.querySelector(`.ch-ctl-tog[data-control="${id}"]`)!,
  }
}

describe('channels: the agent\'s settings in one pill', () => {
  test('the pill: the first choice as named, the next in lower case, the toggle only while on by its mark; the tones declared', async () => {
    const r = rig()
    await r.strip.read()
    const s = r.strip.snapshot()
    assert.equal(s.hidden, false)
    assert.equal(s.pill, 'Opus 5.5 · máximo · automático')
    const words = r.pill().querySelectorAll('.ch-ctl-w')
    assert.deepEqual(words.map(w => [w.textContent, w.classList.contains('tone-strong') ? 'strong' : w.classList.contains('tone-max') ? 'max' : '']),
      [['Opus 5.5', 'strong'], ['máximo', 'max'], ['automático', '']])
    assert.ok(r.pill().querySelector('.ch-ctl-caret'), 'a small caret')
    r.declare(CLAUDE.map(c => (c.id === 'fast' ? { ...c, value: true } : c.id === 'effort' ? { ...c, value: 'low' } : c)))
    await r.strip.read()
    assert.equal(r.strip.snapshot().pill, 'Opus 5.5 · baixo · automático · ⚡')
    assert.equal(r.pill().querySelectorAll('.ch-ctl-w')[1]!.className, 'ch-ctl-w', 'a value without tone stays dim')
  })

  test('its owner says the settings are others: they are read again, even out of sight, and the pill comes with the first ones', async () => {
    const r = rig({ controls: [], visible: false })
    await r.strip.read()
    assert.equal(r.strip.snapshot().hidden, true)
    r.declare(CLAUDE)
    for (const l of r.others) l()
    await r.settle()
    assert.equal(r.strip.snapshot().pill, 'Opus 5.5 · máximo · automático')
    r.strip.dispose()
    assert.equal(r.others.size, 0)
  })

  test('a value not known reads as the name with a dash, without a tone', async () => {
    const r = rig({ controls: CLAUDE.map(c => (c.id === 'mode' || c.id === 'model' ? { ...c, value: undefined, display: undefined } : c)) as PairControl[] })
    await r.strip.read()
    assert.equal(r.strip.snapshot().pill, 'Modelo — · máximo · Modo —')
    assert.equal(r.pill().querySelectorAll('.ch-ctl-w')[0]!.className, 'ch-ctl-w')
  })

  test('an agent that declares nothing draws nothing', async () => {
    const r = rig({ controls: [] })
    await r.strip.read()
    assert.equal(r.strip.snapshot().hidden, true)
    r.pill().click()
    assert.equal(r.strip.snapshot().open, false, 'nothing to open')
  })

  test('the card: a tab per choice in the declared order with its value, one panel seen, the toggle under them', async () => {
    const r = rig()
    await r.strip.read()
    assert.equal(r.card().hidden, true, 'closed at first')
    assert.equal(r.card().childElementCount, 0, 'and not drawn')
    r.pill().click()
    assert.equal(r.strip.snapshot().open, true)
    assert.equal(r.card().hidden, false)
    assert.equal(r.pill().getAttribute('aria-expanded'), 'true')
    assert.equal(r.card().querySelector('.ch-ctl-tabs')!.getAttribute('role'), 'tablist')
    assert.deepEqual(r.tabs().map(t => [t.querySelector('.ch-ctl-tab-name')!.textContent, t.querySelector('.ch-ctl-tab-now')!.textContent]),
      [['Modelo', 'Opus'], ['Esforço', 'Máximo'], ['Modo', 'Automático']])
    assert.deepEqual(r.tabs().map(t => [t.getAttribute('role'), t.getAttribute('aria-selected'), t.getAttribute('tabindex')]),
      [['tab', 'true', '0'], ['tab', 'false', '-1'], ['tab', 'false', '-1']])
    assert.deepEqual(r.seen(), ['model'])
    assert.deepEqual(r.card().querySelectorAll('.ch-ctl-list').map(g => [g.dataset.control, g.getAttribute('role')]),
      [['model', 'radiogroup'], ['effort', 'radiogroup'], ['mode', 'radiogroup']])
    const max = r.option('effort', 'max')
    assert.ok(max.classList.contains('on') && max.classList.contains('tone-max'))
    assert.equal(max.getAttribute('aria-checked'), 'true')
    assert.equal(r.option('mode', 'auto').querySelector('.ch-ctl-k')!.textContent, '✓')
    assert.equal(r.option('mode', 'plan').querySelector('.ch-ctl-k')!.textContent, '')
    assert.equal(r.toggle('fast').textContent, '⚡ Rápido')
    assert.equal(r.toggle('fast').getAttribute('aria-checked'), 'false')
    assert.equal(page.activeElement, r.option('model', 'opus'), 'the focus goes into the card, on the current model')
  })

  test('tabs: a click or the arrows, Home and End open one; the card opens again on the last', async () => {
    const r = rig()
    await r.strip.read()
    r.pill().click()
    r.tabs()[1]!.click()
    assert.deepEqual(r.seen(), ['effort'])
    assert.equal(page.activeElement, r.tabs()[1])
    const press = (i: number, key: string): void => { r.tabs()[i]!.fire('keydown', { key, preventDefault() {}, stopPropagation() {} }) }
    press(1, 'ArrowRight')
    assert.deepEqual(r.seen(), ['mode'])
    press(2, 'ArrowRight')
    assert.deepEqual(r.seen(), ['model'], 'round the end')
    press(0, 'ArrowLeft')
    assert.deepEqual(r.seen(), ['mode'])
    press(2, 'Home')
    assert.deepEqual(r.seen(), ['model'])
    press(0, 'End')
    assert.equal(page.activeElement, r.tabs()[2])
    r.pill().click()
    r.pill().click()
    assert.deepEqual(r.seen(), ['mode'])
    assert.equal(page.activeElement, r.option('mode', 'auto'))
  })

  test('a single choice has no tab bar', async () => {
    const r = rig({ controls: [CLAUDE[2]!, CLAUDE[3]!] })
    await r.strip.read()
    r.pill().click()
    assert.equal(r.card().querySelector('.ch-ctl-tabs'), null)
    assert.equal(r.card().querySelector('.ch-ctl-panel')!.getAttribute('role'), null)
    assert.ok(r.toggle('fast'))
  })

  test('what an option declares is drawn: description, icon, dots out of the highest level; nothing declared, a plain list', async () => {
    const r = rig({ controls: structuredClone(DESCRIBED) })
    await r.strip.read()
    r.pill().click()
    assert.equal(r.option('model', 'haiku').querySelector('.ch-ctl-desc')!.textContent, 'O mais rápido, para respostas curtas')
    assert.equal(r.option('model', 'haiku').querySelector('.ch-ctl-lead'), null)
    const high = r.option('effort', 'high')
    assert.equal(high.querySelectorAll('.ch-ctl-dot').length, 5)
    assert.equal(high.querySelectorAll('.ch-ctl-dot').filter(d => d.classList.contains('on')).length, 3)
    assert.ok(r.option('mode', 'bypassPermissions').classList.contains('tone-warn'))
    assert.equal(r.option('mode', 'plan').querySelector('.ch-ctl-lead')!.childElementCount, 1, 'its icon')
    assert.equal(r.toggle('fast').textContent, 'Rápido', 'the icon takes the mark\'s place')
    r.declare([{ id: 'x', label: 'X', kind: 'choice', options: [{ value: 'a', label: 'A' }] }])
    await r.strip.read()
    const plain = r.option('x', 'a')
    assert.deepEqual([plain.querySelector('.ch-ctl-lead'), plain.querySelector('.ch-ctl-desc')], [null, null])
    assert.equal(plain.textContent, 'A')
  })

  test('a choice sets the one picked and the card stays open; the same one again sets nothing; reads now and a moment later', async () => {
    const r = rig()
    await r.strip.read()
    r.pill().click()
    r.tabs()[1]!.click()
    r.option('effort', 'max').click()
    await r.settle()
    assert.deepEqual(r.sets, [], 'the current one: nothing')
    const before = r.reads
    r.option('effort', 'low').click()
    assert.deepEqual(r.strip.snapshot().busy, ['effort'], 'busy while it applies')
    assert.equal(r.card().querySelector('.ch-ctl-list[data-control="effort"]')!.classList.contains('busy'), true)
    await r.settle()
    assert.deepEqual(r.sets, [['effort', 'low']])
    assert.equal(r.strip.snapshot().open, true, 'still open: several can be changed')
    assert.equal(r.reads, before + 1, 'read right after')
    await r.advance(M.READ_LATE)
    assert.equal(r.reads, before + 2, 'and again a moment later')
    assert.deepEqual(r.alerts, [undefined])
    assert.equal(page.activeElement, r.option('effort', 'low'), 'the focus is back on the clicked option')
    r.option('mode', 'plan').click()
    await r.settle()
    assert.deepEqual(r.sets.at(-1), ['mode', 'plan'], 'a list row sets too')
  })

  test('a toggle flips, and the card stays open', async () => {
    const r = rig()
    await r.strip.read()
    r.pill().click()
    r.toggle('fast').click()
    await r.settle()
    assert.deepEqual(r.sets, [['fast', true]])
    assert.equal(r.strip.snapshot().open, true)
  })

  test('a change that did not hold shows in the card and on the box\'s error line', async () => {
    const r = rig({ answer: { state: 'refused', reason: 'em plano não dá' } })
    await r.strip.read()
    r.pill().click()
    r.option('mode', 'plan').click()
    await r.settle()
    assert.deepEqual(r.alerts, [undefined], 'open: the refusal is not also on the box\'s line')
    assert.equal(r.card().querySelector('.ch-ctl-err')!.textContent, 'Modo: o agente recusou (em plano não dá).')
    assert.equal(r.strip.snapshot().refusal, 'Modo: o agente recusou (em plano não dá).')
    assert.deepEqual(r.strip.snapshot().busy, [])
  })

  test('a change that waits on a question sets nothing and says no error; its end is told when it comes', async () => {
    const r = rig({ answer: { state: 'asks' } })
    await r.strip.read()
    r.pill().click()
    r.option('model', 'sonnet').click()
    await r.settle()
    const s = r.strip.snapshot()
    assert.deepEqual([s.pill, s.refusal, s.open, s.busy], ['Opus 5.5 · máximo · automático', '', false, []], 'the question takes the room')
    assert.deepEqual(r.alerts, [undefined])
    r.change({ id: 'model', state: 'kept', reason: 'Continuou no Opus 5.5' })
    assert.equal(r.alerts.at(-1), 'Modelo: continuou no Opus 5.5.')
    const reads = r.reads
    r.declare(CLAUDE.map(c => (c.id === 'model' ? { ...c, value: 'sonnet', display: 'Sonnet 5.5' } : c)))
    r.change({ id: 'model', state: 'applied' })
    await r.settle()
    assert.equal(r.reads, reads + 1, 'the value is the agent\'s own')
    assert.equal(r.strip.snapshot().pill, 'Sonnet 5.5 · máximo · automático')
    r.change({ id: 'model', state: 'unconfirmed' })
    assert.equal(r.alerts.at(-1), 'Modelo: não deu para confirmar se mudou. Veja no terminal do agente.')
    r.strip.dispose()
    assert.equal(r.changes.size, 0)
  })

  test('a question arriving closes the open card, whatever the control answered; by hand it stays closed while the question waits', async () => {
    const r = rig({ answer: { state: 'applied' } })
    await r.strip.read()
    r.pill().click()
    assert.equal(r.strip.snapshot().open, true)
    r.strip.closeCard()
    assert.equal(r.strip.snapshot().open, false)
    r.strip.closeCard()
    r.state.asking = true
    r.pill().click()
    assert.equal(r.strip.snapshot().open, false, 'it would cover the question\'s buttons')
    r.state.asking = false
    r.pill().click()
    assert.equal(r.strip.snapshot().open, true)
  })

  test('without proof the pill keeps the value it had', async () => {
    const r = rig({ answer: { state: 'unconfirmed' } })
    await r.strip.read()
    r.pill().click()
    r.option('model', 'sonnet').click()
    await r.settle()
    assert.match(r.strip.snapshot().refusal, /não deu para confirmar/)
    assert.equal(r.strip.snapshot().pill, 'Opus 5.5 · máximo · automático')
  })

  test('a refusal that arrives with the card closed shows on the box\'s error line only', async () => {
    const r = rig({ answer: { state: 'refused', reason: 'em plano não dá' } })
    await r.strip.read()
    r.pill().click()
    r.option('mode', 'plan').click()
    r.pill().click()
    await r.settle()
    assert.equal(r.alerts.at(-1), 'Modo: o agente recusou (em plano não dá).')
    assert.equal(r.card().querySelector('.ch-ctl-err'), null)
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

  test('Esc closes the card and gives the focus back to the pill; the outside listener lives only while it is open', async () => {
    const r = rig()
    await r.strip.read()
    assert.equal(r.docListeners.size, 0)
    r.pill().click()
    assert.equal(r.docListeners.size, 1)
    let stopped = false
    assert.equal(r.keyListeners.size, 1)
    for (const fn of r.keyListeners) fn({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true } } as unknown as Event)
    assert.equal(r.strip.snapshot().open, false)
    assert.equal(r.card().hidden, true)
    assert.equal(stopped, true, 'the box does not also take the Esc')
    assert.equal(page.activeElement, r.pill())
    assert.equal(r.docListeners.size, 0)
    assert.equal(r.keyListeners.size, 0, 'no document listener while closed')
  })

  test('Esc closes the card after a choice, while the clicked button is disabled and has lost the focus', async () => {
    const r = rig()
    await r.strip.read()
    r.pill().click()
    r.option('mode', 'plan').focus()
    r.option('mode', 'plan').click()
    page.activeElement = null
    assert.equal(r.strip.snapshot().busy.length, 1)
    for (const fn of [...r.keyListeners]) fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} } as unknown as Event)
    assert.equal(r.strip.snapshot().open, false)
    assert.equal(page.activeElement, r.pill())
    await r.settle()
    assert.equal(r.keyListeners.size, 0)
  })

  test('a click outside closes the card; one inside does not; the pill again closes it', async () => {
    const r = rig()
    await r.strip.read()
    r.pill().click()
    for (const fn of r.docListeners) fn({ target: r.option('mode', 'plan') } as unknown as Event)
    assert.equal(r.strip.snapshot().open, true)
    for (const fn of [...r.docListeners]) fn({ target: page.body } as unknown as Event)
    assert.equal(r.strip.snapshot().open, false)
    r.pill().click()
    r.pill().click()
    assert.equal(r.strip.snapshot().open, false)
    assert.equal(r.docListeners.size, 0)
  })

  test('lines read again at most once per READ_EVERY; out of sight they only mark the pill stale', async () => {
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
    r.root.fire('pointerenter')
    await r.settle()
    assert.equal(r.reads, n + 2, 'the pointer over a stale pill reads')
  })

  test('a newer read wins, and the pill follows what the agent declares', async () => {
    const r = rig()
    await r.strip.read()
    r.declare([CLAUDE[0]!])
    await r.strip.read()
    assert.equal(r.strip.snapshot().pill, 'Opus 5.5')
  })

  test('dispose lets the timers and the outside listener go and reads nothing after', async () => {
    const r = rig()
    await r.strip.read()
    r.pill().click()
    r.toggle('fast').click()
    await r.settle()
    r.strip.linesArrived()
    r.strip.dispose()
    assert.equal(r.timers.size, 0)
    assert.equal(r.docListeners.size, 0)
    const n = r.reads
    await r.strip.read()
    assert.equal(r.reads, n)
  })

  test('Claude declares the tones and the mark: opus strong, fable max, bypass an alert, no tone in effort, fast by ⚡', () => {
    const tones = Object.fromEntries(CLAUDE_CONTROLS.filter(c => c.options).map(c => [c.id, Object.fromEntries(c.options!.filter(o => o.tone).map(o => [o.value, o.tone]))]))
    assert.deepEqual(tones, { model: { opus: 'strong', fable: 'max' }, effort: {}, mode: { bypassPermissions: 'warn' } })
    assert.equal(CLAUDE_CONTROLS.find(c => c.id === 'fast')!.mark, '⚡')
    for (const c of CLAUDE_CONTROLS) for (const o of c.options ?? []) assert.ok(o.description, `${c.id} ${o.value}`)
    assert.deepEqual(CLAUDE_CONTROLS.find(c => c.id === 'effort')!.options!.map(o => o.level), [1, 2, 3, 4, 5])
  })

  test('the alert tone stays out of the pill', () => {
    assert.deepEqual(M.pillParts([{ ...CLAUDE_CONTROLS[2]!, value: 'bypassPermissions' } as PairControl]), [{ id: 'mode', text: 'Sem permissões' }])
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
