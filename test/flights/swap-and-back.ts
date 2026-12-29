// The rehearsal of the swap of versions and of the way back, on a home of its own, with the commands meant for the real house:
//
//   node test/flights/swap-and-back.ts --checkout C:/atrium/.tmp/wt/tether-swap [--to c696e98c]
//
// `--checkout` is a clean worktree, detached at 04102926, with node_modules, inside C:/atrium/.tmp/wt: the versions are swapped IN it
// (merge --ff-only, build, switch --detach, cp of the kept dist), as they will be in the real one. This file runs from its own.
//   1 the version before: build, tetherd and app; a room, a desk with a parked agent, an issue, a being; three speak; all is closed
//   2 what the way back needs is kept: app/dist without its .map files, and channels/index.json
//   3 the swap: merge, build, the new version over the same home; everything is there; more is said and made; all is closed
//   4 the way back: switch, the kept dist over what is there, the index of before put back
//   5 the version before again: what is there, what became of what the new one wrote, and speaking goes on
//   6 what became of the room made in the new version
// PASS and FAIL are what has to hold; NOTE is a loss already expected, or a fact to know. A failure in the new version does not stop the
// way back: that is when it is needed. A failed command of the swap or of the way back stops the flight.
// No model: the agent is a script that waits, and the being the client of the sould of today. The window is hidden.
// Photos, log and the kept files: C:/atrium/.tmp/swap-and-back/<time>. It ends only processes it started, by identity, and removes
// nothing. The checkout is left where the flight stopped; when it goes to the end, that is 04102926 again, and it can run once more.
// The machine may stop for a while: a clock of 250 ms adds up what it lost, the deadlines wait that much more, and at the third
// stop of more than 20 s the flight ends itself and says so.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, userInfo } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { slotIsLive } from '../../app/shared/agent-info.ts'
import { defaultTetherHome, samePath } from '../../src/core/paths.ts'
import { beingEndpointPath } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { killElectron } from '../e2e/electron.ts'
import { claim, findProcesses, killOwned, killTestPtyd, stillOurs, type Owned } from '../kill.ts'
import { sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'

type Json = Record<string, any>
type Hooks = {
  createDesk(side: 'before' | 'after'): string; renameDesk(id: string, name: string): void; switchDesk(id: string): void; activeDesk(): string
  desks(): { id: string; name: string }[]; openSlot(id: string): void
  ext: { channels: { open(id: string, name: string): unknown } }
}
declare const window: { __tether: Hooks; tether: { houseAct(act: 'quit-all', ask: { confirmed: true }): Promise<unknown> } }

const BEFORE = '04102926'
const { values: args } = parseArgs({ options: { checkout: { type: 'string' }, to: { type: 'string', default: 'c696e98c' } } })
function refuse(why: string): never { console.error(`refused: ${why}. Nothing was started.`); process.exit(2) }

// ---------- what has to be true before anything starts ----------

const TREES = 'C:/atrium/.tmp/wt'
const REAL = 'C:/atrium/workspace/tether'
const oldClientRoot = 'C:/atrium/.tmp/wt/sould-staffer-list'
const oldClientPath = 'src/tether-client.mjs'
const ownRoot = resolve(import.meta.dirname, '..', '..')

// Nothing of the pane this runs in reaches a child; nor does a variable that would point git at another repository.
const inherited = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_|GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

if (!args.checkout) refuse('--checkout <folder> is needed: a clean worktree detached at 04102926')
if (!existsSync(args.checkout)) refuse(`${args.checkout} does not exist`)
// The real path: a link into another folder is that folder.
const checkout = realpathSync.native(resolve(args.checkout))
const inside = (dir: string, base: string): boolean => dir.toLowerCase().startsWith(resolve(base).toLowerCase() + sep)
if (samePath(checkout, REAL) || inside(checkout, REAL)) refuse('that is the real tether')
if (!inside(checkout, TREES)) refuse(`${checkout} is not inside ${TREES}`)
if (samePath(checkout, ownRoot)) refuse('the checkout of the flight itself cannot be swapped')
// It goes in a command line of cmd.exe.
if (!/^[A-Za-z]:[\\\w.-]+$/.test(checkout)) refuse(`${checkout} has characters a command line would need to quote`)

/** A question to git, quick and with no lock taken. */
const asked = (dir: string, ...a: string[]) => spawnSync('git', ['--no-optional-locks', '-C', dir, ...a], { encoding: 'utf8', windowsHide: true })
const commitOf = (rev: string): string => {
  const r = asked(checkout, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`)
  return r.status === 0 ? r.stdout.trim() : ''
}
const top = asked(checkout, 'rev-parse', '--show-toplevel').stdout?.trim()
if (!top || !samePath(top, checkout)) refuse(`${checkout} is not the root of a worktree`)
const beforeCommit = commitOf(BEFORE)
const toCommit = commitOf(args.to)
if (!beforeCommit || !toCommit) refuse(`${beforeCommit ? args.to : BEFORE} is not a commit there`)
if (commitOf('HEAD') !== beforeCommit) refuse(`${checkout} is not at ${BEFORE}; if a flight stopped midway: git -C ${checkout} switch --detach ${BEFORE}`)
if (asked(checkout, 'symbolic-ref', '--quiet', 'HEAD').status === 0) refuse(`${checkout} is on a branch, and the merge would move it: it has to be detached`)
const dirt = asked(checkout, 'status', '--porcelain')
if (dirt.status !== 0 || dirt.stdout.trim() !== '') refuse(`${checkout} is not clean:\n${dirt.stdout || dirt.stderr}`)
if (toCommit === beforeCommit || asked(checkout, 'merge-base', '--is-ancestor', beforeCommit, toCommit).status !== 0) refuse(`${args.to} does not come after ${BEFORE}`)
if (!existsSync(join(checkout, 'node_modules'))) refuse(`${checkout} has no node_modules`)
if (asked(oldClientRoot, 'diff', '--quiet', '097835d', '--', oldClientPath).status !== 0) refuse(`the client of ${oldClientRoot} is not that of 097835d`)
if (spawnSync('cp', ['--version'], { windowsHide: true }).status !== 0) refuse('there is no cp in the PATH: run it from Git Bash')

const mainPath = join(checkout, 'app', 'dist', 'main.cjs')
const dist = join(checkout, 'app', 'dist')
const daemonMain = join(checkout, 'src', 'daemon', 'main.ts')
const distBefore = existsSync(dist)

const run = join('C:/atrium/.tmp/swap-and-back', new Date().toISOString().replace(/[:.]/g, '-'))
const asks = join(run, 'asks')
const kept = join(run, 'volta')
// The home is a test one (under the temp folder): the end of its hosts refuses any other.
const home = tempHome()
const user = join(home, 'user')
const pipe = uniquePipe(home)
const indexPath = join(home, 'channels', 'index.json')
for (const [what, mine, theirs] of [
  ['home', home, [defaultTetherHome(inherited), inherited.TETHER_HOME]],
  ['user', user, [join(homedir(), '.tether'), inherited.TETHER_USER_DIR]],
  ['pipe', pipe, [`\\\\.\\pipe\\tether-${userInfo().username}`, inherited.TETHER_PIPE]],
] as const) if (theirs.some(d => d !== undefined && samePath(d, mine))) refuse(`the ${what} of the flight is a default one (${mine})`)
for (const dir of [asks, user, kept]) mkdirSync(dir, { recursive: true })

// ---------- small things ----------

const BEING_NAME = 'Lia'
const AGENT_NAME = 'Parado'
const DESK_NAME = 'Mesa do ensaio'
const ROOM = 'ensaio-troca'
const NEW_ROOM = 'ensaio-so-da-nova'
const OLD = { person: 'Pessoa, antes da troca.', being: 'Lia, antes da troca.', agent: 'Agente, antes da troca.' }
const NEW = { person: 'Pessoa, na versao nova.', being: 'Lia, na versao nova.' }
const BACK = { person: 'Pessoa, depois da volta.', being: 'Lia, depois da volta.' }
const TITLES = { old: 'Issue de antes da troca', new: 'Issue feita na nova' }

function say(line: string): void {
  const clean = line.replace(/[^\s"'(]*[\\/]keys[\\/][^\s"')]*/gi, '<key file>').replace(/\b[0-9a-f]{64}\b/gi, '<digest>')
  console.log(clean)
  appendFileSync(join(run, 'flight.log'), `${new Date().toISOString()} ${clean}\n`)
}
const note = (line: string): void => say(`NOTE ${line}`)
function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what) }

/** What the machine lost while stopped, and how many of the stops were long. */
let lost = 0
let longStops = 0
let beat = performance.now()
const clock = setInterval(() => {
  const now = performance.now()
  const jump = now - beat - 250
  beat = now
  if (jump <= 2_000) return
  lost += jump
  if (jump > 20_000) longStops++
  say(`the machine stopped for ${(jump / 1000).toFixed(1)} s${jump > 20_000 ? ` (long stop ${longStops} of 3)` : ''}`)
}, 250)
const gaveUp = (): boolean => longStops >= 3
const GAVE_UP = 'the machine stopped for more than 20 s three times: the flight ends here'
/** A deadline of `ms` of a machine that runs. */
function deadline(ms: number): () => boolean {
  const from = performance.now(), lostBefore = lost
  // The stop itself may still be unseen by the clock.
  return () => performance.now() - from - (lost - lostBefore) - Math.max(0, performance.now() - beat - 250) > ms
}
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  const late = deadline(ms)
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setInterval(() => { if (gaveUp()) reject(new Error(GAVE_UP)); else if (late()) reject(new Error(`deadline of ${ms / 1000} s: ${what}`)) }, 250)
    })])
  } finally { clearInterval(timer) }
}
async function eventually<T>(f: () => T | undefined | false | Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  for (const late = deadline(ms); ; await sleep(150)) {
    const v = await f()
    if (v) return v
    need(!gaveUp(), GAVE_UP)
    need(!late(), `deadline of ${ms / 1000} s: ${what}`)
  }
}

let passed = 0
let failed = 0
let page: Page | undefined
/** One step, one line: whether it passed. What `body` throws is the FAIL, with a photo when there is a window. */
async function step(name: string, body: () => Promise<string>, ms = 120_000): Promise<boolean> {
  if (gaveUp()) return false
  try { say(`PASS ${name}: ${await within(ms, name, body())}`); passed++; return true } catch (e) {
    failed++
    say(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`)
    await page?.screenshot({ path: join(run, `${name.split(' ')[0]}-falhou.png`), timeout: 20_000 }).catch(() => {})
    return false
  }
}
class Stopped extends Error {}
/** A step nothing after it can do without. */
async function must(name: string, body: () => Promise<string>, ms?: number): Promise<void> {
  if (!await step(name, body, ms)) throw new Stopped(gaveUp() ? GAVE_UP : `the flight stops at "${name}"; the checkout stays at ${commitOf('HEAD').slice(0, 8)}`)
}

