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
  tip: 'Digitando de longe: estão digitando nesta guia, pelo seu aparelho pareado',
}
/** A browser tab has no slot: the app itself takes its photo, so the mark lives from the last photo (`shotAt`). */
const SHOT: AfarBadge = {
  kind: 'watched', text: 'vista de longe',
  tip: 'Foto desta guia tirada de longe, pelo seu aparelho pareado',
}

/** How long "seen from afar" stays after the last photo of a browser tab (the remote screen takes one every 3 s). */
export const AFAR_SHOT_MS = 10_000

/** What a reader knows of a pane afar: a slot's `afar`, or `shotAt` (a browser tab's last photo taken from afar). */
export interface AfarFact { typedAt?: number; shotAt?: number }

/** The mark a pane wears now, or undefined when nobody is afar (a photo older than `AFAR_SHOT_MS` is nobody). */
export function afarBadge(afar: AfarFact | undefined, now: number): AfarBadge | undefined {
  if (!afar) return undefined
  if (typeof afar.shotAt === 'number') return now - afar.shotAt < AFAR_SHOT_MS ? SHOT : undefined
  const t = afar.typedAt
  return typeof t === 'number' && now - t < AFAR_TYPING_MS ? TYPING : WATCHED
}

/** Milliseconds until the "typing" mark ends (so the reader repaints), or undefined when it is not showing. */
export function afarTypingLeft(afar: { typedAt?: number } | undefined, now: number): number | undefined {
  if (!afar || typeof afar.typedAt !== 'number') return undefined
  const left = afar.typedAt + AFAR_TYPING_MS - now
  return left > 0 ? left : undefined
}

/** Milliseconds until a photo's mark ends, or undefined when it is not showing. */
export function afarShotLeft(afar: AfarFact | undefined, now: number): number | undefined {
  if (!afar || typeof afar.shotAt !== 'number') return undefined
  const left = afar.shotAt + AFAR_SHOT_MS - now
  return left > 0 ? left : undefined
}
