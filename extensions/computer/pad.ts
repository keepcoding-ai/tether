// The pad "Computador": the control's state lives in the bar's context ("· ninguém usando", "· knot-m7 usando", "· pausado"),
// with "Pausar" / "Retomar" on the pad's header; a card shows only while an agent holds the mouse (who, since when, doing what,
// "Parar"); errors that left an agent stopped go to the requests strip (session-rules.ts stoppedRequests); below, the agents'
// computer-use sessions on the resources mold
// (app/renderer/resource-pad.ts, with its management): grouped by agent (its name goes to its pane), a row per session on the
// 'thumb' layout (its last screen as the mark; the start above 'actions · failures · what it is doing'; the duration at the
// end). On hover the row's bar has the red action (⏹ Parar on a live session, ✕ Fechar on one that ended) and ▶ the replay;
// "Exportar sessão" is in the row's ⋯. A live session is in use while its agent holds the mouse (closing it asks); one that
// ended by itself (the control went back, its lease ran out, its agent left) stays on the list as abandoned until it is closed
// or cleaned ("Limpar N"). The close and the reopen reach the daemon (REQUEST_CLOSE, REQUEST_REOPEN: the person's end of a
// session, sessions.ts). A session's detail is its replay (replay.ts). Rules in pad-rules.ts and session-rules.ts.
//
// What it costs (mind: a tela leve do tether):
//   - the sessions are read when a pad shows (request `sessions`); an agent's action re-reads that agent's sessions only, a
//     change of the lifecycle (event `resources`) the list, both coalesced (one read per RELOAD_DELAY_MS) and only while a pad
//     shows; hidden, a change only marks the list stale;
//   - a re-read pushes each record through the mold's upsert, which leaves a record that shows the same alone;
//   - a row's screen is asked only when the row is in view (ONE IntersectionObserver per pad, rooted at the list's scroller,
//     no layout read of ours), once: the cache holds more screens than the list can have rows, so scrolling back asks nothing;
//   - one timer for the pad's "using now" card (its lapse, and its minutes while it shows), not one per agent; one timer for the
//     next session that turns stopped on an error, armed only while a pad shows.
import { identityOf, ownerMarkOf, type Identity } from '../../app/renderer/agent-identity.ts'
import { createResourcePad, type ResourcePad, type ResourcePadTestView } from '../../app/renderer/resource-pad.ts'
import { createRowPins, type RowPins } from '../../app/renderer/resource-pad-pins.ts'
import { icon } from '../../app/renderer/icons.ts'
import type { ResourceRecord, RowAction } from '../../app/renderer/resource-pad-rules.ts'
import type { ContextMenuEntry, PadHost, PadView, TetherUi } from '../../app/renderer/ext-api.ts'
import { RETENTION_KEY, retentionDaysOf, type ResourceCounts } from '../../app/shared/resource-life.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { ComputerLastAction, ComputerState, ComputerStatus } from './control.ts'
import type { LogPage } from './journal.ts'
import { PAD_ID } from './manifest.ts'
import { frameView } from './frame-rules.ts'
import { barContext, doingText, exportedText, exportFailedText, type LiveCard, liveCard, PAD_EMPTY, PAD_EXPORT, PAD_EXPORTING, padBadge, padMenuRows, padStatus, type PadStatus, shortcutHint } from './pad-rules.ts'
import { openReplay, type ReplayDeps, type ReplayHandle, type ReplayTestView } from './replay.ts'
import { openReplayCard, registerReplayPane } from './replay-pane.ts'
import type { ComputerSession } from './sessions.ts'
import type { PadRequest } from '../../app/renderer/resource-pad-rules.ts'
import {
  COMPUTER_REQUEST_KINDS, type ComputerResourceService, computerAdapter, failuresText, nextStopAt, SESSION_WORDS, sessionLeaseText, sessionOfRequest,
  readSeen, REPLAY_ACTION, SEEN_KEY, SEEN_MAX, sessionActions, sessionCrumb, sessionListed, sessionRecord, shotKey, stoppedRequests,
} from './session-rules.ts'
import {
  type ExportAnswer, REQUEST_CLOSE, REQUEST_EMPTY, REQUEST_EXPORT, REQUEST_LOG, REQUEST_PAUSE, REQUEST_RELEASE, REQUEST_REOPEN, REQUEST_RESOURCES, REQUEST_RESTORE,
  REQUEST_RESUME, REQUEST_SESSIONS, REQUEST_SHOT, REQUEST_STATUS, type ShotAnswer,
} from './wire.ts'

/**
 * Screens kept as data: URLs (the least recently used goes first). More than the rows a pad's list can hold (the rows in view,
 * the overscan and the pool of a tall pad stay under a hundred), so scrolling back and forth never asks a screen twice.
 */
const loadSeen = (): string[] => { try { return readSeen(localStorage.getItem(SEEN_KEY)) } catch { return [] } }
const saveSeen = (seen: ReadonlySet<string>): void => { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen])) } catch { /* storage unavailable: seen lives for the session */ } }

export const SHOT_CACHE_MAX = 160
/** Originals kept in memory (a native PNG is ~1 MB): the few around the step on screen. */
export const ORIGINAL_CACHE_MAX = 6
/** Captures known to have no original (older records, removed by the caps), so they are not asked again. */
const NO_ORIGINAL_MAX = 512
/** Actions arrive in bursts: what they touch is read again together, this long after the first. */
const RELOAD_DELAY_MS = 400

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export interface PadTestRow {
  key: string
  kind: 'group' | 'item'
  owner?: string
  name?: string
  summary?: string
  open?: boolean
  agentLink?: boolean
  id?: string
  state?: string
  start?: string
  duration?: string
  actions?: string
  failures?: string
  thumb?: string
  thumbLoaded?: boolean
  /** The row's bar (the ids of its icons, in order) and whether it is in use / abandoned / free. */
  bar?: string
  use?: string
}

