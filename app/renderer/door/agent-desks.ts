// The app's way to ask tetherd where what an agent opens is born (`place-for-agent`) and to tell it once something was
// (`agent-opened`). A daemon that does not answer in time, refuses or is not there is "no answer": the caller does what it did before.
import type { Reply } from '../../../src/daemon/protocol.ts'
import type { RequestBody } from '../../shared/api.ts'
import type { AgentPlacement } from './agent-birth-rules.ts'

type Ask = (body: RequestBody) => Promise<Reply>

/** How long a path waits for the daemon before it does what it did before. */
export const PLACE_TIMEOUT_MS = 1500

export class AgentDesks {
  private readonly ask: Ask
  private readonly timeoutMs: number
  constructor(ask: Ask, timeoutMs = PLACE_TIMEOUT_MS) { this.ask = ask; this.timeoutMs = timeoutMs }

  /** The desk and why for what `slotId` opens; `undefined` when the daemon says none, errs or is late. */
  async placeForAgent(slotId: string): Promise<AgentPlacement | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<undefined>(ok => { timer = setTimeout(() => ok(undefined), this.timeoutMs) })
      const reply = await Promise.race([this.ask({ t: 'place-for-agent', slotId }), late])
      if (!reply || reply.t !== 'ok' || !reply.placement) return undefined
      return { deskId: reply.placement.deskId, why: reply.placement.why }
    } catch { return undefined } finally { clearTimeout(timer) }
  }

  /** What the agent asked was born in the desk: tetherd remembers it as the agent's last desk used. Never throws. */
  agentOpened(slotId: string, deskId: string): void {
    void this.ask({ t: 'agent-opened', slotId, deskId }).catch(() => undefined)
  }
}
