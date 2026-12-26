// The two own pads, "Issue da guia" (one view per focusable panel, swapped with the focus) and "Issue da mesa" (one per desk): each view
// holds ONE issue, the issue's own pane inside the pad. Which issue is own-pad-rules.ts; this is the view and the one piece they share.
//
// What costs what:
//  - off: nothing runs until a core view is created (the first one starts OwnPads: one hearing of the daemon's events, the focus and,
//    only when a desk view exists, the desk owners; the last one to go stops all of it);
//  - idle: no timer, no polling; everything here is told by an event;
//  - hidden: a view redraws nothing. The issue's pane is mounted only while the view is shown and disposed when it is hidden. The core
//    keeps one view per panel alive, so a pane held per panel would grow with the number of tabs. The one exception is a pane with a
//    draft (an answer or a note typed and not sent): disposing it would lose the text, so it stays hidden (setVisible(false), no redraw)
//    and is disposed as soon as the draft is gone or the view is disposed. That costs one pane's memory per view with unsent text, never more.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Badge, ContextMenuEntry, PadHost, PadView, PickSpec } from '../../../app/renderer/ext-api.ts'
import type { Summary } from '../schema.ts'
import { DESK_ISSUE_PAD_ID, TAB_ISSUE_PAD_ID } from '../manifest.ts'
import { OWN_PAD } from '../words.ts'
import { newerSummary } from './doc-rules.ts'
import { plural } from './view-rules.ts'
import { MAX_PAGES, PAGE } from './pad-cut-rules.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { isOpenForPad, ownMenu, ownPickItems, parseOwnPick, ruleForDesk, ruleForPanel, shownIssue, type OwnPick } from './own-pad-rules.ts'
import type { IssuesClient } from './client.ts'

export type OwnKind = 'panel' | 'desk'

/** The issue's pane inside a view: its element, whether it is in sight, whether it holds unsent text, and its end. */
export interface OwnBody { readonly element: HTMLElement; setVisible(visible: boolean): void; hasDraft(): boolean; dispose(): void }

export interface OwnPadDeps {
  client: Pick<IssuesClient, 'list' | 'onSeen' | 'deskOwnerOf' | 'onDeskOwners'>
  /** The daemon connected again: what was read is read again. */
  onConnected?(listener: () => void): IDisposable
  /** The agent (its slot) of a pane, or undefined (a shell, a note, nothing). */
  agentOf(paneId: string): string | undefined
  /** The focusable panel and the desk in sight now. */
  activePanel(): string | undefined
  activeDesk(): string | undefined
  /** Where the focus is changed: the panel in focus, the visible desk, an agent assigned to a pane. */
  onFocus(listener: () => void): IDisposable
  pick(spec: PickSpec<string>): Promise<string | undefined>
  openTab(issue: string): void
  /** Opens a pad on its side bar (the app's `ui.pads.open`). */
  openPad(padId: string): void
  setBadge(padId: string, badge: Badge | undefined): void
  /** The issue's pane, ready to be put in a view. */
  body(issue: string): OwnBody
}

const BADGE_PAD: Readonly<Record<OwnKind, string>> = { panel: TAB_ISSUE_PAD_ID, desk: DESK_ISSUE_PAD_ID }

/** What every view shares: the open issues (read when the first view is made), the events, and the badge of each pad. */
export class OwnPads {
  private readonly issues = new Map<string, Summary>()
  /** The same, as the list the rules read; made again only when an issue changed. */
  private list: Summary[] | undefined
  private readonly views = new Set<OwnPadView>()
  private subs: IDisposable[] = []
  private deskSub: IDisposable | undefined
  /** What came while the reading was out: newer than, or the same as, what it brings. */
  private readonly pending = new Map<string, Summary | undefined>()
  private loading = false
  private loaded = false
  /** Counts starts: a reading that comes after a stop is dropped. */
  private epoch = 0
  private again = false
  private readonly badged: Record<OwnKind, number | undefined> = { panel: undefined, desk: undefined }
  private readonly deps: OwnPadDeps

  constructor(deps: OwnPadDeps) { this.deps = deps }

