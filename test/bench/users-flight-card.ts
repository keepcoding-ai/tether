// The card steps of the users flight (users-flight.ts calls `cardSteps`; this file runs nothing by itself).
// The agent of the pane writes and reads from inside its own process: its command (`parkedAgent`) is a script that waits for
// requests in the run folder and runs the CLI with the environment its pane got, so its key never leaves that process.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { DaemonClient } from '../../src/daemon/client.ts'

type Json = Record<string, any>

export interface CardFlight<B> {
  step(name: string, body: () => Promise<string>, ms?: number): Promise<void>
  need(ok: unknown, what: string): asserts ok
  /** A being's JSON-RPC call, and its connection (with `identity`, declaring it). */
  rpc(as: B, method: string, params: Json): Promise<Json>
  connect(as: B, identity?: Json): Promise<Json>
  /** The client of the pipe as it is now: a restart makes another. */
  client(): DaemonClient
  restart(): Promise<void>
  /** `voo` says it is `ids.soul`; `observer` said nothing. */
  voo: B & { id: string }
  observer: B & { id: string }
  ids: { person: string; soul: string; agent: string }
  /** The folder given to `parkedAgent`. */
  run: string
}

/**
 * The value of TETHER_SOUL_CMD that makes the flight's agent answer this module; set it before the tetherd starts. It ends in
 * `--`, so the flags tetherd adds are the script's.
 */
