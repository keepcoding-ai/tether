// The processes extension's renderer side: the pad "Processos" (pad.ts, on the agent-resources mold) and the `process` pane.
// The pad lists tetherd's background processes by agent, with "Pedem atenção" (unseen notices) first; a row shows the state
// and time, ports as links, memory, who started it and who uses it, the ficha, and its actions in view (watch, restart, stop,
// start) and the "⋯" (copy the command, the history, the output as a tab, hold or let go, forget into the Lixeira); its icon
// counts only what asks for attention, cleared when the person opens the process. "Portas" shows who listens where. Looking
// never acts: opening, hovering, switching views, the "⋯", the detail and the output pane change no process; every effect
// comes from a labelled button. A stop or restart that others' uses refuse asks in the core's dialog (waiting is the
// default, going ahead is destructive); forgetting confirms on the row (or the card) itself.
// A process seen up close (process-view.ts) is the pad's detail and the `process` pane: its card, its output live and read
// only, and its timeline. Data lives in the core (TetherUi.procs).
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { ContextMenuEntry, Disposable, TetherUi } from '../../app/renderer/ext-api.ts'
import { createActionBar } from '../../app/renderer/action-bar.ts'
import { openLink } from '../../app/renderer/link-open.ts'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import {
  ACTION_LABELS, commandLine, fichaView, FORCE_REASON, FORGET_CONFIRM, FORGOTTEN, HOLD_DURATION, HOLD_PURPOSE, inUseDialog, markOf, MENU_LABELS, menuActions,
  othersUses, rowActions, type MenuAction, type RowAction, WAIT_MS, waitingText, whenText,
} from './proc-rules.ts'
import { button, cardParts, el } from './card-parts.ts'
import { ATTENTION, ownerKey, YOU_LABEL } from './pad-records.ts'
import { fichaRows } from './pad-problems.ts'
import { fichaGrid, problemView } from './pad-problem-view.ts'
import { ProcessPads } from './pad.ts'
import { rowBarStats } from './pad-row-actions.ts'
import { ProcessView, type ProcessSnapshot } from './process-view.ts'
import { processTab } from './tab.ts'
import { createProcessActs, processEmbeds } from './embed.ts'
import { manifest, OPEN_COMMAND, PAD_ID, PROCESS_COMPONENT, PROCESS_PANE_PREFIX, PROCESS_TAB } from './manifest.ts'

export { manifest }

/** The first line of a refusal: tetherd's board continues with the CLI's options, which the app offers as buttons. */
const firstLine = (text: string): string => text.split('\n')[0] ?? text
const paneIdOf = (name: string): string => `${PROCESS_PANE_PREFIX}${name}`

/** Where a process is seen up close: the pad's detail, or its own tab. */
type Where = 'detail' | 'pane'

