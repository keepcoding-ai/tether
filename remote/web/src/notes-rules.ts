// The rules of the pocket app's notes and previews (tether de bolso, M5 5b2), pure: what a body of the house must look like
// before a screen reads it (`notes.list`, `notes.read`, `notes.write`), the rows of "Notas" and of "Prévias" (one list of
// the house, split by the pane's type), what a save sends, what a change of the file does to a note being edited, what a
// preview shows, and a refusal turned into words. No DOM, no wire.
//
// A note is reached by the id of the pane that shows it, never by its path (the path stays at the machine). A write names the
// `base` it read (the SHA-256 of the file's bytes): when the file changed on the PC since, the house answers `conflict` and
// nothing is written. The screen never sends over a conflict by itself: the person reloads, and what she typed is not lost
// before she decides.

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const rec = (v: unknown): Record<string, unknown> => (isRec(v) ? v : {})
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)

/** A note's or a preview's pane (src/remote/items.ts NOTE_PANE_RE). */
const PANE_RE = /^(note|preview):[\w.#-]{1,190}$/
/** A read's `base` (src/remote/items.ts NOTE_BASE_RE). */
const BASE_RE = /^[0-9a-f]{64}$/
const DATA_RE = /^[A-Za-z0-9_-]*$/
/**
 * The most bytes of a note read or written from afar (src/remote/items.ts NOTE_FILE_MAX, one chunk of a file: 160 KiB),
 * repeated so the rules stay without imports; a unit test holds the two equal.
 */
export const NOTE_BYTES_MAX = 160 * 1024
/** The images a preview draws (src/remote/files.ts IMAGE_TYPES); anything else is not drawn. */
export const PREVIEW_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

export const NOTE_TYPES = ['note', 'md-preview', 'html-preview', 'image-preview'] as const
export type NoteType = (typeof NOTE_TYPES)[number]
const oneType = (v: unknown): NoteType | undefined => ((NOTE_TYPES as readonly unknown[]).includes(v) ? (v as NoteType) : undefined)
export const isPreviewType = (t: NoteType): boolean => t !== 'note'

// ---------------------------------------------------------------- the list

export interface NoteRow { id: string; type: NoteType; title: string; deskName?: string }

/** `notes.list`: the panes; undefined when the body is not a list. A row without its pane or its type is dropped. */
export function notesOf(body: Record<string, unknown>): { rows: NoteRow[]; total: number } | undefined {
  if (!Array.isArray(body.notes)) return undefined
  const rows = body.notes.slice(0, 400).map(rec).flatMap((n): NoteRow[] => {
    const id = typeof n.paneId === 'string' && PANE_RE.test(n.paneId) ? n.paneId : undefined
    const type = oneType(n.type)
    if (!id || !type) return []
    const row: NoteRow = { id, type, title: str(n.title, 200).trim() || (type === 'note' ? 'Nota sem nome' : 'Prévia sem nome') }
    const desk = str(rec(n.desk).name, 64).trim()
    if (desk) row.deskName = desk
    return [row]
  })
  return { rows, total: count(body.total) }
}

/** The rows of one of the two lists: "Notas" takes the notes, "Prévias" the previews. */
export function rowsOfList(rows: readonly NoteRow[], list: 'notes' | 'previews'): NoteRow[] {
  return rows.filter((r) => (list === 'notes') === (r.type === 'note'))
}

const KIND_WORDS: Readonly<Record<NoteType, string>> = { note: 'Nota', 'md-preview': 'Markdown', 'html-preview': 'HTML', 'image-preview': 'Imagem' }
/** The second line of a row: what it is and where it is open. */
export function noteSub(r: NoteRow): string {
  return [KIND_WORDS[r.type], r.deskName ? `mesa ${r.deskName}` : ''].filter(Boolean).join(' · ')
}

// ---------------------------------------------------------------- a read

export type NoteDoc =
  | { id: string; type: NoteType; title: string; base: string; size: number; kind: 'text'; text: string }
  | { id: string; type: NoteType; title: string; base: string; size: number; kind: 'image'; mime: string; data: string }

/** `notes.read`: the text (or an image's bytes in base64url) and its `base`; undefined when the body is not one. */
export function noteDocOf(body: Record<string, unknown>): NoteDoc | undefined {
  const id = typeof body.paneId === 'string' && PANE_RE.test(body.paneId) ? body.paneId : undefined
  const type = oneType(body.type)
  const base = typeof body.base === 'string' && BASE_RE.test(body.base) ? body.base : undefined
  if (!id || !type || !base) return undefined
  const head = { id, type, title: str(body.title, 200).trim(), base, size: count(body.size) }
  if (body.kind === 'image') {
    const data = typeof body.data === 'string' && DATA_RE.test(body.data) ? body.data : ''
    return { ...head, kind: 'image', mime: str(body.mime, 64), data }
  }
  if (body.kind !== 'text' || typeof body.text !== 'string') return undefined
  return { ...head, kind: 'text', text: body.text }
}

/** `notes.write`: the file's new `base` (the next save names it); undefined when the body carries none. */
export function writtenBaseOf(body: Record<string, unknown>): string | undefined {
  return typeof body.base === 'string' && BASE_RE.test(body.base) ? body.base : undefined
}

// ---------------------------------------------------------------- an edit

const utf8 = new TextEncoder()
/** The bytes a text takes in the file. */
export const bytesOf = (text: string): number => utf8.encode(text).length

/**
 * What a save sends, from the text as read and its base, and the text in the box: `nothing` when it is the same, `too-large`
 * when it passes what goes from afar, else the body of `notes.write`.
 */
export function noteSaveOf(id: string, held: { text: string; base: string }, typed: string): { paneId: string; text: string; base: string } | 'nothing' | 'too-large' {
  if (typed === held.text) return 'nothing'
  if (typed.length > NOTE_BYTES_MAX || bytesOf(typed) > NOTE_BYTES_MAX) return 'too-large'
  return { paneId: id, text: typed, base: held.base }
}

/**
 * What a change of the file at the PC does to an open note: without unsaved edits it is read again (the box shows the new
 * text); with them the box is kept as typed, the screen says the file changed, and the save will meet the conflict.
 */
export function onNoteChanged(dirty: boolean): 'reload' | 'keep' {
  return dirty ? 'keep' : 'reload'
}

// ---------------------------------------------------------------- a preview

export type PreviewShow =
  | { show: 'markdown'; text: string }
  | { show: 'html'; html: string }
  | { show: 'image'; mime: string; data: string }
  | { show: 'none'; why: string }

/** What a preview draws: the markdown rendered, the HTML in a sandbox without scripts, an image from its bytes. */
export function previewOf(doc: NoteDoc): PreviewShow {
  if (doc.type === 'image-preview' || doc.kind === 'image') {
    if (doc.kind !== 'image' || !(PREVIEW_IMAGE_TYPES as readonly string[]).includes(doc.mime) || doc.data === '') return { show: 'none', why: NOTES_TEXT.notImage }
    return { show: 'image', mime: doc.mime, data: doc.data }
  }
  if (doc.type === 'html-preview') return { show: 'html', html: doc.text }
  return { show: 'markdown', text: doc.text }
}

// ---------------------------------------------------------------- the words

export const NOTES_TEXT = {
  noNotes: 'Nenhuma nota aberta no tether do computador.',
  noPreviews: 'Nenhuma prévia aberta no tether do computador.',
  save: 'Salvar',
  saved: 'Salvo.',
  nothingChanged: 'Nada mudou.',
  unsaved: 'Alterações não salvas',
  readOnly: 'Só leitura: este aparelho não tem permissão para mudar itens. Libere em Aparelhos, no tether do computador.',
  previewOnly: 'Prévia: só se lê daqui. O arquivo se edita no computador.',
  changedAway: 'A nota mudou no computador enquanto você escrevia. O que você escreveu continua aqui; ao salvar, o tether vai mostrar o conflito.',
  conflictTitle: 'A nota mudou no computador',
  conflict: 'O arquivo foi alterado no computador depois que você abriu esta nota. Nada foi gravado: o que você escreveu continua na caixa. Para salvar, recarregue a versão do computador e refaça a sua mudança.',
  reload: 'Recarregar do computador',
  tooLarge: 'O texto passa do tamanho que vai de longe (160 KB). Encurte ou edite no computador.',
  notImage: 'Esta prévia não é uma imagem que dê para mostrar aqui.',
  htmlNote: 'HTML mostrado sem scripts e sem nada de fora da página.',
  editor: 'Texto da nota',
} as const

/** Statuses of the wire (src/remote/content.ts RES_STATUS), repeated so the rules stay without imports. */
const S = { noScope: 3, locked: 4, presenceRequired: 5, notFound: 6, limit: 7 } as const

const NOTE_CODES: Readonly<Record<string, string>> = {
  'no-pane': 'esta nota não está mais aberta no tether do computador',
  'no-file': 'o arquivo desta nota não existe mais no computador',
  'too-large': 'o arquivo é grande demais para abrir de longe (mais de 160 KB); abra no computador',
  'read-only': 'uma prévia só se lê; o arquivo se edita no computador',
  'wrong-type': 'este painel não é uma nota nem uma prévia',
  conflict: 'a nota mudou no computador depois que você abriu',
  'extension-off': 'a extensão de notas está desligada no tether do computador',
  timeout: 'o tether demorou demais para responder',
  busy: 'o tether está ocupado; tente de novo em instantes',
}

/** A refusal of a note's read or write, in words; `-1` is the session gone. */
export function noteRefusal(status: number, body: Record<string, unknown>): string {
  const code = typeof body.error === 'string' ? body.error : ''
  if (NOTE_CODES[code]) return NOTE_CODES[code]!
  switch (status) {
    case -1: return 'sem conexão com a máquina agora'
    case S.noScope: return 'este aparelho não tem permissão para isso'
    case S.locked: return 'o aparelho está trancado'
    case S.presenceRequired: return 'para mudar itens, escolha no computador, em Aparelhos, como este aparelho libera a edição'
    case S.notFound: return 'esta nota não está mais aberta no tether do computador'
    case S.limit: return 'muitos pedidos seguidos; espere um instante'
    default: return 'o tether não respondeu'
  }
}
/** Whether a refusal is the conflict of a stale base. */
export const isConflict = (body: Record<string, unknown>): boolean => body.error === 'conflict'
