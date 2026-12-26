// `channels give`: gives a channel I own to another agent (it joins in the same act when it is not a member), or back to the person
// (`user`). The members get one line of the tether; giving it to the one who owns it already changes nothing and says nothing.
import { actorOf, AGENT_PROP, CANAL_PROP, nameOfAgent, ok, refOf, resolveMember, resolveChannel, settle, wantString, type VerbDef } from './common.ts'
import { USER } from '../../rules.ts'

export const giveVerb: VerbDef = {
  name: 'give',
  beings: true,
  houseEffect: 'Who owns the room changes for everyone in it, and all are told.',
  houseTargets: ['canal', 'to'],
  description: 'Give an open channel you own to another agent (`to`; it joins the channel in the same act when it is not a member), or to the person with `to: "user"`. A desk channel is never given by hand (`desk`). The members are told; giving it to its owner changes nothing.',
  help: 'Dá um canal que é seu a outro agente (ou à pessoa: user).',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, to: { ...AGENT_PROP, description: `${AGENT_PROP.description} Or \`user\`: the person takes the channel back.` } },
    required: ['canal', 'to'],
  },
  positional: ['canal', 'to'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const ref = wantString(args, 'to')
    const to = ref === USER ? USER : resolveMember(deps, caller, ch, ref)
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.give(as.who, ch.id, to, as.via))
    const name = to === USER ? 'a pessoa' : nameOfAgent(deps, to)
    const text = done.changed ? `#${done.channel.name} agora é de ${name}.` : `#${done.channel.name} já era de ${name}.`
    return ok(text, { channel: refOf(done.channel), to: to === USER ? { kind: 'user' } : { kind: 'agent', id: to, name }, changed: done.changed })
  },
}