export interface PadTestView {
  mode: string
  label: string
  detail: string
  hint: string
  /** The bar's context ('knot-m7 usando', 'ninguém usando'). */
  context: string
  /** The live card, while an agent holds the mouse. */
  live: { title: string; detail: string } | null
  /** The requests strip's text ('' when hidden). */
  strip: string
  header: string[]
  /** The empty state ("Nenhum agente usou o computador ainda"). */
  empty: boolean
  exportLine: string
  view: ResourcePadTestView
  /** The undo line's text ('' when none shows). */
  undo: string
  rows: PadTestRow[]
  /** Screens asked of the daemon since the last reset: how many and which. */
  shots: { requests: number; keys: string[]; originals: number }
  replay?: ReplayTestView
}

/** The pad's data and its views; `state` is what the renderer last heard of the daemon. */
export class ComputerPads {
  private readonly ui: TetherUi
  private readonly views = new Set<Pad>()
  private state: ComputerState | null = null
  private receivedAt = 0
  private shortcut: string | null | undefined
  private statusTimer: ReturnType<typeof setTimeout> | undefined
  private lastStatus: PadStatus | undefined
  /** The sessions as last read (active and closed of every agent), and each agent's ids among them. */
  private readonly sessions = new Map<string, ComputerSession>()
  private readonly bySlot = new Map<string, Set<string>>()
  /** Each agent's active session (one at a time): the row whose 'in use' follows the agent's turn, found without a scan. */
  private readonly activeBySlot = new Map<string, string>()
  /** The agent that held the mouse when the rows were last redrawn for it. */
  private heldBy: string | undefined
  /** The sessions running now (state 'active'), kept per put and drop: the icon's neutral number, never a scan. */
  private running = 0
  private readonly names = new Map<string, string>()
  private loaded = false
  private stale = true
  private readonly dirtySlots = new Set<string>()
  private reloadTimer: ReturnType<typeof setTimeout> | undefined
  private reloading = false
  private counts: ResourceCounts | undefined
  private readonly shots = new Map<string, string>()
  private readonly shotAsks = new Map<string, Promise<string | undefined>>()
  private shotRequests = 0
  private readonly originals = new Map<string, string>()
  private readonly noOriginal = new Set<string>()
  private readonly originalAsks = new Map<string, Promise<string | undefined>>()
  private originalRequests = 0
  private shotKeys: string[] = []
  private readonly exporting = new Set<string>()
  /** Each agent's last tool (event `action`): what the live card says it is doing. */
  private readonly lastTool = new Map<string, string>()
  /** The sessions whose stopping error the person already looked at (their request is gone). */
  private readonly seen = new Set<string>(loadSeen())
  private requests: PadRequest[] = []
  private requestsSig = ''
  private stopTimer: ReturnType<typeof setTimeout> | undefined
  /** The line under the pad's state about the last export (the running mark, then where it went or why it failed). */
  private exportLine = ''
  readonly adapter: ReturnType<typeof computerAdapter>

  /** Where an answer of the daemon goes: main too, not only the pads (renderer.ts). */
  private readonly publish: (state: ComputerState | null) => void

  /** How many days a closed session stays (the closed footer's "somem em N dias"). */
  retentionDays(): number { return retentionDaysOf(this.ui.settings.get<number>(RETENTION_KEY)) }

  constructor(ui: TetherUi, publish: (state: ComputerState | null) => void) {
    this.ui = ui
    this.publish = publish
    const req = <T>(name: string, args?: unknown): Promise<T> => ui.daemon.request<T>(name, args)
    const svc: ComputerResourceService = {
      counts: () => req<ResourceCounts>(REQUEST_RESOURCES),
      reserved: () => req<ComputerSession[]>(REQUEST_SESSIONS, { reserved: true }),
      restore: async id => (await req<{ restored: boolean }>(REQUEST_RESTORE, { id })).restored,
      empty: async ids => (await req<{ emptied: string[] }>(REQUEST_EMPTY, ids ? { ids: [...ids] } : {})).emptied,
      release: async (slotId, ids) => (await req<{ released: number }>(REQUEST_RELEASE, { slotId, ids: [...ids] })).released,
      close: async (slotId, ids) => (await req<{ closed: number }>(REQUEST_CLOSE, { slotId, ids: [...ids] })).closed,
      reopen: async (slotId, ids) => (await req<{ reopened: number }>(REQUEST_REOPEN, { slotId, ids: [...ids] })).reopened,
    }
    this.adapter = computerAdapter(svc)
  }

  register(): IDisposable[] {
    return [
      this.ui.pads.register({ id: PAD_ID, create: host => new Pad(host, this) }),
      registerReplayPane(this.ui, {
        deps: (id, keys) => this.replayDeps(id, keys),
        returned: (id, step) => { for (const v of this.views) v.showStep(id, step) },
        title: id => { const s = this.sessions.get(id); return s ? `Replay: ${this.ownerLabel(s.slotId)}` : 'Replay' },
      }),
      { dispose: () => { clearTimeout(this.reloadTimer); clearTimeout(this.statusTimer); clearTimeout(this.stopTimer) } },
    ]
  }