/** The commands under way, to be ended if the flight ends before them. */
const commands: Owned[] = []
/** Runs a command to its end without blocking the clock; its output goes to the folder of the flight. */
async function command(what: string, file: string, argv: string[]): Promise<string> {
  say(`$ ${file} ${argv.join(' ')}`)
  const child = spawn(file, argv, { cwd: run, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let out = ''
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d: string) => { out += d; appendFileSync(join(run, `${what}.out`), d) })
  const ended = new Promise<number | null>((done, fail) => { child.once('error', fail); child.once('close', done) })
  if (child.pid) void claim(child.pid, { what }).then(o => { if (child.exitCode === null) commands.push(o) }, () => { /* it ended already */ })
  const code = await ended
  need(code === 0, `${what} left with ${code}: ${out.trim().slice(-600)}`)
  return out
}
/** cp, with the paths as the plan writes them. */
const cp = (what: string, ...a: string[]): Promise<string> => command(what, 'cp', a.map(p => p.replaceAll('\\', '/')))
const git = (what: string, ...a: string[]): Promise<string> => command(what, 'git', ['-C', checkout, ...a])
async function build(what: string): Promise<string> {
  const from = Date.now()
  const out = await command(what, 'cmd.exe', ['/d', '/s', '/c', `npm --prefix ${checkout} run app:build`])
  need(out.includes('app build ok'), `no "app build ok" in the output of ${what}`)
  need(statSync(mainPath).mtimeMs >= from - 2_000, 'the build did not write main.cjs')
  return `app build ok in ${((Date.now() - from) / 1000).toFixed(0)} s, at ${commitOf('HEAD').slice(0, 8)}`
}
/** Every file under `dir`, by its path in it. */
const filesOf = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(dir.length + 1))

