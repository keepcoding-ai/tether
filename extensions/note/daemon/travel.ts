// "Minhas notas" between the person's machines (#84): the folder goes on being what everybody reads and writes, and a mirror
// (src/daemon/records/mirror.ts) carries each change to `api.synced` and brings what the other machines did.
//
//   registros/<uuid>/partes/nome.json      {"name":"viagem/Roteiro.md","updated","updatedBy","v":1}; of a removed one, `removed` and
//                                          `texto`, the hash of the text it was removed with: any other text is newer, and brings it back
//   registros/<uuid>/partes/texto.md       the bytes as they are (`conteudo.bin` when it was born not being text)
//   registros/<uuid>/registro.json         {"created","id","maquina","v":1}; `outraVersaoDe` of a version put beside the note it is of
//   <home>/note-local/                     the mirror's base, the map of names (working.ts), what she answered (respostas.json)
//
// A pass runs after a while with nobody writing, one at a time: told by the app (its watcher of the folder, the editor's `saved`), by an
// arrival and by the end of a send. With the kind off or not asked yet nothing is read but the setting, and nothing is written. Turned
// off during a pass, it stops before the next file: a note half sent is finished when the kind is on again, one of the folder is never
// left half done, and the map of names is still saved, for it says what was done.
import { join } from 'node:path'
import { render } from '../../../app/shared/records/json.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DaemonIo, DaemonSynced } from '../../../src/daemon/ext-api.ts'
import { Held, openMirror, type Answer, type Conflict, type Files, type Mirror, type MirrorReport, type State } from '../../../src/daemon/records/mirror.ts'
import { textIn } from '../../../src/daemon/records/scan.ts'
import { createHash } from 'node:crypto'
import { mapLimit } from '../../../src/core/limit.ts'
import { diskPath, nameKey, otherVersionOf, SHOWN, type HeldFinding, type HeldNote, type NotesTravel } from '../travel-rules.ts'
import { findIn, heldWords } from './held.ts'
import { FolderAway, idFrom, WorkingNotes, type Unnamed } from './working.ts'

export const QUIET_MS = 5000
/** Somebody may write in the folder without a pause: the pass runs all the same, and leaves what is being written for the next. */
const AT_MOST_MS = 60_000
const TRY_AGAIN_MS = 30_000
const TRY_AGAIN_MOST_MS = 15 * 60_000
const TELL_MS = 250

const NAME = 'partes/nome.json'
const TEXT = 'partes/texto.md'
const BIN = 'partes/conteudo.bin'
const RECORD = 'registro.json'

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('base64url')
const fromUtf8 = new TextDecoder()
const encode = (v: Record<string, unknown>): Uint8Array => new TextEncoder().encode(render(v))
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)

export interface TravelDeps {
  io: DaemonIo
  /** None: a tether with no synced folder. */
  synced: DaemonSynced | undefined
  home: string
  /** The kind, and the folder of the notes, as the settings say now. */
  setting(): { state: 'off' | 'ask' | 'on'; folder: string; elsewhere: boolean }
  /** The state changed. */
  tell(state: NotesTravel): void
  /** The mirror wrote a file of the folder, gave it another name (`from`), or took it away. */
  wrote(path: string, from?: string): void
  log(message: string): void
  quiet?: number
  now?(): number
}

/** What she says about a held note: it goes, as no secret, or it stays and is not asked about. */
export type HeldAnswer = 'carry' | 'stay'

export interface NotesTravelling extends IDisposable {
  /** `count`: with how many files of the folder can go, which reads the folder. */
  state(o?: { count?: boolean }): Promise<NotesTravel>
  /** Something may have changed: a pass after a while of quiet. Costs nothing while the kind is not on. */
  touched(): void
  /** Whether the file at `path` (absolute), which is not there, is a note removed on some machine, and no other of that name is to come. */
  removed(path: string): Promise<boolean>
  /** The settings changed, or tetherd started. */
  look(): Promise<NotesTravel>
  /** The app gave a note, or a folder of notes, another name (absolute paths). */
  renamed(from: string, to: string): void
  /** The editor kept both: `other` has the text that did not stay in `note` (absolute paths). */
  both(note: string, other: string): void
  held(id: string, answer: HeldAnswer): Promise<NotesTravel>
  /** The notes that are gone: `removed`, by her, or `back`, she wants them. */
  gone(answer: 'removed' | 'back'): Promise<NotesTravel>
  /**
   * She joined the two versions in `stays`, which has the name of the note from then on; `goes` leaves the folder. `seen`: the hash
   * of `goes` she was shown; with another text it stays (`changed`).
   */
  merged(stays: string, goes: string, seen: string): Promise<NotesTravel>
  /** Resolves when no pass is running nor waiting to. */
  settled(): Promise<void>
}

