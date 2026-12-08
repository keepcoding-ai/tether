// What the context extension's renderer asks its daemon half (extensions/context/daemon.ts) over `ui.daemon.request`. Pure
// types and names, shared by both sides.
import type { ContextAnswer } from '../../src/context/view.ts'
import type { ContextExtras } from '../../src/context/gauge.ts'
import type { ContextComposition } from '../../src/context/composition.ts'

export type { ContextAnswer, ContextExtras, ContextComposition }

/** `{ slotId, rev? }` → HeadReply: the pad's header (the service's gauge, as the tool answers it) and composition. */
export const HEAD_REQUEST = 'head'

export interface HeadRequest { slotId: string; rev?: number }

export type HeadReply =
  | { supported: false }
  | { supported: true; same: true }
  | { supported: true; same?: undefined; context: ContextAnswer; extras?: ContextExtras; composition?: ContextComposition }
