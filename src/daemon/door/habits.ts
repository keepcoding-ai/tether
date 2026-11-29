// The habits of the desks: which folders and launch profiles were opened lately, per desk and overall. One keeper, the only
// writer of two files in the home:
//   desk-habits.json    { desks: { [deskId]: { folders, profiles, note?, pendingFolders? } }, profiles, note? }   (the per-desk habits and the overall profiles)
//   recent-folders.json [folder, ...]                                              (the overall folders; the app and the Regency read it)
// Whoever opens (the person in the app, an agent, the CLI, a device) tells it through `note`; the sync brings a desk's habit through
// `apply`; nobody else writes the files (with the service down the sync writes desk-habits.json itself, as it does the profiles).
// Folders are canonical and unique ignoring case, the newest first.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { canonicalDir } from '../../core/paths.ts'
import type { DeskMap } from '../protocol.ts'
import { isNoteDestination, type NoteDestination } from '../../core/desk-habits.ts'
import { HABIT_FOLDERS_MAX, HABIT_PROFILES_MAX, habitsWorkOf, pendingOf, type HabitsWork } from '../../core/sync/codecs/habits.ts'
import type { PlaceRef } from '../../core/sync/places-core.ts'
import { DoorError, type DoorReplyBody, type DoorRequestHandler } from './port.ts'

export { HABIT_FOLDERS_MAX, HABIT_PROFILES_MAX }

/** What a desk (or the whole) remembers: the folders and the launch profile ids opened lately, newest first. */
export interface Habit { folders: string[]; profiles: string[]; note?: NoteDestination }
export interface Habits { desk: Habit; global: Habit }

/** What the file keeps of a desk: its habit and the folders the sync brought whose place has no map on this machine (never suggested). */
interface StoredHabit extends Habit { pendingFolders?: PlaceRef[] }
interface HabitsFile { desks: Record<string, StoredHabit>; profiles: string[]; note?: NoteDestination }

export const habitsPath = (home: string): string => join(home, 'desk-habits.json')
export const recentFoldersPath = (home: string): string => join(home, 'recent-folders.json')

const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []

/** `item` first, the others after it, without repeating (`fold`: ignoring case), at most `max`. */
export function remember(list: readonly string[], item: string, max: number, fold = false): string[] {
  const key = (s: string): string => fold ? s.toLowerCase() : s
  return [item, ...list.filter((x) => key(x) !== key(item))].slice(0, max)
}

/** The folder's canonical form; async because the real one reads the disk (tests hand a plain function). */
type Canonical = (path: string) => string | Promise<string>

/** A folder list as the disk holds it, made canonical and unique (entries saved by older versions may differ only in casing). */
async function foldersOf(raw: unknown, canonical: Canonical): Promise<string[]> {
  const out: string[] = []
  for (const f of strings(raw)) {
    const dir = await canonical(f)
    if (!out.some((o) => o.toLowerCase() === dir.toLowerCase())) out.push(dir)
  }
  return out.slice(0, HABIT_FOLDERS_MAX)
}

/** The note destination as the file or a request holds it: a valid shape only, its folder canonical. */
const noteOf = async (raw: unknown, canonical: Canonical): Promise<NoteDestination | undefined> =>
  isNoteDestination(raw) ? { id: raw.id, ...(raw.folder ? { folder: await canonical(raw.folder) } : {}) } : undefined

const habitOf = async (raw: unknown, canonical: Canonical): Promise<StoredHabit> => {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { folders?: unknown; profiles?: unknown; pendingFolders?: unknown; note?: unknown }
  const note = await noteOf(r.note, canonical)
  const pending = pendingOf(r.pendingFolders)
  return { folders: await foldersOf(r.folders, canonical), profiles: strings(r.profiles).slice(0, HABIT_PROFILES_MAX), ...(note ? { note } : {}), ...(pending.length ? { pendingFolders: pending } : {}) }
}

const clone = (h: Habit): Habit => ({ folders: [...h.folders], profiles: [...h.profiles], ...(h.note ? { note: { ...h.note } } : {}) }) // the pending folders are not a habit

