// The photos of browser tabs at the portal (RR6, fio-spec 21): the pace of each device, one photo on its way per tab, and the
// last photo of each device kept in MEMORY for its chunks, never on disk. Memory: at most one photo (SHOT_MAX_BYTES) per
// device that asked one in the last SHOT_KEEP_MS, swept at every use, and a few instants per device for its pace.
import { b64url, randomBytes, toHex, type Bytes } from '../remote/bytes.ts'
import { SHOT_CHUNK_BYTES, SHOT_GAP_MS, SHOT_KEEP_MS, SHOTS_PER_MIN } from '../remote/peek-browser.ts'

const MINUTE_MS = 60_000

export interface ShotsOptions { now?: () => number; gapMs?: number; perMin?: number; keepMs?: number }

interface Kept { id: string; jpeg: Bytes; at: number }

export class ShotKeeper {
  readonly #now: () => number
  readonly #gapMs: number
  readonly #perMin: number
  readonly #keepMs: number
  readonly #asked = new Map<string, number[]>()
  readonly #kept = new Map<string, Kept>()
  readonly #flying = new Set<string>()

  constructor(o: ShotsOptions = {}) {
    this.#now = o.now ?? Date.now
    this.#gapMs = o.gapMs ?? SHOT_GAP_MS
    this.#perMin = o.perMin ?? SHOTS_PER_MIN
    this.#keepMs = o.keepMs ?? SHOT_KEEP_MS
  }

  /**
   * Whether the device may ask a photo now: SHOT_GAP_MS since its last and fewer than SHOTS_PER_MIN in the sliding minute.
   * A refused ask does not count (the device recovers as soon as it waits).
   */
  pace(deviceId: string): boolean {
    const now = this.#now()
    const list = (this.#asked.get(deviceId) ?? []).filter((t) => now - t < MINUTE_MS)
    const last = list[list.length - 1]
    if ((last !== undefined && now - last < this.#gapMs) || list.length >= this.#perMin) { this.#asked.set(deviceId, list); return false }
    list.push(now)
    this.#asked.set(deviceId, list)
    this.#sweep(now)
    return true
  }

  /** One photo on its way per tab, every device together: false when one already is. `land` lets it go. */
  fly(paneId: string): boolean {
    if (this.#flying.has(paneId)) return false
    this.#flying.add(paneId)
    return true
  }
  land(paneId: string): void { this.#flying.delete(paneId) }

  /** Keeps the device's new photo (the one before goes) and gives its id and first chunk. */
  keep(deviceId: string, jpeg: Bytes): { id: string; first: string; more: boolean } {
    const id = toHex(randomBytes(8))
    this.#kept.set(deviceId, { id, jpeg, at: this.#now() })
    return { id, first: b64url(jpeg.subarray(0, SHOT_CHUNK_BYTES)), more: jpeg.length > SHOT_CHUNK_BYTES }
  }

  /** A chunk of the device's kept photo `id` from `offset`, or undefined when that photo is gone (another came, or it aged). */
  part(deviceId: string, id: string, offset: number): string | undefined {
    this.#sweep(this.#now())
    const k = this.#kept.get(deviceId)
    if (!k || k.id !== id || offset >= k.jpeg.length) return undefined
    return b64url(k.jpeg.subarray(offset, offset + SHOT_CHUNK_BYTES))
  }

  /** The device locked: its photo goes (its pace stays, so locking never resets it). */
  drop(deviceId: string): void { this.#kept.delete(deviceId) }

  /** The device was revoked or forgotten: nothing of it stays. */
  forget(deviceId: string): void { this.#kept.delete(deviceId); this.#asked.delete(deviceId) }

  /** How many photos are kept now (a test reads it). */
  get keptCount(): number { return this.#kept.size }

  #sweep(now: number): void {
    for (const [d, k] of this.#kept) if (now - k.at >= this.#keepMs) this.#kept.delete(d)
    for (const [d, list] of this.#asked) if (list.length === 0 || now - list[list.length - 1]! >= MINUTE_MS) this.#asked.delete(d)
  }
}
