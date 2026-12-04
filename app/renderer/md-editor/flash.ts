// The flash of lines changed from outside (a disk reload): a line decoration that the stylesheet fades out and a timer removes.
// Only an edit flagged with `flashEdit` marks lines; typing, undo, another tab's edit and a search replace are not flagged.
import { Annotation, StateEffect, StateField, type ChangeSet, type EditorState, type Text, type Extension } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { lineHunks } from './diff.ts'

/** How long the marks stay: the stylesheet's fade (md-editor.css .md-flash) lasts the same. */
export const FLASH_MS = 1500

/** Flags a transaction whose changed lines should flash. */
export const flashEdit = Annotation.define<boolean>()
const clearFlash = StateEffect.define<null>()

const flashLine = Decoration.line({ class: 'md-flash' })

const linesOf = (doc: Text, from: number, to: number): string[] => {
  const out: string[] = []
  for (let n = doc.lineAt(from).number, end = doc.lineAt(to).number; n <= end; n++) out.push(doc.line(n).text)
  return out
}

/** Which of the lines `b` are not in `a` (see lineHunks). */
function newLines(a: string[], b: string[]): boolean[] {
  const fresh = new Array<boolean>(b.length).fill(false)
  for (const h of lineHunks(a, b)) fresh.fill(true, h.bFrom, h.bTo)
  return fresh
}

/**
 * The start of every line of the new document that holds text the old one did not have. Each changed block is compared
 * line by line with the old lines it replaced, so a block that only spans some unchanged lines does not flash them, and
 * a deleted line leaves nothing to flash.
 */
function changedLineStarts(changes: ChangeSet, before: Text, after: Text): number[] {
  const starts: number[] = []
  let last = 0
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    const old = linesOf(before, fromA, toA), now = linesOf(after, fromB, toB)
    const first = after.lineAt(fromB).number
    newLines(old, now).forEach((isNew, k) => { if (isNew && first + k > last) starts.push(after.line(first + k).from) })
    last = Math.max(last, first + now.length - 1)
  })
  return starts
}

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = tr.docChanged ? value.map(tr.changes) : value
    for (const e of tr.effects) if (e.is(clearFlash)) next = Decoration.none
    if (tr.annotation(flashEdit)) {
      const starts = changedLineStarts(tr.changes, tr.startState.doc, tr.newDoc)
      if (starts.length) next = next.update({ add: starts.map(from => flashLine.range(from)), sort: true })
    }
    return next
  },
  provide: f => EditorView.decorations.from(f),
})

export const flashExtension: Extension = flashField

/** The 1-based numbers of the lines now flashing. */
export function flashedLines(state: EditorState): number[] {
  const out: number[] = []
  for (const it = state.field(flashField).iter(); it.value; it.next()) out.push(state.doc.lineAt(it.from).number)
  return out
}

/** Whether any line flashes. */
export const isFlashing = (state: EditorState): boolean => state.field(flashField).size > 0

/** The effect that removes every mark. */
export const clearFlashEffect = clearFlash.of(null)

/** One timer for the marks: each flash restarts it; on expiry `expire` removes them. */
export function createFlashTimer(clock: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }, expire: () => void, ms = FLASH_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => { if (timer !== undefined) clock.clearTimeout(timer); timer = undefined }
  return {
    restart() { stop(); timer = clock.setTimeout(() => { timer = undefined; expire() }, ms) },
    dispose: stop,
  }
}
