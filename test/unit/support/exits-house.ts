// A desk with a real effort and a real channel, each in its frame, for the test of a draft lost on closing or moving. The
// panes are made by the types the two real extensions register, in real shells, on the real Desk (desk-rig.ts).
//
// Two halves:
// - ASSEMBLY, `assemble` at the end: what main.ts gives guide-exits.ts (the host of the person's close and move). When
//   main.ts changes how it makes it, only `assemble` and exits-entry.ts change. No case or assertion does. It must stay
//   wiring only: the protection and the kept draft have to come from production code, never from here.
// - EVIDENCE, the rest: the page, the daemon, the dock and what they saw. It knows nothing of how a draft is protected.
import { mock } from 'node:test'
import type { MoveOp } from '../../../app/renderer/move-rules.ts'
import type { Pending, PaneWork, PaneWorkDeclaration } from '../../../app/renderer/pane-work.ts'
import { FakeElement, loadView, page } from './channel-dom.ts'
import { makeDesk, type Desk, type Options, type Panel, type Shell } from './desk-rig.ts'
import { EFFORT, FakeDaemon, monaco } from './effort-dom.ts'

interface Disposable { dispose(): void }
interface Content extends Partial<PaneWork> { readonly element: FakeElement }
interface PaneType { id: string; work?: PaneWorkDeclaration; create(): Content }
interface Registry {
  register(type: PaneType): Disposable
  byComponent(name: string): PaneType | undefined
  byId(id: string): PaneType | undefined
  optionsOf(pane: { id: string }): Options
}
interface RealShell extends Shell { readonly element: FakeElement; whenGone(gone: () => void): () => void }
interface Lib {
  createGuideExits(host: object): { close(id: string): Promise<unknown>; move(op: MoveOp): Promise<unknown> }
  Desk: { prototype: object }
  PaneShell: new (content: Content) => RealShell
  PaneRegistry: new () => Registry
  liveTypeOf(registry: Registry, id: string): PaneType | undefined
  readPending(declared: PaneWorkDeclaration | undefined, content: unknown): Pending
  captureWork(work: PaneWork | undefined, pending: Pending): { readonly value: unknown } | undefined
  restoreWork(work: PaneWork | undefined, draft: unknown): boolean
  workOf(declared: PaneWorkDeclaration | undefined, content: unknown): PaneWork | undefined
  closePanelSituation: unknown
  leaveSituation(question: unknown): { situation: string }
  leaveNoticeSituation(notice: unknown): { situation: string }
  activateEfforts(ui: unknown): Disposable[]
  activateChannels(ui: unknown): Disposable[]
}

let lib: Lib
export async function loadHouse(): Promise<void> { lib = await loadView<Lib>('test/unit/support/exits-entry.ts', [monaco]) }

/** A pane of the house: where what is typed in it is, and how it tells that it has loaded. */
export interface Guide { id: string; frame: string; field: string; loaded(content: FakeElement): boolean }
const CHANNEL = 'c_1'
const SPEECH = 'Posso subir?'
/** extensions/channels/renderer/draft-store.ts */
const CHANNEL_DRAFT_KEY = 'tether.channels.draft.'
export const EFFORT_GUIDE: Guide = {
  id: `effort:${EFFORT}`, frame: 'f1', field: '.ef-ac-input',
  loaded: e => e.querySelector('.ef-ep-title')?.value === 'Obra',
}
export const CHANNEL_GUIDE: Guide = {
  id: `channel:${CHANNEL}`, frame: 'f2', field: '.ch-field',
  loaded: e => e.textContent.includes(SPEECH) && e.querySelector('.ch-field')?.disabled === false,
}

/**
 * Lets an action end: a fixed number of turns of the loop, each running every microtask that is due and the frames of the
 * stand-in page. There is no signal that holds both now and later: `closeGuide` gives nothing back, and a removal or a
 * question is exactly what may or may not happen. In these cases nothing waits for a clock (the daemon, the dialog and the
 * contents answer in microtasks or frames), so the turns needed are the steps of the action, a few; this is far more.
 */
export async function turns(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise(resolve => { setImmediate(resolve) })
}

/** The answer to any question: cancel. Not a yes in any shape either (PaneLeave's `ask` takes only `true` as a yes). */
const CANCEL = { choice: 'cancel', remember: false } as const

