// The pure rules of the cut of the list of the pad "Issues": the pad holds at most CAP open issues (the ones touched last); when the daemon
// counts more, the list says so, the search asks the daemon instead of the held ones, and a group head does not claim a count it cannot know.

/** The most open issues the pad holds (PAGES pages of PAGE): what an unfiltered list reads. */
export const PAGE = 200
export const MAX_PAGES = 10
export const CAP = PAGE * MAX_PAGES

/** How many open issues the daemon counts that the list does not hold (0 when the list holds them all or the count is unknown). */
export function hiddenOf(held: number, total: number | undefined): number {
  if (total === undefined || !Number.isFinite(total)) return 0
  return Math.max(0, total - held)
}

/** 2000 -> "2.000": the thousands point of pt-BR, written here so it does not depend on the runtime's locale data. */
export function thousands(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/**
 * The line at the end of a cut list, or '' when there is nothing to say.
 * Without a search: the held ones are the last touched, whatever the grouping. With a search answered by the daemon: the answer is paged too,
 * so it may itself be cut (`matches` is what the daemon counted for the search).
 */
export function cutWords(o: { held: number; total: number; searching: boolean; matches?: number }): string {
  if (o.searching) {
    const m = o.matches
    if (m === undefined || m <= o.held) return ''
    return `Mostrando as ${thousands(o.held)} mexidas por último de ${thousands(m)} que batem. Afine a busca para ver as outras.`
  }
  if (o.total <= o.held) return ''
  return `Mostrando as ${thousands(o.held)} mexidas por último de ${thousands(o.total)} abertas. A busca olha todas.`
}

/** A group head's count: with the list cut the group may hold more than the pad knows, so it says "N+". */
export function headCount(n: number, cut: boolean): string {
  return cut ? `${thousands(n)}+` : String(n)
}

/** What the list asks of the daemon for a search when it is cut: the words (the ones with no kind) and the chip each of owner, desk, tag and "espera você" names alone. */
export interface SearchArgs { text?: string; owner?: string; desk?: string; tag?: string; with_you?: true }
export function searchArgs(words: readonly string[], filters: readonly { k: string; v: string }[]): SearchArgs {
  const one = (k: string): string | undefined => { const l = filters.filter((f) => f.k === k); return l.length === 1 ? l[0]!.v : undefined }
  const text = words.join(' ').trim()
  const owner = one('owner'), desk = one('desk'), tag = one('tag')
  return {
    ...(text ? { text } : {}), ...(owner ? { owner } : {}), ...(desk !== undefined ? { desk } : {}), ...(tag ? { tag } : {}),
    ...(filters.some((f) => f.k === 'ask') ? { with_you: true as const } : {}),
  }
}

/**
 * How much the rows in sight moved (px) when the list was made again: what the scroll takes so that they stay where they were. `seen`: what
 * was in sight, from the top, with where each was. One row may have gone to another place of its group by itself: the move is the one of the
 * first row that another row shares; with none shared nothing is followed, unless it is the only one left (or what she pressed).
 */
export function movedBy(seen: readonly (readonly [key: string, top: number])[], topOf: (key: string) => number | undefined): number {
  const moves: number[] = []
  for (const [key, top] of seen) { const now = topOf(key); if (now !== undefined) moves.push(now - top) }
  if (moves.length === 1) return moves[0]!
  return moves.find((m, i) => moves.indexOf(m, i + 1) >= 0) ?? 0
}