  /**
   * A pick made for a view that does not exist yet (the pad was never opened on that panel or desk): the view made next for that key
   * takes it. One entry per kind is enough, since only the current panel or desk is ever put to; a newer put replaces it.
   */
  private readonly waiting: Partial<Record<OwnKind, { key: string; pick: OwnPick }>> = {}

  /** Whether there is a focused panel (or an active desk) to put an issue in. */
  canPut(kind: OwnKind): boolean { return (kind === 'panel' ? this.deps.activePanel() : this.deps.activeDesk()) !== undefined }

  /** Puts the issue in the pad of the CURRENT panel or desk and opens the pad so the person sees it. */
  put(kind: OwnKind, issue: string): void {
    const key = kind === 'panel' ? this.deps.activePanel() : this.deps.activeDesk()
    if (key === undefined) return
    const pick: OwnPick = { kind: 'chosen', id: issue }
    let view: OwnPadView | undefined
    for (const v of this.views) if (v.kind === kind && v.key === key) view = v
    if (view) view.put(pick)
    else this.waiting[kind] = { key, pick }
    this.deps.openPad(BADGE_PAD[kind])
  }

  /** What was put for this key before its view existed; taken once. */
  take(kind: OwnKind, key: string | undefined): OwnPick {
    const w = this.waiting[kind]
    if (!w || w.key !== key) return undefined
    delete this.waiting[kind]
    return w.pick
  }

  get ready(): boolean { return this.loaded }
  openIssues(): readonly Summary[] { return this.list ??= [...this.issues.values()] }

  attach(view: OwnPadView): void {
    this.views.add(view)
    if (this.views.size === 1) this.start()
    // The desk owners are asked for only by a desk view.
    if (view.kind === 'desk' && !this.deskSub) this.deskSub = this.deps.client.onDeskOwners(() => { this.changed() })
    this.updateBadges()
  }

  detach(view: OwnPadView): void {
    this.views.delete(view)
    if (this.views.size === 0) { this.stop(); return }
    if (!this.hasKind('desk')) { this.deskSub?.dispose(); this.deskSub = undefined }
    this.updateBadges()
  }

  /** The issue a view shows: its pick, else the rule. `key` is the panel's or the desk's id. */
  shown(kind: OwnKind, key: string | undefined, pick: OwnPick): Summary | undefined {
    const list = this.openIssues()
    const s = shownIssue(pick, list, () => {
      if (kind === 'panel') return ruleForPanel(list, key ? this.deps.agentOf(key) : undefined)
      return ruleForDesk(list, key, key ? this.deps.client.deskOwnerOf(key) : undefined)
    })
    return s ? this.issues.get(s.id) : undefined
  }

  /** Something that decides what is shown changed (an issue, the owners, the focus, a pick): every view and badge looks again. */
  changed(): void {
    if (!this.loaded) return
    for (const v of [...this.views]) v.refresh()
    this.updateBadges()
  }

  private hasKind(kind: OwnKind): boolean { for (const v of this.views) if (v.kind === kind) return true; return false }

  private start(): void {
    this.epoch++
    this.subs = [
      this.deps.client.onSeen((id, s) => { this.seen(id, s) }),
      this.deps.onFocus(() => { this.changed() }),
    ]
    if (this.deps.onConnected) this.subs.push(this.deps.onConnected(() => { this.loaded = false; void this.load() }))
    void this.load()
  }

  private stop(): void {
    this.epoch++
    for (const s of this.subs) s.dispose()
    this.subs = []
    this.deskSub?.dispose()
    this.deskSub = undefined
    this.issues.clear()
    this.list = undefined
    this.pending.clear()
    delete this.waiting.panel
    delete this.waiting.desk
    this.loading = false
    this.loaded = false
    for (const kind of ['panel', 'desk'] as const) if (this.badged[kind] !== undefined) { this.badged[kind] = undefined; this.deps.setBadge(BADGE_PAD[kind], undefined) }
  }

