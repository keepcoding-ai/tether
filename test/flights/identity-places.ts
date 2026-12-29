// The flight of who is who outside the rooms, and of a being of the version before: `node test/flights/identity-places.ts`, after
// `npm run app:build` (it builds nothing, and refuses an app/dist older than the last commit of its sources).
// Part A: a tetherd of the version before (c18145b4) on a home of its own takes a being, "Lia", who connects with the client of that
// time and says nothing of what she is. Then the tetherd of this worktree serves the same home: the same client, still running, comes
// back by itself with the same key and cursor, hears the person, answers, and is a soul everywhere, with no new registration.
// Part B: the app of this worktree, the window HIDDEN, over the same home. Where the app says who someone is, a soul is a circle and
// its name, an agent is a square and its name with the icon of its CLI (where the place has one), and the person a circle with a
// person in it. What is checked is the computed form, not the class.
//
//   node test/flights/identity-places.ts [--only <a,b,c,d,e,f>] [--old <checkout of c18145b4>]
//     a the desks' pills and their owners' cards   b the board          c the head of an issue
//     d the Regency                                e the pickers        f the room, to compare
// `--only` repeats places; part A always runs, since it makes the home. `--old` is only read: with a change in its daemon side the
// flight refuses to start. No model: the agents of the panes are a script that waits.
// Photos and log: C:/atrium/.tmp/identity-places/<time>. It ends only the processes it started, by identity, says whether one is
// left, and removes nothing. No key, digest or key path is printed.
// The machine may stop for a while: a clock of 250 ms adds up what it lost, the deadlines wait that much more, and at the third
// stop of more than 20 s the flight ends itself and says so.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { slotIsLive } from '../../app/shared/agent-info.ts'
import { defaultTetherHome, samePath } from '../../src/core/paths.ts'
import { beingEndpointPath } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { revealCtxItem } from '../e2e/ctx-menu-helpers.ts'
import { killElectron } from '../e2e/electron.ts'
import { claim, findProcesses, killOwned, killTestPtyd, stillOurs, type Owned } from '../kill.ts'
import { sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'

type Json = Record<string, any>
type Hooks = {
  createDesk(side: 'before' | 'after'): string; renameDesk(id: string, name: string): void; switchDesk(id: string): void; activeDesk(): string
  openSlot(id: string): void; panelIds(): string[]; runCommand(id: string): Promise<string>
  ext: { channels: { open(id: string, name: string): unknown }; regency: { view(v: 'desk' | 'agent'): void } }
}
declare const window: { __tether: Hooks; tether: { setTheme(setting: string): void } }

const PLACES = ['a', 'b', 'c', 'd', 'e', 'f'] as const
const { values: args } = parseArgs({ options: { only: { type: 'string' }, old: { type: 'string', default: 'C:/atrium/.tmp/wt/window-freeze' } } })
const only = args.only?.split(',').map(p => p.trim()).filter(Boolean)
function refuse(why: string): never { console.error(`refused: ${why}. Nothing was started.`); process.exit(2) }
if (only && (only.length === 0 || only.some(p => !(PLACES as readonly string[]).includes(p)))) refuse(`--only takes places of ${PLACES.join(',')}`)

const root = resolve(import.meta.dirname, '..', '..')
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const oldRoot = resolve(args.old)
const oldDaemonMain = join(oldRoot, 'src', 'daemon', 'main.ts')
const oldClientRoot = 'C:/atrium/.tmp/wt/sould-staffer-list'
const oldClientPath = 'src/tether-client.mjs'

// ---------- what has to be true before anything starts ----------

/** Others work in those checkouts: git takes no lock there. */
const git = (dir: string, ...a: string[]) => spawnSync('git', ['--no-optional-locks', '-C', dir, ...a], { encoding: 'utf8', windowsHide: true })
if (git(oldRoot, 'diff', '--quiet', 'c18145b4', '--', 'src', 'extensions', 'bin', 'package.json').status !== 0) {
  const names = git(oldRoot, 'diff', '--name-only', 'c18145b4', '--', 'src', 'extensions', 'bin', 'package.json')
  refuse(`the daemon side of ${oldRoot} is not that of c18145b4 (${(names.stdout || names.stderr || '').trim().split('\n').join(', ')}); point --old at a clean checkout of it`)
}
if (git(oldClientRoot, 'diff', '--quiet', '097835d', '--', oldClientPath).status !== 0) refuse(`the client of ${oldClientRoot} is not that of 097835d`)
if (!existsSync(mainPath)) refuse(`the app is not built: run "npm run app:build" in ${root} first`)
const committedAt = Number(git(root, 'log', '-1', '--format=%ct', '--', 'app', 'extensions', 'src').stdout?.trim()) * 1000
if (!committedAt || statSync(mainPath).mtimeMs < committedAt) refuse(`app/dist is older than the last commit of its sources: run "npm run app:build" in ${root}`)

// Nothing of the pane this runs in reaches a child.
const inherited = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

const run = join('C:/atrium/.tmp/identity-places', new Date().toISOString().replace(/[:.]/g, '-'))
const asks = join(run, 'asks')
// The home is a test one (under the temp folder): the end of its hosts refuses any other.
const home = tempHome()
const user = join(home, 'user')
const pipe = uniquePipe(home)
for (const [what, mine, theirs] of [
  ['home', home, [defaultTetherHome(inherited), inherited.TETHER_HOME]],
  ['user', user, [join(homedir(), '.tether'), inherited.TETHER_USER_DIR]],
  ['pipe', pipe, [`\\\\.\\pipe\\tether-${userInfo().username}`, inherited.TETHER_PIPE]],
] as const) if (theirs.some(d => d !== undefined && samePath(d, mine))) refuse(`the ${what} of the flight is a default one (${mine})`)
for (const dir of [asks, user]) mkdirSync(dir, { recursive: true })

// ---------- small things ----------

const PERSON_NAME = 'Pessoa do Voo'
const BEING_NAME = 'Lia'
const AGENT_NAME = 'Parado'
const HELPER_NAME = 'Ajudante'
const ROOM = 'voo-lugares'
const HER_ROOM = 'voo-da-lia'
const OLD = { person: 'Bom dia da pessoa, na antiga.', being: 'Bom dia da Lia, na antiga.', agent: 'Bom dia do agente, na antiga.' }
const NEW = { person: 'A pessoa fala na nova.', being: 'A Lia responde na nova.' }
const TITLES = { being: 'Issue que a Lia dirige', agent: 'Issue que o agente dirige', forBeing: 'Issue para a Lia receber' }

function say(line: string): void {
  const clean = line.replace(/[^\s"'(]*[\\/]keys[\\/][^\s"')]*/gi, '<key file>').replace(/\b[0-9a-f]{64}\b/gi, '<digest>')
  console.log(clean)
  appendFileSync(join(run, 'flight.log'), `${new Date().toISOString()} ${clean}\n`)
}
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
    await page?.screenshot({ path: join(run, `${name.split('.')[0]}-falhou.png`), timeout: 20_000 }).catch(() => {})
    // The next step starts with no box and no menu open.
    await page?.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) (d as HTMLDialogElement).close() }).catch(() => {})
    await page?.keyboard.press('Escape').catch(() => {})
    return false
  }
}

