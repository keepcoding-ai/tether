// A machine whose synced folder is in memory, for the tests that write thousands of parts: the real api.synced (createSynced) over a
// disk that is a map, with what synced-machine.ts gives of failures and arrivals. What it leaves out is told by synced-machine.ts,
// over a real disk: the order of the news, `conflicts`, what was sent. Here a file that lost is only named, in `clashes`.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DaemonIo, DaemonSynced } from '../../src/daemon/ext-api.ts'
import { fsIo, fsSyncedDisk, type SyncedDisk } from '../../src/daemon/ext-io.ts'
import { createSynced, SyncedChanges } from '../../src/daemon/ext-synced.ts'
import { serializeError } from '../../src/exec/protocol.ts'
import type { NewFileEnd } from '../../src/exec/synced-new.ts'

export interface MemoryMachine {
  readonly home: string
  /** The disk of this machine; what the store keeps of each issue for itself is in memory too. */
  readonly io: DaemonIo
  readonly synced: DaemonSynced
  restart(): DaemonSynced
  /**
   * The files of `from`: changed only there they come, on both sides the ones of `from` stay. Answers the paths that changed; with
   * `tell` the extension hears of them too, by `onDidChange`: with the paths, or with none (`all`).
   */
  arrive(from: MemoryMachine, paths?: readonly string[], tell?: 'paths' | 'all'): Promise<string[]>
  /** The text of a file, changed by a hand that is not the store's; the same text gives it another date. */
  edit(path: string, by: (text: string) => string): void
  failWrite(nth?: number): void
  beforeWrite(run: () => unknown, nth?: number): void
  /** The files this machine changed that gave way to the other's. */
  readonly clashes: string[]
}

/** The files of a machine, and what it and each other one had in common when they last met. */
const files = new WeakMap<MemoryMachine, { mine: Map<string, Buffer>; bases: WeakMap<MemoryMachine, Map<string, Buffer>> }>()
const same = (a: Buffer | undefined, b: Buffer | undefined): boolean => (a && b ? a.equals(b) : a === b)
const gone = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })

export function memoryMachine(id: string): MemoryMachine {
  const home = mkdtempSync(join(tmpdir(), 'tether-memory-'))
  process.on('exit', () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const folder = join(home, 'sync', 'extensions', 'issues')
  const [mine, own] = [new Map<string, Buffer>(), new Map<string, { text: string; mtimeMs: number }>()]
  const bases = new WeakMap<MemoryMachine, Map<string, Buffer>>()
  const clashes: string[] = []
  let armed: { left: number; run: () => unknown }[] = []
  let time = 1
  const times = new Map<string, number>()
  const inside = (path: string): string => path.slice(folder.length + 1).replaceAll('\\', '/')
  const writing = async (): Promise<void> => {
    const due = armed.filter((a) => --a.left === 0)
    armed = armed.filter((a) => a.left > 0)
    for (const a of due) await a.run()
  }
  const set = (path: string, bytes: Buffer | undefined): void => { if (bytes) mine.set(path, bytes); else mine.delete(path); times.set(path, time++) }
  const read = (path: string): Buffer => { const b = mine.get(inside(path)); if (!b) throw gone(path); return b }
  const disk: SyncedDisk = {
    ...fsSyncedDisk,
    readText: async (path) => read(path).toString('utf8'),
    tryReadText: async (path) => mine.get(inside(path))?.toString('utf8'),
    readBytes: async (path) => read(path),
    exists: async (path) => [...mine.keys()].some((p) => p === inside(path) || p.startsWith(`${inside(path)}/`)),
    readdir: async (dir) => {
      const root = `${inside(dir)}/`
      const names = new Map([...mine.keys()].filter((p) => p.startsWith(root)).map((p) => { const [name, ...rest] = p.slice(root.length).split('/'); return [name!, rest.length > 0] as const }))
      if (names.size === 0) throw gone(dir)
      return [...names].map(([name, isDirectory]) => ({ name, isFile: !isDirectory, isDirectory }))
    },
    list: async (dir) => {
      const root = inside(dir) === '' ? '' : `${inside(dir)}/`
      return [...mine].filter(([p]) => p.startsWith(root)).map(([p, b]) => ({ path: p.slice(root.length), size: b.byteLength, mtimeMs: times.get(p)! }))
    },
    writeBytes: async (path, bytes, options) => {
      const was = options?.was
      await writing()
      const there = mine.get(inside(path))
      if (was !== undefined && !same(there, was === null ? undefined : Buffer.from(was))) throw Object.assign(new Error(`${inside(path)} changed`), { code: 'changed' })
      if (same(there, Buffer.from(bytes))) return false
      set(inside(path), Buffer.from(bytes))
      return true
    },
    createNew: async (files, write) => {
      const ends: NewFileEnd[] = files.map(() => 'none')
      for (const [i, [path, bytes]] of files.entries()) {
        if (write) try { await writing() } catch (e) { ends[i] = { error: serializeError(e) }; break }
        const there = mine.get(inside(path))
        if (there) ends[i] = same(there, Buffer.from(bytes)) ? 'there' : 'other'
        else if (write) { set(inside(path), Buffer.from(bytes)); ends[i] = 'written' }
        if (write && ends[i] === 'other') break
      }
      return ends
    },
    rm: async (path) => { for (const p of [...mine.keys()]) if (p === inside(path) || p.startsWith(`${inside(path)}/`)) set(p, undefined) },
    appendLine: async (path, line) => { await writing(); set(inside(path), Buffer.concat([mine.get(inside(path)) ?? Buffer.alloc(0), Buffer.from(`${line}\n`)])) },
  }
  const kept = (path: string): boolean => /issues-local[\\/]issues[\\/]/.test(path)
  const io: DaemonIo = {
    ...fsIo,
    tryReadText: async (path) => (kept(path) ? own.get(path)?.text : fsIo.tryReadText(path)),
    writeTextAtomic: async (path, text) => { if (kept(path)) own.set(path, { text, mtimeMs: time++ }); else await fsIo.writeTextAtomic(path, text) },
    stat: async (path) => {
      if (!kept(path)) return fsIo.stat(path)
      const file = own.get(path)
      if (!file) throw gone(path)
      return { size: Buffer.byteLength(file.text), mtimeMs: file.mtimeMs, isFile: true, isDirectory: false }
    },
  }
  let synced: DaemonSynced
  let changes: SyncedChanges | undefined
  const restart = (): DaemonSynced => {
    armed = []
    changes?.dispose()
    changes = new SyncedChanges({ ask: () => {}, log: (msg) => console.error(msg) })
    synced = createSynced({ id: 'issues', disk, changes, folder: async () => join(home, 'sync'), trash: join(home, 'sync-trash'), machine: async () => id, connected: async () => true })
    return synced
  }
  restart()
  const self: MemoryMachine = {
    home, io, clashes, restart,
    get synced() { return synced },
    edit: (path, by) => set(path, Buffer.from(by(mine.get(path)!.toString('utf8')))),
    arrive: async (from, paths, tell) => {
      const { mine: theirs, bases: others } = files.get(from)!
      const met = bases.get(from) ?? new Map<string, Buffer>()
      bases.set(from, met)
      others.set(self, met)
      const told: string[] = []
      for (const path of paths ?? new Set([...met.keys(), ...mine.keys(), ...theirs.keys()])) {
        const [was, here, there] = [met.get(path), mine.get(path), theirs.get(path)]
        if (same(here, there)) { if (there) met.set(path, there); continue }
        if (same(there, was)) continue
        if (here && !same(here, was)) clashes.push(path)
        set(path, there)
        told.push(path)
        if (there) met.set(path, there); else met.delete(path)
      }
      if (tell && told.length > 0) changes!.arrived({ issues: tell === 'all' ? 'all' : told })
      return told
    },
    failWrite: (nth = 1) => self.beforeWrite(() => { throw new Error('injected failure') }, nth),
    beforeWrite: (run, nth = 1) => { armed.push({ left: nth, run }) },
  }
  files.set(self, { mine, bases })
  return self
}
