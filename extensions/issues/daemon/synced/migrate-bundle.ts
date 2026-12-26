// An issue of the original record in the format that travels, still on this machine: one bundle for each issue, with every file it will
// have in the synced folder and what stays in the local area. Pure: who reads, keeps and carries it is migrate.ts.
//
// The same original gives the same bundle, letter by letter, however many times it is made: the ids of the attachments and of the lines
// of the activity come from what they are. That is what lets a migration that was cut go on, and two copies of one home meet as equals.
import { z } from 'zod'
import { blockPath, emptyLocal, keptPath, PEOPLE, RECORD, render, same, split } from '../../parts-rules.ts'
import { machineMark, USER } from '../../rules.ts'
import { ActivityEntry, type Issue, type ItemsDoc } from '../../schema.ts'
import { diskName, fileBlock, filePart } from './files.ts'
import { IssueLocal } from './local.ts'
import { sha256, type Left, type OldIssue } from './migrate-read.ts'
import { openView, placed, type PlaceNames, type View } from './view.ts'

/** The bytes of an attachment. `was`: the hash they have in the original, when what travels is not all of them. `only`: they stay on this machine. `hidden`: because she said they are a secret. */
const BundleFile = z.object({ id: z.string(), disk: z.string(), size: z.number(), sha256: z.string(), was: z.string(), name: z.string(), only: z.literal(true).optional(), hidden: z.literal(true).optional() })
export type BundleFile = z.infer<typeof BundleFile>
export const Bundle = z.object({
  v: z.literal(1), id: z.string(), number: z.number(),
  /** Every part and block by its path inside the issue's folder; the record is the last. */
  parts: z.array(z.tuple([z.string(), z.string()])),
  activity: z.array(z.string()), local: IssueLocal, files: z.array(BundleFile),
})
export type Bundle = z.infer<typeof Bundle>

type Raw = Record<string, unknown>
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const parse = (text: string): Raw => JSON.parse(text) as Raw
const keyOf = (name: string): string => name.normalize('NFC').toLowerCase()
/** An id in the form of a UUID that comes from what the thing is. */
const idFrom = (...what: (string | number)[]): string => sha256(what.join('\0')).slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')

/** Something in the bundle is not as in the original. It says where, never what. */
export class Differs extends Error {
  readonly code = 'differs'
  readonly issue: string
  readonly field: string
  constructor(issue: string, field: string) { super(`the copy of ${issue} is not the original in ${field}`); this.issue = issue; this.field = field }
}

/** The id each attachment gets. One of `base`, an earlier bundle of the issue, keeps its id wherever its file is now. */
function fileIds(old: OldIssue, base: readonly BundleFile[]): string[] {
  const taken = new Set<string>()
  const ids = old.files.map((f) => {
    let id = idFrom(old.id, f.note.id ?? `${f.removed ? '.removed/' : ''}${f.name}`, f.sha256)
    // One copied by hand with its note: two files, two ids.
    if (taken.has(id)) id = idFrom(old.id, `${f.removed ? '.removed/' : ''}${f.name}`, f.sha256, 'again')
    taken.add(id)
    return id
  })
  const known = new Set(base.map((b) => b.id))
  return ids.map((id, i) => {
    if (known.has(id)) return id
    const moved = base.find((b) => b.was === old.files[i]!.sha256 && !taken.has(b.id))
    if (!moved) return id
    taken.add(moved.id)
    return moved.id
  })
}

/** One line of the activity for this machine's file. A line that cannot be read goes whole inside one that can: readers skip it, as they did. */
function lineOf(issue: string, machine: string, raw: string, n: number): string {
  const id = idFrom(issue, 'activity', n, raw)
  try {
    const { at, ...entry } = JSON.parse(raw) as { at?: unknown }
    ActivityEntry.parse({ ...entry, at })
    return JSON.stringify({ ...entry, id, em: at, maquina: machine })
  } catch { return JSON.stringify({ id, maquina: machine, ilegivel: raw }) }
}

export interface BuildOptions { machine: string; names: PlaceNames; /** The biggest file that travels. */ max: number; base?: Bundle | undefined }

