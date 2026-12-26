// An issue as the parts that travel between machines: one small JSON file for each thing that is changed on its own. `split` turns
// today's structures (the properties, the description, the items) into parts, `mount` gives back exactly those structures, so the
// other rules run without knowing of parts, and `diff` says which parts an act has to write. What belongs to this machine alone
// comes out apart (`LocalState`) and goes back in through `mount`. Pure: paths and texts in, paths and texts out.
//
// Nothing is dropped. What `mount` cannot show (a part it cannot read, one of a newer tether, a key it does not know, a step whose
// parent is gone) stays as it is in the part: `mount` says what it found and writes nothing, and `diff` touches only the fields an
// act changed, on top of the part as it was read. A part is never deleted: it is marked `removed`. A block written again over one that was
// taken out leaves that one beside it, in a file of its own (`keptBlock`).
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { isOrderKey, keysBetween, spacedKeys } from './order-rules.ts'
import { byId, IssueError, numberOfId, USER } from './rules.ts'
import { Deliverable, Deviation, emptyItems, Issue, PlanItem, Question, readStored, Used, Wf, WfRule, Woke, Yours, type ItemsDoc } from './schema.ts'
import { visionPieces } from './vision-rules.ts'

/** The version of the format of a part. */
const V = 1

export const RECORD = 'registro.json'
export const NUMBER = 'partes/numero.json'
export const STATE = 'partes/estado.json'
export const PEOPLE = 'partes/gente.json'
export const PLACE = 'partes/lugar.json'
export const TAGS = 'partes/etiquetas.json'
export const VISION = 'partes/visao.json'
export const TEXT = 'partes/descricao.json'
export const RULES = 'partes/regras.json'
export const partPath = (id: string): string => `partes/${id}.json`
export const blockPath = (id: string): string => `blocos/${id}.json`
const KEPT = /^blocos\/([^/.]+)\.([0-9a-f]{16})\.json$/
/** Whose text a file `keptBlock` gave holds, and what tells it from the others of the same block. */
export const keptOf = (path: string): { id: string; print: string } | undefined => { const m = KEPT.exec(path); return m ? { id: m[1]!, print: m[2]! } : undefined }
/** Where the text of a block that was taken out stays once another takes its place. It is named by the text: two machines that keep the same one write the same file, and two texts never meet. */
export const keptPath = (path: string, text: string): string => `blocos/${keptOf(path)?.id ?? idOfPath(path)}.${createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`
/** The part of a block that was taken out as the file it stays in when something is written over it; undefined when it is no such part. */
export function keptBlock(path: string, part: Readonly<Record<string, unknown>> | undefined): [path: string, text: string] | undefined {
  if (!path.startsWith('blocos/') || part?.removed === undefined || typeof part.text !== 'string' || part.text === '') return undefined
  return [keptPath(path, part.text), render(part)]
}
/** The id a part or a block is named by. */
export const idOfPath = (path: string): string | undefined => /^(?:partes|blocos)\/([^/]+)\.json$/.exec(path)?.[1]

const STAMP_KEYS = ['updated', 'updatedBy', 'updatedByName'] as const
type StampKey = (typeof STAMP_KEYS)[number]
const isStampKey = (key: string): boolean => (STAMP_KEYS as readonly string[]).includes(key)
/** Where each property of the issue lives. Its stamp is not here: every part has one, and the issue's is the newest. Nor `twin`, worked out as it leaves the store, nor `deskName`: here the desk goes by `desk` and `names`. */
const PROP_PART: Record<Exclude<keyof Issue, StampKey | 'deskName' | 'away' | 'twin'>, string> = {
  id: RECORD, title: RECORD, created: RECORD, openedBy: RECORD, openedByName: RECORD, extra: RECORD,
  number: NUMBER,
  started: STATE, pause: STATE, closedAt: STATE, closedBy: STATE, closedByName: STATE, closedNote: STATE,
  owner: PEOPLE, ownerName: PEOPLE, to: PEOPLE, toName: PEOPLE,
  channel: PLACE, channelAt: PLACE, desk: PLACE,
  tags: TAGS, visionChange: VISION,
}
const PROPS = Object.keys(PROP_PART) as (keyof typeof PROP_PART)[]
/** Written in this order, the last one telling the issue is whole. */
const ISSUE_PARTS = [VISION, TEXT, PEOPLE, PLACE, TAGS, STATE, NUMBER, RECORD] as const

