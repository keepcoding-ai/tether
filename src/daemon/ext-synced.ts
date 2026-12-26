// `api.synced`: the folder of one extension in the synced area, `<sync folder>/extensions/<id>/`. It only checks the paths and
// asks the disk facade (ext-io.ts); committing, sending and joining the files is the sync's (src/core/sync), which never looks
// inside them. Works the same with no sync connected. SyncedChanges ties it to the sync both ways: what an extension wrote asks
// the app for a cycle, and what a cycle brought is told to the extension it belongs to.
import { isAbsolute, join } from 'node:path'
import { isReservedName } from '../../app/shared/installed-extensions.ts'
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { SYNC_EXTENSIONS_DIR, SYNCED_FILE_MAX, storageRoots } from '../core/storage/areas.ts'
import { parseSyncConfig, type SyncConfig } from '../core/sync-config.ts'
import type { SyncedArrivals } from '../core/synced-arrivals.ts'
import { retryBusy, tooBigError } from '../exec/atomic-write-async.ts'
import { LOST_STAMP } from '../exec/synced-lost.ts'
import type { DaemonIo, DaemonSynced, SyncedChange } from './ext-api.ts'
import type { NewFile, NewFileEnd } from '../exec/synced-new.ts'
import type { SyncedDisk } from './ext-io.ts'

const NAME = /^[a-z0-9_-](?:[a-z0-9._-]*[a-z0-9_-])?$/
const PATH_MAX = 512

/** One name of a path: what any system of the person's can hold, and never a write in flight (`.tmp`). */
const isName = (name: string): boolean => NAME.test(name) && !name.endsWith('.tmp') && !isReservedName(name)

const isPath = (path: string): boolean => path.length <= PATH_MAX && path.split('/').every(isName)

/** A path the synced folder refuses. */
export class SyncedPathError extends Error {
  readonly code = 'invalid-path'
  constructor(path: unknown) {
    super(`caminho recusado na pasta sincronizada: ${JSON.stringify(path)}; use nomes com letras minúsculas sem acento, dígitos, "-", "_" e ".", separados por "/", sem ponto no começo ou no fim, sem final ".tmp" e sem nome reservado do Windows`)
    this.name = 'SyncedPathError'
  }
}

/** What one operation of `writeNew` carries at most, in files and in bytes (one bigger file goes alone). */
const NEW_FILES = 250
const NEW_BYTES = 8 * 1024 * 1024

function chunksOf(files: readonly NewFile[]): NewFile[][] {
  const chunks: NewFile[][] = []
  let bytes = 0
  for (const file of files) {
    const size = file[1].byteLength
    const open = chunks.at(-1)
    if (open && open.length < NEW_FILES && bytes + size <= NEW_BYTES) { open.push(file); bytes += size } else { chunks.push([file]); bytes = size }
  }
  return chunks
}

/** The record, inside the trash, of the lost versions an extension settled: `settled/<id>.json`, a list of ids. */
const SETTLED_DIR = 'settled'

/** What `conflicts` calls a lost version: `<stamp>/<path>`. Undefined for anything that could leave the extension's own part of the trash. */
function parseLost(id: unknown): { stamp: string; path: string; at: string } | undefined {
  if (typeof id !== 'string') return undefined
  const cut = id.indexOf('/')
  const stamp = id.slice(0, Math.max(cut, 0))
  const path = id.slice(cut + 1)
  const time = LOST_STAMP.exec(stamp)
  return time && isPath(path) ? { stamp, path, at: `${time[1]}:${time[2]}:${time[3]}` } : undefined
}

/** The link of this home to its remote, read at each call; undefined: not connected. */
export async function syncLink(home: string, io: Pick<DaemonIo, 'tryReadText'>): Promise<SyncConfig | undefined> {
  const text = await io.tryReadText(join(home, 'sync.json'))
  if (text === undefined) return undefined
  try { return parseSyncConfig(JSON.parse(text)) } catch { return undefined }
}

/**
 * The sync folder this home really uses: the one its connection was made from (<home>/sync.json `dir`), else the default of the
 * area. Read at each call: connecting may change it while tetherd runs.
 */
