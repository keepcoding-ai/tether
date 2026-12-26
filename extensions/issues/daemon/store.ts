// The issues' record on disk and its index in memory. All disk goes through the daemon's `io` (asynchronous, FIFO).
//
//   <home>/issues/index.json                 { version, nextNumber, issues: summary + marks }   the open issues; a cache: rebuilt from the folders
//   <home>/issues/closed.json                { version, issues: summary + marks }               the closed ones; a cache too
//   <home>/issues/<id>/ISSUE.md              front matter + description, byte for byte
//   <home>/issues/<id>/items.json            questions, plan, what is the person's, deliverables
//   <home>/issues/<id>/activity.jsonl        one JSON line per entry; only grows
//
// An act reads its issue's two files fresh (a hand edit counts), applies a pure rule and writes ONE of them, once; the summary
// comes from what the act left in hand, so no act costs by how many issues there are. Acts of one issue run one after another.
//
// A hand edit is seen by comparing what the index recorded of each of the two files (the marks: mtime, size in bytes and a short
// hash of the text). An act already holds both texts, so it compares the hash: any edit shows, whatever the clock says. Boot reads
// no file it can avoid and compares mtime and size only. What a write records is the text WE wrote (its bytes and hash), never what
// is on disk afterwards; only the mtime comes from a stat, and it is 0 (never matches) when the size found is not ours.
// What remains: an edit of the same size, in the same instant as the last write, that nobody reads before a restart.
//
// Closed issues do not live in memory: only what `#N`, the channels, the count and an act need of them (number, channel, the
// hashes of the two files). Their summaries live in closed.json, rewritten in the index's batch only when an issue closes, reopens or
// changes while closed; a `list` that asks for closed issues, or that filters them to count them, reads it for that call and drops it.
// An index.json of an older version, closed issues included, is split at boot: they move to closed.json without reading their folders.
//
// What a crash can leave: every file is replaced whole, and a new issue's ISSUE.md is written last, so a creation cut in the
// middle is a folder without ISSUE.md that nobody was told about. The index is written in batch: what it misses has other
// marks than the ones it recorded, and the next boot reads those issues again, and only those. An index of the old format
// (no sizes, no hashes) has its issues read once more.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { REMOVED_DIR, safeAttachmentName } from '../../../app/shared/records/names.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import { parseFrontmatter, stringifyFrontmatter } from '../../../app/shared/records/frontmatter.ts'
import { base36, defaultRandom } from '../../../app/shared/records/ids.ts'
import { createKeyedQueue } from '../../../app/shared/records/keyed-queue.ts'
import { mapLimit } from '../../../src/core/limit.ts'
import { listAttachmentFiles, moveToRemoved, putAttachment, removeAttachment } from '../../../src/daemon/attachment-files.ts'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import { addDeliverables, applyBlock, dropDeliveryFile } from '../item-rules.ts'
import { applyOutline } from '../outline-rules.ts'
import { setRules } from '../workflow-rules.ts'
import type { ActResult } from '../plan-rules.ts'
import { derivePlan } from '../plan-walk.ts'
import { watchOf } from '../hold-watch.ts'
import { canReturn, entryOf as activityEntry, ISSUE_ID_RE, IssueError, ITEM_ID_RE, markStarted, newIssueId, openIssue, parseIssueRef, summaryOf, touched, type IssueFinder, type IssueResult, type Stamp, type Who } from '../rules.ts'
import { issueNo } from '../words.ts'
import {
  ActivityEntry, ClosedFile, emptyItems, IndexFile, issueFrontMatter, ItemsDoc, readIssue, readStoredJson,
  type AppListArgs, type ArgsOf, type ChangedItem, type IndexEntry, type Issue, type IssueAttachment, type IssueEvent, type Stage, type Summary, type Watch, type Wf,
} from '../schema.ts'

/** The index is written at most this long after the first change it does not have yet. */
export const INDEX_FLUSH_MS = 5000
/** Issues looked at together at boot: the disk lane is shared with the rest of tetherd. */
const BOOT_CONCURRENCY = 16
const LIST_DEFAULT = 50
const LIST_MAX = 200
const ACTIVITY_DEFAULT = 50
const ACTIVITY_MAX = 200
const ID_TRIES = 50
/** What an attachment refusal says: the cause and the next step. */
export const ATTACH_WORDS = {
  'bad-name': 'o nome do arquivo não serve (vazio, escondido ou só separadores); passe name com um nome simples, como notas.md',
  'no-source': 'não há arquivo no path dado; confira o caminho (um arquivo desta máquina, não uma pasta) e repita',
  'no-attachment': 'não há anexo com esse nome nesta issue; veja os nomes com `read`',
  'other-file': 'o anexo com esse nome já é outro arquivo, ou foi tirado da issue; nada foi gravado. Veja os anexos com `read`',
} as const
const ATTACH_ID_CHARS = 7

export interface StoreOptions {
  io: DaemonIo
  home: string
  now?: () => Date
  /** A base36 chunk; ids are cut from it. */
  random?: () => string
  log?: (msg: string) => void
  flushMs?: number
  /** `Summary.ask` of an open issue, given what of it is stopped. Called for each summary that leaves the store: it answers from memory. Absent: no summary has one. */
  ask?: (issue: Pick<Summary, 'owner' | 'pause'>, stopped: NonNullable<Watch['stopped']>) => Summary['ask']
}

/** The filters of the verb `list`, with the agents already resolved to slot ids, plus the app's `open_only`. */
export type ListQuery = AppListArgs
export interface ListPage {
  issues: Summary[]
  /** How many match, beyond the page. */
  total: number
  /** The same filters but the stage ones (`stage`, `closed`): how many are in each stage. */
  counts: Record<Stage, number>
  next?: string
  /** Hibernated issues the filters would match but the list leaves out (ask for them with `pause`, `batch` or `canReturn`). */
  hibernated?: number
  /** Folders left out because their files do not validate. */
  broken: number
}
export interface CreateInput {
  title: string; person: Who; owner?: Who; to?: Who; tags?: readonly string[]; channel?: string; desk?: string
  description?: string; plan?: string; deliverables?: NonNullable<ArgsOf<'create'>['deliverables']>
  /** The rules the issue starts with, and where they come from. */
  workflow?: { rules: string[]; wf: Wf }
}
/** Whose an issue is and where it lives: what says who reaches it. */
export type Ties = Pick<Summary, 'owner' | 'to' | 'openedBy' | 'channel' | 'desk'>
/** An open issue the clock follows. */
export interface Watched { summary: Summary; watch: Watch }
/** An issue as its files are now. */
export interface IssueRecord { issue: Issue; description: string; doc: ItemsDoc; summary: Summary }
/** The same after an act. An act that changed nothing has no entries, nothing changed and nothing removed. */
export interface Acted extends IssueRecord { changed: ChangedItem[]; removed: string[]; entries: ActivityEntry[] }
/** An entry as read back; `n` is its line in the file (1-based), the cursor of `before`. */
export type ActivityRead = ActivityEntry & { n: number }
export interface BrokenFolder { id: string; reason: string }