  /** The player's data for a session (the pad's replay and the quick view's: one player, two places). */
  replayDeps(id: string, keys: HTMLElement): ReplayDeps | undefined {
    const s = this.sessions.get(id)
    if (!s) return undefined
    return {
      page: offset => this.logPage(s.slotId, s.id, offset),
      cachedShot: name => this.cachedShot(shotKey(s.slotId, name)),
      askShot: name => this.askShot(s.slotId, name),
      cachedOriginal: name => this.cachedOriginal(shotKey(s.slotId, name)),
      askOriginal: name => this.askOriginal(s.slotId, name),
      summary: { agent: this.ownerLabel(s.slotId), actions: s.actions, failures: s.failures ?? 0, durationMs: s.lastAt - s.startedAt, lease: sessionLeaseText(s) || undefined },
      exportSession: () => { void this.exportSession(s.id) },
      exporting: this.isExporting(s.id),
      keys,
    }
  }

  /** "Expandir": the session's replay large in the quick view, on the step the pad is on. */
  expandReplay(id: string, step: number): void {
    const s = this.sessions.get(id)
    if (s) openReplayCard(this.ui, id, `Replay: ${this.ownerLabel(s.slotId)}`, step)
  }

  setShortcut(label: string | null): void { this.shortcut = label; this.redraw() }

  setState(state: ComputerState | null): void {
    this.state = state
    this.receivedAt = Date.now()
    this.redraw()
  }

  /** The last action of each slot (request `status`): the agents' names. */
  noteLast(last: readonly ComputerLastAction[]): void {
    for (const a of last) { this.names.set(a.slotId, a.name); if (!this.lastTool.has(a.slotId)) this.lastTool.set(a.slotId, a.tool) }
  }

  /** An agent acted (event `action`): its sessions are read again while a pad shows. */
  noteAction(a: ComputerLastAction): void {
    this.names.set(a.slotId, a.name)
    if (this.lastTool.get(a.slotId) !== a.tool) { this.lastTool.set(a.slotId, a.tool); if (this.live()?.slotId === a.slotId) this.redraw() }
    if (!this.visible()) { this.stale = true; return }
    this.dirtySlots.add(a.slotId)
    this.scheduleReload()
  }

  /** The lifecycle's numbers changed (event `resources`): the header follows, the list is read again. */
  noteCounts(c: ResourceCounts): void {
    this.counts = c
    for (const v of this.views) v.mold.setCounts(c)
    this.stale = true
    if (this.visible()) this.scheduleReload()
  }

  /** The agent that holds the mouse now (its turn is live and the person is not using it), if any. */
  holder(): string | undefined {
    const st = this.state
    if (!st || st.person.active) return undefined
    const v = frameView(st, this.receivedAt, Date.now())
    return v.show ? v.slotId : undefined
  }

  /** A session as the mold's record, with what the pad knows of it: whether its agent holds the mouse and what it is doing. */
  record(s: ComputerSession, now: number): ResourceRecord {
    return sessionRecord(s, now, { using: s.state === 'active' && this.holder() === s.slotId, doing: doingText(this.lastTool.get(s.slotId)) })
  }

  /** The turn moved to another agent (or ended): the rows of the two agents' active sessions follow, nobody else's. */
  private refreshUse(): void {
    const now = this.holder()
    if (now === this.heldBy) return
    const before = this.heldBy
    this.heldBy = now
    const t = Date.now()
    for (const slot of new Set([before, now])) {
      const s = slot ? this.sessions.get(this.activeBySlot.get(slot) ?? '') : undefined
      if (s) { const r = this.record(s, t); for (const v of this.views) v.mold.upsert(r) }
    }
  }

  /** A menu of the pad's rows at a point (a row's ⋯, a group's ⋯). */
  menuAt(x: number, y: number, rows: readonly ContextMenuEntry[], opener: HTMLElement): void {
    this.ui.menus.context(x, y, rows, opener, { menu: 'row', label: 'Computador: sessão', strip: false, preset: true })
  }

  status(): PadStatus { return padStatus(this.state, this.receivedAt, Date.now()) }
  context(): string { return barContext(this.state, this.receivedAt, Date.now()) }
  /** The live card now: the agent holding the turn, since its open session started (else its turn), doing its last tool. */
  live(): LiveCard | undefined {
    const slot = this.state?.turn?.slotId
    let since: number | undefined
    if (slot) for (const id of this.bySlot.get(slot) ?? []) { const s = this.sessions.get(id); if (s?.state === 'active') since = s.startedAt }
    return liveCard(this.state, this.receivedAt, Date.now(), { ...(since !== undefined ? { since } : {}), ...(slot ? { tool: this.lastTool.get(slot) } : {}), shortcut: this.shortcut ?? null })
  }
  requestsNow(): readonly PadRequest[] { return this.requests }
  shortcutLine(): string { return shortcutHint(this.shortcut) }
  lastExport(): string { return this.exportLine }
  isLoaded(): boolean { return this.loaded }
  hasSessions(): boolean { return this.sessions.size > 0 }
  session(id: string): ComputerSession | undefined { return this.sessions.get(id) }
  countsNow(): ResourceCounts | undefined { return this.counts }
  isExporting(id: string): boolean { return this.exporting.has(id) }

  /** The agent's name for its group: the pane's while it is in the tether, else the one it had (the session keeps it). */
  ownerLabel(slotId: string): string {
    if (this.ui.agents.get(slotId)) return this.ui.agents.nameOf(slotId)
    return this.names.get(slotId) ?? slotId
  }

