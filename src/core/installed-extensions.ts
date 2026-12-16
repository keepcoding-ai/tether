// The installed extensions on disk, as tetherd and Electron main read them once at their start: the registry
// (app/shared/installed-extensions.ts), the sha256 of each file against it, and each extension's manifest. Nothing of an
// extension runs here. One whose files cannot be used comes back `blocked`, with the reason and the manifest the registry gives;
// one that cannot even be in the catalog is in `failed`. A start never fails for either. Asynchronous fs only (both are loops).
// An entry linked to a folder (`link`) is read where it is, as it is now: its files are summed, not checked. Here too the one
// move of the person's own folders (app/shared/user-ext.ts) into the registry, which Electron main runs before it reads it.
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { productPaneIdentities } from '../../app/shared/ext-catalog.ts'
import { EXTENSION_API, manifestOf, problemsText, productClashes, registeredManifest } from '../../app/shared/ext-manifest.ts'
import { EXTENSION_STATE_KEY, stateOf } from '../../app/shared/ext-migrations.ts'
import { HOST_FILE, type Blockable } from '../../app/shared/external-ext.ts'
import {
  EXTENSIONS_DIR, INSTALLED_FILE, isExternalId, isLinkPath, isPlainObject, LINK_DIGEST, MANIFEST_FILE, parseInstalled, readRegistry, registryText,
  type ExtensionFailure, type InstalledEntry, type RegistryContent,
} from '../../app/shared/installed-extensions.ts'
import { discoverUserExtensions, readUserExtensionsSettings, USER_EXT_ENTRIES } from '../../app/shared/user-ext.ts'
import { readExtensionsSettings, writeExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import type { Executor } from '../exec/executor.ts'
import { isNetworkPath } from './extension-install.ts'

export interface InstalledExtension extends Blockable {
  /** The real path of its folder; empty when it is blocked. */
  dir: string
  digest: string
  /** The files of the folder that count (relative path → sha256); none when it is blocked. */
  files: Readonly<Record<string, string>>
  /** The identity of the panes other builds of it declared and this one does not; absent when there is none. */
  former?: ExtensionManifest
  /** The file of a linked folder that main imports for its main.js (main.ts, main.mjs or main.js); absent for a copied one. */
  entry?: string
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

const sha256Of = (body: Uint8Array): string => createHash('sha256').update(body).digest('hex')

/**
 * The manifest.json of a person's own folder with what the registry demands and it may lack (app/shared/user-ext.ts asked only
 * id, version and displayName): it runs in main, made for this major of the API, and says what it uses.
 */
function linkedManifestData(data: unknown): unknown {
  if (!isPlainObject(data)) return data
  return {
    ...data,
    ...(data.hosts === undefined ? { hosts: ['main'] } : {}),
    ...(data.engines === undefined ? { engines: { tether: `^${EXTENSION_API.major}.0` } } : {}),
    ...(data.access === undefined ? { access: ['uma pasta sua deste computador, lida onde está'] } : {}),
  }
}

const NETWORK_LINK = 'a pasta está na rede, e uma extensão só roda de uma pasta deste computador'

/** A linked folder as it is now: its manifest and the file main imports, each summed; nothing is checked against the registry's sums. */
async function readLinked(entry: InstalledEntry): Promise<InstalledExtension> {
  const link = entry.link!
  if (isNetworkPath(link) || isNetworkPath(resolve(link))) throw new Error(NETWORK_LINK)
  const dir = await realpath(link).catch(() => { throw new Error(`a pasta ligada não existe mais (${link})`) })
  if (isNetworkPath(dir)) throw new Error(NETWORK_LINK)
  const manifestPath = await realFileIn(dir, MANIFEST_FILE)
  if (manifestPath === undefined) throw new Error(`a pasta ligada não tem ${MANIFEST_FILE}`)
  const body = await readFile(manifestPath)
  let data: unknown
  try { data = JSON.parse(body.toString('utf8')) } catch (e) { throw new Error(`manifest.json inválido: ${(e as Error).message}`) }
  const manifest = manifestOf(linkedManifestData(data))
  if (manifest.id !== entry.id) throw new Error(`manifest.json inválido: o id é ${manifest.id}`)
  if (manifest.hosts.length !== 1 || manifest.hosts[0] !== 'main') throw new Error(`uma pasta ligada só roda no main, e o manifest.json pede ${manifest.hosts.join(', ')}`)
  for (const name of USER_EXT_ENTRIES) {
    const path = await realFileIn(dir, name)
    if (path === undefined) continue
    return { manifest, dir, digest: LINK_DIGEST, entry: name, files: { [MANIFEST_FILE]: sha256Of(body), [name]: sha256Of(await readFile(path)) } }
  }
  throw new Error(`a pasta ligada não tem ${USER_EXT_ENTRIES.join(', ')}`)
}

async function readOne(root: string, entry: InstalledEntry): Promise<InstalledExtension> {
  if (entry.link !== undefined) return readLinked(entry)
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
  return import(pathToFileURL(join(ext.dir, file === HOST_FILE.main && ext.entry !== undefined ? ext.entry : file)).href)
}

// ---------- the person's own folders become linked entries ----------

export interface UserFolderMoveDeps {
  home: string
  /** Where settings.json is; its `extensions` folder is looked into unless it is the home's (a test or dev instance). */
  userDir: string
  /** The ids that are not theirs to use: the product's. */
  taken: Iterable<string>
  exec: Pick<Executor, 'run'>
  /** The whole settings.json object. */
  readFile(): Record<string, unknown>
  writeFile(file: Record<string, unknown>): void
  log(msg: string): void
  now?(): number
}

const samePath = (a: string, b: string): boolean => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)

/**
 * Each folder of the person's own extensions (`userExtensions`, app/shared/user-ext.ts) that is on and not in the registry joins it
 * as an entry linked to the folder, and goes on there: its id moves from `userExtensions.enabled` to `extensions.enabled` (it was
 * already on, so it counts as confirmed) and its remembered state from `user:<id>` to `<id>` when that has none. One whose id is
 * the product's or another's, or that the registry would not run, stays where it was, and the log says why. It happens once: the
 * first run marks the registry (`userFoldersMoved`), even with nothing to move, and from then on an id put in `userExtensions.enabled`
 * turns nothing on (code written to settings.json must not run without the person confirming it); the log names it. Answers the
 * ids that moved. Never throws.
 */
export async function moveUserFolders(deps: UserFolderMoveDeps): Promise<string[]> {
  const why = (id: string, reason: string): void => deps.log(`extensão de usuário ${id}: não passou para as de fora: ${reason}`)
  try {
    const settings = readUserExtensionsSettings(deps.readFile())
    const base = join(deps.home, EXTENSIONS_DIR)
    let reg: RegistryContent & { text?: string }
    try {
      const text = await readFile(join(base, INSTALLED_FILE), 'utf8')
      reg = { ...readRegistry(text), text }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      reg = { entries: [], removed: [], failed: [], unread: [], lossy: false }
    }
    if (reg.failed.some(f => f.id === INSTALLED_FILE)) { deps.log(`extensões de usuário: não passaram para as de fora: ${INSTALLED_FILE} não pôde ser lido`); return [] }
    if (reg.userFoldersMoved) {
      for (const id of settings.enabled) if (!reg.entries.some(e => e.id === id)) deps.log(`extensão de usuário ${id}: para ligar, confirme em Extensões`)
      return []
    }
    const active = settings.enabled.length
      ? (await discoverUserExtensions(deps.userDir, settings, { skipRoot: samePath(join(deps.userDir, EXTENSIONS_DIR), base) })).active
      : []
    const taken = new Set(deps.taken)
    const product = productPaneIdentities()
    const added: InstalledEntry[] = []
    const moved: string[] = []
    for (const c of active) {
      const { id } = c
      if (!isExternalId(id)) { why(id, 'o id precisa de letras minúsculas sem acento, números e hífen, começando por letra'); continue }
      if (taken.has(id)) { why(id, 'este id já é de uma extensão do Tether'); continue }
      const there = reg.entries.find(e => e.id === id)
      if (there?.link !== undefined && samePath(there.link, c.folder)) { moved.push(id); continue } // the registry has it: only the settings were left
      if (there || reg.unread.some(raw => isPlainObject(raw) && raw.id === id)) { why(id, 'já há uma extensão de fora com este id'); continue }
      const folder = resolve(c.folder)
      if (!isLinkPath(folder)) { why(id, `a pasta não é deste computador (${folder})`); continue }
      const at = new Date((deps.now ?? Date.now)()).toISOString()
      const draft: InstalledEntry = { id, displayName: c.displayName, hosts: ['main'], paneTypes: [], version: c.version, digest: LINK_DIGEST, source: folder, installedAt: at, files: {}, link: folder }
      let manifest: ExtensionManifest
      try { manifest = (await readLinked(draft)).manifest } catch (e) { why(id, (e as Error).message); continue }
      const clash = productClashes(manifest, product)
      if (clash.length) { why(id, `usa o que já é de uma guia do Tether (${problemsText(clash)})`); continue }
      const paneTypes = (manifest.contributes?.paneTypes ?? []).map(({ id: type, idPrefix, component, tabComponent }) => ({ id: type, idPrefix, component, tabComponent }))
      added.push({ ...draft, displayName: manifest.displayName, version: manifest.version, hosts: manifest.hosts, paneTypes })
      moved.push(id)
    }
    // Written even with nothing added: the mark is what makes this the only time.
    const ids = new Set(added.map(e => e.id))
    if (reg.text !== undefined && reg.lossy) {
      const stamp = new Date((deps.now ?? Date.now)()).toISOString().replace(/[:.]/g, '-')
      await deps.exec.run('writeTextAtomicDir', [join(base, `installed-${stamp}.bak.json`), reg.text])
    }
    const text = registryText({ entries: [...reg.entries, ...added], removed: reg.removed.filter(r => !ids.has(r.id)), unread: reg.unread, userFoldersMoved: true })
    await deps.exec.run('writeTextAtomicDir', [join(base, INSTALLED_FILE), text])
    if (moved.length) {
      const file = deps.readFile()
      const ext = readExtensionsSettings(file.extensions)
      const user = isPlainObject(file.userExtensions) ? file.userExtensions : {}
      const states = isPlainObject(file[EXTENSION_STATE_KEY]) ? file[EXTENSION_STATE_KEY] : {}
      const kept = Object.fromEntries(moved.filter(id => !Object.hasOwn(states, id) && Object.keys(stateOf(file, `user:${id}`)).length).map(id => [id, stateOf(file, `user:${id}`)]))
      deps.writeFile({
        ...file,
        extensions: writeExtensionsSettings({ ...ext, enabled: [...new Set([...ext.enabled, ...moved])], disabled: ext.disabled.filter(id => !moved.includes(id)) }),
        userExtensions: { ...user, enabled: settings.enabled.filter(id => !moved.includes(id)) },
        ...(Object.keys(kept).length ? { [EXTENSION_STATE_KEY]: { ...states, ...kept } } : {}),
      })
      deps.log(`extensões de usuário: passaram para as de fora, ligadas às suas pastas: ${moved.join(', ')}`)
    }
    return moved
  } catch (e) {
    deps.log(`extensões de usuário: não passaram para as de fora: ${(e as Error).message}`)
    return []
  }
}