// ---------- the agents of the panes: a script that runs the CLI with the environment its pane got ----------

/** The value of TETHER_SOUL_CMD. The panes only speak in part A, so the CLI is that of the version before. */
function parkedAgent(): string {
  const script = join(run, 'parked.cjs')
  writeFileSync(script, `const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process')
const base = path.join(${JSON.stringify(asks)}, String(process.env.TETHER_SLOT_ID))
setInterval(() => {
  for (let n = 1; fs.existsSync(base + '-ask-' + n + '.json'); n++) {
    const answer = base + '-answer-' + n + '.json'
    if (fs.existsSync(answer)) continue
    const argv = JSON.parse(fs.readFileSync(base + '-ask-' + n + '.json', 'utf8'))
    const r = spawnSync(process.execPath, [${JSON.stringify(join(oldRoot, 'bin', 'tether.mjs'))}, ...argv], { encoding: 'utf8', timeout: 60000, windowsHide: true })
    fs.writeFileSync(answer + '.tmp', JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }))
    fs.renameSync(answer + '.tmp', answer)
  }
}, 200)
`)
  // It ends in `--`, so the flags tetherd adds are the script's.
  return `"${process.execPath}" "${script}" --`
}
let asked = 0
/** Runs `tether <args>` from inside the pane, with its own identity. */
async function inPane(slotId: string, ...argv: string[]): Promise<void> {
  const n = ++asked
  const base = join(asks, slotId)
  writeFileSync(`${base}-ask.tmp`, JSON.stringify(argv))
  renameSync(`${base}-ask.tmp`, `${base}-ask-${n}.json`)
  const answer = `${base}-answer-${n}.json`
  await eventually(() => existsSync(answer), 70_000, `the pane answers ${argv.slice(0, 2).join(' ')}`)
  const r = JSON.parse(readFileSync(answer, 'utf8')) as Json
  need(r.status === 0, `${argv.slice(0, 2).join(' ')} left with ${r.status}: ${r.stderr}`)
}

// ---------- the tetherd: the version before, then this one, on the same home ----------

/**
 * The environment of the two tetherds and of the app. It is handed to each one and never written to `process.env`: the guard of the
 * app (../e2e/app-env.ts) takes a value this process has too for one of the pane it runs in, and refuses or drops it.
 */
