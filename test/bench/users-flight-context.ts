// The context steps of the users flight (users-flight.ts calls them; this file runs nothing by itself): the person, a soul and an
// agent each keep their own object in a room (`channels props`), and none of the three finds another's anywhere.
// `contextSteps` needs the agent's pane alive: call it before any step that restarts the tetherd. `contextAfterRestart` comes after
// it and restarts the tetherd itself.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askAgent } from './users-flight-card.ts'
import type { RoomFlight } from './users-flight-room.ts'

type Json = Record<string, any>

const ROOM = 'voo-contexto'
const PERSON_OWN = { marca: 'so-da-pessoa' }
const SOUL_OWN = { marca: 'so-da-alma' }
const AGENT_OWN = { marca: 'so-do-agente' }

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

export async function contextSteps<B>(f: RoomFlight<B>): Promise<void> {
  const need: RoomFlight<B>['need'] = f.need
  const { ids, names } = f
  const tool = async (id: string, input: Json): Promise<Json> => {
    const { result, error } = await f.rpc(f.voo, 'tools/call', { name: 'run', arguments: { id, input } })
    need(!error, `${id}: ${JSON.stringify(error)}`)
    need(result.isError !== true, `${id}: ${JSON.stringify(result.content)}`)
    return result as Json
  }
  const agent = async (args: string[]): Promise<string> => {
    const r = await askAgent(f.run, args)
    need(r.status === 0, `${args.join(' ')} by the agent left with ${r.status}: ${r.stderr}`)
    return r.stdout
  }
  const agentChannels = (verb: string, input: Json): Promise<string> => agent(['channels', verb, '--json', JSON.stringify(input), '--json'])

  await f.step('s. each one keeps its own object in a room, and finds no other', async () => {
    const app = await f.app()
    const over = new AbortController()
    try {
      const byPerson = async (name: string, args: Json): Promise<Json> => (await app.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
      await f.client().request({ t: 'being-reach', being: f.voo.id, desks: 'own', house: 'no' })
      const back = await f.connect(f.voo, { type: 'soul', id: ids.soul, name: names.soul })
      need(!back.error, `voo was not let in: ${back.error?.message}`)
      const room = (await byPerson('create', { name: ROOM })).channel.id as string
      for (const seat of [f.voo.id, ids.agent]) await byPerson('join', { channel: room, agent: seat })

      await byPerson('props', { channel: room, set: PERSON_OWN })
      await tool('channels.props', { canal: ROOM, set: SOUL_OWN })
      await agentChannels('props', { canal: ROOM, set: AGENT_OWN })

      const events = await f.listen(f.voo, over.signal)
      await byPerson('say', { channel: room, text: 'Contexto, da pessoa.' })
      await agentChannels('say', { canal: ROOM, text: 'Contexto, do painel.' })
      for (let i = 0; !['da pessoa', 'do painel'].every(t => events.some(e => String(e.body).includes(`Contexto, ${t}.`))); i++) {
        need(i < 100, `the soul did not hear both: ${JSON.stringify(events)}`)
        await sleep(100)
      }

      const users = [ids.person, ids.soul, ids.agent]
      const seen: Record<'person' | 'soul' | 'agent', unknown[]> = {
        person: [await byPerson('props', { channel: room })],
        soul: [(await tool('channels.props', { canal: ROOM })).structuredContent],
        agent: [await agentChannels('props', { canal: ROOM })],
      }
      const own = { person: PERSON_OWN.marca, soul: SOUL_OWN.marca, agent: AGENT_OWN.marca }
      for (const who of ['person', 'soul', 'agent'] as const) need(JSON.stringify(seen[who]).includes(own[who]), `${who} does not read its own: ${JSON.stringify(seen[who])}`)

      for (const name of ['members', 'history']) seen.person.push(await byPerson(name, { channel: room }))
      seen.person.push(await byPerson('list', {}))
      for (const user of users) seen.person.push((await f.client().request({ t: 'user-card', user })))
      for (const verb of ['members', 'read']) {
        seen.soul.push(await tool(`channels.${verb}`, { canal: ROOM }))
        seen.agent.push(await agentChannels(verb, { canal: ROOM }))
      }
      seen.soul.push(await tool('channels.list', {}), await tool('users.list', {}))
      seen.agent.push(await agentChannels('list', {}), await agent(['users', 'list', '--json']))
      for (const user of users) {
        seen.soul.push(await tool('users.card', { user }))
        seen.agent.push(await agent(['users', 'card', user]))
      }
      seen.soul.push(events)

      for (const who of ['person', 'soul', 'agent'] as const) {
        const all = JSON.stringify(seen[who])
        for (const [other, mark] of Object.entries(own)) need(other === who || !all.includes(mark), `${who} finds the object of ${other}`)
      }

      // The other ways: an argument saying whose, and the app's request by a client that is not the app.
      const named = await f.rpc(f.voo, 'tools/call', { name: 'run', arguments: { id: 'channels.props', input: { canal: ROOM, user: ids.person, agent: ids.agent } } })
      const answer = JSON.stringify(named)
      need(!answer.includes(PERSON_OWN.marca) && !answer.includes(AGENT_OWN.marca), `naming another gave its object: ${answer}`)
      const refused = await f.client().request({ t: 'ext-request', ext: 'channels', name: 'props', args: { channel: room } }).then(
        r => `answered ${JSON.stringify(r)}`, (e: { code?: string }) => String(e.code))
      need(refused === 'not-moderator', `the request by a client of kind test: ${refused}`)
      return `each read its own, none found another's (${events.length} events); by another way: ${refused}`
    } finally {
      over.abort()
      app.close()
    }
  }, 120_000)
}

export async function contextAfterRestart<B>(f: RoomFlight<B>): Promise<void> {
  const need: RoomFlight<B>['need'] = f.need
  const { ids, names } = f

  await f.step('t. each object outlives the tetherd', async () => {
    await f.restart()
    const back = await f.connect(f.voo, { type: 'soul', id: ids.soul, name: names.soul })
    need(!back.error, `voo was not let in: ${back.error?.message}`)
    const app = await f.app()
    try {
      const byPerson = async (name: string, args: Json): Promise<Json> => (await app.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
      const room = ((await byPerson('list', {})).channels as Json[]).find(c => c.name === ROOM)?.id as string
      need(room, `the room ${ROOM} is gone`)
      const mine = (await byPerson('props', { channel: room })).props
      need(JSON.stringify(mine) === JSON.stringify(PERSON_OWN), `the person reads ${JSON.stringify(mine)}`)
      const { result, error } = await f.rpc(f.voo, 'tools/call', { name: 'run', arguments: { id: 'channels.props', input: { canal: ROOM } } })
      const soul = result?.structuredContent?.output?.data?.props
      need(!error && JSON.stringify(soul) === JSON.stringify(SOUL_OWN), `the soul reads ${JSON.stringify(error ?? result)}`)
      // The agent of the flight has no session to resume: its pane does not come back, so its object is looked at where it is kept.
      const file = JSON.parse(readFileSync(join(f.run, 'home', 'channels', room, 'props.json'), 'utf8')) as Json
      const kept = file.members[ids.agent]?.props
      need(JSON.stringify(kept) === JSON.stringify(AGENT_OWN), `props.json keeps for the agent: ${JSON.stringify(kept)}`)
      return 'the person and the soul read theirs the same; the agent does not come back ("no session to resume"), its object is still in the props.json of the room'
    } finally { app.close() }
  }, 120_000)
}