/** The lists whose items are a part each, by what their ids start with. The rules of the workflow are one part, together. */
const KINDS = {
  q: { list: 'questions', schema: Question }, p: { list: 'plan', schema: PlanItem }, dev: { list: 'dev', schema: Deviation },
  y: { list: 'yours', schema: Yours }, d: { list: 'deliverables', schema: Deliverable }, u: { list: 'used', schema: Used },
} as const
type Kind = keyof typeof KINDS
type AnyItem = ItemsDoc[(typeof KINDS)[Kind]['list']][number]
/** What `split` knows of the document; a key that is not here stops it, so none is left behind in silence. */
const DOC_KEYS: Record<keyof ItemsDoc, true> = {
  version: true, rev: true, next: true, updated: true, updatedBy: true, updatedByName: true, stopped: true,
  questions: true, plan: true, yours: true, deliverables: true, workflow: true, dev: true, wf: true, used: true,
}

/** What stays on this machine. `used`: where each thing it uses is; `woke`: the calls of each step's impediment, which count only for the impediment of that moment (`hold`, its `at`). */
export interface LocalState {
  rev: number
  used: Record<string, { where: string; undo?: string }>
  woke: Record<string, { hold: string; woke: Woke }>
  stopped?: Woke
  /** The lowest number the next id may take: a version that lost a conflict may have ids no part of the folder tells of, and it may come back. */
  floor?: number
}
export const emptyLocal = (): LocalState => ({ rev: 0, used: {}, woke: {} })

/** An issue in today's structures. */
export interface WholeIssue {
  issue: Issue
  description: string
  doc: ItemsDoc
  /** The markdown block of each item that has one: the part of a block is what says it exists, not the item. */
  blocks?: ReadonlyMap<string, string>
  /** The names of the channel and of the desk, by their ids, for the machine that has neither. */
  names?: Readonly<Record<string, string>>
  /** The machine of the owner's pane and of the one it is for, when they are agents: an id of a pane means something only there. */
  panes?: Panes
}
export interface Panes { owner?: string | undefined; to?: string | undefined }
/** The machine that writes: its id, and the mark its order keys end with. */
export interface Here { machine: string; mark: string }

/** A part `mount` could not take whole: `newer` was written by a newer tether, `unreadable` does not have the shape of a part. */
export interface PartProblem { path: string; kind: 'newer' | 'unreadable'; why: string }
/** Something the issue uses that this machine cannot reach: another one linked it, or this one lost where it is. Never in `doc.used`, whose addresses are cleaned. */
export type UsedElsewhere = Omit<Used, 'where' | 'undo'> & { machine?: string }

type Raw = Record<string, unknown>
export interface MountedIssue extends WholeIssue {
  blocks: ReadonlyMap<string, string>
  names: Readonly<Record<string, string>>
  panes: Panes
  /** The machine the issue was born on. */
  machine?: string
  elsewhere: UsedElsewhere[]
  problems: PartProblem[]
  /** What it was mounted from, for `diff`. */
  raw: ReadonlyMap<string, Raw>
  local: LocalState
}

export interface PartChanges {
  /** The parts to write, whole, in the order to write them: every start of the sequence is an issue that makes sense. */
  write: Map<string, string>
  /** Which of them are only marked `removed`. */
  removed: string[]
  local: LocalState
}

// ---- values ----------------------------------------------------------------------------------

const isObject = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v)
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
/** The value of an own key: a key comes from a file, and may be called anything. */
const own = (o: Raw | undefined, key: string): unknown => (o !== undefined && Object.hasOwn(o, key) ? o[key] : undefined)
/** Without the absent values, which JSON has no way to write. */
const present = (o: object): Raw => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const without = (o: object, ...keys: string[]): Raw => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && !keys.includes(k)))

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted)
  return isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => compare(a, b)).map(([k, x]) => [k, sorted(x)])) : v
}
/** The text of a part: the same value gives the same text. */
export const render = (part: Raw): string => `${JSON.stringify(sorted(part), null, 2)}\n`
export const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))

const kindOf = (id: string): Kind | undefined => {
  const letters = /^([a-z]+)\d/.exec(id)?.[1]
  return letters !== undefined && Object.hasOwn(KINDS, letters) ? letters as Kind : undefined
}

/** A key after every other one, for an item that has none: it was written after a list that has them. */
const NO_KEY = '~'
const keyOf = (raw: Raw | undefined): string => { const k = own(raw, 'order'); return isOrderKey(k) ? k : NO_KEY }
export const inOrder = (raw: ReadonlyMap<string, Raw>) => (a: string, b: string): number => compare(keyOf(raw.get(partPath(a))), keyOf(raw.get(partPath(b)))) || byId(a, b)

/** The value with only the keys the schema knows, at every level: an unknown one stays in the part and is not shown. */
function known(schema: z.ZodTypeAny, value: unknown): unknown {
  if (schema instanceof z.ZodEffects) return known(schema.innerType(), value)
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return known(schema.unwrap(), value)
  if (schema instanceof z.ZodDefault) return known(schema.removeDefault(), value)
  if (schema instanceof z.ZodArray) return Array.isArray(value) ? value.map((v) => known(schema.element, v)) : value
  if (!(schema instanceof z.ZodObject) || !isObject(value)) return value
  const shape = schema.shape as Record<string, z.ZodTypeAny>
  return Object.fromEntries(Object.entries(value).filter(([k]) => Object.hasOwn(shape, k)).map(([k, v]) => [k, known(shape[k]!, v)]))
}

