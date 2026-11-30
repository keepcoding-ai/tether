// What the peek card shows, and what a content in it can use. The real card, shells and copies, filled by main.ts's own code
// (support/peek-rig.ts). "today: …" names a known defect that stays as it is here, not a rule.
//
// Not proven here: a real page (a blur when something is taken out, the layout), dockview's tabs and the real terminal.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { DockviewPanel } from 'dockview-core'
import { at, EFFORT, effort, FakeDaemon, type FakeElement, page, settle } from './support/effort-dom.ts'
import { House, loadCard, Terminal, type Api, type Content, type Lib, type Options, type PaneType } from './support/peek-rig.ts'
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

/** What the card answers, as `kind id`. */
const shown = (house: House): string[] => house.card.views().map(v => `${v.kind} ${v.id}`)

/** A house with a tab of each kind, whose types also say what the card answers while they build and dispose. */
function watched(): { house: House; note: ProbeType; effort: ProbeType } {
  const note = new ProbeType('note')
  const effort = new ProbeType('effort', 'fresh')
  const house = houseOf([note, effort])
  for (const t of [note, effort]) t.say = line => { house.log.push(`${line} [${shown(house).join(', ')}]`) }
  house.tab('note', { id: 'note:t', title: 'Nota' })
  house.tab('effort', { id: 'effort:t', title: 'Obra', params: { effortId: 't' } })
  return { house, note, effort }
}

