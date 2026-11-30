// The width of the Regency's left column, pure (no DOM): what is shown for the person's choice on a tier and a pane width,
// what a key or the end of a drag does, and the guard of the choice (localStorage, or memory when it fails).
import type { RegencyMode, Tier } from './layout-rules.ts'

export const LEFT_MIN = 200
export const LEFT_MAX = 640
/** How far an arrow moves the divider, in px. */
export const LEFT_STEP = 16
/** How far the pointer goes before a press is a drag, in px (a click's tremble is not one). */
export const LEFT_SLACK = 3

/** The tiers whose left column can be adjusted. */
export type LeftTier = 'desktop' | 'wide'

/** The width of each tier when the person has not chosen (the fallbacks of regency.css). */
export const LEFT_DEFAULT: Readonly<Record<LeftTier, number>> = { desktop: 214, wide: 300 }
/** What the other columns keep: the conversation and the right; on the TV, also the quick view and the rail of "Sistema". */
const RESERVED: Readonly<Record<LeftTier, number>> = { desktop: 480 + 340, wide: 760 + 420 + 380 + 340 }

/** The tier, when its left column can be adjusted in this mode. */
export function leftTierOf(tier: Tier, mode: RegencyMode): LeftTier | undefined {
  return mode === 'manage' && (tier === 'desktop' || tier === 'wide') ? tier : undefined
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))

export interface LeftWidth {
  /** What is drawn now. */
  shown: number
  /** The widest it can be in this pane. */
  max: number
}

/** What is shown for a choice (none: the tier's default). A narrow pane shrinks only this, never the choice. */
export function leftWidthOf(choice: number | undefined, tier: LeftTier, paneWidth: number): LeftWidth {
  const max = clamp(Math.floor(paneWidth - RESERVED[tier]), LEFT_MIN, LEFT_MAX)
  return { shown: clamp(Math.round(choice ?? LEFT_DEFAULT[tier]), LEFT_MIN, max), max }
}

export interface LeftKey { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean }

/** `keep`: the divider's key, but the shown width would not change, so the choice stays (it may be larger than what shows). */
export type LeftKeyStep = { type: 'set'; width: number } | { type: 'clear' } | { type: 'keep' }

/** What a key on the divider does (undefined: not its key). */
export function leftKeyStep(ev: LeftKey, now: LeftWidth): LeftKeyStep | undefined {
  if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return undefined
  let to: number
  switch (ev.key) {
    case 'ArrowLeft': to = now.shown - LEFT_STEP; break
    case 'ArrowRight': to = now.shown + LEFT_STEP; break
    case 'Home': to = LEFT_MIN; break
    case 'End': to = now.max; break
    case 'Enter': return { type: 'clear' }
    default: return undefined
  }
  const width = clamp(to, LEFT_MIN, now.max)
  return width === now.shown ? { type: 'keep' } : { type: 'set', width }
}

/** The press became a drag: it stays one even if the pointer comes back. */
export const leftDragMoved = (moved: boolean, dx: number): boolean => moved || Math.abs(dx) >= LEFT_SLACK

/** The width to keep when the pointer is released; undefined keeps nothing (a click, or a drag that changed nothing shown). */
export function leftDragEnd(moved: boolean, from: number, shown: number): number | undefined {
  return moved && shown !== from ? shown : undefined
}

// ---- the guard of the choice ----

export const LEFT_WIDTH_KEY = 'tether.regency.left-width'

/** What the guard needs of a storage (a `Storage` fits). */
export interface LeftWidthStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface LeftWidthStore {
  /** The person's choice (undefined: none, each tier has its default). */
  get(): number | undefined
  set(width: number): void
  /** Back to the default. */
  clear(): void
}

const localStorageOrNone = (): LeftWidthStorage | undefined => {
  try { return globalThis.localStorage } catch { return undefined }
}

const valid = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(Math.round(v), LEFT_MIN, LEFT_MAX) : undefined

function readChoice(storage: () => LeftWidthStorage | undefined): number | undefined {
  try {
    const raw = storage()?.getItem(LEFT_WIDTH_KEY)
    return typeof raw === 'string' ? valid(JSON.parse(raw)) : undefined
  } catch { return undefined }
}

/**
 * The guard. The storage is asked for only when needed, never at load; with none, or one that fails, the choice lives in
 * memory. Never throws.
 */
export function createLeftWidthStore(storage: () => LeftWidthStorage | undefined = localStorageOrNone): LeftWidthStore {
  let state: { choice: number | undefined } | undefined
  return {
    get: () => (state ??= { choice: readChoice(storage) }).choice,
    set(width) {
      const choice = valid(width)
      if (choice === undefined) return
      state = { choice }
      try { storage()?.setItem(LEFT_WIDTH_KEY, JSON.stringify(choice)) } catch { /* memory only */ }
    },
    clear() {
      state = { choice: undefined }
      try { storage()?.removeItem(LEFT_WIDTH_KEY) } catch { /* memory only */ }
    },
  }
}
