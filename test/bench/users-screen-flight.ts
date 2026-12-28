// Bench flight of the users on the screen: `node test/bench/users-screen-flight.ts`, after `npm run app:build` (it builds nothing).
// The app of this worktree, with a tetherd of its own on a home, a run folder and a pipe of its own, the window HIDDEN: a room with
// the person, a being that says it is a soul and the parked agent of a pane; the three speak and write their cards, and the screen
// shows who each one is. Each step leaves a photo in the run folder (C:/atrium/.tmp/users-bench/<time>).
// `--show`: the window visible, the room set up, and no steps: it stays until the person closes it.
// The key of the being goes from its private file straight into the header, and is never printed. It ends only the processes it
// started, by identity, and says whether one is left; the folders stay.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath, BEING_IDENTITY } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { killElectron } from '../e2e/electron.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { askAgent, parkedAgent } from './users-flight-card.ts'

type Json = Record<string, any>
type Hooks = { connection(): { pid: number } | undefined; ext: { channels: { open(id: string, name: string): unknown } } }
declare const window: { __tether: Hooks; tether: { setTheme(setting: string): void } }

const show = process.argv.includes('--show')
const root = resolve(import.meta.dirname, '..', '..')
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
if (!existsSync(mainPath)) {
  console.error(`the app is not built: run "npm run app:build" in ${root} first`)
  process.exit(2)
}

// Nothing of the pane this runs in reaches a child.
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

// The bench folders live in the scratch folder of the checkout this worktree hangs from (<checkout>/.tmp/wt/<name>).
const run = join(resolve(root, '..', '..', 'users-bench'), new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(run, { recursive: true })
// The home is a test one (under the temp folder): the app and the end of its hosts refuse any other.
const home = tempHome()
const pipe = uniquePipe(home)

const PERSON = { id: userInfo().username, name: 'Pessoa do Voo' }
const SOUL = { type: 'soul', id: 'alma-do-voo-0001', name: 'Alma do Voo' }
const PANE_NAME = 'Parado'
const SAID = { person: 'Bom dia, sala.', soul: 'Bom dia da alma.', agent: 'Bom dia do painel.' }
const HTML_BIO = 'Sou a alma. <b>negrito</b> <img src="x" onerror="window.__owned=1"> <script>window.__owned=1</script>'
const CARDS = {
  person: { bio: 'Sou a pessoa do voo.', cidade: 'Recife', idade: 40 },
  soul: { avatar: '🌙', bio: HTML_BIO, nivel: 3 },
  agent: { avatar: 'P', bio: 'Sou o agente parado.', ocupado: false },
}

function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what) }
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`deadline of ${ms / 1000} s: ${what}`)), ms) })])
  } finally { clearTimeout(timer) }
}
const short = (id: string): string => (id.length > 20 ? `${id.slice(0, 8)}…` : id)

let app: ElectronApplication | undefined
let page: Page
let client: DaemonClient | undefined
let daemon: Owned | undefined
let failures = 0
let photos = 0

