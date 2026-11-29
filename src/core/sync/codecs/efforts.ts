// Codec of the efforts: one entity per effort in `efforts` (the front matter, the body, the decisions and the attachments'
// manifest), one per effort in `effort-activity` (the log) and one per label in `effort-labels`.
//   - the folder of an effort on the machine (`index.json`, the attachment files, `.removed`) never travels; only a manifest
//     `{ name, size, sha256 }` of the attachments does (the blobs are a later step).
//   - `desk` is a local desk id here and the desk's uid on the wire (the layout codec's DeskIds). A desk this machine does not
//     have waits in the effort's `extra.pending_desk` and is exported again as it came.
//   - `code[].repo` already is a PlaceRef; a place with no folder on this machine only shows in `unmappedPlaces`.
//   - an import never replaces: it MERGES the incoming effort with the local one, so a conflict (the provider lets the remote
//     file win) loses nothing. The activity is a union (a line is its own identity, ordered by `at`); each field goes to the
//     side that holds the newest activity entry that changed it; decisions are a union by identity; the body of the losing
//     side goes to `EFFORT.conflito-<ts>.md` and a note in the activity says so.
// Pure: no file, no daemon. The writers (extensions/efforts/daemon/sync.ts, core/sync/efforts-disk.ts) put the result on disk.
import type { CodeRef } from '../../../../extensions/efforts/code-rules.ts'
import { normalizeCodeRef } from '../../../../extensions/efforts/code-rules.ts'
import { isStatus, type ActivityEntry, type Decision, type Effort, type Label } from '../../../../extensions/efforts/rules.ts'
import { fromRef, type PlaceMap, type PlaceOpts } from '../places-core.ts'
import type { DeskIds } from './layout.ts'

export const EFFORTS_COLLECTION = 'efforts'
export const ACTIVITY_COLLECTION = 'effort-activity'
export const LABELS_COLLECTION = 'effort-labels'
/** The `extra` key that keeps the uid of a desk this machine does not have. */
export const PENDING_DESK = 'pending_desk'
/** Who signs the notes the sync itself writes into an activity. */
export const SYNC_AUTHOR = { by: 'sync', byName: 'sincronização' } as const

type SyncEntities = Record<string, Record<string, unknown>>
type Obj = Record<string, unknown>
const isObject = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
const isString = (x: unknown): x is string => typeof x === 'string'
const strings = (x: unknown): string[] | undefined => (Array.isArray(x) && x.every(isString) ? (x as string[]) : undefined)
/** An entity id as the folder accepts it. */
const ID_RE = /^[a-z0-9][a-z0-9_-]*$/

export interface AttachmentFact { name: string; size: number; sha256: string }

/** One effort as the working files hold it (`desk` is the local desk id). */
export interface EffortWork {
  effort: Effort
  body: string
  decisions: Decision[]
  /** activity.jsonl in file order. */
  activity: ActivityEntry[]
  /** What is on this machine's attachments folder. */
  attachments: AttachmentFact[]
}

export interface EffortsWork { efforts: Record<string, EffortWork>; labels: Label[] }

export interface ConflictFile { name: string; text: string }
/** An effort the import changed, with the body files it saves. */
export interface PlannedEffort extends EffortWork { conflicts?: ConflictFile[] }

// ---- export ------------------------------------------------------------------------------------------------------------------

const optionalText = ['now', 'next', 'link', 'channel', 'request', 'requestFrom'] as const

