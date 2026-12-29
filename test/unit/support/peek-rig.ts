// The real peek card (app/renderer/peek.ts) on the stand-in page (channel-dom.ts), with the real shells, copies and type
// registry. What fills the card is main.ts's own code: `peekNew`, `openScreenTab` and `lendPane` are taken out of its source
// by name and run over the registry and the tabs of the test (main.ts itself runs the whole window and cannot be loaded).
// The tabs, the desks and the terminals are stand-ins, and so is the card's host.
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { FakeElement, loadView, page } from './channel-dom.ts'
import { monaco } from './effort-dom.ts'

export interface Content {
  readonly element: FakeElement
  init(p: { params: Record<string, unknown>; title?: string; api: Api }): void
  dispose?(): void
}
/** The members of the api a content may use that the tests look at. */
export interface Api {
  readonly id: string
  readonly title?: string
  setTitle(title: string): void
  updateParameters(params: Record<string, unknown>): void
  getParameters?(): Record<string, unknown>
}
export interface PaneType {
  id: string
  idPrefix: string
  component: string
  hasSlot: boolean
  icon: string
  peek?: string
  work?: unknown
  optionsOf(p: { id: string; title?: string; params?: Record<string, unknown> }): Options
  create(): Content
  has(id: string): boolean
  lend?(id: string, notice: FakeElement, lost: () => void): FakeElement
  takeBack?(id: string): void
}
export interface Options { id: string; component: string; title?: string; params?: Record<string, unknown> }

export interface Loan {
  readonly part: FakeElement
  readonly fresh?: boolean
  readonly id: string
  readonly typeId: string
  readonly content: Content | undefined
  readonly own?: { readonly title: string; getParameters(): Record<string, unknown> }
  giveBack(): void
}
/** What the card answers of each thing it shows (peek.ts `PeekView`). */
export interface View {
  kind: 'loan' | 'copy' | 'screen'
  id: string
  typeId: string
  title: string
  content: Content
  owner?: string
  params?: Record<string, unknown>
}
export interface Shell {
  readonly id: string
  readonly content: Content
  readonly element: FakeElement
  readonly loanState: string
  init(p: unknown): void
  lend(req: object): Loan | undefined
  whenGone(gone: () => void): () => void
  dispose(): void
}
export interface Card {
  readonly root: FakeElement
  readonly isOpen: boolean
  readonly paneId: string | undefined
  readonly screenId: string | undefined
  readonly underSlot: string | undefined
  readonly lentPane: string | undefined
  readonly lentSlot: string | undefined
  views(): readonly View[]
  render(): void
  open(slotId: string, lend?: Terminal, from?: FakeElement): void
  openPane(paneId: string, opts?: { over?: FakeElement; from?: FakeElement }): void
  openScreen(screen: object, from?: FakeElement): void
  checkDock(): void
  escClosesAt(target: FakeElement): boolean
  back(): void
  dismiss(): void
  close(opts?: { restoreFocus?: boolean }): void
  dropSlot(slotId: string, detach?: boolean): void
}
interface Registry {
  register(type: PaneType): void
  get(id: string): PaneType | undefined
}
export interface Lib {
  PeekCard: new (host: object) => Card
  PaneShell: new (content: Content) => Shell
  PaneRegistry: new () => Registry
  EffortPaneShell: new (host: object, live: Set<unknown>) => Content
  EFFORT_LAYOUT: Pick<PaneType, 'id' | 'idPrefix' | 'component' | 'optionsOf'>
  lendFresh(req: object): Loan
  standInApi(pane: { id: string; title: string; params: Record<string, unknown> }): Required<Api>
}

