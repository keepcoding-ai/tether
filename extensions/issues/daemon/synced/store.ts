// The issues' record in the folder that travels between machines (`api.synced`): the same `IssuesStore`, over one small file for each
// thing that is changed on its own. Not wired yet: daemon.ts opens ../store.ts.
//
//   registros/<id>/registro.json, partes/, blocos/, anexos/, atividade/<machine>.jsonl     travels (parts-rules.ts, files.ts)
//   <home>/issues-local/issues/<id>.json, abertos/, grandes/                               this machine's (local.ts, bytes.ts)
//
// An act: the queue of its issue; the folder as it is now; the pure rule; which parts change; each one checked and then written over
// what was read, in an order where stopping anywhere leaves an issue that makes sense; the activity; one event. A part another
// machine changed before the first write: the folder is read and the rule runs again. After it: the act stops and says what was done.
//
// What changed here with nobody acting is told as `arrived` finds it, and also by whoever reads the issue: its `rev` goes up and the
// event has no items, which a screen takes as "read it again".
import { randomUUID } from 'node:crypto'
import { attachmentName } from '../../../../app/shared/tether-url.ts'
import { defaultRandom } from '../../../../app/shared/records/ids.ts'
import { createKeyedQueue } from '../../../../app/shared/records/keyed-queue.ts'
import { mapLimit } from '../../../../src/core/limit.ts'
import type { DaemonSynced, SyncedFile } from '../../../../src/daemon/ext-api.ts'
import { addDeliverables, applyBlock, dropDeliveryFile } from '../../item-rules.ts'
import { applyOutline } from '../../outline-rules.ts'
import { idOfPath, isIssuePart, PLACE, RECORD, split, type Here, type PartProblem } from '../../parts-rules.ts'
import type { ActResult } from '../../plan-rules.ts'
import { entryOf, idMark, ISSUE_ID_RE, IssueError, ITEM_ID_RE, machineMark, markStarted, newIssueId, openIssue, touched, type Stamp, type Who } from '../../rules.ts'
import { emptyItems, type ActivityEntry, type Issue, type IssueEvent, type ItemsDoc } from '../../schema.ts'
import { setRules } from '../../workflow-rules.ts'
import { attachFail, wantPlainName } from '../list-query.ts'
import type { Acted, IssuesStore, StoreOptions } from '../store.ts'
import { appendActivity, readActivity } from './activity.ts'
import { openBytes, type Put } from './bytes.ts'
import { changed, fileBlock, fileNamed, filePart, nameFor, removedBy, type FilePart } from './files.ts'
import { issueOfPath, isWhole, openFolders, printOf, withWritten, type FolderFiles, type IssueFolders, type Wrote } from './folder.ts'
import { openLocalArea, type Dated, type IssueLocal } from './local.ts'
import { IssueMemory } from './memory.ts'
import { changesOf, marksIn, openView, partName, placed, type After, type PlaceNames, type View } from './view.ts'

/** Issues read together at start; the files of all of them share the lane of folder.ts. */
const BOOT_CONCURRENCY = 16
/** Issues whose texts stay in memory between two acts. */
const HELD = 8
/** How many times an act looks again when a part it writes was changed under it. */
const AGAIN = 3
const ID_TRIES = 50

/** Who gives the numbers. */
export interface IssueNumbers {
  /** The next one, given once and never again; undefined: there is none for now, and the issue is born without. */
  next(): number | undefined | Promise<number | undefined>
}

export interface SyncedStoreOptions extends Omit<StoreOptions, 'flushMs'> {
  synced: DaemonSynced
  numbers?: IssueNumbers
  /** What the channels and the desks of this machine are called: their names travel with the issue. */
  names?: PlaceNames
}

export interface SyncedIssuesStore extends IssuesStore {
  /** These files changed under the store (`onDidChange`), or any may have (no paths): what it knew of their issues is dropped and read again. The same news twice tells nobody twice. */
  arrived(paths?: readonly string[]): Promise<void>
  /** The parts of the issues that could not be taken whole: broken, or made by a newer tether. Everything else of their issues shows, and none is written over. */
  problems(): (PartProblem & { id: string })[]
}

