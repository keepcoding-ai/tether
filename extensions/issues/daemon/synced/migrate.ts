// The issues that already exist, carried from the record that does not travel (`<home>/issues/`) to the synced folder. Not wired yet.
// `<home>/issues/` is only read, always (migrate-read.ts): whatever happens here, it is whole.
//
//   <home>/issues-local/migracao/estado.json          how far it went, while it is not over
//   <home>/issues-local/migracao/copia/<issue>.json   the issue in the new format (migrate-bundle.ts); after the end, what it was carried from
//   <home>/issues-local/migracao/anexos/<issue>/      the bytes of its attachments; gone at the end
//   <home>/issues-local/migracao/respostas.json       what she said of each finding
//   <home>/issues-local/migracao/marca.json           it is over, and what the original was (hash, and the dates of each issue)
//
// Everything is made and compared in the local area; then the blocks of numbers and every file but the records are carried; then
// `carrying` is written down, and the records follow. Before that line the old record is the good one and nobody has seen anything:
// a cut starts again, over what was left. After it another machine may have seen an issue and changed it: a cut goes on from the
// copy, writes nothing over what it finds, and until it ends neither record may take an act.
//
// Over, each start compares the original with the mark: an older tether may have opened this home and written there. Only the issues it
// touched are read: a new one enters, what is new in one enters, and a part that changed only there is written, by who changed it there.
// Changed on both sides, it is a version that lost (migrate-lost.ts).
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { SYNCED_FILE_MAX } from '../../../../src/core/storage/areas.ts'
import { mapLimit } from '../../../../src/core/limit.ts'
import type { DaemonIo, DaemonSynced } from '../../../../src/daemon/ext-api.ts'
import { alike, keptByRule } from '../../conflict-rules.ts'
import { render } from '../../../../app/shared/records/json.ts'
import { blockPath, idOfPath, keptOf, keptPath, RECORD } from '../../parts-rules.ts'
import { heavyFolder } from './bytes.ts'
import { issueOfPath, RECORDS } from './folder.ts'
import { openLocalArea } from './local.ts'
import { besides, buildBundle, Bundle, compareBundle, countPaths, rebased, untouched, viewOf } from './migrate-bundle.ts'
import { keepLost } from './migrate-lost.ts'
import { hashFile, openOriginal, sha256, type Left, type OldIssue, type Original, type Stats } from './migrate-read.ts'
import { openScan, type Answers, type Finding, type Scan } from './migrate-scan.ts'
import { openBlockNumbers } from './numbers.ts'
import { changesOf, type PlaceNames } from './view.ts'

export type { Answers, Finding, Left, Scan }

export type Phase = 'gate' | 'inventory' | 'build' | 'compare' | 'scan' | 'carry' | 'records' | 'mark' | 'late' | 'done'
export interface Counts { issues: number; items: number; attachments: number; blocks: number; lines: number; workflows: number }
export interface MigrateResult {
  /** The record to open at this start. `none`: it stopped with some issues carried; neither takes an act until a next try ends it. */
  use: 'old' | 'new' | 'none'
  /** `done`, or where it stopped. */
  phase: Phase
  /** Why it stopped, with no word of what the issues say. `where`: the line of this code, when nothing better is known. */
  stopped?: { code: string; issue?: string; field?: string; where?: string }
  /** What was carried, as the original has it, and what is in the folder of it. */
  counts?: { old: Counts; new?: Counts }
  left: Left[]
  /** The findings with no answer. Before the end they stop everything; after it, only the issues they are in. */
  findings: Finding[]
  /** Attachments that are no text, which nobody looked in. */
  unread: number
  /** The blocks of numbers another machine already had: two issues may have the same number. */
  taken: number[]
  /** What an older tether wrote in the original after the end, found at this start. `changed`: issues where something entered or was written; `choices`: what changed on both sides and waits for her. */
  late?: { entered: string[]; changed: string[]; choices: number }
}

export interface MigrateOptions {
  io: DaemonIo
  /** Absent in a tether that has none: nothing is done. */
  synced?: DaemonSynced | undefined
  home: string
  names?: PlaceNames
  scan?: Scan
  /** Her answers to the findings of an earlier result; kept, they are given once (`keepAnswers` keeps some before the next try). */
  answers?: Partial<Answers>
  onProgress?(p: { phase: Phase; done: number; total: number }): void
  now?: () => Date
  log?(m: string): void
  /** The biggest file that travels. */
  max?: number
}

/** Issues looked at together: the disk lane is shared with the rest of tetherd. */
const AT_ONCE = 8
/** What goes in one `writeNew`. */
const BATCH_FILES = 400
const BATCH_BYTES = 16 * 1024 * 1024