export function buildBundle(old: OldIssue, o: BuildOptions): { bundle: Bundle; left: Left[] } {
  const { issue, description, doc } = old.record
  const { machine, names } = o
  const left: Left[] = []
  const ids = fileIds(old, o.base?.files ?? [])
  const live = old.files.flatMap((f, i) => (f.removed ? [] : [[f.name, ids[i]!] as const]))
  const idOf = (name: string): string | undefined => live.find(([n]) => n === name)?.[1] ?? (() => { const like = live.filter(([n]) => keyOf(n) === keyOf(name)); return like.length === 1 ? like[0]![1] : undefined })()
  const filed = <T extends { file?: string | undefined }>(items: readonly T[]): T[] => items.map((i) => { const id = i.file === undefined ? undefined : idOf(i.file); return id === undefined ? i : { ...i, file: id } })

  const { desk, channel, ...bare } = issue
  const deskName = desk === undefined ? undefined : names.desk?.(desk) || desk
  const channelName = channel === undefined ? undefined : names.channel?.(channel)
  const mark = machineMark(machine)
  const items = new Set([...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables, ...doc.workflow, ...doc.dev, ...doc.used].filter((i) => i.block !== true).map((i) => i.id))
  const made = split({
    issue: { ...bare, ...(channel === undefined ? {} : { channel }), ...(deskName === undefined ? {} : { desk: deskName }) }, description,
    doc: { ...doc, deliverables: filed(doc.deliverables), used: filed(doc.used) },
    // The last text of a block that was taken out: split marks it so.
    blocks: new Map([...old.blocks, ...[...old.outBlocks].filter(([id]) => items.has(id))]),
    names: { ...(channelName ? { [channel!]: channelName } : {}), ...(deskName === undefined ? {} : { [deskName]: deskName }) },
  }, { machine, mark })
  const parts = placed(made.parts)
  const docStamp = { updated: doc.updated, updatedBy: doc.updatedBy, updatedByName: doc.updatedByName }
  const docGone = { ...docStamp, removed: { at: doc.updated, by: doc.updatedBy, byName: doc.updatedByName }, v: 1 }
  for (const [id, text] of old.outBlocks) if (!parts.has(blockPath(id))) parts.set(blockPath(id), render({ ...docGone, text }))
  for (const [id, texts] of old.keptBlocks) for (const text of texts) parts.set(keptPath(blockPath(id), text), render({ ...docGone, text }))

  // An attachment never dates the issue: one put there by hand may be newer than the last act.
  const issueStamp = { updated: issue.updated, updatedBy: issue.updatedBy, updatedByName: issue.updatedByName }
  const files = old.files.map((f, i): BundleFile => {
    const id = ids[i]!
    const { by, byName, mark: said } = f.note
    const stamp = f.removed || f.at >= issue.updated ? issueStamp : { updated: f.at, updatedBy: by, updatedByName: byName }
    const only = f.size > o.max
    const gone = { at: issue.updated, by: issue.updatedBy ?? issue.openedBy, byName: issue.updatedByName ?? issue.openedByName }
    const disk = diskName(id, f.name)
    parts.set(filePart(id), render({
      ...stamp, v: 1, file: disk, name: f.name, size: f.size, sha256: f.sha256, at: f.at, by, byName, mark: said, only: only ? machine : undefined,
      removed: f.removed ? gone : undefined,
    }))
    if (f.block !== undefined) parts.set(fileBlock(id), render({ ...stamp, text: f.block, v: 1 }))
    for (const text of f.kept) parts.set(keptPath(fileBlock(id), text), render({ ...issueStamp, removed: gone, text, v: 1 }))
    if (only) left.push({ issue: old.id, name: f.name, reason: 'too-big' })
    return { id, disk, size: f.size, sha256: f.sha256, was: f.sha256, name: f.name, ...(only ? { only: true as const } : {}) }
  })

  let activity = old.lines.map((l, n) => lineOf(old.id, machine, l, n))
  if (activity.reduce((sum, l) => sum + Buffer.byteLength(l) + 1, 0) > o.max) { activity = []; left.push({ issue: old.id, name: 'activity.jsonl', reason: 'too-big' }) }
  const local: IssueLocal = { v: 1, ...emptyLocal(), ...made.local, mark, ...(desk === undefined ? {} : { desk: { id: desk, name: deskName! } }) }
  return { bundle: { v: 1, id: old.id, number: issue.number, parts: [...parts].sort(([a], [b]) => compare(a, b)), activity, local, files }, left }
}

