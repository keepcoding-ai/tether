// Sync engine: ties the working files (through injected ports), the four codecs, the persistent folder and the
// provider. It knows no Electron and no daemon; the wiring to the app is the caller's.
//   - exportAll writes this machine's projection into the folder, one file per entity (<collection>/<id>.json).
//   - importAll reads the folder, runs the imports against the working files and hands the ports only what changed.
//   - sync = export -> pull -> (import when the pull changed something) -> push, retrying a `behind` push.
// The engine keeps a `base` in <home>: the hash of each entity of this machine's projection as of the last sync. An
// entity is written only when the local projection moved away from the base (or its file is missing), and deleted only
// when it was in the base and left the projection. So what this machine never had (a slot whose place is pending here,
// an entity a newer version wrote) and what an import could not fully restore (an unmapped place) is never
// overwritten or deleted by this machine, and a sync with nothing new writes nothing.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Label } from '../../../extensions/efforts/rules.ts'
import type { SlotMeta } from '../event.ts'
import type { Profile } from '../profile.ts'
import { createEntityStore, serializeEntity } from '../storage/entity-store.ts'
import { ACTIVITY_COLLECTION, EFFORTS_COLLECTION, exportEfforts, importEfforts, LABELS_COLLECTION, type AttachmentFact, type EffortsImport, type EffortsWork, type PlannedEffort } from './codecs/efforts.ts'
import { exportHabits, HABITS_COLLECTION, importHabits, type HabitMode, type HabitsWork } from './codecs/habits.ts'
import { exportLayout, importLayout, type DeskIds, type LayoutCodecOpts, type LayoutJson } from './codecs/layout.ts'
import { exportProfiles, importProfiles } from './codecs/profiles.ts'
import { exportSettings, importSettings } from './codecs/settings.ts'
import { exportSlots, importSlots } from './codecs/slots.ts'
import { readPlaceMap, writePlaceMap, type PlaceMap } from './places.ts'
import type { ConnectResult, ProviderStatus, PullConflict, SyncProvider } from './provider.ts'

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
  /** The efforts' record (efforts, activity, decisions, labels). Absent: the efforts are neither exported nor imported. */
  efforts?: EffortsWork
}

/** What an import changed. Only the keys that changed are present; an empty plan is never sent. */
export interface ApplyPlan {
  /** The whole new profiles list (the persistent rules the set and the order). */
  profiles?: Profile[]
  /** The whole new layout.json. */
  layout?: LayoutJson
  /** Slots to create (with their local cwd) and to rename (`name: undefined` clears the name). */
  slots?: { create: SlotMeta[]; rename: { slotId: string; name: string | undefined }[] }
  /** The whole new settings.json. */
  settings?: Record<string, unknown>
  /** The whole new keybindings.json (present only when it changed). */
  keybindings?: unknown
  /** The desks whose habit changed (local desk id → the whole new habit); the others stay as they are. */
  habits?: HabitsWork
  /** The efforts that changed (each whole, with the conflicting bodies to keep) and the whole new label list when it changed. */
  efforts?: { efforts: Record<string, PlannedEffort>; labels?: Label[] }
}

export interface SyncPorts {
  read(): Promise<Working>
  /** Writes what the plan carries. The engine never calls it with an empty plan. */
  apply(plan: ApplyPlan): Promise<void>
}

export interface SyncEngineOpts extends LayoutCodecOpts {
  /** Extra dotted settings paths that stay on the machine (added to the codec's defaults). */
  localSettings?: readonly string[]
}

export interface SyncEngineDeps {
  /** The persistent folder (the provider's working tree). */
  dir: string
  /** Where the machine-local maps and the engine state live. */
  home: string
  provider: SyncProvider
  ports: SyncPorts
  opts?: SyncEngineOpts
}

export interface Applied { profiles: boolean; layout: boolean; slots: boolean; settings: boolean; keybindings: boolean; habits: boolean
  /** Present only when the ports hold efforts. */
  efforts?: boolean }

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
}

