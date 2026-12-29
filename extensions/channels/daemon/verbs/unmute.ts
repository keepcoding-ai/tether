// `channels unmute`: who commands the channel gives a muted member its voice back.
import { actorOf, AGENT_PROP, CANAL_PROP, whoRow, ok, refOf, resolveMember, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const unmuteVerb: VerbDef = {
  name: 'unmute',
  beings: true,
  houseEffect: 'The agent can speak in the room again.',
  houseTargets: ['canal', 'agent'],
  description: 'Give a muted member of a channel you command (yours, or the channel of a desk you own) its voice back. `already: true` when it was not muted. The person is a member like any other, by her name or `user`.',
  help: 'Devolve a voz a um membro calado de um canal que você comanda.',
  input: { type: 'object', properties: { canal: CANAL_PROP, agent: AGENT_PROP }, required: ['canal', 'agent'] },
  positional: ['canal', 'agent'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const id = resolveMember(deps, caller, ch, wantString(args, 'agent'))
    const who = whoRow(deps, id)
    const { name } = who
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.unmute(as.who, ch.id, id, as.via))
    return ok(done.changed ? `${name} pode falar de novo em #${ch.name}.` : `${name} já podia falar em #${ch.name}.`, { channel: refOf(done.channel), unmuted: who, already: !done.changed })
  },
}