  /** The identity of a group's agent (its engine and emblem or letter) while its pane is in the tether. */
  ownerIdentity(slotId: string): Identity | undefined {
    const pane = this.ui.agents.get(slotId)
    return pane ? identityOf({ kind: pane.kind, name: pane.name, seed: slotId, emblem: this.ui.panes.personEmblem(slotId) }) : undefined
  }

  /** "Exportar sessão": the daemon writes the session as an HTML page; it is opened as any file, or its path is shown. */
  async exportSession(id: string): Promise<void> {
    const s = this.sessions.get(id)
    if (!s || this.exporting.has(id)) return
    this.exporting.add(id)
    this.exportLine = PAD_EXPORTING
    this.notifyExport(id)
    try {
      const r = await this.ui.daemon.request<ExportAnswer>(REQUEST_EXPORT, { slotId: s.slotId, name: this.ownerLabel(s.slotId), session: id })
      const opened = await this.ui.shell.openPath(r.path).then(o => o.ok, () => false)
      this.exportLine = exportedText(r.path, opened)
    } catch (e) {
      this.exportLine = exportFailedText(e instanceof Error ? e.message : String(e))
    }
    this.exporting.delete(id)
    this.notifyExport(id)
  }

  async pause(): Promise<void> { await this.act(REQUEST_PAUSE) }
  async resume(): Promise<void> { await this.act(REQUEST_RESUME) }

  menu(): ContextMenuEntry[] {
    return padMenuRows(this.status()).map(r => ({ ...r, run: () => { void (r.id === 'computer.resume' ? this.resume() : this.pause()) } }))
  }

  /** A pad came into view: the list is read when it never was or changed while hidden. */
  shown(): void {
    if (!this.loaded || this.stale) void this.reloadAll()
    this.redraw()
    this.feedRequests()
  }

  /** A pad hid: the timers that serve only what shows stop (a pad that shows again arms them). */
  hidden(): void {
    if (this.visible()) return
    clearTimeout(this.stopTimer)
    this.stopTimer = undefined
  }

  /** The person answered requests: "Ver" opens the session on its error, the batch marks them seen. */
  answer(ids: readonly string[], batch: boolean): string | undefined {
    const sessions = ids.map(sessionOfRequest).filter((x): x is string => x !== undefined)
    for (const id of sessions) this.seen.add(id)
    while (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value as string)
    if (sessions.length) saveSeen(this.seen)
    this.feedRequests()
    return batch ? undefined : sessions[0]
  }

  /**
   * The errors that stopped an agent, fed to every view's strip only when they change; one timer for the next active session
   * that turns stopped, while a pad shows.
   */
  private feedRequests(): void {
    const now = Date.now()
    const list = stoppedRequests(this.sessions.values(), now, this.seen)
    const sig = list.map(r => r.id).join('|')
    if (sig !== this.requestsSig) {
      this.requestsSig = sig
      this.requests = list
      for (const v of this.views) v.mold.setRequests(list)
    }
    clearTimeout(this.stopTimer)
    this.stopTimer = undefined
    if (!this.visible()) return
    const at = nextStopAt(this.sessions.values(), now, this.seen)
    if (at !== undefined) this.stopTimer = setTimeout(() => { this.stopTimer = undefined; this.feedRequests() }, at - now + 50)
  }

  add(p: Pad): void { this.views.add(p) }
  remove(p: Pad): void { this.views.delete(p) }

  // ---- the screens ----

  cachedShot(key: string): string | undefined {
    const url = this.shots.get(key)
    if (url !== undefined) { this.shots.delete(key); this.shots.set(key, url) }
    return url
  }

  /** A capture's original in memory: its URL, null (known to have none), undefined (not asked). */
  cachedOriginal(key: string): string | null | undefined {
    if (this.noOriginal.has(key)) return null
    const url = this.originals.get(key)
    if (url !== undefined) { this.originals.delete(key); this.originals.set(key, url) }
    return url
  }

  /** One capture's original (request `shot` with `original`), asked once at a time, then kept among the few newest. */
  askOriginal(slotId: string, name: string): Promise<string | undefined> {
    const key = shotKey(slotId, name)
    const hit = this.cachedOriginal(key)
    if (hit !== undefined) return Promise.resolve(hit ?? undefined)
    const pending = this.originalAsks.get(key)
    if (pending) return pending
    this.originalRequests++
    const ask = this.ui.daemon.request<ShotAnswer | null>(REQUEST_SHOT, { slotId, name, original: true }).then(
      r => {
        if (!r || typeof r.base64 !== 'string') {
          this.noOriginal.add(key)
          if (this.noOriginal.size > NO_ORIGINAL_MAX) this.noOriginal.delete(this.noOriginal.values().next().value as string)
          return undefined
        }
        const url = `data:${r.mime};base64,${r.base64}`
        this.originals.set(key, url)
        while (this.originals.size > ORIGINAL_CACHE_MAX) this.originals.delete(this.originals.keys().next().value as string)
        return url
      },
      () => undefined,
    ).finally(() => { this.originalAsks.delete(key) })
    this.originalAsks.set(key, ask)
    return ask
  }

