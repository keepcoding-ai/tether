// The registry of the extensions installed on this computer: `<TETHER_HOME>/extensions/installed.json`, its format and the
// names it may hold. Each extension lives in `<TETHER_HOME>/extensions/<id>/<digest>/` (manifest.json, the files of its hosts
// as ESM, style.css, images); a new version gets a folder of its own, so `digest` is also what tells one build from another.
// A field this version does not know is ignored; a change that an older tether would misread takes another `v`.
// Pure: src/core/installed-extensions.ts reads the disk.
import type { Host, PaneTypeContribution } from '../../extensions/types.ts'
import { HOSTS } from '../../extensions/types.ts'

export const EXTENSIONS_DIR = 'extensions'
export const INSTALLED_FILE = 'installed.json'
export const INSTALLED_FORMAT = 1
export const MANIFEST_FILE = 'manifest.json'
/** The `digest` of an entry linked to a folder (`link`): it names no folder of its own. */
export const LINK_DIGEST = 'link'

/** What a saved pane is known by in layout.json. */
export type PaneIdentity = Pick<PaneTypeContribution, 'id' | 'idPrefix' | 'component' | 'tabComponent'>

/**
 * One installed extension, as the registry holds it. Its name, hosts and pane identities are copied from the manifest: they
 * stand for it when its files cannot be used (ext-manifest.ts registeredManifest).
 */
export interface InstalledEntry {
  id: string
  displayName: string
  hosts: readonly Host[]
  paneTypes: readonly PaneIdentity[]
  /** The manifest's version when it was installed. */
  version: string
  /** The name of its folder under `<id>/`: the start of a sha256 of its content, in hex. */
  digest: string
  /** Where it was copied from. */
  source: string
  /** ISO 8601. */
  installedAt: string
  /** Every file of the folder: its relative path, with `/`, and the sha256 of its content in hex. A file that is not here is never served. */
  files: Readonly<Record<string, string>>
  /** The panes its other builds declared and this one does not: each saved one keeps its place in the layout. Absent: none. */
  formerPanes?: readonly PaneIdentity[]
  /** The build this one took the place of, with its folder still on disk. It has no `previous` of its own. */
  previous?: InstalledEntry
  /**
   * A folder of this computer read where it is, with no copy: its absolute path. Such an entry has `digest` LINK_DIGEST (no
   * folder under `<id>/`), `source` the same folder, and its files are read and summed at each start (src/core/installed-extensions.ts).
   */
  link?: string
}

/** What stays of an extension that was taken out: who its saved panes are (of any build), so each keeps its place in the layout. */
export interface RemovedEntry extends Pick<InstalledEntry, 'id' | 'displayName' | 'version' | 'hosts' | 'paneTypes'> {
  /** ISO 8601. */
  removedAt: string
}

export interface InstalledRegistry {
  v: typeof INSTALLED_FORMAT
  extensions: readonly InstalledEntry[]
  removed?: readonly RemovedEntry[]
}

/** An extension that was left out, and why (as the person reads it). */
export interface ExtensionFailure { id: string; error: string; displayName?: string }

// The id is also a folder name and the host of an address: a letter first (a host of digits reads as a number), no `--` (punycode).
const ID = /^(?=.{1,63}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/** Names beside the ids: the lists of settings.json `extensions`, and the core's own settings node (app/shared/core-settings.ts). */
const NOT_IDS: readonly string[] = ['enabled', 'disabled', 'core']
const DIGEST = /^[a-f0-9]{16,64}$/
const SHA256 = /^[a-f0-9]{64}$/
/** What a name of a relative path never has: separators, drive and stream marks, wildcards, controls, a final dot or space (Windows drops it). */
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]|[. ]$/

/** The names Windows keeps for devices: a file or folder of one of them, with any extension, cannot be made there. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/

/** Whether Windows keeps this name (one part of a path) for a device: what comes before the first dot, without the spaces that end it, in any case. */
export const isReservedName = (name: string): boolean => DEVICE_NAME.test(name.split('.')[0]!.replace(/ +$/, '').toLowerCase())

/** The first part of a relative path (with `/`) that is a reserved name; undefined when there is none. */
export const reservedPart = (path: string): string | undefined => path.split('/').find(isReservedName)

/** Why a path with a reserved part is refused, as the person reads it (empty when it has none). */
export const reservedPartText = (path: string): string => {
  const part = reservedPart(path)
  return part === undefined ? '' : `"${part}" é um nome reservado do Windows`
}

export const isExternalId = (v: unknown): v is string => typeof v === 'string' && ID.test(v) && !NOT_IDS.includes(v) && !isReservedName(v)

