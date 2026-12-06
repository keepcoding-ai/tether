// The processes extension's renderer side (slices 5 and 6): the pad "Processos" and the `process` pane.
// The pad lists tetherd's background processes by state and unseen notice, in the order of what asks for action ("Pedem atenção", "Rodando",
// "Parados"), with the summary on top, dense rows (state and time, ports as links, memory, who started it and who uses
// it), labelled actions (watch, restart, stop, start) and the "⋯" (copy the command, the history, hold or let go,
// forget); its icon counts only what asks for attention, cleared when the person opens its output. "Portas" shows who listens
// where. Looking never acts: opening, hovering, switching views, the "⋯" and the output pane change no process; every
// effect comes from a labelled button. A stop or restart that others' uses refuse asks in the core's dialog (waiting is
// the default, going ahead is destructive); forgetting confirms on the row itself.
// The `process` pane shows one process' card, its output live and read only (an xterm with stdin off: no key reaches the
// process), cleared and attached again on each new run, and its timeline. Data lives in the core (TetherUi.procs).
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import type { ContextMenuEntry, Disposable, PadHost, PadView, ProcAttachment, TetherUi } from '../../app/renderer/ext-api.ts'
import { createActionBar, type ActionBar } from '../../app/renderer/action-bar.ts'
import { icon } from '../../app/renderer/icons.ts'
import { createTerminal } from '../../app/renderer/panel.ts'
import { terminalLinkProvider } from '../../app/renderer/terminal-links.ts'
import { applyAppearance, TerminalAddons } from '../../app/renderer/terminal-theme.ts'
import { openLink } from '../../app/renderer/link-open.ts'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { PortRow } from '../../src/daemon/ports.ts'
import type { ProcEvent, ProcState } from '../../src/daemon/procs.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import {
  ACTION_LABELS, canFreeMemory, chipOf, commandLine, EMPTY_TEXT, fichaView, FORCE_REASON, FORGET_ALL_CONFIRM, FORGET_ALL_LABEL, FORGET_CONFIRM, FORGOTTEN, HOLD_DURATION, HOLD_PURPOSE, inUseDialog,
  FREE_MEMORY_TEXT, FREE_MEMORY_TIP, markOf, memoryLabel, MENU_LABELS, menuActions, NO_OUTPUT, othersUses, portRowView, portViews, procBadge, procGroups, type RowAction,
  groupOf, rowActions, runSeparator, SORT_LABELS, type SortId, summaryText, systemMemoryText, timelineItem, untilText, WAIT_MS, waitingText, whenText, type MenuAction,
} from './proc-rules.ts'
import { procAfarBadge } from './proc-afar.ts'
import { captureFocus, restoreFocus, ScrollKeep, type FocusHit, type Focusable, type PadTree } from './pad-keep.ts'
import { processTab } from './tab.ts'
import { createProcessActs, processEmbeds } from './embed.ts'
import { manifest, OPEN_COMMAND, PAD_ID, PROCESS_COMPONENT, PROCESS_PANE_PREFIX, PROCESS_TAB } from './manifest.ts'

export { manifest }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, text: string, run: () => void): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  b.addEventListener('click', ev => { ev.stopPropagation(); run() })
  return b
}
/** The first line of a refusal: tetherd's board continues with the CLI's options, which the app offers as buttons. */
const firstLine = (text: string): string => text.split('\n')[0] ?? text
/** Names a control that has no `data-action`, so a redraw can hand the focus back to it (see pad-keep.ts). */
const keyed = <E extends HTMLElement>(e: E, key: string): E => { e.dataset.keep = key; return e }
const paneIdOf = (name: string): string => `${PROCESS_PANE_PREFIX}${name}`
const MINUTE = 60_000
const SYS_MEMORY_EVERY_MS = 15_000

type View = 'procs' | 'ports'

/** What a row shows besides the process' state: an act in flight, a refusal, the wait for uses, the forget confirmation. */
interface RowState { busy?: boolean; error?: string; waitingUntil?: number; confirmForget?: boolean }

