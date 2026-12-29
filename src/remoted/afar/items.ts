// The portal's half of the family `items` (src/remote/afar/items.ts). Its reads go to the extensions one by one, with nothing
// kept here; the acts the phone already had are answered by ../house.ts. What tetherd tells of an issue, a board or an effort
// is put in a device's shape at once and goes at the tick, to who read that kind of thing.
//
// The cards of a board are told by tetherd only while somebody watches it, by connection, and the portal is one connection for
// every device. So a watch here is a lease: a device says it again while the board is in sight, and the one nobody says again
// ends by itself. tetherd is asked only at the first, since a watch also means "the board the person touched last".
import { RES_STATUS } from '../../remote/index.ts'
import type { AfarOp } from '../../remote/afar/index.ts'
import { arr, rec } from '../../remote/clean.ts'
import { ITEMS_EVT, ITEMS_WRITES, itemsLineArgs, mineArgs, ownersOf, type ITEMS_CODES, type ItemsWrite } from '../../remote/afar/items.ts'
import * as S from '../../remote/afar/items-shapes.ts'
import { PAGE_CHARS } from '../../remote/afar/kinds.ts'
import { ITEMS_ERROR_CODES, ITEMS_NOT_FOUND_CODES, type ErrorCode } from '../../remote/projection.ts'
import { ReadError } from '../reads.ts'
import { WriteError } from '../writes.ts'
import { answer, badRequest, notImplemented, parts, refusal, refused, type AfarAnswer, type AfarDue, type AfarEvtLine, type AfarEvtName, type AfarFamily, type AfarHouse, type AfarNews } from './kinds.ts'

type Op = keyof typeof ITEMS_CODES
type ReadOp = Exclude<Op, ItemsWrite>
const isWrite = (op: Op): op is ItemsWrite => Object.hasOwn(ITEMS_WRITES, op)

const WATCH_MS = 5 * 60_000
/** Of one device: over it, the watch it renewed longest ago gives its place, never one of another device. */
const WATCHES_MAX = 200
/** The most a read takes, with what waits for it. */
const READING_MS = 30_000
/** The events of one issue held apart; past them, or past this size, only its summary goes and who holds the document reads it again. */
const EVENTS_HELD = 6
const EVENT_CHARS = 24 * 1024

/** The events that each read makes a session follow. */
const FOLLOW: Readonly<Partial<Record<Op, readonly AfarEvtName[]>>> = {
  'items.issues': [ITEMS_EVT.itemsIssues.name], 'items.issue': [ITEMS_EVT.itemsIssues.name], 'items.desk-owners': [ITEMS_EVT.itemsDeskOwners.name],
  'items.boards': [ITEMS_EVT.itemsBoards.name], 'items.board': [ITEMS_EVT.itemsBoards.name], 'items.board.watch': [ITEMS_EVT.itemsCards.name],
  'items.efforts': [ITEMS_EVT.itemsEfforts.name], 'items.effort': [ITEMS_EVT.itemsEfforts.name], 'items.labels': [ITEMS_EVT.itemsLabels.name],
}

/** A refusal of the extensions by its code, as ../house.ts says it of the phone's lines; never the extension's words, which carry paths. */
function itemsRefusal(e: unknown, op: string, h: AfarHouse): AfarAnswer {
  const code = (e instanceof ReadError || e instanceof WriteError) && e.why === 'refused' ? e.code : undefined
  if (code === undefined || code === 'unknown-request') return refusal(e)
  if ((ITEMS_NOT_FOUND_CODES as readonly string[]).includes(code)) return refused(RES_STATUS.notFound, code as ErrorCode)
  if (code === 'bad-arg' || code === 'bad-ref' || code === 'bad-request') return badRequest()
  if (code === 'too-large' || (ITEMS_ERROR_CODES as readonly string[]).includes(code)) return refused(RES_STATUS.failed, code as ErrorCode)
  h.log(`${op}: refused ${code}`)
  return refused(RES_STATUS.failed, 'failed')
}

type Row = Record<string, unknown> & { id: string }

