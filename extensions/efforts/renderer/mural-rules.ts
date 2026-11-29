// The pure rules of the Mural and the Panel: the order of the wall and the counts and lists of the summary. No DOM and no I/O.
import { STATUSES, type Status, type Summary } from '../rules.ts'

/** How many efforts "Mexidos por último" lists. */
export const RECENT_LIMIT = 10

/** The wall's order among the statuses (after the decisions): doing, review, stalled, queued, done last. */
const WALL_STATUS: readonly Status[] = ['doing', 'review', 'stalled', 'queued', 'done']

/** The wall's rank: the person's open decisions come first, then the statuses in WALL_STATUS. */
export const muralRank = (s: Pick<Summary, 'status' | 'openDecisions'>): number => (s.openDecisions > 0 ? 0 : 1 + WALL_STATUS.indexOf(s.status))

const newest = (a: Summary, b: Summary): number => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The wall's cards in order: by rank, the most recently touched first inside a rank. */
export function muralOrder(list: readonly Summary[]): Summary[] {
  return [...list].sort((a, b) => muralRank(a) - muralRank(b) || newest(a, b))
}

export interface OwnerRow { owner: string; name: string; total: number; counts: Record<Status, number> }

export interface PanelData {
  /** The number of efforts in each status. */
  counts: Record<Status, number>
  /** The efforts with an open decision (the oldest question rides in the summary), the most recent first. */
  withYou: Summary[]
  /** The efforts in Parado, the most recent first. */
  stalled: Summary[]
  /** The RECENT_LIMIT most recently touched. */
  recent: Summary[]
  /** One row per owner, by name. */
  byOwner: OwnerRow[]
}

const zeroes = (): Record<Status, number> => ({ queued: 0, doing: 0, stalled: 0, review: 0, done: 0 })

/** The summary of the efforts given (the chosen desk; the bar's filter does not apply to the Panel). */
export function panelData(list: readonly Summary[]): PanelData {
  const counts = zeroes()
  const owners = new Map<string, OwnerRow>()
  for (const e of list) {
    counts[e.status]++
    let row = owners.get(e.owner)
    if (!row) { row = { owner: e.owner, name: e.ownerName || 'sem dono', total: 0, counts: zeroes() }; owners.set(e.owner, row) }
    row.total++
    row.counts[e.status]++
  }
  const byNewest = [...list].sort(newest)
  return {
    counts,
    withYou: byNewest.filter(e => e.openDecisions > 0),
    stalled: byNewest.filter(e => e.status === 'stalled'),
    recent: byNewest.slice(0, RECENT_LIMIT),
    byOwner: [...owners.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true })),
  }
}

/** The statuses that a row of the "Por agente" table lists (only those with someone), in the board's order. */
export const rowStatuses = (r: OwnerRow): Status[] => STATUSES.filter(s => r.counts[s] > 0)
