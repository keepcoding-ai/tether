// The search inside one channel, as pure rules (no DOM): how the typed text splits into words and an author, how text is
// normalised (case and accents do not count), which speeches match, and how "next" and "previous" walk the list.
// The bar (find-bar.ts) only reads these and draws.
import type { Line } from '../rules.ts'
import { FIND_TEXT } from './texts.ts'

export type FindLine = Pick<Line, 'seq' | 'kind' | 'body'> & { from: Pick<Line['from'], 'id' | 'name' | 'role'> }

/** What the person typed: the words to find in the speech and, apart, the author to filter by (`de:Nome` or `@Nome`). */
export interface FindQuery { text: string; author: string }

/** Lower case, no accents, one space between words: what both sides of a comparison become. */
export function normalize(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** `de:Nome`, `de:"Nome Composto"` and `@Nome` filter by author; everything else is the text. Only the first author counts. */
export function parseQuery(raw: string): FindQuery {
  let author = ''
  const rest: string[] = []
  const re = /(?:^|\s)(?:de:"([^"]*)"|de:(\S*)|@(\S+))|\S+/g
  for (const m of raw.matchAll(re)) {
    const a = m[1] ?? m[2] ?? m[3]
    if (a !== undefined) { if (author === '') author = a; continue }
    rest.push(m[0].trim())
  }
  return { text: normalize(rest.join(' ')), author: normalize(author) }
}

/** A query with nothing to look for (no words, no author) matches nothing. */
export const isEmptyQuery = (q: FindQuery): boolean => q.text === '' && q.author === ''

/** The names a line answers to when filtering by author: its own, and "você" for the person's own speeches. */
function namesOf(l: FindLine): string[] {
  const mine = l.from.id === 'user' || l.from.role === 'moderator'
  return mine ? [normalize(l.from.name), 'voce'] : [normalize(l.from.name)]
}

/** The `seq` of the speeches (not notices, reactions, polls) that match, oldest first. */
export function findMatches(lines: readonly FindLine[], q: FindQuery): number[] {
  if (isEmptyQuery(q)) return []
  const out: number[] = []
  for (const l of lines) {
    if (l.kind !== 'message') continue
    if (q.author !== '' && !namesOf(l).some(n => n.includes(q.author))) continue
    if (q.text !== '' && !normalize(l.body).includes(q.text)) continue
    out.push(l.seq)
  }
  return out
}

/** Where the walk starts after a new query: the newest match (the conversation is read from its end), -1 with none. */
export const startIndex = (count: number): number => count - 1

/** The index after one step, wrapping at the ends; -1 when there is nothing to walk. */
export function stepIndex(current: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1
  if (current < 0 || current >= count) return dir === 1 ? 0 : count - 1
  return (current + dir + count) % count
}

/** After the list was made again (older pages came, a line arrived) the walk stays on the same speech; else on the nearest one before it. */
export function indexOfSeq(matches: readonly number[], seq: number | undefined): number {
  if (matches.length === 0) return -1
  if (seq === undefined) return matches.length - 1
  const at = matches.indexOf(seq)
  if (at >= 0) return at
  let near = -1
  for (let i = 0; i < matches.length; i++) if (matches[i]! < seq) near = i
  return near >= 0 ? near : 0
}

/** The count the bar shows: "3 de 12", "Nenhum resultado", or nothing before there is something to look for. */
export function counterLabel(index: number, count: number, empty: boolean): string {
  if (empty) return ''
  if (count === 0) return FIND_TEXT.none
  return FIND_TEXT.counter(Math.max(0, index) + 1, count)
}
