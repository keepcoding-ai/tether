// Tabs with the real shells and the real copies (pane-shell.ts, pane-fresh.ts), what is open read by the real
// pane-views.ts, and the real PaneLeave over it. Stand-ins: the page (channel-dom.ts), the layout (a list of panels, each
// in a place), the registry (a map by component) and the card (a list of what it shows).
import type { IContentRenderer } from 'dockview-core'
import { PaneLeave, type CloseHook, type LeaveNotice, type LeaveQuestion, type LeaveResult, type MoveUnit } from '../../../app/renderer/pane-leave.ts'
import type { ShellLoan } from '../../../app/renderer/pane-shell.ts'
import type { PaneWork, PendingItem } from '../../../app/renderer/pane-work.ts'
import { createPaneViews, type LivePanel, type PaneViews, type PaneViewsDeps, type ViewType } from '../../../app/renderer/pane-views.ts'
import type { PeekView } from '../../../app/renderer/peek.ts'
import { loadView, page } from './channel-dom.ts'

/** What is "typed" in every test: it must never show in an id, a label, a title, a notice, a result or a log. */
export const SECRET = 'texto-digitado-secreto'

type Lib = Pick<typeof import('./pane-views-entry.ts'), 'PaneShell' | 'lendFresh'>
let lib: Lib
export async function loadShells(): Promise<void> { lib ??= await loadView<Lib>('test/unit/support/pane-views-entry.ts') }

/** A content with one field and a local revision, as the types have; what a test does not need is taken out of it. */
export class Draft implements PaneWork {
  readonly element = page.createElement('div') as unknown as HTMLElement
  text = ''
  rev = 0
  movable = true
  disposals = 0
  suspended = 0
  readonly did: string[] = []
  init(): void {}
  dispose(): void { this.disposals++ }
  type(text: string): void { this.text = text; this.rev++ }
  pending(): readonly PendingItem[] | 'unknown' { return this.text ? [{ id: `field@${this.rev}`, label: 'mensagem não enviada', movable: this.movable }] : [] }
  settle?: () => Promise<boolean>
  leaving?: () => () => void
  capture?(): unknown { this.did.push('capture'); return this.text }
  restore?(draft: unknown): boolean { this.did.push('restore'); this.type(draft as string); return true }
  /** Counts as suspended until it is undone. */
  suspends(): void { this.leaving = () => { this.did.push('leaving'); this.suspended++; return () => { this.did.push('undo'); this.suspended-- } } }
}

export interface RigType extends ViewType { create(): object }

/** Where a panel is: a desk (a system one or not), the drawer, or the pad of a pane or of a desk. */
export type Place = { desk: string } | { drawer: true } | { pad: string } | { deskPad: string }

export interface Panel extends LivePanel {
  readonly component: string
  readonly place: Place
  readonly shell: InstanceType<Lib['PaneShell']> | undefined
  title: string | undefined
}

export class Rig {
  readonly types = new Map<string, RigType>()
  panels: Panel[] = []
  /** What the card shows, as the real one answers it: read on every call. */
  card: Array<() => PeekView | undefined> = []
  /** Every content made, in order. */
  readonly made: Draft[] = []
  readonly questions: LeaveQuestion[] = []
  readonly notices: LeaveNotice[] = []
  readonly hooks: CloseHook[] = []
  readonly registered: string[] = []
  answer: (q: LeaveQuestion) => boolean | Promise<boolean> = () => { throw new Error('asked') }
  /** The desk each tab is meant to stay in, by component. */
  readonly homes = new Map<string, string>()
  private readonly timers = new Set<() => void>()
  private readonly loans: ShellLoan[] = []
  private readonly shells = new Set<InstanceType<Lib['PaneShell']>>()

  readonly deps: PaneViewsDeps<Panel> = {
    panel: id => this.panels.find(p => p.id === id),
    panels: () => this.panels,
    content: p => p.shell?.content,
    type: p => this.types.get(p.component),
    title: p => p.title,
    owner: p => ('pad' in p.place ? p.place.pad : undefined),
    atHome: p => 'desk' in p.place && this.homes.get(p.component) === p.place.desk,
    typeById: id => this.types.get(id),
    cardViews: () => this.card.flatMap(read => read() ?? []),
    padPanes: of => this.panels.filter(p => ('panelId' in of ? 'pad' in p.place && p.place.pad === of.panelId : 'deskPad' in p.place && p.place.deskPad === of.deskId)).map(p => p.id),
  }
  readonly views: PaneViews
  readonly leave: PaneLeave

