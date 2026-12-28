// Bench flight of the users: `node test/bench/users-flight.ts`. The person, a being and the agent of a pane come out of one
// question, `users.list`, in one shape; the three speak in a room, and each line says who spoke; each has a card.
// A tetherd of this worktree (functions-flight-daemon.ts), with no app and no window, on a home, a user folder and a pipe of its
// own. Two beings: `voo` says it is a soul; `observer`, of total reach, says nothing and asks the questions. Their keys go from
// their private files straight into the header, and are never printed.
// It ends only the processes it started, by identity, and leaves its folder (C:/atrium/.tmp/users-bench/<time>) in place.
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath, BEING_EVENT, BEING_IDENTITY } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { defaultTetherHome, samePath } from '../../src/core/paths.ts'
import { askAgent, cardSteps, parkedAgent } from './users-flight-card.ts'
import { roomSteps } from './users-flight-room.ts'
import { contextAfterRestart, contextSteps } from './users-flight-context.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'

type Json = Record<string, any>

const root = resolve(import.meta.dirname, '..', '..')
const daemonEntry = join(import.meta.dirname, 'functions-flight-daemon.ts')
// The bench folders live in the scratch folder of the checkout this worktree hangs from (<checkout>/.tmp/wt/<name>).
const run = join(resolve(root, '..', '..', 'users-bench'), new Date().toISOString().replace(/[:.]/g, '-'))
const home = join(run, 'home')
const user = join(run, 'user')
const pipe = `\\\\.\\pipe\\tether-users-bench-${process.pid}`

// ---------- the environment: nothing of the pane this runs in reaches a child ----------

const inherited = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(k)) delete process.env[k]
const defaults = {
  home: [defaultTetherHome(inherited), inherited.TETHER_HOME],
  user: [join(homedir(), '.tether'), inherited.TETHER_USER_DIR],
  pipe: [`\\\\.\\pipe\\tether-${userInfo().username}`, inherited.TETHER_PIPE],
}
for (const [what, mine] of [['home', home], ['user', user], ['pipe', pipe]] as const) {
  if (defaults[what].some(d => d !== undefined && samePath(d, mine))) throw new Error(`refused: the bench ${what} is a default one (${mine})`)
}
Object.assign(process.env, {
  TETHER_HOME: home, TETHER_USER_DIR: user, TETHER_PIPE: pipe, TETHER_NODE: process.execPath, TETHER_NO_SHORTCUT_HEAL: '1',
  // An agent that launches no model: a process that runs the CLI in its pane when the flight asks.
  TETHER_SOUL_CMD: parkedAgent(run),
})

// ---------- small things ----------

const PERSON = { id: userInfo().username, name: 'Pessoa do Voo' }
const SOUL = { type: 'soul', id: 'voo-soul', name: 'Alma do Voo' }
const PANE_NAME = 'Parado'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what) }
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`deadline of ${ms / 1000} s: ${what}`)), ms) })])
  } finally { clearTimeout(timer) }
}

