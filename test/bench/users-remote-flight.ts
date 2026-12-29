// Bench flight of the users on the phone: `node test/bench/users-remote-flight.ts`. The real web client over a real relay, the
// portal and a tetherd of its own, in a hidden browser with a paired device: a room with the person, a being that says it is a soul
// and the parked agent of a pane, and the phone shows who each one is by the form of its identity, opens the cards of the soul and of
// the person only to read, and takes the agent's identity to its conversation. In a room of its own the being
// then mutes the person and takes her out, and the phone says so, lets her come back with the room still the being's, and lets
// her take the room. Then a second paired device,
// without a screen, reads the same and tries the gate, and the raw bytes that crossed the relay show nothing of it. Nothing has to
// be built before: the relay's address is written into the page by its build, so the flight builds the page itself (once, into its own folder). Each step leaves its photos, 390 and 360 wide, in the run folder
// (C:/atrium/.tmp/users-bench/<time>). The key of the being goes from its private file straight into the header, and is never
// printed. It ends only the processes it started, by identity, and says whether one is left; the folders stay.
//
// `--show` keeps a scene for the person to look at and use: the same house and paired phone, two rooms of a guide in Portuguese,
// no demand, and then a window of a phone's size on the screen, at the list of chats. Closing it (or Ctrl+C, or 3 hours) ends
// everything. The session locks after 15 minutes without a gesture of hers (reading is none) and at 12 hours; "Destrancar" is
// answered by the virtual authenticator, which lives while this script does. `--show --hidden` is the same with the window
// hidden: it checks what the guide promises (the lock and unlock too), photographs each room and ends by itself. `--show
// --off-screen` is the real window and its way out, beyond every monitor and with no focus: it shows it, looks at how it
// stands, photographs it, closes it as she would and ends.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { chromium, type Browser, type Locator, type Page } from 'playwright-core'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath, BEING_IDENTITY } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { decodeOuter, OP_CODES, RES_STATUS, toHex, WS_SUBPROTOCOL, type Bytes } from '../../src/remote/index.ts'
import { guardAppEnv } from '../e2e/app-env.ts'
import { claim, findProcesses, killOwned, killTestPtyd, stillOurs, type Owned } from '../kill.ts'
import { sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { TestDevice, type DeviceSession, type FakeRelay } from '../unit/remoted.helpers.ts'
import { askAgent, parkedAgent } from './users-flight-card.ts'

type Json = Record<string, any>

/**
 * How long one wait of the preparation lasts: two stalls of 35 s of the machine's disk fit in it. The proved steps keep their
 * own deadlines.
 */
const PREP_MS = 90_000

const began = Date.now()
const SHOW = process.argv.includes('--show')
const HIDDEN = process.argv.includes('--hidden')
const OFF_SCREEN = process.argv.includes('--off-screen')
if ((HIDDEN || OFF_SCREEN) && (!SHOW || (HIDDEN && OFF_SCREEN))) {
  console.error('usage: node test/bench/users-remote-flight.ts [--show [--hidden | --off-screen]]')
  process.exit(2)
}
/** A real window, the one the person sees: `--show` without `--hidden` (with `--off-screen`, beyond every monitor). */
const VISIBLE = SHOW && !HIDDEN
const root = resolve(import.meta.dirname, '..', '..')
const daemonEntry = join(import.meta.dirname, 'functions-flight-daemon.ts')

// Nothing of the pane this runs in reaches a child.
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_|REMOTE_WEB_)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

// The bench folders live in the scratch folder of the checkout this worktree hangs from (<checkout>/.tmp/wt/<name>).
const run = join(resolve(root, '..', '..', 'users-bench'), new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(run, { recursive: true })
// The home is a test one (under the temp folder): the end of its hosts refuses any other.
const home = tempHome()
const pipe = uniquePipe(home)

const PERSON = { id: userInfo().username, name: SHOW ? 'Visitante' : 'Pessoa do Voo' }
const SOUL = { type: 'soul', id: 'alma-do-voo-0001', name: 'Alma do Voo' }
const PANE_NAME = 'Parado'
const ROOM = 'voo-celular'
const SAID = { person: 'Bom dia, sala.', soul: 'Bom dia da alma.', agent: 'Bom dia do painel.' }
/** The being's own room, and what is said in it. */
const HERS = 'voo-da-alma'
const TALK = { soul: 'A sala é da alma.', first: 'Cheguei à sala da alma.', back: 'Voltei a falar.', after: 'Ela ainda lê isto.', taken: 'A sala agora é minha.', voice: 'Devolvi minha voz.', rejoined: 'Entrei de novo.' }
const HTML_BIO = 'Sou a alma. <b>negrito</b> <img src="x" onerror="window.__owned=1"> <script>window.__owned=1</script>'

/** A small PNG of one colour: signature, IHDR, one IDAT, IEND. */
function png(side: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(side, 0)
  head.writeUInt32BE(side, 4)
  head.set([8, 2], 8)
  const rows = Buffer.concat(Array.from({ length: side }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, 0xb4)])))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const CARDS = {
  // An address is asked of nobody from afar: the letter of the name stands.
  person: { avatar: 'https://voo.invalid/foto.png', bio: 'Sou a pessoa do voo.', cidade: 'Recife', idade: 40 },
  soul: { avatar: '🌙', bio: HTML_BIO, nivel: 3, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`campo${i + 1}`, `valor ${i + 1}`])) },
  agent: { avatar: `data:image/png;base64,${png(16).toString('base64')}`, bio: 'Sou o agente parado.', ocupado: false },
}

function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what) }
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`deadline of ${ms / 1000} s: ${what}`)), ms) })])
  } finally { clearTimeout(timer) }
}
async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const v = await f()
    if (v) return v
    need(Date.now() < end, `deadline of ${ms / 1000} s: ${what}`)
  }
}
async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>(r => s.listen(0, 'localhost', r))
  const { port } = s.address() as { port: number }
  await new Promise<void>(r => s.close(() => r()))
  return port
}

// ---------- the processes of the flight ----------

const mine: { what: string; owned: Owned }[] = []
async function own(what: string, pid: number, cmdIncludes: string): Promise<void> { mine.push({ what, owned: await claim(pid, { cmdIncludes, what }) }) }

/** All that each server wrote on its standard output; the error one goes to `<what>.err`, in the run folder. */
const wrote: Record<string, string> = {}
/** A script of the checkout that says it is ready by one JSON line. */
async function server(what: string, args: string[], event: string): Promise<Json> {
  const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', openSync(join(run, `${what}.err`), 'a')], windowsHide: true })
  const lines: string[] = []
  const ready = new Promise<Json>((done, fail) => {
    let rest = ''
    child.stdout!.on('data', (c: Buffer) => {
      wrote[what] = (wrote[what] ?? '') + c.toString('utf8')
      const parts = (rest + c.toString('utf8')).split('\n')
      rest = parts.pop()!
      for (const l of parts) {
        lines.push(l)
        try { const j = JSON.parse(l) as Json; if (j.event === event) done(j) } catch { /* not JSON */ }
      }
    })
    child.once('exit', code => fail(new Error(`${what} left (code ${code}): ${lines.join(' ')}`)))
  })
  ready.catch(() => {}) // heard below; after it is ready, leaving is no failure
  await own(what, child.pid!, args[0]!)
  return within(SHOW ? PREP_MS : 20_000, what, ready)
}

let daemon: ChildProcess | undefined
let client: DaemonClient | undefined
let browser: Browser | undefined
let page: Page
let electronApp: ChildProcess | undefined
let pageUrl = ''
let relayUrl = ''
const errors: string[] = []
/** What the page asked of anybody but its own server. */
const strangers: string[] = []
/** The raw frames of one end of the relay, in order: exactly what the relay carries. */
interface Raw { sent: Buffer[]; received: Buffer[] }
const phoneRaw: Raw = { sent: [], received: [] }
const legRaw: Raw = { sent: [], received: [] }