/** The kind stopped being on during a pass. */
class TurnedOff extends Error {}

/** A refusal in words for the screen, with its code. */
export class TravelRefusal extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

export function openNotesTravel(d: TravelDeps): NotesTravelling {
  const quiet = d.quiet ?? QUIET_MS
  const now = d.now ?? Date.now
  const local = join(d.home, 'note-local')
  let disposed = false
  let work: WorkingNotes | undefined
  let mirror: Mirror | undefined
  let subs: IDisposable[] = []
  let machine: string | undefined

  let answers: { allow: Set<string>; stay: Set<string> } | undefined
  let held = new Map<string, HeldFinding[] | string>()
  /** The ones of the pass that is running. */
  let holding = held
  let sending: { done: number; total: number; ids: Set<string> } | undefined
  let failed: NotesTravel['failed'] = []
  let away = false
  let brought = 0
  let at: string | undefined
  /** The pass that is running stopped before its end. */
  let halted = false
  /** `outraVersaoDe` of the records read in this pass. */
  const twins = new Map<string, string>()
  /** The other version each conflict of this pass makes, and the notes that wait for it to be written: see `beside` (working.ts). */
  const besides = new Map<string, string>()
  const waitingFor = new Set<string>()

  /** Before each step that writes. */
  function goOn(): void {
    const { state, elsewhere } = d.setting()
    if (state === 'on' && !elsewhere) return
    halted = true
    throw new TurnedOff('as notas deixaram de viajar')
  }

  // ---- the two ways between a note and its files ----

  const parse = (bytes: Uint8Array): Record<string, unknown> => JSON.parse(fromUtf8.decode(bytes)) as Record<string, unknown>

  function fromFiles(id: string, files: Files): State | 'waiting' {
    const [record, named] = [files.get(RECORD), files.get(NAME)]
    if (!record || !named) return 'waiting'
    const [r, n] = [parse(record), parse(named)]
    if (Number(r.v) > 1 || Number(n.v) > 1) throw new Error('foi gravada por um tether mais novo; atualize este')
    if (typeof n.name !== 'string' || n.name === '') throw new Error('o nome da nota não se lê')
    if (typeof r.outraVersaoDe === 'string') twins.set(id, r.outraVersaoDe)
    const bytes = files.get(TEXT) ?? files.get(BIN)
    if (n.removed !== undefined && (!bytes || n.texto === sha(bytes))) return 'removed'
    return bytes ? { name: n.name, bytes } : 'waiting'
  }

  async function toFiles(w: WorkingNotes, id: string, state: State, there: Files): Promise<Files> {
    const named = there.get(NAME)
    const was = named ? parse(named) : {}
    const updated = new Date(now()).toISOString()
    if (state === 'removed') {
      const text = there.get(TEXT) ?? there.get(BIN)
      return new Map([[NAME, encode({ ...was, removed: updated, updated, updatedBy: 'user', ...(text ? { texto: sha(text) } : {}) })]])
    }
    const found = await findIn(id, state.name!, state.bytes)
    const said = answers!
    if (found.some((f) => f.sure || !said.allow.has(f.id))) {
      holding.set(id, found.filter((f) => f.sure || !said.allow.has(f.id)))
      throw new Held('pode ter um segredo')
    }
    if (sending?.ids.delete(id)) { sending.done++; tellSoon() }
    w.went(id)
    const { removed, texto: _texto, ...rest } = was
    const twin = w.twin(id)
    const text = there.has(TEXT) || (!there.has(BIN) && textIn(state.bytes) !== undefined) ? TEXT : BIN
    return new Map([
      [NAME, named && was.name === state.name && removed === undefined ? named : encode({ ...rest, name: state.name, updated, updatedBy: 'user', v: 1 })],
      [text, state.bytes],
      [RECORD, there.get(RECORD) ?? encode({ created: updated, id, maquina: machine, ...(twin === undefined ? {} : { outraVersaoDe: twin }), v: 1 })],
    ])
  }

  async function conflict(w: WorkingNotes, c: Conflict): Promise<Answer> {
    const { ours, theirs } = c
    // Removed on one side and written on the other: what was written stays.
    if (theirs === 'removed') return { stays: 'ours' }
    if (ours === 'removed') return { stays: 'theirs' }
    if (sha(ours.bytes) === sha(theirs.bytes) || ours.bytes.byteLength === 0) return { stays: 'theirs' }
    if (theirs.bytes.byteLength === 0) return { stays: 'ours' }
    // A version that lost in a sync is one of its own; hers is still being written.
    const over = c.lost ? undefined : sha(theirs.bytes)
    if (over !== undefined) {
      waitingFor.add(c.id)
      const again = await w.besideAgain(c.id, over, ours.bytes)
      if (again !== undefined) return { stays: 'theirs', beside: { id: again, copy: { name: w.name(again)!, bytes: ours.bytes } } }
    }
    const id = idFrom('outra versão', c.key)
    twins.set(id, c.id)
    if (over !== undefined) besides.set(id, over)
    // Made by a pass that was cut: it only has to know whose version it is.
    if (w.has(id)) await w.setTwin(id, c.id)
    return { stays: 'theirs', beside: { id, copy: { name: otherVersionOf(theirs.name!, new Date(c.lost?.at ?? now())), bytes: ours.bytes } } }
  }

  /** What travels and has no name in the map. */
  async function unnamed(synced: DaemonSynced, known: (id: string) => boolean): Promise<Unnamed[]> {
    const out: Unnamed[] = []
    const found = new Map<string, { size: number; path: string }>()
    const names: { id: string; path: string }[] = []
    for (const f of await synced.list('registros')) {
      const [, id, ...rest] = f.path.split('/')
      if (known(id!)) continue
      const inside = rest.join('/')
      if (inside === NAME) names.push({ id: id!, path: f.path }); else if (inside === TEXT || inside === BIN) found.set(id!, f)
    }
    for (const { id, path } of names) {
      const text = found.get(id)
      try {
        const n = JSON.parse(await synced.readText(path)) as { name?: unknown; removed?: unknown }
        if (text && typeof n.name === 'string' && n.removed === undefined) out.push({ id, name: n.name, size: text.size, bytes: () => synced.readBytes(text.path) })
      } catch { /* told by the mirror */ }
    }
    return out
  }

  /** The names that travel, by file, as last read. */
  const namesRead = new Map<string, { size: number; mtimeMs: number; key?: string; removed: boolean }>()
  async function removed(path: string): Promise<boolean> {
    const { state, folder, elsewhere } = d.setting()
    const name = inside(path)
    if (state !== 'on' || elsewhere || d.synced === undefined || name === undefined) return false
    const synced = d.synced
    const w = open(synced, folder).work
    await w.load()
    const here = w.missing(name)
    if (here === 'coming') return false
    // Notes this machine never had, and those of before its first pass.
    const files = (await synced.list('registros')).filter((f) => f.path.endsWith(`/${NAME}`) && !w.has(f.path.split('/')[1]!))
    await mapLimit(files, 16, async (f) => {
      const was = namesRead.get(f.path)
      if (was?.size === f.size && was.mtimeMs === f.mtimeMs) return
      try {
        const n = JSON.parse(await synced.readText(f.path)) as { name?: unknown; removed?: unknown }
        namesRead.set(f.path, { size: f.size, mtimeMs: f.mtimeMs, removed: n.removed !== undefined, ...(typeof n.name === 'string' ? { key: nameKey(diskPath(n.name)) } : {}) })
      } catch { namesRead.delete(f.path) /* told by the mirror */ }
    })
    const same = files.flatMap((f) => { const n = namesRead.get(f.path); return n?.key === nameKey(name) ? [n] : [] })
    return same.every((n) => n.removed) && (same.length > 0 || here === 'removed')
  }

  // ---- when ----

  let timer: ReturnType<typeof setTimeout> | undefined
  let asked: number | undefined
  let again: ReturnType<typeof setTimeout> | undefined
  let wait = TRY_AGAIN_MS
  let running: Promise<void> | undefined
  let more: { back?: boolean } | undefined

  function touched(): void {
    if (disposed || d.synced === undefined || d.setting().state !== 'on') return
    asked ??= now()
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; void run() }, Math.max(0, Math.min(quiet, asked + Math.max(AT_MOST_MS, quiet) - now())))
    timer.unref?.()
  }

  /** A pass, or one more after the one that is running. */
  function run(o: { back?: boolean } = {}): Promise<void> {
    if (running) { more = { back: more?.back || o.back }; return running }
    running = (async () => {
      let next: { back?: boolean } | undefined = o
      while (next && !disposed) {
        more = undefined
        if (timer) { clearTimeout(timer); timer = undefined }
        asked = undefined
        await pass(next.back === true)
        next = more
      }
    })().finally(() => { running = undefined })
    return running
  }

  function open(synced: DaemonSynced, folder: string): { work: WorkingNotes; mirror: Mirror } {
    if (work && mirror) return { work, mirror }
    const w = work = new WorkingNotes({ io: d.io, folder, local, quiet, now, unnamed: (known) => unnamed(synced, known), wrote: (path, from) => { brought++; d.wrote(path, from) } })
    let back = false
    const m = openMirror({
      synced: {
        ...synced,
        write: async (...a) => { goOn(); return synced.write(...a) },
        writeNew: async (files) => { goOn(); return synced.writeNew(files) },
      },
      io: d.io, local,
      things: {
        list: async () => {
          const there = await w.look(back)
          const ids = new Set(there.map((t) => t.id).filter((id) => w.isFresh(id)))
          if (ids.size > 0) { sending = { done: 0, total: ids.size, ids }; tellSoon() }
          return there
        },
        read: async (id) => { goOn(); return w.read(id) },
        write: async (id, to, was) => {
          goOn()
          const twin = twins.get(id)
          await w.write(id, to, was, twin === id ? undefined : twin)
          const over = was === null ? besides.get(id) : undefined
          if (over !== undefined) await w.setBeside(id, over)
          else if (waitingFor.delete(id)) await w.endBeside(id)
        },
        toFiles: (id, state, there) => toFiles(w, id, state, there),
        fromFiles: (id, files) => {
          const s = fromFiles(id, files)
          if (s === 'removed' && !w.has(id)) brought++
          return s
        },
        conflict: (c) => conflict(w, c),
      },
    })
    mirror = { run: () => { back = false; return m.run() }, restore: (ids) => { back = true; return m.restore(ids) } }
    subs = [synced.onDidChange(touched), synced.onDidSend(touched)]
    return { work: w, mirror }
  }

  async function pass(back: boolean): Promise<void> {
    const { state, folder, elsewhere } = d.setting()
    if (state !== 'on' || elsewhere || d.synced === undefined) return
    const o = open(d.synced, folder)
    if (again) { clearTimeout(again); again = undefined }
    holding = new Map()
    twins.clear()
    besides.clear()
    waitingFor.clear()
    halted = false
    let report: MirrorReport | undefined
    try {
      machine ??= await d.synced.machine()
      answers ??= await readAnswers()
      await o.work.load()
      report = await (back ? o.mirror.restore(o.work.gone()) : o.mirror.run())
      failed = []
      away = false
      // What a pass cut short found is not what there is: the next one says it.
      if (!halted) {
        for (const s of report.stopped) {
          if (s.held) { if (!holding.has(s.id)) holding.set(s.id, s.why) } else if (s.why !== '') failed.push({ name: o.work.ref(s.id)?.name, why: s.why })
        }
        held = holding
        at = new Date(now()).toISOString()
      }
    } catch (e) {
      away = e instanceof FolderAway
      if (!away) { failed = [{ why: reasonOf(e) }]; d.log(`as notas não foram levadas: ${reasonOf(e)}`) }
    }
    sending = undefined
    await o.work.save().catch((e: unknown) => { failed.push({ why: reasonOf(e) }) })
    if (failed.length === 0) wait = TRY_AGAIN_MS
    else if (!disposed) {
      again = setTimeout(() => { again = undefined; void run() }, wait)
      again.unref?.()
      wait = Math.min(wait * 2, TRY_AGAIN_MOST_MS)
    }
    if (o.work.busy || (report && report.moving.length > 0)) touched()
    tellNow()
  }

  // ---- what is told ----

  let telling: ReturnType<typeof setTimeout> | undefined
  let last = ''
  function tellNow(): void {
    if (telling) { clearTimeout(telling); telling = undefined }
    if (disposed) return
    const s = snapshot()
    const text = JSON.stringify({ ...s, at: undefined })
    if (text === last) return
    last = text
    d.tell(s)
  }
  function tellSoon(): void { telling ??= setTimeout(() => { telling = undefined; tellNow() }, TELL_MS) }

  function snapshot(): NotesTravel {
    const { state, folder, elsewhere } = d.setting()
    const s: NotesTravel = { kind: 'notes', state: d.synced === undefined ? 'off' : state, folder, elsewhere, held: [], conflicts: [], failed: [], counts: { held: 0, conflicts: 0, failed: 0 } }
    const w = work
    if (s.state !== 'on' || elsewhere || !w) return s
    const list = [...held].flatMap(([id, found]): HeldNote[] => {
      const ref = w.ref(id)
      if (!ref) return []
      if (typeof found === 'string') return [{ ...ref, why: found, findings: [], asks: false }]
      return [{ ...ref, why: heldWords(found), findings: found, asks: found.some((f) => !answers?.stay.has(f.id)) }]
    }).sort((a, b) => Number(b.asks) - Number(a.asks) || a.name.localeCompare(b.name, 'pt'))
    const conflicts = w.pairs()
    const gone = w.gone()
    return {
      ...s,
      ...(sending ? { sending: { done: sending.done, total: sending.total } } : {}),
      held: list.slice(0, SHOWN), conflicts: conflicts.slice(0, SHOWN), failed: failed.slice(0, SHOWN),
      counts: { held: list.length, conflicts: conflicts.length, failed: failed.length },
      ...(gone.length > 0 ? { gone: { why: away ? 'folder' as const : 'many' as const, count: gone.length, names: gone.slice(0, 20).map((id) => w.ref(id)!.name) } } : {}),
      ...(brought === 0 ? {} : { brought }),
      ...(at === undefined ? {} : { at }),
    }
  }

  async function readAnswers(): Promise<{ allow: Set<string>; stay: Set<string> }> {
    const text = await d.io.tryReadText(join(local, 'respostas.json'))
    const v = JSON.parse(text ?? '{}') as { allow?: string[]; stay?: string[] }
    return { allow: new Set(v.allow), stay: new Set(v.stay) }
  }

  function needWork(): WorkingNotes {
    const { state, elsewhere } = d.setting()
    if (state !== 'on' || elsewhere || !work) throw new TravelRefusal('bad-state', 'As notas não estão viajando agora.')
    return work
  }

  async function state(o: { count?: boolean } = {}): Promise<NotesTravel> {
    const s = snapshot()
    if (!o.count || s.state === 'off' || s.elsewhere) return s
    const files = await new WorkingNotes({ io: d.io, folder: s.folder, local, quiet, now, unnamed: async () => [], wrote: () => {} }).files().catch(() => undefined)
    return files ? { ...s, total: files.size } : s
  }

  /** The path of a file of the folder, inside it. */
  function inside(path: string): string | undefined {
    const root = d.setting().folder.replaceAll('\\', '/').replace(/\/+$/, '')
    const p = path.replaceAll('\\', '/')
    const under = process.platform === 'win32' ? p.toLowerCase().startsWith(`${root.toLowerCase()}/`) : p.startsWith(`${root}/`)
    return under ? p.slice(root.length + 1) : undefined
  }

  return {
    state,
    touched,
    removed,
    async look() {
      touched()
      tellNow()
      return snapshot()
    },
    renamed(from, to) {
      const [a, b] = [inside(from), inside(to)]
      if (a !== undefined && b !== undefined) work?.renamed(a, b)
      touched()
    },
    both(note, other) {
      const [a, b] = [inside(note), inside(other)]
      if (a !== undefined && b !== undefined) work?.paired(a, b)
      touched()
    },
    async held(id, answer) {
      const w = needWork()
      const found = held.get(id)
      if (!w.has(id) || !Array.isArray(found)) throw new TravelRefusal('not-found', 'Esta nota não está retida; olhe de novo.')
      if (answer === 'carry' && found.some((f) => f.sure)) throw new TravelRefusal('sure', 'O que ela tem é um segredo: a nota fica nesta máquina. Tire o segredo do texto e ela viaja.')
      const next = { allow: new Set(answers!.allow), stay: new Set(answers!.stay) }
      for (const f of found) { next[answer === 'carry' ? 'allow' : 'stay'].add(f.id); next[answer === 'carry' ? 'stay' : 'allow'].delete(f.id) }
      await d.io.writeTextAtomic(join(local, 'respostas.json'), `${JSON.stringify({ allow: [...next.allow], stay: [...next.stay], v: 1 })}\n`)
      answers = next
      await run()
      tellNow()
      return snapshot()
    },
    async gone(answer) {
      const w = needWork()
      if (answer === 'removed') await w.removeGone()
      await run({ back: answer === 'back' })
      return snapshot()
    },
    async merged(stays, goes, seen) {
      const w = needWork()
      if (!w.merged(stays, goes, seen)) throw new TravelRefusal('not-found', 'As duas versões mudaram; olhe de novo.')
      await run()
      if (w.refused(goes)) throw new TravelRefusal('changed', 'A outra mudou depois que este aviso apareceu, e por isso ficou. Olhe o que mudou nela antes de tirar.')
      return snapshot()
    },
    async settled() { while (running || timer) await (running ?? new Promise((r) => { setTimeout(r, 5) })) },
    dispose() {
      disposed = true
      for (const t of [timer, again, telling]) if (t) clearTimeout(t)
      timer = undefined
      for (const s of subs) s.dispose()
    },
  }
}
