// The peek card when what it shows, or its host, fails. The real card, shells and copies, filled by main.ts's own code
// (support/peek-rig.ts). Each way out runs first with no failure; then each part that ran fails, alone and with each other
// one, and everything must end as it did without a failure: the same events once and in the same order, the same card, the
// same keyboard. The error's message, name, cause and stack hold a text that must reach neither a log nor the caller.
//
// Not made to fail: the page itself (an element taken out or moved), what the host only answers (`slot`, `paneFacts`, the
// hints), and the real terminal, desks and dockview.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeElement, page, settle } from './support/effort-dom.ts'
import { House, loadCard, Terminal, type Content, type Lib, type Loan, type PaneType } from './support/peek-rig.ts'

const SECRET = 'texto-da-pessoa'
function failure(): Error {
  const e = new Error(SECRET, { cause: SECRET })
  e.name = SECRET
  e.stack = SECRET
  return e
}

type Any = Record<string, (...args: never[]) => unknown>

let lib: Lib
let stages: Stage[] = []
let logged: string[] = []
before(async () => { lib = await loadCard() })
beforeEach(() => {
  logged = []
  for (const level of ['error', 'warn', 'log'] as const) {
    mock.method(console, level, (...args: unknown[]) => { logged.push(args.map(a => (a instanceof Error ? `${a.name} ${a.message} ${a.stack}` : String(a))).join(' ')) })
  }
})
afterEach(async () => {
  for (const s of stages.splice(0)) s.end()
  await settle()
  mock.restoreAll()
})

/** A card with everything around it telling what happens, and failing where the test says, after doing its part. */
class Stage {
  readonly house: House
  readonly faults = new Set<string>()
  readonly events: string[] = []
  /** Runs inside a part, before it fails (a test that changes the card meanwhile). */
  readonly inside = new Map<string, () => void>()
  /** What main.ts does to the window behind: as many times inert as not given back. */
  inert = 0
  readonly before = this.button('before')
  readonly asked = this.button('asked')
  readonly over = this.area()
  readonly other = this.area()
  width = 900
  readonly lent = new Map<string, Terminal>()
  private readonly counts = new Map<string, number>()

  constructor() {
    stages.push(this)
    this.house = new House(lib, [this.type('note', 'lend'), this.type('effort', 'fresh'), this.type('page', 'lend'), this.custom()])
    const host = (this.house.card as unknown as { host: Any }).host
    const wrap = (name: string, part: (...args: never[]) => string, also: (...args: never[]) => void = () => {}): void => {
      const run = host[name]!.bind(host)
      host[name] = (...args) => { const out = run(...args); also(...args); this.part(part(...args)); return out }
    }
    wrap('onOpenChange', (open: boolean, modal: boolean) => `${open ? 'opens' : 'closes'} ${modal ? 'modal' : 'docked'}`, (open: boolean, modal: boolean) => { if (modal) this.inert += open ? 1 : -1 })
    wrap('onLendChange', (id: string, lent: boolean) => `${lent ? 'lent' : 'back'} ${id}`)
    wrap('onPaneLendChange', (id: string, lent: boolean) => `${lent ? 'lent' : 'back'} ${id}`)
    wrap('releasePanel', (t: Terminal) => `release ${t.slotId}`)
    wrap('fallbackFocus', () => 'fallback')
    const lend = host.lendPane!.bind(host) as (id: string, host: FakeElement, lost: () => void) => Loan | string
    host.lendPane = ((id: string, el: FakeElement, lost: () => void) => {
      const loan = lend(id, el, lost)
      this.part(`lends ${id}`)
      if (typeof loan === 'string') return loan
      const { giveBack } = loan
      loan.giveBack = () => { giveBack(); this.part(`giveBack ${id}`) }
      return loan
    }) as never
    for (const n of [1, 2]) for (const t of ['note', 'effort', 'custom']) page.body.append(this.house.tab(t, { id: `${t}:${n}` }).shell.element)
    this.before.focus()
  }

  part(name: string): void {
    this.events.push(name)
    const inside = this.inside.get(name)
    this.inside.delete(name)
    inside?.()
    if (this.faults.has(name)) throw failure()
  }

  private button(name: string): FakeElement {
    const b = page.createElement('button')
    b.id = name
    page.body.append(b)
    return b
  }

