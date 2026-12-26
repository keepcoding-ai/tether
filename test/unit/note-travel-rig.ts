// "Minhas notas" of a test machine (synced-machine.ts), as tetherd carries them: the folder is a temp one, and the tests write in it as
// the editor, an agent or another program do. Two of them are two machines.
import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openNotesTravel, type NotesTravelling } from '../../extensions/note/daemon/travel.ts'
import type { NotesTravel } from '../../extensions/note/travel-rules.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { machine, type Machine } from './synced-machine.ts'

export const QUIET = 25
// The real one, also while a test drives the timers.
const later = setTimeout
export const sleep = (ms: number): Promise<void> => new Promise((r) => { later(r, ms) })

export class Notas {
  readonly m: Machine
  readonly folder: string
  setting: { state: 'off' | 'ask' | 'on'; elsewhere: boolean } = { state: 'on', elsewhere: false }
  /** Every state told, and every file the mirror wrote. */
  readonly told: NotesTravel[] = []
  readonly wrote: { path: string; from?: string }[] = []
  readonly logs: string[] = []
  /** Runs before each write of the disk (`api.io`), and may throw: a cut. */
  onWrite: ((op: string, path: string) => void | Promise<void>) | undefined
  /** What time it is, for the notes and for the files written here, while the test drives the clock. */
  clock: number | undefined
  t!: NotesTravelling

  constructor(id: string) { this.m = machine(id); this.folder = join(this.m.home, 'notas'); this.start() }

  /** A new process over the same home. */
  start(quiet = QUIET): void {
    this.t?.dispose()
    const before = <A extends unknown[], R>(op: string, f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { await this.onWrite?.(op, String(a[op === 'rename' ? 1 : 0]).replaceAll('\\', '/')); return f(...a) }
    const io: DaemonIo = { ...fsIo, writeBytes: before('writeBytes', fsIo.writeBytes), writeTextAtomic: before('writeTextAtomic', fsIo.writeTextAtomic), appendText: before('appendText', fsIo.appendText), rename: before('rename', fsIo.rename), rm: before('rm', fsIo.rm), mkdirp: fsIo.mkdirp }
    this.t = openNotesTravel({
      io, synced: this.m.restart(), home: this.m.home, quiet, now: () => this.clock ?? Date.now(), setting: () => ({ ...this.setting, folder: this.folder }),
      tell: (s) => { this.told.push(s) }, wrote: (path, from) => { this.wrote.push({ path, ...(from === undefined ? {} : { from }) }) }, log: (x) => { this.logs.push(x) },
    })
  }

  async write(name: string, text: string | Uint8Array): Promise<void> { await mkdir(dirname(join(this.folder, name)), { recursive: true }); await writeFile(join(this.folder, name), text); if (this.clock !== undefined) await utimes(join(this.folder, name), this.clock / 1000, this.clock / 1000) }
  async move(from: string, to: string): Promise<void> { await mkdir(dirname(join(this.folder, to)), { recursive: true }); await rename(join(this.folder, from), join(this.folder, to)) }
  async remove(name: string): Promise<void> { await rm(join(this.folder, name)) }
  read(name: string): Promise<string> { return readFile(join(this.folder, name), 'utf8') }

  /** The folder, whole: text by name. */
  async all(): Promise<Record<string, string>> { return filesIn(this.folder) }
  /** The app says that something changed, and all that comes of it ends. */
  async rest(): Promise<NotesTravel> {
    await sleep(QUIET + 5)
    this.t.touched()
    await this.t.settled()
    return this.t.state()
  }
}

export async function filesIn(dir: string): Promise<Record<string, string>> {
  const found = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  const files = found.filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort()
  return Object.fromEntries(await Promise.all(files.map(async (f) => [f.slice(dir.length + 1).replaceAll('\\', '/'), await readFile(f, 'utf8')])))
}

/** The two go on exchanging until nothing moves any more. */
export async function rest(a: Notas, b: Notas): Promise<void> {
  for (let quiet = 0, n = 0; quiet < 2; n++) {
    if (n > 14) throw new Error('the two machines do not rest')
    await a.rest()
    const one = await b.m.arrive(a.m)
    await b.rest()
    const two = await a.m.arrive(b.m)
    await a.rest()
    quiet = one.length + two.length === 0 ? quiet + 1 : 0
  }
}
