// `channels pin`, `channels unpin` and `channels pins`: who commands the channel keeps speeches pinned at its top. Only speeches
// it sees: one it does not see is, to it, no line at all, and `pins` never says that some were left out.
import { moderateRefusal } from '../../rules.ts'
import { pinsOf } from '../requests.ts'
import { CANAL_PROP, ok, optInt, refOf, refuse, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

const pinning = (name: 'pin' | 'unpin', description: string, help: string, did: string): VerbDef => ({
  name, description, help,
  input: { type: 'object', properties: { canal: CANAL_PROP, seq: { type: 'integer', description: 'The seq of the message.' } }, required: ['canal', 'seq'] },
  positional: ['canal', 'seq'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    const seq = optInt(args, 'seq')
    if (seq === undefined) refuse('bad-request', 'seq: número obrigatório')
    const done = settle(await deps.channels.pin(caller.slotId, ch.id, seq, name === 'pin'), { 'not-a-message': 'só fala se fixa (aviso, enquete e reação não)' })
    return ok(`${did} a fala ${ch.name}#${seq}.`, { channel: refOf(done.channel), seq, line: done.line.seq })
  },
})

export const pinVerb = pinning('pin', 'Pin a message (by its `seq`) in a channel you own, anyone\'s, 10 at most. The members are told.', 'Fixa uma fala num canal seu.', 'Fixou')
export const unpinVerb = pinning('unpin', 'Unpin a message (by its `seq`) in a channel you own. The members are told.', 'Desafixa uma fala num canal seu.', 'Desafixou')

export const pinsVerb: VerbDef = {
  name: 'pins',
  description: 'List the pinned messages of a channel you own: seq, author and the beginning of the text.',
  help: 'Lista as falas fixadas de um canal seu.',
  input: { type: 'object', properties: { canal: CANAL_PROP }, required: ['canal'] },
  positional: ['canal'],
  needsProof: true,
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, wantString(args, 'canal'))
    const may = moderateRefusal(caller.slotId, ch)
    if (may) settle({ ok: false, error: may })
    const pins = await pinsOf(deps.channels, ch, caller.slotId)
    const text = pins.length ? [`Fixadas em #${ch.name}:`, ...pins.map((p) => `${p.seq} ${p.author}: ${p.text}`)].join('\n') : `Nenhuma fala fixada em #${ch.name}.`
    return ok(text, { channel: refOf(ch), pins })
  },
}