describe('what the card shows', () => {
  let errors: ReturnType<typeof mock.method>
  beforeEach(() => { errors = mock.method(console, 'error', () => {}) })
  afterEach(() => { errors.mock.restore() })

  test('nothing, when it is closed', () => {
    assert.deepEqual(shown(watched().house), [])
  })

  test('a lent tab: the tab itself, with its id and its very instance', () => {
    const { house, note } = watched()
    house.card.openPane('note:t')
    assert.deepEqual(house.card.views(), [{ kind: 'loan', id: 'note:t', typeId: 'note', title: 'Nota', content: note.made[0] }])
    assert.equal(house.card.views()[0]!.content, house.tabs.get('note:t')!.shell.content)
  })

  test('a copy: an instance, an id and params of its own, and its tab as the owner', () => {
    const { house, effort } = watched()
    house.card.openPane('effort:t')
    const [tab, copy] = effort.made
    const [view, ...more] = house.card.views()
    assert.deepEqual(more, [])
    assert.deepEqual([view!.kind, view!.owner, view!.typeId, view!.title, view!.params], ['copy', 'effort:t', 'effort', 'Obra', { effortId: 't' }])
    assert.match(view!.id, /^effort:t~peek-/)
    assert.equal(view!.content, copy)
    assert.notEqual(view!.content, tab)
    assert.equal(view!.id, copy!.api.id)
    // Its type is found by `typeId`; the tab's params are not touched.
    assert.equal(house.registry.get(view!.typeId)!.work, 'content')
    copy!.api.updateParameters({ closed: ['a'] })
    copy!.api.updateParameters({ effortId: undefined, closed: ['b'] })
    copy!.api.setTitle('Obra nova')
    const now = house.card.views()[0]!
    assert.deepEqual([now.title, now.params, now.id], ['Obra nova', { closed: ['b'] }, view!.id])
    assert.deepEqual([house.tabs.get('effort:t')!.params, house.tabs.get('effort:t')!.api.title], [{ effortId: 't' }, 'Obra'])
  })

  test('a copy does not need its type to know its id, and each one has its own', () => {
    const { house, effort } = watched()
    effort.has = id => id === 'effort:t'
    house.card.openPane('effort:t')
    const first = house.card.views()[0]!
    house.card.close()
    house.card.openPane('effort:t')
    const second = house.card.views()[0]!
    assert.deepEqual([first.typeId, second.typeId, second.owner], ['effort', 'effort', 'effort:t'])
    assert.notEqual(first.id, second.id)
    assert.notEqual(first.content, second.content)
  })

  test('a screen: its instance, its id, and its title and params as it changed them; what is read cannot change it', () => {
    const { house, note } = watched()
    house.main.peekNew('note', { id: 'note:s', title: 'A', params: { path: 'a.md' } })
    const screen = note.made[1]!
    assert.deepEqual(house.card.views(), [{ kind: 'screen', id: 'note:s', typeId: 'note', title: 'A', content: screen, params: { path: 'a.md' } }])
    screen.api.setTitle('B')
    screen.api.updateParameters({ path: 'b.md', line: 3 })
    screen.api.updateParameters({ line: undefined })
    const now = house.card.views()[0]!
    assert.deepEqual([now.title, now.params], ['B', { path: 'b.md' }])
    now.params!.path = 'c.md'
    assert.deepEqual(house.card.views()[0]!.params, { path: 'b.md' })
    // The header is not a tab: it keeps the title it was opened with.
    house.card.render()
    assert.equal(at({ element: house.card.root }, '.peek-title').textContent, 'A')
  })

  test('a system screen has an id of its own, also in the api it is given', () => {
    const note = new ProbeType('note')
    const house = probes(note)
    const id = house.main.peekNew('note')
    assert.deepEqual(shown(house), [`screen ${id}`])
    assert.equal(note.made[0]!.api.id, id)
  })

  test('a screen over a tab\'s terminal: both, the screen first; "←" leaves the terminal, closing gives it back', () => {
    const { house, note } = watched()
    const terminal = new Terminal('t1')
    house.card.open('t1', terminal)
    assert.deepEqual(house.card.views(), [{ kind: 'loan', id: 't1', typeId: 'terminal', title: 't1', content: terminal }])
    house.main.peekNew('note', { id: 'note:s' })
    assert.deepEqual(shown(house), ['screen note:s', 'loan t1'])
    assert.equal(house.card.views()[1]!.content, terminal)
    // Another screen takes the first one's place, over the same terminal.
    house.main.peekNew('note', { id: 'note:r' })
    assert.deepEqual([shown(house), note.made.length], [['screen note:r', 'loan t1'], 3])
    // While the screen goes, the terminal is in neither place: it is the tab's, found there.
    assert.deepEqual(during(house, () => { house.card.back() }), ['dispose note3 []'])
    assert.deepEqual([shown(house), terminal.isLent], [['loan t1'], true])
    house.card.close()
    assert.deepEqual([shown(house), terminal.isLent], [[], false])
  })

  test('a terminal of the card\'s own has no view, alone or under a screen', () => {
    const { house } = watched()
    house.card.open('t1')
    assert.deepEqual([shown(house), house.card.isOpen], [[], true])
    house.main.peekNew('note', { id: 'note:s' })
    assert.deepEqual([shown(house), house.card.underSlot], [['screen note:s'], 't1'])
    house.card.dismiss()
    assert.deepEqual([shown(house), house.card.isOpen], [[], true])
  })

  test('the terminal under a screen goes: only the screen is left', () => {
    const { house } = watched()
    const terminal = new Terminal('t1')
    house.card.open('t1', terminal)
    house.main.peekNew('note', { id: 'note:s' })
    terminal.dispose()
    assert.deepEqual([shown(house), house.card.isOpen], [['screen note:s'], true])
  })

  test('one thing after another: what comes builds before it is there, and what goes is not there while it is disposed', () => {
    const { house, effort } = watched()
    const card = house.card
    const copy = (): string => card.views().find(v => v.kind === 'copy')!.id
    assert.deepEqual(during(house, () => { house.main.peekNew('note', { id: 'note:s' }) }), ['init note2 []', 'card opens'])
    // A screen for another: the new one is built while the old one is still shown, and neither is there between the two.
    assert.deepEqual(during(house, () => { house.main.peekNew('note', { id: 'note:r' }) }), ['init note3 [screen note:s]', 'dispose note2 []'])
    assert.deepEqual(shown(house), ['screen note:r'])
    // A screen for a copy.
    assert.deepEqual(during(house, () => { card.openPane('effort:t') }), ['dispose note3 []', 'card closes', 'init effort2 []', 'card opens'])
    const first = copy()
    // A copy for a lent tab, and back.
    assert.deepEqual(during(house, () => { card.openPane('note:t') }), ['dispose effort2 []', 'lent note:t'])
    assert.deepEqual(shown(house), ['loan note:t'])
    assert.deepEqual(during(house, () => { card.openPane('effort:t') }), ['back note:t', 'init effort3 []'])
    assert.notEqual(copy(), first)
    // The same again is the same view.
    const same = copy()
    assert.deepEqual(during(house, () => { card.openPane('effort:t') }), [])
    assert.deepEqual([copy(), effort.made.length], [same, 3])
    // A copy for a terminal, and for a screen.
    assert.deepEqual(during(house, () => { card.open('t1') }), ['dispose effort3 []', 'card closes', 'card opens'])
    card.openPane('effort:t')
    assert.deepEqual(during(house, () => { house.main.peekNew('note', { id: 'note:s' }) }).slice(1), ['dispose effort4 []', 'card closes', 'card opens'])
    assert.deepEqual(shown(house), ['screen note:s'])
  })

  test('closing twice, or giving back twice, disposes once and leaves nothing', () => {
    const { house } = watched()
    house.card.openPane('effort:t')
    assert.deepEqual(during(house, () => { house.card.dismiss(); house.card.close(); house.card.back() }), ['dispose effort2 []', 'card closes'])
    house.main.peekNew('note', { id: 'note:s' })
    assert.deepEqual(during(house, () => { house.card.dismiss(); house.card.dismiss() }), ['dispose note2 []', 'card closes'])
    house.card.openPane('note:t')
    assert.deepEqual(during(house, () => { house.card.close(); house.card.close() }), ['back note:t', 'card closes'])
    assert.deepEqual(shown(house), [])
  })

  test('today: the tab of a copy goes away and takes the copy; neither is there while they are disposed', () => {
    const { house } = watched()
    house.card.openPane('effort:t')
    assert.deepEqual(during(house, () => { house.closeTab('effort:t') }), ['dispose effort2 []', 'back effort:t', 'card closes', 'dispose effort1 []'])
    assert.deepEqual([shown(house), house.card.isOpen], [[], false])
  })

  test('today: a docked card whose place leaves the screen closes at once, with the copy', () => {
    const { house } = watched()
    const over = page.createElement('div')
    let width = 900
    over.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: 600, width, height: 600 })
    page.body.append(over)
    house.card.openPane('effort:t', { over })
    assert.match(shown(house).join(), /^copy effort:t~peek-\w+$/)
    width = 0
    assert.deepEqual(during(house, () => { house.card.checkDock() }), ['dispose effort2 []', 'card closes'])
    assert.deepEqual(shown(house), [])
  })

  test('a lent tab goes away: it is not there while it is disposed', () => {
    const { house } = watched()
    house.card.openPane('note:t')
    assert.deepEqual(during(house, () => { house.closeTab('note:t') }), ['dispose note1 []', 'back note:t', 'card closes'])
    assert.deepEqual(shown(house), [])
  })

  for (const step of ['create', 'init'] as const) {
    test(`a copy that fails in ${step} has no view; the next one does`, () => {
      const { house, effort } = watched()
      house.card.openPane('note:t')
      effort.breaks = step
      assert.throws(() => { house.card.openPane('effort:t') }, { message: step })
      assert.deepEqual([shown(house), house.card.paneId], [[], 'effort:t'])
      effort.breaks = undefined
      house.card.close()
      house.card.openPane('effort:t')
      assert.equal(house.card.views()[0]!.content, effort.made.at(-1))
    })

    test(`a screen that fails in ${step} leaves what was there`, () => {
      const { house, note } = watched()
      house.main.peekNew('note', { id: 'note:s' })
      note.breaks = step
      assert.throws(() => { house.main.peekNew('note', { id: 'note:r' }) }, { message: step })
      assert.deepEqual([shown(house), house.card.views()[0]!.content], [['screen note:s'], note.made[1]])
      note.breaks = undefined
      house.main.peekNew('note', { id: 'note:r' })
      assert.deepEqual(shown(house), ['screen note:r'])
    })
  }

  test('one that fails while it is disposed is not there any more, on every way out', () => {
    const ways: Array<[string, (house: House) => void, (house: House) => void]> = [
      ['closing a screen', h => { h.main.peekNew('note', { id: 'note:s' }) }, h => { h.card.close() }],
      ['"←"', h => { h.card.open('t1'); h.main.peekNew('note', { id: 'note:s' }) }, h => { h.card.back() }],
      ['another screen', h => { h.main.peekNew('note', { id: 'note:s' }) }, h => { h.main.peekNew('note', { id: 'note:r' }) }],
      ['closing a copy', h => { h.card.openPane('effort:t') }, h => { h.card.close() }],
    ]
    for (const [name, open, leave] of ways) {
      const { house, note, effort } = watched()
      open(house)
      assert.equal(house.card.views().length, 1, name)
      note.breaks = effort.breaks = 'dispose'
      assert.throws(() => { leave(house) }, { message: 'dispose' }, name)
      assert.deepEqual(shown(house), [], name)
      note.breaks = effort.breaks = undefined
    }
    // The tab takes its copy, which fails: today the card stays open on nothing.
    const { house, effort } = watched()
    house.card.openPane('effort:t')
    effort.breaks = 'dispose'
    assert.throws(() => { house.closeTab('effort:t') }, { message: 'dispose' })
    assert.deepEqual([shown(house), house.card.isOpen], [[], true])
    effort.breaks = undefined
  })

  test('a pane that does not lend has no view', () => {
    const type = new ProbeType('note', 'none')
    const house = probes(type)
    house.tab('note', { id: 'note:t' })
    house.card.openPane('note:t')
    assert.deepEqual([shown(house), house.card.paneId], [[], 'note:t'])
  })

  test('a screen asked from a menu over a copy, or over a lent tab, lets it go first, as any other does', () => {
    const { house } = watched()
    const menu = page.createElement('button')
    page.body.append(menu)
    house.card.openPane('effort:t')
    assert.deepEqual(during(house, () => { house.main.peekNew('note', { id: 'note:s' }, menu) }).slice(1), ['dispose effort2 []', 'card closes', 'card opens'])
    assert.deepEqual(shown(house), ['screen note:s'])
    assert.deepEqual(during(house, () => { house.card.close() }), ['dispose note2 []', 'card closes'])
    house.card.openPane('note:t')
    assert.deepEqual(during(house, () => { house.main.peekNew('note', { id: 'note:r' }, menu) }).slice(1), ['back note:t', 'card closes', 'card opens'])
    assert.deepEqual([shown(house), house.tabs.get('note:t')!.shell.loanState], [['screen note:r'], 'home'])
  })

  test('reading builds, shows and changes nothing', () => {
    const { house, note, effort } = watched()
    house.card.openPane('effort:t')
    const before = [note.made.length, effort.made.length, house.card.paneId, house.tabs.get('effort:t')!.shell.loanState]
    assert.deepEqual(during(house, () => { for (let i = 0; i < 3; i++) house.card.views() }), [])
    assert.deepEqual([note.made.length, effort.made.length, house.card.paneId, house.tabs.get('effort:t')!.shell.loanState], before)
  })

  test('nothing keeps what was disposed', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    const { house, note, effort } = watched()
    /** Opened, read, closed and forgotten by the test: only the card and the house are left. */
    const past = (type: ProbeType, open: () => void): WeakRef<object> => {
      open()
      const ref = new WeakRef<object>(house.card.views()[0]!.content)
      house.card.close()
      type.made.pop()
      return ref
    }
    const refs = [past(effort, () => { house.card.openPane('effort:t') }), past(note, () => { house.main.peekNew('note', { id: 'note:s' }) })]
    await settle()
    gc()
    assert.deepEqual(refs.map(r => r.deref()), [undefined, undefined])
    assert.deepEqual(shown(house), [])
  })
})

