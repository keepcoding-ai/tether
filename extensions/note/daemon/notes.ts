// The note extension's daemon half (tether de bolso, item 6): the notes and previews open in the app's panes, reached by the
// pane's id. The app tells tetherd, in its desk map, each pane's title and, for a note's or a preview's pane, the file it shows
// (DeskMapPane `file`, read off the pane's params by extensions/note/layouts.ts). That path stays here: no answer carries it,
// so a device from afar names a note only by its pane, and reaches only the files of open panes.
//
// Requests, the person's only (`app`, or `remote` from afar; any other client gets `not-moderator`):
//   list                       the note and preview panes: paneId, type, title, desk (id and name). No path.
//   read  { paneId }           the text (note, md-preview, html-preview) or an image's bytes (image-preview, base64url), with
//                              `base`, the SHA-256 of the file's bytes. A file over NOTE_FILE_MAX is `too-large`, unread.
//   write { paneId, text, base }  a note's text, only while the file is still the one of `base` (`conflict` otherwise, nothing
//                              written); temp file in the same folder + rename. A preview is `read-only`.
//   saved { path }             the app wrote a note (its editor's save): only `app`; it tells the panes of that file.
// Event `note` { id: paneId } (to the person) for each pane of a file written here or saved by the app: the remote portal makes
// it the thin notice `items.changed` { kind: 'note', id }.
//
// Cost: nothing at rest. The index from pane and file to pane is rebuilt only when a request finds the desk map changed (one
// pass over the map's panes); each request then looks up by key. The disk is read only for the asked pane's file.
import { createHash } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { isPdfPath } from '../../../app/shared/preview.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { DeskMap, DeskMapPane, ErrorCode } from '../../../src/daemon/protocol.ts'
import { sniffType, SNIFF_BYTES } from '../../../src/remote/files.ts'
import { NOTE_BASE_RE, NOTE_FILE_MAX, NOTE_PANE_TYPES } from '../../../src/remote/items.ts'

export type NotePaneType = (typeof NOTE_PANE_TYPES)[number]
const isNoteType = (t: string): t is NotePaneType => (NOTE_PANE_TYPES as readonly string[]).includes(t)
/** The types whose file is read as text; `image-preview` is read as bytes. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['note', 'md-preview', 'html-preview'])

/** The drawer, as a desk of the list (the Regency's remote tree names it the same way). */
export const DRAWER_DESK = { id: 'drawer', name: 'Gaveta' } as const

/** The disk the notes use; the tests may give another. */
export interface NoteDisk {
  /** The file's size, or undefined when there is no file there. */
  size(path: string): Promise<number | undefined>
  /** The whole file; rejects with `code: 'ENOENT'` when there is none. */
  read(path: string): Promise<Uint8Array>
  /** Temp file in the same folder + rename: the file on disk is always a whole note. */
  writeAtomic(path: string, bytes: Uint8Array): Promise<void>
}

const code = (e: unknown): string | undefined => (e as { code?: string } | undefined)?.code
const isMissing = (e: unknown): boolean => code(e) === 'ENOENT' || code(e) === 'ENOTDIR'

