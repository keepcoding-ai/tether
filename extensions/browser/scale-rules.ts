// The screen-scale arithmetic of the embedded browser window (pure; unit-tested). The app speaks in CSS pixels; the child
// window is placed in device pixels, so every number is multiplied by the screen scale (1 = 100%, 1.25 = 125%...) and then
// rounded to whole pixels, the way SetWindowPos wants them.
import type { Rect } from '../../app/main/surface-rules.ts'

/** `rect` in device pixels, still fractional: each of x, y, width and height times `scale`. */
export function scaledRect(rect: Rect, scale: number): Rect {
  return { x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale }
}

/** What the window manager receives: whole pixels, never less than 1 wide or tall. */
export function wholePixels(rect: Rect): Rect {
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) }
}
