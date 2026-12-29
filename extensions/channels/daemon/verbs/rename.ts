// `channels rename`: gives a channel I own (a desk channel too) another name; the title stays. The members get one line of the
// tether; the same name changes nothing and says nothing.
import { actorOf, badNameWords, CANAL_PROP, ok, refOf, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const renameVerb: VerbDef = {
  name: 'rename',
  beings: true,
  houseEffect: 'The room changes its name for everyone in it.',
  description: 'Rename an open channel you own, or the channel of a desk you own; its title stays. `name`: lowercase letters, digits and hyphens (1 to 40), not digits alone (`#16` is issue 16), unique among the open channels (a taken one answers `name-taken`). The members are told; the same name changes nothing.',
  help: 'Troca o nome de um canal que você comanda (o título fica).',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, name: { type: 'string', description: 'The new name.' } },
    required: ['canal', 'name'],
  },
  positional: ['canal', 'name'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const name = wantString(args, 'name')
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.rename(as.who, ch.id, name, as.via), badNameWords(name))
    const text = done.changed ? `Canal #${done.was} agora é #${done.channel.name}.` : `O canal já se chama #${done.channel.name}.`
    return ok(text, { channel: refOf(done.channel), changed: done.changed, was: done.was })
  },
}
