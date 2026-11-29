// The ceilings on what a device creates from afar (RR5 M-2): agents and terminals ("+ Novo", extensions/regency/daemon.ts
// Creator) and background processes ("Novo processo", the `remote` client's `proc-start` with a recipe in server.ts). Each
// one is a process of the machine that comes back at every start of tetherd, so a device left unlocked (or a page that is
// not the person's) must not be able to fill the house in minutes. tetherd keeps the rule, never only the portal.
//
// Three ceilings per kind, each refused `too-many`:
// - per device and per hour: what one phone may create in a sliding hour;
// - per house and per hour: every device together, so pairing a second phone does not double it;
// - live in the house: how many of the kind created from afar exist and run (or will run at the next start), read by the
//   caller from what tetherd keeps on disk (a slot's `createdBy`, a process's card), so it holds across restarts.
// The live ceiling holds on waking too (`room`): a slot or a process made from afar, started again from afar (`agents.start`,
// `panes.wake`, `desks.wake`, `closed.reopen`, `procs.start`, `procs.restart` of a stopped one), is refused when the house
// already runs its ceiling, so stopping each one after creating it and waking them all later never passes it. The person
// on the machine and the agents are never held by it: only the `remote` client's requests are counted. A wake or a
// creation let through holds its place until it counts as live by itself (`reserve`, `takeLive`), so acts at once never
// all read the same count and pass together.
// The hourly windows live in memory (a restart of tetherd starts them again; the live ceiling still holds). Memory: one
// list of at most `perDeviceHour` timestamps per device that created in the last hour, and one per kind for the house.

export interface AfarCeiling { perDeviceHour: number; houseHour: number; houseLive: number }

/**
 * The numbers. A person creating from the phone makes a few agents in a sitting; six an hour leaves room for that and for a
 * retry, and stops a loop at the seventh. Twelve an hour for the house: two devices at their own ceiling. Live: sixteen
 * agents or terminals made from afar is already more than a machine runs well side by side (each is a process of the
 * engine with its MCP); processes are servers that hold ports and memory, eight.
 * Desks and channels hold no process, only a place in the layout or a folder on disk: twelve an hour for the house (the
 * portal does not name the device of those acts, so the device's own hour is the house's), and twice the agents' live
 * ceiling standing (32 desks, 32 channels): more than a person arranges from the phone, far from a flooded layout.
 */
export const AFAR_CAPS = {
  slots: { perDeviceHour: 6, houseHour: 12, houseLive: 16 },
  procs: { perDeviceHour: 6, houseHour: 12, houseLive: 8 },
  desks: { perDeviceHour: 12, houseHour: 12, houseLive: 32 },
  channels: { perDeviceHour: 12, houseHour: 12, houseLive: 32 },
} as const satisfies Record<string, AfarCeiling>
export type AfarKind = keyof typeof AFAR_CAPS

export const AFAR_HOUR_MS = 3_600_000

/** A device's id as the portal names it (16 bytes, hex); anything else counts as the one unnamed device. */
const DEVICE_RE = /^[0-9a-f]{32}$/
export const afarDevice = (v: unknown): string => (typeof v === 'string' && DEVICE_RE.test(v) ? v : '?')

/** The extension whose creations are the slots made from afar: the Regency's Creator is its only creation of a slot. */
export const AFAR_SLOT_EXT = 'regency'
const LIVE_STATUS: ReadonlySet<string> = new Set(['running', 'starting', 'queued'])

/** What a slot's state says of its origin and its run, enough to count it. */
export interface AfarSlotLike { createdBy?: { ext: string }; status: string; want?: string }

/** A slot made from afar ("+ Novo" on a device). */
export const slotFromAfar = (s: AfarSlotLike): boolean => s.createdBy?.ext === AFAR_SLOT_EXT
/** A slot made from afar that runs, or will run at the next start of tetherd: what the live ceiling counts. */
export const slotLiveFromAfar = (s: AfarSlotLike): boolean => slotFromAfar(s) && (LIVE_STATUS.has(s.status) || s.want === 'run')

/** Gives back a place held in the live ceiling; a second call does nothing. */
export type Release = () => void
const NOTHING: Release = () => {}

/**
 * The wakes and creations from afar on their way, per kind: let through by the live ceiling and not yet counted as live by
 * themselves (a desk's panes waking in the app, a process between its card and its launch). Every AfarCaps of tetherd shares
 * them, because the house is one: a `desks.wake` at the bridge and a pipe `start` at once see each other. Each hold is
 * released by its caller in a `finally`, so the count only holds what is in flight (at most the live ceiling per kind).
 */
const onTheirWay: Record<AfarKind, number> = { slots: 0, procs: 0, desks: 0, channels: 0 }

function hold(kind: AfarKind, n: number): Release {
  onTheirWay[kind] += n
  let held = true
  return () => {
    if (!held) return
    held = false
    onTheirWay[kind] -= n
  }
}

