// The screen's client of the issues daemon: the requests, the event `issue`, a light cache of the summaries that were asked for
// and ONE document per issue that has a live pane (counted by references: `open` / release). The cost grows with the panes open,
// never with the issues that exist or the events that pass: an event of an issue nobody holds is dropped (or, when its summary is
// in the cache, replaces it). No timer here: the only waiting is the core's retry while tetherd is away (`daemon.retrier`).
//
// A reading and the events: while a document is being read, its events wait in a list; when the reading arrives they are applied
// one by one over it. An event the reading already contains is old by `rev` or `updated` and changes nothing, so nothing is lost
// and nothing goes back in time. Two readings of the same issue at once are one.
import type { OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
import { isOffline } from '../../../app/renderer/door/ext-requests.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Choice, Conflict } from '../conflict-rules.ts'
import type { AppListArgs, ArgsOf, ChangedItem, Deliverable, IssueDocument, IssueEvent, PlanItem, Question, Stage, Summary, WorkflowEvent } from '../schema.ts'
import { applyEvent, newerSummary, reconcile } from './doc-rules.ts'
import type { SharedInfo } from './wf-rules.ts'

/** What the client needs of the app: `TetherUi.daemon`. */
export interface IssuesDaemon {
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  /** The core's retry while tetherd is away; absent, a failed reading waits for `reload`. */
  retrier?(again: () => void): OfflineRetry
}

/** The payload of the daemon's event `desk-owners` (the renderer keeps its own copy of the shape): one desk, or the whole map. */
export type DeskOwnersEvent = { deskId: string; owner?: string } | { all: Record<string, string> }

/** The most summaries the cache keeps (the one least recently asked for goes first). */
export const MAX_SUMMARIES = 500

// ---- answers (the daemon's shapes, as the screen reads them) ----------------------------------

/** The answer of `list`. */
export interface IssueListPage { issues: Summary[]; total: number; counts: Record<Stage, number>; next?: string; broken: number; /** Hibernated issues the list left out. */ hibernated?: number }
export type ListArgs = AppListArgs
/** What a pause may say: why, and when it may come back. */
export type PauseAsk = Pick<ArgsOf<'suspend'>, 'reason' | 'back'>

/** What an act answers: the event carries the change; this only says whether anything changed. */
export interface ActResult { acted: boolean; summary: Summary; rev: number; items: ChangedItem[]; removed: string[] }
/** `close` never refuses: it answers what stays open. */
export interface CloseResult extends ActResult { open: { questions: Question[]; plan: PlanItem[]; deliverables: Deliverable[] } }
export interface ActivityLine { at: string; by: string; byName: string; act: string; item?: string; text: string; n: number; /** Its author is an agent of another machine. */ away?: true }
/** What became of the person's word to an agent: `unsent`, it is written in the agent's box and was not sent. */
export interface Told { agent: string; name: string; state: 'inside' | 'typed' | 'queued' | 'dropped'; unsent?: true }
export interface IssueLink { id: string; number: number; item?: string; url: string }
/** What the verb `workflow` answers to the screen: words (a note, as when the issue already had the rules) and the data of the act. */
export interface WorkflowDone { text?: string; data?: { workflows?: SharedInfo[]; workflow?: { id: string; name: string; line?: string; rules: string[] }; unchanged?: boolean } }

// ---- errors ----------------------------------------------------------------------------------

/** Every request of the client fails with this: the cause, the issue and the act it hit, and what to do next. */
/** What the verb `workflow` answers to `uses`. */
export interface WorkflowUse { id: string; number: number; title: string; owner?: string; ownerName?: string; stage: Stage; add: string[]; cut: string[]; froms: number; by?: string }
export interface WorkflowUses { workflow: string; open: WorkflowUse[]; closed: number }

export class IssueRequestError extends Error {
  /** The daemon's code (`broken-file`, `no-issue`, `bad-state`…), or `offline`. */
  readonly code: string
  readonly act: string
  readonly issue: string | undefined
  readonly offline: boolean
  constructor(act: string, issue: string | undefined, code: string, message: string, offline: boolean) {
    super(message)
    this.name = 'IssueRequestError'
    this.act = act
    this.issue = issue
    this.code = code
    this.offline = offline
  }
}

const WHAT: Record<string, string> = {
  list: 'ler a lista de issues', read: 'ler a issue', create: 'abrir a issue', set: 'mudar a issue', item: 'mudar o item', ask: 'perguntar',
  resolve: 'resolver a pergunta', discuss: 'falar com o agente', approve: 'aprovar', return: 'devolver', close: 'fechar a issue', reopen: 'reabrir a issue', link: 'copiar o link',
  activity: 'ler o histórico', channel: 'ligar a issue ao canal', desk: 'levar a issue para uma mesa',
  suspend: 'suspender a issue', hibernate: 'hibernar a issue', resume: 'retomar a issue', seen: 'marcar a pausa como vista', 'vision-seen': 'marcar a mudança da visão como vista', 'vision-restore': 'voltar a visão como estava',
  conflicts: 'ler as duas versões', choose: 'gravar a sua escolha',
  block: 'gravar o trecho do item', workflow: 'mudar o workflow', 'workflow-list': 'ler os workflows compartilhados', 'workflow-save': 'salvar o workflow como compartilhado', 'workflow-remove': 'apagar o workflow compartilhado', 'workflow-uses': 'ler quem usa o workflow', 'workflow-rename': 'renomear o workflow compartilhado', 'workflow-duplicate': 'duplicar o workflow compartilhado', 'workflow-bring': 'trazer a mudança da cópia para o modelo', attach: 'anexar o arquivo', detach: 'tirar o anexo', path: 'achar a pasta dos anexos',
}

/**
 * What a refused choice between two versions says beside its card: short, and always that nothing was written. A code that is not here
 * has the daemon's own words.
 */
export const CHOICE_REFUSED: Readonly<Record<string, string>> = {
  'conflict-changed': 'A versão que está valendo mudou agora. Veja de novo antes de escolher.',
  'no-conflict': 'Esta escolha não espera mais: já foi feita, ou as duas versões ficaram iguais. Nada foi gravado agora.',
  'empty-text': 'O texto está vazio. Escreva o que fica das duas, ou escolha uma delas. Nada foi gravado.',
  'long-text': 'O texto passou do tamanho que cabe. Encurte-o e grave de novo. Nada foi gravado.',
}

/** The daemon's refusal already names cause, data and what to do; the client adds what was being done and to which issue. */
export function requestError(act: string, issue: string | undefined, e: unknown): IssueRequestError {
  const offline = isOffline(e)
  const raw = e as { code?: unknown; message?: unknown } | null
  const said = typeof raw?.message === 'string' ? raw.message : ''
  const where = issue ? ` (${issue})` : ''
  if (offline) {
    return new IssueRequestError(act, issue, 'offline', `Não consegui ${WHAT[act] ?? act}${where}: sem conexão com o tetherd. O que está na tela continua; a leitura volta sozinha quando a conexão voltar, e então repita o gesto.`, true)
  }
  const code = typeof raw?.code === 'string' ? raw.code : 'unknown'
  const cause = said || 'o tetherd recusou sem explicar o motivo; repita e, se persistir, olhe o log do tetherd'
  return new IssueRequestError(act, issue, code, `Não consegui ${WHAT[act] ?? act}${where}: ${cause}`, false)
}

// ---- documents -------------------------------------------------------------------------------

export type DocStatus = 'loading' | 'ready' | 'gone' | 'failed'

/** What the pane draws from. `doc` stays while a reading fails or the issue goes: what is on screen does not vanish. */
export interface DocState {
  status: DocStatus
  doc?: IssueDocument
  /** The last reading's failure (cause and next step in the words); with `status: 'failed'`. */
  error?: IssueRequestError
  /** The connection to tetherd is away: the core's retry will read again by itself. */
  offline: boolean
}

/** What one change of a document tells the pane: which rows to redo, and whether the summary or the state moved. */
export interface DocChange {
  id: string
  /** Items replaced, added or removed; with `all`, only those the reading really differs in. */
  ids: readonly string[]
  /** The summary was replaced (header, properties, counts). */
  summary: boolean
  /** The state (`status`, `error`, `offline`) changed. */
  status: boolean
  /** The document was set for the first time. */
  first: boolean
}

interface Entry {
  refs: number
  state: DocState
  /** Non-null while a reading is out: the events that came meanwhile. */
  waiting: IssueEvent[] | null
  reading: Promise<void> | undefined
  /** Another reading was asked while one was out. */
  again: boolean
  retry: OfflineRetry | undefined
  listeners: Set<(c: DocChange) => void>
}

/** One reference to a document: `release` gives it back (the last one drops the document). */
export interface DocRef extends IDisposable {
  readonly id: string
  state(): DocState
  onDidChange(listener: (c: DocChange) => void): IDisposable
  reload(): Promise<void>
}

export class IssuesClient {
  private readonly daemon: IssuesDaemon
  private readonly docs = new Map<string, Entry>()
  /** Summaries asked for, least recently used first. */
  private readonly cache = new Map<string, Summary>()
  private readonly summaryListeners = new Set<(id: string, summary: Summary | undefined) => void>()
  private readonly seenListeners = new Set<(id: string, summary: Summary | undefined) => void>()
  /** Told after a write of THIS window to the shared workflows (a save, a removal): the daemon announces no event for them. */
  private readonly workflowListeners = new Set<() => void>()
  private sub: IDisposable | undefined
  private wfSub: IDisposable | undefined
  /** { deskId: ownerSlotId }, filled by the first ask and kept by the event `desk-owners`. */
  private deskOwners: Record<string, string> | undefined
  /** Events that came while the first reading was out. */
  private deskOwnersLoading: DeskOwnersEvent[] | undefined
  private deskOwnersSub: IDisposable | undefined
  private readonly deskOwnerListeners = new Set<() => void>()
  /** Issues gone while a `list` was out: the page may still carry them. */
  private readonly goneMeanwhile = new Set<string>()
  private listsOut = 0

  constructor(daemon: IssuesDaemon) { this.daemon = daemon }

  /** Listens to the daemon's event `issue`. One listener for the whole client. */
  start(): void {
    if (this.sub) return
    this.sub = this.daemon.onEvent<IssueEvent>('issue', (e) => { this.onEvent(e) })
    // The daemon says each save or removal of a shared workflow (whoever made it, an agent too): the listeners read again what is in sight.
    this.wfSub = this.daemon.onEvent<WorkflowEvent>('workflow', () => { this.workflowsChanged() })
  }

  dispose(): void {
    this.sub?.dispose()
    this.sub = undefined
    this.wfSub?.dispose()
    this.wfSub = undefined
    this.deskOwnersSub?.dispose()
    this.deskOwnersSub = undefined
    this.deskOwners = undefined
    this.deskOwnersLoading = undefined
    this.deskOwnerListeners.clear()
    for (const entry of this.docs.values()) entry.retry?.dispose()
    this.docs.clear()
    this.cache.clear()
    this.summaryListeners.clear()
    this.seenListeners.clear()
    this.workflowListeners.clear()
  }

  /** The shared workflows changed (the daemon's event `workflow`: a save or removal by anyone). One hearing per listener; the handle stops it. */
  onWorkflowsChanged(listener: () => void): IDisposable {
    this.workflowListeners.add(listener)
    return { dispose: () => { this.workflowListeners.delete(listener) } }
  }

  private workflowsChanged(): void { for (const l of [...this.workflowListeners]) l() }

  // ---- who owns each desk ----------------------------------------------------------------------

  /**
   * The slot that conducts a desk, or undefined (no owner, or not read yet). The first ask starts the one reading and the one hearing
   * of the event `desk-owners`; until then nothing is requested. A caller that needs the answer listens with `onDeskOwners`.
   */
  deskOwnerOf(deskId: string): string | undefined {
    this.loadDeskOwners()
    return this.deskOwners?.[deskId]
  }

  /** Told when the map of desk owners changed (and once when the first reading arrives). Asking to listen counts as the first ask. */
  onDeskOwners(listener: () => void): IDisposable {
    this.deskOwnerListeners.add(listener)
    this.loadDeskOwners()
    return { dispose: () => { this.deskOwnerListeners.delete(listener) } }
  }

  private loadDeskOwners(): void {
    if (this.deskOwners || this.deskOwnersLoading) return
    // Listen before reading: what happens while the reading is out waits here and is applied over it.
    this.deskOwnersSub ??= this.daemon.onEvent<DeskOwnersEvent>('desk-owners', (e) => { this.onDeskOwnersEvent(e) })
    const held: DeskOwnersEvent[] = []
    this.deskOwnersLoading = held
    this.daemon.request<Record<string, string>>('desk-owners').then((map) => {
      this.deskOwnersLoading = undefined
      this.deskOwners = { ...map }
      for (const e of held) this.applyDeskOwners(e)
      this.deskOwnersChanged()
    }, () => { this.deskOwnersLoading = undefined })
  }

  private onDeskOwnersEvent(e: DeskOwnersEvent): void {
    if (this.deskOwnersLoading) { this.deskOwnersLoading.push(e); return }
    // No cache yet: nobody asked, the next ask reads the daemon afresh.
    if (!this.deskOwners) return
    this.applyDeskOwners(e)
    this.deskOwnersChanged()
  }

  private applyDeskOwners(e: DeskOwnersEvent): void {
    if ('all' in e) { this.deskOwners = { ...e.all }; return }
    const next = { ...this.deskOwners }
    if (e.owner === undefined) delete next[e.deskId]
    else next[e.deskId] = e.owner
    this.deskOwners = next
  }

  private deskOwnersChanged(): void { for (const l of [...this.deskOwnerListeners]) l() }

  // ---- summaries -----------------------------------------------------------------------------

  /** The summary of an issue: from its open document, else from what was asked for before. No request. */
  summary(id: string): Summary | undefined { return this.docs.get(id)?.state.doc?.summary ?? this.cache.get(id) }

  /** Any change of a summary the client holds (cache or open document), or its removal. For whoever keeps a seal per issue. */
  onSummary(listener: (id: string, summary: Summary | undefined) => void): IDisposable {
    this.summaryListeners.add(listener)
    return { dispose: () => { this.summaryListeners.delete(listener) } }
  }

  /**
   * EVERY event of the daemon, the issue held or not: its id and its summary (undefined: the issue is gone). It keeps nothing; for
   * whoever holds one thing per issue that needs it (the seals), so it costs per event a call, never a document.
   */
  onSeen(listener: (id: string, summary: Summary | undefined) => void): IDisposable {
    this.seenListeners.add(listener)
    return { dispose: () => { this.seenListeners.delete(listener) } }
  }

  /** The issues of that number, whatever their state: none, one, or the two that two machines numbered before they met. */
  async readNumber(number: number): Promise<readonly Summary[]> {
    try { return [(await this.readOnce(number)).summary] } catch (e) {
      if (e instanceof IssueRequestError && e.code === 'no-issue') return []
      if (e instanceof IssueRequestError && e.code === 'ambiguous') return this.sameNumber(number)
      throw e
    }
  }
  /** The issues that share a number, the oldest first; kept nowhere. */
  async sameNumber(number: number): Promise<readonly Summary[]> {
    const { issues } = await this.list({ number, closed: true }, { keep: false })
    return [...issues].sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0))
  }
  /** One reading of an issue by number or id (the closed ones too), kept nowhere: for whoever caches it itself (the speech quotes). */
  readOnce(ref: string | number): Promise<IssueDocument> { return this.call<IssueDocument>('read', typeof ref === 'string' ? ref : undefined, { issue: ref }) }

  /** The daemon's list (filters of the verb `list`); what comes is kept in the cache, unless `keep` is false (the closed ones the pad lists are never kept). */
  async list(args: ListArgs = {}, o: { keep?: boolean } = {}): Promise<IssueListPage> {
    this.listsOut++
    try {
      const page = await this.call<IssueListPage>('list', undefined, args)
      if (o.keep !== false) for (const s of page.issues) if (!this.goneMeanwhile.has(s.id)) this.keep(s)
      return page
    } finally {
      if (--this.listsOut === 0) this.goneMeanwhile.clear()
    }
  }

  private keep(s: Summary): void {
    const open = this.docs.get(s.id)?.state.doc
    if (open && !newerSummary(open.summary, s)) return
    const held = this.cache.get(s.id)
    if (held && !newerSummary(held, s)) { this.touch(s.id, held); return }
    this.touch(s.id, s)
    if (this.cache.size > MAX_SUMMARIES) this.cache.delete(this.cache.keys().next().value as string)
  }

  private touch(id: string, s: Summary): void {
    this.cache.delete(id)
    this.cache.set(id, s)
  }

  // ---- documents -----------------------------------------------------------------------------

  /** A reference to the document of an issue (a pane opening). The first one reads it; the others share it. */
  open(id: string): DocRef {
    let entry = this.docs.get(id)
    if (!entry) {
      entry = { refs: 0, state: { status: 'loading', offline: false }, waiting: null, reading: undefined, again: false, retry: undefined, listeners: new Set() }
      this.docs.set(id, entry)
      const made = entry
      made.retry = this.daemon.retrier?.(() => { void this.reload(id) })
      void this.reload(id)
    } else if (entry.state.status === 'failed' && !entry.reading) void this.reload(id)
    entry.refs++
    const mine = entry
    let released = false
    return {
      id,
      state: () => mine.state,
      onDidChange: (listener) => {
        mine.listeners.add(listener)
        return { dispose: () => { mine.listeners.delete(listener) } }
      },
      reload: () => this.reload(id),
      dispose: () => {
        if (released) return
        released = true
        if (--mine.refs > 0) return
        mine.retry?.dispose()
        mine.listeners.clear()
        if (this.docs.get(id) === mine) this.docs.delete(id)
      },
    }
  }

  /** How many documents are held (for tests and the shell's own checks). */
  get openCount(): number { return this.docs.size }

  /** Reads the document again. One reading at a time per issue: asking during one joins it (a gap seen by an event asks for another). */
  reload(id: string): Promise<void> {
    const entry = this.docs.get(id)
    if (!entry) return Promise.resolve()
    if (entry.reading) return entry.reading
    entry.waiting = []
    entry.reading = this.read(id, entry).finally(() => { entry.reading = undefined })
    return entry.reading
  }

  /** The issues opened again, maybe from another record: every document held is read again (over what is on screen, which stays) and the workflows are old. */
  reread(): void {
    for (const [id, entry] of [...this.docs]) {
      // A reading that is out may be of what was there before, or be about to be refused.
      if (entry.reading) void entry.reading.then(() => this.reload(id)); else void this.reload(id)
    }
    this.workflowsChanged()
  }

  private async read(id: string, entry: Entry): Promise<void> {
    for (;;) {
      entry.again = false
      let fresh: IssueDocument | undefined
      let raw: unknown
      try {
        fresh = await this.daemon.request<IssueDocument>('read', { issue: id })
      } catch (e) {
        raw = e
      }
      if (this.docs.get(id) !== entry) return // the last pane let go while the reading was out
      const before = entry.state
      if (fresh) {
        const first = before.doc === undefined
        const read = first ? { doc: fresh, ids: [] as string[], summary: true } : reconcile(before.doc!, fresh)
        entry.state = { status: 'ready', doc: read.doc, offline: false }
        entry.retry?.succeeded()
        // The events that waited, over the reading: those it already holds are old and change nothing.
        const change: DocChange = { id, ids: [...read.ids], summary: read.summary, status: before.status !== 'ready' || before.offline, first }
        const waiting = entry.waiting ?? []
        entry.waiting = []
        for (const e of waiting) this.apply(entry, e, change)
        this.emit(entry, change)
        const gone = entry.state.status === 'gone'
        this.summaryChanged(id, gone ? undefined : entry.state.doc!.summary)
        if (gone) { entry.waiting = null; return }
        if (entry.again) continue
        entry.waiting = null
        return
      }
      const fail = requestError('read', id, raw)
      const offline = fail.offline && (entry.retry?.failed(raw) ?? true)
      // A deleted issue is gone for good; any other failure keeps the document the pane shows.
      const status: DocStatus = fail.code === 'no-issue' ? 'gone' : 'failed'
      entry.state = { status, ...(before.doc ? { doc: before.doc } : {}), error: fail, offline: offline && status !== 'gone' }
      entry.waiting = null
      this.emit(entry, { id, ids: [], summary: false, status: true, first: false })
      if (status === 'gone') this.summaryChanged(id, undefined)
      return
    }
  }

  // ---- events --------------------------------------------------------------------------------

  private onEvent(e: IssueEvent): void {
    for (const l of [...this.seenListeners]) l(e.id, e.summary)
    const entry = this.docs.get(e.id)
    if (e.summary === undefined && this.listsOut > 0) this.goneMeanwhile.add(e.id)
    if (!entry) { this.eventOfCache(e); return }
    if (entry.waiting !== null) { entry.waiting.push(e); return }
    const change: DocChange = { id: e.id, ids: [], summary: false, status: false, first: false }
    const before = entry.state
    this.apply(entry, e, change)
    if (entry.state !== before) this.emit(entry, change)
    if (change.summary) this.summaryChanged(e.id, entry.state.doc!.summary)
    if (entry.state.status === 'gone' && before.status !== 'gone') this.summaryChanged(e.id, undefined)
  }

  /** An event of an issue only the cache knows: the summary is replaced when newer, removed when the issue is gone. No document grows. */
  private eventOfCache(e: IssueEvent): void {
    const held = this.cache.get(e.id)
    if (!held) return
    if (e.summary === undefined) { this.cache.delete(e.id); this.summaryChanged(e.id, undefined); return }
    if (newerSummary(held, e.summary) && held.updated !== e.summary.updated) { this.touch(e.id, e.summary); this.summaryChanged(e.id, e.summary) }
  }

  /** One event over the document, its effect added to `change`; a reading is asked when the event cannot be applied whole. */
  private apply(entry: Entry, e: IssueEvent, change: DocChange): void {
    const doc = entry.state.doc
    if (!doc) return
    const r = applyEvent(doc, e)
    if (r.gone) {
      entry.state = { status: 'gone', doc, offline: false }
      change.status = true
      return
    }
    if (r.doc !== doc) {
      entry.state = { ...entry.state, doc: r.doc }
      for (const id of r.ids) if (!change.ids.includes(id)) (change.ids as string[]).push(id)
      if (r.summary) change.summary = true
    }
    if (r.reread) { entry.again = true; if (!entry.reading) void this.reload(e.id) }
  }

  private emit(entry: Entry, change: DocChange): void {
    for (const l of [...entry.listeners]) l(change)
  }

  private summaryChanged(id: string, summary: Summary | undefined): void {
    if (summary) { if (this.cache.has(id)) this.touch(id, summary) } else this.cache.delete(id)
    for (const l of [...this.summaryListeners]) l(id, summary)
  }

  // ---- acts of the person --------------------------------------------------------------------

  /** One request, its failure in words (the document of the issue, if open, is told when the failure is the lack of a connection). */
  private async call<T>(act: string, issue: string | undefined, args: unknown, name: string = act): Promise<T> {
    try {
      return await this.daemon.request<T>(name, args)
    } catch (e) {
      const err = requestError(act, issue, e)
      // A reading of the issue is the way back after an act lost to a missing connection.
      if (err.offline && issue) {
        const entry = this.docs.get(issue)
        if (entry?.retry?.failed(e) && !entry.state.offline) {
          entry.state = { ...entry.state, offline: true }
          this.emit(entry, { id: issue, ids: [], summary: false, status: true, first: false })
        }
      }
      throw err
    }
  }

  create(args: ArgsOf<'create'>): Promise<ActResult> { return this.call('create', undefined, args) }
  set(issue: string, patch: Omit<ArgsOf<'set'>, 'issue'>): Promise<ActResult> { return this.call('set', issue, { issue, ...patch }) }
  rename(issue: string, title: string): Promise<ActResult> { return this.set(issue, { title }) }
  /** Ties the issue to a channel (a room name or an id), moving it from the one it had; "" unties it. */
  setChannel(issue: string, channel: string): Promise<ActResult> { return this.call('channel', issue, { issue, channel }) }
  /** Puts the issue in a desk (its id), moving it from the one it had; "" takes it out of every desk. */
  setDesk(issue: string, desk: string): Promise<ActResult> { return this.call('desk', issue, { issue, desk }) }
  setOwner(issue: string, owner: string): Promise<ActResult> { return this.set(issue, { owner }) }
  setDescription(issue: string, description: string): Promise<ActResult> { return this.set(issue, { description }) }
  setTo(issue: string, to: string): Promise<ActResult> { return this.set(issue, { to }) }
  setTags(issue: string, tags: string[]): Promise<ActResult> { return this.set(issue, { tags }) }
  /** The person may add, edit, mark and remove her own items (`yours`); the plan is the agent's and the daemon refuses it. */
  addYours(issue: string, text: string): Promise<ActResult> { return this.call('item', issue, { issue, add: { section: 'yours', text } }) }
  markYours(issue: string, item: string, done: boolean): Promise<ActResult> { return this.call('item', issue, { issue, ids: [item], done }) }
  editYours(issue: string, item: string, text: string): Promise<ActResult> { return this.call('item', issue, { issue, ids: [item], text }) }
  removeYours(issue: string, item: string): Promise<ActResult> { return this.call('item', issue, { issue, ids: [item], remove: true }) }
  /** A new deadline to review a step's impediment: the one thing of the plan the person changes. */
  setReview(issue: string, item: string, review: string): Promise<ActResult> { return this.call('item', issue, { issue, ids: [item], hold: { review } }) }
  /** Takes a started issue back to planning (the daemon refuses it while a step is being done). */
  backToPlanning(issue: string): Promise<ActResult> { return this.set(issue, { started: false }) }
  askQuestion(issue: string, question: string, rest: { detail?: string; suggestion?: string; options?: string[] } = {}): Promise<ActResult> {
    return this.call('ask', issue, { issue, question, ...rest })
  }
  /** The person's word about the issue, or an item of it, straight to an agent. */
  discuss(issue: string, agent: string, item: string | undefined, text: string): Promise<Told> {
    return this.call('discuss', issue, { issue, agent, ...(item === undefined ? {} : { item }), ...(text ? { text } : {}) })
  }
  resolve(issue: string, item: string, answer?: string): Promise<ActResult> { return this.call('resolve', issue, { issue, item, ...(answer ? { answer } : {}) }) }
  /** The person's answer in the place of the one a resolved question has, in one write. */
  answerAgain(issue: string, item: string, answer: string): Promise<ActResult> { return this.call('resolve', issue, { issue, item, answer, reopen: true }) }
  reopenQuestion(issue: string, item: string): Promise<ActResult> { return this.call('resolve', issue, { issue, item, reopen: true }) }
  approve(issue: string, items: string[]): Promise<ActResult> { return this.call('approve', issue, { issue, items }) }
  /** `note` is optional for the person. */
  returnDeliverable(issue: string, item: string, note?: string): Promise<ActResult> { return this.call('return', issue, { issue, item, ...(note ? { note } : {}) }) }
  close(issue: string, note?: string): Promise<CloseResult> { return this.call('close', issue, { issue, ...(note ? { note } : {}) }) }
  reopen(issue: string, note?: string): Promise<ActResult> { return this.call('reopen', issue, { issue, ...(note ? { note } : {}) }) }
  link(issue: string, item?: string): Promise<IssueLink> { return this.call('link', issue, { issue, ...(item ? { item } : {}) }) }
  /** Pauses the issue; `back` says when it may return (an issue reference, a date, a phrase), all optional for the person. */
  suspend(issue: string, o: PauseAsk = {}): Promise<ActResult> { return this.call('suspend', issue, { issue, ...o }) }
  hibernate(issue: string, o: PauseAsk = {}): Promise<ActResult> { return this.call('hibernate', issue, { issue, ...o }) }
  resume(issue: string): Promise<ActResult> { return this.call('resume', issue, { issue }) }
  /** The person opened an issue an agent paused: it stops waiting for her. */
  seePause(issue: string): Promise<ActResult> { return this.call('seen', issue, { issue }) }
  /** The person saw that an agent changed the vision: the document's `visionChange` goes. `at` is the one of the mark on her screen: with a newer one nothing is written (`vision-changed-again`). */
  seeVisionChange(issue: string, at: string): Promise<ActResult> { return this.call('vision-seen', issue, { issue, at }) }
  /** Puts the vision back as it was before that change; refused when there is none (`bad-state`) or a newer one than `at` (`vision-changed-again`). */
  restoreVision(issue: string, at: string): Promise<ActResult> { return this.call('vision-restore', issue, { issue, at }) }
  /** The choices between two versions of a part that wait for the person on this machine, read now; asked only when the summary counts some. */
  async conflicts(issue: string): Promise<Conflict[]> { return (await this.call<{ conflicts: Conflict[] }>('conflicts', issue, { issue })).conflicts }
  /** The person chose. `c`: the conflict as she saw it (what changed since is refused, `conflict-changed`); `text`: what she wrote from both, with `join`. */
  async choose(issue: string, c: Pick<Conflict, 'id' | 'shown'>, choice: Choice, text?: string): Promise<ActResult> {
    try { return await this.call('choose', issue, { issue, conflict: c.id, choice, shown: c.shown, ...(text === undefined ? {} : { text }) }) } catch (e) {
      const said = e instanceof IssueRequestError ? CHOICE_REFUSED[e.code] : undefined
      if (said === undefined) throw e
      const { act, code, offline } = e as IssueRequestError
      throw new IssueRequestError(act, issue, code, said, offline)
    }
  }
  /** The markdown block of an item, read now (the item's own `read`); "" when it has none. Asked only when the person opens it. */
  async block(issue: string, item: string): Promise<string> {
    const r = await this.call<{ block?: string }>('read', issue, { issue, item })
    return r.block ?? ''
  }
  /** Writes the item's block; "" takes it out (the daemon keeps the file apart). `fileId`: the attachment it was opened on; another one under that name is refused (`other-file`). */
  setBlock(issue: string, item: string, text: string, fileId?: string): Promise<ActResult> { return this.call('block', issue, { issue, item, text, ...(fileId === undefined ? {} : { fileId }) }) }
  /** Writes the issue's rules from the person's text, one per line (the daemon keeps the id of a rule whose text stays). */
  workflowSet(issue: string, text: string): Promise<WorkflowDone> { return this.call('workflow', issue, { op: 'set', issue, text }) }
  /** Copies a shared workflow (name or id) into the issue: `merge` only adds the model's missing rules. */
  workflowApply(issue: string, shared: string, merge = false): Promise<WorkflowDone> { return this.call('workflow', issue, { op: 'apply', issue, shared, ...(merge ? { merge: true } : {}) }) }
  /** The issue's rules become a shared workflow named `name` (an existing name is a refusal, `name-taken`). */
  async workflowSave(issue: string, name: string): Promise<WorkflowDone> {
    return this.call<WorkflowDone>('workflow-save', issue, { op: 'save', issue, name }, 'workflow')
  }
  /** Writes a shared workflow from its text form (`# name`, a line, `- rule`): `shared` (an id) updates that one, none creates one. A name that is taken is a refusal, `name-taken`. */
  async workflowSaveText(text: string, shared?: string): Promise<WorkflowDone> {
    return this.call<WorkflowDone>('workflow-save', undefined, { op: 'save', text, ...(shared !== undefined ? { shared } : {}) }, 'workflow')
  }
  /** Takes a shared workflow away (the file goes to .removed; the issues that copied it keep their rules). */
  async workflowRemove(shared: string): Promise<WorkflowDone> {
    return this.call<WorkflowDone>('workflow-remove', undefined, { op: 'remove', shared }, 'workflow')
  }
  /** The open issues that follow a shared workflow, each with what its copy added and took, and how many closed ones followed it (read from disk now). */
  workflowUses(shared: string): Promise<WorkflowUses> { return this.call<WorkflowDone>('workflow-uses', undefined, { op: 'uses', shared }, 'workflow').then((d) => d.data as unknown as WorkflowUses) }
  /** A new name for a shared workflow (a name taken is a refusal, `name-taken`, in the daemon's words). */
  workflowRename(shared: string, name: string): Promise<WorkflowDone> { return this.call('workflow-rename', undefined, { op: 'rename', shared, name }, 'workflow') }
  /** A copy of a shared workflow under a new name (none given: the daemon numbers it). */
  workflowDuplicate(shared: string, name?: string): Promise<WorkflowDone> { return this.call('workflow-duplicate', undefined, { op: 'duplicate', shared, ...(name === undefined ? {} : { name }) }, 'workflow') }
  /** Puts what the issue's copy added and took into the model it follows. */
  workflowBring(issue: string): Promise<WorkflowDone> { return this.call('workflow-bring', issue, { op: 'bring', issue }, 'workflow') }
  /** One shared workflow with its rules (name or id), read now. */
  workflowRead(shared: string): Promise<WorkflowDone> { return this.call('workflow-list', undefined, { op: 'read', shared }, 'workflow') }
  /** The shared workflows, read now: asked only when a menu or picker that lists them opens. */
  async workflowList(): Promise<SharedInfo[]> { return (await this.call<WorkflowDone>('workflow-list', undefined, { op: 'list' }, 'workflow')).data?.workflows ?? [] }
  /** A file of this machine (`path`) or held bytes (`content` in base64 with its `name`) onto the issue; answers the name it got. */
  attach(issue: string, what: { path: string } | { content: string; name: string }): Promise<ActResult & { name: string }> { return this.call('attach', issue, { issue, ...what }) }
  detach(issue: string, name: string): Promise<ActResult> { return this.call('detach', issue, { issue, name }) }
  /** Where the attachments are on disk: the folder, or one file of it. */
  async pathOf(issue: string, name?: string): Promise<string> { return (await this.call<{ path: string }>('path', issue, { issue, ...(name !== undefined ? { name } : {}) })).path }
  /** The activity, newest first; `before` is the `n` of the last line seen. */
  activity(issue: string, page: { limit?: number; before?: number } = {}): Promise<ActivityLine[]> { return this.call('activity', issue, { issue, ...page }) }
}
