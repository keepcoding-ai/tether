// The app's own screen, afar (the renderer in a browser, over this session): what each family of it is made of. A family is
// ONE file on each side, so two people never write in the same one:
//   src/remote/afar/<family>.ts       the wire: its lines, events and projections, what it may send tetherd, and its asks
//   src/remoted/afar/<family>.ts      the portal: who answers its lines and says its events
//   remote/web/src/afar/<family>.ts   the device: the renderer's requests turned into its lines, and the events back
// ./index.ts puts the families together for the tables of ../scopes.ts, ../projection.ts and src/remoted/reach.ts; it does not
// change when a family grows. A line opened here is one request with its fields in and out, its scope and its presence, like
// any other of the table: there is no line that carries whatever the renderer asked.

/** The families, one file each: the agents and the house, the channels and the Direto, the issues/boards/efforts, and the notes with the bell, the drawers and the Bancada. */
export const AFAR_FAMILIES = ['house', 'talk', 'items', 'notes'] as const
export type AfarFamilyName = (typeof AFAR_FAMILIES)[number]

/**
 * How one thing the renderer asks for is answered when it is afar.
 * - `op`: by the house, through the lines named;
 * - `device`: by this device, which keeps it (a theme, a zoom, what was confirmed); the house never hears of it;
 * - `never`: it does not leave the page, and why; the renderer gets the answer of a tether that has nothing to say;
 * - `pending`: it will be a line of this family and is not one yet; refused on the device, before the wire.
 */
export type Ask =
  | { readonly by: 'op'; readonly ops: readonly string[] }
  | { readonly by: 'device' }
  | { readonly by: 'never'; readonly why: string }
  | { readonly by: 'pending' }

export const op = (...ops: string[]): Ask => ({ by: 'op', ops })
export const device: Ask = { by: 'device' }
export const never = (why: string): Ask => ({ by: 'never', why })
export const pending: Ask = { by: 'pending' }

/**
 * What the renderer may ask for, by key: `api <method of TetherApi>`, `req <request of the pipe>`, `event <event of the pipe>`,
 * `ext <extension>/<request>`, `ext-event <extension>/<event>`, `object <extension>/<key>`, `ipc <extension>:<channel>`.
 */
export type Asks = Readonly<Record<string, Ask>>

/** Many asks with one answer. */
export const all = (kind: string, names: string, how: Ask): Asks => Object.fromEntries(names.trim().split(/\s+/).map((n) => [`${kind} ${n}`, how]))

/** The most of one page of a list that may be long, in characters of its JSON: a poor network gets the screen by parts, and any page is far under the read ceiling. */
export const PAGE_CHARS = 64 * 1024

/**
 * As many of `rows` as fit a page, from the one after `after` (absent, or gone meanwhile: from the first). `more`: there are
 * others, asked for with the last id of this page. A row longer than a whole page still goes, alone.
 */
export function pageOf<T>(rows: readonly T[], idOf: (r: T) => string, after: string | undefined): { rows: T[]; more?: true } {
  const start = after === undefined ? 0 : rows.findIndex((r) => idOf(r) === after) + 1
  const out: T[] = []
  let size = 0
  for (let i = start; i < rows.length; i++) {
    size += JSON.stringify(rows[i]).length + 1
    if (out.length > 0 && size > PAGE_CHARS) return { rows: out, more: true }
    out.push(rows[i]!)
  }
  return { rows: out }
}

/**
 * A list a device keeps, answered either way. Whole: by its pages, the first with the `mark` it was made at. To a device that gave
 * back a mark (`since`): only what changed after it, the ids `gone`, and the mark it now holds; `more`: ask again with that one.
 * The marks are those of the digest (./digest.ts). A list with `gone` is of what changed; one without is the whole.
 */
export interface ListSource { after?: string | undefined; mark?: string | undefined; news?: { mark: string; gone: readonly string[]; more?: true } | undefined }
export function listOf<T>(name: string, rows: readonly T[], idOf: (r: T) => string, s: ListSource): Record<string, unknown> {
  if (s.news) return { [name]: rows, gone: s.news.gone, mark: s.news.mark, ...(s.news.more ? { more: true } : {}) }
  const p = pageOf(rows, idOf, s.after)
  return { [name]: p.rows, ...(p.more ? { more: true } : {}), ...(s.after === undefined && s.mark !== undefined ? { mark: s.mark } : {}) }
}

/**
 * Where an event of a list goes from and to, in marks: a device that holds `from` or later holds `mark` once it took it. `more`:
 * another event of the same change follows, and only the last one moves the mark.
 */
export interface ListStep { from?: string; mark?: string; more?: true }
export const stepOf = (s: ListStep): ListStep => (s.mark === undefined ? {} : { from: s.from!, mark: s.mark, ...(s.more ? { more: true as const } : {}) })
