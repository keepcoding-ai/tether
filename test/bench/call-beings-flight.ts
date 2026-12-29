// Bench flight of calling a being from the box: `node test/bench/call-beings-flight.ts [--out <folder>]`, after `npm run app:build`.
// The app of this worktree, with a tetherd of its own on a home, a run folder and a pipe of its own, the window HIDDEN: two lab
// beings that say they are souls (Luz is connected, Noite connected once and left) and the parked agent of a pane. The person calls
// the three from "Chamar para #canal", Noite comes back and reads what it missed, and "Dar canal" gives a channel to a being.
// Each step leaves a photo in the run folder. The beings' keys go from their private files straight into the client, never printed.
// It ends only the processes it started, by identity, and says whether one is left; the folders stay.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { CMD } from '../../extensions/channels/manifest.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingEndpointPath } from '../../src/daemon/beings/server.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { killElectron } from '../e2e/electron.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { parkedAgent } from './users-flight-card.ts'

type Json = Record<string, any>
type Hooks = { connection(): { pid: number } | undefined; ext: { channels: { open(id: string, name: string): unknown; run(id: string, arg?: unknown): void } } }
declare const window: { __tether: Hooks }
interface Client { start(): Promise<unknown>; stop(): void }
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as {
  BeingClient: new (o: Json) => Client; fileCursorStore(path: string): unknown
}

const root = resolve(import.meta.dirname, '..', '..')
const mainPath = join(root, 'app', 'dist', 'main.cjs')
if (!existsSync(mainPath)) { console.error(`the app is not built: run "npm run app:build" in ${root} first`); process.exit(2) }
const { values } = parseArgs({ options: { out: { type: 'string' } } })
// Nothing of the pane this runs in reaches a child.
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

const run = join(resolve(values.out ?? join(root, '..', '..', 'call-beings-bench')), new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(run, { recursive: true })
const home = tempHome()
const pipe = uniquePipe(home)
const PANE_NAME = 'Parado'
const MISSED = 'Isto foi dito enquanto a Noite estava fora.'

function need(ok: unknown, what: string): asserts ok { if (!ok) throw new Error(what) }
async function eventually<T>(what: string, f: () => T | undefined | false | Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const v = await f()
    if (v) return v
    need(Date.now() < end, `deadline of ${ms / 1000} s: ${what}`)
  }
}