  /** One screen of a slot (request `shot`), asked once however many rows or replays want it, then cached. */
  askShot(slotId: string, name: string): Promise<string | undefined> {
    const key = shotKey(slotId, name)
    const hit = this.cachedShot(key)
    if (hit !== undefined) return Promise.resolve(hit)
    const pending = this.shotAsks.get(key)
    if (pending) return pending
    this.shotRequests++
    this.shotKeys.push(key)
    const ask = this.ui.daemon.request<ShotAnswer | null>(REQUEST_SHOT, { slotId, name }).then(
      r => {
        if (!r || typeof r.base64 !== 'string') return undefined
        const url = `data:${r.mime};base64,${r.base64}`
        this.shots.set(key, url)
        while (this.shots.size > SHOT_CACHE_MAX) this.shots.delete(this.shots.keys().next().value as string)
        return url
      },
      () => undefined,
    ).finally(() => { this.shotAsks.delete(key) })
    this.shotAsks.set(key, ask)
    return ask
  }

  shotStats(reset: boolean): { requests: number; keys: string[]; originals: number } {
    const out = { requests: this.shotRequests, keys: [...this.shotKeys], originals: this.originalRequests }
    if (reset) { this.shotRequests = 0; this.shotKeys = []; this.originalRequests = 0 }
    return out
  }

  /** One page of a session's log (the replay). */
  logPage(slotId: string, session: string, offset: number): Promise<LogPage> {
    return this.ui.daemon.request<LogPage>(REQUEST_LOG, { slotId, session, offset, limit: 200 })
  }

  /** Opens an agent's group in every view (the E2E's gesture, as a click on its header). */
  expand(owner: string): void { for (const v of this.views) v.mold.expand(owner) }

  focusAgent(slotId: string): boolean {
    if (!this.ui.agents.get(slotId)) return false
    this.ui.agents.focus(slotId)
    return true
  }
  knownAgent(slotId: string): boolean { return this.ui.agents.get(slotId) !== undefined }

  /** What the pad on screen shows (the E2E's view), or undefined when no pad is drawn. */
  testView(reset = false): PadTestView | undefined {
    const pad = [...this.views].find(v => v.element.isConnected)
    if (!pad) return undefined
    const s = this.status()
    return {
      mode: s.mode, label: s.label, detail: s.detail, hint: this.shortcutLine(), context: this.context(),
      header: this.menu().filter((m): m is Exclude<ContextMenuEntry, 'sep'> => m !== 'sep' && !!m.pin).map(m => m.label),
      ...pad.testParts(reset),
      shots: this.shotStats(reset),
    }
  }

  // ---- inside ----

  private visible(): boolean { return [...this.views].some(v => v.visible) }

  private notifyExport(id: string): void { for (const v of this.views) v.exportChanged(id) }

  private async act(name: string): Promise<void> {
    try { this.publish(await this.ui.daemon.request<ComputerState>(name)) } catch { await this.refreshStatus() }
  }

  private async refreshStatus(): Promise<void> {
    try { this.publish(await this.ui.daemon.request<ComputerStatus>(REQUEST_STATUS)) } catch { this.publish(null) }
  }

  private redraw(): void {
    const s = this.status()
    // The header shows one face of the pause slot: it redraws only when that face or its enabled state changes.
    const changed = !this.lastStatus || this.lastStatus.canResume !== s.canResume || this.lastStatus.canPause !== s.canPause
    this.lastStatus = s
    this.ui.pads.setBadge(PAD_ID, padBadge(s, this.requests.length, this.running))
    this.refreshUse()
    for (const v of this.views) v.drawState(changed)
    clearTimeout(this.statusTimer)
    this.statusTimer = undefined
    // The card's "há N min" moves once a minute, only while a pad shows it.
    const now = Date.now()
    let at = s.refreshAt
    if (this.visible() && this.live()) at = Math.min(at ?? Infinity, now + 60_000)
    if (at !== null) this.statusTimer = setTimeout(() => this.redraw(), Math.max(0, at - now) + 50)
  }

  private scheduleReload(): void {
    if (this.reloadTimer !== undefined) return
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined
      if (this.stale) void this.reloadAll()
      else void this.reloadSlots()
    }, RELOAD_DELAY_MS)
  }

  /** Every agent's sessions again (the first show, a change of the lifecycle). */
  private async reloadAll(): Promise<void> {
    if (this.reloading) { this.scheduleReload(); return }
    this.reloading = true
    this.stale = false
    this.dirtySlots.clear()
    try {
      const list = await this.ui.daemon.request<ComputerSession[]>(REQUEST_SESSIONS).catch(() => undefined)
      if (!list) { this.stale = true; return }
      const now = Date.now()
      const ids = new Set<string>()
      for (const s of list) { ids.add(s.id); this.put(s) }
      for (const id of [...this.sessions.keys()]) if (!ids.has(id)) this.drop(id)
      this.loaded = true
      const records = list.map(s => this.record(s, now))
      for (const v of this.views) v.sync(records, ids)
      this.feedRequests()
      this.redraw()
    } finally {
      this.reloading = false
    }
  }

  /** The sessions of the agents that acted (their active session's numbers and screen). */
  private async reloadSlots(): Promise<void> {
    if (this.reloading) { this.scheduleReload(); return }
    this.reloading = true
    const slots = [...this.dirtySlots]
    this.dirtySlots.clear()
    try {
      await Promise.all(slots.map(async slotId => {
        const list = await this.ui.daemon.request<ComputerSession[]>(REQUEST_SESSIONS, { slotId }).catch(() => undefined)
        if (!list) return
        const had = new Set(this.bySlot.get(slotId) ?? [])
        const now = Date.now()
        const records: ResourceRecord[] = []
        for (const s of list) { had.delete(s.id); this.put(s); records.push(this.record(s, now)) }
        for (const id of had) this.drop(id)
        for (const v of this.views) v.syncSlot(records, had)
      }))
      this.feedRequests()
      this.redraw()
    } finally {
      this.reloading = false
    }
  }

  private put(s: ComputerSession): void {
    if (this.sessions.get(s.id)?.state === 'active') this.running--
    if (s.state === 'active') { this.running++; this.activeBySlot.set(s.slotId, s.id) } else if (this.activeBySlot.get(s.slotId) === s.id) this.activeBySlot.delete(s.slotId)
    this.sessions.set(s.id, s)
    let set = this.bySlot.get(s.slotId)
    if (!set) this.bySlot.set(s.slotId, set = new Set())
    set.add(s.id)
    if (s.name && !this.names.has(s.slotId)) this.names.set(s.slotId, s.name)
  }

  private drop(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.sessions.delete(id)
    if (s.state === 'active') this.running--
    if (this.activeBySlot.get(s.slotId) === id) this.activeBySlot.delete(s.slotId)
    const set = this.bySlot.get(s.slotId)
    set?.delete(id)
    if (set && set.size === 0) this.bySlot.delete(s.slotId)
  }
}

