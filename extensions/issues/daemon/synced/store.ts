// The issues' record in the folder that travels between machines (`api.synced`): the same `IssuesStore`, over one small file for each
// thing that is changed on its own. Opened by daemon.ts once the issues travel (../travel.ts); ../store.ts otherwise.
//
//   registros/<id>/registro.json, partes/, blocos/, anexos/, atividade/<machine>.jsonl     travels (parts-rules.ts, files.ts)
//   numeros/<block>.json                                                                  travels: who gives which numbers (numbers.ts)
//   <home>/issues-local/issues/<id>.json, abertos/, grandes/                               this machine's (local.ts, bytes.ts)
//   <home>/issues-local/escolhas/<id>.json                                                 a choice of the person being written (conflicts.ts)
//   <home>/issues-local/indice.json, fechadas.json                                         a cache of the summaries (index-file.ts)
//
// An act: the queue of its issue; the folder as it is now; the pure rule; which parts change; each one checked and then written over
// what was read, in an order where stopping anywhere leaves an issue that makes sense; the activity; one event. A part another
// machine changed before the first write: the folder is read and the rule runs again. After it: the act stops and says what was done.
//
// What changed here with nobody acting is told as `arrived` finds it, and also by whoever reads the issue: its `rev` goes up and the
// event has no items, which a screen takes as "read it again".
//
// A version of a part written here that lost to another machine's (conflicts.ts) is looked at with whatever arrives, before any act
// goes over it: a rule settles it, or it waits for the person, counted on top of the summary while it does and never in the index.
//
// Start: the folder is listed once and compared with the index; an issue whose files are as the index saw them is served from it, and
// every other one is read before `ready`. The index is written some time after the first change it does not have, whatever their
// number. An act leaves its issue without stamps; they are taken when the index is written, by looking at the folder again, so what
// another machine wrote in between is found and told, never recorded as known. A crash before that costs reading those issues again.
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { attachmentName } from '../../../../app/shared/tether-url.ts'
import { defaultRandom } from '../../../../app/shared/records/ids.ts'
import { createKeyedQueue } from '../../../../app/shared/records/keyed-queue.ts'
import { limiter, mapLimit } from '../../../../src/core/limit.ts'
import type { DaemonSynced, SyncedFile } from '../../../../src/daemon/ext-api.ts'
import { chosen } from '../../conflict-rules.ts'
import { addDeliverables, applyBlock, dropDeliveryFile } from '../../item-rules.ts'
import { applyOutline } from '../../outline-rules.ts'
import { idOfPath, isIssuePart, keptBlock, NUMBER, PLACE, RECORD, split, type Here, type PartProblem } from '../../parts-rules.ts'
import type { ActResult } from '../../plan-rules.ts'
import { entryOf, idMark, ISSUE_ID_RE, IssueError, ITEM_ID_RE, machineMark, markStarted, newIssueId, openIssue, touched, USER, type Stamp, type Who } from '../../rules.ts'
import { emptyItems, type ActivityEntry, type Issue, type IssueEvent, type ItemsDoc, type Summary, type UsedAway } from '../../schema.ts'
import { setRules } from '../../workflow-rules.ts'
import { attachFail, wantPlainName } from '../list-query.ts'
import { INDEX_FLUSH_MS, type Acted, type IssuesStore, type StoreOptions } from '../store.ts'
import { appendActivity, newActivity, readActivity } from './activity.ts'
import { openConflicts, type Conflicts } from './conflicts.ts'
import { openBytes, type Put } from './bytes.ts'
import { changed, fileBlock, fileNamed, filePart, nameFor, removedBy, type FilePart } from './files.ts'
import { issueOfPath, isWhole, openFolders, printOf, withWritten, type FolderFiles, type IssueFolders, type Wrote } from './folder.ts'
import { markOf, openIndexFiles, type IndexFiles, type Row } from './index-file.ts'
import { openLocalArea, type Dated, type IssueLocal } from './local.ts'
import { IssueMemory } from './memory.ts'
import { openNews, type News, type TellNews } from './news.ts'
import { NUMBERS, type InUse, type IssueNumbers } from './numbers.ts'
import { changesOf, marksIn, openView, partName, placed, type After, type PlaceNames, type View } from './view.ts'

/** Issues read together at start; the files of all of them share the lane of folder.ts. */
const BOOT_CONCURRENCY = 16
/** Issues looked at together, after acts on them, to write the index: nobody waits for it. */
const SETTLE_CONCURRENCY = 4
/** Issues whose texts stay in memory between two acts. */
const HELD = 8
/** How many times an act looks again when a part it writes was changed under it. */
const AGAIN = 3
const ID_TRIES = 50

