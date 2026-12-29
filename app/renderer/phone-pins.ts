// Which pads stand in the second bar of the narrow window (phone-bars.ts), as pure rules: five fixed places on each side, a hole
// stays a hole. They are this device's own: a screen afar keeps them with its arrangement of the desks, the app in its window's
// storage; the order of the PC's side bars is never read back from here.
import type { AfarStore } from '../shared/api.ts'
import type { Side } from './sidebar-rules.ts'

export const PIN_SLOTS = 5

/** The pad of a place; its name and icon as last seen, for when it is not offered here. */
export interface Pin { id: string; title: string; icon: string; short?: string }
export type PinRow = readonly (Pin | null)[]
/** A side the person never changed is not here: it shows the side's first pads. */
export type PhonePins = Partial<Record<Side, PinRow>>

const MAX_TEXT = 200
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isText = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= MAX_TEXT

/** What fits under an icon of the bar at 360 px. */
const BAR_LETTERS = 9
/** The pad's name in the bar: its short one, else as many whole words of the title as fit. Never with "…". */
export function barName(pin: Pin): string {
  const said = pin.short ?? pin.title
  if (said.length <= BAR_LETTERS) return said
  const words = said.slice(0, BAR_LETTERS + 1)
  const end = words.lastIndexOf(' ')
  return end > 0 ? words.slice(0, end) : said.slice(0, BAR_LETTERS)
}

/** The pins as kept, whoever wrote them: always five places a side, each pad once. */
export function readPins(raw: unknown): PhonePins {
  const out: PhonePins = {}
  if (!isRecord(raw)) return out
  for (const side of ['left', 'right'] as const) {
    const row = raw[side]
    if (!Array.isArray(row)) continue
    const seen = new Set<string>()
    out[side] = Array.from({ length: PIN_SLOTS }, (_, i): Pin | null => {
      const p: unknown = row[i]
      if (!isRecord(p) || !isText(p.id) || !isText(p.title) || !isText(p.icon) || seen.has(p.id)) return null
      seen.add(p.id)
      return { id: p.id, title: p.title, icon: p.icon, ...(isText(p.short) ? { short: p.short } : {}) }
    })
  }
  return out
}

/** The places of a side: the kept ones, else its first pads in order. */
export function pinRow(pins: PhonePins, side: Side, pads: readonly Pin[]): PinRow {
  const kept = pins[side]
  if (kept) return kept.map(p => (p ? pads.find(x => x.id === p.id) ?? p : null))
  return Array.from({ length: PIN_SLOTS }, (_, i) => pads[i] ?? null)
}

/** Takes the pad out, leaving its place empty, or puts it in the first empty one; the same row when there is none. */
export function flipPin(row: PinRow, pad: Pin): PinRow {
  const at = row.findIndex(p => p?.id === pad.id)
  if (at >= 0) return row.map((p, i) => (i === at ? null : p))
  const free = row.indexOf(null)
  return free < 0 ? row : row.map((p, i) => (i === free ? { ...pad } : p))
}

/** Two places trade what they hold; the others stay. */
export function swapPins(row: PinRow, from: number, to: number): PinRow {
  if (from === to || row[from] === undefined || row[to] === undefined) return row
  return row.map((p, i) => (i === from ? row[to]! : i === to ? row[from]! : p))
}

export interface PinStore { load(): Promise<unknown>; save(pins: PhonePins): void }

/** The app's window: its own storage. */
export function windowPins(storage: Pick<Storage, 'getItem' | 'setItem'>): PinStore {
  const KEY = 'tether.phone-pins'
  return {
    load: async () => { try { return JSON.parse(storage.getItem(KEY) ?? 'null') as unknown } catch { return undefined } },
    save: pins => { try { storage.setItem(KEY, JSON.stringify(pins)) } catch { /* storage unavailable: kept for the session */ } },
  }
}

/**
 * A screen afar: the pins go in the record the device keeps its arrangement in. `store` is that same store, for the arrangement's
 * own reader and writer (afar.ts), which know nothing of the pins.
 */
export function afarPins(device: AfarStore): { store: AfarStore; pins: PinStore } {
  const PINS = 'phonePins'
  let read: Promise<void> | undefined
  let kept: Record<string, unknown> = {}
  const load = (): Promise<void> => read ??= device.loadArrangement().then(raw => { if (isRecord(raw)) kept = raw }, (e: unknown) => { read = undefined; throw e })
  /** What was kept is read first: what the change does not say stays. */
  const write = async (next: () => Record<string, unknown>): Promise<void> => {
    await load().catch(() => undefined)
    kept = next()
    await device.saveArrangement(kept)
  }
  return {
    store: {
      loadArrangement: async () => { await load(); return kept },
      saveArrangement: a => write(() => ({ ...(isRecord(a) ? a : {}), ...(kept[PINS] === undefined ? {} : { [PINS]: kept[PINS] }) })),
    },
    pins: {
      load: async () => { await load().catch(() => undefined); return kept[PINS] },
      save: pins => { write(() => ({ ...kept, [PINS]: pins })).catch((e: unknown) => { console.warn(`as pranchetas da barra não foram guardadas: ${(e as Error).message}`) }) },
    },
  }
}
