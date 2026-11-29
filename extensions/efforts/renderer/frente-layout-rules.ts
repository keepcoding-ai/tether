// The effort pane's layout, pure: three regions (the effort | the channel | the management) measured by the pane's own width.
// The channel is primary: it keeps what is left and never goes under CHANNEL_MIN. The effort's width is free between a rail and
// FRONT_MAX_SHARE of the pane, kept in the pane's params (as the Workbench keeps its state). No DOM.
import { tierOf, type Tier } from '../../regency/renderer/layout-rules.ts'

export type { Tier }

/** The effort's rail: the title written vertically and the status dot. */
export const FRONT_RAIL = 44
/** Under this the effort becomes the rail (a drag that ends there folds it). */
export const FRONT_RAIL_BELOW = 180
/** The effort never takes more than this share of the pane. */
export const FRONT_MAX_SHARE = 0.7
/** The effort's width before the person drags it. */
export const FRONT_DEFAULT = 520
/** The channel never goes under this. */
export const CHANNEL_MIN = 360
/** On the TV the channel keeps a reading width and the width works on the sides. */
export const CHANNEL_READ = 980
/** The management: its default, its limits and its rail of faces. */
export const GEST_DEFAULT = 300
export const GEST_MIN = 240
export const GEST_MAX = 460
export const GEST_RAIL = 48
/** The width of a divider's grip (drawn as a 1 px line). */
export const DIVIDER = 6

export interface FrenteLayout {
  /** The effort's width the person chose (px); FRONT_RAIL when folded to the rail. */
  front: number
  /** The width the effort had before it was folded (reopening the rail goes back to it). */
  frontOpen: number
  /** The management's width (px). */
  gest: number
  /** The management folded to its rail of faces. */
  gestFolded: boolean
}

export const DEFAULT_FRENTE: Readonly<FrenteLayout> = { front: FRONT_DEFAULT, frontOpen: FRONT_DEFAULT, gest: GEST_DEFAULT, gestFolded: false }

const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback

/** Reads the layout from the pane's params (`params.frente`); what is not valid falls to the default. */
export function readFrente(params: unknown): FrenteLayout {
  const f = (params as { frente?: unknown } | null | undefined)?.frente
  const p = (typeof f === 'object' && f !== null ? f : {}) as Record<string, unknown>
  const front = num(p.front, FRONT_RAIL, 4000, DEFAULT_FRENTE.front)
  return {
    front: front < FRONT_RAIL_BELOW ? FRONT_RAIL : front,
    frontOpen: num(p.frontOpen, FRONT_RAIL_BELOW, 4000, DEFAULT_FRENTE.frontOpen),
    gest: num(p.gest, GEST_MIN, GEST_MAX, DEFAULT_FRENTE.gest),
    gestFolded: p.gestFolded === true,
  }
}

/** What the pane writes back to its params (the effort id stays: it names the pane). */
export const frenteParams = (effortId: string, l: FrenteLayout): Record<string, unknown> =>
  ({ effortId, frente: { front: l.front, frontOpen: l.frontOpen, gest: l.gest, gestFolded: l.gestFolded } })

/** Where a region goes in a tier: a column of the pane, its rail, or over the channel on demand. */
export type Place = 'region' | 'rail' | 'over'

export interface FrentePlan {
  tier: Tier
  front: Place
  /** The effort's column width (px) when it is a region or a rail. */
  frontWidth: number
  gest: Place
  /** The management's column width (px) when it is a region or a rail. */
  gestWidth: number
  /** The channel's width (px) as the plan leaves it (what is left). */
  channelWidth: number
}

/** The largest effort a pane of this width allows, beside a management of `gestUsed` px. */
export function frontMax(paneWidth: number, gestUsed: number): number {
  const byShare = Math.floor(paneWidth * FRONT_MAX_SHARE)
  const byChannel = paneWidth - gestUsed - CHANNEL_MIN - 2 * DIVIDER
  return Math.max(FRONT_RAIL, Math.min(byShare, byChannel))
}

