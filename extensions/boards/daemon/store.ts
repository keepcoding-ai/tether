// The boards' record on disk and in memory. All disk goes through the daemon's `io` (asynchronous, FIFO).
//
//   <home>/boards/<id>.json          one board per file, replaced whole (temp + rename)
//   <home>/boards/.removed/<id>-<ms>.json   a removed board: moved here, never unlinked
//
// Boards are few: every file is read ONCE at start and lives in memory, and nothing reads the disk after that (a list, a read and
// the daemon's test of a changed issue against the filters are all memory). A file that does not validate is kept as it is: the
// board is not listed, no act writes over it, and `broken()` says which file and why. Acts of one board run one after another.
import { join } from 'node:path'
import { base36, defaultRandom } from '../../../app/shared/records/ids.ts'
import { createKeyedQueue } from '../../../app/shared/records/keyed-queue.ts'
import { BOARD_ID_RE } from '../../../app/shared/tether-url.ts'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import { defaultFilter, type Filter } from '../filter-rules.ts'
import { BoardError, MOMENTS_NOW, readBoard, type BoardRecord } from '../schema.ts'

const ID_TRIES = 50

export interface StoreOptions {
  io: DaemonIo
  home: string
  now?: () => Date
  /** A base36 chunk; ids are cut from it. */
  random?: () => string
  log?: (msg: string) => void
}

export interface BrokenBoard { id: string; file: string; reason: string }
export interface CreateInput { name: string; view?: BoardRecord['view']; filter?: Filter; pinDesk?: string }
/** `pinDesk` null: take the field away. */
export interface SetInput { name?: string; view?: BoardRecord['view']; filter?: Filter; grp?: BoardRecord['grp']; fold?: BoardRecord['fold']; order?: BoardRecord['order']; pinDesk?: string | null; kn?: 'tabs' | 'vertical' | 'horizontal'; look?: 'compact' | 'expanded' }
/** `board` absent: it is gone. */
export type BoardListener = (id: string, board: BoardRecord | undefined) => void

export interface BoardsStore {
  ready: Promise<void>
  /** From memory. */
  list(): BoardRecord[]
  get(id: string): BoardRecord | undefined
  create(input: CreateInput): Promise<BoardRecord>
  /** A change that changes nothing writes nothing and keeps `rev`. */
  set(id: string, patch: SetInput): Promise<BoardRecord>
  /** The deliveries of the list put as given (an empty list takes the field away); the rest of the record is as it was. */
  setHands(id: string, hands: NonNullable<BoardRecord['hands']>): Promise<BoardRecord>
  /** Moves the file to `.removed/`. */
  remove(id: string): Promise<void>
  broken(): BrokenBoard[]
  /** The whole of `board`, as another machine left it: only if the record still is `was` (null: there is none), else it rejects with `code: 'changed'`. */
  put(board: BoardRecord, was: BoardRecord | null): Promise<void>
  /** `remove`, only if the record still is `was`. */
  take(id: string, was: BoardRecord): Promise<void>
  /** The boards the person removed and nobody brought back. The disk is read once, at the first question. */
  removed(): Promise<ReadonlySet<string>>
  onChange(listener: BoardListener): () => void
}

/** A removed board in `.removed/`; one that was brought back is `<id>-<ms>.back.json`. */
const GONE_RE = /^(b_[0-9a-z]{7})-\d+\.json$/

const isMissing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)

