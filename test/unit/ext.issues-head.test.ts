// The header of the issue's tab (issue-pane.ts) and its properties (prop-bar.ts, prop-memory.ts) over the fake DOM: what is built,
// what stays the same element, what a press does and what is remembered. Widths, colors and the animation are proven in the app.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FNode, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { PropBar, type PropBarHost } from '../../extensions/issues/renderer/prop-bar.ts'
import { IssuePane } from '../../extensions/issues/renderer/issue-pane.ts'
import { createPropMemory, MOST_OPEN, PROPS_KEY, propKey } from '../../extensions/issues/renderer/prop-memory.ts'
import { propsOf } from '../../extensions/issues/renderer/view-rules.ts'
import { ISSUE_ID, Scene, stampOf } from './issues-screen-fixture.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const one = (root: FNode, selector: string): FNode => { const e = root.querySelector(selector); assert.ok(e, selector); return e }
const line = (r: ActsRig): FNode => one(r.el, '.is-line')
const scene = (): Scene => new Scene('M\n  > a\n  b')

describe('the line "com você"', () => {
  test('a button with the words and, for a narrow tab, the count; who does what with the rest in a dim "+N"', async () => {
    const s = new Scene('M\n  > a\n  > b')
    s.ask('Qual?')
    s.ask('Quando?')
    s.deliverables({ text: 'Entrega' })
    s.deliver(s.items.deliverables[0]!.id)
    const r = await setupActs(s)
    const b = one(line(r), '[data-mine]')
    assert.equal(one(b, '.is-wide').textContent, 'com você: 2 perguntas, 1 entrega')
    assert.equal(one(b, '.is-short').textContent, 'com você: 3')
    assert.match(b.title, /^Com você: 2 perguntas, 1 entrega\. Clique: ir até lá$/)
    assert.equal(one(line(r), '.is-tx').textContent, 'faz: a')
    // The "+N" is beside the cut text, so the ellipsis never takes it.
    assert.equal(one(one(line(r), '.is-doing'), '.is-mr').textContent, '+1')
    assert.equal(one(line(r), '.is-mr').parent, one(line(r), '.is-doing'))
  })

  test('the press goes to the first question, even in a folded section', async () => {
    const s = scene()
    s.ask('Qual?')
    const r = await setupActs(s)
    r.el.querySelectorAll('.is-sh').find((e) => e.dataset.sec === 'needs')!.fire('click')
    assert.equal(r.rows().some((e) => e.dataset.id === s.items.questions[0]!.id), false, 'folded')
    one(line(r), '[data-mine]').fire('click')
    assert.equal(r.row(s.items.questions[0]!.id).scrolled.length, 1)
  })

  test('an event that leaves the line as it was leaves its elements', async () => {
    const s = scene()
    s.ask('Qual?')
    const r = await setupActs(s)
    const b = one(line(r), '[data-mine]')
    r.daemon.emit(s.set({ tags: ['obra'] }))
    await tick()
    assert.ok(one(line(r), '[data-mine]') === b)
  })
})

describe('an agent changes while the issue is open', () => {
  test('the badges of that agent are redone, and only that agent\'s change does it', async () => {
    const s = new Scene('M\n  > a')
    const listeners: ((slot: string) => void)[] = []
    let state = 'open'
    let built = 0
    const r = await setupActs(s, {
      host: {
        chip: (_, name) => { built++; const e = new FNode('span'); e.append(name); return e as never },
        chipKey: (id, name) => `${id}|${name}|${state}`,
        agentChanged: (l) => { listeners.push(l); return { dispose: () => { listeners.splice(listeners.indexOf(l), 1) } } },
      },
    })
    assert.equal(listeners.length, 1)
    const owner = s.document().summary.owner!
    const before = built
    state = 'gone'
    listeners[0]!('someone-else')
    assert.equal(built, before)
    listeners[0]!(owner)
    assert.ok(built > before, 'the owner badge was drawn again')
    void r
  })
})