export interface ImportReport {
  applied: Applied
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
  /** Entities (`<collection>/<id>`) the import merged into something the folder does not have: they went out again. Present when any. */
  reexport?: string[]
  /** Efforts whose body lost a conflict: the losing text is in the effort's folder. Present when any. */
  bodyConflicts?: string[]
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
}

export interface SyncEngine {
  exportAll(): Promise<ExportReport>
  importAll(): Promise<ImportReport>
  sync(): Promise<SyncReport>
  connect(): Promise<SyncReport>
  status(): Promise<ProviderStatus>
  disconnect(): Promise<void>
}

/** The collections the codecs own; nothing else in the folder is ever touched. */
export const OWNED_COLLECTIONS: readonly string[] = ['profiles', 'profiles.meta', 'desks', 'layout', 'slots', HABITS_COLLECTION, 'settings', EFFORTS_COLLECTION, ACTIVITY_COLLECTION, LABELS_COLLECTION]
/** An effort never leaves the folder because it is missing here (a hand edit can hide it); only labels are deleted. */
const NEVER_DELETED: readonly string[] = [EFFORTS_COLLECTION, ACTIVITY_COLLECTION]
const EFFORT_COLLECTIONS: readonly string[] = [EFFORTS_COLLECTION, ACTIVITY_COLLECTION, LABELS_COLLECTION]
/** A base entry no projection hashes to: the entity goes out again at the next export. */
const RESEND = 'resend'
const LAYOUT_COLLECTIONS = ['desks', 'layout', 'slots', HABITS_COLLECTION] // the slots that travel come from the desks
export const BEHIND_RETRIES = 3
export const DESK_IDS_FILE = 'desk-ids.json'
export const STATE_FILE = 'sync-state.json'

type Obj = Record<string, unknown>
const isObject = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
const same = (a: unknown, b: unknown): boolean => serializeEntity(a ?? null) === serializeEntity(b ?? null)
const uniqSorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort()

function writeJsonAtomic(file: string, value: unknown): void {
  const text = serializeEntity(value)
  try { if (readFileSync(file, 'utf8') === text) return } catch { /* absent */ }
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}

interface EngineState { base: Record<string, string>; needsImport: boolean }

function readState(home: string): EngineState {
  const doc = readJson(join(home, STATE_FILE))
  const base: Record<string, string> = {}
  if (isObject(doc) && isObject(doc.base)) for (const [k, v] of Object.entries(doc.base)) if (typeof v === 'string') base[k] = v
  return { base, needsImport: isObject(doc) && doc.needsImport === true }
}