/**
 * The row's mark: the session's last screen, 48×32 (the mold's 'thumb' layout). Binding it also draws the detail line, because
 * the mold writes it as plain text and the failures are red: the text is the same, so the mold leaves it as drawn.
 */
function sessionMark(pads: ComputerPads, thumbs: ThumbLoader): { create(): HTMLElement; bind(el: HTMLElement, r: ResourceRecord): void } {
  return {
    create(): HTMLElement {
      const box = el('span', 'cu-sthumb')
      const img = el('img', 'cu-sthumb-img')
      img.alt = ''
      img.decoding = 'async'
      box.append(img)
      return box
    },
    bind(box: HTMLElement, r: ResourceRecord): void {
      const s = pads.session(r.id)
      thumbs.bind(box.firstElementChild as HTMLImageElement, s?.lastShot !== undefined ? { slotId: r.owner, name: s.lastShot } : undefined)
      box.classList.toggle('is-none', s?.lastShot === undefined)
      const sub = box.nextElementSibling?.lastElementChild as HTMLElement | undefined
      if (sub) paintDetail(sub, r.sub ?? '', s?.failures ?? 0)
    },
  }
}

/** The detail line ('8 ações · 2 falhas · clicando') as spans: the actions, the failures in red; drawn again only when it changed. */
function paintDetail(sub: HTMLElement, text: string, failures: number): void {
  const sig = `${failures}|${text}`
  if (sub.dataset.detail === sig) return
  sub.dataset.detail = sig
  const fail = failures > 0 ? failuresText(failures) : undefined
  const nodes: Node[] = []
  text.split(' · ').filter(Boolean).forEach((p, i) => {
    if (i > 0) nodes.push(document.createTextNode(' · '))
    nodes.push(el('span', i === 0 ? 'cu-acts' : p === fail ? 'cu-fails' : 'cu-part', p))
  })
  sub.replaceChildren(...nodes)
}

/**
 * The rows' screens: asked when a row's image is in the list's view (one IntersectionObserver rooted at the scroller), set at
 * once from the cache. A row the virtual list rebinds to another session (a pooled one too) changes its image's key and is
 * observed again, so the observer's first report decides; a row in the overscan, out of view, asks nothing.
 */
class ThumbLoader {
  private io: IntersectionObserver | undefined
  private readonly pads: ComputerPads
  private readonly root: () => HTMLElement

  /** `root`: the list's scroller, asked at the first row (the mold that holds it is made with this loader's rows). */
  constructor(pads: ComputerPads, root: () => HTMLElement) {
    this.pads = pads
    this.root = root
  }

  bind(img: HTMLImageElement, shot: { slotId: string; name: string } | undefined): void {
    this.io ??= new IntersectionObserver(entries => {
      for (const e of entries) {
        const img = e.target as HTMLImageElement
        if (e.isIntersecting && img.dataset.key && !img.getAttribute('src')) this.load(img)
      }
    }, { root: this.root() })
    const key = shot ? shotKey(shot.slotId, shot.name) : ''
    if (img.dataset.key === key) { this.io.observe(img); return }
    img.dataset.key = key
    const url = key ? this.pads.cachedShot(key) : undefined
    if (url) img.src = url
    else img.removeAttribute('src')
    // Observed again from scratch: the observer's first report says whether this row (a pooled one too) is in view now.
    this.io.unobserve(img)
    this.io.observe(img)
  }

  private load(img: HTMLImageElement): void {
    const key = img.dataset.key!
    const cut = key.indexOf('/')
    void this.pads.askShot(key.slice(0, cut), key.slice(cut + 1)).then(url => { if (url && img.dataset.key === key) img.src = url })
  }

  dispose(): void { this.io?.disconnect() }
}

/** A closed session's own action in the closed view: its replay. */
const CLOSED_ACTIONS = [{ id: 'view', label: 'Ver' }] as const

class Pad implements PadView {
  readonly element = el('div', 'cu-pad')
  visible = true
  readonly mold: ResourcePad
  /** The person's pins on the row bar (the quick-actions setting). */
  private readonly rowPins: RowPins
  private readonly host: PadHost
  private readonly pads: ComputerPads
  private readonly head = el('div', 'cu-head')
  private readonly liveEl = el('div', 'cu-live')
  private readonly liveTitle = el('span', 'cu-live-title')
  private readonly liveDetail = el('span', 'cu-live-detail')
  private readonly exportEl = el('div', 'cu-export-line')
  private contextNow: string | undefined
  /** The session the next replay opens on its failing action (a request's "Ver"). */
  private openOnError: string | undefined
  private readonly emptyEl = el('div', 'cu-empty', PAD_EMPTY)
  private readonly thumbs: ThumbLoader
  private replay: { id: string; handle: ReplayHandle } | undefined
  private synced = new Set<string>()