const BUSY: readonly string[] = ['EPERM', 'EBUSY', 'EACCES']
let tmpSeq = 0
/** The real disk, through node's asynchronous file API (the loop never waits on it). */
export const nodeNoteDisk: NoteDisk = {
  size: async (p) => {
    try { const s = await stat(p); return s.isFile() ? s.size : undefined } catch (e) { if (isMissing(e)) return undefined; throw e }
  },
  read: async (p) => new Uint8Array(await readFile(p)),
  writeAtomic: async (p, bytes) => {
    const tmp = `${p}.${process.pid}.${tmpSeq++}.tmp`
    try {
      await writeFile(tmp, bytes)
      // Windows refuses the rename while somebody reads the file (the app, an antivirus): that lasts an instant.
      for (let attempt = 1; ; attempt++) {
        try { await rename(tmp, p); return } catch (e) { if (attempt === 5 || !BUSY.includes(code(e) ?? '')) throw e }
        await new Promise(r => setTimeout(r, 40))
      }
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  },
}

/** The SHA-256 of the file's bytes, in hex: the `base` a write names. */
export const baseOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** One pane of the index: the pane as the map says it, and where it sits. */
interface Placed { pane: DeskMapPane & { type: NotePaneType }; desk: { id: string; name: string } }

/** The key two paths of the same file share (Windows ignores case and takes either slash). */
export const fileKey = (path: string, platform: NodeJS.Platform = process.platform): string => {
  const abs = resolve(path)
  return platform === 'win32' ? abs.toLowerCase() : abs
}

/**
 * The note and preview panes of a desk map, by pane and by file. Built once per map: `of(map)` gives the same index while the
 * map is the same object (the desk service hands a new one at each change), so a request costs a lookup.
 */
export class NoteIndex {
  #map: DeskMap | undefined
  #built = false
  #byPane = new Map<string, Placed>()
  #byFile = new Map<string, string[]>()
  /** Every pane of the map that is no note nor preview (for a clear `wrong-type`). */
  #others = new Set<string>()
  /** How many times the index was built (a test reads it). */
  builds = 0

  of(map: DeskMap | undefined): this {
    if (this.#built && map === this.#map) return this
    this.#map = map
    this.#built = true
    this.builds++
    this.#byPane = new Map()
    this.#byFile = new Map()
    this.#others = new Set()
    const add = (p: DeskMapPane, desk: { id: string; name: string }): void => {
      if (!isNoteType(p.type)) { this.#others.add(p.id); return }
      this.#byPane.set(p.id, { pane: p as Placed['pane'], desk })
      if (p.file && isAbsolute(p.file)) {
        const k = fileKey(p.file)
        const list = this.#byFile.get(k)
        if (list) list.push(p.id); else this.#byFile.set(k, [p.id])
      }
    }
    for (const d of map?.desks ?? []) for (const p of d.panes) add(p, { id: d.id, name: d.name })
    for (const p of map?.drawer ?? []) add(p, DRAWER_DESK)
    return this
  }

  get(paneId: string): Placed | undefined { return this.#byPane.get(paneId) }
  isOther(paneId: string): boolean { return this.#others.has(paneId) }
  panesOf(file: string): readonly string[] { return this.#byFile.get(fileKey(file)) ?? [] }
  /** The panes with a file, in the map's order. */
  all(): Placed[] { return [...this.#byPane.values()].filter((p) => p.pane.file !== undefined && isAbsolute(p.pane.file)) }
}

export interface NoteListRow { paneId: string; type: NotePaneType; title: string; desk: { id: string; name: string } }
export type NoteReadAnswer =
  | { paneId: string; type: NotePaneType; title: string; kind: 'text'; text: string; base: string; size: number }
  | { paneId: string; type: NotePaneType; title: string; kind: 'image'; mime: string; data: string; base: string; size: number }

export interface NotesDeps {
  map(): DeskMap | undefined
  disk: NoteDisk
  /** Tells the person's clients that the file of this pane changed. */
  changed(paneId: string): void
}

const fail = (c: string, message: string): never => { throw new DoorError(c as ErrorCode, message) }
const utf8 = new TextEncoder()
/** A byte-order mark stays in the text, so writing it back keeps the file's. */
const fromUtf8 = new TextDecoder('utf-8', { ignoreBOM: true })
/** The disk refused: its own message names the path, which never leaves. */
const diskFailed = (paneId: string, act: 'ler' | 'gravar', e: unknown): never => fail('bad-request', `não foi possível ${act} o arquivo do painel ${paneId} (${code(e) ?? 'erro'})`)

/** The operations over the index and the disk; the requests (below) only check who asks. */
export class Notes {
  readonly #d: NotesDeps
  readonly index = new NoteIndex()

  constructor(deps: NotesDeps) { this.#d = deps }

  list(): { notes: NoteListRow[]; total: number } {
    const notes = this.index.of(this.#d.map()).all().map(({ pane, desk }) => ({ paneId: pane.id, type: pane.type, title: pane.title ?? '', desk }))
    return { notes, total: notes.length }
  }

  /** The pane by its id, with a file to reach; a clear refusal otherwise. */
  #placed(paneId: unknown): Placed & { file: string } {
    if (typeof paneId !== 'string' || paneId === '') return fail('bad-arg', 'paneId é obrigatório')
    const index = this.index.of(this.#d.map())
    const hit = index.get(paneId)
    if (!hit) return index.isOther(paneId) ? fail('wrong-type', `o painel ${paneId} não é uma nota nem uma prévia`) : fail('no-pane', `nenhuma nota nem prévia aberta no painel ${paneId}`)
    const file = hit.pane.file
    if (!file || !isAbsolute(file)) return fail('no-file', `o painel ${paneId} não diz o arquivo que mostra`)
    return { ...hit, file }
  }

  /** The file's bytes, or why not: gone (`no-file`) or over the ceiling (`too-large`, unread). */
  async #bytes(paneId: string, file: string): Promise<Uint8Array> {
    const size = await this.#d.disk.size(file).catch((e: unknown) => diskFailed(paneId, 'ler', e))
    if (size === undefined) return fail('no-file', `o arquivo do painel ${paneId} não existe mais`)
    if (size > NOTE_FILE_MAX) return fail('too-large', `o arquivo do painel ${paneId} passa de ${NOTE_FILE_MAX} bytes`)
    try { return await this.#d.disk.read(file) } catch (e) {
      if (isMissing(e)) return fail('no-file', `o arquivo do painel ${paneId} não existe mais`)
      return diskFailed(paneId, 'ler', e)
    }
  }

  async read(args: unknown): Promise<NoteReadAnswer> {
    const { pane, file } = this.#placed((args as { paneId?: unknown } | null | undefined)?.paneId)
    // A PDF shares the HTML preview's pane, but its bytes are no text.
    if (isPdfPath(file)) return fail('wrong-type', `o painel ${pane.id} mostra um PDF: não se lê como texto`)
    const bytes = await this.#bytes(pane.id, file)
    // The file may have grown between the size and the read.
    if (bytes.length > NOTE_FILE_MAX) return fail('too-large', `o arquivo do painel ${pane.id} passa de ${NOTE_FILE_MAX} bytes`)
    const head = { paneId: pane.id, type: pane.type, title: pane.title ?? '', base: baseOf(bytes), size: bytes.length }
    if (TEXT_TYPES.has(pane.type)) return { ...head, kind: 'text', text: fromUtf8.decode(bytes) }
    return { ...head, kind: 'image', mime: sniffType(bytes.subarray(0, SNIFF_BYTES)), data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url') }
  }

  async write(args: unknown): Promise<{ paneId: string; base: string; size: number }> {
    const a = (args ?? {}) as { paneId?: unknown; text?: unknown; base?: unknown }
    const { pane, file } = this.#placed(a.paneId)
    if (pane.type !== 'note') return fail('read-only', `o painel ${pane.id} é uma prévia: só se lê`)
    if (typeof a.text !== 'string') return fail('bad-arg', 'text é obrigatório')
    if (typeof a.base !== 'string' || !NOTE_BASE_RE.test(a.base)) return fail('bad-arg', 'base é obrigatório (o da leitura)')
    const bytes = utf8.encode(a.text)
    if (bytes.length > NOTE_FILE_MAX) return fail('too-large', `o texto passa de ${NOTE_FILE_MAX} bytes`)
    const now = await this.#bytes(pane.id, file)
    if (baseOf(now) !== a.base) return fail('conflict', `a nota do painel ${pane.id} mudou desde a leitura: leia de novo`)
    await this.#d.disk.writeAtomic(file, bytes).catch((e: unknown) => diskFailed(pane.id, 'gravar', e))
    this.#tell(file)
    return { paneId: pane.id, base: baseOf(bytes), size: bytes.length }
  }

  /** The app saved a file: the panes that show it hear of it. */
  saved(args: unknown): Record<string, never> {
    const path = (args as { path?: unknown } | null | undefined)?.path
    if (typeof path !== 'string' || !isAbsolute(path)) return fail('bad-arg', 'saved precisa de um caminho absoluto')
    this.#tell(path)
    return {}
  }

  #tell(file: string): void {
    for (const id of this.index.of(this.#d.map()).panesOf(file)) this.#d.changed(id)
  }
}

const person = (ctx: ExtRequestContext): void => {
  if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) pede as notas abertas')
}

/** Registers the requests over `notes`. */
export function registerNoteRequests(api: Pick<TetherDaemon, 'requests'>, notes: Promise<Notes>): IDisposable[] {
  return [
    api.requests.handle('list', async (_a, ctx) => { person(ctx); return (await notes).list() }),
    api.requests.handle('read', async (a, ctx) => { person(ctx); return (await notes).read(a) }),
    api.requests.handle('write', async (a, ctx) => { person(ctx); return (await notes).write(a) }),
    api.requests.handle('saved', async (a, ctx) => {
      if (ctx.client !== 'app') throw new DoorError('not-moderator' as ErrorCode, 'só o app diz que gravou uma nota')
      return (await notes).saved(a)
    }),
  ]
}