/** An element on the page the card can sit over. */
function area(): FakeElement {
  const over = page.createElement('div')
  over.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 600, width: 900, height: 600 })
  page.body.append(over)
  return over
}

/** A house with two tabs of each kind, and a third type for the screens. */
function full(): House {
  const house = houseOf([new ProbeType('note'), new ProbeType('effort', 'fresh'), new ProbeType('page')])
  for (const n of [1, 2]) { house.tab('note', { id: `note:${n}` }); house.tab('effort', { id: `effort:${n}` }) }
  return house
}

type Kind = 'copy' | 'loan' | 'screen' | 'own terminal' | 'lent terminal'

/** Something in the card: where it is, how its going is told, and how it is told once it has gone (or has not). */
interface Shown { view: string | undefined; element: FakeElement; fate(): string; gone: string; kept: string }

function show(house: House, kind: Kind, n: number, over?: FakeElement, from?: FakeElement): Shown {
  const { card } = house
  const where = { ...(over ? { over } : {}), ...(from ? { from } : {}) }
  const disposed = (c: Content): number => house.disposals.get(c) ?? 0
  if (kind === 'screen') {
    house.main.peekNew('page', { id: `page:${n}`, ...(over ? { over } : {}) }, from)
    const { content } = card.views()[0]!
    return { view: `screen page:${n}`, element: content.element, fate: () => `dispose ${disposed(content)}`, gone: 'dispose 1', kept: 'dispose 0' }
  }
  if (kind === 'own terminal') {
    card.open(`own${n}`, undefined, from)
    const t = house.terminals.at(-1)!
    return { view: undefined, element: t.element, fate: () => `dispose ${t.disposals}, giveBack ${t.returns}`, gone: 'dispose 1, giveBack 0', kept: 'dispose 0, giveBack 0' }
  }
  if (kind === 'lent terminal') {
    const t = new Terminal(`lent${n}`)
    card.open(t.slotId, t, from)
    return {
      view: `loan lent${n}`, element: t.element, fate: () => `dispose ${t.disposals}, giveBack ${t.returns}, ${t.isLent ? 'lent' : 'home'}`,
      gone: 'dispose 0, giveBack 1, home', kept: 'dispose 0, giveBack 0, lent',
    }
  }
  const id = `${kind === 'copy' ? 'effort' : 'note'}:${n}`
  card.openPane(id, where)
  const { content } = card.views()[0]!
  const loan = house.loans.at(-1)!
  const { shell } = house.tabs.get(id)!
  const fate = (): string => `dispose ${disposed(content)}, giveBack ${loan.returns}, its tab ${shell.loanState}`
  return kind === 'copy'
    ? { view: `copy ${loan.id}`, element: content.element, fate, gone: 'dispose 1, giveBack 1, its tab home', kept: 'dispose 0, giveBack 0, its tab home' }
    : { view: `loan ${id}`, element: content.element, fate, gone: 'dispose 0, giveBack 1, its tab home', kept: 'dispose 0, giveBack 0, its tab lent' }
}