let failures = 0
/** One step, one line. `body` returns what was seen; what it throws is the FAIL. */
async function step(name: string, body: () => Promise<string>, ms = 30_000): Promise<void> {
  try { console.log(`PASS ${name}: ${await within(ms, name, body())}`) } catch (e) {
    failures++
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// ---------- the beings, as MCP clients ----------

interface Being { id: string; keyPath: string; session?: string }
let url = ''
let seq = 0

/** The JSON-RPC answer, an error included. */
async function rpc(as: Being, method: string, params: Json): Promise<Json> {
  const r = await fetch(`${url}/mcp/${as.id}`, {
    method: 'POST', signal: AbortSignal.timeout(20_000),
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${readFileSync(as.keyPath, 'utf8').trim()}`, ...(as.session && method !== 'initialize' ? { 'mcp-session-id': as.session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  })
  const text = await r.text()
  as.session = r.headers.get('mcp-session-id') ?? as.session
  need(r.ok, `${method}: HTTP ${r.status}`)
  return JSON.parse(text) as Json
}
const connect = (as: Being, identity?: Json): Promise<Json> => rpc(as, 'initialize', {
  protocolVersion: '2025-06-18', clientInfo: { name: 'users-flight', version: '1' },
  capabilities: identity ? { experimental: { [BEING_IDENTITY]: identity } } : {},
})
/** A verb of the channels, by a being: its data. */
async function channels(as: Being, verb: string, input: Json): Promise<Json> {
  const { result, error } = await rpc(as, 'tools/call', { name: 'run', arguments: { id: `channels.${verb}`, input } })
  need(!error && result.isError !== true, `channels.${verb} by ${as.id}: ${JSON.stringify(error ?? result.content)}`)
  return result.structuredContent.output.data as Json
}
/** The events of the being from now on, on the stream of the session it already has. */
async function listen(as: Being, until: AbortSignal): Promise<Json[]> {
  const got: Json[] = []
  const r = await fetch(`${url}/mcp/${as.id}`, {
    signal: until,
    headers: { accept: 'text/event-stream', authorization: `Bearer ${readFileSync(as.keyPath, 'utf8').trim()}`, 'mcp-session-id': as.session! },
  })
  need(r.ok && r.body, `the events of ${as.id}: HTTP ${r.status}`)
  void (async () => {
    const text = new TextDecoder()
    let rest = ''
    for await (const part of r.body!) {
      const lines = (rest + text.decode(part, { stream: true })).split('\n')
      rest = lines.pop()!
      for (const l of lines) if (l.startsWith('data:')) {
        const m = JSON.parse(l.slice(5)) as Json
        if (m.method === BEING_EVENT) got.push(m.params as Json)
      }
    }
  })().catch(() => {}) // the end of the step aborts it
  return got
}
async function users(as: Being): Promise<Json[]> {
  const { result, error } = await rpc(as, 'tools/call', { name: 'run', arguments: { id: 'users.list', input: {} } })
  need(!error && result.isError !== true, `users.list: ${JSON.stringify(error ?? result.content)}`)
  return result.structuredContent.output.users as Json[]
}

// ---------- the tetherd ----------

let daemon: ChildProcess | undefined
let owned: Owned | undefined
let client: DaemonClient | undefined

async function startTetherd(): Promise<void> {
  const out = openSync(join(run, 'tetherd.out'), 'a')
  const child = daemon = spawn(process.execPath, [daemonEntry], { cwd: run, env: process.env, stdio: ['ignore', out, out, 'ipc'], windowsHide: true })
  const ready = new Promise<void>((done, fail) => {
    child.on('message', (m: Json) => { if (m.ready) done() })
    child.once('exit', code => fail(new Error(`the bench tetherd left (code ${code}): see ${join(run, 'tetherd.out')}`)))
  })
  ready.catch(() => {}) // heard below; after `ready`, leaving is no failure
  owned = await claim(child.pid!, { cmdIncludes: daemonEntry, what: 'bench tetherd' })
  await ready
  // A tetherd that was ended by force leaves its address behind: the one read has to answer.
  const answers = async (): Promise<boolean> => {
    if (!existsSync(beingEndpointPath(home))) return false
    url = (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }).url
    return fetch(url, { signal: AbortSignal.timeout(2_000) }).then(async r => { await r.arrayBuffer(); return true }, () => false)
  }
  for (let i = 0; !(await answers()); i++) { need(i < 100, 'the beings are not served'); await sleep(100) }
  need(url.startsWith('http://localhost:'), `the entry is not on localhost: ${url}`)
  client = await DaemonClient.open(pipe, 'test', { home })
}

async function stopTetherd(): Promise<void> {
  const child = daemon
  if (child && child.exitCode === null) {
    const gone = new Promise<void>(done => child.once('exit', () => done()))
    await client?.request({ t: 'shutdown' }).catch(() => {})
    await Promise.race([gone, sleep(20_000)])
    if (child.exitCode === null && owned) await killOwned(owned, { tree: true })
  }
  client?.close()
  daemon = undefined
  owned = undefined
  client = undefined
}

async function land(): Promise<void> {
  await stopTetherd().catch(e => console.log(`cleanup: tetherd: ${(e as Error).message}`))
  // The hosts of terminals and of processes outlive their tetherd by design: the ones of this run's home end here.
  for (const name of ['tether-ptyd.exe', 'tether-procd.exe']) {
    for (const host of await findProcesses({ name, cmdIncludes: run })) await killOwned(host, { tree: true })
  }
  await sleep(500)
  const left: string[] = []
  for (const name of ['node.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe', 'tether-soul.exe']) {
    for (const p of await findProcesses({ name, cmdIncludes: run })) left.push(`${p.name} ${p.pid}`)
  }
  console.log(`processes left of this run: ${left.length ? left.join(', ') : 'none'}; folder kept: ${run}`)
}

// ---------- the flight ----------

async function flight(): Promise<void> {
  mkdirSync(home, { recursive: true })
  mkdirSync(user, { recursive: true })
  writeFileSync(join(user, 'settings.json'), `${JSON.stringify({ extensions: { enabled: ['soul', 'channels'], channels: { moderatorName: PERSON.name } } }, null, 2)}\n`)
  console.log(`bench: ${run}`)
  const beings = new BeingRegistry(home, m => console.log(m))
  const add = async (name: string, total: boolean): Promise<Being> => {
    const { being, keyPath } = await beings.add(name, total ? { desks: 'all', house: 'yes' } : { desks: 'own', house: 'no' })
    return { id: being.id, keyPath }
  }
  const voo = await add('voo', false)
  const observer = await add('observer', true)
  await within(60_000, 'tetherd', startTetherd())

  const said = await connect(voo, SOUL)
  need(!said.error, `the being was not let in: ${said.error?.message}`)
  const quiet = await connect(observer)
  need(!quiet.error, `the observer was not let in: ${quiet.error?.message}`)
  const slotId = (await client!.request({ t: 'create', kind: 'soul', cwd: run, name: PANE_NAME, start: true })).slot!.slotId

  await step('a. one question, three users, one shape', async () => {
    const all = await users(observer)
    const three = [PERSON.id, SOUL.id, slotId].map(id => all.find(u => u.id === id))
    need(three.every(Boolean), `one is missing: ${JSON.stringify(all)}`)
    need(three.map(u => u!.type).join() === 'human,soul,agent', `the types: ${JSON.stringify(three)}`)
    need(three[1]!.name === SOUL.name && three[2]!.name === PANE_NAME, `the names: ${JSON.stringify(three)}`)
    for (const u of all) {
      const keys = Object.keys(u).sort().join()
      need(keys === (u.type === 'agent' ? 'id,name,owner,type' : 'id,name,type') && Object.values(u).every(v => typeof v === 'string'), `another shape: ${JSON.stringify(u)}`)
    }
    need(three[2]!.owner === PERSON.id, `the agent is not the person's: ${JSON.stringify(three[2])}`)
    return JSON.stringify(three)
  })

  await step('b. the person has her own id and name', async () => {
    const all = await users(observer)
    const humans = all.filter(u => u.type === 'human')
    need(humans.length === 1 && humans[0]!.id === PERSON.id && humans[0]!.name === PERSON.name, `the person: ${JSON.stringify(humans)}`)
    need(!all.some(u => u.id === 'user'), 'someone is still called user')
    return JSON.stringify(humans[0])
  })

  await step('c. the id of the person is refused to a being', async () => {
    const before = JSON.stringify(await users(observer))
    const r = await connect(observer, { type: 'agent', id: PERSON.id.toUpperCase(), name: 'Outra' })
    need(r.error && !r.result, `it was let in: ${JSON.stringify(r)}`)
    need(/outro usuário/.test(r.error.message), `refused for another reason: ${r.error.message}`)
    const again = await connect(observer)
    need(!again.error, `the server no longer lets it in: ${again.error?.message}`)
    const after = JSON.stringify(await users(observer))
    need(after === before, `the users changed: ${before} -> ${after}`)
    return `${r.error.code}: ${r.error.message}`
  })

  await step('c2. human is refused to a being, even with a free id', async () => {
    const before = JSON.stringify(await users(observer))
    const r = await connect(observer, { type: 'human', id: 'ninguem-ainda', name: 'Outra' })
    need(r.error && !r.result, `it was let in: ${JSON.stringify(r)}`)
    need(r.error.code === -32602 && /pessoa dona/.test(r.error.message) && !/outro usuário/.test(r.error.message), `refused for another reason: ${JSON.stringify(r.error)}`)
    const again = await connect(observer)
    need(!again.error, `the server no longer lets it in: ${again.error?.message}`)
    const after = JSON.stringify(await users(observer))
    need(after === before, `the users changed: ${before} -> ${after}`)
    return `${r.error.code}: ${r.error.message}`
  })

  // The room: what each of the three said, and all that a tool or an event answered about it.
  const SAID = { person: 'Bom dia, sala.', soul: 'Bom dia da alma.', agent: 'Bom dia do painel.', observer: 'Bom dia de quem observa.' }
  const ROOM = 'voo-sala'
  const answers: Json[] = []
  let events: Json[] = []
  const over = new AbortController()
  const by = (lines: Json[], body: string): Json => {
    const line = lines.find(l => l.body === body)
    need(line, `no line "${body}": ${JSON.stringify(lines)}`)
    return line
  }
  const same = (got: Json | undefined, want: Json, what: string): void => {
    const flat = (o: Json | undefined): string => JSON.stringify(Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))
    need(flat(got) === flat(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`)
  }
  const FROM = {
    person: { type: 'human', ...PERSON, role: 'moderator' },
    soul: { ...SOUL, role: 'member' },
    agent: { type: 'agent', id: slotId, name: PANE_NAME, role: 'member' },
  }
  const read = async (as: Being): Promise<Json[]> => {
    const data = await channels(as, 'read', { canal: ROOM })
    answers.push(data)
    return data.lines as Json[]
  }
  const mineOf = (lines: Json[]): string => lines.filter(l => l.mine === true).map(l => l.body).join('|')

  await step('e. the three speak in a room of the person, and each line says who spoke', async () => {
    const back = await connect(voo, SOUL)
    need(!back.error, `voo was not let in: ${back.error?.message}`)
    events = await listen(voo, over.signal)
    // The person's acts go by the pipe as her app's do.
    const app = await DaemonClient.open(pipe, 'app', { home })
    try {
      const ask = async (name: string, args: Json): Promise<Json> => (await app.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
      const channel = (await ask('create', { name: ROOM })).channel.id as string
      for (const agent of [voo.id, slotId, observer.id]) await ask('join', { channel, agent })
      await ask('say', { channel, text: SAID.person })
    } finally { app.close() }
    await channels(voo, 'say', { canal: ROOM, text: SAID.soul })
    const agentSaid = await askAgent(run, ['channels', 'say', ROOM, SAID.agent])
    need(agentSaid.status === 0, `the agent's channels say left with ${agentSaid.status}: ${agentSaid.stderr}`)
    await channels(observer, 'say', { canal: ROOM, text: SAID.observer })

    const lines = await read(voo)
    same(by(lines, SAID.person).from, FROM.person, 'the line of the person')
    same(by(lines, SAID.soul).from, FROM.soul, 'the line of the soul')
    same(by(lines, SAID.agent).from, FROM.agent, 'the line of the agent')
    need(mineOf(lines) === SAID.soul, `mine, for voo: ${mineOf(lines)}`)
    const watched = await read(observer)
    need(mineOf(watched) === SAID.observer, `mine, for the observer: ${mineOf(watched)}`)
    const byAgent = await askAgent(run, ['channels', 'read', ROOM, '--json'])
    need(byAgent.status === 0, `the agent's channels read left with ${byAgent.status}: ${byAgent.stderr}`)
    const agentRead = JSON.parse(byAgent.stdout) as Json
    answers.push(agentRead)
    need(mineOf(agentRead.lines) === SAID.agent, `mine, for the agent: ${mineOf(agentRead.lines)}`)
    return JSON.stringify([SAID.person, SAID.soul, SAID.agent].map(s => by(lines, s).from))
  }, 120_000)

  await step('f. the event that reaches the being says who spoke', async () => {
    const heard = async (body: string): Promise<Json> => {
      const fits = (e: Json): boolean => e.kind === 'message' && String(e.body).includes(body)
      for (let i = 0; !events.some(fits); i++) { need(i < 100, `voo did not hear "${body}": ${JSON.stringify(events)}`); await sleep(100) }
      return events.find(fits)!
    }
    const [person, agent, seen] = [await heard(SAID.person), await heard(SAID.agent), await heard(SAID.observer)]
    same(person.from, FROM.person, 'the event of the person')
    same(agent.from, FROM.agent, 'the event of the agent')
    need(seen.from.being === observer.id, `the event of the observer: ${JSON.stringify(seen.from)}`)
    need(person.data.from_type === 'human' && person.data.from_id === PERSON.id, `the attributes: ${JSON.stringify(person.data)}`)
    need(!events.some(e => String(e.body).includes(SAID.soul)), 'its own speech came back to it')
    return JSON.stringify([person.from, agent.from, seen.from])
  }, 60_000)

  await step('g. the being leaves, and its lines are still its own', async () => {
    await channels(voo, 'leave', { canal: ROOM })
    const line = by(await read(observer), SAID.soul)
    same(line.from, FROM.soul, 'the line of who left')
    return JSON.stringify(line.from)
  })

  await step('h. no answer shows the seat, nor calls the person user', async () => {
    need(answers.length >= 4 && events.length > 0, `there is too little to look at: ${answers.length} reads, ${events.length} events`)
    const all = JSON.stringify([answers, events])
    for (const word of ['"seat"', '"user"']) need(!all.includes(word), `${word} is in: …${all.slice(Math.max(0, all.indexOf(word) - 200), all.indexOf(word) + 50)}`)
    need(!JSON.stringify(answers).includes('"being"'), 'a read shows the being')
    return `${answers.length} reads and ${events.length} events`
  })
  over.abort()

  const flown = {
    step, need, rpc, connect, client: () => client!, restart: async () => { await stopTetherd(); await startTetherd() },
    voo, observer, ids: { person: PERSON.id, soul: SOUL.id, agent: slotId }, run,
  }
  // Before the card steps: (n) to (r) need the agent's pane, and (k) restarts the tetherd. (n) leaves `voo` isolated; (i) gives it
  // the reach it needs.
  const inRoom = {
    ...flown, listen, names: { person: PERSON.name, soul: SOUL.name, agent: PANE_NAME },
    app: () => DaemonClient.open(pipe, 'app', { home }),
  }
  await roomSteps<Being>(inRoom)
  await contextSteps<Being>(inRoom)
  await cardSteps<Being>(flown)
  await contextAfterRestart<Being>(inRoom)

  // Last, with (k): the agent of the flight has no session to resume, so no tetherd after a restart brings its pane back.
  await step('d. the identity outlives the tetherd, with the being away', async () => {
    const pid = daemon!.pid
    await stopTetherd()
    await startTetherd()
    need(daemon!.pid !== pid, 'it is the same tetherd')
    await connect(observer) // `voo` does not come back: its connection ended with a tetherd before this one
    const found = (await users(observer)).find(u => u.id === SOUL.id)
    need(found?.type === SOUL.type && found.name === SOUL.name, `the being is ${JSON.stringify(found)}`)
    return `pid ${pid} -> ${daemon!.pid}; ${JSON.stringify(found)}`
  }, 120_000)

  await step('v. a line written before `from` was the user goes out with the id of today', async () => {
    await connect(observer)
    const { channel } = await channels(observer, 'read', { canal: ROOM })
    const dir = join(home, 'channels', channel.id as string)
    // With the tetherd stopped: a running one keeps the end of the record in memory.
    await stopTetherd()
    const file = join(dir, readdirSync(dir).filter(n => /^\d{6}\.jsonl$/.test(n)).sort().at(-1)!)
    const text = readFileSync(file, 'utf8')
    const last = text.split('\n').filter(Boolean).at(-1)!
    const old = { seq: (JSON.parse(last) as Json).seq + 1, at: new Date().toISOString(), kind: 'message', from: { id: 'user', name: 'usuário', role: 'moderator' }, body: 'Uma fala antiga.' }
    appendFileSync(file, `${text.endsWith('\n') ? '' : '\n'}${JSON.stringify(old)}\n`)
    await startTetherd()
    await connect(observer)
    const lines = (await channels(observer, 'read', { canal: ROOM })).lines as Json[]
    same(by(lines, old.body).from, FROM.person, 'the old line')
    return JSON.stringify(by(lines, old.body).from)
  }, 120_000)
}

try {
  await flight()
} catch (e) {
  failures++
  console.log(`FAIL flight: ${e instanceof Error ? e.stack : String(e)}`)
} finally {
  await land().catch(e => console.log(`cleanup failed: ${(e as Error).message}`))
  console.log(`${failures} FAIL`)
  process.exit(failures ? 1 : 0)
}
