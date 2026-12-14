// `channels deafen` and `channels undeafen`: the owner puts members out of the conversation and calls them back. A deafened
// member stays in the channel, but neither gets nor reads what is said, nor speaks.
import { AGENTS_PROP, runBatch } from './batch.ts'
import { CANAL_PROP, resolveChannel, wantString, type VerbDef } from './common.ts'

const verb = (name: 'deafen' | 'undeafen', description: string, help: string, text: { changed: string; already: string }): VerbDef => ({
  name, description, help,
  input: { type: 'object', properties: { canal: CANAL_PROP, agents: AGENTS_PROP }, required: ['canal', 'agents'] },
  positional: ['canal', 'agents'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    return runBatch(deps, caller.slotId, ch, args, {
      act: (id) => deps.channels[name](caller.slotId, ch.id, id), text,
      person: 'a pessoa nunca é ensurdecida',
      messages: { 'bad-request': 'você não ensurdece nem chama de volta a si mesmo' },
    })
  },
})

export const deafenVerb = verb(
  'deafen',
  'Deafen members of a channel you own: each stays a member, but neither gets nor reads what is said, nor speaks, until called back. Answers one by one: `changed`, `already` (was deafened) and `failed`.',
  'Ensurdece membros de um canal seu (continuam na sala, sem ouvir).',
  { changed: 'Deixou de ouvir', already: 'Já não ouvia' },
)

export const undeafenVerb = verb(
  'undeafen',
  'Call deafened members of a channel you own back: each hears from now on; what was said meanwhile is not shown to it. Answers one by one: `changed`, `already` (was hearing) and `failed`.',
  'Chama de volta membros ensurdecidos de um canal seu.',
  { changed: 'Voltou a ouvir', already: 'Já ouvia' },
)