export async function loadCard(): Promise<Lib> {
  const lib = await loadView<Lib>('test/unit/support/peek-entry.ts', [monaco])
  // The card reads and clears its styles; the stand-in's only take them.
  const create = page.createElement
  page.createElement = tag => Object.assign(create(tag), { style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' } })
  // Taking out (or moving) what holds the keyboard leaves it with no one, as in a real page; no blur is fired.
  const node = Object.getPrototypeOf(FakeElement.prototype) as { remove(): void }
  const { remove } = node
  node.remove = function (this: FakeElement) {
    if (this instanceof FakeElement && this.contains(page.activeElement)) page.activeElement = null
    remove.call(this)
  }
  return lib
}

// ---------- main.ts's own code ----------

interface MainCode {
  peekNew(typeId: string, spec?: { id?: string; title?: string; params?: Record<string, unknown>; over?: FakeElement }, from?: FakeElement): string | undefined
  openScreenTab(typeId: string, deskId?: string): string | undefined
  lendPane(paneId: string, host: FakeElement, lost: () => void): Loan | string
}

let code: string | undefined

/** The top-level functions and variables of main.ts with these names, as JavaScript. */
function mainCode(): string {
  const names = new Set(['peekNewPane', 'peekSeq', 'peekNew', 'openScreenTab', 'lendPane'])
  const text = readFileSync(new URL('../../../app/renderer/main.ts', import.meta.url), 'utf8')
  const source = ts.createSourceFile('main.ts', text, ts.ScriptTarget.Latest)
  const found = source.statements.filter(s =>
    (ts.isFunctionDeclaration(s) && names.has(s.name?.text ?? ''))
    || (ts.isVariableStatement(s) && s.declarationList.declarations.some(d => ts.isIdentifier(d.name) && names.has(d.name.text))))
  const out = found.map(s => text.slice(s.getStart(source), s.end)).join('\n')
  return ts.transpileModule(out, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText
}

function runMain(env: Record<string, unknown>): MainCode {
  return new Function(...Object.keys(env), `${code ??= mainCode()}\nreturn { peekNew, openScreenTab, lendPane }`)(...Object.values(env)) as MainCode
}

// ---------- the stand-ins ----------

/** A slot's terminal: only what the card asks of it. */
export class Terminal {
  readonly element = new FakeElement('div')
  readonly slotId: string
  /** How many times each was asked. */
  disposals = 0
  returns = 0
  private loan: { notice: FakeElement; lost: () => void } | undefined
  constructor(slotId: string) { this.slotId = slotId }
  get isLent(): boolean { return this.loan !== undefined }
  lend(notice: FakeElement, lost: () => void): FakeElement { this.loan = { notice, lost }; return this.element }
  takeBack(): void { this.returns++; this.loan = undefined }
  focus(): void {}
  init(): void {}
  dispose(): void {
    this.disposals++
    const { loan } = this
    this.loan = undefined
    loan?.lost()
  }
}

export interface Tab { id: string; title?: string | undefined; params: Record<string, unknown>; shell: Shell; api: { title: string | undefined } }

/** The card, the tabs and the types of a test. */
export class House {
  readonly log: string[] = []
  readonly tabs = new Map<string, Tab>()
  readonly registry: Registry
  readonly card: Card
  readonly main: MainCode
  /** Every content its types made that was not disposed: each is a tab's or the card's. */
  readonly alive = new Set<Content>()
  /** How many times each content was disposed. */
  readonly disposals = new WeakMap<Content, number>()
  /** The panes lent to the card, in order, and how many times each was given back. */
  readonly loans: Array<{ id: string; returns: number }> = []
  /** The card's own terminals. */
  readonly terminals: Terminal[] = []
  /** How many times the card had nowhere to give the keyboard back to. */
  fallbacks = 0
  private readonly lib: Lib
  private readonly shells = new Map<string, Shell>()

  constructor(lib: Lib, types: PaneType[]) {
    this.lib = lib
    this.registry = new lib.PaneRegistry()
    for (const t of types) { this.follow(t); this.registry.register(t) }
    // The menus' state (app/renderer/menu-state.ts) of a main that never answers: the card's bar keeps its defaults.
    Object.assign(globalThis.window, { tether: { onUi: () => () => {}, getUi: () => new Promise(() => {}) } })
    this.card = new lib.PeekCard(this.host())
    const { log, card, tabs } = this
    const all = lib as unknown as Record<string, unknown>
    this.main = runMain({
      paneTypes: this.registry, paneShells: this.shells, peekCard: card, menuRunOwner: undefined,
      ...Object.fromEntries(['lendFresh', 'standInApi', 'lendRefusal', 'paneLendPlan', 'liveTypeOf', 'lentNoticeElement', 'paneLentNotice'].map(n => [n, all[n]])),
      findPanel: (id: string) => tabs.get(id),
      allPanes: () => [...tabs.values()],
      typeOfPane: (id: string) => (all.liveTypeOf as (r: unknown, id: string) => unknown)(this.registry, id),
      peekPane: (id: string, opts: object) => { card.openPane(id, opts) },
      revealPane: (id: string) => { log.push(`reveal ${id}`) },
      focusPane: () => {},
      desks: { activeDeskId: 'here' },
      currentDesk: () => ({ activePanel: undefined }),
      addPaneOptions: (o: Options) => { log.push(`tab ${o.id}`); return this.addTab(o) },
      placeOnDesk: (o: Options, desk: string) => { log.push(`tab ${o.id} on ${desk}`); return this.addTab(o) },
      scheduleSave: () => { log.push('save') },
    })
  }

  /** Keeps `alive` and `disposals` in step with what the type makes. */
  private follow(type: PaneType): void {
    const create = type.create.bind(type)
    type.create = () => {
      const content = create()
      const dispose = content.dispose?.bind(content)
      content.dispose = () => {
        this.alive.delete(content)
        this.disposals.set(content, (this.disposals.get(content) ?? 0) + 1)
        dispose?.()
      }
      this.alive.add(content)
      return content
    }
  }

  private lendPane(id: string, host: FakeElement, lost: () => void): Loan | string {
    const loan = this.main.lendPane(id, host, lost)
    if (typeof loan === 'string') return loan
    const record = { id: loan.id, returns: 0 }
    this.loans.push(record)
    const { giveBack } = loan
    loan.giveBack = () => { record.returns++; giveBack() }
    return loan
  }

  private host(): object {
    const { log } = this
    return {
      slot: () => undefined, closeHint: () => '', toggleHint: () => '', focusPane() {}, terminalOf: () => undefined, contextMenu() {},
      fallbackFocus: () => { this.fallbacks++ },
      createPanel: (id: string) => { const t = new Terminal(id); this.terminals.push(t); return t },
      releasePanel: (t: Terminal) => { t.dispose() },
      onLendChange: (id: string, lent: boolean) => { log.push(`${lent ? 'lent' : 'back'} ${id}`) },
      onPaneLendChange: (id: string, lent: boolean) => { log.push(`${lent ? 'lent' : 'back'} ${id}`) },
      onOpenChange: (open: boolean) => { log.push(open ? 'card opens' : 'card closes') },
      lendPane: (id: string, host: FakeElement, lost: () => void) => this.lendPane(id, host, lost),
      paneFacts: (id: string) => {
        const tab = this.tabs.get(id)
        return tab && { title: tab.api.title ?? id, typeId: 'x', icon: 'note', emblems: [], agent: false, busy: false, exited: false, asleep: false, deskAsleep: false }
      },
      goToPane: (id: string) => { log.push(`go to ${id}`) },
      openScreenHere: (typeId: string) => { this.main.openScreenTab(typeId) },
    }
  }

  /** A tab of that type, made as main.ts `createComponent` makes it. */
  tab(typeId: string, pane: { id: string; title?: string; params?: Record<string, unknown> }): Tab {
    return this.addTab(this.registry.get(typeId)!.optionsOf(pane))
  }

  private addTab(o: Options): Tab {
    const type = [...this.types()].find(t => t.component === o.component)!
    const shell = new this.lib.PaneShell(type.create())
    const tab: Tab = { id: o.id, title: o.title, params: o.params ?? {}, shell, api: { title: o.title } }
    this.tabs.set(o.id, tab)
    this.shells.set(o.id, shell)
    shell.init({ params: tab.params, title: o.title, api: { id: o.id, title: o.title, setTitle() {}, updateParameters() {}, onDidActiveChange: () => ({ dispose() {} }) } })
    return tab
  }

  private types(): readonly PaneType[] { return (this.registry as unknown as { all(): readonly PaneType[] }).all() }

  /** The tab goes away, in dockview's order: off the list, then disposed. */
  closeTab(id: string): void {
    const { shell } = this.tabs.get(id)!
    this.tabs.delete(id)
    shell.dispose()
    this.shells.delete(id)
  }

  /** Nothing of the test stays alive, also after it failed: one that fails here, or that no one holds, does not stop the rest. */
  end(): void {
    const steps = [() => { this.card.close() }, ...[...this.tabs.keys()].map(id => () => { this.closeTab(id) })]
    for (const step of steps) { try { step() } catch { /* the test has said what failed */ } }
    for (const content of [...this.alive]) { try { content.dispose!() } catch { /* the same */ } }
  }
}
