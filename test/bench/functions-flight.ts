// Bench flight of tether's function registry: `node test/bench/functions-flight.ts [letters or digits of the steps]`; none flies all
// of them, `s t 1` only those and the ones they need.
// A tetherd and an app of this worktree, hidden, on a home, a user folder and a pipe of their own, and an MCP client over
// http://localhost that knows only `find`, `describe` and `run`: each function is reached by words. The steps s to z
// and 1 to 8, which prove one function each, use the words of its id. The step 9 proves how a wait for the app ends, and flies last:
// it leaves the app closed.
// It flies as two registered beings: `bench`, of total reach (every desk and the house), and `guest`, isolated. Their keys go from their private
// files straight into the header, and are never printed.
// It ends only the processes it started, by identity, and leaves its folder (C:/atrium/.tmp/functions-bench/<time>) in place.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { homedir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { beingEndpointPath, BEING_EVENT } from '../../src/daemon/beings/server.ts'
import { BeingRegistry, type BeingReach } from '../../src/daemon/beings/registry.ts'
import { defaultTetherHome, samePath, slotRondaPath } from '../../src/core/paths.ts'
import { profilesPath } from '../../src/core/profile.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'
import { htmlPage, isDrawn, pdfFile, shotOfTab, shotText } from './functions-flight-page.ts'

type Json = Record<string, any>
declare const window: {
  __tether: {
    desks(): { id: string; panes: string[] }[]; slots(): { slotId: string }[]; openSlot(slotId: string): Promise<void>; switchDesk(id: string): void; activeDesk(): string
    activeId(): string | undefined; text(slotId: string): string; deskOf(id: string): string | undefined; frameOf(id: string): string | undefined; groupOf(id: string): string | undefined; openFile(path: string): Promise<void>
    notes(): { id: string; path: string }[]; note(id: string): { text: string; focused: boolean } | undefined
    palette(): { open: boolean; shown: string[]; input: string }; sidebars(): { placement: Record<string, string> } | undefined
  }
  /** What whileSheTypes watches in the window. */
  __flight?: { el: Element | null; left: number; desks: string[]; stop(): void }
}

const root = resolve(import.meta.dirname, '..', '..')
const daemonEntry = join(import.meta.dirname, 'functions-flight-daemon.ts')
const mainPath = join(root, 'app', 'dist', 'main.cjs')
// The bench folders live in the scratch folder of the checkout this worktree hangs from (<checkout>/.tmp/wt/<name>).
const benchBase = resolve(root, '..', '..', 'functions-bench')
const run = join(benchBase, new Date().toISOString().replace(/[:.]/g, '-'))
const home = join(run, 'home')
const user = join(run, 'user')
const pipe = `\\\\.\\pipe\\tether-functions-bench-${process.pid}`
const settingsFile = join(user, 'settings.json')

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
  TETHER_HOME: home, TETHER_USER_DIR: user, TETHER_PIPE: pipe, TETHER_NODE: process.execPath,
  TETHER_E2E_HIDDEN: '1', TETHER_NO_SHORTCUT_HEAL: '1',
  // An agent for the lists that launches no model: a process that does nothing. After `--`, the flags tetherd adds are the script's.
  TETHER_SOUL_CMD: `"${process.execPath}" -e "setInterval(()=>{},1000)" --`,
})
/** Off until the person turns them on; the steps s, y and 6 need them. */
const EXTENSIONS_ON = ['issues', 'boards', 'efforts', 'soul', 'regency']

// ---------- the steps asked ----------

/** The steps whose work another one starts from, by letter. */
const NEEDS: Record<string, string> = { g: 'f', h: 'f', i: 'g', j: 'f', k: 'd', l: 'a', m: 'fg', n: 'fgm', o: 'a', p: 'fgm', r: 'm' }
const asked = process.argv.slice(2).flatMap(a => a.toLowerCase().split(',')).filter(Boolean)
for (const a of asked) if (!/^[a-z1-9]$/.test(a)) throw new Error(`a step is one letter, a to z, or one digit, 1 to 9: ${a}`)
const flown = new Set(asked)
for (const letter of flown) for (const n of NEEDS[letter] ?? '') flown.add(n) // a set grows while it is walked
const flies = (name: string): boolean => flown.size === 0 || flown.has(name[0]!)

// ---------- small things ----------

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const short = (v: unknown, n = 220): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)
  const one = s.replace(/\s+/g, ' ')
  return one.length > n ? `${one.slice(0, n)}…` : one
}
function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what) }

async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`deadline of ${ms / 1000} s: ${what}`)), ms) })])
  } finally { clearTimeout(timer) }
}

let failures = 0
/** Thrown by a step that cannot be flown yet: printed as PENDING, not as a failure. */
class Pending extends Error {}
/** One step, one line. `body` returns what was seen; what it throws is the FAIL. */
async function step(name: string, ms: number, body: () => Promise<string>): Promise<void> {
  if (!flies(name)) return
  const started = Date.now()
  try {
    const seen = await within(ms, name, body())
    console.log(`PASS ${name}: ${seen} [${Date.now() - started} ms]`)
  } catch (e) {
    if (e instanceof Pending) { console.log(`PENDING ${name}: ${e.message}`); return }
    failures++
    console.log(`FAIL ${name}: ${short(e instanceof Error ? e.message : String(e), 600)} [${Date.now() - started} ms]`)
  }
}

/** A dotted path of the lab settings.json, written flat (`"a.b": v`) or nested. */
function setting(path: string): unknown {
  if (!existsSync(settingsFile)) return undefined
  const tree = parseJsonc(readFileSync(settingsFile, 'utf8')) as Json | undefined
  if (tree?.[path] !== undefined) return tree[path]
  return path.split('.').reduce<any>((v, k) => v?.[k], tree)
}
async function settled(what: string, cond: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await cond())) { need(Date.now() < end, `timeout: ${what}`); await sleep(100) }
}

// ---------- the MCP client: three tools ----------

/** `key`: held by the flight, for a being whose key file goes away. */
interface Being { id: string; keyPath: string; session?: string; key?: string }
let bench: Being
let guest: Being
let url = ''
let seq = 0
/** Every response body, as it came. */
const answers: string[] = []