const childEnv: Record<string, string> = {}
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) childEnv[k] = v
Object.assign(childEnv, {
  TETHER_HOME: home, TETHER_USER_DIR: user, TETHER_PIPE: pipe, TETHER_NODE: process.execPath, TETHER_NO_SHORTCUT_HEAL: '1', TETHER_SOUL_CMD: parkedAgent(),
})

let daemon: { child: ChildProcess; owned: Owned } | undefined
let client: DaemonClient | undefined
const tetherds: Owned[] = []

async function startTetherd(entry: string, what: string): Promise<void> {
  const file = join(run, `${what}.out`)
  const out = openSync(file, 'a')
  const child = spawn(process.execPath, [entry], { cwd: run, env: childEnv, stdio: ['ignore', out, out], windowsHide: true })
  const owned = await claim(child.pid!, { cmdIncludes: entry, what })
  daemon = { child, owned }
  tetherds.push(owned)
  client = await eventually(async () => {
    need(child.exitCode === null, `the ${what} left (code ${child.exitCode}): see ${file}`)
    return DaemonClient.open(pipe, 'app', { home }).catch(() => undefined)
  }, 60_000, `the ${what} answers its pipe`)
  need(client.hello.pid === child.pid, `another tetherd (pid ${client.hello.pid}) answers the pipe of the flight`)
}
/** Ends the tetherd as the person would; by force, and by identity, only when it does not leave. */
async function endTetherd(): Promise<void> {
  if (!daemon) return
  const { child, owned } = daemon
  daemon = undefined
  if (child.exitCode === null) {
    void client?.request({ t: 'shutdown' }).catch(() => {})
    const late = deadline(30_000)
    while (child.exitCode === null && child.signalCode === null && !late()) await sleep(150)
    if (child.exitCode === null && child.signalCode === null) { say('the tetherd did not leave when asked: ended by identity'); await killOwned(owned, { tree: true }) }
  }
  client?.close()
  client = undefined
}

const request = (m: Json): Promise<Json> => { need(client, 'there is no tetherd'); return client.request(m as never) as unknown as Promise<Json> }
/** A request of the person to an extension. */
const ask = async (ext: string, name: string, a: Json): Promise<Json> => (await request({ t: 'ext-request', ext, name, args: a })).result as Json
const give = (kind: 'pane' | 'desk', objectId: string, owner: string): Promise<Json> =>
  request({ t: 'object-set', ext: 'for-agents', kind, objectId, key: 'owner', value: { owner, since: new Date().toISOString(), givenBy: 'user' } })

// ---------- the being, on the client of the version before ----------

let lia: { start(): unknown; stop(): unknown; call(name: string, a: Json): Promise<Json> } | undefined
const heard: Json[] = []
const states: string[] = []
/** A function of the tether, run by her with the tool she already used: its data. */
async function byLia(id: string, input: Json): Promise<Json> {
  need(lia, 'Lia has no client')
  const r = await lia.call('run', { id, input })
  need(r.isError !== true && r.structuredContent?.ok !== false, `${id} by Lia: ${JSON.stringify(r.content)}`)
  return (r.structuredContent?.output?.data ?? {}) as Json
}
/** Her line in the registry. It has the digest of the key: it is compared, and never printed. */
const registered = (): Json[] => (JSON.parse(readFileSync(join(home, 'beings', 'beings.json'), 'utf8')) as Json).beings as Json[]

let being = '', agent = '', helper = '', channel = ''
const linesOf = async (): Promise<Json[]> => (await ask('channels', 'history', { channel })).lines as Json[]
const lineOf = async (text: string): Promise<Json> => eventually(async () => (await linesOf()).find(l => l.body === text), 20_000, `"${text}" in the room`)