  /** The open issues, a page of 200 at a time (as the Issues pad reads them). */
  private async load(): Promise<void> {
    if (this.loading) { this.again = true; return }
    this.loading = true
    this.again = false
    const epoch = this.epoch
    try {
      const got: Summary[] = []
      let cursor: string | undefined
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = await this.deps.client.list({ limit: PAGE, ...(cursor ? { cursor } : {}) })
        got.push(...page.issues)
        cursor = page.next
        if (!cursor) break
      }
      if (epoch !== this.epoch) return
      this.issues.clear()
      for (const s of got) if (isOpenForPad(s) && s.stage !== 'closed') this.issues.set(s.id, s)
      for (const [id, s] of this.pending) this.apply(id, s)
      this.pending.clear()
      this.list = undefined
      this.loaded = true
    } catch {
      // No answer: the views stay blank until the daemon connects again.
      return
    } finally {
      if (epoch === this.epoch) {
        this.loading = false
        // Asked while this one was out, which may have been refused, or be of what was there before.
        if (this.again) void this.load()
      }
    }
    this.changed()
  }

  private seen(id: string, s: Summary | undefined): void {
    if (this.loading) { this.pending.set(id, s); return }
    if (!this.loaded) return
    this.apply(id, s)
    this.list = undefined
    this.changed()
  }

  private apply(id: string, s: Summary | undefined): void {
    if (!s || s.stage === 'closed' || !isOpenForPad(s)) { this.issues.delete(id); return }
    if (newerSummary(this.issues.get(id), s)) this.issues.set(id, s)
  }

  /** The badge of each pad: how many things wait for the person in the issue of the CURRENT view (the focused panel's, the visible desk's). */
  private updateBadges(): void {
    // Nothing is known before the first reading: no badge is set (and none is cleared) until then.
    if (!this.loaded) return
    for (const kind of ['panel', 'desk'] as const) {
      if (!this.hasKind(kind)) continue
      const key = kind === 'panel' ? this.deps.activePanel() : this.deps.activeDesk()
      let view: OwnPadView | undefined
      for (const v of this.views) if (v.kind === kind && key !== undefined && v.key === key) view = v
      const count = key !== undefined ? this.shown(kind, key, view?.pick)?.withYou ?? 0 : 0
      if (this.badged[kind] === count) continue
      this.badged[kind] = count
      this.deps.setBadge(BADGE_PAD[kind], count > 0 ? { count, attention: true, tooltip: plural(count, 'item espera por você', 'itens esperam por você') } : undefined)
    }
  }
}

interface Mounted { readonly id: string; readonly body: OwnBody; shown: boolean }

/** The view of one panel's or one desk's pad. */
export class OwnPadView implements PadView {
  readonly element: HTMLElement
  private readonly box: HTMLElement
  private empty: HTMLElement | undefined
  pick: OwnPick
  private visible = false
  private mounted: Mounted | undefined
  /** Panes of an issue that is no longer shown but whose draft is not sent: hidden, disposed when the draft goes. */
  private readonly parked: Mounted[] = []
  private hasIssue: boolean | undefined
  private disposed = false

  readonly kind: OwnKind
  private readonly host: PadHost
  private readonly pads: OwnPads
  private readonly deps: OwnPadDeps

  constructor(kind: OwnKind, host: PadHost, pads: OwnPads, deps: OwnPadDeps) {
    this.kind = kind
    this.host = host
    this.pads = pads
    this.deps = deps
    const saved = parseOwnPick(host.state)
    // Nothing saved here: a pick put for this panel/desk before the pad existed becomes the view's own (and is saved).
    const put = saved ? undefined : pads.take(kind, this.key)
    this.pick = saved ?? put
    this.element = document.createElement('div')
    this.element.className = 'op-view'
    this.element.tabIndex = -1
    this.box = document.createElement('div')
    this.box.className = 'op-box'
    this.element.append(this.box)
    pads.attach(this)
    if (put) host.persist()
  }

  /** Puts an issue here (from the issue's own ⋯). */
  put(pick: OwnPick): void { this.save(pick) }

  /** The panel's or the desk's id this view belongs to. */
  get key(): string | undefined { return this.kind === 'panel' ? this.host.panelId : this.host.deskId }

