// `channels members`: who is in a channel (the person, souls, agents: one shape), whether each one runs and by which path a line
// reaches it.
import { roleIn, USER } from '../../rules.ts'
import { beingIsThere, userAt } from '../beings.ts'
import { slotIsLive } from '../../../../app/shared/agent-info.ts'
import { isBeingId } from '../../../../src/daemon/beings/id.ts'
import { CANAL_PROP, idOf, whoRow, optFlag, ownerRow, ok, refOf, resolveChannel, wantString, type VerbDef } from './common.ts'

export const membersVerb: VerbDef = {
  name: 'members',
  beings: true,
  description: 'Show who is in a channel: the person, souls and agents in one list, each with `type` (human, soul or agent), `id`, `name`, `role` in the channel, `owner` (the id of whom an agent belongs to), whether it is muted, since when it is in and who put it there (`by`: an id, `self` or `desk`), whether it runs and the path a line takes to it (`inside`, `terminal`, `wait`, `away` when it does not run; `screen`: the person sees the channel on her screen).',
  help: 'Mostra quem está no canal e por onde cada um ouve.',
  input: { type: 'object', properties: { canal: CANAL_PROP, closed: { type: 'boolean' } }, required: ['canal'] },
  positional: ['canal'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: optFlag(args, 'closed') })
    const rows = Object.entries(ch.members).map(([seat, m]) => {
      const person = seat === USER
      const slot = deps.api.slots.get(seat)
      const alive = person || beingIsThere(deps.api, seat) || slot !== undefined && slotIsLive(slot)
      const user = userAt(deps.api, seat)
      return {
        ...(user?.identity ?? { type: person ? 'human' as const : isBeingId(seat) ? 'soul' as const : 'agent' as const, ...whoRow(deps, seat) }),
        role: roleIn(seat, ch) ?? 'member', ...(user?.owner !== undefined ? { owner: user.owner } : {}), muted: m.muted !== undefined,
        since: m.since, by: m.by === 'self' || m.by === 'desk' ? m.by : idOf(deps, m.by), alive, path: person ? 'screen' : alive ? deps.api.delivery.routeOf(seat) : 'away',
      }
    })
    const owner = ownerRow(deps, ch)
    const text = [`#${ch.name}${ch.closed ? ' (encerrado)' : ''}, dono ${owner.name}`, ...rows.map((r) => `- ${r.name} (${r.type} ${r.id})${r.muted ? ' calado' : ''}, ${r.path === 'screen' ? 'vê pela tela' : r.path}`)].join('\n')
    return ok(text, { channel: refOf(ch), owner, members: rows })
  },
}