describe('something else in the card: what was there goes, once, or is still there', () => {
  const BEFORE: Array<{ kinds: Kind[]; docked: boolean }> = [
    ...(['copy', 'loan', 'screen'] as const).flatMap(k => [{ kinds: [k], docked: false }, { kinds: [k], docked: true }]),
    ...(['own terminal', 'lent terminal'] as const).flatMap(k => [{ kinds: [k], docked: false }, { kinds: [k, 'screen'] as Kind[], docked: false }]),
  ]
  /** 'same' is the place a docked one was in; there is none for a modal one. */
  const NEXT: Array<{ kind: Kind; place: 'modal' | 'same' | 'other' }> = [
    ...(['copy', 'loan', 'screen'] as const).flatMap(kind => (['modal', 'same', 'other'] as const).map(place => ({ kind, place }))),
    { kind: 'own terminal', place: 'modal' }, { kind: 'lent terminal', place: 'modal' },
  ]
  for (const { kinds, docked } of BEFORE) {
    for (const from of ['nothing', 'outside', 'inside'] as const) {
      test(`${[...kinds].reverse().join(' over ')} (${docked ? 'docked' : 'modal'}), asked from ${from}`, () => {
        const told: string[] = []
        const expected: string[] = []
        for (const { kind, place } of NEXT) {
          if (place === 'same' && !docked) continue
          const house = full()
          const first = area()
          const over = place === 'same' ? first : place === 'other' ? area() : undefined
          const was = kinds.map(k => show(house, k, 1, docked ? first : undefined))
          const button = page.createElement('button')
          if (from === 'outside') page.body.append(button)
          else was.at(-1)!.element.append(button)
          const now = show(house, kind, 2, over, from === 'nothing' ? undefined : button)

          // Only a terminal stays, under a modal screen.
          const stays = (i: number): boolean => i === 0 && kinds[0]!.endsWith('terminal') && kind === 'screen' && place === 'modal'
          const name = `${kind} (${place})`
          told.push(`${name}: ${[...was, now].map(s => s.fate()).join(' | ')} | views: ${shown(house).join(', ')}`)
          expected.push(`${name}: ${[...was.map((s, i) => (stays(i) ? s.kept : s.gone)), now.kept].join(' | ')} | views: ${[now.view, ...was.filter((_, i) => stays(i)).map(s => s.view)].filter(v => v !== undefined).join(', ')}`)
          // What lives with neither a tab nor a view.
          const strays = (): number => {
            const owned = new Set([...[...house.tabs.values()].map(t => t.shell), ...house.card.views()].map(o => o.content))
            return [...house.alive].filter(c => !owned.has(c)).length
          }
          told.push(`${name}: ${strays()} stray(s)`)
          expected.push(`${name}: 0 stray(s)`)

          house.card.close()
          told.push(`${name}, closed: ${[...was, now].map(s => s.fate()).join(' | ')} | views: ${shown(house).join(', ')} | ${strays()} stray(s)`)
          expected.push(`${name}, closed: ${[...was, now].map(s => s.gone).join(' | ')} | views:  | 0 stray(s)`)
        }
        assert.deepEqual(told, expected)
      })
    }
  }
})

