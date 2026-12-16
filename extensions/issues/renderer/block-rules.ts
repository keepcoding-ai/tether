// The pure rules of the markdown blocks and of the attachments on the issue's tab: what the sign says, who may hold the one live
// editor, where the cursor is in the text, what a pasted file becomes, how an attachment reads in its row, and the words of a text
// somebody else changed while it was being written. No DOM, no clock.
import { sizeLabel } from '../../channels/attachments.ts'
import { contentName, isImageType } from '../../efforts/paste-rules.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import { cut, USER } from '../rules.ts'
import type { IssueAttachment, IssueDocument } from '../schema.ts'
import { EXTERNAL_HINT, linkGesture, openHint, viewHint, type LinkGestureEvent, type LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import { hasBlock, whenText } from './view-rules.ts'

/** The sign on a row that has a block: its words say what the next press does. */
export function signTitle(open: boolean): string { return open ? 'Recolher o trecho' : 'Abrir o trecho' }

/** Whether what a key names carries a markdown block: an attachment (`file:<name>`) by its entry in the list, else an item by its own flag. */
export function carriesBlock(doc: IssueDocument, key: string): boolean {
  const file = attachmentName(key)
  return file === undefined ? hasBlock(doc, key) : doc.attachments?.find((a) => a.name === file)?.block === true
}

/**
 * The items an event gave their first block: the item was in the issue before without one and carries one now (an item new to the
 * issue, an attachment and a block that only changed are not among them). Undefined `before`: the first reading, nothing is new.
 */
export function bornBlocks(before: IssueDocument | undefined, ids: readonly string[], after: IssueDocument): string[] {
  if (!before) return []
  const known = (id: string): boolean => [before.questions, before.plan, before.yours, before.deliverables, before.workflow ?? [], before.dev ?? []].some((l) => (l as { id: string }[]).some((x) => x.id === id))
  return ids.filter((id) => attachmentName(id) === undefined && !hasBlock(before, id) && hasBlock(after, id) && known(id))
}

/**
 * A new block opens by itself only when it was asked for in the channel the person is in: the issue is tied to a channel and its tab
 * is turned to it, or that channel is in sight beside it.
 */
export function opensBorn(o: { tied: string | undefined; turned: boolean; beside: boolean }): boolean {
  return o.tied !== undefined && (o.turned || o.beside)
}

/** It comes into view (the least: `nearest`) only while the issue is in sight and the person is neither writing in it nor in another of its fields. */
export function scrollsBorn(o: { inSight: boolean; writing: boolean; inField: boolean }): boolean {
  return o.inSight && !o.writing && !o.inField
}

/** A field the keyboard writes in: an input, a text area, a list, an editable element or a frame (an editor). */
export function isField(el: { tagName?: string; isContentEditable?: boolean } | null | undefined): boolean {
  if (!el) return false
  return el.isContentEditable === true || ['INPUT', 'TEXTAREA', 'SELECT', 'IFRAME'].includes((el.tagName ?? '').toUpperCase())
}

/** Whether the attachment `key` names is no more the one that had `fileId`: gone, or another file under its name. With no id on either side the name is what there is (the time and the size change when the same file is edited in its folder). */
export function otherFile(doc: Pick<IssueDocument, 'attachments'>, key: string, fileId: string | undefined): boolean {
  const name = attachmentName(key)
  if (name === undefined) return false
  const now = doc.attachments?.find((a) => a.name === name)
  return now === undefined || now.id !== fileId
}

/** The daemon's refusals of a write that say the attachment is gone or is another file. */
export const isOtherFile = (e: unknown): boolean => ['other-file', 'no-attachment'].includes(String((e as { code?: unknown } | null)?.code))

/** The daemon's refusal of a write that says the item is not in the issue anymore. */
export const isItemGone = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'no-item'

/** The most letters of an item's words in the line over a text left behind. */
const WORDS_MAX = 80
/** An item as that line names it: its words in quotes, cut when long. */
export const itemName = (text: string): string => `“${cut(text, WORDS_MAX)}”`

/** What stands over a text whose attachment (its name) or item (`itemName`) was taken out while it was being written. */
export const orphanText = (name: string): string => `${name} foi tirado da issue. O que você escreveu continua aqui: copie antes de fechar.`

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

export interface AttachLine { name: string; /** The word or two beside the name; "" when it has none. */ mark: string; size: string; who: string; whoId: string; when: string; whenShort: string; sig: string }

/** The short time of a row: the hour for today, else the day ("ontem", "12 dez"). */
const shortWhen = (when: string): string => (/^hoje/.test(when) ? when.slice(6) : (when.split(',')[0] ?? when))

/** One attachment as its row reads: name, its short mark, size, who put it (empty for a file put there by hand), and when. */
export function attachLine(a: IssueAttachment, now: number): AttachLine {
  const who = a.byName ?? ''
  const whoId = a.by ?? ''
  const size = sizeLabel(a.size)
  const when = whenText(a.at, now)
  const mark = a.mark ?? ''
  return { name: a.name, mark, size, who, whoId, when, whenShort: shortWhen(when), sig: `${a.name}|${mark}|${a.size}|${a.at}|${whoId}|${who}|${when}` }
}

/** The head's count: the number alone ("Anexos" is the title). */
export const attachHead = (count: number): string => String(count)

/** The newest first (a file with no readable time goes last, the folder's order kept among equals). */
export function attachOrder(list: readonly IssueAttachment[]): IssueAttachment[] {
  const t = (a: IssueAttachment): number => { const n = Date.parse(a.at); return Number.isNaN(n) ? -Infinity : n }
  return list.map((a, i) => ({ a, i })).sort((x, y) => (t(y.a) === t(x.a) ? x.i - y.i : t(y.a) > t(x.a) ? 1 : -1)).map((x) => x.a)
}

/** Up to ATTACH_SHOWN + 1 attachments all show; one more and the list shows ATTACH_SHOWN and a "mais N" line. */
export const ATTACH_SHOWN = 5

/** How many rows are drawn and how many wait behind "mais N" (0 when all show: few, or the list was opened). */
export function attachSplit(count: number, all: boolean): { shown: number; hidden: number } {
  if (all || count <= ATTACH_SHOWN + 1) return { shown: count, hidden: 0 }
  return { shown: ATTACH_SHOWN, hidden: count - ATTACH_SHOWN }
}

/** The words of the "mais N" line. */
export const attachMoreText = (hidden: number, all: boolean): string => (all ? 'Só os mais recentes' : `mais ${hidden}`)

// ---- what a click on a name does --------------------------------------------------------------

/** Kinds the app opens only outside the tether (it shows text and images; the rest goes to the system's program, which refuses what would run). */
const NO_PREVIEW = new Set(['pdf', 'zip', '7z', 'gz', 'tgz', 'tar', 'rar', 'xlsx', 'xls', 'xlsm', 'docx', 'doc', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'exe', 'msi', 'dll', 'bin', 'iso', 'dmg', 'mp3', 'wav', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'ttf', 'otf', 'woff', 'woff2', 'sqlite', 'db'])

/** Whether the app shows this file in a quick view or a tab (text and images); false means it opens outside the tether. */
export function hasPreview(name: string): boolean {
  const i = name.lastIndexOf('.')
  return i < 0 || !NO_PREVIEW.has(name.slice(i + 1).toLowerCase())
}

/** The app's way of opening for a gesture on a file: with no preview there is one thing to ask, the app's `open` (it hands the file to the system's program and refuses what would run). */
export function howFor(how: LinkHow, preview: boolean): LinkHow { return preview ? how : 'open' }

/** What a mouse event on the name asks for: the app's table, plus the plain click that peeks. Undefined when the event is no gesture of ours. */
export function attachGesture(ev: LinkGestureEvent, mac: boolean): LinkHow | undefined {
  const act = linkGesture(ev, { mac })
  if (act === 'menu') return undefined
  if (act !== undefined) return act
  const plain = ev.button === 0 && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey
  return plain ? 'peek' : undefined
}

/** What opening an attachment asks of the app: where the file is, the app's one door for a file, and the line for a refusal. */
export interface AttachOpener {
  pathOf(issue: string, name: string): Promise<string>
  open(path: string, how: LinkHow): void
  say(text: string): void
}

/** Opens an attachment of `issue` the way `how` asks (a file with no preview goes out of the tether); a refusal is said, never thrown. */
export async function openAttachment(p: AttachOpener, issue: string, name: string, how: LinkHow = 'peek'): Promise<void> {
  try { p.open(await p.pathOf(issue, name), howFor(how, hasPreview(name))) } catch (e) { p.say(e instanceof Error ? e.message : String(e)) }
}

/** The tooltip of the name: the file and its size, then one line per gesture. */
export function attachTip(name: string, size: string, mac: boolean): string {
  const head = size ? `${name} · ${size}` : name
  return hasPreview(name)
    ? [head, 'Clique: espiar', `${openHint(mac)}: abrir em guia`, `${viewHint(mac)}: visualizar`, `${EXTERNAL_HINT}: abrir fora do tether`].join('\n')
    : [head, 'Sem prévia no tether', 'Clique: abrir fora do tether'].join('\n')
}

// ---- the text changed by somebody else while the person writes it -----------------------------------------

/** Who changed a text: an agent, or the person herself (`by` is USER) in another tab. */
export interface TextTaker { by: string; byName: string }
/** What is being written: the issue's description, or a block (an item's or an attachment's). */
export type Written = 'description' | 'block'

/**
 * The text the issue has now (`now`) differs from what the editor started from or last saved (`base`) and from what she has (`draft`):
 * somebody else changed it meanwhile, and the editor stops saving by itself until she chooses. A text that went back to her base, or says
 * what she wrote, tells nothing.
 */
export const textTaken = (base: string, draft: string, now: string): boolean => now !== base && now !== draft

const blankText = (t: string): boolean => t.trim() === ''

/** What somebody did to the text while the person wrote, as the vision and the rules say it. No `who`: not known yet. */
export function textTakenLine(what: Written, was: string, now: string, who: TextTaker | 'nobody' | undefined): string {
  const gone = blankText(now)
  const fresh = blankText(was)
  const did = gone ? 'tirou' : fresh ? 'escreveu' : 'mudou'
  const noun = what === 'description' ? 'a descrição' : 'o trecho'
  if (who === undefined) {
    const [subject, end] = what === 'description' ? ['A descrição', 'a'] : ['O trecho', 'o']
    return `${subject} foi ${gone ? 'tirad' : fresh ? 'escrit' : 'mudad'}${end} enquanto você escrevia.`
  }
  if (who !== 'nobody' && who.by === USER) return `Você ${did} ${noun} noutra guia.`
  return `${(who !== 'nobody' && who.byName) || 'Alguém'} ${did} ${noun} enquanto você escrevia.`
}

/** The words of the line's buttons and of its toggle. */
export const TAKEN_KEEP = 'Salvar a minha'
export const TAKEN_TAKE = 'Ficar com a nova'
export const takenSeeText = (seen: boolean): string => (seen ? 'Esconder o texto novo' : 'Ver o texto novo')

type ActLine = TextTaker & { act: string; text: string; item?: string | undefined }
const takerOfLine = (l: ActLine | undefined): TextTaker | undefined => (l === undefined ? undefined : { by: l.by, byName: l.byName })

/** The newest change of the description in the activity (newest first): who did it. A change of the vision alone is not one. */
export const descTakerOf = (lines: readonly ActLine[]): TextTaker | undefined => takerOfLine(lines.find((l) => l.act === 'describe' && /descri[çc][ãa]o/i.test(l.text)))

/** The newest write of the block `key` names in the activity (newest first): an item's by its id, an attachment's by its name in the words. */
export function blockTakerOf(lines: readonly ActLine[], key: string): TextTaker | undefined {
  const file = attachmentName(key)
  const ofFile = (t: string): boolean => t.endsWith(` anexo ${file}`) || t.includes(` anexo ${file} (`)
  return takerOfLine(lines.find((l) => l.act === 'block' && (file === undefined ? l.item === key : ofFile(l.text))))
}
