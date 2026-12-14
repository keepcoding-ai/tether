// The registry of the extensions installed on this computer: `<TETHER_HOME>/extensions/installed.json`, its format and the
// names it may hold. Each extension lives in `<TETHER_HOME>/extensions/<id>/<digest>/` (manifest.json, the files of its hosts
// as ESM, style.css, images); a new version gets a folder of its own, so `digest` is also what tells one build from another.
// A field this version does not know is ignored; a change that an older tether would misread takes another `v`.
// Pure: src/core/installed-extensions.ts reads the disk.

export const EXTENSIONS_DIR = 'extensions'
export const INSTALLED_FILE = 'installed.json'
export const INSTALLED_FORMAT = 1
export const MANIFEST_FILE = 'manifest.json'

/** One installed extension, as the registry holds it. */
export interface InstalledEntry {
  id: string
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
}

export interface InstalledRegistry {
  v: typeof INSTALLED_FORMAT
  extensions: readonly InstalledEntry[]
}

/** An extension that was left out, and why (as the person reads it). */
export interface ExtensionFailure { id: string; error: string }

// The id is also a folder name and the host of an address: a letter first (a host of digits reads as a number), no `--` (punycode).
const ID = /^(?=.{1,63}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/** Names beside the ids: the lists of settings.json `extensions`, and the core's own settings node (app/shared/core-settings.ts). */
const NOT_IDS: readonly string[] = ['enabled', 'disabled', 'core']
const DIGEST = /^[a-f0-9]{16,64}$/
const SHA256 = /^[a-f0-9]{64}$/
/** What a name of a relative path never has: separators, drive and stream marks, wildcards, controls, a final dot or space (Windows drops it). */
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]|[. ]$/

export const isExternalId = (v: unknown): v is string => typeof v === 'string' && ID.test(v) && !NOT_IDS.includes(v)
export const isDigest = (v: unknown): v is string => typeof v === 'string' && DIGEST.test(v)
/** A relative path with `/` that stays under its folder by its text alone (`.` and `..` end in a dot). */
export const isFilePath = (v: string): boolean => v.length > 0 && v.length <= 512 && v.split('/').every(name => name !== '' && !BAD_NAME.test(name))

export const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function entryProblem(e: Record<string, unknown>): string | undefined {
  if (!isExternalId(e.id)) return 'id inválido no registro'
  if (!isDigest(e.digest)) return 'resumo inválido no registro'
  for (const k of ['version', 'source', 'installedAt'] as const) if (typeof e[k] !== 'string') return `registro sem ${k}`
  if (!isPlainObject(e.files)) return 'registro sem a lista de arquivos'
  for (const [path, sum] of Object.entries(e.files)) {
    if (!isFilePath(path)) return `caminho recusado: ${path}`
    if (typeof sum !== 'string' || !SHA256.test(sum)) return `sha256 inválido: ${path}`
  }
  return undefined
}

/** The registry's text: the entries whose fields hold, and what was left out. Never throws. */
export function parseInstalled(text: string): { entries: InstalledEntry[]; failed: ExtensionFailure[] } {
  const broken = (error: string): { entries: InstalledEntry[]; failed: ExtensionFailure[] } => ({ entries: [], failed: [{ id: INSTALLED_FILE, error }] })
  let file: unknown
  try { file = JSON.parse(text) } catch (e) { return broken(`não é um JSON válido: ${(e as Error).message}`) }
  if (!isPlainObject(file)) return broken('formato inesperado')
  if (file.v !== INSTALLED_FORMAT) return broken(`formato ${String(file.v)} desconhecido (este Tether lê o ${INSTALLED_FORMAT})`)
  if (!Array.isArray(file.extensions)) return broken('sem a lista de extensões')
  const entries = new Map<string, InstalledEntry>()
  const failed: ExtensionFailure[] = []
  for (const raw of file.extensions as unknown[]) {
    const e = isPlainObject(raw) ? raw : {}
    const problem = entryProblem(e) ?? (entries.has(e.id as string) ? 'aparece duas vezes no registro' : undefined)
    if (problem) failed.push({ id: typeof e.id === 'string' ? e.id : '?', error: problem })
    else entries.set(e.id as string, e as unknown as InstalledEntry)
  }
  return { entries: [...entries.values()], failed }
}
