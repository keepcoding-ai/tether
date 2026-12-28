// Bench flight of the users: `node test/bench/users-flight.ts`. The person, a being and the agent of a pane come out of one
// question, `users.list`, in one shape.
// A tetherd of this worktree (functions-flight-daemon.ts), with no app and no window, on a home, a user folder and a pipe of its
// own. Two beings: `voo` says it is a soul; `observer`, of total reach, says nothing and asks the questions. Their keys go from
// their private files straight into the header, and are never printed.
// It ends only the processes it started, by identity, and leaves its folder (C:/atrium/.tmp/users-bench/<time>) in place.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath, BEING_IDENTITY } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { defaultTetherHome, samePath } from '../../src/core/paths.ts'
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
  // An agent that launches no model: a process that does nothing. After `--`, the flags tetherd adds are the script's.
  TETHER_SOUL_CMD: `"${process.execPath}" -e "setInterval(()=>{},1000)" --`,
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
  writeFileSync(join(user, 'settings.json'), `${JSON.stringify({ extensions: { enabled: ['soul'], channels: { moderatorName: PERSON.name } } }, null, 2)}\n`)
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
    const r = await connect(observer, { type: 'human', id: PERSON.id.toUpperCase(), name: 'Outra' })
    need(r.error && !r.result, `it was let in: ${JSON.stringify(r)}`)
    need(/outro usuário/.test(r.error.message), `refused for another reason: ${r.error.message}`)
    const again = await connect(observer)
    need(!again.error, `the server no longer lets it in: ${again.error?.message}`)
    const after = JSON.stringify(await users(observer))
    need(after === before, `the users changed: ${before} -> ${after}`)
    return `${r.error.code}: ${r.error.message}`
  })

  await step('d. the identity outlives the tetherd, with the being away', async () => {
    const pid = daemon!.pid
    await stopTetherd()
    await startTetherd()
    need(daemon!.pid !== pid, 'it is the same tetherd')
    await connect(observer) // `voo` does not come back: its connection ended with the first tetherd
    const found = (await users(observer)).find(u => u.id === SOUL.id)
    need(found?.type === SOUL.type && found.name === SOUL.name, `the being is ${JSON.stringify(found)}`)
    return `pid ${pid} -> ${daemon!.pid}; ${JSON.stringify(found)}`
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