describe('something else in the card: where the keyboard goes back', () => {
  /** Each place of peek.ts where the card closes to show something else: what is there, and what comes. */
  const SWAPS: Array<{ name: string; was: Kind; docked: boolean; now: Kind; over: boolean }> = [
    { name: 'a tab over a screen', was: 'screen', docked: false, now: 'copy', over: false },
    { name: 'a tab, docked now', was: 'copy', docked: false, now: 'loan', over: true },
    { name: 'a terminal over a copy', was: 'copy', docked: true, now: 'own terminal', over: false },
    { name: 'a terminal over a docked screen', was: 'screen', docked: true, now: 'lent terminal', over: false },
    { name: 'a screen over a lent tab', was: 'loan', docked: false, now: 'screen', over: false },
    { name: 'a screen over a docked copy, in its place', was: 'copy', docked: true, now: 'screen', over: true },
    { name: 'a screen, docked now', was: 'screen', docked: false, now: 'screen', over: true },
  ]
  for (const swap of SWAPS) {
    for (const from of ['nothing', 'outside', 'inside', 'the header', 'what is gone', 'inside, and nothing before'] as const) {
      test(`${swap.name}, asked from ${from}`, async () => {
        const house = full()
        // The lent tab's content goes back to the page: still not where the keyboard goes.
        for (const { shell } of house.tabs.values()) page.body.append(shell.element)
        const focused: string[] = []
        const button = (name: string): FakeElement => {
          const b = page.createElement('button')
          const focus = b.focus.bind(b)
          b.focus = () => { focused.push(name); focus() }
          page.body.append(b)
          return b
        }
        const over = area()
        const before = button('before')
        before.focus()
        const was = show(house, swap.was, 1, swap.docked ? over : undefined)
        await settle()
        const asked = button('asked')
        if (from.startsWith('inside')) was.element.append(asked)
        if (from === 'the header') at({ element: house.card.root }, 'header').append(asked)
        if (from !== 'nothing') asked.focus()
        if (from === 'what is gone') asked.remove()
        if (from.endsWith('nothing before')) before.remove()
        focused.length = 0

        show(house, swap.now, 2, swap.over ? over : undefined, from === 'nothing' ? undefined : asked)
        await settle()
        assert.deepEqual([focused, house.fallbacks], [[], 0], 'the swap itself gives it to neither')
        const back = from === 'outside' ? asked : before
        // Docked, the same element is the one out of the card whose Esc closes it.
        if (swap.over) assert.ok(house.card.escClosesAt(back))
        if (swap.over && from.startsWith('inside')) assert.ok(!house.card.escClosesAt(asked))
        house.card.close()
        assert.deepEqual([focused, house.fallbacks], from.endsWith('nothing before') ? [[], 1] : [[back === asked ? 'asked' : 'before'], 0])
      })
    }
  }
})

