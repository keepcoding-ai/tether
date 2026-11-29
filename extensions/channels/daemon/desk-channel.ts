// The desk channel follows its desk (contract 4.1, P4, C8, C14, C20): one desk, one channel `desk_<deskId>`, which exists while
// the desk has an owner. Three sources meet here: who owns the desk (for-agents' reading module, desk-owners.ts, C3), the
// desk map the app sends (`desks`), and the channel's record. This file only decides WHEN; the gestures themselves are the
// fan-out's (`Channels.desk`), each in its channel's lane.
//
//   owner appears        -> born (name: slug of the desk's name and `-desk`, C14), or the same channel reopened with its history
//   another owner        -> setOwner; the same owner given again after it gave the channel up (`since` after `ownerEnded.at`) too
//   no owner / `ended`   -> closed by the person, readable
//   desk gone from map   -> closed
//   desk renamed         -> the title follows, the name stays
//   channel before `nameBy` -> once, while open: the plain name its desk gave it becomes the desk room (-desk); any other is kept
//   for-agents off       -> nothing follows (the feed is inactive: the channels stay as they are); on again, one pass
//   system desk          -> no channel
//   a pane in / out      -> joins by 'desk' unless removed / leaves if the desk brought it, and out of `removed` (P5, C18)
//
// Work is serialized in one queue. What changes per event is looked at only for the desks with an open desk channel and the
// desks with an owner, never every channel. Memory: the set of desks with an open channel and, per desk with a channel, its
// panes at the last look (bounded by desks and panes).
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { DeskMap, DeskMapDesk } from '../../../src/daemon/protocol.ts'
import { deskOwnerFeed, type DeskOwnerFact, type DeskOwnerFeed } from '../../for-agents/desk-owners.ts'
import { bornRoomOf, deskChannelId, deskRoomName, isDeskChannel, isPlainDeskRoomName, joinsByDesk, type AgentId, type Channel } from '../rules.ts'
import type { Channels } from './fanout.ts'

/** What the desk channel uses of the daemon API. */
export type DeskChannelsApi = Pick<TetherDaemon, 'desks' | 'slots' | 'log'>

/** The owner a fact gives the desk: none when it ended (the owner's pane was forgotten). */
const liveOwner = (fact: DeskOwnerFact | undefined): AgentId | undefined => (fact && !fact.ended ? fact.owner : undefined)

/**
 * Whether the desk's owner is not the channel's owner now: another agent, or the same one given the desk again after it
 * gave the channel up (C20.3: a new act of the person, read from `since`).
 */
export function ownerMoved(ch: Channel, fact: DeskOwnerFact): boolean {
  if (ch.owner.kind !== 'agent' || ch.owner.id !== fact.owner) return true
  return ch.ownerEnded !== undefined && fact.since > ch.ownerEnded.at
}

