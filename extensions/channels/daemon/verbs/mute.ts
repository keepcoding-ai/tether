// `channels mute`: the owner silences a member. A muted member still hears; it cannot speak.
import { actorOf, AGENT_PROP, CANAL_PROP, whoRow, ok, refOf, resolveMember, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const muteVerb: VerbDef = {
  name: 'mute',
  beings: true,
  houseEffect: 'The agent can no longer speak in the room.',
  houseTargets: ['canal', 'agent'],
  description: 'Mute a member of a channel you command (yours, or the channel of a desk you own): it still hears, but cannot speak. `already: true` when it was muted. The person, by her name or `user`, is muted only by the agent that owns the channel, and gives herself her voice back at any time.',
  help: 'Cala um membro de um canal que você comanda (ele continua ouvindo).',
  input: { type: 'object', properties: { canal: CANAL_PROP, agent: AGENT_PROP }, required: ['canal', 'agent'] },
  positional: ['canal', 'agent'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const id = resolveMember(deps, caller, ch, wantString(args, 'agent'))
    const who = whoRow(deps, id)
    const { name } = who
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.mute(as.who, ch.id, id, as.via))
    return ok(done.changed ? `${name} está calado em #${ch.name}.` : `${name} já estava calado em #${ch.name}.`, { channel: refOf(done.channel), muted: who, already: !done.changed })
  },
}