  constructor(host: PadHost, pads: ComputerPads) {
    this.host = host
    this.pads = pads
    this.element.dataset.pad = PAD_ID
    const text = el('div', 'cu-live-text')
    text.append(this.liveTitle, this.liveDetail)
    const stop = el('button', 'rpad-btn cu-live-stop', 'Parar')
    stop.type = 'button'
    stop.title = 'Pausa todos os agentes (o mesmo que Pausar)'
    stop.addEventListener('click', () => { void pads.pause() })
    this.liveEl.append(el('span', 'cu-live-dot'), text, stop)
    this.liveEl.hidden = true
    this.head.append(this.liveEl, this.exportEl)
    this.thumbs = new ThumbLoader(pads, () => this.mold.element.querySelector<HTMLElement>('.rpad-list > .rpad-scroller')!)
    this.rowPins = createRowPins('computer', 'Computador: linha', () => this.mold.restyleRows())
    this.rowPins.note([...sessionActions({ state: 'active' }), ...sessionActions({ state: 'closed' })])
    this.mold = createResourcePad({
      adapter: pads.adapter, ownerLabel: o => pads.ownerLabel(o), ownerMark: ownerMarkOf(o => pads.ownerIdentity(o)), words: SESSION_WORDS, initial: host.state, className: 'cu-rpad',
      onStateChange: () => host.persist(),
      listed: sessionListed,
      manage: {
        layout: 'thumb',
        inUse: r => r.state === 'active' && pads.holder() === r.owner,
        abandoned: r => r.state === 'closed' && r.keep === true,
        actions: sessionActions,
        pinned: () => this.rowPins.pinned(),
        mark: sessionMark(pads, this.thumbs),
        onAction: (r, id) => { if (id === REPLAY_ACTION.id) this.mold.openDetail(r.id) },
        onMore: (r, button, more) => this.rowMenu(r, button, more),
      },
      onMenuChange: () => host.menuChanged(),
      onGroupActivate: (owner, target) => {
        const t = target as Element | null
        const more = t?.closest?.('.cu-gmore') as HTMLElement | null | undefined
        if (more) { const b = more.getBoundingClientRect(); pads.menuAt(b.left, b.bottom, this.mold.groupMenuEntries(owner), more); return true }
        return !!t?.closest?.('.rpad-owner') && pads.focusAgent(owner)
      },
      groupExtra: {
        create: () => {
          const box = el('span', 'cu-gx')
          const more = el('button', 'rpad-icon cu-gmore')
          more.type = 'button'
          more.title = 'Mais ações do agente'
          more.setAttribute('aria-label', 'Mais ações do agente')
          more.append(icon('dots-three'))
          box.append(more)
          return box
        },
        bind: (box, g) => {
          const known = pads.knownAgent(g.owner)
          const row = box.parentElement
          row?.classList.toggle('is-agent', known)
          const owner = row?.querySelector<HTMLElement>('.rpad-owner')
          if (owner) owner.title = known ? `Ir para o painel de ${pads.ownerLabel(g.owner)}` : ''
        },
      },
      renderDetail: (r, body) => this.openReplay(r, body),
      closedActions: () => CLOSED_ACTIONS,
      closedDetail: r => [r.sub, r.badge].filter(Boolean).join(' · ') || undefined,
      onClosedAction: r => this.mold.openDetail(r.id),
      retentionDays: () => pads.retentionDays(),
      setCrumb: c => host.setCrumb?.(c),
      crumbTitle: r => sessionCrumb(pads.ownerLabel(r.owner), pads.session(r.id)?.startedAt ?? r.at, Date.now()),
      filterId: 'computer.pad-filter',
      requestKinds: COMPUTER_REQUEST_KINDS,
      onRequest: (ids, _kind, batch) => {
        const open = pads.answer(ids, batch)
        if (open && pads.session(open)) { this.openOnError = open; this.mold.openDetail(open) }
      },
      onMode: m => { this.element.classList.toggle('is-inner', m !== 'list') },
    })
    this.element.append(this.head, this.emptyEl, this.mold.element)
    pads.add(this)
    this.drawState(false)
    this.exportChanged()
    const c = pads.countsNow()
    if (c) this.mold.setCounts(c)
    if (pads.requestsNow().length) this.mold.setRequests(pads.requestsNow())
    this.drawEmpty()
    pads.shown()
  }

  /** The bar's context and the live card (texts only, set where they changed). */
  drawState(menuChanged: boolean): void {
    const ctx = this.pads.context()
    if (ctx !== this.contextNow) { this.contextNow = ctx; this.host.setContext(ctx) }
    const card = this.pads.live()
    this.liveEl.hidden = !card
    if (card) {
      if (this.liveTitle.textContent !== card.title) this.liveTitle.textContent = card.title
      if (this.liveDetail.textContent !== card.detail) this.liveDetail.textContent = card.detail
    }
    if (menuChanged) this.host.menuChanged()
  }

  exportChanged(id?: string): void {
    const line = this.pads.lastExport()
    if (this.exportEl.textContent !== line) this.exportEl.textContent = line
    this.exportEl.hidden = line === ''
    if (id !== undefined && this.replay?.id === id) this.replay.handle.setExporting(this.pads.isExporting(id))
  }