export interface HabitKeeperOptions {
  log: (msg: string) => void
  /** The folder's canonical form; the real one by default (tests hand another). */
  canonical?: Canonical
}

export class HabitKeeper {
  private home: string | undefined
  private readonly log: (msg: string) => void
  private readonly canonical: Canonical
  private file: HabitsFile = { desks: {}, profiles: [] }
  private folders: string[] = []
  /** Desks whose habit arrived by sync and that no desk map has named yet: `prune` spares them (the window reloads after the sync). */
  private readonly arriving = new Set<string>()
  private loaded: Promise<void> | undefined
  private writing: Promise<void> = Promise.resolve()

  constructor(opts: HabitKeeperOptions) {
    this.log = opts.log
    this.canonical = opts.canonical ?? canonicalDir
  }

  /** The home is known: the files are read on first use. */
  attach(home: string): void { this.home = home }

  /** The habits of a desk (empty when there is none or it has no record) and the overall ones. */
  async habits(deskId?: string): Promise<Habits> {
    await this.load()
    const d = deskId !== undefined ? this.file.desks[deskId] : undefined
    return { desk: d ? clone(d) : { folders: [], profiles: [] }, global: { folders: [...this.folders], profiles: [...this.file.profiles], ...(this.file.note ? { note: { ...this.file.note } } : {}) } }
  }

  /**
   * Something was opened: the folder and/or the launch profile go to the desk's habit (when `deskId`) and to the overall one.
   * `profiles` is the migration of the app's old list (newest first): it goes after what is already there and changes no desk.
   */
  async note(note: { deskId?: string; folder?: string; profileId?: string; profiles?: readonly string[]; note?: NoteDestination }): Promise<void> {
    await this.load()
    const folder = note.folder ? await this.canonical(note.folder) : undefined
    const dest = await noteOf(note.note, this.canonical) // every await before the first change: the update below is one step
    const d = note.deskId !== undefined ? (this.file.desks[note.deskId] ??= { folders: [], profiles: [] }) : undefined
    if (folder) {
      this.folders = remember(this.folders, folder, HABIT_FOLDERS_MAX, true)
      if (d) d.folders = remember(d.folders, folder, HABIT_FOLDERS_MAX, true)
    }
    if (note.profileId) {
      this.file.profiles = remember(this.file.profiles, note.profileId, HABIT_PROFILES_MAX)
      if (d) d.profiles = remember(d.profiles, note.profileId, HABIT_PROFILES_MAX)
    }
    if (dest) {
      this.file.note = dest
      if (d) d.note = dest
    }
    if (note.profiles) {
      const merged = [...this.file.profiles]
      for (const p of note.profiles) if (!merged.includes(p)) merged.push(p)
      this.file.profiles = merged.slice(0, HABIT_PROFILES_MAX)
    }
    this.persist(folder !== undefined)
    await this.writing
  }

  /** The sync brought these desks' habits (local desk id → the whole habit): each replaces the desk's own; the other desks and the overall habits stay. */
  async apply(desks: HabitsWork): Promise<void> {
    await this.load()
    for (const [id, h] of Object.entries(desks)) {
      const next = await habitOf(h, this.canonical)
      const kept = this.file.desks[id]?.note // the destination of a note stays on the machine: the sync neither brings nor takes it
      this.file.desks[id] = kept ? { ...next, note: kept } : { folders: next.folders, profiles: next.profiles, ...(next.pendingFolders ? { pendingFolders: next.pendingFolders } : {}) }
      this.arriving.add(id)
    }
    this.persist(false)
    await this.writing
  }

  /** A desk that is not in the map is forgotten (the map is the truth about which desks exist). */
  async prune(map: DeskMap): Promise<void> {
    await this.load()
    const alive = new Set(map.desks.map((d) => d.id))
    for (const id of alive) this.arriving.delete(id)
    const gone = Object.keys(this.file.desks).filter((id) => !alive.has(id) && !this.arriving.has(id))
    if (!gone.length) return
    for (const id of gone) delete this.file.desks[id]
    this.persist(false)
    await this.writing
  }

