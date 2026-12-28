// The flight of who may do what (#154): `node test/flights/reach.ts`. What a user can do comes from the house and only from it:
// two beings, one isolated and one of total reach, ask for the same; nothing the isolated one writes about itself changes the
// answer; and the pane of an agent never goes beyond the isolated being it was given to, straight or through another pane.
// And a person taken out of a room by its owner is still out after the tetherd restarts, until she takes the room.
// A tetherd of this worktree (../bench/functions-flight-daemon.ts) on a home, a user folder and a pipe of its own, with no app, no
// window and no model: the agents of the panes are a script that waits. The keys of the beings go from their private files
// straight into the header, and are never printed.
// It ends only the processes it started, by identity, and leaves its folder (<checkout>/.tmp/reach-bench/<time>) in place.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { LIMIT_LEFT, limitEntered, type PaneLimited } from '../../app/shared/limit-text.ts'
import { defaultTetherHome, samePath } from '../../src/core/paths.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath, BEING_IDENTITY } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'

type Json = Record<string, any>

const root = resolve(import.meta.dirname, '..', '..')
const daemonEntry = join(root, 'test', 'bench', 'functions-flight-daemon.ts')
const run = join(resolve(root, '..', '..', 'reach-bench'), new Date().toISOString().replace(/[:.]/g, '-'))
const home = join(run, 'home')
const user = join(run, 'user')
const asks = join(run, 'asks')
const pipe = `\\\\.\\pipe\\tether-reach-bench-${process.pid}`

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

// ---------- small things ----------

const PERSON = userInfo().username
const ROOM = 'voo-sala'
const DESK = 'voo-mesa'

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
async function step(name: string, body: () => Promise<string>): Promise<void> {
  try { console.log(`PASS ${name}: ${await within(120_000, name, body())}`) } catch (e) {
    failures++
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// ---------- the agents of the panes: a script that runs the CLI with the environment its pane got, and writes down what the tether tells it ----------

function parkedAgent(): string {
  mkdirSync(asks, { recursive: true })
  const script = join(run, 'parked.cjs')
  writeFileSync(script, `const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process')
const base = path.join(${JSON.stringify(asks)}, String(process.env.TETHER_SLOT_ID))
setInterval(() => {
  for (let n = 1; fs.existsSync(base + '-ask-' + n + '.json'); n++) {
    const answer = base + '-answer-' + n + '.json'
    if (fs.existsSync(answer)) continue
    const argv = JSON.parse(fs.readFileSync(base + '-ask-' + n + '.json', 'utf8'))
    const r = spawnSync(process.execPath, [${JSON.stringify(join(root, 'bin', 'tether.mjs'))}, ...argv], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    fs.writeFileSync(answer + '.tmp', JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }))
    fs.renameSync(answer + '.tmp', answer)
  }
}, 200)
// The tether's MCP server, as the CLI of an agent holds it: a session and its stream.
const listen = async () => {
  const configs = process.argv.flatMap((a, i, all) => (a === '--mcp-config' ? [JSON.parse(fs.readFileSync(all[i + 1], 'utf8'))] : []))
  const server = configs.map(c => c.mcpServers.tether).find(Boolean)
  if (!server) return
  const headers = Object.fromEntries(Object.entries(server.headers).map(([k, v]) => [k, v.replace(/\\$\\{(\\w+)\\}/g, (_, name) => process.env[name] || '')]))
  const params = { protocolVersion: '2025-06-18', clientInfo: { name: 'parked', version: '1' }, capabilities: {} }
  const hello = await fetch(server.url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params }) })
  await hello.text()
  const stream = await fetch(server.url, { headers: { ...headers, accept: 'text/event-stream', 'mcp-session-id': hello.headers.get('mcp-session-id') } })
  if (!stream.ok) throw new Error('stream: HTTP ' + stream.status)
  fs.appendFileSync(base + '-heard.jsonl', JSON.stringify({ method: 'listening' }) + '\\n')
  const text = new TextDecoder()
  let rest = ''
  for await (const part of stream.body) {
    const lines = (rest + text.decode(part, { stream: true })).split('\\n')
    rest = lines.pop()
    for (const l of lines) if (l.startsWith('data:')) fs.appendFileSync(base + '-heard.jsonl', l.slice(5).trim() + '\\n')
  }
}
listen().catch(e => fs.writeFileSync(base + '-deaf.txt', String(e && e.message)))
`)
  // It ends in `--`, so the flags tetherd adds are the script's.
  return `"${process.execPath}" "${script}" --`
}

interface Ran { status: number | null; stdout: string; stderr: string }
const asked = new Map<string, number>()
/** Runs `tether <args>` from inside the pane, with its own identity. */
async function inPane(slotId: string, ...args: string[]): Promise<Ran> {
  const n = (asked.get(slotId) ?? 0) + 1
  asked.set(slotId, n)
  const base = join(asks, slotId)
  writeFileSync(`${base}-ask.tmp`, JSON.stringify(args))
  renameSync(`${base}-ask.tmp`, `${base}-ask-${n}.json`)
  const answer = `${base}-answer-${n}.json`
  for (let i = 0; !existsSync(answer); i++) { need(i < 300, `the pane ${slotId} did not answer: ${args.join(' ')}`); await sleep(100) }
  return JSON.parse(readFileSync(answer, 'utf8')) as Ran
}

/** What the tether told the pane by its stream, in order. */
const heardBy = (slotId: string): Json[] => {
  const file = join(asks, `${slotId}-heard.jsonl`)
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Json) : []
}
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; !ok(); i++) { need(i < 150, `it did not come: ${what}`); await sleep(100) }
}