const LeftShape = z.object({ issue: z.string().optional(), name: z.string().optional(), reason: z.enum(['broken', 'too-big', 'old-block', 'not-utf8', 'unknown', 'arriving', 'hidden']) })
const StatsShape = z.array(z.number().nullable())
const CountsShape = z.object({ issues: z.number(), items: z.number(), attachments: z.number(), blocks: z.number(), lines: z.number(), workflows: z.number() })
const Plan = z.object({
  /** `new`: it is carried whole. `join`: the folder already had it, from another machine. `broken`: it stays. */
  issues: z.record(z.string(), z.object({ how: z.enum(['new', 'join', 'broken']), stats: StatsShape, hash: z.string() })),
  workflows: z.record(z.string(), z.tuple([z.number(), z.number()])), rest: z.string(),
  left: z.array(LeftShape), counts: CountsShape, unread: z.number(), taken: z.array(z.number()),
})
type Plan = z.infer<typeof Plan>
/** `begun`: issues this machine started to put in the folder; without its record there, a folder of one of them is this machine's alone. */
const State = z.object({ v: z.literal(1), begun: z.array(z.string()), carrying: Plan.optional() })
type State = z.infer<typeof State>
const Mark = Plan.extend({ v: z.literal(1), at: z.string(), machine: z.string(), hash: z.string() })
type Mark = z.infer<typeof Mark>
const AnswersShape = z.object({ v: z.literal(1), allow: z.array(z.string()), hide: z.array(z.string()) })
const Workflows = z.array(z.tuple([z.string(), z.string()]))

type Data = readonly [path: string, data: string | Uint8Array]
const isChanged = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'changed'
const optional = (issue: string | undefined, field: string | undefined): { issue?: string; field?: string } => ({ ...(issue ? { issue } : {}), ...(field ? { field } : {}) })
const wholeHash = (p: Pick<Plan, 'issues' | 'rest'>): string => sha256([...Object.entries(p.issues)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, x]) => `${id}\0${x.hash}\0`).join('') + p.rest)
const itemCount = ({ doc }: OldIssue['record']): number => doc.questions.length + doc.plan.length + doc.yours.length + doc.deliverables.length + doc.dev.length + doc.used.length
/** An error with a code and nothing it could cite. */
class Stop extends Error {
  readonly code: string
  readonly issue: string | undefined
  readonly field: string | undefined
  constructor(code: string, issue?: string, field?: string) { super(code); this.code = code; this.issue = issue; this.field = field }
}

const answersPath = (home: string): string => join(home, 'issues-local', 'migracao', 'respostas.json')
/** The last thing said of a finding is what holds; in both lists at once, it is hidden. */
function withAnswers(kept: Partial<Answers> | undefined, given: Partial<Answers>): Answers {
  const again = new Set([...given.allow ?? [], ...given.hide ?? []])
  const joined = (of: 'allow' | 'hide'): string[] => [...new Set([...(kept?.[of] ?? []).filter((id) => !again.has(id)), ...given[of] ?? []])]
  return { allow: joined('allow'), hide: joined('hide') }
}
/** Keeps what she said of some findings, before the rest is answered: the next try asks only for the others. Ids only. Not while one runs. */
export async function keepAnswers(io: Pick<DaemonIo, 'tryReadText' | 'writeTextAtomic'>, home: string, given: Partial<Answers>): Promise<void> {
  const text = await io.tryReadText(answersPath(home))
  const kept = text === undefined ? undefined : AnswersShape.parse(JSON.parse(text))
  await io.writeTextAtomic(answersPath(home), `${JSON.stringify({ v: 1, ...withAnswers(kept, given) })}\n`)
}