const photo = async (name: string): Promise<void> => { await page.screenshot({ path: join(run, `${++photos}-${name}.png`) }) }
/** One step, one line, one photo (of the failure too). */
async function step(name: string, shot: string, body: () => Promise<string>): Promise<void> {
  try { console.log(`PASS ${name}: ${await within(60_000, name, body())}`) } catch (e) {
    failures++
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`)
    await photo(`${shot}-falhou`).catch(() => {})
    // The next step starts with no box open.
    await page.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) (d as HTMLDialogElement).close() }).catch(() => {})
  }
}

// ---------- the being, as an MCP client ----------

let being: { id: string; keyPath: string; session?: string }
let url = ''
let seq = 0
async function rpc(method: string, params: Json): Promise<Json> {
  const r = await fetch(`${url}/mcp/${being.id}`, {
    method: 'POST', signal: AbortSignal.timeout(20_000),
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
/** A function of the tether, run by the being: its data. */
async function act(id: string, input: Json): Promise<Json> {
  const r = await rpc('tools/call', { name: 'run', arguments: { id, input } })
  need(r.isError !== true, `${id}: ${JSON.stringify(r.content)}`)
  return r.structuredContent.output.data as Json
}

// ---------- the bench ----------

async function openApp(): Promise<void> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  Object.assign(env, {
    TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_NO_SHORTCUT_HEAL: '1', TETHER_SOUL_CMD: parkedAgent(run),
    ...(show ? {} : { TETHER_E2E_HIDDEN: '1' }),
  })
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron') as string, args: [mainPath], cwd: run, env })
  page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 60_000 })
  client = await DaemonClient.open(pipe, 'app', { home })
  daemon = await claim(client.hello.pid, { cmdIncludes: daemonMain, what: 'bench tetherd' })
}

interface Room { channel: string; slot: string }
async function setUp(): Promise<Room> {
  for (let i = 0; !existsSync(beingEndpointPath(home)); i++) { need(i < 200, 'the beings are not served'); await sleep(100) }
  url = (JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }).url
  need(url.startsWith('http://localhost:'), `the entry is not on localhost: ${url}`)
  await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'users-screen-flight', version: '1' }, capabilities: { experimental: { [BEING_IDENTITY]: SOUL } } })
  const slot = (await client!.request({ t: 'create', kind: 'soul', cwd: run, name: PANE_NAME, start: true })).slot!.slotId
  const ask = async (name: string, args: Json): Promise<Json> => (await client!.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
  const channel = (await ask('create', { name: 'voo-tela' })).channel.id as string
  for (const agent of [being.id, slot]) await ask('join', { channel, agent })
  await ask('say', { channel, text: SAID.person })
  await act('channels.say', { canal: 'voo-tela', text: SAID.soul })
  const asAgent = async (...args: string[]): Promise<void> => {
    const r = await askAgent(run, args)
    need(r.status === 0, `the agent's ${args.slice(0, 2).join(' ')} left with ${r.status}: ${r.stderr}`)
  }
  await asAgent('channels', 'say', 'voo-tela', SAID.agent)
  await client!.request({ t: 'user-card-set', card: CARDS.person })
  await act('users.card', { set: CARDS.soul })
  await asAgent('users', 'card', '--set', JSON.stringify(CARDS.agent))
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
  await page.evaluate(id => { void window.__tether.ext.channels.open(id, 'voo-tela') }, channel)
  await page.locator(`.ch-pane[data-channel="${channel}"]`).waitFor()
  return { channel, slot }
}

// ---------- the screen ----------

