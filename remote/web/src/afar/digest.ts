// The digest of the house on this device (src/remote/afar/digest.ts): asked once when a session comes, whole the first time and
// by its marks after, and kept by its events. From it come the marks of the channels and the bell, before and without the lists.
// A house of before does not know it: then `rooms` says so, and whoever asks reads as it always did.
import { DigestView, roomCalls, type DigestAgent, type DigestAnswer, type DigestEvent, type DigestRoom } from '../../../../src/remote/afar/digest.ts'
import { Away, Refused, type AfarWire } from './kinds.ts'

export interface HouseDigest {
  /** The session is there: what changed while it was not is asked. */
  up(): void
  /** The session went. What is held stays, with its marks. */
  down(): void
  event(body: Record<string, unknown>): void
  /**
   * The channels with something new, all of them; undefined: this house, or this device's scopes, do not give them so. Throws
   * Refused('busy') while the house is late with them: what the screen shows stands, and `onRooms` says when they come.
   */
  rooms(): Promise<ReadonlyMap<string, DigestRoom> | undefined>
  /** The house said, in this session, that nothing in the channel asks the person nor waits for her vote. */
  quiet(channel: string): boolean
  /** How many agents wait for the person and how many channels call her; a half that did not come is absent. */
  waiting(): { agents?: number; rooms?: number }
  /** The channels came, or changed. */
  onRooms(listener: () => void): void
  /** Who needs the person came, or changed. `whole`: whoever is not there needs nothing. */
  onAgents(listener: (rows: ReadonlyMap<string, DigestAgent>, whole: boolean) => void): void
}

/** A page of 16 KiB each: a house that never ends its list does not hold the screen. */
const PAGES_MAX = 64

export function houseDigest(wire: AfarWire): HouseDigest {
  const view = new DigestView()
  const roomsHear: (() => void)[] = [], agentsHear: ((rows: ReadonlyMap<string, DigestAgent>, whole: boolean) => void)[] = []
  /** Counts the sessions: what one of before answers says nothing of this one. */
  let life = 0
  let live = false
  /** What this session's house said of the channels: `no`, it does not give them so. */
  let state: 'asked' | 'late' | 'here' | 'no' = 'asked'
  /** This session's house does not know the digest, or refused it. */
  let none = false
  let flight: Promise<void> | undefined
  /** Something was missed while a read was on its way. */
  let again = false
  /** The last read waited for an answer that did not come. */
  let slow = false

  const tellRooms = (): void => { for (const l of roomsHear) l() }
  const tellAgents = (): void => { for (const l of agentsHear) l(view.agents.rows, view.agents.next === undefined) }

  const fill = async (mine: number): Promise<void> => {
    do {
      again = false
      let got = await wire.call('digest.read', view.ask()) as DigestAnswer
      if (mine !== life) return
      again = view.answer(got)
      tellAgents()
      if (got.rooms && 'late' in got.rooms) {
        // The agents did not wait for the channels; asked alone, these are answered as soon as the house has them.
        got = await wire.call('digest.read', { rooms: view.rooms.mark ?? '' }) as DigestAnswer
        if (mine !== life) return
        again = view.answer(got) || again
      }
      if (!got.rooms) { state = 'no'; continue }
      if ('late' in got.rooms) { state = 'late'; continue }
      // Those that call the person came first; the screen counts the others too.
      for (let i = 0; i < PAGES_MAX; i++) {
        const body = view.more('rooms')
        if (!body) break
        const page = await wire.call('digest.read', body) as DigestAnswer
        if (mine !== life) return
        view.answer(page)
        // A place the house no longer knows: it answered from the start.
        if (view.rooms.next === body.rooms) break
      }
      state = 'here'
      tellRooms()
    } while (again)
  }
  const read = (): Promise<void> => {
    if (flight) { again = true; return flight }
    const mine = life, from = Date.now()
    const job: Promise<void> = fill(mine).catch((e: unknown) => {
      if (mine !== life) return
      if (e instanceof Refused) { none = true; return }
      if (!(e instanceof Away)) throw e
      // Not in time: what is held stands, and it is asked again. One that came back at once had no house to go to: whoever needs it asks.
      state = 'late'
      slow = Date.now() - from > 1_000
      if (!slow) state = 'asked'
    }).finally(() => { if (flight === job) { flight = undefined; if (slow) { slow = false; void read() } } })
    return (flight = job)
  }

  return {
    up() { life++; live = true; none = false; again = false; state = 'asked'; flight = undefined; void read() },
    down() { life++; live = false; flight = undefined; state = 'asked' },
    event(body) {
      if (!live || none) return
      const e = body as DigestEvent
      if (view.event(e)) { void read(); return }
      if (e.agents) tellAgents()
      if (e.rooms && state === 'here') tellRooms()
    },
    async rooms() {
      if (!live) throw new Away()
      const mine = life
      if (!none && (flight || state === 'asked')) await (flight ?? read())
      if (mine !== life) throw new Away()
      if (none || state === 'no') return undefined
      if (state === 'late') throw new Refused('busy')
      return view.rooms.rows
    },
    quiet(channel) {
      if (!live || none || flight || state !== 'here' || view.rooms.next !== undefined) return false
      const r = view.rooms.rows.get(channel)
      return !r || (r.asks === undefined && r.owed === undefined)
    },
    waiting() {
      const { agents, rooms } = view
      // With more rows than the first page brought, the house's own total. An agent with a question alone is left to the lists, as the bell does.
      const count = <T>(rows: Iterable<T>, is: (r: T) => boolean): number => { let n = 0; for (const r of rows) if (is(r)) n++; return n }
      return {
        ...(agents.mark === undefined ? {} : { agents: agents.next === undefined ? count(agents.rows.values(), (a) => a.state === 'waiting' && a.asks === undefined) : agents.totals.waiting ?? 0 }),
        ...(rooms.mark === undefined ? {} : { rooms: rooms.next === undefined ? count(rooms.rows.values(), roomCalls) : rooms.totals.calls ?? 0 }),
      }
    },
    onRooms(l) { roomsHear.push(l) },
    onAgents(l) { agentsHear.push(l) },
  }
}
