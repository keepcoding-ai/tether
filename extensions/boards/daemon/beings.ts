// The boards, for beings (agents that live outside the tether): what `board` means in a being's reach, and the boards as a caller
// with a sight sees them. The operations of ops.ts take a ctx and hold no rule of reach: here is the ctx in which what the caller
// does not reach is not there (a board, an issue in it, an agent, a desk).
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { hasPersonsPower } from '../../channels/daemon/beings.ts'
import { beingRef, seenBy, type Sight } from '../../channels/daemon/sight.ts'
import type { Who } from '../../issues/rules.ts'
import type { Summary } from '../../issues/schema.ts'
import type { Env } from '../filter-rules.ts'
import { BoardError, type BoardRecord } from '../schema.ts'
import type { BoardsCtx } from './ops.ts'
import type { BoardsStore } from './store.ts'

type Slots = Pick<TetherDaemon['slots'], 'get' | 'list'>
type Lookups = Required<Pick<BoardsCtx, 'env' | 'names' | 'agents'>>

/** What the boards ask of the agents, over `slots`; `ref` finds a being by its id or its name. */
export function lookupsOf(slots: Slots, being: (ref: string) => string | undefined): Lookups {
  // The project of an issue is the folder of its owner's slot: the daemon's slots know it (fixed for the slot's life).
  const env: Env = { folderOf: (slot) => { try { const s = slots.get(slot); return s ? (s.folder ?? s.cwd) : undefined } catch { return undefined } } }
  const names = (slot: string): string => { try { const s = slots.get(slot); return s ? slotTitle(s) : slot } catch { return slot } }
  // An agent by slot id, else by a name only one live agent has: what the verbs mean by "knot".
  const agents = (ref: string): { id: string; name: string } | undefined => {
    try {
      const byId = slots.get(ref)
      if (byId && byId.kind !== 'shell') return { id: byId.slotId, name: slotTitle(byId) }
      const named = slots.list().filter((s) => s.kind !== 'shell' && slotIsLive(s) && slotTitle(s) === ref)
      if (named.length > 0) return named.length === 1 ? { id: named[0]!.slotId, name: slotTitle(named[0]!) } : undefined
      const found = slots.get(being(ref) ?? '')
      return found && { id: found.slotId, name: slotTitle(found) }
    } catch { return undefined }
  }
  return { env, names, agents }
}

/**
 * Teaches the kind `board`: with total reach, every board there is; without, the ones the being or a pane it reaches made, the
 * ones handed to one of them, and those pinned to a desk it reaches.
 */
export function teachBoards(api: Pick<TetherDaemon, 'delivery'> & Partial<Pick<TetherDaemon, 'reach'>>, store: () => Pick<BoardsStore, 'get'> | undefined): IDisposable[] {
  const { reach } = api
  if (!reach) return []
  return [reach.teach('board', (being, id) => {
    const b = store()?.get(id)
    if (!b) return false
    if (hasPersonsPower(api, being)) return true
    return [b.madeBy?.id, ...(b.hands ?? []).map((h) => h.agent)].some((who) => who !== undefined && (who === being || reach.sees(being, { kind: 'pane', id: who })))
      || (b.pinDesk !== undefined && reach.sees(being, { kind: 'desk', id: b.pinDesk }))
  })]
}

/** The boards as the caller with this sight sees them, over the slots of the tether; the acts it does are signed `author` when it is given. */
export function boardsSeenBy(ctx: BoardsCtx, slots: Slots, delivery: TetherDaemon['delivery'], sight: Sight): BoardsCtx {
  const { store, door, focus } = ctx
  const mine = (who: string): boolean => who === sight.self || sight.sees('pane', who)
  const has = (id: string): boolean => sight.sees('board', id)
  const issue = (id: string): boolean => sight.sees('issue', id)
  const missing = (id: string): BoardError => new BoardError('no-board', `não há quadro ${id}; use a lista de quadros para ver os que existem`)
  const wantDesk = (desk: string | null | undefined): void => {
    if (desk && !sight.sees('desk', desk)) throw new BoardError('bad-arg', `nenhuma mesa tem o id ${JSON.stringify(desk)}; veja as mesas com agents_list e repita com o id de uma delas`)
  }
  /** The record without the desk it does not reach, the deliveries to others, and the ids of issues that are not there. */
  const seen = (b: BoardRecord): BoardRecord => {
    const { pinDesk, hands, order, ...rest } = b
    const kept = (hands ?? []).filter((h) => mine(h.agent)).map((h) => ({ ...h, ids: h.ids.filter(issue), had: h.had.filter(issue), moved: h.moved.filter((m) => issue(m.id)) }))
    return { ...rest, ...(pinDesk !== undefined && sight.sees('desk', pinDesk) ? { pinDesk } : {}), ...(order ? { order: order.filter(issue) } : {}), ...(kept.length > 0 ? { hands: kept } : {}) }
  }
  const seenIssue = (s: Summary): Summary => {
    const { desk, channel, ...rest } = s
    return { ...rest, ...(desk !== undefined && sight.sees('desk', desk) ? { desk } : {}), ...(channel !== undefined && sight.sees('channel', channel) ? { channel } : {}) }
  }
  return {
    ...ctx, sight, whole: ctx,
    ...lookupsOf(seenBy({ slots }, sight).slots, beingRef({ delivery })),
    store: {
      ...store,
      list: () => store.list().filter((b) => has(b.id)).map(seen),
      get: (id) => { const b = has(id) ? store.get(id) : undefined; return b && seen(b) },
      broken: () => [],
      create: async (input, by) => { wantDesk(input.pinDesk); return seen(await store.create(input, by)) },
      set: async (id, patch, by) => { if (!has(id)) throw missing(id); wantDesk(patch.pinDesk); return seen(await store.set(id, patch, by)) },
      setHands: async (id, hands, by) => { if (!has(id)) throw missing(id); return store.setHands(id, hands, by) },
      remove: async (id) => { throw missing(id) },
    },
    door: {
      ...door,
      list: async (q, sees) => { const page = await door.list(q, (s) => issue(s.id) && (sees?.(s) ?? true)); return { ...page, issues: page.issues.map(seenIssue) } },
      ...(door.read ? { read: async (ref: string | number) => {
        if (!issue(String(ref))) throw new BoardError('bad-arg', `não existe a issue ${ref}`)
        return door.read!(ref)
      } } : {}),
    },
    ...(focus ? { focus: {
      get last() { return focus.last !== undefined && has(focus.last) ? focus.last : undefined },
      // Above the few whose ids are kept, what is chosen may be out of the caller's sight: nothing is, for it.
      chosenIn: (id: string) => { const ids = (has(id) ? focus.chosenIn(id) : undefined)?.ids.filter(issue) ?? []; return ids.length > 0 ? { ids, n: ids.length } : undefined },
      choose: () => {}, touch: () => {},
    } } : {}),
  }
}

/** Who signs in the record what this call does: a being, or a pane that comes from an isolated one; nobody when it is a pane of the house. */
export type Author = Pick<Who, 'id' | 'name' | 'asPerson'>
