// "A machine" for the tests of the issues extension (#84): the real api.synced (createSynced, SyncedChanges, the node disk) for
// the extension `issues` over a private temp home, with no daemon and no git. `arrive` and `sent` stand in for the sync.
//
// Where the real sync differs:
// - there is no remote: two machines meet directly, and what one takes from the other counts as sent by that other one (its
//   `isSent` turns true, without `onDidSend`: call `sent()` for that). "Changed on both sides" is judged since these two last
//   met, so it is right for two machines; a third one passing files along may see conflicts the real sync would not.
// - nothing goes by itself: no cycle after a write, no half minute of wait; no `-late` folder in the trash.
// - `arrive` is not one step: do not write on the machine while it runs, except from `beforeWrite`.
// - isSent compares with what `sent`/`arrive` recorded in memory (kept over `restart`), it asks no git.
// - the disk is node's (fsSyncedDisk), not tetherd's executor.
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { addArrivals } from '../../src/core/synced-arrivals.ts'
import type { DaemonSynced } from '../../src/daemon/ext-api.ts'
import { fsSyncedDisk, type SyncedDisk } from '../../src/daemon/ext-io.ts'
import { createSynced, SyncedChanges } from '../../src/daemon/ext-synced.ts'
import { serializeError } from '../../src/exec/protocol.ts'
import type { NewFileEnd } from '../../src/exec/synced-new.ts'

const ID = 'issues'

/** What is about to be written: `path` is the absolute one. */
export interface Write { op: 'write' | 'writeNew' | 'appendLine' | 'rm' | 'settle'; path: string }

export interface Machine {
  /** What `synced.machine()` answers. */
  readonly id: string
  readonly home: string
  /** The extension's folder on disk. */
  readonly folder: string
  /** A new one after each `restart`: read it from here, do not keep it across one. */
  readonly synced: DaemonSynced
  /** May be changed at any time: the person connects or disconnects the sync. */
  connected: boolean
  /** A new `synced` over the same folder: listeners and armed writes are gone, and what arrives before new ones listen is not told. */
  restart(): DaemonSynced
  /**
   * The sync brings the files of `from` (all, or those of `paths`): changed only there arrives, removed there goes away, changed
   * on both sides stays as `from` has it and this machine's version goes to the trash. Then the change is told, with its paths,
   * or with none under `readAll`. Answers the paths it changed or found in conflict.
   */
  arrive(from: Machine, paths?: readonly string[], how?: { readAll?: boolean }): Promise<string[]>
  /** A sync that ends with nothing left to send: every file is confirmed and `onDidSend` fires. */
  sent(): Promise<void>
  /** The `nth` write from now on (1: the next) rejects and leaves the disk alone. */
  failWrite(nth?: number): void
  /** Runs `run` just before the `nth` write from now on; if it rejects, so does the write. It must not write through this `synced`. */
  beforeWrite(run: (write: Write) => unknown, nth?: number): void
}

/** Content by path; undefined: no file. */
type Files = Map<string, Buffer>
interface Inside { confirmed: Files; met: Map<Inside, Files> }

const inside = new WeakMap<Machine, Inside>()
const roots: string[] = []
/** Takes away the homes this process made. Windows may hold a file a moment longer: it is tried again, one that stays fails no test and does not keep the others. */
export function removeHomes(): void {
  for (const root of roots) { try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* it stays in the temp folder */ } }
}
process.on('exit', removeHomes)

let lastStamp = 0
/** The trash's name for now, never the same twice. */
const stamp = (): string => new Date(lastStamp = Math.max(Date.now(), lastStamp + 1)).toISOString().replace(/:/g, '')

const same = (a: Buffer | undefined, b: Buffer | undefined): boolean => (a && b ? a.equals(b) : a === b)
const set = (files: Files, path: string, bytes: Buffer | undefined): void => { if (bytes) files.set(path, bytes); else files.delete(path) }

async function filesOf(folder: string): Promise<Files> {
  const found = await fsSyncedDisk.list(folder)
  return new Map(await Promise.all(found.map(async (f) => [f.path, await readFile(join(folder, f.path))] as const)))
}

async function put(file: string, bytes: Buffer): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, bytes)
}

/** As git does: the file, and the folders it leaves empty. */
async function drop(folder: string, path: string): Promise<void> {
  await rm(join(folder, path), { force: true })
  for (let up = dirname(path); up !== '.'; up = dirname(up)) {
    try { await rmdir(join(folder, up)) } catch { break }
  }
}