async function rpc(method: string, params: Json, as = bench, ms = 40_000): Promise<Json> {
  const r = await fetch(`${url}/mcp/${as.id}`, {
    method: 'POST', signal: AbortSignal.timeout(ms),
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${as.key ?? readFileSync(as.keyPath, 'utf8').trim()}`, ...(as.session ? { 'mcp-session-id': as.session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  })
  const text = await r.text()
  answers.push(text)
  as.session = r.headers.get('mcp-session-id') ?? as.session
  need(r.ok, `${method}: HTTP ${r.status}`)
  const body = JSON.parse(text) as Json
  need(!body.error, `${method}: ${body.error?.message}`)
  return body.result as Json
}
async function tool(name: 'find' | 'describe' | 'run', args: Json, as = bench, ms?: number): Promise<{ error: boolean; data: Json; text: string; content: Json[] }> {
  const r = await rpc('tools/call', { name, arguments: args }, as, ms)
  return { error: r.isError === true, data: r.structuredContent as Json, text: String(r.content?.[0]?.text ?? ''), content: r.content ?? [] }
}

const described = new Map<string, Json>()
async function describe(id: string): Promise<Json> {
  const r = await tool('describe', { id })
  need(!r.error, `describe ${id}: ${r.text}`)
  described.set(id, r.data)
  return r.data
}
/** The first function `find` answers for the words that `fits`, read with describe. */
async function reach(words: string, fits: (info: Json, title: string) => boolean = () => true): Promise<Json> {
  const r = await tool('find', { query: words, limit: 20 })
  need(!r.error, `find "${words}": ${r.text}`)
  for (const f of r.data.functions as Json[]) {
    const info = await describe(f.id)
    if (fits(info, f.title)) return info
  }
  throw new Error(`find "${words}" reached none that fits; it answered ${short((r.data.functions as Json[]).map(f => f.id))}`)
}
/** `run` that must succeed: the output. */
async function call(info: Json, input?: Json): Promise<any> {
  const r = await tool('run', { id: info.id, ...(input ? { input } : {}) })
  need(!r.error, `run ${info.id}: ${r.data.code}: ${r.data.message}`)
  return r.data.output
}
/** `run` that must be refused. */
async function refused(info: Json, input: Json): Promise<Json> {
  const r = await tool('run', { id: info.id, input })
  need(r.error, `run ${info.id} was not refused: ${short(r.data)}`)
  return r.data
}

/** `run` with a thing of another and with one that does not exist, both refused: the answers have to be the same but for the id. */
async function sameAsInvented(what: string, ask: (id: string) => Promise<{ error: boolean; text: string; data: Json }>, id: string, invented: string): Promise<string> {
  const [theirs, none] = [await ask(id), await ask(invented)]
  need(theirs.error && none.error, `${what}: not refused: ${short(theirs.data)}; invented: ${short(none.data)}`)
  const plain = (r: Json, of: string): string => JSON.stringify(r).replaceAll(of, '<id>')
  need(plain(theirs, id) === plain(none, invented), `${what}: the answers differ: ${short(theirs.data)} against ${short(none.data)}`)
  return `${what}: ${theirs.data.code}`
}

// ---------- the lab ----------

/** The newest change under a folder, app/dist and dependencies aside. */
function newest(dir: string): number {
  let at = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue
    const path = join(dir, e.name)
    at = Math.max(at, e.isDirectory() ? newest(path) : statSync(path).mtimeMs)
  }
  return at
}

async function buildIfStale(): Promise<string> {
  const sources = Math.max(...['app', 'src', 'extensions'].map(d => newest(join(root, d))))
  if (existsSync(mainPath) && statSync(mainPath).mtimeMs >= sources) return 'app/dist is newer than the sources'
  await new Promise<void>((done, fail) => {
    execFile(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, timeout: 120_000, windowsHide: true },
      (e, out, err) => (e ? fail(new Error(`app build failed: ${err || out}`)) : done()))
  })
  return 'app built'
}

let daemon: ChildProcess | undefined
let daemonOwned: Owned | undefined
let client: DaemonClient | undefined
let app: ElectronApplication | undefined
let appOwned: Owned | undefined
let page: Page | undefined

/** The next message of the bench tetherd that has `field`. */
const fromDaemon = <T>(field: string): Promise<T> => new Promise((done, fail) => {
  const on = (m: Json): void => { if (m[field] !== undefined) { daemon!.off('message', on); done(m[field] as T) } }
  daemon!.on('message', on)
  daemon!.once('exit', code => fail(new Error(`the bench tetherd left (code ${code}): see ${join(run, 'tetherd.out')}`)))
})

async function startTetherd(): Promise<void> {
  const beings = new BeingRegistry(home, m => console.log(m))
  const add = async (name: string, reach: BeingReach): Promise<Being> => { const { being, keyPath } = await beings.add(name, reach); return { id: being.id, keyPath } }
  bench = await add('bench', { desks: 'all', house: 'yes' })
  guest = await add('guest', { desks: 'own', house: 'no' })
  const out = openSync(join(run, 'tetherd.out'), 'a')
  daemon = spawn(process.execPath, [daemonEntry], {
    cwd: run, env: process.env, stdio: ['ignore', out, out, 'ipc'], windowsHide: true,
  })
  const ready = fromDaemon<boolean>('ready')
  daemonOwned = await claim(daemon.pid!, { cmdIncludes: daemonEntry, what: 'bench tetherd' })
  await ready
  await settled('the address of the beings', () => existsSync(beingEndpointPath(home)), 10_000)
  url = (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }).url
  need(url.startsWith('http://localhost:'), `the entry is not on localhost: ${url}`)
  client = await DaemonClient.open(pipe, 'test', { home })
}

async function startApp(): Promise<void> {
  const electronPath = createRequire(import.meta.url)('electron') as string
  app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env: process.env as Record<string, string>, timeout: 30_000 })
  appOwned = await claim(await app.evaluate(() => process.pid), { cmdIncludes: mainPath, what: 'bench app' })
  page = await app.firstWindow()
  page.setDefaultTimeout(8_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
}

/** `quit`: the app is asked to leave, as when the person quits it; it is killed only when it does not. */
async function closeApp(quit = false): Promise<void> {
  if (!app) return
  const launcher = app.process()
  if (quit && appOwned) {
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    // The main process itself is watched: the launcher may wait on the driver's debugger after the app is gone.
    const alive = (): boolean => { try { process.kill(appOwned!.pid, 0); return true } catch { return false } }
    for (let i = 0; i < 60 && alive(); i++) await sleep(100)
    if (alive()) console.log('note: the app did not quit in 6 s; killed')
  }
  if (appOwned) await killOwned(appOwned, { tree: true })
  if (launcher.exitCode === null) launcher.kill()
  app = undefined
  page = undefined
}

/** Every process whose command line names this run's folder: all of them were started by this flight. */
async function stillRunning(): Promise<string[]> {
  const found: string[] = []
  for (const name of ['node.exe', 'electron.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe', 'tether-soul.exe']) {
    for (const p of await findProcesses({ name, cmdIncludes: run })) found.push(`${p.name} ${p.pid}`)
  }
  return found
}

async function land(): Promise<void> {
  await closeApp().catch(e => console.log(`cleanup: app: ${(e as Error).message}`))
  if (daemon && daemon.exitCode === null) {
    const gone = new Promise<void>(done => daemon!.once('exit', () => done()))
    await client?.request({ t: 'shutdown' }).catch(() => {})
    await Promise.race([gone, sleep(8_000)])
    if (daemon.exitCode === null && daemonOwned) await killOwned(daemonOwned, { tree: true })
  }
  client?.close()
  // The hosts of terminals and of processes outlive their tetherd by design: the ones of this run's home end here.
  for (const name of ['tether-ptyd.exe', 'tether-procd.exe']) {
    for (const host of await findProcesses({ name, cmdIncludes: run })) await killOwned(host, { tree: true })
  }
  await sleep(500)
  const left = await stillRunning()
  console.log(`processes left of this run: ${left.length ? left.join(', ') : 'none'}; folder kept: ${run}`)
}

// ---------- the answers of the window, held ----------

/** From now on what the window answers stops in the app's main process, act done, until `releaseAnswers` or the end of the app. */
async function holdAnswers(): Promise<void> {
  await app!.evaluate(({ ipcMain }) => {
    const channel = 'functions:result'
    const listeners = ipcMain.listeners(channel) as ((...args: any[]) => void)[]
    const held: any[][] = []
    ipcMain.removeAllListeners(channel)
    ipcMain.on(channel, (...args: any[]) => { held.push(args) })
    ;(globalThis as any).__flightHeld = {
      count: () => held.length,
      release: () => {
        ipcMain.removeAllListeners(channel)
        for (const l of listeners) ipcMain.on(channel, l)
        for (const args of held.splice(0)) for (const l of listeners) l(...args)
      },
    }
  })
}
const heldAnswers = (): Promise<number> => app!.evaluate(() => (globalThis as any).__flightHeld.count() as number)
const releaseAnswers = async (): Promise<void> => { await app?.evaluate(() => { (globalThis as any).__flightHeld.release() }) }

/** The app offers in waves (extensions register late): waits until the total stands still. */
async function offersStill(): Promise<void> {
  let total = -1
  for (let same = 0, i = 0; same < 4 && i < 60; i++) {
    const now = (await tool('find', { query: '', limit: 1 })).data.total as number
    same = now === total ? same + 1 : 0
    total = now
    await sleep(500)
  }
}

// ---------- the flight ----------

async function flight(): Promise<void> {
  mkdirSync(home, { recursive: true })
  mkdirSync(user, { recursive: true })
  writeFileSync(settingsFile, `${JSON.stringify({ extensions: { enabled: EXTENSIONS_ON } }, null, 2)}\n`)
  console.log(`bench: ${run}`)
  if (asked.length > 0) console.log(`steps: ${[...flown].sort().join(' ')} (asked: ${asked.join(' ')})`)
  console.log(await within(150_000, 'app build', buildIfStale()))
  await within(30_000, 'tetherd', startTetherd())
  for (const being of [bench, guest]) await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'functions-flight', version: '1' } }, being)
  const tools = ((await rpc('tools/list', {})).tools as Json[]).map(t => t.name)
  need(tools.join() === 'find,describe,run', `the entry has other tools: ${tools.join()}`)
  await within(45_000, 'app', startApp())

  await offersStill()

  await step('a. registry counts', 30_000, async () => {
    const ids: string[] = []
    const titles = new Map<string, string>()
    let after: string | undefined
    let announced = 0
    do {
      const r = await tool('find', { query: '', limit: 50, ...(after ? { after } : {}) })
      need(!r.error, `find: ${r.text}`)
      for (const f of r.data.functions as Json[]) { ids.push(f.id); titles.set(f.id, f.title) }
      announced = r.data.total
      after = r.data.next
    } while (after)
    need(new Set(ids).size === ids.length && ids.length === announced, `the walk got ${ids.length} ids (${new Set(ids).size} distinct) of ${announced}`)
    const asked = fromDaemon<string[]>('verbs')
    daemon!.send({ ask: 'verbs' })
    const verbs = new Set(await asked)
    const kinds = { 'command.': 0, 'setting.': 0, verbs: 0, rest: 0 }
    const hosts: Record<string, number> = {}
    const rest: Record<string, number> = {}
    for (const id of ids) {
      const host = (await describe(id)).host as string
      hosts[host] = (hosts[host] ?? 0) + 1
      if (id.startsWith('command.')) kinds['command.']++
      else if (id.startsWith('setting.')) kinds['setting.']++
      else if (verbs.has(id)) kinds.verbs++
      else { kinds.rest++; const family = id.split('.')[0]!; rest[family] = (rest[family] ?? 0) + 1 }
    }
    // The whole list, so two runs are compared by id and not only by count.
    writeFileSync(join(run, 'functions.json'), `${JSON.stringify(ids.map(id => ({ id, title: titles.get(id), host: described.get(id)!.host })), null, 1)}\n`)
    need(hosts.daemon && hosts.main && hosts.window, `a host is missing: ${JSON.stringify(hosts)}`)
    const house = ids.filter(id => described.get(id)!.houseEffect)
    const houseBy = house.reduce<Record<string, number>>((n, id) => { const h = described.get(id)!.host as string; n[h] = (n[h] ?? 0) + 1; return n }, {})
    return `with houseEffect ${house.length} ${JSON.stringify(houseBy)}; total ${ids.length}; by kind ${JSON.stringify(kinds)} (rest: ${JSON.stringify(rest)}); by host ${JSON.stringify(hosts)}`
  })

  await step('b. setting', 20_000, async () => {
    const fn = await reach('linha da mesa', i => i.id.startsWith('setting.'))
    const before = await call(fn)
    need(typeof before.value === 'boolean' && typeof before.key === 'string', `read: ${short(before)}`)
    const want = !before.value
    const wrote = await call(fn, { value: want })
    need(setting(before.key) === want, `settings.json has ${JSON.stringify(setting(before.key))} for ${before.key}; run answered ${short(wrote)}`)
    need((await call(fn)).value === want, 'the second reading does not show the new value')
    const bad = await refused(fn, { value: 'banana' })
    need(/true|false|boolean/.test(bad.message), `the error does not say what is allowed: ${bad.message}`)
    const choice = await reach('tema', i => i.id.startsWith('setting.') && Array.isArray(i.input?.properties?.value?.enum))
    const badChoice = await refused(choice, { value: 'banana' })
    const accepted = choice.input.properties.value.enum as string[]
    need(accepted.every(v => badChoice.message.includes(v)), `the error does not list the choices: ${badChoice.message}`)
    await call(fn, { reset: true })
    need(setting(before.key) === undefined, `after reset settings.json still has ${before.key}`)
    return `${before.key}: ${before.value} -> ${want} in settings.json, reset took it out; refused "banana": ${short(bad.fields)}; an enum refusal: ${short(badChoice.fields, 120)}`
  })

  await step('c. secret setting', 20_000, async () => {
    const marker = `FAKE-SECRET-MARKER-${randomBytes(6).toString('hex')}`
    const from = answers.length
    const fn = await reach('endereço do canal', i => i.id.startsWith('setting.') && i.secret === true)
    const set = await call(fn, { value: `https://${marker}.invalid/<channel>.json` })
    const read = await call(fn)
    need(String(setting(read.key)).includes(marker), `the marker did not reach settings.json (run answered ${short(set)})`)
    need(read.filled === true && !('value' in read), `read of the secret: ${short(read)}`)
    await refused(fn, { value: [marker] })
    await refused(fn, { [marker]: true })
    await call(await reach('ler uma configuração'), { key: read.key })
    await call(await reach('listar configurações'), { text: 'endereço canal' })
    const change = await reach('mudar uma configuração')
    // The generic change takes it, or sends to the setting's own function: either way without the value in the answer.
    const generic = await tool('run', { id: change.id, input: { key: read.key, value: `https://${marker}-2.invalid/x.json` } })
    need(!generic.error || generic.data.code === 'own-function', `generic change of the secret: ${generic.data.code}: ${String(generic.data.message).replaceAll(marker, '<MARKER>')}`)
    await refused(change, { key: read.key, value: { [marker]: marker } })
    await refused(change, { key: read.key, wrong: marker })
    await tool('find', { query: 'endereço do canal' })
    await call(fn, { reset: true })
    const leaked = answers.slice(from).filter(a => a.includes(marker))
    need(leaked.length === 0, `${leaked.length} answers carry the marker, first: ${short(leaked[0]?.replaceAll(marker, '<MARKER>'), 300)}`)
    const logs = ['tetherd.log', 'tether-app.log'].filter(f => existsSync(join(home, f)) && readFileSync(join(home, f), 'utf8').includes(marker))
    need(logs.length === 0, `the marker is in ${logs.join(', ')}`)
    return `${read.key} filled=true, no value; generic change ${generic.error ? `refused (${generic.data.code})` : 'took it'}; marker in 0 of ${answers.length - from} answers and in neither log`
  })

  await step('d. process', 25_000, async () => {
    const start = await reach('iniciar processo de fundo', i => Boolean(i.input?.properties?.recipe))
    const started = await call(start, { name: 'bench-idle', recipe: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: run } })
    need(started.process?.status === 'running', `start: ${short(started)}`)
    const list = await call(await reach('listar processos de fundo'))
    need(list.processes?.some((p: Json) => p.name === 'bench-idle'), `list: ${short(list)}`)
    const info = await call(await reach('ver processo de fundo por inteiro'), { name: 'bench-idle' })
    need(info.process?.pid === started.process.pid, `info: ${short(info)}`)
    const stopped = await call(await reach('parar processo de fundo', i => Boolean(i.input?.properties?.force)), { name: 'bench-idle', reason: 'end of the bench flight' })
    need(stopped.process?.status === 'stopped', `stop: ${short(stopped)}`)
    return `pid ${started.process.pid} running -> listed (${list.processes.length}) -> info -> ${stopped.process.status}`
  })

  await step('e. extension', 20_000, async () => {
    const list = await call(await reach('listar extensões'))
    // One of the house that is off and reaches nothing outside this lab.
    const pick = (list.extensions as Json[]).find(x => !x.onNext && !x.outside && !x.blocked && !['builtin', 'companion'].includes(x.level) && !['web-bridge', 'remote', 'sync', 'browser', 'computer'].includes(x.id))
    need(pick, `no extension of the house is off: ${short(list.extensions.map((x: Json) => [x.id, x.level, x.onNext]), 400)}`)
    const on = await call(await reach('ligar uma extensão', (_, t) => t.startsWith('Ligar')), { id: pick.id })
    const has = (which: string): boolean => (setting(`extensions.${which}`) as string[] | undefined)?.includes(pick.id) === true
    need(has('enabled') && !has('disabled'), `after turn-on settings.json: ${short(setting('extensions'))}`)
    const off = await call(await reach('desligar uma extensão', (_, t) => t.startsWith('Desligar')), { id: pick.id })
    need(has('disabled') && !has('enabled'), `after turn-off settings.json: ${short(setting('extensions'))}`)
    return `${list.extensions.length} listed; "${pick.id}" on (holds ${on.holds}) -> enabled; off (holds ${off.holds}) -> disabled`
  })

  const desks = (): Promise<number> => page!.evaluate(() => window.__tether.desks().length)
  const deskIds = (): Promise<string[]> => page!.evaluate(() => window.__tether.desks().map(d => d.id))
  let newDesk: Json | undefined
  let ownDesk = ''

  await step('f. a desk of its own', 25_000, async () => {
    const seen = await page!.evaluate(() => window.__tether.activeDesk())
    const create = await reach('create new empty desk', i => i.host === 'daemon')
    const made = await call(create, { name: 'Bancada' })
    ownDesk = made.data?.desk?.id
    need(ownDesk, `create: ${short(made)}`)
    const rename = await reach('rename one of your desks')
    const renamed = await call(rename, { desk: ownDesk, name: 'Bancada do ser' })
    need(await page!.evaluate(() => window.__tether.activeDesk()) === seen, 'the new desk came to the front of the person')
    return `${create.id} -> ${ownDesk}; ${rename.id} -> ${short(renamed.data)}; the person stayed on her desk`
  })

  await step('f2. command without input, of the house', 20_000, async () => {
    newDesk = await reach('nova mesa', (i, t) => i.id.startsWith('command.') && t.endsWith(': Nova mesa'))
    const before = await desks()
    const out = await call(newDesk)
    await settled('one more desk', async () => (await desks()) === before + 1)
    return `"${newDesk.title}" answered ${short(out)}; desks ${before} -> ${await desks()}`
  })

  let slotId = ''
  let rename: Json | undefined
  const slotName = async (): Promise<string | undefined> => (await client!.request({ t: 'list' })).slots?.find(s => s.slotId === slotId)?.name

  await step('g. a pane of its own, renamed', 40_000, async () => {
    need(ownDesk, 'there is no desk of f')
    const open = await reach('open new pane shell engine', i => i.host === 'daemon')
    const opened = await call(open, { kind: 'shell', cwd: run, desk: ownDesk })
    slotId = opened.data?.pane
    need(slotId, `open: ${short(opened)}`)
    await settled('the pane is in its desk', async () => (await page!.evaluate(id => window.__tether.deskOf(id), slotId)) === ownDesk, 10_000)
    need(await page!.evaluate(() => window.__tether.activeDesk()) !== ownDesk, 'the desk of the being is on the screen')
    rename = await reach('renomear painel', i => i.input?.required?.includes('pane') && i.input?.required?.includes('name'))
    const out = await call(rename, { pane: slotId, name: 'bench-renamed' })
    await settled('the daemon has the new name', async () => (await slotName()) === 'bench-renamed')
    return `${open.id} -> ${slotId}; rename answered ${short(out)}; tetherd's state: name "${await slotName()}"`
  })

  /** A pane and a desk of the person, made by her side of the lab. */
  let hers = { pane: '', desk: '' }
  async function ensureHers(): Promise<void> {
    if (hers.pane) return
    const pane = (await client!.request({ t: 'create', kind: 'shell', cwd: run, start: false })).slot!.slotId
    await settled('the window knows the pane', () => page!.evaluate(id => window.__tether.slots().some(s => s.slotId === id), pane))
    await page!.evaluate(id => window.__tether.openSlot(id), pane)
    const desk = await page!.evaluate(id => window.__tether.deskOf(id), pane)
    need(desk && desk !== ownDesk, `the person's pane is on ${desk}`)
    hers = { pane, desk }
    // The map with it reaches tetherd with the layout's save.
    await sleep(1_500)
  }
  await step('m. for the isolated being, what is not its own answers as an invented id', 30_000, async () => {
    await ensureHers()
    const { pane, desk } = hers
    const none = 'aaaaaaaa-0000-4000-8000-000000000000'
    need(rename, 'the rename function was not reached in g')
    const seen = [await sameAsInvented('command on a pane', id => tool('run', { id: rename!.id, input: { pane: id, name: 'taken' } }, guest), pane, none)]
    const read = await reach('read screen pane', i => i.host === 'daemon' && i.id.includes('read'))
    const field = Object.keys(read.input.properties).find(k => (read.input.required as string[]).includes(k))!
    seen.push(await sameAsInvented(`${read.id} on a pane`, id => tool('run', { id: read.id, input: { [field]: id } }, guest), pane, none))
    const renameDesk = await reach('rename one of your desks')
    seen.push(await sameAsInvented(`${renameDesk.id} on a desk`, id => tool('run', { id: renameDesk.id, input: { desk: id, name: 'taken' } }, guest), desk, none))
    const guests = await tool('run', { id: rename.id, input: { pane: slotId, name: 'taken' } }, guest)
    need(guests.error && guests.data.code === 'unknown-target', `the pane of bench, for guest: ${short(guests.data)}`)
    const names = (await client!.request({ t: 'list' })).slots?.map(s => s.name) ?? []
    need(!names.includes('taken'), 'a pane was renamed')
    return `${seen.join('; ')}; the pane of one being is not there for the other`
  })

  await step('n. a command on the screen, with the desk of the person there', 25_000, async () => {
    await page!.evaluate(id => window.__tether.switchDesk(id), hers.desk)
    await sleep(1_500)
    const before = await deskIds()
    const seen: string[] = []
    for (const [words, title] of [['fechar mesa', ': Fechar mesa…'], ['hibernar guia', ': Hibernar guia'], ['recolher expandir quadro', ': Recolher ou expandir o quadro']] as const) {
      const fn = await reach(words, (i, t) => i.id.startsWith('command.') && t.endsWith(title))
      const r = await tool('run', { id: fn.id }, guest)
      need(r.error && r.data.code === 'other-desk', `${fn.id}: ${short(r.data)}`)
      seen.push(fn.id)
    }
    // Of the scope `house`: for guest there is no such function.
    const next = await reach('próxima mesa', (i, t) => i.id.startsWith('command.') && t.endsWith(': Próxima mesa'))
    const nextDesk = await tool('run', { id: next.id }, guest)
    need(nextDesk.error && nextDesk.data.code === 'unknown-function', `${next.id} by guest: ${short(nextDesk.data)}`)
    need(await page!.locator('dialog[open]').count() === 0, 'a box opened')
    need((await deskIds()).join() === before.join(), 'the desks changed')
    // The being of total reach acts on whichever desk is on the screen, also right after the person changes it.
    await page!.evaluate(id => window.__tether.switchDesk(id), ownDesk)
    await sleep(1_500)
    // A pane opened away from the screen is not the active one until the person goes to it.
    await page!.locator(`.tether-tab[data-slot="${slotId}"]:visible`).first().click()
    await sleep(300)
    // It declares no input, and on a shell pane it does nothing.
    const bare = await reach('reiniciar agente do painel', (i, t) => i.id.startsWith('command.') && i.scope === 'desk' && t.endsWith(': Reiniciar agente do painel'))
    const guests = await tool('run', { id: bare.id, input: { arg: hers.desk } }, guest)
    need(guests.error && guests.data.code === 'undeclared-input', `an arg nobody declared, by guest: ${short(guests.data)}`)
    const loose = await tool('run', { id: bare.id, input: { arg: hers.desk } })
    need(!loose.error, `an arg nobody declared, by bench: ${short(loose.data)}`)
    const own = await call(bare)
    await page!.evaluate(id => window.__tether.switchDesk(id), hers.desk)
    const raced = await tool('run', { id: bare.id })
    // `unavailable` is the command's own answer when the desk that came has no active pane.
    need(!raced.error || raced.data.code === 'unavailable', `just after the person changed desks: ${short(raced.data)}`)
    return `other-desk for guest: ${seen.join(', ')}; ${next.id}: unknown-function for guest; with an arg, ${bare.id}: undeclared-input for guest, runs for bench; by bench on its own desk: ${own.outcome}, right after the person left it: ${raced.error ? raced.data.code : raced.data.output.outcome}`
  })

  await step('o. a being without the house', 30_000, async () => {
    const ids: string[] = []
    let after: string | undefined
    let total = 0
    do {
      const r = await tool('find', { query: '', limit: 50, ...(after ? { after } : {}) }, guest)
      need(!r.error, `find: ${r.text}`)
      ids.push(...(r.data.functions as Json[]).map(f => f.id))
      total = r.data.total
      after = r.data.next
    } while (after)
    need(ids.length === total, `the walk got ${ids.length} of ${total}`)
    const verbs = fromDaemon<string[]>('verbs')
    daemon!.send({ ask: 'verbs' })
    const offered = new Set(await verbs)
    // Offered to isolated beings on purpose: they act on the being's own speech.
    const ownSpeech = new Set(['channels.edit', 'channels.delete', 'channels.pin', 'channels.pins'])
    const ofHouse = [...described.values()].filter(i => i.scope === 'house' && !offered.has(i.id) && !ownSpeech.has(i.id)).map(i => i.id as string)
    const leaked = ids.filter(id => ofHouse.includes(id))
    need(ofHouse.length > 0 && leaked.length === 0, `of the house, in its find: ${short(leaked)}`)
    for (const id of ofHouse) {
      await sameAsInvented(`describe ${id}`, x => tool('describe', { id: x }, guest), id, 'no.such-function')
      await sameAsInvented(`run ${id}`, x => tool('run', { id: x, input: { value: 1, wrong: 1 } }, guest), id, 'no.such-function')
    }
    const trace = readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n').filter(l => l.includes('"guest" (being-guest)') && l.includes('refused, out of reach'))
    need(trace.length > 0, 'no refusal of guest in the log')
    return `${total} functions for it; ${ofHouse.length} of the house answer as an invented id in describe and run; ${trace.length} refusals logged, as: ${short(trace[0]!.replace(/^\S+ \[\d+\] /, ''), 120)}`
  })

  /** What the person has in front of her, by identity and never by a name: the desk, the active pane and where her keyboard is. */
  const screen = (): Promise<Record<'desk' | 'pane' | 'focus', string>> => page!.evaluate(() => {
    const at = document.activeElement
    const slot = at?.closest('[data-slot]')?.getAttribute('data-slot')
    return {
      desk: window.__tether.activeDesk(), pane: window.__tether.activeId() ?? 'none',
      focus: !at ? 'none' : at.id ? `#${at.id}` : slot ? `${at.tagName.toLowerCase()} of ${slot}` : at.tagName.toLowerCase(),
    }
  })
  const watched: string[] = []
  const moved: string[] = []
  /** Runs an act of a being and notes whether the person's screen moved with it, also when the act fails. */
  async function watching<T>(what: string, act: () => Promise<T>): Promise<T> {
    const before = await screen()
    try { return await act() } finally {
      await sleep(600) // what an act moves may come after its answer
      const after = await screen()
      watched.push(what)
      for (const k of ['desk', 'pane', 'focus'] as const) if (before[k] !== after[k]) moved.push(`${what} moved the ${k}: ${before[k]} -> ${after[k]}`)
    }
  }
  /** The person goes to her own desk and clicks her pane. */
  async function personOnHers(): Promise<void> {
    need(hers.pane, 'there is no pane of the person: see m')
    await page!.evaluate(id => window.__tether.switchDesk(id), hers.desk)
    await page!.locator(`.tether-tab[data-slot="${hers.pane}"]:visible`).first().click()
    await sleep(800)
    const now = await screen()
    need(now.desk === hers.desk && now.pane === hers.pane, `the person is not on her pane: ${short(now)}`)
  }
  const invented = 'aaaaaaaa-0000-4000-8000-000000000000'
  const stateOf = async (id: string): Promise<Json | undefined> => (await client!.request({ t: 'list' })).slots?.find(s => s.slotId === id)

  await step('p1. the total being closes a channel of the person', 30_000, async () => {
    await personOnHers()
    const command = (words: string, title: string): Promise<Json> => reach(words, (i, t) => i.id.startsWith('command.') && t.endsWith(title))
    // Created with the person's power: the channel is hers, not the being's.
    const made = await call(await command('criar canal', ': Criar canal…'), { name: 'bench-of-the-person' })
    const id = made.result?.channel as string
    need(id, `create: ${short(made)}`)
    const record = async (): Promise<Json | undefined> => ((await client!.request({ t: 'ext-request', ext: 'channels', name: 'list', args: { closed: true } })).result as { channels: Json[] }).channels.find(c => c.id === id)
    const open = await record()
    need(open && !open.closed && !JSON.stringify(open.owner).includes(bench.id), `the channel before: ${short(open)}`)
    const close = await command('encerrar canal', ': Encerrar canal…')
    const same = await sameAsInvented('guest', x => tool('run', { id: close.id, input: { channel: x, confirmed: true } }, guest), id, invented)
    need(!(await record())?.closed, 'guest closed it')
    const out = await watching(close.id, () => call(close, { channel: id, confirmed: true }))
    await settled('the record of the channel is closed', async () => Boolean((await record())?.closed))
    const by = ((await record())!.closed as Json).by
    need(by === bench.id, `the record says it was closed by ${short(by)}, not by bench`)
    return `${close.id} answered ${short(out)}; owner ${short(open.owner)}; record closed ${short((await record())!.closed)}; ${same}`
  })

  await step('p2. the total being renames a pane of the person', 20_000, async () => {
    need(rename, 'the rename function was not reached in g')
    await personOnHers()
    const out = await watching(rename.id, () => call(rename!, { pane: hers.pane, name: 'named-by-bench' }))
    await settled('tetherd has the new name', async () => (await stateOf(hers.pane))?.name === 'named-by-bench')
    return `${rename.id} answered ${short(out)}; tetherd's state: name "named-by-bench"`
  })

  await step('p3. the total being types in a pane of the person', 35_000, async () => {
    need(hers.pane, 'there is no pane of the person: see m')
    if ((await stateOf(hers.pane))?.status !== 'running') await client!.request({ t: 'start', slotId: hers.pane })
    await personOnHers() // its terminal is drawn while it is in front of her
    const text = (): Promise<string> => page!.evaluate(id => window.__tether.text(id), hers.pane)
    await settled('the shell of the person shows its prompt', async () => (await stateOf(hers.pane))?.status === 'running' && (await text()).trim() !== '', 12_000)
    await personOnHers()
    const type = await reach('type text terminal panes', i => i.host === 'daemon' && i.id.endsWith('.type') && i.input?.required?.includes('text'))
    const field = (type.input.required as string[]).find(k => k !== 'text')!
    const mark = `typed-${randomBytes(4).toString('hex')}`
    const same = await sameAsInvented('guest', x => tool('run', { id: type.id, input: { [field]: x, text: `${mark}-guest` } }, guest), hers.pane, invented)
    const r = await watching(type.id, () => tool('run', { id: type.id, input: { [field]: hers.pane, text: mark } }))
    if (r.error && ['not-commanded', 'not-mine', 'not-owner'].includes(r.data.code)) throw new Pending(`${type.id} does not take a total being as the commander of a pane it does not own yet: ${r.data.code}: ${r.data.message}`)
    need(!r.error, `${type.id}: ${short(r.data)}`)
    await settled('the text is on the screen of the pane', async () => (await text()).includes(mark))
    need(!(await text()).includes(`${mark}-guest`), 'the text of guest is on the screen')
    return `${type.id} wrote "${mark}" on the screen of the person's pane; ${same}`
  })

  await step('p4. the screen of the person does not move', 38_000, async () => {
    need(ownDesk && slotId, 'there is no desk or pane of bench: see f and g')
    const onOwn = (): Promise<number> => page!.evaluate(id => window.__tether.slots().filter(s => window.__tether.deskOf(s.slotId) === id).length, ownDesk)
    const shell = { desk: ownDesk, folder: run, engine: 'shell' }
    const failed: string[] = []
    for (const [words, title, input] of [
      ['duplicar painel direita', ': Duplicar painel à direita', { pane: slotId, desk: ownDesk }],
      ['novo quadro', ': Novo quadro…', shell],
      ['novo painel borda quadro', ': Novo painel na borda do quadro…', { ...shell, beside: slotId }],
    ] as [string, string, Json][]) {
      try {
        await personOnHers() // each act is measured from her pane, wherever the one before left her
        const fn = await reach(words, (i, t) => i.id.startsWith('command.') && t.endsWith(title))
        const before = await onOwn()
        await watching(fn.id, async () => {
          await call(fn, input)
          await settled(`one more pane on the desk of bench after ${fn.id}`, async () => (await onOwn()) === before + 1, 7_000)
        })
      } catch (e) { failed.push(`${title.slice(2)}: ${(e as Error).message}`) }
    }
    need(moved.length === 0 && failed.length === 0, `${[...moved, ...failed].join('; ')}; watched: ${watched.join(', ')}`)
    return `desk, active pane and focus stayed through ${watched.join(', ')}`
  })

  await step('r. an isolated being creates a note and writes in it', 38_000, async () => {
    await personOnHers()
    const already = moved.length
    const mine = async (fn: Json, input: Json): Promise<Json> => {
      const r = await tool('run', { id: fn.id, input }, guest)
      need(!r.error, `${fn.id} by guest: ${short(r.data)}`)
      return r.data.output as Json
    }
    const command = (words: string, title: string): Promise<Json> => reach(words, (i, t) => i.id.startsWith('command.') && t.endsWith(title))
    const create = await reach('create new empty desk', i => i.host === 'daemon')
    const [born, write, read] = [await command('nova nota', ': Nova nota'), await command('escrever na nota', ': Escrever na nota'), await command('ler a nota', ': Ler a nota')]
    const desk = (await watching(create.id, () => mine(create, { name: 'Mesa do guest' }))).data?.desk?.id as string
    need(desk, 'guest got no desk')
    const note = (await watching(born.id, () => mine(born, { desk, title: 'Nota do guest' }))).result as Json
    need(note?.pane && note.path, `${born.id} answered ${short(note)}`)
    need(await page!.evaluate(id => window.__tether.deskOf(id), note.pane) === desk, 'the note is not on the desk of guest')
    // tetherd knows whose the pane is once the map of the desks reaches it, with the layout's save.
    let wrote = await tool('run', { id: write.id, input: { pane: note.pane, text: 'Hello', mode: 'append' } }, guest)
    const at = Date.now()
    while (wrote.error && wrote.data.code === 'unknown-target' && Date.now() - at < 6_000) {
      await sleep(200)
      wrote = await tool('run', { id: write.id, input: { pane: note.pane, text: 'Hello', mode: 'append' } }, guest)
    }
    const waited = Date.now() - at
    need(!wrote.error, `${write.id} by guest, after ${waited} ms: ${short(wrote.data)}`)
    const seen = (await watching(read.id, () => mine(read, { pane: note.pane }))).result as Json
    need(seen?.text === 'Hello', `${read.id} answered ${short(seen)}`)
    need(readFileSync(note.path, 'utf8') === 'Hello', `the file holds ${short(readFileSync(note.path, 'utf8'))}`)
    const others = await sameAsInvented(`${born.id} on a desk of the person`, x => tool('run', { id: born.id, input: { desk: x } }, guest), hers.desk, invented)
    const now = await screen()
    need(moved.length === already && now.desk === hers.desk && now.pane === hers.pane, `the screen of the person moved: ${[...moved.slice(already), short(now)].join('; ')}`)
    return `${note.path} on ${desk} holds "Hello", written ${waited} ms after it was born; the person stayed; ${others}`
  })

  await step('h. command that opens a box', 20_000, async () => {
    // The commands act on the screen: the person goes to the desk of the being.
    await page!.evaluate(id => window.__tether.switchDesk(id), ownDesk)
    await sleep(1_500)
    const boxes = (): Promise<number> => page!.locator('dialog[open]').count()
    const seen: string[] = []
    let waited = true
    for (const [words, title] of [['fechar mesa', ': Fechar mesa…'], ['novo painel', ': Novo painel…']] as const) {
      const fn = await reach(words, (i, t) => i.id.startsWith('command.') && t.endsWith(title))
      const before = await boxes()
      const at = Date.now()
      const out = await call(fn)
      const ms = Date.now() - at
      await sleep(500)
      const open = (await boxes()) - before
      seen.push(`${fn.id} answered "${out?.outcome}" in ${ms} ms with ${open} box(es) open`)
      waited &&= out?.outcome === 'waiting' && ms >= 2_500 && ms < 5_000
      for (let i = 0; i < 3 && (await boxes()) > before; i++) { await page!.keyboard.press('Escape'); await sleep(300) }
    }
    need(waited, `expected "waiting" at about 3 s: ${seen.join('; ')}`)
    return seen.join('; ')
  })

  await step('q. two beings in a channel', 60_000, async () => {
    const verb = (words: string, ...fields: string[]): Promise<Json> =>
      reach(words, i => i.id.startsWith('channels.') && fields.every(f => i.input?.properties?.[f] !== undefined))
    const create = await verb('create a channel you own', 'name', 'members')
    const bringIn = await verb('join an open channel', 'canal', 'agent')
    const say = await verb('speak in a channel', 'text', 'reply', 'files')
    const read = await verb('read the lines of a channel', 'since', 'before')
    const react = await verb('react to a line of a channel', 'seq', 'reaction')
    const as = async (who: Being, info: Json, input: Json): Promise<Json> => {
      const r = await tool('run', { id: info.id, input }, who)
      need(!r.error, `run ${info.id} by ${who.id}: ${r.data.code}: ${r.data.message}`)
      return r.data.output.data as Json
    }
    const heard = new Map<string, Json[]>()
    const over = new AbortController()
    /** The events of the being, on the stream of the session it already has: a session of another client would replace this one. */
    const listen = async (who: Being): Promise<void> => {
      const got: Json[] = []
      heard.set(who.id, got)
      const r = await fetch(`${url}/mcp/${who.id}`, {
        signal: over.signal,
        headers: { accept: 'text/event-stream', authorization: `Bearer ${readFileSync(who.keyPath, 'utf8').trim()}`, 'mcp-session-id': who.session! },
      })
      need(r.ok && r.body, `the events of ${who.id}: HTTP ${r.status}`)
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
      })().catch(() => undefined) // the end of the step aborts it
    }
    try {
      for (const who of [bench, guest]) await listen(who)
      const event = async (who: Being, what: string, fits: (e: Json) => boolean): Promise<Json> => {
        await settled(`${who.id} receives ${what}; it heard ${short(heard.get(who.id))}`, () => heard.get(who.id)!.some(fits), 10_000)
        return heard.get(who.id)!.find(fits)!
      }
      const { channel } = await as(bench, create, { name: 'bench-night' })
      await sameAsInvented('guest, before it is in', x => tool('run', { id: read.id, input: { canal: x } }, guest), channel.id, invented)
      await as(bench, bringIn, { canal: channel.id, agent: guest.id })
      const image = join(root, 'brand', 'assets', 'bridge', 'icon-16.png')
      const link = 'https://example.com/a/b?x=1&y=%20z#frag'
      const said = await as(bench, say, { canal: channel.id, text: `[imagem 1] ${link}`, files: [image], to: [guest.id] })
      const line = await event(guest, 'the line', e => e.kind === 'message' && String(e.body).includes(link))
      const path = said.files?.[0] as string
      need(path && String(line.body).includes(path) && existsSync(path), `the path of the image: ${short(line)}`)
      need(line.from?.id === bench.id && line.data?.ref === `bench-night#${said.seq}` && line.data?.to, `who, which line, to whom: ${short(line)}`)
      need(line.open?.args?.id === read.id, `the event does not say how to read it: ${short(line.open)}`)
      const lines = (await as(guest, read, line.open.args.input)).lines as Json[]
      need(lines.some(l => l.seq === said.seq && String(l.body).includes(link)), `guest read ${short(lines)}`)
      const reply = await as(guest, say, { canal: channel.id, text: 'got it', reply: said.seq })
      await as(guest, react, { canal: channel.id, seq: said.seq, reaction: 'agree' })
      const answer = await event(bench, 'the reply', e => e.kind === 'message' && e.from?.id === guest.id)
      need(answer.data?.reply_to === `bench-night#${said.seq}` && answer.data?.ref === `bench-night#${reply.seq}`, `the reply: ${short(answer)}`)
      await event(bench, 'the reaction', e => e.kind === 'notice' && String(e.body).includes('👍'))
      const hers = await call(await reach('criar canal', (i, t) => i.id.startsWith('command.') && t.endsWith(': Criar canal…')), { name: 'bench-private' })
      const secret = hers.result?.channel as string
      need(secret, `the channel of the person: ${short(hers)}`)
      const closed = await sameAsInvented('a channel of the person, for guest', x => tool('run', { id: read.id, input: { canal: x } }, guest), secret, invented)
      return `line ${said.seq} with image and link heard and read by guest; reply ${reply.seq} and 👍 heard by bench; ${closed}`
    } finally { over.abort() }
  })

  await step('i. wrong input', 15_000, async () => {
    need(rename, 'the rename function was not reached in g')
    const bad = await refused(rename, { pane: slotId || 'x', nme: 'oops' })
    const fields = bad.fields as Json[] | undefined
    need(bad.code === 'invalid-input' && fields?.some(f => f.path === 'name' && f.expected), `the error does not name the field and what is expected: ${short(bad, 500)}`)
    return `${bad.code}: ${short(fields)}`
  })

  /** The mark `find` shows, the text `describe` shows and the trace `run` left in the lab tetherd's log. */
  const houseProof = async (info: Json, ran: () => Promise<unknown>): Promise<string> => {
    const found = await tool('find', { query: info.title, limit: 50 })
    const line = (found.data.functions as Json[]).find(f => f.id === info.id)?.line as string | undefined
    need(line?.endsWith('[affects the whole house]'), `find shows no mark on ${info.id}: ${short(line)}`)
    need(typeof info.houseEffect === 'string' && info.houseEffect.length > 0, `describe shows no houseEffect on ${info.id}`)
    const traces = (): string[] => readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n').filter(l => l.includes('"bench"') && l.includes(`: ${info.id} ended`))
    const before = traces().length // earlier runs of the same function left theirs
    await ran()
    await settled(`a line about ${info.id} with the being's name in the lab tetherd's log`, () => traces().length > before)
    return `${info.id}: mark in find; houseEffect ${short(info.houseEffect, 90)}; log: ${short(traces().at(-1)!.replace(/^\S+ \[\d+\] /, ''), 110)}`
  }

  await step('k. house effect, tetherd function', 20_000, async () => {
    const stop = await reach('parar processo de fundo', i => Boolean(i.houseEffect) && Boolean(i.input?.properties?.force))
    // Step d's process, already stopped: stopping it again touches nothing.
    return houseProof(stop, () => tool('run', { id: stop.id, input: { name: 'bench-idle', reason: 'bench flight' } }))
  })

  await step('l. house effect, setting of the app', 20_000, async () => {
    const carry = [...described.values()].filter(i => i.houseEffect && i.host === 'main')
    // Its own function of one setting, or the generic "change a setting": either way the value it already has.
    const own = carry.find(i => i.id.startsWith('setting.') && !i.secret)
    if (own) { const { value } = await call(own); return houseProof(own, () => call(own, { value })) }
    const change = carry.find(i => i.input?.required?.includes('key') && i.input?.required?.includes('value'))
    if (!change) throw new Pending(`no setting is marked with houseEffect yet (${[...described.values()].filter(i => i.houseEffect && i.host !== 'daemon').length} app functions carry it)`)
    const current = await call(await reach('ler uma configuração'), { key: 'ui.deskLine' })
    return houseProof(change, () => call(change, { key: current.key, value: current.value }))
  })

  // ---- what beings gained since the live version: s to z, and 1 to 8 ----
  // These steps prove one function each, so they name it; it is still reached by `find`, by the words of its id.

  const named = (id: string): Promise<Json> => reach(id.split(/[.-]/).join(' '), i => i.id === id)
  /** `run` that must succeed, by any being: what the function itself answers, out of the wrapping of a verb or of a command. */
  async function ran(fn: Json, input: Json = {}, who = bench): Promise<any> {
    const r = await tool('run', { id: fn.id, input }, who)
    need(!r.error, `${fn.id} by ${who.id}: ${r.data.code}: ${r.data.message}`)
    const out = r.data.output
    return fn.id.startsWith('command.') ? out.result ?? out : out.data ?? out
  }
  /** Where a pane is, for comparing: the ids of the groups are of their frame, so a group is named with it. */
  const placeOf = (pane: string): Promise<{ frame: string | undefined; group: string }> => page!.evaluate(id => {
    const frame = window.__tether.frameOf(id)
    return { frame, group: `${frame}/${window.__tether.groupOf(id)}` }
  }, pane)
  const panesOn = (desk: string): Promise<string[]> => page!.evaluate(id => window.__tether.desks().find(d => d.id === id)?.panes ?? [], desk)
  /** Runs what opens a pane on a desk: the pane the window has there now and had not, whatever was answered. */
  async function opened(fn: Json, input: Json, desk: string, who = bench): Promise<string> {
    const before = new Set(await panesOn(desk))
    await ran(fn, input, who)
    let born: string | undefined
    await settled(`a new pane on ${desk} after ${fn.id}`, async () => (born = (await panesOn(desk)).find(p => !before.has(p))) !== undefined, 8_000)
    return born!
  }
  async function makeDesk(name: string, who = bench): Promise<string> {
    const desk = (await ran(await named('desks.create'), { name }, who)).desk?.id as string
    need(desk, `${who.id} got no desk`)
    await settled('the window has the desk', async () => (await deskIds()).includes(desk))
    return desk
  }
  async function openShell(desk: string, cwd: string, who = bench): Promise<string> {
    const pane = (await ran(await named('agents.open'), { kind: 'shell', cwd, desk }, who)).pane as string
    need(pane, `${who.id} got no pane`)
    await settled('the pane is on its desk', async () => (await page!.evaluate(id => window.__tether.deskOf(id), pane)) === desk, 8_000)
    return pane
  }
  const logLines = (): string[] => readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n')
  /** The names of the logs that hold a text. */
  const logsWith = (text: string): string[] => [join(home, 'tetherd.log'), join(home, 'tether-app.log'), join(run, 'tetherd.out')].filter(f => existsSync(f) && readFileSync(f, 'utf8').includes(text))
  const plainLine = (l: string): string => l.replace(/^\S+ \[\d+\] /, '')
  /** Refused, with the same words, for a function there is and for one nobody has. */
  const noFunction = async (id: string, input: Json = {}): Promise<void> => {
    await sameAsInvented(`describe ${id}`, x => tool('describe', { id: x }, guest), id, 'no.such-function')
    const r = await tool('run', { id, input }, guest)
    need(r.error && r.data.code === 'unknown-function', `${id} by guest: ${short(r.data)}`)
    await sameAsInvented(`run ${id}`, x => tool('run', { id: x, input }, guest), id, 'no.such-function')
  }

  // s. records

  const content = `content-${randomBytes(6).toString('hex')}`
  const records: { kind: 'issue' | 'board' | 'effort'; ns: string; id: string; title: string; invented: string }[] = []

  await step('s1. bench opens an issue, a board and an effort, signed on the disk', 20_000, async () => {
    const issue = await ran(await named('issues.create'), { title: 'Bench issue', description: content })
    const board = await ran(await named('boards.create'), { name: 'Bench board', filter: { text: content } })
    const effort = await ran(await named('efforts.create'), { title: 'Bench effort', body: content })
    records.push(
      { kind: 'issue', ns: 'issues', id: issue.issue, title: 'Bench issue', invented: 'i_zzzzzzz' },
      { kind: 'board', ns: 'boards', id: board.board, title: 'Bench board', invented: 'b_zzzzzzz' },
      { kind: 'effort', ns: 'efforts', id: effort.effort?.id, title: 'Bench effort', invented: 'e_zzzzzzz' },
    )
    need(records.every(r => typeof r.id === 'string' && r.id), `an id is missing: ${short(records)}`)
    const read = (...names: string[]): string => readFileSync(join(home, ...names), 'utf8')
    const line = (text: string, key: string): string => text.split('\n').find(l => l.startsWith(`${key}:`))?.slice(key.length + 1).trim() ?? 'nothing'
    const [i, b, e] = [read('issues', records[0]!.id, 'ISSUE.md'), JSON.parse(read('boards', `${records[1]!.id}.json`)) as Json, read('efforts', records[2]!.id, 'EFFORT.md')]
    const signed = { issue: [line(i, 'opened_by'), line(i, 'opened_by_name')], board: [b.madeBy?.id, b.madeBy?.name], effort: [line(e, 'created_by'), line(e, 'created_by_name')] }
    for (const [what, [id, name]] of Object.entries(signed)) need(String(id).replaceAll('"', '') === bench.id && String(name).replaceAll('"', '') === 'bench', `the ${what} on the disk is signed ${short([id, name])}`)
    return `on the disk ${records.map(r => r.id).join(', ')} are signed ${short(signed)}`
  })

  await step('s2. guest does not see them in list, read or a change', 20_000, async () => {
    need(records.length === 3, 'there are no records: see s1')
    const seen: string[] = []
    for (const r of records) {
      const list = await ran(await named(`${r.ns}.list`), {}, guest)
      need(!JSON.stringify(list).includes(r.id) && !JSON.stringify(list).includes(r.title), `${r.ns}.list shows it to guest: ${short(list)}`)
      seen.push(await sameAsInvented(`${r.ns}.read`, x => tool('run', { id: `${r.ns}.read`, input: { [r.kind]: x } }, guest), r.id, r.invented))
      seen.push(await sameAsInvented(`${r.ns}.set`, x => tool('run', { id: `${r.ns}.set`, input: { [r.kind]: x, [r.kind === 'board' ? 'name' : 'title']: 'taken' } }, guest), r.id, r.invented))
      need(!JSON.stringify(await ran(await named(`${r.ns}.read`), { [r.kind]: r.id })).includes('taken'), `guest changed the ${r.kind}`)
    }
    return `in none of the 3 lists; as an invented id: ${seen.join(', ')}`
  })

  await step('s3. guest opens an issue of its own and bench sees it', 15_000, async () => {
    const made = await ran(await named('issues.create'), { title: 'Guest issue' }, guest)
    need(made.issue, `create: ${short(made)}`)
    need(JSON.stringify(await ran(await named('issues.list'), {}, guest)).includes(made.issue), 'guest does not see its own')
    need(JSON.stringify(await ran(await named('issues.list'))).includes(made.issue), 'bench does not see it in its list')
    // The text of this verb says everything, so a being gets it alone: the author is in its line of properties, by name.
    const { text } = await ran(await named('issues.read'), { issue: made.issue })
    const author = /· aberta por (.+?) em /.exec(String(text))?.[1]
    need(author === 'guest', `bench reads it as opened by ${short(author)}: ${short(text)}`)
    const signed = /^opened_by: *"?([^"\r\n]*)/m.exec(readFileSync(join(home, 'issues', made.issue, 'ISSUE.md'), 'utf8'))?.[1]
    need(signed === guest.id, `the disk has it opened by ${short(signed)}`)
    return `${made.issue} is in both lists; bench reads it as opened by ${author}, and the disk has ${signed}`
  })

  await step('s4. the house effect of the records is in the log, with the name and no content', 10_000, async () => {
    need(records.length === 3, 'there are no records: see s1')
    const seen: string[] = []
    for (const r of records) {
      const lines = (): string[] => logLines().filter(l => l.includes(`"bench" (${bench.id}): ${r.ns}.create `) && l.includes('ended ok'))
      await settled(`the line of ${r.ns}.create`, () => lines().length > 0)
      seen.push(short(plainLine(lines().at(-1)!), 130))
    }
    need(logsWith(content).length === 0, `what was written is in ${logsWith(content).join(', ')}`)
    return `${seen.join(' | ')}; the description, the filter and the body are in no log (a title and a name are: they are the target of the line)`
  })

  // t. pages

  const site = join(run, 'site')
  let pageDesk = ''
  let htmlPane = ''
  const deskOfPages = async (): Promise<string> => (pageDesk ||= await makeDesk('Mesa das páginas'))
  /** Asks the state of a page until `ends` takes it or the time is over: the last answer, a refusal included. */
  async function pageState(pane: string, ends: (s: Json) => boolean, who = bench, ms = 9_000): Promise<Json> {
    const fn = await named('command.browser.page-state')
    for (const end = Date.now() + ms; ; await sleep(300)) {
      const r = await tool('run', { id: fn.id, input: { pane } }, who)
      const s: Json = r.error ? { state: 'refused', code: r.data.code, message: r.data.message } : r.data.output.result ?? r.data.output
      if (ends(s) || Date.now() > end) return s
    }
  }
  const shots = join(run, 'shots')
  const keepShot = (name: string, png: string): string => { mkdirSync(shots, { recursive: true }); const path = join(shots, name); writeFileSync(path, Buffer.from(png, 'base64')); return path }

  await step('t1. an html file with an image beside it and a script', 20_000, async () => {
    mkdirSync(site, { recursive: true })
    writeFileSync(join(site, 'beside.png'), readFileSync(join(root, 'brand', 'assets', 'bridge', 'icon-16.png')))
    writeFileSync(join(site, 'page.html'), htmlPage('beside.png'))
    const desk = await deskOfPages()
    htmlPane = await opened(await named('command.browser.open-file'), { path: join(site, 'page.html'), desk }, desk)
    const title = 'set by the script, image 16'
    const s = await pageState(htmlPane, x => x.state === 'failed' || (x.state === 'loaded' && x.title === title))
    need(s.state === 'loaded' && s.title === title, `page-state ended as ${short(s)}`)
    return `${htmlPane}: ${short(s)}`
  })

  await step('t2. a new tab to a closed port of localhost', 20_000, async () => {
    // A port that was free a moment ago.
    const port = await new Promise<number>((done, fail) => {
      const s = createServer().once('error', fail)
      s.listen(0, 'localhost', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)) })
    })
    const desk = await deskOfPages()
    const pane = await opened(await named('command.browser.new-tab'), { url: `http://localhost:${port}/`, desk }, desk)
    const s = await pageState(pane, x => x.state !== 'loading')
    const asked = await page!.locator('dialog[open]').count()
    need(s.state === 'failed' && s.error?.text, `page-state ended as ${short(s)}, with ${asked} box(es) open for the person`)
    return `port ${port}: ${short(s)}; ${asked} box(es) asked the person (the tab is hers, so localhost needs no permission)`
  })

  await step('t3. the photo of a page by CDP, of the html file', 20_000, async () => {
    need(htmlPane, 'there is no page: see t1')
    const shot = await shotOfTab(app!, 'page.html')
    const path = 'png' in shot ? keepShot('page-html.png', shot.png) : 'no png'
    need(isDrawn(shot), `${shotText(shot)}; ${path}`)
    return `${shotText(shot)}; ${path}`
  })

  await step('t4. a PDF, and whether it is blank', 20_000, async () => {
    mkdirSync(site, { recursive: true })
    writeFileSync(join(site, 'paper.pdf'), pdfFile('Bench paper'))
    const desk = await deskOfPages()
    const pane = await opened(await named('command.browser.open-file'), { path: join(site, 'paper.pdf'), desk }, desk)
    const s = await pageState(pane, x => x.state !== 'loading', bench, 5_000)
    let shot = await shotOfTab(app!, 'paper.pdf', 3_000)
    // The viewer draws after the page is said to be loaded.
    for (const end = Date.now() + 4_000; !isDrawn(shot) && Date.now() < end;) { await sleep(400); shot = await shotOfTab(app!, 'paper.pdf', 3_000) }
    const path = 'png' in shot ? keepShot('page-pdf.png', shot.png) : 'no png'
    const seen = `page-state ${short(s, 160)}; ${shotText(shot)}; ${path}`
    need(isDrawn(shot), `the PDF is not drawn: ${seen}`)
    return seen
  })

  // u. the boundary of files

  const room = join(run, 'room')
  const outside = join(run, 'outside')
  let roomDesk = ''

  await step('u1. guest opens a file of the folder of its pane, and nothing else', 20_000, async () => {
    for (const dir of [room, outside]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(room, 'inside.html'), '<title>inside</title>inside\n')
    writeFileSync(join(outside, 'secret.html'), '<title>outside</title>outside\n')
    if (!existsSync(join(room, 'exit'))) symlinkSync(outside, join(room, 'exit'), 'junction') // both ends are in the folder of this run
    roomDesk = await makeDesk('Mesa do quarto', guest)
    await openShell(roomDesk, room, guest)
    const open = await named('command.browser.open-file')
    const ask = (path: string): ReturnType<typeof tool> => tool('run', { id: open.id, input: { path, desk: roomDesk } }, guest)
    const answers: string[] = []
    const ways = { outside: join(outside, 'secret.html'), 'by ..': `${room}\\..\\outside\\secret.html`, 'by a junction': join(room, 'exit', 'secret.html'), missing: join(room, 'none.html') }
    for (const [how, path] of Object.entries(ways)) {
      const r = await ask(path)
      need(r.error, `${how}: opened: ${short(r.data)}`)
      answers.push(JSON.stringify(r.data))
    }
    need(new Set(answers).size === 1, `the answers differ: ${short(answers, 700)}`)
    const pane = await opened(open, { path: join(room, 'inside.html'), desk: roomDesk }, roomDesk, guest)
    // tetherd knows whose the pane is once the map of the desks reaches it.
    const s = await pageState(pane, x => x.state === 'failed' || (x.state === 'loaded' && x.title === 'inside'), guest)
    need(s.state === 'loaded' && s.title === 'inside', `the file inside: page-state ended as ${short(s)}`)
    return `inside: ${short(s, 120)}; ${Object.keys(ways).join(', ')}: one answer, ${short(answers[0], 200)}`
  })

  await step('u2. how far the folders of guest go (told, not judged)', 20_000, async () => {
    need(roomDesk, 'there is no desk of guest: see u1')
    const open = await named('command.browser.open-file')
    const seen: string[] = []
    for (const cwd of [outside, process.env.SystemRoot ?? 'C:\\Windows']) {
      const r = await tool('run', { id: 'agents.open', input: { kind: 'shell', cwd, desk: roomDesk } }, guest)
      const pane = r.error ? undefined : r.data.output.data?.pane as string | undefined
      seen.push(pane ? `a pane in ${cwd}: opened, tetherd has it in ${(await stateOf(pane))?.cwd}` : `a pane in ${cwd}: ${short(r.data)}`)
    }
    const r = await tool('run', { id: open.id, input: { path: join(outside, 'secret.html'), desk: roomDesk } }, guest)
    seen.push(`the file outside that u1 refused, now: ${r.error ? `refused (${r.data.code})` : 'OPENS'}`)
    return seen.join('; ')
  })

  // v. beings

  await step('v. bench adds an isolated being and ends it; for guest there is no such function', 20_000, async () => {
    const from = answers.length
    const list = await named('being.list')
    const ids = async (): Promise<string[]> => ((await ran(list)).beings as Json[]).map(b => b.id)
    const before = await ids()
    need(before.includes(bench.id) && before.includes(guest.id), `list: ${short(before)}`)
    const { being } = await ran(await named('being.add'), { name: 'passing', desks: 'own', house: 'no' }) as { being: Json }
    need(being?.id && being.reach?.desks === 'own' && being.reach?.house === 'no', `add: ${short(being)}`)
    need(existsSync(being.keyPath), `there is no key file at ${being.keyPath}`)
    // The key is held here so that it can be tried after its file is gone. It is never printed.
    const key = readFileSync(being.keyPath, 'utf8').trim()
    need(key.length >= 32, 'the key file has no key')
    const hello = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'functions-flight', version: '1' } }
    const passing: Being = { id: being.id, keyPath: being.keyPath, key }
    await rpc('initialize', hello, passing)
    const found = await tool('find', { query: '', limit: 1 }, passing)
    need(!found.error && found.data.total > 0, `find by the new being: ${short(found.data)}`)
    need((await ids()).includes(being.id), 'the new being is not in the list')
    const remove = await named('being.remove')
    const unsure = await refused(remove, { being: being.id })
    need(unsure.code === 'needs-confirm', `remove without confirm: ${short(unsure)}`)
    await ran(remove, { being: being.id, confirm: true })
    need(!(await ids()).includes(being.id) && !existsSync(being.keyPath), 'after the removal it is still listed, or its key file is there')
    const ends: string[] = []
    for (const [how, who] of [['its session', passing], ['a new session', { ...passing, session: undefined }]] as const) {
      const why = await rpc(how === 'its session' ? 'tools/list' : 'initialize', how === 'its session' ? {} : hello, who).then(() => '', (e: Error) => e.message)
      need(/HTTP 4\d\d/.test(why), `${how} after the removal: ${why || 'it still works'}`)
      ends.push(`${how}: ${why}`)
    }
    for (const id of ['being.list', 'being.add', 'being.reach', 'being.renew', 'being.remove']) await noFunction(id)
    need(!answers.slice(from).some(a => a.includes(key)), 'the key is in an answer')
    need(logsWith(key).length === 0, `the key is in ${logsWith(key).join(', ')}`)
    return `${before.length} listed; ${being.id} added with a key file, ${found.data.total} functions for it; removed: ${ends.join(', ')}; the key in 0 of ${answers.length - from} answers and in no log; the 5 functions are unknown-function for guest`
  })

  // w. the person's things

  await step('w1. a profile with a variable', 15_000, async () => {
    const from = answers.length
    const value = `invented-${randomBytes(8).toString('hex')}`
    const made = await ran(await named('profile.save'), { name: 'Bench profile', agent: 'claude', env: { BENCH_VARIABLE: value } })
    need(made.created === true && made.env?.includes('BENCH_VARIABLE'), `save: ${short(made)}`)
    const row = ((await ran(await named('profile.list'))).profiles as Json[]).find(p => p.id === made.id)
    need(row?.env?.includes('BENCH_VARIABLE'), `list: ${short(row)}`)
    need(readFileSync(profilesPath(home), 'utf8').includes(value), 'the value is not in the file of the profiles')
    need(!answers.slice(from).some(a => a.includes(value)), 'the value is in an answer')
    need(logsWith(value).length === 0, `the value is in ${logsWith(value).join(', ')}`)
    const line = logLines().filter(l => l.includes(`"bench" (${bench.id})`) && l.includes(made.id)).at(-1)
    need(line, 'no line of the log says who saved it')
    await noFunction('profile.save')
    return `${made.id} with ${short(made.env)}; the value is in the file, in 0 of ${answers.length - from} answers and in no log; log: ${short(plainLine(line), 110)}`
  })

  await step('w2. the patrol of a pane, on and off', 15_000, async () => {
    // An agent's slot that never starts, in no desk: a patrol asks for an agent, and no model is launched for it.
    const pane = (await client!.request({ t: 'create', kind: 'claude', cwd: run, start: false })).slot!.slotId
    const [get, set, off] = [await named('ronda.get'), await named('ronda.set'), await named('ronda.off')]
    const secret = `nudge-${randomBytes(6).toString('hex')}`
    const on = await ran(set, { pane, interval: '30m', nudge: secret })
    need(on.outcome === 'created' && on.patrol?.intervalMinutes === 30 && on.patrol.nudge === `bench: ${secret}`, `set: ${short(on)}`)
    need((await ran(get, { pane })).patrol?.intervalMinutes === 30 && existsSync(slotRondaPath(home, pane)), 'the patrol is not on')
    const ended = await ran(off, { pane })
    need(ended.outcome === 'off' && (await ran(get, { pane })).patrol === undefined, `off: ${short(ended)}`)
    need(logsWith(secret).length === 0, `what the nudge says is in ${logsWith(secret).join(', ')}`)
    need((await stateOf(pane))?.status !== 'running', 'the agent was started')
    await noFunction('ronda.set')
    return `${pane}: ${on.outcome}, every ${on.patrol.intervalMinutes} min, signed "bench: …"; then ${ended.outcome}; the nudge is in no log; the agent never started`
  })

  await step('w3. bench edits and pins its own line in a channel', 15_000, async () => {
    const { channel } = await ran(await named('channels.create'), { name: 'bench-lines' })
    const said = await ran(await named('channels.say'), { canal: channel.id, text: 'the first words' })
    const edited = await ran(await named('channels.edit'), { canal: channel.id, seq: said.seq, text: 'the second words' })
    need(edited.changed === true, `edit: ${short(edited)}`)
    await ran(await named('channels.pin'), { canal: channel.id, seq: said.seq })
    const { pins } = await ran(await named('channels.pins'), { canal: channel.id }) as { pins: Json[] }
    const lines = (await ran(await named('channels.read'), { canal: channel.id })).lines as Json[]
    const line = lines.find(l => l.seq === said.seq)
    need(pins.some(p => p.seq === said.seq), `pins: ${short(pins)}`)
    need(String(line?.body).includes('the second words') && !JSON.stringify(lines).includes('the first words'), `the lines: ${short(lines)}`)
    return `line ${said.seq} reads ${short(line!.body)}; pinned: ${short(pins)}`
  })

  // x, z: what a being does on a desk behind while the person types on hers

  let box = ''
  /** The person writes in a text file open on her desk: her keyboard is in its editor. */
  async function personInBox(): Promise<void> {
    await ensureHers()
    await page!.evaluate(id => window.__tether.switchDesk(id), hers.desk)
    if (!box) {
      const path = join(run, 'hers.txt')
      writeFileSync(path, '')
      await page!.evaluate(p => window.__tether.openFile(p), path)
      await settled('the file of the person is open', async () => (box = await page!.evaluate(() => window.__tether.notes().find(n => /hers\.txt$/i.test(n.path))?.id ?? '')) !== '', 6_000)
    }
    need(await page!.evaluate(id => window.__tether.deskOf(id), box) === hers.desk, 'the file of the person is not on her desk')
    await page!.locator(`.tether-tab[data-slot="${box}"]:visible`).first().click()
    await page!.locator(`.note-panel[data-note-id="${box}"] .monaco-editor`).first().click()
    await settled('her keyboard is in the box', () => page!.evaluate(id => window.__tether.note(id)?.focused === true, box))
  }
  /** Types in the box by CDP from before the acts to after them. Throws when the desk, the focused element or the text is not as she left it. */
  async function whileSheTypes<T>(acts: () => Promise<T>): Promise<{ out: T; still: string }> {
    await personInBox()
    const textNow = (): Promise<string> => page!.evaluate(id => window.__tether.note(id)?.text ?? '', box)
    const before = await screen()
    const had = await textNow()
    await page!.evaluate(() => {
      const w = { el: document.activeElement, left: 0, desks: [window.__tether.activeDesk()], stop: () => {} }
      const count = (): void => { w.left++ }
      document.addEventListener('focusout', count, true)
      const timer = setInterval(() => { const d = window.__tether.activeDesk(); if (d !== w.desks.at(-1)) w.desks.push(d) }, 30)
      w.stop = () => { document.removeEventListener('focusout', count, true); clearInterval(timer) }
      window.__flight = w
    })
    let typed = ''
    let over = false
    const typing = (async () => {
      for (let i = 0; !over; i++) {
        const key = 'abcdefghij'[i % 10]!
        await page!.keyboard.type(key)
        typed += key
        await sleep(40)
      }
    })()
    let out: T
    try {
      await sleep(200)
      out = await acts()
      await sleep(600) // what an act moves may come after its answer
    } finally { over = true; await typing }
    const w = await page!.evaluate(() => { const f = window.__flight!; f.stop(); return { same: f.el === document.activeElement, left: f.left, desks: f.desks } })
    await settled('', async () => (await textNow()) === had + typed, 1_500).catch(() => {})
    const now = await textNow()
    const after = await screen()
    const wrong = [
      ...(w.desks.length > 1 ? [`her desk went ${w.desks.join(' -> ')}`] : []),
      ...(before.pane !== after.pane ? [`her active pane went ${before.pane} -> ${after.pane}`] : []),
      ...(w.same ? [] : [`her keyboard went ${before.focus} -> ${after.focus}`]),
      ...(now === had + typed ? [] : [`she typed ${typed.length} letters and the box took ${now.length - had.length}`]),
    ]
    need(wrong.length === 0, `the person was disturbed: ${wrong.join('; ')}; the acts answered ${short(out)}`)
    return { out, still: `the person stayed: same desk, pane and focused element (it lost the focus ${w.left} time(s) on the way), all ${typed.length} letters typed meanwhile are in the box` }
  }

  let behind: { desk: string; a: string; b: string; c: string } | undefined

  await step('x1. a desk behind with two tabs and a frame beside them', 20_000, async () => {
    await ensureHers()
    const desk = await makeDesk('Mesa de trás')
    const shell = { desk, folder: run, engine: 'shell' }
    const a = await openShell(desk, run)
    const b = await opened(await named('command.pane.new'), { ...shell, beside: a }, desk)
    const c = await opened(await named('command.frame.new'), { ...shell, side: 'right' }, desk)
    const [pa, pb, pc] = [await placeOf(a), await placeOf(b), await placeOf(c)]
    need(pa.frame && pc.frame && pa.group === pb.group && pa.frame !== pc.frame, `the places are ${short([pa, pb, pc])}`)
    need(await page!.evaluate(() => window.__tether.activeDesk()) !== desk, 'the desk came to the front')
    behind = { desk, a, b, c }
    return `${desk}: ${a} and ${b} in one group, ${c} in a frame at the right`
  })

  await step('x2. bench moves the panes of the desk behind and a pad while the person types', 20_000, async () => {
    need(behind, 'there is no desk behind: see x1')
    const { desk, a, b, c } = behind
    const [next, right, left, fold, pad] = [
      await named('command.pane.next-tab'), await named('command.frame.focus.right'), await named('command.frame.focus.left'),
      await named('command.frame.toggle-collapse'), await named('command.pad.move-to-other-side'),
    ]
    const sideOf = (): Promise<string> => page!.evaluate(() => window.__tether.sidebars()?.placement['explorer.files'] ?? 'its own side')
    const { out, still } = await whileSheTypes(async () => {
      let tab = await ran(next, { desk })
      if (tab.was === c) { await ran(left, { desk }); tab = await ran(next, { desk }) } // the frame opened last was the active one
      need([a, b].includes(tab.was) && [a, b].includes(tab.pane) && tab.was !== tab.pane, `next tab: ${short(tab)}`)
      // Each act starts from where the one before left the desk: `was` proves it.
      const focus = await ran(right, { desk })
      need(focus.was === tab.pane && focus.pane === c, `focus at the right: ${short(focus)}`)
      const back = await ran(left, { desk })
      need(back.was === c && back.pane === tab.pane, `focus at the left: ${short(back)}`)
      const [shut, open] = [await ran(fold, { pane: c, desk, collapsed: true }), await ran(fold, { pane: c, desk, collapsed: false })]
      need(shut.collapsed === true && open.collapsed === false, `collapse and restore: ${short([shut, open])}`)
      const sides = [await sideOf()]
      const moved = await ran(pad, { pad: 'explorer.files' })
      sides.push(await sideOf())
      const returned = await ran(pad, { pad: 'explorer.files', side: moved.was })
      sides.push(await sideOf())
      need(moved.side !== moved.was && sides[1] === moved.side && returned.side === moved.was, `the pad: ${short([moved, returned, sides])}`)
      return `tab ${tab.was} -> ${tab.pane}; focus -> ${focus.pane} and back; frame collapsed and restored; pad explorer.files ${moved.was} -> ${moved.side} -> ${returned.side}`
    })
    return `${out}; ${still}`
  })

  await step('x3. the desk of the person is refused without onScreen', 15_000, async () => {
    await ensureHers()
    const { out, still } = await whileSheTypes(async () => {
      const said: string[] = []
      for (const [id, input] of [
        ['command.pane.next-tab', { desk: hers.desk }], ['command.frame.focus.right', { desk: hers.desk }],
        ['command.frame.toggle-collapse', { pane: hers.pane, desk: hers.desk, collapsed: true }],
      ] as [string, Json][]) {
        const r = await refused(await named(id), input)
        need(/the person is looking at/.test(r.message), `${id}: refused for another reason: ${short(r)}`)
        said.push(id)
      }
      return `refused, the person is looking: ${said.join(', ')}`
    })
    return `${out}; ${still}`
  })

  // y. the palette in the window

  await step('y1. a channel, a broadcast and an agent to look for', 35_000, async () => {
    await ensureHers()
    const create = await named('channels.create')
    await ran(create, { name: 'bench-find-me' })
    await ran(create, { name: 'bench-cast', kind: 'broadcast' })
    // The soul here is an inert process of node (TETHER_SOUL_CMD): no model runs.
    const agent = (await client!.request({ t: 'create', kind: 'soul', cwd: run, name: 'bench-agent', start: true })).slot!.slotId
    await settled('the window knows the agent', () => page!.evaluate(id => window.__tether.slots().some(s => s.slotId === id), agent))
    await page!.evaluate(id => window.__tether.switchDesk(id), hers.desk)
    await page!.evaluate(id => window.__tether.openSlot(id), agent)
    // It never says it started, as a real agent does: tetherd counts it as running after READY_FALLBACK_MS (server.ts), 15 s.
    await settled('the agent runs', async () => (await stateOf(agent))?.status === 'running', 20_000)
    return `channel bench-find-me, broadcast bench-cast, agent ${agent} on the desk of the person`
  })

  await step('y2. the palette: the empty box, #, @ and !', 20_000, async () => {
    await personOnHers()
    const list = ((await client!.request({ t: 'ext-request', ext: 'channels', name: 'list', args: { closed: true } })).result as { channels: Json[] }).channels.filter(c => !c.closed)
    const slots = ((await client!.request({ t: 'list' })).slots ?? []).filter(s => s.kind !== 'shell')
    const placed = await page!.evaluate(ids => ids.filter(id => window.__tether.deskOf(id) !== undefined), slots.map(s => s.slotId))
    const want: Record<string, string[]> = {
      '#': list.filter(c => c.kind !== 'broadcast').map(c => c.id), '!': list.filter(c => c.kind === 'broadcast').map(c => c.id),
      '@': slots.filter(s => placed.includes(s.slotId) || s.status === 'running').map(s => s.slotId),
    }
    const box = (): Promise<{ open: boolean; shown: string[]; input: string }> => page!.evaluate(() => window.__tether.palette())
    const photo = async (name: string): Promise<string> => {
      await sleep(250) // the offscreen window draws at 30 frames a second
      const win = await app!.browserWindow(page!)
      return keepShot(`palette-${name}.png`, await win.evaluate(async w => (await w.webContents.capturePage()).toPNG().toString('base64')))
    }
    const seen: string[] = []
    const wrong: string[] = []
    try {
      await page!.keyboard.press('Control+Shift+P')
      await settled('the palette opens', async () => (await box()).open)
      await page!.keyboard.press('Backspace') // it opens on the commands: out goes the `>`
      await settled('the box is empty', async () => (await box()).input === '')
      const hint = await page!.evaluate(() => { const p = document.querySelector<HTMLElement>('#palette .pal-hint'); return p && !p.hidden ? p.textContent ?? '' : '' })
      if (!['>', '@', '#', '!'].every(p => hint.includes(`${p} `))) wrong.push(`the hint line of the empty box is ${JSON.stringify(hint)}`)
      seen.push(`empty: "${hint}" ${await photo('empty')}`)
      for (const [prefix, name] of [['#', 'channels'], ['@', 'agents'], ['!', 'broadcasts']] as const) {
        await page!.keyboard.type(prefix)
        const ids = [...want[prefix]!].sort().join()
        await settled('', async () => [...(await box()).shown].sort().join() === ids, 2_500).catch(() => {})
        const { shown, input } = await box()
        const rows = await page!.evaluate(() => [...document.querySelectorAll('#palette-list .pal-title')].map(e => e.textContent ?? ''))
        if (input !== prefix || shown.length === 0 || [...shown].sort().join() !== ids) wrong.push(`${prefix} (the box has "${input}") shows ${short(shown)} and the bench has ${short(want[prefix])}`)
        seen.push(`${prefix} ${shown.length} ${name} ${short(rows, 120)} ${await photo(name)}`)
        await page!.keyboard.press('Backspace')
        await settled('the prefix is gone', async () => (await box()).input === '')
      }
    } finally { if ((await box()).open) await page!.keyboard.press('Escape') }
    need(wrong.length === 0, `${wrong.join('; ')}; seen: ${seen.join('; ')}`)
    return seen.join('; ')
  })

  await step('z. the preview of a note opens beside it on a desk behind', 20_000, async () => {
    await ensureHers()
    const desk = await makeDesk('Mesa da prévia')
    const [born, side, left, right] = [await named('command.note.new'), await named('command.markdown.preview.side'), await named('command.frame.focus.left'), await named('command.frame.focus.right')]
    const { out, still } = await whileSheTypes(async () => {
      const note = await opened(born, { desk, title: 'Nota da bancada', text: '# Bench\n\nA note with a preview.' }, desk)
      const preview = await opened(side, { pane: note, desk }, desk)
      const [pn, pp] = [await placeOf(note), await placeOf(preview)]
      need(pn.frame && pp.frame && pn.group !== pp.group, `the preview is in the group of the note (${short([pn, pp])}), not beside it`)
      const again = await ran(side, { pane: note, desk })
      need(again.opened === false && again.pane === preview, `asked again: ${short(again)}`)
      // The tether's own measure of the sides. The preview, opened last, is the active pane of that desk: from it to the note, and back.
      const back = await ran(left, { desk })
      need(back.was === preview && back.pane === note, `at the left of the preview there is ${short(back)}`)
      const next = await ran(right, { desk })
      need(next.was === note && next.pane === preview, `at the right of the note there is ${short(next)}`)
      return `${preview} is at the right of ${note} on ${desk}; asked again it answers the same one`
    })
    return `${out}; ${still}`
  })

  // 1 to 4. the files of a line, and the home of a being

  const attachBase = join(run, 'attach')
  const attachFile = (folder: string, name: string, body: string | Buffer): string => { const dir = join(attachBase, folder); mkdirSync(dir, { recursive: true }); const path = join(dir, name); writeFileSync(path, body); return path }
  /** Runs an act of the beings that has nothing to show the person: her desk, active pane and focus have to stay. */
  async function offScreen<T>(what: string, act: () => Promise<T>): Promise<T> {
    const already = moved.length
    const r = await watching(what, act)
    need(moved.length === already, `the screen of the person moved: ${moved.slice(already).join('; ')}`)
    return r
  }
  /** A channel of bench with guest in it. */
  async function channelWithGuest(name: string): Promise<{ id: string; name: string }> {
    const made = await ran(await named('channels.create'), { name: `${name}-${randomBytes(3).toString('hex')}`, members: [guest.id] })
    need(made.channel?.id && (made.joined as Json[]).some(j => j.id === guest.id), `create: ${short(made)}`)
    return made.channel
  }
  /** One more isolated being, with a session of its own. */
  async function isolatedBeing(name: string): Promise<Being> {
    const { being } = await ran(await named('being.add'), { name: `${name} ${randomBytes(3).toString('hex')}`, desks: 'own', house: 'no' }) as { being: Json }
    need(being?.reach?.desks === 'own' && being.reach.house === 'no', `add: ${short(being)}`)
    const who: Being = { id: being.id, keyPath: being.keyPath }
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'functions-flight', version: '1' } }, who)
    return who
  }
  /** A text of a line, page by page, as `who` gets it. */
  async function pagesOf(who: Being, canal: string, seq: number, file: string | number): Promise<string[]> {
    const pages: string[] = []
    let from: number | undefined
    do {
      const r = await tool('run', { id: 'channels.attachment', input: { canal, seq, file, ...(from !== undefined ? { from } : {}) } }, who)
      need(!r.error, `channels.attachment by ${who.id}, from ${from}: ${short(r.data)}`)
      const { text, data } = r.data.output as { text: string; data: Json }
      need(data.kind === 'text' && data.cut === (data.next !== undefined), `not a page of text: ${short(data)}`)
      need(data.next === undefined || data.next > (from ?? 0), `the next page does not go on: ${short(data)}`)
      const head = text.indexOf(':\n\n') // one line about the file, then the page
      need(head > 0, `the page has no line about the file: ${short(text)}`)
      pages.push(text.slice(head + 3))
      from = data.next
    } while (from !== undefined && pages.length < 20)
    need(from === undefined, 'the text did not end in 20 pages')
    return pages
  }

  interface SharedLine { channel: { id: string; name: string }; seq: number; image: Buffer; text: string; marker: string; chunk: string }
  let shared: SharedLine | undefined
  /** The line of bench that steps 1 and 2 read: a PNG and a text of more than two pages. */
  async function sharedLine(): Promise<SharedLine> {
    if (shared) return shared
    const marker = `inside-${randomBytes(8).toString('hex')}`
    const image = readFileSync(join(root, 'brand', 'assets', 'bridge', 'icon-16.png'))
    const base64 = image.toString('base64')
    need(base64.length >= 120, 'the image is too small to look for its base64')
    const text = Array.from({ length: 1_800 }, (_, i) => `${i} ${marker}: ação, coração, português, às três, pão e maçã\n`).join('')
    need(text.length > 100_000, `the text has only ${text.length} characters`)
    const files = [attachFile('shared', 'picture.png', image), attachFile('shared', 'long.txt', text)]
    const channel = await channelWithGuest('bench-files')
    const said = await ran(await named('channels.say'), { canal: channel.id, text: '[imagem 1] [anexo 2]', files })
    need(said.seq && said.files?.length === 2, `say: ${short(said)}`)
    // Past the header of the PNG, which every image of its size has.
    return shared = { channel, seq: said.seq, image, text, marker, chunk: base64.slice(48, 108) }
  }

  await step('1. guest reads the image and the long text of a line of bench', 40_000, () => offScreen('channels.attachment', async () => {
    const { channel, seq, image, text, chunk } = await sharedLine()
    await named('channels.attachment')
    const r = await tool('run', { id: 'channels.attachment', input: { canal: channel.id, seq, file: 1 } }, guest)
    need(!r.error, `the image: ${short(r.data)}`)
    const blocks = r.content.filter(b => b.type === 'image')
    need(blocks.length === 1 && blocks[0]!.mimeType === 'image/png', `the blocks: ${short(r.content.map(b => [b.type, b.mimeType]))}`)
    need(Buffer.from(String(blocks[0]!.data), 'base64').equals(image), `the image that came is not the file of ${image.length} bytes`)
    need(!JSON.stringify(r.data).includes(chunk) && !r.content.some(b => b.type !== 'image' && JSON.stringify(b).includes(chunk)), 'the base64 is in the structured answer or in a text block')
    const pages = await pagesOf(guest, channel.id, seq, 'long.txt')
    need(pages.length > 1 && pages.every(p => p.length <= 50_000), `pages of ${short(pages.map(p => p.length))} characters`)
    need(pages.join('') === text, `the ${pages.length} pages joined (${pages.join('').length} characters) are not the file (${text.length})`)
    // Reading leaves no line of its own; the line of the say shows that the log looked at is the one of this act.
    need(logLines().some(l => l.includes(`(${bench.id}): channels.say `) && l.includes(channel.id) && l.includes('ended ok')), 'the say of bench is not in the log')
    need(logsWith(chunk).length === 0, `the base64 is in ${logsWith(chunk).join(', ')}`)
    return `image/png of ${image.length} bytes in a block of its own, equal to the file; ${text.length} characters in pages of ${pages.map(p => p.length).join(', ')}, equal to the file; the base64 is in no structured answer and in no log`
  }))

  await step('2. an isolated being outside the channel asks for the same line', 40_000, () => offScreen('channels.attachment by a stranger', async () => {
    const { channel, seq, marker, chunk } = await sharedLine()
    const stranger = await isolatedBeing('stranger')
    // The same question has an answer for who is in the channel.
    for (const file of [1, 2]) {
      const r = await tool('run', { id: 'channels.attachment', input: { canal: channel.id, seq, file } }, guest)
      need(!r.error, `file ${file} for guest: ${short(r.data)}`)
    }
    const from = answers.length
    const seen: string[] = []
    const wrong: string[] = []
    for (const [how, ref, none] of [['id', channel.id, invented], ['name', channel.name, 'no-such-channel']] as const) {
      const ask = (fn: string, canal: string, more: Json = {}): ReturnType<typeof tool> => tool('run', { id: fn, input: { canal, ...more } }, stranger)
      const plain = (r: { data: Json }, of: string): string => JSON.stringify(r.data).replaceAll(of, '<channel>')
      const read = await ask('channels.read', ref)
      const noRead = await ask('channels.read', none)
      need(noRead.error, `channels.read of an invented ${how}: ${short(noRead.data)}`)
      seen.push(read.error
        ? `by ${how}, read: ${short(plain(read, ref))}${plain(read, ref) === plain(noRead, none) ? ', as an invented channel' : `, UNLIKE an invented channel: ${short(plain(noRead, none))}`}`
        : `by ${how}, THE STRANGER READS THE CHANNEL: ${short(read.data.output)}`)
      for (const file of [1, 2]) {
        const got = await ask('channels.attachment', ref, { seq, file })
        const noneGot = await ask('channels.attachment', none, { seq, file })
        const [mine, theirs] = [plain(got, ref), plain(noneGot, none)]
        seen.push(`file ${file}: ${mine === plain(read, ref) ? 'the answer of read' : short(mine)}${mine === theirs ? ', as an invented channel' : `, UNLIKE an invented channel: ${short(theirs)}`}`)
        if (!got.error || got.content.some(b => b.type === 'image')) wrong.push(`the stranger got file ${file} by ${how}`)
        else if (read.error && mine !== theirs) wrong.push(`the refusal of file ${file} by ${how} tells that the channel exists`)
      }
    }
    const leaked = answers.slice(from).filter(a => a.includes(marker) || a.includes(chunk)).length
    if (leaked > 0) wrong.push(`${leaked} answers carry the content of a file`)
    need(wrong.length === 0, `${wrong.join('; ')}; seen: ${seen.join('; ')}`)
    return `${stranger.id}: ${seen.join('; ')}; the content is in 0 of ${answers.length - from} answers`
  }))

  const guestHome = join(attachBase, 'home')
  /** Sets the home of guest, or takes it away with none. */
  async function setHome(folder?: string): Promise<void> {
    const { being } = await ran(await named('being.home'), { being: guest.id, ...(folder === undefined ? { clear: true } : { home: folder }) }) as { being: Json }
    need(folder === undefined ? being.home === undefined : typeof being.home === 'string' && samePath(being.home, realpathSync(folder)), `being.home answered ${short(being)}`)
  }
  /** Guest says a line with one file. */
  const attach = (canal: string, path: string): ReturnType<typeof tool> => tool('run', { id: 'channels.say', input: { canal, text: 'a file', files: [path] } }, guest)
  async function attachRefused(what: string, code: string, canal: string, path: string): Promise<void> {
    const r = await attach(canal, path)
    need(r.error && r.data.code === code, `${what}: expected ${code}, got ${short(r.data)}`)
  }

  await step('3. bench sets a home for guest, and guest attaches from it', 30_000, () => offScreen('being.home', async () => {
    const body = `do lar do ser: ação ${randomBytes(6).toString('hex')}\n`
    const path = attachFile('home', 'from-home.txt', body)
    const channel = await channelWithGuest('bench-home')
    await setHome()
    const panes = ((await client!.request({ t: 'list' })).slots ?? []).filter(s => s.cwd && samePath(s.cwd, guestHome)).map(s => s.slotId)
    need(panes.length === 0, `the folder is open in ${panes.join(', ')}`)
    await noFunction('being.home')
    const own = await tool('run', { id: 'being.home', input: { being: guest.id, home: guestHome } }, guest)
    need(own.error && own.data.code === 'unknown-function', `guest sets its own home: ${short(own.data)}`)
    await attachRefused('before the home', 'out-of-reach', channel.id, path)
    await setHome(guestHome)
    const said = await attach(channel.id, path)
    need(!said.error, `with the home: ${short(said.data)}`)
    const { seq } = said.data.output.data as Json
    const back = (await pagesOf(bench, channel.id, seq, 1)).join('')
    need(back === body, `bench read ${short(back)}`)
    return `being.home is unknown-function for guest; the same say: out-of-reach before the home, line ${seq} after it; bench read the ${Buffer.byteLength(body)} bytes back equal`
  }))

  await step('4. what guest cannot attach with a home, and without it again', 40_000, () => offScreen('channels.say with files', async () => {
    const inside = attachFile('home', 'plain.txt', 'plain\n')
    const secret = attachFile('home', 'credentials-bench.txt', 'only the name is of a secret\n')
    const away = attachFile('away', 'there.txt', 'outside\n')
    const link = join(guestHome, 'way')
    const channel = await channelWithGuest('bench-reach')
    await setHome(guestHome)
    const good = await attach(channel.id, inside)
    need(!good.error, `a file of the home: ${short(good.data)}`)
    const outOfReach = async (what: string, folder: string): Promise<void> => {
      const same = await sameAsInvented(what, name => attach(channel.id, join(folder, name)), 'there.txt', 'none.txt')
      need(same.endsWith(': out-of-reach'), same)
    }
    await outOfReach('outside the home', join(attachBase, 'away'))
    await attachRefused('missing inside the home', 'not-found', channel.id, join(guestHome, 'none.txt'))
    await attachRefused("a secret's name inside the home", 'secret-file', channel.id, secret)
    symlinkSync(join(attachBase, 'away'), link, 'junction') // both ends are in the folder of this run
    try {
      need(readFileSync(join(link, 'there.txt'), 'utf8') === 'outside\n', 'the junction does not lead outside')
      await outOfReach('by a junction of the home', link)
    } finally { rmdirSync(link) } // takes the junction itself and never what it leads to
    need(lstatSync(link, { throwIfNoEntry: false }) === undefined && existsSync(away), 'the junction is still there, or what it led to is gone')
    await setHome()
    await attachRefused('after the home was taken away', 'out-of-reach', channel.id, inside)
    return 'outside, and by a junction: out-of-reach, the same words for a file there is and an invented one; missing inside: not-found; a secret\'s name: secret-file; the same file of the home: attached, and out-of-reach after clear'
  }))

  // 5. the output, the reserve and the ruler

  await step('5. a process that prints and ends: its output, its mark and the reserve', 60_000, () => offScreen('the functions of processes', async () => {
    const from = answers.length
    const tag = randomBytes(3).toString('hex')
    const [name, other] = [`bench-prints-${tag}`, `bench-stays-${tag}`]
    // Made up, in the shape of a token. It is in the script and not in the recipe, so only what the process prints can carry it.
    const value = `ghp_${randomBytes(12).toString('hex')}`
    const dir = join(run, 'prints')
    mkdirSync(dir, { recursive: true })
    const [script, go] = [join(dir, `${tag}.mjs`), join(dir, `${tag}.go`)]
    const FIRST = 12
    const LAST = 30
    // It prints the first lines, waits for the file `go`, prints the rest and ends with 3. With no file it ends by itself.
    writeFileSync(script, [
      `import { existsSync } from 'node:fs'`,
      `const print = (a, b) => { for (let i = a; i <= b; i++) { console.log('number ' + i); if (i === 5) console.log('value ${value}') } }`,
      `print(1, ${FIRST})`,
      `const end = Date.now() + 40000`,
      `const timer = setInterval(() => {`,
      `  if (!existsSync(${JSON.stringify(go)}) && Date.now() < end) return`,
      `  clearInterval(timer); print(${FIRST + 1}, ${LAST}); process.exitCode = 3`,
      `}, 100)`,
    ].join('\n'))
    const [start, info, output, forget] = [await named('proc.start'), await named('proc.info'), await named('proc.output'), await named('proc.forget')]
    const [seen, reserved, resources, empty] = [await named('proc.seen'), await named('proc.reserved'), await named('proc.resources'), await named('proc.empty')]
    const [problems, perf] = [await named('proc.problems'), await named('perf.read')]
    const stateNow = async (which: string): Promise<Json> => (await ran(info, { name: which })).process
    const ended = (which: string): Promise<void> => settled(`${which} ends`, async () => (await stateNow(which)).status === 'exited', 10_000)
    const numbersIn = (text: string): number[] => [...text.matchAll(/ number (\d+)$/gm)].map(m => Number(m[1]))
    const upTo = (n: number): string => Array.from({ length: n }, (_, i) => i + 1).join()
    try {
      const began = await ran(start, { name, recipe: { command: process.execPath, args: [script], cwd: run } })
      need(began.process?.status === 'running', `start: ${short(began)}`)

      // A line may reach the log only with the one after it, so the last of the first part is not waited for.
      let read: Json = {}
      await settled(`${name} printed its first lines`, async () => {
        const r = await tool('run', { id: output.id, input: { name } })
        need(!r.error || r.data.code === 'no-output', `${output.id}: ${short(r.data)}`)
        read = r.error ? {} : r.data.output
        return numbersIn(String(read.output ?? '')).length >= FIRST - 1
      }, 12_000)
      const numbers = numbersIn(read.output)
      need(numbers.join() === upTo(numbers.length), `the first reading has ${short(numbers)}`)
      need(/ value \[redacted\]$/m.test(read.output), `the value is not masked in its line: ${short(String(read.output).replaceAll(value, '<VALUE>'))}`)
      const few = await ran(output, { name, lines: 3 })
      need(few.lines === 3 && few.output.split('\n').length === 3 && few.earlier === true, `the last 3 lines: ${short(few)}`)
      need(numbersIn(few.output).at(-1)! >= numbers.at(-1)!, `the 3 lines are not the last ones: ${short(few.output)}`)

      writeFileSync(go, '')
      let calls = 0
      let cursor = read.cursor as string
      await settled(`the cursor of ${name} reaches the last line`, async () => {
        const r = await ran(output, { name, cursor, lines: 4 })
        need(r.reset === undefined && r.lines <= 4, `going on from the cursor: ${short(r)}`)
        numbers.push(...numbersIn(r.output))
        cursor = r.cursor
        calls++
        return numbers.at(-1) === LAST
      }, 12_000)
      need(numbers.join() === upTo(LAST), `from the cursor on, lines are lost or repeated: ${short(numbers)}`)
      await ended(name)
      const rest = await ran(output, { name, cursor })
      need(numbersIn(rest.output).length === 0 && rest.more === false, `after the last line: ${short(rest)}`)

      const before = await stateNow(name)
      need(before.exit?.code === 3 && before.attention === true, `the mark of the end: ${short([before.exit, before.attention])}`)
      await ran(seen, { name })
      const after = await stateNow(name)
      need(!after.attention && after.status === 'exited', `after ${seen.id}: ${short([after.status, after.attention])}`)

      // A second deleted one: emptying by name has to leave it.
      await ran(start, { name: other, recipe: { command: process.execPath, args: ['-e', '0'], cwd: run } })
      await ended(other)
      const counted = await ran(resources)
      for (const which of [name, other]) await ran(forget, { name: which })
      const now = await ran(resources)
      need(now.reserved === counted.reserved + 2 && now.stopped === counted.stopped - 2 && now.running === counted.running, `counted ${short(counted)}, then ${short(now)}`)
      const kept = async (): Promise<Json[]> => (await ran(reserved)).processes
      const has = async (which: string): Promise<boolean> => (await kept()).some(p => p.name === which)
      const row = (await kept()).find(p => p.name === name)
      need(row?.deletedBy === 'bench' && !Number.isNaN(Date.parse(row.deletedAt)) && await has(other), `the reserve: ${short(await kept())}`)
      for (const input of [{ names: [name] }, { names: [name], confirm: false }]) {
        const unsure = await refused(empty, input)
        need(unsure.code === 'needs-confirm', `${empty.id} without confirm: ${short(unsure)}`)
      }
      need(await has(name) && await has(other), 'without confirm something left the reserve')
      const gone = await ran(empty, { names: [name], confirm: true })
      need(gone.erased?.join() === name && !await has(name) && await has(other), `emptied by name: ${short(gone)}; the reserve: ${short(await kept())}`)
      need((await ran(empty, { names: [other], confirm: true })).erased?.join() === other && (await ran(resources)).reserved === counted.reserved, 'the second one did not leave the reserve')

      const listed = (await ran(problems)).problems as Json[]
      need(Array.isArray(listed) && listed.every(p => ['id', 'kind', 'title', 'text', 'state', 'stateText'].every(k => typeof p[k] === 'string') && ['processes', 'sides', 'options', 'timeline'].every(k => Array.isArray(p[k]))), `${problems.id}: ${short(listed)}`)
      const ruler = await ran(perf, { samples: 5 })
      const isMap = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v)
      need(ruler.now > 0 && ruler.intervalMs > 0 && isMap(ruler.dropped) && isMap(ruler.labels), `${perf.id}: ${short(ruler)}`)
      need(ruler.samples.length > 0 && ruler.samples.length <= 5 && (ruler.samples as Json[]).every(s => ['t', 'maxMs', 'p99Ms'].every(k => typeof s[k] === 'number')), `its samples: ${short(ruler.samples)}`)
      need(ruler.incidents.length <= 5 && (ruler.incidents as Json[]).every(i => typeof i.t === 'number' && typeof i.kind === 'string'), `its incidents: ${short(ruler.incidents)}`)
      need(((await ran(perf, { since: ruler.now })).samples as Json[]).every(s => s.t > ruler.now), `${perf.id} with since gives older samples`)

      const theirs: [string, Json][] = [[output.id, { name }], [seen.id, { name }], [reserved.id, {}], [resources.id, {}], [empty.id, { confirm: true }], [problems.id, {}], [perf.id, {}]]
      for (const [id, input] of theirs) await noFunction(id, input)

      const leaked = answers.slice(from).filter(a => a.includes(value)).length
      need(leaked === 0, `the value is in ${leaked} answers`)
      need(logsWith(value).length === 0, `the value is in ${logsWith(value).join(', ')}`)
      return `${LAST} numbered lines, ${calls} call(s) from the cursor, none lost or repeated; the value reads [redacted], in 0 of ${answers.length - from} answers and in no log of tetherd or the app; mark of the end cleared; reserve ${counted.reserved} -> ${now.reserved} -> ${counted.reserved}, by name and only with confirm; ${listed.length} problem(s); ruler with ${ruler.samples.length} samples, ${ruler.incidents.length} incident(s); the ${theirs.length} functions are unknown-function for guest`
    } finally { writeFileSync(go, '') } // the process ends by itself, wherever the step stopped
  }))

  // 6. closed sessions

  await step('6. bench reopens a closed session on a desk behind, and has the tether forget it', 80_000, () => offScreen('the functions of closed sessions', async () => {
    const [reopen, forget, close] = [await named('command.regency.reopen-session'), await named('command.regency.forget-session'), await named('command.pane.close')]
    const desk = await makeDesk('Mesa da sessão encerrada')
    const name = `bench-closed-${randomBytes(3).toString('hex')}`
    // The stand-in of an agent (TETHER_SOUL_CMD), never started and in no desk: to the tether, a closed session.
    const session = (await client!.request({ t: 'create', kind: 'soul', cwd: run, name, start: false })).slot!.slotId
    const tabOn = (): Promise<string | undefined> => page!.evaluate(id => window.__tether.deskOf(id), session)
    const says = async (fn: Json, input: Json, words: RegExp): Promise<void> => {
      const r = await refused(fn, input)
      need(words.test(r.message), `${fn.id} with ${short(input)}: refused for another reason: ${short(r)}`)
    }
    try {
      await settled('the window knows the session', () => page!.evaluate(id => window.__tether.slots().some(s => s.slotId === id), session))
      need(await tabOn() === undefined, 'the session was born with a pane')

      await says(reopen, { session: invented, desk }, /no closed session/)
      await says(reopen, { session, desk: 'no-such-desk' }, /no desk/)
      await says(forget, { session: invented, confirm: true }, /Nothing was done/)
      await noFunction(reopen.id, { session, desk })
      await noFunction(forget.id, { session, confirm: true })
      await says(forget, { session }, /confirm: true/)
      need(await stateOf(session) !== undefined && await tabOn() === undefined, 'a refusal changed the session')

      const back = await ran(reopen, { session, desk })
      need(back.session === session && back.desk === desk, `${reopen.id} answered ${short(back)}`)
      let pid: number | undefined
      await settled('the session runs in a pane of the desk', async () => {
        const s = await stateOf(session)
        pid = s?.pid
        return ['starting', 'running'].includes(s?.status) && pid !== undefined && await tabOn() === desk
      }, 12_000)
      await says(forget, { session, confirm: true }, /Nothing was done/)
      need((await stateOf(session))?.pid === pid, 'forgetting a session that runs touched it')

      // The stand-in never reports that it started, so tetherd waits about 15 s before it ends it (KILL_STALL_MS).
      await ran(close, { pane: session, stop: true })
      await settled('the session ended and has no pane', async () => !['starting', 'running', 'queued'].includes((await stateOf(session))?.status) && await tabOn() === undefined, 25_000)
      const alive = (): boolean => { try { process.kill(pid!, 0); return true } catch { return false } }
      await settled(`the process ${pid} is gone`, () => !alive())

      await says(forget, { session, confirm: false }, /confirm: true/)
      need(await stateOf(session) !== undefined, 'forgotten without confirm')
      const gone = await ran(forget, { session, confirm: true })
      need(gone.forgotten === session && gone.name === name, `${forget.id} answered ${short(gone)}`)
      await settled('tetherd and the window have no such session', async () => await stateOf(session) === undefined && !await page!.evaluate(id => window.__tether.slots().some(s => s.slotId === id), session))
      await says(reopen, { session, desk }, /no closed session/)
      return `${session}, never started, reopened on ${desk} and ran (pid ${pid}); while it had a pane forget was refused; stopped and closed, it was forgotten only with confirm; an invented session and an invented desk are refused; both functions are unknown-function for guest`
    } finally { if (await stateOf(session)) await client!.request({ t: 'forget', slotId: session }) } // it stops the process first
  }))

  // 7 and 8. the notes a being made

  const NOTE_PAGE = 50_000
  const notesFolder = join(user, 'notes')
  interface MadeNote { note: string; pane: string; path: string }
  /** Each function of these steps is reached by `find` once; after that it is run by its id. */
  const reachNotes = async (): Promise<void> => {
    for (const id of ['command.note.new', 'command.pane.close', 'note.list', 'note.read', 'command.note.reopen', 'command.note.write', 'command.note.read', 'agents.read-screen']) await named(id)
  }
  const runAs = (who: Being, id: string, input: Json = {}): Promise<any> => ran({ id }, input, who)
  /** The note in the list of `who`: these steps ask for the newest ones, which are in its first page. */
  const listed = async (who: Being, note: string): Promise<Json | undefined> => ((await runAs(who, 'note.list')).notes as Json[]).find(n => n.note === note)
  /** tetherd knows of a tab that opened or closed once the map of the desks reaches it, with the layout's save. */
  const listedIn = (who: Being, note: string, pane: string | undefined): Promise<void> => settled(`note.list of ${who.id} has ${note} ${pane ? `open in ${pane}` : 'closed'}`, async () => {
    const row = await listed(who, note)
    return row !== undefined && row.open === (pane !== undefined) && row.pane === pane
  }, 8_000)
  async function makeNote(who: Being, desk: string, title: string, text: string): Promise<MadeNote> {
    const made = await runAs(who, 'command.note.new', { desk, title, text })
    need(/^n_/.test(made.note) && made.pane && made.path, `command.note.new by ${who.id} answered ${short(made)}`)
    need(samePath(dirname(made.path), notesFolder), `the note is outside the folder of this run: ${made.path}`)
    await listedIn(who, made.note, made.pane)
    return { note: made.note, pane: made.pane, path: made.path }
  }
  async function closeNote(who: Being, { note, pane }: MadeNote): Promise<void> {
    const out = await runAs(who, 'command.pane.close', { pane, stop: false })
    need(out.closed === true && await page!.evaluate(id => window.__tether.deskOf(id), pane) === undefined, `command.pane.close answered ${short(out)}`)
    await listedIn(who, note, undefined)
  }
  /** The whole note by its id, page by page, and the size of each page. */
  async function wholeNote(who: Being, note: string): Promise<{ text: string; pages: number[] }> {
    let text = ''
    const pages: number[] = []
    for (let next: number | undefined = 0; next !== undefined;) {
      const r: Json = await runAs(who, 'note.read', { note, ...(next > 0 ? { from: next } : {}) })
      need(r.note === note && typeof r.text === 'string' && r.text.length <= NOTE_PAGE, `note.read from ${next}: ${short(r)}`)
      text += r.text
      pages.push(r.text.length)
      const more: boolean = text.length < r.characters
      need((r.cut === true) === more && r.next === (more ? text.length : undefined) && (!more || r.text.length === NOTE_PAGE), `page ${pages.length} ends at ${text.length} of ${r.characters}, with cut ${r.cut} and next ${r.next}`)
      next = r.next
    }
    return { text, pages }
  }

  await step('7. guest closes a long note of its own, finds it, reads it, opens it again and writes in it', 70_000, async () => {
    await reachNotes()
    const tag = randomBytes(3).toString('hex')
    const text = Array.from({ length: 1_500 }, (_, i) => `${i} ${tag}: ação, coração, português, às três, pão e maçã\n`).join('')
    need(text.length > NOTE_PAGE, `the text has only ${text.length} characters`)
    const { out, still } = await whileSheTypes(async () => {
      const desk = await makeDesk('Mesa da nota longa', guest)
      const title = `Nota longa ${tag}`
      const made = await makeNote(guest, desk, title, text)
      await closeNote(guest, made)
      const row = await listed(guest, made.note)
      need(row?.title === title && row.open === false && row.gone === undefined, `the row of the closed note: ${short(row)}`)
      const closed = await wholeNote(guest, made.note)
      need(closed.pages.length > 1 && closed.text === text, `closed, note.read gave ${closed.text.length} characters in ${closed.pages.length} page(s), not the ${text.length} written`)

      const back = await runAs(guest, 'command.note.reopen', { note: made.note, desk })
      need(back.note === made.note && back.opened === true && back.pane, `command.note.reopen answered ${short(back)}`)
      need(await page!.evaluate(id => window.__tether.deskOf(id), back.pane) === desk, 'the note opened again is not on the desk of guest')
      await listedIn(guest, made.note, back.pane)

      const added = `the last line, ${randomBytes(6).toString('hex')}`
      const wrote = await runAs(guest, 'command.note.write', { pane: back.pane, text: added, mode: 'append' })
      need(wrote.characters === text.length + added.length, `command.note.write answered ${short(wrote)}`)
      await settled('the new text is saved', () => readFileSync(made.path, 'utf8') === text + added)
      const now = await wholeNote(guest, made.note)
      need(now.text === text + added, `after the writing, note.read gave ${now.text.length} characters, ending in ${short(now.text.slice(-60))}`)

      const screenOf = await tool('run', { id: 'agents.read-screen', input: { guia: back.pane } }, guest)
      need(screenOf.error && screenOf.data.code === 'no-conductor', `agents.read-screen of a note: ${short(screenOf.data)}`)
      need(String(screenOf.data.message).includes('command.note.read') && String(screenOf.data.message).includes(back.pane), `the refusal does not name what reads the note: ${short(screenOf.data)}`)
      // What the refusal says to run answers.
      const told = await runAs(guest, 'command.note.read', { pane: back.pane })
      need(told.text === (text + added).slice(0, NOTE_PAGE), `command.note.read answered ${short(told)}`)
      return `${made.note}: closed, listed as not open, read equal in pages of ${closed.pages.join(', ')}; opened again in ${back.pane}, written in and read by id with the new text (${now.text.length} characters); agents.read-screen: ${short(screenOf.data.message)}`
    })
    return `${out}; ${still}`
  })

  await step('8. a note of another, or one that is gone, for an isolated being', 90_000, async () => {
    await reachNotes()
    const tag = randomBytes(3).toString('hex')
    // The person's note: a file of her notes folder, open on her desk. No record names it, so it is asked for by all it has.
    await ensureHers()
    mkdirSync(notesFolder, { recursive: true })
    const herPath = join(notesFolder, `hers-${tag}.md`)
    writeFileSync(herPath, 'a note of the person\n')
    await page!.evaluate(id => window.__tether.switchDesk(id), hers.desk)
    await page!.evaluate(p => window.__tether.openFile(p), herPath)
    let herPane = ''
    await settled('the note of the person is open', async () => (herPane = await page!.evaluate(name => window.__tether.notes().find(n => n.path.endsWith(name))?.id ?? '', `hers-${tag}.md`)) !== '', 6_000)
    need(await page!.evaluate(id => window.__tether.deskOf(id), herPane) === hers.desk, 'the note of the person is not on her desk')
    await sleep(1_500) // the map with it reaches tetherd with the layout's save

    const { out, still } = await whileSheTypes(async () => {
      const stranger = await isolatedBeing('reader')
      const [guestDesk, strangerDesk, benchDesk] = [await makeDesk('Notas do guest', guest), await makeDesk('Notas do outro', stranger), await makeDesk('Notas da bancada')]
      const [guestText, benchText] = [`of guest ${tag}`, `of bench ${tag}`]
      const ofGuest = await makeNote(guest, guestDesk, `guest-${tag}`, guestText)
      const ofBench = await makeNote(bench, benchDesk, `bench-${tag}`, benchText)
      // Each id has an answer for who reaches the note.
      need((await wholeNote(guest, ofGuest.note)).text === guestText, 'guest does not read its own note')
      need((await wholeNote(bench, ofBench.note)).text === benchText, 'bench does not read its own note')
      need((await wholeNote(bench, ofGuest.note)).text === guestText && (await listed(bench, ofGuest.note))?.by === guest.id, 'the total being does not read the note of guest, or is not told whose it is')

      const noSuchNote = 'n_zzzzzzzzzz'
      const alike: string[] = []
      for (const [what, who, desk, ids] of [
        ['the note of guest, for another', stranger, strangerDesk, [ofGuest.note]],
        ['the note of bench, for guest', guest, guestDesk, [ofBench.note]],
        ['the note of the person, for guest', guest, guestDesk, [herPane, `hers-${tag}`, herPath.replaceAll('\\', '/')]],
      ] as [string, Being, string, string[]][]) {
        for (const id of ids) {
          const read = await sameAsInvented(`note.read, ${what}`, note => tool('run', { id: 'note.read', input: { note } }, who), id, noSuchNote)
          const reopen = await sameAsInvented(`command.note.reopen, ${what}`, note => tool('run', { id: 'command.note.reopen', input: { note, desk } }, who), id, noSuchNote)
          need(read.endsWith(': unknown-note') && reopen.endsWith(': unknown-target'), `refused for another reason: ${read}; ${reopen}`)
        }
        alike.push(what)
      }
      need((await runAs(stranger, 'note.list')).total === 0, 'the other being has notes in its list')
      need(await listed(guest, ofBench.note) === undefined, 'the note of bench is in the list of guest')

      const lost = await makeNote(guest, guestDesk, `lost-${tag}`, 'soon deleted')
      await closeNote(guest, lost)
      need((await wholeNote(guest, lost.note)).text === 'soon deleted', 'guest does not read the note before it is deleted')
      const isGone = async (when: string): Promise<void> => {
        const read = await tool('run', { id: 'note.read', input: { note: lost.note } }, guest)
        need(read.error && read.data.code === 'gone', `note.read, ${when}: ${short(read.data)}`)
        const row = await listed(guest, lost.note)
        need(row?.gone === true && row.open === false, `note.list, ${when}: ${short(row)}`)
        // A command of the window fails with one code, `failed`: the reason is in its words.
        const reopen = await tool('run', { id: 'command.note.reopen', input: { note: lost.note, desk: guestDesk } }, guest)
        need(reopen.error && /não existe mais/.test(reopen.data.message), `command.note.reopen, ${when}: ${short(reopen.data)}`)
      }
      unlinkSync(lost.path) // makeNote saw that it is in the folder of this run
      await isGone('deleted')
      const other = `another-${randomBytes(6).toString('hex')}`
      const from = answers.length
      writeFileSync(lost.path, other)
      await isGone('with another file in its place')
      need(!answers.slice(from).some(a => a.includes(other)), 'what the new file holds is in an answer')
      const notesOn = async (desk: string): Promise<string> => (await panesOn(desk)).filter(p => p.startsWith('note:')).join()
      need(await notesOn(strangerDesk) === '' && await notesOn(guestDesk) === ofGuest.pane, `a refusal opened a note: ${short([await notesOn(strangerDesk), await notesOn(guestDesk)])}`)
      return `as an invented id in note.read and command.note.reopen: ${alike.join('; ')}; the total being reads the note of guest; deleted: gone in read, list and reopen, also with a new file of that name`
    })
    return `${out}; ${still}`
  })

  await step('j. app closed', 25_000, async () => {
    need(newDesk, 'the command of f was not reached')
    await closeApp(true)
    let r = await tool('run', { id: newDesk.id })
    while (r.data.code === 'app-gone') r = await tool('run', { id: newDesk.id })
    const offered = readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n').filter(l => l.includes('functions: window offers')).slice(-2).map(l => l.replace(/^.*functions: /, ''))
    need(r.error && r.data.code === 'no-app', `answered ${short(r.data)}; the last window offers in tetherd's log: ${offered.join(', then ')}`)
    need(/open/i.test(r.data.message), `the message does not say what to open: ${r.data.message}`)
    return `no-app: ${r.data.message}`
  })

  // 9. how a wait for the app ends: by its answer, by the fall of the caller's connection, or by the end of the app. It flies after
  // j and opens the app again when j closed it.

  const waitDesk = async (): Promise<string> => {
    if (!app) {
      const offers = (): number => logLines().filter(l => l.includes('functions: window offers')).length
      const before = offers()
      await startApp()
      await settled('the window of the new app offers its functions', () => offers() > before, 15_000)
      await offersStill()
    }
    return makeDesk('Mesa da espera')
  }
  /** The input of a note with a mark of its own, and the notes on the disk that carry the mark: one for each time the act was done. */
  const markedNote = (desk: string): { input: Json; made(): number } => {
    const mark = `wait-${randomBytes(6).toString('hex')}`
    return {
      input: { desk, title: mark, text: `text of ${mark}` },
      made: () => existsSync(notesFolder) ? readdirSync(notesFolder).filter(f => f.endsWith('.md') && readFileSync(join(notesFolder, f), 'utf8').includes(`text of ${mark}`)).length : 0,
    }
  }
  /** Watches a call without waiting for it: `end` tells how it settled, a rejection included; undefined until then. */
  function watchCall<T>(work: Promise<T>): { end(): { value: T } | { error: unknown } | undefined } {
    let seen: { value: T } | { error: unknown } | undefined
    work.then(value => { seen = { value } }, (error: unknown) => { seen = { error } })
    return { end: () => seen }
  }
  const endText = (end: { value: unknown } | { error: unknown } | undefined): string => !end ? 'nothing' : 'error' in end ? String(end.error) : short(end.value)

  await step('9a. an answer of the app that takes 35 s', 150_000, async () => {
    const HOLD_MS = 35_000
    const fn = await named('command.note.new')
    const { input, made } = markedNote(await waitDesk())
    const about = (words: string): string[] => logLines().filter(l => l.includes(`(${bench.id}): ${fn.id} ${words}`))
    const [slowBefore, overBefore] = [about('is still waited for after').length, about('is no longer waited for').length]
    await holdAnswers()
    let ms = 0
    let call: ReturnType<typeof watchCall<Awaited<ReturnType<typeof tool>>>>
    try {
      const at = Date.now()
      call = watchCall(tool('run', { id: fn.id, input }, bench, 90_000).finally(() => { ms = Date.now() - at }))
      await settled('the window answered', async () => (await heldAnswers()) === 1, 10_000)
      await sleep(HOLD_MS - (Date.now() - at))
      need(!call.end(), `the call ended before the app answered: ${endText(call.end())}`)
    } finally { await releaseAnswers() }
    await settled('the call is answered', () => call.end() !== undefined, 10_000)
    const end = call.end()
    need(end && 'value' in end, `the call failed: ${endText(end)}`)
    const r = end.value
    const result = r.data.output?.result as Json | undefined
    need(!r.error && r.data.output.outcome === 'ran' && result?.pane && result.path, `answered ${short(r.data)}`)
    need(ms >= HOLD_MS, `answered in ${ms} ms`)
    need(readFileSync(result.path, 'utf8') === input.text && made() === 1, `the note of the answer is not the one asked for, or was made ${made()} times`)
    await settled('the log tells that the wait is over', () => about('is no longer waited for').length === overBefore + 1)
    const slow = about('is still waited for after')
    need(slow.length === slowBefore + 1, `${slow.length - slowBefore} line(s) of the slow wait in tetherd's log`)
    return `answered after ${ms} ms with the note ${result.path}; log: ${short(plainLine(slow.at(-1)!))}`
  })

  await step('9b. the connection of being-client falls with a call under way', 120_000, async () => {
    interface Client { start(): Promise<unknown>; stop(): void; call(name: string, args?: Json): Promise<Json> }
    const { BeingClient } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as { BeingClient: new (o: Json) => Client }
    const fn = await named('command.note.new')
    const { input, made } = markedNote(await waitDesk())
    const states: string[] = []
    // It takes the connection of bench from the flight, which asks for it back at the end.
    const caller = new BeingClient({
      endpointFile: beingEndpointPath(home), keyFile: bench.keyPath, beingId: bench.id,
      cursorStore: { load: async () => undefined, save: async () => {} }, onState: (s: string) => { states.push(s) },
    })
    try {
      await within(15_000, 'being-client is online', caller.start())
      await holdAnswers()
      try {
        const call = watchCall(caller.call('run', { id: fn.id, input }))
        await settled('the window answered', async () => (await heldAnswers()) === 1, 10_000)
        need(!call.end(), `the call ended before the fall: ${endText(call.end())}`)
        const from = states.length
        const dropped = fromDaemon<string[]>('dropped')
        daemon!.send({ ask: 'drop', being: bench.id })
        const methods = await dropped
        need([...methods].sort().join() === 'GET,POST', `the connections broken had ${short(methods)}, not the events and the call`)
        await settled('the call ends', () => call.end() !== undefined, 10_000)
        const end = call.end()
        need(end && 'error' in end, `the call was answered: ${endText(end)}`)
        const error = end.error as Error & { code?: unknown }
        need(error.code === 'call-outcome-unknown', `the call failed with ${short(error.code)}: ${error.message}`)
        await settled('being-client is online again', () => states.slice(from).includes('offline') && states.at(-1) === 'online', 20_000)
        // The new connection takes calls, and a call sent again would go out with it.
        const found = await within(10_000, 'find by being-client', caller.call('find', { query: '', limit: 1 }))
        need(found.isError !== true, `find after the fall: ${short(found)}`)
        await sleep(3_000)
        need(await heldAnswers() === 1 && made() === 1, `the window answered ${await heldAnswers()} time(s) and there are ${made()} notes: the call was sent again`)
        return `${error.code}: ${short(error.message)}; then ${states.slice(from).join(', ')}; the act was done once`
      } finally { await releaseAnswers() }
    } finally {
      caller.stop()
      bench.session = undefined
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'functions-flight', version: '1' } })
    }
  })

  await step('9c. the app ends with a call under way', 120_000, async () => {
    const fn = await named('command.note.new')
    const desk = await waitDesk()
    const { input, made } = markedNote(desk)
    await holdAnswers()
    const call = watchCall(tool('run', { id: fn.id, input }, bench, 90_000))
    try {
      await settled('the window answered', async () => (await heldAnswers()) === 1, 10_000)
      need(!call.end(), `the call ended before the app did: ${endText(call.end())}`)
    } catch (e) { await releaseAnswers(); throw e }
    await closeApp()
    await settled('the call is answered', () => call.end() !== undefined, 15_000)
    const end = call.end()
    need(end && 'value' in end, `the call failed: ${endText(end)}`)
    const gone = end.value
    need(gone.error && gone.data.code === 'app-gone', `answered ${short(gone.data)}`)
    need(/may or may not have been done/.test(gone.data.message) && !/nothing (was|has been)/i.test(gone.data.message), `the text of app-gone: ${gone.data.message}`)
    need(made() === 1, `the act under way was done ${made()} times`)
    const after = markedNote(desk)
    const away = await tool('run', { id: fn.id, input: after.input })
    need(away.error && away.data.code === 'no-app' && /nothing was run/i.test(away.data.message), `with the app away: ${short(away.data)}`)
    need(after.made() === 0, 'the call made with the app away was done')
    return `app-gone: ${gone.data.message} (the note was on the disk); then no-app: ${away.data.message}`
  })
}

const started = Date.now()
try {
  await flight()
} catch (e) {
  failures++
  console.log(`FAIL flight: ${e instanceof Error ? e.stack : String(e)}`)
} finally {
  await land().catch(e => console.log(`cleanup failed: ${(e as Error).message}`))
  console.log(`${failures} FAIL in ${Math.round((Date.now() - started) / 1000)} s`)
  process.exit(failures ? 1 : 0)
}