function writeState(home: string, s: EngineState): void {
  mkdirSync(home, { recursive: true })
  writeJsonAtomic(join(home, STATE_FILE), { v: 1, base: s.base, ...(s.needsImport ? { needsImport: true } : {}) })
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
function project(work: Working, places: PlaceMap, ids: DeskIds, opts: SyncEngineOpts, inherit: Readonly<Record<string, readonly AttachmentFact[]>> = {}): Projection {
  const p = exportProfiles(work.profiles, places, opts)
  const l = exportLayout(work.layout, p.map, ids, opts)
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
  const finalIds = layoutOk ? l.ids : ids
  if (work.efforts) {
    const ef = exportEfforts(work.efforts, finalIds, inherit)
    Object.assign(entities, ef.entities)
    skipped.push(...ef.skipped)
  }
  const st = exportSettings(work.settings, work.keybindings, opts.localSettings)
  Object.assign(entities, st.entities)
  leaks.push(...st.leaks)
  const covered = new Set(OWNED_COLLECTIONS.filter((c) => (layoutOk || !LAYOUT_COLLECTIONS.includes(c)) && (c !== HABITS_COLLECTION || work.habits !== undefined) && (!EFFORT_COLLECTIONS.includes(c) || work.efforts !== undefined)))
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

/** The efforts as the working files are after the plan was applied. */
function nextEfforts(now: EffortsWork, plan: ApplyPlan['efforts']): EffortsWork {
  if (!plan) return now
  const efforts = { ...now.efforts }
  for (const [id, w] of Object.entries(plan.efforts)) efforts[id] = { effort: w.effort, body: w.body, decisions: w.decisions, activity: w.activity, attachments: w.attachments }
  return { efforts, labels: plan.labels ?? now.labels }
}

const noneApplied = (): Applied => ({ profiles: false, layout: false, slots: false, settings: false, keybindings: false, habits: false })

export function createSyncEngine(deps: SyncEngineDeps): SyncEngine {
  const { dir, home, provider, ports } = deps
  const opts: SyncEngineOpts = deps.opts ?? {}
  const store = createEntityStore(dir)
  const encode = (name: string): string => name.replaceAll(':', '%3A') // as the entity store names files
  const fileOf = (collection: string, id: string): string => join(dir, ...collection.split('/').map(encode), `${encode(id)}.json`)

  function persistMaps(proj: Projection): void {
    writePlaceMap(home, proj.places)
    writeDeskIds(home, proj.ids)
  }

  /** The attachments' manifest each effort already has in the folder: a name that is not on this machine stays in it. */
  function folderFacts(work: Working): Record<string, AttachmentFact[]> {
    const out: Record<string, AttachmentFact[]> = {}
    if (!work.efforts) return out
    for (const id of store.list(EFFORTS_COLLECTION)) {
      let value: unknown
      try { value = store.get(EFFORTS_COLLECTION, id) } catch { continue }
      if (isObject(value) && Array.isArray(value.attachments)) out[id] = value.attachments as AttachmentFact[]
    }
    return out
  }

  async function exportNow(): Promise<ExportReport> {
    const work = await ports.read()
    const state = readState(home)
    const proj = project(work, readPlaceMap(home), readDeskIds(home), opts, folderFacts(work))
    persistMaps(proj) // before the files: a uid minted for a desk must not be minted again
    const written: string[] = []
    const removed: string[] = []
    const fresh = new Set<string>()
    for (const [collection, byId] of Object.entries(proj.entities)) {
      for (const [id, value] of Object.entries(byId)) {
        const key = `${collection}/${id}`
        fresh.add(key)
        const text = serializeEntity(value)
        let onDisk: string | undefined
        try { onDisk = readFileSync(fileOf(collection, id), 'utf8') } catch { /* absent */ }
        if (onDisk === text) continue
        if (onDisk !== undefined && state.base[key] === sha(text)) continue // unchanged here since the last sync: the folder's version stands
        store.set(collection, id, value)
        written.push(key)
      }
    }
    for (const key of Object.keys(state.base)) {
      const collection = key.slice(0, key.lastIndexOf('/'))
      if (fresh.has(key) || !proj.covered.has(collection) || !OWNED_COLLECTIONS.includes(collection) || NEVER_DELETED.includes(collection)) continue
      if (store.delete(collection, key.slice(collection.length + 1))) removed.push(key)
    }
    writeState(home, { ...state, base: baseOf(proj, state.base) })
    return { written: written.sort(), removed: removed.sort(), skipped: proj.skipped, leaks: proj.leaks, localPads: proj.localPads, localHabits: proj.localHabits }
  }

  function readFolder(): { entities: SyncEntities; skipped: string[] } {
    const entities: SyncEntities = {}
    const skipped: string[] = []
    for (const collection of OWNED_COLLECTIONS) {
      const byId: Record<string, unknown> = {}
      for (const id of store.list(collection)) {
        let value: unknown
        try { value = store.get(collection, id) } catch { value = undefined } // a file name the store refuses
        if (value === undefined) skipped.push(`${collection}/${id}`)
        else byId[id] = value
      }
      entities[collection] = byId
    }
    return { entities, skipped }
  }

  async function importNow(conflicted: readonly string[] = []): Promise<ImportReport> {
    const { entities, skipped: unreadable } = readFolder()
    const work = await ports.read()
    const places = readPlaceMap(home)
    const ids = readDeskIds(home)
    const pr = importProfiles(entities, work.profiles, places, opts)
    const layoutOk = isObject(work.layout) && work.layout.v === 4
    const lr = layoutOk ? importLayout(entities, work.layout, places, ids, opts) : undefined
    const sr = importSlots(entities, work.slots, places, opts)
    // A settings/keybindings entity whose local projection no longer matches the base was edited after the last
    // export: the folder copy is older, so it must not overwrite it. Keep the local value and leave the old base
    // entry in place, so the next export sees the difference and sends it.
    const baseBefore = readState(home).base
    const localProj = exportSettings(work.settings, work.keybindings, opts.localSettings).entities['settings'] ?? {}
    const keepLocal = ['settings', 'keybindings'].filter((id) => {
      const old = baseBefore[`settings/${id}`]
      return old !== undefined && id in localProj && old !== sha(serializeEntity(localProj[id]))
    })
    const folderSettings = { ...(entities['settings'] ?? {}) }
    for (const id of keepLocal) delete folderSettings[id]
    const se = importSettings({ ...entities, settings: folderSettings }, { settings: work.settings, keybindings: work.keybindings }, opts.localSettings)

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

    // The efforts are merged, never replaced: what the folder has and what is here both count (see codecs/efforts.ts).
    let er: EffortsImport | undefined
    const keepLabels = new Set<string>()
    if (work.efforts) {
      const knownLabels = new Set<string>()
      const prefix = `${LABELS_COLLECTION}/`
      for (const k of Object.keys(baseBefore)) if (k.startsWith(prefix)) knownLabels.add(k.slice(prefix.length))
      const localLabels = exportEfforts(work.efforts, lr ? lr.ids : ids).entities[LABELS_COLLECTION] ?? {}
      for (const [id, value] of Object.entries(localLabels)) {
        const old = baseBefore[`${prefix}${id}`]
        if (conflicted.includes(`${prefix}${id}.json`) || (old !== undefined && old !== sha(serializeEntity(value)))) keepLabels.add(id)
      }
      er = importEfforts(entities, work.efforts, { ids: lr ? lr.ids : ids, map: places, knownLabels, keepLabels }, opts)
    }

    const plan: ApplyPlan = {}
    if (!same(pr.profiles, work.profiles)) plan.profiles = pr.profiles
    if (lr && !same(lr.layout, work.layout)) plan.layout = lr.layout
    if (sr.create.length > 0 || sr.rename.length > 0) plan.slots = { create: sr.create, rename: sr.rename }
    if (hr && Object.keys(hr.habits).length > 0) plan.habits = hr.habits
    if (se.changed.settings) plan.settings = se.settings
    if (se.changed.keybindings) plan.keybindings = se.keybindings
    if (er && (Object.keys(er.efforts).length > 0 || er.labels)) plan.efforts = { efforts: er.efforts, ...(er.labels ? { labels: er.labels } : {}) }
    if (Object.keys(plan).length > 0) await ports.apply(plan)

    // The working files as they are now, by construction: the base becomes their projection.
    const renames = new Map(sr.rename.map((r) => [r.slotId, r.name]))
    const slots = work.slots.map((m) => {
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
      ...(work.efforts ? { efforts: nextEfforts(work.efforts, plan.efforts) } : {}),
    }
    const state = readState(home)
    const proj = project(next, places, lr ? lr.ids : ids, opts, folderFacts(next))
    persistMaps(proj)
    const newBase = baseOf(proj, state.base)
    for (const id of keepLocal) newBase[`settings/${id}`] = baseBefore[`settings/${id}`]!
    for (const [uid, mode] of modes) if (mode === 'keep') newBase[`${HABITS_COLLECTION}/${uid}`] = baseBefore[`${HABITS_COLLECTION}/${uid}`]!
    for (const key of er?.reexport ?? []) newBase[key] = RESEND
    writeState(home, { base: newBase, needsImport: false })

    const skipped = [...unreadable, ...(hr?.skipped ?? []).map((id) => `${HABITS_COLLECTION}/${id}`), ...pr.skipped.map((id) => `profiles/${id}`), ...(lr?.skipped ?? []), ...sr.skipped.map((id) => `slots/${id}`), ...(er?.skipped ?? [])]
    if (!layoutOk) skipped.push('layout')
    return {
      applied: {
        profiles: plan.profiles !== undefined,
        layout: plan.layout !== undefined,
        slots: plan.slots !== undefined,
        settings: plan.settings !== undefined,
        keybindings: se.changed.keybindings,
        habits: plan.habits !== undefined,
        ...(work.efforts ? { efforts: plan.efforts !== undefined } : {}),
      },
      pending: sr.pending,
      missingEnv: pr.missingEnv,
      unmappedPlaces: uniqSorted([...pr.unmappedPlaces, ...(lr?.unmappedPlaces ?? []), ...(hr?.unmappedPlaces ?? []), ...(er?.unmappedPlaces ?? [])]),
      skipped: uniqSorted(skipped),
      arrivedDesks: lr?.arrived ?? [],
      removedDesks: lr?.removed ?? [],
      ...(er && er.reexport.length > 0 ? { reexport: er.reexport } : {}),
      ...(er && er.bodyConflicts.length > 0 ? { bodyConflicts: er.bodyConflicts } : {}),
    }
  }

  async function cycle(connecting: boolean): Promise<SyncReport> {
    const report: SyncReport = {
      pulled: [], conflicts: [], pushed: false, behind: false,
      written: [], removed: [], skipped: [], leaks: [], localPads: [], localHabits: [],
      applied: noneApplied(), pending: [], missingEnv: {}, unmappedPlaces: [], arrivedDesks: [], removedDesks: [],
    }
    if (connecting) report.connect = await provider.connect()
    Object.assign(report, await exportNow()) // before any import: the local desks must be in the folder first

    const pullAndImport = async (): Promise<void> => {
      const r = await provider.pull()
      report.pulled = uniqSorted([...report.pulled, ...r.changed])
      report.conflicts.push(...r.conflicts)
      const state = readState(home)
      if (r.changed.length === 0 && r.conflicts.length === 0 && !state.needsImport) return
      if (!state.needsImport) writeState(home, { ...state, needsImport: true }) // survives a failed apply: the next sync imports again
      const im = await importNow(r.conflicts.map((c) => c.path))
      for (const k of Object.keys(im.applied) as (keyof Applied)[]) report.applied[k] = (report.applied[k] ?? false) || (im.applied[k] ?? false)
      report.pending = im.pending
      report.missingEnv = im.missingEnv
      report.unmappedPlaces = im.unmappedPlaces
      report.skipped = uniqSorted([...report.skipped, ...im.skipped])
      report.arrivedDesks.push(...im.arrivedDesks)
      report.removedDesks.push(...im.removedDesks)
      if (im.bodyConflicts) report.bodyConflicts = uniqSorted([...(report.bodyConflicts ?? []), ...im.bodyConflicts])
      if (im.reexport) {
        // What the import merged is not what the folder has: it goes out before the push.
        report.reexport = uniqSorted([...(report.reexport ?? []), ...im.reexport])
        const again = await exportNow()
        report.written = uniqSorted([...report.written, ...again.written])
        report.removed = uniqSorted([...report.removed, ...again.removed])
      }
    }

    await pullAndImport()
    let push = await provider.push()
    for (let tries = 0; !push.pushed && push.reason === 'behind' && tries < BEHIND_RETRIES; tries++) {
      await pullAndImport()
      push = await provider.push()
    }
    report.pushed = push.pushed
    report.behind = !push.pushed && push.reason === 'behind'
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
    exportAll: () => serial(exportNow),
    importAll: () => serial(importNow),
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