describe('a loan', () => {
  const request = (): object => ({ typeId: 'note', host: page.createElement('div'), notice: page.createElement('div'), lost() {} })

  test('says whose instance it has until it is given back, before the content goes home', () => {
    const { house, note } = watched()
    const { shell } = house.tabs.get('note:t')!
    const loan = shell.lend(request())!
    assert.deepEqual([loan.id, loan.typeId, loan.content, loan.own], ['note:t', 'note', note.made[0], undefined])
    assert.equal(shell.lend(request()), undefined)
    const seen: unknown[] = []
    Object.assign(note.made[0]!, { onHide: () => { seen.push(loan.content) } })
    loan.giveBack()
    loan.giveBack()
    assert.deepEqual([seen, loan.content, shell.loanState], [[undefined], undefined, 'home'])
    // A second loan of the same pane does not bring the first one back.
    const next = shell.lend(request())!
    assert.deepEqual([loan.content, next.content], [undefined, note.made[0]])
    next.giveBack()
  })

  test('one with the type\'s own part is the same: the instance is the pane\'s', () => {
    const { house, note } = watched()
    const { shell } = house.tabs.get('note:t')!
    const part = page.createElement('div')
    const loan = shell.lend({ ...request(), hooks: { lend: () => part, takeBack() {} } })!
    assert.deepEqual([loan.part, loan.content], [part, note.made[0]])
    loan.giveBack()
    assert.equal(loan.content, undefined)
  })

  test('a copy says its own instance, id, title and params, and no more once it goes', () => {
    const { effort } = watched()
    const host = page.createElement('div')
    const loan = lib.lendFresh({ source: { id: 'effort:t', title: 'Obra', params: { a: 1 } }, typeId: 'effort', create: () => effort.create(), host, lost() {}, whenGone: () => () => {} })
    const copy = effort.made.at(-1)!
    assert.deepEqual([loan.id, loan.content, loan.own!.title, loan.own!.getParameters()], [copy.api.id, copy, 'Obra', { a: 1 }])
    const seen: unknown[] = []
    effort.say = () => { seen.push(loan.content) }
    loan.giveBack()
    loan.giveBack()
    assert.deepEqual([seen, loan.content], [[undefined], undefined])
  })
})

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
