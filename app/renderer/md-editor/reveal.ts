// Which source lines show their markdown markers in the rich mode: every line touched by any selection range.
// While the mouse button is held (a click or a drag selection) the set is frozen, so hiding or showing markers never
// moves the text under the pointer; it catches up with the selection when the button is released.
import { StateEffect, StateField, type EditorState } from '@codemirror/state'

/** Inclusive ranges of 1-based line numbers, sorted and merged. */
export type LineRanges = readonly (readonly [number, number])[]

export interface Reveal { lines: LineRanges; frozen: boolean }

export const setPointerHeld = StateEffect.define<boolean>()

export function selectionLines(state: EditorState): LineRanges {
  const doc = state.doc
  const raw = state.selection.ranges.map(r => [doc.lineAt(r.from).number, doc.lineAt(r.to).number] as [number, number]).sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const r of raw) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

function sameLines(a: LineRanges, b: LineRanges): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1]) return false
  return true
}

export const revealField = StateField.define<Reveal>({
  create: state => ({ lines: selectionLines(state), frozen: false }),
  update(value, tr) {
    let frozen = value.frozen
    for (const e of tr.effects) if (e.is(setPointerHeld)) frozen = e.value
    // A document change shifts line numbers: the frozen set would point at other lines, so it follows the selection.
    if (frozen && !tr.docChanged) return frozen === value.frozen ? value : { lines: value.lines, frozen }
    if (!tr.docChanged && !tr.selection && frozen === value.frozen) return value
    const lines = selectionLines(tr.state)
    if (sameLines(lines, value.lines) && frozen === value.frozen) return value
    return { lines: sameLines(lines, value.lines) ? value.lines : lines, frozen }
  },
})

export function lineRevealed(lines: LineRanges, line: number): boolean {
  for (const [a, b] of lines) {
    if (line < a) return false
    if (line <= b) return true
  }
  return false
}

/** Whether any line in [fromLine, toLine] is revealed. */
export function rangeRevealed(lines: LineRanges, fromLine: number, toLine: number): boolean {
  for (const [a, b] of lines) if (a <= toLine && b >= fromLine) return true
  return false
}