/** Never rejects: what stopped it is in the result. Called at each start, before a record is opened, and not twice at once. */
export async function migrateIssues(opts: MigrateOptions): Promise<MigrateResult> {
  const { io, home } = opts
  const result: MigrateResult = { use: 'old', phase: 'gate', left: [], findings: [], unread: 0, taken: [] }
  if (!opts.synced) return { ...result, stopped: { code: 'no-synced' } }
  const synced = opts.synced
  const now = opts.now ?? ((): Date => new Date())
  const max = opts.max ?? SYNCED_FILE_MAX
  const names = opts.names ?? {}
  const log = opts.log ?? ((): void => {})
  const work = join(home, 'issues-local', 'migracao')
  const local = openLocalArea({ io, home, now, log })
  const numbers = openBlockNumbers({ io, synced, home, log })
  const paths = { state: join(work, 'estado.json'), mark: join(work, 'marca.json'), answers: answersPath(home), workflows: join(work, 'copia', 'workflows.json') }
  const copyOf = (id: string): string => join(work, 'copia', `${id}.json`)
  const bytesAt = (id: string, disk: string): string => join(work, 'anexos', id, disk)
  const inFolder = (id: string, inside: string): string => `${RECORDS}/${id}/${inside}`
  let machine = ''
  let answers: Answers = { allow: [], hide: [] }
  const scan = openScan({ ...(opts.scan ? { scan: opts.scan } : {}), answers: () => answers })
  let original: Original | undefined

  const enter = (phase: Phase): void => { result.phase = phase }
  const tell = (done: number, total: number): void => { try { opts.onProgress?.({ phase: result.phase, done, total }) } catch { /* a screen that fails stops nothing */ } }
  /** `run` over the issues, a few at a time, telling how far it is. */
  async function each<T, R>(all: readonly T[], run: (x: T) => Promise<R>): Promise<R[]> {
    let done = 0
    tell(0, all.length)
    return mapLimit(all, AT_ONCE, async (x) => { const r = await run(x); tell(++done, all.length); return r })
  }

  async function readJson<S extends z.ZodTypeAny>(schema: S, path: string): Promise<z.output<S> | undefined> {
    const text = await io.tryReadText(path)
    if (text === undefined) return undefined
    // One of ours that cannot be read is no reason to begin again: what was carried would be carried over.
    try { return schema.parse(JSON.parse(text)) as z.output<S> } catch { throw new Stop('bad-file', undefined, path.slice(work.length + 1)) }
  }
  const writeJson = (path: string, value: unknown): Promise<void> => io.writeTextAtomic(path, `${JSON.stringify(value)}\n`)
  const readCopy = async (id: string): Promise<Bundle> => { const b = await readJson(Bundle, copyOf(id)); if (!b) throw new Stop('no-copy', id); return b }

  // ---- into the folder -----------------------------------------------------------------------

  /** Puts files there and makes sure of them. One with other content is left as it is, or, `over`, is this machine's own from a try before. */
  async function put(files: readonly Data[], over: boolean): Promise<void> {
    let rest = files
    while (rest.length > 0) {
      try {
        await synced.writeNew(rest)
        // Looked at again: every one is there, letter by letter.
        if ((await synced.writeNew(rest)).written.length > 0) throw new Stop('not-kept')
        return
      } catch (e) {
        const other = new Set(isChanged(e) ? (e as { paths?: string[] }).paths : [])
        if (other.size === 0) throw e
        if (over) {
          for (const [path, data] of rest) {
            if (!other.has(path)) continue
            await synced.write(path, data, { was: await synced.readBytes(path) })
          }
        } else rest = rest.filter(([path]) => !other.has(path))
      }
    }
  }
  async function putMany(files: AsyncIterable<Data> | Iterable<Data>, over: boolean): Promise<void> {
    let batch: Data[] = []
    let size = 0
    for await (const f of files) {
      const own = typeof f[1] === 'string' ? Buffer.byteLength(f[1]) : f[1].byteLength
      if (batch.length > 0 && (batch.length >= BATCH_FILES || size + own > BATCH_BYTES)) { await put(batch, over); batch = []; size = 0 }
      batch.push(f)
      size += own
    }
    await put(batch, over)
  }

  /** The bytes of the attachments of a bundle that travel, checked against their hash. */
  async function* bytesOf(b: Bundle, skip: ReadonlySet<string> = new Set()): AsyncGenerator<Data> {
    for (const f of b.files) {
      if (f.only || skip.has(f.id)) continue
      const bytes = await readFile(bytesAt(b.id, f.disk))
      if (sha256(bytes) !== f.sha256) throw new Stop('bytes', b.id, `f-${f.id}`)
      yield [inFolder(b.id, `anexos/${f.disk}`), bytes]
    }
  }
  /** The attachments that stay: where the record looks for one that is too big to travel. */
  async function keepHeavy(b: Bundle, skip: ReadonlySet<string> = new Set()): Promise<void> {
    for (const f of b.files) {
      if (!f.only || skip.has(f.id)) continue
      const to = join(heavyFolder(local.root, b.id, f.disk), f.name)
      if (await io.exists(to)) continue
      await mkdir(dirname(to), { recursive: true })
      // Whole or not there, and never seen half made: the record takes the first file of that folder.
      const making = join(work, 'anexos', b.id, `${f.id}.saindo`)
      await copyFile(bytesAt(b.id, f.disk), making)
      await rename(making, to)
    }
  }
  const activityOf = (b: Bundle): Data[] => (b.activity.length === 0 ? [] : [[inFolder(b.id, `atividade/${machine}.jsonl`), b.activity.map((l) => `${l}\n`).join('')]])

  /** Every file of a new issue but its record. What an earlier try left there and is not of it any more goes away: without a record nobody ever saw it. */
  async function carryParts(b: Bundle, again: boolean): Promise<void> {
    await keepHeavy(b)
    async function* all(): AsyncGenerator<Data> {
      yield* bytesOf(b)
      for (const [path, text] of b.parts) if (path !== RECORD) yield [inFolder(b.id, path), text]
      yield* activityOf(b)
    }
    if (again) {
      const own = new Set([...b.parts.map(([p]) => p), ...b.files.map((f) => `anexos/${f.disk}`), ...(b.activity.length > 0 ? [`atividade/${machine}.jsonl`] : [])].map((p) => inFolder(b.id, p)))
      for (const f of await synced.list(inFolder(b.id, '').slice(0, -1))) if (!own.has(f.path)) await synced.rm(f.path)
    }
    await putMany(all(), again)
    await local.write(b.id, b.local)
  }

  /** Adds to this machine's activity the lines no machine has there yet. */
  async function joinActivity(b: Bundle): Promise<void> {
    const dir = inFolder(b.id, 'atividade')
    const there = new Set<unknown>()
    for (const f of await synced.readdir(dir)) {
      if (!f.isFile) continue
      for (const line of (await synced.readText(`${dir}/${f.name}`)).split('\n')) { try { there.add((JSON.parse(line) as { id?: unknown } | null)?.id) } catch { /* a line cut short */ } }
    }
    for (const line of b.activity) if (!there.has((JSON.parse(line) as { id: string }).id)) await synced.appendLine(`${dir}/${machine}.jsonl`, line)
  }

  /**
   * One file beside what the folder has. Not there, it enters; there as `base`, what was carried, it changed only in the original and is
   * written over it; else it is a version that lost. Written by somebody else at that very moment, it is looked at again.
   */
  async function beside(path: string, inside: string, mine: string, base: string | undefined, born: unknown): Promise<'enter' | 'lost' | 'done'> {
    const own = keptOf(inside)
    if (own && saysItOut(await synced.tryReadText(path.slice(0, -inside.length) + blockPath(own.id)), mine)) return 'done'
    for (;;) {
      const standing = await synced.tryReadText(path)
      if (standing === undefined) return 'enter'
      const text = besides(inside, mine, standing, machine, born)
      // One that cannot be read is hers to see all the same.
      let settled = false
      try { settled = text === standing || alike(standing, text) } catch { /* not the same */ }
      if (settled) {
        // A block out on both sides, with another text here.
        const kept = text === standing ? undefined : keptByRule(inside, standing, text)
        const to = kept && path.slice(0, -inside.length) + kept[0]
        if (to !== undefined && !await synced.exists(to)) await synced.write(to, kept![1], { was: null }).catch((e: unknown) => { if (!isChanged(e)) throw e })
        return 'done'
      }
      if (!untouched(inside, standing, base, machine, born)) return await keepLost(io, home, { path, text, base, at: now().toISOString() }) ? 'lost' : 'done'
      try { await synced.write(path, text, { was: standing }); return 'done' } catch (e) { if (!isChanged(e)) throw e }
    }
  }
  /** Puts the parts beside what the folder has. Answers how many new versions lost. */
  async function joinParts(b: Bundle, parts: Iterable<readonly [string, string]>, base: ReadonlyMap<string, string> = new Map()): Promise<number> {
    const born = viewOf({ ...b, parts: [[RECORD, await synced.readText(inFolder(b.id, RECORD))]] }, machine)?.parts.machine
    const enter: Data[] = []
    let choices = 0
    for (const [inside, mine] of parts) {
      const path = inFolder(b.id, inside)
      const end = await beside(path, inside, mine, base.get(inside), born)
      if (end === 'enter') enter.push([path, mine])
      else if (end === 'lost') choices++
    }
    await putMany(enter, false)
    return choices
  }
  /** What only this machine knows of an issue the folder already had. */
  async function joinLocal(b: Bundle): Promise<void> {
    if (await local.stampOf(b.id) === '') return local.write(b.id, b.local)
    const had = await local.read(b.id)
    await local.write(b.id, { ...had, used: { ...b.local.used, ...had.used }, woke: { ...b.local.woke, ...had.woke } })
  }
  async function joinWhole(b: Bundle): Promise<number> {
    await keepHeavy(b)
    await putMany(bytesOf(b), false)
    const choices = await joinParts(b, b.parts)
    await joinActivity(b)
    await joinLocal(b)
    return choices
  }

  // ---- the copy ------------------------------------------------------------------------------

  /** An issue of the original as a bundle, compared with it. `known`: attachments whose bytes are not needed. */
  async function bundleOf(old: OldIssue, base?: Bundle): Promise<{ bundle: Bundle; left: Left[] }> {
    const made = buildBundle(old, { machine, names, max, base })
    const known = new Set(base?.files.map((f) => f.id))
    for (const [i, f] of made.bundle.files.entries()) {
      if (known.has(f.id)) continue
      const to = bytesAt(old.id, f.disk)
      await mkdir(dirname(to), { recursive: true })
      await copyFile(old.files[i]!.path, to, constants.COPYFILE_FICLONE)
    }
    return made
  }
  async function compareWith(old: OldIssue, bundle: Bundle, left: readonly Left[], known: ReadonlySet<string> = new Set()): Promise<void> {
    compareBundle(old, bundle, machine, left)
    for (const f of bundle.files) if (!known.has(f.id) && await hashFile(bytesAt(old.id, f.disk), f.size) !== f.was) throw new Stop('differs', old.id, `f-${f.id}`)
  }
  const looked = (b: Bundle, known?: ReadonlySet<string>) => scan.bundle(b, machine, (disk) => readFile(bytesAt(b.id, disk)), (disk, bytes) => writeFile(bytesAt(b.id, disk), bytes), known)

  // ---- the first time ------------------------------------------------------------------------

  async function first(state: State): Promise<void> {
    const source = original = openOriginal({ io, home })
    enter('inventory')
    const ids = await source.ids()
    const rest = await source.rest(machine)
    const folder = new Map<string, boolean>()
    for (const { path } of await synced.list(RECORDS)) { const id = issueOfPath(path); if (id !== undefined) folder.set(id, folder.get(id) || path === inFolder(id, RECORD)) }
    const plan: Plan = { issues: {}, workflows: rest.stats, rest: rest.hash, left: [...rest.left], counts: { issues: 0, items: 0, attachments: 0, blocks: 0, lines: 0, workflows: rest.workflows.length }, unread: 0, taken: [] }
    result.counts = { old: plan.counts }
    result.left = plan.left

    enter('build')
    const used: number[] = []
    const begun = new Set(state.begun)
    let shown = 0
    await each(ids, async (id) => {
      const stats = await source.stats(id)
      const old = await source.read(id)
      if (!old) {
        plan.issues[id] = { how: 'broken', stats, hash: '' }
        plan.left.push({ issue: id, reason: 'broken' })
        const number = await source.numberOf(id)
        if (number > 0) used.push(number)
        return
      }
      shown++
      used.push(old.record.issue.number)
      // Coming from another machine, and not whole: at the next start it is there, and joined.
      if (folder.get(id) === false && !begun.has(id)) { plan.left.push({ issue: id, reason: 'arriving' }); return }
      const { bundle, left } = await bundleOf(old)
      await writeJson(copyOf(id), bundle)
      plan.left.push(...old.left, ...left)
      plan.issues[id] = { how: folder.get(id) ? 'join' : 'new', stats: old.stats, hash: old.hash }
      const c = countPaths(bundle.parts.map(([p]) => p))
      plan.counts.issues++
      plan.counts.items += itemCount(old.record)
      plan.counts.attachments += old.files.length
      plan.counts.blocks += c.blocks
      plan.counts.lines += bundle.activity.length
    })
    plan.left.sort((a, b) => ((a.issue ?? '') < (b.issue ?? '') ? -1 : (a.issue ?? '') > (b.issue ?? '') ? 1 : 0))
    if (await source.listed() !== shown) throw new Stop('count')
    await writeJson(paths.workflows, rest.workflows)

    enter('compare')
    const mine = Object.entries(plan.issues).filter(([, x]) => x.how !== 'broken').map(([id]) => id)
    await each(mine, async (id) => {
      const old = await source.read(id)
      if (!old || old.hash !== plan.issues[id]!.hash) throw new Stop('original-changed', id)
      await compareWith(old, await readCopy(id), plan.left)
    })
    if ((await source.rest(machine)).hash !== rest.hash) throw new Stop('original-changed', undefined, 'workflows')

    enter('scan')
    await each(mine, async (id) => {
      const b = await readCopy(id)
      const { findings, unread, out, hidden } = await looked(b)
      result.findings.push(...findings)
      plan.left.push(...hidden)
      plan.unread += unread
      if (out.parts.some(([, t], i) => t !== b.parts[i]?.[1]) || out.activity !== b.activity) {
        if (viewOf(out, machine)?.problems.length !== 0) throw new Stop('hide', id)
        await writeJson(copyOf(id), out)
      }
    })
    const cleaned: [string, string][] = []
    for (const [path, text] of await readJson(Workflows, paths.workflows) ?? []) {
      const { findings, out } = await scan.part(idOfWorkflow(path), text)
      result.findings.push(...findings)
      cleaned.push([path, out])
    }
    await writeJson(paths.workflows, cleaned)
    result.unread = plan.unread
    result.findings.sort((a, b) => (a.where.issue < b.where.issue ? -1 : a.where.issue > b.where.issue ? 1 : 0))
    if (result.findings.length > 0) throw new Stop('findings')

    enter('carry')
    const fresh = mine.filter((id) => plan.issues[id]!.how === 'new')
    plan.taken = result.taken = (await numbers.adopt(used, await source.nextNumber() - 1)).taken
    await writeJson(paths.state, { v: 1, begun: [...new Set([...state.begun, ...fresh])] } satisfies State)
    await each(fresh, async (id) => carryParts(await readCopy(id), folder.has(id)))
    // From this line on another machine may see an issue.
    await writeJson(paths.state, { v: 1, begun: fresh, carrying: plan } satisfies State)
    result.use = 'none'
    await finish(plan, true)
  }
  const idOfWorkflow = (path: string): string => path.slice('workflows/'.length, -'.json'.length)

  // ---- from the first record on --------------------------------------------------------------

  /** `sure`: every file but the records was put and looked at just now. */
  async function finish(plan: Plan, sure = false): Promise<void> {
    enter('records')
    result.use = 'none'
    result.counts = { old: plan.counts }
    result.left = plan.left
    result.unread = plan.unread
    result.taken = plan.taken
    const flows = await readJson(Workflows, paths.workflows)
    if (!flows) throw new Stop('no-copy', undefined, 'workflows')
    await putWorkflows(flows)
    const ids = Object.keys(plan.issues)
    const fresh = ids.filter((id) => plan.issues[id]!.how === 'new')
    const missing: string[] = []
    await mapLimit(fresh, AT_ONCE, async (id) => { if (!await synced.exists(inFolder(id, RECORD))) missing.push(id) })
    // Each was put and looked at before; one that lost a file since gets it back before its record.
    if (!sure) await each(missing, async (id) => {
      const b = await readCopy(id)
      await putMany(b.parts.filter(([p]) => p !== RECORD).map(([p, t]): Data => [inFolder(id, p), t]), false)
    })
    await putMany(await mapLimit(missing.sort(), AT_ONCE, async (id): Promise<Data> => [inFolder(id, RECORD), (await readCopy(id)).parts.find(([p]) => p === RECORD)![1]]), false)
    let choices = 0
    await each(ids.filter((id) => plan.issues[id]!.how === 'join'), async (id) => { choices += await joinWhole(await readCopy(id)) })
    if (choices > 0) result.late = { entered: [], changed: [], choices }

    enter('mark')
    result.counts.new = await counted(ids.filter((id) => plan.issues[id]!.how !== 'broken'), flows.map(([p]) => p))
    await writeJson(paths.mark, { v: 1, at: now().toISOString(), machine, hash: wholeHash(plan), ...plan } satisfies Mark)
    result.use = 'new'
    await io.rm(paths.state)
    await dropBytes()
  }
  /** The copies of the attachments are in the folder, or in the place of the ones that stay. The original has them all. */
  const dropBytes = (): Promise<void> => rm(join(work, 'anexos'), { recursive: true, force: true }).catch(() => undefined)

  async function putWorkflows(flows: readonly (readonly [string, string])[], base: ReadonlyMap<string, string> = new Map()): Promise<number> {
    let choices = 0
    const enter: Data[] = []
    for (const [path, mine] of flows) {
      const end = await beside(path, path, mine, base.get(path), undefined)
      if (end === 'enter') enter.push([path, mine])
      else if (end === 'lost') choices++
    }
    await putMany(enter, false)
    return choices
  }

  /** What the folder has of these issues. */
  async function counted(ids: readonly string[], flows: readonly string[]): Promise<Counts> {
    const out: Counts = { issues: 0, items: 0, attachments: 0, blocks: 0, lines: 0, workflows: 0 }
    const own = new Set(ids)
    const byIssue = new Map<string, string[]>()
    for (const { path } of await synced.list(RECORDS)) { const id = issueOfPath(path); if (id !== undefined && own.has(id)) { const list = byIssue.get(id); if (list) list.push(path); else byIssue.set(id, [path]) } }
    await mapLimit([...byIssue], AT_ONCE, async ([id, files]) => {
      if (!files.includes(inFolder(id, RECORD))) return
      out.issues++
      const c = countPaths(files.map((p) => p.slice(inFolder(id, '').length)))
      out.items += c.items
      out.attachments += c.attachments
      out.blocks += c.blocks
      const lines = await synced.tryReadText(inFolder(id, `atividade/${machine}.jsonl`))
      out.lines += lines === undefined ? 0 : lines.split('\n').length - 1
    })
    const there = new Set((await synced.list('workflows')).map((f) => f.path))
    out.workflows = flows.filter((p) => there.has(p)).length
    return out
  }

  // ---- every start after ---------------------------------------------------------------------

  async function late(mark: Mark, state: State | undefined): Promise<void> {
    enter('late')
    result.use = 'new'
    result.left = mark.left
    result.unread = mark.unread
    result.taken = mark.taken
    const looking = openOriginal({ io, home })
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
    const found = await mapLimit(await looking.ids(), AT_ONCE * 2, async (id): Promise<[string, Stats]> => [id, await looking.stats(id)])
    const touched = found.filter(([id, stats]) => !same(stats, mark.issues[id]?.stats)).map(([id]) => id)
    const flowsTouched = !same(await looking.workflowStats(), mark.workflows)
    if (touched.length === 0 && !flowsTouched) { if (state) await io.rm(paths.state); return enter('done') }

    const next: Mark = { ...mark, issues: { ...mark.issues }, left: [...mark.left] }
    /** What was said of an issue goes when it is looked at to the end. */
    const forget = (id: string): void => { next.left = next.left.filter((l) => l.issue !== id) }
    const did: NonNullable<MigrateResult['late']> = { entered: [], changed: [], choices: 0 }
    const source = original = openOriginal({ io, home, only: new Set(touched) })
    const begun = new Set(state?.begun)
    const folder = new Map<string, boolean>()
    for (const id of touched) { const there = await synced.list(inFolder(id, '').slice(0, -1)); if (there.length > 0) folder.set(id, there.some((f) => f.path === inFolder(id, RECORD))) }

    if (touched.length > 0) {
      const used: number[] = []
      const ready: { old: OldIssue; bundle: Bundle; base?: Bundle | undefined }[] = []
      await each(touched, async (id) => {
        const stats = await source.stats(id)
        const old = await source.read(id)
        const number = old?.record.issue.number ?? await source.numberOf(id)
        if (number > 0) used.push(number)
        if (!old) {
          forget(id)
          next.left.push({ issue: id, reason: 'broken' })
          // Carried before, its copy stays the one it is compared with when it is mended.
          next.issues[id] = { how: mark.issues[id]?.how ?? 'broken', stats, hash: '' }
          return
        }
        if (folder.get(id) === false && !begun.has(id)) { forget(id); next.left.push({ issue: id, reason: 'arriving' }); return }
        // One this machine began to carry and that has its record was whole there: cut before the mark.
        const carried = folder.get(id) === true && (begun.has(id) || (mark.issues[id] !== undefined && mark.issues[id]!.how !== 'broken'))
        const base = carried ? await readCopy(id) : undefined
        const known = new Set(base?.files.map((f) => f.id))
        const made = await bundleOf(old, base)
        await compareWith(old, made.bundle, made.left, known)
        const { findings, unread, out, hidden } = await looked(base ? rebased(made.bundle, base) : made.bundle, known)
        if (findings.length > 0) { result.findings.push(...findings); return }
        if (viewOf(out, machine)?.problems.length !== 0) throw new Stop('hide', id)
        next.unread += unread
        forget(id)
        next.left.push(...old.left, ...made.left, ...hidden)
        ready.push({ old, bundle: out, base })
      })
      next.taken = [...new Set([...mark.taken, ...(await numbers.adopt(used, await source.nextNumber() - 1)).taken])].sort((a, b) => a - b)
      const fresh = ready.filter((r) => !folder.get(r.old.id)).map((r) => r.old.id)
      if (fresh.length > 0) await writeJson(paths.state, { v: 1, begun: [...new Set([...begun, ...fresh])] } satisfies State)
      for (const { old, bundle, base } of ready) {
        const { id } = old
        if (base) {
          const { choices, kept } = await update(bundle, base)
          did.choices += choices
          did.changed.push(id)
          await writeJson(copyOf(id), kept)
        } else {
          await writeJson(copyOf(id), bundle)
          if (folder.get(id)) did.choices += await joinWhole(bundle)
          else {
            await carryParts(bundle, folder.has(id))
            await put([[inFolder(id, RECORD), bundle.parts.find(([p]) => p === RECORD)![1]]], true)
          }
          did.entered.push(id)
        }
        next.issues[id] = { how: folder.get(id) && !base ? 'join' : mark.issues[id]?.how === 'join' ? 'join' : 'new', stats: old.stats, hash: old.hash }
      }
    }

    if (flowsTouched) {
      const rest = await source.rest(machine)
      const base = new Map(await readJson(Workflows, paths.workflows) ?? [])
      const flows: [string, string][] = []
      const open: Finding[] = []
      for (const [path, text] of rest.workflows) {
        const { findings, out } = await scan.part(idOfWorkflow(path), text)
        open.push(...findings)
        flows.push([path, out])
      }
      result.findings.push(...open)
      if (open.length === 0) {
        did.choices += await putWorkflows(flows.filter(([p, t]) => base.get(p) !== t), base)
        await writeJson(paths.workflows, [...new Map([...base, ...flows])])
        Object.assign(next, { workflows: rest.stats, rest: rest.hash })
        next.left = [...next.left.filter((l) => l.issue !== undefined), ...rest.left]
      }
    }
    await writeJson(paths.mark, { ...next, hash: wholeHash(next) } satisfies Mark)
    if (state || await io.exists(paths.state)) await io.rm(paths.state)
    await dropBytes()
    result.late = { ...did, choices: did.choices + (result.late?.choices ?? 0) }
    result.left = next.left
    result.unread = next.unread
    result.taken = next.taken
    enter('done')
  }

  /** What changed in the original since `base`, as an act would write it, beside what the folder has now. `kept`: what the next look compares with. */
  async function update(b: Bundle, base: Bundle): Promise<{ choices: number; kept: Bundle }> {
    const [was, is] = [viewOf(base, machine)!, viewOf(b, machine)!]
    const known = new Set(base.files.map((f) => f.id))
    const { write, local: used } = changesOf({ ...was, files: [...was.files, ...is.files.filter((f) => !known.has(f.id))] }, { issue: is.issue, description: is.description, doc: is.doc, blocks: is.parts.blocks }, { machine, mark: b.local.mark! }, names)
    // What stamps a part with no change in it is no change.
    const [had, has] = [new Map(base.parts), new Map(b.parts)]
    for (const [path, text] of has) if (isOfFile(path) && !alike(had.get(path), text)) write.set(path, text)
    for (const [path, text] of had) {
      if (!isOfFile(path) || has.has(path)) continue
      const { updated: at, updatedBy, updatedByName, openedBy, openedByName } = is.issue
      const gone = JSON.parse(text) as Record<string, unknown>
      if (gone.removed === undefined) write.set(path, render({ ...gone, updated: at, updatedBy, updatedByName, removed: { at, by: updatedBy ?? openedBy, byName: updatedByName ?? openedByName } }))
    }
    // A block taken out has no place in what an act changes: its last text, and the ones before it, go by themselves.
    for (const [path, text] of has) {
      const kept = keptOf(path)
      if (kept) {
        const block = blockPath(kept.id)
        if (!had.has(path) && !write.has(path) && !saysItOut(write.get(block) ?? had.get(block), text)) write.set(path, text)
      } else if (path.startsWith('blocos/') && !isOfFile(path)) {
        const { removed, text: last } = JSON.parse(text) as Record<string, unknown>
        if (removed !== undefined && !saysItOut(write.get(path) ?? had.get(path), text)) write.set(keptPath(path, String(last)), text)
      }
    }
    await keepHeavy(b, known)
    await putMany(bytesOf(b, known), false)
    const choices = await joinParts(b, write, had)
    await joinActivity(b)
    const mine = await local.read(b.id)
    const gained = Object.entries(used.used).filter(([u]) => mine.used[u] === undefined)
    if (gained.length > 0) await local.write(b.id, { ...mine, used: { ...mine.used, ...Object.fromEntries(gained) } })
    return { choices, kept: { ...b, parts: [...new Map([...had, ...write])], files: [...base.files.filter((f) => !b.files.some((x) => x.id === f.id)), ...b.files] } }
  }
  /** Whether the part of a block is out with the very text of `kept`: it needs no file of its own yet. */
  function saysItOut(block: string | undefined, kept: string): boolean {
    if (block === undefined) return false
    try { const part = JSON.parse(block) as Record<string, unknown>; return part.removed !== undefined && part.text === (JSON.parse(kept) as Record<string, unknown>).text } catch { return false }
  }
  const isOfFile = (path: string): boolean => idOfPath(path)?.startsWith('f-') === true

  try {
    machine = await synced.machine()
    // What a start finds half done decides which record is the good one, also when nothing else can be read.
    const mark = await readJson(Mark, paths.mark)
    if (mark) result.use = 'new'
    const state = await readJson(State, paths.state)
    if (!mark && state?.carrying) result.use = 'none'
    const kept = await readJson(AnswersShape, paths.answers)
    answers = withAnswers(kept, opts.answers ?? {})
    if (opts.answers?.allow?.length || opts.answers?.hide?.length) await writeJson(paths.answers, { v: 1, ...answers })
    if (mark) await late(mark, state)
    else {
      if (state?.carrying) await finish(state.carrying)
      else await first(state ?? { v: 1, begun: [] })
      // The older tether may have written between the copy and now.
      await late((await readJson(Mark, paths.mark))!, undefined)
    }
  } catch (e) {
    const { code, issue, field } = e as { code?: unknown; issue?: string; field?: string }
    // The words of an error may cite what it was reading: only where it was goes on.
    const where = (e as Error | null)?.stack?.split('\n').map((l) => /([\w.-]+\.ts:\d+)/.exec(l)?.[1]).find((l) => l !== undefined)
    result.stopped = { code: typeof code === 'string' ? code : 'error', ...optional(issue, field), ...(typeof code === 'string' || where === undefined ? {} : { where }) }
    log(`issues: a migração parou em ${result.phase}: ${result.stopped.code}${issue ? ` em ${issue}` : ''}; o registro antigo está inteiro`)
  }
  await original?.close()
  return result
}
