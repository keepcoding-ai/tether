// The references a speech's text makes to its files: `[imagem N]` for an image, `[anexo N]` for any other file, N the file's
// place in the speech (1-based), the same order in which the box holds the chips, the conversation numbers the cards and the
// agent gets the `anexos:` line. Pure rules (no DOM): where a reference goes when it is inserted at the caret, what the text
// becomes when a file is taken out (the later ones move down, the ones to it go), and which spans of a speech are references.
import { fileRef } from '../attachments.ts'

export { fileRef }

/** The highest number a reference may carry: a speech carries at most ATTACH_MAX_PER_SAY files; two digits leave room. */
const REF_SOURCE = String.raw`\[(imagem|anexo) ([1-9][0-9]?)\]`

/** The tip of a reference in the conversation, and how long the card it brings into view stays marked. */
export const FILE_REF_TIP = (n: number): string => `Mostrar o arquivo ${n} desta fala`
export const FILE_REF_FLASH_MS = 1200

/** A reference found in a text: where it is, the file's number and the word as written. */
export interface RefSpan { start: number; end: number; n: number; word: string }

/** Every reference in `text`, in order; the word is matched in any case (`[Imagem 1]` typed by hand counts). */
export function allRefs(text: string): RefSpan[] {
  return [...text.matchAll(new RegExp(REF_SOURCE, 'giu'))].map(m => ({ start: m.index, end: m.index + m[0].length, n: Number(m[2]), word: m[1]! }))
}

/** The references of a speech that point at one of its `count` files; a number past the last file stays plain text. */
export function refSpans(text: string, count: number): RefSpan[] {
  return count <= 0 ? [] : allRefs(text).filter(r => r.n <= count)
}

/** What follows a reference without a space between them. */
const CLOSES = /^[\s.,;:!?)\]]/

/**
 * The text with `refs` inserted over the selection [start, end) (a caret when start = end), joined by a space, with a space
 * before when the text there does not end in one and a space after unless one or a closing mark already follows. `caret` is
 * just after what went in.
 */
export function insertRefs(text: string, start: number, end: number, refs: readonly string[]): { text: string; caret: number } {
  if (refs.length === 0) return { text, caret: end }
  const a = Math.max(0, Math.min(start, end, text.length))
  const b = Math.max(a, Math.min(Math.max(start, end), text.length))
  const before = text.slice(0, a)
  const after = text.slice(b)
  const piece = `${before !== '' && !/\s$/.test(before) ? ' ' : ''}${refs.join(' ')}${after === '' || !CLOSES.test(after) ? ' ' : ''}`
  return { text: before + piece + after, caret: a + piece.length }
}

/**
 * The text once file `n` is taken out of the speech: each reference to it goes (with the space that would be left double),
 * each one to a later file moves down by one, the word kept as written. `caret` follows the text it was in.
 */
export function dropRef(text: string, n: number, caret: number): { text: string; caret: number } {
  const edits: Array<{ from: number; to: number; put: string }> = []
  let lastTo = 0
  /** Whether the last edit took out everything from a line's start up to `lastTo` (so what follows starts a line too). */
  let clearedLine = false
  for (const r of allRefs(text)) {
    if (r.n === n) {
      let from = r.start
      let to = r.end
      const next = text[to]
      const lineStart: boolean = from === 0 || text[from - 1] === '\n' || (clearedLine && from === lastTo)
      if (!lineStart && from - 1 >= lastTo && text[from - 1] === ' ' && (next === undefined || CLOSES.test(next))) from--
      else if (lineStart && next === ' ') to++
      edits.push({ from, to, put: '' })
      lastTo = to
      clearedLine = lineStart
    } else if (r.n > n) {
      edits.push({ from: r.start, to: r.end, put: `[${r.word} ${r.n - 1}]` })
      lastTo = r.end
      clearedLine = false
    }
  }
  if (edits.length === 0) return { text, caret }
  let out = ''
  let at = 0
  let moved = caret
  for (const e of edits) {
    out += text.slice(at, e.from) + e.put
    if (caret >= e.to) moved += e.put.length - (e.to - e.from)
    else if (caret > e.from) moved -= (caret - e.from) - Math.min(caret - e.from, e.put.length)
    at = e.to
  }
  return { text: out + text.slice(at), caret: moved }
}