// ---- what each part says ---------------------------------------------------------------------

type Pieces = ReturnType<typeof visionPieces>
type Stamp = { updated: string; updatedBy?: string | undefined; updatedByName?: string | undefined }
const stampOf = ({ updated, updatedBy, updatedByName }: Stamp): Raw => present({ updated, updatedBy, updatedByName })

function itemPart(item: AnyItem | WfRule, blocks: ReadonlyMap<string, string>): Raw {
  // `block` stays only when there is no text to tell it from.
  const out = without(item, 'where', 'undo', ...(blocks.has(item.id) ? ['block'] : []))
  if (isObject(out.hold)) out.hold = without(out.hold, 'woke')
  return out
}

/**
 * What each part of the issue says, by path, in the order to write them; without what only the parts know (the order, the machine,
 * what is gone) and without the stamp of those that have none of their own.
 */
function contents({ issue, doc, blocks = new Map(), names = {}, panes = {} }: WholeIssue, pieces: Pieces, born?: string): Map<string, Raw> {
  for (const key of Object.keys(issue)) if (!Object.hasOwn(PROP_PART, key) && !isStampKey(key)) throw new Error(`issue parts: no part keeps the property "${key}" of the issue`)
  for (const key of Object.keys(doc)) if (!Object.hasOwn(DOC_KEYS, key)) throw new Error(`issue parts: no part keeps "${key}" of the items`)
  const out = new Map<string, Raw>()
  for (const [id, text] of blocks) out.set(blockPath(id), { text })
  const items = (list: readonly AnyItem[]): void => { for (const item of list) out.set(partPath(item.id), itemPart(item, blocks)) }
  items(doc.questions)
  items(doc.plan)
  out.set(RULES, present({ rules: doc.workflow.map((r) => itemPart(r, blocks)), wf: doc.wf }))
  items(doc.dev)
  items(doc.yours)
  items(doc.deliverables)
  items(doc.used)
  const props = new Map<string, Raw>(ISSUE_PARTS.map((path) => [path, {}]))
  for (const prop of PROPS) if (issue[prop] !== undefined) props.get(PROP_PART[prop])![prop] = issue[prop]
  const nameOf = (id: string | undefined): string | undefined => (id === undefined ? undefined : own(names, id) as string | undefined)
  Object.assign(props.get(PLACE)!, present({ channelName: nameOf(issue.channel), deskName: nameOf(issue.desk) }))
  // A pane with no machine said is of the one the issue was born on.
  const paneOf = (id: string | undefined, machine: string | undefined): string | undefined => (id === undefined || id === USER || machine === born ? undefined : machine)
  Object.assign(props.get(PEOPLE)!, present({ ownerMaquina: paneOf(issue.owner, panes.owner), toMaquina: paneOf(issue.to, panes.to) }))
  Object.assign(props.get(VISION)!, { text: pieces.vision })
  Object.assign(props.get(TEXT)!, { before: pieces.before, after: pieces.after })
  // An issue with no number yet (0) has no part for it.
  if (!issue.number) props.delete(NUMBER)
  for (const [path, part] of props) out.set(path, part)
  return out
}

function localOf(doc: ItemsDoc): LocalState {
  return {
    rev: doc.rev,
    used: Object.fromEntries(doc.used.map((u) => [u.id, { where: u.where, ...(u.undo === undefined ? {} : { undo: u.undo }) }])),
    woke: Object.fromEntries(doc.plan.flatMap((p) => (p.hold?.woke ? [[p.id, { hold: p.hold.at, woke: p.hold.woke }]] : []))),
    ...(doc.stopped ? { stopped: doc.stopped } : {}),
  }
}

export const isIssuePart = (path: string): boolean => (ISSUE_PARTS as readonly string[]).includes(path) || /^(?:partes|blocos)\/f-/.test(path)

// ---- split -----------------------------------------------------------------------------------

