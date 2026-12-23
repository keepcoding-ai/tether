// The install today: `install.ps1` (keepcoding-ai/shared) downloads the NSIS .exe of a release, checks SHA256SUMS, runs it /S.
// NSIS puts one unversioned tree in %LOCALAPPDATA%\Programs\tether (or the folder an old install chose, kept in the registry)
// and, to update, runs the old uninstaller, which deletes that whole folder (scripts/installer.nsh only guards the data home).
// The .zip is the same tree with no top folder: tether.exe, the Electron runtime, resources\app.asar, resources\app.asar.unpacked
// (bin, src, extensions, node-pty), resources\hands, and resources\node only in the `-node` zip (an update must match it).
// About 2200 entries, 180 MB packed and 460 MB unpacked. Data lives apart: %LOCALAPPDATA%\tether (core/paths.ts), ~/.tether.
// Who resolves the install path: app/main/main.ts by process.execPath (relaunch, shortcut heal, tether://), __dirname and
// process.resourcesPath (bundled node and hands); tetherd runs under node from app.asar.unpacked (app/shared/unpacked-path.ts)
// and finds bin/tether.mjs by import.meta.dirname (core/tab-env.ts); <home>\bin holds node copies, the code stays installed.
// `npm run app:install` runs the repo itself (app/install.mjs, app/shortcut.ps1): no versions there.
//
// The versioned layout under <root> (the caller says which folder): versions/<v>/ side by side, current.json saying which one
// opens, staging/ for what is not yet a version, staging/trash/ for what was set aside, health/<v>.json the app's proof that it
// came up (health.ts), update.lock. current.json changes only by temp file + rename, and nothing here removes a version folder.
import { mkdir, open, readFile, rename, stat } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { errorCode, realAsyncAtomicFs, retryBusy, writeAtomic } from '../exec/atomic-write-async.ts'
import { isVersion } from './manifest.ts'

/** current.json. Fields this version does not know are kept when it is rewritten. */
export interface Current {
  current: string
  previous?: string
  pending?: string
  /** Versions that failed on this machine. */
  bad: string[]
  /** Opens of `current` by the launcher without a health proof, since the last switch. Absent: none. */
  attempts?: number
  /** The last version whose health the launcher saw proven; `current` is on probation while this names another. */
  confirmed?: string
  /** The last version that did not prove its health. */
  failure?: { version: string; reason: 'exit' | 'timeout' | 'unconfirmed'; at: string }
}

export type LayoutErrorCode = 'format' | 'version' | 'missing' | 'bad'

export class LayoutError extends Error {
  readonly code: LayoutErrorCode
  constructor(code: LayoutErrorCode, message: string) {
    super(message)
    this.name = 'LayoutError'
    this.code = code
  }
}

/** A version becomes part of a path: anything but x.y.z is refused. */
function checked(version: string): string {
  if (!isVersion(version)) throw new LayoutError('version', `versão inválida: ${JSON.stringify(version)}`)
  return version
}

export const currentPath = (root: string): string => join(root, 'current.json')
export const lockPath = (root: string): string => join(root, 'update.lock')
export const healthPath = (root: string, version: string): string => join(root, 'health', `${checked(version)}.json`)
export const versionsDir = (root: string): string => join(root, 'versions')
export const versionDir = (root: string, version: string): string => join(versionsDir(root), checked(version))
export const stagingDir = (root: string): string => join(root, 'staging')
export const trashDir = (root: string): string => join(stagingDir(root), 'trash')
export const partPath = (root: string, version: string): string => join(stagingDir(root), `${checked(version)}.part`)
export const unpackDir = (root: string, version: string): string => join(stagingDir(root), `${checked(version)}.tmp`)

const pathKey = (path: string): string => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
export const samePath = (a: string, b: string): boolean => pathKey(a) === pathKey(b)
/** Whether `path` is under `folder`. */
export const isInside = (folder: string, path: string): boolean => pathKey(path).startsWith(pathKey(folder) + sep)

export async function isDir(path: string): Promise<boolean> {
  try { return (await stat(path)).isDirectory() } catch (e) {
    if (errorCode(e) === 'ENOENT') return false
    throw e
  }
}

let asides = 0

/** Sets a staging leftover aside in staging/trash (nothing is deleted); absent is fine. */
export async function moveAside(root: string, path: string): Promise<void> {
  await mkdir(trashDir(root), { recursive: true })
  const to = join(trashDir(root), `${basename(path)}.${Date.now()}-${process.pid}-${++asides}`)
  try { await retryBusy(() => rename(path, to)) } catch (e) {
    if (errorCode(e) !== 'ENOENT') throw e
  }
}

function asCurrent(raw: unknown): Current {
  const c = raw as Partial<Current> | null
  const optional = (v: unknown): boolean => v === undefined || isVersion(v)
  if (typeof c !== 'object' || c === null || !isVersion(c.current) || !optional(c.previous) || !optional(c.pending) || !optional(c.confirmed)
    || !(c.attempts === undefined || (Number.isInteger(c.attempts) && c.attempts >= 0))
    || !(c.bad === undefined || (Array.isArray(c.bad) && c.bad.every(isVersion)))) {
    throw new LayoutError('format', 'current.json em formato inválido')
  }
  return { ...c, current: c.current, bad: c.bad ?? [] }
}

/** Undefined when there is no current.json. One that does not read is an error, never taken as absent. */
export async function readCurrent(root: string): Promise<Current | undefined> {
  let text: string
  try { text = await retryBusy(() => readFile(currentPath(root), 'utf8')) } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined
    throw e
  }
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw new LayoutError('format', 'current.json não é um JSON') }
  return asCurrent(raw)
}

/** Flushed before the rename: after a power cut the name holds the old content or the new one, not an empty file. */
async function writeDurable(path: string, text: string): Promise<void> {
  const file = await open(path, 'w')
  try {
    await file.writeFile(text, 'utf8')
    await file.sync()
  } finally { await file.close() }
}

/**
 * Pauses between further tries of writing current.json, ~6 s in all. Windows refuses the rename while anyone has the file
 * open (an antivirus on a loaded machine, another reader), and a launcher that gives up here leaves no app open.
 */
const CURRENT_PAUSES_MS: readonly number[] = [200, 400, 800, 1600, 3200]

export async function writeCurrent(root: string, value: Current): Promise<void> {
  asCurrent(value)
  await mkdir(root, { recursive: true })
  const path = currentPath(root)
  const text = JSON.stringify(value, null, 2) + '\n'
  await retryBusy(() => writeAtomic(`${path}.${process.pid}.tmp`, path, text, { ...realAsyncAtomicFs, write: writeDurable }), realAsyncAtomicFs.sleep, CURRENT_PAUSES_MS)
}

/**
 * Makes `version` the current one, keeping the one it replaces as `previous`. Switching to the current version changes nothing
 * but a `pending` naming it, so a resumed switch does not lose `previous`. The caller holds the update lock.
 */
export async function switchCurrent(root: string, version: string): Promise<Current> {
  const before = await readCurrent(root)
  if (!(await isDir(versionDir(root, version)))) throw new LayoutError('missing', `a versão ${version} não está em versions`)
  if (before?.bad.includes(version)) throw new LayoutError('bad', `a versão ${version} já falhou nesta máquina`)
  if (before?.current === version && before.pending !== version) return before
  const next: Current = before ? { ...before } : { current: version, bad: [] }
  if (next.current !== version) {
    next.previous = next.current
    next.current = version
    delete next.attempts
  }
  if (next.pending === version) delete next.pending
  await writeCurrent(root, next)
  return next
}
