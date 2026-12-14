// A gesture of who commands the channel over one or several members, for the verbs that take `agents`: every name is resolved
// before the first act (removing one never changes whom the next name means), then each is applied on its own, so one that fails never stops the others, and the answer says one by one what came of it. Who does not
// command the channel is refused at once, with nothing changed; an empty list is refused, never read as "everyone".
import type { VerbResult } from '../../../../src/daemon/ext-api.ts'
import { moderateRefusal, USER, type AgentId, type Channel } from '../../rules.ts'
import type { Refusal } from '../fanout.ts'
import { failOf, nameOfAgent, ok, optString, optStrings, refOf, refuse, settle, whoByRef, type VerbDeps } from './common.ts'

export const AGENTS_PROP = { type: 'array', items: { type: 'string' }, minItems: 1, description: 'The members: slot ids, or their names in the channel (running or not).' }

/** The names asked for, each once. A session opened before `agents` existed still sends one name in `agent`. */
function refsOf(args: Record<string, unknown>): string[] {
  const one = args.agents === undefined ? optString(args, 'agent') : undefined
  return one !== undefined ? [one] : [...new Set(optStrings(args, 'agents') ?? [])]
}

export interface BatchRow { id: AgentId; name: string }
export interface BatchFailure { agent: string; error: string; message: string }

export interface Batch {
  /** The gesture on one member. */
  act(id: AgentId): Promise<{ ok: true; changed: boolean } | { ok: false; error: Refusal }>
  /** What the answer says before the names that changed, and before those that already were so. */
  text: { changed: string; already: string }
  /** Why the person is never a target. */
  person: string
  /** The gesture's own words for a refusal. */
  messages?: Partial<Record<Refusal, string>>
}

export async function runBatch(deps: VerbDeps, who: AgentId, ch: Channel, args: Record<string, unknown>, batch: Batch): Promise<VerbResult> {
  const refs = refsOf(args)
  if (!refs.length) refuse('bad-request', 'agents: diga ao menos um membro')
  const may = ch.closed ? 'closed' : moderateRefusal(who, ch)
  if (may) settle({ ok: false, error: may })
  const changed: BatchRow[] = []
  const already: BatchRow[] = []
  const failed: BatchFailure[] = []
  const failure = (ref: string, e: unknown): void => {
    const { error } = failOf(e).data as { error: string }
    // Anything without a code is a bug: logged here, since the batch goes on and answers for the others.
    if (error === 'internal') deps.api.log(`channels batch: ${(e as Error).stack ?? String(e)}`)
    failed.push({ agent: ref, error, message: (e as Error).message })
  }
  const targets = new Map<AgentId, { ref: string; row: BatchRow }>()
  for (const ref of refs) {
    try {
      const id = whoByRef(deps, ch, ref)
      if (id === USER) refuse('bad-request', batch.person)
      if (!targets.has(id)) targets.set(id, { ref, row: { id, name: nameOfAgent(deps, id) } })
    } catch (e) { failure(ref, e) }
  }
  for (const [id, { ref, row }] of targets) {
    try {
      const done = settle(await batch.act(id), batch.messages)
      ;(done.changed ? changed : already).push(row)
    } catch (e) { failure(ref, e) }
  }
  const failures = failed.map((f) => `${f.agent} (${f.error}: ${f.message})`).join('; ')
  const data = { channel: refOf(ch), changed, already, failed }
  if (!changed.length && !already.length) refuse(failed[0]!.error, `ninguém mudou em #${ch.name}. Falhou: ${failures}`, data)
  const names = (l: BatchRow[]): string => l.map((r) => r.name).join(', ')
  const parts = [
    ...(changed.length ? [`${batch.text.changed}: ${names(changed)}`] : []),
    ...(already.length ? [`${batch.text.already}: ${names(already)}`] : []),
    ...(failed.length ? [`Falhou: ${failures}`] : []),
  ]
  return ok(`#${ch.name}. ${parts.join('. ')}.`, data)
}
