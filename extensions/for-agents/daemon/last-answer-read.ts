// The agent's last answer as a READ for the portal (RR6 6.4, fio-spec 20): the same conductor source as the verb `agents last-answer`
// (verbs/last-answer.ts), without the verb's relation to a caller. It is a request of this extension (`last-answer`, the pair
// src/remoted/reach.ts EXT_READS gives `peek.agent.last-answer`), so the portal reaches it as any read does: by its table.
// A read only: it writes nothing to the pane, clears no attention, records no act. What cannot be read (no such pane, no
// conductor that reads it, no answer yet, a conductor that fails) is `{ none: true }`: the device says so in a sentence, and no
// reason leaves tetherd. The text is raw here; the portal's projection is the floor it goes through (src/remote/projection.ts).
import { DoorError } from '../../../src/daemon/door/port.ts'
import { conductorRegistry } from '../conductor-api.ts'
import { OBJECT_KEYS, type LastAct } from '../rules.ts'
import { buildContext } from './context.ts'
import { targetOf, type VerbDeps } from './verbs/common.ts'

/** A slot's id as tetherd makes them (the same form src/remote/peek.ts takes). */
const SLOT_ID_RE = /^[\w.:-]{1,64}$/

export type LastAnswerRead = { none: true } | { text: string; at: string; source: string; stale: boolean }

export async function readLastAnswer(deps: VerbDeps, args: unknown): Promise<LastAnswerRead> {
  const slotId = (args as { slotId?: unknown } | null | undefined)?.slotId
  if (typeof slotId !== 'string' || !SLOT_ID_RE.test(slotId)) throw new DoorError('bad-request', 'last-answer pede { slotId }')
  if (!deps.api.slots.get(slotId)) return { none: true }
  const target = targetOf(deps, slotId)
  const conductor = conductorRegistry.pick(target, 'lastAnswer')
  if (!conductor?.lastAnswer) return { none: true }
  try {
    // Nothing is typed through this context: the owner only names who reads (the gate is for writes).
    const found = await conductor.lastAnswer(buildContext(deps, 'remote', target))
    if (!found || typeof found.value.text !== 'string' || found.value.text.trim() === '') return { none: true }
    const last = deps.api.objects.get<LastAct>('pane', slotId, OBJECT_KEYS.last)
    // As the verb says it: the pane's last act was an interrupt after that answer (no engine reports an interrupted turn).
    const stale = last?.verb === 'interrupt' && last.at > found.value.at
    return { text: found.value.text, at: found.value.at, source: found.value.source, stale }
  } catch (e) {
    deps.api.log(`last-answer de ${slotId} falhou: ${(e as Error).message}`)
    return { none: true }
  }
}
