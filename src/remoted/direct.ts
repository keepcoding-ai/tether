// The Diretos the portal holds open at tetherd for the devices (tether de bolso). The for-agents extension counts its readers
// per pipe connection, and the portal has ONE connection for every device: so the portal itself keeps ONE open per
// (device, slot) and sends the matching close exactly once, when the device closes it or the house lets it go (the device's
// last session ended, it locked, lost `direct`, was revoked or forgotten). An open whose answer lands after that (or after the
// device was told `timeout`) is closed at once, and a second open of what the device already holds is balanced by a close:
// the count at tetherd is always the number of (device, slot) pairs held here. No spurious close ever goes, because a close
// of the extension with nothing held would drop every reader of the connection.
//
// A device holds at most DIRECT_OPEN_PER_DEVICE and is never refused one more: when the new one is open, its own used longest
// ago is closed, and the answer names it. One that fails to open lets none go. Its opens in flight have the same ceiling:
// over it the oldest is cancelled.
//
// Cost: two maps over what is held and what is in flight, both within that ceiling per device; nothing per slot of the
// house and no timer. The open and the close go through their own path (`request`), outside the reads' shared ceiling,
// so a busy pipe never leaves a reader at tetherd that nobody will close.
import { DIRECT_OPEN_PER_DEVICE } from '../remote/direct.ts'
import { EXT_READS } from './reach.ts'

/** The pipe request this module sends: exactly an `ext-request` of the two pairs `direct.open` / `direct.close`. */
export type DirectRequestFn = (body: { t: 'ext-request'; ext: string; name: string; args: Record<string, unknown> }) => Promise<{ result?: unknown }>

/** How long the device waits for an open (the reads' own deadline). */
export const DIRECT_OPEN_TIMEOUT_MS = 10_000

export type DirectOpened = { ok: true; answer: unknown; /** The slot let go to make room. */ released?: string } | { ok: false; why: 'timeout' | 'refused' | 'failed' | 'gone'; code?: string }

interface Pending { slotId: string; cancelled: boolean }

export class DirectHolds {
  readonly #request: DirectRequestFn
  readonly #log: (m: string) => void
  readonly #timeoutMs: number
  readonly #bySlot = new Map<string, Set<string>>()
  /** The slots of each device, the one used longest ago first. */
  readonly #byDevice = new Map<string, Set<string>>()
  /** Its opens in flight that are still wanted, oldest first. */
  readonly #pending = new Map<string, Set<Pending>>()
  /** Opens and closes sent to tetherd (tests and the status read them). */
  opens = 0
  closes = 0

  constructor(o: { request: DirectRequestFn; log: (m: string) => void; timeoutMs?: number }) {
    this.#request = o.request
    this.#log = o.log
    this.#timeoutMs = o.timeoutMs ?? DIRECT_OPEN_TIMEOUT_MS
  }

