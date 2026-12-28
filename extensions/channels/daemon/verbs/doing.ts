// `channels doing`: the passing line of the caller in a channel it is in (../doing.ts). Offered to beings as a function.
import { DOING_MAX } from '../doing.ts'
import { CANAL_PROP, ok, refOf, refuse, resolveChannel, wantString, type VerbDef } from './common.ts'

export const doingVerb: VerbDef = {
  name: 'doing',
  beings: true,
  description: `Say what you are doing right now in a channel you are in, for who has the room open: a passing line where your next message will be born. It is no message: nothing is kept or delivered. \`text\` null takes it away; it also goes when you speak, and after 60 s unless said again. At most ${DOING_MAX} characters; what you are doing, never why.`,
  help: 'Mostra (--text) ou tira a linha passageira do que você está fazendo no canal.',
  input: { type: 'object', properties: { canal: CANAL_PROP, text: { type: ['string', 'null'], description: 'What you are doing at this moment; null takes the line away.' } }, required: ['canal', 'text'] },
  positional: ['canal', 'text'],
  async run(deps, caller, args) {
    if (!caller.proven) refuse('unproven', 'só quem prova quem é diz o que está fazendo: nada foi feito')
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'))
    const text = args.text ?? null
    if (text !== null && typeof text !== 'string') refuse('bad-request', 'text: esperava texto ou null')
    const member = ch.members[caller.slotId]
    if (!member) refuse('not-member', 'o agente não está no canal')
    if (text !== null && member.muted !== undefined) refuse('muted', 'você está calado neste canal')
    deps.channels.doing.set(ch.id, caller.slotId, deps.channels.nameOf(caller.slotId), text)
    return ok(text === null ? 'Linha retirada.' : 'Linha mostrada.', { channel: refOf(ch) })
  },
}
