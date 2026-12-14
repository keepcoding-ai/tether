// `channels remove`: the owner takes members out. A removed one does not come back alone (C18).
import { AGENTS_PROP, runBatch } from './batch.ts'
import { CANAL_PROP, resolveChannel, wantString, type VerbDef } from './common.ts'

export const removeVerb: VerbDef = {
  name: 'remove',
  description: 'Take members out of a channel you own (never yourself: use `leave`). They do not come back alone: only the owner or the person joins them again. Answers one by one: `changed` and `failed`.',
  help: 'Tira membros de um canal seu.',
  input: { type: 'object', properties: { canal: CANAL_PROP, agents: AGENTS_PROP }, required: ['canal', 'agents'] },
  positional: ['canal', 'agents'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    return runBatch(deps, caller.slotId, ch, args, {
      // Removing itself would give the channel up in the middle of the batch.
      act: async (id) => {
        if (id === caller.slotId) return { ok: false, error: 'bad-request' }
        const done = await deps.channels.remove(caller.slotId, ch.id, id)
        return done.ok ? { ok: true, changed: true } : done
      },
      text: { changed: 'Tirado', already: 'Já estava fora' },
      person: 'a pessoa nunca é tirada do canal',
      messages: { 'bad-request': 'você não tira a si mesmo: para sair do canal, use channels leave' },
    })
  },
}