  /** The whole list as read: records that show the same are left alone, ids that left are removed. */
  sync(records: readonly ResourceRecord[], ids: ReadonlySet<string>): void {
    for (const r of records) this.mold.upsert(r)
    for (const id of this.synced) if (!ids.has(id)) this.mold.remove(id)
    this.synced = new Set(ids)
    for (const o of new Set(records.map(r => r.owner))) this.mold.relabel(o)
    this.drawEmpty()
  }

  /** One agent's sessions as read; `gone`: its ids that left. */
  syncSlot(records: readonly ResourceRecord[], gone: ReadonlySet<string>): void {
    for (const r of records) { this.mold.upsert(r); this.synced.add(r.id) }
    for (const id of gone) { this.mold.remove(id); this.synced.delete(id) }
    this.drawEmpty()
  }

  private drawEmpty(): void {
    const none = this.pads.isLoaded() && !this.pads.hasSessions()
    this.emptyEl.hidden = !none
    this.element.classList.toggle('is-empty', none)
  }

  private openReplay(r: ResourceRecord, body: HTMLElement): { dispose(): void } | void {
    const s = this.pads.session(r.id)
    const base = s && this.pads.replayDeps(s.id, this.element)
    if (!s || !base) return
    const handle = openReplay(body, {
      ...base,
      startAt: this.openOnError === s.id ? 'last-failure' : 'first',
      onExpand: step => this.pads.expandReplay(s.id, step),
    })
    this.openOnError = undefined
    this.replay = { id: s.id, handle }
    return { dispose: () => { handle.dispose(); if (this.replay?.handle === handle) this.replay = undefined } }
  }

  /** The row's ⋯: what did not fit in the bar (the replay, narrow) and "Exportar sessão". */
  private rowMenu(r: ResourceRecord, button: HTMLElement, more: readonly RowAction[]): void {
    const rows: ContextMenuEntry[] = more.map(a => ({ id: a.id, icon: a.icon, label: a.tip, run: () => { if (a.id === REPLAY_ACTION.id) this.mold.openDetail(r.id) } }))
    rows.push({ id: 'computer.export', icon: 'arrow-line-down', label: PAD_EXPORT, disabled: this.pads.isExporting(r.id), run: () => { void this.pads.exportSession(r.id) } })
    const b = button.getBoundingClientRect()
    this.pads.menuAt(b.left, b.bottom, rows, button)
  }

  testParts(reset: boolean): Pick<PadTestView, 'empty' | 'exportLine' | 'view' | 'undo' | 'rows' | 'replay' | 'live' | 'strip'> {
    const text = (e: Element | null | undefined): string => e?.textContent ?? ''
    const rows = [...this.mold.element.querySelectorAll<HTMLElement>('.rpad-list .rpad-row')]
      .sort((a, b) => this.rowIndex(a) - this.rowIndex(b))
      .map((r): PadTestRow => {
        const key = r.dataset.key ?? ''
        if (key.startsWith('g:')) {
          return { key, kind: 'group', owner: key.slice(2), name: text(r.querySelector('.rpad-owner')), summary: text(r.querySelector('.rpad-summary')), open: r.classList.contains('is-open'), agentLink: r.classList.contains('is-agent') }
        }
        const img = r.querySelector<HTMLImageElement>('.cu-sthumb-img')
        const fails = r.querySelector<HTMLElement>('.cu-fails')
        return {
          key, kind: 'item', id: key.slice(2), state: r.dataset.state ?? '', start: text(r.querySelector('.rpad-title')), duration: text(r.querySelector('.rpad-badge')),
          actions: text(r.querySelector('.cu-acts')), failures: text(fails), thumb: img?.dataset.key ?? '', use: r.dataset.use ?? '',
          bar: [...r.querySelectorAll<HTMLElement>('[data-ract]')].map(b => b.dataset.ract).join(','),
          thumbLoaded: !!img && !!img.getAttribute('src') && img.complete && img.naturalWidth > 0,
        }
      })
    return {
      empty: !this.emptyEl.hidden, exportLine: this.exportEl.hidden ? '' : text(this.exportEl), view: this.mold.testView(reset), undo: this.mold.undoText() ?? '', rows,
      live: this.liveEl.hidden ? null : { title: text(this.liveTitle), detail: text(this.liveDetail) },
      strip: text(this.mold.element.querySelector('.rpad-strip:not([hidden])')),
      ...(this.replay ? { replay: this.replay.handle.testView() } : {}),
    }
  }

  private rowIndex(r: HTMLElement): number {
    const m = /translateY\((-?\d+(?:\.\d+)?)px\)/.exec(r.style.transform)
    return m ? Number(m[1]) : 0
  }

  menu(): ContextMenuEntry[] { return [...this.pads.menu(), ...this.mold.menuEntries()] }
  serialize(): unknown { return this.mold.serialize() }

  focus(): void { this.mold.focus() }

  /** The quick view closed on : this pad's player of that session goes there. */
  showStep(id: string, step: number): void {
    if (this.replay?.id === id) this.replay.handle.setStep(step)
  }

  setVisible(visible: boolean): void {
    const was = this.visible
    this.visible = visible
    this.mold.setVisible(visible)
    this.replay?.handle.setVisible(visible)
    if (visible && !was) this.pads.shown()
    if (!visible && was) this.pads.hidden()
  }

  dispose(): void {
    this.rowPins.dispose()
    this.thumbs.dispose()
    this.mold.dispose()
    this.pads.remove(this)
  }
}