async function startTetherd(): Promise<void> {
  const out = openSync(join(run, 'tetherd.out'), 'a')
  const child = daemon = spawn(process.execPath, [daemonEntry, home], {
    cwd: run, stdio: ['ignore', out, out, 'ipc'], windowsHide: true,
    env: {
      ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_NODE: process.execPath, TETHER_NO_SHORTCUT_HEAL: '1', TETHER_SOUL_CMD: parkedAgent(run),
      TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(run, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200', TETHER_TEST_REMOTE_CHANNELS_GAP_MS: '500',
    },
  })
  const ready = new Promise<void>((done, fail) => {
    child.on('message', (m: Json) => { if (m.ready) done() })
    child.once('exit', code => fail(new Error(`the bench tetherd left (code ${code}): see ${join(run, 'tetherd.out')}`)))
  })
  ready.catch(() => {})
  await own('tetherd', child.pid!, daemonEntry)
  await within(60_000, 'tetherd', ready)
  client = await DaemonClient.open(pipe, 'app', { home })
}

const ext = async (name: string, args: Json = {}, of = 'remote'): Promise<Json> => (await client!.request({ t: 'ext-request', ext: of, name, args })).result as Json

/** The machine's side of a pairing: the six digits the device showed, typed here. */
async function confirm(pairId: string, digits: string, ms = 10_000): Promise<void> {
  await eventually(async () => (await ext('pair.state', { pairId })).state === 'waiting-sas', ms, 'the machine asks for the six digits')
  await ext('pair.sas', { pairId, digits })
}

// ---------- the being, as an MCP client ----------

let being: { id: string; keyPath: string; session?: string }
let url = ''
let seq = 0
async function rpc(method: string, params: Json): Promise<Json> {
  const r = await fetch(`${url}/mcp/${being.id}`, {
    method: 'POST', signal: AbortSignal.timeout(SHOW ? PREP_MS : 20_000),
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${readFileSync(being.keyPath, 'utf8').trim()}`, ...(being.session && method !== 'initialize' ? { 'mcp-session-id': being.session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
  })
  const text = await r.text()
  being.session = r.headers.get('mcp-session-id') ?? being.session
  need(r.ok, `${method}: HTTP ${r.status}`)
  const answer = JSON.parse(text) as Json
  need(!answer.error, `${method}: ${JSON.stringify(answer.error)}`)
  return answer.result as Json
}
async function act(id: string, input: Json): Promise<void> {
  const r = await rpc('tools/call', { name: 'run', arguments: { id, input } })
  need(r.isError !== true, `${id}: ${JSON.stringify(r.content)}`)
}

// ---------- the bench ----------

/** The being comes in as `identity`, and an agent's pane is parked under `paneName`: its slot. */
async function enterBeing(identity: Json, paneName: string): Promise<string> {
  await eventually(async () => existsSync(beingEndpointPath(home)), 20_000, 'the beings are served')
  url = (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }).url
  need(url.startsWith('http://localhost:'), `the entry is not on localhost: ${url}`)
  await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'users-remote-flight', version: '1' }, capabilities: { experimental: { [BEING_IDENTITY]: identity } } })
  return (await client!.request({ t: 'create', kind: 'soul', cwd: run, name: paneName, start: true })).slot!.slotId
}

/** A command of the parked agent's own pane. */
async function asAgent(...args: string[]): Promise<void> {
  const r = await askAgent(run, args)
  need(r.status === 0, `the agent's ${args.slice(0, 2).join(' ')} left with ${r.status}: ${r.stderr}`)
}

interface Room { channel: string; slot: string }
async function setUp(): Promise<Room> {
  const slot = await enterBeing(SOUL, PANE_NAME)
  const channel = (await ext('create', { name: ROOM }, 'channels')).channel.id as string
  for (const agent of [being.id, slot]) await ext('join', { channel, agent }, 'channels')
  await ext('say', { channel, text: SAID.person }, 'channels')
  await act('channels.say', { canal: ROOM, text: SAID.soul })
  await asAgent('channels', 'say', ROOM, SAID.agent)
  await client!.request({ t: 'user-card-set', card: CARDS.person })
  await act('users.card', { set: CARDS.soul })
  await asAgent('users', 'card', '--set', JSON.stringify(CARDS.agent))
  return { channel, slot }
}

/** The web's server, the relay, the page built for that relay, and the house at it. */
async function openHouse(): Promise<void> {
  const out = join(run, 'web')
  mkdirSync(out, { recursive: true })
  const web = await server('web', [join(root, 'remote', 'web', 'bench', 'serve.ts'), '--dir', out, '--port', '0', '--shell'], 'web.listening')
  pageUrl = `http://localhost:${web.port}/`
  const port = await freePort()
  relayUrl = `ws://localhost:${port}`
  const built = spawnSync(process.execPath, [join(root, 'remote', 'web', 'build.mjs'), '--relay', relayUrl, '--out', out], { cwd: root, encoding: 'utf8', windowsHide: true })
  need(built.status === 0, `the web build: ${built.stdout}${built.stderr}`)
  await server('relay', [join(root, 'remote', 'relay', 'src', 'main.ts'), 'serve', '--port', String(port), '--aud', `localhost:${port}`, '--origins', new URL(pageUrl).origin], 'relay.listening')
  await ext('remote.on', { relayUrl: `${relayUrl}/v1/house`, webUrl: pageUrl })
  await eventually(async () => (await ext('remote.status')).link === 'up', SHOW ? PREP_MS : 20_000, 'the house at the relay')
}

/** The phone: the web client in a browser (hidden, but for `--show`) with a platform authenticator, paired, protected and unlocked. */
async function openPhone(): Promise<void> {
  const profile = join(run, 'browser')
  mkdirSync(profile, { recursive: true })
  const port = await freePort()
  const env = guardAppEnv({ ...process.env, REMOTE_WEB_URL: pageUrl, REMOTE_WEB_PROFILE: profile, TETHER_HOME: join(home, 'browser'), TETHER_PIPE: `${pipe}-browser`, ...(VISIBLE ? { REMOTE_WEB_VISIBLE: OFF_SCREEN ? 'off-screen' : '1' } : {}) })
  const main = join(root, 'remote', 'web', 'bench', 'browser-main.cjs')
  // `windowsHide` would also swallow the first showing of the window.
  const electron = electronApp = spawn(createRequire(import.meta.url)('electron') as string, [`--remote-debugging-port=${port}`, main],
    { env, stdio: VISIBLE ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore', windowsHide: !VISIBLE })
  await own('browser', electron.pid!, main)
  browser = await eventually(() => chromium.connectOverCDP(`http://localhost:${port}`).catch(() => undefined), PREP_MS, 'the browser')
  page = await eventually(async () => browser!.contexts()[0]?.pages().find(p => p.url().startsWith(pageUrl)), PREP_MS, 'the page')
  page.setDefaultTimeout(PREP_MS)
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => { if (/Content Security Policy|Trusted Type/i.test(m.text())) errors.push(m.text()) })
  page.on('request', r => { if (!r.url().startsWith(pageUrl) && !/^(?:blob|data):/.test(r.url())) strangers.push(r.url()) })
  // Heard before the reload below, so every connection of the pairing and after it is caught from its first frame.
  page.on('websocket', ws => {
    if (!ws.url().startsWith(relayUrl)) return
    ws.on('framesent', f => { phoneRaw.sent.push(Buffer.from(f.payload)) })
    ws.on('framereceived', f => { phoneRaw.received.push(Buffer.from(f.payload)) })
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }) // the pointer is a finger
  await page.waitForLoadState('load')
  // The offer to protect is decided right after pairing: the page must already see the authenticator.
  await page.reload()
  // The visible window is its own measure: an emulated one would be cut where the screen is shorter.
  if (!VISIBLE) await page.setViewportSize({ width: 390, height: 844 })

  await pairPhone()
  await page.click('[data-panel="guard"] #guard-protect')
  await unlocked(2 * PREP_MS)
  page.setDefaultTimeout(15_000)
}

/**
 * Pairs until the page offers to protect the device. A stall of the machine's disk makes the computer refuse (it could not
 * write the device in time): then a new code, 3 times at most, said in the log.
 */
async function pairPhone(): Promise<void> {
  const refused = page.locator('[data-screen="pair-failed"]')
  for (let attempt = 1; ; attempt++) {
    await page.waitForSelector('#app[data-view="pair"]')
    const begun = await ext('pair.begin')
    await page.fill('#pair-code', String(begun.code))
    await page.click('button[type="submit"]')
    await page.locator('.sas').or(refused).first().waitFor()
    let why: unknown
    if (!await refused.isVisible()) {
      // A refusal may already be on its way: what counts is what the page shows.
      await confirm(begun.pairId as string, (await page.innerText('.sas')).replace(/\s/g, ''), PREP_MS).catch(e => { why = e })
      await page.locator('[data-panel="guard"] #guard-protect').or(refused).first().waitFor().catch(e => { throw why ?? e })
      if (!await refused.isVisible()) return
    }
    need(attempt < 3, `the computer refused the pairing ${attempt} times${why ? `: ${(why as Error).message}` : ''}`)
    console.log(`the computer refused the pairing (attempt ${attempt}): again, with a new code`)
    await refused.getByRole('button', { name: 'Digitar outro código' }).click()
  }
}

/** "Destrancar" whenever the page asks, until the list of chats is on the screen, live. */
async function unlocked(ms = 45_000): Promise<void> {
  await eventually(async () => {
    if (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await page.click('#unlock', { timeout: 1_500 }).catch(() => {})
    return page.isVisible('#app[data-view="home"] .bl[data-link="live"] .bl-row')
  }, ms, 'the house on the phone, live')
}

// ---------- the steps ----------

let failures = 0
let photos = 0
const photo = async (name: string): Promise<void> => { await page.screenshot({ path: join(run, `${++photos}-${name}.png`) }) }
const size = (width: number, height = 844): Promise<void> => page.setViewportSize({ width, height })
/** Each phone width, with its photo; `body` looks at the screen at that width. */
async function both(name: string, body: (width: number) => Promise<void>): Promise<void> {
  for (const width of [390, 360]) { await size(width); await sleep(300); await photo(`${name}-${width}`); await body(width) }
  await size(390)
}
/** One step, one line. */
async function step(name: string, shot: string, body: () => Promise<string>, ms = 60_000): Promise<void> {
  try { console.log(`PASS ${name}: ${await within(ms, name, body())}`) } catch (e) {
    failures++
    // The first lines only: a long "Call log" of Playwright hides the cause.
    console.log(`FAIL ${name}: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 6).join('\n')}`)
    await photo(`${shot}-falhou`).catch(() => {})
    // The next step starts with no box open.
    await page.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) (d as HTMLDialogElement).close() }).catch(() => {})
  }
}

async function phoneSteps({ channel, slot }: Room): Promise<void> {
  const pane = page.locator('.bl-rr .ch-pane')
  const card = page.locator('dialog[data-dialog="channels.user-card"]')
  const speech = (body: string): Locator => pane.locator('.ch-msg', { hasText: body })
  /** What leads each one's name: an agent has its CLI's icon and a square, a soul a circle, the person a circle with a person. */
  const FORM = {
    person: { circle: 1, person: 1, icon: 0, square: 0, button: true, agent: false },
    soul: { circle: 1, person: 0, icon: 0, square: 0, button: true, agent: false },
    agent: { circle: 0, person: 0, icon: 1, square: 1, button: true, agent: true },
  }
  const three = [
    { said: SAID.person, name: 'Você', form: FORM.person },
    { said: SAID.soul, name: SOUL.name, form: FORM.soul },
    { said: SAID.agent, name: PANE_NAME, form: FORM.agent },
  ]
  const said = (body: string): Locator => speech(body).locator('.ch-who > .ch-ident')
  const herIdent = pane.locator('.ch-members .ch-mrow.ch-me .ch-ident')
  const memberIdent = (seat: string): Locator => pane.locator(`.ch-members .ch-mrow[data-member="${seat}"] .ch-ident`)
  const ownerIdent = pane.locator('.ch-sub > .ch-ident')
  /** The identity is one element: its pieces and its name. */
  const formed = async (what: string, ident: Locator, name: string, form: typeof FORM.soul): Promise<void> => {
    await ident.waitFor()
    const seen = await ident.evaluate(e => {
      const n = (s: string): number => e.querySelectorAll(s).length
      return {
        name: e.querySelector('.ch-author, .ch-oname')?.textContent,
        form: { circle: n('.ch-round'), person: n('.ch-em.me.ch-round'), icon: n('.ch-em[data-engine]:not(.ch-round)'), square: n(':is(.aid-letter, .ch-emblem):not(.ch-round)'), button: e.matches('button.ch-ident-link'), agent: e.classList.contains('ch-agent') },
      }
    })
    need(seen.name === name && JSON.stringify(seen.form) === JSON.stringify(form), `${what}: ${JSON.stringify(seen)}`)
  }
  /** The tag beside the name and the line of the card are gone. */
  const noTags = async (): Promise<void> => need(await page.locator('.ch-uid, .ch-cardname').count() === 0, 'there is still a tag beside a name')
  /**
   * The identity of a speech or of a member's row: where its words are, and what a finger gets. In a speech, also whether the first
   * words of the body still answer for themselves, and what a long name does to the line (put in and taken out in the same reading).
   */
  const lineOf = (row: Locator) => eventually(() => row.evaluate(e => {
    if (!e.isConnected) return undefined
    e.scrollIntoView({ block: 'center' })
    const ident = e.querySelector<HTMLElement>(':is(.ch-who, .ch-l1) > .ch-ident-link')!
    const name = ident.querySelector<HTMLElement>('.ch-author, .ch-oname')!
    const time = e.querySelector<HTMLElement>('.ch-who time')
    const body = e.querySelector<HTMLElement>('.ch-speech')
    const middle = (r: DOMRect): number => r.top + r.height / 2
    const hits = (x: number, y: number, of: Element): boolean => { const at = document.elementFromPoint(x, y); return at !== null && of.contains(at) }
    const words = document.createRange()
    words.selectNodeContents(name)
    const [n, box] = [words.getBoundingClientRect(), ident.getBoundingClientRect()]
    const whole = name.scrollWidth <= name.clientWidth
    let bodyHit: boolean | undefined
    let long: { apart: number; right: number; cut: boolean } | undefined
    if (body && time) {
      const first = document.createRange()
      first.selectNodeContents(document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode()!)
      const f = first.getClientRects()[0]!
      bodyHit = hits(f.left + 2, f.top + f.height / 2, body)
      const was = name.textContent
      name.textContent = 'Um nome muito comprido de quem fala nesta sala, que não cabe numa linha de celular'
      const [t, l] = [time.getBoundingClientRect(), name.getBoundingClientRect()]
      long = { apart: Math.abs(middle(t) - middle(l)), right: t.right, cut: name.scrollWidth > name.clientWidth }
      name.textContent = was
    }
    return {
      name: { middle: middle(n), left: n.left }, whole, time: time && { middle: middle(time.getBoundingClientRect()), right: time.getBoundingClientRect().right },
      right: box.right, height: box.height, hit: hits(box.left + box.width / 2, box.top + box.height / 2, ident), bodyHit, long,
    }
  }), 5_000, 'the row stays on the page to be measured')
  /** On a phone: the name whole and one target of 44 px for a finger. */
  const fingered = (what: string, width: number, l: Awaited<ReturnType<typeof lineOf>>): void => {
    const got = `${width}: ${what}: ${JSON.stringify(l)}`
    need(l.whole, `cut, ${got}`)
    need(l.name.left >= 0 && l.right <= width, `out of the screen, ${got}`)
    need(l.hit, `something covers the identity, ${got}`)
    need(l.height >= 43.5, `small for a finger, ${got}`)
  }
  /** A tap on one of the two halves of an identity. */
  const tap = (ident: Locator, on: 'circle' | 'name'): Promise<void> => ident.locator(on === 'circle' ? '.ch-round' : '.ch-author, .ch-oname').click()
  const membersBox = async (open: boolean): Promise<void> => {
    // A pane just mounted shows the box open until its first measure, which closes it on a narrow one and marks it `ch-mtop`.
    await page.locator('.bl-rr .ch-pane.ch-mtop').waitFor()
    if (await pane.locator('.ch-members').isVisible() !== open) await pane.locator('.ch-bar [aria-controls^="ch-members-"]').click()
  }
  const bodyOf = async (): Promise<string> => { await card.locator('.uc-bio').waitFor(); return card.innerText() }
  /** Esc is what the phone's way back sends to a dialog that is open (its `cancel`). */
  const shut = async (by: 'button' | 'cancel'): Promise<void> => {
    if (by === 'button') await card.locator('.uc-close').click(); else await page.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
  }
  /** The box and its way out are whole on the screen. */
  const fits = async (width: number, height: number): Promise<void> => {
    for (const part of [card, card.locator('.uc-close')]) {
      const b = (await part.boundingBox())!
      need(b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height, `out of ${width}x${height}: ${JSON.stringify(b)}`)
    }
    need((await card.locator('.uc-close').boundingBox())!.height >= 44, 'the button is small for a finger')
  }
  /** Her own card, only to be read: what it says, and who it is by type and whole id. */
  const hers = async (): Promise<void> => {
    const text = await bodyOf()
    need(await card.locator('header h2').innerText() === 'Você', `the card of the person is headed ${await card.locator('header h2').innerText()}`)
    for (const w of [`humano · ${PERSON.id}`, CARDS.person.bio, 'Recife', '40']) need(text.includes(w), `"${w}" is not in the card: ${text}`)
    need(await card.locator('footer button').count() === 1 && await card.locator('.uc-edit, input, textarea').count() === 0, 'there is a way to edit')
  }

  /** Leaves the open room by the way back and opens another, until `there` is drawn. */
  const openRoom = async (room: string, there: Locator): Promise<void> => {
    await page.click('.bl-back')
    // The page's own step back in the history is over before another room is opened.
    await page.waitForFunction(() => (history.state as { bolso?: string } | null)?.bolso !== 'detail')
    await page.click(`.bl-row[data-key="room:${room}"]`)
    await there.waitFor()
  }
  /** The header's line of the count and the owner, and what a finger gets of the owner and of the buttons around. */
  const headOf = () => eventually(() => pane.locator('.ch-sub').evaluate(sub => {
    const owner = sub.querySelector<HTMLElement>(':scope > .ch-ident-link')
    if (!sub.isConnected || !owner) return undefined
    const counted = sub.querySelector<HTMLElement>(':scope > .ch-sub-count')
    const label = [...sub.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent!.includes('dono:'))
    const line = sub.getBoundingClientRect()
    const hits = (x: number, y: number, of: Element): boolean => { const at = document.elementFromPoint(x, y); return at !== null && of.contains(at) }
    const inLine = (r: DOMRect): boolean => r.width > 1 && r.left >= line.left - 0.5 && r.right <= line.right + 0.5 && r.right <= window.innerWidth
    /** Words of the line are not a button: none may lie on them. */
    const free = (r: DOMRect): boolean => { const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at !== null && !at.closest('button') }
    const piece = (selector: string): boolean | undefined => {
      const e = owner.querySelector(selector)
      if (!e) return undefined
      const r = e.getBoundingClientRect()
      return inLine(r) && hits(r.left + r.width / 2, r.top + r.height / 2, owner)
    }
    let said = false
    if (label) {
      const range = document.createRange()
      range.selectNodeContents(label)
      const r = range.getBoundingClientRect()
      said = inLine(r) && free(r)
    }
    const name = owner.querySelector<HTMLElement>('.ch-oname')!
    const r = owner.getBoundingClientRect()
    const c = counted?.getBoundingClientRect()
    const dropped = sub.classList.contains('no-count')
    // The head's height as it is and as it would be the other way, in the same reading.
    const head = sub.closest('.ch-head')!
    const tall = head.getBoundingClientRect().height
    sub.classList.toggle('no-count')
    const other = head.getBoundingClientRect().height
    sub.classList.toggle('no-count')
    const near = [...document.querySelectorAll<HTMLElement>('.bl-dh button, .ch-head button')]
      .filter(b => b !== owner && b.getBoundingClientRect().width > 0 && b.checkVisibility({ visibilityProperty: true }))
    return {
      dropped, tall, other,
      count: counted && c ? { seen: inLine(c) && counted.checkVisibility({ visibilityProperty: true }), free: free(c) } : undefined,
      said, circle: piece('.ch-round'), icon: piece('.ch-em[data-engine]:not(.ch-round)'), square: piece(':is(.aid-letter, .ch-emblem):not(.ch-round)'),
      name: { cut: name.scrollWidth > name.clientWidth, ellipsis: getComputedStyle(name).textOverflow === 'ellipsis' },
      // The identity's side margins are given back: what takes room of the line is its margin box.
      within: r.left >= 0 && r.right + parseFloat(getComputedStyle(owner).marginRight) <= line.right + 0.5 && [...owner.children].every(e => e.getBoundingClientRect().right <= line.right + 0.5),
      height: r.height, hit: [r.top + 2, r.top + r.height / 2, r.bottom - 2].every(y => hits(r.left + r.width / 2, y, owner)),
      near: near.map(b => { const n = b.getBoundingClientRect(); return { is: b.className, hit: hits(n.left + n.width / 2, n.top + n.height / 2, b) } }),
    }
  }), 5_000, 'the header stays on the page to be measured')

  await page.click(`.bl-row[data-key="room:${channel}"]`)
  await pane.waitFor()

  await step('1. the three speeches say who by the form and the name; each identity answers in 44 px, and a long name keeps the time on its line', 'falas', async () => {
    for (const u of three) await formed(`"${u.said}"`, said(u.said), u.name, u.form)
    await noTags()
    await both('falas', async width => {
      for (const u of three) {
        const l = await lineOf(speech(u.said))
        fingered(`"${u.said}"`, width, l)
        need(Math.abs(l.time!.middle - l.name.middle) < 6 && l.time!.right <= width, `${width}: the time of "${u.said}" is not on the line of the name: ${JSON.stringify(l)}`)
        need(l.bodyHit, `${width}: the identity of "${u.said}" takes the finger from the first words of the body: ${JSON.stringify(l)}`)
        need(l.long!.cut && l.long!.apart < 6 && l.long!.right <= width, `${width}: a long name in "${u.said}" moves the time: ${JSON.stringify(l.long)}`)
      }
    })
    try {
      await size(1280)
      await sleep(300)
      await photo('falas-1280')
      for (const u of three) {
        const l = await lineOf(speech(u.said))
        need(Math.abs(l.time!.middle - l.name.middle) < 6 && l.whole, `1280: "${u.said}" is not whole in one line: ${JSON.stringify(l)}`)
      }
    } finally { await size(390) }
    return three.map(u => u.name).join(' | ')
  })

  await step('2a. the members are the three, each by its form and name, and the count has the person once', 'membros', async () => {
    await membersBox(true)
    const rows = pane.locator('.ch-members .ch-mrow')
    await herIdent.waitFor()
    need(await rows.count() === 3, `${await rows.count()} rows`)
    await formed('her row', herIdent, 'Você', FORM.person)
    await formed('the row of the soul', memberIdent(being.id), SOUL.name, FORM.soul)
    await formed('the row of the agent', memberIdent(slot), PANE_NAME, FORM.agent)
    await noTags()
    const sub = await pane.locator('.ch-sub').innerText()
    need(sub.startsWith('3 membros'), `the header: ${sub}`)
    await both('membros', async width => {
      for (const [i, row] of (await rows.all()).entries()) fingered(`row ${i + 1}`, width, await lineOf(row))
    })
    await membersBox(false)
    return sub
  })

  await step('2b. the owner in the header stays whole at 390 and 360, with the count or without it, answers in 44 px and opens her card', 'cabecalho', async () => {
    await formed('the owner', ownerIdent, 'Você', FORM.person)
    const dropped = new Map<number, boolean>()
    try {
      // Twice each width: what the line gives up depends on the width alone, not on what it showed before.
      for (const [turn, width] of [390, 360, 390, 360].entries()) {
        await size(width)
        await sleep(300)
        if (turn < 2) await photo(`cabecalho-${width}`)
        const got = await headOf()
        const told = `${width}, turn ${turn + 1}: ${JSON.stringify(got)}`
        need(got.count, `the count is not in the line, ${told}`)
        need(got.dropped === (dropped.get(width) ?? got.dropped), `the count comes and goes at one width, ${told}`)
        dropped.set(width, got.dropped)
        need(got.tall === got.other, `the head's height changes with the count, ${told}`)
        if (got.dropped) need(!got.name.cut && got.within, `without the count the owner is not whole, ${told}`)
        else need(got.count.seen && got.count.free, `the count of the members is out of sight or under a button, ${told}`)
        need(got.circle && got.said && got.within, `the circle or "dono:" is out of sight, ${told}`)
        need(got.height >= 43.5 && got.hit, `the owner's target, ${told}`)
        need(['bl-back', 'ch-act'].every(c => got.near.some(b => b.is.split(' ').includes(c))), `the way back and the buttons of the header were not looked at, ${told}`)
        need(got.near.every(b => b.hit), `a neighbour of the owner is covered, ${told}`)
        await tap(ownerIdent, turn === 0 || turn === 3 ? 'circle' : 'name')
        await hers()
        await shut('button')
      }
    } finally { await size(390) }
    return [...dropped].map(([width, gone]) => `at ${width} the count ${gone ? 'gives way' : 'stays'}`).join(', ')
  })

  await step('2c. at 360, an agent that owns a room keeps its icon and square, and only its long name is cut', 'dono-agente', async () => {
    const [name, long] = ['voo-do-dono', 'Agente de nome muito comprido que revisa a casa']
    // A second parked agent and a room of the soul given to it: the room of the other steps is not touched.
    const owner = (await client!.request({ t: 'create', kind: 'soul', cwd: run, name: long, start: true })).slot!.slotId
    await act('channels.create', { name })
    await act('channels.give', { canal: name, to: owner })
    const id = ((await ext('list', {}, 'channels')).channels as Json[]).find(c => c.name === name)!.id as string
    try {
      await openRoom(id, ownerIdent.locator('.ch-oname', { hasText: long }))
      // The engine comes with the house's tree, which may be a notice behind.
      await ownerIdent.locator('.ch-em[data-engine]').waitFor({ timeout: 15_000 })
      await formed('the owner', ownerIdent, long, FORM.agent)
      await size(360)
      await sleep(300)
      await photo('dono-agente-comprido-360')
      const got = await headOf()
      const told = JSON.stringify(got)
      need(got.icon && got.square && got.said, `the icon, the square or "dono:" is out of sight: ${told}`)
      need(got.dropped && got.name.cut && got.name.ellipsis, `the long name is not the thing cut: ${told}`)
      need(got.within, `something goes past the line: ${told}`)
    } finally {
      await size(390)
      await openRoom(channel, said(SAID.agent))
    }
    return `"${long}" cut with an ellipsis, its icon and square whole`
  }, 120_000)

  await step('3a. the name of the soul in a speech opens its card; HTML in the bio is text; the box scrolls inside', 'cartao-alma', async () => {
    await tap(said(SAID.soul), 'name')
    const text = await bodyOf()
    for (const w of [SOUL.name, `soul · ${SOUL.id}`, '🌙', 'nivel', '3']) need(text.includes(w), `"${w}" is not in the card: ${text}`)
    need(await card.locator('.uc-bio').textContent() === HTML_BIO, `the bio: ${await card.locator('.uc-bio').textContent()}`)
    need(await card.locator('.uc-bio *').count() === 0 && await card.locator('img, script, b').count() === 0, 'the bio became elements')
    need(await page.evaluate(() => (window as unknown as { __owned?: number }).__owned) === undefined, 'the bio ran')
    need(await card.locator('.uc-edit').count() === 0, 'the card of another has "Editar"')
    await both('cartao-alma', width => fits(width, 844))
    // A short screen (the keyboard, the phone lying down): the way out stays, the middle scrolls.
    await size(360, 420)
    await sleep(300)
    await photo('cartao-alma-360-baixo')
    await fits(360, 420)
    const scrolled = await card.locator('.uc-body').evaluate(e => { e.scrollTop = 9_999; return e.scrollTop })
    need(scrolled > 0, 'the middle of the box does not scroll')
    await size(390)
    await shut('cancel')
    return 'the soul, its fields, and the markup of its bio as words'
  })

  await step('3b. the circle of the soul among the members opens its card too, with an embedded image drawn', 'cartao-alma-imagem', async () => {
    await act('users.card', { set: { ...CARDS.soul, avatar: CARDS.agent.avatar } })
    await membersBox(true)
    await tap(memberIdent(being.id), 'circle')
    await bodyOf()
    await eventually(() => card.locator('.uc-avatar img').evaluate(e => (e as HTMLImageElement).naturalWidth === 16).catch(() => false), 5_000, 'the image is drawn under the policy of the page')
    await photo('cartao-alma-imagem')
    await shut('button')
    await membersBox(false)
    return 'by the circle, its image drawn'
  })

  await step('3c. the agent has no card: its identity, in a speech and among the members, leads to its conversation', 'agente', async () => {
    for (const where of ['speech', 'members'] as const) {
      if (where === 'members') await membersBox(true)
      await (where === 'speech' ? said(SAID.agent) : memberIdent(slot)).click()
      // The phone has no tabs: the quick look at an agent is its Direto.
      try {
        await page.locator('.bl-direct').waitFor()
        await eventually(async () => await page.locator('.bl-dt').innerText() === PANE_NAME, 10_000, `the Direto of ${PANE_NAME} (from the ${where})`)
        need(await card.count() === 0, `the agent opened a card (from the ${where})`)
        await photo(`agente-direto-${where}`)
      } finally {
        if (await page.locator('.bl-direct').count() > 0) {
          await page.click('.bl-back')
          // The page's own step back in the history is over before the room is opened again.
          await page.waitForFunction(() => (history.state as { bolso?: string } | null)?.bolso !== 'detail')
          await page.click(`.bl-row[data-key="room:${channel}"]`)
          await said(SAID.agent).waitFor()
        }
      }
    }
    return 'no card, the Direto of the agent from both places'
  })

  await step('3d. what the soul is doing is its next speech, waiting for the text: it speaks in that place, or gives up without a mark', 'pensando', async () => {
    const [name, asked, thought, answer] = ['voo-do-pensamento', 'O que eu tenho na quarta?', 'Olhando a agenda de quarta', 'Quarta: dentista às 9h.']
    // A room of its own, so the one of the other steps is left as it was. She speaks last: what waits under it has a header.
    await act('channels.create', { name })
    const id = ((await ext('list', {}, 'channels')).channels as Json[]).find(c => c.name === name)!.id as string
    await ext('say', { channel: id, text: asked }, 'channels')
    const wait = pane.locator(`.ch-msgs > .ch-wait[data-agent="${being.id}"]`)
    const doing = (text: string | null): Promise<void> => act('channels.doing', { canal: name, text })
    /** From the soul saying it to the phone showing it: the house's notice, then the page read again. */
    const think = async (text: string): Promise<number> => {
      const from = Date.now()
      await doing(text)
      await wait.locator('.ch-wait-text', { hasText: text }).waitFor({ timeout: 15_000 })
      return Date.now() - from
    }
    /** How far under the top of the conversation the last of `rows` starts. */
    const top = (rows: string): Promise<number> => pane.locator('.ch-msgs').evaluate((m, rows) => [...m.querySelectorAll(rows)].at(-1)!.getBoundingClientRect().top - m.getBoundingClientRect().top, rows)
    type Watch = { both: number; stop(): void }
    try {
      await membersBox(false)
      await openRoom(id, speech(asked))
      // At every change and every frame: while a speech of the soul is waited for, none of its speeches is newer than the wait.
      await pane.locator('.ch-msgs').evaluate((m, member) => {
        const newest = (): number => Math.max(0, ...[...m.querySelectorAll<HTMLElement>(':scope > .ch-msg:not(.ch-me)')].map(e => Number(e.dataset.seq)))
        let since: number | undefined, on = true
        const watch: Watch = { both: 0, stop: () => { on = false; seen.disconnect() } }
        const look = (): void => {
          const waits = [...m.querySelectorAll<HTMLElement>(':scope > .ch-wait')].filter(e => e.dataset.agent === member).length
          if (waits === 0) { since = undefined; return }
          since ??= newest()
          if (waits > 1 || newest() > since) watch.both++
        }
        const seen = new MutationObserver(look)
        seen.observe(m, { childList: true, subtree: true, characterData: true })
        const frame = (): void => { if (on) { look(); requestAnimationFrame(frame) } }
        frame()
        ;(window as unknown as { __waits: Watch }).__waits = watch
      }, being.id)

      const took = await think(thought)
      await formed('the waiting speech', wait.locator(':scope > .ch-who > .ch-ident'), SOUL.name, FORM.soul)
      need(await pane.locator('.ch-wait.ch-msg, .ch-wait[data-seq], .ch-wait .ch-msg, .ch-wait [data-seq]').count() === 0, 'the waiting speech passes for a speech')
      need(await speech(thought).count() === 0, 'what is being done became a speech')
      await photo('pensando')
      const waited = await top(':scope > .ch-wait')

      await act('channels.say', { canal: name, text: answer })
      await speech(answer).waitFor({ timeout: 15_000 })
      need(await wait.count() === 0, 'the wait stays after the speech')
      await photo('pensando-fala')
      const spoke = await top(':scope > .ch-msg')
      need(Math.abs(spoke - waited) <= 1, `the speech is not born where the wait was: ${waited} and ${spoke}`)

      const drawn = await pane.locator('.ch-msg').count()
      await think('Procurando o endereço')
      await doing(null)
      await wait.waitFor({ state: 'detached', timeout: 15_000 })
      need(await pane.locator('.ch-msg').count() === drawn, `the soul gave up: ${drawn} speeches before, ${await pane.locator('.ch-msg').count()} after`)
      await photo('pensando-desistiu')

      const both = await page.evaluate(() => { const w = (window as unknown as { __waits: Watch }).__waits; w.stop(); return w.both })
      need(both === 0, `a wait and the new speech of the soul together: ${both} time(s)`)
      return `shown ${took} ms after the soul said it; the speech at ${spoke} px, the wait at ${waited} px`
    } finally {
      await doing(null)
      await openRoom(channel, said(SAID.agent))
    }
  }, 120_000)

  /** The drawn corner of an element, in px, against half of its side: a circle reaches it, a square stays under. */
  const shapeOf = (piece: Locator) => piece.evaluate(e => {
    const r = e.getBoundingClientRect()
    const corner = getComputedStyle(e).borderTopLeftRadius
    const radius = corner.endsWith('%') ? parseFloat(corner) / 100 * r.width : parseFloat(corner)
    return { width: r.width, height: r.height, radius, circle: r.width > 0 && Math.abs(r.width - r.height) < 0.5 && radius >= r.width / 2 - 0.5 }
  })

  await step('3e. in the list of chats and at the top of its Direto the agent is a square with the letter and the icon of its CLI; the rooms stay circles', 'lista', async () => {
    const row = page.locator(`.bl-row[data-key="direct:${slot}"]`)
    /** The square of the agent: its size, its letter, and the seal whole on the screen, seen, and off the name. */
    const squared = async (what: string, av: Locator, name: Locator, side: number, width: number): Promise<void> => {
      await av.locator('.aid-seal svg').waitFor()
      const shape = await shapeOf(av)
      const got = await av.evaluate((e, name) => {
        const seal = e.querySelector('.aid-seal')!
        const [s, i, n] = [seal.getBoundingClientRect(), seal.querySelector('svg')!.getBoundingClientRect(), name!.getBoundingClientRect()]
        const at = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)
        return {
          letter: [...e.childNodes].filter(c => c.nodeType === Node.TEXT_NODE).map(c => c.textContent).join(''),
          icon: i.width > 0 && i.height > 0 && seal.checkVisibility({ visibilityProperty: true }) && at !== null && seal.contains(at),
          inside: s.left >= 0 && s.top >= 0 && s.right <= window.innerWidth && s.bottom <= window.innerHeight,
          apart: s.right <= n.left || s.left >= n.right || s.bottom <= n.top || s.top >= n.bottom,
        }
      }, await name.elementHandle())
      const told = `${width}: ${what}: ${JSON.stringify({ ...shape, ...got })}`
      need(!shape.circle && shape.radius < shape.width / 2, `not a square, ${told}`)
      need(Math.abs(shape.width - side) < 0.5 && Math.abs(shape.height - side) < 0.5, `not ${side} px, ${told}`)
      need(got.letter === PANE_NAME[0], `the letter, ${told}`)
      need(got.icon && got.inside && got.apart, `the icon of the CLI, ${told}`)
    }
    try {
      await page.click('.bl-back')
      // The page's own step back in the history is over before the list is used.
      await page.waitForFunction(() => (history.state as { bolso?: string } | null)?.bolso !== 'detail')
      await row.waitFor()
      await both('lista', async width => {
        await row.scrollIntoViewIfNeeded()
        await squared('the row of the agent', row.locator('.bl-av.direct'), row.locator('.bl-rt'), 44, width)
        const rooms = await page.locator('.bl-row[data-kind="room"] .bl-av').all()
        need(rooms.length > 0, `${width}: no room in the list`)
        for (const av of rooms) need(await av.textContent() === '#' && (await shapeOf(av)).circle, `${width}: a room is not a "#" in a circle: ${JSON.stringify(await shapeOf(av))}`)
      })
      await row.click()
      await eventually(async () => await page.locator('.bl-dt').innerText() === PANE_NAME, 10_000, `the Direto of ${PANE_NAME}`)
      await both('direto-topo', width => squared('the top of the Direto', page.locator('.bl-dmark .bl-av.direct'), page.locator('.bl-dt'), 36, width))
    } finally {
      await openRoom(channel, said(SAID.agent))
    }
    return 'a 44 px square in the list, a 36 px one at the top, both with the letter and the icon'
  })

  await step('3f. in the list of choosing someone ("Tirar agente…") the soul is a circle with no icon of a CLI, the agent a square with it', 'escolher', async () => {
    // Of the lists of choosing someone only the members' ones hold a being: "Dar canal" and "Chamar" offer the panes alone.
    const sheet = page.locator('dialog.rr-ask')
    const option = (name: string): Locator => sheet.locator('.rr-ask-o').filter({ has: page.locator('.rr-ask-ol', { hasText: name }) })
    await membersBox(false)
    const before = await pane.locator('.ch-sub').innerText()
    try {
      await pane.locator('.ch-more:visible').first().click()
      await page.locator('#ctx-menu button.rr-mi', { hasText: 'Tirar agente…' }).click()
      await option(SOUL.name).waitFor()
      await option(PANE_NAME).locator('.aid-eng svg').waitFor()
      await both('escolher', async width => {
        for (const [who, name, circle] of [['the soul', SOUL.name, true], ['the agent', PANE_NAME, false]] as const) {
          const row = option(name)
          // The square or circle that is painted: the letter or the emblem, else what the common piece marks as round.
          const painted = row.locator('.aid-letter, .emb-chip')
          const shape = await shapeOf((await painted.count() > 0 ? painted : row.locator('.aid-round')).first())
          const icons = await row.locator('.aid-eng svg:visible').count()
          const box = (await row.boundingBox())!
          const told = `${width}: ${who}: ${JSON.stringify({ ...shape, icons })}`
          need(shape.width > 0 && shape.circle === circle, `the form, ${told}`)
          need(icons === (circle ? 0 : 1), `the icon of a CLI, ${told}`)
          need(box.x >= 0 && box.x + box.width <= width, `out of the screen, ${told}`)
        }
      })
      // Closed with nobody chosen: the room stays as it was.
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'detached' })
      need(await pane.locator('.ch-sub').innerText() === before, `the room changed: ${before}`)
    } finally {
      if (await sheet.count() > 0) await page.keyboard.press('Escape')
    }
    return 'the soul in a circle, the agent in a square with its icon; closed with nobody chosen'
  })

  await step('4. the card of the person opens by the circle and by the name, with no "Editar", and leaves with the room by the way back', 'cartao-pessoa', async () => {
    await membersBox(true)
    await tap(herIdent, 'name')
    await hers()
    await shut('button')
    await membersBox(false)
    await tap(said(SAID.person), 'circle')
    await hers()
    need(await card.locator('.uc-avatar img').count() === 0 && await card.locator('.uc-avatar > svg').count() === 1, 'the address of the avatar was not left as the person')
    await both('cartao-pessoa', width => fits(width, 844))
    await page.evaluate(() => { history.back() })
    await card.waitFor({ state: 'detached' })
    need(strangers.length === 0, `the page asked of strangers: ${strangers.join(' ')}`)
    need(errors.length === 0, `errors of the page: ${errors.join(' | ')}`)
    return 'only to be read, nothing asked of anybody else'
  })

  await step('7. in its room the soul mutes the person and takes her out: the phone says so, she comes back without taking it, and then takes it', 'sala-da-alma', async () => {
    await act('channels.create', { name: HERS })
    const own = ((await ext('list', {}, 'channels')).channels as Json[]).find(c => c.name === HERS)!.id as string
    await act('channels.say', { canal: HERS, text: TALK.soul })
    const barred = pane.locator('.ch-composer-slot .ch-barred')
    const note = barred.locator('.ch-barred-t')
    const take = barred.locator('.ch-barred-take')
    const comeBack = barred.locator('.ch-barred-back')
    const box = pane.locator('.ch-composer-slot textarea.ch-field')
    const mine = pane.locator('.ch-members .ch-mrow.ch-me')
    const row = page.locator(`.bl-row[data-key="room:${own}"]`)
    /** Wherever the phone is: the way back only when it is there. */
    const toList = async (): Promise<void> => {
      const back = page.locator('.bl-back')
      if (await back.isVisible()) await back.click()
      await row.waitFor()
    }
    const enter = async (): Promise<void> => { await row.click(); await speech(TALK.soul).waitFor() }
    /** The header counts `n`, the person among them when she is in. */
    const counts = (n: number): Promise<true> => eventually(async () => (await pane.locator('.ch-sub').innerText()).startsWith(n === 1 ? '1 membro' : `${n} membros`), 15_000, `the header counts ${n}`)
    const heard = (text: string): Promise<true> => eventually(async () => JSON.stringify(await ext('history', { channel: own }, 'channels')).includes(text), 20_000, `the tetherd has "${text}"`)
    /** The header names the owner. */
    const ownedBy = (name: string): Promise<true> => eventually(async () => (await pane.locator('.ch-sub').innerText()).includes('dono:') && (await pane.locator('.ch-sub .ch-oname').innerText()) === name, 15_000, `the header says the owner is ${name}`)
    /** The "dono" tags on the speeches of the conversation. */
    const tags = pane.locator('.ch-msg .ch-who .ch-role', { hasText: /^dono$/ })
    /** What she writes on the phone reaches the tether and the conversation. */
    const say = async (text: string): Promise<void> => {
      await box.fill(text)
      await pane.locator('.ch-composer-slot .ch-send').click()
      await heard(text)
      await speech(text).first().waitFor()
    }
    /**
     * Whole on the screen, nothing of it cut, words of a readable size, and nothing over it; a button answers in 44 px.
     * `scroll`: it lives in a list that scrolls. Measured in one go, again only when it was drawn anew meanwhile.
     */
    const whole = async (what: string, width: number, part: Locator, button: boolean, scroll = false): Promise<void> => {
      const got = await eventually(() => part.evaluate((e, scroll) => {
        if (!e.isConnected) return undefined
        if (scroll) e.scrollIntoView({ block: 'center' })
        const r = e.getBoundingClientRect()
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return {
          left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, tall: window.innerHeight,
          cut: e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1,
          size: parseFloat(getComputedStyle(e).fontSize), hit: at !== null && e.contains(at),
        }
      }, scroll), 5_000, `${what} stays on the page to be measured`)
      const said = `${width}: ${what}: ${JSON.stringify(got)}`
      need(got.left >= 0 && got.top >= 0 && got.right <= width && got.bottom <= got.tall, `out of the screen, ${said}`)
      need(!got.cut && got.hit, `cut or covered, ${said}`)
      need(got.size >= 14, `small to read, ${said}`)
      if (button) need(got.height >= 43.5, `small for a finger, ${said}`)
    }
    /** In the place of the box: the words with the soul's name, the way back and the button that takes the room; both widths, with photos. */
    const told = async (words: string, back: string, shot: string): Promise<void> => {
      await barred.filter({ hasText: words }).waitFor()
      need(await note.innerText() === words, `the words: ${await note.innerText()}`)
      need(await comeBack.innerText() === back, `the way back: ${await comeBack.innerText()}`)
      need(await take.innerText() === 'Tornar-me dono deste canal', `the button: ${await take.innerText()}`)
      need(await box.count() === 0, 'the box is still there')
      await both(shot, async width => {
        await whole('the words', width, note, false)
        await whole('the way back', width, comeBack, true)
        await whole('the button', width, take, true)
      })
    }
    /** Her row in the members' box: the chip, and its own way to take the room, under her identity and never over it. */
    const herRow = async (chip: string, shot: string): Promise<void> => {
      const toggle = pane.locator('.ch-bar [aria-controls^="ch-members-"]')
      if (!await pane.locator('.ch-members').isVisible()) await toggle.click()
      await mine.locator('.ch-ident').waitFor()
      await eventually(async () => (await mine.locator('.ch-nrole').allTextContents()).join().includes(chip), 10_000, `her row says "${chip}"`)
      await both(shot, async width => {
        await whole('the button of her row', width, mine.locator('.ch-take'), true, true)
        // Both of the same drawing of the row.
        const at = await eventually(() => mine.evaluate(e => {
          const ident = e.querySelector('.ch-ident'), button = e.querySelector('.ch-take')
          return e.isConnected && ident && button ? { ident: ident.getBoundingClientRect().bottom, button: button.getBoundingClientRect().top } : undefined
        }), 5_000, 'her row stays on the page to be measured')
        need(at.ident <= at.button + 0.5, `${width}: the button is over the target of her identity: ${JSON.stringify(at)}`)
      })
      await toggle.click()
    }

    /** The tether's own word: whose the room is (the soul's, or hers), and she neither muted nor out of it. */
    const stands = async (owner: 'agent' | 'user', when: string): Promise<void> => {
      const room = ((await ext('list', {}, 'channels')).channels as Json[]).find(c => c.id === own)!
      need(room.owner.kind === owner && (owner === 'user' || room.owner.name === SOUL.name) && room.person === undefined, `${when}: ${JSON.stringify({ owner: room.owner, person: room.person })}`)
    }
    /** She comes back at once, with no dialog, and the room is still the soul's. */
    const returns = async (when: string): Promise<void> => {
      await comeBack.click()
      await box.waitFor()
      await barred.waitFor({ state: 'detached' })
      await counts(2)
      await ownedBy(SOUL.name)
      await stands('agent', when)
    }

    await toList()
    await enter()
    // She never spoke there: the box is there and she already counts, as in the list; speaking is how she comes in.
    await box.waitFor()
    await counts(2)
    await ownedBy(SOUL.name)
    await say(TALK.first)
    await counts(2)

    // From here to the end of the taking the page is never loaded again.
    await page.evaluate(() => { (window as unknown as { __same?: true }).__same = true })

    await act('channels.mute', { canal: HERS, agent: 'user' })
    await told(`${SOUL.name} silenciou você neste canal.`, 'Devolver minha voz', 'calada')
    await counts(2)
    await herRow('sem voz', 'calada-membros')
    need(await tags.count() > 0, 'no speech of the soul is tagged "dono" while the room is its own')

    await returns('after taking her voice back')
    await say(TALK.voice)

    await act('channels.mute', { canal: HERS, agent: 'user' })
    await told(`${SOUL.name} silenciou você neste canal.`, 'Devolver minha voz', 'calada-de-novo')
    await act('channels.unmute', { canal: HERS, agent: 'user' })
    await box.waitFor()
    await barred.waitFor({ state: 'detached' })
    await say(TALK.back)

    await act('channels.remove', { canal: HERS, agent: 'user' })
    await told(`${SOUL.name} tirou você deste canal. Você ainda pode ler.`, 'Voltar ao canal', 'tirada')
    await speech(TALK.first).first().waitFor()
    await counts(1)
    await herRow('fora do canal', 'tirada-membros')
    await act('channels.say', { canal: HERS, text: TALK.after })
    await speech(TALK.after).first().waitFor()

    // The list of chats shows no count of members: it is in the header of the open room alone, read again on the way back in.
    await toList()
    const listed = await row.innerText()
    need(!/membro/i.test(listed), `the row of the list counts the members: ${listed}`)
    await photo('tirada-lista')
    await enter()
    await counts(1)
    await told(`${SOUL.name} tirou você deste canal. Você ainda pode ler.`, 'Voltar ao canal', 'tirada-de-volta')
    // The way back to the list loads nothing again either.
    need(await page.evaluate(() => (window as unknown as { __same?: true }).__same), 'the page was loaded again')

    await returns('after coming back into it')
    await say(TALK.rejoined)
    await photo('voltou')
    // The house allows 120 requests a minute per device; the flight outpaces a person,
    // so let that minute pass before the room is taken, or the last gesture is refused with `limit`.
    await page.waitForTimeout(61_000)

    await act('channels.remove', { canal: HERS, agent: 'user' })
    await told(`${SOUL.name} tirou você deste canal. Você ainda pode ler.`, 'Voltar ao canal', 'tirada-de-novo')

    await take.click()
    await page.locator('dialog.rr-ask [data-choice="take"]').click()
    await box.waitFor()
    await barred.waitFor({ state: 'detached' })
    await counts(2)
    await stands('user', 'after taking it')
    await ownedBy('Você')
    await say(TALK.taken)
    await eventually(async () => await tags.count() === 0, 15_000, 'no speech of the soul is tagged "dono" any more')
    await photo('dona')
    need(errors.length === 0, `errors of the page: ${errors.join(' | ')}`)
    return 'muted, back by her own button and by the soul, removed (reads on, one fewer), back without owning it, then owner again, on the phone'
  }, 280_000)
}