export interface SyncedStoreOptions extends StoreOptions {
  synced: DaemonSynced
  numbers?: IssueNumbers
  /** What the channels and the desks of this machine are called: their names travel with the issue. */
  names?: PlaceNames
  /** Tells the agents of this machine what others did (../arrived.ts). Without it nobody is told, and nothing is kept as told. */
  tell?: TellNews
}

export interface SyncedIssuesStore extends IssuesStore {
  /** These files changed under the store (`onDidChange`), or any may have (no paths): what it knew of their issues is dropped and read again. The same news twice tells nobody twice. */
  arrived(paths?: readonly string[]): Promise<void>
  /** A sync ended with nothing left to send (`onDidSend`): the blocks of numbers are looked at, and the issues born here without a number get theirs. Done at start too. */
  sent(): Promise<void>
  /** The parts of the issues that could not be taken whole: broken, or made by a newer tether. Everything else of their issues shows, and none is written over. */
  problems(): (PartProblem & { id: string })[]
}

/** How to look at an issue. `fresh`: every part is read again; `named`: these are, whatever their dates say. `passing`: nobody is using it, its texts do not push others out of memory. */
interface Look { fresh?: boolean; named?: ReadonlySet<string>; passing?: boolean; /** Look at the versions that lost also when the folder is as it was known. */ lost?: boolean }
interface Loaded { files: FolderFiles; print: string; view: View }
/** What an act leaves to write. `more`: parts of its own (attachments), after the ones the rules changed. */
interface Step extends After {
  entries: ActivityEntry[]; changed: Acted['changed']; removed: string[]
  /** Which of the lines tell what it does to the items, when they are not all of them. */
  itemEntries?: ActivityEntry[]
  files?: true; /** The description may have changed: it is told so. */ body?: true; more?: ReadonlyMap<string, string>
  /** Files that are no part, already written, with their sizes. */
  others?: ReadonlyMap<string, number>
  /** Runs when the act is whole, before it is told; `told`: its lines are in the activity. */
  after?(told: boolean): Promise<void>
  /** Nothing of it was written. */
  undo?(): Promise<void>
}
/** Who signs what a rule does with nobody acting. */
const TETHER: Who = { id: USER, name: 'tether' }
const NOTHING = { changed: [], removed: [] } satisfies Partial<Step>

const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const isNoIssue = (e: unknown): boolean => e instanceof IssueError && e.code === 'no-issue'
const datedBy = ({ updated, updatedBy, updatedByName }: Dated): Dated => ({ updated, ...(updatedBy === undefined ? {} : { updatedBy }), ...(updatedByName === undefined ? {} : { updatedByName }) })
const noIssue = (id: string): IssueError => new IssueError('no-issue', `a issue ${id} não existe; veja as que existem com \`list\``)