/** The holds on their way now (tests: every act ended gives its place back). */
export const afarOnTheirWay = (kind: AfarKind): number => onTheirWay[kind]

export class AfarCaps {
  readonly #made = new Map<string, number[]>()
  readonly #now: () => number
  readonly #caps: Record<AfarKind, AfarCeiling>

  constructor(opts: { now?: () => number; caps?: Partial<Record<AfarKind, AfarCeiling>> } = {}) {
    this.#now = opts.now ?? Date.now
    this.#caps = { ...AFAR_CAPS, ...opts.caps }
  }

  /**
   * Takes one creation of `kind` by `device`, or says no: `live` is how many of the kind made from afar exist now. A creation
   * taken counts even when the launch fails afterwards (a failing loop is refused all the same).
   */
  take(kind: AfarKind, device: string, live: number): boolean {
    const c = this.#caps[kind]
    if (live + onTheirWay[kind] >= c.houseLive) return false
    const now = this.#now()
    const mine = this.#recent(`${kind}:${device}`, now)
    const house = this.#recent(`${kind}:*`, now)
    if (mine.length >= c.perDeviceHour || house.length >= c.houseHour) return false
    mine.push(now)
    house.push(now)
    this.#made.set(`${kind}:${device}`, mine)
    this.#made.set(`${kind}:*`, house)
    return true
  }

  /**
   * A creation taken, and its place in the live ceiling held until it runs: `take` and the hold in one step, nothing awaited
   * between. The caller releases the hold once the new one counts as live by itself, or the creation failed (a `finally`).
   */
  takeLive(kind: AfarKind, device: string, live: number): Release | undefined {
    return this.take(kind, device, live) ? hold(kind, 1) : undefined
  }

  /**
   * `n` of `kind` made from afar run again (a wake, not a creation): held at once when `live`, plus every wake and creation
   * on its way, plus `n` stays within the live ceiling; undefined otherwise. The caller releases the hold once the woken
   * ones count as live by themselves, or the act failed or was refused (a `finally`). `n` 0 holds nothing.
   */
  reserve(kind: AfarKind, live: number, n = 1): Release | undefined {
    if (n <= 0) return NOTHING
    if (live + onTheirWay[kind] + n > this.#caps[kind].houseLive) return undefined
    return hold(kind, n)
  }

  /**
   * One of `kind` that runs now and will stop and run again (a restart from afar) keeps a place held meanwhile, without a
   * check: it already counts, and in between no other wake may take its place. Released by the caller in a `finally`.
   */
  keep(kind: AfarKind): Release {
    return hold(kind, 1)
  }

  /**
   * A wake from afar of these slots, held within the live ceiling: the slots not made from afar, or already counted (they run,
   * or will), add nothing; the others must leave room beside the slots made from afar live now and the ones on their way.
   * `all` is read only when it matters (a slot made from afar that is stopped). Undefined: over the ceiling.
   */
  wakeSlots(targets: readonly (AfarSlotLike | undefined)[], all: () => readonly AfarSlotLike[]): Release | undefined {
    const n = targets.filter((s) => s !== undefined && slotFromAfar(s) && !slotLiveFromAfar(s)).length
    return n === 0 ? NOTHING : this.reserve('slots', all().filter(slotLiveFromAfar).length, n)
  }

  /** The creations of a key within the last hour; a key with none is dropped. */
  #recent(key: string, now: number): number[] {
    const kept = (this.#made.get(key) ?? []).filter((t) => now - t < AFAR_HOUR_MS)
    if (kept.length === 0) this.#made.delete(key)
    return kept
  }
}

/**
 * The desks or the channels made from afar that still exist, for their live ceiling. Neither carries a mark of origin on
 * disk (a desk lives in the app's layout, a channel's index has no field for it), so tetherd keeps their ids here, from the
 * answer of each creation, and drops an id once `exists` says it is gone (a closed channel still exists: reopening it adds
 * nothing). Like the hourly windows, it starts again when tetherd restarts. A creation still on its way counts too
 * (`begin` … its end), so two at once never both take the last place. Memory: at most the live ceiling of ids, plus the
 * creations in flight.
 */
export class AfarMade {
  readonly #ids = new Set<string>()
  #pending = 0

  /** How many exist now (the ids `exists` still knows) plus the creations in flight. */
  live(exists: (id: string) => boolean): number {
    for (const id of this.#ids) if (!exists(id)) this.#ids.delete(id)
    return this.#ids.size + this.#pending
  }

  /** A creation starts: it counts until its end is called, with the id it made (none: it made nothing). Ends once. */
  begin(): (id?: string) => void {
    this.#pending++
    let ended = false
    return (id) => {
      if (ended) return
      ended = true
      this.#pending--
      if (id !== undefined) this.#ids.add(id)
    }
  }
}