/** A device's leg over Node's WebSocket, in the shape TestDevice drives, with the Origin the relay takes. */
class Leg {
  private readonly inbox: Bytes[] = []
  private readonly ws: WebSocket
  private closed = false
  private readonly open: Promise<void>
  constructor() {
    this.ws = new WebSocket(`${relayUrl}/v1/device`, { protocols: [WS_SUBPROTOCOL], headers: { origin: new URL(pageUrl).origin } } as never)
    this.ws.binaryType = 'arraybuffer'
    this.ws.addEventListener('message', e => { if (e.data instanceof ArrayBuffer) { legRaw.received.push(Buffer.from(e.data.slice(0))); this.inbox.push(new Uint8Array(e.data)) } })
    this.ws.addEventListener('close', () => { this.closed = true })
    this.open = new Promise(done => { this.ws.addEventListener('open', () => done()) })
  }
  async next(ms = 5_000): Promise<ReturnType<typeof decodeOuter>> {
    for (const end = Date.now() + ms; this.inbox.length === 0; await sleep(20)) need(!this.closed && Date.now() < end, 'the leg of the device: nothing came')
    return decodeOuter('device', 'relay', this.inbox.shift()!)
  }
  send(bytes: Bytes): void { void this.open.then(() => { if (!this.closed) { legRaw.sent.push(Buffer.from(bytes)); this.ws.send(bytes) } }) }
  close(): void { this.ws.close() }
}