let app: ElectronApplication | undefined
let page: Page
let client: DaemonClient | undefined
let daemon: Owned | undefined
let failures = 0
let photos = 0
const photo = async (name: string): Promise<void> => {
  // A box fades in.
  await sleep(400)
  await page.screenshot({ path: join(run, `${++photos}-${name}.png`) })
}
async function step(name: string, body: () => Promise<string>): Promise<void> {
  try { console.log(`PASS ${name}: ${await body()}`) } catch (e) {
    failures++
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`)
    await photo('falhou').catch(() => {})
    await page.keyboard.press('Escape').catch(() => {})
  }
}

// ---------- the beings ----------

/** `connect`: a new client of the same being, from the cursor the last one kept (a stopped client does not start again). */
interface Lab { id: string; heard: Json[]; client: Client; connect(): Client }
const labs: Lab[] = []
async function lab(registry: BeingRegistry, name: string): Promise<Lab> {
  const { being, keyPath } = await registry.add(name)
  const heard: Json[] = []
  const connect = (): Client => new BeingClient({
    endpointFile: beingEndpointPath(home), keyFile: keyPath, cursorStore: fileCursorStore(join(run, `${being.id}.cursor`)),
    identity: { type: 'soul', id: `lab-${name.toLowerCase()}`, name }, onEvent: async (e: Json) => { heard.push(e) },
  })
  const made: Lab = { id: being.id, heard, connect, client: connect() }
  labs.push(made)
  return made
}

// ---------- the flight ----------

const ask = async (name: string, args: Json = {}): Promise<Json> => (await client!.request({ t: 'ext-request', ext: 'channels', name, args })).result as Json
const onlineOf = async (id: string): Promise<boolean> => (await ask('beings')).beings.find((b: Json) => b.id === id)?.online
const box = () => page.locator('dialog.picker[open]')
interface Row { group: string; label: string; detail: string; circle: boolean }
/** The rows of the open box, each under its heading. */
const rows = (): Promise<Row[]> => box().evaluate(d => {
  let group = ''
  return [...d.querySelectorAll('.pk-group, .pk-item')].flatMap(e => {
    if (e.classList.contains('pk-group')) { group = e.textContent!.trim(); return [] }
    const face = e.querySelector('.pk-icon')
    return [{ group, label: e.querySelector('.pk-label')?.textContent ?? '', detail: e.querySelector('.pk-detail')?.textContent ?? '', circle: !!face && getComputedStyle(face).borderRadius === '50%' }]
  })
})
const open = async (command: string, channel: string, title: string): Promise<void> => {
  await page.evaluate(([id, ch]) => window.__tether.ext.channels.run(id!, { channel: ch }), [command, channel])
  await box().getByText(title, { exact: true }).waitFor()
}
const rowsWith = (what: string, ok: (r: Row[]) => boolean): Promise<Row[]> => eventually(what, async () => { const r = await rows(); return ok(r) && r })
const item = (label: string) => box().locator('.pk-item', { hasText: label })
const closed = (): Promise<void> => box().waitFor({ state: 'detached' })

try {
  writeFileSync(join(home, 'settings.json'), `${JSON.stringify({
    trayNoticeShown: true,
    extensions: { enabled: ['soul', 'channels'], disabled: ['web-bridge', 'browser', 'for-agents', 'skills'], channels: { sendDelay: '0' } },
  }, null, 2)}\n`)
  console.log(`bench: ${run}`)
  const registry = new BeingRegistry(home, m => console.log(m))
  const luz = await lab(registry, 'Luz'), noite = await lab(registry, 'Noite')

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_NO_SHORTCUT_HEAL: '1', TETHER_SOUL_CMD: parkedAgent(run), TETHER_E2E_HIDDEN: '1' })
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron') as string, args: [mainPath], cwd: run, env })
  page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => { failures++; console.error(`renderer error: ${e.stack}`) })
  await page.waitForSelector('#conn.on', { timeout: 60_000 })
  client = await DaemonClient.open(pipe, 'app', { home })
  daemon = await claim(client.hello.pid, { cmdIncludes: join(root, 'src', 'daemon', 'main.ts'), what: 'bench tetherd' })
  await eventually('the beings are served', () => existsSync(beingEndpointPath(home)))
  void luz.client.start()
  void noite.client.start()
  await eventually('both beings online', async () => await onlineOf(luz.id) && await onlineOf(noite.id))
  // Noite's client keeps the place where it stopped, as a being that goes to sleep.
  await eventually('the cursor of Noite', () => existsSync(join(run, `${noite.id}.cursor`)))
  noite.client.stop()
  await eventually('Noite away', async () => await onlineOf(noite.id) === false)
  const slot = (await client.request({ t: 'create', kind: 'soul', cwd: run, name: PANE_NAME, start: true })).slot!.slotId
  const channel = (await ask('create', { name: 'obra' })).channel.id as string
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
  await page.evaluate(id => { void window.__tether.ext.channels.open(id, 'obra') }, channel)
  await page.locator(`.ch-pane[data-channel="${channel}"]`).waitFor()

  await step('1. "Chamar para #obra" has the souls in a group of their own, in a circle, with the state', async () => {
    await open(CMD.join, channel, 'Chamar para #obra')
    const all = await rowsWith('the rows', r => r.length >= 3)
    await photo('caixa-de-chamar')
    const souls = all.filter(r => r.group === 'Almas')
    need(JSON.stringify(souls.map(r => [r.label, r.detail, r.circle])) === JSON.stringify([['Luz', 'no ar', true], ['Noite', 'fora do ar', true]]), JSON.stringify(all))
    need(all.some(r => r.label.startsWith(PANE_NAME) && r.group !== 'Almas' && !r.circle), `the agent: ${JSON.stringify(all)}`)
    return JSON.stringify(all)
  })
  await step('2. the search finds a soul by its name', async () => {
    await box().locator('input').fill('noi')
    const found = await rowsWith('only Noite', r => r.length === 1)
    need(found[0]!.label === 'Noite', JSON.stringify(found))
    await photo('busca')
    await box().locator('input').fill('')
    await rowsWith('all again', r => r.length >= 3)
    return found[0]!.label
  })
  await step('3. two souls, one away, and an agent in one confirmation: the three are members, the souls as soul', async () => {
    for (const label of ['Luz', 'Noite', PANE_NAME]) await item(label).click()
    await photo('marcados')
    await box().locator('.pk-confirm').click()
    await closed()
    const members = await eventually('three members', async () => { const m = (await ask('members', { channel, agents: true })).members as Json[]; return m.length === 3 && m })
    const types = Object.fromEntries(members.map(m => [m.id, m.type]))
    need(types[luz.id] === 'soul' && types[noite.id] === 'soul' && types[slot] === 'agent', JSON.stringify(types))
    return JSON.stringify(types)
  })
  await step('4. "Membros de #obra" shows the souls, and who is in is no longer offered', async () => {
    await open(CMD.members, channel, 'Membros de #obra')
    const inside = await rowsWith('the members', r => r.length === 3)
    need(inside.filter(r => r.circle).map(r => r.label).join() === 'Luz,Noite', JSON.stringify(inside))
    need(inside.map(r => r.detail).slice(0, 2).join() === 'no ar,fora do ar', JSON.stringify(inside))
    await photo('membros')
    await page.keyboard.press('Escape')
    await closed()
    /** The tone of the dot of a member's row in the pane, and the words beside it. */
    const said = (id: string): Promise<string> => page.locator(`.ch-pane[data-channel="${channel}"] .ch-mrow[data-member="${id}"]`).evaluate(e =>
      `${e.querySelector<HTMLElement>('.ch-dot')?.dataset.tone} ${e.querySelector('.ch-warnlbl')?.textContent ?? ''}`.trim())
    const tones = [await said(luz.id), await said(noite.id)]
    await photo('painel-de-membros')
    need(tones.join() === 'on,off fora do ar', `the rows of the pane: ${tones.join()}`)
    await open(CMD.join, channel, 'Chamar para #obra')
    await box().locator('.pk-empty').waitFor()
    need((await rows()).length === 0, JSON.stringify(await rows()))
    await photo('ninguem-de-fora')
    await page.keyboard.press('Escape')
    await closed()
    return inside.map(r => r.label).join(', ')
  })
  await step('5. the soul that is there gets the notice and the speech; the one away gets both when it comes back', async () => {
    await ask('say', { channel, text: MISSED })
    const got = (l: Lab) => l.heard.some(e => e.kind === 'notice' && /entrou em #obra/.test(e.body)) && l.heard.some(e => e.kind === 'message' && String(e.body).includes(MISSED))
    await eventually('Luz hears', () => got(luz))
    need(noite.heard.length === 0, 'Noite heard something while away')
    noite.client = noite.connect()
    void noite.client.start()
    await eventually('Noite hears what it missed', () => got(noite))
    return `Luz ${luz.heard.length} events, Noite ${noite.heard.length} after coming back`
  })
  await step('6. "Dar canal" lists the souls too, and gives the channel to one', async () => {
    const other = (await ask('create', { name: 'casa' })).channel.id as string
    await open(CMD.give, other, 'Dar #casa a quem?')
    const all = await rowsWith('the souls', r => r.filter(x => x.group.startsWith('Almas')).length === 2)
    await photo('dar-canal')
    await item('Luz').click()
    await closed()
    await eventually('Luz owns it', async () => (await ask('members', { channel: other })).channel.owner.id === luz.id)
    return JSON.stringify(all)
  })
} catch (e) {
  failures++
  console.log(`FAIL the bench: ${e instanceof Error ? e.stack : String(e)}`)
} finally {
  const sayWhy = (what: string) => (e: unknown): void => console.log(`cleanup: ${what}: ${(e as Error).message}`)
  for (const l of labs) l.client.stop()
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
console.log(failures ? `${failures} failed` : 'all passed')
process.exit(failures ? 1 : 0)