  holds(deviceId: string, slotId: string): boolean { return this.#byDevice.get(deviceId)?.has(slotId) === true }
  /** The devices that hold the slot's Direto open (empty when none). */
  holders(slotId: string): ReadonlySet<string> { return this.#bySlot.get(slotId) ?? EMPTY }
  /** The devices that hold any. */
  devices(): string[] { return [...this.#byDevice.keys()] }
  /** Every (device, slot) held: the readers the portal has at tetherd. */
  get size(): number { let n = 0; for (const s of this.#byDevice.values()) n += s.size; return n }

  /** The device used the slot's Direto: it is now the last to give its place. Nothing when it does not hold it. */
  touch(deviceId: string, slotId: string): void {
    const s = this.#byDevice.get(deviceId)
    if (s?.delete(slotId)) s.add(slotId)
  }

  /** The open is no longer waited for: `cancelled`, it is closed when it lands. */
  #unpend(deviceId: string, p: Pending, cancelled: boolean): void {
    if (cancelled) p.cancelled = true
    const s = this.#pending.get(deviceId)
    if (s?.delete(p) && s.size === 0) this.#pending.delete(deviceId)
  }

  /**
   * Opens the slot's Direto for the device. `still()` is asked when tetherd answers: false (the session ended, the device
   * locked...) closes it at once. The device is answered by the deadline; a late answer is closed when it lands.
   */
  async open(deviceId: string, slotId: string, still: () => boolean): Promise<DirectOpened> {
    this.touch(deviceId, slotId)
    const flying = this.#pending.get(deviceId)
    if (flying && flying.size >= DIRECT_OPEN_PER_DEVICE) for (const oldest of flying) { this.#unpend(deviceId, oldest, true); break }
    const p: Pending = { slotId, cancelled: false }
    const mine = this.#pending.get(deviceId)
    if (mine) mine.add(p)
    else this.#pending.set(deviceId, new Set([p]))
    this.opens++
    const pair = EXT_READS['direct.open']
    const asked = this.#request({ t: 'ext-request', ext: pair.ext, name: pair.name, args: { slot: slotId } })
    // The one place an answered open is kept or closed: in the order tetherd answered, whatever the device was told.
    const settled = asked.then((reply): DirectOpened => {
      this.#unpend(deviceId, p, false)
      if (p.cancelled || !still()) { this.#sendClose(slotId); return { ok: false, why: 'gone' } }
      if (!this.#add(deviceId, slotId)) { this.touch(deviceId, slotId); this.#sendClose(slotId) }
      const released = this.#makeRoom(deviceId)
      return { ok: true, answer: reply.result, ...(released !== undefined ? { released } : {}) }
    }, (e: unknown): DirectOpened => {
      this.#unpend(deviceId, p, false)
      const code = (e as { code?: unknown } | undefined)?.code
      return typeof code === 'string' ? { ok: false, why: 'refused', code } : { ok: false, why: 'failed' }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<DirectOpened>((resolve) => {
      timer = setTimeout(() => { this.#unpend(deviceId, p, true); resolve({ ok: false, why: 'timeout' }) }, this.#timeoutMs)
    })
    try { return await Promise.race([settled, late]) } finally { clearTimeout(timer) }
  }

  /** The device closes the slot's Direto: one close to tetherd when it held it; an open still in flight is closed when it lands. */
  release(deviceId: string, slotId: string): boolean {
    for (const p of [...(this.#pending.get(deviceId) ?? [])]) if (p.slotId === slotId) this.#unpend(deviceId, p, true)
    if (!this.#remove(deviceId, slotId)) return false
    this.#sendClose(slotId)
    return true
  }

  /** Every Direto of the device goes (and every open of it still in flight). How many were held. */
  releaseDevice(deviceId: string): number {
    for (const p of [...(this.#pending.get(deviceId) ?? [])]) this.#unpend(deviceId, p, true)
    const slots = [...(this.#byDevice.get(deviceId) ?? [])]
    for (const slotId of slots) this.release(deviceId, slotId)
    return slots.length
  }

  /** tetherd forgot the slot: its Direto went with it there, so nothing is closed; the holds are forgotten. */
  slotGone(slotId: string): void {
    for (const d of this.#bySlot.get(slotId) ?? []) {
      const s = this.#byDevice.get(d)
      s?.delete(slotId)
      if (s?.size === 0) this.#byDevice.delete(d)
    }
    this.#bySlot.delete(slotId)
  }

  /**
   * Over the ceiling, the device's Direto used longest ago goes. An open of that same slot still in flight stays wanted:
   * tetherd counts both, this close takes one, and the open lands as a new one.
   */
  #makeRoom(deviceId: string): string | undefined {
    const s = this.#byDevice.get(deviceId)
    if (!s || s.size <= DIRECT_OPEN_PER_DEVICE) return undefined
    const [oldest] = s
    this.#remove(deviceId, oldest!)
    this.#sendClose(oldest!)
    return oldest
  }

  #add(deviceId: string, slotId: string): boolean {
    let s = this.#byDevice.get(deviceId)
    if (s?.has(slotId)) return false
    if (!s) { s = new Set(); this.#byDevice.set(deviceId, s) }
    s.add(slotId)
    let h = this.#bySlot.get(slotId)
    if (!h) { h = new Set(); this.#bySlot.set(slotId, h) }
    h.add(deviceId)
    return true
  }

  #remove(deviceId: string, slotId: string): boolean {
    const s = this.#byDevice.get(deviceId)
    if (!s?.delete(slotId)) return false
    if (s.size === 0) this.#byDevice.delete(deviceId)
    const h = this.#bySlot.get(slotId)
    h?.delete(deviceId)
    if (h?.size === 0) this.#bySlot.delete(slotId)
    return true
  }

  #sendClose(slotId: string): void {
    this.closes++
    const pair = EXT_READS['direct.close']
    void this.#request({ t: 'ext-request', ext: pair.ext, name: pair.name, args: { slot: slotId } })
      .catch((e: unknown) => this.#log(`direct.close ${slotId}: ${(e as Error | undefined)?.message ?? String(e)}`))
  }
}

const EMPTY: ReadonlySet<string> = new Set()