// ---------- the agent of the pane: a script that runs the CLI with the environment its pane got ----------

/** The value of TETHER_SOUL_CMD. */
function parkedAgent(): string {
  const script = join(run, 'parked.cjs')
  writeFileSync(script, `const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process')
const base = path.join(${JSON.stringify(asks)}, String(process.env.TETHER_SLOT_ID))
setInterval(() => {
  for (let n = 1; fs.existsSync(base + '-ask-' + n + '.json'); n++) {
    const answer = base + '-answer-' + n + '.json'
    if (fs.existsSync(answer)) continue
    const argv = JSON.parse(fs.readFileSync(base + '-ask-' + n + '.json', 'utf8'))
    const r = spawnSync(process.execPath, [${JSON.stringify(join(checkout, 'bin', 'tether.mjs'))}, ...argv], { encoding: 'utf8', timeout: 60000, windowsHide: true })
    fs.writeFileSync(answer + '.tmp', JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }))
    fs.renameSync(answer + '.tmp', answer)
  }
}, 200)
`)
  // It ends in `--`, so the flags tetherd adds are the script's.
  return `"${process.execPath}" "${script}" --`
}
let askCount = 0
/** Runs `tether <args>` from inside the pane, with its own identity. */
async function inPane(slotId: string, ...argv: string[]): Promise<void> {
  const n = ++askCount
  const base = join(asks, slotId)
  writeFileSync(`${base}-ask.tmp`, JSON.stringify(argv))
  renameSync(`${base}-ask.tmp`, `${base}-ask-${n}.json`)
  const answer = `${base}-answer-${n}.json`
  await eventually(() => existsSync(answer), 70_000, `the pane answers ${argv.slice(0, 2).join(' ')}`)
  const r = JSON.parse(readFileSync(answer, 'utf8')) as Json
  need(r.status === 0, `${argv.slice(0, 2).join(' ')} left with ${r.status}: ${r.stderr}`)
}

// ---------- the house: tetherd and the app, of whatever version the checkout has ----------

/** Handed to each child and never written to `process.env`: the guard of the app (../e2e/app-env.ts) refuses a value this process has too. */
const childEnv: Record<string, string> = {}
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) childEnv[k] = v
Object.assign(childEnv, {
  TETHER_HOME: home, TETHER_USER_DIR: user, TETHER_PIPE: pipe, TETHER_NODE: process.execPath, TETHER_NO_SHORTCUT_HEAL: '1', TETHER_SOUL_CMD: parkedAgent(),
})

let daemon: { child: ChildProcess; owned: Owned } | undefined
let client: DaemonClient | undefined
let app: ElectronApplication | undefined
const tetherds: Owned[] = []
let pageErrors: string[] = []

const gone = (c: ChildProcess): boolean => c.exitCode !== null || c.signalCode !== null
const request = (m: Json): Promise<Json> => { need(client, 'there is no tetherd'); return client.request(m as never) as unknown as Promise<Json> }
/** A request of the person to an extension. */
const ask = async (ext: string, name: string, a: Json): Promise<Json> => (await request({ t: 'ext-request', ext, name, args: a })).result as Json

