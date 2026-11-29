// The photos of browser tabs at the portal (RR6, fio-spec 21): the pace of each device, one photo on its way per tab, and the
// last photo of each device kept in MEMORY for its chunks, never on disk. Memory: at most one photo (SHOT_MAX_BYTES) per
// device that asked one in the last SHOT_KEEP_MS, swept at every use, and a few instants per device for its pace.
import { b64url, randomBytes, toHex, type Bytes } from '../remote/bytes.ts'
import { SHOT_CHUNK_BYTES, SHOT_GAP_MS, SHOT_KEEP_MS, SHOTS_PER_MIN } from '../remote/peek-browser.ts'

const MINUTE_MS = 60_000

/** The house ceilings, every device together: photos on their way at once, and photos accepted in a sliding minute. */
export const SHOT_HOUSE_FLYING = 2
export const SHOT_HOUSE_PER_MIN = 60

export interface ShotsOptions {
  now?: () => number; gapMs?: number; perMin?: number; keepMs?: number
  houseFlying?: number; housePerMin?: number
}

interface Kept { id: string; jpeg: Bytes; at: number }

export class ShotKeeper {
  readonly #now: () => number
  readonly #gapMs: number
  readonly #perMin: number
  readonly #keepMs: number
  readonly #asked = new Map<string, number[]>()
  readonly #kept = new Map<string, Kept>()
  /** Tab -> the device whose photo of it is on its way ('' for `fly`, which knows no device). */
  readonly #flying = new Map<string, string>()
  readonly #houseFlying: number
  readonly #housePerMin: number
  /** Instants of the photos the house accepted in the last minute (never more than #housePerMin: a refusal is not stored). */
  #houseAsked: number[] = []

  constructor(o: ShotsOptions = {}) {
    this.#houseFlying = o.houseFlying ?? SHOT_HOUSE_FLYING
    this.#housePerMin = o.housePerMin ?? SHOT_HOUSE_PER_MIN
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
    this.#flying.set(paneId, '')
    return true
  }
  /** The device's photo of the tab landed: only that photo's own slot is freed, never another device's on the same tab. */
  land(paneId: string, deviceId = ''): void {
    if (this.#flying.get(paneId) === deviceId) this.#flying.delete(paneId)
  }

  /**
   * After the device's pace: the tab's own photo and the house ceilings together (at most SHOT_HOUSE_FLYING on their way and
   * SHOT_HOUSE_PER_MIN accepted in the sliding minute, every device summed). Undefined when accepted (the photo is now on its
   * way: `land` it); otherwise the refusal, `busy` or `slow-down`. A refused ask neither flies nor counts. One device has at
   * most one photo on its way (any tab), so the house's slots are never all one device's.
   */
  admit(paneId: string, deviceId: string): 'busy' | 'slow-down' | undefined {
    if (this.#flying.has(paneId) || this.#flying.size >= this.#houseFlying) return 'busy'
    for (const d of this.#flying.values()) if (d === deviceId) return 'busy'
    const now = this.#now()
    this.#houseAsked = this.#houseAsked.filter((t) => now - t < MINUTE_MS)
    if (this.#houseAsked.length >= this.#housePerMin) return 'slow-down'
    this.#houseAsked.push(now)
    this.#flying.set(paneId, deviceId)
    return undefined
  }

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

  /** The device locked or lost a photo scope: its kept photo goes (its pace stays; a photo still on its way keeps its slot until `land`). */
  drop(deviceId: string): void { this.#kept.delete(deviceId) }

  /** The device was revoked or forgotten: nothing of it stays. */
  forget(deviceId: string): void { this.#kept.delete(deviceId); this.#asked.delete(deviceId); this.#unfly(deviceId) }

  /** A forgotten device holds no slot; its late `land` finds the tab free or another device's and changes nothing. */
  #unfly(deviceId: string): void {
    for (const [p, d] of this.#flying) if (d === deviceId) this.#flying.delete(p)
  }

  /** How many photos are kept now (a test reads it). */
  get keptCount(): number { return this.#kept.size }

  #sweep(now: number): void {
    for (const [d, k] of this.#kept) if (now - k.at >= this.#keepMs) this.#kept.delete(d)
    for (const [d, list] of this.#asked) if (list.length === 0 || now - list[list.length - 1]! >= MINUTE_MS) this.#asked.delete(d)
  }
}