  private area(): FakeElement {
    const e = page.createElement('div')
    e.getBoundingClientRect = () => ({ left: 0, top: 0, right: this.width, bottom: 600, width: this.width, height: 600 })
    page.body.append(e)
    return e
  }

  private type(id: string, peek: string): PaneType {
    const part = (name: string): void => { this.part(name) }
    return {
      id, idPrefix: `${id}:`, component: id, hasSlot: false, icon: 'note', peek, work: 'content',
      optionsOf: p => ({ id: p.id, component: id, title: id, params: {} }),
      create: () => {
        const n = (this.counts.get(id) ?? 0) + 1
        this.counts.set(id, n)
        const name = `${id}#${n}`
        part(`create ${name}`)
        const content = {
          element: page.createElement('div'),
          init() { part(`init ${name}`) },
          onShow() { part(`show ${name}`) },
          onHide() { part(`hide ${name}`) },
          layout() { part(`layout ${name}`) },
          dispose() { part(`dispose ${name}`) },
        }
        return content
      },
      has: pane => pane.startsWith(`${id}:`) && this.house.tabs.has(pane),
    }
  }

  /** A type that lends a part of its own. */
  private custom(): PaneType {
    const notices = new Map<string, { notice: FakeElement; part: FakeElement }>()
    return {
      ...this.type('custom', 'custom'),
      lend: (id, notice) => {
        const shell = this.house.tabs.get(id)!.shell
        const part = page.createElement('div')
        part.id = `part ${id}`
        shell.content.element.append(notice)
        notices.set(id, { notice, part })
        this.part(`type lends ${id}`)
        return part
      },
      takeBack: id => {
        const { notice, part } = notices.get(id)!
        this.part(`type takes ${id}`)
        notice.replaceWith(part)
      },
    }
  }

  show(kind: string, n: number, over?: FakeElement, from?: FakeElement): void {
    const { card, main } = this.house
    if (kind === 'screen') main.peekNew('page', { id: `page:${n}`, ...(over ? { over } : {}) }, from)
    else if (kind === 'own') card.open(`own${n}`, undefined, from)
    else if (kind === 'lent') {
      const t = new Terminal(`lent${n}`)
      const { lend, takeBack } = Terminal.prototype
      t.lend = (notice, lost) => { const el = lend.call(t, notice, lost); this.part(`lends ${t.slotId}`); return el }
      t.takeBack = () => { takeBack.call(t); this.part(`takeBack ${t.slotId}`) }
      this.lent.set(t.slotId, t)
      card.open(t.slotId, t, from)
    } else card.openPane(`${{ copy: 'effort', loan: 'note', custom: 'custom' }[kind]}:${n}`, { ...(over ? { over, focus: false } : {}), ...(from ? { from } : {}) } as object)
  }

  /** Every content alive that is neither a tab's nor in the card. */
  strays(): number {
    const owned = new Set([...[...this.house.tabs.values()].map(t => t.shell), ...this.house.card.views()].map(o => o.content))
    return [...this.house.alive].filter(c => !owned.has(c)).length
  }

  state(): string[] {
    const { card, tabs, disposals, loans, terminals } = this.house
    const focus = page.activeElement
    return [
      `views: ${card.views().map(v => `${v.kind} ${v.id.replace(/~peek-\w+/, '~')}`).join(', ')}`,
      `open ${card.isOpen}, on the page ${!card.root.hidden} ${card.root.dataset.open} ${card.root.dataset.mode}, inert ${this.inert}`,
      `pane ${card.paneId}, screen ${card.screenId}, under ${card.underSlot}, lent ${card.lentPane ?? card.lentSlot}`,
      `tabs lent: ${[...tabs.values()].filter(t => t.shell.loanState === 'lent').map(t => t.id).join()}`,
      `away: ${[...tabs.values()].filter(t => t.shell.loanState !== 'lent' && (!t.shell.element.contains(t.shell.content.element) || t.shell.element.querySelector('.peek-lent'))).map(t => t.id).join()}`,
      `terminals: ${[...terminals, ...this.lent.values()].map(t => `${t.slotId} ${t.disposals} ${t.returns} ${t.isLent}`).join(', ')}`,
      `loans: ${loans.map(l => l.returns).join()}, alive ${this.house.alive.size}, strays ${this.strays()}, twice ${[...this.house.alive].filter(c => (disposals.get(c) ?? 0) > 1).length}`,
      `keyboard: ${!focus ? 'none' : focus.id === 'before' || focus.id === 'asked' ? focus.id : card.root.contains(focus) ?'card' : 'elsewhere'}, on the page ${focus?.isConnected ?? true}`,
      `in the body: ${(card as unknown as { body: FakeElement }).body.children.map(e => e.className).join()}`,
    ]
  }

