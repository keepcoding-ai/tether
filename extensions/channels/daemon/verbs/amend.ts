// `channels edit` and `channels delete`: a being changes or takes back what it said itself. The record is never rewritten: both are
// a line of the channel that the reads fold over the speech. The power of the person gives nobody the words of another.
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import type { AmendInput } from '../fanout.ts'
import { actorOf, CANAL_PROP, ok, optFlag, optInt, refOf, refuse, resolveChannel, settle, wantString, type VerbDef, type VerbDeps } from './common.ts'

const SEQ_PROP = { type: 'integer', description: 'The seq of your speech.' }

async function amend(deps: VerbDeps, caller: VerbCaller, args: Record<string, unknown>, input: Omit<AmendInput, 'seq'>): Promise<{ ref: string; seq: number; changed: boolean; channel: { id: string; name: string }; line?: number }> {
  const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
  const seq = optInt(args, 'seq')
  if (seq === undefined) refuse('bad-request', 'seq: número obrigatório')
  const as = actorOf(deps, caller, ch)
  const done = settle(await deps.channels.amend(as.who, ch.id, { ...input, ...as.via, seq }), { 'too-old': 'só as últimas 500 linhas do canal se editam ou apagam', 'not-a-message': 'só uma fala se edita ou apaga' })
  return { ref: `${ch.name}#${seq}`, seq, changed: done.changed, channel: refOf(ch), ...(done.line ? { line: done.line.seq } : {}) }
}

export const editVerb: VerbDef = {
  name: 'edit',
  beings: true,
  houseEffect: 'Everyone in the room is told, and reads the new text from then on.',
  houseTargets: ['canal', 'seq'],
  description: 'Replace the text of a speech of your own in a channel, by its `seq`; its files stay. Only while nobody else spoke after it (`answered`) and it is among the last 500 lines. Every other member gets a notice. `changed: false` when the text is the one it has.',
  help: 'Edita uma fala sua, enquanto ninguém falou depois dela.',
  input: { type: 'object', properties: { canal: CANAL_PROP, seq: SEQ_PROP, text: { type: 'string', description: 'The whole new text.' } }, required: ['canal', 'seq', 'text'] },
  async run(deps, caller, args) {
    const r = await amend(deps, caller, args, { body: wantString(args, 'text') })
    return ok(r.changed ? `Editou ${r.ref}.` : `${r.ref} já tinha esse texto.`, r)
  },
}

export const deleteVerb: VerbDef = {
  name: 'delete',
  beings: true,
  houseEffect: 'The text and the files of the speech leave the room for everyone, and nothing brings them back.',
  houseTargets: ['canal', 'seq'],
  description: 'Delete one speech of your own, by its `seq`; the channel and everything else in it stay. Everyone reads that it was deleted, and nothing brings its text back. Only among the last 500 lines. Pass `confirm: true`. Every other member gets a notice.',
  help: 'Apaga uma fala sua (não volta); o canal continua.',
  input: { type: 'object', properties: { canal: CANAL_PROP, seq: SEQ_PROP, confirm: { type: 'boolean', description: 'true: you are sure; the text does not come back.' } }, required: ['canal', 'seq'] },
  async run(deps, caller, args) {
    resolveChannel(deps, caller, wantString(args, 'canal'))
    if (!optFlag(args, 'confirm')) refuse('needs-confirm', 'nada foi apagado: o texto da fala não volta. Chame de novo com confirm: true se é isso mesmo')
    const r = await amend(deps, caller, args, { remove: true })
    return ok(`Apagou ${r.ref}.`, r)
  },
}