  constructor(over: Partial<PaneViewsDeps<Panel>> = {}) {
    this.views = createPaneViews({ ...this.deps, ...over })
    this.types.set('note', { work: 'content', create: () => new Draft() })
    this.leave = new PaneLeave({
      view: id => this.views.view(id),
      isPinned: id => this.views.isPinned(id),
      repeated: id => this.views.repeated([id]).length > 0,
      ask: async q => { this.questions.push(q); return this.answer(q) },
      notify: n => { this.notices.push(n) },
      remove: v => { this.remove(v.id) },
      closing: v => () => { this.registered.push(v.id) },
      hooks: this.hooks,
      timer: (_ms, fn) => { this.timers.add(fn); return () => { this.timers.delete(fn) } },
    })
  }

  /** A tab, made as main.ts `createComponent` makes it. */
  open(id: string, opts: { component?: string; place?: Place; title?: string; params?: Record<string, unknown>; shell?: false } = {}): Draft {
    const component = opts.component ?? 'note'
    const content = (this.types.get(component)?.create() ?? new Draft()) as Draft
    this.made.push(content)
    const shell = opts.shell === false ? undefined : new lib.PaneShell(content as unknown as IContentRenderer)
    if (shell) {
      this.shells.add(shell)
      shell.init({ api: { id }, params: {}, title: id } as unknown as Parameters<typeof shell.init>[0])
    }
    this.panels.push({ id, component, shell, place: opts.place ?? { desk: 'desk-1' }, title: opts.title ?? `Guia ${id}`, params: opts.params ?? {} })
    return content
  }

  /** The tab goes away in dockview's order: off the list, then disposed (which also takes its copy). */
  remove(id: string, between?: () => void): void {
    const at = this.panels.findIndex(p => p.id === id)
    if (at === -1) { this.closeCard(id); return }
    const [panel] = this.panels.splice(at, 1)
    between?.()
    if (panel!.shell) { this.shells.delete(panel!.shell); panel!.shell.dispose() }
  }

  /** Opens a copy of the tab in the card. */
  copy(owner: string): { content: Draft; id: string; close(): void } {
    const panel = this.panels.find(p => p.id === owner)!
    let content: Draft | undefined
    const loan = lib.lendFresh({
      source: panel, typeId: panel.component, host: page.createElement('div') as unknown as HTMLElement,
      create: () => { content = this.types.get(panel.component)!.create() as Draft; return content as unknown as IContentRenderer },
      lost: () => {}, whenGone: gone => panel.shell!.whenGone(gone),
    })
    this.loans.push(loan)
    this.made.push(content!)
    this.card.push(() => loan.content && { kind: 'copy', id: loan.id, typeId: loan.typeId, title: loan.own!.title, content: loan.content, owner, params: {} })
    return { content: content!, id: loan.id, close: () => loan.giveBack() }
  }

  /** Shows a screen with no tab in the card. */
  screen(id: string, title = `Tela ${id}`, typeId = 'note'): Draft {
    const content = this.types.get(typeId)!.create() as Draft
    this.made.push(content)
    let live = true
    const read = (): PeekView | undefined => (live ? { kind: 'screen', id, typeId, title, content: content as unknown as IContentRenderer, params: {} } : undefined)
    this.card.push(Object.assign(read, { close: () => { live = false; content.dispose() } }))
    return content
  }

  /** The card lets go of what it shows under this id (its own, or as `cardKey` names it). */
  private closeCard(key: string): void {
    const id = key.replace(/^~card:/, '')
    const loan = this.loans.find(l => l.id === id)
    if (loan) { loan.giveBack(); return }
    for (const read of this.card) if (read()?.id === id) (read as unknown as { close(): void }).close()
  }

  close(ids: string[], actor: 'person' | 'agent' | 'remote' | 'app' = 'person'): Promise<LeaveResult> {
    return this.leave.close({ actor, panes: () => this.views.closingWith(ids) })
  }

  /** Moves a tab to another desk: removed and built again, as main.ts does. */
  move(id: string, opts: { actor?: 'person' | 'agent' | 'remote' | 'app'; remove?: () => void; add?: () => void; made?: (content: Draft) => void } = {}): Promise<LeaveResult> {
    const { component } = this.panels.find(p => p.id === id)!
    const build = (desk: string): void => {
      const content = this.open(id, { component, place: { desk } })
      opts.made?.(content)
    }
    const unit: MoveUnit = {
      ids: [id],
      remove: opts.remove ?? (() => { this.remove(id) }),
      add: opts.add ?? (() => { build('desk-2') }),
      back: () => { build('desk-1') },
    }
    return this.leave.move({ actor: opts.actor ?? 'person', units: () => [unit] })
  }

  /** The time to save is over. */
  expire(): void { for (const fn of [...this.timers]) { this.timers.delete(fn); fn() } }

  /** Nothing of the test stays alive, also after it failed. */
  end(): void {
    const steps = [...this.loans.map(l => () => { l.giveBack() }), ...[...this.shells].map(s => () => { s.dispose() })]
    for (const step of steps) { try { step() } catch { /* the test has said what failed */ } }
    for (const content of this.made) { try { if (content.disposals === 0) content.dispose() } catch { /* the same */ } }
    this.timers.clear()
  }
}