  /** Resolves when everything noted is on disk. */
  flush(): Promise<void> { return this.writing }

  // ---- the pipe's `habits` and `habit` ---------------------------------------------------------------

  readonly handleHabits: DoorRequestHandler = async (req): Promise<DoorReplyBody> => {
    const deskId = (req as { deskId?: unknown }).deskId
    if (deskId !== undefined && typeof deskId !== 'string') throw new DoorError('bad-request', 'habits: deskId precisa ser texto')
    this.need()
    return { habits: await this.habits(deskId) }
  }

  readonly handleHabitsApply: DoorRequestHandler = async (req): Promise<DoorReplyBody> => {
    const { desks } = req as { desks?: unknown }
    if (typeof desks !== 'object' || desks === null || Array.isArray(desks)) throw new DoorError('bad-request', 'habits-apply: desks precisa ser um mapa')
    this.need()
    await this.apply(habitsWorkOf({ desks }))
    return {}
  }

  readonly handleHabit: DoorRequestHandler = async (req): Promise<DoorReplyBody> => {
    const { deskId, folder, profileId, profiles, note } = req as { deskId?: unknown; folder?: unknown; profileId?: unknown; profiles?: unknown; note?: unknown }
    if (note !== undefined && !isNoteDestination(note)) throw new DoorError('bad-request', 'habit: note precisa ser { id: project|home|other, folder? }')
    for (const [k, v] of Object.entries({ deskId, folder, profileId })) if (v !== undefined && (typeof v !== 'string' || !v)) throw new DoorError('bad-request', `habit: ${k} precisa ser texto`)
    if (profiles !== undefined && (!Array.isArray(profiles) || !profiles.every((p) => typeof p === 'string'))) throw new DoorError('bad-request', 'habit: profiles precisa ser uma lista de textos')
    this.need()
    await this.note({
      ...(deskId !== undefined ? { deskId: deskId as string } : {}), ...(folder !== undefined ? { folder: folder as string } : {}),
      ...(profileId !== undefined ? { profileId: profileId as string } : {}), ...(profiles ? { profiles: profiles as string[] } : {}), ...(note ? { note } : {}),
    })
    return {}
  }

  // ---- internals -------------------------------------------------------------------------------------

  private need(): string {
    if (!this.home) throw new DoorError('door-unavailable', 'a porta do agente não está disponível neste processo (habits)')
    return this.home
  }

  private load(): Promise<void> {
    return this.loaded ??= (async () => {
      const home = this.need()
      const read = async (path: string): Promise<unknown> => {
        try { return JSON.parse(await readFile(path, 'utf8')) } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`door: ${path} ilegível, ignorado: ${(e as Error).message}`)
          return undefined
        }
      }
      const raw = (await read(habitsPath(home))) as { desks?: unknown; profiles?: unknown } | undefined
      const desks: Record<string, Habit> = {}
      if (raw && typeof raw.desks === 'object' && raw.desks !== null) for (const [id, h] of Object.entries(raw.desks)) desks[id] = await habitOf(h, this.canonical)
      const note = await noteOf((raw as { note?: unknown } | undefined)?.note, this.canonical)
      this.file = { desks, profiles: strings(raw?.profiles).slice(0, HABIT_PROFILES_MAX), ...(note ? { note } : {}) }
      this.folders = await foldersOf(await read(recentFoldersPath(home)), this.canonical)
    })()
  }

  /** Whole files, temp + rename, one write at a time; the last state wins. `withFolders`: recent-folders.json changed too. */
  private persist(withFolders: boolean): void {
    const home = this.need()
    const habits = JSON.stringify(this.file, null, 2) + '\n'
    const folders = withFolders ? JSON.stringify(this.folders, null, 2) + '\n' : undefined
    this.writing = this.writing.then(async () => {
      try {
        await mkdir(home, { recursive: true })
        await atomic(habitsPath(home), habits)
        if (folders !== undefined) await atomic(recentFoldersPath(home), folders)
      } catch (e) {
        this.log(`door: não gravei os hábitos: ${(e as Error).message}`)
      }
    })
  }
}

async function atomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, path)
}
