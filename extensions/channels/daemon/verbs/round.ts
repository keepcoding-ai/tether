// `channels round`: a round of a broadcast I own (an owner's message or poll): how many targets it reached, read, are thinking and
// replied (n/m), and a page of the targets with their mechanical state; `state` filters it (`not-replied`: who is still missing),
// `cursor` goes on from the page before, `close` closes the round first. The replies themselves are lines of the channel (`read`).
import { ROUND_FILTERS, ROUND_PAGE_MAX, type RoundFilter } from '../../broadcast.ts'
import { seatById } from '../beings.ts'
import { actorOf, CANAL_PROP, idOf, ok, optFlag, optInt, optString, refOf, refuse, resolveChannel, settle, wantString, type VerbDef } from './common.ts'

const FILTERS: readonly string[] = ROUND_FILTERS

export const roundVerb: VerbDef = {
  name: 'round',
  beings: true,
  houseEffect: 'With `close`, the agents asked can no longer reply to that message.',
  houseTargets: ['canal', 'seq'],
  description: 'In a broadcast you own: the round of your message or poll `seq`. Returns the counters (`targets`, `delivered`, `read`, `thinking`, `replied`: each counts who reached that state or passed it) and a page of the targets with their state (`queued`, `delivered`, `read`, `thinking`, `replied`); a target the tether woke for it (it was suspended or hibernated) also shows `prev` and `wake` (`waking`, or `back` once put back to sleep as it was). `state` filters the page (`not-replied`: who is still missing; `waking`, `back`: the woken ones); `cursor` is the `next` of the page before; `limit` up to 200 (default 50). `close: true` closes the round first (an open round closes by itself 10 min after it opened).',
  help: 'Mostra a rodada de um broadcast (--state not-replied, --cursor ID, --limit N, --close).',
  input: {
    type: 'object',
    properties: {
      canal: CANAL_PROP, seq: { type: 'integer' }, state: { type: 'string', enum: FILTERS }, cursor: { type: 'string' },
      limit: { type: 'integer' }, close: { type: 'boolean' }, closed: { type: 'boolean' },
    },
    required: ['canal', 'seq'],
  },
  positional: ['canal', 'seq'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: optFlag(args, 'closed') })
    const seq = optInt(args, 'seq')
    if (seq === undefined) refuse('bad-request', 'seq: o número da mensagem ou da enquete')
    const state = optString(args, 'state')
    if (state !== undefined && !FILTERS.includes(state)) refuse('bad-request', `state: um de ${FILTERS.join(', ')}`)
    const limit = optInt(args, 'limit')
    if (limit !== undefined && (limit < 1 || limit > ROUND_PAGE_MAX)) refuse('bad-request', `limit: de 1 a ${ROUND_PAGE_MAX}`)
    const cursor = optString(args, 'cursor')
    const as = actorOf(deps, caller, ch)
    const done = settle(await deps.channels.round(as.who, ch.id, {
      ...as.via,
      seq, ...(state !== undefined ? { state: state as RoundFilter } : {}), ...(cursor !== undefined ? { cursor: seatById(deps.api, cursor) ?? cursor } : {}), ...(limit !== undefined ? { limit } : {}), ...(optFlag(args, 'close') ? { close: true } : {}),
    }))
    const r = done.round
    const c = r.counts
    const items = done.page.items.map((m) => ({ ...m, id: idOf(deps, m.id) }))
    const next = done.page.next && idOf(deps, done.page.next)
    const head = `Rodada !${ch.name}#${seq} ${done.open ? `aberta (fecha ${r.closesAt})` : `fechada (${r.closed?.by})`}: ${c.replied}/${c.targets} responderam, ${c.read} leram, ${c.delivered} receberam.`
    const rows = items.map((m) => `${m.name} (${m.id}): ${m.state}${m.wake === 'back' ? ', voltou a dormir' : m.wake === 'waking' ? ', acordada pelo tether' : ''}${m.why === 'with-user' ? ', com a pessoa (não acordada)' : ''}`).join('\n')
    return ok(`${head}${rows ? `\n${rows}` : ''}${next ? `\n(mais: cursor ${next})` : ''}`, {
      channel: refOf(ch), seq, open: done.open, kind: r.kind, mode: r.mode, ...(r.quick ? { quick: true } : {}), closesAt: r.closesAt,
      ...(r.closed ? { closed: r.closed } : {}), counts: c, items, total: done.page.total, ...(next ? { next } : {}),
    })
  },
}
