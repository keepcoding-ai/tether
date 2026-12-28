// `channels card`: who a user of a channel is and what it says about itself. Each one writes only its own, and only with its
// identity proven. The person writes hers in settings.json: no caller of a verb is she.
import { PERSON_ID, personIdentity } from '../../../../src/daemon/identity.ts'
import { CARD_BYTES_MAX, CARD_KEY, cardSchema, PERSON_CARD_KEY, type Card } from '../../card.ts'
import { propsBytes } from '../../props.ts'
import { agentOwnerOf, isMember, type Channel, type Who } from '../../rules.ts'
import { outside } from '../beings.ts'
import { MODERATOR_NAME_KEY } from '../fanout.ts'
import { CANAL_PROP, ok, optString, refOf, refuse, resolveChannel, wantFlat, wantString, type VerbDef, type VerbDeps } from './common.ts'

const isIn = (ch: Channel, id: string): boolean => isMember(ch, id) || agentOwnerOf(ch) === id

function userOf(deps: VerbDeps, ch: Channel, ref: string): Who {
  if (isIn(ch, ref)) return ref
  if (ref === PERSON_ID || ref === personIdentity(undefined).id) return PERSON_ID
  refuse('not-member', `nenhum usuário deste canal tem o id ${JSON.stringify(ref)}`)
}

function cardOf({ api }: VerbDeps, who: Who): Card {
  if (who !== PERSON_ID) return outside(api, () => api.objects?.get<Card>('pane', who, CARD_KEY)) ?? {}
  const written = api.settings.get<unknown>(PERSON_CARD_KEY)
  if (written === undefined) return {}
  const card = cardSchema.safeParse(written)
  if (card.success && propsBytes(card.data) <= CARD_BYTES_MAX) return card.data
  api.log(`canais: ${PERSON_CARD_KEY} em settings.json não é um cartão (objeto plano de texto, número, true ou false, até ${CARD_BYTES_MAX} bytes): ignorado`)
  return {}
}

export const cardVerb: VerbDef = {
  name: 'card',
  beings: true,
  description: `Who a user of a channel is (\`identity\`: type human, soul or agent; id; name) and the card it wrote about itself. \`user\`: the id of its identity, or the \`from.id\` of a line; without it, you. \`set\` replaces your own card whole (\`{}\` clears it): flat JSON, at most ${CARD_BYTES_MAX} bytes, usually \`bio\` and \`avatar\`, and any other field. It is the same card in every channel, everyone there reads it, and what it says gives nobody any permission.`,
  help: 'Mostra quem é um usuário do canal e o cartão dele; com --set, grava o seu.',
  input: {
    type: 'object',
    properties: {
      canal: CANAL_PROP,
      user: { type: 'string', description: 'The id of the identity, or the `from.id` of a line. Default: you.' },
      set: { type: 'object', description: 'Your whole new card: texts, numbers or booleans.' },
    },
    required: ['canal'],
  },
  positional: ['canal', 'user'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: true })
    const ref = optString(args, 'user')
    const who = userOf(deps, ch, ref ?? caller.slotId)
    if (args.set !== undefined && args.set !== null) {
      if (!caller.proven) refuse('unproven', 'só quem prova quem é grava o próprio cartão: nada foi feito')
      if (who !== caller.slotId) refuse('not-own', 'cada um só grava o próprio cartão: nada foi feito')
      const next = wantFlat(args.set, cardSchema, CARD_BYTES_MAX, 'card-too-large')
      const { objects } = deps.api
      if (!objects) refuse('unavailable', 'o cartão não pode ser gravado agora')
      await outside(deps.api, () => objects.set('pane', who, CARD_KEY, Object.keys(next).length ? next : undefined))
    }
    const identity = deps.channels.identityOf({ id: who, name: deps.channels.nameOf(who), role: 'member' })!
    const card = cardOf(deps, who)
    return ok(`${identity.name} (${identity.type}, ${identity.id}): ${JSON.stringify(card)}`, { channel: refOf(ch), identity, card })
  },
}
