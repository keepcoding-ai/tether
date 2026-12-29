// The fixed right end of a pane's tab strip (dockview `createRightHeaderActionComponent`, one per group):
// "+" (a new empty tab in this group, the chooser inside it), "+N" (the tabs that do not fit), the status-bar
// toggle and "⋯" (the pane menu). They act on the group's active panel and never move: the tab list shrinks to its left.
//
// Overflow is measured here, not by dockview's own list (`disableTabsOverflowList`): the native one counts the
// tabs scrolled out of a scrolling strip, so which tabs hide follows the scroll position, not use. Here the
// strip never scrolls: tabs keep the width of what they show, the one used longest ago is hidden
// (`.tab-hidden` on dockview's `.dv-tab`) until the rest fits, and picking one in the "+N" moves it (`moveTo`,
// saved with the layout) into the place of the visible tab used longest ago. The active tab left alone gets
// `.tab-alone`: only then may its title shrink (styles.css). Rules in tab-strip-rules.ts.
//
// In a pad that holds panes (`TabStripHost.pad`, frames-pad.ts) the strip is the pad's bar: it wears the pad header's
// look (`.pad-head.pad-tabs`), the tabs stand where the other pads show their name, and its end is the pad's: the
// pane's pins, the pad's own group pinned by the app, one "⋯" (the pane's menu, with the pad's rows in a submenu) and
// the X that closes the pad. There the room is shared by another rule (pad-tabs-rules.ts): the tabs shrink, the pins give
// way, and only then tabs leave to the "+N", from the end to the start; one read of the widths and one write per pass,
// and no pass at all while the pad is out of view.
//
// The board's pins (`TabStripHost.board`, a desk's or the drawer's strips, never a pad's): collapse and maximize stand right
// before the "⋯" (boards.ts does the work; desk.ts boardAct). A collapsed board's strip shows only the active tab, the
// rest in the "+N", a short line of what asks for attention, and its whole end; a click on it opens the board, and its
// strip is underlined when a pane in it asks for attention. A double click on the strip's empty space maximizes the board
// (or restores the desk).
import type { IDockviewGroupPanel, IDockviewPanel, IGroupHeaderProps, IHeaderActionsRenderer } from 'dockview-core'
import { barStats, createActionBar, type ActionBar } from './action-bar.ts'
import type { Pin } from '../shared/actions/index.ts'
import type { ContextMenuEntry, ContextMenuItem, ContextMenuRow } from './ext-api.ts'
import { withoutRows } from './bar-menu-rows.ts'
import { headItemNode, type PlacedHeadItem } from './door/tab-emblem-rules.ts'
import { icon, ICON_NAMES, type IconName } from './icons.ts'
import { detailsLabel, detailsOpen } from './pane-details.ts'
import { shortcutHint } from './shortcuts.ts'
import { PEEK_HEADER_ICON, PEEK_HEADER_ID, PEEK_HEADER_LABEL, PEEK_HEADER_TIP } from './peek-header-rules.ts'
import { PAD_TAB_MIN, padPinsRoom, padTabsPlan, type PadTabsPlan } from './pad-tabs-rules.ts'
import { aloneTab, fitTabs, hiddenTabs, pickIndex, touchTab } from './tab-strip-rules.ts'
import { boardViewOf, onBoardChange } from './boards.ts'
import type { BoardAct } from './desk.ts'
import { groupViewOf, onGroupViewChange, setTabsDirection } from './group-views.ts'
import { offers } from './afar-offer.ts'
import { accordionPlan, GROUP_VIEW_CHOICES, GROUP_VIEW_LABEL, panesCount, stripView, viewOwner, type GroupView } from './group-view-rules.ts'

/** One hidden tab as the "+N" lists it. */
export interface HiddenTab { id: string; icon: IconName; label: string; attention: boolean; busy?: boolean }

export interface TabStripHost {
  /** What the "+N" shows for a pane: agent icon, title, attention. */
  describe(id: string): { icon: IconName; label: string; attention: boolean; busy?: boolean }
  /** The "+N" list at (x, y); `pick` brings one back. `opener` is the "+N" button (aria-expanded, focus return). */
  showHidden(x: number, y: number, tabs: HiddenTab[], pick: (id: string) => void, opener: HTMLElement): void
  /** Whether the pane is hibernated: it leaves the strip for the moon menu (unless it is the active tab). */
  isAsleep(id: string): boolean
  /** The moon menu at (x, y): one entry per hibernated tab; `wake` wakes it and makes it active. */
  showAsleep(x: number, y: number, tabs: HiddenTab[], wake: (id: string) => void, opener: HTMLElement): void
  /**
   * "⋯": the pane menu (the same one as a right-click on the tab). `opener` is the "⋯" button. `rows`: the rows of a
   * pinned group instead. `lead`: rows of the strip itself that go first in the whole menu (the "+" that left a pad's bar).
   */
  paneMenu(id: string, x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[], lead?: ContextMenuRow[], preset?: readonly Pin[]): void
  /** The pane's whole menu as rows, without their pins (the header's bar shows only what the person pinned, besides its own two). */
  paneEntries(id: string): ContextMenuEntry[]
  toggleDetails(id: string): void
  /** The pane's folded request (pane-requests.ts) as a chip before the bar; undefined: none. A click unfolds it (`keyboard`: and gives it the keyboard). */
  requestChip?(id: string): { text: string; title: string } | undefined
  openRequest?(id: string, keyboard: boolean): void
  /** The pane's pinned head items (`PaneHeadItem.pinned`), drawn before the bar: they stay in sight with the status bar folded. */
  pinnedHeads?(id: string): readonly PlacedHeadItem[]
  /** The "+": an empty pane as a new tab beside `activeId` (the group's active pane), origin `add`. */
  addTab(activeId: string): void
  /** Whether the pane is a markdown note (the button that opens its preview beside it shows only then). */
  canPreview(id: string): boolean
  /** The button: the pane's markdown preview to its side (VS Code's editor-title button). */
  previewSide(id: string): void
  /** The ⤢ "Espiar" of every pane's header (peek-header-rules.ts): whether the pane gets one, and what it does. Absent = none. */
  peek?: { offered(id: string): boolean; open(id: string): void; hint?: string }
  /** An extension's face toggle for the pane (`PaneFace.toggle`), an icon of the header after "Espiar". Absent = none. */
  faceToggle?(id: string): ContextMenuItem | undefined
  /** The strip is the bar of a pad that holds panes: see the head of this file. */
  pad?: PadBarHost
  /** The board's pins (collapse, maximize): a desk's or the drawer's strip; never with `pad`. */
  board?: BoardHost
}