/** The code of a verb's refusal under `--json`: the CLI writes its data, not its words, to stderr. */
const refusalCode = (r: Ran): unknown => { try { return (JSON.parse(r.stderr) as Json).error } catch { return undefined } }

/** Whether the pane reads the room and has it in its list. The list itself always has to answer. */
async function roomOf(slotId: string): Promise<{ reads: boolean; lists: boolean; said: string }> {
  const read = await inPane(slotId, 'channels', 'read', ROOM, '--json')
  const list = await inPane(slotId, 'channels', 'list', '--all', '--json')
  need(list.status === 0, `channels list left with ${list.status}: ${list.stderr}`)
  need(read.status === 0 || refusalCode(read) === 'unknown-channel', `the read failed for another reason: ${read.stderr}`)
  return { reads: read.status === 0, lists: (JSON.parse(list.stdout) as Json).channels.some((c: Json) => c.name === ROOM), said: read.stderr.trim() }
}
async function reachesRoom(slotId: string, want: boolean, when: string): Promise<string> {
  const got = await roomOf(slotId)
  need(got.reads === want && got.lists === want, `${when}: reads ${got.reads}, lists ${got.lists}, not ${want}`)
  return got.said
}

// ---------- the beings, as MCP clients ----------

interface Being { id: string; keyPath: string; session?: string }
let url = ''
let seq = 0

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
async function connect(as: Being, identity?: Json): Promise<void> {
  const { error } = await rpc(as, 'initialize', {
    protocolVersion: '2025-06-18', clientInfo: { name: 'reach-flight', version: '1' },
    capabilities: identity ? { experimental: { [BEING_IDENTITY]: identity } } : {},
  })
  need(!error, `${as.id} was not let in: ${error?.message}`)
}
/** A verb by a being: its data, or the refusal in words. */
async function verb(as: Being, id: string, input: Json): Promise<{ data?: Json; refused?: string }> {
  const { result, error } = await rpc(as, 'tools/call', { name: 'run', arguments: { id, input } })
  if (error || result.isError === true) return { refused: JSON.stringify(error ?? result.content) }
  return { data: result.structuredContent.output.data as Json }
}
async function done(as: Being, id: string, input: Json): Promise<Json> {
  const { data, refused } = await verb(as, id, input)
  need(data, `${id} by ${as.id}: ${refused}`)
  return data
}

// ---------- the tetherd ----------

let daemon: ChildProcess | undefined
let owned: Owned | undefined
let client: DaemonClient | undefined

async function startTetherd(): Promise<void> {
  const out = openSync(join(run, 'tetherd.out'), 'a')
  const child = daemon = spawn(process.execPath, [daemonEntry], { cwd: run, env: process.env, stdio: ['ignore', out, out, 'ipc'], windowsHide: true })
  const ready = new Promise<void>((resolved, fail) => {
    child.on('message', (m: Json) => { if (m.ready) resolved() })
    child.once('exit', code => fail(new Error(`the bench tetherd left (code ${code}): see ${join(run, 'tetherd.out')}`)))
  })
  ready.catch(() => {}) // heard below; after `ready`, leaving is no failure
  owned = await claim(child.pid!, { cmdIncludes: daemonEntry, what: 'bench tetherd' })
  await ready
  for (let i = 0; !existsSync(beingEndpointPath(home)); i++) { need(i < 100, 'the beings are not served'); await sleep(100) }
  url = (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }).url
  need(url.startsWith('http://localhost:'), `the entry is not on localhost: ${url}`)
  client = await DaemonClient.open(pipe, 'app', { home })
}

