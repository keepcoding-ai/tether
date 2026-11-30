// What the peek card shows, and what a content in it can use. The real card, shells and copies, filled by main.ts's own code
// (support/peek-rig.ts). "today: …" names a known defect that stays as it is here, not a rule.
//
// Not proven here: a real page (a blur when something is taken out, the layout), dockview's tabs and the real terminal.
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DockviewPanel } from 'dockview-core'
import { at, EFFORT, effort, FakeDaemon, page, settle } from './support/effort-dom.ts'
import { House, loadCard, type Api, type Content, type Lib, type Options, type PaneType } from './support/peek-rig.ts'
import { BENCH, BenchHouse, loadWorkbench } from './support/workbench-dom.ts'

let lib: Lib
let houses: House[] = []
const houseOf = (types: PaneType[]): House => { const h = new House(lib, types); houses.push(h); return h }
before(async () => { lib = await loadCard() })
beforeEach(() => { page.body.replaceChildren() })
afterEach(() => { for (const h of houses.splice(0)) h.end() })

/** A made-up content: it says in the house's log what happens to it. */
class Probe implements Content {
  readonly element = page.createElement('div')
  api!: Api
  readonly name: string
  private readonly type: ProbeType
  constructor(type: ProbeType, name: string) { this.type = type; this.name = name }
  init(p: Parameters<Content['init']>[0]): void {
    this.api = p.api
    this.type.say(`init ${this.name}`)
    if (this.type.breaks === 'init') throw new Error('init')
  }
  dispose(): void {
    this.type.say(`dispose ${this.name}`)
    if (this.type.breaks === 'dispose') throw new Error('dispose')
  }
}

/** The type of those contents; `made` has every one of them, in order. */
class ProbeType implements PaneType {
  readonly hasSlot = false
  readonly icon = 'note'
  readonly work = 'content'
  readonly made: Probe[] = []
  readonly id: string
  readonly peek: string
  breaks: 'create' | 'init' | 'dispose' | undefined
  say = (_line: string): void => {}
  constructor(id: string, peek = 'lend') { this.id = id; this.peek = peek }
  get idPrefix(): string { return `${this.id}:` }
  get component(): string { return this.id }
  optionsOf(p: { id: string; title?: string; params?: Record<string, unknown> }): Options {
    return { id: p.id, component: this.id, title: p.title ?? this.id, params: p.params ?? {} }
  }
  create(): Probe {
    if (this.breaks === 'create') throw new Error('create')
    const probe = new Probe(this, `${this.id}${this.made.length + 1}`)
    this.made.push(probe)
    return probe
  }
  /** Only a tab's, as most types answer; a copy or a screen must not need it. */
  has(id: string): boolean { return this.made.some(p => p.api?.id === id) }
}

/** A house whose types write in its log. */
function probes(...types: ProbeType[]): House {
  const house = houseOf(types)
  for (const t of types) t.say = line => { house.log.push(line) }
  return house
}

/** What happened from `act` on. */
function during(house: House, act: () => void): string[] {
  const from = house.log.length
  act()
  return house.log.slice(from)
}

describe('"Abrir nesta mesa"', () => {
  test('today: the screen is gone before its tab is made, from the spec it was asked with', () => {
    const type = new ProbeType('note')
    const house = probes(type)
    const params = { path: 'a.md' }
    house.main.peekNew('note', { id: 'note:1', title: 'A', params })
    const open = at({ element: house.card.root }, '.peek-open')
    assert.deepEqual(during(house, () => { open.click() }), ['dispose note1', 'card closes', 'tab note:1', 'init note2', 'save'])
    const tab = house.tabs.get('note:1')!
    assert.deepEqual([tab.title, tab.params], ['A', params])
  })

  test('today: what the screen changed in its title and params does not go to the tab, nor to the spec', () => {
    const type = new ProbeType('note')
    const house = probes(type)
    const params = { path: 'a.md' }
    for (const desk of [undefined, 'there']) {
      house.main.peekNew('note', { id: 'note:1', title: 'A', params })
      const { api } = type.made.at(-1)!
      assert.deepEqual(during(house, () => { api.setTitle('B'); api.updateParameters({ path: 'b.md', line: 3 }) }), [], 'nothing is saved')
      house.card.close()
      house.main.openScreenTab('note', desk)
      const tab = house.tabs.get('note:1')!
      assert.deepEqual([tab.title, tab.params, params], ['A', { path: 'a.md' }, { path: 'a.md' }])
      house.closeTab('note:1')
    }
  })
})

