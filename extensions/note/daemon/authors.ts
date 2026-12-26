// Which being (an agent living outside the tether) made each note, and what a being does with that: it finds, reads and opens
// again the notes it made, by an id, with their tabs open or closed. A note nobody recorded has no author and is no being's.
//
//   <home>/note-authors.jsonl   one line per event, only ever added to: `made`, `moved`, `gone`
//
// The file is read once, when tetherd starts; every question after that is memory, and the disk is asked only about the notes
// of the answer (a page of the list, the one that is read). The folder of the notes is never listed.
//
// A record is a path, the one the app gave the note. What is there is the note only while, with every link resolved, it is that
// same file inside the folder it was made in, with no second name. What the tether renames is followed (`moved`). A file found
// missing, or a link in its place, ends the record for good, and so does a file the tether makes at that path (`born`): what
// comes to be there later is another note, maybe the person's.
//
// A being's id comes back when one is removed and another registered with the same name. So a record also carries `life`, a mark
// kept on the object of the being's id, which the tether drops with the being: the next one has another mark, and inherits nothing.
//
// Requests, the app's only:
//   born   { path }        a file was made at `path`; in a being's call it is recorded as its, and the answer is { note }
//   moved  { from, to }    the tether renamed a file or a folder
//   locate { note }        in a being's call: the file of a note it reaches, for the window to open
import { randomBytes } from 'node:crypto'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { base36, defaultRandom } from '../../../app/shared/records/ids.ts'
import { noteDirOf, NOTE_EXTENSION, noteTitle, rebasePath } from '../../../app/shared/notes.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { DaemonIo, TetherDaemon, VerbCaller, VerbResult } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { READ_MAX } from '../agent-acts.ts'
import { fileKey, NoteIndex } from './notes.ts'

/** How many notes a page of the list has: each one asks the disk about its file. */
export const LIST_PAGE = 50
/** The largest file read here, whole for each page of it. */
export const AUTHORED_MAX = 4 * 1024 * 1024
/** A file missing is looked for again after this, for an editor may put a new version in its place in two steps. */
const MISSING_RETRY_MS = 200
/** A rename the tether tells of this soon after the file was missed is why it was missed. */
const MOVE_GRACE_MS = 10_000
const LIFE_KEY = 'notes'

export const authorsPath = (home: string): string => join(home, 'note-authors.jsonl')

export interface NoteRecord {
  id: string
  by: string
  life: string
  path: string
  /** The folder it was made in, as the app names it, and with its links resolved. */
  root: string
  real: string
  /** Its last name inside that folder. */
  title: string
  at: string
  /** Since when its file is not there (ms). */
  gone?: number
}

type Line =
  | ({ t: 'made' } & Pick<NoteRecord, 'id' | 'by' | 'life' | 'path' | 'root' | 'real' | 'at'>)
  | { t: 'moved'; id: string; path: string }
  | { t: 'gone'; id: string; at: number }

const samePath = (a: string, b: string): boolean => fileKey(a) === fileKey(b)
const titleOf = (path: string): string => {
  const name = noteTitle(path)
  return name.toLowerCase().endsWith(NOTE_EXTENSION) ? name.slice(0, -NOTE_EXTENSION.length) : name
}
/** The path from `root` to `path`; undefined when it is not inside. */
function inside(root: string, path: string): string | undefined {
  const rel = relative(root, path)
  return rel === '' || isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel) ? undefined : rel
}

const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as { code?: string } | null)?.code ?? '')

function readLine(text: string): Line | undefined {
  let l: Record<string, unknown>
  try { l = JSON.parse(text) as Record<string, unknown> } catch { return undefined }
  const texts = (...keys: string[]): boolean => keys.every((k) => typeof l[k] === 'string' && l[k] !== '')
  if (l === null || typeof l !== 'object') return undefined
  const ok = l.t === 'made' ? texts('id', 'by', 'life', 'path', 'root', 'real', 'at') : l.t === 'moved' ? texts('id', 'path') : l.t === 'gone' && texts('id') && typeof l.at === 'number'
  return ok ? l as unknown as Line : undefined
}

/** `here`: the recorded file, and its number on the disk; `away`: the disk did not say. */
export type FileState = { is: 'here'; real: string; ino: bigint } | { is: 'gone' } | { is: 'away' }

