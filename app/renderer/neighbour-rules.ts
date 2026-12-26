// Which pane is next to another in a direction, by the boxes they have on the desk. Pure: main.ts measures the boxes.
import type { Direction } from './create.ts'

export interface Box { left: number; top: number; width: number; height: number }

/** The nearest of `pool` on that side of `from`; one with no size (hidden by a maximized frame) does not count. */
export function neighbourIn<T>(from: Box, pool: readonly { item: T; box: Box }[], direction: Direction): T | undefined {
  const ax = from.left + from.width / 2, ay = from.top + from.height / 2
  let best: { item: T; score: number } | undefined
  for (const { item, box } of pool) {
    if (box.width === 0 || box.height === 0) continue
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2
    const primary = direction === 'right' ? cx - ax : direction === 'left' ? ax - cx : direction === 'below' ? cy - ay : ay - cy
    if (primary <= 1) continue
    const secondary = direction === 'right' || direction === 'left' ? Math.abs(cy - ay) : Math.abs(cx - ax)
    const score = primary + secondary * 0.3
    if (!best || score < best.score) best = { item, score }
  }
  return best?.item
}
