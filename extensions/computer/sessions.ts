// The sessions of computer use: a run of actions by one agent (one slot), the unit of the lifecycle of
// app/shared/resource-life.ts for this resource.
//   - a session starts with the agent's first action and stays active while it acts; it closes when the agent closes it
//     (ComputerSession), when its agent's run ends, or after SESSION_IDLE_MS with no action (the next action starts a new one);
//   - the agent sees its active and closed sessions (and their log, ComputerLog); a deleted one goes to the person's reserve,
//     out of the agent's sight (its lines no longer reach ComputerLog), until she restores it, empties the reserve or it expires;
//   - expiry: closed or deleted for the retention (`resources.retentionDays`), counted from when it entered that state. A purged
//     session's log lines and thumbnails leave the disk (journal.ts dropSessions). The journal's size caps stay as a safety.
// The idle window: 15 minutes. An agent's own pauses inside one task (reading a screenshot, thinking, waiting for a window or a
// build) are seconds to a few minutes; a quarter of an hour without touching the computer means it went to other work or is
// waiting on the person, and what comes next is another run. A window too short only splits one task in two closed sessions
// (both kept); one too long glues unrelated tasks. Idle closing costs no timer per slot: it is read from `lastAt` when the slot
// acts again, and materialized by the coarse purge tick over the active sessions only.
// On disk: `<home>/computer/sessions.json` ({ v: 1, items: [...] }), written through the daemon's io, coalesced (one write per
// SAVE_DELAY_MS at most, whatever the number of actions).
import { join } from 'node:path'
import { ExpiryQueue, type ResourceCounts } from '../../app/shared/resource-life.ts'
import { SLOT_ID_RE } from '../../src/core/store-model.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { LegacyRun, LineFilter, LineRange } from './journal.ts'

export const SESSION_IDLE_MS = 15 * 60_000
const SAVE_DELAY_MS = 2_000
const SESSION_ID_RE = /^cs-[a-z0-9]{1,16}-[a-z0-9]{1,8}$/
/** A thumbnail's file name (journal.ts names them `<epoch ms>-<n>.jpg`). */
const SHOT_NAME_RE = /^\d+-\d+\.jpg$/

export type SessionState = 'active' | 'closed' | 'deleted'
export type SessionEnd = 'agent' | 'idle' | 'ended'

export interface ComputerSession {
  id: string
  slotId: string
  /** The agent's name when it started (the agent may be gone when the person reads the reserve). */
  name?: string
  startedAt: number
  /** The last action recorded in it. */
  lastAt: number
  actions: number
  /** Its actions that failed or were refused (the person's pad counts them in red). */
  failures?: number
  /** The file name of its newest thumbnail (journal.ts), the screen the person's pad shows on its row. */
  lastShot?: string
  state: SessionState
  closedAt?: number
  closedBy?: SessionEnd
  deletedAt?: number
  restoredAt?: number
  /**
   * An earlier session: lines the journal wrote before sessions existed (no `session` in them), grouped by the idle window
   * when the daemon first read them (ComputerSessions.adoptLegacy). Its lines are found by time (journal.ts LineFilter `range`).
   */
  legacy?: true
}

/** The span of an earlier session's lines. */
export const rangeOf = (s: Pick<ComputerSession, 'startedAt' | 'lastAt'>): LineRange => ({ start: s.startedAt, end: s.lastAt })

/** An earlier session's id: the same for the same run of the same slot, whenever it is derived. */
export function legacyId(slotId: string, startedAt: number): string {
  let h = 2166136261
  for (let i = 0; i < slotId.length; i++) h = Math.imul(h ^ slotId.charCodeAt(i), 16777619)
  return `cs-${startedAt.toString(36)}-l${(h >>> 0).toString(36).slice(0, 7)}`
}

export const sessionsFileOf = (home: string): string => join(home, 'computer', 'sessions.json')

/** When the session entered the state it is in: expiry counts from here (an active one: its last action). */
export const sessionClock = (s: Pick<ComputerSession, 'lastAt' | 'closedAt' | 'deletedAt' | 'restoredAt'>): number =>
  s.deletedAt ?? s.restoredAt ?? s.closedAt ?? s.lastAt

