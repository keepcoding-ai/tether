// User extensions: folders the person keeps outside the repo (`<userDir>/extensions/*` and the folders of the setting
// `userExtensions.dirs`), each with a `manifest.json` and a `main.ts` (or `main.mjs`/`main.js`). Electron main imports them
// after the repo's own extensions, only the ids the person listed in `userExtensions.enabled`. Everything here is
// isolated: one that fails to be found, imported or activated is refused with a reason and never takes the others down.
// Discovery is async (fs/promises: main must not block on the disk) and reads the disk; loading takes the importer as a parameter so tests need no real import.
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IDisposable } from './vscode-lifecycle.ts'
import { inertUserExtDesks, type UserExtDesks } from './active-desk.ts'
export type { ActiveDesk, UserExtDesks } from './active-desk.ts'

export const USER_EXT_ID = /^[a-z0-9_-]+$/
export const USER_EXT_ENTRIES = ['main.ts', 'main.mjs', 'main.js'] as const
export const USER_EXT_ACTIVATE_TIMEOUT_MS = 5000

/** What `userExtensions.*` in settings.json holds. */
export interface UserExtensionsSettings {
  enabled: string[]
  dirs: string[]
}

export interface UserExtManifest {
  id: string
  version: string
  displayName: string
}

export interface UserExtCandidate extends UserExtManifest {
  /** The extension's folder (as found, absolute). */
  folder: string
  /** The entry file, resolved inside the folder. */
  entry: string
}

export interface UserExtRefusal {
  /** The id when the manifest gave a usable one. */
  id?: string
  folder: string
  reason: string
}

export interface UserExtDiscovery {
  /** Valid and listed in `enabled`: to be loaded. */
  active: UserExtCandidate[]
  /** Valid but not listed in `enabled`. */
  off: UserExtCandidate[]
  refused: UserExtRefusal[]
}

/** The `userExtensions` object of the settings.json values tree, tolerant: anything malformed counts as empty. */
export function readUserExtensionsSettings(tree: unknown): UserExtensionsSettings {
  const raw = tree && typeof tree === 'object' ? (tree as Record<string, unknown>).userExtensions : undefined
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : [])
  return { enabled: [...new Set(strings(o.enabled))], dirs: [...new Set(strings(o.dirs))] }
}

/** The folders to inspect: the children of `<userDir>/extensions` (unless `skipRoot`), then each folder of `dirs` itself. */
async function candidateFolders(userDir: string, dirs: readonly string[], skipRoot = false): Promise<string[]> {
  const out: string[] = []
  const root = join(userDir, 'extensions')
  if (!skipRoot) try {
    for (const d of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(root, d.name)
      if (d.isDirectory() || (d.isSymbolicLink() && await isDir(p))) out.push(p)
    }
  } catch { /* no extensions folder: nothing to find */ }
  for (const d of dirs) out.push(resolve(d))
  return [...new Set(out)]
}

const isDir = async (p: string): Promise<boolean> => { try { return (await stat(p)).isDirectory() } catch { return false } }
const exists = async (p: string): Promise<boolean> => { try { await stat(p); return true } catch { return false } }

const inside = (root: string, file: string): boolean => {
  const rel = relative(root, file)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Reads and validates one folder: the candidate, or why not. */
async function inspect(folder: string): Promise<UserExtCandidate | UserExtRefusal> {
  if (!await isDir(folder)) return { folder, reason: 'a pasta não existe' }
  let manifest: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('não é um objeto')
    manifest = parsed as Record<string, unknown>
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === 'ENOENT'
    return { folder, reason: missing ? 'sem manifest.json' : `manifest.json inválido (${e instanceof Error ? e.message : String(e)})` }
  }
  const { id, version, displayName } = manifest
  if (typeof id !== 'string' || !USER_EXT_ID.test(id)) return { folder, reason: 'manifest: id ausente ou fora de [a-z0-9_-]' }
  if (typeof version !== 'string' || !version.trim()) return { id, folder, reason: 'manifest: version ausente' }
  if (typeof displayName !== 'string' || !displayName.trim()) return { id, folder, reason: 'manifest: displayName ausente' }
  let name: string | undefined
  for (const n of USER_EXT_ENTRIES) if (await exists(join(folder, n))) { name = n; break }
  if (!name) return { id, folder, reason: 'sem main.ts, main.mjs ou main.js' }
  try {
    const entry = await realpath(join(folder, name))
    if (!inside(await realpath(folder), entry)) return { id, folder, reason: `${name} resolve para fora da pasta` }
    return { id, version, displayName, folder, entry }
  } catch (e) {
    return { id, folder, reason: `${name} ilegível (${e instanceof Error ? e.message : String(e)})` }
  }
}

