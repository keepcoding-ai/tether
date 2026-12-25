// `agents request`: an owner asks the person for a pane of its that she is holding ("D ajustada", with-you-rules.ts). The verb
// never takes the pane: it opens the request she answers on the pane, and returns at once; the outcome reaches the owner as a
// notice. Refusals: `off` (she turned the requests off), `kept` (she took it for herself, "Pegar para mim", or holds it through
// the desk), `paused`, `in-use` (she used it a moment ago, or already said she still needs it).
import { commanded, GUIA_PROP, ok, outside, paneName, refuse, touch, wantString, type VerbDef } from './common.ts'

const REFUSALS = {
  'off': 'os pedidos de guia estão desligados nas preferências da pessoa: espere que ela devolva',
  'kept': 'a pessoa pegou esta guia para ela: espere que ela devolva',
  'paused': 'a pessoa pausou você nesta guia: espere que ela retome',
  'in-use': 'a pessoa está usando esta guia (ou acabou de dizer que ainda precisa dela): o tether avisa quando ela ficar parada',
} as const

export const requestVerb: VerbDef = {
  name: 'request',
  needsProof: true,
  description: "Ask the person for one of your panes she is holding (she typed in it). She sees the request on the pane and answers: it comes back to you, or she still needs it; with no answer in the time she set it comes back to you (never while she has unsent text). Returns at once; the outcome reaches you as a notice. Ask only if you need the pane: the tether nudges you once when she leaves it idle. Refusals: `off`, `kept` (she took it for herself; wait for her to give it back), `paused`, `in-use` (she used it a moment ago: the tether nudges you when she leaves it idle).",
  help: 'Pede de volta uma guia sua que está com a pessoa (ela responde na guia).',
  input: { type: 'object', properties: { guia: GUIA_PROP }, required: ['guia'] },
  positional: ['guia'],
  async run(deps, caller, args) {
    const { paneId } = commanded(deps, caller, wantString(args, 'guia'), undefined)
    const withYou = deps.withYou
    if (!withYou) refuse('off', REFUSALS.off)
    const name = paneName(deps, paneId)
    const r = await outside(deps, () => withYou.request(paneId, caller.slotId)) // its one timer serves every pane
    if ('refused' in r) refuse(r.refused, `${name}: ${REFUSALS[r.refused]}`)
    if (r.state === 'yours') return ok(`A guia ${name} já está com você.`, { state: 'yours' })
    touch(deps, paneId, caller.slotId, 'request')
    const when = r.until ? `ela tem até ${r.until} para responder; sem resposta a guia volta para você` : 'ela responde quando puder'
    return ok(`${r.already ? 'Pedido já aberto' : 'Pedido feito'}: a pessoa vê o pedido na guia ${name}; ${when}. A resposta chega como aviso.`, { state: 'asked', ...(r.until ? { until: r.until } : {}), ...(r.already ? { already: true } : {}) })
  },
}