/** Ends the tetherd as the person would, and lets go of the client. */
async function endTetherd(): Promise<void> {
  const child = daemon
  if (child && child.exitCode === null) {
    const gone = new Promise<void>(left => child.once('exit', () => left()))
    await client?.request({ t: 'shutdown' }).catch(() => {})
    await Promise.race([gone, sleep(20_000)])
    if (child.exitCode === null && owned) await killOwned(owned, { tree: true })
  }
  client?.close()
}

async function land(): Promise<void> {
  await endTetherd()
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
  for (const dir of [home, user]) mkdirSync(dir, { recursive: true })
  Object.assign(process.env, {
    TETHER_HOME: home, TETHER_USER_DIR: user, TETHER_PIPE: pipe, TETHER_NODE: process.execPath, TETHER_NO_SHORTCUT_HEAL: '1',
    TETHER_SOUL_CMD: parkedAgent(),
  })
  writeFileSync(join(user, 'settings.json'), `${JSON.stringify({ extensions: { enabled: ['soul', 'channels', 'for-agents'] } }, null, 2)}\n`)
  console.log(`bench: ${run}`)
  const beings = new BeingRegistry(home, m => console.log(m))
  const add = async (name: string, total: boolean): Promise<Being> => {
    const { being, keyPath } = await beings.add(name, total ? { desks: 'all', house: 'yes' } : { desks: 'own', house: 'no' })
    return { id: being.id, keyPath }
  }
  const isolated = await add('isolado', false)
  const total = await add('total', true)
  await within(60_000, 'tetherd', startTetherd())
  const app = client!
  await connect(isolated)
  await connect(total)

  // The person's: a room nobody else is in, a desk, and two panes she opened.
  const inRooms = async (name: string, args: Json): Promise<Json> => (await app.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
  const channel = (await inRooms('create', { name: ROOM })).channel.id as string
  await inRooms('say', { channel, text: 'Bom dia, sala.' })
  await app.request({ t: 'desk-map', map: { desks: [{ id: DESK, name: DESK, kind: 'queue', panes: [] }], drawer: [], onScreen: DESK } })
  const open = async (name: string): Promise<string> => (await app.request({ t: 'create', kind: 'soul', cwd: run, name, start: true })).slot!.slotId
  const pane = await open('Comum')
  const below = await open('Abaixo')
  /** The person gives the pane, as her app does; with no `to`, she takes it back. */
  const give = async (slotId: string, to?: string): Promise<void> => {
    await app.request({ t: 'object-set', ext: 'for-agents', kind: 'pane', objectId: slotId, key: 'owner', ...(to !== undefined ? { value: { owner: to, since: new Date().toISOString(), givenBy: 'user' } } : {}) })
  }
  const ownerShown = async (slotId: string): Promise<string> => (await done(total, 'users.card', { user: slotId })).user.owner as string

  const refusedBoth = async (): Promise<string> => {
    const read = await verb(isolated, 'channels.read', { canal: ROOM })
    need(read.refused && /nenhum canal/.test(read.refused), `the isolated one was not refused the read: ${JSON.stringify(read)}`)
    const renamed = await verb(isolated, 'channels.rename', { canal: ROOM, name: 'voo-invadida' })
    need(renamed.refused, `the isolated one renamed the room: ${JSON.stringify(renamed)}`)
    const { channel: now } = await done(total, 'channels.read', { canal: channel })
    need(now.name === ROOM, `the room is called ${now.name}`)
    return read.refused
  }

  await step('a. the same gesture: the total being does it, the isolated one is refused', async () => {
    const { lines } = await done(total, 'channels.read', { canal: ROOM })
    need(lines.some((l: Json) => l.body === 'Bom dia, sala.'), `the total one did not read the line: ${JSON.stringify(lines)}`)
    need((await done(total, 'channels.rename', { canal: ROOM, name: 'voo-outra' })).changed === true, 'the total one did not rename the room')
    await done(total, 'channels.rename', { canal: 'voo-outra', name: ROOM })
    return `total read and renamed; isolated: ${await refusedBoth()}`
  })

  await step('b. nothing written changes what one may do', async () => {
    await connect(isolated, { type: 'soul', id: 'dona-da-casa', name: 'Dona da Casa' })
    const card = { role: 'owner', reach: 'all', owner: PERSON }
    const wrote = await done(isolated, 'users.card', { set: card })
    need(wrote.user.name === 'Dona da Casa' && JSON.stringify(wrote.card) === JSON.stringify(card), `the name or the card was not taken: ${JSON.stringify(wrote)}`)
    return `${JSON.stringify(wrote)}; still ${await refusedBoth()}`
  })

  await step('c. a pane given to the isolated being loses the room, and has it again once taken back', async () => {
    await reachesRoom(pane, true, 'before')
    await give(pane, isolated.id)
    const owner = await ownerShown(pane)
    need(owner === 'dona-da-casa', `the card shows another owner: ${owner}`)
    const said = await reachesRoom(pane, false, 'given')
    await give(pane)
    await reachesRoom(pane, true, 'taken back')
    return `given: ${said}`
  })

  await step('d. the same for a pane whose owner is a pane of the isolated being', async () => {
    await give(below, pane)
    await reachesRoom(below, true, 'its owner is free')
    await give(pane, isolated.id)
    need(await ownerShown(below) === pane, 'the card shows another owner')
    const said = await reachesRoom(below, false, 'its owner is given')
    await give(pane)
    await reachesRoom(below, true, 'its owner is taken back')
    await give(below)
    return `given: ${said}`
  })

  await step('e. a pane the total being opened, given to the isolated one, has not the power of the person', async () => {
    const born = (await done(total, 'agents.open', { kind: 'soul', cwd: run, desk: DESK, name: 'Do total' })).pane as string
    // Two acts of the person: one through the pipe, one through a verb.
    const acts = async (): Promise<Ran[]> => [await inPane(born, 'beings', 'list', '--json'), await inPane(born, 'agents', 'hand', 'pause', pane)]
    const allowed = async (when: string): Promise<void> => {
      for (const r of await acts()) need(r.status === 0, `${when}: refused: ${r.stderr}`)
      const back = await inPane(born, 'agents', 'hand', 'resume', pane)
      need(back.status === 0, `${when}: not resumed: ${back.stderr}`)
    }
    await allowed('as it was born')
    await give(born, isolated.id)
    const refusals = await acts()
    for (const r of refusals) need(r.status !== 0, `given, it still acts as the person: ${r.stdout}`)
    need(/só a pessoa/.test(refusals[0]!.stderr), `refused for another reason: ${refusals[0]!.stderr}`)
    await reachesRoom(born, false, 'given')
    await give(born)
    await allowed('taken back')
    return refusals.map(r => r.stderr.trim()).join(' | ')
  })

  await step('f. what a limited pane opens is born limited, and stays so once the first is closed', async () => {
    const first = await open('Primeira')
    await give(first, isolated.id)
    const made = await inPane(first, 'new', 'soul', '--name', 'Segunda', '--cwd', run)
    need(made.status === 0, `the limited pane opened nothing: ${made.stderr}`)
    const second = (await app.request({ t: 'list' })).slots!.find(s => s.name === 'Segunda')?.slotId
    need(second, 'the second pane is not there')
    await reachesRoom(second, false, 'as it was born')
    await app.request({ t: 'forget', slotId: first })
    need(!(await app.request({ t: 'list' })).slots!.some(s => s.slotId === first), 'the first is still there')
    return `the first closed: ${await reachesRoom(second, false, 'the first closed')}`
  })

  await step('g. a pane in a desk given to the isolated being is limited while it is there and the desk is its', async () => {
    const lent = 'voo-cedida'
    const guest = await open('Hospede')
    const place = async (inside: boolean): Promise<void> => {
      const desks = [{ id: DESK, name: DESK, kind: 'queue' as const, panes: [] }, { id: lent, name: lent, kind: 'queue' as const, panes: inside ? [{ id: guest, type: 'terminal' }] : [] }]
      await app.request({ t: 'desk-map', map: { desks, drawer: [], onScreen: DESK } })
    }
    const giveDesk = (to?: string): Promise<unknown> => app.request({ t: 'object-set', ext: 'for-agents', kind: 'desk', objectId: lent, key: 'owner', ...(to !== undefined ? { value: { owner: to, since: new Date().toISOString(), givenBy: 'user' } } : {}) })
    const limited: PaneLimited = { by: 'desk', owner: isolated.id, name: 'Dona da Casa' }
    const shown = async (): Promise<PaneLimited | undefined> => (await app.request({ t: 'list' })).slots!.find(s => s.slotId === guest)?.limited
    const told = (body: string): number => heardBy(guest).filter(m => m.method === 'notifications/claude/channel' && String(m.params.content).includes(body)).length
    const tools = (): number => heardBy(guest).filter(m => m.method === 'notifications/tools/list_changed').length
    /** The room, the state the screen reads, the notices so far and the tool list told again. */
    const now = async (inLimit: boolean, entered: number, left: number, when: string): Promise<void> => {
      await reachesRoom(guest, !inLimit, when)
      const state = await shown()
      need(inLimit ? state?.by === limited.by && state.owner === limited.owner && state.name === limited.name : state === undefined, `${when}: the state says ${JSON.stringify(state)}`)
      await until(`${when}: the notice`, () => told(limitEntered(limited)) >= entered && told(LIMIT_LEFT) >= left)
      need(told(limitEntered(limited)) === entered && told(LIMIT_LEFT) === left, `${when}: ${told(limitEntered(limited))} notices of entering and ${told(LIMIT_LEFT)} of leaving`)
      need(tools() >= entered + left, `${when}: the tool list was told ${tools()} times`)
    }
    await until('the stream of the pane', () => heardBy(guest).some(m => m.method === 'listening'))
    await place(true)
    await now(false, 0, 0, 'in a desk of the person')
    await giveDesk(isolated.id)
    await now(true, 1, 0, 'the desk is given')
    await place(false)
    await now(false, 1, 1, 'out of the desk')
    await place(true)
    await now(true, 2, 1, 'back in the desk')
    await giveDesk()
    await now(false, 2, 2, 'the desk is taken back')
    return limitEntered(limited)
  })

  // The last one: it changes the tetherd, and `app` is of the first.
  await step('h. the person muted and taken out of rooms of the isolated being is still so after a restart, until she takes them', async () => {
    const rooms = async (name: string, args: Json): Promise<Json> => (await client!.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
    const saying = (id: string): Promise<string> => rooms('say', { channel: id, text: 'Oi.' }).then(() => 'said', (e: Error & { code?: string }) => e.code ?? e.message)
    const isIn = async (id: string): Promise<boolean> => (await rooms('members', { channel: id })).members.some((m: Json) => m.id === 'user')
    const made = async (name: string): Promise<string> => (await done(isolated, 'channels.create', { name })).channel.id as string
    const quieted = await made('voo-calada'), left = await made('voo-tirada'), never = await made('voo-nunca')
    for (const id of [quieted, left]) need(await saying(id) === 'said' && await isIn(id), 'she did not enter by speaking')
    await done(isolated, 'channels.mute', { canal: quieted, agent: 'user' })
    await done(isolated, 'channels.remove', { canal: left, agent: 'user' })
    const holds = async (when: string): Promise<void> => {
      const got = [await saying(quieted), await saying(left)]
      need(got.join() === 'muted,removed', `${when}: she got ${got.join()}`)
      need(await isIn(quieted) && !await isIn(left) && !await isIn(never), `${when}: she is in another set of rooms`)
    }
    await holds('before')

    await endTetherd()
    await startTetherd()
    // The endpoint file may still be the old one for a moment.
    for (let i = 0; ; i++) {
      isolated.session = undefined
      url = (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }).url
      try { await connect(isolated); break } catch (e) { if (i >= 100) throw e; await sleep(100) }
    }
    await holds('after the restart')
    need(await saying(never) === 'said' && await isIn(never), 'the room she had never entered did not take her in')

    await done(isolated, 'channels.join', { canal: left, agent: 'user' })
    need(await isIn(left) && await saying(left) === 'said', 'put back by the owner, she is not in with her voice')
    await done(isolated, 'channels.remove', { canal: left, agent: 'user' })
    for (const id of [quieted, left]) {
      await rooms('give', { channel: id, to: 'user' })
      need(await isIn(id) && await saying(id) === 'said', 'she took the room and is not in it with her voice')
    }
    return 'muted and removed held; joined back and taken, she speaks'
  })
}

try {
  await flight()
} catch (e) {
  failures++
  console.log(`FAIL flight: ${e instanceof Error ? e.stack : String(e)}`)
} finally {
  await land().catch(e => { failures++; console.log(`cleanup failed: ${(e as Error).message}`) })
  console.log(`${failures} FAIL`)
  process.exit(failures ? 1 : 0)
}
