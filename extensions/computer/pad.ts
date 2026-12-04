// The pad "Computador": the control as the person sees it (with the agents, paused, she is using it), "Pausar" and "Retomar"
// on the pad's header, the global shortcut's line, and each agent's recent actions from its log (request `log`), with the
// thumbnails a log entry names (request `shot`, asked when drawn and kept in a small cache). Pages of PAD_PAGE through the
// log's `next`. One timer for the pad's "using now" line, not one per agent. Texts and rules in pad-rules.ts.
import type { ContextMenuEntry, PadHost, PadView, TetherUi } from '../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { ComputerLastAction, ComputerState, ComputerStatus } from './control.ts'
import type { LogPage } from './journal.ts'
import { PAD_ID } from './manifest.ts'
import {
  agentOrder, type AgentLog, countText, entryView, exportedText, exportFailedText, PAD_EMPTY, PAD_EXPORT, PAD_EXPORTING, PAD_LOADING, PAD_MORE, PAD_PAGE, PAD_PAUSE, PAD_RESUME, padBadge, padStatus,
  type PadStatus, shortcutHint,
} from './pad-rules.ts'
import { type ExportAnswer, REQUEST_EXPORT, REQUEST_LOG, REQUEST_PAUSE, REQUEST_RESUME, REQUEST_SHOT, REQUEST_STATUS, type ShotAnswer } from './wire.ts'

/** Thumbnails kept as data: URLs (the least recently drawn goes first). */
const SHOT_CACHE_MAX = 60
/** Most entries one reload of an agent's log asks (the daemon's own page cap). */
const RELOAD_MAX = 200
/** Actions arrive in bursts: the logs they touch are read again together, this long after the first. */
const RELOAD_DELAY_MS = 400

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export interface PadTestView {
  mode: string
  label: string
  detail: string
  hint: string
  empty: boolean
  agents: { slotId: string; name: string; count: string; more: boolean; export: string; entries: { tool: string; text: string; outcome: string; shots: number; shotsLoaded: number }[] }[]
  header: string[]
}

/** The pad's data and its views; `state` is what the renderer last heard of the daemon. */
export class ComputerPads {
  private readonly ui: TetherUi
  private readonly views = new Set<Pad>()
  private state: ComputerState | null = null
  private receivedAt = 0
  private shortcut: string | null | undefined
  private readonly logs = new Map<string, AgentLog>()
  private readonly names = new Map<string, string>()
  private readonly dirty = new Set<string>()
  private reloadTimer: ReturnType<typeof setTimeout> | undefined
  private statusTimer: ReturnType<typeof setTimeout> | undefined
  private loadedOnce = false
  private loading = false
  private readonly shots = new Map<string, string>()
  private readonly shotAsks = new Set<string>()
  private lastStatus: PadStatus | undefined
  /** Per agent, the line under its name about its last export (the running mark, then where it went or why it failed). */
  private readonly exports = new Map<string, string>()

  /** Where an answer of the daemon goes: main too, not only the pads (renderer.ts). */
  private readonly publish: (state: ComputerState | null) => void

  constructor(ui: TetherUi, publish: (state: ComputerState | null) => void) {
    this.ui = ui
    this.publish = publish
  }

  register(): IDisposable[] {
    return [
      this.ui.pads.register({ id: PAD_ID, create: host => new Pad(host, this) }),
      { dispose: () => { clearTimeout(this.reloadTimer); clearTimeout(this.statusTimer) } },
    ]
  }

  setShortcut(label: string | null): void { this.shortcut = label; this.redraw() }

  setState(state: ComputerState | null): void {
    this.state = state
    this.receivedAt = Date.now()
    this.redraw()
  }

  /** The last action of each slot (request `status`): their names, and their logs to read. */
  noteLast(last: readonly ComputerLastAction[]): void {
    for (const a of last) this.names.set(a.slotId, a.name)
    if (this.visible()) for (const a of last) this.dirty.add(a.slotId)
    this.scheduleReload()
  }

  /** An agent acted (event `action`): its log is read again while a pad shows. */
  noteAction(a: ComputerLastAction): void {
    this.names.set(a.slotId, a.name)
    this.dirty.add(a.slotId)
    if (this.visible()) this.scheduleReload()
  }

  status(): PadStatus { return padStatus(this.state, this.receivedAt, Date.now()) }

  /** "Exportar sessão": the daemon writes the agent's session as an HTML page; it is opened as any file, or its path is shown. */
  async exportSession(slotId: string): Promise<void> {
    if (this.exports.get(slotId) === PAD_EXPORTING) return
    this.exports.set(slotId, PAD_EXPORTING)
    this.redraw()
    try {
      const r = await this.ui.daemon.request<ExportAnswer>(REQUEST_EXPORT, { slotId, name: this.names.get(slotId) ?? this.ui.agents.nameOf(slotId) })
      const opened = await this.ui.shell.openPath(r.path).then(o => o.ok, () => false)
      this.exports.set(slotId, exportedText(r.path, opened))
    } catch (e) {
      this.exports.set(slotId, exportFailedText(e instanceof Error ? e.message : String(e)))
    }
    this.redraw()
  }