export async function syncFolder(home: string, io: Pick<DaemonIo, 'tryReadText'>, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const text = await io.tryReadText(join(home, 'sync.json'))
  if (text !== undefined) {
    let dir: unknown
    try { dir = (JSON.parse(text) as { dir?: unknown } | null)?.dir } catch { /* unreadable: the sync takes it as not connected too */ }
    if (typeof dir === 'string' && isAbsolute(dir)) return dir
  }
  return storageRoots({ ...env, TETHER_HOME: home }).sync
}

/** At most one request for a sync per this long, whatever the number of writes. */
export const WRITTEN_WINDOW_MS = 1_000

export interface SyncedClock {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
const realClock: SyncedClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
}

export interface SyncedChangesOptions {
  /** Asks the app for a sync. */
  ask: () => void
  log: (msg: string) => void
  clock?: SyncedClock
}

/** The two ways between the extensions' folders and the sync, one for all the extensions of a host. */
export class SyncedChanges implements IDisposable {
  private readonly opts: SyncedChangesOptions
  private readonly clock: SyncedClock
  private readonly listeners = new Map<string, Set<(e: SyncedChange) => void>>()
  private readonly sentListeners = new Set<{ id: string; listener: () => void }>()
  private window: unknown
  private again = false

  constructor(opts: SyncedChangesOptions) {
    this.opts = opts
    this.clock = opts.clock ?? realClock
  }

  /** A write changed something. The first one asks at once; those of the next second share one request at its end, so the last write always has a request after it. */
  readonly written = (): void => {
    if (this.window !== undefined) { this.again = true; return }
    this.window = this.clock.setTimeout(() => {
      this.window = undefined
      if (!this.again) return
      this.again = false
      this.written()
    }, WRITTEN_WINDOW_MS)
    this.opts.ask()
  }

  listen(id: string, listener: (e: SyncedChange) => void): IDisposable {
    const own = this.listeners.get(id) ?? new Set()
    this.listeners.set(id, own)
    const entry = (e: SyncedChange): void => listener(e) // the same function given twice is two listeners
    own.add(entry)
    return toDisposable(() => { own.delete(entry) })
  }

  listenSent(id: string, listener: () => void): IDisposable {
    const entry = { id, listener }
    this.sentListeners.add(entry)
    return toDisposable(() => { this.sentListeners.delete(entry) })
  }

  /** A sync ended with nothing left to send. */
  sent(): void {
    for (const { id, listener } of [...this.sentListeners]) {
      try { listener() } catch (e) { this.opts.log(`synced.onDidSend listener of ${id} failed: ${(e as Error).message}`) }
    }
  }

  /** What a sync brought: each extension hears its own paths, and only those the API can name. */
  arrived(what: SyncedArrivals): void {
    for (const [id, own] of [...this.listeners]) {
      const mine = what === 'all' ? 'all' : Object.hasOwn(what, id) ? what[id]! : []
      const paths = mine === 'all' ? undefined : mine.filter(isPath)
      if (paths?.length === 0) continue
      for (const l of [...own]) {
        try { l(paths ? { paths: [...paths] } : {}) } catch (e) { this.opts.log(`synced.onDidChange listener of ${id} failed: ${(e as Error).message}`) }
      }
    }
  }

  dispose(): void {
    if (this.window !== undefined) this.clock.clearTimeout(this.window)
    this.window = undefined
    this.again = false
    this.listeners.clear()
    this.sentListeners.clear()
  }
}

export interface SyncedOptions {
  /** The extension's id. */
  id: string
  disk: SyncedDisk
  /** The sync folder, asked at each call. */
  folder: () => Promise<string>
  /** Where the sync leaves the versions that lost a conflict (`<home>/sync-trash`). */
  trash: string
  /** Default: nobody asks for a sync, and nothing arrives (a bare test). */
  changes?: SyncedChanges
  /** This machine's id (src/core/machine-id.ts). */
  machine: () => Promise<string>
  /** Whether the sync is connected, asked at each call. */
  connected: () => Promise<boolean>
}

