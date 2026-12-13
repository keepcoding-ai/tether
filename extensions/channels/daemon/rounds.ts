// The open rounds of the broadcasts (broadcast.ts `Round`), for the whole tether. Only open rounds live here: a closed one is
// written and dropped, read again from its file when asked (`load`). Memory is bounded by the open rounds and their targets:
// the rounds per channel, and one reverse index agent -> its open rounds, so an event about one agent (a delivery, a read, a
// turn starting, a reply) finds its rounds without a scan. A move marks the round dirty; ONE timer for the whole tether writes
// the dirty rounds (and the open lists that changed) and tells the person's clients, never a write or a timer per member.
// Opening and closing write at once (a restart never loses that a round is open, nor reopens a closed one).
import type { AgentId, ChannelId } from '../rules.ts'
import { advance, noteReply, type Round, type RoundClosedBy, type RoundMember, type RoundState } from '../broadcast.ts'
import type { ChannelStore } from './store.ts'
import type { PollClock } from './fanout.ts'

/** How long a moved round waits before it is written and announced (one timer for every round). */
export const ROUND_FLUSH_MS = 1000

const keyOf = (id: ChannelId, seq: number): string => `${id} ${seq}`

export interface RoundBook {
  /** A round opened: memory, its file and the channel's open list, written now. */
  open(id: ChannelId, round: Round): Promise<void>
  /** The open round `seq` of the channel. */
  get(id: ChannelId, seq: number): Round | undefined
  /** The round `seq`, open (memory) or closed (its file). */
  load(id: ChannelId, seq: number): Promise<Round | undefined>
  /** The open rounds of the channel. */
  openOf(id: ChannelId): Round[]
  /** The open rounds that target `agent`, with their channel. */
  ofAgent(agent: AgentId): Array<{ id: ChannelId; round: Round }>
  /** Moves `agent` forward in the open round; whether it moved (then the round is dirty). */
  move(id: ChannelId, seq: number, agent: AgentId, to: RoundState, reply?: number): boolean
  /**
   * Sets the waves' fields of `agent` in the open round (`undefined` clears one); whether the round has it (then it is dirty).
   * Not a move: the counters stay.
   */
  mark(id: ChannelId, seq: number, agent: AgentId, patch: WavePatch): boolean
  /** Closes the open round: written now, out of memory and of the open list. Undefined when it was not open. */
  close(id: ChannelId, seq: number, by: RoundClosedBy): Promise<Round | undefined>
  /** The nearest deadline among the open rounds of every channel (ms), undefined when none. */
  nextDeadline(): number | undefined
  /** Reads the open rounds of these channels from their files (at start). */
  restore(ids: readonly ChannelId[]): Promise<void>
  /** Writes what is dirty now. */
  flush(): Promise<void>
  dispose(): void
}

/** The fields of a round's target the waves write (broadcast.ts RoundMember). */
export type WavePatch = { [K in 'prev' | 'woke' | 'wake' | 'why']?: RoundMember[K] | undefined }

