// `channels remove`: the owner takes a member out. The removed one does not come back alone (C18).
import { actorOf, AGENT_PROP, CANAL_PROP, whoRow, ok, refOf, resolveMember, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const removeVerb: VerbDef = {
  name: 'remove',
  beings: true,
  houseEffect: 'The agent stops hearing the room and cannot come back by itself.',
  houseTargets: ['canal', 'agent'],
  description: 'Take a member out of a channel you own. It does not come back alone: only the owner joins it again. The person is a member like any other, by her name or `user`: removed, she still reads the channel, and she can take the channel for herself at any time, which puts her back in with her voice.',
  help: 'Tira um membro de um canal seu.',
  input: { type: 'object', properties: { canal: CANAL_PROP, agent: AGENT_PROP }, required: ['canal', 'agent'] },
  positional: ['canal', 'agent'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const id = resolveMember(deps, caller, ch, wantString(args, 'agent'))
    const who = whoRow(deps, id)
    const { name } = who
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.remove(as.who, ch.id, id, as.via))
    return ok(`${name} saiu de #${ch.name}, tirado por você.`, { channel: refOf(done.channel), removed: who })
  },
}