export const viewOf = (b: Bundle, machine: string): View | undefined => openView(b.id, new Map(b.parts), b.local, machine)

// ---- compared with the original ----------------------------------------------------------------

/** Throws `Differs` unless the issue the bundle opens to is the original, all of it. Only who and when may be newer: a clock that went back. */
export function compareBundle(old: OldIssue, b: Bundle, machine: string, left: readonly Left[] = []): void {
  const wrong = (field: string): never => { throw new Differs(old.id, field) }
  const view = viewOf(b, machine)
  if (!view) return wrong(RECORD)
  if (view.problems.length > 0) return wrong(view.problems[0]!.path)
  const { issue, description, doc } = old.record
  const stamped = ({ updated, updatedBy, updatedByName }: Pick<Issue, 'updated' | 'updatedBy' | 'updatedByName'>): unknown => ({ updated, updatedBy, updatedByName })
  const fields = (was: object, now: object, at: string): void => {
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (['updated', 'updatedBy', 'updatedByName', 'away'].includes(key)) continue
      if (!same((was as Raw)[key], (now as Raw)[key])) wrong(`${at}.${key}`)
    }
  }
  if (view.description !== description) wrong('description')
  fields(issue, view.issue, 'issue')
  if (!same(stamped(issue), stamped(view.issue)) && !(view.issue.updated > issue.updated)) wrong('issue.updated')

  /** Taken out before the block that is there: still there, and out. */
  const kept = (block: string, text: string, field: string): void => { const raw = view.parts.raw.get(keptPath(block, text)); if (raw?.text !== text || raw.removed === undefined) wrong(field) }

  // ---- the attachments, and the items that point to them
  if (view.files.length !== old.files.length || b.files.length !== old.files.length) wrong('attachments')
  const shown = new Map<string, string>()
  old.files.forEach((f, i) => {
    const file = b.files[i]!
    const v = view.files.find((x) => x.id === file.id)
    const raw = view.parts.raw.get(filePart(file.id))
    if (!v || !raw || raw.name !== f.name || raw.sha256 !== f.sha256 || raw.size !== f.size || file.was !== f.sha256) return wrong(`attachments[${i}]`)
    if (v.removed !== f.removed || v.at !== f.at || v.by !== f.note.by || v.byName !== f.note.byName || v.mark !== f.note.mark || v.disk !== file.disk) wrong(`attachments[${i}]`)
    if (raw.removed === undefined || f.block !== undefined) if (v.block !== f.block) wrong(`attachments[${i}].block`)
    f.kept.forEach((text) => kept(fileBlock(file.id), text, `attachments[${i}].kept`))
    if (!f.removed) shown.set(keyOf(f.name), v.name)
  })
  const named = <T extends { file?: string | undefined }>(items: readonly T[]): T[] => items.map((i) => (i.file === undefined ? i : { ...i, file: shown.get(keyOf(i.file)) ?? i.file }))
  const was: ItemsDoc = { ...doc, deliverables: named(doc.deliverables), used: named(doc.used) }
  fields(was, { ...view.doc, deliverables: named(view.doc.deliverables), used: named(view.doc.used) }, 'items')
  if (!same(stamped(doc), stamped(view.doc)) && !(view.doc.updated > doc.updated)) wrong('items.updated')
  if (view.parts.elsewhere.length > 0) wrong('items.used')

  if (view.parts.blocks.size !== old.blocks.size) wrong('blocks')
  for (const [id, text] of old.blocks) if (view.parts.blocks.get(id) !== text) wrong(`blocks.${id}`)
  for (const [id, text] of old.outBlocks) { const raw = view.parts.raw.get(blockPath(id)); if (raw?.text !== text || raw.removed === undefined) wrong(`blocks.${id}`) }
  for (const [id, texts] of old.keptBlocks) for (const text of texts) kept(blockPath(id), text, `blocks.${id}.kept`)

  // ---- the activity, line by line
  if (left.some((l) => l.issue === old.id && l.name === 'activity.jsonl' && l.reason === 'too-big')) return
  if (b.activity.length !== old.lines.length) wrong('activity')
  old.lines.forEach((raw, n) => {
    const { id: _, maquina: __, em, ilegivel, ...entry } = parse(b.activity[n]!)
    if (ilegivel !== undefined ? ilegivel !== raw : !same({ ...entry, at: em }, { ...parse(raw), id: undefined, maquina: undefined, em: undefined })) wrong(`activity[${n + 1}]`)
  })
}

