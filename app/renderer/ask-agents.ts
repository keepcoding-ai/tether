// The agents' notices and questions on the corner card: the daemon's queue (src/daemon/ask.ts) sends the open items as
// `ask:items` (under the core's own name, `core`) on every change, and the app reads them once more on every connection.
// Each list is reconciled with the carousel (ask-card.ts): new ids come in, gone ones leave. The agent's identity is drawn
// from its slot here, never from what the item says; a click on it opens the agent's pane. What the person (or the card's
// clock) does with an agent's item goes back as `ask:answer`. The tether's own toasts never pass here. Costs nothing at rest:
// one listener and one set of open ids, bounded by the queue.
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'
import { ASK_ANSWER_REQUEST, ASK_ITEMS_EVENT, type AskIdentityInput, type AskItem, type AskItemsEvent, type AskWireItem } from '../shared/ask-rules.ts'
import type { AskCarousel } from './ask-card.ts'
import { ExtRequestError, type ExtDaemon } from './door/ext-requests.ts'

/** The owner the daemon's queue answers and emits under. */
export const ASK_OWNER = 'core'

export interface AgentAsksDeps {
  daemon: ExtDaemon
  carousel: AskCarousel
  /** The agent's identity, from its slot. */
  identityOf(slotId: string): AskIdentityInput
  /** Opens the agent's pane, wherever it lives. */
  openAgent(slotId: string): void
}

/** The carousel's item of a queue item: its agent drawn from the slot. */
export function cardItemOf(wire: AskWireItem, identity: AskIdentityInput): AskItem {
  const { slotId, ...rest } = wire
  return { ...rest, agent: { identity, slotId } }
}

/** A door without the ask queue answers `unknown-request`: that means no open items, not a failure. */
function isUnknownRequest(e: unknown): boolean {
  return e instanceof ExtRequestError && e.code === 'unknown-request'
}

export function wireAgentAsks(deps: AgentAsksDeps): IDisposable {
  const { daemon, carousel } = deps
  /** The ids of the agents' items on the card now. */
  const open = new Set<string>()
  let disposed = false

  const apply = (event: AskItemsEvent | undefined): void => {
    if (disposed || !event || !Array.isArray(event.items)) return
    const now = new Set<string>()
    for (const wire of event.items) {
      now.add(wire.id)
      if (open.has(wire.id)) continue
      open.add(wire.id)
      carousel.add(cardItemOf(wire, deps.identityOf(wire.slotId)))
    }
    for (const id of [...open]) if (!now.has(id)) { open.delete(id); carousel.remove(id) }
  }

  const read = (): void => {
    daemon.request<AskItemsEvent>(ASK_ITEMS_EVENT).then(apply, (e: unknown) => { if (!isUnknownRequest(e)) console.error('ask:items:', e) })
  }

  carousel.setOpenAgent(slotId => deps.openAgent(slotId))
  const subs: IDisposable[] = [
    daemon.onEvent<AskItemsEvent>(ASK_ITEMS_EVENT, apply),
    carousel.onOutcome(answer => {
      if (!open.delete(answer.id)) return
      daemon.request(ASK_ANSWER_REQUEST, answer).catch((e: unknown) => { if (!isUnknownRequest(e)) console.error('ask:answer:', e) })
    }),
  ]
  if (daemon.onConnected) subs.push(daemon.onConnected(read))
  return toDisposable(() => {
    disposed = true
    for (const s of subs) s.dispose()
    carousel.setOpenAgent(undefined)
  })
}
