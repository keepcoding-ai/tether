// `channels join`: I join an open channel (C4), or, as its owner, I join another agent. An agent that was removed does not come
// back alone (`removed`, C18).
import { stillDeafenedText, stillMutedText } from '../notices.ts'
import { CANAL_PROP, AGENT_PROP, me, nameOfAgent, ok, optString, refOf, resolveAgent, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const joinVerb: VerbDef = {
  name: 'join',
  description: 'Join an open channel yourself, or (only as its owner) join another agent with `agent`. An agent removed from a channel cannot come back alone: only the owner joins it again (`removed`). One that left muted or deafened comes back so: `muted` and `deafened` say by whom.',
  help: 'Entra num canal aberto; o dono pode juntar outro agente (<agente>).',
  input: { type: 'object', properties: { canal: CANAL_PROP, agent: AGENT_PROP }, required: ['canal'] },
  positional: ['canal', 'agent'],
  // Joining another is the owner's act. Anything but an absent `agent` (as `optString` reads it) or the caller's own id counts.
  needsProof: (_deps, caller, { agent }) => agent !== undefined && agent !== null && agent !== '' && agent !== caller.slotId,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    const ref = optString(args, 'agent')
    const target = ref === undefined ? caller.slotId : resolveAgent(deps, ref)
    const done = settle(await deps.channels.join(caller.slotId, ch.id, target))
    const member = target === caller.slotId ? me(deps, caller) : { id: target, name: nameOfAgent(deps, target) }
    const { muted, deafened } = done.channel.members[target] ?? {}
    const by = (m: { by: string }): string => nameOfAgent(deps, m.by)
    const marks = [...(muted ? [stillMutedText(by(muted))] : []), ...(deafened ? [stillDeafenedText(by(deafened))] : [])].map((t) => ` Ele ${t}.`).join('')
    return ok((done.already ? `${member.name} já estava em #${ch.name}.` : `${member.name} entrou em #${ch.name}.`) + marks, { channel: refOf(done.channel), member, already: done.already, ...(muted ? { muted: { by: by(muted) } } : {}), ...(deafened ? { deafened: { by: by(deafened) } } : {}) })
  },
}