/** What the board's pins act through. */
export interface BoardHost {
  /** Acts on the board of group `groupId` of the dockview `dockId` (desk.ts boardAct). */
  act(dockId: string, groupId: string, act: BoardAct): void
  /** The short line a collapsed board shows of what its panes ask (none: only the tab). */
  peek(ids: readonly string[]): string | undefined
  /** How group `groupId` of dockview `dockId` shows its panes; `view` sets it first (desk.ts groupView). */
  view(dockId: string, groupId: string, view?: GroupView): GroupView | undefined
}

/** The titles of the board's pins. */
export const BOARD_COLLAPSE_LABEL = 'Recolher quadro'
export const BOARD_EXPAND_LABEL = 'Expandir quadro'
export const BOARD_MAXIMIZE_LABEL = 'Maximizar quadro'
export const BOARD_RESTORE_LABEL = 'Restaurar a mesa'

/** What a pad gives the strip that is its bar. */
export interface PadBarHost {
  /** The pad's own rows as one group named for it (its icon, its title), which the app pins; none while the pad has no row. */
  group(): ContextMenuItem | undefined
  /** Calls `changed` when the pad's mode flips (its dock row, inside the group, shows another face); returns the dispose. */
  onModeChange?(changed: () => void): () => void
  /** The X: closes the pad. */
  close(): void
  /** How group `groupId` of the pad's dockview `dockId` shows its panes; `view` sets it first (desk.ts groupView). */
  view?(dockId: string, groupId: string, view?: GroupView): GroupView | undefined
}

/** The title of the X of a pad's bar. */
export const PAD_CLOSE_LABEL = 'Fechar a prancheta'
/** The id of the "+" as a row of the "⋯", while it is out of a pad's bar. */
const ADD_TAB_ID = 'pane.new-tab'
/** A group's element: the public type hides it, the group class carries it (the board classes live there). */
const groupElement = (g: unknown): HTMLElement | undefined => (g as { element?: HTMLElement } | undefined)?.element
/** The side margin of the "+", the "+N" and the moon (styles.css .tab-more, .tab-act.add). */
const BUTTON_MARGIN = 2

/** The title of the "+" button (the chord follows). */
export const ADD_TAB_LABEL = 'Nova aba'

/** The surface of the header's action bar. */
export const PANE_HEADER_SURFACE = 'pane-header'
const PREVIEW_SIDE_ID = 'note.open-preview-side'
const DETAILS_ID = 'pane.details'

/** The title of the preview button. */
export const PREVIEW_SIDE_LABEL = 'Abrir prévia ao lado'

/** The title of the "⋯" button. */
export const PANE_MENU_LABEL = 'Menu do painel'

const isIconName = (name: string): name is IconName => (ICON_NAMES as readonly string[]).includes(name)

/** The strips on screen, for `remeasureTabStrips`. */
const strips = new Set<TabStripActions>()

/** Every strip measures again: a rule outside them changed the tabs' width (the × shown or hidden), which none observes. */
export function remeasureTabStrips(): void {
  for (const s of strips) s.schedule()
}

/**
 * The header bars read again what their key covers (the face toggle of an extension registered or dropped, the slots listed):
 * each bar refreshes only when its key differs, and a bar out of view only marks itself stale.
 */
export function repaintStripBars(): void {
  for (const s of strips) s.repaintBar()
}

/** The panes' folded requests changed: each strip reads its active pane's and writes only what differs. */
export function repaintRequestChips(): void {
  for (const s of strips) s.paintRequest()
}

/** The head items of a pane changed: only the strips where it is the active pane look. */
export function repaintPinnedHeads(paneId: string): void {
  for (const s of strips) s.paintHeads(paneId)
}

/** A pad came into view: the strips in it that skipped a pass while it was out pay it now. */
export function remeasureTabStripsIn(root: HTMLElement): void {
  for (const s of strips) if (s.owes && root.contains(s.element)) s.schedule()
}