/**
 * Finds the user extensions and sorts them: to load, not enabled, refused (duplicated ids are all refused). `skipRoot`: the
 * children of `<userDir>/extensions` are not looked at (it is the home's folder of the installed ones).
 */
export async function discoverUserExtensions(userDir: string, settings: UserExtensionsSettings, opts: { skipRoot?: boolean } = {}): Promise<UserExtDiscovery> {
  const found = await Promise.all((await candidateFolders(userDir, settings.dirs, opts.skipRoot)).map(inspect))
  const refused: UserExtRefusal[] = []
  const valid: UserExtCandidate[] = []
  for (const f of found) ('entry' in f ? valid : refused).push(f as never)
  const count = new Map<string, number>()
  for (const c of valid) count.set(c.id, (count.get(c.id) ?? 0) + 1)
  const out: UserExtDiscovery = { active: [], off: [], refused }
  for (const c of valid) {
    if ((count.get(c.id) ?? 0) > 1) refused.push({ id: c.id, folder: c.folder, reason: 'id duplicado em outra pasta' })
    else (settings.enabled.includes(c.id) ? out.active : out.off).push(c)
  }
  return out
}

/** One extension's remembered values (a Memento, like the repo extensions' `state`). */
export interface UserExtState {
  get<T>(key: string): T | undefined
  update(key: string, value: unknown): void
}

/** What a user extension's `activate` receives. */
export interface TetherUserExtMain {
  id: string
  /** Writes `[user:<id>] msg` to the app log. */
  log(msg: string): void
  state: UserExtState
  folder: string
  desks: UserExtDesks
}

export interface UserExtModule {
  activate?(main: TetherUserExtMain): IDisposable | IDisposable[] | void | Promise<IDisposable | IDisposable[] | void>
  deactivate?(): void
}

export interface UserExtLoadDeps {
  log(msg: string): void
  stateOf(id: string): UserExtState
  /** The active-desk feed; defaults to an inert one (no desk ever known). */
  desks?: UserExtDesks
  /** Defaults to a dynamic import of the file's URL (a non-literal specifier, which the bundled main keeps as is). */
  importer?(entry: string): Promise<UserExtModule>
  timeoutMs?: number
}

export interface UserExtLoadResult {
  active: string[]
  failed: { id: string; error: string }[]
  dispose(): void
}

const defaultImporter = (entry: string): Promise<UserExtModule> => import(pathToFileURL(entry).href) as Promise<UserExtModule>
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`activate passou de ${ms} ms`)), ms) })])
  } finally { clearTimeout(timer) }
}

/** Imports and activates each candidate, one at a time; a failure of one (import or activate, 5 s) is recorded and the next goes on. */
export async function loadUserExtensions(list: readonly UserExtCandidate[], deps: UserExtLoadDeps): Promise<UserExtLoadResult> {
  const importer = deps.importer ?? defaultImporter
  const result: UserExtLoadResult = { active: [], failed: [], dispose: () => {} }
  const cleanups: (() => void)[] = []
  for (const c of list) {
    const main: TetherUserExtMain = { id: c.id, folder: c.folder, state: deps.stateOf(c.id), desks: deps.desks ?? inertUserExtDesks, log: msg => deps.log(`[user:${c.id}] ${msg}`) }
    let mod: UserExtModule
    try { mod = await importer(c.entry) } catch (e) { result.failed.push({ id: c.id, error: `import: ${messageOf(e)}` }); continue }
    try {
      const made = await withTimeout(Promise.resolve(mod.activate?.(main)), deps.timeoutMs ?? USER_EXT_ACTIVATE_TIMEOUT_MS)
      for (const d of Array.isArray(made) ? made : made ? [made] : []) cleanups.push(() => d.dispose())
      if (mod.deactivate) cleanups.push(() => mod.deactivate!())
      result.active.push(c.id)
    } catch (e) { result.failed.push({ id: c.id, error: `activate: ${messageOf(e)}` }) }
  }
  result.dispose = () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try { fn() } catch (e) { deps.log(`[user] falha ao encerrar: ${messageOf(e)}`) }
    }
  }
  return result
}