export function createRoundBook(store: Pick<ChannelStore, 'readRound' | 'writeRound' | 'readOpenRounds' | 'writeOpenRounds'>, opts: {
  clock: PollClock
  now: () => string
  log: (m: string) => void
  /** A round moved or closed: the person's clients learn it (counters only). */
  changed?: (id: ChannelId, round: Round) => void
}): RoundBook {
  const rounds = new Map<ChannelId, Map<number, Round>>()
  const byAgent = new Map<AgentId, Set<string>>()
  const dirty = new Map<string, { id: ChannelId; round: Round }>()
  let timer: unknown
  let disposed = false
  let writing: Promise<void> = Promise.resolve()
  /** One write at a time, in order: a round's later state never lands before an earlier one. */
  const serial = (fn: () => Promise<void>): Promise<void> => {
    const run = writing.then(fn)
    writing = run.catch((e: unknown) => opts.log(`canais: rodadas: ${(e as Error).message}`))
    return run
  }

  const keep = (id: ChannelId, round: Round): void => {
    let per = rounds.get(id)
    if (!per) rounds.set(id, (per = new Map()))
    per.set(round.seq, round)
    const key = keyOf(id, round.seq)
    for (const agent of Object.keys(round.members)) {
      let set = byAgent.get(agent)
      if (!set) byAgent.set(agent, (set = new Set()))
      set.add(key)
    }
  }
  const drop = (id: ChannelId, round: Round): void => {
    const per = rounds.get(id)
    per?.delete(round.seq)
    if (per?.size === 0) rounds.delete(id)
    const key = keyOf(id, round.seq)
    dirty.delete(key)
    for (const agent of Object.keys(round.members)) {
      const set = byAgent.get(agent)
      set?.delete(key)
      if (set?.size === 0) byAgent.delete(agent)
    }
  }
  const openSeqs = (id: ChannelId): number[] => [...(rounds.get(id)?.keys() ?? [])]

  function arm(): void {
    if (disposed || timer !== undefined) return
    timer = opts.clock.set(() => {
      timer = undefined
      void book.flush()
    }, ROUND_FLUSH_MS)
  }

  const book: RoundBook = {
    async open(id, round) {
      keep(id, round)
      await serial(async () => {
        await store.writeRound(id, round)
        await store.writeOpenRounds(id, openSeqs(id))
      })
      opts.changed?.(id, round)
    },

    get: (id, seq) => rounds.get(id)?.get(seq),

    async load(id, seq) {
      return rounds.get(id)?.get(seq) ?? store.readRound(id, seq)
    },

    openOf: (id) => [...(rounds.get(id)?.values() ?? [])],

    ofAgent(agent) {
      const out: Array<{ id: ChannelId; round: Round }> = []
      for (const key of byAgent.get(agent) ?? []) {
        const sp = key.lastIndexOf(' ')
        const id = key.slice(0, sp)
        const round = rounds.get(id)?.get(Number(key.slice(sp + 1)))
        if (round) out.push({ id, round })
      }
      return out
    },

    move(id, seq, agent, to, reply) {
      const round = rounds.get(id)?.get(seq)
      if (!round) return false
      if (reply !== undefined) noteReply(round, agent, reply)
      const moved = advance(round, agent, to, opts.now())
      if (moved || reply !== undefined) {
        dirty.set(keyOf(id, seq), { id, round })
        arm()
      }
      return moved
    },

    mark(id, seq, agent, patch) {
      const round = rounds.get(id)?.get(seq)
      const m = round && Object.hasOwn(round.members, agent) ? round.members[agent]! : undefined
      if (!round || !m) return false
      const rec = m as unknown as Record<string, unknown>
      for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete rec[k]; else rec[k] = v }
      dirty.set(keyOf(id, seq), { id, round })
      arm()
      return true
    },

    async close(id, seq, by) {
      const round = rounds.get(id)?.get(seq)
      if (!round) return undefined
      round.closed = { at: opts.now(), by }
      drop(id, round)
      await serial(async () => {
        await store.writeRound(id, round)
        await store.writeOpenRounds(id, openSeqs(id))
      })
      opts.changed?.(id, round)
      return round
    },

    nextDeadline() {
      let at: number | undefined
      for (const per of rounds.values()) for (const r of per.values()) {
        const t = Date.parse(r.closesAt)
        if (Number.isFinite(t) && (at === undefined || t < at)) at = t
      }
      return at
    },

    async restore(ids) {
      for (const id of ids) {
        for (const seq of await store.readOpenRounds(id)) {
          const round = await store.readRound(id, seq)
          if (round && !round.closed) keep(id, round)
        }
      }
    },

    flush() {
      if (timer !== undefined) { opts.clock.clear(timer); timer = undefined }
      const batch = [...dirty.values()]
      dirty.clear()
      if (batch.length === 0) return writing
      for (const { id, round } of batch) opts.changed?.(id, round)
      return serial(async () => { for (const { id, round } of batch) await store.writeRound(id, round) })
    },

    dispose() {
      disposed = true
      if (timer !== undefined) opts.clock.clear(timer)
      timer = undefined
      rounds.clear()
      byAgent.clear()
      dirty.clear()
    },
  }
  return book
}