export function activate(ui: TetherUi): IDisposable[] {
  const rows = new Map<string, RowState>()
  const rowOf = (name: string): RowState => { let r = rows.get(name); if (!r) rows.set(name, r = {}); return r }
  const pads = new Set<Pad>()
  const outputs = new Map<string, OutputPanel>()
  let ports: PortRow[] | undefined
  let portsError: string | undefined
  let lastBadge: ReturnType<typeof procBadge>
  /** The machine's memory as tetherd last said it (the header); read while a pad is shown. */
  let sysMem: { freeMB: number; totalMB: number } | undefined

  // ---------- acts ----------

  const redrawAll = (): void => {
    lastBadge = procBadge(ui.procs.list())
    ui.pads.setBadge(PAD_ID, lastBadge)
    for (const p of pads) p.draw()
    for (const o of outputs.values()) o.paint()
  }
  let redrawQueued = false
  /** Many events arrive together (a restart: stopping, stopped, running): one redraw. */
  const redraw = (): void => {
    if (redrawQueued) return
    redrawQueued = true
    setTimeout(() => { redrawQueued = false; redrawAll() }, 0)
  }

  const showError = (name: string, r: Reply): boolean => {
    const row = rowOf(name)
    if (r.t === 'error') { row.error = r.code === 'proc-in-use' ? firstLine(r.message) : r.message; redraw(); return true }
    row.error = undefined
    return false
  }

  /** Stop or restart: straight when nobody else uses it; with others' uses, the dialog (wait is the default, now is destructive). */
  async function guarded(name: string, action: 'stop' | 'restart'): Promise<void> {
    const row = rowOf(name)
    if (row.busy) return
    const act = (opts: { waitMs?: number; force?: string }): Promise<Reply> => action === 'stop' ? ui.procs.stop(name, opts) : ui.procs.restart(name, opts)
    row.busy = true
    row.error = undefined
    redraw()
    try {
      let r = await act({})
      if (r.t === 'error' && r.code === 'proc-in-use') {
        const p = ui.procs.get(name)
        const answer = await ui.dialogs.ask(inUseDialog(name, action, othersUses(p ?? { uses: [] })))
        if (answer.choice === 'wait') {
          row.waitingUntil = Date.now() + WAIT_MS
          redraw()
          r = await act({ waitMs: WAIT_MS })
          row.waitingUntil = undefined
        } else if (answer.choice === 'force') r = await act({ force: FORCE_REASON })
        else return
      }
      showError(name, r)
    } finally {
      row.busy = false
      redraw()
    }
  }

  async function runAction(name: string, a: RowAction): Promise<void> {
    if (a === 'output') { openOutput(name, false); return }
    if (a === 'stop' || a === 'restart') { await guarded(name, a); return }
    const row = rowOf(name)
    row.busy = true
    row.error = undefined
    redraw()
    try { showError(name, await ui.procs.start(name)) } finally { row.busy = false; redraw() }
  }

  async function runMenu(name: string, a: MenuAction): Promise<void> {
    const p = ui.procs.get(name)
    if (!p) return
    switch (a) {
      case 'copy-command': ui.shell.writeClipboard(commandLine(p.card)); return
      case 'history': openOutput(name, true); return
      case 'hold': showError(name, await ui.procs.use(name, HOLD_DURATION, HOLD_PURPOSE)); redraw(); return
      case 'release': showError(name, await ui.procs.release(name)); redraw(); return
      case 'forget': rowOf(name).confirmForget = true; redraw(); return
    }
  }

  /** The "Antigos" group: open or collapsed (collapsed by default), and its batch-forget confirmation. */
  let oldOpen = false
  let confirmForgetOld = false
  /** Forgets every process of "Antigos", one by one, through the same verb (and the same refusals) as a single forget. */
  async function forgetOld(): Promise<void> {
    confirmForgetOld = false
    const now = Date.now()
    const names = procGroups(ui.procs.list(), now).find(g => g.id === 'old')?.procs.map(p => p.name) ?? []
    redraw()
    for (const name of names) await forget(name)
  }

  async function forget(name: string): Promise<void> {
    const row = rowOf(name)
    row.confirmForget = false
    row.busy = true
    redraw()
    try {
      const r = await ui.procs.forget(name)
      if (!showError(name, r)) rows.delete(name)
    } finally { row.busy = false; redraw() }
  }

  const menuEntries = (p: ProcState, opts: { inPane?: boolean } = {}): ContextMenuEntry[] => menuActions(p)
    .filter(a => !(opts.inPane && a === 'history'))
    .map(a => ({
      // hold and release are one toggle row: one id for both states.
      id: `processes.${a === 'release' ? 'hold' : a}`,
      icon: a === 'copy-command' ? 'copy' : a === 'history' ? 'clock-counter-clockwise' : a === 'hold' ? 'push-pin' : a === 'release' ? 'push-pin-fill' : 'trash',
      label: MENU_LABELS[a],
      ...(a === 'forget' ? { danger: true } : {}),
      run: () => { void runMenu(p.name, a) },
    }))

  /** The surfaces of the bars: every row of the pad shares one (a pin moved on one row moves on all), the card has its own. */
  const ROW_SURFACE = 'ext:processes:row'
  const CARD_SURFACE = 'ext:processes:card'
  const ACTION_ICONS: Record<RowAction, string> = { output: 'terminal-window', restart: 'arrow-clockwise', stop: 'stop-circle', start: 'play' }

  /** The row's labelled actions as the bar's rows (pinned as texts; stop in danger), then the menu's rows. */
  function barEntries(p: ProcState, opts: { inPane?: boolean } = {}): ContextMenuEntry[] {
    const busy = !!rowOf(p.name).busy
    const acts: ContextMenuEntry[] = rowActions(p)
      .filter(a => !(opts.inPane && a === 'output'))
      .map(a => ({
        id: `processes.${a}`, icon: ACTION_ICONS[a], label: ACTION_LABELS[a], pin: 'primary' as const,
        ...(a === 'stop' ? { danger: true } : {}), ...(busy ? { disabled: true } : {}),
        run: () => { void runAction(p.name, a) },
      }))
    return [...acts, 'sep', ...menuEntries(p, opts)]
  }

  /**
   * The row's (and the card's) action bar, or its forget confirmation. The bar is kept in `sink` so the draw that replaces it
   * disposes it (its observers and its menu-state subscription): the pad is rebuilt on every process event.
   */
  function actionBar(p: ProcState, sink: ActionBar[], opts: { inPane?: boolean } = {}): HTMLElement {
    const box = el('div', 'pr-actions')
    const row = rowOf(p.name)
    if (row.confirmForget) {
      box.dataset.role = 'confirm'
      box.append(el('span', 'pr-confirm', FORGET_CONFIRM),
        keyed(button('pr-btn danger', 'Esquecer', () => { void forget(p.name) }), 'forget-yes'),
        keyed(button('pr-btn', 'Cancelar', () => { row.confirmForget = false; redraw() }), 'forget-no'))
      return box
    }
    const bar = createActionBar({
      entries: () => barEntries(p, opts),
      label: `Ações de ${p.name}`,
      surface: opts.inPane ? { id: CARD_SURFACE, label: 'Processos: cartão' } : { id: ROW_SURFACE, label: 'Processos: linha' },
      moreLabel: `Mais ações de ${p.name}`,
      actions: { 'processes.output': 'output', 'processes.restart': 'restart', 'processes.stop': 'stop', 'processes.start': 'start' },
      openMenu: (x, y, opener, rows) => ui.menus.context(x, y, rows ?? barEntries(p, opts), opener, { menu: opts.inPane ? 'card' : 'row', label: opts.inPane ? 'Processos: cartão' : 'Processos: linha', strip: false, preset: true }),
    })
    const more = bar.element.querySelector<HTMLElement>('.ab-more')
    if (more) more.dataset.action = 'more'
    sink.push(bar)
    box.append(bar.element)
    return box
  }

  /** An author's chip: the panel's current name; a click brings the agent's pane forward. */
  function chip(by: ProcState['startedBy'], n: number): HTMLElement {
    const c = chipOf(by, by?.slotId ? ui.agents.get(by.slotId) : undefined)
    const e = c.focusable ? keyed(button('pr-chip link', '', () => { if (c.slotId) ui.agents.focus(c.slotId) }), `chip-${n}`) : el('span', 'pr-chip')
    e.append(icon(c.icon === 'agent' ? 'sparkle' : c.icon === 'shell' ? 'terminal-window' : c.icon === 'person' ? 'eye' : 'globe-simple'), document.createTextNode(c.text))
    if (c.focusable) e.title = `Ir para o painel ${c.text}`
    return e
  }

  /** Ports (links while they listen), memory, who started it and who uses it, separated by "·". */
  function facts(p: ProcState, into: HTMLElement): void {
    const parts: HTMLElement[] = []
    for (const v of portViews(p)) {
      if (v.url) {
        const a = keyed(button('pr-port live', v.text, () => openLink({ kind: 'external', url: v.url! })), `port-${parts.length}`)
        a.title = `Abrir ${v.url}`
        parts.push(a)
      } else parts.push(el('span', 'pr-port', v.text))
    }
    const mem = memoryLabel(p)
    if (mem) { const m = el('span', 'pr-mem', mem); m.dataset.role = 'memory'; parts.push(m) }
    if (canFreeMemory(p)) {
      const s = el('span', 'pr-suggest', FREE_MEMORY_TEXT)
      s.dataset.role = 'free-memory'
      s.title = FREE_MEMORY_TIP
      parts.push(s)
    }
    parts.forEach((part, i) => { if (i) into.append(el('span', 'pr-sep', '·')); into.append(part) })
  }
  function people(p: ProcState, into: HTMLElement): void {
    if (p.startedBy) into.append(el('span', 'pr-dim', 'iniciado por '), chip(p.startedBy, 0))
    // Who stopped it and why: a stop on purpose is told apart from one that was abandoned.
    if (p.status === 'stopped' && (p.stoppedBy || p.reason)) {
      if (into.childNodes.length) into.append(el('span', 'pr-sep', '·'))
      if (p.stoppedBy) into.append(el('span', 'pr-dim', 'parado por '), chip(p.stoppedBy, -1))
      if (p.reason) {
        const why = el('span', 'pr-dim', `${p.stoppedBy ? ' · ' : ''}motivo: ${p.reason}`)
        why.dataset.role = 'stop-reason'
        into.append(why)
      }
    }
    for (const [i, u] of (p.uses ?? []).entries()) {
      if (into.childNodes.length) into.append(el('span', 'pr-sep', '·'))
      into.append(el('span', 'pr-dim', 'em uso por '), chip(u.by, i + 1), el('span', 'pr-dim', ` ${untilText(u)}`))
      into.lastElementChild!.setAttribute('title', u.purpose)
    }
  }

  /** What the process is for, on its own line under the name. */
  function purposeLine(p: ProcState): HTMLElement | undefined {
    const { purpose } = fichaView(p)
    if (!purpose) return undefined
    const line = el('div', 'pr-purpose', purpose)
    line.dataset.role = 'purpose'
    line.title = purpose
    return line
  }
  /** Who looks after it and who still needs it, compact: "cuida: kai · precisam: ana (e2e do checkout) +1". */
  function fichaLine(p: ProcState): HTMLElement | undefined {
    const { owner, needs, needsTip, wait, waitTip } = fichaView(p)
    if (!owner && !needs && !wait) return undefined
    const line = el('div', 'pr-l3')
    line.dataset.role = 'ficha'
    if (owner) { const o = el('span', 'pr-dim', owner); o.dataset.role = 'owner'; line.append(o) }
    if (owner && needs) line.append(el('span', 'pr-sep', '·'))
    if (needs) { const n = el('span', 'pr-needs', needs); n.dataset.role = 'needs'; n.title = needsTip ?? ''; line.append(n) }
    if (wait) {
      if (owner || needs) line.append(el('span', 'pr-sep', '·'))
      const w = el('span', 'pr-espere', wait); w.dataset.role = 'espere'; w.title = waitTip ?? ''; line.append(w)
    }
    return line
  }

  // ---------- the pad ----------

  let clock: ReturnType<typeof setInterval> | undefined
  let memClock: ReturnType<typeof setInterval> | undefined
  /** Free memory of the machine: asked of tetherd, kept for the header (a failed read keeps the last one). */
  async function loadSysMem(): Promise<void> {
    const r = await ui.procs.memory()
    if (r.t === 'ok' && r.memory) { sysMem = r.memory; redraw() }
  }
  /** Relative times tick once a minute and the machine's memory is read every 15 s, only while a pad is shown. */
  const syncClock = (): void => {
    const shown = [...pads].some(p => p.visible)
    if (shown && !clock) clock = setInterval(() => { for (const p of pads) if (p.visible) p.draw() }, MINUTE)
    if (!shown && clock) { clearInterval(clock); clock = undefined }
    if (shown && !memClock) { void loadSysMem(); memClock = setInterval(() => { void loadSysMem() }, SYS_MEMORY_EVERY_MS) }
    if (!shown && memClock) { clearInterval(memClock); memClock = undefined }
  }
  async function loadPorts(): Promise<void> {
    const r = await ui.procs.ports()
    if (r.t === 'error') { portsError = r.message; ports = undefined } else { portsError = undefined; ports = r.ports ?? [] }
    redraw()
  }

  class Pad implements PadView {
    readonly element = el('div', 'pr-pad')
    visible = false
    view: View
    sort: SortId
    private flashName: string | undefined
    constructor(state: unknown) {
      this.element.dataset.pad = PAD_ID
      this.view = (state as { view?: View } | undefined)?.view === 'ports' ? 'ports' : 'procs'
      this.sort = (state as { sort?: SortId } | undefined)?.sort === 'memory' ? 'memory' : 'name'
      pads.add(this)
      this.draw()
      if (this.view === 'ports') void loadPorts()
    }
    serialize(): unknown { return { view: this.view, sort: this.sort } }
    setSort(s: SortId): void {
      if (this.sort === s) return
      this.sort = s
      this.host?.persist()
      this.host?.menuChanged()
      this.draw()
    }
    /**
     * The pad's actions, drawn by the core's header: the view and the sort are two pinned groups (a caret, the choices in
     * a menu, the current one marked). The sort stays in place, disabled, in the ports view (the bar never loses a pin).
     */
    menu(): ContextMenuEntry[] {
      const procs = this.view === 'procs'
      return [
        {
          id: 'group:processes.view', icon: 'squares-four', label: procs ? 'Processos' : 'Portas', tip: 'Ver: Processos ou Portas', pin: 'primary', run: () => {},
          children: [
            { id: 'processes.view-procs', icon: 'pulse', label: 'Processos', checked: procs, radio: true, run: () => this.setView('procs', this.host) },
            { id: 'processes.view-ports', icon: 'plugs-connected', label: 'Portas', checked: !procs, radio: true, run: () => this.setView('ports', this.host) },
          ],
        },
        {
          id: 'group:processes.sort', icon: 'sort-ascending', label: 'Ordenar', tip: procs ? 'Ordenar: nome ou memória' : 'Ordenar: só na vista Processos', pin: 'icon', disabled: !procs, run: () => {},
          children: (['name', 'memory'] as const).map(s => ({ id: `processes.sort-${s}`, icon: s === 'name' ? 'text-aa' : 'gauge', label: SORT_LABELS[s], checked: this.sort === s, radio: true, run: () => this.setSort(s) })),
        },
      ]
    }
    // The first button is now a row's (the view and the sort left for the header): focusing it must not scroll the list.
    focus(): void { this.element.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }) }
    setVisible(visible: boolean): void {
      this.visible = visible
      syncClock()
      if (visible) this.draw()
    }
    setView(v: View, host?: { persist(): void }): void {
      if (this.view === v) return
      this.saveScroll()                 // before the view changes: the body on screen still belongs to the old one
      this.view = v
      host?.persist()
      this.host?.menuChanged()
      if (v === 'ports') void loadPorts()
      this.draw()
    }
    /** From the ports view to a process' row. */
    reveal(name: string): void {
      this.flashName = name
      this.setView('procs', this.host)
      this.draw()
      this.element.querySelector<HTMLElement>(`.pr-row[data-proc="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'nearest' })
      setTimeout(() => { this.flashName = undefined; this.draw() }, 1200)
    }
    host: Pick<PadHost, 'persist' | 'setContext' | 'menuChanged'> | undefined
    /** One scroll position per view, kept across redraws (the whole tree is replaced each time). */
    private readonly scroll = new ScrollKeep()
    /** The scrolling body on screen, if it belongs to the current view. */
    private liveBody(): HTMLElement | null {
      const live = this.element.querySelector<HTMLElement>('.pr-pad-in')
      return live?.dataset.view === this.view ? live.querySelector<HTMLElement>('.pr-body') : null
    }
    private saveScroll(): void { this.scroll.save(this.view, this.liveBody()) }
    /** The keyboard's place, only when it is inside THIS pad (another pad, a dialog or the page keep theirs). */
    private focusKey(): ReturnType<typeof captureFocus> {
      const a = document.activeElement
      if (!(a instanceof HTMLElement) || !this.element.contains(a)) return captureFocus(false, undefined)
      const hit: FocusHit = {}
      const row = a.closest<HTMLElement>('.pr-row')?.dataset.proc
      const port = a.closest<HTMLElement>('.pr-port-row')?.dataset.port
      const ctl = a.dataset.action ?? a.dataset.keep
      if (row !== undefined) hit.row = row
      if (port !== undefined) hit.port = port
      if (ctl !== undefined) hit.ctl = ctl
      if (a.dataset.view === 'procs' || a.dataset.view === 'ports') hit.view = a.dataset.view
      return captureFocus(true, hit)
    }
    /** The new tree's controls, for pad-keep.ts. */
    private tree(): PadTree {
      const named = (scope: string): { ctl: string; el: Focusable }[] => [...this.element.querySelectorAll<HTMLButtonElement>(scope)]
        .map(b => ({ ctl: b.dataset.action ?? b.dataset.keep ?? b.dataset.view ?? '', el: b }))
      return {
        controls: (scope, id) => named(scope === 'row' ? `.pr-row[data-proc="${CSS.escape(id)}"] button` : `.pr-port-row[data-port="${CSS.escape(id)}"] button`),
        // The view and the sort live in the core's header now: the pad's own fixed controls are the ports view's bar.
        fixed: scope => (scope === 'head' ? [] : named('.pr-ports-bar button')),
      }
    }
    /** The bars of the rows on screen: disposed when the tree is rebuilt or the pad goes. */
    private bars: ActionBar[] = []
    /** The header's context: how many are running ("3 rodando"), nothing at zero. */
    syncContext(list = ui.procs.list(), now = Date.now()): void {
      const running = list.filter(p => groupOf(p, now) === 'running').length
      this.host?.setContext(running ? `${running} rodando` : undefined)
    }
    draw(): void {
      this.saveScroll()
      const focus = this.focusKey()
      for (const b of this.bars) b.dispose()
      this.bars = []
      const list = ui.procs.list()
      const now = Date.now()
      this.syncContext(list, now)
      const root = el('div', 'pr-pad-in')
      root.dataset.view = this.view
      // One line of facts over the list (the view and the sort live in the header): the summary and, in Processos, the
      // machine's free memory.
      const info = el('div', 'pr-info')
      const summary = el('div', 'pr-summary', summaryText(list, now))
      summary.dataset.role = 'summary'
      info.append(summary)
      if (this.view === 'procs') {
        const sys = el('span', 'pr-sysmem', sysMem ? systemMemoryText(sysMem) : '')
        sys.dataset.role = 'sysmem'
        if (sysMem) sys.dataset.freeMb = String(sysMem.freeMB)
        info.append(sys)
      }
      root.append(info)
      const body = el('div', 'pr-body')
      root.append(body)
      if (this.view === 'ports') this.drawPorts(body)
      else if (!list.length) body.append(el('p', 'pr-empty', EMPTY_TEXT))
      else for (const g of procGroups(list, now, this.sort)) {
        const section = el('section', 'pr-group')
        section.dataset.group = g.id
        const h = el('h3', 'pr-group-head', g.title)
        h.append(el('span', 'pr-count', String(g.procs.length)))
        section.append(h)
        if (g.id === 'old') {
          // Collapsed by default: the header toggles; the batch forget lives in the header and confirms there.
          section.dataset.collapsed = String(!oldOpen)
          h.classList.add('collapsible')
          h.append(icon(oldOpen ? 'caret-down' : 'caret-right'))
          h.addEventListener('click', () => { oldOpen = !oldOpen; redraw() })
          const tools = el('span', 'pr-group-tools')
          if (confirmForgetOld) {
            tools.dataset.role = 'confirm'
            tools.append(el('span', 'pr-confirm', FORGET_ALL_CONFIRM(g.procs.length)),
              keyed(button('pr-btn danger', 'Esquecer', () => { void forgetOld() }), 'forget-old-yes'),
              keyed(button('pr-btn', 'Cancelar', () => { confirmForgetOld = false; redraw() }), 'forget-old-no'))
          } else tools.append(keyed(button('pr-btn quiet-danger', FORGET_ALL_LABEL, () => { confirmForgetOld = true; redraw() }), 'forget-old'))
          h.append(tools)
          if (!oldOpen) { body.append(section); continue }
        }
        for (const p of g.procs) section.append(this.row(p, now))
        body.append(section)
      }
      this.element.replaceChildren(root)
      this.scroll.restore(this.view, body)
      restoreFocus(focus, this.tree(), this.view)
    }
    private row(p: ProcState, now: number): HTMLElement {
      const r = rowOf(p.name)
      const row = el('div', 'pr-row')
      row.dataset.proc = p.name
      row.dataset.status = p.status
      if (this.flashName === p.name) row.classList.add('flash')
      if (p.card.description) row.title = p.card.description
      const l1 = el('div', 'pr-l1')
      const mark = el('span', 'pr-mark')
      mark.dataset.mark = markOf(p, now)
      if (markOf(p, now) === 'warn') mark.append(icon('warning'))
      l1.append(mark, el('span', 'pr-name', p.name))
      const far = procAfarBadge(p)
      if (far) {
        const b = el('span', `pr-afar ${far.kind}`, far.text)
        b.dataset.role = 'afar'
        b.title = far.tip
        b.setAttribute('aria-label', far.tip)
        l1.append(b)
      }
      const when = el('span', 'pr-when', whenText(p, now))
      when.dataset.role = 'when'
      l1.append(when)
      row.append(l1)
      const purpose = purposeLine(p)
      if (purpose) row.append(purpose)
      const l2 = el('div', 'pr-l2')
      l2.dataset.role = 'facts'
      facts(p, l2)
      if (l2.childNodes.length) row.append(l2)
      const l3 = el('div', 'pr-l3')
      l3.dataset.role = 'people'
      people(p, l3)
      if (l3.childNodes.length) row.append(l3)
      const ficha = fichaLine(p)
      if (ficha) row.append(ficha)
      if (p.status === 'failed' && p.error) row.append(el('div', 'pr-err', p.error))
      if (r.waitingUntil) { const w = el('div', 'pr-wait', waitingText(r.waitingUntil)); w.dataset.role = 'waiting'; row.append(w) }
      if (r.error) { const e = el('div', 'pr-err', r.error); e.dataset.role = 'error'; row.append(e) }
      row.append(actionBar(p, this.bars))
      return row
    }
    private drawPorts(body: HTMLElement): void {
      const bar = el('div', 'pr-ports-bar')
      bar.append(keyed(button('pr-btn', 'Atualizar', () => { void loadPorts() }), 'refresh'))
      body.append(bar)
      if (portsError) { body.append(el('div', 'pr-err', portsError)); return }
      if (!ports) { body.append(el('p', 'pr-empty', 'Lendo as portas…')); return }
      if (!ports.length) { body.append(el('p', 'pr-empty', 'Nenhuma porta ouvindo nem declarada.')); return }
      const table = el('div', 'pr-ports')
      for (const row of ports.map(portRowView)) {
        const line = el('div', 'pr-port-row')
        line.dataset.port = String(row.port)
        line.dataset.listening = String(row.listening)
        const port = el('span', 'pr-port-num', String(row.port))
        const who = row.proc ? keyed(button('pr-chip link', row.who, () => this.reveal(row.proc!)), 'who') : el('span', row.listening ? 'pr-who' : 'pr-who free', row.who)
        who.dataset.role = 'who'
        line.append(port, who)
        if (row.declared) line.append(el('span', 'pr-declared', row.declared))
        table.append(line)
      }
      body.append(table)
    }
    dispose(): void { pads.delete(this); syncClock(); for (const b of this.bars) b.dispose(); this.bars = [] }
  }

  // ---------- the output pane ----------

  function openOutput(name: string, timeline: boolean): void {
    // Looking at the output is the look that clears the notice: the row leaves "Pedem atenção" for "Parados".
    if (ui.procs.get(name)?.attention) void ui.procs.seen(name)
    const id = paneIdOf(name)
    const live = outputs.get(id)
    if (ui.panes.find(id)) {
      ui.panes.reveal(id)
      if (timeline) live?.setTimeline(true)
      return
    }
    ui.panes.open({ id, component: PROCESS_COMPONENT, tabComponent: PROCESS_TAB, title: name, params: { name, timeline } })
  }

  class OutputPanel implements IContentRenderer {
    readonly element = el('div', 'pr-out')
    private readonly card = el('div', 'pr-card')
    private readonly termHost = el('div', 'pr-term')
    /** "── execução 3 ──" above the screen: a process' output starts by clearing its screen (ConPTY), so it lives outside it. */
    private readonly runLine = el('div', 'pr-run')
    private readonly timeline = el('aside', 'pr-timeline')
    private readonly fit = new FitAddon()
    private term: Terminal | undefined
    /** WebGL and ligatures, the same as the slot panes (follow the appearance live). */
    private addons: TerminalAddons | undefined
    private name = ''
    private paneId = ''
    private api: GroupPanelPartInitParameters['api'] | undefined
    private run: number | undefined
    private gen = 0
    private attachment: ProcAttachment | undefined
    private events: ProcEvent[] = []
    private timelineOpen = true
    private forgotten = false
    private disposed = false
    private readonly subs: Disposable[] = []
    private ro: ResizeObserver | undefined
    private fitTimer: ReturnType<typeof setTimeout> | undefined

    init(p: GroupPanelPartInitParameters): void {
      const params = p.params as { name?: string; timeline?: boolean }
      this.name = String(params.name ?? p.api.id.slice(PROCESS_PANE_PREFIX.length))
      this.paneId = p.api.id
      this.api = p.api
      this.timelineOpen = params.timeline !== false
      this.element.dataset.proc = this.name
      outputs.set(this.paneId, this)
      const body = el('div', 'pr-out-body')
      const screen = el('div', 'pr-screen')
      screen.append(this.runLine, this.termHost)
      body.append(screen, this.timeline)
      this.element.append(this.card, body)
      const term = createTerminal(ui.theme.appearance(), ui.theme.scheme(), { cursorBlink: false, disableStdin: true })
      this.term = term
      term.loadAddon(this.fit)
      term.registerLinkProvider(terminalLinkProvider(term, {
        openingCwd: () => ui.procs.get(this.name)?.card.cwd,
        open: target => openLink(target, { baseDir: ui.procs.get(this.name)?.card.cwd }),
      }))
      term.open(this.termHost)
      this.addons = new TerminalAddons(term)
      this.addons.start(ui.theme.appearance())
      this.ro = new ResizeObserver(() => this.scheduleFit())
      this.ro.observe(this.termHost)
      this.subs.push(
        ui.theme.onChange(scheme => this.repaintTerm(scheme)),
        ui.theme.onAppearance(() => this.repaintTerm(ui.theme.scheme())),
        ui.procs.onDidChange(e => this.onChange(e.names, !!e.reconnected)),
      )
      this.paint()
      void this.attach()
      void this.loadTimeline()
    }

    private repaintTerm(scheme: ReturnType<TetherUi['theme']['scheme']>): void {
      if (!this.term) return
      applyAppearance(this.term, ui.theme.appearance(), scheme)
      this.addons?.update(ui.theme.appearance())
      this.term.refresh(0, this.term.rows - 1)
      this.scheduleFit()
    }

    private scheduleFit(): void {
      clearTimeout(this.fitTimer)
      this.fitTimer = setTimeout(() => { if (this.termHost.isConnected && this.termHost.clientHeight > 0) this.fit.fit() }, 40)
    }

    private onChange(names: string[] | undefined, reconnected: boolean): void {
      if (names && !names.includes(this.name) && !reconnected) return
      const p = ui.procs.get(this.name)
      if (!p) { if (names?.includes(this.name) || !names) this.setForgotten(); return }
      this.forgotten = false
      if (reconnected || p.run !== this.run) void this.attach()
      this.paint()
      if (this.timelineOpen) void this.loadTimeline()
    }

    private setForgotten(): void {
      if (this.forgotten) return
      this.forgotten = true
      this.attachment?.dispose()
      this.attachment = undefined
      this.paint()
    }

    /** Attaches to the current run: the screen is cleared and gets the scrollback, then the live output. */
    private async attach(): Promise<void> {
      const term = this.term
      if (!term) return
      const gen = ++this.gen
      const p = ui.procs.get(this.name)
      this.run = p?.run
      const old = this.attachment
      const a = await ui.procs.attach(this.name, data => { if (gen === this.gen) term.write(data) })
      old?.dispose()
      if (gen !== this.gen || this.disposed) { a.dispose(); return }
      this.attachment = a
      term.reset()
      this.runLine.textContent = p?.run ? runSeparator(p.run) : ''
      this.runLine.hidden = !p?.run
      if (a.error) term.writeln(`\x1b[31m${a.error}\x1b[0m`)
      else if (a.scrollback === undefined) term.writeln(`\x1b[2m${NO_OUTPUT(this.name)}\x1b[0m`)
      else term.write(a.scrollback)
    }

    private async loadTimeline(): Promise<void> {
      if (!this.timelineOpen) { this.drawTimeline(); return }
      const r = await ui.procs.info(this.name)
      if (this.disposed) return
      if (r.t === 'ok') this.events = r.events ?? []
      this.drawTimeline()
    }

    setTimeline(open: boolean): void {
      this.timelineOpen = open
      if (this.api) { this.api.updateParameters({ name: this.name, timeline: open }); ui.layout.scheduleSave() }
      this.paint()
      void this.loadTimeline()
      this.scheduleFit()
    }

    private drawTimeline(): void {
      this.timeline.hidden = !this.timelineOpen
      if (!this.timelineOpen) return
      const head = el('div', 'pr-tl-head', 'Linha do tempo')
      const list = el('ol', 'pr-tl')
      for (const e of this.events.map(timelineItem)) {
        const li = el('li', 'pr-tl-item')
        li.append(el('span', 'pr-tl-time', e.time), el('span', 'pr-tl-who', e.who), el('span', 'pr-tl-what', e.what))
        if (e.reason) li.append(el('span', 'pr-tl-why', `motivo: ${e.reason}`))
        list.append(li)
      }
      this.timeline.replaceChildren(head, list)
      list.scrollTop = list.scrollHeight
    }

    /** The card: name, state, ports, who started it, uses, memory and the row's actions. */
    private bars: ActionBar[] = []
    paint(): void {
      for (const b of this.bars) b.dispose()
      this.bars = []
      const p = this.forgotten ? undefined : ui.procs.get(this.name)
      this.element.dataset.forgotten = String(!p)
      const top = el('div', 'pr-card-l1')
      const mark = el('span', 'pr-mark')
      mark.dataset.mark = p ? markOf(p) : 'idle'
      top.append(mark, el('span', 'pr-name', this.name))
      const state = el('span', 'pr-when', p ? whenText(p) : FORGOTTEN)
      state.dataset.role = 'when'
      top.append(state)
      const tl = button('pr-btn ghost', 'Linha do tempo', () => this.setTimeline(!this.timelineOpen))
      tl.setAttribute('aria-pressed', String(this.timelineOpen))
      tl.dataset.action = 'timeline'
      top.append(el('span', 'pr-grow'), tl)
      const lines: HTMLElement[] = [top]
      if (p) {
        const l2 = el('div', 'pr-l2')
        facts(p, l2)
        const l3 = el('div', 'pr-l3')
        people(p, l3)
        const purpose = purposeLine(p)
        if (purpose) lines.push(purpose)
        if (l2.childNodes.length) lines.push(l2)
        if (l3.childNodes.length) lines.push(l3)
        const ficha = fichaLine(p)
        if (ficha) lines.push(ficha)
        const r = rowOf(p.name)
        if (r.waitingUntil) lines.push(el('div', 'pr-wait', waitingText(r.waitingUntil)))
        if (r.error) lines.push(el('div', 'pr-err', r.error))
        lines.push(actionBar(p, this.bars, { inPane: true }))
        if (p.card.description) this.card.title = p.card.description
      }
      this.card.replaceChildren(...lines)
    }

    /** What the e2e reads: the screen's text, the card, the timeline. */
    snapshot(): { text: string; run: string; card: string; timeline: string[]; forgotten: boolean; stdinDisabled: boolean } {
      const buf = this.term?.buffer.active
      const lines: string[] = []
      if (buf) for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
      return {
        text: lines.join('\n').replace(/\n+$/, ''),
        run: this.runLine.hidden ? '' : this.runLine.textContent ?? '',
        card: this.card.textContent ?? '',
        timeline: [...this.timeline.querySelectorAll('.pr-tl-item')].map(li => li.textContent ?? ''),
        forgotten: this.element.dataset.forgotten === 'true',
        stdinDisabled: this.term?.options.disableStdin === true,
      }
    }

    dispose(): void {
      this.disposed = true
      this.gen++
      for (const b of this.bars) b.dispose()
      this.bars = []
      this.attachment?.dispose()
      this.ro?.disconnect()
      clearTimeout(this.fitTimer)
      for (const s of this.subs) s.dispose()
      this.term?.dispose()
      if (outputs.get(this.paneId) === this) outputs.delete(this.paneId)
    }
  }


  // ---------- the feed (the Regency's "Sistema" reads and acts through it) ----------

  const acts = createProcessActs({
    get: name => ui.procs.get(name),
    now: () => Date.now(),
    start: name => ui.procs.start(name),
    create: (name, recipe) => ui.procs.create(name, recipe),
    stop: (name, opts) => ui.procs.stop(name, opts),
    restart: (name, opts) => ui.procs.restart(name, opts),
    use: (name, duration, purpose) => ui.procs.use(name, duration, purpose),
    release: name => ui.procs.release(name),
    paneIdOf,
    panes: {
      has: id => !!ui.panes.find(id),
      openOnDesk: (name, deskId, timeline) => ui.panes.openOnDesk(
        { id: paneIdOf(name), component: PROCESS_COMPONENT, tabComponent: PROCESS_TAB, title: name, params: { name, timeline } }, deskId) !== undefined,
      peekPane: (id, opts) => ui.panes.peekPane(id, opts?.over ? { over: opts.over, focus: false } : undefined),
      peekNew: (name, id, opts) => ui.panes.peekNew('process', { id, title: name, params: { name }, ...(opts?.over ? { over: opts.over } : {}) }) !== undefined,
    },
  })
  const feed = processEmbeds.publish({
    list: () => ui.procs.list(),
    onDidChange: listener => ui.procs.onDidChange(() => listener()),
    ...acts,
  })

  // ---------- test hooks ----------

  const shownPad = (): Pad | undefined => [...pads].find(p => p.element.isConnected) ?? [...pads][0]
  const text = (e: Element | null | undefined): string => (e?.textContent ?? '').replace(/\s+/g, ' ').trim()
  ui.test.expose('processesPad', () => {
    const pad = shownPad()
    if (!pad) return null
    const root = pad.element
    return {
      visible: pad.visible,
      view: pad.view,
      sort: pad.sort,
      sysmem: text(root.querySelector('[data-role="sysmem"]')),
      sysmemFreeMB: Number((root.querySelector<HTMLElement>('[data-role="sysmem"]'))?.dataset.freeMb ?? NaN),
      summary: text(root.querySelector('[data-role="summary"]')),
      empty: text(root.querySelector('.pr-empty')),
      badge: lastBadge ?? null,
      groups: [...root.querySelectorAll<HTMLElement>('.pr-group')].map(g => ({
        id: g.dataset.group ?? '',
        title: text(g.querySelector('.pr-group-head')),
        collapsed: g.dataset.collapsed === 'true',
        count: Number(text(g.querySelector('.pr-group-head .pr-count'))),
        rows: [...g.querySelectorAll<HTMLElement>('.pr-row')].map(r => ({
          name: r.dataset.proc ?? '', status: r.dataset.status ?? '', title: r.title,
          memory: text(r.querySelector('[data-role="memory"]')), suggest: text(r.querySelector('[data-role="free-memory"]')),
          when: text(r.querySelector('[data-role="when"]')), facts: text(r.querySelector('[data-role="facts"]')), people: text(r.querySelector('[data-role="people"]')),
          purpose: text(r.querySelector('[data-role="purpose"]')), ficha: text(r.querySelector('[data-role="ficha"]')),
          error: text(r.querySelector('[data-role="error"]')), waiting: text(r.querySelector('[data-role="waiting"]')),
          actions: [...r.querySelectorAll<HTMLButtonElement>('.pr-actions button')].map(b => b.textContent || b.dataset.action || ''),
          confirm: text(r.querySelector('[data-role="confirm"] .pr-confirm')),
        })),
      })),
      ports: [...root.querySelectorAll<HTMLElement>('.pr-port-row')].map(r => ({ port: Number(r.dataset.port), listening: r.dataset.listening === 'true', who: text(r.querySelector('[data-role="who"]')), declared: text(r.querySelector('.pr-declared')) })),
    }
  })
  ui.test.expose('processesSetContext', (text?: string) => { for (const p of pads) p.host?.setContext(text) })
  ui.test.expose('processesOpenPad', () => { ui.pads.open(PAD_ID) })
  ui.test.expose('processesMenuRun', (name: string, action: MenuAction) => { void runMenu(name, action) })
  ui.test.expose('processesOutput', (name: string) => outputs.get(paneIdOf(name))?.snapshot() ?? null)
  /** The feed's reading and acts, as the Regency calls them (the list never carries `env`). */
  ui.test.expose('processesEmbed', async (op: string, name?: string, arg?: Record<string, unknown>): Promise<unknown> => {
    switch (op) {
      case 'read': return { active: processEmbeds.active, names: processEmbeds.list().map(p => p.name), hasEnv: processEmbeds.list().some(p => 'env' in p.card), json: JSON.stringify(processEmbeds.list()) }
      case 'start': return processEmbeds.start(name!)
      case 'stop': return processEmbeds.stop(name!, arg)
      case 'restart': return processEmbeds.restart(name!, arg)
      case 'hold': return processEmbeds.hold(name!, arg)
      case 'release': return processEmbeds.release(name!)
      case 'output': return processEmbeds.output(name!, arg as { deskId: string })
      case 'peekOutput': return processEmbeds.peekOutput(name!)
      default: return undefined
    }
  })

  return [
    feed,
    ui.pads.register({
      id: PAD_ID,
      create: host => { const p = new Pad(host.state); p.host = host; p.syncContext(); return p },
    }),
    ui.panes.register({
      id: 'process', idPrefix: PROCESS_PANE_PREFIX, component: PROCESS_COMPONENT, tabComponent: PROCESS_TAB, hasSlot: false, icon: 'pulse',
      optionsOf: p => ({ id: p.id, component: PROCESS_COMPONENT, tabComponent: PROCESS_TAB, title: p.title ?? p.id.slice(PROCESS_PANE_PREFIX.length), params: p.params ?? {} }),
      create: () => new OutputPanel(), has: id => outputs.has(id),
      tab: processTab({ get: name => ui.procs.get(name), onDidChange: l => ui.procs.onDidChange(() => l()), close: id => { ui.panes.close(id) } }),
      // The process' own actions, then the minimum every tab has (hiding the tabs' × never leaves a tab without a close).
      tabMenu: (id, x, y) => {
        const name = id.slice(PROCESS_PANE_PREFIX.length)
        const p = ui.procs.get(name)
        ui.menus.context(x, y, [
          ...(p ? [...menuEntries(p, { inPane: true }), 'sep' as const] : []),
          { id: 'processes.copy-link', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', run: () => ui.panes.copyLink(id) },
          { id: 'processes.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
          'sep',
          { id: 'processes.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar painel', run: () => ui.panes.close(id) },
        ])
      },
    }),
    ui.commands.registerCommand(OPEN_COMMAND, () => ui.pads.open(PAD_ID)),
    ui.procs.onDidChange(e => {
      if (e.names) for (const n of e.names) if (!ui.procs.get(n)) rows.delete(n)
      redraw()
    }),
    ui.agents.onDidChange(() => redraw()),
    { dispose: () => { if (clock) clearInterval(clock); if (memClock) clearInterval(memClock) } },
  ]
}