/** How a text would show in raw bytes: utf-8, utf-16le and base64 (both alphabets) in its three phases, without the characters that depend on the neighbours. */
function formsOf(text: string): { how: string; bytes: Buffer }[] {
  const plain = Buffer.from(text, 'utf8')
  const phases = [0, 1, 2].flatMap(n => {
    const whole = Buffer.concat([Buffer.alloc(n), plain]).toString('base64')
    const kept = whole.slice(Math.ceil(n * 8 / 6), Math.floor((n + plain.length) * 8 / 6))
    return [{ how: `base64, phase ${n}`, bytes: Buffer.from(kept) }, { how: `base64url, phase ${n}`, bytes: Buffer.from(kept.replaceAll('+', '-').replaceAll('/', '_')) }]
  })
  return [{ how: 'utf-8', bytes: plain }, { how: 'utf-16le', bytes: Buffer.from(text, 'utf16le') }, ...phases]
}
const SECRETS = [PERSON.id, CARDS.person.bio, SAID.soul]
/** Which of the texts is in the bytes, and in what form; never the text itself. */
const found = (bytes: Buffer): string[] => SECRETS.flatMap((text, i) => formsOf(text).filter(f => bytes.includes(f.bytes)).map(f => `text ${i + 1} in ${f.how}`))