async function startTetherd(what: string): Promise<string> {
  const file = join(run, `${what}.out`)
  const out = openSync(file, 'a')
  const child = spawn(process.execPath, [daemonMain], { cwd: run, env: childEnv, stdio: ['ignore', out, out], windowsHide: true })
  const owned = await claim(child.pid!, { cmdIncludes: daemonMain, what })
  daemon = { child, owned }
  tetherds.push(owned)
  client = await eventually(async () => {
    need(!gone(child), `the ${what} left (code ${child.exitCode}): see ${file}`)
    return DaemonClient.open(pipe, 'app', { home }).catch(() => undefined)
  }, 90_000, `the ${what} answers its pipe`)
  need(client.hello.pid === child.pid, `another tetherd (pid ${client.hello.pid}) answers the pipe of the flight`)
  return `pid ${child.pid}`
}

async function openApp(): Promise<string> {
  need(client, 'there is no tetherd to open the window on')
  pageErrors = []
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron') as string, args: [mainPath], cwd: run, env: { ...childEnv, TETHER_E2E_HIDDEN: '1' }, timeout: 120_000 })
  page = await app.firstWindow({ timeout: 120_000 })
  // Longer than a stop of the machine; the steps have their own deadlines.
  page.setDefaultTimeout(45_000)
  page.on('pageerror', e => { pageErrors.push(e.message); say(`renderer error: ${e.message}`) })
  await page.waitForSelector('#conn.on', { timeout: 120_000 })
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1600, 900) })
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
  return 'hidden window, connected'
}

/** "Sair e encerrar tudo", already confirmed; then the service is waited for, since the window may leave before it. Nothing is killed here. */
async function closeHouse(): Promise<string> {
  const said: string[] = []
  if (app && !gone(app.process())) {
    const proc = app.process()
    if (page) await page.evaluate(() => { void window.tether.houseAct('quit-all', { confirmed: true }) })
    // It never got to a page: only the app can be asked, and the service is asked below.
    else await app.evaluate(({ app: a }) => { setImmediate(() => a.quit()) })
    await eventually(() => gone(proc), 90_000, 'the app leaves')
    said.push('the app left')
  }
  app = undefined
  page = undefined
  if (daemon) {
    const { child } = daemon
    const late = deadline(60_000)
    while (!gone(child) && !late()) await sleep(150)
    if (!gone(child)) {
      note('the window left and the service stayed: it is asked to shut down again')
      void client?.request({ t: 'shutdown' }).catch(() => {})
      await eventually(() => gone(child), 60_000, 'the service leaves')
    }
    said.push(`the service left (code ${child.exitCode})`)
  }
  client?.close()
  client = undefined
  daemon = undefined
  // The helpers of the window hold its single-instance lock for some seconds.
  await eventually(async () => (await findProcesses({ name: 'electron.exe', cmdIncludes: home })).length === 0 && (await findProcesses({ name: 'electron.exe', cmdIncludes: checkout })).length === 0, 60_000, 'the helpers of the window leave')
  return said.join('; ') || 'nothing was open'
}
/** The check that comes before the way back. In the real house the service is `tetherd.exe`; here it is started by a plain node. */
async function serviceOut(): Promise<string> {
  for (const name of ['tetherd.exe', 'node.exe', 'tether.exe']) {
    const on = await findProcesses({ name, cmdIncludes: daemonMain })
    need(on.length === 0, `the service is still there: ${on.map(p => `${p.name} ${p.pid}`).join(', ')}`)
  }
  return 'no service runs from the checkout'
}

// ---------- the being, on the client of the sould of today ----------

let lia: { start(): unknown; stop(): unknown; call(name: string, a: Json): Promise<Json> } | undefined
const heard: Json[] = []
const states: string[] = []
/** A function of the tether, run by her: its data. */
async function byLia(id: string, input: Json): Promise<void> {
  need(lia, 'Lia has no client')
  const r = await lia.call('run', { id, input })
  need(r.isError !== true && r.structuredContent?.ok !== false, `${id} by Lia: ${JSON.stringify(r.content)}`)
}
/** The registry has the digest of her key: it is compared, and never printed. */
const registered = (): Json[] => (JSON.parse(readFileSync(join(home, 'beings', 'beings.json'), 'utf8')) as Json).beings as Json[]
let firstRegistration: Json | undefined
/** She came back by herself (`from`: how many states she had before the house closed), and is who she was. */
async function sameBeing(from: number): Promise<string> {
  need(firstRegistration, 'Lia was never registered')
  await eventually(() => states.slice(from).includes('online') && states.at(-1) === 'online', 90_000, 'Lia is online again')
  const now = registered()
  const same = now.find(b => b.id === being)
  need(now.length === 1 && same, `the registry has ${now.length} beings, with Lia: ${!!same}`)
  need(same.createdAt === firstRegistration.createdAt && same.sha256 === firstRegistration.sha256, 'Lia was registered again, or her key changed')
  return `the same registration and key; states: ${states.slice(from).join(' > ')}`
}

// ---------- the room, as the service tells it and as it is on disk ----------