describe('the properties', () => {
  const summary = (s: Scene): Parameters<PropBar['set']>[0] => propsOf(s.document().summary, (id) => (id === 'c_1' ? { id, name: 'obra', closed: false } : undefined), () => 'Obra', '3 regras')
  const rig = (open = false): { bar: PropBar; calls: string[]; el: FNode; table: FNode } => {
    const calls: string[] = []
    const host: PropBarHost = {
      chip: (_, name) => { const e = new FNode('span'); e.append(name); return e as never },
      chipKey: (_, name) => name,
      goChannel: () => { calls.push('channel') }, channelMenu: () => { calls.push('menu') }, goSection: (s) => { calls.push(s) },
      goTag: (t) => { calls.push(`tag ${t}`) }, toggled: (o) => { calls.push(o ? 'open' : 'folded') }, now: () => NOW,
    }
    const bar = new PropBar(host, open)
    return { bar, calls, el: bar.bar as unknown as FNode, table: bar.table as unknown as FNode }
  }
  const full = (): Scene => { const s = new Scene('M\n  > a'); s.issue.channel = 'c_1'; s.issue.desk = 'd1'; s.set({ tags: ['obra', 'casa'] }); return s }
  const keys = (root: FNode, selector: string): (string | undefined)[] => root.querySelectorAll(selector).map((e) => e.dataset.pr)

  test('folded: the main values and no table at all; opened: the table and its count; folded again: gone', () => {
    const { bar, calls, el, table } = rig()
    bar.set(summary(full()), undefined)
    assert.deepEqual(keys(el, '.is-pv'), ['state', 'owner', 'to', 'channel'])
    assert.equal(table.nodes.length, 0)
    assert.deepEqual(bar.drawn, { rows: 0, values: 4 })
    one(el, '.is-pb-x').fire('click')
    assert.deepEqual(keys(table, '.is-prr'), ['state', 'owner', 'to', 'channel', 'openedBy', 'tags', 'opened', 'changed', 'workflow', 'desk'])
    assert.equal(one(el, '.is-pb-n').textContent, '10')
    assert.equal(one(el, '.is-pb-l').hidden, false)
    assert.equal(one(el, '.is-pb-x').attrs.get('aria-expanded'), 'true')
    assert.equal(el.querySelectorAll('.is-pv').length, 0)
    el.fire('click')
    assert.equal(table.nodes.length, 0)
    assert.equal(table.hidden, true)
    assert.deepEqual(calls, ['open', 'folded'])
  })

  test('narrow, the owner is never the one dropped: it stays, its name gives way, and the rest is counted', () => {
    const live = globalThis as { ResizeObserver?: unknown }
    const had = live.ResizeObserver
    let resize = (_width: number): void => {}
    live.ResizeObserver = class {
      constructor(cb: (e: unknown[]) => void) { resize = (width) => { cb([{ contentRect: { width } }]) } }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    try {
      const { bar, el } = rig()
      const s = full()
      s.issue.owner = 'r1'
      bar.set(summary(s), undefined)
      const cells = el.querySelectorAll('.is-pv')
      assert.deepEqual(cells.map((c) => c.dataset.pr), ['state', 'owner', 'to', 'channel'])
      cells.forEach((c, i) => { Object.assign(c, { offsetWidth: [90, 160, 60, 90][i] }) })
      resize(230)
      assert.deepEqual(cells.map((c) => c.hidden), [false, false, true, true])
      assert.equal(one(el, '.is-pb-more').textContent, '+2')
      assert.equal(one(el, '.is-pv-all').classList.contains('keeps'), true)
      resize(900)
      assert.deepEqual(cells.map((c) => c.hidden), [false, false, false, false])
      // 439 of values and gaps: with the chevron of a mouse they fit in 470, with a finger's (44) they do not.
      resize(470)
      assert.equal(cells[3]!.hidden, false)
      Object.assign(one(el, '.is-pb-x'), { offsetWidth: 44 })
      resize(470)
      assert.equal(cells[3]!.hidden, true)
      resize(900)
      assert.equal(one(el, '.is-pv-all').classList.contains('keeps'), false)
    } finally { live.ResizeObserver = had }
  })

  test('the CSS: the kept owner shrinks at every level, so its name always ends in an ellipsis', () => {
    const css = readFileSync(new URL('../../extensions/issues/renderer/issues.css', import.meta.url), 'utf8')
    // A floor on any level is cut by the values' box, without the "…", in a pane too narrow for it.
    assert.match(css, /^\.is-pv-all\.keeps > \.is-pv\[data-pr="owner"\] \{ flex: 0 1 auto; min-width: 0; \}/m)
    assert.match(css, /^\.is-pv-all\.keeps > \.is-pv\[data-pr="owner"\] :is\(\.aid-view, \.aid-name\) \{ flex: 0 1 auto; min-width: 0; \}/m)
  })

  test('each live value does its own act, and none of them folds the bar', () => {
    const { bar, calls, table, el } = rig(true)
    bar.set(summary(full()), undefined)
    const row = (k: string): FNode => table.querySelectorAll('.is-prr').find((e) => e.dataset.pr === k)!
    one(row('state'), '[data-pv-sec]').fire('click')
    one(row('workflow'), '[data-pv-sec]').fire('click')
    one(row('channel'), '[data-pv-chan]').fire('click')
    one(row('channel'), '[data-pv-menu]').fire('click')
    one(row('channel'), '[data-pv-chan]').fire('contextmenu', { stopPropagation: () => {} })
    row('tags').querySelectorAll('[data-pv-tag]')[1]!.fire('click')
    row('opened').fire('click')
    assert.deepEqual(calls, ['plan', 'workflow', 'channel', 'menu', 'menu', 'tag casa'])
    bar.setOpen(false)
    one(el, '[data-pv-sec]').fire('click')
    assert.equal(bar.open, false, 'a press on a value of the folded bar is the value\'s')
    assert.equal(calls.at(-1), 'plan')
  })

  test('no channel: "associar ou criar canal" opens the menu, folded or open', () => {
    const { bar, calls, el, table } = rig()
    bar.set(summary(new Scene('a')), undefined)
    const b = one(el, '[data-pv-menu]')
    assert.equal(b.textContent, 'associar ou criar canal')
    b.fire('click')
    bar.setOpen(true)
    one(table, '[data-pv-menu]').fire('click')
    assert.deepEqual(calls, ['menu', 'menu'])
  })

  test('only the value that changed is drawn again', () => {
    const { bar, table } = rig(true)
    const s = full()
    bar.set(summary(s), undefined)
    const state = one(table, '.is-prr')
    const before = bar.drawn.rows
    s.set({ tags: ['obra'] })
    bar.set(summary(s), undefined)
    assert.ok(one(table, '.is-prr') === state)
    assert.ok(bar.drawn.rows - before <= 2, `tags and the date of the last change, not ${bar.drawn.rows - before}`)
    const again = bar.drawn.rows
    bar.set(summary(s), undefined)
    assert.equal(bar.drawn.rows, again, 'nothing changed, nothing drawn')
  })
})

describe('what is remembered of the bar', () => {
  const storage = (): { map: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => {
    const map = new Map<string, string>()
    return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v) } }
  }

  test('only the open ones are kept, per issue and per view, through a new window', () => {
    const s = storage()
    const m = createPropMemory(() => s)
    assert.equal(m.isOpen('i_a'), false)
    m.set('i_a', true)
    m.set(propKey('i_b', true), true)
    const again = createPropMemory(() => s)
    assert.deepEqual([again.isOpen('i_a'), again.isOpen(propKey('i_a', true)), again.isOpen('i_b'), again.isOpen('i_b@')], [true, false, false, true])
    again.set('i_a', false)
    assert.equal(s.map.get(PROPS_KEY), '["i_b@"]')
  })

  test('bounded, and a broken or refusing storage never throws', () => {
    const s = storage()
    const m = createPropMemory(() => s)
    for (let i = 0; i < MOST_OPEN + 5; i++) m.set(`i_${i}`, true)
    assert.equal((JSON.parse(s.map.get(PROPS_KEY)!) as string[]).length, MOST_OPEN)
    assert.deepEqual([m.isOpen('i_0'), m.isOpen(`i_${MOST_OPEN + 4}`)], [false, true])
    s.map.set(PROPS_KEY, '{nope')
    assert.equal(createPropMemory(() => s).isOpen('i_1'), false)
    const bad = createPropMemory(() => ({ getItem: () => { throw new Error('no') }, setItem: () => { throw new Error('full') } }))
    bad.set('i_a', true)
    assert.equal(bad.isOpen('i_a'), true, 'in memory, then')
  })
})