export function openSyncedIssuesStore(opts: SyncedStoreOptions): SyncedIssuesStore {
  const { io, synced } = opts
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? defaultRandom
  const log = opts.log ?? ((): void => {})
  const names = opts.names ?? {}
  const local = openLocalArea({ io, home: opts.home, now, log })
  const memory = new IssueMemory({ now, log, ...(opts.ask ? { ask: opts.ask } : {}), ...(names.channel ? { hasChannel: (id: string) => names.channel!(id) !== undefined } : {}) })
  const listeners = new Set<(e: IssueEvent) => void>()
  const queue = createKeyedQueue()
  /** The issues in use, the last used at the end. */
  const held = new Map<string, Loaded>()
  /** Issues whose folder could not be read at all. */
  const unread = new Map<string, string>()
  let machine = ''
  let folders!: IssueFolders
  let bytes!: ReturnType<typeof openBytes>
  let index!: IndexFiles
  let conflicts!: Conflicts
  let news: News | undefined
  /** Issues the index cannot have yet: an act wrote in them and their files were not looked at since. */
  const loose = new Set<string>()
  let timer: NodeJS.Timeout | undefined
  let disposed = false
  /** The start is still going through what the index had: written now, it would lose what was not reached yet. */
  let starting = true
  /** The issue being created: until it is whole it is nobody's news. */
  let creating: string | undefined

  const emit = (e: IssueEvent): void => {
    const out = { ...e, ...(e.summary ? { summary: memory.shown(e.summary) } : {}), ...(e.items ? { items: memory.itemsNow(e.items) } : {}) }
    for (const listener of listeners) {
      try { listener(out) } catch (error) { log(`issues: um ouvinte do evento de ${e.id} falhou: ${reasonOf(error)}`) }
    }
  }

  // ---- an issue in memory --------------------------------------------------------------------

  const activityDir = (id: string): string => folders.path(id, 'atividade')

  /** `hold`: keep its texts for the next act. `own`: the stamp of what this machine keeps of it, for who just took it. */
  function remember(id: string, loaded: Loaded, { hold = true, own }: { hold?: boolean; own?: string } = {}): void {
    const known = memory.get(id)
    const mine = own ?? (known?.print === loaded.print ? known.stamps?.own : undefined)
    const mark = loaded.files.mark
    const stamps = mark === undefined || mine === undefined ? undefined : { mark, own: mine }
    memory.put(loaded.view, loaded.print, stamps)
    if (stamps) loose.delete(id); else loose.add(id)
    indexChanged()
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

  async function load(id: string, o: Look & { listed?: readonly SyncedFile[] } = {}): Promise<Loaded | undefined> {
    const last = o.fresh ? undefined : held.get(id)
    const root = folders.path(id, '')
    const files = await folders.read(id, last && o.named?.size ? { ...last.files, seen: new Map([...last.files.seen].filter(([path]) => !o.named!.has(root + path))) } : last?.files, o.listed)
    if (!isWhole(files)) return undefined
    const print = printOf(files)
    if (last?.print === print) return { ...last, files }
    const view = openView(id, files.texts, held.get(id)?.view.local ?? memory.get(id)?.open?.local ?? await local.read(id), machine)
    return view && { files, print, view }
  }

  /** The issue as its folder is now. What is not as this store last knew it is told: somebody else wrote it. */
  async function current(id: string, o: Look = {}): Promise<Loaded> {
    const hold = !o.passing || held.has(id)
    const found = ISSUE_ID_RE.test(id) ? await load(id, o) : undefined
    if (!found) {
      held.delete(id)
      loose.delete(id)
      if (memory.drop(id)) { indexChanged(); emit({ id, rev: 0 }) }
      throw noIssue(id)
    }
    const known = memory.get(id)
    const news = known?.print !== found.print
    if (!news && !o.lost) { remember(id, found, { hold }); return found }
    const waited = memory.waiting.get(id)
    const { files, floor } = await sift(id, found)
    const print = printOf(files)
    const same = JSON.stringify(waited) === JSON.stringify(memory.waiting.get(id)) && floor === found.view.local.floor
    // At the start what waits is found again, and it is no news to anybody.
    if (!news && (same || (starting && floor === found.view.local.floor)) && print === found.print) { remember(id, found, { hold }); return found }
    const was = found.view.local
    const next: IssueLocal = { ...was, rev: was.rev + 1, ...(floor === undefined ? {} : { floor }) }
    const view = openView(id, files.texts, next, machine)!
    const loaded = { files, print, view }
    remember(id, loaded, { hold })
    tellProblems(id, view.problems, known?.problems)
    await keepLocal(id, next, was)
    await settled(id, loaded)
    emit({ id, rev: view.doc.rev, summary: view.summary, description: true, attachments: true })
    return loaded
  }

  /** What lost to another machine's version, sorted out: the rules' part is done, what is left is counted. Whatever fails here is logged, and the issue is read all the same. */
  async function sift(id: string, { view, files }: Loaded): Promise<{ files: FolderFiles; floor?: number | undefined }> {
    const floor = view.local.floor
    try {
      const lost = (await conflicts.all()).get(id)
      if (!lost) { memory.waiting.delete(id); return { files, floor } }
      const r = await conflicts.review(view, files, lost)
      if (r.waiting) memory.waiting.set(id, r.waiting); else memory.waiting.delete(id)
      // An id only a lost version has is taken all the same: that version may come back.
      return { files: r.files, floor: r.highest >= view.doc.next ? r.highest + 1 : floor }
    } catch (e) {
      log(`issues: as versões de ${id} que perderam para as de outra máquina não foram olhadas: ${reasonOf(e)}; elas seguem guardadas, e a próxima chegada olha de novo`)
      return { files, floor }
    }
  }

  /** The stamps of an issue just read, with nothing of ours written in its folder since. In its queue. */
  async function settled(id: string, { files }: Loaded): Promise<void> {
    if (files.mark === undefined || !memory.get(id)) return
    const own = await local.stampOf(id).catch(() => undefined)
    if (own === undefined) return
    memory.stamp(id, { mark: files.mark, own })
    loose.delete(id)
  }

  function tellProblems(id: string, problems: readonly PartProblem[], before: readonly PartProblem[] = []): void {
    for (const p of problems) if (!before.some((b) => b.path === p.path && b.why === p.why)) log(`issues: ${id} aparece sem uma parte. ${p.why}`)
  }

  // ---- start ---------------------------------------------------------------------------------

  /** Every issue of the folder: from the index when its files are as it saw them, else read, a few at a time. */
  async function boot(): Promise<void> {
    machine = await synced.machine()
    folders = openFolders(synced, machine)
    bytes = openBytes({ io, synced, root: local.root, machine, path: folders.path })
    index = openIndexFiles({ io, root: local.root, machine, log })
    conflicts = openConflicts({ io, synced, root: local.root, machine, folders, spare: bytes.spare, log, numberOf: (id) => memory.get(id)?.number, stamp: () => stampOf(TETHER) })
    if (opts.tell) news = openNews({ io, synced, root: local.root, machine, tell: opts.tell, log, open: openForNews })
    const [open, closed, files] = await Promise.all([index.read('open'), index.read('closed'), folders.files()])
    // Cut between its two files, a write leaves an issue in both: the one that is as the folder says is the good one.
    const rows = new Map<string, Row[]>()
    for (const row of [...open, ...closed]) rows.set(row.summary.id, [...rows.get(row.summary.id) ?? [], row])
    const served = { open: 0, closed: 0 }
    // With no index there is nothing to lose: it is written along the way, and a first start that is cut does not begin again.
    starting = rows.size > 0
    await mapLimit([...byIssue(files)], BOOT_CONCURRENCY, async ([id, listed]) => {
      if (disposed) throw new Error('o tether foi fechado antes de as issues abrirem')
      try {
        const own = await local.stampOf(id)
        const mark = markOf(listed, machine)
        const known = rows.get(id)
        const row = known?.find((r) => r.mark === mark && r.own === own)
        if (row) { memory.putRow(row); served[row.summary.stage === 'closed' ? 'closed' : 'open']++; return }
        const found = await load(id, { listed })
        if (!found) return
        // A window may still have it as it was: what changed with nobody here to tell it counts as an arrival.
        const missed = known !== undefined && known.every((r) => r.print !== found.print)
        const next = { ...found.view.local, rev: found.view.local.rev + 1 }
        remember(id, missed ? { ...found, view: openView(id, found.files.texts, next, machine)! } : found, { hold: false, own })
        tellProblems(id, found.view.problems)
        if (missed) { await keepLocal(id, next, found.view.local); await settled(id, found) }
      } catch (e) {
        unread.set(id, reasonOf(e))
        log(`issues: ${id} ficou fora da lista. ${reasonOf(e)}`)
      }
    })
    if (served.open !== open.length) memory.unsaved.add('open')
    if (served.closed !== closed.length) memory.unsaved.add('closed')
    // The index does not have what waits for a choice, and the first list does. Not in the queues: an act already in one waits for this.
    const lost = await conflicts.all().catch((e: unknown) => { log(`issues: as versões que perderam para as de outra máquina não foram lidas: ${reasonOf(e)}`); return new Map<string, never>() })
    await mapLimit([...lost.keys()], BOOT_CONCURRENCY, (id) => current(id, { passing: true, lost: true })
      .then(() => {}, (e: unknown) => log(`issues: ${id} tem uma versão que perdeu para a de outra máquina, e ela não foi olhada: ${reasonOf(e)}; ela segue guardada na lixeira da sincronização`)))
    starting = false
    indexChanged()
    // Not waited for: the record is open without it, and what arrives is looked at after it.
    void news?.begin(byIssue(files))
  }

  /** An issue as it is now, for who tells its news; undefined while it is still arriving. */
  const openForNews = (id: string): ReturnType<Parameters<typeof openNews>[0]['open']> => queue(id, async () => {
    const { view } = await current(id, { passing: true })
    return { issue: memory.issueNow(view.issue), doc: docNow(view.doc), born: view.parts.machine }
  }).catch((e: unknown) => { if (isNoIssue(e)) return undefined; throw e })

  function byIssue(files: readonly SyncedFile[]): Map<string, SyncedFile[]> {
    const out = new Map<string, SyncedFile[]>()
    for (const f of files) {
      const id = issueOfPath(f.path)
      if (id === undefined || !ISSUE_ID_RE.test(id)) continue
      const own = out.get(id)
      if (own) own.push(f); else out.set(id, [f])
    }
    return out
  }

  // ---- the index -----------------------------------------------------------------------------

  /** It is written after the delay, once for all that changes until then. */
  function indexChanged(): void {
    if (timer !== undefined || disposed || starting || (loose.size === 0 && memory.unsaved.size === 0)) return
    timer = setTimeout(() => {
      timer = undefined
      writeIndex().catch((e: unknown) => log(`issues: o índice das issues não foi gravado (${reasonOf(e)}); a próxima mudança tenta de novo e, sem ela, o próximo início relê as issues mudadas`))
    }, opts.flushMs ?? INDEX_FLUSH_MS)
    timer.unref()
  }

  /** `quick`: an issue whose texts are not in memory is left for the next start to read. */
  const writeIndex = (quick = false): Promise<void> => queue('\0index', async () => {
    clearTimeout(timer)
    timer = undefined
    await mapLimit([...loose].filter((id) => !quick || held.has(id)), SETTLE_CONCURRENCY, (id) => queue(id, async () => {
      if (loose.has(id)) await settled(id, await current(id, { passing: true }))
    }).catch((e: unknown) => { if (!isNoIssue(e)) log(`issues: ${id} fica fora do índice por enquanto: ${reasonOf(e)}`) }))
    // The closed ones first: cut between the two, an issue that just closed is in both files, and only one is as the folder says.
    for (const which of ['closed', 'open'] as const) {
      if (!memory.unsaved.has(which)) continue
      const there = which === 'closed' ? await index.read('closed') : []
      memory.unsaved.delete(which)
      const { rows, saved } = which === 'closed' ? memory.closedRows(there) : { rows: memory.openRows(), saved: () => {} }
      try { await index.write(which, rows) } catch (e) { memory.unsaved.add(which); throw e }
      saved()
    }
  })

  /** The summaries of the closed issues, for one answer; read in the lane of the index, so no write of it is half seen. */
  const closedOnes = (): Promise<ReadonlyMap<string, Summary>> => queue('\0index', async () => {
    const { found, missing } = memory.closedOver(await index.read('closed'))
    if (missing.length === 0) return found
    log(`issues: ${missing.length} fechada(s) sem resumo no índice (${missing.slice(0, 5).join(', ')}); lidas da pasta`)
    await mapLimit(missing, BOOT_CONCURRENCY, (id) => queue(id, async () => {
      const { summary } = (await current(id, { passing: true })).view
      memory.keep(summary)
      found.set(id, summary)
    }).catch((e: unknown) => { if (!isNoIssue(e)) log(`issues: ${id} ficou fora desta lista: ${reasonOf(e)}`) }))
    indexChanged()
    return found
  })

  // ---- what arrives --------------------------------------------------------------------------

  /** Issues to look at, each with the paths told of it, until its turn comes: what is told meanwhile is one look. */
  const due = new Map<string, { named: Set<string>; done: Promise<void> }>()
  const looks = limiter(BOOT_CONCURRENCY)

  /** Outside the issue's queue until there is room, so an act on it does not wait for the others. */
  function look(id: string, paths: readonly string[]): Promise<void> {
    const waiting = due.get(id)
    if (waiting) { for (const p of paths) waiting.named.add(p); return waiting.done }
    const named = new Set(paths)
    const done = looks(() => queue(id, async () => {
      due.delete(id)
      if (id !== creating) await current(id, { named, passing: true, lost: true })
    })).catch((e: unknown) => { if (!isNoIssue(e)) log(`issues: ${id} não foi relida depois do que chegou: ${reasonOf(e)}`) })
    due.set(id, { named, done })
    return done
  }

  async function arrived(paths?: readonly string[]): Promise<void> {
    await ready
    if (disposed) return
    // A claim that came may have taken a block of ours.
    const claims = paths === undefined || paths.some((p) => p.startsWith(`${NUMBERS}/`)) ? sent() : undefined
    if (paths !== undefined) {
      const told = new Map<string, string[]>()
      for (const p of paths) { const id = issueOfPath(p); if (id !== undefined && ISSUE_ID_RE.test(id)) told.set(id, [...told.get(id) ?? [], p]) }
      await Promise.all([...told].map(([id, own]) => look(id, own)))
      if (news) {
        const some = [...told].filter(([id, own]) => news!.isNew(id) || own.some((p) => p.startsWith(`${activityDir(id)}/`)))
        await news.look(new Map(await mapLimit(some, BOOT_CONCURRENCY, async ([id]) => [id, await folders.files(id)] as const)))
      }
      await claims
      return
    }
    // An issue whose files are as they were is not read. One an act just wrote in has no stamps: it is looked at.
    const listed = byIssue(await folders.files())
    const lost = await conflicts.all()
    const ids = [...new Set([...listed.keys(), ...memory.ids()])].filter((id) => {
      const files = listed.get(id)
      return files === undefined || lost.has(id) || memory.waiting.has(id) || memory.get(id)?.stamps?.mark !== markOf(files, machine)
    })
    await Promise.all(ids.map((id) => look(id, [])))
    await news?.look(listed)
    await claims
  }

  // ---- numbers -------------------------------------------------------------------------------

  const inUse: InUse = (number) => memory.has(number)
  /** Issues with no number that this machine has nothing to do about: born on another one, or with a part for it that cannot be read. */
  const notOurs = new Set<string>()

  /** One look at a time: asked again meanwhile, it looks once more after. */
  const sent = (): Promise<void> => queue('\0numbers', async () => {
    await ready
    if (disposed || !opts.numbers) return
    await opts.numbers.check?.(inUse)
    for (const id of memory.unnumbered()) {
      if (disposed) return
      if (id === creating || notOurs.has(id)) continue
      if (!await giveNumber(id)) return
    }
  }).catch((e: unknown) => log(`issues: os números não foram conferidos: ${reasonOf(e)}; o próximo envio confere de novo`))

  /** The number of an issue born without one, in a part of its own (`partes/numero.json`) that only the machine where it was born writes, once. False: there is none to give for now. */
  async function giveNumber(id: string): Promise<boolean> {
    let number: number | undefined
    let none = false
    await act(id, async ({ view, files }) => {
      if (view.issue.number > 0) return undefined
      if (view.parts.machine !== machine || files.texts.has(NUMBER)) { notOurs.add(id); return undefined }
      number ??= await opts.numbers!.next(inUse)
      if (number === undefined) { none = true; return undefined }
      // Nobody acted on the issue: who changed it last, and when, stay.
      return { issue: { ...view.issue, number }, description: view.description, doc: view.doc, ...NOTHING, entries: [] }
    }).catch((e: unknown) => { if (!isNoIssue(e)) log(`issues: ${id} segue sem número: ${reasonOf(e)}`) })
    return !none
  }

  // Before the folder is listed: what arrives during the start waits for it and is compared after.
  const listening = synced.onDidChange(({ paths }) => { arrived(paths).catch((e: unknown) => log(`issues: o que chegou de outra máquina não foi lido: ${reasonOf(e)}`)) })

  const sending = synced.onDidSend(() => { void sent() })

  const ready = boot()
  // Whoever awaits it gets the failure; with nobody awaiting it must not be an unhandled rejection.
  ready.then(sent, (e: unknown) => log(`issues: a pasta das issues não abriu: ${reasonOf(e)}`))

  // ---- acts ----------------------------------------------------------------------------------

  const stampOf = (who: Who, mark?: string): Stamp => ({ by: who.id, byName: who.name, at: now().toISOString(), find: memory.find, ...(mark ? { mark } : {}) })
  /** This machine in an issue: the mark is chosen at its first act there and kept. */
  const hereIn = ({ files, view }: Loaded): Here => ({ machine, mark: view.local.mark ?? machineMark(machine, marksIn(files.texts, [...files.machines, ...(view.parts.machine === undefined ? [] : [view.parts.machine])], machine)) })
  const stampIn = (cur: Loaded, who: Who): Stamp => stampOf(who, idMark(cur.view.parts.machine, machine, hereIn(cur).mark))

  const docNow = (doc: ItemsDoc): ItemsDoc => ({ ...doc, plan: memory.itemsNow(doc.plan) })
  const answer = ({ issue, description, doc, summary }: View, did: Pick<Acted, 'changed' | 'removed' | 'entries'>): Acted =>
    ({ issue: memory.issueNow(issue), description, doc: docNow(doc), summary: memory.shown(summary), changed: memory.itemsNow(did.changed), removed: did.removed, entries: did.entries })

  /** The view after a write, dated by the act also when no part says so. */
  function viewAfter(id: string, files: FolderFiles, after: Pick<After, 'issue' | 'doc'>, kept: IssueLocal): View {
    const view = openView(id, files.texts, kept, machine)!
    const [issueLate, docLate] = [after.issue.updated > view.issue.updated, after.doc.updated > view.doc.updated]
    return !issueLate && !docLate ? view : openView(id, files.texts, { ...kept, ...(issueLate ? { issueStamp: datedBy(after.issue) } : {}), ...(docLate ? { docStamp: datedBy(after.doc) } : {}) }, machine)!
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
      const wrote: Wrote = write.size === 0 ? { written: [] } : await folders.write(id, write, cur.files.texts).catch(async (e: unknown) => { await step.undo?.(); throw e })
      if (wrote.moved !== undefined) {
        await step.undo?.()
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
      const told = await tellActivity(id, step.entries)
      await step.after?.(told)
      const newBody = step.body || step.description !== cur.view.description || step.issue.visionChange !== cur.view.issue.visionChange
      emit({
        id, rev: view.doc.rev, summary: view.summary,
        ...(step.changed.length > 0 ? { items: step.changed } : {}), ...(step.removed.length > 0 ? { removed: step.removed } : {}),
        ...(newBody ? { description: true as const } : {}), ...(step.files ? { attachments: true as const } : {}),
      })
      return answer(view, step)
    }
  })

  /** False when it could not be written. */
  const tellActivity = (id: string, entries: readonly ActivityEntry[]): Promise<boolean> => appendActivity(synced, activityDir(id), machine, entries)
    .then(() => true, (e: unknown) => { log(`issues: a mudança de ${entries[0]?.byName ?? 'alguém'} (${entries.map((x) => x.act).join(', ')}) ficou gravada na issue, mas não na atividade de ${id}: ${reasonOf(e)}`); return false })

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
      const view = openView(id, files.texts, next, machine)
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

  // ---- two versions of one part ----------------------------------------------------------------

  /** The choices that wait in an issue. What a rule can settle by now is settled first. */
  const pendingIn = async ({ view, files }: Loaded) => conflicts.pending(view, files, (await conflicts.all()).get(view.issue.id) ?? [])

  const choose: NonNullable<IssuesStore['choose']> = (id, who, a) => act(id, async (cur) => {
    if (who.id !== USER) throw new IssueError('not-moderator', 'entre duas versões de uma parte da issue só a pessoa escolhe. Nada foi gravado.')
    const all = await pendingIn(cur)
    const p = all.find((x) => x.conflict.id === a.conflict)
    if (!p) throw new IssueError('no-conflict', 'essa escolha não espera mais: já foi feita, ou as duas versões ficaram iguais. Veja as que esperam. Nada foi gravado.')
    const { conflict } = p
    const changedMeanwhile = (): IssueError => new IssueError('conflict-changed', `${conflict.label} mudou enquanto você olhava; veja as duas versões de novo e escolha. Nada foi gravado.`)
    if (conflict.shown !== a.shown) throw changedMeanwhile()
    if (!conflict.choices.includes(a.choice)) throw new IssueError('bad-state', `${conflict.label}: ${conflict.problem ? `${conflict.problem.why}. ` : ''}${conflict.note ? `${conflict.note} ` : ''}Isso não dá para escolher aqui. Nada foi gravado.`)
    const { issue, description, doc } = cur.view
    const { write, entry } = chosen({ path: p.path, choice: a.choice, standing: p.standing, written: p.written, texts: cur.files.texts, ...(a.text === undefined ? {} : { text: a.text }), ...(conflict.problem ? { why: conflict.problem.why } : {}) }, p.around, stampOf(who))
    const others = new Map<string, number>()
    const lives = a.choice === 'take' ? conflict.written : conflict.standing
    if (p.restore && lives.removed === undefined) {
      // Before the entry, as with a new attachment: stopped in between, the bytes are nobody's.
      const data = await readFile(p.restore.from).catch(() => undefined)
      if (!data || createHash('sha256').update(data).digest('hex') !== p.restore.sha256) throw changedMeanwhile()
      await synced.write(folders.path(id, `anexos/${p.restore.disk}`), data, { was: null })
        .catch((e: unknown) => { throw (e as { code?: string } | null)?.code === 'changed' ? changedMeanwhile() : e })
      others.set(`anexos/${p.restore.disk}`, data.byteLength)
    }
    await conflicts.note(id, { lost: p.same, path: p.path, was: p.standing ?? null, text: write.get(p.path) ?? null, entry })
    // The issue is dated by its parts, and the one that goes may have been the latest of them.
    const dated = write.size === 0 ? cur.view : openView(id, new Map([...cur.files.texts, ...write]), cur.view.local, machine)!
    return {
      issue: { ...issue, ...datedBy(dated.issue) }, description, doc: { ...doc, ...datedBy(dated.doc), rev: doc.rev + 1 }, ...NOTHING, entries: [entry], itemEntries: [], files: true, body: true, more: write, others,
      undo: () => conflicts.drop(id),
      after: async (told) => {
        // With its line owed, the note stays: the next look writes the line, and only then settles.
        if (!told) return
        try { for (const lost of p.same) await synced.settle(lost) } catch (e) { log(`issues: a escolha em ${id} foi gravada, e a versão que ela resolveu ainda não saiu da lista: ${reasonOf(e)}; a próxima olhada a tira`); return }
        await conflicts.drop(id).catch((e: unknown) => log(`issues: a anotação da escolha feita em ${id} ficou: ${reasonOf(e)}`))
        const now = held.get(id)!
        const { files } = await sift(id, now)
        if (files !== now.files) remember(id, { files, print: printOf(files), view: openView(id, files.texts, now.view.local, machine)! })
      },
    }
  })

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
    const step = fileStep(cur, stamp, 'block', `${f.block === undefined ? 'escreveu' : 'trocou'} o bloco do anexo ${f.name} (${text.length} caracteres)`, fileBlock(f.id), { text, removed: undefined })
    const { raw } = cur.view.parts
    const kept = keptBlock(fileBlock(f.id), raw.get(fileBlock(f.id)))
    return kept && !raw.has(kept[0]) ? { ...step, more: new Map([kept, ...step.more!]) } : step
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
      return { ...await memory.list(q, closedOnes), broken: unread.size }
    },

    get: (id) => reading(id, ({ view }) => {
      const usedAway = view.parts.elsewhere.filter((u) => u.state === 'in-use').map(({ id: u, text, kind, machine: at }): UsedAway => ({ id: u, text, kind, ...(at === machine ? { lost: true as const } : {}) }))
      return { issue: memory.issueNow(view.issue), description: view.description, doc: docNow(view.doc), summary: memory.shown(view.summary), ...(usedAway.length > 0 ? { usedAway } : {}) }
    }),

    // One creation at a time: the number and the id are taken here, and the others only see the issue when it is whole.
    create: (input, who) => queue('\0create', async () => {
      await ready
      const id = creating = await freeId()
      const stamp = stampOf(who)
      const { issue: born, entries: opened } = openIssue({ ...input, id, number: 0 }, stamp)
      const empty = emptyItems(stamp)
      const planned = input.plan === undefined ? undefined : applyOutline(empty, { outline: input.plan }, stamp)
      const full = input.deliverables?.length ? addDeliverables(planned?.doc ?? empty, input.deliverables, stamp) : undefined
      const flowed = input.workflow ? setRules((full ?? planned)?.doc ?? empty, input.workflow.rules, stamp, { wf: input.workflow.wf, said: `começou com o workflow "${input.workflow.wf.fromName}"` }) : undefined
      const doc: ItemsDoc = { ...(flowed ?? full ?? planned)?.doc ?? empty, rev: 1 }
      const entries = [...opened, ...planned?.entries ?? [], ...full?.entries ?? [], ...flowed?.entries ?? []]
      // Nothing refuses it any more: a number is taken only now.
      const issue: Issue = { ...markStarted(born, empty, doc, stamp.at), number: (await opts.numbers?.next(inUse)) ?? 0 }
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
      // The record goes last and tells the issue is whole: before it, what is written is nobody's issue.
      const at = (path: string): [string, string] => [folders.path(id, path), parts.get(path)!]
      await synced.writeNew([...[...parts.keys()].filter((p) => p !== RECORD).map(at), newActivity(activityDir(id), machine, entries), at(RECORD)])
      const files: FolderFiles = { texts: parts, seen: new Map(), others: new Map(), machines: new Set([machine]) }
      const view = openView(id, parts, kept, machine)!
      remember(id, { files, print: printOf(files), view })
      creating = undefined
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
      const r = rule(cur.view.doc, stampIn(cur, who), memory.issueNow(cur.view.issue), cur.view.description, name)
      return r.doc === cur.view.doc ? undefined : withItems(cur, r)
    }),

    actOnIssue: (id, who, rule) => act(id, (cur) => {
      const { issue, description, doc } = cur.view
      const r = rule({ issue: memory.issueNow(issue), description, doc }, stampIn(cur, who))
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
      return readActivity(synced, activityDir(id), machine, q)
    },

    async usesOf(workflow, o = {}) {
      await ready
      const open = memory.followersOpen(workflow)
      return o.closed === false ? { open } : { open, closed: await memory.followersClosed(workflow, closedOnes) }
    },
    async useCounts() { await ready; return memory.useCounts() },
    idOfNumber: (number) => memory.idOfNumber(number),
    numberOf: (id) => memory.get(id)?.number,
    watches: () => memory.watches(),
    closedAt: (id) => memory.get(id)?.closedAt,
    issuesOfChannel: (channel) => memory.issuesOfChannel(channel),
    broken: () => [...unread].map(([id, reason]) => ({ id, reason })),
    memoryEntries: () => memory.size,

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    conflicts: (id) => queue(id, async () => { await ready; return (await pendingIn(await current(id, { lost: true }))).map((p) => p.conflict) }),
    choose,

    arrived,
    sent,
    problems: () => memory.ids().flatMap((id) => memory.get(id)!.problems.map((p) => ({ id, ...p }))),

    async flush() {
      await ready
      await writeIndex()
      await news?.flush()
    },
    async dispose() {
      disposed = true
      listening.dispose()
      sending.dispose()
      if (!await ready.then(() => true, () => false)) return
      await news?.flush()
      await writeIndex(true)
    },
  }
}
