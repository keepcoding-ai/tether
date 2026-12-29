// `channels join`: I join an open channel (C4), or, commanding it, I join another. An agent that was removed does not come
// back alone (`removed`, C18).
import { actorOf, CANAL_PROP, AGENT_PROP, whoRow, ok, optString, refOf, resolveChannel, resolveMember, settle, wantString, type VerbDef } from './common.ts'

export const joinVerb: VerbDef = {
  name: 'join',
  beings: true,
  houseEffect: 'The agent named is put in the room, is told, and hears everything said there from then on.',
  houseTargets: ['canal', 'agent'],
  description: 'Join an open channel yourself, or join another agent with `agent` (only in a channel you own or the channel of a desk you own). An agent removed from a channel cannot come back alone: only who commands the channel joins it again (`removed`). The person is joined like any other, by her name or `user`; she also comes back by herself.',
  help: 'Entra num canal aberto; quem comanda o canal pode juntar outro agente (<agente>).',
  input: { type: 'object', properties: { canal: CANAL_PROP, agent: AGENT_PROP }, required: ['canal'] },
  positional: ['canal', 'agent'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const ref = optString(args, 'agent')
    const target = ref === undefined ? caller.slotId : resolveMember(deps, caller, ch, ref)
    // Entering is each one's own act, in a channel of another too; joining someone else takes who commands it.
    const as = target === caller.slotId ? { who: caller.slotId, via: undefined } : actorOf(deps, caller, ch)
    const done = settle(await deps.channels.join(as.who, ch.id, target, as.via))
    const member = whoRow(deps, target)
    return ok(done.already ? `${member.name} já estava em #${ch.name}.` : `${member.name} entrou em #${ch.name}.`, { channel: refOf(done.channel), member, already: done.already })
  },
}
