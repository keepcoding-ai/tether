// The window's request to hand one recorded fault to an agent (src/daemon/fault-hand.ts). The window names the fault by its
// signature, says where it goes and which report it showed; the text is composed by tetherd from the registry. Pure.
import type { Reply } from '../../src/daemon/protocol.ts'

/** The `ext-request` of the core that hands a fault over. */
export const FAULT_HAND_REQUEST = 'faults:hand'

/**
 * The report the person saw: its digest, and the numbers in it that move while an error repeats. tetherd composes the report
 * from a stored line of the fault with these numbers and sends it only if the digest agrees.
 */
export interface FaultSeen {
  digest: string
  count: number
  first: string
  last: string
}

/** An open agent pane, or a new one born in `desk`. */
export type FaultTarget =
  | { slotId: string }
  | { new: { kind: string; cwd: string; desk: string; profileId?: string } }

/**
 * `queued`: the agent reads it when it can hear (end of its turn, or a new pane once it is up). On a failure nothing is left
 * waiting; `slotId` then names a pane that was opened anyway.
 */
export type FaultHandResult =
  | { ok: true; slotId: string; state: 'sent' | 'queued' }
  | { ok: false; message: string; slotId?: string }

export function faultHandResult(reply: Reply): FaultHandResult {
  if (reply.t === 'error') return { ok: false, message: reply.message }
  return (reply.result as FaultHandResult | undefined) ?? { ok: false, message: 'O tetherd não respondeu à entrega' }
}