  end(): void {
    this.faults.clear()
    this.inside.clear()
    this.house.end()
  }
}

interface Way { name: string; was: string; docked?: boolean; act(s: Stage): void }

const WAS = ['screen', 'copy', 'loan', 'custom', 'own', 'lent', 'own+screen', 'lent+screen']
const CAN_DOCK = new Set(['screen', 'copy', 'loan', 'custom'])

const WAYS: Array<{ action: string; ways: Way[] }> = [
  { action: 'close', ways: WAS.flatMap(was => [false, true].filter(d => !d || CAN_DOCK.has(was)).map(docked => ({ name: was, was, docked, act: (s: Stage) => { s.house.card.close() } }))) },
  { action: 'back', ways: ['own+screen', 'lent+screen'].map(was => ({ name: was, was, act: s => { s.house.card.back() } })) },
  { action: 'dropSlot', ways: ['own', 'lent', 'own+screen', 'lent+screen'].map(was => ({ name: was, was, act: s => { s.house.card.dropSlot(`${was.split('+')[0]}1`) } })) },
  {
    action: 'the tab goes', ways: [
      ...[['copy', 'effort:1'], ['loan', 'note:1'], ['custom', 'custom:1']].map(([was, id]) => ({ name: was!, was: was!, act: (s: Stage) => { s.house.closeTab(id!) } })),
      ...['lent', 'lent+screen'].map(was => ({ name: was, was, act: (s: Stage) => { s.lent.get('lent1')!.dispose() } })),
    ],
  },
  { action: 'the place goes', ways: [...CAN_DOCK].map(was => ({ name: was, was, docked: true, act: s => { s.width = 0; s.house.card.checkDock() } })) },
  ...([['openPane', ['copy', 'loan', 'custom']], ['open', ['own', 'lent']], ['openScreen', ['screen']]] as const).map(([action, kinds]) => ({
    action,
    ways: WAS.flatMap(was => [false, true].filter(d => !d || CAN_DOCK.has(was)).flatMap(docked => kinds.flatMap(kind =>
      (CAN_DOCK.has(kind) ? ['modal', 'over', 'other'] : ['modal']).flatMap(place => [false, true].map(from => ({
        name: `${was}${docked ? ' docked' : ''} to ${kind} ${place}${from ? ' from' : ''}`, was, docked,
        act: (s: Stage) => { s.show(kind, 2, place === 'over' ? s.over : place === 'other' ? s.other : undefined, from ? s.asked : undefined) },
      })))))),
  })),
]

/** Building fails by its own rule (the error goes on to who asked): told apart below. */
const BUILDS = /^(create|init|lends|type lends|show|layout) /

interface Outcome { state: string[]; events: string[]; thrown: unknown; parts: string[] }

async function run(way: Way, faults: string[]): Promise<Outcome> {
  page.body.replaceChildren()
  page.activeElement = null
  const s = new Stage()
  for (const kind of way.was.split('+')) s.show(kind, 1, way.docked ? s.over : undefined)
  await settle()
  const views = { own: 0, 'lent+screen': 2 }[way.was] ?? 1
  assert.deepEqual([s.house.card.views().length, s.house.card.root.dataset.mode], [views, way.docked ? 'docked' : 'modal'], way.name)
  const n = s.events.length
  for (const f of faults) s.faults.add(f)
  let thrown: unknown
  try { way.act(s) } catch (e) { thrown = e }
  await settle()
  const events = s.events.slice(n)
  s.faults.clear()
  const state = s.state()
  // Another one opens, and closes.
  s.width = 900
  try {
    s.show('copy', 2)
    await settle()
    state.push(...s.state())
    s.house.card.close()
    s.show('screen', 3)
    s.house.card.close()
    s.house.card.close()
    state.push(...s.state())
  } catch { state.push('the next one fails') }
  s.end()
  return { state, events, thrown, parts: [...new Set(events)] }
}

