// Machines of issues-homes.ts with "Minhas notas" and the boards: real tetherds, the real CLI for each cycle. The notes are files the test
// writes as any program does; the boards and what the screens ask go by a client `app`.
//
// The folder of the notes is the usual one, <TETHER_USER_DIR>/notes, a temporary one here: one named in the setting
// (extensions.note.personalFolder) that is not this very path does not travel, and settings.json goes to the other machine as it is.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before } from 'node:test'
import type { TravelState } from '../../extensions/boards/daemon/travel.ts'
import type { BoardRecord } from '../../extensions/boards/schema.ts'
import { QUIET_MS } from '../../extensions/note/daemon/travel.ts'
import type { NotesTravel } from '../../extensions/note/travel-rules.ts'
import { storageRoots } from '../../src/core/storage/areas.ts'
import type { DaemonClient } from '../../src/daemon/client.ts'
import { pidAlive } from '../unit/daemon.basics.ts'
import { removeAll } from '../unit/temp-homes.ts'
import { IssuesHome, SLOW, until, type Json } from './issues-homes.ts'
import { underTestTmp } from './app-env.ts'

export type Kinds = 'ask' | 'on'
/** A file by its path inside a folder, with '/'; the bytes in base64, so that two folders compare whole. */
export type Files = Record<string, string>

export function filesIn(dir: string): Files {
  if (!existsSync(dir)) return {}
  const all = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort()
  return Object.fromEntries(all.map((f) => [f.slice(dir.length + 1).replaceAll('\\', '/'), readFileSync(f).toString('base64')]))
}

export class ThingsHome extends IssuesHome {
  readonly notes: string
  private readonly deskNames: Record<string, string>
  private screen: DaemonClient | undefined

  constructor(root: string, name: string, kinds: Kinds, deskNames: Record<string, string>) {
    super(root, name, true)
    this.notes = join(this.user, 'notes')
    this.deskNames = deskNames
    const s = this.setting()
    s.extensions.enabled = ['issues', 'boards']
    this.settings(s)
    if (kinds === 'on') this.say({ travelNotes: true, travelBoards: true })
  }

  /** Settings of the sync, as the screen that asks her saves them. */
  say(values: Json): void { const s = this.setting(); this.settings({ ...s, extensions: { ...s.extensions, sync: { ...s.extensions.sync, ...values } } }) }

  /** tetherd keeps the settings in memory and reads them again by itself: once it says the kinds are so. */
  async knows(state: 'off' | 'on'): Promise<void> {
    await until(`${this.name}: the kinds to be ${state}`, async () => (await this.note('travel')).state === state && (await this.board<TravelState>('travel')).kind === state, 15_000)
  }

  override async start(): Promise<void> {
    await super.start()
    this.screen = await this.app()
    await this.desks(this.deskNames)
    const { folder, elsewhere } = await this.note<NotesTravel>('travel')
    assert.ok(underTestTmp(folder) && !elsewhere, 'the notes are the temporary ones')
    assert.equal(folder, this.notes)
  }
  private hangUp(): void { this.screen?.close(); this.screen = undefined }
  override async stop(): Promise<void> { this.hangUp(); await super.stop() }
  override async kill(client?: DaemonClient): Promise<void> { this.hangUp(); await super.kill(client) }

  private async ext<T>(ext: string, name: string, args: unknown): Promise<T> { return (await this.screen!.request({ t: 'ext-request', ext, name, args })).result as T }
  note<T = NotesTravel>(name: string, args: unknown = {}): Promise<T> { return this.ext<T>('note', name, args) }
  board<T = Json>(name: string, args: unknown = {}): Promise<T> { return this.ext<T>('boards', name, args) }
  async boards(): Promise<BoardRecord[]> { return (await this.board<{ boards: BoardRecord[] }>('list')).boards.sort((x, y) => (x.id < y.id ? -1 : 1)) }

  put(name: string, text: string | Uint8Array): void { const f = join(this.notes, name); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text) }
  move(from: string, to: string): void { const f = join(this.notes, to); mkdirSync(dirname(f), { recursive: true }); renameSync(join(this.notes, from), f) }
  take(name: string): void { rmSync(join(this.notes, name)) }
  text(name: string): string { return readFileSync(join(this.notes, name), 'utf8') }
  here(): Files { return filesIn(this.notes) }

  /** The folder of an extension in the synced area. */
  synced(ext: 'note' | 'boards'): string { return join(storageRoots(this.env).sync, 'extensions', ext) }
  /** The things of an extension in the synced area; `whole`: only the ones with their record, written last. */
  records(ext: 'note' | 'boards', whole = true): string[] {
    const dir = join(this.synced(ext), 'registros')
    return existsSync(dir) ? readdirSync(dir).filter((id) => !whole || existsSync(join(dir, id, 'registro.json'))) : []
  }
  /** Whether some file of this home, or of what it exchanges, holds this text. */
  keeps(text: string): { away: boolean; synced: boolean } {
    const holds = (dir: string): boolean => Object.values(filesIn(dir)).some((b) => Buffer.from(b, 'base64').includes(text))
    return { away: holds(join(this.home, 'note-local', 'removidas')), synced: holds(this.synced('note')) }
  }

  /** The watcher of the app tells of a change; answers once a pass that began after it, and the boards' own, ended. */
  async settle(): Promise<{ notes: NotesTravel; boards: TravelState }> {
    await this.knows('on')
    const since = Date.now()
    await this.note('travel-look')
    await this.board('travel')
    const notes = await until(`${this.name}: a pass of the notes`, async () => {
      const s = await this.note('travel')
      assert.deepEqual(s.failed, [])
      return s.at !== undefined && Date.parse(s.at) >= since + QUIET_MS - 50 && !s.sending ? s : undefined
    }, 90_000)
    const boards = await until(`${this.name}: a pass of the boards`, async () => { const s = await this.board<TravelState>('travel'); return s.running ? undefined : s })
    assert.deepEqual([boards.kind, boards.error, boards.stopped], ['on', undefined, []])
    return { notes, boards }
  }
}

/** What `from` has goes to `to`, by a cycle of each. */
export async function carry(from: ThingsHome, to: ThingsHome): Promise<void> {
  await from.settle()
  await from.sync()
  await to.sync()
  await to.settle()
}

/** The boards as both machines must have them: out goes what is of each one. */
export const plain = (boards: readonly BoardRecord[]): Json[] => boards.map(({ rev: _r, updated: _u, fold: _f, pinDesk: _p, ...b }) => b)

/** The homes of one suite and the folder they share, all gone at the end. */
export function things(): { root: () => string; home: (name: string, o?: { kinds?: Kinds; desks?: Record<string, string> }) => ThingsHome } {
  let root = ''
  const homes: ThingsHome[] = []
  before(() => { root = mkdtempSync(join(tmpdir(), 'tether-things-')) })
  after(async () => {
    const pids = homes.flatMap((m) => (m.client ? [m.client.hello.pid] : []))
    for (const m of homes) await m.discard()
    await removeAll([root])
    assert.deepEqual(pids.filter(pidAlive), [], 'no tetherd left behind')
  }, SLOW)
  return { root: () => root, home: (name, o = {}) => { const m = new ThingsHome(root, name, o.kinds ?? 'on', o.desks ?? {}); homes.push(m); return m } }
}