/** Why `v` is not an id, as the person reads it. */
export const idProblemText = (v: unknown): string => typeof v === 'string' && ID.test(v) && isReservedName(v)
  ? `"${v}" é um nome reservado do Windows: escolha outro`
  : 'use letras minúsculas sem acento, números e hífen, começando por letra'

/**
 * The names the core's own pane kinds use (app/renderer/core-pane-layouts.ts: id, component, tab and prefix without its colon),
 * and those of the product's panes that an extension from outside would most likely pick: none of them is its to use. The
 * panes of every other product extension are read from the catalog (ext-catalog.ts productPaneIdentities).
 */
export const CORE_PANE_NAMES: readonly string[] = ['empty', 'empty-tab', 'extensions', 'extensions-tab', 'issue', 'settings', 'slot-tab', 'terminal', 'web']
export const isDigest = (v: unknown): v is string => typeof v === 'string' && DIGEST.test(v)
/** The folder of a linked entry: an absolute path of this computer (a drive or a root), never one of the network (two separators). */
export const isLinkPath = (v: unknown): v is string => typeof v === 'string' && v.length <= 1024 && /^(?:[a-zA-Z]:[\\/]|\/(?!\/))/.test(v) && !/[\u0000-\u001f]/.test(v)
/** A relative path with `/` that stays under its folder by its text alone (`.` and `..` end in a dot). */
export const isFilePath = (v: string): boolean => v.length > 0 && v.length <= 512 && v.split('/').every(name => name !== '' && !BAD_NAME.test(name) && !isReservedName(name))

export const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export const isHosts = (v: unknown): v is readonly Host[] => Array.isArray(v) && v.length > 0 && v.every(h => HOSTS.includes(h as Host)) && new Set(v).size === v.length

/** What is wrong with a pane's identity, which must say whose it is: it decides which saved panes of layout.json are this extension's. */
export function paneIdentityProblem(ext: string, t: Record<string, unknown>): { field: keyof PaneIdentity; cause: string } | undefined {
  const own = new RegExp(`^${ext}(?:-[a-z0-9]+)*$`)
  for (const field of ['id', 'component', 'tabComponent'] as const) {
    const v = t[field]
    if (typeof v !== 'string' || !own.test(v)) return { field, cause: `precisa ser "${ext}" ou começar por "${ext}-"` }
  }
  const prefix = t.idPrefix
  if (typeof prefix !== 'string' || !prefix.endsWith(':') || !own.test(prefix.slice(0, -1))) return { field: 'idPrefix', cause: `precisa ser "${ext}:" ou "${ext}-…:"` }
  return undefined
}

/**
 * The panes of `before` that `declared` does not answer for, each once. A saved pane finds its type by the prefix of its id and
 * its content by the component, so both have to be the same; the type's id may repeat.
 */
export function formerPanesOf(declared: readonly PaneIdentity[], before: readonly PaneIdentity[]): PaneIdentity[] {
  const out: PaneIdentity[] = []
  for (const p of before) if (![...declared, ...out].some(o => o.idPrefix === p.idPrefix && o.component === p.component)) out.push(p)
  return out
}

/** What is wrong with a list of pane identities. */
function panesProblem(ext: string, panes: unknown): string | undefined {
  if (!Array.isArray(panes) || !panes.every(isPlainObject)) return 'registro sem a lista de guias'
  for (const t of panes) {
    const problem = paneIdentityProblem(ext, t)
    if (problem) return `guia inválida no registro: ${problem.field} ${problem.cause}`
  }
  return undefined
}

/** What is wrong with the fields an entry and what stays of a removed one share. */
function identityProblem(e: Record<string, unknown>): string | undefined {
  if (!isExternalId(e.id)) return 'id inválido no registro'
  for (const k of ['version', 'displayName'] as const) if (typeof e[k] !== 'string') return `registro sem ${k}`
  if (!isHosts(e.hosts)) return 'registro sem os lugares onde ela roda'
  return panesProblem(e.id, e.paneTypes)
}

function entryProblem(e: Record<string, unknown>): string | undefined {
  const problem = identityProblem(e)
  if (problem) return problem
  if (e.link !== undefined) {
    if (!isLinkPath(e.link)) return 'pasta ligada inválida no registro'
    if (e.digest !== LINK_DIGEST) return 'resumo inválido no registro'
  } else if (!isDigest(e.digest)) return 'resumo inválido no registro'
  for (const k of ['source', 'installedAt'] as const) if (typeof e[k] !== 'string') return `registro sem ${k}`
  if (!isPlainObject(e.files)) return 'registro sem a lista de arquivos'
  for (const [path, sum] of Object.entries(e.files)) {
    if (!isFilePath(path)) return `caminho recusado: ${path}${reservedPart(path) === undefined ? '' : ` (${reservedPartText(path)})`}`
    if (typeof sum !== 'string' || !SHA256.test(sum)) return `sha256 inválido: ${path}`
  }
  return undefined
}