/** The part that fails, with no names: what the table tells. */
const label = (parts: string[]): string => parts.map(p => p.replace(/ (note|effort|page|custom|own|lent)[#:]?\d+$/, ' $1').replace(/(own|lent)\d/, '$1')).join(' + ')

describe('what goes when a part of it fails', () => {
  for (const { action, ways } of WAYS) {
    /** Every failure of this action once, for the two tests. */
    const all = async (): Promise<Array<{ what: string; faults: string[]; was: Outcome; now: Outcome; logs: string[] }>> => {
      const out = []
      for (const way of ways) {
        const was = await run(way, [])
        assert.equal(was.thrown, undefined, way.name)
        const parts = was.parts.filter(p => !BUILDS.test(p) || (!p.endsWith('#2') && /^layout (note)#1/.test(p)))
        const pairs = parts.flatMap((a, i) => [[a], ...parts.slice(i + 1).map(b => [a, b])])
        for (const faults of pairs) {
          logged = []
          const now = await run(way, faults)
          out.push({ what: `${way.name}: ${label(faults)}`, faults, was, now, logs: [...logged] })
        }
      }
      assert.ok(out.length > 0)
      return out
    }

    test(`${action}: everything else still ends, once`, async () => {
      const wrong: string[] = []
      for (const { what, was, now } of await all()) {
        if (JSON.stringify([was.events, was.state]) !== JSON.stringify([now.events, now.state])) wrong.push(what)
      }
      assert.equal(wrong.length, 0, wrong.join('\n'))
    })

    test(`${action}: who asked gets no error, and the log says the part and nothing else`, async () => {
      const wrong: string[] = []
      for (const { what, faults, now, logs } of await all()) {
        // The tab's own content fails to dockview, as with nothing in the card.
        const tabs = action === 'the tab goes' && faults.some(f => f.startsWith('dispose') && f.endsWith('#1'))
        if (now.thrown !== undefined && !tabs) wrong.push(`${what}: thrown`)
        if (logs.some(l => l.includes(SECRET))) wrong.push(`${what}: text in the log`)
        else if (logs.some(l => !/^(peek|pane-shell|pane-fresh): [a-z ]+ failed$/.test(l))) wrong.push(`${what}: ${logs.join(' | ')}`)
        if (logs.length < faults.length - (tabs ? 1 : 0)) wrong.push(`${what}: not in the log`)
      }
      assert.equal(wrong.length, 0, wrong.join('\n'))
    })
  }
})

describe('what does not get to be shown', () => {
  const thrown = (act: () => void): unknown => { try { act() } catch (e) { return e } return undefined }

  for (const was of ['nothing', ...WAS]) {
    for (const fails of ['create effort#3', 'init effort#3', 'show effort#3', 'layout effort#3', 'lends effort:1', 'createPanel', 'lend']) {
      test(`${fails} fails with ${was} in the card: the error goes on, nothing is left, the card is closed`, async () => {
        const s = new Stage()
        if (was !== 'nothing') for (const k of was.split('+')) s.show(k, 2)
        await settle()
        if (was === 'copy' && fails.endsWith('#3')) s.faults.add(fails.replace('3', '4'))
        else s.faults.add(fails)
        let got: unknown
        if (fails === 'createPanel') {
          ;(s.house.card as unknown as { host: Any }).host.createPanel = () => { throw failure() }
          got = thrown(() => { s.show('own', 1) })
        } else if (fails === 'lend') {
          const t = new Terminal('lent1')
          const { lend } = Terminal.prototype
          t.lend = (n, l) => { lend.call(t, n, l); throw failure() }
          got = thrown(() => { s.house.card.open('lent1', t) })
          assert.equal(t.isLent, false)
        } else got = thrown(() => { s.show('copy', 1) })
        await settle()
        assert.equal((got as Error | undefined)?.message, SECRET)
        s.faults.clear()
        assert.deepEqual([s.house.card.isOpen, s.house.card.root.hidden, s.inert], [false, true, 0])
        assert.ok(page.activeElement?.isConnected && !s.house.card.root.contains(page.activeElement), 'the keyboard')
        // Only a copy the stand-in host made and then failed on is the host's to let go.
        if (fails !== 'lends effort:1') assert.equal(s.strays(), 0)
        assert.ok(!logged.join().includes(SECRET))
        s.show('screen', 5)
        assert.deepEqual([s.house.card.screenId, s.house.card.root.hidden, s.inert], ['page:5', false, 1])
        s.house.card.close()
        assert.deepEqual([s.house.card.root.hidden, s.inert], [true, 0])
      })
    }
  }

  test('a copy that fails while it shows is disposed once and off the page, and its own failure to go hides nothing', () => {
    const s = new Stage()
    for (const step of ['init', 'show', 'layout', 'whenGone']) {
      const host = page.createElement('div')
      let disposals = 0
      const fail = (at: string) => (): void => { if (at === step) throw failure() }
      const content = { element: page.createElement('div'), init: fail('init'), onShow: fail('show'), layout: fail('layout'), dispose() { disposals++; throw new Error('other') } }
      const got = thrown(() => {
        lib.lendFresh({ source: { id: 'x' }, typeId: 'x', create: () => content, host, lost() {}, whenGone: () => { fail('whenGone')(); return () => {} } })
      })
      assert.deepEqual([(got as Error).message, disposals, host.children.length], [SECRET, 1, 0], step)
    }
    assert.equal(s.strays(), 0)
  })

  for (const step of ['show', 'layout']) {
    test(`a tab whose content fails in ${step} while it is lent goes home`, () => {
      const s = new Stage()
      s.show('loan', 1)
      s.house.card.close()
      s.faults.add(`${step} note#1`)
      s.show('loan', 1)
      const { shell } = s.house.tabs.get('note:1')!
      assert.deepEqual([shell.loanState, shell.element.contains(shell.content.element)], ['home', true])
      s.faults.clear()
      s.house.card.close()
      s.show('loan', 1)
      assert.equal(s.house.card.lentPane, 'note:1')
    })
  }

  const screenOf = (s: Stage, id: string, counts: { disposals: number }): { paneId: string; content: object } => {
    const element = page.createElement('div')
    return {
      paneId: id, typeId: 'page', title: id, icon: 'note', element, content: { element }, own: { title: id, getParameters: () => ({}) },
      focus() {}, dispose() { counts.disposals++; s.part(`dispose ${id}`) },
    } as never
  }

  test('a screen whose id is already shown: another instance is disposed once, the same one is kept', () => {
    const s = new Stage()
    const [one, two] = [{ disposals: 0 }, { disposals: 0 }]
    const first = screenOf(s, 'page:1', one)
    s.house.card.openScreen(first)
    s.house.card.openScreen(first)
    s.house.card.openScreen({ ...first })
    assert.deepEqual([one.disposals, s.house.card.views().length], [0, 1])
    s.house.card.openScreen(screenOf(s, 'page:1', two))
    assert.deepEqual([one.disposals, two.disposals], [0, 1])
    assert.ok(s.house.card.views()[0]!.content === first.content)
    s.house.card.close()
    assert.deepEqual([one.disposals, two.disposals], [1, 1])
  })

  test('a screen whose place is not on screen is disposed once', () => {
    const s = new Stage()
    const counts = { disposals: 0 }
    s.width = 0
    ;(s.house.card as unknown as Any).openScreen!(...[screenOf(s, 'page:1', counts), undefined, s.over] as never[])
    assert.deepEqual([counts.disposals, s.house.card.isOpen, s.house.card.isOpen], [1, false, false])
  })

  for (const when of ['before it is shown', 'once it is shown']) {
    test(`a screen whose frame fails ${when} is disposed once, and the card works`, () => {
      const s = new Stage()
      const counts = { disposals: 0 }
      let asked = 0
      const abilities = (): object => { if (++asked > (when === 'once it is shown' ? 1 : 0)) throw failure(); return { expand: true, move: true } }
      const got = thrown(() => { (s.house.card as unknown as Any).openScreen!(...[screenOf(s, 'page:1', counts), undefined, s.over, { frame: { area: page.body, abilities } }] as never[]) })
      assert.equal((got as Error).message, SECRET)
      assert.deepEqual([counts.disposals, s.house.card.isOpen, (s.house.card as unknown as { isModal: boolean }).isModal], [1, false, true])
      s.show('copy', 1)
      assert.deepEqual([s.house.card.paneId, s.house.card.root.dataset.mode, s.inert], ['effort:1', 'modal', 1])
    })
  }
})

describe('the card changes while it is changing', () => {
  /** The last one asked is the one there, alone; what it found is gone; it closes, and all is home. */
  const settled = (s: Stage, what: string): void => {
    const { card, tabs, loans, terminals, alive, disposals } = s.house
    const at = (): unknown => card.paneId ?? card.screenId ?? (card as unknown as { slotId?: string }).slotId
    assert.deepEqual([at(), card.root.hidden, card.root.dataset.open], [what, false, 'true'])
    assert.equal((card as unknown as { body: FakeElement }).body.children.length, 1)
    assert.equal(s.inert, card.root.dataset.mode === 'modal' ? 1 : 0)
    assert.deepEqual([s.strays(), [...tabs.values()].filter(t => t.shell.loanState === 'lent').length], [0, card.lentPane && !card.views().some(v => v.kind === 'copy') ? 1 : 0])
    card.close()
    assert.deepEqual([card.isOpen, card.root.hidden, s.inert, s.strays(), alive.size], [false, true, 0, 0, tabs.size])
    assert.ok([...tabs.values()].every(t => t.shell.loanState === 'home'), 'every tab home')
    assert.ok(loans.every(l => l.returns === 1), 'each loan back once')
    assert.ok(terminals.every(t => t.disposals === 1), 'each terminal released once')
    assert.ok([...s.lent.values()].every(t => !t.isLent && t.returns === s.events.filter(e => e === `lends ${t.slotId}`).length), 'each lent terminal back once')
    for (const t of tabs.values()) assert.equal(disposals.get(t.shell.content) ?? 0, 0)
  }

  const NEWER = [['copy', 'effort:2'], ['screen', 'page:9'], ['own', 'own9'], ['lent', 'lent9'], ['copy docked', 'effort:2']] as const
  const newer = (s: Stage, kind: string): void => {
    if (kind === 'copy docked') s.show('copy', 2, s.other)
    else s.show(kind, kind === 'copy' ? 2 : 9)
  }

  for (const [kind, id] of NEWER) {
    for (const opening of [true, false]) {
      for (const docked of [false, true]) {
        test(`${kind} is asked while a ${docked ? 'docked ' : ''}pane is being lent ${opening ? 'to a closed card' : 'in the place of another'}: the late loan goes back once`, async () => {
          const s = new Stage()
          if (!opening) s.show('copy', 2, docked ? s.over : undefined)
          s.inside.set('lends note:1', () => { newer(s, kind) })
          s.show('loan', 1, docked ? s.over : undefined)
          await settle()
          settled(s, id)
        })
      }
    }

    for (const was of WAS) {
      test(`${kind} is asked while the card closes ${was}: it stays`, async () => {
        const s = new Stage()
        for (const k of was.split('+')) s.show(k, 1)
        const part = { screen: 'dispose page#1', copy: 'dispose effort#3', loan: 'giveBack note:1', custom: 'giveBack custom:1', own: 'release own1', lent: 'takeBack lent1' }[was.split('+').at(-1)!]!
        s.inside.set(part, () => { newer(s, kind) })
        s.house.card.close()
        await settle()
        assert.equal(s.inside.size, 0)
        settled(s, id)
      })

      for (const next of ['loan', 'screen', 'own', 'lent', 'loan docked']) {
        test(`${kind} is asked while ${was} goes for ${next}: the last one asked is there`, async () => {
          const s = new Stage()
          for (const k of was.split('+')) s.show(k, was === 'loan' ? 2 : 1)
          const part = { screen: 'dispose page#1', copy: 'dispose effort#3', loan: 'giveBack note:2', custom: 'giveBack custom:1', own: 'release own1', lent: 'takeBack lent1' }[was.split('+').at(-1)!]!
          s.inside.set(part, () => { newer(s, kind) })
          s.show(next.split(' ')[0]!, was === 'loan' ? 1 : 2, next.endsWith('docked') ? s.over : undefined)
          await settle()
          // A terminal under a modal screen does not go: nothing to run inside.
          if (s.inside.size > 0) return
          if (kind === 'screen' && (card(s).underSlot)) return
          settled(s, id)
        })
      }
    }

    test(`${kind} is asked while "←" lets the screen go: it is there, and the terminal under it went back`, async () => {
      for (const was of ['own', 'lent']) {
        const s = new Stage()
        s.show(was, 1)
        s.show('screen', 1)
        s.inside.set('dispose page#1', () => { newer(s, kind) })
        s.house.card.back()
        await settle()
        settled(s, id)
      }
    })

    test(`${kind} is asked while the host hears the card close: it keeps its own way back`, async () => {
      const s = new Stage()
      s.show('copy', 1)
      s.inside.set('closes modal', () => { s.asked.focus(); newer(s, kind) })
      s.house.card.close()
      await settle()
      settled(s, id)
      assert.equal(page.activeElement?.id, 'asked')
    })
  }

  for (const [kind, id] of NEWER) {
    for (const was of ['nothing', ...WAS]) {
      test(`${kind} is asked while a terminal is being lent to the card, with ${was} in it: the late one goes back once`, async () => {
        const s = new Stage()
        if (was !== 'nothing') for (const k of was.split('+')) s.show(k, 1)
        s.inside.set('lends lent2', () => { newer(s, kind) })
        s.show('lent', 2)
        await settle()
        assert.equal(s.lent.get('lent2')!.returns, 1)
        settled(s, id)
      })
    }
  }

  test('a close while a pane is being lent: the loan goes back once, the card stays closed', async () => {
    for (const was of ['', 'copy', 'screen']) {
      const s = new Stage()
      if (was) s.show(was, 2)
      s.inside.set('lends note:1', () => { s.house.card.close() })
      s.show('loan', 1)
      await settle()
      assert.deepEqual([s.house.card.isOpen, s.house.card.root.hidden, s.house.tabs.get('note:1')!.shell.loanState], [false, true, 'home'])
      assert.deepEqual([s.house.loans.at(-1)!.returns, s.strays()], [1, 0])
    }
  })

  const card = (s: Stage): House['card'] => s.house.card
})

describe('what the card shows, when its titles and params cannot be read', () => {
  const broken = { get title(): string { throw failure() }, getParameters(): never { throw failure() } }
  const read = (s: Stage): unknown[] => s.house.card.views().map(v => [v.kind, v.id.replace(/~peek-\w+/, '~'), v.typeId, v.title, v.owner, v.params, !!v.content])

  test('a lent tab: the host fails to say its facts', () => {
    for (const kind of ['loan', 'custom'] as const) {
      const s = new Stage()
      s.show(kind, 1)
      const was = read(s)
      const { host } = s.house.card as unknown as { host: Any }
      const { paneFacts } = host
      host.paneFacts = () => { throw failure() }
      const id = kind === 'loan' ? 'note:1' : 'custom:1'
      assert.deepEqual(read(s), [['loan', id, id.split(':')[0], 'Guia', undefined, undefined, true]])
      host.paneFacts = (() => ({ get title(): string { throw failure() } })) as never
      assert.equal(s.house.card.views()[0]!.title, 'Guia')
      host.paneFacts = paneFacts!
      assert.deepEqual([read(s), logged], [was, []])
    }
  })

  test('a lent terminal, alone and under a screen that fails too', () => {
    const s = new Stage()
    s.show('lent', 1)
    ;(s.house.card as unknown as { host: Any }).host.slot = () => { throw failure() }
    assert.deepEqual(read(s), [['loan', 'lent1', 'terminal', 'Terminal', undefined, undefined, true]])
    ;(s.house.card as unknown as { host: Any }).host.slot = () => undefined
    for (const was of ['lent', 'own']) {
      const t = new Stage()
      t.show(was, 1)
      t.show('screen', 1)
      const { host, current } = t.house.card as unknown as { host: Any; current: { screen: { own: object } } }
      host.slot = () => { throw failure() }
      current.screen.own = broken
      assert.deepEqual(read(t), [
        ['screen', 'page:1', 'page', 'page', undefined, {}, true],
        ...(was === 'lent' ? [['loan', 'lent1', 'terminal', 'Terminal', undefined, undefined, true]] : []),
      ])
      host.slot = () => undefined
    }
    assert.deepEqual(logged, [])
  })

  for (const part of ['title', 'params'] as const) {
    test(`a copy and a screen: only the ${part} fails`, () => {
      for (const kind of ['copy', 'screen'] as const) {
        const s = new Stage()
        s.show(kind, 1)
        const was = s.house.card.views()[0]!
        const { current } = s.house.card as unknown as { current: { loan?: { own: object }; screen?: { own: object } } }
        const own = part === 'title' ? { get title(): string { throw failure() }, getParameters: () => ({ a: 1 }) } : { title: 'Meu', getParameters: broken.getParameters }
        Object.defineProperty((current.loan ?? current.screen)!, 'own', { value: own })
        const now = s.house.card.views()[0]!
        assert.deepEqual([now.kind, now.id, now.typeId, now.owner], [was.kind, was.id, was.typeId, was.owner])
        assert.ok(now.content === was.content)
        assert.deepEqual([now.title, now.params], part === 'title' ? [kind === 'copy' ? 'Guia' : 'page', { a: 1 }] : ['Meu', {}])
        assert.deepEqual(logged, [])
      }
    })
  }
})

describe('a pane that goes', () => {
  const content = (dispose: () => void): Content => ({ element: page.createElement('div'), init() {}, dispose })

  test('each one that listens hears it once, whoever fails, and the content is disposed once; the log has no text of theirs', () => {
    const heard: string[] = []
    const shell = new lib.PaneShell(content(() => { heard.push('dispose') }))
    for (const n of ['a', 'b', 'c']) shell.whenGone(() => { heard.push(n); if (n !== 'c') throw failure() })
    shell.dispose()
    assert.deepEqual(heard, ['a', 'b', 'c', 'dispose'])
    assert.equal(logged.length, 2)
    assert.ok(!logged.join().includes(SECRET))
  })

  test('its copy fails to go: the one that showed it hears, and so do the others', () => {
    const heard: string[] = []
    const shell = new lib.PaneShell(content(() => { heard.push('tab') }))
    const host = page.createElement('div')
    lib.lendFresh({
      source: { id: 'x' }, typeId: 'x', create: () => content(() => { heard.push('copy'); throw failure() }), host,
      lost: () => { heard.push('lost'); throw failure() }, whenGone: (g: () => void) => shell.whenGone(g),
    })
    shell.whenGone(() => { heard.push('other') })
    shell.dispose()
    assert.deepEqual([heard, host.children.length], [['copy', 'lost', 'other', 'tab'], 0])
    assert.ok(!logged.join().includes(SECRET))
  })

  test('lent, the borrower that fails to hear it does not change what goes on to dockview', () => {
    const shell = new lib.PaneShell(content(() => { throw new Error('its own') }))
    const host = page.createElement('div')
    let lost = 0
    shell.lend({ typeId: 'x', host, notice: page.createElement('div'), lost() { lost++; throw failure() } })
    assert.throws(() => { shell.dispose() }, { message: 'its own' })
    assert.deepEqual([lost, host.children.length, shell.loanState], [1, 0, 'gone'])
    assert.ok(!logged.join().includes(SECRET))
  })

  test('its own part that fails to be taken back goes back in the place of the notice', () => {
    const shell = new lib.PaneShell(content(() => {}))
    const [host, notice, part] = [page.createElement('div'), page.createElement('div'), page.createElement('div')]
    const loan = shell.lend({ typeId: 'x', host, notice, lost() {}, hooks: { lend: (n: FakeElement) => { shell.content.element.append(n); return part }, takeBack() { throw failure() } } })!
    loan.giveBack()
    assert.deepEqual([shell.loanState, part.parentElement === shell.content.element, notice.parentElement === null, host.children.length], ['home', true, true, 0])
    assert.ok(!logged.join().includes(SECRET))
  })

  test('a listener of the stand-in api that fails leaves no text of it in the log, and the others hear', () => {
    const api = lib.standInApi({ id: 'x', title: 'x', params: {} }) as unknown as { onDidTitleChange(l: () => void): void; setTitle(t: string): void }
    let heard = 0
    api.onDidTitleChange(() => { throw failure() })
    api.onDidTitleChange(() => { heard++ })
    api.setTitle('y')
    assert.deepEqual([heard, logged.length], [1, 1])
    assert.ok(!logged.join().includes(SECRET))
  })
})