/** The issue as parts, each path under its folder with its whole text, in the order to write them. The keys of the plan are new. */
export function split(whole: WholeIssue, here: Here): { parts: Map<string, string>; local: LocalState } {
  const { issue, doc } = whole
  const blocks = whole.blocks ?? new Map<string, string>()
  const order = new Map<string, string>()
  const siblings = new Map<string | undefined, string[]>()
  for (const { id, parent } of doc.plan) siblings.set(parent, [...siblings.get(parent) ?? [], id])
  // The other lists read by id. One that a hand put in another order says it with keys.
  const lists = Object.values(KINDS).filter((k) => k.list !== 'plan').map((k) => (doc[k.list] as readonly AnyItem[]).map((i) => i.id)).filter((ids) => ids.some((id, i) => i > 0 && byId(ids[i - 1]!, id) > 0))
  for (const ids of [...siblings.values(), ...lists]) spacedKeys(ids.length).forEach((key, i) => order.set(ids[i]!, key))

  const items = new Map([...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables, ...doc.workflow, ...doc.dev, ...doc.used].map((i): [string, AnyItem | WfRule] => [i.id, i]))
  const parts = new Map<string, string>()
  for (const [path, part] of contents(whole, visionPieces(whole.description))) {
    const id = idOfPath(path)!
    const item = path === RECORD ? undefined : items.get(id)
    const extra: Raw = path === RECORD ? { maquina: here.machine, piso: doc.next } : {}
    if (path === partPath(id)) {
      if (order.has(id)) extra.order = order.get(id)
      if (kindOf(id) === 'u') extra.maquina = here.machine
    } else if (item && item.block !== true && blocks.has(id)) {
      // A text left behind by a block that was taken out: kept, and still out.
      extra.removed = { at: item.updated, by: item.updatedBy ?? item.by, byName: item.updatedByName ?? item.byName }
    }
    parts.set(path, render({ ...stampOf(isIssuePart(path) ? issue : item ?? doc), ...part, ...extra, v: V }))
  }
  return { parts, local: localOf(doc) }
}

// ---- mount -----------------------------------------------------------------------------------

/** The parent each step shows under: none when its own is not there, and none for the smallest id of a circle. */
function shownParents(ids: readonly string[], parentOf: (id: string) => unknown): Map<string, string | undefined> {
  const there = new Set(ids)
  const out = new Map(ids.map((id): [string, string | undefined] => { const p = parentOf(id); return [id, typeof p === 'string' && there.has(p) ? p : undefined] }))
  const done = new Set<string>()
  for (const id of ids) {
    const path: string[] = []
    const onPath = new Set<string>()
    let at: string | undefined = id
    while (at !== undefined && !done.has(at) && !onPath.has(at)) { path.push(at); onPath.add(at); at = out.get(at) }
    if (at !== undefined && onPath.has(at)) out.set(path.slice(path.indexOf(at)).sort(byId)[0]!, undefined)
    for (const p of path) done.add(p)
  }
  return out
}

/** The steps as the plan is read: each parent, then its whole branch, siblings by their keys. */
function readingOrder(steps: ReadonlyMap<string, PlanItem>, parents: ReadonlyMap<string, string | undefined>, order: (a: string, b: string) => number): PlanItem[] {
  const kids = new Map<string | undefined, string[]>()
  for (const id of steps.keys()) { const p = parents.get(id); const list = kids.get(p); if (list) list.push(id); else kids.set(p, [id]) }
  for (const list of kids.values()) list.sort(order).reverse()
  const out: PlanItem[] = []
  const next = [...kids.get(undefined) ?? []]
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    const { parent: _, ...step } = steps.get(id)!
    const parent = parents.get(id)
    out.push(parent === undefined ? step : { ...step, parent })
    // One by one: a list may be longer than a call takes arguments.
    for (const kid of kids.get(id) ?? []) next.push(kid)
  }
  return out
}

/** The highest number any id of the parts carries, removed and unreadable ones included. */
function highestNumber(parts: ReadonlyMap<string, string>, raw: ReadonlyMap<string, Raw>): number {
  let top = 0
  const see = (id: unknown): void => { if (typeof id === 'string') top = Math.max(top, numberOfId(id)) }
  for (const [path, text] of parts) {
    const id = idOfPath(path)
    if (id === undefined || (path !== RULES && kindOf(id) === undefined)) continue
    if (path !== RULES) see(id)
    const part = raw.get(path)
    if (part) {
      for (const list of [part.passlist, part.rules]) if (Array.isArray(list)) for (const i of list) if (isObject(i)) see(i.id)
      if (Array.isArray(part.gone)) part.gone.forEach(see)
    } else for (const [, inside] of text.matchAll(/"([a-z]+[1-9]\d{0,8}(?:-[0-9a-z]+)?)"/g)) see(inside)
  }
  return top
}

/** The highest number an id of this one part carries, whether it can be read or not. */
export function highestIn(path: string, text: string): number {
  let part: unknown
  try { part = JSON.parse(text) } catch { /* its ids are looked for in the text */ }
  return highestNumber(new Map([[path, text]]), isObject(part) ? new Map([[path, part]]) : new Map())
}

/**
 * The issue the parts make, in today's structures; undefined when `registro.json`, the last to be written, is not there. Tolerant:
 * what it cannot take is in `problems` and hides nothing else. `id` is the name of the issue's folder; `here`, this machine.
 */