// ---- beside a version that is there ------------------------------------------------------------

/** A part of this machine as it is beside the same one in the folder: where the issue was born, and who linked a thing, is the folder's to say; an agent it names is of this machine. */
export function besides(path: string, text: string, standing: string, machine: string, born: unknown): string {
  const [mine, there] = [parse(text), parse(standing)]
  if (path === RECORD || /^partes\/u\d/.test(path)) return render({ ...mine, maquina: there.maquina })
  if (path.startsWith('workflows/')) {
    const made = render({ ...mine, maquina: there.maquina, updatedIn: there.updatedIn })
    return made === standing ? standing : render({ ...mine, maquina: there.maquina })
  }
  // The date of an attachment is the one of its file on the disk, and a copy of the home may change it: the same bytes are the same one.
  if (path.startsWith('partes/f-') && mine.sha256 === there.sha256) return render({ ...mine, at: there.at })
  if (path !== PEOPLE || born === machine) return text
  const { ownerMaquina: _, toMaquina: __, ...bare } = there
  const plain = ({ updated: _u, updatedBy: _b, updatedByName: _n, ...rest }: Raw): Raw => rest
  if (same(plain(mine), plain(bare))) return standing
  return render({ ...mine, ...(mine.owner !== undefined && mine.owner !== USER ? { ownerMaquina: machine } : {}), ...(mine.to !== USER ? { toMaquina: machine } : {}) })
}

/** The attachments an earlier bundle has already are as they travelled: their bytes were looked at and carried. */
export function rebased(b: Bundle, base: Bundle): Bundle {
  const known = new Map(base.files.map((f) => [f.id, f]))
  const [parts, had] = [new Map(b.parts), new Map(base.parts)]
  for (const f of b.files) {
    const was = known.get(f.id)
    if (was) parts.set(filePart(f.id), render({ ...parse(parts.get(filePart(f.id))!), name: was.name, file: was.disk, size: was.size, sha256: was.sha256, only: parse(had.get(filePart(f.id))!).only, hidden: was.hidden }))
  }
  return { ...b, parts: [...parts], files: b.files.map((f) => known.get(f.id) ?? f) }
}

const STAMPS: ReadonlySet<string> = new Set(['updated', 'updatedBy', 'updatedByName', 'updatedIn'])
const unstamped = (text: string): Raw => Object.fromEntries(Object.entries(parse(text)).filter(([k]) => !STAMPS.has(k)))
/** Whether the folder still has what was carried, all of it but who wrote it last and when. One that cannot be read is not known to be. */
export function untouched(path: string, standing: string, base: string | undefined, machine: string, born: unknown): boolean {
  if (base === undefined) return false
  try { return standing === base || same(unstamped(standing), unstamped(besides(path, base, standing, machine, born))) } catch { return false }
}

/** How many items, attachments and blocks the paths of an issue tell of. */
export function countPaths(paths: Iterable<string>): { items: number; attachments: number; blocks: number } {
  const out = { items: 0, attachments: 0, blocks: 0 }
  for (const path of paths) {
    if (path.startsWith('blocos/')) out.blocks++
    else if (path.startsWith('partes/f-')) out.attachments++
    else if (/^partes\/[a-z]+\d/.test(path)) out.items++
  }
  return out
}
