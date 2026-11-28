// Pure geometry of the computer use captures: the default scale of a screenshot and the way back from the image the model
// saw to pixels of the real screen. The executor (executor/executor.ps1, ScaleFor) applies the same scale formula.

/** Longest side, in pixels, of an image handed to the model. */
export const DEFAULT_MAX_SIDE = 1568
/** Largest area, in pixels, of an image handed to the model. */
export const DEFAULT_MAX_PIXELS = 1_150_000
/** Captures a daemon remembers (the oldest is forgotten first). */
export const SHOT_CAP = 64

export interface Point { x: number; y: number }

/** `min(1, max / longest side, sqrt(maxPixels / (w * h)))`; a limit of 0 or less is off. */
export function captureScale(w: number, h: number, max: number = DEFAULT_MAX_SIDE, maxPixels: number = DEFAULT_MAX_PIXELS): number {
  if (!(w > 0) || !(h > 0)) throw new RangeError(`capture size must be positive (${w}x${h})`)
  let s = 1
  if (max > 0) s = Math.min(s, max / Math.max(w, h))
  if (maxPixels > 0) s = Math.min(s, Math.sqrt(maxPixels / (w * h)))
  return s
}

/** Size of the image delivered for a w x h source: each side rounded, never below 1. */
export function captureSize(w: number, h: number, max: number = DEFAULT_MAX_SIDE, maxPixels: number = DEFAULT_MAX_PIXELS): { width: number; height: number; scale: number } {
  const scale = captureScale(w, h, max, maxPixels)
  if (scale >= 1) return { width: w, height: h, scale: 1 }
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), scale }
}

/** Where a capture came from and what was delivered. `origin` is the source's top-left in screen pixels. */
export interface ShotGeometry {
  origin: Point
  /** Size of the captured region in screen pixels. */
  srcWidth: number
  srcHeight: number
  /** Size of the image the model got. */
  width: number
  height: number
  /** The executor's handle of the capture (for the stale-image guard); absent in a geometry computed without a capture. */
  ref?: number
}

export class GeometryError extends Error {}

/** Image-space point to screen pixels, for a capture of the given geometry. The point must lie inside the image. */
export function imageToScreen(g: ShotGeometry, x: number, y: number): Point {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new GeometryError('the point must be finite numbers')
  if (x < 0 || y < 0 || x > g.width || y > g.height) throw new GeometryError(`the point (${x}, ${y}) is outside the ${g.width}x${g.height} image`)
  const px = Math.min(g.srcWidth - 1, Math.round(x * g.srcWidth / g.width))
  const py = Math.min(g.srcHeight - 1, Math.round(y * g.srcHeight / g.height))
  return { x: g.origin.x + px, y: g.origin.y + py }
}

/** The captures the daemon remembers, by id, with a cap. */
export class ShotRegistry {
  private readonly shots = new Map<string, ShotGeometry>()
  private readonly cap: number
  private seq = 0
  constructor(cap: number = SHOT_CAP) { this.cap = Math.max(1, cap) }

  get size(): number { return this.shots.size }

  /** Remembers a capture and returns its id (`s1`, `s2`, ...). */
  add(g: ShotGeometry): string {
    const id = `s${++this.seq}`
    this.shots.set(id, { origin: { ...g.origin }, srcWidth: g.srcWidth, srcHeight: g.srcHeight, width: g.width, height: g.height, ...(g.ref !== undefined ? { ref: g.ref } : {}) })
    while (this.shots.size > this.cap) this.shots.delete(this.shots.keys().next().value as string)
    return id
  }

  get(shotId: string): ShotGeometry | undefined { return this.shots.get(shotId) }

  /** Converts a point of capture `shotId`'s image to screen pixels. */
  toScreen(shotId: string, x: number, y: number): Point {
    const g = this.shots.get(shotId)
    if (!g) throw new GeometryError(`unknown capture "${shotId}" (older than the last ${this.cap}, or never taken): take a new screenshot`)
    return imageToScreen(g, x, y)
  }
}
