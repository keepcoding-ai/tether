// A line diff free of the DOM, shared by the flash (which lines are new), the external edits (which text really changed) and the
// Soul chat (what an edit of the agent changed).

/** Above this many cells (old lines x new lines) the middle of a block is not diffed: it is one hunk. */
export const DIFF_CELLS_MAX = 4_000_000

/** A run of lines that differ: lines [aFrom, aTo) of the old side became lines [bFrom, bTo) of the new one. */
export interface LineHunk { aFrom: number; aTo: number; bFrom: number; bTo: number }

/** The runs of lines that `a` and `b` do not share, by a longest-common-subsequence of whole lines (common head and tail trimmed first). */
export function lineHunks(a: readonly string[], b: readonly string[]): LineHunk[] {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const am = a.slice(head, a.length - tail), bm = b.slice(head, b.length - tail)
  if (!am.length && !bm.length) return []
  if (am.length * bm.length > DIFF_CELLS_MAX) return [{ aFrom: head, aTo: a.length - tail, bFrom: head, bTo: b.length - tail }]
  // len[i][j]: the common subsequence of am[i..] and bm[j..].
  const w = bm.length + 1
  const len = new Int32Array((am.length + 1) * w)
  for (let i = am.length - 1; i >= 0; i--) {
    for (let j = bm.length - 1; j >= 0; j--) len[i * w + j] = am[i] === bm[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!)
  }
  const hunks: LineHunk[] = []
  let cur: LineHunk | undefined
  let i = 0, j = 0
  while (i < am.length || j < bm.length) {
    if (i < am.length && j < bm.length && am[i] === bm[j]) {
      if (cur) { hunks.push(cur); cur = undefined }
      i++; j++
      continue
    }
    cur ??= { aFrom: head + i, aTo: head + i, bFrom: head + j, bTo: head + j }
    if (j >= bm.length || (i < am.length && len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) cur.aTo = head + ++i
    else cur.bTo = head + ++j
  }
  if (cur) hunks.push(cur)
  return hunks
}
