// `channels create`: a channel I own. Each of `members` joins as in `join` by the owner; the ones that fail go in `failed` and
// the channel is born anyway.
import { badNameWords, refOf, ok, optString, optStrings, refuse, resolveAgent, settle, wantString, type VerbDef } from './common.ts'

export const createVerb: VerbDef = {
  name: 'create',
  beings: true,
  houseEffect: 'It opens a room in the house, and each agent named in `members` is put in it and told.',
  houseTargets: ['name', 'members'],
  description: 'Create a channel you own and join it. `name`: lowercase letters, digits and hyphens (1 to 40), not digits alone (`#16` is issue 16), unique among the open channels. `members`: agents to join at once (slot ids or pane names); one that fails is reported in `failed` and the channel is created anyway. `kind: "broadcast"` makes a broadcast (`!`): no fixed members (no `members`); each of your messages names its `target` and the agents reply only to you.',
  help: 'Cria um canal de que você é dono (--title, --members A --members B).',
  input: {
    type: 'object',
    properties: { name: { type: 'string' }, title: { type: 'string' }, members: { type: 'array', items: { type: 'string' } }, kind: { type: 'string', enum: ['broadcast'] } },
    required: ['name'],
  },
  positional: ['name'],
  async run(deps, caller, args) {
    const name = wantString(args, 'name')
    const title = optString(args, 'title')
    const members = optStrings(args, 'members') ?? []
    const kind = optString(args, 'kind')
    if (kind !== undefined && kind !== 'broadcast') refuse('bad-request', 'kind: só "broadcast"')
    if (kind === 'broadcast' && members.length) refuse('broadcast', 'um broadcast não tem membros fixos: cada mensagem escolhe quem atinge (target)')
    const made = settle(await deps.channels.create(caller.slotId, { name, ...(title !== undefined ? { title } : {}), ...(kind ? { kind } : {}) }), badNameWords(name))
    const joined: { id: string; name: string }[] = []
    const failed: { agent: string; error: string }[] = []
    for (const ref of members) {
      try {
        const id = resolveAgent(deps, caller, ref)
        const r = await deps.channels.join(caller.slotId, made.channel.id, id)
        if (!r.ok) { failed.push({ agent: ref, error: r.error }); continue }
        joined.push({ id, name: deps.channels.nameOf(id) })
      } catch (e) {
        failed.push({ agent: ref, error: (e as { code?: string }).code ?? 'internal' })
      }
    }
    const text = `${kind ? `Broadcast !${made.channel.name}` : `Canal #${made.channel.name}`} criado.${joined.length ? ` Juntou: ${joined.map((j) => j.name).join(', ')}.` : ''}${failed.length ? ` Falhou: ${failed.map((f) => `${f.agent} (${f.error})`).join(', ')}.` : ''}`
    return ok(text, { channel: refOf(made.channel), joined, ...(failed.length ? { failed } : {}) })
  },
}