const step = (id: string): object => ({ id, text: `Passo ${id}`, state: 'queued', by: 'a1', byName: 'ana', at: '' })
const GROUP = { ...step('s1'), items: [step('s2')] }

/** The efforts' type over a daemon whose effort has a group of steps. */
function effortType(made: Content[] = []): PaneType {
  const daemon = new FakeDaemon()
  daemon.now = { ...daemon.now, effort: effort(), checklist: { agent: [], user: [GROUP as never] } }
  const host = {
    client: daemon.client, agents: () => [], agentState: () => undefined, desks: () => [],
    onDidChangeWorld: () => ({ dispose() {} }), mountChannel: () => undefined,
  }
  const live = new Set<unknown>()
  return {
    ...lib.EFFORT_LAYOUT, hasSlot: false, icon: 'clipboard-text', peek: 'fresh', work: 'content',
    create: () => { const c = new lib.EffortPaneShell(host, live); made.push(c); return c },
    has: () => false,
  }
}

const EFFORT_PANE = `effort:${EFFORT}`

describe('the api a content in the card is given, with no tab', () => {
  let bench: BenchHouse | undefined
  // After the card: the Workbench in it is still the extension's.
  afterEach(() => { for (const h of houses.splice(0)) h.end(); bench?.end(); bench = undefined })

  test('an effort folds a group of its checklist', async () => {
    const made: Content[] = []
    const house = houseOf([effortType(made)])
    house.main.peekNew(lib.EFFORT_LAYOUT.id, { id: EFFORT_PANE, title: 'Obra', params: { effortId: EFFORT } })
    await settle()
    const row = (): string | null => at(made[0]!, '.ef-cl-row[data-item="s1"]').getAttribute('aria-expanded')
    assert.equal(row(), 'true')
    at(made[0]!, '.ef-cl-row[data-item="s1"]').click()
    assert.equal(row(), 'false')
  })

  test('the Workbench changes its view', async () => {
    await loadWorkbench()
    bench = new BenchHouse()
    bench.start()
    const made: Content[] = []
    const { type } = bench
    const house = houseOf([{ ...type, create: () => { const c = type.create() as unknown as Content; made.push(c); return c } } as unknown as PaneType])
    house.main.peekNew(type.id, { id: BENCH })
    await settle()
    at(made[0]!, '[data-view="list"]').click()
    await settle()
    assert.equal(at(made[0]!, '[data-view="list"]').getAttribute('aria-pressed'), 'true')
  })
})

describe('the params and the title a content outside a tab changes', () => {
  /** dockview's own rule for a tab's params. */
  const inTab = (params: Record<string, unknown>): { params: Record<string, unknown>; update(p: Record<string, unknown>): void } => {
    const panel = { _params: params, view: { update() {} } }
    const { update } = DockviewPanel.prototype as unknown as { update(this: unknown, e: object): void }
    return { get params() { return panel._params }, update: p => { update.call(panel, { params: p }) } }
  }

  test('they join as in a tab, after any number of changes: undefined takes the key out, null stays', () => {
    const first = { a: 1, deep: { x: 1, y: 2 }, gone: true }
    const api = lib.standInApi({ id: 'x', title: 'Um', params: structuredClone(first) })
    const tab = inTab(structuredClone(first))
    for (const change of [{ gone: undefined, b: null }, { deep: { x: 3 } }, { b: undefined, never: undefined }, {}, { gone: false }]) {
      api.updateParameters(change)
      tab.update(change)
      assert.deepEqual(api.getParameters(), tab.params)
      assert.deepEqual(Object.keys(api.getParameters()), Object.keys(tab.params))
    }
    assert.deepEqual(api.getParameters(), { a: 1, deep: { x: 3 }, gone: false })
    api.setTitle('Dois')
    api.setTitle('Três')
    assert.equal(api.title, 'Três')
  })
})
