// Sync engine: ties the working files (through injected ports), the four codecs, the persistent folder and the
// provider. It knows no Electron and no daemon; the wiring to the app is the caller's.
//   - exportAll writes this machine's projection into the folder, one file per entity (<collection>/<id>.json).
//   - importAll reads the folder, runs the imports against the working files and hands the ports only what changed.
//   - sync = export -> pull -> (import when the pull changed something) -> push, retrying a `behind` push.
//   - the first sync of a machine is pull -> export -> import -> push when the repository has content: only what the person made
//     here goes in, never what the app creates by itself (first-meeting.ts). Until its import ends, the machine never synced.
// The engine keeps a `base` in <home>: the hash of each entity of this machine's projection as of the last sync. An
// entity is written only when the local projection moved away from the base (or its file is missing), and deleted only
// when it was in the base and left the projection. So what this machine never had (a slot whose place is pending here,
// an entity a newer version wrote) and what an import could not fully restore (an unmapped place) is never
// overwritten or deleted by this machine, and a sync with nothing new writes nothing.
import { manifests } from '../../../extensions/index.manifests.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, readRegistry } from '../../../app/shared/installed-extensions.ts'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { writeAtomicSync } from '../../exec/atomic-write.ts'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { SlotMeta } from '../event.ts'
import type { Profile } from '../profile.ts'
import { addArrivals, parseArrivals, type SyncedArrivals } from '../synced-arrivals.ts'
import { SYNC_TRASH_DIR } from '../storage/areas.ts'
import { createEntityStore, serializeEntity } from '../storage/entity-store.ts'
import { exportHabits, HABITS_COLLECTION, importHabits, type HabitMode, type HabitsWork } from './codecs/habits.ts'
import { exportLayout, importLayout, type DeskIds, type LayoutCodecOpts, type LayoutJson } from './codecs/layout.ts'
import { exportProfiles, importProfiles, type LocalNames } from './codecs/profiles.ts'
import { exportSettings, importSettings } from './codecs/settings.ts'
import { exportSlots, importSlots } from './codecs/slots.ts'
import { isUntouchedDesk, meet } from './first-meeting.ts'
import { ensureRing, systemKeyStore, type KeyStore } from './keystore.ts'
import { reconcileKeyring, type KeyringStatus } from './keyring.ts'
import { holdsHome, isPlaceName, placeRootFor, readPlaceMap, writePlaceMap, type PlaceMap } from './places.ts'
import { SyncError, type ConnectResult, type ProviderStatus, type PullConflict, type PullResult, type SyncErrorCode, type SyncProvider } from './provider.ts'
import { findClear, hasSealed, openEntity, sealEntity, SealUnavailable, SEALED_COLLECTIONS, type KeyRing, type LockedField } from './seal.ts'

/** collection → id → value */
export type SyncEntities = Record<string, Record<string, unknown>>

/** The working files as the app has them. */
export interface Working {
  profiles: Profile[]
  /** layout.json (v4). Any other shape: the arrangement is left alone (neither exported nor imported). */
  layout: LayoutJson
  /** Every SlotMeta of the machine; only the slots on a desk travel. */
  slots: SlotMeta[]
  settings: Record<string, unknown>
  /** The parsed keybindings.json; undefined when there is none. */
  keybindings: unknown
  /** desk-habits.json by local desk id. Absent: the habits are neither exported nor imported. */
  habits?: HabitsWork
}

/** What an import changed. Only the keys that changed are present; an empty plan is never sent. */
export interface ApplyPlan {
  /** The whole new profiles list (the persistent rules the set and the order). */
  profiles?: Profile[]
  /** The whole new layout.json. */
  layout?: LayoutJson
  /** Slots to create (with their local cwd) and to rename (`name: undefined` clears the name). */
  slots?: { create: SlotMeta[]; rename: { slotId: string; name: string | undefined }[]; labels?: { slotId: string; labels: string[] }[] }
  /** The whole new settings.json. */
  settings?: Record<string, unknown>
  /** The whole new keybindings.json (present only when it changed). */
  keybindings?: unknown
  /** The desks whose habit changed (local desk id → the whole new habit); the others stay as they are. */
  habits?: HabitsWork
}

export interface SyncPorts {
  read(): Promise<Working>
  /** Writes what the plan carries. The engine never calls it with an empty plan. */
  apply(plan: ApplyPlan): Promise<void>
  /** The profiles the app creates by itself on this machine (default: none): untouched, they do not go into a repository that has content. */
  factoryProfiles?(): Profile[]
}

export interface SyncEngineOpts extends LayoutCodecOpts {
  /** Extra dotted settings paths that stay on the machine (added to the codec's defaults). */
  localSettings?: readonly string[]
  /** The ids of the product's extensions (default: the catalog's manifests): never "from outside", whatever a registry says. */
  productExtensions?: readonly string[]
  /** Who is from outside on this machine (default: read from the registry of installed extensions, once per operation). */
  isOutside?: (id: string) => boolean
}

const PRODUCT_EXTENSION_IDS: readonly string[] = manifests.map((m) => m.id)

/**
 * Who is an extension from outside here: an id of the registry (<home>/extensions/installed.json: installed, removed, or
 * failed to read but with an id) that is not the product's. A registry that exists but cannot be read or understood makes every
 * id that is not the product's count as outside; no registry, none. Read only, never throws.
 */