export function itemsFamily(h: AfarHouse): AfarFamily {
  const { reads, writes, home } = h
  /** The events worth keeping, until when: some session follows them, or a read that will is on its way. What nobody wants is not kept. */
  const wanted = new Map<AfarEvtName, number>()
  /** The boards each device watches, until when: the one renewed longest ago first. */
  const watches = new Map<string, Map<string, number>>()
  const watched = (id: string): boolean => [...watches.values()].some((of) => of.has(id))
  /** One device lets a board go; tetherd is told once no other watches it. */
  const unwatch = (device: string, id: string): void => {
    const of = watches.get(device)
    of?.delete(id)
    if (of?.size === 0) watches.delete(device)
    if (watched(id)) return
    reads?.read('items.board.unwatch', { id }).catch((e: Error) => h.log(`items.board.unwatch: ${e.message}`))
  }
  const issues = new Map<string, Row[]>()
  const boards = new Map<string, Row>(), efforts = new Map<string, Row>(), cards = new Map<string, Row>()
  /** The owners by desk; under '' the whole map again, which voids what came before. */
  const owners = new Map<string, unknown>()
  let labels: unknown[] | undefined

  /** The folders a board's projects are, by the names a device knows them: those of the board and those the issues' owners work in. Undefined: a name of none. */
  async function foldersOf(id: string, names: readonly string[]): Promise<string[] | undefined> {
    const [record, all] = await Promise.all([reads!.read('items.board', { id }), reads!.read('items.board.folders', {})])
    const known = [...new Set([...arr(rec(rec(rec(record).board).filter).dir, 2000), ...arr(rec(all).folders, 2000)])].filter((f): f is string => typeof f === 'string')
    const out = names.map((n) => known.filter((f) => S.folder(f, home) === n))
    return out.some((f) => f.length === 0) ? undefined : [...new Set(out.flat())]
  }

  /** An act of the person: its arguments as the extension takes them, the door looked at again right before it goes, its target for the audit. */
  async function write(op: ItemsWrite, given: Record<string, unknown>, barred: () => boolean): Promise<AfarAnswer> {
    const target = String(given.issue ?? given.id ?? given.effort ?? 'new')
    let args: Record<string, unknown> | undefined = given
    try {
      if (op === 'items.issue.mine') args = mineArgs(given)
      else if (op === 'items.effort.check') args = { ...given, op: 'set' }
      else if (op === 'items.board.set' && rec(given.filter).dir !== undefined) {
        const dir = await foldersOf(given.id as string, rec(given.filter).dir as string[])
        args = dir && { ...given, filter: { ...rec(given.filter), dir } }
      }
      if (!args) return { ...badRequest(), target }
      if (!writes) return notImplemented()
      if (barred()) return refused(RES_STATUS.failed, 'failed', target)
      return { ok: true, src: { answer: await writes.write(op, args).answer, home }, target }
    } catch (e) { return { ...itemsRefusal(e, op, h), target } }
  }

  async function serve(name: AfarOp, body: Record<string, unknown>, barred: () => boolean, _scopes: readonly string[], device: string): Promise<AfarAnswer> {
    const op = name as Op
    if (!reads) return notImplemented()
    const args = itemsLineArgs(op, body)
    if (!args) return badRequest()
    if (isWrite(op)) return write(op, args, barred)
    const follow = FOLLOW[op] ?? []
    // From before the read: what changes while it is on its way is told after it.
    for (const f of follow) wanted.set(f, h.now() + READING_MS)
    try {
      switch (op) {
        case 'items.board.unwatch': return answer(op, {})
        case 'items.board.watch': {
          const id = args.id as string
          if (!watched(id)) await reads.read(op, args)
          const of = watches.get(device) ?? new Map<string, number>()
          watches.set(device, of)
          of.delete(id)
          of.set(id, h.now() + WATCH_MS)
          // One that yields while in sight comes back when its device says it again.
          if (of.size > WATCHES_MAX) for (const oldest of of.keys()) { unwatch(device, oldest); break }
          return answer(op, { forMs: WATCH_MS }, { follow })
        }
      }
      const { after, ...rest } = args
      // The parts of a document and of the list of boards are cut here; `after` of a stage's cards is the extension's own.
      const mine = op === 'items.issue' || op === 'items.boards'
      const got = await reads.read(op as ReadOp, mine ? rest : args)
      return { ok: true, src: { answer: got, home, ...(mine ? { after } : {}), ...(args.item !== undefined ? { bare: true } : {}) }, follow }
    } catch (e) { return itemsRefusal(e, op, h) }
  }

  const follows = (l: AfarEvtLine): boolean => (wanted.get(l.name) ?? 0) >= h.now()

  function issue(payload: unknown): void {
    const e = S.issueEvent(payload, home) as Row | undefined
    if (!e) return
    const held = issues.get(e.id) ?? []
    issues.set(e.id, held)
    held.push(e)
    const big = JSON.stringify(e).length > EVENT_CHARS
    if (!big && held.length <= EVENTS_HELD) return
    const { items: _items, removed: _removed, ...thin } = e
    for (const flag of ['description', 'attachments'] as const) if (held.some((x) => x[flag] === true)) thin[flag] = true
    issues.set(e.id, [thin as Row])
  }

  return {
    serve,
    news(n: AfarNews): void {
      if (n.t !== 'ext-event') return
      switch (`${n.ext}/${n.name}`) {
        case 'issues/issue': if (follows(ITEMS_EVT.itemsIssues)) issue(n.payload); return
        case 'issues/desk-owners': {
          if (!follows(ITEMS_EVT.itemsDeskOwners)) return
          const p = rec(n.payload), desk = S.id(p.deskId, home) as string | undefined
          if (p.all !== undefined) { owners.clear(); owners.set('', { all: ownersOf(p.all) }) } else if (desk !== undefined) {
            const owner = S.id(p.owner, home)
            owners.set(desk, { deskId: desk, ...(owner !== undefined ? { owner } : {}) })
          }
          return
        }
        case 'boards/board': {
          const p = rec(n.payload), id = S.id(p.id, home) as string | undefined
          if (id === undefined) return
          if (!p.board) for (const [device, of] of watches) if (of.delete(id) && of.size === 0) watches.delete(device)
          const board = p.board && S.board(p.board, home)
          // One of an odd shape is not told: without its record it would pass for gone.
          if (follows(ITEMS_EVT.itemsBoards) && (board || !p.board)) boards.set(id, { id, ...(board ? { board } : {}) })
          return
        }
        case 'boards/board-issue': {
          const c = follows(ITEMS_EVT.itemsCards) ? S.boardMove(n.payload, home) as (Row & { board: string }) | undefined : undefined
          if (!c) return
          const key = `${c.board}/${c.id}`, was = cards.get(key)
          // Two moves as one: from where the first found it to where the last left it.
          if (was) { if (was.from === undefined) delete c.from; else c.from = was.from }
          cards.delete(key)
          if (c.summary !== undefined || c.from !== undefined) cards.set(key, c)
          return
        }
        case 'efforts/effort': {
          const p = rec(n.payload), id = S.id(p.id, home) as string | undefined
          if (id === undefined || !follows(ITEMS_EVT.itemsEfforts)) return
          const summary = p.summary && S.effortSummary(p.summary, home)
          if (summary || !p.summary) efforts.set(id, { id, ...(summary ? { summary } : {}) })
          return
        }
        case 'efforts/labels': if (follows(ITEMS_EVT.itemsLabels)) labels = (S.list(S.label)(rec(n.payload).labels, home) ?? []) as unknown[]
      }
    },
    take(nowMs, followed): AfarDue[] {
      const due: AfarDue[] = []
      const cardsFollowed = followed(ITEMS_EVT.itemsCards.name)
      for (const [device, of] of watches) for (const [id, until] of of) {
        if (until >= nowMs && (cardsFollowed || follows(ITEMS_EVT.itemsCards))) continue
        unwatch(device, id)
      }
      for (const [line, held] of [
        [ITEMS_EVT.itemsIssues, issues], [ITEMS_EVT.itemsBoards, boards], [ITEMS_EVT.itemsCards, cards], [ITEMS_EVT.itemsEfforts, efforts], [ITEMS_EVT.itemsDeskOwners, owners],
      ] as const) {
        if (followed(line.name)) {
          wanted.set(line.name, nowMs + READING_MS)
          for (const rows of parts([...held.values()].flat(), PAGE_CHARS)) due.push({ line, src: { rows } })
        }
        held.clear()
      }
      if (followed(ITEMS_EVT.itemsLabels.name)) {
        wanted.set(ITEMS_EVT.itemsLabels.name, nowMs + READING_MS)
        if (labels) due.push({ line: ITEMS_EVT.itemsLabels, src: { rows: labels } })
      }
      labels = undefined
      return due
    },
  }
}
