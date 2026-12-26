// The list of the extensions installed from outside, as each machine tells it to the others (`extensoes/<machine>.json` of the sync's
// synced folder): what is written there, and how what comes back is read. It says what she has and never carries what runs: no path,
// no list of files. Whoever can write in the repository can write a list, so nothing of one is taken as it is: what does not hold is
// left out, the texts become one short plain line, and an id or a name of the tether's own is not taken from it. Pure.
import { NAME_MAX, plainName, VERSION_MAX, type Elsewhere, type ElsewhereItem } from '../../app/shared/extension-install.ts'
import { isExternalId, isPlainObject, type InstalledEntry } from '../../app/shared/installed-extensions.ts'

export const OUTSIDE_DIR = 'extensoes'
/** A list over this is not read. */
export const LIST_MAX_BYTES = 256 * 1024
/** How many entries of one list, and how many lists, are read. */
export const LIST_MAX_ENTRIES = 200
export const LISTS_MAX = 20
const FORMAT = 1
const DIGEST_LETTERS = 12
/** More than a name can use; the rest is not even looked at. */
const RAW_NAME_MAX = NAME_MAX * 20

export interface OutsideEntry {
  id: string
  name: string
  /** Absent: the author's text is not one a version has. */
  version?: string
  /** The start of the sum of its files; a linked folder has none. */
  digest?: string
  on: boolean
  /** It runs from a folder of that machine, with no copy. */
  linked: boolean
}

/** What is of the tether itself: an outside list never speaks of it. */
export interface Own { ids: ReadonlySet<string>; /** As `looks` gives them. */ names: ReadonlySet<string> }

/** Two names that read the same: the case, the spaces and the full-width letters do not tell them apart. */
const looks = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/\s+/g, '')

export const ownOf = (manifests: readonly { id: string; displayName: string }[], brand: string): Own =>
  ({ ids: new Set(manifests.map((m) => m.id)), names: new Set([brand, ...manifests.map((m) => m.displayName)].map(looks)) })

/** An address or markup: no name has them. */
const NOT_A_NAME = /:\/\/|www\.|[<>]/i

/** Letters, digits and what joins them: no word of a sentence, no address. */
const VERSION = new RegExp(`^[0-9][0-9A-Za-z.+-]{0,${VERSION_MAX - 1}}$`)
const FILE = /^extensoes\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/

export const outsideFile = (machine: string): string => `${OUTSIDE_DIR}/${machine.toLowerCase()}.json`
/** Whether a path of the synced folder is the list of a machine other than `machine`. */
export const isOthersFile = (path: string, machine: string): boolean => FILE.test(path) && path !== outsideFile(machine)

/** This machine's list, field by field: a new field of the registry never goes by itself. */
export function entriesOf(installed: readonly InstalledEntry[], isOn: (id: string) => boolean, own: Own): OutsideEntry[] {
  return installed.filter((e) => !own.ids.has(e.id)).map((e): OutsideEntry => ({
    id: e.id, name: plainName(e.displayName, e.id), on: isOn(e.id), linked: e.link !== undefined,
    ...(VERSION.test(e.version) ? { version: e.version } : {}), ...(e.link === undefined ? { digest: e.digest.slice(0, DIGEST_LETTERS) } : {}),
  })).sort((a, b) => (a.id < b.id ? -1 : 1))
}

/** The same list gives the same bytes. */
export const listText = (entries: readonly OutsideEntry[]): string => `${JSON.stringify({
  extensions: entries.map(({ digest, id, linked, name, on, version }) => ({ digest, id, linked, name, on, version })), v: FORMAT,
}, null, 2)}\n`

/** What another machine's list says, as far as it holds. Never throws. */
export function readList(text: string, own: Own): OutsideEntry[] {
  if (text.length > LIST_MAX_BYTES) return []
  let file: unknown
  try { file = JSON.parse(text) } catch { return [] }
  if (!isPlainObject(file) || !Array.isArray(file.extensions)) return []
  const out = new Map<string, OutsideEntry>()
  for (const raw of (file.extensions as unknown[]).slice(0, LIST_MAX_ENTRIES)) {
    if (!isPlainObject(raw) || !isExternalId(raw.id) || own.ids.has(raw.id) || out.has(raw.id)) continue
    const { id } = raw
    const said = typeof raw.name === 'string' ? plainName(raw.name.slice(0, RAW_NAME_MAX), id) : plainName(id, id)
    out.set(id, {
      id, name: own.names.has(looks(said)) || NOT_A_NAME.test(said.normalize('NFKC')) ? plainName(id, id) : said, on: raw.on === true, linked: raw.linked === true,
      ...(typeof raw.version === 'string' && VERSION.test(raw.version) ? { version: raw.version } : {}),
    })
  }
  return [...out.values()]
}

/** The lists of the other machines as one, an extension once. */
export function joinLists(lists: readonly (readonly OutsideEntry[])[]): Elsewhere {
  const items = new Map<string, ElsewhereItem>()
  for (const e of lists.flat()) {
    const was = items.get(e.id)
    const on = e.on ? 'on' : 'off'
    if (!was) { items.set(e.id, { id: e.id, name: e.name, versions: e.version === undefined ? [] : [e.version], on }); continue }
    if (e.version !== undefined && !was.versions.includes(e.version)) was.versions.push(e.version)
    if (was.on !== on) was.on = 'some'
  }
  return { known: true, machines: lists.filter((l) => l.length > 0).length, items: [...items.values()] }
}