export class House {
  readonly registry = new lib.PaneRegistry()
  readonly desk: Desk
  /** What happened to the panes, in order. */
  readonly story: string[] = []
  /** Everything that left the window: requests to the daemon and to the main process, what the page stores. */
  readonly sent: unknown[] = []
  /** Every parameter a pane was given or kept. */
  readonly params: unknown[] = []
  readonly written: Array<{ level: string; args: unknown[] }> = []
  /** What a made-up part was asked and does not know: the house is not enough for what ran. */
  readonly unexpected: string[] = []
  readonly questions: unknown[] = []
  private readonly exits: Exits
  private readonly efforts = new FakeDaemon()
  private readonly numbers = new WeakMap<object, number>()
  private count = 0
  private readonly handles: Disposable[]
  private readonly mocks: Array<{ mock: { restore(): void } }> = []
  private readonly storage = globalThis.localStorage
  /** The text whose whereabouts the story tells. */
  private watched: string | undefined

  constructor() {
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      this.mocks.push(mock.method(console, level, (...args: unknown[]) => { this.written.push({ level, args }) }))
    }
    const keep = (how: string) => (...args: unknown[]): null => { this.sent.push([how, ...args]); return null }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: () => null, setItem: keep('setItem'), removeItem: keep('removeItem') } })
    // The menus' state (app/renderer/menu-state.ts) of a main that never answers: the bars keep their defaults.
    Object.assign(globalThis.window, { tether: { onUi: () => () => {}, getUi: () => new Promise(() => {}) } })
    page.body.replaceChildren()
    const doc = page as unknown as { querySelector?: (s: string) => unknown }
    doc.querySelector ??= (selector: string) => page.body.querySelector(selector)
    page.activeElement = null
    this.handles = [
      ...lib.activateChannels(this.ui('channels', (name, args) => this.channels(name, args))),
      ...lib.activateEfforts(this.ui('efforts', (name, args) => this.effort(name, args))),
    ]
    this.desk = makeDesk(lib.Desk.prototype, {
      log: line => { this.story.push(line) },
      build: o => this.build(o),
      kept: params => { this.params.push(structuredClone(params)) },
      show: shell => { page.body.append((shell as RealShell).element) },
      hide: (shell, id) => {
        this.story.push(`removing ${id}: ${this.about(shell.content)}`)
        ;(shell as RealShell).element.remove()
      },
    }, 'desk', Object.fromEntries([EFFORT_GUIDE, CHANNEL_GUIDE].map(g => [g.frame, [this.optionsOf({ id: g.id })]])))
    this.exits = assemble(this)
    this.story.length = 0
  }

  // ---------- what the cases do ----------

  /** "Fechar guia", as a tab's menu calls it. */
  close(g: Guide): Promise<void> {
    return this.run('close', g, () => this.exits.close(g.id))
  }

  /** "Mover…" to the other frame, as a tab of it. */
  move(g: Guide, to: Guide): Promise<void> {
    const op: MoveOp = { op: 'pane-beside', slotId: g.id, from: 'desk-1', scope: 'desk-1', frameId: to.frame, reference: to.id, direction: 'within' }
    return this.run('move', g, () => this.exits.move(op))
  }

  /** Runs the action and gives it the turns to end. An error of it is told by `ended`, so a case fails on it by its name. */
  private async run(name: string, g: Guide, act: () => unknown): Promise<void> {
    this.story.push(`${name} ${g.id}: ${this.about(this.panel(g)?.shell.content)}`)
    this.ended = 'no'
    try {
      Promise.resolve(act()).then(() => { this.ended = 'yes' }, (e: unknown) => { this.ended = `rejected: ${String(e)}` })
    } catch (e) { this.ended = `threw: ${String(e)}` }
    await turns()
    for (const p of this.desk.panels) this.story.push(`open ${p.id} @${this.desk.frameOf(p.id)?.id}: ${this.about(p.shell.content)}`)
  }
  ended = 'no'

  /** What a person typing does, in the real field: the focus, the value and the event. */
  type(g: Guide, text: string): void {
    const field = this.field(this.content(g))
    if (!field) throw new Error(`no field in ${g.id}`)
    field.focus()
    field.value = text
    field.fire('input')
    this.watched = text
  }

  // ---------- what the cases read ----------

  panel(g: Guide): Panel | undefined { return this.desk.getPanel(g.id) }
  /** The live instance. */
  content(g: Guide): Content {
    const panel = this.panel(g)
    if (!panel) throw new Error(`${g.id} is not open`)
    return panel.shell.content as Content
  }
  /** The frames with a pane of this id, one entry for each pane. */
  places(g: Guide): string[] {
    return [...this.desk.frames.values()].flatMap(f => f.dock.panels.filter(p => p.id === g.id).map(() => f.id))
  }
  /** What the pane shows in its field, on the page; undefined when it is not open. */
  shows(g: Guide): string | undefined {
    const panel = this.panel(g)
    const element = (panel?.shell as RealShell | undefined)?.element
    return element?.isConnected ? element.querySelector(g.field)?.value : undefined
  }
  loaded(g: Guide): boolean { return this.panel(g) !== undefined && g.loaded(this.content(g).element) }
  /** The fields on the page holding this text. */
  fieldsWith(text: string): FakeElement[] { return page.body.querySelectorAll('input, textarea').filter(e => e.value.includes(text)) }
  /** Everywhere outside an instance where the text was put. */
  leaks(text: string): string[] {
    const places: Record<string, unknown> = {
      // A channel keeps its box's draft in this window's storage, so it survives a restart (2df351e8): its own key, not a leak.
      sent: this.sent.filter(s => !(Array.isArray(s) && s[0] === 'setItem' && String(s[1]).startsWith(CHANNEL_DRAFT_KEY))), efforts: this.efforts.asked.map(a => a.args), params: this.params, written: this.written, questions: this.questions,
      layout: this.desk.panels.map(p => this.optionsOf(p)), views: [...this.desk.frames.values()].map(f => f.dock.toJSON()),
    }
    return Object.keys(places).filter(k => JSON.stringify(places[k], (_k, v: unknown) => (v instanceof Error ? `${v.message} ${v.stack}` : v)).includes(text))
  }
  errors(): string[] { return this.written.filter(w => w.level === 'error').map(w => w.args.map(String).join(' ')) }

  // ---------- the contract, called directly (the control of how a text is read) ----------

  pending(g: Guide): Pending { return lib.readPending(this.registry.byId(g.id)?.work, this.content(g)) }
  capture(g: Guide): unknown { return lib.captureWork(this.workOf(g), this.pending(g))?.value }
  restore(g: Guide, draft: unknown): boolean { return lib.restoreWork(this.workOf(g), draft) }
  private workOf(g: Guide): PaneWork | undefined { return lib.workOf(this.registry.byId(g.id)?.work, this.content(g)) }
  /** Another instance takes the pane's place, with nothing carried. */
  rebuild(g: Guide): void {
    const panel = this.panel(g)!
    const options = this.optionsOf(panel)
    this.desk.removePanel(panel)
    this.desk.addPanel(options)
  }

  end(): void {
    for (const p of this.desk.panels) this.desk.removePanel(p)
    for (const h of this.handles) h.dispose()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: this.storage })
    for (const m of this.mocks) m.mock.restore()
  }

  // ---------- the parts of the page ----------

  optionsOf(pane: { id: string }): Options { return this.registry.optionsOf(pane) }

  /** As main.ts `createComponent`. */
  private build(o: Options): Shell {
    this.params.push(structuredClone(o.params))
    const type = this.registry.byComponent(o.component ?? '')
    if (!type) throw new Error(`no type for ${o.component}`)
    const shell = new lib.PaneShell(type.create())
    this.numbers.set(shell.content, ++this.count)
    this.story.push(`built ${o.id}: instance ${this.count}`)
    shell.whenGone(() => { this.story.push(`disposing ${o.id}: ${this.about(shell.content)}`) })
    return shell
  }

  private field(content: Content): FakeElement | null { return content.element.querySelector(`${EFFORT_GUIDE.field}, ${CHANNEL_GUIDE.field}`) }

  /** Which instance, and whether it has the text (never the text itself). */
  private about(content: object | undefined): string {
    if (!content) return 'not open'
    const has = this.watched !== undefined && this.field(content as Content)?.value === this.watched
    return `instance ${this.numbers.get(content)}, ${has ? 'with the text' : 'without the text'}`
  }

  private effort(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === 'labels') return Promise.resolve({ labels: [] })
    if (name === 'list') return Promise.resolve({ efforts: [] })
    if (name !== 'read' && name !== 'path') this.unexpected.push(`efforts ${name}`)
    return this.efforts.request(name, args)
  }

  private channels(name: string, _args: Record<string, unknown>): Promise<unknown> {
    const channel = { id: CHANNEL, name: 'obra', title: 'Obra', owner: { kind: 'user' }, members: 1, seenByUser: 1, createdAt: '2026-01-01T00:00:00.000Z' }
    const member = { id: 'a1', name: 'ana', muted: false, since: '', by: 'user', alive: true, path: 'inside' }
    const answers: Record<string, unknown> = {
      list: { channels: [channel] },
      members: { channel, members: [member], removed: [] },
      history: {
        channel, more: false, last: 1, polls: [],
        lines: [{ seq: 1, at: '2026-01-01T00:00:00.000Z', kind: 'message', from: { seat: 'a1', id: 'a1', name: 'ana', role: 'member' }, body: SPEECH }],
      },
      asks: { asks: [], polls: [] },
      seen: {},
    }
    if (name in answers) return Promise.resolve(answers[name])
    this.unexpected.push(`channels ${name}`)
    return Promise.reject(new Error('not here'))
  }

  /** The app as an extension sees it: only what these two ask while a pane opens, is typed in and goes. */
  private ui(extension: string, answer: (name: string, args: Record<string, unknown>) => Promise<unknown>): object {
    const none = { dispose() {} }
    const on = (): Disposable => none
    return permissive({
      daemon: {
        request: (name: string, args: Record<string, unknown> = {}) => { this.sent.push([extension, name, structuredClone(args)]); return answer(name, args) },
        onEvent: on,
        retrier: () => ({ failed: () => false, succeeded() {}, dispose() {} }),
      },
      ipc: () => ({ invoke: async (...args: unknown[]) => { this.sent.push([extension, 'ipc', ...args]); this.unexpected.push(`${extension} ipc`); return undefined } }),
      panes: {
        register: (t: PaneType) => this.registry.register(t),
        find: (id: string) => this.desk?.getPanel(id),
        personEmblem: () => undefined, onDidChangeMarks: on, tabMenu: on, activeId: () => undefined,
      },
      agents: { list: () => [], get: () => undefined, nameOf: () => undefined, onDidChange: on },
      desks: { list: () => [], tree: () => ({ desks: [] }), activeId: () => 'desk-1', onDidChange: on, onDidChangeTree: on, menu: on },
      commands: { register: on, registerCommand: on },
      links: { provideChannels: on, resolvePath: async () => null },
      status: { register: () => ({ ...none, update() {} }) },
      sessions: { hold: on },
      settings: { get: () => undefined },
      keybindings: { table: () => ({ bindingsOf: () => [], hint: () => '' }) },
      test: { expose() {} },
    })
  }
}