async function steps({ channel, slot }: Room): Promise<void> {
  const pane = page.locator(`.ch-pane[data-channel="${channel}"]`)
  const card = page.locator('dialog[data-dialog="channels.user-card"]')
  const speech = (body: string): Locator => pane.locator('.ch-msg', { hasText: body })
  const three = [
    { said: SAID.person, name: 'Você', type: 'humano', id: PERSON.id },
    { said: SAID.soul, name: SOUL.name, type: 'soul', id: SOUL.id },
    { said: SAID.agent, name: PANE_NAME, type: 'agente', id: slot },
  ]
  const tagOf = (u: { type: string; id: string }): string => `${u.type} · ${short(u.id)}`
  const bodyOf = async (): Promise<string> => { await card.locator('.uc-bio').waitFor(); return card.innerText() }
  const shut = async (): Promise<void> => { await page.keyboard.press('Escape'); await card.waitFor({ state: 'detached' }) }

  await step('1. the three speeches say the type, the id and the name', 'falas', async () => {
    const seen: string[] = []
    for (const u of three) {
      const who = speech(u.said).locator('.ch-who')
      await who.waitFor()
      const [name, tag, title] = [await who.locator('.ch-author').innerText(), await who.locator('.ch-uid').innerText(), await who.locator('.ch-uid').getAttribute('title')]
      need(name === u.name && tag === tagOf(u) && title === u.id, `"${u.said}": ${JSON.stringify({ name, tag, title })}`)
      const frame = await who.locator('.ch-author').evaluate(e => { const s = getComputedStyle(e); return `${s.borderTopWidth} ${s.backgroundColor}` })
      need(frame === '0px rgba(0, 0, 0, 0)', `the name "${name}" is in a frame: ${frame}`)
      seen.push(`${name} ${tag}`)
    }
    await photo('falas')
    return seen.join(' | ')
  })

  await step('2. the members show the three side by side, and the count has the person', 'membros', async () => {
    const rows = pane.locator('.ch-members .ch-mrow')
    // A narrow pane starts with its members closed.
    if (!await pane.locator('.ch-members').isVisible()) await pane.locator('.ch-bar [data-id="channels.members"]').click()
    // Her identity comes in a request of its own.
    await pane.locator('.ch-mrow.ch-me .ch-uid').waitFor()
    need(await rows.count() === 3, `${await rows.count()} rows`)
    const tags = await rows.locator('.ch-uid').allInnerTexts()
    for (const u of three) need(tags.includes(tagOf(u)), `${tagOf(u)} is not in ${JSON.stringify(tags)}`)
    const sub = await pane.locator('.ch-sub').innerText()
    need(sub.startsWith('3 membros'), `the header: ${sub}`)
    await photo('membros')
    return `${tags.join(' | ')}; ${sub}`
  })

  await step('3a. a click on the name of the soul opens its card, and HTML in the bio is text (step 5)', 'cartao-alma', async () => {
    await speech(SAID.soul).locator('.ch-author').click()
    const text = await bodyOf()
    for (const w of [SOUL.name, `soul · ${SOUL.id}`, '🌙', 'nivel', '3']) need(text.includes(w), `"${w}" is not in the card: ${text}`)
    need(await card.locator('.uc-bio').textContent() === HTML_BIO, `the bio: ${await card.locator('.uc-bio').textContent()}`)
    need(await card.locator('.uc-bio *').count() === 0 && await card.locator('img, script, b').count() === 0, 'the bio became elements')
    need(await page.evaluate(() => (window as unknown as { __owned?: number }).__owned) === undefined, 'the bio ran')
    need(await card.locator('.uc-edit').count() === 0, 'the card of another has "Editar"')
    await photo('cartao-alma-html-como-texto')
    const theme = (scheme: string): Promise<unknown> => page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
    const was = await page.evaluate(() => document.documentElement.dataset.theme!)
    await page.evaluate(() => window.tether.setTheme('light'))
    await theme('light')
    await photo('cartao-tema-claro')
    await page.evaluate(s => window.tether.setTheme(s), was)
    await theme(was)
    await shut()
    return 'the soul, its fields, and the markup of its bio as words'
  })

  await step('3b. the card of the agent opens by its tag and by the first row of the menu of its name', 'cartao-agente', async () => {
    const who = speech(SAID.agent).locator('.ch-who')
    await who.locator('.ch-uid').click()
    const text = await bodyOf()
    for (const w of [PANE_NAME, `agente · ${slot}`, 'Dono', PERSON.id, CARDS.agent.bio, 'ocupado', 'false']) need(text.includes(w), `"${w}" is not in the card: ${text}`)
    await photo('cartao-agente')
    await shut()
    await who.locator('.ch-author').click({ button: 'right' })
    const first = page.locator('#ctx-menu > li[data-row-id]:not(.ctx-strip):not([data-row-id="menu.quick-actions"])').first()
    await first.waitFor()
    need(await first.getAttribute('data-row-id') === 'channels.user-card', `the first row: ${await first.innerText()}`)
    await photo('menu-do-nome')
    await first.click()
    await bodyOf()
    await shut()
    return 'by the tag and by the menu'
  })

  await step('4. the person edits her card on the screen, and the being reads the new one', 'edicao', async () => {
    await speech(SAID.person).locator('.ch-author').click()
    await bodyOf()
    await photo('cartao-pessoa')
    await card.locator('.uc-edit').click()
    // Noise, bigger than a card takes: it has to be reduced to fit.
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 900; c.height = 600
      const g = c.getContext('2d')!
      const d = g.createImageData(c.width, c.height)
      for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256)
      g.putImageData(d, 0, 0)
      return c.toDataURL('image/png').split(',')[1]!
    })
    await card.locator('input[type="file"]').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await card.locator('.uc-avatar img').waitFor()
    await card.locator('textarea[name="bio"]').fill('Escrevi pela tela.')
    await card.locator('.uc-field').nth(1).locator('.uc-v').fill('41')
    // A name twice is refused beside its field, and nothing is lost.
    await card.locator('.uc-add').click()
    await card.locator('.uc-k').last().fill('cidade')
    await card.locator('.uc-v').last().fill('azul')
    await card.locator('.uc-save').click()
    await card.locator('.uc-field').last().locator('.uc-error').waitFor()
    await photo('edicao-recusa')
    await card.locator('.uc-k').last().fill('cor')
    await photo('edicao')
    await card.locator('.uc-save').click()
    await card.locator('.uc-edit').waitFor()
    await photo('cartao-pessoa-novo')
    await shut()
    const got = (await act('users.card', { user: PERSON.id })).card as Json
    const { avatar, ...rest } = got
    // A being is told an embedded image by its type and size; the image itself is what the person reads.
    need(/^\[imagem embutida image\/(webp|png), \d+ KB\]$/.test(avatar), `the avatar the being read: ${String(avatar).slice(0, 60)}`)
    const kept = String((await client!.request({ t: 'user-card' })).card!.avatar)
    need(/^data:image\/(webp|png);base64,/.test(kept) && kept.length <= 48 * 1024, `the avatar kept: ${kept.slice(0, 40)}, ${kept.length} characters`)
    need(JSON.stringify(rest) === JSON.stringify({ ...CARDS.person, bio: 'Escrevi pela tela.', idade: 41, cor: 'azul' }), `the being read ${JSON.stringify(rest)}`)
    return `the being read ${JSON.stringify(rest)} and ${avatar}`
  })
}