/** `file`: the attachment the act names, as the folder spells it ("" and undefined come as they were given). */
export type ItemsRule = (doc: ItemsDoc, stamp: Stamp, issue: Issue, description: string, file?: string) => ActResult
/** `description`: the new body, when the act changes it. `items`: what the act does to the items, when it changes them too. */
export type IssueRule = (cur: { issue: Issue; description: string; doc: ItemsDoc }, stamp: Stamp) => IssueResult & { description?: string; items?: ActResult }

export interface IssuesStore {
  ready: Promise<void>
  /** From memory: no issue's file is read. With `sees`, the issues it refuses are not there: neither listed nor counted (and then no broken folder is counted). */
  list(q?: ListQuery, sees?: (s: Summary) => boolean): Promise<ListPage>
  /** Fresh from disk. */
  get(id: string): Promise<IssueRecord>
  create(input: CreateInput, who: Who): Promise<Acted>
  /** An act on the items: one write of items.json. `file`: an attachment the act names, looked for in the issue's queue before the rule; one that is not there refuses the act. */
  actOnItems(id: string, who: Who, rule: ItemsRule, file?: string): Promise<Acted>
  /**
   * An act on the issue itself: one write of ISSUE.md; `rev`, which counts items.json, stays. One that changes the items too writes
   * items.json first and then ISSUE.md, and tells both as one act; if ISSUE.md fails, what the items say is true, recorded and told,
   * and the act is refused saying what was not done.
   */
  actOnIssue(id: string, who: Who, rule: IssueRule): Promise<Acted>
  /** Writes (or, with "", takes out) the markdown block of an item, in the same act that flags the item, or of an attachment (`file:<name>`). With `fileId`, only if the attachment is still that one (looked at in the issue's queue, with the write). Fresh files; nothing in memory. */
  setBlock(id: string, who: Who, item: string, text: string, fileId?: string): Promise<Acted>
  /** The text of the block of an item or of an attachment (`file:<name>`), read now; undefined when it has none. */
  readBlock(id: string, item: string): Promise<string | undefined>
  /** Puts a file in the issue's attachments (a copy of `sourcePath`, or `bytes`); answers the name it got. */
  attach(id: string, who: Who, o: { name?: string; sourcePath?: string; bytes?: Uint8Array; mark?: string }): Promise<Acted & { name: string }>
  /** Sets the short mark of an attachment that is there; "" takes it out. */
  markAttachment(id: string, who: Who, name: string, mark: string): Promise<Acted & { name: string }>
  /** Takes the attachment off the deliverables that point to it and moves it to attachments/.removed/, its block to blocks/files/.removed/; attachments/.removed/.by.json keeps its id and its mark and says which block was its. */
  detach(id: string, who: Who, name: string): Promise<Acted>
  /** Where the attachments are on disk: the folder, or one file of it by name (a name that is not a plain file name is refused). */
  attachmentPath(id: string, name?: string): Promise<string>
  /** The attachments folder, read now: who put each one comes from attachments/.by.json (a file put there by hand has no author). */
  attachments(id: string): Promise<IssueAttachment[]>
  /** Newest first. */
  activity(id: string, q?: { limit?: number; before?: number }): Promise<ActivityRead[]>
  idOfNumber(number: number): string | undefined
  /** The open issues (memory only) whose rules were copied from a shared workflow; with `closed` not false, also how many closed ones were (closed.json read now, for this call only). */
  usesOf(workflow: string, o?: { closed?: boolean }): Promise<{ open: Summary[]; closed?: number }>
  /** How many open issues follow each shared workflow, in one pass over memory; no closed issue is read. */
  useCounts(): Promise<Map<string, number>>
  /** The number of an issue that exists (open or closed), from memory. */
  numberOf(id: string): number | undefined
  /** Of an issue open or closed, from memory. */
  tiesOf(id: string): Ties | undefined
  /** The open issues with something the clock of the impediments follows, from memory. */
  watches(): Watched[]
  /** When a closed issue closed, from memory; undefined while it is open, or when there is none. */
  closedAt(id: string): string | undefined
  /** The issues tied to a channel. */
  issuesOfChannel(channel: string): string[]
  broken(): BrokenFolder[]
  /** For tests: how many issue summaries are held in memory (the open ones, plus closed ones not yet in closed.json). */
  memoryEntries(): number
  onChange(listener: (e: IssueEvent) => void): () => void
  /** Writes the index now if it has something new. */
  flush(): Promise<void>
  /** Stops the timer and flushes. */
  dispose(): Promise<void>
}

type Times = IndexEntry['mtimes']
type Hashes = { issue: string; items: string }
/** What the index knows of the two files: when, how big, and a short hash of the text. */
interface Marks { mtimes: Times; sizes: Times; hashes: Hashes }
type File = 'issue' | 'items'
/** What attachments/.by.json keeps of a file: who put it (nobody known for one put there by hand) its short mark and the id its `attach` gave it. */
interface FileNote { by?: string; byName?: string; mark?: string; id?: string; /** Only in .removed/: the name its block has in blocks/files/.removed/. */ block?: string }
interface Entry { summary: Summary; marks: Marks; /** What `text` searches, folded. */ haystack: string; /** What the clock of the impediments follows; none in a closed issue. */ watch?: Watch }
/** What memory keeps of a closed issue: what `#N`, the channels and the reach need, when it closed (an impediment may wait for it), and the hashes an act compares. */
interface ClosedMark extends Ties { number: number; closedAt?: string; hashes: Hashes }
interface Loaded extends IssueRecord { marks: Marks; watch?: Watch }
/** What an act leaves to write: `write` gives the text it put in `file`. */
interface Step { issue: Issue; description: string; doc: ItemsDoc; changed: ChangedItem[]; removed: string[]; entries: ActivityEntry[]; newBody?: true; /** The attachments folder changed (the event says so). */ files?: true; file: File; write(): Promise<string>; /** The issue as the act leaves it, written to ISSUE.md after `write` put the items in items.json. */ then?: Pick<Step, 'issue' | 'description' | 'entries' | 'newBody'> }

const isMissing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
const haystackOf = (s: Summary): string => fold([`${issueNo(s.number)} ${s.number} issue#${s.number}`, s.title, ...s.tags, s.ownerName ?? ''].join('\n'))
const sameTimes = (a: Times, b: Times): boolean => a.issue === b.issue && a.items === b.items
const hashOf = (text: string): string => createHash('sha1').update(text).digest('base64url').slice(0, 16)
/** The entry's marks, or undefined for an entry of the old format, of an older shape of summary, or open and without its watch (it has to be read again). Only shape 6 counts, for closed issues too: they also carry `started`. */
const marksOf = (e: IndexEntry): Marks | undefined => (e.sizes && e.hashes && e.shape === 6 && (e.watch !== undefined || e.stage === 'closed') ? { mtimes: e.mtimes, sizes: e.sizes, hashes: e.hashes } : undefined)
const pauseAsked = (q: ListQuery): boolean => q.pause !== undefined || q.batch !== undefined || q.canReturn !== undefined
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