async function sealedStep(session: () => Promise<DeviceSession>): Promise<void> {
  await step('6. the relay carries the person and her card only sealed', 'cifra', async () => {
    const [{ channel }] = (await ext('list', {}, 'channels')).channels.filter((c: Json) => c.name === ROOM).map((c: Json) => ({ channel: c.id as string }))
    const s = await session()
    const before = legRaw.received.length
    const [card, talk] = [await s.request(OP_CODES['users.card'], {}), await s.request(OP_CODES['channels.page'], { channel })]
    s.leg.close()
    need(card.status === RES_STATUS.ok && talk.status === RES_STATUS.ok, `the readings: ${card.status} and ${talk.status}`)
    // (a) What the device opened has the three, so they did cross the relay.
    const open = Buffer.from(JSON.stringify([card.body, talk.body]))
    for (const [i, text] of SECRETS.entries()) need(open.includes(text), `text ${i + 1} is not in what the device opened`)
    // (b) and (c) The same search on the raw bytes, and on them with each form put in on purpose.
    const clean = (what: string, bytes: Buffer): void => {
      const got = found(bytes)
      need(got.length === 0, `${what} shows ${got.join(', ')}`)
      const half = bytes.length >> 1
      for (const [i, text] of SECRETS.entries()) for (const f of formsOf(text)) {
        const planted = Buffer.concat([bytes.subarray(0, half), f.bytes, bytes.subarray(half)])
        need(found(planted).includes(`text ${i + 1} in ${f.how}`), `the search is blind to text ${i + 1} in ${f.how}, in ${what}`)
      }
    }
    const sizes: string[] = []
    const look = (who: string, raw: Raw): void => {
      for (const way of ['sent', 'received'] as const) {
        const bytes = Buffer.concat(raw[way])
        need(bytes.length > 0, `nothing raw was ${way} by ${who}`)
        clean(`what ${who} ${way}`, bytes)
        sizes.push(`${who} ${way} ${bytes.length} bytes in ${raw[way].length} frames`)
      }
    }
    look('the device', legRaw)
    // (e) Nothing is compressed before it is sealed: what came for the two readings is no smaller than what was opened.
    const came = legRaw.received.slice(before).reduce((n, b) => n + b.length, 0)
    need(came >= open.length, `${came} raw bytes for ${open.length} opened: compressed?`)
    // The phone had the same room and the same card on its screen.
    if (phoneRaw.sent.length + phoneRaw.received.length > 0) look('the phone', phoneRaw)
    else sizes.push('the frames of the phone were not caught')
    // (d) What the relay wrote.
    need(wrote.relay?.includes('relay.listening'), 'the output of the relay was not kept')
    clean('the output of the relay', Buffer.from(wrote.relay ?? ''))
    clean('relay.err', readFileSync(join(run, 'relay.err')))
    return `${sizes.join('; ')}; none has the texts, nor what the relay wrote`
  })
}

