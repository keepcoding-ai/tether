// What a pane shows, as it may leave the machine: a handful of small ids a pane type picks out of its params (PaneTypeContribution
// `showsOfParams`), told to tetherd in the desk map (DeskMapPane `shows`). One rule, read by both sides: the app when it builds the
// map, tetherd when the map arrives (or comes off the disk). Pure: no DOM, no imports.

/** What a pane shows: small ids by name (`{ issueId: 'i_ab12cd3' }`). */
export type PaneShows = Record<string, string | number | boolean>

/** The most entries a pane says; over it nothing is kept: a part of what it shows would name something else. */
export const PANE_SHOWS_MAX = 8
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
/** An id, never a text: no space, no slash either way, so no path, no URL and nothing a person wrote as a sentence. */
const ID_RE = /^[A-Za-z0-9_.:#@+-]{1,128}$/

const kept = (key: string, v: unknown): v is string | number | boolean =>
  KEY_RE.test(key) && (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && ID_RE.test(v)))

/** What of `raw` may be kept, its keys sorted (the same content always makes the same text); undefined when nothing is. */
export function paneShows(raw: unknown): PaneShows | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const all = Object.entries(raw)
  if (all.length > PANE_SHOWS_MAX) return undefined
  const out = all.filter((e): e is [string, string | number | boolean] => kept(e[0], e[1])).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return out.length > 0 ? Object.fromEntries(out) : undefined
}

/** The `showsOfParams` of a type whose pane is one thing with an id: that param alone, whatever else the params hold. */
export const showsParam = (key: string) => (params: unknown): PaneShows | undefined =>
  paneShows({ [key]: (params as Record<string, unknown> | null | undefined)?.[key] })
