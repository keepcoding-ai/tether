// `channels rename`: gives a channel I own (a desk channel too) another name; the title stays. The members get one line of the
// tether; the same name changes nothing and says nothing.
import { badNameWords, CANAL_PROP, ok, refOf, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

export const renameVerb: VerbDef = {
  name: 'rename',
  description: 'Rename an open channel you own (a desk channel too); its title stays. `name`: lowercase letters, digits and hyphens (1 to 40), not digits alone (`#16` is issue 16), unique among the open channels (a taken one answers `name-taken`). The members are told; the same name changes nothing.',
  help: 'Troca o nome de um canal que é seu (o título fica).',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, name: { type: 'string', description: 'The new name.' } },
    required: ['canal', 'name'],
  },
  positional: ['canal', 'name'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    const name = wantString(args, 'name')
    const done = settle(await deps.channels.rename(caller.slotId, ch.id, name), badNameWords(name))
    const text = done.changed ? `Canal #${done.was} agora é #${done.channel.name}.` : `O canal já se chama #${done.channel.name}.`
    return ok(text, { channel: refOf(done.channel), changed: done.changed, was: done.was })
  },
}