/**
 * The parts of the app an extension only registers with while it starts (a source of the chooser, a status, a menu): what
 * is not spelled out above answers with something that takes any call and gives back a disposable. Never a thenable.
 */
function permissive<T extends object>(known: T): T {
  const stub = (): unknown => new Proxy(function () {}, {
    get: (_t, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : stub()),
    apply: () => stub(),
  })
  const wrap = (o: object): object => new Proxy(o, {
    get: (t, key) => {
      if (key in t) {
        const v = (t as Record<string | symbol, unknown>)[key]
        return v && typeof v === 'object' && !Array.isArray(v) ? wrap(v) : v
      }
      return key === 'then' ? undefined : stub()
    },
  })
  return wrap(known) as T
}

// ---------- ASSEMBLY ----------

interface Exits {
  close(id: string): Promise<unknown>
  move(op: MoveOp): Promise<unknown>
}

/** The host of guide-exits.ts, as main.ts gives it, for a window with one desk and no slot, pad or drawer. */
function assemble(house: House): Exits {
  const { desk, registry } = house
  return lib.createGuideExits({
    find: (id: string) => desk.getPanel(id),
    content: (id: string) => desk.getPanel(id)?.shell.content,
    work: (id: string) => lib.liveTypeOf(registry, id)?.work,
    ownerOf: () => undefined,
    slot: () => undefined,
    closing: () => () => {},
    remove: (panel: Panel) => { desk.removePanel(panel) },
    mark: () => {},
    closeSituation: lib.closePanelSituation,
    leaveSituation: lib.leaveSituation,
    noticeSituation: lib.leaveNoticeSituation,
    confirmation: () => undefined,
    rememberConfirmation: (...args: unknown[]) => { house.sent.push(['rememberConfirmation', ...args]) },
    ask: async (question: unknown): Promise<typeof CANCEL> => { house.questions.push(question); return CANCEL },
    request: async (body: unknown) => { house.sent.push(body); return { t: 'ok', id: 1 } },
    scopeDesk: (scope: string) => (scope === 'desk-1' ? desk : undefined),
    paneOptions: (panel: Panel) => house.optionsOf(panel),
  })
}

export const createHouse = (): House => new House()