/** The entry with no `previous`. */
export function withoutPrevious(e: InstalledEntry): InstalledEntry {
  const { previous: _previous, ...own } = e
  return own
}

/** The registry's content, for who writes it back. */
export interface RegistryContent {
  entries: InstalledEntry[]
  removed: RemovedEntry[]
  failed: ExtensionFailure[]
  /** The items of `extensions` that did not hold, as they are: they go back to the file (`registryText`). */
  unread: unknown[]
  /** Something of the file would be lost when it is written back: the original has to be kept first. */
  lossy: boolean
  /**
   * The person's own folders already went through their one move to this registry (src/core/installed-extensions.ts
   * moveUserFolders): an id put in `userExtensions.enabled` afterwards turns nothing on. Absent in a registry from before it.
   */
  userFoldersMoved?: true
}

const KNOWN_FIELDS: readonly string[] = ['v', 'extensions', 'removed', 'userFoldersMoved']

/** Everything the registry's text says. Never throws. */
export function readRegistry(text: string): RegistryContent {
  const broken = (error: string): RegistryContent => ({ entries: [], removed: [], failed: [{ id: INSTALLED_FILE, error }], unread: [], lossy: true })
  let file: unknown
  try { file = JSON.parse(text) } catch (e) { return broken(`não é um JSON válido: ${(e as Error).message}`) }
  if (!isPlainObject(file)) return broken('formato inesperado')
  if (file.v !== INSTALLED_FORMAT) return broken(`formato ${String(file.v)} desconhecido (este Tether lê o ${INSTALLED_FORMAT})`)
  if (!Array.isArray(file.extensions)) return broken('sem a lista de extensões')
  let lossy = Object.keys(file).some(k => !KNOWN_FIELDS.includes(k)) || (file.userFoldersMoved !== undefined && file.userFoldersMoved !== true)
  const entries = new Map<string, InstalledEntry>()
  const failed: ExtensionFailure[] = []
  const unread: unknown[] = []
  for (const raw of file.extensions as unknown[]) {
    const e = isPlainObject(raw) ? raw : {}
    const problem = entryProblem(e) ?? (entries.has(e.id as string) ? 'aparece duas vezes no registro' : undefined)
    if (problem) {
      failed.push({ id: typeof e.id === 'string' ? e.id : '?', error: problem, ...(typeof e.displayName === 'string' ? { displayName: e.displayName } : {}) })
      unread.push(raw)
      continue
    }
    let entry = e as unknown as InstalledEntry
    if (e.previous !== undefined) {
      const p = e.previous
      const holds = isPlainObject(p) && entryProblem(p) === undefined && p.id === e.id && p.digest !== e.digest
      if (!holds) lossy = true
      entry = { ...withoutPrevious(entry), ...(holds ? { previous: withoutPrevious(p as unknown as InstalledEntry) } : {}) }
    }
    if (e.formerPanes !== undefined && panesProblem(entry.id, e.formerPanes)) {
      lossy = true
      const { formerPanes: _formerPanes, ...own } = entry
      entry = own
    }
    entries.set(entry.id, entry)
  }
  const removed = new Map<string, RemovedEntry>()
  if (file.removed !== undefined && !Array.isArray(file.removed)) lossy = true
  for (const raw of Array.isArray(file.removed) ? file.removed as unknown[] : []) {
    if (!isPlainObject(raw) || identityProblem(raw) || typeof raw.removedAt !== 'string' || removed.has(raw.id as string)) lossy = true
    else if (!entries.has(raw.id as string)) removed.set(raw.id as string, raw as unknown as RemovedEntry)
  }
  return { entries: [...entries.values()], removed: [...removed.values()], failed, unread, lossy, ...(file.userFoldersMoved === true ? { userFoldersMoved: true as const } : {}) }
}

/** The registry's text; whoever writes it back passes `userFoldersMoved` as it read it, so the one move stays done. */
export function registryText({ entries, removed, unread, userFoldersMoved }: Pick<RegistryContent, 'entries' | 'removed' | 'unread' | 'userFoldersMoved'>): string {
  return JSON.stringify({ v: INSTALLED_FORMAT, extensions: [...entries, ...unread], ...(removed.length ? { removed } : {}), ...(userFoldersMoved ? { userFoldersMoved } : {}) }, null, 2)
}

/** The registry's text: the entries whose fields hold, what stays of the removed ones, and what was left out. Never throws. */
export function parseInstalled(text: string): { entries: InstalledEntry[]; failed: ExtensionFailure[]; removed?: RemovedEntry[] } {
  const { entries, failed, removed } = readRegistry(text)
  return { entries, failed, ...(removed.length ? { removed } : {}) }
}
