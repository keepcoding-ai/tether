// The search inside one channel, as pure rules (no DOM). The conversation itself is the filter: these rules say which speeches stay,
// how the one smart field splits (`de:Nome`, `@Nome`, `hoje`, `7d`, `📌` and the free text), how the text is compared (case, whole
// word, regular expression, accents never count), where the matched words are inside a text, which rows the filtered conversation
// keeps and where the conversation lands when the search ends. The bar (find-bar.ts) only reads these and draws.
import type { Row } from './view-model.ts'
import { FIND_TEXT } from './texts.ts'

/** The words of a speech the search reads: what a `say` row of the conversation holds. */
export interface FindRow { seq: number; at: string; body: string; name: string; authorId: string; mine: boolean }

/** The three toggles of the field: Aa (case), ab (whole word) and .* (regular expression). */
export interface FindFlags { caseSensitive: boolean; word: boolean; regex: boolean }
export const NO_FLAGS: FindFlags = { caseSensitive: false, word: false, regex: false }

/** `hoje` (since midnight) or `Nd` (the last N days). */
export type Period = { kind: 'today' } | { kind: 'days'; n: number }

/** What the person typed: the words to find, the author, the period and whether only the pinned ones count. */
export interface FindQuery { text: string; author: string; period?: Period; pinned: boolean }

export const EMPTY_QUERY: FindQuery = { text: '', author: '', pinned: false }

/** Lower case, no accents, one space between words: what both sides of a comparison become. */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** The most days `Nd` accepts (more than that is a typo, not a period). */
export const PERIOD_DAYS_MAX = 3650

/**
 * The smart field: `de:Nome`, `de:"Nome Composto"` and `@Nome` filter by author (the first one counts), `hoje` and `7d` by period (the
 * first one counts), `📌` or `fixadas` keeps the pinned ones; the rest of the typed text, as typed, is what the speech must hold.
 */
export function parseQuery(raw: string): FindQuery {
  let author = ''
  let period: Period | undefined
  let pinned = false
  const re = /(^|\s)(?:de:"([^"]*)"|de:(\S*)|@(\S+)|(hoje)|(\d{1,4})d|(📌|fixadas))(?=\s|$)/giu
  const rest: string[] = []
  let at = 0
  for (const m of raw.matchAll(re)) {
    rest.push(raw.slice(at, m.index))
    at = m.index + m[0].length
    const a = m[2] ?? m[3] ?? m[4]
    if (a !== undefined) { if (author === '') author = a; continue }
    if (m[5] !== undefined) { period ??= { kind: 'today' }; continue }
    if (m[6] !== undefined) {
      const n = Number(m[6])
      if (n >= 1 && n <= PERIOD_DAYS_MAX) period ??= { kind: 'days', n }
      else rest.push(m[0])
      continue
    }
    pinned = true
  }
  rest.push(raw.slice(at))
  const q: FindQuery = { text: rest.join('').trim(), author: normalize(author), pinned }
  return period ? { ...q, period } : q
}

/** A query with nothing to look for matches nothing, and filters nothing: the conversation stays whole. */
export const isEmptyQuery = (q: FindQuery): boolean => q.text === '' && q.author === '' && q.period === undefined && !q.pinned

/** The instant a period starts at: local midnight for `hoje`, `n` times 24 hours before `now` for `Nd`. */
export function periodStart(p: Period, now: number): number {
  if (p.kind === 'days') return now - p.n * 86_400_000
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// ---------- the text ----------

/** A folded text and, for each folded character, the span it came from in the original (so a hit in one is found in the other). */
interface Folded { f: string; from: number[]; to: number[] }

const COMBINING = /[̀-ͯ]/g

/** Folds `s` as `normalize` does (no accents, runs of blanks as one space) with the map back; the case stays when `keepCase`. */
function fold(s: string, keepCase: boolean): Folded {
  let f = ''
  const from: number[] = []
  const to: number[] = []
  let at = 0
  for (const ch of s) {
    const start = at
    at += ch.length
    if (/\s/.test(ch)) {
      if (f.endsWith(' ')) { to[to.length - 1] = at; continue }
      f += ' '; from.push(start); to.push(at)
      continue
    }
    let t = ch.normalize('NFD').replace(COMBINING, '')
    if (!keepCase) t = t.toLowerCase()
    for (let i = 0; i < t.length; i++) { from.push(start); to.push(at) }
    f += t
  }
  return { f, from, to }
}

/** The same folding without the map (fast: the matching of every speech goes through it). */
const foldFast = (s: string, keepCase: boolean): string => {
  const t = s.normalize('NFD').replace(COMBINING, '').replace(/\s+/g, ' ')
  return keepCase ? t : t.toLowerCase()
}

const WORD_CHAR = /[\p{L}\p{N}_]/u
const edgeOk = (f: string, start: number, end: number): boolean =>
  !(start > 0 && WORD_CHAR.test(f[start - 1]!)) && !(end < f.length && WORD_CHAR.test(f[end]!))

/** What the text says about a speech's words: whether it holds them and where (offsets of the original text, `[start, end)`). */
export interface TextMatcher {
  test(body: string): boolean
  ranges(text: string): Array<[number, number]>
}

/** `ok: false` is an expression that does not compile; `matcher` undefined is no text at all (every speech passes). */
export type Compiled = { ok: true; matcher: TextMatcher | undefined } | { ok: false }

/** Where `needle` sits in `hay`, every time (not overlapping), honouring the whole-word edges. */
function occurrences(hay: string, needle: string, word: boolean, stopAtFirst: boolean): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let at = hay.indexOf(needle)
  while (at >= 0) {
    const end = at + needle.length
    if (!word || edgeOk(hay, at, end)) { out.push([at, end]); if (stopAtFirst) return out; at = hay.indexOf(needle, end) }
    else at = hay.indexOf(needle, at + 1)
  }
  return out
}