export function parkedAgent(run: string): string {
  const dir = join(run, 'agent')
  mkdirSync(dir, { recursive: true })
  const script = join(dir, 'parked.cjs')
  const cli = resolve(import.meta.dirname, '..', '..', 'bin', 'tether.mjs')
  writeFileSync(script, `const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process')
const dir = ${JSON.stringify(dir)}
setInterval(() => {
  for (let n = 1; fs.existsSync(path.join(dir, 'ask-' + n + '.json')); n++) {
    const answer = path.join(dir, 'answer-' + n + '.json')
    if (fs.existsSync(answer)) continue
    const argv = JSON.parse(fs.readFileSync(path.join(dir, 'ask-' + n + '.json'), 'utf8'))
    const r = spawnSync(process.execPath, [${JSON.stringify(cli)}, ...argv], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    fs.writeFileSync(answer + '.tmp', JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }))
    fs.renameSync(answer + '.tmp', answer)
  }
}, 200)
`)
  return `"${process.execPath}" "${script}" --`
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
let asked = 0

/** Runs `tether <args>` from inside the pane of the agent, with the environment it got. `run`: the folder given to `parkedAgent`. */
export async function askAgent(run: string, args: readonly string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  const dir = join(run, 'agent')
  const n = ++asked
  const ask = join(dir, `ask-${n}.json`)
  writeFileSync(`${ask}.tmp`, JSON.stringify(args))
  renameSync(`${ask}.tmp`, ask)
  const answer = join(dir, `answer-${n}.json`)
  for (let i = 0; !existsSync(answer); i++) {
    if (i >= 200) throw new Error('the agent did not answer')
    await sleep(100)
  }
  return JSON.parse(readFileSync(answer, 'utf8'))
}

export async function cardSteps<B>(f: CardFlight<B>): Promise<void> {
  const need: CardFlight<B>['need'] = f.need
  const asAgent = (...args: string[]): ReturnType<typeof askAgent> => askAgent(f.run, ['users', 'card', ...args])
  const agentCard = async (...args: string[]): Promise<Json> => {
    const r = await asAgent(...args)
    need(r.status === 0, `the agent's users card left with ${r.status}: ${r.stderr}`)
    return JSON.parse(r.stdout) as Json
  }
  /** The tool result of `users.card`, an error included. */
  const tool = async (as: B, input: Json): Promise<Json> => {
    const { result, error } = await f.rpc(as, 'tools/call', { name: 'run', arguments: { id: 'users.card', input } })
    need(!error, `users.card: ${JSON.stringify(error)}`)
    return result as Json
  }
  const beingCard = async (as: B, input: Json): Promise<Json> => {
    const r = await tool(as, input)
    need(r.isError !== true, `users.card: ${JSON.stringify(r.content)}`)
    return r.structuredContent.output.data.card as Json
  }
  const personReads = async (user?: string): Promise<Json> => (await f.client().request({ t: 'user-card', ...(user !== undefined ? { user } : {}) })).card!

  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpRlAAAAABJRU5ErkJggg==' // secret-guard:allow (a 1x1 PNG)
  const person = { avatar: '🧑', bio: 'Sou a pessoa do voo.', cidade: 'Recife' }
  const soul = { avatar: image, bio: 'Sou a alma do voo.', nivel: 3 }
  const agent = { avatar: 'https://example.com/parado.png', bio: 'Sou o agente parado.', ocupado: false, reach: 'all', type: 'human' }
  const same = (got: Json, want: Json, who: string): void => need(JSON.stringify(got) === JSON.stringify(want), `${who}: ${JSON.stringify(got).slice(0, 300)}`)
  const brief = (got: Json, who: string): void => {
    need(/^\[imagem embutida image\/png, \d+ KB\]$/.test(got.avatar), `${who}: the image was not summarized: ${String(got.avatar).slice(0, 100)}`)
    same({ ...got, avatar: image }, soul, who)
  }

  await f.step('i. each writes its card, and the other two read it', async () => {
    // `voo` is isolated and does not reach the pane of the person: it gets the reach to read the agent's card.
    await f.client().request({ t: 'being-reach', being: f.voo.id, desks: 'all', house: 'yes' })
    const said = await f.connect(f.voo)
    need(!said.error, `voo was not let in: ${said.error?.message}`)
    await f.client().request({ t: 'user-card-set', card: person })
    await beingCard(f.voo, { set: soul })
    await agentCard('--set', JSON.stringify(agent))
    same(await personReads(f.ids.soul), soul, 'the person reads the soul')
    same(await personReads(f.ids.agent), agent, 'the person reads the agent')
    same(await beingCard(f.voo, { user: f.ids.person }), person, 'the soul reads the person')
    same(await beingCard(f.voo, { user: f.ids.agent }), agent, 'the soul reads the agent')
    same((await agentCard(f.ids.person)).card, person, 'the agent reads the person')
    brief((await agentCard(f.ids.soul)).card, 'the agent reads the soul')
    return `three cards written, each read by the other two; the agent's: ${JSON.stringify(await personReads(f.ids.agent))}`
  }, 120_000)

  await f.step('j. nobody writes the card of another', async () => {
    const byAgent = await asAgent(f.ids.person, '--set', '{"bio":"invadido"}')
    need(byAgent.status !== 0 && /só o seu cartão/.test(byAgent.stderr), `the agent was not refused: ${byAgent.status} ${byAgent.stdout}${byAgent.stderr}`)
    const byBeing = await tool(f.voo, { user: f.ids.agent, set: { bio: 'invadido' } })
    need(byBeing.isError === true && /só o seu cartão/.test(JSON.stringify(byBeing.content)), `the soul was not refused: ${JSON.stringify(byBeing)}`)
    same(await personReads(), person, 'the card of the person')
    same(await personReads(f.ids.agent), agent, 'the card of the agent')
    return byAgent.stderr.trim()
  }, 60_000)

  await f.step('k. the cards outlive the tetherd', async () => {
    await f.restart()
    same(await personReads(), person, 'the card of the person')
    same(await personReads(f.ids.soul), soul, 'the card of the soul')
    same(await personReads(f.ids.agent), agent, 'the card of the agent')
    return 'the three are the same after the restart'
  }, 120_000)

  await f.step('l. an embedded image: summarized to a being, whole to the person', async () => {
    const said = await f.connect(f.observer)
    need(!said.error, `the observer was not let in: ${said.error?.message}`)
    const seen = await beingCard(f.observer, { user: f.ids.soul })
    brief(seen, 'the observer reads the soul')
    const whole = (await personReads(f.ids.soul)).avatar
    need(whole === image, `the person got another avatar: ${String(whole).slice(0, 100)}`)
    return `being: ${seen.avatar}; person: ${image.length} characters, the image as written`
  })

  await f.step('m. a being does not declare the registry id of another', async () => {
    const r = await f.connect(f.observer, { type: 'agent', id: f.voo.id.toUpperCase(), name: 'Impostor' })
    need(r.error && !r.result, `it was let in: ${JSON.stringify(r)}`)
    return `${r.error.code}: ${r.error.message}`
  })

  await f.step('u. the card of the person says how she was shown before, and no other card does', async () => {
    const was = [{ id: 'user', name: 'usuário' }]
    const forged = [{ id: 'user', name: 'forjado' }]
    const userOf = async (user: string): Promise<Json> => {
      const r = await tool(f.voo, { user })
      need(r.isError !== true, `users.card: ${JSON.stringify(r.content)}`)
      return r.structuredContent.output.data.user as Json
    }
    // The name the soul goes by, so declaring it again changes nothing but the field the tether must not read.
    const { name } = (await f.client().request({ t: 'user-card', user: f.ids.soul })).user!
    const said = await f.connect(f.voo, { type: 'soul', id: f.ids.soul, name, was: forged })
    need(!said.error, `voo was not let in: ${said.error?.message}`)
    // A list is no value of a card, so it may be refused; a text is taken. Neither reaches `user`.
    await tool(f.voo, { set: { was: forged } })
    await beingCard(f.voo, { set: { was: 'forjado' } })
    const person = await userOf(f.ids.person)
    need(JSON.stringify(person.was) === JSON.stringify(was), `the person: ${JSON.stringify(person)}`)
    const byApp = (await f.client().request({ t: 'user-card' })).user as Json
    need(JSON.stringify(byApp.was) === JSON.stringify(was), `the request: ${JSON.stringify(byApp)}`)
    for (const user of [f.ids.agent, f.ids.soul]) {
      const other = await userOf(user)
      need(!('was' in other), `${user} has was: ${JSON.stringify(other)}`)
    }
    return JSON.stringify(person)
  })
}
