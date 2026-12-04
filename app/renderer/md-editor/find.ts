// Find in the markdown editor: every literal match of a query in the WHOLE document (not only the lines drawn), kept in a
// state field with one of them the current. Matches are drawn as mark decorations (`md-find`, and `md-find-current` on the
// current one); a match inside a replaced range (a rendered table, a hidden marker) is simply not drawn until the line is
// revealed, which selecting the match does (reveal.ts follows the selection). The field follows edits: the matches are
// found again and the current one is the first from the cursor.
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

export interface MdMatch { from: number; to: number }
export interface MdSearchOptions { caseSensitive: boolean }
export interface MdSearchState { query: string; caseSensitive: boolean; matches: readonly MdMatch[]; current: number }

/** More matches than this are not kept (a one-letter query in a huge text): the count stops here. */
export const MAX_MATCHES = 10000

const ESCAPE = /[.*+?^${}()|[\]\\]/g

/** Every non-overlapping literal match of `query` in `text`, in order; none for an empty query. Case folding keeps offsets (a regex, not toLowerCase). */
export function findMatches(text: string, query: string, caseSensitive: boolean): MdMatch[] {
  if (!query) return []
  const re = new RegExp(query.replace(ESCAPE, '\\$&'), caseSensitive ? 'gu' : 'giu')
  const out: MdMatch[] = []
  for (let m = re.exec(text); m && out.length < MAX_MATCHES; m = re.exec(text)) {
    if (!m[0]) { re.lastIndex++; continue }
    out.push({ from: m.index, to: m.index + m[0].length })
  }
  return out
}

/** The index of the first match that starts at or after `pos`; the first one when there is none past it; -1 when there are no matches. */
export function matchFrom(matches: readonly MdMatch[], pos: number): number {
  if (!matches.length) return -1
  const i = matches.findIndex(m => m.from >= pos)
  return i < 0 ? 0 : i
}

const setSearchEffect = StateEffect.define<{ query: string; caseSensitive: boolean }>()
const setCurrentEffect = StateEffect.define<number>()

const MATCH = Decoration.mark({ class: 'md-find' })
const CURRENT = Decoration.mark({ class: 'md-find md-find-current' })

interface Held extends MdSearchState { deco: DecorationSet }

const decorate = (matches: readonly MdMatch[], current: number): DecorationSet =>
  Decoration.set(matches.map((m, i) => (i === current ? CURRENT : MATCH).range(m.from, m.to)))

const EMPTY: Held = { query: '', caseSensitive: false, matches: [], current: -1, deco: Decoration.none }

const searchField = StateField.define<Held>({
  create: () => EMPTY,
  update(value, tr) {
    let { query, caseSensitive, matches, current } = value
    let again = false
    for (const e of tr.effects) {
      if (e.is(setSearchEffect)) { ({ query, caseSensitive } = e.value); again = true }
    }
    if (!again && !(tr.docChanged && query)) {
      let moved = false
      for (const e of tr.effects) if (e.is(setCurrentEffect)) { current = e.value; moved = true }
      return moved ? { ...value, current, deco: decorate(matches, current) } : value
    }
    matches = findMatches(tr.newDoc.toString(), query, caseSensitive)
    current = matchFrom(matches, tr.newSelection.main.from)
    return { query, caseSensitive, matches, current, deco: decorate(matches, current) }
  },
  provide: f => EditorView.decorations.from(f, v => v.deco),
})

export const searchExtension: Extension = searchField

/** The query and its matches (for tests and the editor's `searchState`). */
export function searchStateOf(state: EditorState): MdSearchState {
  const { query, caseSensitive, matches, current } = state.field(searchField)
  return { query, caseSensitive, matches, current }
}

/** A new query (an empty one clears): the current match becomes the first from the cursor; the selection is not touched. */
export function setSearchSpec(query: string, opts: MdSearchOptions): TransactionSpec {
  return { effects: setSearchEffect.of({ query, caseSensitive: opts.caseSensitive }) }
}

/** Selects match `index` (wrapping round) and scrolls it to the middle; it becomes the current one. Undefined when there are no matches. */
export function gotoMatchSpec(state: EditorState, index: number): { spec: TransactionSpec; index: number } | undefined {
  const { matches } = state.field(searchField)
  const n = matches.length
  if (!n) return undefined
  const i = ((Math.floor(index) % n) + n) % n
  const m = matches[i]!
  const range = EditorSelection.range(m.from, m.to)
  return { index: i, spec: { selection: EditorSelection.single(m.from, m.to), effects: [setCurrentEffect.of(i), EditorView.scrollIntoView(range, { y: 'center' })], userEvent: 'select.search' } }
}
