// What a panel's status bar shows, as one comparable key (unit-tested, no DOM). A write of the same value still queues a
// MutationObserver record, and the daemon sends `state` for a slot about every 30 s (memory) and on every busy toggle, so
// the panel draws its header only when this key changes (same idea as TabLife.key in pane-tab-rules.ts).
import type { SlotState } from '../../src/daemon/protocol.ts'
import { rondaLabel, rondaTooltip } from './ronda-rules.ts'

/** What the header reads besides the slot itself: the host's answers and the derived values of `render()`. */
export interface HeaderFacts {
  status: string
  attentionLevel: string | undefined
  attentionLines: readonly string[]
  /** The routed attention (owner's mark) the bell wears instead, when there is one. */
  routed: { hue: number; tooltip: string } | undefined
  suspended: boolean
  asleep: boolean
}

/** Every slot field the status bar reads: any other field (memoryMB, afar, idleSince...) leaves the header as it is. */
/** `now` feeds the ronda's countdown text: the key moves when the minute shown moves. */
export function headerKey(s: SlotState, f: HeaderFacts, now = Date.now()): string {
  return JSON.stringify([
    s.kind, s.profileName, s.profileId, s.unsafe, s.cwd, s.restarting,
    s.ronda && [rondaLabel(s.ronda), rondaTooltip(s.ronda, now), !!s.ronda.due], s.ronda ? s.turn : undefined,
    f.status, f.attentionLevel, f.attentionLines, f.routed, f.suspended, f.asleep,
  ])
}