async function partA(): Promise<void> {
  let before: Json | undefined
  await step('A1. the version before: Lia registers, connects without saying what she is, and three speak in a room', async () => {
    await startTetherd(oldDaemonMain, 'tetherd-antigo')
    being = (await request({ t: 'being-add', name: BEING_NAME, desks: 'all', house: 'yes' })).being.id as string
    await eventually(() => existsSync(beingEndpointPath(home)), 30_000, 'the beings are served')
    const { BeingClient, fileCursorStore } = await import(pathToFileURL(join(oldClientRoot, oldClientPath)).href)
    lia = new BeingClient({
      endpointFile: beingEndpointPath(home), keyFile: join(home, 'beings', 'keys', `${being}.key`), cursorStore: fileCursorStore(join(run, 'lia-cursor.json')),
      onEvent: (e: Json) => { heard.push(e) }, onState: (s: string) => { states.push(s) },
    })
    void lia!.start()
    await eventually(() => states.at(-1) === 'online', 40_000, 'Lia is online')
    const open = async (name: string): Promise<string> => (await request({ t: 'create', kind: 'soul', cwd: run, name, start: true })).slot.slotId as string
    agent = await open(AGENT_NAME)
    helper = await open(HELPER_NAME)
    await give('pane', helper, being)
    channel = (await ask('channels', 'create', { name: ROOM })).channel.id as string
    for (const who of [being, agent]) await ask('channels', 'join', { channel, agent: who })
    await ask('channels', 'say', { channel, text: OLD.person })
    await eventually(() => heard.some(e => e.body === OLD.person), 20_000, 'Lia hears the person')
    await byLia('channels.say', { canal: ROOM, text: OLD.being })
    await inPane(agent, 'channels', 'say', ROOM, OLD.agent)
    for (const text of Object.values(OLD)) await lineOf(text)
    before = registered().find(b => b.id === being)
    need(before, 'Lia is not in the registry')
    const mark = (await request({ t: 'object-get', ext: 'for-agents' })).objects.pane[being]?.being
    return `${being} online; her mark there: ${JSON.stringify(mark)}`
  }, 240_000)

  await step('A2. this version takes the same home, and the same client comes back by itself', async () => {
    need(before, 'the version before did not get Lia ready')
    await endTetherd()
    const from = states.length
    await startTetherd(daemonMain, 'tetherd-novo')
    await eventually(() => states.slice(from).includes('online') && states.at(-1) === 'online', 60_000, 'Lia is online again')
    const now = registered()
    const same = now.find(b => b.id === being)
    need(now.length === 1 && same, `the registry has ${now.length} beings, with Lia: ${!!same}`)
    need(same.createdAt === before.createdAt && same.sha256 === before.sha256, 'Lia was registered again, or her key changed')
    return `the same registration, the same key; states: ${states.slice(from).join(' > ')}`
  }, 180_000)

  await step('A3. she hears the person as the person, and answers with the tool she used', async () => {
    await ask('channels', 'say', { channel, text: NEW.person })
    const e = await eventually(() => heard.find(x => x.body === NEW.person), 30_000, 'Lia hears the new speech')
    need(['user', 'moderator'].includes(e.from?.role) && e.from?.type === 'human', `the speech came from ${JSON.stringify(e.from)}`)
    await byLia('channels.say', { canal: ROOM, text: NEW.being })
    const { from } = await lineOf(NEW.being)
    need(from.type === 'soul' && from.id === being, `her answer is of ${JSON.stringify(from)}`)
    need(heard.filter(x => x.body === OLD.person).length === 1, 'the cursor was lost: an old speech came again')
    return `from ${JSON.stringify(e.from)}; the answer is in the room`
  })

  await step('A4. the old speeches have the right author, and her mark says soul', async () => {
    const said: string[] = []
    for (const [text, type, id] of [[OLD.person, 'human', undefined], [OLD.being, 'soul', being], [OLD.agent, 'agent', agent]] as const) {
      const { from } = await lineOf(text)
      need(from.type === type && (id === undefined || from.id === id), `"${text}" is of ${JSON.stringify(from)}`)
      said.push(`${from.name} ${from.type}`)
    }
    const mark = await eventually(async () => {
      const m = (await request({ t: 'object-get', ext: 'for-agents' })).objects.pane[being]?.being
      return m?.type === 'soul' && m
    }, 20_000, 'her mark says soul')
    need(mark.name === BEING_NAME, `her mark: ${JSON.stringify(mark)}`)
    return `${said.join(', ')}; mark ${JSON.stringify(mark)}`
  })
}

// ---------- part B: the app over the same home ----------

let app: ElectronApplication | undefined
const desks = { being: '', agent: '', places: '' }
const issues = { being: '', agent: '', forBeing: '' }
let board = ''

const follow = (url: string): Promise<void> => app!.evaluate(({ app: a }, u) => { a.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url)
const toDesk = async (id: string): Promise<void> => {
  await page!.evaluate(d => { window.__tether.switchDesk(d) }, id)
  await page!.waitForFunction(d => window.__tether.activeDesk() === d, id)
}
async function setTheme(to: 'light' | 'dark'): Promise<void> {
  await page!.evaluate(t => { window.tether.setTheme(t) }, to)
  await page!.waitForFunction(t => document.documentElement.dataset.theme === t, to)
}
async function newDesk(name: string, slot?: string): Promise<string> {
  const id = await page!.evaluate(n => { const d = window.__tether.createDesk('after'); window.__tether.renameDesk(d, n); return d }, name)
  await toDesk(id)
  if (slot) {
    await page!.evaluate(s => { window.__tether.openSlot(s) }, slot)
    await page!.locator(`.tether-tab[data-slot="${slot}"]:visible`).waitFor()
  }
  return id
}

/** Whether there is a window to look at; without one nothing after it runs. */
async function openApp(): Promise<boolean> {
  return step('B0. the app over the same home', async () => {
    need(client && channel, 'part A left no house to open')
    app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron') as string, args: [mainPath], cwd: run, env: { ...childEnv, TETHER_E2E_HIDDEN: '1' } })
    page = await app.firstWindow()
    // Longer than a stop of the machine; the steps have their own deadlines.
    page.setDefaultTimeout(45_000)
    page.on('pageerror', e => { say(`renderer error: ${e.message}`) })
    await page.waitForSelector('#conn.on', { timeout: 120_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1600, 900) })
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function' && typeof window.__tether.ext?.regency?.view === 'function')
    await setTheme('light')
    // The panes outlive the tetherd; one that did not is started again.
    for (const slot of [agent, helper]) {
      const live = async (): Promise<boolean> => ((await request({ t: 'list' })).slots as Json[]).some(s => s.slotId === slot && slotIsLive(s as never))
      if (!await live()) await request({ t: 'start', slotId: slot })
      await eventually(live, 30_000, `the agent ${slot} is live`)
    }
    return 'hidden window, light theme, two live agents'
  }, 240_000)
}