let being = '', agent = '', channel = '', newChannel = '', desk = ''
const issues = { old: '', new: '' }

const linesOf = async (): Promise<Json[]> => (await ask('channels', 'history', { channel })).lines as Json[]
const lineOf = async (text: string): Promise<Json> => eventually(async () => (await linesOf()).find(l => l.body === text), 20_000, `"${text}" in the room`)
/** The address of who spoke: the version before has it in `id`, the new one in `seat`. */
const seatOf = (l: Json): string => (l.from.seat ?? l.from.id) as string

interface Record_ { raw: string; lines: Json[] }
/** The whole record of a room on disk. Every line has to be readable, and the numbers have to be 1, 2, 3… */
function recordOf(id: string): Record_ {
  const dir = join(home, 'channels', id)
  const raw = readdirSync(dir).filter(n => /^\d{6}\.jsonl$/.test(n)).sort().map(n => readFileSync(join(dir, n), 'utf8')).join('')
  const lines = raw.split('\n').filter(Boolean).map((text, i): Json => { try { return JSON.parse(text) as Json } catch { throw new Error(`line ${i + 1} of the record of ${id} cannot be read`) } })
  lines.forEach((l, i) => need(l.seq === i + 1, `line ${i + 1} of the record of ${id} has the number ${l.seq}`))
  return { raw, lines }
}
const indexOf = (path: string): Json => JSON.parse(readFileSync(path, 'utf8')) as Json
/** What the index says of the room: who is in it, and up to where each one read. */
function indexSays(path: string): string {
  const index = indexOf(path)
  const ch = index.channels[channel] as Json | undefined
  if (!ch) return `${Object.keys(index.channels).length} rooms, without #${ROOM}`
  const who = Object.entries(ch.members as Json).map(([id, m]) => `${id === 'user' ? 'the person' : m.name} read to ${m.readUpTo ?? '-'}`)
  return `${Object.keys(index.channels).length} rooms; #${ROOM}: ${who.join(', ')}; seen by the person to ${ch.seenByUser}`
}

async function speak(texts: { person: string; being: string }): Promise<void> {
  await ask('channels', 'say', { channel, text: texts.person })
  await eventually(() => heard.some(e => e.body === texts.person), 30_000, `Lia hears "${texts.person}"`)
  await byLia('channels.say', { canal: ROOM, text: texts.being })
  await lineOf(texts.being)
}
const issueIs = async (id: string, title: string): Promise<void> => {
  need(id, `"${title}" was never made`)
  need(JSON.stringify(await ask('issues', 'read', { issue: id })).includes(title), `the issue ${id} does not say "${title}"`)
}

// ---------- the window ----------

const toDesk = async (): Promise<void> => {
  await page!.evaluate(d => { window.__tether.switchDesk(d) }, desk)
  await page!.waitForFunction(d => window.__tether.activeDesk() === d, desk)
}
async function deskIs(): Promise<string> {
  need(page && desk, 'there is no window, or no desk')
  await page.waitForFunction(([id, name]) => window.__tether.desks().some(d => d.id === id && d.name === name), [desk, DESK_NAME])
  await toDesk()
  await page.locator(`.tether-tab[data-slot="${agent}"]`).first().waitFor({ state: 'attached' })
  const live = async (): Promise<boolean> => ((await request({ t: 'list' })).slots as Json[]).some(s => s.slotId === agent && slotIsLive(s as never))
  const late = deadline(15_000)
  while (!await live() && !late()) await sleep(300)
  if (await live()) return `"${DESK_NAME}" with the pane of ${AGENT_NAME}, live`
  // The script keeps no conversation, and tetherd only brings back at boot what has one: this says nothing of a real agent.
  note(`the pane of ${AGENT_NAME} did not start by itself (the script has no conversation to resume): started by the flight`)
  await request({ t: 'start', slotId: agent, choice: 'new' }).catch(async (e: unknown) => { if (!await live()) throw e })
  await eventually(live, 40_000, 'the agent is live')
  return `"${DESK_NAME}" with the pane of ${AGENT_NAME}, started again`
}
async function openRoom(): Promise<Locator> {
  need(page, 'there is no window')
  await toDesk()
  await page.evaluate(([id, name]) => { void window.__tether.ext.channels.open(id!, name!) }, [channel, ROOM])
  const pane = page.locator(`.ch-pane[data-channel="${channel}"]:visible`)
  await pane.waitFor()
  return pane
}
async function roomShows(photo: string, texts: string[]): Promise<Locator> {
  const pane = await openRoom()
  for (const text of texts) await pane.locator('.ch-msg', { hasText: text }).waitFor()
  await page!.screenshot({ path: join(run, `${photo}.png`) })
  return pane
}
const noPageErrors = (): void => need(pageErrors.length === 0, `the page had errors: ${pageErrors.join(' | ')}`)

// ---------- 1. the version before ----------