function unionFacts(local: readonly AttachmentFact[], inherited: readonly AttachmentFact[]): AttachmentFact[] {
  const byName = new Map<string, AttachmentFact>()
  for (const f of inherited) byName.set(f.name, f)
  for (const f of local) byName.set(f.name, f)
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The wire entity of an effort. `inherit` is the manifest already in the folder: a name that is not here stays in it. */
export function wireOf(w: EffortWork, ids: DeskIds, inherit: readonly AttachmentFact[] = []): Obj {
  const e = w.effort
  const extra: Record<string, string | string[]> = { ...(e.extra ?? {}) }
  const pending = extra[PENDING_DESK]
  delete extra[PENDING_DESK]
  const uid = e.desk !== undefined && Object.hasOwn(ids, e.desk) ? ids[e.desk] : typeof pending === 'string' ? pending : undefined
  const out: Obj = { id: e.id, title: e.title, status: e.status, owner: e.owner, ownerName: e.ownerName }
  if (uid !== undefined) out.desk = uid
  out.labels = e.labels
  for (const k of optionalText) if (e[k] !== undefined) out[k] = e[k]
  if (e.code && e.code.length > 0) out.code = e.code
  Object.assign(out, { created: e.created, createdBy: e.createdBy, createdByName: e.createdByName, updated: e.updated, updatedBy: e.updatedBy, updatedByName: e.updatedByName })
  if (Object.keys(extra).length > 0) out.extra = extra
  out.body = w.body
  out.decisions = w.decisions
  out.attachments = unionFacts(w.attachments, inherit)
  return out
}

const labelWire = (l: Label): Obj => ({ id: l.id, text: l.text, ...(l.icon ? { icon: l.icon } : {}), fg: l.fg, bg: l.bg, ...(l.pinned ? { pinned: true } : {}) })

/** The three collections. An effort or a label whose id the folder would refuse stays on the machine (`skipped`). */
export function exportEfforts(
  work: EffortsWork,
  ids: DeskIds,
  inherit: Readonly<Record<string, readonly AttachmentFact[]>> = {},
): { entities: SyncEntities; skipped: string[] } {
  const efforts: Obj = {}
  const activity: Obj = {}
  const labels: Obj = {}
  const skipped: string[] = []
  for (const id of Object.keys(work.efforts).sort()) {
    const w = work.efforts[id]!
    if (!ID_RE.test(id) || w.effort.id !== id) { skipped.push(`${EFFORTS_COLLECTION}/${id}`); continue }
    efforts[id] = wireOf(w, ids, inherit[id] ?? [])
    if (w.activity.length > 0) activity[id] = { id, entries: w.activity }
  }
  for (const l of [...work.labels].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!ID_RE.test(l.id)) { skipped.push(`${LABELS_COLLECTION}/${l.id}`); continue }
    labels[l.id] = labelWire(l)
  }
  return { entities: { [EFFORTS_COLLECTION]: efforts, [ACTIVITY_COLLECTION]: activity, [LABELS_COLLECTION]: labels }, skipped }
}

// ---- reading what arrives ----------------------------------------------------------------------------------------------------

function asDecision(x: unknown): Decision | undefined {
  if (!isObject(x) || !isString(x.id) || !isString(x.question) || !isString(x.askedBy) || !isString(x.askedByName) || !isString(x.askedAt)) return undefined
  const d: Decision = { id: x.id, question: x.question, askedBy: x.askedBy, askedByName: x.askedByName, askedAt: x.askedAt }
  const options = strings(x.options)
  if (options) d.options = options
  if (isString(x.answer)) d.answer = x.answer
  if (typeof x.choice === 'number') d.choice = x.choice
  if (isString(x.answeredBy)) d.answeredBy = x.answeredBy
  if (isString(x.answeredByName)) d.answeredByName = x.answeredByName
  if (isString(x.answeredAt)) d.answeredAt = x.answeredAt
  return d
}

function asEntry(x: unknown): ActivityEntry | undefined {
  if (!isObject(x) || !isString(x.at) || !isString(x.by) || !isString(x.byName) || (x.kind !== 'change' && x.kind !== 'note')) return undefined
  return x as unknown as ActivityEntry
}

function asFacts(x: unknown): AttachmentFact[] {
  if (!Array.isArray(x)) return []
  return x.filter((f): f is AttachmentFact => isObject(f) && isString(f.name) && typeof f.size === 'number' && isString(f.sha256))
    .map((f) => ({ name: f.name, size: f.size, sha256: f.sha256 }))
}

