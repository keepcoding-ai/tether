// The seal of an issue that waits for the person while no tab of it is open: ONE `ui.attention` seal per issue, on the owner agent's
// tab, raised when something starts to wait and withdrawn when nothing waits, when the issue's tab opens or when the issue closes.
// What it holds grows with the issues that wait (never with the events that pass): an event that changes nothing the seal says does
// nothing, and there is no timer here. After the app starts again the waiting issues are read once (`start`); an event heard while
// that reading is out wins over the reading.
import type { OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
import { NO_DAEMON } from '../../../app/shared/api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Summary } from '../schema.ts'
import type { IssueListPage, ListArgs } from './client.ts'
import { ownerHere } from '../away-rules.ts'
import { issueTitled } from '../words.ts'
import { plural, waitingPause } from './view-rules.ts'

/** The seal the core gave: its words can change, and it goes. */
export interface SealHandle { update(message: string): void; resolve(): void }

export interface SealHost {
  /** Raises a sticky seal on the agent's tab; throws when that agent has no pane now. */
  raise(owner: string, message: string): SealHandle
  /** A tab of the issue is open. */
  tabOpen(issue: string): boolean
}

/** What an issue that asks for the person is, as far as the seal is concerned. */
export interface Waiting { owner: string; /** The number and the title. */ title: string; count: number; /** An agent's pause the person has not seen: what it says ("<agente> suspendeu: <motivo>"). */ text?: string }

/** The issue waits for the person and has an owner to warn: its seal's data. Closed, or nothing waiting, or no owner: none. */
export function waitingOf(s: Summary): Waiting | undefined {
  if (s.withYou <= 0 || s.stage === 'closed') return undefined
  const text = waitingPause(s)
  // A pause with no owner to warn goes to the agent that paused.
  const owner = ownerHere(s) ?? (text === undefined ? undefined : s.pause!.by)
  if (owner === undefined) return undefined
  return { owner, title: issueTitled(s), count: s.withYou, ...(text === undefined ? {} : { text }) }
}

export const sealMessage = (w: Waiting): string => `${w.title}: ${w.text ?? plural(w.count, 'coisa espera por você', 'coisas esperam por você')}`

interface Held { owner: string; message: string; handle: SealHandle }

/** Most pages the start-up reading takes (200 issues each). */
const MOST_PAGES = 10

export class IssueSeals {
  private readonly waiting = new Map<string, Waiting>()
  private readonly held = new Map<string, Held>()
  /** Issues that want a seal whose owner has no pane yet: tried again when an agent's pane appears. */
  private readonly unplaced = new Set<string>()
  /** The ids heard while the start-up reading is out. */
  private heard: Set<string> | undefined
  private retry: OfflineRetry | undefined
  private disposed = false

  private readonly host: SealHost

  constructor(host: SealHost) { this.host = host }

  /** The daemon told the summary of an issue (undefined: gone). */
  seen(id: string, summary: Summary | undefined): void {
    if (this.disposed) return
    this.heard?.add(id)
    const w = summary ? waitingOf(summary) : undefined
    if (w) this.waiting.set(id, w)
    else if (!this.waiting.delete(id) && !this.held.has(id)) return
    this.settle(id)
  }

  /** A tab of the issue opened or closed. */
  tab(id: string): void {
    if (this.disposed) return
    if (this.waiting.has(id) || this.held.has(id)) this.settle(id)
  }

  /** An agent's pane appeared: the seals that waited for it are raised. */
  placed(owner: string): void {
    if (this.disposed || this.unplaced.size === 0) return
    for (const id of [...this.unplaced]) if (this.waiting.get(id)?.owner === owner) this.settle(id)
  }

  /** The issues that wait, read once (what was waiting when the app started); `retry` runs it again while tetherd is away. */
  start(read: (args: ListArgs) => Promise<IssueListPage>, retry?: OfflineRetry): void {
    this.retry = retry
    void this.reading(read)
  }

  async reading(read: (args: ListArgs) => Promise<IssueListPage>): Promise<void> {
    if (this.disposed) return
    this.heard = new Set()
    const rows: Summary[] = []
    try {
      let cursor: string | undefined
      for (let n = 0; n < MOST_PAGES; n++) {
        const page = await read({ with_you: true, limit: 200, ...(cursor ? { cursor } : {}) })
        rows.push(...page.issues)
        cursor = page.next
        if (!cursor) break
      }
    } catch (e) {
      this.heard = undefined
      // The client wraps the failure (`offline`); the core's retry knows the raw one.
      const raw = (e as { offline?: unknown } | null)?.offline === true ? new Error(NO_DAEMON) : e
      if (!this.retry?.failed(raw)) console.error('issues seals: não consegui ler o que espera por você; os selos seguem pelos avisos do tetherd.', e)
      return
    }
    this.retry?.succeeded()
    const heard = this.heard
    this.heard = undefined
    if (this.disposed) return
    for (const s of rows) if (!heard.has(s.id)) this.seen(s.id, s)
  }

  private settle(id: string): void {
    const w = this.waiting.get(id)
    const held = this.held.get(id)
    if (!w || this.host.tabOpen(id)) {
      held?.handle.resolve()
      this.held.delete(id)
      this.unplaced.delete(id)
      return
    }
    const message = sealMessage(w)
    if (held) {
      if (held.owner === w.owner) {
        if (held.message !== message) { held.handle.update(message); held.message = message }
        return
      }
      held.handle.resolve()
      this.held.delete(id)
    }
    try {
      this.held.set(id, { owner: w.owner, message, handle: this.host.raise(w.owner, message) })
      this.unplaced.delete(id)
    } catch (e) {
      this.unplaced.add(id)
    }
  }

  /** How many seals are up (tests). */
  get raised(): number { return this.held.size }

  dispose(): void {
    this.disposed = true
    this.retry?.dispose()
    for (const h of this.held.values()) h.handle.resolve()
    this.held.clear()
    this.waiting.clear()
    this.unplaced.clear()
  }
}

export const sealDisposable = (s: IssueSeals): IDisposable => ({ dispose: () => { s.dispose() } })