export class TabStripActions implements IHeaderActionsRenderer {
  readonly element: HTMLElement
  private readonly add: HTMLButtonElement
  private readonly more: HTMLButtonElement
  /** The moon: the hibernated tabs, out of the strip (the same as the desk capsule's moon). */
  private readonly sleep: HTMLButtonElement
  private readonly sleepCount = document.createTextNode('')
  private asleep: string[] = []
  /** The action bar of the header: the preview and status-bar buttons, then the "⋮" (the pane's menu). */
  private readonly bar: ActionBar
  /** The active pane's folded request, made by the first one. */
  private request: HTMLButtonElement | undefined
  private requestKey = ''
  private heads: HTMLElement | undefined
  private headItems: readonly PlacedHeadItem['item'][] = []
  /** What the bar last drew (it is redrawn only when one of them changes). */
  private barKey = ''
  private group: IDockviewGroupPanel | undefined
  /** Use stamps of this group's tabs (session only). */
  private readonly used = new Map<string, number>()
  private hidden: string[] = []
  private disposers: Array<() => void> = []
  private paramsSub: (() => void) | undefined
  private frame = 0
  /** The "+N" count: one text node whose data changes, so a re-measure with the same count writes nothing. */
  private readonly moreCount = document.createTextNode('')
  private moreDot: HTMLElement | undefined
  private observer: MutationObserver | undefined
  // ---- a pad's bar (host.pad) ----
  /** The room the pins may take, as the last pass shared it (action-bar.ts `room`). */
  private pinsRoom = Number.POSITIVE_INFINITY
  /** A pass was skipped out of view. */
  private owed = false
  /** The "+" is out of the bar: a row of the "⋯". */
  private plusOut = false
  /** The widths of the "+" and the "+N", margins included: read while each shows, a guess until then. */
  private plusWidth = 30
  private moreWidth = 40
  /** What the last pass read and what it planned: the same reading gives the same plan, with no fit of the bar. */
  private padKey = ''
  private padPlan: PadTabsPlan | undefined
  /** Counts the bar's redraws (new buttons: the pins must be fitted again). */
  private barGen = 0
  // ---- the board (host.board) ----
  private readonly boardCollapse: HTMLButtonElement | undefined
  private readonly boardMax: HTMLButtonElement | undefined
  /** The thin rule between the strip's other pins and the board's pair (only where the pair exists). */
  private readonly boardSep: HTMLElement | undefined
  /** The short line of a collapsed board. */
  private readonly peekLine: HTMLElement | undefined
  private readonly peekText = document.createTextNode('')
  /** What the pins last showed. */
  private boardKey = ''
  private dockId = ''
  // ---- the accordion (group-views.ts) ----
  /** The count on a vertical accordion's bar ("6 painéis"); hidden by styles.css in the other views. */
  private readonly accCount: HTMLElement
  private readonly accCountText = document.createTextNode('')
  /** What the last accordion pass wrote ('' while the group shows tabs). */
  private accKey = ''
  /** The elements the last pass placed, to clear when the group goes back to tabs. */
  private accPlaced: HTMLElement[] = []

  private readonly host: TabStripHost

  constructor(host: TabStripHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'tab-actions'
    this.add = document.createElement('button')
    this.add.className = 'tab-act add'; this.add.dataset.action = 'add-tab'; this.add.type = 'button'
    const addTitle = `${ADD_TAB_LABEL} (${shortcutHint('pane.new-tab')})`
    this.add.title = addTitle; this.add.setAttribute('aria-label', ADD_TAB_LABEL)
    this.add.append(icon('plus'))
    if (!offers(ADD_TAB_ID)) this.add.style.display = 'none' // `hidden` is the fit's
    this.more = document.createElement('button')
    this.more.className = 'tab-more'; this.more.dataset.action = 'more'; this.more.hidden = true
    this.more.type = 'button'; this.more.setAttribute('aria-haspopup', 'menu'); this.more.setAttribute('aria-expanded', 'false')
    this.more.append(this.moreCount)
    this.sleep = document.createElement('button')
    this.sleep.className = 'tab-more tab-sleep'; this.sleep.dataset.action = 'asleep'; this.sleep.hidden = true
    this.sleep.type = 'button'; this.sleep.setAttribute('aria-haspopup', 'menu'); this.sleep.setAttribute('aria-expanded', 'false')
    this.sleep.append(icon('moon'), this.sleepCount)
    if (host.board) {
      const pin = (action: string): HTMLButtonElement => {
        const b = document.createElement('button')
        b.type = 'button'; b.className = 'ab-act tab-act board-pin'; b.dataset.action = action
        b.addEventListener('click', ev => { ev.stopPropagation(); this.boardAct(action === 'board-collapse' ? 'toggle-collapse' : 'toggle-maximize') })
        return b
      }
      this.boardCollapse = pin('board-collapse')
      this.boardMax = pin('board-maximize')
      this.boardSep = document.createElement('span')
      this.boardSep.className = 'board-sep'
      this.boardSep.setAttribute('aria-hidden', 'true')
      this.peekLine = document.createElement('span')
      this.peekLine.className = 'board-peek'
      this.peekLine.hidden = true
      this.peekLine.append(this.peekText)
    }
    this.accCount = document.createElement('span')
    this.accCount.className = 'acc-count'
    this.accCount.append(this.accCountText)
    this.bar = createActionBar({
      entries: () => this.barEntries(),
      label: 'Ações do painel',
      surface: { id: PANE_HEADER_SURFACE, label: 'Cabeçalho do painel' },
      moreLabel: PANE_MENU_LABEL,
      // In a pad the "⋯" is the pad's too: the same pair, rule before it included, as every pad's bar (styles.css .pad-more).
      moreClass: host.pad ? 'tab-act pad-more' : 'tab-act',
      actions: { 'note.open-preview-side': 'md-preview-side', 'pane.details': 'status-bar', [PEEK_HEADER_ID]: 'peek' },
      ...(this.boardCollapse && this.boardMax && this.boardSep ? { beforeMore: [this.boardSep, this.boardCollapse, this.boardMax] } : {}),
      openMenu: (x, y, opener, rows) => {
        const id = this.activeId()
        if (!id) return
        const lead = rows ? [] : this.leadRows(id)
        // The menu lists the pane's whole menu, the bar its own rows: the menu's preset is the bar's (nothing lit that is not drawn).
        this.host.paneMenu(id, x, y, opener, rows, lead.length ? lead : undefined, this.bar.preset())
      },
      ...(host.pad ? {
        room: () => this.pinsRoom,
        // The pad's rows change with no redraw of the bar (the side it is on, its view's state): read when the group opens.
        groupRows: (id: string) => { const g = this.host.pad?.group(); return g && g.id === id ? [...(g.children ?? [])] : undefined },
        onRefresh: () => { this.barGen++; this.schedule() },
      } : {}),
    })
    const more = this.bar.element.querySelector<HTMLButtonElement>('.ab-more')
    if (more) {
      more.dataset.action = 'pane-menu'
      more.addEventListener('keydown', ev => { if (ev.key === 'ArrowDown') { ev.preventDefault(); more.click() } })
    }
    this.element.append(this.bar.element)
    const pad = host.pad
    // The pad's dock row is one of its group's pins: a flip of its mode draws the bar again (when in view, else when next seen).
    if (pad?.onModeChange) this.disposers.push(pad.onModeChange(() => this.bar.changed()))
    if (pad) {
      const close = document.createElement('button')
      close.className = 'ib pad-close'; close.type = 'button'; close.title = PAD_CLOSE_LABEL; close.setAttribute('aria-label', PAD_CLOSE_LABEL)
      close.append(icon('x'))
      close.addEventListener('click', ev => { ev.stopPropagation(); pad.close() })
      this.element.append(close)
    }
    // The "+N" is not one of the actions: it lives in the tab row right after the last visible tab (placed by measure).
    this.more.addEventListener('pointerdown', ev => ev.stopPropagation())
    this.sleep.addEventListener('pointerdown', ev => ev.stopPropagation())
    this.sleep.addEventListener('click', ev => { ev.stopPropagation(); this.openAsleep() })
    this.sleep.addEventListener('keydown', ev => { if (ev.key === 'ArrowDown') { ev.preventDefault(); this.openAsleep() } })
    // The "+" sits outside .tab-actions (right after the "+N"), so it needs its own guard against dockview's group drag.
    this.add.addEventListener('pointerdown', ev => ev.stopPropagation())
    // Buttons, not drag handles: dockview must not start a group drag from here.
    this.element.addEventListener('pointerdown', ev => ev.stopPropagation())
    this.add.addEventListener('click', ev => { ev.stopPropagation(); const id = this.activeId(); if (id) this.host.addTab(id) })
    this.more.addEventListener('click', ev => { ev.stopPropagation(); this.openHidden() })
    this.more.addEventListener('keydown', ev => { if (ev.key === 'ArrowDown') { ev.preventDefault(); this.openHidden() } })
  }