async function versionBefore(): Promise<void> {
  if (distBefore) note('the checkout already had an app/dist: files of an earlier build may be among those kept')
  await must('1.1 build of the version before', () => build('build-antes'), 900_000)
  await must('1.2 its service, a being that connects and an agent', async () => {
    const pid = await startTetherd('tetherd-antes')
    being = (await request({ t: 'being-add', name: BEING_NAME, desks: 'all', house: 'yes' })).being.id as string
    await eventually(() => existsSync(beingEndpointPath(home)), 30_000, 'the beings are served')
    const { BeingClient, fileCursorStore } = await import(pathToFileURL(join(oldClientRoot, oldClientPath)).href)
    lia = new BeingClient({
      endpointFile: beingEndpointPath(home), keyFile: join(home, 'beings', 'keys', `${being}.key`), cursorStore: fileCursorStore(join(run, 'lia-cursor.json')),
      onEvent: (e: Json) => { heard.push(e) }, onState: (s: string) => { states.push(s) },
    })
    void lia!.start()
    await eventually(() => states.at(-1) === 'online', 40_000, 'Lia is online')
    firstRegistration = registered().find(b => b.id === being)
    need(firstRegistration, 'Lia is not in the registry')
    agent = (await request({ t: 'create', kind: 'soul', cwd: run, name: AGENT_NAME, start: true })).slot.slotId as string
    return `${pid}; ${being} online; the pane ${agent}`
  }, 240_000)
  await must('1.3 its window, and a desk with the pane', async () => {
    const opened = await openApp()
    desk = await page!.evaluate(n => { const d = window.__tether.createDesk('after'); window.__tether.renameDesk(d, n); return d }, DESK_NAME)
    await toDesk()
    await page!.evaluate(s => { window.__tether.openSlot(s) }, agent)
    await page!.locator(`.tether-tab[data-slot="${agent}"]:visible`).waitFor()
    return `${opened}; desk ${desk}`
  }, 300_000)
  await must('1.4 a room where three speak, and an issue', async () => {
    channel = (await ask('channels', 'create', { name: ROOM })).channel.id as string
    for (const who of [being, agent]) await ask('channels', 'join', { channel, agent: who })
    await speak(OLD)
    await inPane(agent, 'channels', 'say', ROOM, OLD.agent)
    for (const text of Object.values(OLD)) await lineOf(text)
    issues.old = (await ask('issues', 'create', { title: TITLES.old, owner: agent })).summary.id as string
    await roomShows('1-antes', Object.values(OLD))
    // "Sair e encerrar tudo" does not write the layout: the desk has to be on disk before it.
    await eventually(() => existsSync(join(home, 'layout.json')) && readFileSync(join(home, 'layout.json'), 'utf8').includes(DESK_NAME), 30_000, 'the desk is in layout.json')
    noPageErrors()
    return `${recordOf(channel).lines.length} lines on disk; the issue ${issues.old}`
  }, 240_000)
  await must('1.5 everything is closed as the person closes it', closeHouse, 300_000)
}

// ---------- 2. what the way back needs ----------

async function keep(): Promise<void> {
  await must('2.1 app/dist without its .map files, and the index, are kept', async () => {
    let bytes = 0
    const files = filesOf(dist).filter(f => !f.endsWith('.map'))
    for (const f of files) {
      const to = join(kept, 'dist', f)
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(join(dist, f), to)
      need(statSync(to).size === statSync(join(dist, f)).size, `${f} was not copied whole`)
      bytes += statSync(to).size
    }
    need(files.includes('main.cjs') && files.includes('renderer.js'), 'the kept dist has no main.cjs or renderer.js')
    await cp('cp-indice', indexPath, join(kept, 'index.json'))
    need(statSync(join(kept, 'index.json')).size === statSync(indexPath).size, 'the index was not copied whole')
    return `${files.length} files, ${(bytes / 1e6).toFixed(1)} MB; the index: ${indexSays(join(kept, 'index.json'))}`
  }, 300_000)
}

// ---------- 3. the swap ----------

async function swap(): Promise<void> {
  await must('3.1 merge --ff-only', async () => {
    await git('merge', 'merge', '--ff-only', args.to)
    need(commitOf('HEAD') === toCommit, 'the checkout is not at the new version')
    return `at ${toCommit.slice(0, 8)}`
  })
  await must('3.2 build of the new version', () => build('build-nova'), 900_000)
  const from = states.length
  if (!await step('3.3 its service over the same home', () => startTetherd('tetherd-nova'), 180_000)) return
  await step('3.4 the being is back', () => sameBeing(from))
  await step('3.5 the room and its three speeches, each with its owner', async () => {
    const said: string[] = []
    for (const [text, type, seat] of [[OLD.person, 'human', 'user'], [OLD.being, 'soul', being], [OLD.agent, 'agent', agent]] as const) {
      const l = await lineOf(text)
      need(l.from.type === type && seatOf(l) === seat, `"${text}" is of ${JSON.stringify(l.from)}`)
      said.push(`#${l.seq} ${type}`)
    }
    return `${said.join(', ')}; the index now: ${indexSays(indexPath)}`
  })
  await step('3.6 the issue', async () => { await issueIs(issues.old, TITLES.old); return issues.old })
  await step('3.7 the window, and the desk', async () => { await openApp(); return deskIs() }, 300_000)
  await step('3.8 the person and the being speak', async () => {
    await speak(NEW)
    need(seatOf(await lineOf(NEW.person)) === 'user' && seatOf(await lineOf(NEW.being)) === being, 'a new speech has another owner')
    return 'both are in the room'
  })
  await step('3.9 a room and an issue made in the new version', async () => {
    newChannel = (await ask('channels', 'create', { name: NEW_ROOM })).channel.id as string
    await ask('channels', 'say', { channel: newChannel, text: 'So existe na nova.' })
    issues.new = (await ask('issues', 'create', { title: TITLES.new, owner: agent })).summary.id as string
    return `#${NEW_ROOM} ${newChannel}, the issue ${issues.new}`
  })
  await step('3.10 the window shows the room', async () => {
    await roomShows('3-nova', [...Object.values(OLD), ...Object.values(NEW)])
    noPageErrors()
    return 'photo 3-nova.png; no error in the page'
  })
}