/** The record, in memory and on the disk. Changes run one after another. */
export class NoteAuthors {
  readonly ready: Promise<void>
  readonly #io: Pick<DaemonIo, 'tryReadText' | 'appendText'>
  readonly #file: string
  readonly #log: (msg: string) => void
  readonly #now: () => number
  readonly #records = new Map<string, NoteRecord>()
  /** Of each being's id, in the order they were made. */
  readonly #byBeing = new Map<string, NoteRecord[]>()
  /** The records whose file is not gone, by it. */
  readonly #byFile = new Map<string, NoteRecord>()
  #queue: Promise<unknown>
  /** Goes before the next line: ends one a crash left in the middle. */
  #lead = ''

  constructor(opts: { io: Pick<DaemonIo, 'tryReadText' | 'appendText'>; home: string; log(msg: string): void; now?: () => number }) {
    this.#io = opts.io
    this.#file = authorsPath(opts.home)
    this.#log = opts.log
    this.#now = opts.now ?? Date.now
    this.ready = this.#load()
    this.#queue = this.ready.catch(() => {})
  }

  async #load(): Promise<void> {
    const text = await this.#io.tryReadText(this.#file) ?? ''
    let bad = 0
    for (const l of text.split('\n')) {
      if (l.trim() === '') continue
      const line = readLine(l)
      if (line) this.#apply(line)
      else bad++
    }
    if (text !== '' && !text.endsWith('\n')) this.#lead = '\n'
    if (bad > 0) this.#log(`autoria das notas: ${bad} linha(s) ilegíveis em ${this.#file}, ignoradas`)
  }

  #apply(line: Line): void {
    if (line.t === 'made') {
      const { t: _t, ...made } = line
      const r: NoteRecord = { ...made, title: titleOf(made.path) }
      this.#records.set(r.id, r)
      const of = this.#byBeing.get(r.by)
      if (of) of.push(r); else this.#byBeing.set(r.by, [r])
      this.#byFile.set(fileKey(r.path), r)
      return
    }
    const r = this.#records.get(line.id)
    if (!r) return
    if (this.#byFile.get(fileKey(r.path)) === r) this.#byFile.delete(fileKey(r.path))
    if (line.t === 'gone') { r.gone = line.at; return }
    delete r.gone
    r.path = line.path
    if (inside(r.root, r.path) !== undefined) r.title = titleOf(r.path)
    this.#byFile.set(fileKey(r.path), r)
  }

  async #write(lines: readonly Line[]): Promise<void> {
    if (lines.length === 0) return
    await this.#io.appendText(this.#file, this.#lead + lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    this.#lead = ''
  }

  /** What already happened to the files holds in memory even when the disk refuses the line. */
  async #happened(lines: readonly Line[]): Promise<void> {
    for (const l of lines) this.#apply(l)
    try { await this.#write(lines) } catch (e) { this.#log(`autoria das notas: não gravei ${this.#file}: ${(e as Error).message}`) }
  }

  #inTurn<T>(act: () => Promise<T>): Promise<T> {
    const mine = this.#queue.then(async () => { await this.ready; return act() })
    this.#queue = mine.catch(() => {})
    return mine
  }

  get(id: string): NoteRecord | undefined { return this.#records.get(id) }
  /** Every note of the being's id, whichever being had it, or of all beings, the oldest first. */
  list(by?: string): readonly NoteRecord[] { return by === undefined ? [...this.#records.values()] : this.#byBeing.get(by) ?? [] }

  /** A file was made at `path`: a note recorded there before is no more. With `by`, the new one is recorded as that being's. */
  born(path: string, by?: { id: string; life(): Promise<string> }): Promise<NoteRecord | undefined> {
    return this.#inTurn(async () => {
      const was = this.#byFile.get(fileKey(path))
      if (was) await this.#happened([{ t: 'gone', id: was.id, at: 0 }])
      if (!by) return undefined
      const root = noteDirOf(path)
      const real = await realpath(root)
      const life = await by.life()
      let id: string
      do id = `n_${base36(defaultRandom, 10)}`; while (this.#records.has(id))
      const line: Line = { t: 'made', id, by: by.id, life, path, root, real, at: new Date(this.#now()).toISOString() }
      await this.#write([line])
      this.#apply(line)
      return this.#records.get(id)
    })
  }

  /** The tether renamed `from`, a file or a folder, to `to`, where nothing was. */
  moved(from: string, to: string): Promise<void> {
    return this.#inTurn(async () => {
      const over: Line[] = []
      const follow: Line[] = []
      for (const r of this.#records.values()) {
        const next = rebasePath(r.path, from, to)
        if (next !== undefined) {
          if (r.gone === undefined || this.#now() - r.gone < MOVE_GRACE_MS) follow.push({ t: 'moved', id: r.id, path: next })
        } else if (r.gone === undefined && rebasePath(r.path, to, to) !== undefined) over.push({ t: 'gone', id: r.id, at: 0 })
      }
      await this.#happened([...over, ...follow])
    })
  }

  /** What there is now in the place of the note. */
  async look(r: NoteRecord): Promise<FileState> {
    const { path } = r
    const rel = inside(r.root, path)
    if (r.gone !== undefined || rel === undefined) return { is: 'gone' }
    for (let last = false; ; last = true) {
      try {
        const st = await lstat(path, { bigint: true })
        if (st.isSymbolicLink()) break
        const real = await realpath(path)
        return samePath(real, join(r.real, rel)) && st.isFile() && st.nlink === 1n ? { is: 'here', real, ino: st.ino } : { is: 'gone' }
      } catch (e) {
        if (!isMissing(e)) return { is: 'away' }
        // A folder that is not there at all is a disk that is off, not a note deleted.
        if (!await stat(r.root).then(() => true, () => false)) return { is: 'away' }
        if (last) break
        await new Promise((resolve) => setTimeout(resolve, MISSING_RETRY_MS))
      }
    }
    // Meanwhile the tether may have told where it went: then this look says nothing of the new place.
    await this.#inTurn(async () => { if (r.path === path && r.gone === undefined) await this.#happened([{ t: 'gone', id: r.id, at: this.#now() }]) })
    return r.gone === undefined ? this.look(r) : { is: 'gone' }
  }

  /** The text of the note as it is in its file: what was looked at is what is read. */
  async text(r: NoteRecord): Promise<{ is: 'text'; text: string } | { is: 'gone' | 'away' | 'too-large' }> {
    const at = await this.look(r)
    if (at.is !== 'here') return at
    try {
      const file = await open(at.real, 'r')
      try {
        const st = await file.stat({ bigint: true })
        if (!st.isFile() || st.ino !== at.ino) return { is: 'away' }
        if (st.size > AUTHORED_MAX) return { is: 'too-large' }
        return { is: 'text', text: new TextDecoder('utf-8').decode(await file.readFile()) }
      } finally { await file.close() }
    } catch { return { is: 'away' } }
  }
}

type AuthorsApi = Pick<TetherDaemon, 'reach' | 'objects' | 'desks' | 'requests' | 'verbs'>

/** The mark of the being that has this id now; undefined before its first note. */
const lifeNow = (api: Pick<AuthorsApi, 'reach' | 'objects'>, being: string): string | undefined =>
  api.reach.outside(() => api.objects.get<string>('pane', being, LIFE_KEY))

async function lifeOf(api: Pick<AuthorsApi, 'reach' | 'objects'>, being: string): Promise<string> {
  await api.objects.ready
  const had = lifeNow(api, being)
  if (had !== undefined) return had
  const life = randomBytes(9).toString('base64url')
  if (api.reach.nameOf?.(being) !== undefined) await api.reach.outside(() => api.objects.set('pane', being, LIFE_KEY, life))
  // Removed meanwhile: whoever has the id next must not find the mark.
  if (api.reach.nameOf?.(being) === undefined) await api.reach.outside(() => api.objects.set('pane', being, LIFE_KEY, undefined))
  return life
}

const hasAll = (api: Pick<AuthorsApi, 'reach'>, being: string): boolean => api.reach.sees(being, { kind: 'person', id: 'person' })
const isOwn = (api: Pick<AuthorsApi, 'reach' | 'objects'>, being: string, r: NoteRecord): boolean => r.by === being && r.life === lifeNow(api, being)

/** Teaches the kind `note`: with total reach, the note of any being; without, the ones the being made. */
export const teachNotes = (api: Pick<AuthorsApi, 'reach' | 'objects'>, authors: () => NoteAuthors | undefined): IDisposable =>
  api.reach.teach('note', (being, id) => {
    const r = authors()?.get(id)
    return r !== undefined && (hasAll(api, being) || isOwn(api, being, r))
  })

// ---- the app's requests ----------------------------------------------------------------------

const refuse = (code: string, message: string): never => { throw new DoorError(code as ErrorCode, message) }
const noNote = (id: string): string => `não há nota ${JSON.stringify(id.slice(0, 100))}`
const GONE = 'essa nota não existe mais: foi apagada, saiu da pasta das notas ou mudou de nome fora do tether'
const AWAY = 'não consegui ler o arquivo dessa nota agora: tente de novo daqui a pouco'

function pathIn(args: unknown, field: string): string {
  const v = (args as Record<string, unknown> | null | undefined)?.[field]
  return typeof v === 'string' && isAbsolute(v) ? v : refuse('bad-arg', `${field} precisa ser um caminho absoluto`)
}

export function registerAuthorRequests(api: AuthorsApi, ready: Promise<NoteAuthors>): IDisposable[] {
  const app = (ctx: ExtRequestContext): void => { if (ctx.client !== 'app') refuse('not-moderator', 'só o app diz o que fez com o arquivo de uma nota') }
  return [
    api.requests.handle('born', async (args, ctx) => {
      app(ctx)
      const { by } = ctx
      const r = await (await ready).born(pathIn(args, 'path'), by?.being ? { id: by.id, life: () => lifeOf(api, by.id) } : undefined)
      return r ? { note: r.id } : {}
    }),
    api.requests.handle('moved', async (args, ctx) => {
      app(ctx)
      await (await ready).moved(pathIn(args, 'from'), pathIn(args, 'to'))
      return {}
    }),
    api.requests.handle('locate', async (args, ctx) => {
      app(ctx)
      const { by } = ctx
      if (!by?.being) return refuse('beings-only', 'isto é para um agente que vive fora do tether: num painel, abra a nota pelo caminho dela')
      const authors = await ready
      const id = String((args as { note?: unknown } | null | undefined)?.note ?? '')
      const r = api.reach.sees(by.id, { kind: 'note', id }) ? authors.get(id) : undefined
      if (!r) return refuse('unknown-note', noNote(id))
      const at = await authors.look(r)
      return at.is === 'here' ? { path: r.path } : refuse(at.is, at.is === 'gone' ? GONE : AWAY)
    }),
  ]
}

// ---- the beings' functions -------------------------------------------------------------------

const failed = (error: string, text: string): VerbResult => ({ text, data: { error }, isError: true })
const NOTE = { type: 'string', minLength: 1, description: 'The id of the note (`n_…`), as `command.note.new` or `note.list` gave it.' }
const ROW = {
  note: { type: 'string', description: 'The id of the note.' },
  title: { type: 'string' },
  at: { type: 'string', description: 'When it was made.' },
  open: { type: 'boolean', description: 'A tab shows it.' },
  pane: { type: 'string', description: 'The pane of that tab, when it is one you reach.' },
  by: { type: 'string', description: 'The being that made it, told only to a being of total reach.' },
}

/** Functions only (`exits: []`): a pane reads the notes on the disk. */
export function registerAuthorVerbs(api: AuthorsApi, ready: Promise<NoteAuthors>): IDisposable[] {
  const index = new NoteIndex()
  const beingOf = (caller: VerbCaller): string | undefined => caller.being?.id ?? api.reach.current()
  const rowOf = (r: NoteRecord, being: string): Record<string, unknown> => {
    const placed = index.of(api.reach.outside(() => api.desks.map()))
    const panes = r.gone === undefined && inside(r.root, r.path) !== undefined ? placed.panesOf(r.path).filter((id) => placed.get(id)?.pane.type === 'note') : []
    const pane = panes.find((id) => api.reach.sees(being, { kind: 'pane', id }))
    return { note: r.id, title: r.title, at: r.at, open: panes.length > 0, ...(pane !== undefined ? { pane } : {}), ...(hasAll(api, being) ? { by: r.by } : {}) }
  }
  const outsider = failed('beings-only', 'isto é para um agente que vive fora do tether: num painel, leia a nota pelo caminho dela')
  return [
    api.verbs.register({
      ns: 'note', name: 'list', beings: true, exits: [],
      description: `Use it to find again the notes you made with \`command.note.new\`, the newest first, with their tabs open or closed: the id, the title, when, and the pane when one is open. ${LIST_PAGE} at a time: \`next\` goes in \`after\` for the following ones. \`gone\` marks one that was deleted, or renamed outside the tether. The notes of the person are not here.`,
      help: 'Lista as notas que este ser criou.',
      input: { type: 'object', additionalProperties: false, properties: { after: { type: 'string', minLength: 1, description: 'The `next` of the page before.' } } },
      outputSchema: {
        type: 'object', required: ['notes', 'total'],
        properties: {
          notes: { type: 'array', items: { type: 'object', required: ['note', 'title', 'at', 'open'], properties: { ...ROW, gone: { type: 'boolean', description: 'Its file is not there any more.' } } } },
          total: { type: 'integer' }, next: { type: 'string', description: 'There are more: give it in `after`.' },
        },
      },
      async run(caller, args) {
        const being = beingOf(caller)
        if (being === undefined) return outsider
        const authors = await ready
        const all = (hasAll(api, being) ? authors.list() : authors.list(being).filter((r) => isOwn(api, being, r))).toReversed()
        const from = args.after === undefined ? 0 : all.findIndex((r) => r.id === args.after) + 1
        if (args.after !== undefined && from === 0) return failed('unknown-note', noNote(String(args.after)))
        const page = all.slice(from, from + LIST_PAGE)
        const notes = await Promise.all(page.map(async (r) => {
          const gone = (await authors.look(r)).is === 'gone'
          return { ...rowOf(r, being), ...(gone ? { gone } : {}) }
        }))
        return { text: `${all.length} nota(s)`, data: { notes, total: all.length, ...(from + LIST_PAGE < all.length ? { next: page.at(-1)!.id } : {}) } }
      },
    }),
    api.verbs.register({
      ns: 'note', name: 'read', beings: true, exits: [],
      description: 'Use it to read a note you made, by its id, with its tab open or closed: the text as it is saved in its file. A long one comes cut (`cut`): go on with `from` at `next`. To write in it, use `command.note.write` with its pane; when it is closed, open it first with `command.note.reopen`.',
      help: 'Lê uma nota que este ser criou, pelo id.',
      input: { type: 'object', additionalProperties: false, required: ['note'], properties: { note: NOTE, from: { type: 'integer', minimum: 0, description: 'The character to start at, to go on from a text that came cut. Without it, the start.' } } },
      outputSchema: {
        type: 'object', required: ['note', 'title', 'at', 'open', 'text', 'characters'],
        properties: { ...ROW, text: { type: 'string' }, characters: { type: 'integer', description: 'How many the whole note has.' }, cut: { type: 'boolean' }, next: { type: 'integer' } },
      },
      async run(caller, args) {
        const being = beingOf(caller)
        if (being === undefined) return outsider
        const authors = await ready
        const id = String(args.note)
        const r = api.reach.sees(being, { kind: 'note', id }) ? authors.get(id) : undefined
        if (!r) return failed('unknown-note', noNote(id))
        const read = await authors.text(r)
        if (read.is === 'gone') return failed('gone', GONE)
        if (read.is === 'away') return failed('away', AWAY)
        if (read.is === 'too-large') return failed('too-large', `essa nota passa de ${AUTHORED_MAX} bytes: abra com command.note.reopen e leia com command.note.read`)
        const { text } = read
        const from = typeof args.from === 'number' ? args.from : 0
        const end = from + READ_MAX
        return { text: r.title, data: { ...rowOf(r, being), text: text.slice(from, end), characters: text.length, ...(end < text.length ? { cut: true, next: end } : {}) } }
      },
    }),
  ]
}

/** The authorship in tetherd: the record opens when tetherd owns its pipe. */
export function wireAuthors(api: AuthorsApi & Pick<TetherDaemon, 'io' | 'home' | 'log' | 'onStarted'>): IDisposable[] {
  let authors: NoteAuthors | undefined
  let settle!: (a: Promise<NoteAuthors>) => void
  const ready = new Promise<NoteAuthors>((resolve) => { settle = resolve })
  ready.catch((e: unknown) => api.log(`autoria das notas: ${(e as Error).message}`))
  return [
    api.onStarted(() => {
      const opened = authors = new NoteAuthors({ io: api.io, home: api.home, log: (m) => api.log(m) })
      settle(opened.ready.then(() => opened))
    }),
    teachNotes(api, () => authors),
    ...registerAuthorRequests(api, ready),
    ...registerAuthorVerbs(api, ready),
  ]
}
