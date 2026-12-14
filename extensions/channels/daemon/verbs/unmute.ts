// `channels unmute`: the owner gives muted members their voice back.
import { AGENTS_PROP, runBatch } from './batch.ts'
import { CANAL_PROP, resolveChannel, wantString, type VerbDef } from './common.ts'

export const unmuteVerb: VerbDef = {
  name: 'unmute',
  description: 'Give muted members of a channel you own their voice back. Answers one by one: `changed`, `already` (was not muted) and `failed`.',
  help: 'Devolve a voz a membros calados de um canal seu.',
  input: { type: 'object', properties: { canal: CANAL_PROP, agents: AGENTS_PROP }, required: ['canal', 'agents'] },
  positional: ['canal', 'agents'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    return runBatch(deps, caller.slotId, ch, args, {
      act: (id) => deps.channels.unmute(caller.slotId, ch.id, id),
      text: { changed: 'Pode falar de novo', already: 'Já podia falar' },
      person: 'a pessoa nunca é calada, então não há voz a devolver',
    })
  },
}