async function arm(): Promise<void> {
  await step('B1. two desks with a pane each, one of Lia and one of the agent', async () => {
    need(page, 'there is no window')
    desks.being = await newDesk('Mesa da Lia', helper)
    desks.agent = await newDesk('Mesa do agente', agent)
    desks.places = await newDesk('Lugares')
    await give('desk', desks.being, being)
    await give('desk', desks.agent, agent)
    return Object.values(desks).join(', ')
  })

  await step('B2. the issues, the board and the room of Lia', async () => {
    const make = async (title: string, owner: string, to?: string): Promise<string> => (await ask('issues', 'create', { title, owner, ...(to ? { to } : {}) })).summary.id as string
    issues.being = await make(TITLES.being, being)
    issues.agent = await make(TITLES.agent, agent, 'user')
    // In the picker of this one the person, the agent and Lia are side by side.
    issues.forBeing = await make(TITLES.forBeing, agent, being)
    board = (await ask('boards', 'create', { name: 'Quadro do voo', view: 'kanban' })).board.id as string
    await byLia('channels.create', { name: HER_ROOM })
    return `${Object.keys(issues).length} issues, the board ${board}, #${HER_ROOM}`
  })
}

// ---------- the form of an identity ----------

type Kind = 'soul' | 'agent' | 'human'
interface Where { mark: string; name?: string; engine?: string }
/** Every place draws the mark at 16 px (styles.css, picker.css, channels.css). */
const SIZE = 16
/**
 * Who the identity in `box` says it is, read from what is on the screen: the mark is a circle for a soul and the person, a square
 * with round corners for an agent; the engine's icon is there only for an agent, and only where the place has one (`engineHere`);
 * the name is at the right of the mark, on the same line.
 */
async function formed(what: string, box: Locator, kind: Kind, name: string | RegExp | undefined, at: Where, engineHere = true): Promise<string> {
  await box.waitFor()
  const seen = await box.evaluate((e, sel) => {
    const drawn = (x: Element | null): DOMRect | undefined => { const r = x?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 ? r : undefined }
    const mark = e.matches(sel.mark) ? e : e.querySelector(sel.mark)
    const m = drawn(mark)
    if (!mark || !m) return undefined
    const s = getComputedStyle(mark)
    const corners = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderBottomRightRadius]
    const nameEl = sel.name ? e.querySelector(sel.name) : null
    const n = drawn(nameEl)
    return {
      width: m.width, height: m.height, radius: corners[0]!,
      circle: corners.every(c => c.endsWith('%') ? parseFloat(c) >= 50 : parseFloat(c) >= m.width / 2),
      person: mark.classList.contains('aid-person') && !!drawn(mark.querySelector('svg')),
      engine: sel.engine ? [...e.querySelectorAll(sel.engine)].filter(x => drawn(x)).length : 0,
      name: nameEl?.textContent?.trim(),
      beside: !!n && n.left >= m.right - 1 && n.top < m.bottom && n.bottom > m.top,
    }
  }, at)
  need(seen, `${what}: no mark is drawn`)
  const round = kind !== 'agent'
  const faults = [
    ...(seen.circle !== round ? [`the mark is ${seen.circle ? 'a circle' : 'no circle'}`] : []),
    ...(Math.abs(seen.width - seen.height) > 0.5 || Math.abs(seen.width - SIZE) > 0.5 ? ['the size'] : []),
    ...(seen.person !== (kind === 'human') ? ['the person in the mark'] : []),
    ...(at.engine && seen.engine !== (kind === 'agent' && engineHere ? 1 : 0) ? ['the icon of the engine'] : []),
    ...(at.name && name !== undefined && !(typeof name === 'string' ? seen.name === name : name.test(seen.name ?? '')) ? ['the name'] : []),
    ...(at.name && !seen.beside ? ['the name is not beside the mark'] : []),
  ]
  need(faults.length === 0, `${what}: ${faults.join(', ')}: ${JSON.stringify(seen)}`)
  return `${seen.name ?? ''} ${round ? 'circle' : 'square'} ${seen.width}x${seen.height}${seen.engine ? ' + engine' : ''}`.trim()
}