export function mount(id: string, parts: ReadonlyMap<string, string>, local: LocalState = emptyLocal(), self?: string): MountedIssue | undefined {
  if (!parts.has(RECORD)) return undefined
  const problems = new Map<string, PartProblem>()
  const report = (path: string, why: string): void => { if (!problems.has(path)) problems.set(path, { path, kind: 'unreadable', why }) }
  const raw = new Map<string, Raw>()
  for (const [path, text] of parts) {
    const name = idOfPath(path)
    if (path !== RECORD && name === undefined) continue
    let value: unknown
    try { value = JSON.parse(text) } catch (e) { report(path, `${path} não é um JSON válido: ${(e as Error).message}`); continue }
    if (!isObject(value) || !Number.isInteger(value.v) || (value.v as number) < 1) { report(path, `${path} não tem o formato de uma parte da issue`); continue }
    raw.set(path, value)
    if ((value.v as number) > V) problems.set(path, { path, kind: 'newer', why: `${path} foi feito por um tether mais novo (v ${value.v as number}); atualize este` })
  }
  /** What the schema makes of a value, or undefined with the problem told. */
  const read = <S extends z.ZodTypeAny>(schema: S, value: unknown, path: string): z.output<S> | undefined => {
    try { return readStored(schema, known(schema, value), path) } catch (e) {
      if (!(e instanceof IssueError)) throw e
      report(path, e.message)
      return undefined
    }
  }
  const textIn = (path: string, key: string): string => {
    const value = own(raw.get(path), key)
    if (value !== undefined && typeof value !== 'string') report(path, `${path}: ${key} não é um texto`)
    return typeof value === 'string' ? value : ''
  }

  // ---- the items
  const blocks = new Map<string, string>()
  const withBlock = new Set<string>()
  for (const path of parts.keys()) {
    const of = idOfPath(path)
    if (of === undefined || path !== blockPath(of) || of.startsWith('f-') || own(raw.get(path), 'removed') !== undefined) continue
    withBlock.add(of)
    const text = own(raw.get(path), 'text')
    if (typeof text === 'string') blocks.set(of, text)
    else report(path, `${path}: text não é um texto`)
  }
  /** `more`: what this machine adds. The part never says it, so what a part brings under those names does not count. */
  const readItem = <S extends z.ZodTypeAny>(schema: S, part: Raw, path: string, more: Raw = {}): z.output<S> | undefined =>
    read(schema, { ...without(part, 'where', 'undo'), ...(withBlock.has(String(part.id)) ? { block: true } : {}), ...more }, path)

  const lists = { questions: [], plan: [], dev: [], yours: [], deliverables: [], used: [] } as Pick<ItemsDoc, (typeof KINDS)[Kind]['list']>
  const steps = new Map<string, PlanItem>()
  const elsewhere: UsedElsewhere[] = []
  const inOrderHere = inOrder(raw)
  const ids = [...raw.keys()].flatMap((path) => { const of = idOfPath(path); return of !== undefined && path === partPath(of) && kindOf(of) !== undefined ? [of] : [] }).sort(inOrderHere)
  for (const item of ids) {
    const path = partPath(item)
    const part = raw.get(path)!
    if (part.removed !== undefined) continue
    if (part.id !== item) { report(path, `${path} traz o id ${JSON.stringify(part.id) ?? 'nenhum'}, que não é o do nome dele`); continue }
    const kind = kindOf(item)!
    if (kind === 'p') {
      const { woke: _, ...hold } = isObject(part.hold) ? part.hold : {}
      const called = own(local.woke, item) as LocalState['woke'][string] | undefined
      const step = readItem(PlanItem, isObject(part.hold) ? { ...part, hold: { ...hold, ...(called && called.hold === hold.at ? { woke: called.woke } : {}) } } : part, path)
      if (step) steps.set(item, step)
    } else if (kind === 'u') {
      const known = own(local.used, item) as LocalState['used'][string] | undefined
      // Where the thing of another machine is cannot be known here, whatever this one has under the same id.
      const here = self !== undefined && typeof part.maquina === 'string' && part.maquina !== self ? undefined : known
      const used = readItem(Used, part, path, here ? { ...here } : { where: '-' })
      if (used && here) lists.used.push(used)
      else if (used) { const { where: _, ...rest } = used; elsewhere.push({ ...rest, ...(typeof part.maquina === 'string' ? { machine: part.maquina } : {}) }) }
    } else {
      const { list, schema } = KINDS[kind]
      const value = readItem(schema, part, path)
      if (value) (lists[list] as unknown[]).push(value)
    }
  }
  lists.plan = readingOrder(steps, shownParents([...steps.keys()], (step) => steps.get(step)!.parent), inOrderHere)

  const rulesPart = raw.get(RULES)
  if (rulesPart && rulesPart.rules !== undefined && !Array.isArray(rulesPart.rules)) report(RULES, `${RULES}: rules não é uma lista`)
  const workflow = (Array.isArray(rulesPart?.rules) ? rulesPart.rules : []).flatMap((r: unknown) => { const rule = readItem(WfRule, isObject(r) ? r : {}, RULES); return rule ? [rule] : [] })
  const wf = rulesPart?.wf === undefined ? undefined : read(Wf, rulesPart.wf, RULES)

  // ---- the stamps: the newest of the parts, the issue's own and the items'. On a tie the first counts.
  const newest = (paths: readonly string[]): Stamp | undefined => {
    let out: Stamp | undefined
    for (const path of paths) {
      const part = raw.get(path)!
      const gone = part.removed
      const told: [unknown, unknown, unknown][] = [[part.updated, part.updatedBy ?? part.by, part.updatedByName ?? part.byName], ...(isObject(gone) ? [[gone.at, gone.by, gone.byName] as [unknown, unknown, unknown]] : [])]
      for (const [updated, by, name] of told) {
        if (typeof updated !== 'string' || !Issue.shape.updated.safeParse(updated).success || (out && updated <= out.updated)) continue
        out = { updated, ...(typeof by === 'string' && by !== '' ? { updatedBy: by } : {}), ...(typeof name === 'string' ? { updatedByName: name } : {}) }
      }
    }
    return out
  }
  const docStamp = newest([...raw.has(RULES) ? [RULES] : [], ...[...raw.keys()].filter((p) => p !== RULES && !isIssuePart(p))])
  const issueStamp = newest([...raw.keys()].filter(isIssuePart))

  // ---- the issue
  const props: Raw = {}
  for (const prop of PROPS) {
    const path = PROP_PART[prop]
    const part = raw.get(path)
    const value = own(part, prop)
    const needed = !(Issue.shape[prop] as z.ZodTypeAny).isOptional()
    if (value === undefined) { if (needed && part) report(path, `${path}: falta ${prop}`); continue }
    const got = read(Issue.shape[prop] as z.ZodTypeAny, value, path)
    if (got !== undefined) props[prop] = got
  }
  if (props.id !== undefined && props.id !== id) report(RECORD, `${RECORD} traz o id ${String(props.id)} e a pasta se chama ${id}`)
  // A part that is not here, or cannot be read, does not hide the issue: what it should say gets the plainest stand-in, and `diff` writes nothing over a part that could not be read.
  const since = (issueStamp ?? docStamp)?.updated ?? new Date(0).toISOString()
  const issue = {
    title: id, number: 0, created: since, tags: [], openedBy: '?', to: USER, ...props, id,
    openedByName: props.openedByName ?? props.openedBy ?? '?', toName: props.toName ?? props.to ?? USER,
    ...(issueStamp ?? { updated: since }),
  } as unknown as Issue

  // Pieces changed apart may meet without the end of a line between them: a title has to start one.
  let description = ''
  for (const piece of [textIn(TEXT, 'before'), textIn(VISION, 'text'), textIn(TEXT, 'after')]) description += (description !== '' && piece !== '' && !description.endsWith('\n') ? '\n' : '') + piece

  const names: Record<string, string> = {}
  for (const [of, key] of [[issue.channel, 'channelName'], [issue.desk, 'deskName']] as const) {
    const name = own(raw.get(PLACE), key)
    if (of !== undefined && typeof name === 'string') names[of] = name
  }
  const record = raw.get(RECORD)
  const born = typeof record?.maquina === 'string' ? record.maquina : undefined
  const paneOf = (who: string | undefined, key: string): string | undefined => {
    const machine = own(raw.get(PEOPLE), key)
    return who === undefined || who === USER ? undefined : typeof machine === 'string' ? machine : born
  }
  const panes: Panes = { owner: paneOf(issue.owner, 'ownerMaquina'), to: paneOf(issue.to, 'toMaquina') }
  const floor = Number.isInteger(record?.piso) ? record!.piso as number : 1
  const by = docStamp?.updatedBy ?? issue.openedBy
  const doc: ItemsDoc = {
    ...emptyItems({ at: docStamp?.updated ?? issue.created, by, byName: docStamp?.updatedByName ?? (docStamp?.updatedBy ? by : issue.openedByName) }),
    ...lists, workflow, ...(wf ? { wf } : {}), rev: local.rev, next: Math.max(floor, local.floor ?? 1, highestNumber(parts, raw) + 1), ...(local.stopped ? { stopped: local.stopped } : {}),
  }
  return {
    issue, description, doc, blocks, names, panes, elsewhere, raw, local, problems: [...problems.values()].sort((a, b) => compare(a.path, b.path)),
    ...(born === undefined ? {} : { machine: born }),
  }
}