// ---------- 4. the way back, in the order of the plan ----------

async function wayBack(): Promise<void> {
  await must('4.1 the service is out', async () => `${await closeHouse()}; ${await serviceOut()}`, 300_000)
  await must('4.2 switch --detach', async () => {
    await git('switch', 'switch', '--detach', BEFORE)
    need(commitOf('HEAD') === beforeCommit, `the checkout is not at ${BEFORE}`)
    return `at ${BEFORE}`
  })
  await must('4.3 the kept dist over what is there', async () => {
    await cp('cp-dist', '-r', `${join(kept, 'dist')}/.`, `${dist}/`)
    const files = filesOf(join(kept, 'dist'))
    for (const f of files) need(readFileSync(join(kept, 'dist', f)).equals(readFileSync(join(dist, f))), `${f} is not the kept one`)
    const left = filesOf(dist).filter(f => !files.includes(f))
    const maps = left.filter(f => f.endsWith('.map'))
    const others = left.filter(f => !f.endsWith('.map'))
    note(`left in app/dist from the new version: ${maps.length} .map files (they do not match the code beside them, and only a debugger reads them)${others.length ? `, and ${others.join(', ')}` : ', and nothing else'}`)
    return `${files.length} files, each equal to the kept one`
  }, 300_000)
  await must('4.4 the index of the new version is kept', async () => {
    const to = join(kept, 'index-da-versao-nova.json')
    await cp('cp-indice-nova', indexPath, to)
    return indexSays(to)
  })
  await must('4.5 the index of before is put back', async () => {
    await cp('cp-indice-volta', join(kept, 'index.json'), indexPath)
    need(readFileSync(indexPath).equals(readFileSync(join(kept, 'index.json'))), 'the index is not the kept one')
    return indexSays(indexPath)
  })
}

// ---------- 5. the version before, again ----------

async function versionBeforeAgain(): Promise<void> {
  let atClose: Record_ | undefined
  await step('5.1 the record on disk, before the version before reads it', async () => {
    atClose = recordOf(channel)
    return `${atClose.lines.length} lines, all readable, numbered with no gap`
  })
  const from = states.length
  await must('5.2 its service over the home the new one used', () => startTetherd('tetherd-volta'), 180_000)
  await step('5.3 its window opens on the kept dist, with no error in the page', async () => {
    const opened = await openApp()
    await sleep(3_000)
    noPageErrors()
    return opened
  }, 300_000)
  await step('5.4 the desk', deskIs)
  await step('5.5 the being is back', () => sameBeing(from))
  await step('5.6 the three old speeches, each with its owner', async () => {
    for (const [text, seat] of [[OLD.person, 'user'], [OLD.being, being], [OLD.agent, agent]] as const) {
      const l = await lineOf(text)
      need(seatOf(l) === seat, `"${text}" is of ${JSON.stringify(l.from)}`)
    }
    return 'the person, Lia and the agent'
  })
  await step('5.7 what was said in the new version', async () => {
    const pane = await openRoom()
    const hers = await lineOf(NEW.person), lias = await lineOf(NEW.being)
    const row = pane.locator('.ch-msg', { hasText: NEW.person })
    await row.waitFor()
    const drawnAsHers = await row.evaluate(e => e.classList.contains('mod'))
    // The version before compares `from.id`, where the new one writes the account of the person.
    note(`the person's speech of the new version is there (#${hers.seq}, role ${hers.from.role}); ${hers.from.id === 'user' ? 'the version before still takes it for hers' : 'its id is her account and no longer "user", so the version before does not let her edit or delete it'}; on the screen it is drawn as ${drawnAsHers ? 'hers' : "someone else's"}`)
    need(lias.from.id === being, `Lia's speech of the new version is of ${JSON.stringify(lias.from)}`)
    return `both are there; Lia's is still hers (#${lias.seq})`
  })
  await step('5.8 the issue of before', async () => { await issueIs(issues.old, TITLES.old); return issues.old })
  await step('5.9 the issue made in the new version', async () => { await issueIs(issues.new, TITLES.new); return issues.new })
  await step('5.10 the person and the being speak again: no number repeats, nothing is erased', async () => {
    need(atClose, 'the record was not read before')
    await speak(BACK)
    const now = recordOf(channel)
    need(now.raw.startsWith(atClose.raw), 'what was on disk before the way back changed')
    const seqs = [BACK.person, BACK.being].map(text => {
      const found = now.lines.filter(l => l.body === text)
      need(found.length === 1, `"${text}" is ${found.length} times on disk`)
      return found[0]!.seq as number
    })
    need(seqs.every(s => s > atClose!.lines.length), `the new numbers (${seqs.join(', ')}) are not after ${atClose.lines.length}`)
    for (const text of [...Object.values(OLD), ...Object.values(NEW)]) need(now.lines.filter(l => l.body === text).length === 1, `"${text}" is not once on disk`)
    return `#${seqs.join(' and #')} after #${atClose.lines.length}; ${now.lines.length} lines, all readable; Lia heard the person`
  })
  await step('5.11 the being got each speech of the person once', async () => {
    for (const text of [OLD.person, NEW.person, BACK.person]) {
      const n = heard.filter(e => e.body === text).length
      need(n === 1, `"${text}" reached her ${n} times`)
    }
    return 'her cursor went through the swap and the way back'
  })
  await step('5.12 the window shows the room', async () => {
    await roomShows('5-volta', [...Object.values(OLD), ...Object.values(NEW), ...Object.values(BACK)])
    noPageErrors()
    note(`the index after the way back: ${indexSays(indexPath)}`)
    return 'photo 5-volta.png; no error in the page'
  })
}