  /** The header's rows: the two buttons, then the pane's menu (its pins left to the person's marks). */
  private barEntries(): ContextMenuEntry[] {
    const id = this.activeId()
    const open = detailsOpen(this.group?.activePanel?.params)
    const own: ContextMenuEntry[] = []
    if (id && this.host.canPreview(id)) own.push({ id: PREVIEW_SIDE_ID, icon: 'square-split-horizontal', label: PREVIEW_SIDE_LABEL, pin: 'icon', run: () => this.host.previewSide(id) })
    if (id) own.push({ id: DETAILS_ID, icon: 'rows', label: detailsLabel(open), hint: shortcutHint('pane.details'), checked: open, pin: 'icon', run: () => this.host.toggleDetails(id) })
    const peek = this.host.peek
    if (id && peek?.offered(id)) own.push({ id: PEEK_HEADER_ID, icon: PEEK_HEADER_ICON, label: PEEK_HEADER_LABEL, tip: PEEK_HEADER_TIP, ...(peek.hint ? { hint: peek.hint } : {}), pin: 'icon', run: () => peek.open(id) })
    const face = id ? this.host.faceToggle?.(id) : undefined
    if (face) own.push({ ...face, pin: 'icon' })
    if (!id) return own
    // A pad's bar: the pad's own group after the pane's rows, pinned by the app (the row's `pin`); it says which pad this is.
    const group = this.host.pad?.group()
    // The rows that lead the "⋯" are rows of the bar too: what the "⋯" lists it can pin, and the bar draws every pin it offers.
    const lead = this.leadRows(id).filter((r): r is ContextMenuEntry => typeof r === 'string' || !('heading' in r))
    return [...own, 'sep', ...(lead.length ? [...lead, 'sep' as const] : []), ...withoutRows(this.host.paneEntries(id), new Set([PREVIEW_SIDE_ID, DETAILS_ID, PEEK_HEADER_ID, ...(face?.id ? [face.id] : [])])), ...(group ? ['sep' as const, group] : [])]
  }

  /** The rows that lead the whole "⋯": the board's two (the same acts as its fixed buttons), the group's view, then the "+" that left a pad's bar. */
  private leadRows(id: string): ContextMenuRow[] {
    // Below 700 px (narrow.ts) one board takes the whole room: there is nothing to collapse, to maximize or to lay out.
    const lead: ContextMenuRow[] = document.body.classList.contains('nw') ? [] : [...this.boardRows(), ...this.viewRows()]
    if (this.plusOut) lead.push({ id: ADD_TAB_ID, icon: 'plus', label: ADD_TAB_LABEL, hint: shortcutHint('pane.new-tab'), run: () => this.host.addTab(id) })
    return lead
  }