/** One photo of the piece (the box around `parts`) and, with `whole`, one of the window. */
async function photo(name: string, parts: Locator[], whole = true): Promise<void> {
  const boxes = (await Promise.all(parts.map(p => p.first().boundingBox()))).filter(b => b !== null)
  const x = Math.max(0, Math.min(...boxes.map(b => b.x)) - 8), y = Math.max(0, Math.min(...boxes.map(b => b.y)) - 8)
  const view = await page!.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight }))
  const right = Math.min(view.w, Math.max(...boxes.map(b => b.x + b.width)) + 8), bottom = Math.min(view.h, Math.max(...boxes.map(b => b.y + b.height)) + 8)
  await page!.screenshot({ path: join(run, `${name}.png`), clip: { x, y, width: right - x, height: bottom - y } })
  if (whole) await page!.screenshot({ path: join(run, `${name}-janela.png`) })
}

// ---------- the places ----------

async function regency(theme: 'light' | 'dark'): Promise<string> {
  await setTheme(theme)
  // The command goes back when the desk is already in front.
  if (await page!.evaluate(() => window.__tether.activeDesk()) !== 'regency.main') await page!.evaluate(() => window.__tether.runCommand('desk.system.regency.main'))
  await page!.waitForFunction(() => window.__tether.panelIds().includes('regency:main'))
  await page!.evaluate(() => { window.__tether.ext.regency.view('desk') })
  const row = (desk: string): Locator => page!.locator(`.rg-tree [data-key="desk:${desk}"]`)
  // The mark alone, with the owner's ring: this place has no engine for anybody.
  const at: Where = { mark: '.aid-letter', name: ':scope > span:not(.aid-mark)', engine: '.aid-eng svg' }
  const said = [
    await formed(`the desk of Lia (${theme})`, row(desks.being).locator('.rg-own'), 'soul', BEING_NAME, at, false),
    await formed(`the desk of the agent (${theme})`, row(desks.agent).locator('.rg-own'), 'agent', AGENT_NAME, at, false),
  ]
  await photo(`d-regencia-por-mesa-${theme}`, [row(desks.being), row(desks.agent)])
  return said.join(' | ')
}