export function activate(ui: TetherUi): IDisposable[] {
  const outputs = new Map<string, OutputPanel>()
  /** Every process seen up close (the pad's details and the panes): repainted when the person's own state of a row changes. */
  const views = new Set<ProcessView>()
  const details = new Map<string, ProcessView>()
  const parts = cardParts({ agent: s => ui.agents.get(s), emblem: s => ui.panes.personEmblem(s), focusAgent: s => { ui.agents.focus(s) }, openUrl: url => openLink({ kind: 'external', url }) })
  const pads: ProcessPads = new ProcessPads(ui, parts, {
    act: (name, a) => { void runAction(name, a) },
    rowEntries: name => rowEntries(name),
    rowMenu: (x, y, opener, rows, name) => {
      ui.menus.context(x, y, rows ?? rowEntries(name), opener, { menu: 'row', label: 'Processos: linha', strip: false, preset: true })
    },
    forget: name => { void forget(name) },
    cancelForget: name => { pads.rowOf(name).confirmForget = false; pads.touch(name) },
    detail: (name, host, timeline) => {
      // Looking at the process is the look that clears the notice: the row leaves "Pedem atenção" for its agent's group.
      if (ui.procs.get(name)?.attention) void ui.procs.seen(name)
      const view = new ProcessView({ ui, paintCard: (card, n, p, v) => paintCard(card, n, p, v, 'detail') }, name, { timeline, parent: host })
      views.add(view)
      details.set(name, view)
      return { dispose: () => { views.delete(view); if (details.get(name) === view) details.delete(name); view.dispose() } }
    },
  }, name => { for (const v of views) if (v.name === name) v.paint() })

  // ---------- acts ----------

  const showError = (name: string, r: Reply): boolean => {
    const row = pads.rowOf(name)
    if (r.t === 'error') { row.error = r.code === 'proc-in-use' ? firstLine(r.message) : r.message; pads.touch(name); return true }
    if (row.error !== undefined) { row.error = undefined; pads.touch(name) }
    return false
  }

  /** Stop or restart: straight when nobody else uses it; with others' uses, the dialog (wait is the default, now is destructive). */
  async function guarded(name: string, action: 'stop' | 'restart'): Promise<void> {
    const row = pads.rowOf(name)
    if (row.busy) return
    const act = (opts: { waitMs?: number; force?: string }): Promise<Reply> => action === 'stop' ? ui.procs.stop(name, opts) : ui.procs.restart(name, opts)
    row.busy = true
    row.error = undefined
    pads.touch(name)
    try {
      let r = await act({})
      if (r.t === 'error' && r.code === 'proc-in-use') {
        const p = ui.procs.get(name)
        const answer = await ui.dialogs.ask(inUseDialog(name, action, othersUses(p ?? { uses: [] })))
        if (answer.choice === 'wait') {
          row.waitingUntil = Date.now() + WAIT_MS
          pads.touch(name)
          r = await act({ waitMs: WAIT_MS })
          row.waitingUntil = undefined
        } else if (answer.choice === 'force') r = await act({ force: FORCE_REASON })
        else return
      }
      showError(name, r)
    } finally {
      row.busy = false
      pads.touch(name)
    }
  }

  /** The pad's detail of a process (its card and output), the pad opened first. */
  function openDetail(name: string, timeline: boolean): void {
    ui.pads.open(PAD_ID)
    pads.shown()?.openDetail(name, timeline)
  }

  async function runAction(name: string, a: RowAction): Promise<void> {
    if (a === 'output') { openDetail(name, false); return }
    if (a === 'stop' || a === 'restart') { await guarded(name, a); return }
    const row = pads.rowOf(name)
    row.busy = true
    row.error = undefined
    pads.touch(name)
    try { showError(name, await ui.procs.start(name)) } finally { row.busy = false; pads.touch(name) }
  }

  async function runMenu(name: string, a: MenuAction, where: 'row' | Where): Promise<void> {
    const p = ui.procs.get(name)
    if (!p) return
    switch (a) {
      case 'copy-command': ui.shell.writeClipboard(commandLine(p.card)); return
      case 'history': { const d = where === 'detail' ? details.get(name) : undefined; if (d) d.setTimeline(true); else openDetail(name, true); return }
      case 'pane': openOutput(name, false); return
      case 'hold': showError(name, await ui.procs.use(name, HOLD_DURATION, HOLD_PURPOSE)); return
      case 'release': showError(name, await ui.procs.release(name)); return
      case 'forget': pads.rowOf(name).confirmForget = true; pads.touch(name); return
    }
  }

  /** "Esquecer": the process goes to the Lixeira (tetherd's `proc rm` as the person); the reserve gives it back until it expires. */
  async function forget(name: string): Promise<void> {
    const row = pads.rowOf(name)
    row.confirmForget = false
    row.busy = true
    pads.touch(name)
    try {
      showError(name, await ui.procs.forget(name))
    } finally { row.busy = false; if (ui.procs.get(name)) pads.touch(name) }
  }

  const MENU_ICONS: Record<MenuAction, string> = {
    'copy-command': 'copy', history: 'clock-counter-clockwise', pane: 'arrow-square-out', hold: 'push-pin', release: 'push-pin-fill', forget: 'trash',
  }
  /** The "⋯" rows of a process: a tab offers no "Histórico" (its own timeline button) nor "Abrir em guia" (it is the tab). */
  const menuEntries = (p: ProcState, where: 'row' | Where): ContextMenuEntry[] => menuActions(p)
    .filter(a => !(where === 'pane' && (a === 'history' || a === 'pane')))
    .map(a => ({
      // hold and release are one toggle row: one id for both states.
      id: `processes.${a === 'release' ? 'hold' : a}`,
      icon: MENU_ICONS[a],
      label: MENU_LABELS[a],
      ...(a === 'forget' ? { danger: true } : {}),
      run: () => { void runMenu(p.name, a, where) },
    }))

  /** The card's bar: one per process seen up close (the surface "Processos: cartão", where the person pins what she wants). */
  const CARD_SURFACE = 'ext:processes:card'
  const ACTION_ICONS: Record<RowAction, string> = { output: 'terminal-window', restart: 'arrow-clockwise', stop: 'stop-circle', start: 'play' }

  /** A row's labelled actions as its bar's rows (pinned as texts; stop in danger), then the "⋯" rows; busy: not pressable. */
  function rowEntries(name: string): ContextMenuEntry[] {
    const p = ui.procs.get(name)
    if (!p) return []
    const busy = !!pads.row(name)?.busy
    const acts: ContextMenuEntry[] = rowActions(p).map(a => ({
      id: `processes.${a}`, icon: ACTION_ICONS[a], label: ACTION_LABELS[a], pin: 'primary' as const,
      ...(a === 'stop' ? { danger: true } : {}), ...(busy ? { disabled: true } : {}),
      run: () => { void runAction(name, a) },
    }))
    return [...acts, 'sep', ...menuEntries(p, 'row')]
  }

  /** The card's labelled actions as the bar's rows (pinned as texts; stop in danger), then the menu's rows. */
  function barEntries(p: ProcState, where: Where): ContextMenuEntry[] {
    const busy = !!pads.row(p.name)?.busy
    const acts: ContextMenuEntry[] = rowActions(p)
      .filter(a => a !== 'output')
      .map(a => ({
        id: `processes.${a}`, icon: ACTION_ICONS[a], label: ACTION_LABELS[a], pin: 'primary' as const,
        ...(a === 'stop' ? { danger: true } : {}), ...(busy ? { disabled: true } : {}),
        run: () => { void runAction(p.name, a) },
      }))
    return [...acts, 'sep', ...menuEntries(p, where)]
  }

  /** The card's action bar, or its forget confirmation; what it returns is disposed at the card's next paint. */
  function cardActions(p: ProcState, where: Where, sink: Disposable[]): HTMLElement {
    const box = el('div', 'pr-actions')
    if (pads.row(p.name)?.confirmForget) {
      box.dataset.role = 'confirm'
      box.append(el('span', 'pr-confirm', FORGET_CONFIRM),
        button('pr-btn danger', MENU_LABELS.forget, () => { void forget(p.name) }),
        button('pr-btn', 'Cancelar', () => { pads.rowOf(p.name).confirmForget = false; pads.touch(p.name) }))
      return box
    }
    const bar = createActionBar({
      entries: () => barEntries(p, where),
      label: `Ações de ${p.name}`,
      surface: { id: CARD_SURFACE, label: 'Processos: cartão' },
      moreLabel: `Mais ações de ${p.name}`,
      actions: { 'processes.restart': 'restart', 'processes.stop': 'stop', 'processes.start': 'start' },
      openMenu: (x, y, opener, rows) => ui.menus.context(x, y, rows ?? barEntries(p, where), opener, { menu: 'card', label: 'Processos: cartão', strip: false, preset: true }),
    })
    const more = bar.element.querySelector<HTMLElement>('.ab-more')
    if (more) more.dataset.action = 'more'
    sink.push(bar)
    box.append(bar.element)
    return box
  }

  /** The card: name, state, "Abrir em guia" (in the pad), the timeline's toggle, what it is for, the facts, the people, the ficha, the actions. */
  function paintCard(card: HTMLElement, name: string, p: ProcState | undefined, view: ProcessView, where: Where): Disposable[] {
    const sink: Disposable[] = []
    const top = el('div', 'pr-card-l1')
    const mark = el('span', 'pr-mark')
    mark.dataset.mark = p ? markOf(p) : 'idle'
    top.append(mark, el('span', 'pr-name', name))
    const state = el('span', 'pr-when', p ? whenText(p) : FORGOTTEN)
    state.dataset.role = 'when'
    top.append(state, el('span', 'pr-grow'))
    if (where === 'detail' && p) {
      const tab = button('pr-btn ghost', MENU_LABELS.pane, () => openOutput(name, view.timelineShown))
      tab.dataset.action = 'pane'
      top.append(tab)
    }
    const tl = button('pr-btn ghost', 'Linha do tempo', () => view.setTimeline(!view.timelineShown))
    tl.setAttribute('aria-pressed', String(view.timelineShown))
    tl.dataset.action = 'timeline'
    top.append(tl)
    const lines: HTMLElement[] = [top]
    if (p && where === 'detail') {
      // The model's detail: the problem it carries (if any), then the ficha; the output follows (process-view.ts).
      const problem = pads.problemOf(p.name)
      if (problem) lines.push(problemView(problem, { picked: pads.picked, answer: (id, act) => pads.answer(id, act), who: (slotId, said) => (slotId && ui.agents.get(slotId) ? ui.agents.nameOf(slotId) : said) }))
      const owner = pads.ownerLabel(ownerKey(p))
      const port = problem?.kind === 'port' && problem.state !== 'resolved' ? Number(problem.id.slice(5)) : undefined
      lines.push(fichaGrid(fichaRows(p, owner === YOU_LABEL ? 'você' : owner, port)))
      const r = pads.row(p.name)
      if (r?.waitingUntil) lines.push(el('div', 'pr-wait', waitingText(r.waitingUntil)))
      if (r?.error) lines.push(el('div', 'pr-err', r.error))
      if (p.status === 'failed' && p.error) lines.push(el('div', 'pr-err', p.error))
      lines.push(cardActions(p, where, sink))
      card.title = p.card.description ?? ''
    } else if (p) {
      const purpose = fichaView(p).purpose
      if (purpose) { const l = el('div', 'pr-purpose', purpose); l.dataset.role = 'purpose'; l.title = purpose; lines.push(l) }
      const l2 = el('div', 'pr-l2')
      parts.facts(p, l2)
      if (l2.childNodes.length) lines.push(l2)
      const l3 = el('div', 'pr-l3')
      parts.people(p, l3)
      if (l3.childNodes.length) lines.push(l3)
      const ficha = el('div', 'pr-l3')
      ficha.dataset.role = 'ficha'
      parts.ficha(p, ficha)
      if (ficha.childNodes.length) lines.push(ficha)
      const r = pads.row(p.name)
      if (r?.waitingUntil) lines.push(el('div', 'pr-wait', waitingText(r.waitingUntil)))
      if (r?.error) lines.push(el('div', 'pr-err', r.error))
      if (p.status === 'failed' && p.error) lines.push(el('div', 'pr-err', p.error))
      lines.push(cardActions(p, where, sink))
      card.title = p.card.description ?? ''
    }
    // A repaint takes the focused button with it (Aplicar after the answer): the focus stays in the card, so Esc still goes back.
    const hadFocus = card.contains(document.activeElement)
    card.replaceChildren(...lines)
    if (hadFocus) { card.tabIndex = -1; card.focus({ preventScroll: true }) }
    return sink
  }

  // ---------- the output pane ----------

  function openOutput(name: string, timeline: boolean): void {
    // Looking at the output is the look that clears the notice.
    if (ui.procs.get(name)?.attention) void ui.procs.seen(name)
    const id = paneIdOf(name)
    const live = outputs.get(id)
    if (ui.panes.find(id)) {
      ui.panes.reveal(id)
      if (timeline) live?.view?.setTimeline(true)
      return
    }
    ui.panes.open({ id, component: PROCESS_COMPONENT, tabComponent: PROCESS_TAB, title: name, params: { name, timeline } })
  }

  class OutputPanel implements IContentRenderer {
    readonly element = el('div', 'pr-pane')
    view: ProcessView | undefined
    private paneId = ''

    init(p: GroupPanelPartInitParameters): void {
      const params = p.params as { name?: string; timeline?: boolean }
      const name = String(params.name ?? p.api.id.slice(PROCESS_PANE_PREFIX.length))
      this.paneId = p.api.id
      outputs.set(this.paneId, this)
      this.view = new ProcessView({
        ui,
        paintCard: (card, n, proc, v) => paintCard(card, n, proc, v, 'pane'),
        onTimeline: open => { p.api.updateParameters({ name, timeline: open }); ui.layout.scheduleSave() },
      }, name, { timeline: params.timeline !== false, parent: this.element })
      views.add(this.view)
    }

    dispose(): void {
      if (this.view) { views.delete(this.view); this.view.dispose() }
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

  const text = (e: Element | null | undefined): string => (e?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const rowIndex = (r: HTMLElement): number => Number(/translateY\((-?\d+(?:\.\d+)?)px\)/.exec(r.style.transform)?.[1] ?? 0)
  ui.test.expose('processesPad', (reset?: boolean) => {
    const pad = pads.shown()
    if (!pad) return null
    const root = pad.element
    const view = pad.testView(!!reset)
    const counts = new Map<string, number>()
    const ownerOf = new Map<string, string>()
    for (const r of pads.allRecords()) { counts.set(r.owner, (counts.get(r.owner) ?? 0) + 1); ownerOf.set(r.id, r.owner) }
    type Row = Record<string, unknown>
    const groups: { id: string; owner: string; title: string; summary: string; collapsed: boolean; count: number; agentLink: boolean; rows: Row[] }[] = []
    const empty = root.querySelector<HTMLElement>('.rpad-list .rpad-empty')
    for (const r of [...root.querySelectorAll<HTMLElement>('.rpad-list .rpad-row')].sort((a, b) => rowIndex(a) - rowIndex(b))) {
      const key = r.dataset.key ?? ''
      if (key.startsWith('g:')) {
        const owner = key.slice(2)
        groups.push({
          id: owner === ATTENTION ? 'attention' : owner, owner, title: text(r.querySelector('.rpad-owner')), summary: text(r.querySelector('.rpad-summary')),
          collapsed: !r.classList.contains('is-open'), count: counts.get(owner) ?? 0, agentLink: r.classList.contains('is-agent'), rows: [],
        })
        continue
      }
      const box = r.querySelector<HTMLElement>('.pr-r')
      if (!box) continue
      const status = box.querySelector<HTMLElement>('.pr-status')
      if (!groups.length) {
        // Scrolled past its group's header: the rows in view still belong to it (the header is just out of the DOM).
        const owner = ownerOf.get(box.dataset.proc ?? '') ?? ''
        groups.push({ id: owner === ATTENTION ? 'attention' : owner, owner, title: '', summary: '', collapsed: false, count: counts.get(owner) ?? 0, agentLink: false, rows: [] })
      }
      groups.at(-1)!.rows.push({
        name: box.dataset.proc ?? '', status: box.dataset.status ?? '', title: box.title, state: r.dataset.state ?? '',
        memory: text(box.querySelector('[data-role="memory"]')), problem: text(box.querySelector('[data-role="problem"]')), dot: box.querySelector<HTMLElement>('.pr-mark')?.dataset.mark ?? '', suggest: text(box.querySelector('[data-role="free-memory"]')),
        when: text(box.querySelector('[data-role="when"]')), facts: text(box.querySelector('[data-role="facts"]')), people: text(box.querySelector('[data-role="people"]')),
        purpose: text(box.querySelector('[data-role="purpose"]')), ficha: text(box.querySelector('[data-role="ficha"]')),
        error: status?.dataset.role === 'error' ? text(status) : '', waiting: status?.dataset.role === 'waiting' ? text(status) : '',
        failed: status?.dataset.role === 'failed' ? text(status) : '',
        actions: box.querySelector<HTMLElement>('.pr-acts > .action-bar')?.hidden ? [] : [...box.querySelectorAll<HTMLButtonElement>('.pr-acts > .action-bar > button')].filter(b => !b.hidden).map(b => (b.dataset.action === 'more' ? 'more' : b.dataset.label ?? b.textContent ?? '')),
        confirm: box.querySelector<HTMLElement>('[data-role="confirm"]')?.hidden === false ? text(box.querySelector('[data-role="confirm"] .pr-confirm')) : '',
      })
    }
    const sys = root.querySelector<HTMLElement>('[data-role="sysmem"]')
    return {
      visible: pad.visible,
      view: pad.view,
      mode: view.mode,
      detail: pad.detailOf() ?? null,
      sort: (pad.serialize() as { sort: string }).sort,
      sysmem: pad.view === 'procs' ? text(sys) : '',
      sysmemFreeMB: Number(sys?.dataset.freeMb ?? NaN),
      summary: view.header,
      footer: view.footer,
      empty: empty && !empty.hidden ? text(empty) : '',
      badge: pads.attentionCount() ? { count: pads.attentionCount() } : null,
      strip: view.strip,
      crumb: view.crumb ?? null,
      problem: (() => {
        const b = root.querySelector<HTMLElement>('.pr-pbox')
        if (!b || view.mode !== 'detail') return null
        return {
          id: b.dataset.problem ?? '', state: b.dataset.state ?? '', stateText: text(b.querySelector('[data-role="problem-state"]')), title: text(b.querySelector('.pr-ptitle')),
          sides: [...b.querySelectorAll('.pr-side .pr-t1')].map(e => text(e)),
          options: [...b.querySelectorAll<HTMLElement>('.pr-opt')].map(o => ({ id: o.dataset.option ?? '', label: text(o.querySelector('b')), recommended: o.classList.contains('is-rec'), checked: !!o.querySelector<HTMLInputElement>('input')?.checked })),
          timeline: [...b.parentElement!.querySelectorAll('.pr-step .pr-t1')].map(e => text(e)),
        }
      })(),
      ficha: [...root.querySelectorAll('[data-role="ficha-grid"] > span')].map(e => text(e)).join(' '),
      groups,
      ports: [...root.querySelectorAll<HTMLElement>('.pr-port-row')].map(r => ({ port: Number(r.dataset.port), listening: r.dataset.listening === 'true', who: text(r.querySelector('[data-role="who"]')), declared: text(r.querySelector('.pr-declared')) })),
      clock: { ...pads.clockStats },
      rowBars: rowBarStats.live,
      stats: view,
    }
  })
  ui.test.expose('processesPadExpand', (owner?: string) => { pads.expandAll(owner) })
  ui.test.expose('processesPadTick', (aheadMs = 0) => pads.tick(Date.now() + aheadMs))
  ui.test.expose('processesSetContext', (t?: string) => { pads.shown()?.setContextText(t) })
  ui.test.expose('processesOpenPad', () => { ui.pads.open(PAD_ID) })
  ui.test.expose('processesMenuRun', (name: string, action: MenuAction) => { void runMenu(name, action, 'row') })
  ui.test.expose('processesOutput', (name: string): ProcessSnapshot | null => outputs.get(paneIdOf(name))?.view?.snapshot() ?? null)
  ui.test.expose('processesDetail', (): (ProcessSnapshot & { name: string }) | null => {
    const name = pads.shown()?.detailOf()
    const d = name ? details.get(name) : undefined
    return d && name ? { name, ...d.snapshot() } : null
  })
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
    ...pads.register(),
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
          ...(p ? [...menuEntries(p, 'pane'), 'sep' as const] : []),
          { id: 'processes.copy-link', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', run: () => ui.panes.copyLink(id) },
          { id: 'processes.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(id) },
          'sep',
          { id: 'processes.close', sameAs: 'pane.close', icon: 'x', label: 'Fechar painel', run: () => ui.panes.close(id) },
        ])
      },
    }),
    ui.commands.registerCommand(OPEN_COMMAND, () => ui.pads.open(PAD_ID)),
  ]
}
