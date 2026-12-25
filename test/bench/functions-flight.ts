// Bench flight of tether's function registry: `node test/bench/functions-flight.ts`.
// A tetherd and an app of this worktree, hidden, on a home, a user folder and a pipe of their own, and an MCP client over
// http://localhost that knows only `find`, `describe` and `run`: no function id is written here, each one is reached by words.
// It ends only the processes it started, by identity, and leaves its folder (C:/atrium/.tmp/functions-bench/<time>) in place.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { defaultTetherHome, samePath } from '../../src/core/paths.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'

type Json = Record<string, any>
declare const window: { __tether: { desks(): { id: string }[]; slots(): { slotId: string }[]; openSlot(slotId: string): Promise<void> } }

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
})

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

let url = ''
const key = randomBytes(24).toString('hex')
let session: string | undefined
let seq = 0
/** Every response body, as it came. */
const answers: string[] = []

async function rpc(method: string, params: Json): Promise<Json> {
  const r = await fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(40_000),
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${key}`, ...(session ? { 'mcp-session-id': session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  })
  const text = await r.text()
  answers.push(text)
  session = r.headers.get('mcp-session-id') ?? session
  need(r.ok, `${method}: HTTP ${r.status}`)
  const body = JSON.parse(text) as Json
  need(!body.error, `${method}: ${body.error?.message}`)
  return body.result as Json
}
async function tool(name: 'find' | 'describe' | 'run', args: Json): Promise<{ error: boolean; data: Json; text: string }> {
  const r = await rpc('tools/call', { name, arguments: args })
  return { error: r.isError === true, data: r.structuredContent as Json, text: String(r.content?.[0]?.text ?? '') }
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
  const out = openSync(join(run, 'tetherd.out'), 'a')
  daemon = spawn(process.execPath, [daemonEntry], {
    cwd: run, env: { ...process.env, BENCH_MCP_KEY: key }, stdio: ['ignore', out, out, 'ipc'], windowsHide: true,
  })
  const granted = fromDaemon<string>('url')
  daemonOwned = await claim(daemon.pid!, { cmdIncludes: daemonEntry, what: 'bench tetherd' })
  url = await granted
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
  for (const name of ['node.exe', 'electron.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe']) {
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

// ---------- the flight ----------

async function flight(): Promise<void> {
  mkdirSync(home, { recursive: true })
  mkdirSync(user, { recursive: true })
  console.log(`bench: ${run}`)
  console.log(await within(150_000, 'app build', buildIfStale()))
  await within(30_000, 'tetherd', startTetherd())
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'functions-flight', version: '1' } })
  const tools = ((await rpc('tools/list', {})).tools as Json[]).map(t => t.name)
  need(tools.join() === 'find,describe,run', `the entry has other tools: ${tools.join()}`)
  await within(45_000, 'app', startApp())

  // The app offers in waves (extensions register late): the total has to stand still.
  let total = -1
  for (let same = 0, i = 0; same < 4 && i < 60; i++) {
    const now = (await tool('find', { query: '', limit: 1 })).data.total as number
    same = now === total ? same + 1 : 0
    total = now
    await sleep(500)
  }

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
  let newDesk: Json | undefined

  await step('f. command without input', 20_000, async () => {
    newDesk = await reach('nova mesa', (i, t) => i.id.startsWith('command.') && t.endsWith(': Nova mesa'))
    const before = await desks()
    const out = await call(newDesk)
    await settled('one more desk', async () => (await desks()) === before + 1)
    return `"${newDesk.title}" answered ${short(out)}; desks ${before} -> ${await desks()}`
  })

  let slotId = ''
  let rename: Json | undefined
  const slotName = async (): Promise<string | undefined> => (await client!.request({ t: 'list' })).slots?.find(s => s.slotId === slotId)?.name

  await step('g. pane.rename with input', 25_000, async () => {
    slotId = (await client!.request({ t: 'create', kind: 'shell', cwd: run, start: false })).slot!.slotId
    await settled('the window knows the pane', () => page!.evaluate(id => window.__tether.slots().some(s => s.slotId === id), slotId))
    await page!.evaluate(id => window.__tether.openSlot(id), slotId)
    rename = await reach('renomear painel', i => i.input?.required?.includes('pane') && i.input?.required?.includes('name'))
    const out = await call(rename, { pane: slotId, name: 'bench-renamed' })
    await settled('the daemon has the new name', async () => (await slotName()) === 'bench-renamed')
    return `answered ${short(out)}; tetherd's state: name "${await slotName()}"`
  })

  await step('h. command that opens a box', 20_000, async () => {
    const boxes = (): Promise<number> => page!.locator('dialog[open]').count()
    const seen: string[] = []
    let waited = true
    for (const [words, title] of [['fechar mesa', ': Fechar mesa…'], ['criar canal', ': Criar canal…']] as const) {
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