// ---------- 6. the room made in the new version ----------

async function newRoom(): Promise<void> {
  await step('6 what became of the room made in the new version', async () => {
    need(newChannel, 'it was never made')
    const listed = ((await ask('channels', 'list', { closed: true })).channels as Json[]).some(c => c.id === newChannel)
    const onDisk = existsSync(join(home, 'channels', newChannel)) ? `its ${recordOf(newChannel).lines.length} lines are still on disk` : 'its folder is not on disk'
    const inKept = indexOf(join(kept, 'index-da-versao-nova.json')).channels[newChannel] !== undefined
    note(`#${NEW_ROOM} is ${listed ? 'in the list' : 'out of the list: no window and no agent reaches it'}; ${onDisk}; the kept index of the new version ${inKept ? 'has' : 'does not have'} its entry`)
    return 'said above'
  })
}

// ---------- the end ----------

async function land(): Promise<void> {
  const sayWhy = (what: string) => (e: unknown): void => say(`cleanup: ${what}: ${(e as Error).message}`)
  if (app && !gone(app.process())) await killElectron(app, checkout).catch(sayWhy('app'))
  try { await lia?.stop() } catch (e) { sayWhy('the client of Lia')(e) }
  if (daemon && !gone(daemon.child)) {
    const { child, owned } = daemon
    void client?.request({ t: 'shutdown' }).catch(() => {})
    const late = deadline(30_000)
    while (!gone(child) && !late()) await sleep(150)
    if (!gone(child)) { say('the tetherd did not leave when asked: ended by identity'); await killOwned(owned, { tree: true }).catch(sayWhy('tetherd')) }
  }
  client?.close()
  for (const c of commands) if (await stillOurs(c)) { say(`a command was still running: ended by identity (${c.pid})`); await killOwned(c, { tree: true }).catch(sayWhy('command')) }
  await killTestPtyd(home).catch(sayWhy('tether-ptyd'))
  // The hosts of terminals and of processes outlive their tetherd by design.
  for (const name of ['tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe']) {
    for (const p of await findProcesses({ name, cmdIncludes: home })) await killOwned(p, { tree: true }).catch(sayWhy(name))
  }
  await sleep(1_000)
  const left = new Set<string>()
  for (const t of [...tetherds, ...commands]) if (await stillOurs(t)) left.add(`${t.name} ${t.pid}`)
  for (const name of ['node.exe', 'electron.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe', 'tether-soul.exe']) {
    for (const cmdIncludes of [home, run]) for (const p of await findProcesses({ name, cmdIncludes })) left.add(`${p.name} ${p.pid}`)
  }
  say(`processes left of this run: ${left.size ? [...left].join(', ') : 'none'}; photos, log and kept files: ${run}; home kept: ${home}; the checkout is at ${commitOf('HEAD').slice(0, 8)}`)
}

try {
  // `computer` registers a real shortcut of Windows while it is on.
  writeFileSync(join(user, 'settings.json'), `${JSON.stringify({
    trayNoticeShown: true,
    extensions: {
      enabled: ['soul', 'channels', 'for-agents', 'issues', 'boards', 'regency'], disabled: ['web-bridge', 'browser', 'computer', 'remote', 'sync'],
      channels: { moderatorName: 'Pessoa do Voo', sendDelay: '0' },
    },
  }, null, 2)}\n`)
  say(`flight: ${run}; ${checkout}: ${BEFORE} > ${toCommit.slice(0, 8)} > ${BEFORE}`)
  await versionBefore()
  await keep()
  await swap()
  await wayBack()
  await versionBeforeAgain()
  await newRoom()
  await step('7 everything is closed', closeHouse, 300_000)
} catch (e) {
  if (e instanceof Stopped) say(`STOPPED: ${e.message}`)
  else { failed++; say(`FAIL the flight: ${e instanceof Error ? e.stack : String(e)}`) }
} finally {
  await land().catch((e: unknown) => { failed++; say(`FAIL the end: ${(e as Error).message}`) })
  clearInterval(clock)
}
if (gaveUp()) say(GAVE_UP)
say(`${passed} passed, ${failed} failed${gaveUp() ? ', and the rest did not run' : ''}; the machine was stopped for ${(lost / 1000).toFixed(1)} s in all`)
process.exit(failed || gaveUp() ? 1 : 0)
