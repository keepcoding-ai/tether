// The families of the screen afar, put together for the tables that read them: the operations and the events (../scopes.ts), the
// projections (../projection.ts), what the portal may send tetherd (src/remoted/reach.ts). A family grows in its own file; this
// one knows only that there are four. ./kinds.ts says what a family is. The digest (./digest.ts) is a line of the house's own beside
// them: it answers no request of the renderer, so it is no family of asks.
import { DIGEST_CODES, DIGEST_EVENTS, DIGEST_EVT, DIGEST_LINES, DIGEST_READS, DIGEST_RESULTS, DIGEST_SCOPES } from './digest.ts'
import { HOUSE_ARGS, HOUSE_ASKS, HOUSE_CODES, HOUSE_EVENTS, HOUSE_EVT, HOUSE_LINES, HOUSE_PIPE, HOUSE_READS, HOUSE_RESULTS, HOUSE_SCOPES, HOUSE_WRITES } from './house.ts'
import { ITEMS_ARGS, ITEMS_ASKS, ITEMS_CODES, ITEMS_EVENTS, ITEMS_EVT, ITEMS_LINES, ITEMS_PIPE, ITEMS_READS, ITEMS_RESULTS, ITEMS_SCOPES, ITEMS_WRITES } from './items.ts'
import type { AfarFamilyName, Ask, Asks } from './kinds.ts'
import { NOTES_ARGS, NOTES_ASKS, NOTES_CODES, NOTES_EVENTS, NOTES_EVT, NOTES_LINES, NOTES_PIPE, NOTES_READS, NOTES_RESULTS, NOTES_SCOPES, NOTES_WRITES } from './notes.ts'
import { TALK_ARGS, TALK_ASKS, TALK_CODES, TALK_EVENTS, TALK_EVT, TALK_LINES, TALK_PIPE, TALK_READS, TALK_RESULTS, TALK_SCOPES, TALK_WRITES } from './talk.ts'

export const AFAR_CODES = { ...HOUSE_CODES, ...TALK_CODES, ...ITEMS_CODES, ...NOTES_CODES, ...DIGEST_CODES } as const
export const AFAR_LINES = { ...HOUSE_LINES, ...TALK_LINES, ...ITEMS_LINES, ...NOTES_LINES, ...DIGEST_LINES } as const
export const AFAR_EVT = { ...HOUSE_EVT, ...TALK_EVT, ...ITEMS_EVT, ...NOTES_EVT, ...DIGEST_EVT } as const
export const AFAR_PIPE = { ...HOUSE_PIPE, ...TALK_PIPE, ...ITEMS_PIPE, ...NOTES_PIPE } as const
export const AFAR_ARGS = { ...HOUSE_ARGS, ...TALK_ARGS, ...ITEMS_ARGS, ...NOTES_ARGS } as const
export const AFAR_READS = { ...HOUSE_READS, ...TALK_READS, ...ITEMS_READS, ...NOTES_READS, ...DIGEST_READS } as const
export const AFAR_WRITES = { ...HOUSE_WRITES, ...TALK_WRITES, ...ITEMS_WRITES, ...NOTES_WRITES } as const
export const AFAR_RESULTS = { ...HOUSE_RESULTS, ...TALK_RESULTS, ...ITEMS_RESULTS, ...NOTES_RESULTS, ...DIGEST_RESULTS } as const
export const AFAR_EVENTS = { ...HOUSE_EVENTS, ...TALK_EVENTS, ...ITEMS_EVENTS, ...NOTES_EVENTS, ...DIGEST_EVENTS } as const

/** The scopes each family's range of codes may use: 0x09 house, 0x0a talk, 0x0b items, 0x0c notes; 0x0d the digest. */
export const AFAR_RANGES = { 0x09: HOUSE_SCOPES, 0x0a: TALK_SCOPES, 0x0b: ITEMS_SCOPES, 0x0c: NOTES_SCOPES, 0x0d: DIGEST_SCOPES } as const

export type AfarOp = keyof typeof AFAR_CODES
export type AfarPipe = keyof typeof AFAR_ARGS
export const isAfarOp = (name: string): name is AfarOp => Object.hasOwn(AFAR_CODES, name)

/** The one classification of what the renderer may ask, by family. */
export const AFAR_ASKS: Readonly<Record<AfarFamilyName, Asks>> = { house: HOUSE_ASKS, talk: TALK_ASKS, items: ITEMS_ASKS, notes: NOTES_ASKS }

/** The line of one ask and its family, or undefined: an ask without a line is refused like one that never leaves. */
export function askOf(key: string): { family: AfarFamilyName; ask: Ask } | undefined {
  for (const [family, asks] of Object.entries(AFAR_ASKS) as [AfarFamilyName, Asks][]) if (Object.hasOwn(asks, key)) return { family, ask: asks[key]! }
  return undefined
}