async function gateStep(): Promise<void> {
  const relay = { device: () => new Leg(), aud: new URL(relayUrl).host } as unknown as FakeRelay
  const device = await TestDevice.make(relay)
  const session = async (): Promise<DeviceSession> => {
    const s = await device.connect()
    need(!('failed' in s), `the session: ${JSON.stringify(s)}`)
    return s
  }
  const pair = async (): Promise<void> => {
    const begun = await ext('pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Aparelho do portão' })
    await confirm(begun.pairId as string, await sas)
    const first = await done
    need(!('failed' in first), `the pairing: ${JSON.stringify(first)}`)
    await eventually(async () => (await ext('pair.state', { pairId: begun.pairId })).state === 'done', 10_000, 'the pairing is done')
    first.leg.close()
  }
  await within(60_000, 'the pairing of the second device', pair())
  // Before (5), which takes the scope of the channels from this device.
  await sealedStep(session)

  await step('5. the gate: a device writes no card, and without the scope of the channels it reads none', 'portao', async () => {
    let s = await session()
    const card = OP_CODES['users.card']
    const asked = async (what: string, op: number, body: Json, status: number): Promise<Json> => {
      const r = await s.request(op, body)
      need(r.status === status, `${what}: status ${r.status}, not ${status}: ${JSON.stringify(r.body)}`)
      return r.body
    }
    const read = await asked('reading a card', card, {}, RES_STATUS.ok)
    need(read.user.id === PERSON.id && read.card.bio === CARDS.person.bio && !JSON.stringify(read).includes('"seat"'), `the card read: ${JSON.stringify(read)}`)
    const mark = 'gravado de longe'
    await asked('a card in the body of the reading', card, { card: { bio: mark } }, RES_STATUS.badRequest)
    await asked('a request of the next number', card + 1, { card: { bio: mark } }, RES_STATUS.unknownOp)
    await asked('the message of the pipe as the body of the reading', card, { t: 'user-card-set', card: { bio: mark } }, RES_STATUS.badRequest)
    const kept = (await client!.request({ t: 'user-card' })).card as Json
    need(JSON.stringify(kept) === JSON.stringify(CARDS.person), `the card of the person changed: ${JSON.stringify(kept)}`)

    const id = toHex(device.result!.deviceId)
    const { scopes } = ((await ext('device.list')).devices as { id: string; scopes: string[] }[]).find(d => d.id === id)!
    need(scopes.includes('channels'), `the device was born without the scope: ${scopes.join()}`)
    await ext('device.scopes', { device: id, scopes: scopes.filter(x => x !== 'channels') })
    s.leg.close()
    s = await session()
    await asked('a card without the scope', card, {}, RES_STATUS.noScope)
    await asked("another's card without the scope", card, { user: SOUL.id }, RES_STATUS.noScope)
    s.leg.close()
    return `the writes: ${RES_STATUS.badRequest}, ${RES_STATUS.unknownOp}, and the card as it was; without the scope: ${RES_STATUS.noScope}`
  })
}

