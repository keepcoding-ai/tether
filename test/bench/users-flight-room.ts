// The room steps of the users flight (users-flight.ts calls `roomSteps`; this file runs nothing by itself): the person, a soul and
// an agent are in a room alike, and no answer to a soul or an agent shows a seat.
// They need the agent's pane alive: call them before any step that restarts the tetherd.
import type { DaemonClient } from '../../src/daemon/client.ts'
import { askAgent, type CardFlight } from './users-flight-card.ts'

type Json = Record<string, any>

export interface RoomFlight<B> extends CardFlight<B> {
  names: { person: string; soul: string; agent: string }
  /** A new connection of kind `app`: the person's acts go by it. This module closes it. */
  app(): Promise<DaemonClient>
  /** The events of the being from now on, until the signal. */
  listen(as: B, until: AbortSignal): Promise<Json[]>
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

export async function roomSteps<B>(f: RoomFlight<B>): Promise<void> {
  const need: RoomFlight<B>['need'] = f.need
  const { ids, names } = f
  const ROOM = 'voo-membros'
  const HIS = 'voo-dele'
  const same = (got: unknown, want: unknown, what: string): void => need(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`)
  /** The address of a user is in no answer. `kind: 'user'` is the one place where the word is not an address: who owns the room. */
  const noSeat = (answer: Json, what: string): void => {
    const all = JSON.stringify(answer).replaceAll('"kind":"user"', '')
    for (const word of [f.voo.id, '"user"', '"seat"']) need(!all.includes(word), `${what} shows ${word}: …${all.slice(Math.max(0, all.indexOf(word) - 200), all.indexOf(word) + 60)}`)
  }

  const tool = async (as: B, id: string, input: Json): Promise<Json> => {
    const { result, error } = await f.rpc(as, 'tools/call', { name: 'run', arguments: { id, input } })
    need(!error, `${id}: ${JSON.stringify(error)}`)
    return result as Json
  }
  const bySoul = async (verb: string, input: Json): Promise<Json> => {
    const r = await tool(f.voo, `channels.${verb}`, input)
    need(r.isError !== true, `channels.${verb} by the soul: ${JSON.stringify(r.content)}`)
    return r.structuredContent.output.data as Json
  }
  const byAgent = async (verb: string, input: Json): Promise<Json> => {
    const r = await askAgent(f.run, ['channels', verb, '--json', JSON.stringify(input), '--json'])
    need(r.status === 0, `channels ${verb} by the agent left with ${r.status}: ${r.stderr}`)
    return JSON.parse(r.stdout) as Json
  }
  const seenBySoul = async (): Promise<string[]> => {
    const r = await tool(f.voo, 'users.list', {})
    need(r.isError !== true, `users.list: ${JSON.stringify(r.content)}`)
    return (r.structuredContent.output.users as Json[]).map(u => u.id as string)
  }

  const app = await f.app()
  const byPerson = async (name: string, args: Json): Promise<Json> => (await app.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
  const over = new AbortController()
  let room = ''
  try {
    await f.step('n. the person, a soul and an agent are in one list, in one shape', async () => {
      // `voo` is isolated here, whatever a step before gave it.
      await f.client().request({ t: 'being-reach', being: f.voo.id, desks: 'own', house: 'no' })
      const back = await f.connect(f.voo, { type: 'soul', id: ids.soul, name: names.soul })
      need(!back.error, `voo was not let in: ${back.error?.message}`)
      room = (await byPerson('create', { name: ROOM })).channel.id as string
      for (const agent of [f.voo.id, ids.agent]) await byPerson('join', { channel: room, agent })

      const answers = [await bySoul('members', { canal: ROOM }), await byAgent('members', { canal: ROOM })]
      for (const answer of answers) {
        const rows = answer.members as Json[]
        same(rows.map(m => [m.type, m.id, m.name, m.role]), [
          ['human', ids.person, names.person, 'moderator'], ['soul', ids.soul, names.soul, 'member'], ['agent', ids.agent, names.agent, 'member'],
        ], 'who is in the room')
        for (const m of rows) same(Object.keys(m).filter(k => k !== 'owner'), ['type', 'id', 'name', 'role', 'muted', 'since', 'by', 'alive', 'path'], `the shape of ${m.name}`)
        same(rows.map(m => m.by), ['self', ids.person, ids.person], 'who put each one there')
        same(rows.map(m => m.owner ?? null), [null, null, ids.person], 'whose each one is')
        same([rows[0]!.alive, rows[0]!.path], [true, 'screen'], 'how the person hears')
        same([answer.owner.id, answer.owner.name], [ids.person, names.person], 'the owner of the room')
        noSeat(answer, 'the members')
      }
      return JSON.stringify(answers[0]!.members)
    }, 60_000)

    await f.step('o. in a room of the soul, the person is in the list once she speaks', async () => {
      const channel = (await bySoul('create', { name: HIS })).channel.id as string
      const who = async (): Promise<string[]> => ((await bySoul('members', { canal: HIS })).members as Json[]).map(m => m.id as string)
      same(await who(), [ids.soul], 'before she speaks')
      await byPerson('say', { channel, text: 'Cheguei.' })
      await byPerson('say', { channel, text: 'Ainda aqui.' })
      same(await who(), [ids.soul, ids.person], 'after she spoke twice')
      const { owner } = await bySoul('members', { canal: HIS })
      same([owner.kind, owner.id], ['agent', ids.soul], 'the owner did not change')
      return JSON.stringify(await who())
    })

    await f.step('p. an isolated soul sees who is in a room with it, and nobody else', async () => {
      const card = async (user: string): Promise<Json> => tool(f.voo, 'users.card', { user })
      const seen = await seenBySoul()
      need([ids.person, ids.soul, ids.agent].every(id => seen.includes(id)), `one of the room is missing: ${JSON.stringify(seen)}`)
      need(!seen.includes(f.observer.id), 'it sees who is in no room with it')
      const read = await card(ids.agent)
      need(read.isError !== true && read.structuredContent.output.data.user.id === ids.agent, `the card of the agent: ${JSON.stringify(read)}`)
      need((await card(f.observer.id)).isError === true, 'it read the card of who is in no room with it')
      await byPerson('remove', { channel: room, agent: ids.agent })
      const after = await seenBySoul()
      const refused = (await card(ids.agent)).isError === true
      await byPerson('join', { channel: room, agent: ids.agent })
      need(!after.includes(ids.agent) && refused, `it still sees who left: ${JSON.stringify(after)}, card refused: ${refused}`)
      return `${JSON.stringify(seen)}; with the agent out: ${JSON.stringify(after)}`
    })

    await f.step('q. a speech is delivered once to each one, and none goes to the person', async () => {
      const events = await f.listen(f.voo, over.signal)
      const said = await byPerson('say', { channel: room, text: 'Uma vez, da pessoa.' })
      same(Object.keys(said.receipts).sort(), [f.voo.id, ids.agent].sort(), 'who the speech of the person went to')
      const fromSoul = await bySoul('say', { canal: ROOM, text: 'Uma vez, da alma.' })
      same((fromSoul.delivered as Json[]).map(d => d.id), [ids.agent], 'who the speech of the soul went to')
      const fromAgent = await byAgent('say', { canal: ROOM, text: 'Uma vez, do painel.' })
      same((fromAgent.delivered as Json[]).map(d => d.id), [ids.soul], 'who the speech of the agent went to')
      for (const answer of [fromSoul, fromAgent]) noSeat(answer, 'what became of the speech')
      const times = (text: string): number => events.filter(e => String(e.body).includes(text)).length
      for (let i = 0; times('Uma vez, do painel.') === 0; i++) { need(i < 100, `the soul did not hear the agent: ${JSON.stringify(events)}`); await sleep(100) }
      await sleep(1_000) // time for a second copy to come
      same([times('Uma vez, da pessoa.'), times('Uma vez, da alma.'), times('Uma vez, do painel.')], [1, 0, 1], 'how many times the soul heard each')
      return `the soul heard two speeches, once each; delivered: ${JSON.stringify([fromSoul.delivered, fromAgent.delivered])}`
    }, 60_000)

    await f.step('r. a poll of the agent names its author, who it calls and who voted by their ids', async () => {
      // By default the person is not called.
      const plain = await byAgent('poll', { canal: ROOM, question: 'Só os agentes?' })
      same((plain.to as Json[]).map(t => t.id), [ids.soul], 'who a poll calls when it names nobody')
      await bySoul('vote', { canal: ROOM, poll: plain.seq, vote: '1' })

      const opened = await byAgent('poll', { canal: ROOM, question: 'Os dois?', to: [ids.soul, ids.person] })
      same((opened.to as Json[]).map(t => [t.id, t.name]), [[ids.soul, names.soul], [ids.person, names.person]], 'who it calls')
      await bySoul('vote', { canal: ROOM, poll: opened.seq, vote: '1' })
      const lineOf = (data: Json): Json => {
        const line = (data.lines as Json[]).find(l => l.seq === opened.seq)
        need(line, `no line of the poll: ${JSON.stringify(data.lines)}`)
        return line
      }
      const open = await bySoul('read', { canal: ROOM })
      const line = lineOf(open)
      same([line.from.type, line.from.id], ['agent', ids.agent], 'the author')
      same((line.poll.to as Json[]).map(t => t.id), [ids.soul, ids.person], 'the called, in the read')
      same((line.pollState.tally as Json[]).flatMap(t => (t.voters as Json[]).map(v => v.id)), [ids.soul], 'who voted, open')
      await byPerson('vote', { channel: room, poll: opened.seq, vote: 2 })
      const closed = await byAgent('read', { canal: ROOM })
      const { state, result } = lineOf(closed).pollState as Json
      same([state, (result.tally as Json[]).flatMap(t => (t.voters as Json[]).map(v => v.id))], ['closed', [ids.soul, ids.person]], 'who voted, closed')
      for (const answer of [plain, opened, open, closed]) noSeat(answer, 'the poll')
      return JSON.stringify(result)
    }, 60_000)
  } finally {
    over.abort()
    app.close()
  }
}
