// The pure rules of the markdown blocks and of the attachments on the issue's tab: what the sign says, who may hold the one live
// editor, where the cursor is in the text, what a pasted file becomes, and how an attachment reads in its row. No DOM, no clock.
import { sizeLabel } from '../../channels/attachments.ts'
import { contentName, isImageType } from '../../efforts/paste-rules.ts'
import type { IssueAttachment } from '../schema.ts'
import { whenText } from './view-rules.ts'

/** The sign on a row that has a block: its words say what the next press does. */
export function signTitle(open: boolean): string { return open ? 'Recolher o trecho' : 'Abrir o trecho' }

/** The id the issue's description answers to in the one-editor slot and in the notes of the tab (an item id never has it). */
export const DESCRIPTION_KEY = '#descricao'

/** The key of one editor in the whole window: the issue and what is being written (an item id, or the description). */
export const editorKey = (issue: string, what: string): string => `${issue}|${what}`

/** How long typing waits before it is saved; blur and close save at once. Only while the person types is there a timer. */
export const TYPING_MS = 900

/** What the slot does when `wanted` asks for the editor: the key that must be saved and closed first, if any (the same one asking again closes nothing). */
export function handover(current: string | undefined, wanted: string): string | undefined {
  return current !== undefined && current !== wanted ? current : undefined
}

/** The offset of a cursor given as 1-based line and column (the editor's own report) in the text; past the end it is the end. */
export function offsetOf(text: string, line: number, column: number): number {
  let at = 0
  for (let n = 1; n < line; n++) {
    const next = text.indexOf('\n', at)
    if (next < 0) return text.length
    at = next + 1
  }
  return Math.min(at + Math.max(0, column - 1), text.length)
}

/** The markdown a pasted file leaves in the text: a link to its place in the issue's attachments folder (forward slashes, which Windows reads too). */
export function attachLink(name: string, path: string): string {
  const dest = path.replace(/\\/g, '/')
  const label = name.replace(/[[\]]/g, '')
  return `[${label}](<${dest}>)`
}

/** What goes in at the cursor: the link on a line of its own when the cursor is not at the start of one. */
export function insertionOf(text: string, at: number, link: string): { at: number; insert: string } {
  const before = text.slice(0, at)
  const lead = before === '' || before.endsWith('\n') ? '' : '\n'
  const tail = text.slice(at).startsWith('\n') || at >= text.length ? '' : '\n'
  return { at, insert: `${lead}${link}${tail}` }
}

export interface PastedFile { name: string; type: string; size: number }
export interface PasteSplit<F extends PastedFile> { withPath: F[]; images: F[]; lost: F[] }

/** A pasted or dropped file goes by its path when it has one, by its content when it is an image with none, else it cannot go. */
export function splitFiles<F extends PastedFile>(files: readonly F[], pathOf: (f: F) => string): PasteSplit<F> {
  const out: PasteSplit<F> = { withPath: [], images: [], lost: [] }
  for (const f of files) {
    if (pathOf(f) !== '') out.withPath.push(f)
    else if (isImageType(f.type)) out.images.push(f)
    else out.lost.push(f)
  }
  return out
}

export { contentName }

/** The words under the attachments for a batch: how many went in and which did not, each with the daemon's own sentence. */
export function attachSummary(done: number, refused: readonly string[]): string | undefined {
  if (refused.length === 0) return undefined
  return `${done > 0 ? `${done} anexado${done > 1 ? 's' : ''}. ` : ''}${refused.join(' ')}`
}

export interface AttachLine { name: string; size: string; who: string; when: string; sig: string }

/** One attachment as its row reads: name, size, who put it (empty for a file put there by hand), and when. */
export function attachLine(a: IssueAttachment, now: number): AttachLine {
  const who = a.byName ?? ''
  const size = sizeLabel(a.size)
  const when = whenText(a.at, now)
  return { name: a.name, size, who, when, sig: `${a.name}|${a.size}|${a.at}|${who}` }
}

/** The head's count and words for the attachments section. */
export const attachHead = (count: number): string => (count === 1 ? '1 arquivo' : `${count} arquivos`)
