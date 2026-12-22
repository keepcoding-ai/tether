// The pane requests ("pedido da guia") as pure rules (no DOM, no clock): which requests are open on each pane, in which order
// they stand, which one the card shows, and where a request shows (docked on its pane, or on the corner card). The view is
// pane-requests.ts. A request lives here until its owner takes it away: running an action or collapsing the card removes nothing.

export interface PaneRequestAction {
  id: string
  label: string
  /** The filled button: the answer the request hopes for. At most one. */
  primary?: boolean
  run(): void
}

/**
 * Something a pane needs from the person: who asks, what, and the answers. With the pane in sight it docks between the pane's
 * header and its content (the content moves down); out of sight it shows on the corner card, with "Ir à guia". An action only
 * runs its `run`: the request stays until the extension takes it out of the list (`panes.setRequests`).
 */
export interface PaneRequest {
  /** Unique among this extension's requests on the pane. The same id again updates the request and keeps its place. */
  id: string
  /** The slot id of the agent that asks (drawn with its identity). Absent: the tether itself. */
  from?: string
  /** What is asked, in one or two sentences. Never a countdown: that is `deadline`. */
  text: string
  /**
   * 'ask' (the default) waits for the person: alert colour, the attention dot on the tab and the corner card while the pane is out
   * of sight. 'info' only tells how the pane is: neutral, on the pane alone.
   */
  tone?: 'ask' | 'info'
  /** When it ends (ms epoch): a discreet countdown. What happens then is the extension's to do. */
  deadline?: number
  /** The answers, the way out included. */
  actions: readonly PaneRequestAction[]
}

export interface OpenRequest {
  /** Unique in the window: owner, pane and the request's id. */
  key: string
  owner: string
  paneId: string
  /** Arrival order: the older first inside a rank. */
  seq: number
  request: PaneRequest
}

export const isAsk = (r: PaneRequest): boolean => r.tone !== 'info'

/** What waits for the person before what only informs, then the shortest deadline, then the oldest. */
export function orderRequests(open: readonly OpenRequest[]): OpenRequest[] {
  return [...open].sort((a, b) =>
    Number(isAsk(b.request)) - Number(isAsk(a.request))
    || compareDeadline(a.request.deadline, b.request.deadline)
    || a.seq - b.seq)
}

function compareDeadline(a: number | undefined, b: number | undefined): number {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  return a - b
}

/** The request the card shows: the one the person chose while it is open, else the first in order. */
export function shownRequest(ordered: readonly OpenRequest[], picked: string | undefined): OpenRequest | undefined {
  return ordered.find(r => r.key === picked) ?? ordered[0]
}

/** ‹ and ›: the key one step away, stopping at the ends. */
export function stepRequest(ordered: readonly OpenRequest[], shown: string, delta: -1 | 1): string {
  const at = ordered.findIndex(r => r.key === shown)
  return ordered[Math.max(0, Math.min(ordered.length - 1, at + delta))]?.key ?? shown
}

/** "1/2" while more than one is open; undefined otherwise (the card shows no arrows). */
export function requestCount(ordered: readonly OpenRequest[], shown: string): string | undefined {
  return ordered.length > 1 ? `${ordered.findIndex(r => r.key === shown) + 1}/${ordered.length}` : undefined
}

/** Whether the card is folded: the person collapsed every request open on the pane. One that arrives later opens it again. */
export function isCollapsed(ordered: readonly OpenRequest[], collapsed: ReadonlySet<string>): boolean {
  return ordered.length > 0 && ordered.every(r => collapsed.has(r.key))
}

/** What the corner card shows of a pane's requests: nothing with the pane in sight (never in both places), else what waits for the person. */
export function cornerRequests(ordered: readonly OpenRequest[], inSight: boolean): OpenRequest[] {
  return inSight ? [] : ordered.filter(r => isAsk(r.request))
}

/** The chip that stands for the folded card on the pane's header. */
export function chipOf(ordered: readonly OpenRequest[]): { text: string; tone: 'ask' | 'info' } {
  const asks = ordered.filter(r => isAsk(r.request)).length
  const n = asks || ordered.length
  return asks ? { text: n === 1 ? '1 pedido' : `${n} pedidos`, tone: 'ask' } : { text: n === 1 ? '1 aviso' : `${n} avisos`, tone: 'info' }
}

/** The countdown's text: seconds under a minute and a half, minutes above. */
export function deadlineText(deadline: number, now: number): string {
  const s = Math.max(0, Math.ceil((deadline - now) / 1000))
  return s < 90 ? `${s} s` : `${Math.ceil(s / 60)} min`
}

/** What a request draws, as a key: the same key needs no redraw (an action's `run` is read when it is clicked). */
export function requestShape(r: PaneRequest): string {
  return JSON.stringify([r.from, r.text, isAsk(r), r.deadline, r.actions.map(a => [a.id, a.label, a.primary === true])])
}

/** The open requests by pane. Everything here costs the requests of one pane, never the panes. */
export class PaneRequestBoard {
  private readonly panes = new Map<string, OpenRequest[]>()
  private seq = 0

  /** Puts `owner`'s requests on a pane in place of the ones it had there (an empty list takes them away). Whether what is drawn changed. */
  set(owner: string, paneId: string, requests: readonly PaneRequest[]): boolean {
    const had = this.panes.get(paneId) ?? []
    const byKey = new Map(had.filter(r => r.owner === owner).map(r => [r.key, r]))
    const next = new Map<string, OpenRequest>()
    for (const request of requests) {
      const key = JSON.stringify([owner, paneId, request.id])
      next.set(key, { key, owner, paneId, seq: next.get(key)?.seq ?? byKey.get(key)?.seq ?? ++this.seq, request })
    }
    const changed = next.size !== byKey.size || [...next.values()].some(r => { const old = byKey.get(r.key); return !old || requestShape(old.request) !== requestShape(r.request) })
    const all = orderRequests([...had.filter(r => r.owner !== owner), ...next.values()])
    if (all.length) this.panes.set(paneId, all)
    else this.panes.delete(paneId)
    return changed
  }

  /** The pane's requests, in the order they stand. */
  of(paneId: string): readonly OpenRequest[] { return this.panes.get(paneId) ?? [] }

  /** The owner went: its requests go with it. Returns the panes that had one. */
  removeOwner(owner: string): string[] {
    const touched = [...this.panes].filter(([, list]) => list.some(r => r.owner === owner)).map(([paneId]) => paneId)
    for (const paneId of touched) this.set(owner, paneId, [])
    return touched
  }
}