  async pause(): Promise<void> { await this.act(REQUEST_PAUSE) }
  async resume(): Promise<void> { await this.act(REQUEST_RESUME) }

  menu(): ContextMenuEntry[] {
    const s = this.status()
    return [
      { id: 'computer.pause', icon: 'pause', label: PAD_PAUSE, run: () => { void this.pause() }, ...(s.canPause ? { pin: 'primary' as const } : { disabled: true }) },
      { id: 'computer.resume', icon: 'play', label: PAD_RESUME, run: () => { void this.resume() }, ...(s.canResume ? { pin: 'highlight' as const } : { disabled: true }) },
    ]
  }

  /** A pad came into view: every agent's log is read (the first time and again after a while away). */
  shown(): void {
    for (const a of this.ui.agents.list()) this.dirty.add(a.slotId)
    for (const id of this.names.keys()) this.dirty.add(id)
    void this.reloadNow()
  }

  add(p: Pad): void { this.views.add(p) }
  remove(p: Pad): void { this.views.delete(p) }

  draw(root: HTMLElement): void {
    const s = this.status()
    root.replaceChildren()
    const head = el('div', 'cu-head')
    const line = el('div', 'cu-status')
    line.dataset.mode = s.mode
    line.append(el('span', 'cu-mark'), el('span', 'cu-label', s.label))
    head.append(line, el('div', 'cu-detail', s.detail))
    const hint = shortcutHint(this.shortcut)
    if (hint) head.append(el('div', 'cu-hint', hint))
    const body = el('div', 'cu-body')
    const agents = agentOrder(this.logs.values())
    if (agents.length === 0) body.append(el('div', 'cu-empty', this.loadedOnce ? PAD_EMPTY : PAD_LOADING))
    const now = Date.now()
    for (const a of agents) {
      const g = el('section', 'cu-agent')
      g.dataset.slot = a.slotId
      const gh = el('div', 'cu-agent-head')
      const name = el('button', 'cu-agent-name', a.name)
      name.type = 'button'
      name.title = `Ir para o painel de ${a.name}`
      name.addEventListener('click', () => { this.ui.agents.focus(a.slotId) })
      const exp = el('button', 'cu-export', PAD_EXPORT)
      exp.type = 'button'
      exp.dataset.action = 'export'
      exp.disabled = this.exports.get(a.slotId) === PAD_EXPORTING
      exp.addEventListener('click', () => { void this.exportSession(a.slotId) })
      gh.append(name, el('span', 'cu-count', countText(a.total)), exp)
      g.append(gh)
      const expLine = this.exports.get(a.slotId)
      if (expLine) g.append(el('div', 'cu-export-line', expLine))
      for (const e of a.entries) {
        const v = entryView(e, now)
        const row = el('div', 'cu-entry')
        row.dataset.outcome = v.outcome
        const l1 = el('div', 'cu-l1')
        l1.append(el('span', 'cu-when', v.when), el('span', 'cu-tool', v.tool), el('span', 'cu-ms', v.ms))
        row.append(l1)
        if (v.args) row.append(el('div', 'cu-args', v.args))
        if (v.text) row.append(el('div', 'cu-text', v.text))
        if (v.shots.length) {
          const shots = el('div', 'cu-shots')
          for (const n of v.shots) shots.append(this.thumb(a.slotId, n))
          row.append(shots)
        }
        g.append(row)
      }
      if (a.next !== undefined) {
        const more = el('button', 'cu-more', PAD_MORE)
        more.type = 'button'
        more.dataset.action = 'more'
        more.addEventListener('click', () => { void this.more(a.slotId) })
        g.append(more)
      }
      body.append(g)
    }
    root.append(head, body)
  }

  /** What the pad on screen shows (the E2E's view), or undefined when no pad is drawn. */
  testView(): PadTestView | undefined {
    const root = [...this.views].find(v => v.element.isConnected)?.element
    if (!root) return undefined
    const text = (e: Element | null): string => e?.textContent ?? ''
    return {
      mode: (root.querySelector<HTMLElement>('.cu-status')?.dataset.mode) ?? '',
      label: text(root.querySelector('.cu-label')),
      detail: text(root.querySelector('.cu-detail')),
      hint: text(root.querySelector('.cu-hint')),
      empty: !!root.querySelector('.cu-empty'),
      agents: [...root.querySelectorAll<HTMLElement>('.cu-agent')].map(g => ({
        slotId: g.dataset.slot ?? '', name: text(g.querySelector('.cu-agent-name')), count: text(g.querySelector('.cu-count')),
        more: !!g.querySelector('.cu-more'), export: text(g.querySelector('.cu-export-line')),
        entries: [...g.querySelectorAll<HTMLElement>('.cu-entry')].map(r => ({
          tool: text(r.querySelector('.cu-tool')), text: text(r.querySelector('.cu-text')), outcome: r.dataset.outcome ?? '',
          shots: r.querySelectorAll('img.cu-shot').length,
          shotsLoaded: [...r.querySelectorAll<HTMLImageElement>('img.cu-shot')].filter(i => i.complete && i.naturalWidth > 0).length,
        })),
      })),
      header: this.menu().filter((m): m is Exclude<ContextMenuEntry, 'sep'> => m !== 'sep' && !!m.pin).map(m => m.label),
    }
  }