// ---------- the end ----------

async function land(): Promise<void> {
  const sayWhy = (what: string) => (e: unknown): void => console.log(`cleanup: ${what}: ${(e as Error).message}`)
  if (app && app.process().exitCode === null) await killElectron(app, root).catch(sayWhy('app'))
  client?.close()
  if (daemon) await killOwned(daemon, { tree: true }).catch(sayWhy('tetherd'))
  await killTestPtyd(home).catch(sayWhy('tether-ptyd'))
  // The hosts of terminals and of processes outlive their tetherd by design, and a tetherd the app started before a failure too.
  for (const name of ['tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe']) {
    for (const p of await findProcesses({ name, cmdIncludes: home })) await killOwned(p, { tree: true }).catch(sayWhy(name))
  }
  await sleep(1_000)
  const left = new Set<string>()
  for (const name of ['node.exe', 'electron.exe', 'tetherd.exe', 'tether-procd.exe', 'tether-ptyd.exe', 'tether-soul.exe']) {
    for (const cmdIncludes of [home, run]) for (const p of await findProcesses({ name, cmdIncludes })) left.add(`${p.name} ${p.pid}`)
  }
  console.log(`processes left of this run: ${left.size ? [...left].join(', ') : 'none'}; photos: ${run}; home kept: ${home}`)
}

try {
  writeFileSync(join(home, 'settings.json'), `${JSON.stringify({
    trayNoticeShown: true,
    extensions: { enabled: ['soul', 'channels'], disabled: ['web-bridge', 'browser', 'for-agents', 'skills'], channels: { moderatorName: PERSON.name, sendDelay: '0' } },
  }, null, 2)}\n`)
  console.log(`bench: ${run}`)
  const { being: made, keyPath } = await new BeingRegistry(home, m => console.log(m)).add('voo', { desks: 'all', house: 'yes' })
  being = { id: made.id, keyPath }
  await within(120_000, 'the app', openApp())
  const room = await within(120_000, 'the room', setUp())
  if (show) {
    console.log('the room is on the screen; close the window to end')
    const process_ = app!.process()
    if (process_.exitCode === null) await new Promise<void>(done => { process_.once('exit', () => done()); app!.once('close', () => done()) })
  } else await steps(room)
} catch (e) {
  failures++
  console.log(`FAIL the bench: ${e instanceof Error ? e.stack : String(e)}`)
} finally {
  await land()
}
console.log(failures ? `${failures} failed` : show ? 'closed' : 'all passed')
process.exit(failures ? 1 : 0)