export function openBoardsStore(opts: StoreOptions): BoardsStore {
  const { io } = opts
  const root = join(opts.home, 'boards')
  const removedRoot = join(root, '.removed')
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? defaultRandom
  const log = opts.log ?? ((): void => {})
  const pathOf = (id: string): string => join(root, `${id}.json`)

  const boards = new Map<string, BoardRecord>()
  const brokenFiles = new Map<string, BrokenBoard>()
  const listeners = new Set<BoardListener>()
  const queue = createKeyedQueue()

  const tell = (id: string, board: BoardRecord | undefined): void => {
    for (const l of [...listeners]) {
      try { l(id, board) } catch (e) { log(`quadros: um ouvinte falhou: ${reasonOf(e)}`) }
    }
  }

  async function load(): Promise<void> {
    let entries: Awaited<ReturnType<DaemonIo['readdir']>>
    try { entries = await io.readdir(root) } catch (e) { if (isMissing(e)) return; throw e }
    for (const e of entries) {
      if (!e.isFile || !e.name.endsWith('.json')) continue
      const id = e.name.slice(0, -'.json'.length)
      const file = join(root, e.name)
      try {
        const text = await io.readText(file)
        const board = readBoard(text, file)
        if (board.id !== id) throw new BoardError('broken-file', `${file} guarda o quadro ${board.id}, e o nome do arquivo diz ${id}; nada foi gravado por cima. Renomeie o arquivo ou corrija o id.`)
        boards.set(id, board)
      } catch (err) {
        brokenFiles.set(id, { id, file, reason: reasonOf(err) })
        log(`quadros: ${reasonOf(err)}`)
      }
    }
  }
  const ready = load()

  let gone: Promise<Set<string>> | undefined
  const goneFiles = async (): Promise<string[]> => (await io.readdir(removedRoot).catch((e: unknown) => { if (isMissing(e)) return []; throw e })).flatMap((e) => (e.isFile && GONE_RE.test(e.name) ? [e.name] : []))
  function removed(): Promise<Set<string>> {
    gone ??= goneFiles().then((names) => new Set(names.map((n) => GONE_RE.exec(n)![1]!).filter((id) => !boards.has(id)))).catch((e: unknown) => { gone = undefined; throw e })
    return gone
  }
  const changed = (id: string): Error => Object.assign(new Error(`o quadro ${id} mudou enquanto era gravado`), { code: 'changed' })
  async function toRemoved(id: string): Promise<void> {
    await io.mkdirp(removedRoot)
    await io.rename(pathOf(id), join(removedRoot, `${id}-${now().getTime()}.json`))
    boards.delete(id)
    if (gone) (await gone).add(id)
    tell(id, undefined)
  }

  const write = async (b: BoardRecord): Promise<void> => { await io.writeTextAtomic(pathOf(b.id), `${JSON.stringify(b, null, 1)}\n`) }
  const refuseBroken = (id: string): void => {
    const b = brokenFiles.get(id)
    if (b) throw new BoardError('broken-file', b.reason)
  }
  const missing = (id: string): BoardError => new BoardError('no-board', `não há quadro ${id}; use a lista de quadros para ver os que existem`)

  function freeId(): string {
    for (let i = 0; i < ID_TRIES; i++) {
      const id = `b_${base36(random, 7)}`
      if (BOARD_ID_RE.test(id) && !boards.has(id) && !brokenFiles.has(id)) return id
    }
    throw new Error('não achei um id livre para o quadro')
  }

  return {
    ready,
    list: () => [...boards.values()],
    get: (id) => boards.get(id),

    // One creation at a time: the id is taken and the board is whole before anyone sees it.
    create: (input) => queue('\0create', async () => {
      await ready
      const id = freeId()
      const at = now().toISOString()
      const board: BoardRecord = { version: 1, id, name: input.name, view: input.view ?? 'kanban', filter: input.filter ?? defaultFilter(), ...(input.pinDesk ? { pinDesk: input.pinDesk } : {}), moments: MOMENTS_NOW, created: at, updated: at, rev: 1 }
      await write(board)
      boards.set(id, board)
      tell(id, board)
      return board
    }),

    set: (id, patch) => queue(id, async () => {
      await ready
      refuseBroken(id)
      const cur = boards.get(id)
      if (!cur) throw missing(id)
      const next: BoardRecord = {
        ...cur,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.view !== undefined ? { view: patch.view } : {}),
        ...(patch.filter !== undefined ? { filter: patch.filter } : {}),
        ...(patch.grp !== undefined ? { grp: patch.grp } : {}),
        ...(patch.fold !== undefined ? { fold: patch.fold } : {}),
        ...(patch.order !== undefined ? { order: patch.order } : {}),
        ...(patch.pinDesk ? { pinDesk: patch.pinDesk } : {}),
      }
      if (patch.pinDesk === null) delete next.pinDesk
      if (patch.kn === 'horizontal') delete next.kn
      else if (patch.kn !== undefined) next.kn = patch.kn
      if (patch.look === 'expanded') delete next.look
      else if (patch.look !== undefined) next.look = patch.look
      if (JSON.stringify(next) === JSON.stringify(cur)) return cur
      const saved: BoardRecord = { ...next, updated: now().toISOString(), rev: cur.rev + 1 }
      await write(saved)
      boards.set(id, saved)
      tell(id, saved)
      return saved
    }),

    setHands: (id, hands) => queue(id, async () => {
      await ready
      refuseBroken(id)
      const cur = boards.get(id)
      if (!cur) throw missing(id)
      const next: BoardRecord = { ...cur, ...(hands.length > 0 ? { hands } : {}) }
      if (hands.length === 0) delete next.hands
      if (JSON.stringify(next) === JSON.stringify(cur)) return cur
      const saved: BoardRecord = { ...next, updated: now().toISOString(), rev: cur.rev + 1 }
      await write(saved)
      boards.set(id, saved)
      tell(id, saved)
      return saved
    }),

    remove: (id) => queue(id, async () => {
      await ready
      refuseBroken(id)
      if (!boards.has(id)) throw missing(id)
      await toRemoved(id)
    }),

    put: (board, was) => queue(board.id, async () => {
      await ready
      const { id } = board
      refuseBroken(id)
      if (boards.get(id) !== (was ?? undefined) && JSON.stringify(boards.get(id)) !== JSON.stringify(was ?? undefined)) throw changed(id)
      const back = (await removed()).has(id)
      await write(board)
      boards.set(id, board)
      if (back) {
        for (const n of await goneFiles()) if (n.startsWith(`${id}-`)) await io.rename(join(removedRoot, n), join(removedRoot, n.replace(/\.json$/, '.back.json')))
        ;(await removed()).delete(id)
      }
      tell(id, board)
    }),

    take: (id, was) => queue(id, async () => {
      await ready
      refuseBroken(id)
      if (JSON.stringify(boards.get(id)) !== JSON.stringify(was)) throw changed(id)
      await toRemoved(id)
    }),

    removed,

    broken: () => [...brokenFiles.values()],

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