// ---- diff ------------------------------------------------------------------------------------

const withIds = (v: unknown): v is (Raw & { id: string })[] => Array.isArray(v) && v.every((i) => isObject(i) && typeof i.id === 'string')

/** `raw` with what changed from `was` to `now`, field by field: what did not change stays as the part has it, shown or not. */
function patched(raw: unknown, was: unknown, now: unknown): unknown {
  if (raw === undefined) return now
  if (same(was, now)) return raw
  if (isObject(raw) && isObject(was) && isObject(now)) {
    const entries = [...new Set([...Object.keys(raw), ...Object.keys(now)])].map((key): [string, unknown] => {
      const [r, a, b] = [own(raw, key), own(was, key), own(now, key)]
      return [key, same(a, b) ? r : b === undefined ? undefined : patched(r, a, b)]
    })
    return Object.fromEntries(entries.filter(([, v]) => v !== undefined))
  }
  if (withIds(raw) && withIds(was) && withIds(now)) return now.map((b) => patched(raw.find((r) => r.id === b.id), was.find((a) => a.id === b.id), b))
  return now
}

/** The keys of the steps that need a new one so that the plan reads as `after`. Every step that can keep its key keeps it, first of all the ones the act did not touch. */
function newKeys(before: MountedIssue, after: readonly PlanItem[], mark: string): Map<string, string> {
  const out = new Map<string, string>()
  const was = new Map(before.doc.plan.map((p) => [p.id, p]))
  const order = inOrder(before.raw)
  const siblings = new Map<string | undefined, PlanItem[]>()
  for (const step of after) { const list = siblings.get(step.parent); if (list) list.push(step); else siblings.set(step.parent, [step]) }
  for (const list of siblings.values()) {
    const stayed = list.map((s) => { const old = was.get(s.id); return old !== undefined && old.parent === s.parent })
    if (stayed.every((s, i) => s && (i === 0 || order(list[i - 1]!.id, list[i]!.id) < 0))) continue
    const keys = list.map((s) => keyOf(before.raw.get(partPath(s.id))))
    const follows = (j: number, i: number): boolean => (compare(keys[j]!, keys[i]!) || byId(list[j]!.id, list[i]!.id)) < 0
    // The heaviest run already in order keeps its keys; an untouched step weighs more than every touched one together.
    const weight = list.map((s, i) => (!stayed[i] || keys[i] === NO_KEY ? 0 : same(was.get(s.id), s) ? list.length + 1 : 1))
    const total: number[] = []
    const from: number[] = []
    let best = -1
    for (let i = 0; i < list.length; i++) {
      total.push(weight[i]!)
      from.push(-1)
      if (weight[i] === 0) continue
      for (let j = 0; j < i; j++) if (weight[j]! > 0 && total[j]! + weight[i]! > total[i]! && follows(j, i)) { total[i] = total[j]! + weight[i]!; from[i] = j }
      if (best < 0 || total[i]! > total[best]!) best = i
    }
    const keeps = new Set<number>()
    for (let i = best; i >= 0; i = from[i]!) keeps.add(i)
    let lo: string | undefined
    for (let i = 0; i < list.length;) {
      if (keeps.has(i)) { lo = keys[i++]; continue }
      // Neighbours that leave no room between them (two machines gave the same key): the next one gets a new key too.
      let end = i
      let made: string[] | undefined
      while (made === undefined) {
        do end++; while (end < list.length && !keeps.has(end))
        made = keysBetween(lo, end < list.length ? keys[end] : undefined, end - i, mark)
      }
      made.forEach((key, n) => out.set(list[i + n]!.id, key))
      lo = made.at(-1)
      i = end
    }
  }
  return out
}