/**
 * The width a drag of the effort's divider asks (px from the pane's left edge), clamped: at most `frontMax`, and under
 * FRONT_RAIL_BELOW it is the rail.
 */
export function dragFront(wanted: number, paneWidth: number, gestUsed: number): number {
  const w = Math.min(Math.round(wanted), frontMax(paneWidth, gestUsed))
  return w < FRONT_RAIL_BELOW ? FRONT_RAIL : w
}

/** The width a drag of the management's divider asks (px from the pane's right edge), clamped to its limits and to the channel's floor. */
export function dragGest(wanted: number, paneWidth: number, frontUsed: number): number {
  const room = paneWidth - frontUsed - CHANNEL_MIN - 2 * DIVIDER
  return Math.max(GEST_MIN, Math.min(GEST_MAX, room, Math.round(wanted)))
}

/** Folds the effort to its rail, keeping the width it had. */
export const foldFront = (l: FrenteLayout): FrenteLayout => (l.front <= FRONT_RAIL ? l : { ...l, front: FRONT_RAIL, frontOpen: l.front })
/** Opens the effort's rail back to the width it had. */
export const openFront = (l: FrenteLayout): FrenteLayout => (l.front > FRONT_RAIL ? l : { ...l, front: l.frontOpen })
/** Sets the effort's width from a drag (a width under the rail's cut folds it, remembering the width it had before the drag). */
export function setFront(l: FrenteLayout, width: number): FrenteLayout {
  if (width <= FRONT_RAIL) return l.front <= FRONT_RAIL ? l : { ...l, front: FRONT_RAIL, frontOpen: l.front }
  return { ...l, front: width, frontOpen: width }
}
export const setGest = (l: FrenteLayout, width: number): FrenteLayout => ({ ...l, gest: width })
export const toggleGest = (l: FrenteLayout): FrenteLayout => ({ ...l, gestFolded: !l.gestFolded })

/**
 * How a pane of this width lays the three regions out:
 * - mobile: only the channel (a thin strip on top); the effort and the management come over it, from the side;
 * - tablet: effort | channel, the management over the channel on demand (from its rail of faces);
 * - desktop: the three;
 * - wide: the three, the channel at a reading width and the width working on the sides (the effort takes what the channel leaves).
 * An unmeasured pane (0) reads as desktop.
 */
export function planOf(paneWidth: number, l: FrenteLayout): FrentePlan {
  const w = paneWidth > 0 ? paneWidth : 1366
  const tier = tierOf(w)
  if (tier === 'mobile') return { tier, front: 'over', frontWidth: 0, gest: 'over', gestWidth: 0, channelWidth: w }
  let gest: Place
  let gestWidth: number
  if (tier === 'tablet') { gest = 'rail'; gestWidth = GEST_RAIL }
  else if (l.gestFolded) { gest = 'rail'; gestWidth = GEST_RAIL }
  else { gest = 'region'; gestWidth = Math.max(GEST_MIN, Math.min(l.gest, GEST_MAX, w - FRONT_RAIL - CHANNEL_MIN - 2 * DIVIDER)) }
  let frontWidth = l.front <= FRONT_RAIL ? FRONT_RAIL : Math.min(l.front, frontMax(w, gestWidth))
  if (frontWidth < FRONT_RAIL_BELOW) frontWidth = FRONT_RAIL
  // The TV: the channel stays at a reading width; what it would take past it goes to the effort (never a void in the middle).
  if (tier === 'wide' && frontWidth > FRONT_RAIL) {
    const channel = w - frontWidth - gestWidth - 2 * DIVIDER
    if (channel > CHANNEL_READ) frontWidth = Math.min(w - gestWidth - CHANNEL_READ - 2 * DIVIDER, Math.floor(w * FRONT_MAX_SHARE))
  }
  const front: Place = frontWidth <= FRONT_RAIL ? 'rail' : 'region'
  return { tier, front, frontWidth, gest, gestWidth, channelWidth: w - frontWidth - gestWidth - 2 * DIVIDER }
}