  // ---- inside ----

  private visible(): boolean { return [...this.views].some(v => v.visible) }

  private async act(name: string): Promise<void> {
    try { this.publish(await this.ui.daemon.request<ComputerState>(name)) } catch { await this.refreshStatus() }
  }

  private async refreshStatus(): Promise<void> {
    try { this.publish(await this.ui.daemon.request<ComputerStatus>(REQUEST_STATUS)) } catch { this.publish(null) }
  }

  private redraw(): void {
    const s = this.status()
    const changed = !this.lastStatus || this.lastStatus.mode !== s.mode || this.lastStatus.canPause !== s.canPause
    this.lastStatus = s
    this.ui.pads.setBadge(PAD_ID, padBadge(s))
    for (const v of this.views) v.redraw(changed)
    clearTimeout(this.statusTimer)
    this.statusTimer = undefined
    if (s.refreshAt !== null) this.statusTimer = setTimeout(() => this.redraw(), Math.max(0, s.refreshAt - Date.now()) + 50)
  }

  private scheduleReload(): void {
    if (this.reloadTimer !== undefined || this.dirty.size === 0) return
    this.reloadTimer = setTimeout(() => { this.reloadTimer = undefined; void this.reloadNow() }, RELOAD_DELAY_MS)
  }

  private async reloadNow(): Promise<void> {
    if (this.loading) { this.scheduleReload(); return }
    this.loading = true
    const ids = [...this.dirty]
    this.dirty.clear()
    try {
      await Promise.all(ids.map(async id => {
        const had = this.logs.get(id)
        const limit = Math.min(RELOAD_MAX, Math.max(PAD_PAGE, had?.entries.length ?? 0))
        const page = await this.ui.daemon.request<LogPage>(REQUEST_LOG, { slotId: id, limit }).catch(() => undefined)
        if (!page) return
        this.put(id, page.entries, page)
      }))
    } finally {
      this.loading = false
      this.loadedOnce = true
    }
    this.redraw()
  }

  private async more(slotId: string): Promise<void> {
    const had = this.logs.get(slotId)
    if (!had || had.next === undefined) return
    const page = await this.ui.daemon.request<LogPage>(REQUEST_LOG, { slotId, offset: had.next, limit: PAD_PAGE }).catch(() => undefined)
    if (!page) return
    this.put(slotId, [...had.entries, ...page.entries], page)
    this.redraw()
  }

  private put(slotId: string, entries: LogPage['entries'], page: LogPage): void {
    const name = this.names.get(slotId) ?? this.ui.agents.nameOf(slotId)
    const log: AgentLog = { slotId, name, entries, total: page.total, lastAt: entries[0]?.at ?? 0 }
    if (page.next !== undefined) log.next = page.next
    this.logs.set(slotId, log)
  }

  private thumb(slotId: string, name: string): HTMLImageElement {
    const key = `${slotId}/${name}`
    const img = el('img', 'cu-shot')
    img.alt = 'Miniatura da tela'
    img.dataset.key = key
    const url = this.shots.get(key)
    if (url) {
      this.shots.delete(key); this.shots.set(key, url)
      img.src = url
    } else void this.askShot(slotId, name, key)
    return img
  }

  private async askShot(slotId: string, name: string, key: string): Promise<void> {
    if (this.shotAsks.has(key)) return
    this.shotAsks.add(key)
    try {
      const r = await this.ui.daemon.request<ShotAnswer | null>(REQUEST_SHOT, { slotId, name }).catch(() => null)
      if (!r || typeof r.base64 !== 'string') return
      const url = `data:${r.mime};base64,${r.base64}`
      this.shots.set(key, url)
      while (this.shots.size > SHOT_CACHE_MAX) this.shots.delete(this.shots.keys().next().value as string)
      for (const v of this.views) for (const i of v.element.querySelectorAll<HTMLImageElement>('img.cu-shot')) if (i.dataset.key === key) i.src = url
    } finally {
      this.shotAsks.delete(key)
    }
  }
}

class Pad implements PadView {
  readonly element = el('div', 'cu-pad')
  visible = true
  private readonly host: PadHost
  private readonly pads: ComputerPads

  constructor(host: PadHost, pads: ComputerPads) {
    this.host = host
    this.pads = pads
    this.element.dataset.pad = PAD_ID
    pads.add(this)
    pads.draw(this.element)
    pads.shown()
  }

  redraw(menuChanged: boolean): void {
    this.pads.draw(this.element)
    if (menuChanged) this.host.menuChanged()
  }

  menu(): ContextMenuEntry[] { return this.pads.menu() }

  focus(): void { this.element.querySelector<HTMLElement>('button')?.focus() }

  setVisible(visible: boolean): void {
    const was = this.visible
    this.visible = visible
    if (visible && !was) this.pads.shown()
  }

  dispose(): void { this.pads.remove(this) }
}