/** The effort that arrived as the working model (`desk` back to a local id); undefined when the entity is not one. */
function fromWire(id: string, raw: unknown, activityRaw: unknown, byUid: ReadonlyMap<string, string>): EffortWork | undefined {
  if (!isObject(raw) || raw.id !== id || !isString(raw.title) || !isStatus(raw.status) || !isString(raw.owner) || !isString(raw.ownerName)) return undefined
  const labels = strings(raw.labels)
  if (!labels || !isString(raw.body) || !Array.isArray(raw.decisions)) return undefined
  for (const k of ['created', 'createdBy', 'createdByName', 'updated', 'updatedBy', 'updatedByName'] as const) if (!isString(raw[k])) return undefined
  const effort: Effort = {
    id, title: raw.title, status: raw.status, owner: raw.owner, ownerName: raw.ownerName, labels,
    created: raw.created as string, createdBy: raw.createdBy as string, createdByName: raw.createdByName as string,
    updated: raw.updated as string, updatedBy: raw.updatedBy as string, updatedByName: raw.updatedByName as string,
  }
  for (const k of optionalText) if (isString(raw[k]) && raw[k] !== '') effort[k] = raw[k]
  const extra: Record<string, string | string[]> = {}
  if (isObject(raw.extra)) for (const [k, v] of Object.entries(raw.extra)) if (isString(v) || strings(v)) extra[k] = v as string | string[]
  if (isString(raw.desk) && raw.desk !== '') {
    const local = byUid.get(raw.desk)
    if (local !== undefined) effort.desk = local
    else extra[PENDING_DESK] = raw.desk
  }
  if (Object.keys(extra).length > 0) effort.extra = extra
  if (Array.isArray(raw.code)) {
    const code = raw.code.map(normalizeCodeRef).filter((c): c is CodeRef => c !== undefined)
    if (code.length > 0) effort.code = code
  }
  const entries = isObject(activityRaw) && Array.isArray(activityRaw.entries) ? activityRaw.entries.map(asEntry).filter((e): e is ActivityEntry => e !== undefined) : []
  return { effort, body: raw.body, decisions: raw.decisions.map(asDecision).filter((d): d is Decision => d !== undefined), activity: entries, attachments: asFacts(raw.attachments) }
}

function asLabel(id: string, x: unknown): Label | undefined {
  if (!isObject(x) || x.id !== id || !isString(x.text) || !isString(x.fg) || !isString(x.bg)) return undefined
  return { id, text: x.text, ...(isString(x.icon) && x.icon !== '' ? { icon: x.icon } : {}), fg: x.fg, bg: x.bg, ...(x.pinned === true ? { pinned: true } : {}) }
}

// ---- merging -----------------------------------------------------------------------------------------------------------------

const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x))
const byAt = (a: ActivityEntry, b: ActivityEntry): number => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)

/** `first` then what `second` has that `first` lacks (a line counts as many times as it repeats), ordered by `at` only when something was added. */
export function unionActivity(first: readonly ActivityEntry[], second: readonly ActivityEntry[]): ActivityEntry[] {
  const have = new Map<string, number>()
  for (const e of first) { const k = canon(e); have.set(k, (have.get(k) ?? 0) + 1) }
  const seen = new Map<string, number>()
  const out = [...first]
  let added = false
  for (const e of second) {
    const k = canon(e)
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    if (n > (have.get(k) ?? 0)) { out.push(e); added = true }
  }
  return added ? out.sort(byAt) : out
}

/** The newest `at` of an entry that changed `field` ('' when none did). */
const claim = (entries: readonly ActivityEntry[], field: string, except?: ReadonlySet<string>): string =>
  entries.reduce((m, e) => (e.kind === 'change' && e.field === field && e.at > m && !except?.has(canon(e)) ? e.at : m), '')

const decisionKey = (d: Decision): string => `${d.askedAt}|${d.askedBy}|${d.question}`
const numOf = (id: string): number => Number(/^d(\d+)$/.exec(id)?.[1] ?? Infinity)

function betterAnswer(a: Decision, b: Decision): Decision {
  if (a.answeredAt !== undefined && b.answeredAt === undefined) return a
  if (b.answeredAt !== undefined && a.answeredAt === undefined) return b
  if (a.answeredAt !== undefined && b.answeredAt !== undefined) return a.answeredAt <= b.answeredAt ? a : b
  return b
}

