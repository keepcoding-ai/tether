// The installed extensions on disk, as tetherd and Electron main read them once at their start: the registry
// (app/shared/installed-extensions.ts) and each extension's manifest. Nothing of an extension runs here. One that is wrong is
// left out with the reason and the others stay: a start never fails for it. Asynchronous fs only (both are loops).
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HOST_FILE, manifestOf } from '../../app/shared/external-ext.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, MANIFEST_FILE, parseInstalled, type ExtensionFailure, type InstalledEntry } from '../../app/shared/installed-extensions.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

export interface InstalledExtension {
  manifest: ExtensionManifest
  /** The real path of its folder. */
  dir: string
  digest: string
  /** The files of the folder that count (relative path → sha256). */
  files: Readonly<Record<string, string>>
}

export interface InstalledExtensions {
  extensions: InstalledExtension[]
  failed: ExtensionFailure[]
}

/** The real path of a file of the folder `dir` (itself a real path); undefined when it does not exist or a link takes it outside. */
export async function realFileIn(dir: string, file: string): Promise<string | undefined> {
  const path = await realpath(join(dir, ...file.split('/'))).catch(() => undefined)
  if (path === undefined) return undefined
  const rel = relative(dir, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? path : undefined
}

async function readOne(root: string, entry: InstalledEntry, taken: ReadonlySet<string>): Promise<InstalledExtension> {
  const { id, digest, files } = entry
  if (taken.has(id)) throw new Error('este id já é de uma extensão do Tether')
  const expected = join(root, id, digest)
  const dir = await realpath(expected).catch(() => { throw new Error('a pasta instalada não existe') })
  if (relative(expected, dir) !== '') throw new Error('a pasta instalada leva para outro lugar')
  if (!Object.hasOwn(files, MANIFEST_FILE)) throw new Error(`registro sem ${MANIFEST_FILE}`)
  const paths = await Promise.all(Object.keys(files).map(async file => [file, await realFileIn(dir, file)] as const))
  for (const [file, path] of paths) if (path === undefined) throw new Error(`arquivo ausente ou fora da pasta: ${file}`)
  // The sha256 of each file and the whole manifest are to be checked here, before anything of it is used.
  const text = await readFile(join(dir, MANIFEST_FILE), 'utf8')
  let data: unknown
  try { data = JSON.parse(text) } catch (e) { throw new Error(`manifest.json inválido: ${(e as Error).message}`) }
  const manifest = manifestOf(data)
  if (manifest.id !== id) throw new Error(`manifest.json inválido: o id é ${manifest.id}`)
  for (const host of manifest.hosts) if (!Object.hasOwn(files, HOST_FILE[host])) throw new Error(`falta o arquivo ${HOST_FILE[host]}`)
  return { manifest, dir, digest, files }
}

/** The installed extensions of `home`; `taken` are the ids that are not theirs to use (the catalog's). Without a registry there are none. Never throws. */
export async function readInstalledExtensions(home: string, taken: Iterable<string>): Promise<InstalledExtensions> {
  const base = join(home, EXTENSIONS_DIR)
  try {
    const text = await readFile(join(base, INSTALLED_FILE), 'utf8')
    const { entries, failed } = parseInstalled(text)
    const root = await realpath(base)
    const ids = new Set(taken)
    const extensions: InstalledExtension[] = []
    const read = await Promise.all(entries.map(entry => readOne(root, entry, ids).catch((e: unknown): ExtensionFailure => ({ id: entry.id, error: (e as Error).message }))))
    for (const r of read) if ('manifest' in r) extensions.push(r); else failed.push(r)
    return { extensions, failed }
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    return { extensions: [], failed: err.code === 'ENOENT' ? [] : [{ id: INSTALLED_FILE, error: err.message }] }
  }
}

/** Imports a host file of an installed extension into this process (app/shared/external-ext.ts externalEntries). */
export function importInstalled(ext: InstalledExtension, file: string): Promise<unknown> {
  return import(pathToFileURL(join(ext.dir, file)).href)
}