type Position = Pick<Summary, 'updated' | 'id'>
/** Newest first; the id breaks ties, so a cursor is exact. */
const byNewest = (a: Position, b: Position): number => compare(b.updated, a.updated) || compare(a.id, b.id)

function readCursor(cursor: string): Position {
  const [updated, id, ...rest] = cursor.split('|')
  if (!updated || !id || rest.length > 0 || !ISSUE_ID_RE.test(id)) throw new IssueError('bad-arg', `cursor: "${cursor}" não é um cursor de list; use o next da página anterior, ou tire o cursor para começar do início`)
  return { updated, id }
}

export function openIssuesStore(opts: StoreOptions): IssuesStore {
  const { io } = opts
  const root = join(opts.home, 'issues')
  const indexPath = join(root, 'index.json')
  const closedPath = join(root, 'closed.json')
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? defaultRandom
  const log = opts.log ?? ((): void => {})
  const issuePath = (id: string): string => join(root, id, 'ISSUE.md')
  const itemsPath = (id: string): string => join(root, id, 'items.json')
  const activityPath = (id: string): string => join(root, id, 'activity.jsonl')
  const blocksDir = (id: string): string => join(root, id, 'blocks')
  const blockPath = (id: string, item: string): string => join(blocksDir(id), `${item}.md`)
  /** The blocks of the attachments: a folder of their own, so none meets an item's `p3.md`. */
  const fileBlocksDir = (id: string): string => join(blocksDir(id), 'files')
  /** An attachment's name comes from outside: its block is named by the hash of it, so no length, accent, dot or reserved name reaches the disk. Hex, as a folder may not tell the case. */
  const fileBlockName = (name: string): string => `${createHash('sha256').update(name).digest('hex').slice(0, 40)}.md`
  const attachDir = (id: string): string => join(root, id, 'attachments')
  /** Who put each attachment: the folder alone does not say. Hidden, so it is never listed or taken as a file name. */
  const notesPath = (dir: string): string => join(dir, '.by.json')
  const attachFail = (code: keyof typeof ATTACH_WORDS): IssueError => new IssueError(code, ATTACH_WORDS[code])
  /** A Map, as the names come from outside: one like `__proto__` is a key like any other. */
  async function readNotes(dir: string): Promise<Map<string, FileNote>> {
    const text = await io.tryReadText(notesPath(dir))
    if (text === undefined) return new Map()
    try {
      const j: unknown = JSON.parse(text)
      return new Map(j !== null && typeof j === 'object' && !Array.isArray(j) ? Object.entries(j as Record<string, FileNote>) : [])
    } catch { return new Map() }
  }
  const writeNotes = (dir: string, notes: Map<string, FileNote>): Promise<void> => io.writeTextAtomic(notesPath(dir), `${JSON.stringify(Object.fromEntries(notes))}\n`)
  const namesIn = async (dir: string): Promise<string[]> => {
    try { return (await io.readdir(dir)).filter((e) => e.isFile && !e.name.startsWith('.')).map((e) => e.name) } catch (e) { if (isMissing(e)) return []; throw e }
  }
  function wantPlainName(name: string): string {
    const safe = safeAttachmentName(name)
    if (!safe || safe !== name) throw attachFail('bad-name')
    return safe
  }
  /** The attachment `name` as the folder spells it (a disk that does not tell the case finds it by another spelling; its block and its mark go by the real one). */
  async function attachmentOnDisk(id: string, name: string): Promise<string> {
    wantPlainName(name)
    const names = await namesIn(attachDir(id))
    if (names.includes(name)) return name
    const like = names.filter((n) => n.normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase())
    if (like.length !== 1 || !(await io.exists(join(attachDir(id), name)))) throw attachFail('no-attachment')
    return like[0]!
  }
  /** The same for an item that points to the attachment: the refusal also says to attach it first. */
  const attachmentToPoint = (id: string, name: string): Promise<string> => attachmentOnDisk(id, name).catch((e: unknown) => {
    throw e instanceof IssueError && e.code === 'no-attachment' ? new IssueError(e.code, `${e.message}, ou anexe antes com \`attach\``) : e
  })
  /** Moves the block of an attachment to blocks/files/.removed/; answers the name it has there, or undefined when there was none. */
  async function dropFileBlock(id: string, name: string): Promise<string | undefined> {
    const dir = fileBlocksDir(id)
    return (await io.exists(join(dir, fileBlockName(name)))) ? moveToRemoved(io, dir, fileBlockName(name)) : undefined
  }

  /** The open issues. */
  const index = new Map<string, Entry>()
  /** The closed ones, without their summaries. */
  const closedIds = new Map<string, ClosedMark>()
  /** What closed.json does not have yet: an entry to put, or null to take out. Cleared by each write of it. */
  const closedUnsaved = new Map<string, Entry | null>()
  /** closed.json holds entries no closed issue matches any more (seen at boot): the next write rewrites it even with nothing unsaved. */
  let closedStale = false
  const byNumber = new Map<number, string>()
  const byChannel = new Map<string, Set<string>>()
  const brokenFolders = new Map<string, string>()
  const listeners = new Set<(e: IssueEvent) => void>()
  const queue = createKeyedQueue()
  let nextNumber = 1
  /** index.json lacks something of the open issues or of nextNumber. */
  let dirty = false
  let timer: NodeJS.Timeout | undefined
  let disposed = false

  /** The summary as it leaves the store: a paused issue says whether it may come back now (another issue closed, or the date passed), and one stopped with nothing on the record says when its owner is asked. Never stored. */
  const shown = (s: Summary): Summary => {
    if (s.pause) return { ...s, pause: { ...s.pause, canReturn: canReturn(s.pause, (id) => closedIds.has(id), now().getTime()) } }
    const stopped = index.get(s.id)?.watch?.stopped
    const ask = stopped && opts.ask?.(s, stopped)
    return ask ? { ...s, ask } : s
  }
  /** Memory only: every issue that exists is there, by its number and whether it is closed. */
  const find: IssueFinder = (ref) => {
    const r = parseIssueRef(ref)
    const id = r.id ?? byNumber.get(r.number!)
    const number = id === undefined ? undefined : index.get(id)?.summary.number ?? closedIds.get(id)?.number
    return id === undefined || number === undefined ? undefined : { id, number, closed: closedIds.has(id) }
  }
  const stampOf = (who: Who): Stamp => ({ by: who.id, byName: who.name, at: now().toISOString(), find: who.hides ? (ref) => { const f = find(ref); return f && !who.hides!(f.id) ? f : undefined } : find, ...(who.asPerson ? { asPerson: true as const } : {}) })
  const emit = (e: IssueEvent): void => {
    const out = e.summary ? { ...e, summary: shown(e.summary) } : e
    for (const listener of listeners) {
      try { listener(out) } catch (error) { log(`issues: um ouvinte do evento de ${e.id} falhou: ${reasonOf(error)}`) }
    }
  }

  // ---- the index -----------------------------------------------------------------------------

  const entryOf = (summary: Summary, marks: Marks, watch?: Watch): Entry => ({ summary, marks, haystack: haystackOf(summary), ...(watch ? { watch } : {}) })
  const stored = (e: Entry): IndexFile['issues'][number] => ({ ...e.summary, ...e.marks, shape: 6, ...(e.watch ? { watch: e.watch } : {}) })

  /** The entries of closed.json as they are on disk; a file that does not validate is logged and counts as empty. */
  async function readClosedFile(): Promise<ClosedFile['issues']> {
    const text = await io.tryReadText(closedPath)
    if (text === undefined) return []
    try { return readStoredJson(ClosedFile, text, closedPath).issues } catch (e) {
      log(`issues: ${closedPath} não está no formato das fechadas (${reasonOf(e)}); as fechadas que faltarem são relidas das pastas`)
      return []
    }
  }

  /** Rewrites closed.json with what it lacks; the summaries pass through memory for this write only. Runs in the index's lane. */
  async function writeClosed(): Promise<void> {
    if (closedUnsaved.size === 0 && !closedStale) return
    const applied = new Map(closedUnsaved)
    const byId = new Map((await readClosedFile()).map((e) => [e.id, e]))
    for (const [id, e] of applied) { if (e === null) byId.delete(id); else byId.set(id, stored(e)) }
    const file: ClosedFile = { version: 1, issues: [...byId.values()].filter((e) => closedIds.has(e.id)) }
    await io.writeTextAtomic(closedPath, `${JSON.stringify(file)}\n`)
    for (const [id, e] of applied) if (closedUnsaved.get(id) === e) closedUnsaved.delete(id)
    closedStale = false
  }

  function writeIndex(): Promise<void> {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    return queue('\0index', async () => {
      // closed.json first: an issue that closed is never in neither file, so a crash between them costs at most one reading at boot.
      await writeClosed()
      if (!dirty) return
      dirty = false
      const file: IndexFile = { version: 1, nextNumber, issues: [...index.values()].map(stored) }
      try { await io.writeTextAtomic(indexPath, `${JSON.stringify(file)}\n`) } catch (e) { dirty = true; throw e }
    })
  }

  /** Something of the index changed (`dirty`, or a closed issue in `closedUnsaved`): it is written after the delay. */
  function indexChanged(): void {
    if (timer !== undefined || disposed) return
    timer = setTimeout(() => {
      writeIndex().catch((e: unknown) => log(`issues: ${indexPath} não foi gravado (${reasonOf(e)}); a próxima mudança tenta de novo e, sem ela, o próximo início relê as issues mudadas`))
    }, opts.flushMs ?? INDEX_FLUSH_MS)
    timer.unref()
  }

  const known = (id: string): boolean => index.has(id) || closedIds.has(id)

  function forget(id: string): void {
    const open = index.get(id)
    const closed = closedIds.get(id)
    if (!open && !closed) return
    const { number, channel } = open?.summary ?? closed!
    if (open) { index.delete(id); dirty = true }
    if (closed) { closedIds.delete(id); closedUnsaved.set(id, null) }
    if (byNumber.get(number) === id) byNumber.delete(number)
    if (channel === undefined) return
    const tied = byChannel.get(channel)
    tied?.delete(id)
    if (tied?.size === 0) byChannel.delete(channel)
  }

  /** `saved`: the entry is already in the file it belongs to (boot found it there unchanged), so nothing is to be written. */
  function remember(summary: Summary, marks: Marks, watch: Watch | undefined, saved = false): void {
    const { id, number, channel, closedAt, owner, to, openedBy, desk } = summary
    forget(id)
    if (summary.stage === 'closed') {
      closedIds.set(id, { number, to, openedBy, ...(owner === undefined ? {} : { owner }), ...(desk === undefined ? {} : { desk }), ...(channel === undefined ? {} : { channel }), ...(closedAt === undefined ? {} : { closedAt }), hashes: marks.hashes })
      if (saved) closedUnsaved.delete(id); else closedUnsaved.set(id, entryOf(summary, marks))
    } else {
      index.set(id, entryOf(summary, marks, watch))
      if (!saved) dirty = true
    }
    brokenFolders.delete(id)
    nextNumber = Math.max(nextNumber, number + 1)
    const holder = byNumber.get(number)
    if (holder === undefined) byNumber.set(number, id)
    else log(`issues: ${issuePath(id)} tem o mesmo number (${number}) de ${holder}, e ${issueNo(number)} abre ${holder}; dê a ${id} um número livre, como ${nextNumber}`)
    if (channel !== undefined) byChannel.set(channel, (byChannel.get(channel) ?? new Set()).add(id))
  }

  // ---- an issue's files ----------------------------------------------------------------------

  const statOf = (path: string): Promise<{ mtime: number; size: number } | undefined> =>
    io.stat(path).then((s) => ({ mtime: s.mtimeMs, size: s.size }), (e: unknown) => { if (isMissing(e)) return undefined; throw e })

  async function statsOf(id: string): Promise<{ mtimes: Times; sizes: Times } | undefined> {
    const [issue, items] = await Promise.all([statOf(issuePath(id)), statOf(itemsPath(id))])
    return issue === undefined || items === undefined ? undefined
      : { mtimes: { issue: issue.mtime, items: items.mtime }, sizes: { issue: issue.size, items: items.size } }
  }

  /**
   * The marks right after a write of the files in `wrote` (the text of each, as WE wrote it); the other file keeps the marks `from`
   * held. The mtime comes from a stat; if it cannot be read, or the size found is not ours (somebody wrote in between), it is 0: it
   * never matches, so the next boot reads the issue again. The hash is ours too, so the next act sees that edit.
   */
  async function marksWritten(id: string, from: Marks | undefined, wrote: Partial<Record<File, string>>): Promise<Marks> {
    const marks: Marks = from
      ? { mtimes: { ...from.mtimes }, sizes: { ...from.sizes }, hashes: { ...from.hashes } }
      : { mtimes: { issue: 0, items: 0 }, sizes: { issue: -1, items: -1 }, hashes: { issue: '', items: '' } }
    await Promise.all((Object.keys(wrote) as File[]).map(async (file) => {
      const text = wrote[file]!
      const size = Buffer.byteLength(text)
      const seen = await statOf(file === 'issue' ? issuePath(id) : itemsPath(id)).catch(() => undefined)
      marks.mtimes[file] = seen !== undefined && seen.size === size ? seen.mtime : 0
      marks.sizes[file] = size
      marks.hashes[file] = hashOf(text)
    }))
    return marks
  }

  /** Reads and validates an issue. The stats come first: an edit that lands between them and the reading is seen as newer later. */
  async function load(id: string): Promise<Loaded> {
    const stats = await statsOf(id)
    const [issueText, itemsText] = await Promise.all([io.tryReadText(issuePath(id)), io.tryReadText(itemsPath(id))])
    if (issueText === undefined && itemsText === undefined) throw new IssueError('no-issue', `a issue ${id} não existe (nada em ${join(root, id)}); veja as que existem com \`list\``)
    if (issueText === undefined || itemsText === undefined || stats === undefined) {
      const gone = issueText === undefined ? issuePath(id) : itemsPath(id)
      throw new IssueError('broken-file', `falta ${gone}: a criação da issue parou no meio ou o arquivo foi apagado. Nada foi gravado por cima; ponha de volta uma cópia dele, ou tire a pasta daqui`)
    }
    const { meta, body } = parseFrontmatter(issueText)
    const issue = readIssue(meta, issuePath(id))
    if (issue.id !== id) throw new IssueError('broken-file', `${issuePath(id)} traz o id ${issue.id} e a pasta se chama ${id}: parece a cópia de outra issue. Nada foi gravado por cima; acerte o id ou tire a pasta daqui`)
    const doc = readStoredJson(ItemsDoc, itemsText, itemsPath(id))
    const view = derivePlan(doc.plan)
    const watch = watchOf(issue, doc, view)
    return { issue, description: body, doc, summary: summaryOf(issue, doc, view), ...(watch ? { watch } : {}), marks: { ...stats, hashes: { issue: hashOf(issueText), items: hashOf(itemsText) } } }
  }

  const writeText = async (path: string, text: string): Promise<string> => { await io.writeTextAtomic(path, text); return text }
  const writeIssue = (issue: Issue, description: string): Promise<string> =>
    writeText(issuePath(issue.id), stringifyFrontmatter(issueFrontMatter(issue), description, Object.keys(issue.extra ?? {})))
  // An empty `used` stays out of the file: an older tether refuses a key it does not know, and would not open an issue that never had a resource.
  const writeItems = (id: string, doc: ItemsDoc): Promise<string> =>
    writeText(itemsPath(id), `${JSON.stringify({ ...doc, used: doc.used.length > 0 ? doc.used : undefined }, null, 1)}\n`)
  const appendActivity = (id: string, entries: readonly ActivityEntry[]): Promise<void> =>
    io.appendText(activityPath(id), entries.map((e) => `${JSON.stringify(e)}\n`).join(''))

  /** `load`, with the index following an issue that is gone. */
  async function loadListed(id: string): Promise<Loaded> {
    try { return await load(id) } catch (e) {
      if (e instanceof IssueError && e.code === 'no-issue') {
        brokenFolders.delete(id)
        if (known(id)) { forget(id); indexChanged(); emit({ id, rev: 0 }) }
      }
      throw e
    }
  }

  // ---- acts ----------------------------------------------------------------------------------

  /** The files are not the ones the index saw: somebody edited them by hand. The texts are in hand, so it is their hash, not the clock. */
  const editedByHand = (cur: Loaded): boolean => {
    const seen = index.get(cur.issue.id)?.marks.hashes ?? closedIds.get(cur.issue.id)?.hashes
    return seen === undefined || seen.issue !== cur.marks.hashes.issue || seen.items !== cur.marks.hashes.items
  }

  /** The index follows a hand edit, and an open screen is told to read the issue again (which items changed is not known). */
  function announceEdit(cur: Loaded): void {
    remember(cur.summary, cur.marks, cur.watch)
    indexChanged()
    emit({ id: cur.issue.id, rev: cur.doc.rev, summary: cur.summary, description: true })
  }

  /** One act: `apply` gives what it leaves to write, or undefined when it changes nothing. */
  const act = (id: string, apply: (cur: Loaded) => Step | undefined | Promise<Step | undefined>): Promise<Acted> => queue(id, async () => {
    await ready
    const cur = await loadListed(id)
    const edited = editedByHand(cur)
    const step = await apply(cur)
    if (!step) {
      if (edited) announceEdit(cur)
      return { issue: cur.issue, description: cur.description, doc: cur.doc, summary: shown(cur.summary), changed: [], removed: [], entries: [] }
    }
    const text = await step.write()
    // From here on the act is done: what fails below is logged, never answered as a refusal of it.
    const { doc, changed, removed } = step
    let { issue, description, entries, newBody } = step
    const wrote: Partial<Record<File, string>> = { [step.file]: text }
    // The second half of an act on both files. Failed, the first half stands: it is recorded and told below, and then the act is refused.
    let failed: Error | undefined
    if (step.then) {
      try {
        wrote.issue = await writeIssue(step.then.issue, step.then.description);
        ({ issue, description, newBody } = step.then)
        entries = [...step.then.entries, ...entries]
      } catch (e) {
        log(`issues: ${issuePath(id)} não foi gravado depois dos itens: ${reasonOf(e)}`)
        failed = new Error(`só parte foi feita: os itens mudaram, como a atividade conta, mas ${issuePath(id)} não foi gravado e a issue em si ficou como estava: ${reasonOf(e)}. Repita o pedido`, { cause: e })
      }
    }
    // An act on the items may start the issue: the mark goes to ISSUE.md after items.json, so a failure in between leaves it to be inferred.
    const marked = doc === cur.doc || step.then ? issue : markStarted(issue, cur.doc, doc, doc.updated)
    if (marked !== issue) {
      try {
        wrote.issue = await writeIssue(marked, description)
        issue = marked
      } catch (e) { log(`issues: ${issuePath(id)} não guardou quando a issue começou: ${reasonOf(e)}`) }
    }
    const view = derivePlan(doc.plan)
    const summary = summaryOf(issue, doc, view)
    remember(summary, await marksWritten(id, cur.marks, wrote), watchOf(issue, doc, view))
    indexChanged()
    await appendActivity(id, entries).catch((e: unknown) => log(`issues: a mudança de ${entries[0]?.byName ?? 'alguém'} (${entries.map((x) => x.act).join(', ')}) ficou gravada na issue, mas não em ${activityPath(id)}: ${reasonOf(e)}`))
    emit({
      id, rev: doc.rev, summary,
      ...(changed.length > 0 ? { items: changed } : {}), ...(removed.length > 0 ? { removed } : {}),
      ...(newBody || edited ? { description: true as const } : {}),
      ...(step.files ? { attachments: true as const } : {}),
    })
    if (failed) throw failed
    return { issue, description, doc, summary: shown(summary), changed, removed, entries }
  })

  /** An act on what goes with an attachment (its block, its mark): the issue's `updated`, one entry, and the event says the attachments changed. */
  function fileStep(cur: Loaded, who: Who, kind: 'block' | 'attach', said: string, write: () => Promise<unknown>): Step {
    const stamp = stampOf(who)
    const issue = { ...cur.issue, ...touched(stamp) }
    return {
      issue, description: cur.description, doc: cur.doc, changed: [], removed: [], entries: [activityEntry(stamp, kind, said)], files: true, file: 'issue',
      write: async () => { await write(); return writeIssue(issue, cur.description) },
    }
  }

  const setFileBlock = (id: string, who: Who, asked: string, text: string, fileId?: string): Promise<Acted> => act(id, async (cur) => {
    const name = await attachmentOnDisk(id, asked).catch((e: unknown) => {
      throw fileId !== undefined && e instanceof IssueError && e.code === 'no-attachment' ? attachFail('other-file') : e
    })
    if (fileId !== undefined && (await readNotes(attachDir(id))).get(name)?.id !== fileId) throw attachFail('other-file')
    const path = join(fileBlocksDir(id), fileBlockName(name))
    const had = await io.exists(path)
    if (text.trim() === '') return had ? fileStep(cur, who, 'block', `tirou o bloco do anexo ${name}`, () => dropFileBlock(id, name)) : undefined
    return fileStep(cur, who, 'block', `${had ? 'trocou' : 'escreveu'} o bloco do anexo ${name} (${text.length} caracteres)`, async () => {
      await io.mkdirp(fileBlocksDir(id))
      await io.writeTextAtomic(path, text)
    })
  })

  // ---- boot ----------------------------------------------------------------------------------

  async function readIndex(): Promise<IndexFile | undefined> {
    const text = await io.tryReadText(indexPath)
    if (text === undefined) return undefined
    try { return readStoredJson(IndexFile, text, indexPath) } catch {
      log(`issues: ${indexPath} não está no formato do índice; a lista vai ser refeita pelas pastas das issues`)
      return undefined
    }
  }

  /** The number a broken issue still says it has is not given to another one while the file waits for repair. */
  async function reserveNumber(id: string): Promise<void> {
    const text = await io.tryReadText(issuePath(id)).catch(() => undefined)
    const number = text === undefined ? 0 : Number(parseFrontmatter(text).meta.number)
    if (Number.isSafeInteger(number) && number > 0) nextNumber = Math.max(nextNumber, number + 1)
  }

  type Found = Pick<Loaded, 'summary' | 'marks' | 'watch'> & { from?: 'index' | 'closed' }

  async function boot(): Promise<void> {
    const file = await readIndex()
    const closedFile = await readClosedFile()
    // Each entry where it was found; one in both files (a crash between their writes) is tried in both, the one that matches wins.
    const candidates = new Map<string, Array<{ entry: IndexEntry; from: 'index' | 'closed' }>>()
    for (const entry of file?.issues ?? []) candidates.set(entry.id, [{ entry, from: 'index' }])
    for (const entry of closedFile) candidates.set(entry.id, [...candidates.get(entry.id) ?? [], { entry, from: 'closed' }])
    nextNumber = file?.nextNumber ?? 1
    const entries = await io.readdir(root).catch((e: unknown) => { if (isMissing(e)) return []; throw e })
    const folders = entries.filter((e) => e.isDirectory && ISSUE_ID_RE.test(e.name)).map((e) => e.name).sort()
    const found = await mapLimit(folders, BOOT_CONCURRENCY, async (id): Promise<Found | undefined> => {
      try {
        const tried = candidates.get(id) ?? []
        const stats = tried.some((c) => marksOf(c.entry)) ? await statsOf(id) : undefined
        for (const { entry, from } of tried) {
          const kept = marksOf(entry)
          if (kept && stats && sameTimes(kept.mtimes, stats.mtimes) && sameTimes(kept.sizes, stats.sizes)) {
            const { mtimes, sizes, hashes, shape, watch, ...summary } = entry
            return { summary, marks: kept, ...(watch ? { watch } : {}), from }
          }
        }
        return await load(id)
      } catch (e) {
        brokenFolders.set(id, reasonOf(e))
        log(`issues: ${id} ficou fora da lista. ${reasonOf(e)}`)
        await reserveNumber(id)
        return undefined
      }
    })
    // Saved: found unchanged in the file where its stage keeps it. An open issue from closed.json, or a closed one from index.json
    // (an index of an older version), is written where it belongs; each file is rewritten when it holds anything else.
    let savedOpen = 0
    let savedClosed = 0
    for (const f of found) {
      if (!f) continue
      const closed = f.summary.stage === 'closed'
      const saved = f.from === (closed ? 'closed' : 'index')
      if (saved) { if (closed) savedClosed++; else savedOpen++ }
      remember(f.summary, f.marks, f.watch, saved)
    }
    if (savedOpen !== (file?.issues.length ?? 0)) dirty = true
    if (savedClosed !== closedFile.length) closedStale = true
    if (dirty || closedStale || closedUnsaved.size > 0) indexChanged()
  }

  const ready = boot()
  // Whoever awaits it gets the failure; with nobody awaiting it must not be an unhandled rejection.
  ready.catch((e: unknown) => log(`issues: ${root} não abriu: ${reasonOf(e)}`))

  // --------------------------------------------------------------------------------------------

  /**
   * The summaries of the closed issues, for one list: closed.json with what it does not have yet on top, read in the index's lane
   * so no write of it is half seen. A closed issue missing from both (the file was spoiled or edited) is read from its folder and
   * goes into the next write of the file.
   */
  const closedSummaries = (): Promise<Map<string, Summary>> => queue('\0index', async () => {
    const onDisk = await readClosedFile()
    const out = new Map<string, Summary>()
    for (const e of onDisk) {
      if (!closedIds.has(e.id) || closedUnsaved.has(e.id)) continue
      const { mtimes, sizes, hashes, shape, watch, ...summary } = e
      out.set(e.id, summary)
    }
    for (const [id, e] of closedUnsaved) if (e !== null && closedIds.has(id)) out.set(id, e.summary)
    const missing = [...closedIds.keys()].filter((id) => !out.has(id))
    if (missing.length > 0) {
      log(`issues: ${missing.length} fechada(s) sem resumo em ${closedPath} (${missing.slice(0, 5).join(', ')}); relidas das pastas, entram na próxima gravação do arquivo`)
      await mapLimit(missing, BOOT_CONCURRENCY, async (id) => {
        try {
          const cur = await load(id)
          out.set(id, cur.summary)
          if (cur.summary.stage !== 'closed') announceEdit(cur)
          else if (!closedUnsaved.has(id) && closedIds.has(id)) closedUnsaved.set(id, entryOf(cur.summary, cur.marks))
        } catch (e) { log(`issues: a fechada ${id} não pôde ser relida de ${join(root, id)} (${reasonOf(e)}); ela fica fora desta lista, e quem abri-la a acerta`) }
      })
      indexChanged()
    }
    return out
  })

  async function freeId(): Promise<string> {
    for (let i = 0; i < ID_TRIES; i++) {
      const id = newIssueId(random)
      if (!known(id) && !(await io.exists(join(root, id)))) return id
    }
    throw new Error(`issues: ${ID_TRIES} ids sorteados e todos já existem em ${root}; confira a fonte de acaso`)
  }

  return {
    ready,

    async list(q = {}, sees) {
      await ready
      const words = fold(q.text ?? '').split(/\s+/).filter((w) => w !== '')
      const tag = q.tag === undefined ? undefined : fold(q.tag)
      const from = q.cursor === undefined ? undefined : readCursor(q.cursor)
      const openOnly = q.open_only === true
      const wanted = (stage: Stage): boolean => !(openOnly && stage === 'closed') && (q.stage?.length ? q.stage.includes(stage) : q.closed === true || stage !== 'closed')
      const counts: Record<Stage, number> = { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }
      let hibernated = 0
      const asked = pauseAsked(q)
      const at = now().getTime()
      const hits: Summary[] = []
      const take = (s: Summary, haystack: string): void => {
        if (sees && !sees(s)) return
        if (q.owner !== undefined && s.owner !== q.owner) return
        if (q.to !== undefined && s.to !== q.to) return
        if (q.channel !== undefined && s.channel !== q.channel) return
        if (q.desk !== undefined && s.desk !== q.desk) return
        if (q.workflow !== undefined && s.wfFrom?.includes(q.workflow) !== true) return
        if (q.with_you && s.withYou === 0) return
        if (tag !== undefined && !s.tags.some((t) => fold(t) === tag)) return
        if (!words.every((w) => haystack.includes(w))) return
        if (q.pause !== undefined && (q.pause === 'any' ? s.pause === undefined : s.pause?.kind !== q.pause)) return
        if (q.batch !== undefined && s.pause?.batch !== q.batch) return
        if (q.canReturn !== undefined && (s.pause === undefined || canReturn(s.pause, (id) => closedIds.has(id), at) !== q.canReturn)) return
        // A hibernated issue is out of sight (list and counts) unless a pause filter asks for it.
        if (s.pause?.kind === 'hibernated' && !asked && q.with_you !== true) { hibernated++; return }
        counts[s.stage]++
        if (wanted(s.stage)) hits.push(s)
      }
      // The closed ones are read from disk only when they are listed, or when a filter decides how many of them count.
      const filtered = sees !== undefined || q.owner !== undefined || q.to !== undefined || q.channel !== undefined || q.desk !== undefined || q.workflow !== undefined || q.with_you === true || tag !== undefined || words.length > 0 || asked
      // `open_only` never reads them, filtered or not, and answers no count of them.
      const read = !openOnly && (wanted('closed') || filtered) ? await closedSummaries() : undefined
      // From here on nothing awaits: the open and the closed are taken in the same instant, whatever an act did meanwhile.
      for (const { summary, haystack } of index.values()) take(summary, haystack)
      if (read === undefined) counts.closed = openOnly ? 0 : closedIds.size
      else {
        for (const id of closedIds.keys()) {
          const s = closedUnsaved.get(id)?.summary ?? read.get(id)
          if (s) take(s, haystackOf(s))
        }
      }
      hits.sort(byNewest)
      const rest = from === undefined ? hits : hits.filter((s) => byNewest(from, s) < 0)
      const issues = rest.slice(0, Math.min(Math.max(1, q.limit ?? LIST_DEFAULT), LIST_MAX)).map(shown)
      const last = issues.at(-1)
      return { issues, total: hits.length, counts, ...(last && rest.length > issues.length ? { next: `${last.updated}|${last.id}` } : {}), hibernated, broken: sees ? 0 : brokenFolders.size }
    },

    get: (id) => queue(id, async () => {
      await ready
      const cur = await loadListed(id)
      if (editedByHand(cur)) announceEdit(cur)
      return { issue: cur.issue, description: cur.description, doc: cur.doc, summary: shown(cur.summary) }
    }),

    // One creation at a time: the number and the id are taken here, and the others only see the issue when it is whole.
    create: (input, who) => queue('\0create', async () => {
      await ready
      const id = await freeId()
      const stamp = stampOf(who)
      const { issue: born, entries: opened } = openIssue({ ...input, id, number: nextNumber }, stamp)
      const empty = emptyItems(stamp)
      const planned = input.plan === undefined ? undefined : applyOutline(empty, { outline: input.plan }, stamp)
      const full = input.deliverables?.length ? addDeliverables(planned?.doc ?? empty, input.deliverables, stamp) : undefined
      const flowed = input.workflow ? setRules((full ?? planned)?.doc ?? empty, input.workflow.rules, stamp, { wf: input.workflow.wf, said: `começou com o workflow "${input.workflow.wf.fromName}"` }) : undefined
      // Several rules, one write: the first.
      const doc: ItemsDoc = { ...(flowed ?? full ?? planned)?.doc ?? empty, rev: 1 }
      const entries = [...opened, ...planned?.entries ?? [], ...full?.entries ?? [], ...flowed?.entries ?? []]
      const description = input.description ?? ''
      // A plan may be born already under way.
      const issue = markStarted(born, empty, doc, stamp.at)
      nextNumber++
      const itemsText = await writeItems(id, doc)
      await appendActivity(id, entries)
      const issueText = await writeIssue(issue, description)
      const view = derivePlan(doc.plan)
      const summary = summaryOf(issue, doc, view)
      remember(summary, await marksWritten(id, undefined, { issue: issueText, items: itemsText }), watchOf(issue, doc, view))
      indexChanged()
      // Nobody has it open yet: the items are not worth sending.
      emit({ id, rev: doc.rev, summary })
      return { issue, description, doc, summary: shown(summary), changed: [...planned?.changed ?? [], ...full?.changed ?? [], ...flowed?.changed ?? []], removed: [], entries }
    }),

    actOnItems: (id, who, rule, file) => act(id, async ({ issue, description, doc }) => {
      const name = file ? await attachmentToPoint(id, file) : file
      const r = rule(doc, stampOf(who), issue, description, name)
      return r.doc === doc ? undefined : { issue, description, ...r, file: 'items', write: () => writeItems(id, r.doc) }
    }),

    actOnIssue: (id, who, rule) => act(id, ({ issue, description, doc }) => {
      const r = rule({ issue, description, doc }, stampOf(who))
      if (r.entries.length === 0) return undefined
      const body = r.description ?? description
      // The mark of a changed vision goes in the document, not in the summary: an open screen reads it again.
      const next = { issue: r.issue, description: body, entries: r.entries, ...(body === description && r.issue.visionChange === issue.visionChange ? {} : { newBody: true as const }) }
      const { items } = r
      if (items && items.doc !== doc) return { issue, description, ...items, file: 'items', write: () => writeItems(id, items.doc), then: next }
      return { ...next, doc, changed: [], removed: [], file: 'issue', write: () => writeIssue(r.issue, body) }
    }),

    setBlock: (id, who, item, text, fileId) => attachmentName(item) !== undefined ? setFileBlock(id, who, attachmentName(item)!, text, fileId) : act(id, (cur) => {
      const on = text.trim() !== ''
      const r = applyBlock(cur.doc, { item, on, text }, stampOf(who))
      if (r.doc === cur.doc) return undefined
      return { issue: cur.issue, description: cur.description, ...r, file: 'items', write: async () => {
        const dir = blocksDir(id)
        if (on) { await io.mkdirp(dir); await io.writeTextAtomic(blockPath(id, item), text) } else if (await io.exists(blockPath(id, item))) await moveToRemoved(io, dir, `${item}.md`)
        return writeItems(id, r.doc)
      } }
    }),

    async readBlock(id, item) {
      await ready
      const file = attachmentName(item)
      if (file !== undefined) return io.tryReadText(join(fileBlocksDir(id), fileBlockName(wantPlainName(file))))
      if (!ITEM_ID_RE.test(item)) throw new IssueError('no-item', `"${item}" não é um id de item; use q3, p3, y3 ou d3, como \`read\` mostra`)
      return io.tryReadText(blockPath(id, item))
    },

    attach: async (id, who, o) => {
      let name = ''
      const r = await act(id, (cur) => {
        const stamp = stampOf(who)
        const entries: ActivityEntry[] = []
        return { issue: { ...cur.issue, ...touched(stamp) }, description: cur.description, doc: cur.doc, changed: [], removed: [], entries, files: true, file: 'issue', write: async () => {
          name = await putAttachment(io, attachDir(id), o, attachFail)
          // What a file of this name, taken away by hand, left behind is not this one's.
          await dropFileBlock(id, name)
          const notes = await readNotes(attachDir(id))
          notes.set(name, { by: stamp.by, byName: stamp.byName, id: base36(random, ATTACH_ID_CHARS), ...(o.mark ? { mark: o.mark } : {}) })
          await writeNotes(attachDir(id), notes)
          entries.push(activityEntry(stamp, 'attach', `anexou ${name}${o.mark ? ` com a marca "${o.mark}"` : ''}`))
          return writeIssue({ ...cur.issue, ...touched(stamp) }, cur.description)
        } }
      })
      return { ...r, name }
    },

    markAttachment: async (id, who, asked, mark) => {
      let name = asked
      const r = await act(id, async (cur) => {
        name = await attachmentOnDisk(id, asked)
        const notes = await readNotes(attachDir(id))
        const { mark: had, ...rest } = notes.get(name) ?? {}
        if ((had ?? '') === mark) return undefined
        return fileStep(cur, who, 'attach', mark === '' ? `tirou a marca do anexo ${name}` : `marcou o anexo ${name}: "${mark}"`, () => {
          notes.set(name, { ...rest, ...(mark === '' ? {} : { mark }) })
          return writeNotes(attachDir(id), notes)
        })
      })
      return { ...r, name }
    },

    detach: (id, who, asked) => act(id, async (cur) => {
      const stamp = stampOf(who)
      const name = await attachmentOnDisk(id, asked)
      const said = `tirou o anexo ${name}`
      const pointed = dropDeliveryFile(cur.doc, name, stamp, said)
      const move = async (): Promise<void> => {
        const kept = await removeAttachment(io, attachDir(id), name, attachFail)
        const block = await dropFileBlock(id, name)
        const notes = await readNotes(attachDir(id))
        const note = notes.get(name)
        if (block !== undefined || note?.mark !== undefined || note?.id !== undefined) {
          const dir = join(attachDir(id), REMOVED_DIR)
          await writeNotes(dir, (await readNotes(dir)).set(kept, { ...note, ...(block === undefined ? {} : { block }) }))
        }
        if (notes.delete(name)) await writeNotes(attachDir(id), notes)
      }
      // One file tells the act: items.json when a deliverable pointed to the attachment (its `updated` is the issue's too), else ISSUE.md.
      if (pointed.doc !== cur.doc) {
        return { issue: cur.issue, description: cur.description, ...pointed, files: true, file: 'items', write: async () => { await move(); return writeItems(id, pointed.doc) } }
      }
      const issue = { ...cur.issue, ...touched(stamp) }
      return {
        issue, description: cur.description, doc: cur.doc, changed: [], removed: [], entries: [activityEntry(stamp, 'detach', said)], files: true, file: 'issue',
        write: async () => { await move(); return writeIssue(issue, cur.description) },
      }
    }),

    async attachmentPath(id, name) {
      await ready
      if (!known(id)) throw new IssueError('no-issue', `a issue ${id} não existe; veja as que existem com \`list\``)
      if (name === undefined) return attachDir(id)
      return join(attachDir(id), wantPlainName(name))
    },

    async attachments(id) {
      await ready
      if (!known(id)) throw new IssueError('no-issue', `a issue ${id} não existe; veja as que existem com \`list\``)
      // The blocks are known by one listing of their folder, never a look per attachment.
      const [files, notes, blocks] = await Promise.all([listAttachmentFiles(io, attachDir(id)), readNotes(attachDir(id)), namesIn(fileBlocksDir(id))])
      const withBlock = new Set(blocks)
      return files.map((f) => {
        const { by, byName, mark, id: fileId } = notes.get(f.name) ?? {}
        return {
          name: f.name, size: f.size, at: f.modified, ...(by === undefined ? {} : { by }), ...(byName === undefined ? {} : { byName }),
          ...(typeof mark === 'string' && mark !== '' ? { mark } : {}), ...(withBlock.has(fileBlockName(f.name)) ? { block: true as const } : {}),
          ...(typeof fileId === 'string' && fileId !== '' ? { id: fileId } : {}),
        }
      })
    },

    async activity(id, q = {}) {
      await ready
      const text = await io.tryReadText(activityPath(id))
      if (text === undefined) {
        if (!known(id)) throw new IssueError('no-issue', `a issue ${id} não existe; veja as que existem com \`list\``)
        return []
      }
      const limit = Math.min(Math.max(1, q.limit ?? ACTIVITY_DEFAULT), ACTIVITY_MAX)
      const lines = text.split('\n')
      const out: ActivityRead[] = []
      for (let n = Math.min(lines.length, (q.before ?? Infinity) - 1); n >= 1 && out.length < limit; n--) {
        const line = lines[n - 1]!
        if (line === '') continue
        // A line cut by a crash, or that is no entry, is skipped: the rest of the history still shows.
        try { out.push({ ...ActivityEntry.parse(JSON.parse(line)), n }) } catch { continue }
      }
      return out
    },

    async usesOf(workflow, o = {}) {
      await ready
      const open = [...index.values()].map((e) => e.summary).filter((s) => s.wfFrom?.includes(workflow)).sort(byNewest)
      if (o.closed === false) return { open }
      // The closed ones are read (closed.json) only here, for this request, and only counted.
      const read = await closedSummaries()
      let closed = 0
      for (const id of closedIds.keys()) if ((closedUnsaved.get(id)?.summary ?? read.get(id))?.wfFrom?.includes(workflow)) closed++
      return { open, closed }
    },
    async useCounts() {
      await ready
      const counts = new Map<string, number>()
      for (const { summary } of index.values()) for (const w of summary.wfFrom ?? []) counts.set(w, (counts.get(w) ?? 0) + 1)
      return counts
    },
    idOfNumber: (number) => byNumber.get(number),
    tiesOf: (id) => index.get(id)?.summary ?? closedIds.get(id),
    numberOf: (id) => index.get(id)?.summary.number ?? closedIds.get(id)?.number,
    watches: () => {
      const out: Watched[] = []
      for (const { summary, watch } of index.values()) if (watch && (watch.holds.length > 0 || watch.stopped)) out.push({ summary, watch })
      return out
    },
    closedAt: (id) => closedIds.get(id)?.closedAt,
    issuesOfChannel: (channel) => [...byChannel.get(channel) ?? []],
    broken: () => [...brokenFolders].map(([id, reason]) => ({ id, reason })),
    memoryEntries: () => index.size + [...closedUnsaved.values()].filter((e) => e !== null).length,

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    async flush() {
      await ready
      await writeIndex()
    },

    async dispose() {
      disposed = true
      await ready.catch(() => undefined)
      await writeIndex()
    },
  }
}