export function wireDeskChannels(api: DeskChannelsApi, ready: Promise<Channels>, feed: DeskOwnerFeed = deskOwnerFeed): IDisposable[] {
  let live: Channels | undefined
  let disposed = false
  /** Desks whose desk channel is open. */
  const open = new Set<string>()
  /** Per desk with a channel, the terminal panes it had when its members last followed it (kept while closed, for the reopening). */
  const seen = new Map<string, Set<AgentId>>()
  /** The feed activation already passed over (a new `ready` is for-agents on again). */
  let passed: Promise<void> | undefined
  /** The start pass (the first one after the feed is active) has run: from then on an absent owner or desk closes. */
  let started = false

  let queue: Promise<void> = Promise.resolve()
  const run = (what: string, fn: (c: Channels) => Promise<void>): void => {
    queue = queue.then(() => (disposed || !live ? undefined : fn(live))).catch((e: unknown) => api.log(`canal da mesa: ${what}: ${(e as Error).message}`))
  }

  const isAgent = (id: string): boolean => { const s = api.slots.get(id); return s !== undefined && s.kind !== 'shell' }
  const agentPanes = (desk: DeskMapDesk): AgentId[] => desk.panes.filter((p) => p.type === 'terminal' && isAgent(p.id)).map((p) => p.id)
  const deskIn = (map: DeskMap | undefined, deskId: string): DeskMapDesk | undefined => map?.desks.find((d) => d.id === deskId)
  const refused = (what: string, r: { ok: boolean; error?: string }): boolean => {
    if (!r.ok) api.log(`canal da mesa: ${what}: ${r.error}`)
    return !r.ok
  }

  /** Brings the desk's channel in line with its owner and its desk. */
  async function follow(c: Channels, deskId: string, mayClose: boolean = started): Promise<void> {
    if (!feed.active) return
    const map = api.desks.map()
    const desk = deskIn(map, deskId)
    if (desk?.kind === 'system') return
    const id = deskChannelId(deskId)
    const ch = c.store.get(id)
    const fact = feed.get(deskId)
    const owner = liveOwner(fact)
    const gone = map !== undefined && desk === undefined
    if (!owner || gone) {
      // The start pass only opens and realigns: a fact not there yet is not a fact that ended (closing is for real events).
      if (!mayClose) return
      if (ch && !ch.closed) refused(`encerrar ${id}`, await c.desk.close(id, gone ? 'gone' : fact?.ended ? 'ended' : 'revoked'))
      open.delete(deskId)
      if (gone) seen.delete(deskId)
      return
    }
    if (!desk) return // no map yet: the desk's name is not known
    if (!ch || ch.closed) {
      const r = await c.desk.open(deskId, { name: ch?.name ?? deskRoomName(desk.name, c.store.openNames()), title: desk.name, owner, panes: agentPanes(desk) })
      if (refused(`abrir ${id}`, r)) return
      open.add(deskId)
    } else {
      open.add(deskId)
      if (ch.title !== desk.name) refused(`título ${id}`, await c.desk.retitle(id, desk.name))
      if (ownerMoved(ch, fact!)) refused(`owner ${id}`, await c.desk.setOwner(id, owner))
    }
    await judgeName(c, deskId, desk)
    await followPanes(c, deskId, desk)
  }

  /**
   * A desk channel from before `nameBy`, open, is looked at once, the first time its desk is followed: its room is the
   * automatic one only when nobody changed it (its first line says it was born with this name) and it is still the plain slug
   * of the desk's name (`atrium`, `atrium-2`). Then it takes the desk room (`atrium-desk`) and the members are told; anything
   * else is marked `hand` and never touched. Both leave `nameBy` set, so this runs once per channel and a restart repeats nothing.
   * A closed channel is left as it is until its desk reopens it. Cost: one read of the first line, once, and nothing after.
   */
  async function judgeName(c: Channels, deskId: string, desk: DeskMapDesk): Promise<void> {
    const id = deskChannelId(deskId)
    const ch = c.store.get(id)
    if (!ch || ch.closed || ch.nameBy !== undefined) return
    const [first] = await c.store.peek(id, 1, 1)
    const born = first?.seq === 1 ? bornRoomOf(first.body) : undefined
    if (born !== ch.name || !isPlainDeskRoomName(ch.name, desk.name)) {
      refused(`nome ${id}`, await c.desk.keepName(id))
      return
    }
    refused(`nome ${id}`, await c.desk.autoName(id, deskRoomName(desk.name, c.store.openNames())))
  }

  /**
   * The members follow the desk's panes. A pane that left the desk (against the last panes followed) leaves the channel if
   * the desk brought it and out of `removed`; one in the desk joins unless removed. Without a last look (tetherd started),
   * the desk's panes are only recorded and nobody leaves: a member by the desk outside it may be an old owner, which stays.
   * Accepted: a pane that left the desk while the tetherd was down stays a member until someone takes it out.
   */
  async function followPanes(c: Channels, deskId: string, desk: DeskMapDesk): Promise<void> {
    const id = deskChannelId(deskId)
    const ch = c.store.get(id)
    if (!ch || ch.closed) return
    const inDesk = new Set(desk.panes.filter((p) => p.type === 'terminal').map((p) => p.id))
    const prev = seen.get(deskId)
    const left = new Set(prev ? [...prev].filter((a) => !inDesk.has(a)) : [])
    for (const a of ch.removed ?? []) if (!inDesk.has(a)) left.add(a)
    for (const a of left) refused(`saída de ${a} de ${id}`, await c.desk.exit(id, a))
    for (const a of agentPanes(desk)) if (joinsByDesk(ch, a)) refused(`entrada de ${a} em ${id}`, await c.desk.enter(id, a))
    seen.set(deskId, inDesk)
  }

  /** The desks to look at: those with an open desk channel and those with an owner. */
  const watched = (): Set<string> => new Set([...open, ...feed.all().map((f) => f.deskId)])
  function pass(): void {
    for (const deskId of watched()) run(`mesa ${deskId}`, (c) => follow(c, deskId))
  }
  /** The first pass after the feed is active: open and realign only, then closing is on. */
  function startPass(): void {
    for (const deskId of watched()) run(`mesa ${deskId}`, (c) => follow(c, deskId, false))
    run('partida', async () => { started = true })
  }
  /** for-agents on again (a fresh `ready`): once it published, one pass reconciles. */
  function activation(): void {
    if (!feed.active || feed.ready === passed) return
    passed = feed.ready
    void passed.then(started ? pass : startPass)
  }

  void Promise.all([ready, api.desks.ready]).then(([c]) => {
    if (disposed) return
    live = c
    // Once at the start: the desk channels left open by the last run.
    for (const ch of c.store.channels()) if (isDeskChannel(ch) && !ch.closed) open.add(ch.desk!)
    activation()
  }).catch((e: unknown) => api.log(`canal da mesa: ${(e as Error).message}`))

  return [
    feed.onDidChange((deskId) => {
      if (!live) return
      activation()
      run(`mesa ${deskId}`, (c) => follow(c, deskId, true)) // a change of the feed is a real event
    }),
    // for-agents on again with nothing to publish: no change would come, so its activation starts the pass.
    feed.onDidActivate(() => { if (live) activation() }),
    api.desks.onDidChange(() => {
      if (!live || !feed.active) return
      activation()
      pass()
    }),
    { dispose: () => { disposed = true } },
  ]
}