/** Union by identity (when it was asked, by whom, what). The incoming ids stand; a local-only decision whose id collides is renumbered. */
export function mergeDecisions(local: readonly Decision[], incoming: readonly Decision[]): Decision[] {
  const mine = new Map(local.map((d) => [decisionKey(d), d]))
  const out: Decision[] = []
  const used = new Set<string>()
  const free = (): string => { let n = 1; while (used.has(`d${n}`)) n++; return `d${n}` }
  const take = (d: Decision, wanted: string): void => {
    const id = used.has(wanted) ? free() : wanted
    used.add(id)
    out.push({ ...d, id })
  }
  const theirs = new Set<string>()
  for (const r of incoming) {
    theirs.add(decisionKey(r))
    const l = mine.get(decisionKey(r))
    take(l ? betterAnswer(l, r) : r, r.id)
  }
  for (const l of local) if (!theirs.has(decisionKey(l))) take(l, l.id)
  return out.sort((a, b) => (numOf(a.id) - numOf(b.id) || (a.id < b.id ? -1 : 1)))
}

const stampName = (iso: string): string => iso.replace(/[:.]/g, '-')

/** One field per name, each from the side that has the newest activity entry for it. */
export function mergeEffort(local: EffortWork, incoming: EffortWork): { work: PlannedEffort } {
  const L = local
  const R = incoming
  let activity = unionActivity(R.activity, L.activity)
  const newer = L.effort.updated > R.effort.updated ? L : R
  const older = newer === L ? R : L
  const pick = (field: string): EffortWork => {
    const cl = claim(L.activity, field)
    const cr = claim(R.activity, field)
    return cl === cr ? (cl === '' ? newer : L) : cr > cl ? R : L
  }
  const e: Effort = { ...newer.effort, labels: [...newer.effort.labels] }
  for (const f of ['title', 'status', 'owner', 'ownerName'] as const) Object.assign(e, { [f]: pick(f).effort[f] })
  for (const f of optionalText) {
    const v = pick(f).effort[f]
    if (v === undefined) delete e[f]
    else e[f] = v
  }
  e.labels = [...pick('labels').effort.labels]
  const codeFrom = pick('code').effort.code
  if (codeFrom && codeFrom.length > 0) e.code = codeFrom
  else delete e.code
  const deskFrom = pick('desk').effort
  if (deskFrom.desk === undefined) delete e.desk
  else e.desk = deskFrom.desk
  const extra = { ...(newer.effort.extra ?? {}) }
  delete extra[PENDING_DESK]
  const pending = deskFrom.extra?.[PENDING_DESK]
  if (pending !== undefined) extra[PENDING_DESK] = pending
  if (Object.keys(extra).length > 0) e.extra = extra
  else delete e.extra
  if (older.effort.created < newer.effort.created) Object.assign(e, { created: older.effort.created, createdBy: older.effort.createdBy, createdByName: older.effort.createdByName })

  let body = newer.body
  const conflicts: ConflictFile[] = []
  if (L.body !== R.body) {
    const lKeys = new Set(L.activity.map(canon))
    const rKeys = new Set(R.activity.map(canon))
    const lu = claim(L.activity, 'body', rKeys)
    const ru = claim(R.activity, 'body', lKeys)
    let winner: EffortWork
    let keepLoser = true
    if (lu !== '' && ru !== '') winner = ru > lu ? R : L
    else if (lu !== '') { winner = L; keepLoser = false }
    else if (ru !== '') { winner = R; keepLoser = false }
    else {
      const cl = claim(L.activity, 'body')
      const cr = claim(R.activity, 'body')
      winner = cr > cl ? R : cl > cr ? L : newer
    }
    const loser = winner === L ? R : L
    body = winner.body
    if (keepLoser) {
      const name = `EFFORT.conflito-${stampName(loser.effort.updated)}.md`
      conflicts.push({ name, text: loser.body })
      const who = loser.effort.updatedByName || loser.effort.updatedBy
      const note: ActivityEntry = { at: lu > ru ? lu : ru !== '' ? ru : newer.effort.updated, ...SYNC_AUTHOR, kind: 'note', text: `Conflito no corpo: a versão de ${who} (${loser.effort.updated}) ficou em ${name}` }
      activity = unionActivity(activity, [note])
    }
  }
  const work: PlannedEffort = { effort: e, body, decisions: mergeDecisions(L.decisions, R.decisions), activity, attachments: L.attachments, ...(conflicts.length > 0 ? { conflicts } : {}) }
  return { work }
}

// ---- import ------------------------------------------------------------------------------------------------------------------