export function outsideExtensions(home: string, productIds: readonly string[] = PRODUCT_EXTENSION_IDS): (id: string) => boolean {
  const product = new Set(productIds)
  let text: string
  try { text = readFileSync(join(home, EXTENSIONS_DIR, INSTALLED_FILE), 'utf8') } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? () => false : (id) => !product.has(id)
  }
  const reg = readRegistry(text)
  if (reg.failed.some((f) => f.id === INSTALLED_FILE)) return (id) => !product.has(id)
  const ids = new Set([...reg.entries.map((e) => e.id), ...reg.removed.map((e) => e.id), ...reg.failed.map((f) => f.id)])
  return (id) => ids.has(id) && !product.has(id)
}

export interface SyncEngineDeps {
  /** The persistent folder (the provider's working tree). */
  dir: string
  /** Where the machine-local maps and the engine state live. */
  home: string
  provider: SyncProvider
  ports: SyncPorts
  opts?: SyncEngineOpts
  /** Where the key of the sealed fields lives (default: the system's store for `home`, see keystore.ts). */
  keys?: KeyStore
  /**
   * Told what a pull changed in the extensions' folders, conflicts included, right after it and before the push. What it was
   * told counts as handed over once it resolves; when it rejects the sync goes on and the next one tells it again, with
   * whatever else arrived. So the same path may come twice, and none is lost. Absent: nothing is kept.
   */
  onArrived?: (arrived: SyncedArrivals) => Promise<void>
}

export interface Applied { profiles: boolean; layout: boolean; slots: boolean; settings: boolean; keybindings: boolean; habits: boolean }

export interface ExportReport {
  /** Entity files written or rewritten (`<collection>/<id>`). */
  written: string[]
  /** Entity files removed. */
  removed: string[]
  /** What a codec refused to export (`profiles/<id>`, `desks/<id>`, `slots/<id>`, `layout`). */
  skipped: string[]
  /** Absolute machine paths still found in exported entities (JSON paths). */
  leaks: string[]
  /** Pads that stayed on the machine because they hold a path (`<deskId>/<padId>`). */
  localPads: string[]
  /** Desks (local ids) with a habit folder that stayed on the machine because it is not an absolute path. */
  localHabits: string[]
  /** Entities not written because a field had to go sealed and there was no key (they stay as the folder has them). */
  held: string[]
  /** What the person should know about the key (no key store, a weaker store); never the key. */
  warnings: string[]
  /** Slots that were waiting (EngineState.waiting) and exist now: the app must refresh their panes, whatever else was applied. */
  born: string[]
}

export interface ImportReport {
  applied: Applied
  /** As in ExportReport: the waiting slots this import created. */
  born: string[]
  /** Slots not created here because their place has no folder on this machine. */
  pending: { slotId: string; place: string }[]
  /** Env names a profile needs that this machine does not have, by profile id. */
  missingEnv: Record<string, string[]>
  /** Places that arrived with no folder on this machine. */
  unmappedPlaces: string[]
  /** Entities of the folder that could not be read or were refused (`<collection>/<id>`). */
  skipped: string[]
  /** Local ids of the desks that arrived / left. */
  arrivedDesks: string[]
  removedDesks: string[]
  /** Sealed fields this machine could not open: `no-key` (sealed under a key it does not have) or `bad` (failed the check). */
  locked: LockedField[]
}

export interface SyncReport extends ExportReport, ImportReport {
  /** Present on `connect()`. */
  connect?: ConnectResult
  /** Paths ('/' separators) the pulls changed in the folder. */
  pulled: string[]
  conflicts: PullConflict[]
  pushed: boolean
  /** The remote kept moving: the last push was still `behind` after the retries. */
  behind: boolean
  /** The push had no time for everything: the rest goes in the next sync. */
  more?: true
  /** Files of the folder too big for the remote (PushResult.tooBig): they stay on this machine alone. */
  tooBig?: string[]
  /** The ring of the sync passphrase in the folder against this machine's (keyring.ts reconcileKeyring); never a key. */
  keyring?: KeyringStatus
}

/** Why a slot of the folder does not exist here yet: its place has no folder on this machine, or its args are still sealed. */
export type WaitingFor = { place: string; rel: string } | { locked: true }

/** A folder the person gave to a waiting pane that cannot be used; the message is hers to read. Nothing was changed. */
export class FolderRefused extends Error {
  readonly code: 'not-waiting' | 'locked' | 'no-folder' | 'home' | 'not-inside'
  constructor(code: FolderRefused['code'], message: string) { super(message); this.code = code }
}

export interface SyncEngine {
  exportAll(): Promise<ExportReport>
  importAll(): Promise<ImportReport>
  /**
   * The person says which folder of this machine is the one the waiting slot lives in: its place gets that folder and every
   * slot that waited for the place is created. No network: what changed goes out in the next sync. Throws FolderRefused.
   */
  giveFolder(slotId: string, folder: string): Promise<ExportReport & ImportReport>
  sync(): Promise<SyncReport>
  connect(): Promise<SyncReport>
  status(): Promise<ProviderStatus>
  disconnect(): Promise<void>
}

/** The collections the codecs own; nothing else in the folder is ever touched. */
export const OWNED_COLLECTIONS: readonly string[] = ['profiles', 'profiles.meta', 'desks', 'layout', 'slots', HABITS_COLLECTION, 'settings']
const LAYOUT_COLLECTIONS = ['desks', 'layout', 'slots', HABITS_COLLECTION] // the slots that travel come from the desks
export const BEHIND_RETRIES = 3
export const DESK_IDS_FILE = 'desk-ids.json'
export const STATE_FILE = 'sync-state.json'
/** The base entry of an entity held back for want of a key: never equal to a hash, so the next export tries again. */
const HELD = 'held'

