// The person's own extension folders (`<userDir>/extensions/*` and the folders of the setting `userExtensions.dirs`), each with
// a `manifest.json` and a `main.ts` (or `main.mjs`/`main.js`). Main passes the ones listed in `userExtensions.enabled` once to the
// registry of the extensions from outside (src/core/installed-extensions.ts moveUserFolders); the loader of the ones from outside
// is who loads them. Here: reading the setting and finding the folders, each refused with a reason when it does not hold.
// Discovery is async (fs/promises: main must not block on the disk).
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const USER_EXT_ID = /^[a-z0-9_-]+$/
export const USER_EXT_ENTRIES = ['main.ts', 'main.mjs', 'main.js'] as const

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