async function places(): Promise<void> {
  const place = async (id: typeof PLACES[number], name: string, body: () => Promise<string>): Promise<void> => {
    if (!only || only.includes(id)) await step(`${id}. ${name}`, async () => { need(page, 'there is no window'); return body() })
  }

  await place('a', 'the pills of the two desks, and the card of each owner', async () => {
    const p = page!
    need(desks.places, 'the desks are not there')
    await toDesk(desks.places)
    const said: string[] = []
    for (const [desk, kind, name] of [[desks.being, 'soul', BEING_NAME], [desks.agent, 'agent', AGENT_NAME]] as const) {
      const seal = p.locator(`#desk-switch .seg[data-desk="${desk}"] .desk-seal.agent`)
      // The pill has the mark alone: the name is what it says to a reader, and what its card shows.
      await formed(`the pill of ${name}`, seal, kind, undefined, { mark: '.aid-letter', engine: '.aid-eng svg' }, false)
      const label = await seal.getAttribute('aria-label')
      need(label?.includes(name), `the pill of ${name} says "${label}"`)
      await seal.hover()
      const card = p.locator('#owner-card')
      await card.locator('.aid-name', { hasText: name }).waitFor()
      said.push(await formed(`the card of ${name}`, card.locator('.arow'), kind, name, { mark: '.aid-letter', name: '.aid-name', engine: '.aid-eng svg' }))
      const terms = await card.locator('dt').allInnerTexts()
      need(terms.includes('Papel') && terms.includes('Motor') === (kind === 'agent'), `the card of ${name} has ${terms.join(', ')}`)
      await photo(`a-faixa-${kind}`, [p.locator('#desk-switch'), card], kind === 'soul')
      await p.mouse.move(800, 600)
      await card.waitFor({ state: 'detached' })
    }
    return said.join(' | ')
  })

  await place('b', 'the board: the card of the two issues', async () => {
    const p = page!
    need(board && issues.agent, 'the board or its issues are not there')
    await toDesk(desks.places)
    await follow(`tether://board/${board}`)
    const card = (id: string): Locator => p.locator(`.bd-pane:visible article.bd-card[data-open="${id}"]`)
    const at: Where = { mark: '.aid-letter', name: '.ch-agent', engine: '.ch-em[data-engine] svg' }
    const said = [
      await formed('the card of Lia', card(issues.being).locator('.bd-who'), 'soul', BEING_NAME, at),
      await formed('the card of the agent', card(issues.agent).locator('.bd-who'), 'agent', AGENT_NAME, at),
    ]
    await photo('b-quadro', [card(issues.being), card(issues.agent)])
    return said.join(' | ')
  })

  await place('c', 'the head of the two issues, and the person in a circle', async () => {
    const p = page!
    need(issues.being && issues.agent, 'the issues are not there')
    await toDesk(desks.places)
    const said: string[] = []
    const at: Where = { mark: '.aid-letter, .aid-person', name: '.aid-name', engine: '.aid-eng svg' }
    for (const [id, title, kind, name] of [[issues.being, TITLES.being, 'soul', BEING_NAME], [issues.agent, TITLES.agent, 'agent', AGENT_NAME]] as const) {
      await follow(`tether://issue/${id}`)
      const pane = p.locator('.is-pane:visible').filter({ has: p.locator('.is-t', { hasText: title }) })
      await pane.waitFor()
      const chevron = pane.locator('.is-pb-x')
      if (await chevron.getAttribute('aria-expanded') === 'true') await chevron.click()
      said.push(await formed(`the head of "${title}"`, pane.locator('.is-pv[data-pr="owner"] .aid-view'), kind, name, at))
      await chevron.click()
      await formed(`the properties of "${title}"`, pane.locator('.is-prr[data-pr="owner"] .aid-view'), kind, name, at)
      // The person is who it is for.
      said.push(await formed(`who "${title}" is for`, pane.locator('.is-prr[data-pr="to"] .aid-view'), 'human', /^(você|Pessoa do Voo)$/i, at))
      await photo(`c-issue-${kind}`, [pane.locator('.is-head'), pane.locator('.is-prt')], kind === 'soul')
      await chevron.click()
    }
    return said.join(' | ')
  })

  await place('d', 'the Regency by desk, in the light and in the dark, and by agent (a photo only)', async () => {
    need(desks.agent, 'the desks are not there')
    try {
      const light = await regency('light')
      await page!.evaluate(() => { window.__tether.ext.regency.view('agent') })
      await page!.locator('.rg-seg-b[data-view="agent"][aria-checked="true"]').waitFor()
      // A known limit, and no failure: the panes of a soul are listed under "Você" here.
      await photo('d-regencia-por-agente', [page!.locator('.rg-tree')])
      return `${light}; dark: ${await regency('dark')}`
    } finally { await setTheme('light') }
  })

  const choices = async (title: RegExp): Promise<Locator> => {
    const box = page!.locator('dialog.picker[open]').filter({ has: page!.locator('.pk-title', { hasText: title }) })
    await box.waitFor()
    return box
  }
  const row = (box: Locator, label: RegExp): Locator => box.locator('li.pk-item').filter({ has: page!.locator('.pk-label', { hasText: label }) })
  /** An agent may also say its engine ("Parado · soul"); a being and the person are their name alone. */
  const LABEL = { agent: new RegExp(`^${AGENT_NAME}( · \\S.*)?$`), being: new RegExp(`^${BEING_NAME}$`), person: /^Você$/ }
  const PICK: Where = { mark: '.pk-icon', name: '.pk-label', engine: '.pk-engine svg' }

  await place('e', 'the lists to choose someone: "Dar canal" and who an issue is for', async () => {
    const p = page!
    await toDesk(desks.places)
    await p.evaluate(([id, name]) => { void window.__tether.ext.channels.open(id!, name!) }, [channel, ROOM])
    await p.locator('.tether-tab[data-pane-type="channel"]:visible', { hasText: ROOM }).click({ button: 'right' })
    await (await revealCtxItem(p, 'Dar canal…')).click()
    const room = await choices(/a quem\?$/)
    const said = [await formed('the agent in "Dar canal"', row(room, LABEL.agent), 'agent', LABEL.agent, PICK)]
    // A room of hers is given to a pane: neither she nor a being is offered here, so their rows are seen in the next list.
    // A group may come folded: its heading and count say what is not in sight.
    const offered = await room.locator('.pk-label, .pk-fold').allInnerTexts()
    await photo('e-dar-canal', [room], false)
    await p.keyboard.press('Escape')
    await room.waitFor({ state: 'hidden' })

    need(issues.forBeing, 'the issue for Lia is not there')
    await follow(`tether://issue/${issues.forBeing}`)
    await p.locator('.is-pane:visible .is-t', { hasText: TITLES.forBeing }).waitFor()
    await p.locator('.tether-tab:visible', { hasText: TITLES.forBeing }).click({ button: 'right' })
    await (await revealCtxItem(p, 'Para quem…')).click()
    const who = await choices(/^Para quem/)
    said.push(
      await formed('Lia in the list', row(who, LABEL.being), 'soul', LABEL.being, PICK),
      await formed('the person in the list', row(who, LABEL.person), 'human', LABEL.person, PICK),
      await formed('the agent in the list', row(who, LABEL.agent), 'agent', LABEL.agent, PICK),
    )
    await photo('e-para-quem', [who])
    await p.keyboard.press('Escape')
    await who.waitFor({ state: 'hidden' })
    return `${said.join(' | ')}; "Dar canal" shows ${offered.map(t => t.replace(/\s+/g, ' ').trim()).join(', ')}`
  })

  await place('f', 'the room, to compare: the circles have the size they had', async () => {
    const p = page!
    await toDesk(desks.places)
    const open = async (id: string, name: string): Promise<Locator> => {
      await p.evaluate(([i, n]) => { void window.__tether.ext.channels.open(i!, n!) }, [id, name])
      const pane = p.locator(`.ch-pane[data-channel="${id}"]:visible`)
      await pane.waitFor()
      return pane
    }
    const pane = await open(channel, ROOM)
    const speech = (text: string): Locator => pane.locator('.ch-msg', { hasText: text })
    const said: string[] = []
    for (const [text, kind, name] of [[OLD.person, 'human', 'Você'], [OLD.being, 'soul', BEING_NAME], [OLD.agent, 'agent', AGENT_NAME], [NEW.being, 'soul', BEING_NAME]] as const) {
      said.push(await formed(`"${text}"`, speech(text).locator('.ch-who > .ch-ident'), kind, name, { mark: kind === 'human' ? '.ch-em.me' : '.aid-letter', name: '.ch-author', engine: '.ch-em[data-engine]:not(.me) svg' }))
    }
    await photo('f-sala', [speech(OLD.person), speech(OLD.being), speech(OLD.agent)])
    const hers = ((await ask('channels', 'list', {})).channels as Json[]).find(c => c.name === HER_ROOM)
    need(hers, `#${HER_ROOM} is not there`)
    const owner = (await open(hers.id as string, HER_ROOM)).locator('.ch-sub > .ch-ident')
    said.push(`owner: ${await formed(`the owner of #${HER_ROOM}`, owner, 'soul', BEING_NAME, { mark: '.aid-letter', name: '.ch-oname', engine: '.ch-em[data-engine] svg' })}`)
    await photo('f-sala-da-lia', [owner], false)
    return said.join(' | ')
  })
}

// ---------- the end ----------

async function land(): Promise<void> {
  const sayWhy = (what: string) => (e: unknown): void => say(`cleanup: ${what}: ${(e as Error).message}`)
  if (app && app.process().exitCode === null) await killElectron(app, root).catch(sayWhy('app'))
  try { await lia?.stop() } catch (e) { sayWhy('the client of Lia')(e) }
  await endTetherd().catch(sayWhy('tetherd'))
  await killTestPtyd(home).catch(sayWhy('tether-ptyd'))
  // The hosts of terminals and of processes outlive their tetherd by design.
  for (const name of ['tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe']) {
    for (const p of await findProcesses({ name, cmdIncludes: home })) await killOwned(p, { tree: true }).catch(sayWhy(name))
  }
  await sleep(1_000)
  const left = new Set<string>()
  for (const t of tetherds) if (await stillOurs(t)) left.add(`tetherd ${t.pid}`)
  for (const name of ['node.exe', 'electron.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe', 'tether-soul.exe']) {
    for (const cmdIncludes of [home, run]) for (const p of await findProcesses({ name, cmdIncludes })) left.add(`${p.name} ${p.pid}`)
  }
  say(`processes left of this run: ${left.size ? [...left].join(', ') : 'none'}; photos and log: ${run}; home kept: ${home}`)
}

try {
  // `computer` registers a real shortcut of Windows while it is on.
  writeFileSync(join(user, 'settings.json'), `${JSON.stringify({
    trayNoticeShown: true,
    extensions: {
      enabled: ['soul', 'channels', 'for-agents', 'issues', 'boards', 'regency'], disabled: ['web-bridge', 'browser', 'computer', 'remote', 'sync'],
      channels: { moderatorName: PERSON_NAME, sendDelay: '0' },
    },
  }, null, 2)}\n`)
  say(`flight: ${run}`)
  await partA()
  if (await openApp()) {
    await arm()
    await places()
  } else say(`did not run, with no app to look at (B0): B1, B2, ${PLACES.filter(p => !only || only.includes(p)).join(', ')}`)
} catch (e) {
  failed++
  say(`FAIL the flight: ${e instanceof Error ? e.stack : String(e)}`)
} finally {
  await land().catch((e: unknown) => { failed++; say(`FAIL the end: ${(e as Error).message}`) })
  clearInterval(clock)
}
if (gaveUp()) say(GAVE_UP)
say(`${passed} passed, ${failed} failed${gaveUp() ? ', and the rest did not run' : ''}; the machine was stopped for ${(lost / 1000).toFixed(1)} s in all`)
process.exit(failed || gaveUp() ? 1 : 0)