describe('the header in the tab', () => {
  test('an issue already read when the tab opens shows no empty notice box over the header', () => {
    const el = new IssuePane({} as never, ISSUE_ID).element as unknown as FNode
    assert.equal(one(el, '.is-notice').hidden, true)
  })

  test('a new tab has the bar folded and draws no row; a press opens it', async () => {
    const r = await setupActs(scene())
    const props = (): { open: boolean; rows: number } => r.pane.snapshot().props
    assert.equal(props().open, false)
    assert.equal(props().rows, 0)
    one(r.el, '.is-pb-x').fire('click')
    assert.equal(props().open, true)
    assert.ok(props().rows > 0)
  })

  test('the state goes to the plan, opened; with no channel its menu offers to create one or to tie an open one', async () => {
    const r = await setupActs(new Scene('M\n  > a\n  b\n  c\n  d\n  e\n  f'))
    const plan = (): FNode => r.el.querySelectorAll('.is-sh').find((e) => e.dataset.sec === 'plan')!
    plan().fire('click')
    assert.equal(plan().attrs.get('aria-expanded'), 'false')
    one(r.el, '[data-pv-sec]').fire('click')
    assert.equal(plan().attrs.get('aria-expanded'), 'true')
    one(r.el, '[data-pv-menu]').fire('click')
    await tick(); await tick()
    assert.deepEqual(r.menuIds(), ['issues.channel-create', '-', 'issues.channel-tie:c_1'], 'the closed channel is not offered')
    r.menuRow('issues.channel-tie:c_1').run()
    await tick()
    assert.deepEqual(r.daemon.calls.pop(), { name: 'channel', args: { issue: ISSUE_ID, channel: 'c_1' } })
  })

  test('the strip under the header: paused, then closed, each with its way back', async () => {
    const s = scene()
    s.issue.pause = { kind: 'suspended', reason: 'espera', by: 'user', byName: 'Guga', at: stampOf(0).at }
    const r = await setupActs(s)
    const strip = one(r.el, '.is-strip')
    assert.ok(strip.parent === r.el, 'a band of its own, not a line of the header')
    assert.equal(one(strip, 'button').textContent, 'Retomar')
    delete s.issue.pause
    r.daemon.emit(s.close())
    await tick()
    assert.equal(one(strip, 'button').textContent, 'Reabrir')
    assert.equal(one(strip, '.is-strip-t').textContent, 'Encerrada. Tudo continua aqui.')
  })

  test('the description has its sign and its row in the menu, and both say what they will do', async () => {
    const s = scene()
    s.set({ description: true })
    const r = await setupActs(s)
    const sign = one(r.el, '.is-dsc')
    assert.equal(sign.title, 'Abrir a descrição')
    one(r.el, '.is-more').fire('click')
    r.menuRow('issues.description').run()
    assert.equal(sign.title, 'Recolher a descrição')
    assert.equal(sign.attrs.get('aria-expanded'), 'true')
  })
})
