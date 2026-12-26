// The screen's client of the boards daemon: the requests, the two events (`board`, `board-issue`) and a light cache of the records.
// ONE listener per event for the whole extension, taken at `start`; each pane and each tab hears only its own board through a map
// by board id, so the cost grows with the panes open and never with the events that pass: an event of a board nobody holds
// replaces its record in the cache and nothing more. No timer here: the only waiting is the core's retry while tetherd is away
// (`daemon.retrier`).
import type { OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
import { isOffline } from '../../../app/renderer/door/ext-requests.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { IssueDocument, Summary } from '../../issues/schema.ts'
import type { Filter, Stage } from '../filter-rules.ts'
import type { Hand, HandItem, HandMove } from '../hand-rules.ts'
import type { PropAct } from '../many-rules.ts'

/** What the client needs of the app: `TetherUi.daemon`. */
export interface BoardsDaemon {
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  retrier?(again: () => void): OfflineRetry
  onConnected?(listener: () => void): IDisposable
}

export type BoardViewKind = 'kanban' | 'list' | 'panel'
export type GroupKind = 'none' | 'agent' | 'tag' | 'desk' | 'tidy'
export type LookKind = 'compact' | 'expanded'

/** The record as the screen reads it (the daemon's, without the schema). */
export interface BoardView {
  id: string
  name: string
  view: BoardViewKind
  filter: Filter
  /** How the list groups its rows (absent: none), and the groups it keeps folded. */
  grp?: GroupKind
  fold?: string[]
  /** How the kanban shows its columns where they do not all fit (absent: the sanfona horizontal). */
  kn?: 'tabs' | 'vertical'
  /** The kanban's cards in one-line form (absent: expanded). */
  look?: 'compact'
  /** The board's own order of the list (issue ids; absent: never moved). */
  order?: string[]
  /** The lists handed to agents, with the owners each changed (absent: none). */
  hands?: Hand[]
  /** The desk the board is pinned to (absent: it follows the place). */
  pinDesk?: string
  created: string
  updated: string
  rev: number
}

export interface StagePage { stage: Stage; issues: Summary[]; total: number; next?: string }
export interface IssuesAnswer { id: string; rev: number; stages: StagePage[] }
export interface MoreAnswer { id: string; stage: Stage; issues: Summary[]; next?: string }
/**
 * The event `board-issue`: with `summary` the issue is in the board (new or changed), without it, it left. `from` is the stage the
 * daemon had it in for this board before the event (none: it is new to the board).
 */
export interface BoardIssueEvent { board: string; id: string; summary?: Summary; from?: Stage }
export interface SetPatch { name?: string; view?: BoardViewKind; filter?: Filter; grp?: GroupKind; fold?: string[]; order?: string[]; pinDesk?: string | null; kn?: 'tabs' | 'vertical' | 'horizontal'; look?: LookKind }

/** What the person does to a request of an issue from the list (the daemon's `act`). */
export interface ActArgs { issue: string; do: 'answer' | 'unanswer' | 'approve' | 'return'; item: string; text?: string }

export class BoardRequestError extends Error {
  readonly code: string
  readonly act: string
  readonly offline: boolean
  /** What the app threw, for the core's retrier (it knows the sign of a missing connection). */
  readonly raw: unknown
  constructor(act: string, code: string, message: string, offline: boolean, raw?: unknown) {
    super(message)
    this.name = 'BoardRequestError'
    this.act = act
    this.code = code
    this.offline = offline
    this.raw = raw
  }
}

const WHAT: Record<string, string> = {
  create: 'criar o quadro', list: 'ler a lista de quadros', read: 'ler o quadro', set: 'mudar o quadro', remove: 'apagar o quadro', folders: 'ler os projetos',
  issues: 'ler as issues do quadro', more: 'ler mais issues do quadro', watch: 'acompanhar o quadro', unwatch: 'deixar de acompanhar o quadro',
  peek: 'ler o pedido da issue', act: 'fazer isso na issue', hand: 'entregar a lista', hands: 'mudar as entregas do quadro', handstate: 'ler as issues entregues', choice: 'dizer o que está escolhido',
}

/** The daemon's refusal already names cause and what to do; the client adds what was being done. */
export function requestError(act: string, e: unknown): BoardRequestError {
  const offline = isOffline(e)
  if (offline) {
    return new BoardRequestError(act, 'offline', `Não consegui ${WHAT[act] ?? act}: sem conexão com o tetherd. O que está na tela continua; a leitura volta sozinha quando a conexão voltar.`, true, e)
  }
  const raw = e as { code?: unknown; message?: unknown } | null
  const said = typeof raw?.message === 'string' ? raw.message : ''
  const code = typeof raw?.code === 'string' ? raw.code : 'unknown'
  return new BoardRequestError(act, code, `Não consegui ${WHAT[act] ?? act}: ${said || 'o tetherd recusou sem explicar o motivo; repita e, se persistir, olhe o log do tetherd'}`, false, e)
}

/** `again`: the issues are to be read again, whatever the record says. */
type BoardListener = (board: BoardView | undefined, again?: boolean) => void
type IssueListener = (e: BoardIssueEvent) => void

export class BoardsClient {
  private readonly daemon: BoardsDaemon
  private readonly records = new Map<string, BoardView>()
  private readonly byBoard = new Map<string, Set<BoardListener>>()
  private readonly byIssue = new Map<string, Set<IssueListener>>()
  private subs: IDisposable[] = []
  private listed = false
  /** The panes that start their watch and reading again when tetherd is connected (again): one entry per pane, never per event. */
  private readonly connectedBy = new Set<() => void>()
  /** board id → the panes that hold its watch, and whether the daemon was told on the current connection. */
  private readonly watches = new Map<string, { owners: Set<object>; sent: boolean }>()

  /** What this window's client heard and asked, as counters (the tests read them; nothing is kept per event). */
  readonly stats = { boardEvents: 0, issueEvents: 0, watchesAsked: 0, unwatchesAsked: 0, peeks: 0, acts: 0 }

  constructor(daemon: BoardsDaemon) { this.daemon = daemon }

  /** Listens to the two events. One listener each for the whole client. */
  start(): void {
    if (this.subs.length > 0) return
    this.subs = [
      this.daemon.onEvent<{ id: string; board?: BoardView; again?: boolean }>('board', (p) => { this.heardBoard(p) }),
      this.daemon.onEvent<BoardIssueEvent>('board-issue', (p) => { this.heardIssue(p) }),
      ...(this.daemon.onConnected ? [this.daemon.onConnected(() => { this.connected() })] : []),
    ]
  }

  dispose(): void {
    for (const s of this.subs) s.dispose()
    this.subs = []
    this.byBoard.clear()
    this.byIssue.clear()
    this.connectedBy.clear()
    this.watches.clear()
    this.records.clear()
  }

  /** `fn` runs each time tetherd is connected (at start and at every reconnection): a new connection holds none of the watches. */
  onConnected(fn: () => void): IDisposable {
    this.connectedBy.add(fn)
    return { dispose: () => { this.connectedBy.delete(fn) } }
  }

  /**
   * tetherd is connected (at start and at every reconnection): the old connection's watches are gone, so each board some pane
   * holds is watched ONCE on the new one (the daemon makes a repeated watch a no-op), then the panes read again.
   */
  private connected(): void {
    for (const [id, w] of this.watches) {
      if (w.owners.size === 0) continue
      w.sent = true
      this.stats.watchesAsked++
      this.ask('watch', { id }).catch(() => { w.sent = false })
    }
    for (const f of [...this.connectedBy]) {
      try { f() } catch (e) { console.error('boards: reconnect:', e) }
    }
  }

  /** The retry while tetherd is away (a panel that reads at mount). */
  retrier(again: () => void): OfflineRetry | undefined { return this.daemon.retrier?.(again) }

  // ---- what is known ---------------------------------------------------------------------

  board(id: string): BoardView | undefined { return this.records.get(id) }
  /** The records known, newest first. The list is complete once `list` ran: the events keep it so. */
  boards(): BoardView[] { return [...this.records.values()].sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : 1)) }
  get complete(): boolean { return this.listed }

  /** The count of ids heard on each fan-out (the tests prove it grows with the panes, not the events). */
  get listening(): { boards: number; issues: number } { return { boards: this.byBoard.size, issues: this.byIssue.size } }

  /** `fn` runs when this board's record changes or goes (undefined). */
  onBoard(id: string, fn: BoardListener): IDisposable { return add(this.byBoard, id, fn) }
  /** `fn` runs for each `board-issue` of this board. */
  onIssue(id: string, fn: IssueListener): IDisposable { return add(this.byIssue, id, fn) }

  private heardBoard(p: { id: string; board?: BoardView; again?: boolean }): void {
    if (!p || typeof p.id !== 'string') return
    this.stats.boardEvents++
    if (p.board) {
      const known = this.records.get(p.id)
      if (known && p.board.rev < known.rev) return // an old record that came late
      this.records.set(p.id, p.board)
    } else this.records.delete(p.id)
    for (const f of [...(this.byBoard.get(p.id) ?? [])]) f(p.board, p.again)
  }

  private heardIssue(e: BoardIssueEvent): void {
    if (!e || typeof e.board !== 'string') return
    this.stats.issueEvents++
    for (const f of [...(this.byIssue.get(e.board) ?? [])]) f(e)
  }

  // ---- requests --------------------------------------------------------------------------

  private async ask<T>(act: string, args?: unknown): Promise<T> {
    try { return await this.daemon.request<T>(act, args) } catch (e) { throw requestError(act, e) }
  }

  private keep(b: BoardView): BoardView {
    const known = this.records.get(b.id)
    if (known && b.rev < known.rev) return known
    this.records.set(b.id, b)
    return b
  }

  async list(): Promise<BoardView[]> {
    const r = await this.ask<{ boards: BoardView[] }>('list')
    // The events that came while the list was out are newer by `rev`: `keep` leaves them.
    for (const b of r.boards) this.keep(b)
    const ids = new Set(r.boards.map((b) => b.id))
    for (const id of [...this.records.keys()]) if (!ids.has(id) && !this.byBoard.has(id)) this.records.delete(id)
    this.listed = true
    return this.boards()
  }

  async read(id: string): Promise<BoardView> { return this.keep((await this.ask<{ board: BoardView }>('read', { id })).board) }
  async create(args: { name: string; filter?: Filter; view?: BoardViewKind }): Promise<BoardView> { return this.keep((await this.ask<{ board: BoardView }>('create', args)).board) }
  async set(id: string, patch: SetPatch): Promise<BoardView> { return this.keep((await this.ask<{ board: BoardView }>('set', { id, ...patch })).board) }
  async remove(id: string): Promise<void> { await this.ask('remove', { id }); this.records.delete(id) }
  /** The projects to choose from: the folders that appear among the owners of the issues. */
  async folders(): Promise<string[]> { return (await this.ask<{ folders: string[] }>('folders')).folders }
  issues(id: string, per?: number): Promise<IssuesAnswer> { return this.ask('issues', { id, ...(per ? { per } : {}) }) }
  more(id: string, stage: Stage, after: string, per?: number): Promise<MoreAnswer> { return this.ask('more', { id, stage, after, ...(per ? { per } : {}) }) }
  /** One issue whole, with its requests: asked only when the person opens it in the one-by-one mode, never for the whole list. */
  async peek(issue: string): Promise<IssueDocument> { this.stats.peeks++; return (await this.ask<{ doc: IssueDocument }>('peek', { issue })).doc }
  /** The person's own act on a request or on the issue's own properties (tags, who directs, close, reopen), through the issues' door. */
  async act(a: ActArgs | PropAct): Promise<{ stage: string; withYou: number }> { this.stats.acts++; return this.ask('act', a) }
  /** The list handed to an agent: the record of it and the one notice. The owners changed before, by `act`. */
  async hand(a: { id: string; agent: string; name: string; items: HandItem[]; had: string[]; moved: HandMove[] }): Promise<{ hand: Hand; was: Hand[]; told: 'queued' | 'sent' | 'dropped' | 'none' }> {
    const r = await this.ask<{ hand: Hand; was: Hand[]; board: BoardView; told: 'queued' | 'sent' | 'dropped' | 'none' }>('hand', a)
    this.keep(r.board)
    return { hand: r.hand, was: r.was, told: r.told }
  }
  /** The board's deliveries put as given; `cancel` is the delivery whose notice is taken back if it still waits. */
  async hands(id: string, hands: Hand[], cancel?: string): Promise<void> { this.keep((await this.ask<{ board: BoardView }>('hands', { id, hands, ...(cancel ? { cancel } : {}) })).board) }
  /** What is chosen in the list now, for the agents' "essas": one short message per change of the choice; a failure is not the person's problem. */
  choice(id: string, ids: string[], n: number): void { this.ask('choice', { id, ids, n }).catch(() => {}) }
  /** What delivered issues that left the cut are now (read once each, for the quiet line). */
  async handState(ids: string[]): Promise<{ id: string; number: number; title: string; stage: Summary['stage']; owner?: string; withYou: number; paused: boolean }[]> {
    return (await this.ask<{ issues: { id: string; number: number; title: string; stage: Summary['stage']; owner?: string; withYou: number; paused: boolean }[] }>('handstate', { ids })).issues
  }
  /** `owner` (a pane) holds the board's watch; tetherd is told on the first holder only, however many panes show the board. */
  async watch(id: string, owner: object = this): Promise<void> {
    let w = this.watches.get(id)
    if (!w) this.watches.set(id, (w = { owners: new Set(), sent: false }))
    w.owners.add(owner)
    if (w.sent) return
    w.sent = true
    this.stats.watchesAsked++
    try { await this.ask('watch', { id }) } catch (e) { w.sent = false; throw e }
  }
  /** `owner` lets go; tetherd is told when the last holder does. */
  async unwatch(id: string, owner: object = this): Promise<void> {
    const w = this.watches.get(id)
    if (!w || !w.owners.delete(owner) || w.owners.size > 0) return
    this.watches.delete(id)
    if (w.sent) { this.stats.unwatchesAsked++; await this.ask('unwatch', { id }) }
  }
}

function add<T>(map: Map<string, Set<T>>, id: string, fn: T): IDisposable {
  let set = map.get(id)
  if (!set) map.set(id, (set = new Set()))
  set.add(fn)
  return {
    dispose: () => {
      const s = map.get(id)
      s?.delete(fn)
      if (s?.size === 0) map.delete(id)
    },
  }
}
