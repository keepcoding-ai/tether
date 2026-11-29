// Pure rules of the filter bar's tiers: how many filters are on (the badge of the mobile "Filtros" button) and how many pinned
// chips fit before "+N" takes the rest (tablet and desktop).
import type { Filter } from './workbench-rules.ts'

/** The filters the person switched on: owner, status and each label. The decisions pill is the header's, not counted here. */
export function activeFilters(f: Filter): number {
  return (f.owner !== '' ? 1 : 0) + (f.status !== '' ? 1 : 0) + f.labels.length
}

/**
 * How many pinned chips fit in `room` px. All of them when they fit whole; otherwise the most that fit together with the gaps
 * and the "+N" button (`moreW`). Never negative.
 */
export function pinsFit(widths: readonly number[], room: number, gap: number, moreW: number): number {
  const total = widths.reduce((a, w) => a + w, 0) + gap * Math.max(0, widths.length - 1)
  if (total <= room) return widths.length
  let used = moreW
  let n = 0
  for (const w of widths) {
    if (used + gap + w > room) break
    used += gap + w
    n++
  }
  return n
}
