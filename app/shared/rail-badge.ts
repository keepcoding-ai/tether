// The one rule of the left rail's badge of the resource pads (Browser, Computador, Processos): the number of items asking for
// attention (a request: login, confirmation, a stuck error, a port, low memory, a crash someone needed), in the attention tone;
// when nothing asks, the number of active items, in the neutral tone; with both at zero, no badge. Ended, closed and
// abandoned items never count, in either number.

export interface RailBadge { count: number; attention: boolean; tooltip: string }

/** What the pad says in its words: the noun of each number, in the singular and the plural form of the sentence. */
export interface RailWords {
  /** "1 guia pede sua ajuda" / "2 guias pedem sua ajuda". */
  asking: (n: number) => string
  /** "1 guia aberta" / "3 guias abertas". */
  active: (n: number) => string
}

/** A pad item as far as the badge cares: whether it asks, whether it is active, whether it is over. */
export interface RailItem { asks?: boolean; active?: boolean; ended?: boolean }

/** The two numbers of a list of items: an ended item counts in neither. */
export function railCounts(items: Iterable<RailItem>): { attention: number; active: number } {
  let attention = 0
  let active = 0
  for (const i of items) {
    if (i.ended) continue
    if (i.asks) attention++
    if (i.active) active++
  }
  return { attention, active }
}

/** The badge for the two numbers: attention first (attention tone), else the active ones (neutral), else none. */
export function railBadge(attention: number, active: number, words: RailWords): RailBadge | undefined {
  const a = Number.isFinite(attention) ? Math.max(0, Math.floor(attention)) : 0
  const n = Number.isFinite(active) ? Math.max(0, Math.floor(active)) : 0
  if (a > 0) return { count: a, attention: true, tooltip: words.asking(a) }
  if (n > 0) return { count: n, attention: false, tooltip: words.active(n) }
  return undefined
}