/** The parents to write besides the ones the act changed: what the parts say must show each step where `after` has it. */
function newParents(before: MountedIssue, after: readonly PlanItem[]): Map<string, string | undefined> {
  const was = new Map(before.doc.plan.map((p) => [p.id, p]))
  const said = new Map(after.map((s): [string, unknown] => {
    const old = was.get(s.id)
    return [s.id, old && old.parent === s.parent ? own(before.raw.get(partPath(s.id)), 'parent') : s.parent]
  }))
  const out = new Map<string, string | undefined>()
  for (let wrong = after; wrong.length > 0;) {
    const shown = shownParents(after.map((s) => s.id), (id) => said.get(id))
    wrong = after.filter((s) => shown.get(s.id) !== s.parent && !out.has(s.id))
    for (const s of wrong) { said.set(s.id, s.parent); out.set(s.id, s.parent) }
  }
  return out
}

/**
 * The parts an act has to write, from the issue as mounted to the issue as the rules left it (`after`: the mounted one with what
 * changed). Refuses, with nothing to write, an act that would write over a part this tether could not take whole.
 */
export function diff(before: MountedIssue, after: WholeIssue, here: Here): PartChanges {
  const { raw } = before
  const kept: Pieces = { before: String(own(raw.get(TEXT), 'before') ?? ''), vision: String(own(raw.get(VISION), 'text') ?? ''), after: String(own(raw.get(TEXT), 'after') ?? '') }
  const items = [...after.doc.questions, ...after.doc.plan, ...after.doc.yours, ...after.doc.deliverables, ...after.doc.workflow, ...after.doc.dev, ...after.doc.used]
  // The rules say on the item that its block is gone.
  const bare = new Set(items.filter((i) => i.block !== true).map((i) => i.id))
  const blocks = new Map([...after.blocks ?? before.blocks].filter(([id]) => !bare.has(id)))
  // Whoever is named by this act was looked for here.
  const panes: Panes = after.panes ?? { owner: after.issue.owner === before.issue.owner ? before.panes.owner : here.machine, to: after.issue.to === before.issue.to ? before.panes.to : here.machine }
  const was = contents(before, kept, before.machine)
  const now = contents({ ...after, blocks, panes, names: { ...before.names, ...after.names } }, after.description === before.description ? kept : visionPieces(after.description), before.machine)

  const problems = new Map(before.problems.map((p) => [p.path, p]))
  const guard = (path: string): void => {
    const problem = problems.get(path)
    if (problem) throw new IssueError('broken-file', `${problem.why}. Nada foi gravado por cima`)
  }
  // A block that cannot be read has no text to miss: taking it out is still a write on its part.
  for (const { id, block } of [...before.doc.questions, ...before.doc.plan, ...before.doc.yours, ...before.doc.deliverables, ...before.doc.workflow, ...before.doc.dev, ...before.doc.used]) if (block && bare.has(id)) guard(blockPath(id))

  const docStamp = stampOf(after.doc)
  // An act on the items may change the issue too (its start), and then only the items carry who and when.
  const issueStamp = same(stampOf(after.issue), stampOf(before.issue)) && !same(docStamp, stampOf(before.doc)) ? docStamp : stampOf(after.issue)
  const keys = newKeys(before, after.doc.plan, here.mark)
  const parents = newParents(before, after.doc.plan)
  const write = new Map<string, string>()

  for (const [path, part] of now) {
    const id = idOfPath(path)
    const old = raw.get(path)
    const isItem = id !== undefined && path === partPath(id) && kindOf(id) !== undefined
    if (isItem && !was.has(path) && (old || problems.has(path))) {
      guard(path)
      throw new IssueError('broken-file', `${path} já existe e é de outro item. Nada foi gravado por cima`)
    }
    const moved = isItem && (keys.has(id) || parents.has(id))
    if (was.has(path) && !moved && same(was.get(path), part)) continue
    guard(path)
    const next = { ...patched(old, was.get(path) ?? {}, part) as Raw }
    delete next.removed
    if (isItem) {
      if (keys.has(id)) next.order = keys.get(id)
      if (parents.has(id)) { if (parents.get(id) === undefined) delete next.parent; else next.parent = parents.get(id) }
      if (!old && kindOf(id) === 'u') next.maquina = here.machine
    } else {
      for (const key of STAMP_KEYS) delete next[key]
      Object.assign(next, isIssuePart(path) ? issueStamp : docStamp)
    }
    if (!old && path === RECORD) Object.assign(next, { maquina: here.machine, piso: after.doc.next })
    // The ids taken off a list inside the part are kept, so none is given again.
    const inside = path === RULES ? 'rules' : 'passlist'
    const idsIn = (p: Raw | undefined): string[] => { const list = own(p, inside); return withIds(list) ? list.map((i) => i.id) : [] }
    const live = new Set(idsIn(part))
    const left = idsIn(was.get(path)).filter((i) => !live.has(i))
    if (left.length > 0) next.gone = [...new Set([...Array.isArray(next.gone) ? next.gone as string[] : [], ...left])].sort(byId)
    // Before what goes over it.
    const kept = keptBlock(path, old)
    if (kept && !raw.has(kept[0])) write.set(...kept)
    write.set(path, render({ ...next, v: old?.v ?? V }))
  }

  // From the leaves to the head, so no start of the sequence leaves a step without its parent.
  const removed: string[] = []
  for (const path of [...was.keys()].reverse()) {
    if (now.has(path) || path === NUMBER) continue
    guard(path)
    const { updated: at, updatedBy: by, updatedByName: byName } = after.doc
    write.set(path, render({ ...raw.get(path)!, ...docStamp, removed: { at, by, byName } }))
    removed.push(path)
  }
  // The issue's own parts go last, after what was taken away.
  for (const path of ISSUE_PARTS) { const text = write.get(path); if (text !== undefined) { write.delete(path); write.set(path, text) } }

  const local = localOf(after.doc)
  // Where something is stays known here while its part is not shown: it may come back.
  const shown = new Set(before.doc.used.map((u) => u.id))
  for (const [id, where] of Object.entries(before.local.used)) if (!shown.has(id) && !Object.hasOwn(local.used, id)) local.used[id] = where
  return { write, removed, local }
}