// ---------- the scene for the person (`--show`) ----------

const GUIDE = { soul: { type: 'soul', id: 'alma-de-prova-0001', name: 'Lia' }, pane: 'Ajudante', first: 'comece-aqui', hers: 'sala-do-soul' }
const GUIDE_CARDS = {
  person: { bio: 'Este é o seu cartão nesta casa de prova.', cidade: 'Recife' },
  soul: { avatar: '🌙', bio: 'Sou a Lia, a alma desta casa de prova.', gosta: 'de salas arrumadas', mora: 'aqui, só para você olhar' },
  agent: { avatar: CARDS.agent.avatar, bio: 'Sou um agente parado, aqui só para fazer companhia.' },
}
/** The whole guide is one speech, to be read from its first line without scrolling. */
const GUIDE_FIRST = 'Casa de prova: aqui ninguém responde. Fale com a gente no #horizontes, no seu tether.'
const GUIDE_LAST = 'Escreva ali: a caixa de texto voltou.'
const GUIDE_TEXT = `${GUIDE_FIRST}

1. Toque no meu círculo ou no meu nome: é o meu cartão.
2. Toque no seu círculo ou em "Você": é o seu cartão, só de leitura.
3. Abra os membros, no alto: são três.
4. Volte à lista pela seta.
5. Entre na #sala-do-soul.
6. Lá eu silenciei você: leia o motivo.
7. Toque em "Tornar-me dono deste canal" e confirme.
8. ${GUIDE_LAST}`
const HERS_LINES = ['Esta sala é minha.', 'Estou arrumando umas coisas, por isso pedi silêncio.', 'Se quiser falar, a sala pode ser sua.']
const MUTED_TEXT = `${GUIDE.soul.name} silenciou você neste canal.`

interface Guide { first: string; hers: string }
async function guideSetUp(): Promise<Guide> {
  const slot = await enterBeing(GUIDE.soul, GUIDE.pane)
  const first = (await ext('create', { name: GUIDE.first }, 'channels')).channel.id as string
  for (const agent of [being.id, slot]) await ext('join', { channel: first, agent }, 'channels')
  // Her own speech first, so there is a "Você" to tap and the guide is what is new.
  await ext('say', { channel: first, text: 'Oi, cheguei.' }, 'channels')
  await act('channels.say', { canal: GUIDE.first, text: GUIDE_TEXT })
  await act('channels.create', { name: GUIDE.hers })
  const hers = ((await ext('list', {}, 'channels')).channels as Json[]).find(c => c.name === GUIDE.hers)!.id as string
  await act('channels.say', { canal: GUIDE.hers, text: HERS_LINES[0]! })
  // Speaking is how she comes in: only a member is muted.
  await ext('say', { channel: hers, text: 'Posso entrar?' }, 'channels')
  for (const text of HERS_LINES.slice(1)) await act('channels.say', { canal: GUIDE.hers, text })
  await act('channels.mute', { canal: GUIDE.hers, agent: 'user' })
  await client!.request({ t: 'user-card-set', card: GUIDE_CARDS.person })
  await act('users.card', { set: GUIDE_CARDS.soul })
  await asAgent('users', 'card', '--set', JSON.stringify(GUIDE_CARDS.agent))
  return { first, hers }
}