export function createSynced({ id, disk, folder, trash, changes, machine, connected }: SyncedOptions): DaemonSynced {
  /** The names of the path; throws for one that is not allowed. `''` (the extension's folder) only where `root` says so. */
  const partsOf = (path: string, root = false): string[] => {
    const parts = root && path === '' ? [] : typeof path === 'string' && path.length <= PATH_MAX ? path.split('/') : ['']
    if (!isName(id) || !parts.every(isName)) throw new SyncedPathError(path)
    return parts
  }
  /** The absolute path; rejects one that is not allowed before touching the disk. */
  const at = async (path: string, root = false): Promise<string> => {
    const parts = partsOf(path, root)
    return join(await folder(), SYNC_EXTENSIONS_DIR, id, ...parts)
  }
  /** A copy: the caller may reuse its buffer. */
  const bytesOf = (data: string | Uint8Array): Uint8Array => typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  let last: Promise<unknown> = Promise.resolve()
  /** One write at a time, in the order they were called; one that fails does not hold the next. */
  const inOrder = <T>(op: () => Promise<T>): Promise<T> => {
    const run = last.then(op)
    last = run.catch(() => {})
    return run
  }
  const record = join(trash, SETTLED_DIR, `${id}.json`)
  const settled = async (): Promise<string[]> => {
    if (!isName(id)) throw new SyncedPathError(id)
    const text = await disk.tryReadText(record)
    let list: unknown
    try { list = JSON.parse(text ?? '[]') } catch { /* unreadable: asked again, never hidden */ }
    return Array.isArray(list) ? list.filter((x) => parseLost(x) !== undefined) as string[] : []
  }
  /** The file of a lost version of this extension; undefined when there is none. */
  const lostFile = async (lost: string): Promise<string | undefined> => {
    const what = isName(id) ? parseLost(lost) : undefined
    if (!what) return undefined
    const file = join(trash, what.stamp, SYNC_EXTENSIONS_DIR, id, ...what.path.split('/'))
    try { return (await disk.stat(file)).isFile ? file : undefined } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes((e as { code?: string }).code ?? '')) return undefined
      throw e
    }
  }
  return {
    readText: async (path) => await disk.readText(await at(path)),
    tryReadText: async (path) => await disk.tryReadText(await at(path)),
    readBytes: async (path) => {
      const bytes = await disk.readBytes(await at(path))
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    },
    readdir: async (path) => {
      const dir = await at(path, true)
      const entries = await disk.readdir(dir).catch((e: unknown) => {
        if ((e as { code?: string }).code === 'ENOENT') return []
        throw e
      })
      return entries.filter((e) => isName(e.name)).sort((a, b) => (a.name < b.name ? -1 : 1))
    },
    list: async (path = '') => {
      const dir = await at(path, true)
      const files = await disk.list(dir)
      return files.map((f) => (path === '' ? f : { ...f, path: `${path}/${f.path}` })).filter((f) => isPath(f.path))
    },
    exists: async (path) => await disk.exists(await at(path)),
    write: (path, data, options) => {
      const tooBig = (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength) > SYNCED_FILE_MAX
      const bytes = tooBig ? new Uint8Array() : bytesOf(data)
      const was = options?.was
      const expected = was === undefined || was === null ? was : bytesOf(was)
      return inOrder(async () => {
        const file = await at(path)
        // `{ was: undefined }` is what a missing file reads as (tryReadText): taken as "no check" it would write over another machine's.
        if (options !== undefined && expected === undefined) throw new TypeError('write recebe em `was` o texto ou os bytes lidos por último, ou null quando o arquivo não existia')
        if (tooBig) throw tooBigError(SYNCED_FILE_MAX)
        const changed = await disk.writeBytes(file, bytes, expected === undefined ? undefined : { was: expected })
        if (changed) changes?.written()
        return { changed }
      })
    },
    writeNew: async (files) => {
      // Up to `inOrder` nothing waits: the call takes its place among the writes, and its copy of the bytes, before it returns.
      const given = new Map<string, Uint8Array>()
      for (const [path, data] of files) {
        partsOf(path)
        if (typeof data !== 'string' && !(data instanceof Uint8Array)) throw new TypeError(`writeNew recebe texto ou bytes: ${path}`)
        if (given.has(path)) throw new TypeError(`writeNew recebeu o mesmo caminho duas vezes: ${path}`)
        if ((typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength) > SYNCED_FILE_MAX) throw Object.assign(tooBigError(SYNCED_FILE_MAX), { paths: [path] })
        given.set(path, bytesOf(data))
      }
      return await inOrder(async () => {
        const own = join(await folder(), SYNC_EXTENSIONS_DIR, id)
        const pathOf = new Map<string, string>()
        const all = [...given].map(([path, bytes]): NewFile => {
          const file = join(own, ...path.split('/'))
          pathOf.set(file, path)
          return [file, bytes]
        })
        const ends = new Map<string, NewFileEnd>()
        const pathsOf = (...which: NewFileEnd[]): string[] => all.filter(([file]) => which.includes(ends.get(file)!)).map(([file]) => pathOf.get(file)!)
        const run = async (chunk: NewFile[], write: boolean): Promise<void> => {
          for (const [i, end] of (await disk.createNew(chunk, write)).entries()) ends.set(chunk[i]![0], end)
        }
        /** Throws when a file holds other bytes or could not be read or written. */
        const check = (): void => {
          const written = pathsOf('written')
          const others = pathsOf('other')
          if (others.length > 0) {
            const some = `${others.slice(0, 3).join(', ')}${others.length > 3 ? ` e mais ${others.length - 3}` : ''}`
            throw Object.assign(new Error(`já existe com outro conteúdo: ${some}; nenhum arquivo que existe foi mudado, e ${written.length} foram criados`), { code: 'changed', paths: others, written })
          }
          for (const [file, end] of ends) {
            if (typeof end === 'object') throw Object.assign(new Error(end.error.message), { name: end.error.name, code: end.error.code, paths: [pathOf.get(file)!], written })
          }
        }
        for (const chunk of chunksOf(all)) await run(chunk, false)
        check()
        const missing = all.filter(([file]) => ends.get(file) === 'none')
        const last = missing.at(-1) === all.at(-1) ? missing.splice(-1) : []
        let unknown = false // an operation that did not answer may have written
        try {
          for (const chunk of [...chunksOf(missing), ...chunksOf(last)]) {
            unknown = true
            await run(chunk, true)
            unknown = false
            check()
          }
        } catch (e) {
          throw unknown ? Object.assign(e as Error, { paths: [], written: pathsOf('written') }) : e
        } finally { if (unknown || pathsOf('written').length > 0) changes?.written() }
        return { written: pathsOf('written'), there: pathsOf('there') }
      })
    },
    appendLine: (path, line) => inOrder(async () => {
      const file = await at(path)
      if (typeof line !== 'string' || line === '' || /[\r\n]/.test(line)) throw new TypeError('appendLine recebe uma linha só, com texto e sem quebra de linha')
      await disk.appendLine(file, line, SYNCED_FILE_MAX)
      changes?.written()
    }),
    rm: (path) => inOrder(async () => {
      const target = await at(path)
      if (!(await disk.exists(target))) return
      // Also when it fails: part of a folder may be gone.
      try { await retryBusy(() => disk.rm(target)) } finally { changes?.written() }
    }),
    onDidChange: (listener) => changes?.listen(id, listener) ?? toDisposable(() => {}),
    machine,
    connected,
    isSent: async (path) => {
      await at(path) // refuses a path that is not allowed
      return (await connected()) && await disk.isSent(await folder(), [SYNC_EXTENSIONS_DIR, id, path].join('/'))
    },
    onDidSend: (listener) => changes?.listenSent(id, listener) ?? toDisposable(() => {}),
    conflicts: async () => {
      const done = await settled()
      const own = join(await folder(), SYNC_EXTENSIONS_DIR, id)
      const lost = await disk.lost(trash, `${SYNC_EXTENSIONS_DIR}/${id}`, own, done)
      return lost.flatMap((l) => {
        const what = parseLost(l)
        return what ? [{ id: l, path: what.path, at: what.at }] : []
      })
    },
    readLost: async (lost) => {
      const file = await lostFile(lost)
      if (file === undefined) throw Object.assign(new Error(`versão perdida desconhecida: ${JSON.stringify(lost)}`), { code: 'ENOENT' })
      const bytes = await disk.readBytes(file)
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    },
    settle: (lost) => inOrder(async () => {
      const done = await settled()
      if (done.includes(lost) || (await lostFile(lost)) === undefined) return
      const there = await Promise.all(done.map(lostFile))
      await disk.writeTextAtomic(record, `${JSON.stringify([...done.filter((_, i) => there[i] !== undefined), lost], null, 2)}\n`)
    }),
  }
}