  init(params: IGroupHeaderProps): void {
    this.group = params.group
    this.dockId = params.containerApi.id
    strips.add(this)
    if (this.host.board) {
      this.disposers.push(onBoardChange(groupElement(params.group)!, () => { this.paintBoard(); this.measure() }))
      this.paintBoard()
    }
    // A pad takes the view too (an accordion), but not the board's pins: it neither collapses nor maximizes.
    if (this.host.board || this.host.pad?.view) this.disposers.push(onGroupViewChange(groupElement(params.group)!, () => { this.bar.changed(); this.measure() }))
    const g = params.api
    const active = (): void => {
      const p = this.group?.activePanel
      if (p) touchTab(this.used, p.id)
      this.watchParams(p)
      this.paintToggle()
      this.measure()
    }
    this.disposers.push(g.onDidActivePanelChange(active).dispose)
    this.disposers.push(params.containerApi.onDidRemovePanel(p => { this.used.delete(p.id); this.schedule() }).dispose)
    active()
    // Tabs added, removed, reordered or retitled, and attention changes: measure again. Only these are
    // observed (not `class`), so hiding a tab does not trigger a new pass. The strip's own buttons live inside
    // the observed header: what measuring writes there is dropped (here and by `takeRecords` in measure), or
    // every pass would schedule the next one.
    // An accordion measures nothing: its pass is only writes, so it runs at once (a bar moved stands in its new place in
    // the same frame) instead of waiting for the next one.
    const mo = new MutationObserver(records => { if (records.some(r => !this.ownMutation(r))) { if (this.accKey) this.measure(); else this.schedule() } })
    this.observer = mo
    const ro = new ResizeObserver(() => this.schedule())
    queueMicrotask(() => {
      const head = this.header()
      if (!head) return
      mo.observe(head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-attention', 'data-mark', 'data-slot', 'data-glyph'] })
      ro.observe(head)
      if (this.host.board) this.watchBoardGestures(head)
      this.measure()
    })
    this.disposers.push(() => mo.disconnect(), () => ro.disconnect())
  }

  /** The board's gestures on the strip: a click opens a collapsed board; a double click on the empty space maximizes or restores. */
  private watchBoardGestures(head: HTMLElement): void {
    const onButton = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest('button, .tab-actions, .tab-more')
    const click = (ev: MouseEvent): void => {
      if (ev.defaultPrevented || ev.button !== 0 || onButton(ev.target)) return
      if (boardViewOf(groupElement(this.group)).collapsed) this.boardAct('expand')
    }
    const dblclick = (ev: MouseEvent): void => {
      if (ev.defaultPrevented || onButton(ev.target) || (ev.target instanceof Element && ev.target.closest('.dv-tab'))) return
      if (boardViewOf(groupElement(this.group)).rail) return
      ev.preventDefault()
      this.boardAct('toggle-maximize')
    }
    head.addEventListener('click', click)
    head.addEventListener('dblclick', dblclick)
    this.disposers.push(() => { head.removeEventListener('click', click); head.removeEventListener('dblclick', dblclick) })
  }

  /** The board's rows of the "⋯": collapse or expand (not while maximized), maximize or restore. None without a board. */
  private boardRows(): ContextMenuRow[] {
    if (!this.host.board) return []
    const v = boardViewOf(groupElement(this.group))
    const rows: ContextMenuRow[] = []
    if (!v.maximized) rows.push({ id: 'frame.toggle-collapse', icon: v.collapsed ? 'caret-down' : 'caret-up', label: v.collapsed ? BOARD_EXPAND_LABEL : BOARD_COLLAPSE_LABEL, run: () => this.boardAct('toggle-collapse') })
    rows.push({ id: 'frame.toggle-maximize', icon: v.maximized ? 'corners-in' : 'corners-out', label: v.maximized ? BOARD_RESTORE_LABEL : BOARD_MAXIMIZE_LABEL, run: () => this.boardAct('toggle-maximize') })
    return rows
  }

  /** "Mostrar painéis como": tabs, a vertical or a horizontal accordion, the group's own choice (a desk's or the drawer's strip only). */
  private viewRows(): ContextMenuRow[] {
    const g = this.group
    const owner = viewOwner(this.host)
    if (!g || !owner) return []
    const now = groupViewOf(groupElement(g))
    const children: ContextMenuEntry[] = GROUP_VIEW_CHOICES.map(c => ({
      id: c.id, icon: c.view === 'tabs' ? 'tabs' : c.view === 'vertical' ? 'rows' : 'columns', label: c.label,
      checked: now === c.view, radio: true, run: () => { owner.view?.(this.dockId, g.id, c.view) },
    }))
    return [{ id: 'group.view', icon: 'rows', label: GROUP_VIEW_LABEL, run: () => {}, children }]
  }

  private boardAct(act: BoardAct): void {
    const g = this.group
    if (g && this.host.board) this.host.board.act(this.dockId, g.id, act)
  }

  /** The two pins as the board is: collapse or expand (hidden while maximized), maximize or restore. Writes only what changed. */
  private paintBoard(): void {
    const col = this.boardCollapse
    const max = this.boardMax
    if (!col || !max) return
    const v = boardViewOf(groupElement(this.group))
    const key = `${v.collapsed}|${v.maximized}`
    if (key === this.boardKey) return
    this.boardKey = key
    // The board's rows lead the "⋯", and a pin of one draws them as they are now (icon and label): the bar is stale.
    this.bar.changed()
    const colLabel = v.collapsed ? BOARD_EXPAND_LABEL : BOARD_COLLAPSE_LABEL
    col.replaceChildren(icon(v.collapsed ? 'caret-down' : 'caret-up'))
    col.title = colLabel; col.setAttribute('aria-label', colLabel)
    col.hidden = v.maximized
    const maxLabel = v.maximized ? BOARD_RESTORE_LABEL : BOARD_MAXIMIZE_LABEL
    max.replaceChildren(icon(v.maximized ? 'corners-in' : 'corners-out'))
    max.title = maxLabel; max.setAttribute('aria-label', maxLabel)
  }

  /** The hidden tabs (for tests and the "+N"). */
  hiddenIds(): readonly string[] { return this.hidden }

  /** A pass was skipped while the strip was out of view (remeasureTabStripsIn). */
  get owes(): boolean { return this.owed }

  private activeId(): string | undefined { return this.group?.activePanel?.id }

  private header(): HTMLElement | null { return this.element.closest<HTMLElement>('.dv-tabs-and-actions-container') }

  private watchParams(p: IDockviewPanel | undefined): void {
    this.paramsSub?.()
    this.paramsSub = p ? p.api.onDidParametersChange(() => this.paintToggle()).dispose : undefined
  }

  repaintBar(): void { if (this.group) this.paintToggle() }

  /** The chip of the active pane's folded request; the tabs give it the room. */
  paintRequest(): void {
    const id = this.activeId()
    const chip = id ? this.host.requestChip?.(id) : undefined
    const key = chip ? JSON.stringify(chip) : ''
    if (key === this.requestKey) return
    this.requestKey = key
    if (!this.request) {
      const b = document.createElement('button')
      b.type = 'button'; b.dataset.action = 'pane-request'
      b.setAttribute('aria-expanded', 'false')
      b.addEventListener('click', ev => { ev.stopPropagation(); const at = this.activeId(); if (at) this.host.openRequest?.(at, ev.detail === 0) })
      this.request = b
      this.element.prepend(b)
    }
    this.request.hidden = !chip
    if (chip) {
      this.request.className = 'req-chip'
      this.request.textContent = chip.text
      this.request.title = chip.title
      this.request.setAttribute('aria-label', `${chip.text}. ${chip.title}`)
    }
    this.schedule()
  }

  /** The active pane's pinned head items; `changed`: only if that pane is the active one. */
  paintHeads(changed?: string): void {
    const id = this.activeId()
    if (changed !== undefined && changed !== id) return
    const items = (id && this.host.pinnedHeads?.(id)) || []
    // The board keeps an item's object until it changes, its click included.
    if (items.length === this.headItems.length && items.every((p, i) => p.item === this.headItems[i])) return
    this.headItems = items.map(p => p.item)
    if (!this.heads) {
      this.heads = document.createElement('span')
      this.heads.className = 'tab-heads'
      this.bar.element.before(this.heads)
    }
    this.heads.hidden = items.length === 0
    this.heads.replaceChildren(...items.map(p => headItemNode(p, name => (isIconName(name) ? icon(name) : undefined))))
    this.schedule()
  }

  private paintToggle(): void {
    this.paintRequest()
    this.paintHeads()
    const p = this.group?.activePanel
    this.element.hidden = !p
    // The bar changes with the pane (its preview button), the status bar's state, the face it shows, and the pane's menu rows.
    const key = `${p?.id ?? ''}|${p && this.host.canPreview(p.id)}|${p && this.host.peek?.offered(p.id)}|${detailsOpen(p?.params)}|${p ? this.host.faceToggle?.(p.id)?.id ?? '' : ''}`
    if (key !== this.barKey) { this.barKey = key; this.bar.refresh() }
  }

  /** Whether a mutation record is this strip's own doing: inside its buttons, or the placing of "+N" and "+". */
  private ownMutation(r: MutationRecord): boolean {
    const own = (n: Node): boolean => this.more.contains(n) || this.sleep.contains(n) || this.add.contains(n) || this.element.contains(n) || !!this.peekLine?.contains(n) || this.accCount.contains(n)
    if (own(r.target)) return true
    if (r.type !== 'childList') return false
    for (const n of r.addedNodes) if (!own(n)) return false
    for (const n of r.removedNodes) if (!own(n)) return false
    return true
  }

  /** Measures on the next frame, once however many ask. */
  schedule(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.measure() })
  }

  /** The strip's tabs in their DOM order, by panel id. */
  private tabs(head: HTMLElement): Map<string, HTMLElement> {
    const m = new Map<string, HTMLElement>()
    for (const el of head.querySelectorAll<HTMLElement>('.dv-tabs-container > .dv-tab')) {
      const id = el.querySelector<HTMLElement>('[data-slot]')?.dataset.slot
      if (id) m.set(id, el)
    }
    return m
  }

  private measure(): void {
    const head = this.header()
    const list = head?.querySelector<HTMLElement>('.dv-tabs-container')
    if (!head || !list) return
    const pad = this.host.pad !== undefined
    // A pad's bar: the strip wears the pad header's look (styles.css .pad-head.pad-tabs).
    if (pad && !head.classList.contains('pad-tabs')) head.classList.add('pad-head', 'pad-tabs')
    // Right after the tabs, before dockview's void and the actions: the "+N" and the "+" read as the end of the tab row.
    // dockview may wrap the tab list in a scroller (.dv-scrollable): the "+N" goes after the wrapper, never inside it.
    const row = list.parentElement?.classList.contains('dv-scrollable') ? list.parentElement : list
    if (this.more.previousElementSibling !== row || this.sleep.previousElementSibling !== this.more || this.add.previousElementSibling !== this.sleep) row.after(this.more, this.sleep, this.add)
    if (this.peekLine && this.peekLine.previousElementSibling !== this.add) this.add.after(this.peekLine)
    if ((this.host.board || this.host.pad?.view) && this.accCount.previousElementSibling !== (this.peekLine ?? this.add)) (this.peekLine ?? this.add).after(this.accCount)
    const els = this.tabs(head)
    // Hibernated tabs leave the strip for the moon (the active one always shows); the rest share the room.
    const active = this.activeId()
    this.asleep = [...els.keys()].filter(id => id !== active && this.host.isAsleep(id))
    const sleeping = new Set(this.asleep)
    const order = [...els.keys()].filter(id => !sleeping.has(id))
    // Writes only what changed. The tabs shown and the one that may shrink change together, before anything is
    // measured: a tab still allowed to shrink beside another would say they fit too soon.
    const apply = (vis: readonly string[], alone = aloneTab(vis, active)): void => {
      const v = new Set(vis)
      for (const [id, el] of els) {
        const hide = !v.has(id) || sleeping.has(id)
        if (el.classList.contains('tab-hidden') !== hide) el.classList.toggle('tab-hidden', hide)
        if (el.classList.contains('tab-alone') !== (id === alone)) el.classList.toggle('tab-alone', id === alone)
      }
      const none = vis.length === order.length
      if (this.more.hidden !== none) this.more.hidden = none
      const count = `+${order.length - vis.length}`
      if (this.moreCount.data !== count) this.moreCount.data = count
    }
    // The trial passes show and hide the "+N" (its width changes the room); a hidden element loses the focus, so a
    // keyboard user sitting on it would be thrown to <body> by any re-measure. Put it back when it is still there.
    const hadFocus = document.activeElement === this.more
    let vis: readonly string[]
    const groupEl = groupElement(this.group)
    const view = stripView(groupViewOf(groupEl), { board: !!this.host.board, pad: !!this.host.pad?.view }, !!this.host.board && boardViewOf(groupEl).collapsed)
    if (view !== 'tabs') {
      // An accordion: every pane awake has its bar, in the group's order; nothing to measure, no "+N".
      vis = order
      apply(vis, '')
      // A pad's "+" stays in its bar (the accordion has room for it); never in the "⋯".
      if (pad) { if (this.add.hidden) this.add.hidden = false; this.plusOut = false }
    } else if (pad) {
      const guessed = this.more.hidden
      const plan = this.planPad(head, order, active)
      // Out of view: what the strip showed stays until the pad is seen again.
      if (!plan) { this.observer?.takeRecords(); return }
      vis = plan.visible
      apply(vis, plan.activeShrinks ? vis[0] : undefined)
      if (this.add.hidden === plan.plus) this.add.hidden = !plan.plus
      if (this.plusOut === plan.plus) { this.plusOut = !plan.plus; queueMicrotask(() => this.bar.changed()) }
      // The "+N" shows for the first time: this pass counted a guess of its width; the next one reads it.
      if (guessed && !this.more.hidden) this.schedule()
    } else if (this.host.board && boardViewOf(groupElement(this.group)).collapsed) {
      // A collapsed board: its active tab alone, the others in the "+N"; nothing to measure.
      vis = active && order.includes(active) ? [active] : order.slice(0, 1)
      apply(vis, vis[0])
    } else {
      const fits = (vis: readonly string[]): boolean => { apply(vis); return list.scrollWidth <= list.clientWidth + 1 }
      vis = fitTabs(order, this.activeId(), this.used, fits)
      apply(vis)
    }
    this.paintBoardStrip(head, order)
    this.paintAccordion(head, els, order, active, view)
    if (hadFocus && !this.more.hidden && document.activeElement !== this.more) this.more.focus({ preventScroll: true })
    this.hidden = hiddenTabs(order, vis)
    this.paintMore()
    this.paintSleep()
    // Everything queued up to here is either this pass's own writes or a change this pass has already read.
    this.observer?.takeRecords()
  }

  /**
   * A pad's bar: who stays in it (pad-tabs-rules.ts). Every width is read first, then the pins are fitted to their share
   * (the bar's own writes) and one more width is read: what the pins took. The caller writes the rest. Undefined out of view
   * (a closed pad, the pad of another desk or panel): nothing is read, the pass is owed and paid when the pad shows.
   */
  private planPad(head: HTMLElement, order: readonly string[], active: string | undefined): PadTabsPlan | undefined {
    if (this.element.closest('[inert]:not([data-inert-onscreen])')) { this.owed = true; return undefined }
    const room = head.clientWidth
    if (room <= 0) { this.owed = true; return undefined }
    this.owed = false
    barStats.tabFits++
    const end = this.element.parentElement ?? this.element
    // The end that never leaves: the X, the paddings and whatever a pad adds beside the bar; the bar's own part is shared below.
    const fixed = end.getBoundingClientRect().width - this.bar.element.getBoundingClientRect().width
    if (!this.add.hidden) this.plusWidth = this.add.offsetWidth + 2 * BUTTON_MARGIN
    if (!this.more.hidden) this.moreWidth = this.more.offsetWidth + 2 * BUTTON_MARGIN
    const moon = this.asleep.length === 0 ? 0 : this.sleep.hidden ? this.moreWidth : this.sleep.offsetWidth + 2 * BUTTON_MARGIN
    const w = { min: PAD_TAB_MIN, more: this.moreWidth, plus: this.plusWidth }
    const key = `${room}|${fixed}|${moon}|${w.more}|${w.plus}|${active ?? ''}|${order.join(' ')}|${this.barGen}`
    if (key === this.padKey && this.padPlan) return this.padPlan
    this.pinsRoom = padPinsRoom(room - moon, fixed, order.length, w)
    this.bar.fit()
    const pins = this.bar.element.getBoundingClientRect().width
    this.padKey = key
    this.padPlan = padTabsPlan(order, active, room - moon - fixed - pins, w)
    return this.padPlan
  }

  /**
   * An accordion's grid (group-view-rules.ts): the template on the group's element and an area on each tab, the content,
   * the count, the moon, the "+", dockview's empty space and the buttons. Written only when the view, the panes shown or the
   * open one changed; back to tabs, every area written is cleared. No reading of the layout.
   */
  private paintAccordion(head: HTMLElement, els: ReadonlyMap<string, HTMLElement>, order: readonly string[], active: string | undefined, view: GroupView): void {
    const groupEl = groupElement(this.group)
    if (!groupEl) return
    setTabsDirection(this.group, view === 'vertical' ? 'vertical' : 'horizontal')
    if (view === 'tabs') {
      if (this.accKey === '') return
      this.accKey = ''
      for (const el of this.accPlaced) el.style.removeProperty('grid-area')
      this.accPlaced = []
      groupEl.style.removeProperty('grid-template-rows')
      groupEl.style.removeProperty('grid-template-columns')
      return
    }
    const key = `${view}|${active ?? ''}|${order.join(' ')}`
    if (key === this.accKey) return
    this.accKey = key
    const plan = accordionPlan(view, order, active)
    if (groupEl.style.gridTemplateRows !== plan.rows) groupEl.style.gridTemplateRows = plan.rows
    if (groupEl.style.gridTemplateColumns !== plan.columns) groupEl.style.gridTemplateColumns = plan.columns
    const placed: HTMLElement[] = []
    const place = (el: Element | null | undefined, at: string | undefined): void => {
      if (!(el instanceof HTMLElement)) return
      placed.push(el)
      if (at === undefined) { el.style.removeProperty('grid-area'); return }
      if (el.style.gridArea !== at) el.style.gridArea = at
    }
    for (const id of order) place(els.get(id), plan.tabs.get(id))
    place(groupEl.querySelector(':scope > .dv-content-container'), plan.content)
    place(this.accCount, plan.count)
    place(this.sleep, plan.moon)
    place(this.add, plan.add)
    place(head.querySelector(':scope > .dv-void-container'), plan.space)
    place(head.querySelector(':scope > .dv-right-actions-container'), plan.actions)
    // A tab placed before and not now (it fell asleep, it left): its area goes, so it never holds a track.
    const now = new Set(placed)
    for (const el of this.accPlaced) if (!now.has(el)) el.style.removeProperty('grid-area')
    this.accPlaced = placed
    const count = panesCount(order.length)
    if (this.accCountText.data !== count) this.accCountText.data = count
  }

  /** A collapsed board: the line of what its panes ask, and the underline while one asks for attention. */
  private paintBoardStrip(head: HTMLElement, order: readonly string[]): void {
    if (!this.host.board || !this.peekLine) return
    const collapsed = boardViewOf(groupElement(this.group)).collapsed
    const attention = collapsed && order.some(id => this.host.describe(id).attention)
    if (head.classList.contains('board-attention') !== attention) head.classList.toggle('board-attention', attention)
    const text = collapsed ? this.host.board.peek(order) ?? '' : ''
    if (this.peekText.data !== text) this.peekText.data = text
    if (this.peekLine.hidden !== !text) this.peekLine.hidden = !text
  }

  private paintMore(): void {
    const n = this.hidden.length
    const attention = this.hidden.some(id => this.host.describe(id).attention)
    const busy = !attention && this.hidden.some(id => this.host.describe(id).busy)
    if (this.more.classList.contains('attention') !== attention) this.more.classList.toggle('attention', attention)
    if (this.more.classList.contains('busy') !== busy) this.more.classList.toggle('busy', busy)
    if (attention && !this.moreDot) {
      this.moreDot = document.createElement('span'); this.moreDot.className = 'more-dot'; this.more.append(this.moreDot)
    } else if (!attention && this.moreDot) {
      this.moreDot.remove(); this.moreDot = undefined
    }
    const label = n === 1 ? '1 aba escondida' : `${n} abas escondidas`
    if (this.more.title !== label) this.more.title = label
    if (this.more.getAttribute('aria-label') !== label) this.more.setAttribute('aria-label', label)
  }

  private paintSleep(): void {
    const n = this.asleep.length
    if (this.sleep.hidden !== (n === 0)) this.sleep.hidden = n === 0
    if (this.sleepCount.data !== String(n)) this.sleepCount.data = String(n)
    const label = n === 1 ? '1 guia hibernada' : `${n} guias hibernadas`
    if (this.sleep.title !== label) this.sleep.title = label
    if (this.sleep.getAttribute('aria-label') !== label) this.sleep.setAttribute('aria-label', label)
  }

  private openAsleep(): void {
    if (this.asleep.length === 0) return
    const r = this.sleep.getBoundingClientRect()
    const list = this.asleep.map(id => ({ id, ...this.host.describe(id) }))
    this.host.showAsleep(r.left, r.bottom + 2, list, id => this.wake(id), this.sleep)
  }

  /** Waking from the moon: the tab comes back to its place in the strip and becomes active (the host starts it). */
  private wake(id: string): void {
    const panel = this.group?.panels.find(p => p.id === id)
    if (!panel) return
    touchTab(this.used, id)
    panel.api.setActive()
    this.measure()
  }

  private openHidden(): void {
    const head = this.header()
    if (!head || this.hidden.length === 0) return
    const r = this.more.getBoundingClientRect()
    const list = this.hidden.map(id => ({ id, ...this.host.describe(id) }))
    this.host.showHidden(r.left, r.bottom + 2, list, id => this.pick(id), this.more)
  }

  /** Picking in the "+N": the tab moves into the place of the visible tab used longest ago and becomes active. */
  private pick(id: string): void {
    const g = this.group
    const head = this.header()
    const panel = g?.panels.find(p => p.id === id)
    if (!g || !head || !panel) return
    // In a pad's bar the tabs keep their place: the active tab never leaves, so the picked one shows where it is.
    if (!this.host.pad) {
      const order = [...this.tabs(head).keys()]
      const visible = order.filter(x => !this.hidden.includes(x))
      const index = pickIndex(order, visible, id, this.activeId(), this.used)
      if (index !== undefined) panel.api.moveTo({ group: g as Parameters<typeof panel.api.moveTo>[0]["group"], index })
    }
    touchTab(this.used, id)
    panel.api.setActive()
    this.measure()
  }

  dispose(): void {
    strips.delete(this)
    if (this.frame) cancelAnimationFrame(this.frame)
    this.paramsSub?.()
    this.bar.dispose()
    for (const d of this.disposers) d()
    this.disposers = []
    this.observer = undefined
  }
}