export interface EffortsImportCtx {
  /** Local desk id → uid, as it stands after the layout import. */
  ids: DeskIds
  map: PlaceMap
  /** Labels that were in the folder at the last sync: one of them gone from the folder was deleted elsewhere. */
  knownLabels: ReadonlySet<string>
  /** Labels edited here since the last sync, or in conflict: the local one stands. */
  keepLabels: ReadonlySet<string>
}

export interface EffortsImport {
  /** Only the efforts that change here. */
  efforts: Record<string, PlannedEffort>
  /** The whole new label list; absent when it does not change. */
  labels?: Label[]
  /** Entities (`efforts/<id>`, `effort-activity/<id>`, `effort-labels/<id>`) whose merged result is not what the folder has: they go out again. */
  reexport: string[]
  /** Efforts whose body lost a conflict (the loser is in the effort's folder). */
  bodyConflicts: string[]
  unmappedPlaces: string[]
  skipped: string[]
}

const sameJson = (a: unknown, b: unknown): boolean => canon(a) === canon(b)
const plain = (w: EffortWork): unknown => ({ effort: w.effort, body: w.body, decisions: w.decisions, activity: w.activity })

export function importEfforts(entities: SyncEntities, current: EffortsWork, ctx: EffortsImportCtx, opts?: PlaceOpts): EffortsImport {
  const byUid = new Map<string, string>()
  for (const [localId, uid] of Object.entries(ctx.ids)) if (!byUid.has(uid)) byUid.set(uid, localId)
  const rawEfforts = entities[EFFORTS_COLLECTION] ?? {}
  const rawActivity = entities[ACTIVITY_COLLECTION] ?? {}
  const out: EffortsImport = { efforts: {}, reexport: [], bodyConflicts: [], unmappedPlaces: [], skipped: [] }
  const unmapped = new Set<string>()
  for (const id of Object.keys(rawEfforts).sort()) {
    const incoming = fromWire(id, rawEfforts[id], rawActivity[id], byUid)
    if (!incoming) { out.skipped.push(`${EFFORTS_COLLECTION}/${id}`); continue }
    const mine = current.efforts[id]
    const merged: PlannedEffort = mine ? mergeEffort(mine, incoming).work : incoming
    for (const c of merged.effort.code ?? []) if (fromRef(c.repo, ctx.map, opts) === undefined) unmapped.add(c.repo.place)
    if (!mine || !sameJson(plain(mine), plain(merged)) || merged.conflicts) out.efforts[id] = merged
    if (merged.conflicts) out.bodyConflicts.push(id)
    if (mine) {
      if (!sameJson(wireOf(merged, ctx.ids, incoming.attachments), rawEfforts[id])) out.reexport.push(`${EFFORTS_COLLECTION}/${id}`)
      const had = rawActivity[id]
      if (!sameJson(merged.activity.length > 0 ? { id, entries: merged.activity } : undefined, had)) out.reexport.push(`${ACTIVITY_COLLECTION}/${id}`)
    }
  }
  // Labels: the folder's win, except the ones edited here; a known label gone from the folder was deleted elsewhere.
  const rawLabels = entities[LABELS_COLLECTION] ?? {}
  const incomingLabels = new Map<string, Label>()
  for (const id of Object.keys(rawLabels).sort()) {
    const l = asLabel(id, rawLabels[id])
    if (l) incomingLabels.set(id, l)
    else out.skipped.push(`${LABELS_COLLECTION}/${id}`)
  }
  const labels: Label[] = []
  const placed = new Set<string>()
  for (const l of current.labels) {
    placed.add(l.id)
    const theirs = incomingLabels.get(l.id)
    if (ctx.keepLabels.has(l.id)) { labels.push(l); if (!theirs || !sameJson(labelWire(l), labelWire(theirs))) out.reexport.push(`${LABELS_COLLECTION}/${l.id}`) } else if (theirs) labels.push(theirs)
    else if (!ctx.knownLabels.has(l.id) || !ID_RE.test(l.id)) labels.push(l) // born here, not sent yet
  }
  for (const [id, l] of incomingLabels) if (!placed.has(id)) labels.push(l)
  if (!sameJson(current.labels.map(labelWire), labels.map(labelWire))) out.labels = labels
  out.unmappedPlaces = [...unmapped].sort()
  out.reexport.sort()
  return out
}