interface Loaded { files: FolderFiles; print: string; view: View }
/** What an act leaves to write. `more`: parts of its own (attachments), after the ones the rules changed. */
interface Step extends After {
  entries: ActivityEntry[]; changed: Acted['changed']; removed: string[]
  /** Which of the lines tell what it does to the items, when they are not all of them. */
  itemEntries?: ActivityEntry[]
  files?: true; more?: ReadonlyMap<string, string>
  /** Files that are no part, already written, with their sizes. */
  others?: ReadonlyMap<string, number>
}
const NOTHING = { changed: [], removed: [] } satisfies Partial<Step>

const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const datedBy = ({ updated, updatedBy, updatedByName }: Dated): Dated => ({ updated, ...(updatedBy === undefined ? {} : { updatedBy }), ...(updatedByName === undefined ? {} : { updatedByName }) })
const noIssue = (id: string): IssueError => new IssueError('no-issue', `a issue ${id} não existe; veja as que existem com \`list\``)

export function openSyncedIssuesStore(opts: SyncedStoreOptions): SyncedIssuesStore {
  const { io, synced } = opts
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? defaultRandom
  const log = opts.log ?? ((): void => {})
  const names = opts.names ?? {}
  const local = openLocalArea({ io, home: opts.home, now, log })
  const memory = new IssueMemory({ now, log, ...(opts.ask ? { ask: opts.ask } : {}) })
  const listeners = new Set<(e: IssueEvent) => void>()
  const queue = createKeyedQueue()
  /** The issues in use, the last used at the end. */
  const held = new Map<string, Loaded>()
  /** Issues whose folder could not be read at all. */
  const unread = new Map<string, string>()
  let machine = ''
  let folders!: IssueFolders
  let bytes!: ReturnType<typeof openBytes>

  const emit = (e: IssueEvent): void => {
    const out = e.summary ? { ...e, summary: memory.shown(e.summary) } : e
    for (const listener of listeners) {
      try { listener(out) } catch (error) { log(`issues: um ouvinte do evento de ${e.id} falhou: ${reasonOf(error)}`) }
    }
  }

  // ---- an issue in memory --------------------------------------------------------------------

  const activityDir = (id: string): string => folders.path(id, 'atividade')

  /** `hold`: keep its texts for the next act. */
  function remember(id: string, loaded: Loaded, hold = true): void {
    memory.put(loaded.view, loaded.print)
    unread.delete(id)
    held.delete(id)
    if (hold) held.set(id, loaded)
    if (held.size > HELD) held.delete(held.keys().next().value!)
  }

  /** What only this machine knows of an issue is written when it is not what is there; it failing costs no part of the issue. */
  async function keepLocal(id: string, next: IssueLocal, had: IssueLocal | undefined): Promise<void> {
    if (had && JSON.stringify(had) === JSON.stringify(next)) return
    await local.write(id, next).catch((e: unknown) => log(`issues: o que só esta máquina sabe de ${id} não foi gravado: ${reasonOf(e)}`))
  }

  async function load(id: string, o: { fresh?: boolean; listed?: readonly SyncedFile[] } = {}): Promise<Loaded | undefined> {
    const last = o.fresh ? undefined : held.get(id)
    const files = await folders.read(id, last?.files, o.listed)
    if (!isWhole(files)) return undefined
    const print = printOf(files)
    if (last?.print === print) return { ...last, files }
    const view = openView(id, files.texts, memory.get(id)?.local ?? await local.read(id))
    return view && { files, print, view }
  }

  /** The issue as its folder is now. What is not as this store last knew it is told: somebody else wrote it. */
  async function current(id: string, o: { fresh?: boolean } = {}): Promise<Loaded> {
    const found = ISSUE_ID_RE.test(id) ? await load(id, o) : undefined
    if (!found) {
      held.delete(id)
      if (memory.drop(id)) emit({ id, rev: 0 })
      throw noIssue(id)
    }
    const known = memory.get(id)
    if (known?.print === found.print) { remember(id, found); return found }
    const was = found.view.local
    const next = { ...was, rev: was.rev + 1 }
    const view = openView(id, found.files.texts, next)!
    const loaded = { ...found, view }
    remember(id, loaded)
    tellProblems(id, view.problems, known?.problems)
    await keepLocal(id, next, was)
    emit({ id, rev: view.doc.rev, summary: view.summary, description: true, attachments: true })
    return loaded
  }

  function tellProblems(id: string, problems: readonly PartProblem[], before: readonly PartProblem[] = []): void {
    for (const p of problems) if (!before.some((b) => b.path === p.path && b.why === p.why)) log(`issues: ${id} aparece sem uma parte. ${p.why}`)
  }

  // ---- start ---------------------------------------------------------------------------------

  /**
   * Every issue of the folder, read once, a few at a time. The place of an index kept between two starts: given what it knew of each
   * file (`SyncedFile`), only the issues that differ need `load`; the others go to `memory` as the index has them.
   */
  async function boot(): Promise<void> {
    machine = await synced.machine()
    folders = openFolders(synced, machine)
    bytes = openBytes({ io, synced, root: local.root, machine, path: folders.path })
    const listed = new Map<string, SyncedFile[]>()
    for (const f of await folders.files()) {
      const id = issueOfPath(f.path)
      if (id !== undefined && ISSUE_ID_RE.test(id)) listed.set(id, [...listed.get(id) ?? [], f])
    }
    const found = await mapLimit([...listed], BOOT_CONCURRENCY, async ([id, files]) => {
      try { return [id, await load(id, { listed: files })] as const } catch (e) {
        unread.set(id, reasonOf(e))
        log(`issues: ${id} ficou fora da lista. ${reasonOf(e)}`)
        return undefined
      }
    })
    for (const f of found) if (f?.[1]) { remember(f[0], f[1], false); tellProblems(f[0], f[1].view.problems) }
  }

  const ready = boot()
  // Whoever awaits it gets the failure; with nobody awaiting it must not be an unhandled rejection.
  ready.catch((e: unknown) => log(`issues: a pasta das issues não abriu: ${reasonOf(e)}`))

  // ---- acts ----------------------------------------------------------------------------------

  const stampOf = (who: Who, mark?: string): Stamp => ({ by: who.id, byName: who.name, at: now().toISOString(), find: memory.find, ...(mark ? { mark } : {}) })
  /** This machine in an issue: the mark is chosen at its first act there and kept. */
  const hereIn = ({ files, view }: Loaded): Here => ({ machine, mark: view.local.mark ?? machineMark(machine, marksIn(files.texts, [...files.machines, ...(view.parts.machine === undefined ? [] : [view.parts.machine])], machine)) })
  const stampIn = (cur: Loaded, who: Who): Stamp => stampOf(who, idMark(cur.view.parts.machine, machine, hereIn(cur).mark))

  const answer = ({ issue, description, doc, summary }: View, did: Pick<Acted, 'changed' | 'removed' | 'entries'>): Acted =>
    ({ issue, description, doc, summary: memory.shown(summary), changed: did.changed, removed: did.removed, entries: did.entries })

  /** The view after a write, dated by the act also when no part says so. */
  function viewAfter(id: string, files: FolderFiles, after: Pick<After, 'issue' | 'doc'>, kept: IssueLocal): View {
    const view = openView(id, files.texts, kept)!
    const [issueLate, docLate] = [after.issue.updated > view.issue.updated, after.doc.updated > view.doc.updated]
    return !issueLate && !docLate ? view : openView(id, files.texts, { ...kept, ...(issueLate ? { issueStamp: datedBy(after.issue) } : {}), ...(docLate ? { docStamp: datedBy(after.doc) } : {}) })!
  }

  /** One act: `apply` gives what it leaves to write, or undefined when it changes nothing. It runs again when the issue changed under it. */
  const act = (id: string, apply: (cur: Loaded) => Step | undefined | Promise<Step | undefined>): Promise<Acted> => queue(id, async () => {
    await ready
    for (let again = 0; ; again++) {
      const cur = await current(id, { fresh: again > 0 })
      const step = await apply(cur)
      if (!step) return answer(cur.view, { ...NOTHING, entries: [] })
      const { write, local: kept } = changesOf(cur.view, step, hereIn(cur), names)
      for (const [path, text] of step.more ?? []) write.set(path, text)
      const had = cur.view.local
      // Where a new thing is is known here before the part that says it exists: stopped in between, nothing is lost.
      const gained = Object.entries(kept.used).filter(([u, at]) => JSON.stringify(had.used[u]) !== JSON.stringify(at))
      if (gained.length > 0) await local.write(id, { ...had, used: { ...had.used, ...Object.fromEntries(gained) } })
      const wrote: Wrote = write.size === 0 ? { written: [] } : await folders.write(id, write, cur.files.texts)
      if (wrote.moved !== undefined) {
        if (again < AGAIN) continue
        throw new Error(`nada foi gravado: ${partName(wrote.moved, cur.view.files)} mudou, vindo de outra máquina, a cada uma das ${AGAIN + 1} tentativas. Leia a issue de novo e repita o pedido`)
      }
      if (wrote.failed !== undefined) return stopped(id, cur, step, write, wrote, kept)
      const files = withWritten(cur.files, write, step.others)
      const view = viewAfter(id, files, step, kept)
      // With no part to write, what stays here is all there is of the act.
      if (write.size === 0) await local.write(id, view.local)
      // From here on the act is done: what fails below is logged, never answered as a refusal of it.
      remember(id, { files, print: printOf(files), view })
      if (write.size > 0) await keepLocal(id, view.local, had)
      await tellActivity(id, step.entries)
      const newBody = step.description !== cur.view.description || step.issue.visionChange !== cur.view.issue.visionChange
      emit({
        id, rev: view.doc.rev, summary: view.summary,
        ...(step.changed.length > 0 ? { items: step.changed } : {}), ...(step.removed.length > 0 ? { removed: step.removed } : {}),
        ...(newBody ? { description: true as const } : {}), ...(step.files ? { attachments: true as const } : {}),
      })
      return answer(view, step)
    }
  })

  const tellActivity = (id: string, entries: readonly ActivityEntry[]): Promise<void> => appendActivity(synced, activityDir(id), machine, entries)
    .catch((e: unknown) => log(`issues: a mudança de ${entries[0]?.byName ?? 'alguém'} (${entries.map((x) => x.act).join(', ')}) ficou gravada na issue, mas não na atividade de ${id}: ${reasonOf(e)}`))

  /** An act that stopped after its first write: what is there stands, is read again, recorded and told; then the act is refused, saying what was done. */
  async function stopped(id: string, cur: Loaded, step: Step, write: ReadonlyMap<string, string>, wrote: Extract<Wrote, { written: string[] }>, kept: IssueLocal): Promise<never> {
    const say = (paths: Iterable<string>): string => [...paths].map((p) => partName(p, cur.view.files)).join(', ')
    const left = [...write.keys()].filter((p) => !wrote.written.includes(p))
    log(`issues: um ato em ${id} parou no meio: gravado ${say(wrote.written)}; não gravado ${say(left)}: ${reasonOf(wrote.failed)}`)
    const moved = (wrote.failed as { code?: string } | null)?.code === 'changed'
    const refusal = new Error(`só parte foi feita: ficou gravado ${say(wrote.written)}, e não ficou gravado ${say(left)}: ${moved ? 'a issue mudou nesse meio tempo, vinda de outra máquina' : reasonOf(wrote.failed)}. Repita o pedido${moved ? ', depois de ler a issue de novo' : ''}`, { cause: wrote.failed })
    try {
      const { desk: _, ...rest } = kept
      // The desk goes with the part that names it.
      const place = left.includes(PLACE) ? cur.view.local.desk : kept.desk
      const next: IssueLocal = { ...rest, rev: cur.view.local.rev + 1, ...(place ? { desk: place } : {}) }
      const files = await folders.read(id)
      const view = openView(id, files.texts, next)
      if (view) {
        remember(id, { files, print: printOf(files), view })
        await keepLocal(id, next, undefined)
        // A line of the activity says what happened to an item: it stands when the item was written.
        const ids = new Set(wrote.written.map(idOfPath))
        const items = step.itemEntries ?? (step.doc === cur.view.doc ? [] : step.entries)
        const all = left.every(isIssuePart)
        await tellActivity(id, items.filter((e) => all || (e.item !== undefined && ids.has(e.item))))
        emit({ id, rev: view.doc.rev, summary: view.summary, description: true, ...(step.files ? { attachments: true as const } : {}) })
      }
    } catch (e) { log(`issues: ${id} não foi relida depois de um ato que parou no meio: ${reasonOf(e)}`) }
    throw refusal
  }

  /** The issue as an act on its items leaves it: the first one that starts it dates the start. */
  const withItems = ({ view }: Loaded, r: ActResult): Step => ({ issue: markStarted(view.issue, view.doc, r.doc, r.doc.updated), description: view.description, ...r })

  // ---- attachments ---------------------------------------------------------------------------

  function wantFile(view: View, name: string): FilePart {
    wantPlainName(name)
    const f = fileNamed(view.files, name)
    if (!f) throw attachFail('no-attachment')
    return f
  }

  /** An act on what goes with an attachment (its block, its mark): one part. */
  function fileStep(cur: Loaded, stamp: Stamp, kind: 'block' | 'attach', said: string, path: string, patch: Record<string, unknown>): Step {
    const { issue, description, doc } = cur.view
    return { issue: { ...issue, ...touched(stamp) }, description, doc, ...NOTHING, entries: [entryOf(stamp, kind, said)], files: true, more: new Map([[path, changed(cur.view.parts, path, patch, stamp)]]) }
  }

  const setFileBlock = (id: string, who: Who, asked: string, text: string, fileId?: string): Promise<Acted> => act(id, (cur) => {
    const f = fileNamed(cur.view.files, wantPlainName(asked))
    if (!f) throw attachFail(fileId === undefined ? 'no-attachment' : 'other-file')
    if (fileId !== undefined && f.id !== fileId) throw attachFail('other-file')
    const stamp = stampIn(cur, who)
    if (text.trim() === '') return f.block === undefined ? undefined : fileStep(cur, stamp, 'block', `tirou o bloco do anexo ${f.name}`, fileBlock(f.id), removedBy(stamp))
    return fileStep(cur, stamp, 'block', `${f.block === undefined ? 'escreveu' : 'trocou'} o bloco do anexo ${f.name} (${text.length} caracteres)`, fileBlock(f.id), { text, removed: undefined })
  })

  // --------------------------------------------------------------------------------------------

  async function freeId(): Promise<string> {
    for (let i = 0; i < ID_TRIES; i++) {
      const id = newIssueId(random)
      if (!memory.get(id) && !(await synced.exists(folders.path(id, '').slice(0, -1)))) return id
    }
    throw new Error(`issues: ${ID_TRIES} ids sorteados e todos já existem; confira a fonte de acaso`)
  }

  /** What is there now, for who only reads. */
  const reading = <T>(id: string, read: (cur: Loaded) => T | Promise<T>): Promise<T> => queue(id, async () => { await ready; return read(await current(id)) })

  return {
    ready,

    async list(q = {}) {
      await ready
      return { ...memory.list(q), broken: unread.size }
    },

    get: (id) => reading(id, ({ view }) => ({ issue: view.issue, description: view.description, doc: view.doc, summary: memory.shown(view.summary) })),

    // One creation at a time: the number and the id are taken here, and the others only see the issue when it is whole.
    create: (input, who) => queue('\0create', async () => {
      await ready
      const id = await freeId()
      const stamp = stampOf(who)
      const { issue: born, entries: opened } = openIssue({ ...input, id, number: 0 }, stamp)
      const empty = emptyItems(stamp)
      const planned = input.plan === undefined ? undefined : applyOutline(empty, { outline: input.plan }, stamp)
      const full = input.deliverables?.length ? addDeliverables(planned?.doc ?? empty, input.deliverables, stamp) : undefined
      const flowed = input.workflow ? setRules((full ?? planned)?.doc ?? empty, input.workflow.rules, stamp, { wf: input.workflow.wf, said: `começou com o workflow "${input.workflow.wf.fromName}"` }) : undefined
      const doc: ItemsDoc = { ...(flowed ?? full ?? planned)?.doc ?? empty, rev: 1 }
      const entries = [...opened, ...planned?.entries ?? [], ...full?.entries ?? [], ...flowed?.entries ?? []]
      // Nothing refuses it any more: a number is taken only now.
      const issue: Issue = { ...markStarted(born, empty, doc, stamp.at), number: (await opts.numbers?.next()) ?? 0 }
      const { desk, channel, ...bare } = issue
      const deskName = desk === undefined ? undefined : names.desk?.(desk) || desk
      const channelName = channel === undefined ? undefined : names.channel?.(channel)
      const here: Here = { machine, mark: machineMark(machine) }
      const made = split({
        issue: { ...bare, ...(channel === undefined ? {} : { channel }), ...(deskName === undefined ? {} : { desk: deskName }) }, description: input.description ?? '', doc,
        names: { ...(channelName ? { [channel!]: channelName } : {}), ...(deskName === undefined ? {} : { [deskName]: deskName }) },
      }, here)
      const parts = placed(made.parts)
      const kept: IssueLocal = { v: 1, ...made.local, mark: here.mark, ...(desk === undefined ? {} : { desk: { id: desk, name: deskName! } }) }
      await local.write(id, kept)
      // The record tells the issue is whole: before it, what is written is nobody's issue.
      for (const [path, text] of parts) if (path !== RECORD) await synced.write(folders.path(id, path), text, { was: null })
      await appendActivity(synced, activityDir(id), machine, entries)
      await synced.write(folders.path(id, RECORD), parts.get(RECORD)!, { was: null })
      const files: FolderFiles = { texts: parts, seen: new Map(), others: new Map(), machines: new Set([machine]) }
      const view = openView(id, parts, kept)!
      remember(id, { files, print: printOf(files), view })
      // Nobody has it open yet: the items are not worth sending.
      emit({ id, rev: view.doc.rev, summary: view.summary })
      return answer(view, { changed: [...planned?.changed ?? [], ...full?.changed ?? [], ...flowed?.changed ?? []], removed: [], entries })
    }),

    actOnItems: (id, who, rule, file) => act(id, (cur) => {
      let name = file
      if (file) {
        try { name = wantFile(cur.view, file).name } catch (e) {
          throw e instanceof IssueError && e.code === 'no-attachment' ? new IssueError(e.code, `${e.message}, ou anexe antes com \`attach\``) : e
        }
      }
      const r = rule(cur.view.doc, stampIn(cur, who), cur.view.issue, cur.view.description, name)
      return r.doc === cur.view.doc ? undefined : withItems(cur, r)
    }),

    actOnIssue: (id, who, rule) => act(id, (cur) => {
      const { issue, description, doc } = cur.view
      const r = rule({ issue, description, doc }, stampIn(cur, who))
      if (r.entries.length === 0) return undefined
      const items = r.items && r.items.doc !== doc ? r.items : undefined
      return {
        issue: r.issue, description: r.description ?? description, doc: items?.doc ?? doc, changed: items?.changed ?? [], removed: items?.removed ?? [],
        entries: [...r.entries, ...items?.entries ?? []], itemEntries: items?.entries ?? [],
      }
    }),

    setBlock: (id, who, item, text, fileId) => attachmentName(item) !== undefined ? setFileBlock(id, who, attachmentName(item)!, text, fileId) : act(id, (cur) => {
      const on = text.trim() !== ''
      const r = applyBlock(cur.view.doc, { item, on, text }, stampIn(cur, who))
      if (r.doc === cur.view.doc) return undefined
      return { issue: cur.view.issue, description: cur.view.description, ...r, blocks: on ? new Map([...cur.view.parts.blocks, [item, text]]) : cur.view.parts.blocks }
    }),

    async readBlock(id, item) {
      const file = attachmentName(item)
      if (file !== undefined) wantPlainName(file)
      else if (!ITEM_ID_RE.test(item)) throw new IssueError('no-item', `"${item}" não é um id de item; use q3, p3, y3 ou d3, como \`read\` mostra`)
      return reading(id, ({ view }) => {
        const f = file === undefined ? undefined : fileNamed(view.files, file)
        if (file !== undefined && !f) return undefined
        const problem = view.problems.find((p) => p.path === (f ? fileBlock(f.id) : `blocos/${item}.json`))
        const text = f ? f.block : view.parts.blocks.get(item)
        if (text === undefined && problem) throw new IssueError('broken-file', problem.why)
        return text
      }).catch((e: unknown) => { if (e instanceof IssueError && e.code === 'no-issue') return undefined; throw e })
    },

    attach: async (id, who, o) => {
      const fileId = randomUUID()
      let name = ''
      let put: Put | undefined
      const r = await act(id, async (cur) => {
        const { wanted, size } = await bytes.look(o)
        name = nameFor(cur.view.files, wanted)
        const stamp = stampIn(cur, who)
        const { issue, description, doc } = cur.view
        // Before the part that says the attachment exists: stopped in between, the bytes are nobody's.
        put ??= await bytes.put(id, fileId, name, o, size)
        const part = changed(cur.view.parts, filePart(fileId), { ...put, name, at: stamp.at, by: stamp.by, byName: stamp.byName, mark: o.mark || undefined }, stamp)
        return {
          issue: { ...issue, ...touched(stamp) }, description, doc, ...NOTHING, entries: [entryOf(stamp, 'attach', `anexou ${name}${o.mark ? ` com a marca "${o.mark}"` : ''}`)],
          files: true, more: new Map([[filePart(fileId), part]]), ...(put.only === undefined ? { others: new Map([[`anexos/${put.file}`, put.size]]) } : {}),
        }
      })
      return { ...r, name }
    },

    markAttachment: async (id, who, asked, mark) => {
      let name = asked
      const r = await act(id, (cur) => {
        const f = wantFile(cur.view, asked)
        name = f.name
        if ((f.mark ?? '') === mark) return undefined
        return fileStep(cur, stampIn(cur, who), 'attach', mark === '' ? `tirou a marca do anexo ${name}` : `marcou o anexo ${name}: "${mark}"`, filePart(f.id), { mark: mark === '' ? undefined : mark })
      })
      return { ...r, name }
    },

    detach: async (id, who, asked) => {
      let name = asked
      const r = await act(id, (cur) => {
        const stamp = stampIn(cur, who)
        const f = wantFile(cur.view, asked)
        name = f.name
        const said = `tirou o anexo ${name}`
        // What pointed to it goes first; its block stays with it, out of sight.
        const more = new Map([[filePart(f.id), changed(cur.view.parts, filePart(f.id), removedBy(stamp), stamp)]])
        const pointed = dropDeliveryFile(cur.view.doc, name, stamp, said)
        const { issue, description, doc } = cur.view
        if (pointed.doc !== doc) return { issue, description, ...pointed, itemEntries: [], files: true, more }
        return { issue: { ...issue, ...touched(stamp) }, description, doc, ...NOTHING, entries: [entryOf(stamp, 'detach', said)], files: true, more }
      })
      await bytes.dropCopy(id, name).catch((e: unknown) => log(`issues: a cópia do anexo ${name} ficou em ${bytes.folder(id)}: ${reasonOf(e)}`))
      return r
    },

    async attachmentPath(id, name) {
      if (name !== undefined) wantPlainName(name)
      return reading(id, async ({ view }) => {
        if (name !== undefined) return bytes.copy(id, wantFile(view, name))
        await io.mkdirp(bytes.folder(id))
        for (const f of view.files) if (!f.removed && f.only === undefined) await bytes.copy(id, f).catch((e: unknown) => log(`issues: ${reasonOf(e)}`))
        return bytes.folder(id)
      })
    },

    attachments: (id) => reading(id, ({ view }) => view.files.filter((f) => !f.removed).sort((a, b) => (a.name < b.name ? -1 : 1)).map(({ id: fileId, name, size, at, by, byName, mark, block }) => ({
      name, size, at, ...(by === undefined ? {} : { by }), ...(byName === undefined ? {} : { byName }), ...(mark === undefined ? {} : { mark }), ...(block === undefined ? {} : { block: true as const }), id: fileId,
    }))),

    async activity(id, q = {}) {
      await ready
      if (!memory.get(id)) await reading(id, () => undefined)
      return readActivity(synced, activityDir(id), q)
    },

    async usesOf(workflow, o = {}) {
      await ready
      const { open, closed } = memory.followers(workflow)
      return o.closed === false ? { open } : { open, closed }
    },
    async useCounts() { await ready; return memory.useCounts() },
    idOfNumber: (number) => memory.idOfNumber(number),
    numberOf: (id) => memory.get(id)?.summary.number,
    watches: () => memory.watches(),
    closedAt: (id) => memory.get(id)?.summary.closedAt,
    issuesOfChannel: (channel) => memory.issuesOfChannel(channel),
    broken: () => [...unread].map(([id, reason]) => ({ id, reason })),
    memoryEntries: () => memory.size,

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    async arrived(paths) {
      await ready
      const ids = new Set((paths ?? (await folders.files()).map((f) => f.path)).map(issueOfPath).filter((id): id is string => id !== undefined && ISSUE_ID_RE.test(id)))
      if (paths === undefined) for (const id of memory.ids()) ids.add(id)
      await mapLimit([...ids], BOOT_CONCURRENCY, (id) => queue(id, () => current(id, { fresh: true })).catch((e: unknown) => {
        if (!(e instanceof IssueError && e.code === 'no-issue')) log(`issues: ${id} não foi relida depois do que chegou: ${reasonOf(e)}`)
      }))
    },
    problems: () => memory.ids().flatMap((id) => memory.get(id)!.problems.map((p) => ({ id, ...p }))),

    // Every act writes all it has to before it answers: there is no index to write yet.
    flush: () => ready,
    dispose: () => ready.catch(() => undefined),
  }
}
