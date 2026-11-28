// The mark of a pane seen or typed into from afar (the remote portal, RR6): what the tab and the Regency's line say. Pure.
// The daemon publishes `SlotState.afar`: absent = nobody afar; `{}` = watched; `{typedAt}` = keys came from afar at that
// instant (sent again at most every 2 s); the instant ages by the reader's own clock.

/** How long "typing from afar" stays after the last keys. */
export const AFAR_TYPING_MS = 10_000

export interface AfarBadge {
  kind: 'watched' | 'typing'
  /** The short word on the mark. */
  text: string
  /** The whole sentence: tooltip and accessible name. */
  tip: string
}

const WATCHED: AfarBadge = {
  kind: 'watched', text: 'vista de longe',
  tip: 'Esta guia está sendo vista de longe, pelo seu aparelho pareado',
}
const TYPING: AfarBadge = {
  kind: 'typing', text: 'digitando de longe',
  tip: 'Estão digitando nesta guia de longe, pelo seu aparelho pareado',
}

/** The mark a slot wears now, or undefined when nobody is afar. */
export function afarBadge(afar: { typedAt?: number } | undefined, now: number): AfarBadge | undefined {
  if (!afar) return undefined
  const t = afar.typedAt
  return typeof t === 'number' && now - t < AFAR_TYPING_MS ? TYPING : WATCHED
}

/** Milliseconds until the "typing" mark ends (so the reader repaints), or undefined when it is not showing. */
export function afarTypingLeft(afar: { typedAt?: number } | undefined, now: number): number | undefined {
  if (!afar || typeof afar.typedAt !== 'number') return undefined
  const left = afar.typedAt + AFAR_TYPING_MS - now
  return left > 0 ? left : undefined
}