/** The session as it stands at `now`: an active one idle for the window is closed, at the end of that window. */
export function sessionAt(s: ComputerSession, now: number, idleMs = SESSION_IDLE_MS): ComputerSession {
  if (s.state !== 'active' || now - s.lastAt < idleMs) return s
  return { ...s, state: 'closed', closedAt: s.lastAt + idleMs, closedBy: 'idle' }
}

/** The file's content read back (anything may be there): only well-formed sessions. */
export function parseSessions(raw: unknown): ComputerSession[] {
  const items = raw && typeof raw === 'object' && (raw as { v?: unknown }).v === 1 ? (raw as { items?: unknown }).items : undefined
  if (!Array.isArray(items)) return []
  const out: ComputerSession[] = []
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  for (const v of items) {
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    const startedAt = num(o.startedAt), lastAt = num(o.lastAt)
    if (typeof o.id !== 'string' || !SESSION_ID_RE.test(o.id) || typeof o.slotId !== 'string' || !SLOT_ID_RE.test(o.slotId) || startedAt === undefined || lastAt === undefined) continue
    const state = o.state === 'active' || o.state === 'closed' || o.state === 'deleted' ? o.state : 'closed'
    const s: ComputerSession = { id: o.id, slotId: o.slotId, startedAt, lastAt, actions: num(o.actions) ?? 0, state }
    if (typeof o.name === 'string') s.name = o.name.slice(0, 120)
    const failures = num(o.failures)
    if (failures !== undefined && failures > 0) s.failures = Math.floor(failures)
    if (typeof o.lastShot === 'string' && SHOT_NAME_RE.test(o.lastShot)) s.lastShot = o.lastShot
    for (const k of ['closedAt', 'deletedAt', 'restoredAt'] as const) { const n = num(o[k]); if (n !== undefined) s[k] = n }
    if (o.closedBy === 'agent' || o.closedBy === 'idle' || o.closedBy === 'ended') s.closedBy = o.closedBy
    if (o.legacy === true) s.legacy = true
    out.push(s)
  }
  return out
}

/** What the agent reads of a session. */
export function sessionView(s: ComputerSession): Record<string, unknown> {
  return {
    id: s.id, state: s.state, startedAt: new Date(s.startedAt).toISOString(), lastActionAt: new Date(s.lastAt).toISOString(), actions: s.actions,
    ...(s.closedAt !== undefined ? { closedAt: new Date(s.closedAt).toISOString(), closedBy: s.closedBy } : {}),
  }
}

export interface ComputerSessionsOptions {
  home: string
  io: DaemonIo
  /** The shared retention now, in ms. */
  retentionMs(): number
  /** The purged sessions' log lines and thumbnails leave the disk (journal.ts dropSessions; `ranges`: the earlier sessions'). */
  drop(slotId: string, ids: ReadonlySet<string>, ranges: readonly LineRange[]): Promise<void>
  log?(msg: string): void
  now?(): number
  idleMs?: number
  /** Something the person's counts show changed. */
  onChange?(): void
}

export class ComputerSessions {
  private readonly o: ComputerSessionsOptions
  private readonly now: () => number
  private readonly idleMs: number
  private readonly byId = new Map<string, ComputerSession>()
  /** Per slot, its active session. */
  private readonly active = new Map<string, ComputerSession>()
  private readonly expiry = new ExpiryQueue<string>()
  private seq = 0
  private saveTimer: NodeJS.Timeout | undefined
  private writing: Promise<void> = Promise.resolve()
  private loaded = false
  /** Whether the journal's session-less lines were read into earlier sessions once (the file remembers it). */
  private legacyDone = false

  constructor(o: ComputerSessionsOptions) {
    this.o = o
    this.now = o.now ?? Date.now
    this.idleMs = o.idleMs ?? SESSION_IDLE_MS
  }