export function machine(id: string, options: { connected?: boolean } = {}): Machine {
  const home = mkdtempSync(join(tmpdir(), 'tether-machine-'))
  roots.push(home)
  const sync = join(home, 'sync')
  const folder = join(sync, 'extensions', ID)
  const trash = join(home, 'sync-trash')
  const state: Inside = { confirmed: new Map(), met: new Map() }

  let armed: { left: number; run: (write: Write) => unknown }[] = []
  const writing = async (op: Write['op'], path: string): Promise<void> => {
    const due = armed.filter((a) => --a.left === 0)
    armed = armed.filter((a) => a.left > 0)
    for (const a of due) await a.run({ op, path })
  }
  const disk: SyncedDisk = {
    ...fsSyncedDisk,
    writeBytes: async (path, bytes, options) => { await writing('write', path); return fsSyncedDisk.writeBytes(path, bytes, options) },
    appendLine: async (path, line, max) => { await writing('appendLine', path); await fsSyncedDisk.appendLine(path, line, max) },
    // One after another, so that the nth write is always the same file.
    createNew: async (files, write) => {
      if (!write) return fsSyncedDisk.createNew(files, false)
      const ends: NewFileEnd[] = files.map(() => 'none')
      for (const [i, file] of files.entries()) {
        try { await writing('writeNew', file[0]); [ends[i]] = await fsSyncedDisk.createNew([file], true) as [NewFileEnd] } catch (e) { ends[i] = { error: serializeError(e) } }
        if (ends[i] === 'other' || typeof ends[i] === 'object') break
      }
      return ends
    },
    rm: async (path) => { await writing('rm', path); await fsSyncedDisk.rm(path) },
    writeTextAtomic: async (path, text) => { await writing('settle', path); await fsSyncedDisk.writeTextAtomic(path, text) },
    isSent: async (dir, path) => {
      const now = await readFile(join(dir, path)).catch(() => undefined)
      return now !== undefined && same(now, state.confirmed.get(path.slice(`extensions/${ID}/`.length)))
    },
  }

  let changes: SyncedChanges
  let synced: DaemonSynced
  const start = (): DaemonSynced => {
    changes?.dispose()
    armed = []
    changes = new SyncedChanges({ ask: () => {}, log: (msg) => console.error(msg) })
    synced = createSynced({ id: ID, disk, folder: async () => sync, trash, changes, machine: async () => id, connected: async () => self.connected })
    return synced
  }

  const self: Machine = {
    id,
    home,
    folder,
    get synced() { return synced },
    connected: options.connected ?? true,
    restart: start,
    arrive: async (from, paths, how) => {
      const other = inside.get(from)!
      if (!self.connected || !from.connected) throw new Error('arrive needs both machines connected')
      const base = state.met.get(other) ?? new Map<string, Buffer>()
      state.met.set(other, base)
      other.met.set(state, base)
      const [mine, theirs] = await Promise.all([filesOf(folder), filesOf(from.folder)])
      const told: string[] = []
      let lostAt: string | undefined // one for all that lost in this sync
      for (const path of [...(paths ?? new Set([...base.keys(), ...mine.keys(), ...theirs.keys()]))].sort()) {
        const was = base.get(path)
        const here = mine.get(path)
        const there = theirs.get(path)
        if (!same(here, there)) {
          if (same(there, was)) continue // changed only here: still to be sent
          if (!same(here, was) && here) await put(join(trash, lostAt ??= stamp(), 'extensions', ID, path), here)
          if (there) await put(join(folder, path), there)
          else await drop(folder, path)
          told.push(path)
        }
        for (const files of [base, state.confirmed, other.confirmed]) set(files, path, there)
      }
      const what = how?.readAll ? 'all' : addArrivals(undefined, told.map((p) => `extensions/${ID}/${p}`))
      if (what) changes.arrived(what)
      return told
    },
    sent: async () => {
      if (!self.connected) throw new Error('sent needs the machine connected')
      state.confirmed = await filesOf(folder)
      changes.sent()
    },
    failWrite: (nth = 1) => self.beforeWrite(({ op, path }) => { throw new Error(`injected failure: ${op} ${path}`) }, nth),
    beforeWrite: (run, nth = 1) => { armed.push({ left: nth, run }) },
  }
  inside.set(self, state)
  start()
  return self
}