type Obj = Record<string, unknown>
const isObject = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
const same = (a: unknown, b: unknown): boolean => serializeEntity(a ?? null) === serializeEntity(b ?? null)
const uniqSorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort()

function writeJsonAtomic(file: string, value: unknown): void {
  const text = serializeEntity(value)
  try { if (readFileSync(file, 'utf8') === text) return } catch { /* absent */ }
  writeAtomicSync(`${file}.${process.pid}.tmp`, file, text)
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

interface EngineState {
  base: Record<string, string>
  needsImport: boolean
  /**
   * Slots of the folder that could not be created here yet (their place has no folder, or their args are still locked), sorted.
   * Their panes are on the desks without a slot, and the app must not take them for orphans (app/main/layout-file.ts reads this).
   */
  waiting: string[]
  /** What each one of `waiting` waits for, by slot id (the pane says it, and `giveFolder` maps it). */
  waitingFor: Record<string, WaitingFor>
  /** Profiles renamed on this machine only, because their shared name was taken here: the export sends the shared one. */
  localNames: LocalNames
  /** What pulls changed in the extensions' folders and `onArrived` has not taken yet. */
  arrived?: SyncedArrivals | undefined
  /** A pull began and its result was not recorded: what it changed, if anything, is unknown. */
  pulling?: boolean
}

/** The provider fails with these before it merges anything, unless the error says `merging` (a git that hung there is `timeout` too). */
const BEFORE_MERGE: ReadonlySet<SyncErrorCode> = new Set(['git-missing', 'auth', 'network', 'guard', 'timeout'])

/** The profiles under their shared names. One the person renamed since goes out with the new name. */
function withSharedNames(profiles: Profile[], names: LocalNames): Profile[] {
  return profiles.map((p) => {
    const n = Object.hasOwn(names, p.id) ? names[p.id] : undefined
    return n && n.to === p.name ? { ...p, name: n.from } : p
  })
}

function readState(home: string): EngineState {
  const doc = readJson(join(home, STATE_FILE))
  const base: Record<string, string> = {}
  if (isObject(doc) && isObject(doc.base)) for (const [k, v] of Object.entries(doc.base)) if (typeof v === 'string') base[k] = v
  const waiting = isObject(doc) && Array.isArray(doc.waiting) ? doc.waiting.filter((x): x is string => typeof x === 'string') : []
  const waitingFor: Record<string, WaitingFor> = {}
  const reasons = isObject(doc) && isObject(doc.waitingFor) ? doc.waitingFor : {}
  for (const id of waiting) {
    const r = Object.hasOwn(reasons, id) ? reasons[id] : undefined
    if (!isObject(r)) continue
    if (r.locked === true) waitingFor[id] = { locked: true }
    else if (isPlaceName(r.place) && typeof r.rel === 'string') waitingFor[id] = { place: r.place, rel: r.rel }
  }
  // A state of an older tether has no reasons: the next sync imports again and learns them.
  const unexplained = waiting.some((id) => !waitingFor[id])
  const localNames: LocalNames = {}
  if (isObject(doc) && isObject(doc.localNames)) {
    for (const [id, n] of Object.entries(doc.localNames)) if (isObject(n) && typeof n.from === 'string' && typeof n.to === 'string') localNames[id] = { from: n.from, to: n.to }
  }
  const arrived = isObject(doc) ? parseArrivals(doc.arrived) : undefined
  return { base, needsImport: unexplained || (isObject(doc) && doc.needsImport === true), waiting, waitingFor, localNames, arrived, pulling: isObject(doc) && doc.pulling === true }
}

function writeState(home: string, s: EngineState): void {
  mkdirSync(home, { recursive: true })
  const waitingFor = Object.fromEntries(s.waiting.flatMap((id) => (s.waitingFor[id] ? [[id, s.waitingFor[id]]] : [])))
  writeJsonAtomic(join(home, STATE_FILE), { v: 1, base: s.base, ...(s.needsImport ? { needsImport: true } : {}), ...(s.waiting.length > 0 ? { waiting: s.waiting, waitingFor } : {}), ...(Object.keys(s.localNames).length > 0 ? { localNames: s.localNames } : {}), ...(s.arrived ? { arrived: s.arrived } : {}), ...(s.pulling ? { pulling: true } : {}) })
}

/** The next sync imports the folder even when the pull brings nothing (keys arrived: what was locked may open now). */
export function requestImport(home: string): void {
  const s = readState(home)
  if (!s.needsImport) writeState(home, { ...s, needsImport: true })
}

export function readDeskIds(home: string): DeskIds {
  const doc = readJson(join(home, DESK_IDS_FILE))
  const out: DeskIds = {}
  if (isObject(doc) && isObject(doc.ids)) for (const [k, v] of Object.entries(doc.ids)) if (typeof v === 'string') out[k] = v
  return out
}

function writeDeskIds(home: string, ids: DeskIds): void {
  mkdirSync(home, { recursive: true })
  writeJsonAtomic(join(home, DESK_IDS_FILE), { v: 1, ids })
}

/** Slot ids of the terminal panes of the exported desks (panes whose params carry a string `slotId`). */
export function slotsOnDesks(desks: Record<string, unknown> | undefined): Set<string> {
  const out = new Set<string>()
  for (const desk of Object.values(desks ?? {})) {
    if (!isObject(desk) || !isObject(desk.frames) || !isObject(desk.frames.views)) continue
    for (const view of Object.values(desk.frames.views)) {
      if (!isObject(view) || !isObject(view.panels)) continue
      for (const panel of Object.values(view.panels)) {
        if (isObject(panel) && isObject(panel.params) && typeof panel.params.slotId === 'string') out.add(panel.params.slotId)
      }
    }
  }
  return out
}

interface Projection {
  entities: SyncEntities
  /** Collections the projection speaks for; the others are left as they are. */
  covered: Set<string>
  places: PlaceMap
  ids: DeskIds
  skipped: string[]
  leaks: string[]
  localPads: string[]
  localHabits: string[]
}

/** This machine's working files as entities (the four exports), with the maps they grew. */
function project(work: Working, places: PlaceMap, ids: DeskIds, localNames: LocalNames, opts: SyncEngineOpts): Projection {
  const p = exportProfiles(withSharedNames(work.profiles, localNames), places, opts)
  const slotNames = Object.fromEntries(work.slots.flatMap((m) => (m.name === undefined ? [] : [[m.slotId, m.name]])))
  const l = exportLayout(work.layout, p.map, ids, { ...opts, slotNames })
  const layoutOk = !l.skipped.includes('layout')
  const entities: SyncEntities = { ...p.entities }
  let localHabits: string[] = []
  const skipped = p.skipped.map((id) => `profiles/${id}`)
  const leaks: string[] = [...l.leaks]
  let map = l.map
  if (layoutOk) {
    Object.assign(entities, l.entities)
    const s = exportSlots(work.slots, slotsOnDesks(l.entities.desks), map, opts)
    map = s.map
    Object.assign(entities, s.entities)
    skipped.push(...s.skipped.map((id) => `slots/${id}`))
    leaks.push(...s.leaks)
    if (work.habits) {
      const h = exportHabits(work.habits, l.ids, map, opts)
      map = h.map
      Object.assign(entities, h.entities)
      localHabits = h.localFolders
    }
  }
  skipped.push(...l.skipped)
  const st = exportSettings(work.settings, work.keybindings, opts.localSettings, opts.isOutside)
  Object.assign(entities, st.entities)
  leaks.push(...st.leaks)
  const covered = new Set(OWNED_COLLECTIONS.filter((c) => (layoutOk || !LAYOUT_COLLECTIONS.includes(c)) && (c !== HABITS_COLLECTION || work.habits !== undefined)))
  return { entities, covered, places: map, ids: layoutOk ? l.ids : ids, skipped, leaks, localPads: l.localPads, localHabits }
}

/** The base this projection stands for; collections it does not cover keep their old entries. */
function baseOf(proj: Projection, old: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {}
  for (const [k, v] of Object.entries(old)) if (!proj.covered.has(k.slice(0, k.lastIndexOf('/')))) base[k] = v
  for (const [collection, byId] of Object.entries(proj.entities)) {
    for (const [id, value] of Object.entries(byId)) base[`${collection}/${id}`] = sha(serializeEntity(value))
  }
  return base
}

const noneApplied = (): Applied => ({ profiles: false, layout: false, slots: false, settings: false, keybindings: false, habits: false })

export function createSyncEngine(deps: SyncEngineDeps): SyncEngine {
  const { dir, home, provider, ports } = deps
  const backing = deps.keys ?? systemKeyStore(home)
  // The store read at most once per cycle (on Windows each read is a PowerShell process): what is saved is what is read next.
  let memo: { ring: KeyRing | undefined } | undefined
  const keys: KeyStore = {
    where: backing.where,
    warning: () => backing.warning(),
    async load() { memo ??= { ring: await backing.load() }; return memo.ring },
    async save(r) { await backing.save(r); memo = { ring: r } },
  }
  const opts: SyncEngineOpts = deps.opts ?? {}
  const store = createEntityStore(dir)
  const encode = (name: string): string => name.replaceAll(':', '%3A') // as the entity store names files
  const fileOf = (collection: string, id: string): string => join(dir, ...collection.split('/').map(encode), `${encode(id)}.json`)

  function persistMaps(proj: Projection): void {
    writePlaceMap(home, proj.places)
    writeDeskIds(home, proj.ids)
  }

  // The key ring, read once per cycle; created only when a field has to go sealed.
  let ring: KeyRing | undefined
  let ringRead = false
  let ringError: string | undefined
  const warnings = new Set<string>()
  const forgetRing = (): void => { ring = undefined; ringRead = false; ringError = undefined }
  /** Another process (the passphrase, a pairing) may have changed the store since the last operation: read it again. */
  const reread = (): void => { memo = undefined; forgetRing() }
  async function loadRing(): Promise<KeyRing | undefined> {
    if (ringRead) return ring
    ringRead = true
    try { ring = await keys.load() } catch (e) { ringError = (e as Error).message }
    const w = keys.warning(); if (w) warnings.add(w)
    return ring
  }
  async function sealingRing(): Promise<KeyRing | undefined> {
    await loadRing()
    if (ring || ringError) return ring
    try { ring = await ensureRing(keys) } catch (e) { ringError = (e as Error).message }
    const w = keys.warning(); if (w) warnings.add(w)
    return ring
  }

  /** The entity as it goes to the folder (sealed), or undefined when it needs a key this machine cannot get. */
  async function sealed(collection: string, value: unknown, prev: unknown): Promise<unknown> {
    if (!SEALED_COLLECTIONS.includes(collection)) return value
    const r = findClear(collection, value).length > 0 ? await sealingRing() : undefined // nothing in clear: nothing to seal or compare
    try { return sealEntity(collection, value, r, prev) } catch (e) {
      if (!(e instanceof SealUnavailable)) throw e
      warnings.add(`campos que vão cifrados ficaram nesta máquina: ${ringError ?? 'não há chave de sincronização'} (guardada em ${keys.where})`)
      return undefined
    }
  }

  const parse = (text: string | undefined): unknown => { if (text === undefined) return undefined; try { return JSON.parse(text) } catch { return undefined } }

  /** This operation's options: who is from outside is read once. */
  const operation = (): SyncEngineOpts => ({ ...opts, isOutside: opts.isOutside ?? outsideExtensions(home, opts.productExtensions) })

  /** No sync ever ended here: nothing in the base but what was held back. */
  const neverSynced = (): boolean => Object.values(readState(home).base).every((v) => v === HELD)

  /** What this machine puts into the folder a repository just filled (first-meeting.ts); what lost a clash goes to the trash. */
  async function meetFolder(work: Working, proj: Projection, opts: SyncEngineOpts): Promise<{ entities: SyncEntities; conflicts: PullConflict[] }> {
    const folder = await readFolder()
    const habits = proj.entities[HABITS_COLLECTION] ?? {}
    const desks = (Array.isArray(work.layout.desks) ? work.layout.desks : []) as { id: string }[]
    const freshDesks = new Set(desks.filter(isUntouchedDesk).map((d) => proj.ids[d.id]).filter((uid): uid is string => uid !== undefined && !Object.hasOwn(habits, uid)))
    const factory = exportProfiles(ports.factoryProfiles?.() ?? [], proj.places, opts).entities['profiles']!
    const met = meet(proj.entities, folder.entities, { unreadable: folder.skipped, freshDesks, factory })
    const stamp = new Date().toISOString().replace(/:/g, '')
    const conflicts = met.clashes.map(({ collection, id, mine }): PullConflict => {
      const file = join(home, SYNC_TRASH_DIR, stamp, ...relative(dir, fileOf(collection, id)).split(sep))
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, serializeEntity(mine))
      return { path: relative(dir, fileOf(collection, id)).split(sep).join('/'), trashed: true }
    })
    return { entities: met.write, conflicts }
  }

  /** `meeting`: the folder holds a repository this machine never synced with. The base waits for the import: cut short, it meets again. */
  async function exportNow(meeting = false): Promise<ExportReport & { conflicts: PullConflict[] }> {
    const opts = operation()
    const work = await ports.read()
    const state = readState(home)
    const proj = project(work, readPlaceMap(home), readDeskIds(home), state.localNames, opts)
    persistMaps(proj) // before the files: a uid minted for a desk must not be minted again
    const written: string[] = []
    const removed: string[] = []
    const held: string[] = []
    const fresh = new Set<string>()
    const { entities, conflicts } = meeting ? await meetFolder(work, proj, opts) : { entities: proj.entities, conflicts: [] }
    for (const [collection, byId] of Object.entries(entities)) {
      for (const [id, value] of Object.entries(byId)) {
        const key = `${collection}/${id}`
        fresh.add(key)
        let onDisk: string | undefined
        try { onDisk = readFileSync(fileOf(collection, id), 'utf8') } catch { /* absent */ }
        if (onDisk !== undefined && state.base[key] === sha(serializeEntity(value))) {
          // Unchanged here since the last sync: the folder's version stands. One written in clear (by an older tether, or
          // brought by a pull) is sealed where it is, with its own content.
          const disk = parse(onDisk)
          if (findClear(collection, disk).length === 0) continue
          const out = await sealed(collection, disk, disk)
          if (out === undefined) continue
          store.set(collection, id, out)
          written.push(key)
          continue
        }
        const out = await sealed(collection, value, parse(onDisk))
        if (out === undefined) { held.push(key); continue }
        if (onDisk === serializeEntity(out)) continue
        store.set(collection, id, out)
        written.push(key)
      }
    }
    if (!meeting) for (const key of Object.keys(state.base)) {
      const collection = key.slice(0, key.lastIndexOf('/'))
      if (fresh.has(key) || !proj.covered.has(collection) || !OWNED_COLLECTIONS.includes(collection)) continue
      if (store.delete(collection, key.slice(collection.length + 1))) removed.push(key)
    }
    const base = meeting ? {} : baseOf(proj, state.base)
    for (const key of held) base[key] = HELD
    const existing = new Set(work.slots.map((m) => m.slotId))
    // A local name the person changed is over: choosing that same text later is a name like any other.
    const localNames = Object.fromEntries(Object.entries(state.localNames).filter(([id, n]) => work.profiles.some((p) => p.id === id && p.name === n.to)))
    writeState(home, { ...state, base, localNames, waiting: state.waiting.filter((id) => !existing.has(id)) })
    return { conflicts, written: written.sort(), removed: removed.sort(), skipped: proj.skipped, leaks: proj.leaks, localPads: proj.localPads, localHabits: proj.localHabits, held: held.sort(), warnings: [...warnings], born: state.waiting.filter((id) => existing.has(id)) }
  }

  /** The folder's entities, the sealed fields opened (or locked, see seal.ts openEntity). */
  async function readFolder(): Promise<{ entities: SyncEntities; skipped: string[]; locked: LockedField[]; lockedArgs: { collection: string; id: string }[] }> {
    const entities: SyncEntities = {}
    const skipped: string[] = []
    const locked: LockedField[] = []
    const lockedArgs: { collection: string; id: string }[] = []
    for (const collection of OWNED_COLLECTIONS) {
      const byId: Record<string, unknown> = {}
      for (const id of store.list(collection)) {
        let value: unknown
        try { value = store.get(collection, id) } catch { value = undefined } // a file name the store refuses
        if (value === undefined) { skipped.push(`${collection}/${id}`); continue }
        if (hasSealed(collection, value)) {
          const opened = openEntity(collection, id, value, await loadRing())
          value = opened.value
          locked.push(...opened.locked)
          if (collection !== 'desks' && opened.locked.length > 0) lockedArgs.push({ collection, id })
        }
        byId[id] = value
      }
      entities[collection] = byId
    }
    return { entities, skipped, locked, lockedArgs }
  }

  async function importNow(): Promise<ImportReport> {
    const opts = operation()
    const { entities, skipped: unreadable, locked, lockedArgs } = await readFolder()
    const work = await ports.read()
    // A profile or slot whose args this machine cannot open: the one it already has keeps its own args (so its next export
    // changes nothing and the folder's copy stands); one it does not have stays out until the key arrives.
    const lockedOut: string[] = []
    for (const { collection, id } of lockedArgs) {
      const byId = entities[collection]!
      const mine = collection === 'profiles' ? work.profiles.find((p) => p.id === id) : work.slots.find((m) => m.slotId === id)
      if (mine && isObject(byId[id])) (byId[id] as Obj).args = [...mine.args]
      else {
        delete byId[id]
        if (collection === 'slots') lockedOut.push(id)
      }
    }
    const places = readPlaceMap(home)
    const ids = readDeskIds(home)
    // What was held back for want of a key is newer here than in the folder, or not there at all: this machine's version stands
    // (else the import would take it for removed elsewhere), until an export can send it.
    const before = readState(home)
    const heldKeys = Object.keys(before.base).filter((key) => before.base[key] === HELD)
    if (heldKeys.length > 0) {
      const mine = project(work, places, ids, before.localNames, opts).entities
      for (const key of heldKeys) {
        const collection = key.slice(0, key.lastIndexOf('/'))
        const id = key.slice(collection.length + 1)
        if (Object.hasOwn(mine[collection] ?? {}, id)) (entities[collection] ??= {})[id] = mine[collection]![id]
      }
    }
    const pr = importProfiles(entities, work.profiles, places, opts)
    const layoutOk = isObject(work.layout) && work.layout.v === 4
    const lr = layoutOk ? importLayout(entities, work.layout, places, ids, opts) : undefined
    const sr = importSlots(entities, work.slots, places, opts)
    // A settings/keybindings entity whose local projection no longer matches the base was edited after the last
    // export: the folder copy is older, so it must not overwrite it. Keep the local value and leave the old base
    // entry in place, so the next export sees the difference and sends it.
    const baseBefore = before.base
    const localProj = exportSettings(work.settings, work.keybindings, opts.localSettings, opts.isOutside).entities['settings'] ?? {}
    const keepLocal = ['settings', 'keybindings'].filter((id) => {
      const old = baseBefore[`settings/${id}`]
      return old !== undefined && id in localProj && old !== sha(serializeEntity(localProj[id]))
    })
    const folderSettings = { ...(entities['settings'] ?? {}) }
    for (const id of keepLocal) delete folderSettings[id]
    const se = importSettings({ ...entities, settings: folderSettings }, { settings: work.settings, keybindings: work.keybindings }, opts.localSettings, opts.isOutside)

    // A desk's habit edited here after the last export is newer than the folder's copy: it stays (and goes out next export).
    // One this machine never synced is merged with the incoming one; any other takes the incoming one.
    const modes = new Map<string, HabitMode>()
    if (work.habits) {
      const localHabitProj = exportHabits(work.habits, ids, places, opts).entities[HABITS_COLLECTION] ?? {}
      for (const uid of new Set(Object.values(ids))) {
        const old = baseBefore[`${HABITS_COLLECTION}/${uid}`]
        const mine = localHabitProj[uid]
        modes.set(uid, old === undefined ? (mine === undefined ? 'replace' : 'merge') : mine !== undefined && old !== sha(serializeEntity(mine)) ? 'keep' : 'replace')
      }
    }
    const hr = work.habits && lr ? importHabits(entities, work.habits, lr.ids, places, modes, opts) : work.habits ? importHabits(entities, work.habits, ids, places, modes, opts) : undefined

    const plan: ApplyPlan = {}
    if (!same(pr.profiles, work.profiles)) plan.profiles = pr.profiles
    if (lr && !same(lr.layout, work.layout)) plan.layout = lr.layout
    if (sr.create.length > 0 || sr.rename.length > 0 || sr.labels.length > 0) plan.slots = { create: sr.create, rename: sr.rename, labels: sr.labels }
    if (hr && Object.keys(hr.habits).length > 0) plan.habits = hr.habits
    if (se.changed.settings) plan.settings = se.settings
    if (se.changed.keybindings) plan.keybindings = se.keybindings
    const waitingBefore = new Set(before.waiting)
    const waiting = uniqSorted([...sr.pending.map((p) => p.slotId), ...lockedOut])
    const waitingFor: Record<string, WaitingFor> = {}
    for (const p of sr.pending) waitingFor[p.slotId] = { place: p.place, rel: (entities['slots']![p.slotId] as { cwd: { rel: string } }).cwd.rel }
    for (const id of lockedOut) waitingFor[id] = { locked: true }
    if (Object.keys(plan).length > 0) {
      // Before the desks land: an import cut short must not leave their panes looking like orphans.
      // The local names too: cut short, the next export must already know them.
      writeState(home, { ...before, waiting: uniqSorted([...before.waiting, ...waiting]), waitingFor: { ...before.waitingFor, ...waitingFor }, localNames: { ...before.localNames, ...pr.localNames } })
      await ports.apply(plan)
    }

    // The working files as they are now, by construction: the base becomes their projection.
    const renames = new Map(sr.rename.map((r) => [r.slotId, r.name]))
    const relabels = new Map(sr.labels.map((r) => [r.slotId, r.labels]))
    const slots = work.slots.map((old) => {
      const labels = relabels.get(old.slotId)
      const m = labels ? { ...old, labels } : old
      if (!renames.has(m.slotId)) return m
      const { name: _old, ...rest } = m
      const name = renames.get(m.slotId)
      return name === undefined ? rest : { ...rest, name }
    })
    const next: Working = {
      profiles: plan.profiles ?? work.profiles,
      layout: plan.layout ?? work.layout,
      slots: [...slots, ...sr.create],
      settings: plan.settings ?? work.settings,
      keybindings: se.changed.keybindings ? se.keybindings : work.keybindings,
      ...(work.habits ? { habits: { ...work.habits, ...plan.habits } } : {}),
    }
    const state = readState(home)
    const proj = project(next, places, lr ? lr.ids : ids, pr.localNames, opts)
    persistMaps(proj)
    const newBase = baseOf(proj, state.base)
    for (const id of keepLocal) newBase[`settings/${id}`] = baseBefore[`settings/${id}`]!
    for (const [uid, mode] of modes) if (mode === 'keep') newBase[`${HABITS_COLLECTION}/${uid}`] = baseBefore[`${HABITS_COLLECTION}/${uid}`]!
    for (const [key, v] of Object.entries(baseBefore)) if (v === HELD && Object.hasOwn(newBase, key)) newBase[key] = HELD // still to be sent
    // Locked only because the key store did not answer: the next sync looks again, even with nothing new in the folder.
    writeState(home, { ...state, base: newBase, needsImport: locked.length > 0 && ringError !== undefined, waiting, waitingFor, localNames: pr.localNames })

    const skipped = [...unreadable, ...(hr?.skipped ?? []).map((id) => `${HABITS_COLLECTION}/${id}`), ...pr.skipped.map((id) => `profiles/${id}`), ...(lr?.skipped ?? []), ...sr.skipped.map((id) => `slots/${id}`)]
    if (!layoutOk) skipped.push('layout')
    return {
      applied: {
        profiles: plan.profiles !== undefined,
        layout: plan.layout !== undefined,
        slots: plan.slots !== undefined,
        settings: plan.settings !== undefined,
        keybindings: se.changed.keybindings,
        habits: plan.habits !== undefined,
      },
      born: sr.create.map((m) => m.slotId).filter((id) => waitingBefore.has(id)),
      pending: sr.pending,
      missingEnv: pr.missingEnv,
      unmappedPlaces: uniqSorted([...pr.unmappedPlaces, ...(lr?.unmappedPlaces ?? []), ...(hr?.unmappedPlaces ?? [])]),
      skipped: uniqSorted(skipped),
      arrivedDesks: lr?.arrived ?? [],
      removedDesks: lr?.removed ?? [],
      locked,
    }
  }

  const isDir = (path: string): boolean => { try { return statSync(path).isDirectory() } catch { return false } }

  async function giveFolderNow(slotId: string, folder: string): Promise<ExportReport & ImportReport> {
    reread()
    const reason = readState(home).waitingFor[slotId]
    if (!reason) throw new FolderRefused('not-waiting', 'esta guia não espera mais uma pasta; sincronize de novo')
    if ('locked' in reason) throw new FolderRefused('locked', 'esta guia espera a senha da sincronização, não uma pasta')
    if (!isAbsolute(folder) || !isDir(folder)) throw new FolderRefused('no-folder', 'a pasta escolhida não existe')
    const root = placeRootFor(folder, reason.rel, isDir, opts)
    if (root === undefined) throw new FolderRefused('not-inside', `a pasta escolhida não tem "${reason.rel}" dentro: escolha a pasta que é "${reason.place}" nesta máquina, ou a própria "${reason.rel}"`)
    if (holdsHome(root, opts)) throw new FolderRefused('home', 'essa é a sua pasta pessoal inteira (ou uma acima dela): escolha uma pasta dentro dela, ou fora')
    // The export goes first, with the map as it was: a folder already used here under another name (inside the home, say) must
    // not have its entities rewritten under this place. The import then takes the new map into the base.
    const { conflicts: _none, ...ex } = await exportNow()
    writePlaceMap(home, { ...readPlaceMap(home), [reason.place]: root })
    requestImport(home) // an import cut short is done by the next sync
    const im = await importNow()
    return { ...ex, ...im, skipped: uniqSorted([...ex.skipped, ...im.skipped]), born: uniqSorted([...ex.born, ...im.born]) }
  }

  async function cycle(connecting: boolean): Promise<SyncReport> {
    reread()
    const report: SyncReport = {
      pulled: [], conflicts: [], pushed: false, behind: false,
      written: [], removed: [], skipped: [], leaks: [], localPads: [], localHabits: [], held: [], warnings: [], born: [],
      applied: noneApplied(), pending: [], missingEnv: {}, unmappedPlaces: [], arrivedDesks: [], removedDesks: [], locked: [],
    }
    /** Every pull goes through here: what it changed in the extensions' folders is in the state before anything else happens. */
    const pull = async (): Promise<PullResult> => {
      const before = readState(home)
      if (!before.pulling) writeState(home, { ...before, pulling: true })
      let r: PullResult
      try { r = await provider.pull() } catch (e) {
        // Nothing was merged: the mark goes, unless an earlier pull left it.
        if (!before.pulling && e instanceof SyncError && BEFORE_MERGE.has(e.code) && !e.merging) writeState(home, before)
        throw e
      }
      // An earlier pull was cut short: it may have merged anything, so the folder is imported and every extension reads its own again.
      const arrived = !deps.onArrived ? undefined : before.pulling ? 'all' : addArrivals(before.arrived, [...r.changed, ...r.conflicts.map((c) => c.path)])
      writeState(home, { ...before, arrived, pulling: false, needsImport: before.needsImport || before.pulling === true })
      if (arrived) {
        try {
          await deps.onArrived?.(arrived)
          writeState(home, { ...readState(home), arrived: undefined })
        } catch { /* it stays in the state: the next sync tells it again */ }
      }
      return r
    }

    if (connecting) report.connect = await provider.connect()
    // A machine that never synced looks at the repository first: what is there decides what of this machine goes in.
    let meeting = false
    if (neverSynced() && !report.connect?.remoteEmpty) {
      const r = await pull()
      report.pulled = r.changed
      report.conflicts.push(...r.conflicts)
      meeting = OWNED_COLLECTIONS.some((c) => store.list(c).length > 0)
      if (meeting) requestImport(home) // an import cut short is done by the next sync
    }
    const { conflicts, ...exported } = await exportNow(meeting) // before any import: the local desks must be in the folder first
    Object.assign(report, exported)
    report.conflicts.push(...conflicts)

    let imported = false
    const importInto = async (): Promise<void> => {
      const im = await importNow()
      imported = true
      for (const k of Object.keys(im.applied) as (keyof Applied)[]) report.applied[k] ||= im.applied[k]
      report.born = uniqSorted([...report.born, ...im.born])
      report.pending = im.pending
      report.missingEnv = im.missingEnv
      report.unmappedPlaces = im.unmappedPlaces
      report.skipped = uniqSorted([...report.skipped, ...im.skipped])
      report.arrivedDesks.push(...im.arrivedDesks)
      report.removedDesks.push(...im.removedDesks)
      report.locked = im.locked
    }

    // The folder's ring of the passphrase and this machine's, kept together (keys that arrived open what they sealed).
    const keyring = async (): Promise<void> => {
      const k = await reconcileKeyring(dir, keys)
      report.keyring = report.keyring ? { ...k, gained: report.keyring.gained + k.gained, sent: report.keyring.sent + k.sent } : k
      if (k.message) warnings.add(k.message)
      if (k.gained === 0) return
      forgetRing()
      requestImport(home)
      await importInto()
    }

    const pullAndImport = async (): Promise<void> => {
      const r = await pull()
      report.pulled = uniqSorted([...report.pulled, ...r.changed])
      report.conflicts.push(...r.conflicts)
      const state = readState(home)
      if (r.changed.length > 0 || r.conflicts.length > 0 || state.needsImport) {
        if (!state.needsImport) writeState(home, { ...state, needsImport: true }) // survives a failed apply: the next sync imports again
        await importInto()
      }
      await keyring()
    }

    if (meeting) {
      await importInto()
      await keyring()
    } else await pullAndImport()
    // No import in this cycle: the slots that wait still do, and the report says so.
    if (!imported) report.pending = Object.entries(readState(home).waitingFor).flatMap(([slotId, w]) => ('place' in w ? [{ slotId, place: w.place }] : []))
    let push = await provider.push()
    for (let tries = 0; !push.pushed && push.reason === 'behind' && tries < BEHIND_RETRIES; tries++) {
      await pullAndImport()
      push = await provider.push()
    }
    report.pushed = push.pushed
    report.behind = !push.pushed && push.reason === 'behind'
    if (push.more) report.more = true
    if (push.tooBig) report.tooBig = push.tooBig
    report.warnings = [...warnings]
    return report
  }

  // One operation at a time. A sync asked while another waits to start joins it; one asked while a sync runs gets
  // a single follow-up shared by every caller that comes before it starts.
  let chain: Promise<unknown> = Promise.resolve()
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn)
    chain = run.catch(() => undefined)
    return run
  }
  let waitingSync: Promise<SyncReport> | undefined

  return {
    exportAll: () => serial(async () => { reread(); const { conflicts: _none, ...ex } = await exportNow(); return ex }),
    giveFolder: (slotId, folder) => serial(() => giveFolderNow(slotId, folder)),
    importAll: () => serial(() => { reread(); return importNow() }),
    sync(): Promise<SyncReport> {
      if (waitingSync) return waitingSync
      const run = serial(() => {
        waitingSync = undefined
        return cycle(false)
      })
      waitingSync = run
      return run
    },
    connect: () => serial(() => cycle(true)),
    status: () => provider.status(),
    disconnect: () => serial(() => provider.disconnect()),
  }
}
