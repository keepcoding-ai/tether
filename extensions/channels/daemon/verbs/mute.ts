// `channels mute`: the owner silences members. A muted member still hears; it cannot speak.
import { AGENTS_PROP, runBatch } from './batch.ts'
import { CANAL_PROP, resolveChannel, wantString, type VerbDef } from './common.ts'

export const muteVerb: VerbDef = {
  name: 'mute',
  description: 'Mute members of a channel you own: each still hears, but cannot speak. Answers one by one: `changed`, `already` (was muted) and `failed`.',
  help: 'Cala membros de um canal seu (continuam ouvindo).',
  input: { type: 'object', properties: { canal: CANAL_PROP, agents: AGENTS_PROP }, required: ['canal', 'agents'] },
  positional: ['canal', 'agents'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    return runBatch(deps, caller.slotId, ch, args, {
      act: (id) => deps.channels.mute(caller.slotId, ch.id, id),
      text: { changed: 'Calado', already: 'Já estava calado' },
      person: 'a pessoa nunca é calada',
    })
  },
}