/** Compiles the free text of a query with the toggles. */
export function compileText(text: string, flags: FindFlags): Compiled {
  if (text.trim() === '') return { ok: true, matcher: undefined }
  if (flags.regex) {
    const src = flags.word ? `\\b(?:${text})\\b` : text
    const mode = flags.caseSensitive ? '' : 'i'
    let each: RegExp
    let one: RegExp
    try { each = new RegExp(src, `g${mode}`); one = new RegExp(src, mode) } catch { return { ok: false } }
    return {
      ok: true,
      matcher: {
        test: body => one.test(body),
        ranges: s => {
          const out: Array<[number, number]> = []
          each.lastIndex = 0
          for (let m = each.exec(s); m !== null; m = each.exec(s)) {
            if (m[0] === '') { each.lastIndex++; continue }
            out.push([m.index, m.index + m[0].length])
          }
          return out
        },
      },
    }
  }
  const needle = foldFast(text, flags.caseSensitive).trim()
  if (needle === '') return { ok: true, matcher: undefined }
  return {
    ok: true,
    matcher: {
      test: body => occurrences(foldFast(body, flags.caseSensitive), needle, flags.word, true).length > 0,
      ranges: s => {
        const h = fold(s, flags.caseSensitive)
        return occurrences(h.f, needle, flags.word, false).map(([a, b]): [number, number] => [h.from[a]!, h.to[b - 1]!])
      },
    },
  }
}

// ---------- which speeches ----------

/** The names a speech answers to when filtering by author: its own, and "você" for the person's own speeches. */
const namesOf = (r: FindRow): string[] => (r.mine ? [normalize(r.name), 'voce'] : [normalize(r.name)])

/** What the filter needs from the world: the clock and which speeches are pinned. */
export interface FindContext { now: number; pinned: ReadonlySet<number> }

/** The `seq` of the speeches that pass every part of the query, oldest first. */
export function findMatches(rows: readonly FindRow[], q: FindQuery, matcher: TextMatcher | undefined, ctx: FindContext): number[] {
  if (isEmptyQuery(q)) return []
  const since = q.period ? periodStart(q.period, ctx.now) : undefined
  const out: number[] = []
  for (const r of rows) {
    if (q.pinned && !ctx.pinned.has(r.seq)) continue
    if (q.author !== '' && !namesOf(r).some(n => n.includes(q.author))) continue
    if (since !== undefined) { const t = Date.parse(r.at); if (!(t >= since)) continue }
    if (matcher && !matcher.test(r.body)) continue
    out.push(r.seq)
  }
  return out
}

/**
 * The rows of the filtered conversation: only the speeches that matched (each one drawn with its author, since the speech before it
 * is gone) and, over them, the separator of each day that still has one. Notices, polls and the unread lines are not kept.
 */
export function keepRows(rows: readonly Row[], hits: ReadonlySet<number>): Row[] {
  const out: Row[] = []
  let day: Row | undefined
  for (const r of rows) {
    if (r.kind === 'day') { day = r; continue }
    if (r.kind !== 'say' || r.deleted || !hits.has(r.seq)) continue
    if (day) { out.push(day); day = undefined }
    out.push(r.continued ? { ...r, continued: false } : r)
  }
  return out
}

// ---------- the selection ----------

/** The speech after one arrow press: from nowhere the newest (where the list is read from), then older with up and newer with down, never wrapping. */
export function moveSelection(hits: readonly number[], current: number | undefined, dir: 1 | -1): number | undefined {
  if (hits.length === 0) return undefined
  const at = current === undefined ? -1 : hits.indexOf(current)
  if (at < 0) return hits[hits.length - 1]
  return hits[Math.min(hits.length - 1, Math.max(0, at + dir))]
}

/** After the list was made again the selection stays on its speech while it is still a hit; else there is none. */
export const keepSelection = (hits: readonly number[], current: number | undefined): number | undefined =>
  current !== undefined && hits.includes(current) ? current : undefined

// ---------- leaving ----------

/** Where the conversation was when the filter began: the scroll and whether it followed the end. */
export interface Saved { scrollTop: number; stick: boolean }

/** What the whole conversation does when the search ends. */
export type ExitPlan =
  /** The selected speech is brought into view (centred, so there is context before and after) and marked for a moment. */
  | { kind: 'reveal'; seq: number }
  /** Nothing was selected: the conversation is where it was before the filter. */
  | { kind: 'restore'; scrollTop: number; stick: boolean }
  /** The filter never drew: nothing moved. */
  | { kind: 'stay' }

export function exitPlan(selected: number | undefined, saved: Saved | undefined, filtered: boolean): ExitPlan {
  if (!filtered) return { kind: 'stay' }
  if (selected !== undefined) return { kind: 'reveal', seq: selected }
  if (saved) return { kind: 'restore', scrollTop: saved.scrollTop, stick: saved.stick }
  return { kind: 'stay' }
}

/** What Enter takes: the selection, or the newest hit when none was picked (Esc does not: it gives the conversation back as it was). */
export const enterTarget = (hits: readonly number[], selected: number | undefined): number | undefined =>
  selected !== undefined && hits.includes(selected) ? selected : hits[hits.length - 1]

// ---------- the words of the bar ----------

/** "N mensagens": nothing before there is something to look for, "Nenhuma mensagem" with no hit. */
export function counterLabel(count: number, empty: boolean, position?: number): string {
  if (empty) return ''
  if (count === 0) return FIND_TEXT.none
  if (position !== undefined && position >= 1 && position <= count) return FIND_TEXT.position(position, count)
  return FIND_TEXT.count(count)
}