  /** Reads the file once (a session recorded before it, in a daemon that just started, is kept too). */
  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    let raw: unknown
    try { raw = JSON.parse((await this.o.io.tryReadText(sessionsFileOf(this.o.home))) ?? 'null') } catch { raw = undefined }
    if (raw && typeof raw === 'object' && (raw as { legacyDone?: unknown }).legacyDone === true) this.legacyDone = true
    for (const s of parseSessions(raw)) {
      if (this.byId.has(s.id)) continue
      // A session active when the last daemon went is closed: its agent's run went with it.
      const cur = s.state === 'active' ? { ...s, state: 'closed' as const, closedAt: Math.min(s.lastAt + this.idleMs, this.now()), closedBy: 'ended' as const } : s
      this.byId.set(cur.id, cur)
      this.expiry.set(cur.id, sessionClock(cur))
    }
  }

  /** Whether the journal's lines without a session still have to be read into earlier sessions (once per home). */
  needsLegacyScan(): boolean { return !this.legacyDone }

  /**
   * The runs of session-less lines of a slot (journal.ts legacyRuns) become closed earlier sessions, closed at their last
   * action (the retention counts from there, as for any closed session): kept, released, restored and expired like the rest.
   * A run already known (same id) is left as it is.
   */
  adoptLegacy(slotId: string, runs: readonly LegacyRun[], name?: string): number {
    if (!SLOT_ID_RE.test(slotId)) return 0
    let n = 0
    for (const r of runs) {
      const id = legacyId(slotId, r.startedAt)
      if (this.byId.has(id)) continue
      const s: ComputerSession = {
        id, slotId, startedAt: r.startedAt, lastAt: r.lastAt, actions: r.actions, state: 'closed', closedAt: r.lastAt, closedBy: 'ended', legacy: true,
        ...(name ? { name: name.slice(0, 120) } : {}), ...(r.failures ? { failures: r.failures } : {}), ...(r.lastShot ? { lastShot: r.lastShot } : {}),
      }
      this.byId.set(id, s)
      this.expiry.set(id, sessionClock(s))
      n++
    }
    if (n) { this.save(); this.o.onChange?.() }
    return n
  }

  /** The earlier sessions were read: not again (written with the file). */
  markLegacyDone(): void {
    if (this.legacyDone) return
    this.legacyDone = true
    this.save()
  }

  /** What the journal keeps of slot `slotId`'s log for its agent (its deleted sessions out), and for `session` when asked. */
  agentFilter(slotId: string, session?: string): LineFilter {
    const hide = this.hiddenOf(slotId)
    const hideRanges: LineRange[] = []
    for (const s of this.byId.values()) if (s.slotId === slotId && s.state === 'deleted' && s.legacy) hideRanges.push(rangeOf(s))
    return { hide, ...(hideRanges.length ? { hideRanges } : {}), ...(session !== undefined ? this.sessionFilter(session) : {}) }
  }

  /** The journal's filter for one session's lines: by its id, or by time for an earlier session. */
  sessionFilter(id: string): LineFilter {
    const s = this.byId.get(id)
    return s?.legacy ? { range: rangeOf(s) } : { session: id }
  }

  /** The agent of `slotId` acts: the id of its active session (a new one when it had none or it went idle). */
  touch(slotId: string, name?: string): string | undefined {
    if (!SLOT_ID_RE.test(slotId)) return undefined
    const now = this.now()
    let s = this.active.get(slotId)
    if (s && now - s.lastAt >= this.idleMs) { this.end(s, s.lastAt + this.idleMs, 'idle'); s = undefined }
    if (!s) {
      s = { id: `cs-${now.toString(36)}-${(++this.seq).toString(36)}`, slotId, startedAt: now, lastAt: now, actions: 0, state: 'active', ...(name ? { name: name.slice(0, 120) } : {}) }
      this.byId.set(s.id, s)
      this.active.set(slotId, s)
      this.o.onChange?.()
    }
    s.lastAt = now
    s.actions++
    this.save()
    return s.id
  }

  /** What the action just recorded in session `id` came to: a failure counts, its thumbnail is the session's newest screen. */
  noteResult(id: string, r: { failed: boolean; shot?: string }): void {
    const s = this.byId.get(id)
    if (!s || (!r.failed && r.shot === undefined)) return
    if (r.failed) s.failures = (s.failures ?? 0) + 1
    if (r.shot !== undefined) s.lastShot = r.shot
    this.save()
  }

  /** The slot's active session id now (an idle one is not). */
  current(slotId: string): string | undefined {
    const s = this.active.get(slotId)
    return s && this.now() - s.lastAt < this.idleMs ? s.id : undefined
  }

  get(id: string): ComputerSession | undefined {
    const s = this.byId.get(id)
    return s ? sessionAt(s, this.now(), this.idleMs) : undefined
  }

  /** What the agent of `slotId` sees: its active and closed sessions, newest first. */
  visibleOf(slotId: string): ComputerSession[] {
    const now = this.now()
    return [...this.byId.values()].filter(s => s.slotId === slotId && s.state !== 'deleted').map(s => sessionAt(s, now, this.idleMs)).sort((a, b) => b.startedAt - a.startedAt)
  }

  /** What the person's pad lists: every slot's active and closed sessions (the reserve is asked apart). */
  visible(): ComputerSession[] {
    const now = this.now()
    const out: ComputerSession[] = []
    for (const s of this.byId.values()) if (s.state !== 'deleted') out.push(sessionAt(s, now, this.idleMs))
    return out
  }

  /** The ids of the slot's deleted sessions: their lines are hidden from the agent. */
  hiddenOf(slotId: string): Set<string> {
    const out = new Set<string>()
    for (const s of this.byId.values()) if (s.slotId === slotId && s.state === 'deleted') out.add(s.id)
    return out
  }

  /** The person's reserve, newest first (every slot). */
  reserved(): ComputerSession[] { return [...this.byId.values()].filter(s => s.state === 'deleted').sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)) }

  counts(): ResourceCounts {
    const now = this.now()
    let active = 0, reserved = 0
    for (const s of this.active.values()) if (now - s.lastAt < this.idleMs) active++
    for (const s of this.byId.values()) if (s.state === 'deleted') reserved++
    return { active, closed: this.byId.size - active - reserved, reserved }
  }

  /** The agent closes its session (the active one by default): kept, it sees it. False when there is nothing of its to close. */
  close(slotId: string, id?: string): ComputerSession | undefined {
    const s = id ? this.byId.get(id) : this.active.get(slotId)
    if (!s || s.slotId !== slotId || s.state !== 'active') return undefined
    const now = this.now()
    if (now - s.lastAt >= this.idleMs) this.end(s, s.lastAt + this.idleMs, 'idle')
    else this.end(s, now, 'agent')
    this.save()
    return s
  }

  /** The agent throws a session of its away (active or closed): into the person's reserve, out of its sight. */
  delete(slotId: string, id?: string): ComputerSession | undefined {
    const s = id ? this.byId.get(id) : this.active.get(slotId)
    if (!s || s.slotId !== slotId || s.state === 'deleted') return undefined
    const now = this.now()
    if (s.state === 'active') this.end(s, Math.min(now, s.lastAt + this.idleMs), now - s.lastAt >= this.idleMs ? 'idle' : 'agent')
    s.state = 'deleted'
    s.deletedAt = now
    delete s.restoredAt
    this.expiry.set(s.id, sessionClock(s))
    this.save()
    this.o.onChange?.()
    return s
  }

  /** The person takes a session back from the reserve: closed again, its agent sees it again. */
  restore(id: string): boolean {
    const s = this.byId.get(id)
    if (!s || s.state !== 'deleted') return false
    s.state = 'closed'
    delete s.deletedAt
    s.restoredAt = this.now()
    this.expiry.set(s.id, sessionClock(s))
    this.save()
    this.o.onChange?.()
    return true
  }

  /**
   * "Liberar" of the person's pad: these closed sessions of `slotId` go to the reserve, as if the agent deleted them (an active
   * one is the agent's, still in use, and another slot's is left alone). Returns how many went.
   */
  release(slotId: string, ids: readonly string[]): number {
    const now = this.now()
    let n = 0
    for (const id of ids) {
      const s = this.byId.get(id)
      if (!s || s.slotId !== slotId || sessionAt(s, now, this.idleMs).state !== 'closed') continue
      if (s.state === 'active') this.end(s, s.lastAt + this.idleMs, 'idle')
      s.state = 'deleted'
      s.deletedAt = now
      delete s.restoredAt
      this.expiry.set(s.id, sessionClock(s))
      n++
    }
    if (n) { this.save(); this.o.onChange?.() }
    return n
  }

  /** The agent's run ended: its active session closes. */
  slotEnded(slotId: string): void {
    const s = this.active.get(slotId)
    if (!s) return
    const now = this.now()
    this.end(s, Math.min(now, s.lastAt + this.idleMs), now - s.lastAt >= this.idleMs ? 'idle' : 'ended')
    this.save()
  }

  /** "Esvaziar agora": the reserve (all, or the ids given) goes for good, with its lines and thumbnails. Returns the ids. */
  async emptyReserved(ids?: readonly string[]): Promise<string[]> {
    const only = ids ? new Set(ids) : undefined
    return this.remove(this.reserved().filter(s => !only || only.has(s.id)))
  }

  /**
   * The coarse tick: the idle active sessions close (the active ones only, one per slot), then the expired go for good
   * (the queue: the expired ones only, never a scan of every session). Returns the ids purged.
   */
  async purge(): Promise<string[]> {
    const now = this.now()
    for (const s of [...this.active.values()]) if (now - s.lastAt >= this.idleMs) this.end(s, s.lastAt + this.idleMs, 'idle')
    const due = this.expiry.due(now - this.o.retentionMs()).map(id => this.byId.get(id)).filter((s): s is ComputerSession => !!s && s.state !== 'active')
    return this.remove(due)
  }

  /** Resolves once what changed so far is on disk (tests, close). */
  async flush(): Promise<void> {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; this.write() }
    await this.writing
  }

  dispose(): void { if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = undefined; this.write() } }

  // ---- inside ----

  private end(s: ComputerSession, at: number, by: SessionEnd): void {
    s.state = 'closed'
    s.closedAt = at
    s.closedBy = by
    if (this.active.get(s.slotId) === s) this.active.delete(s.slotId)
    this.expiry.set(s.id, sessionClock(s))
    this.o.onChange?.()
  }

  private async remove(list: readonly ComputerSession[]): Promise<string[]> {
    if (!list.length) return []
    const bySlot = new Map<string, { ids: Set<string>; ranges: LineRange[] }>()
    for (const s of list) {
      this.byId.delete(s.id)
      this.expiry.delete(s.id)
      let slot = bySlot.get(s.slotId)
      if (!slot) bySlot.set(s.slotId, slot = { ids: new Set(), ranges: [] })
      if (s.legacy) slot.ranges.push(rangeOf(s))
      else slot.ids.add(s.id)
    }
    this.save()
    this.o.onChange?.()
    for (const [slotId, { ids, ranges }] of bySlot) await this.o.drop(slotId, ids, ranges).catch(e => this.o.log?.(`sessões do computer use: limpeza do registro falhou (${e instanceof Error ? e.message : String(e)})`))
    return list.map(s => s.id)
  }

  private save(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.write() }, SAVE_DELAY_MS)
    this.saveTimer.unref?.()
  }

  private write(): void {
    this.writing = this.writing.then(async () => {
      try {
        await this.o.io.mkdirp(join(this.o.home, 'computer'))
        await this.o.io.writeTextAtomic(sessionsFileOf(this.o.home), `${JSON.stringify({ v: 1, ...(this.legacyDone ? { legacyDone: true } : {}), items: [...this.byId.values()] })}\n`)
      } catch (e) {
        this.o.log?.(`sessões do computer use não gravadas (${e instanceof Error ? e.message : String(e)})`)
      }
    })
  }
}