  focus(): void { this.element.focus({ preventScroll: true }) }

  serialize(): unknown { return this.pick }

  menu(): ContextMenuEntry[] {
    const issue = this.pads.shown(this.kind, this.key, this.pick)
    return ownMenu(issue !== undefined).map((r) => ({ id: r.id, icon: r.icon, label: r.label, run: () => { this.act(r.act, issue?.id) } }) as ContextMenuEntry)
  }

  setVisible(visible: boolean): void {
    if (this.disposed || visible === this.visible) return
    this.visible = visible
    if (visible) { this.render(); if (this.mounted) this.show(this.mounted) } else this.release()
  }

  /** The shared inputs changed. A hidden view does not redraw: it only lets go of a pane whose draft is gone. */
  refresh(): void {
    if (this.disposed) return
    if (this.visible) this.render(); else this.release()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.pads.detach(this)
    for (const m of [this.mounted, ...this.parked]) m?.body.dispose()
    this.mounted = undefined
    this.parked.length = 0
    this.element.remove()
  }

  private act(act: 'pick' | 'openTab' | 'remove', issue: string | undefined): void {
    if (act === 'pick') void this.choose()
    else if (act === 'openTab') { if (issue) this.deps.openTab(issue) }
    else this.save({ kind: 'emptied' })
  }

  private save(pick: OwnPick): void {
    this.pick = pick
    this.host.persist()
    // Every view looks again (this one included) and the badge follows the pick.
    this.pads.changed()
  }

  private async choose(): Promise<void> {
    const id = await this.deps.pick({ title: OWN_PAD.pick, placeholder: OWN_PAD.pickPlaceholder, emptyText: OWN_PAD.pickEmpty, items: ownPickItems(this.pads.openIssues(), hueOf) })
    if (id && !this.disposed) this.save({ kind: 'chosen', id })
  }

  private show(m: Mounted): void { if (!m.shown) { m.shown = true; m.body.setVisible(true) } }
  private hide(m: Mounted): void { if (m.shown) { m.shown = false; m.body.setVisible(false) } }

  /** Hidden: the panes with no draft are disposed; one with a draft stays, out of sight, until the draft is gone. */
  private release(): void {
    if (this.mounted) {
      if (this.mounted.body.hasDraft()) this.hide(this.mounted)
      else { this.mounted.body.dispose(); this.mounted = undefined }
    }
    this.sweep()
  }

  private sweep(): void {
    for (let i = this.parked.length - 1; i >= 0; i--) {
      const m = this.parked[i]!
      if (!m.body.hasDraft()) { m.body.dispose(); this.parked.splice(i, 1) }
    }
  }

  private render(): void {
    if (!this.pads.ready) return
    const issue = this.pads.shown(this.kind, this.key, this.pick)
    const has = issue !== undefined
    if (has !== this.hasIssue) { this.hasIssue = has; this.host.menuChanged() }
    this.sweep()
    if (this.mounted?.id !== issue?.id) {
      const old = this.mounted
      this.mounted = undefined
      if (old) {
        // The shown issue changed under a pane: its unsent text is not thrown away.
        if (old.body.hasDraft()) { this.hide(old); old.body.element.hidden = true; this.parked.push(old) } else old.body.dispose()
      }
      if (issue) {
        const body = this.deps.body(issue.id)
        this.box.append(body.element)
        this.mounted = { id: issue.id, body, shown: false }
      }
    }
    if (this.mounted) this.show(this.mounted)
    this.emptyState(!issue)
  }

  /** "Nenhuma issue nesta prancheta." and the way to pick one; built when first needed. */
  private emptyState(on: boolean): void {
    if (!this.empty) {
      if (!on) return
      const box = document.createElement('div')
      box.className = 'op-empty'
      const text = document.createElement('p')
      text.textContent = OWN_PAD.empty
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'op-choose'
      button.textContent = OWN_PAD.choose
      button.addEventListener('click', () => { void this.choose() })
      box.append(text, button)
      this.empty = box
      this.element.append(box)
    }
    this.empty.hidden = !on
  }
}