/** The hidden run: what the guide tells her to do is there to be done. */
async function guideChecks({ first, hers }: Guide): Promise<void> {
  const pane = page.locator('.bl-rr .ch-pane')
  const card = page.locator('dialog[data-dialog="channels.user-card"]')
  const speech = (text: string): Locator => pane.locator('.ch-msg', { hasText: text }).first()
  const row = (id: string): Locator => page.locator(`.bl-row[data-key="room:${id}"]`)
  /** The circle and the name of who said `text` each open the card that has `words`. */
  const cardOf = async (text: string, words: string[]): Promise<void> => {
    for (const on of ['.ch-round', '.ch-author']) await cardBy(speech(text).locator(`.ch-who > .ch-ident ${on}`), words)
  }
  const cardBy = async (target: Locator, words: string[]): Promise<void> => {
    await target.click()
    await card.locator('.uc-bio').waitFor()
    const got = await card.innerText()
    for (const w of words) need(got.includes(w), `"${w}" is not in the card: ${got}`)
    need(await card.locator('.uc-edit, input, textarea').count() === 0, 'the card has a way to edit')
    await card.locator('.uc-close').click()
    await card.waitFor({ state: 'detached' })
  }

  await step('guia 1. the first room opens with the whole guide in sight, and has both cards and the three members', 'comece-aqui', async () => {
    await row(first).click()
    const whole = speech(GUIDE_FIRST)
    await whole.waitFor()
    // Its first and last line are on the screen at once, as the room opens: nothing is scrolled here.
    await eventually(() => whole.evaluate((e, ends) => {
      const list = e.closest('.ch-msgs')!.getBoundingClientRect()
      return ends.every(text => [...e.querySelectorAll('p, li')].some(line => {
        const r = line.getBoundingClientRect()
        return line.textContent!.includes(text) && r.top >= Math.max(0, list.top) && r.bottom <= Math.min(window.innerHeight, list.bottom)
      }))
    }, [GUIDE_FIRST, GUIDE_LAST]), 10_000, 'the first and the last line of the guide are in sight')
    await photo('comece-aqui')
    await cardOf(GUIDE_FIRST, [GUIDE.soul.name, GUIDE_CARDS.soul.bio])
    await cardOf('Oi, cheguei.', ['Você', GUIDE_CARDS.person.bio])
    await pane.locator('.ch-bar [aria-controls^="ch-members-"]').click()
    await eventually(async () => await pane.locator('.ch-members .ch-mrow').count() === 3, 10_000, 'the three members')
    await photo('comece-aqui-membros')
    await pane.locator('.ch-bar [aria-controls^="ch-members-"]').click()
    await page.click('.bl-back')
    return 'the whole guide in sight, both cards by the circle and by the name, three members'
  })

  await step('guia 2. in the soul\'s room she is muted, takes the room and writes', 'sala-do-soul', async () => {
    const box = pane.locator('.ch-composer-slot textarea.ch-field')
    const barred = pane.locator('.ch-composer-slot .ch-barred')
    const owner = (name: string): Promise<true> => eventually(async () => (await pane.locator('.ch-sub .ch-oname').innerText()) === name, 15_000, `the header says the owner is ${name}`)
    await row(hers).click()
    for (const text of HERS_LINES) await speech(text).waitFor()
    await owner(GUIDE.soul.name)
    await barred.filter({ hasText: MUTED_TEXT }).waitFor()
    need(await box.count() === 0, 'the box is there')
    await photo('sala-do-soul')
    await barred.locator('.ch-barred-take').click()
    await page.locator('dialog.rr-ask [data-choice="take"]').click()
    await box.waitFor()
    await owner('Você')
    await box.fill('Agora a sala é minha.')
    await pane.locator('.ch-composer-slot .ch-send').click()
    await eventually(async () => JSON.stringify(await ext('history', { channel: hers }, 'channels')).includes('Agora a sala é minha.'), 20_000, 'the tetherd has her speech')
    await speech('Agora a sala é minha.').waitFor()
    await photo('sala-do-soul-dona')
    await page.click('.bl-back')
    return 'muted, the reason, owner, and her speech arrived'
  })

  await step('guia 3. locked, "Destrancar" brings the chats back', 'destrancar', async () => {
    await page.click('.bl-lock')
    await page.waitForSelector('[data-panel="lock"] #unlock')
    await photo('trancado')
    await unlocked()
    need(errors.length === 0, `errors of the page: ${errors.join(' | ')}`)
    need(strangers.length === 0, `the page asked of strangers: ${strangers.join(' ')}`)
    return 'the virtual authenticator answered'
  })
}

/** Puts the ready window on the screen and waits for her to close it; with `--off-screen`, checks it and closes it itself. */
async function handOver(): Promise<void> {
  const app = electronApp!
  const gone = new Promise<void>(done => { if (app.exitCode !== null) done(); else app.once('exit', () => done()) })
  const shown = new Promise<Json>(done => app.on('message', (m: Json) => { if (m.shown) done(m) }))
  app.send({ show: true })
  const how = await within(PREP_MS, 'the window on the screen', shown)
  console.log(`Pronto: a janela está na tela. (${Math.round((Date.now() - began) / 1000)} s)`)
  if (!OFF_SCREEN) return gone
  await step('janela. the real window is shown, at the list of chats, and closing it ends the browser', 'janela', async () => {
    need(how.outside === true && how.visible === true && how.focused === false, `how the window stands: ${JSON.stringify(how)}`)
    await page.locator('#app[data-view="home"] .bl[data-link="live"] .bl-row').first().waitFor()
    await photo('janela')
    app.send({ close: true })
    await within(15_000, 'the browser ends when its window is closed', gone)
    return `content ${JSON.stringify(how.content)}, beyond every monitor, no focus`
  })
}

async function show(): Promise<void> {
  const guide = await within(3 * PREP_MS, 'the two rooms', guideSetUp())
  await within(4 * PREP_MS, 'the house at the relay', openHouse())
  await within(6 * PREP_MS, 'the phone', openPhone())
  for (const id of [guide.first, guide.hers]) await page.locator(`.bl-row[data-key="room:${id}"]`).waitFor({ timeout: PREP_MS })
  if (VISIBLE) await handOver()
  else await guideChecks(guide)
}

// ---------- the end ----------

async function land(): Promise<void> {
  const sayWhy = (what: string) => (e: unknown): void => console.log(`cleanup: ${what}: ${(e as Error).message}`)
  // The portal is the tetherd's child and leaves with it: only looked at, never ended here.
  const portals = await findProcesses({ name: 'node.exe', cmdIncludes: join(root, 'src', 'remoted', 'main.ts') })
  await browser?.close().catch(() => {})
  if (client && daemon && daemon.exitCode === null) {
    const gone = new Promise<void>(done => daemon!.once('exit', () => done()))
    await within(10_000, 'remote.off', ext('remote.off')).catch(sayWhy('remote'))
    await client.request({ t: 'shutdown' }).catch(() => {})
    await Promise.race([gone, sleep(20_000)])
  }
  client?.close()
  for (const { what, owned } of mine) await killOwned(owned, { tree: true }).catch(sayWhy(what))
  await killTestPtyd(home).catch(sayWhy('tether-ptyd'))
  // The hosts of terminals and of processes outlive their tetherd by design.
  for (const name of ['tether-procd.exe', 'tether-ptyd.exe']) {
    for (const p of await findProcesses({ name, cmdIncludes: home })) await killOwned(p, { tree: true }).catch(sayWhy(name))
  }
  await sleep(1_000)
  const left = new Set<string>()
  for (const { what, owned } of [...mine, ...portals.map(owned => ({ what: 'portal', owned }))]) if (await stillOurs(owned)) left.add(`${what} ${owned.pid}`)
  for (const name of ['node.exe', 'electron.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe', 'tether-soul.exe']) {
    for (const cmdIncludes of [home, run]) for (const p of await findProcesses({ name, cmdIncludes })) left.add(`${p.name} ${p.pid}`)
  }
  console.log(`processes left of this run: ${left.size ? [...left].join(', ') : 'none'}; photos: ${run}; home kept: ${home}`)
}

try {
  writeFileSync(join(home, 'settings.json'), `${JSON.stringify({
    extensions: { enabled: ['soul', 'channels', 'remote'], disabled: ['web-bridge', 'browser', 'for-agents', 'skills'], channels: { moderatorName: PERSON.name } },
  }, null, 2)}\n`)
  console.log(`bench: ${run}`)
  const { being: made, keyPath } = await new BeingRegistry(home, m => console.log(m)).add('voo', { desks: 'all', house: 'yes' })
  being = { id: made.id, keyPath }
  await startTetherd()
  if (SHOW) {
    // Ctrl+C, the console closed or 3 hours: the same landing as the window closed.
    let ceiling: ReturnType<typeof setTimeout> | undefined
    const stopped = new Promise<void>(done => {
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, () => done())
      ceiling = setTimeout(done, 3 * 3600 * 1000)
    })
    try { await Promise.race([show(), stopped]) } finally { clearTimeout(ceiling) }
  } else {
    const room = await within(120_000, 'the room', setUp())
    await within(180_000, 'the house at the relay', openHouse())
    await within(6 * PREP_MS, 'the phone', openPhone())
    await phoneSteps(room)
    await gateStep()
  }
} catch (e) {
  failures++
  console.log(`FAIL the bench: ${e instanceof Error ? e.stack : String(e)}`)
  if (browser) await photo('bancada-falhou').catch(() => {})
} finally {
  await land()
}
console.log(failures ? `${failures} failed` : 'all passed')
process.exit(failures ? 1 : 0)
