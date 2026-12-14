// The installed extensions on disk, as tetherd and Electron main read them once at their start: the registry
// (app/shared/installed-extensions.ts), the sha256 of each file against it, and each extension's manifest. Nothing of an
// extension runs here. One whose files cannot be used comes back `blocked`, with the reason and the manifest the registry gives;
// one that cannot even be in the catalog is in `failed`. A start never fails for either. Asynchronous fs only (both are loops).
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { productPaneIdentities } from '../../app/shared/ext-catalog.ts'
import { manifestOf, problemsText, productClashes, registeredManifest } from '../../app/shared/ext-manifest.ts'
import { HOST_FILE, type Blockable } from '../../app/shared/external-ext.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, MANIFEST_FILE, parseInstalled, type ExtensionFailure, type InstalledEntry } from '../../app/shared/installed-extensions.ts'

export interface InstalledExtension extends Blockable {
  /** The real path of its folder; empty when it is blocked. */
  dir: string
  digest: string
  /** The files of the folder that count (relative path → sha256); none when it is blocked. */
  files: Readonly<Record<string, string>>
  /** The identity of the panes other builds of it declared and this one does not; absent when there is none. */
  former?: ExtensionManifest
}

export interface InstalledExtensions {
  extensions: InstalledExtension[]
  failed: ExtensionFailure[]
  /** What stays of the ones taken out (the identity of their panes); absent when there is none. */
  removed?: ExtensionManifest[]
  /** The identity of the panes (of any build) of the ones in `failed` for using what is the product's; absent when there is none. */
  apart?: ExtensionManifest[]
}

/** The real path of a file of the folder `dir` (itself a real path); undefined when it does not exist or a link takes it outside. */
export async function realFileIn(dir: string, file: string): Promise<string | undefined> {
  const path = await realpath(join(dir, ...file.split('/'))).catch(() => undefined)
  if (path === undefined) return undefined
  const rel = relative(dir, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? path : undefined
}

/** Whether the content of a file is the one that was installed. */
export const isContent = (body: Uint8Array, sha256: string): boolean => createHash('sha256').update(body).digest('hex') === sha256

async function readOne(root: string, entry: InstalledEntry): Promise<InstalledExtension> {
  const { id, digest, files } = entry
  const expected = join(root, id, digest)
  const dir = await realpath(expected).catch(() => { throw new Error('a pasta instalada não existe') })
  if (relative(expected, dir) !== '') throw new Error('a pasta instalada leva para outro lugar')
  if (!Object.hasOwn(files, MANIFEST_FILE)) throw new Error(`registro sem ${MANIFEST_FILE}`)
  const paths = await Promise.all(Object.keys(files).map(async file => [file, await realFileIn(dir, file)] as const))
  for (const [file, path] of paths) if (path === undefined) throw new Error(`arquivo ausente ou fora da pasta: ${file}`)
  let text = ''
  for (const [file, path] of paths) {
    const body = await readFile(path!)
    if (!isContent(body, files[file]!)) throw new Error(`mudou desde que foi instalada (${file})`)
    if (file === MANIFEST_FILE) text = body.toString('utf8')
  }
  let data: unknown
  try { data = JSON.parse(text) } catch (e) { throw new Error(`manifest.json inválido: ${(e as Error).message}`) }
  const manifest = manifestOf(data)
  if (manifest.id !== id) throw new Error(`manifest.json inválido: o id é ${manifest.id}`)
  for (const host of manifest.hosts) if (!Object.hasOwn(files, HOST_FILE[host])) throw new Error(`falta o arquivo ${HOST_FILE[host]}`)
  return { manifest, dir, digest, files }
}

/** An extension known by its registry alone. */
const blocked = (entry: InstalledEntry, reason: string): InstalledExtension => ({ manifest: registeredManifest(entry), blocked: reason, dir: '', digest: entry.digest, files: {} })

/**
 * The installed extensions of `home`; `taken` are the ids that are not theirs to use (the catalog's). `without`: none of their
 * files is read and all of them come blocked by that reason (TETHER_NO_EXTERNAL). Without a registry there are none. Never throws.
 */
export async function readInstalledExtensions(home: string, taken: Iterable<string>, without?: string): Promise<InstalledExtensions> {
  const base = join(home, EXTENSIONS_DIR)
  try {
    const text = await readFile(join(base, INSTALLED_FILE), 'utf8')
    const { entries, failed, removed } = parseInstalled(text)
    const root = await realpath(base)
    const ids = new Set(taken)
    const product = productPaneIdentities()
    const apart: ExtensionManifest[] = []
    const own = entries.filter(entry => {
      const clash = ids.has(entry.id) ? [] : productClashes({ id: entry.id, contributes: { paneTypes: entry.paneTypes } }, product)
      if (!ids.has(entry.id) && !clash.length) return true
      failed.push({ id: entry.id, error: clash.length ? `usa o que já é de uma guia do Tether (${problemsText(clash)})` : 'este id já é de uma extensão do Tether', displayName: entry.displayName })
      apart.push(registeredManifest({ ...entry, paneTypes: [...entry.paneTypes, ...entry.formerPanes ?? []] }))
      return false
    })
    const extensions = await Promise.all(own.map(async (entry): Promise<InstalledExtension> => {
      const ext = without === undefined ? await readOne(root, entry).catch((e: unknown) => blocked(entry, (e as Error).message)) : blocked(entry, without)
      return entry.formerPanes?.length ? { ...ext, former: registeredManifest({ ...entry, paneTypes: entry.formerPanes }) } : ext
    }))
    return { extensions, failed, ...(removed ? { removed: removed.map(registeredManifest) } : {}), ...(apart.length ? { apart } : {}) }
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    return { extensions: [], failed: err.code === 'ENOENT' ? [] : [{ id: INSTALLED_FILE, error: err.message }] }
  }
}

/** Imports a host file of an installed extension into this process (app/shared/external-ext.ts externalEntries). */
export function importInstalled(ext: InstalledExtension, file: string): Promise<unknown> {
  return import(pathToFileURL(join(ext.dir, file)).href)
}
