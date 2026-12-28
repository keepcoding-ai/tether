// The flight of the chat hands (#155): a tether of its own (own home and pipe, hidden window) and a made-up soul (a program with
// no model, kept outside this repository) that is told of the room, reads in blocks, gets what was attached, shows its passing
// line, reacts and speaks. A second being of the same room then looks for the first one's thread, must not find it, and speaks to the soul. One "yes"/"NO " line per check, and photos of the window. The person speaks through the window's own
// box. It removes nothing: the test house stays and its path is printed. Its processes are ended by identity (test/kill.ts).
//
//   node test/flights/chat-hands.ts --soul <made-up-soul.mjs> [--out <folder>] [--no-build]
// `--soul` is the sould's tests/agents/made-up-soul.mjs, of a checkout that has its dependencies.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createCipheriv, createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { killElectron } from '../e2e/electron.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { pidAlive, sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'

type Hooks = { ext: { channels: { open(channelId: string, name?: string): void; view(channelId: string): PaneSnapshot | undefined } } }
declare const window: { __tether: Hooks }

const { values: args } = parseArgs({
  options: {
    soul: { type: 'string' },
    out: { type: 'string', default: `C:/atrium/.tmp/chat-hands-flight/${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}` },
    'no-build': { type: 'boolean', default: false },
  },
})
if (!args.soul) {
  console.error('usage: node test/flights/chat-hands.ts --soul <made-up-soul.mjs> [--out <folder>] [--no-build]')
  process.exit(2)
}
// Nothing of the tether or of the agent this may be run from reaches what is started here.
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const soulPath = resolve(args.soul)
const soulRoot = resolve(dirname(soulPath), '..', '..')
const out = resolve(args.out)
const work = join(out, 'work')
const samples = join(out, 'samples')

let failed = 0
function check(ok: unknown, what: string): boolean {
  if (!ok) failed++
  console.log(`${ok ? 'yes' : 'NO '} ${what}`)
  return !!ok
}

/** Runs a part of the flight; one that breaks is a "NO" and the rest goes on. */
async function step(name: string, run: () => Promise<void>): Promise<void> {
  console.log(`--- ${name}`)
  try {
    await run()
  } catch (e) {
    check(false, `${name}: ${(e as Error).message.split('\n')[0]}`)
  }
}

async function until<T>(what: string, ms: number, get: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const got = await get()
    if (got) return got
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms: ${what}`)
  }
}

// ---------- the soul ----------

interface Soul { child: ChildProcess; owned?: Owned; exitedAt?: number }
/** Every line the soul printed, of all its runs. */
const lines: string[] = []
let lastLineAt = 0
let soul: Soul | undefined
const seenPids = new Set<number>()

async function startSoul(home: string, keyPath: string, beingId: string, think: number): Promise<void> {
  const from = lines.length
  const child = spawn(process.execPath, [soulPath, '--endpoint', join(home, 'beings', 'endpoint.json'), '--key', keyPath, '--id', beingId, '--work', work, '--think', String(think)],
    { cwd: soulRoot, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const run: Soul = soul = { child }
  for (const stream of [child.stdout!, child.stderr!]) {
    let rest = ''
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()!
      for (const line of parts) { lines.push(line.trimEnd()); lastLineAt = Date.now(); console.log(`    soul | ${line.trimEnd()}`) }
    })
  }
  child.on('exit', () => { run.exitedAt = Date.now() })
  seenPids.add(child.pid!)
  run.owned = await claim(child.pid!, { cmdIncludes: work, what: 'made-up soul' })
  await soulSays(/ up as /, from, 60_000)
}

/** The first line since `from` that matches. */
const soulSays = (re: RegExp, from: number, ms = 90_000): Promise<RegExpExecArray> =>
  until(`the soul to print ${re}`, ms, () => {
    for (const line of lines.slice(from)) { const m = re.exec(line); if (m) return m }
    if (soul?.exitedAt !== undefined) throw new Error('the soul left')
    return undefined
  })

/** Waits until the soul has printed nothing for a while: no turn of it is under way. */
const soulQuiet = (ms = 3000): Promise<unknown> => until('the soul to be quiet', 120_000, () => Date.now() - lastLineAt > ms)

/** Kills the soul (Windows has no gentle signal from outside) and answers when it was gone. */
async function stopSoul(): Promise<number> {
  const run = soul
  if (!run) return Date.now()
  if (run.owned) await killOwned(run.owned, { tree: true })
  else run.child.kill() // not claimed: our own handle, never a pid
  const at = await until('the soul to leave', 20_000, () => run.exitedAt)
  soul = undefined
  return at
}

// ---------- the files the person sends ----------

function png(): Buffer {
  const w = 96, h = 64
  const colors = [[220, 40, 40], [40, 170, 60], [40, 90, 220], [240, 200, 30]]
  const raw = Buffer.alloc(h * (1 + w * 3))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(colors[(y < h / 2 ? 0 : 2) + (x < w / 2 ? 0 : 1)]!, y * (1 + w * 3) + 1 + x * 3)
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const b = Buffer.alloc(body.length + 8)
    b.writeUInt32BE(data.length, 0)
    body.copy(b, 4)
    b.writeUInt32BE(crc32(body), body.length + 4)
    return b
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2], 8) // 8 bits, RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

function longText(): string {
  let text = ''
  for (let i = 1; text.length < 120_000; i++) text += `${i}. Ação, coração e informação: às três, o pássaro pôs à mesa maçãs e pães.\n`
  return text
}

function pdf(): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>']
  let body = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => { const at = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return at })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}

/** 2.5 MB that are the same every run and compress to nothing: the key stream of a fixed key. */
const binary = (): Buffer => createCipheriv('aes-128-ctr', Buffer.alloc(16, 1), Buffer.alloc(16)).update(Buffer.alloc(2.5 * 1024 * 1024))

// ---------- the other being ----------

interface Answer { content?: { text?: string }[]; structuredContent?: unknown; isError?: boolean }
interface Being { start(): Promise<unknown>; stop(): void; call(name: string, input?: unknown): Promise<Answer> }
type BeingModule = { BeingClient: new (o: Record<string, unknown>) => Being; fileCursorStore(path: string): unknown }
// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as BeingModule
const beings: Being[] = []

/** A connection of a being, by the path of its key; every event it gets goes to `heard`. */
async function connect(home: string, keyPath: string, cursor: string, heard: unknown[] = []): Promise<Being> {
  const being = new BeingClient({ endpointFile: join(home, 'beings', 'endpoint.json'), keyFile: keyPath, cursorStore: fileCursorStore(join(out, cursor)), onEvent: async (e: unknown) => { heard.push(e) } })
  beings.push(being)
  await Promise.race([being.start(), sleep(30_000).then(() => { throw new Error('the being did not connect in 30 s') })])
  return being
}

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

// ---------- the tether ----------

let app: ElectronApplication | undefined
let client: DaemonClient | undefined
let daemon: Owned | undefined
let home = ''
let ending: Promise<void> | undefined

/** Ends what this run started, and nothing else. */
const cleanup = (): Promise<void> => ending ??= (async () => {
  console.log('--- cleanup')
  for (const being of beings) being.stop()
  await stopSoul().catch(e => check(false, `the soul was not ended: ${(e as Error).message}`))
  try { client?.close() } catch { /* gone */ }
  if (app) await killElectron(app, root).catch(e => check(false, `the app was not ended: ${(e as Error).message}`))
  if (daemon && await killOwned(daemon, { tree: true }) === 'not-ours') check(false, `tetherd pid ${daemon.pid} is no longer ours; not killed`)
  if (!home) return
  await killTestPtyd(home).catch(() => [])
  const left: string[] = []
  for (const [name, needle] of [['node.exe', home], ['node.exe', work], ['tether-ptyd.exe', home], ['tetherd.exe', home], ['electron.exe', home]] as const) {
    for (const p of await findProcesses({ name, cmdIncludes: needle }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
  }
  for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} alive`)
  check(left.length === 0, `processes left: ${left.join(', ') || 'none'}`)
})()

process.on('SIGINT', () => { void cleanup().finally(() => process.exit(130)) })

async function flight(): Promise<void> {
  if (!existsSync(soulPath)) throw new Error(`there is no soul at ${soulPath}`)
  mkdirSync(work, { recursive: true })
  mkdirSync(samples, { recursive: true })
  if (!args['no-build']) {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    if (build.status !== 0) throw new Error('app build failed')
  }

  // ---- 1. the tether, the being, the rooms ----
  home = tempHome()
  console.log(`test house (it stays): ${home}`)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({
    trayNoticeShown: true,
    extensions: { disabled: ['web-bridge', 'browser', 'for-agents', 'skills'], channels: { sendDelay: '0' } },
  }))
  const pipe = uniquePipe(home)
  const registry = new BeingRegistry(home, console.log)
  const { being, keyPath } = await registry.add('Voo')
  const other = await registry.add('Outra')
  app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env: { ...process.env as Record<string, string>, TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_E2E_HIDDEN: '1' } })
  const page: Page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 90_000 })
  client = await DaemonClient.open(pipe, 'app', { home })
  daemon = await claim(client.hello.pid, { cmdIncludes: daemonMain, what: 'tetherd' })
  seenPids.add(daemon.pid)
  const ask = async <T>(name: string, input: unknown): Promise<T> => (await client!.request({ t: 'ext-request', ext: 'channels', name, args: input })).result as T

  const rooms: Record<string, string> = {}
  for (const name of ['voo-um', 'voo-dois']) {
    rooms[name] = (await ask<{ channel: { id: string } }>('create', { name })).channel.id
    await ask('join', { channel: rooms[name], agent: being.id })
  }
  const um = rooms['voo-um']!, dois = rooms['voo-dois']!
  check(true, `tether up (tetherd ${daemon.pid}), being ${being.id} in voo-um and voo-dois`)

  // Who spoke is the user: its real id and type (the app's "history" also carries the internal `seat`, not used here).
  type Line = { seq: number; kind: string; from: { type?: string; id: string }; body: string; mine?: boolean }
  /** The id the soul declares, kept by it in its work folder. */
  const soulId = (): string => readFileSync(join(work, 'identity-id'), 'utf8').trim()
  type History = { lines: Line[]; reactions: { seq: number; tallies: { emoji: string }[] }[] }
  const history = (channel: string): Promise<History> => ask<History>('history', { channel })
  const said = async (channel: string): Promise<Line[]> => (await history(channel)).lines.filter(l => l.kind === 'message')
  const pane = (channel: string) => page.locator(`.ch-pane[data-channel="${channel}"]`)
  const view = (channel: string): Promise<PaneSnapshot | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i), channel)
  const photo = async (name: string): Promise<void> => { await page.screenshot({ path: join(out, `${name}.png`) }) }
  const open = async (channel: string, name: string): Promise<void> => {
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [channel, name] as const)
    await until(`the box of ${name}`, 30_000, async () => (await view(channel))?.composer?.enabled)
  }
  /** The person speaks in the box of the open room: how long until the box is free again, in ms. */
  const person = async (channel: string, text: string): Promise<number> => {
    const field = pane(channel).locator('.ch-field')
    await field.fill(text)
    const at = Date.now()
    await field.press('Enter')
    await until('the box to be free', 30_000, async () => {
      const c = (await view(channel))?.composer
      return c && c.text === '' && c.attach.chips.length === 0
    })
    return Date.now() - at
  }
  /** Turns of the soul that others asked for in each room and that it is to answer. */
  const provoked: Record<string, number> = { [um]: 0, [dois]: 0 }
  const doings = (channel: string) => pane(channel).locator('.ch-doings')
  await open(um, 'voo-um')

  // ---- 2. 25 messages while the soul is off ----
  await step('the person speaks 25 times with the soul off', async () => {
    // A being that never connected gets live events only: it connects once, so it has a cursor to come back from.
    await startSoul(home, keyPath, being.id, 5000)
    await until('the cursor of the soul', 20_000, () => existsSync(join(work, 'chat.cursor')))
    await stopSoul()
    for (let i = 1; i <= 25; i++) await person(um, `Mensagem ${i} de 25.`)
    const mine = (await said(um)).filter(l => l.from.type === 'human')
    check(mine.length === 25, `${mine.length} messages of the person in voo-um, as a human (${mine[0]?.from.id})`)
  })

  // ---- 3. the soul reads, shows its line, reacts and speaks ----
  let threadUm = ''
  await step('the soul comes, reads in blocks and speaks', async () => {
    const from = lines.length
    await startSoul(home, keyPath, being.id, 5000)
    provoked[um]!++
    await doings(um).waitFor({ timeout: 60_000 })
    const text = await doings(um).innerText()
    await photo('1-passing-line')
    check(text.trim() !== '', `passing line on the screen: ${JSON.stringify(text.replace(/\s+/g, ' '))}`)
    await soulSays(/: posted \d+/, from)
    await doings(um).waitFor({ state: 'detached', timeout: 15_000 })
    await photo('2-after-speech')
    check(true, 'the passing line left the screen after the speech')
    const record = (await history(um)).lines
    check(!record.some(l => /lendo a sala|abrindo /.test(l.body)), `the passing line is not in the record of the room (${record.length} lines read by the app's "history")`)
    const blocks = lines.slice(from).flatMap(l => { const m = /: block of (\d+):/.exec(l); return m && m[1] !== '0' ? [Number(m[1])] : [] })
    check(blocks.length > 1 && blocks.reduce((a, b) => a + b, 0) === 25, `read in blocks of ${blocks.join(' + ') || 'none'}`)
    threadUm = (await soulSays(new RegExp(`${um}: thread: new session kept, (\\S+)`), from))[1]!
  })

  // ---- 4 to 6. four files ----
  const files = { 'amostra.png': png(), 'texto-longo.txt': Buffer.from(longText()), 'minimo.pdf': pdf(), 'dados.bin': binary() }
  await step('the person sends four files', async () => {
    await soulQuiet()
    const paths = Object.entries(files).map(([name, bytes]) => { const p = join(samples, name); writeFileSync(p, bytes); return p })
    // The system picker answers these paths: no window of the system opens.
    await app!.evaluate(({ dialog }, ps) => {
      (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: ps })
    }, paths)
    await pane(um).locator('.ch-say-to .ab-more').click()
    await page.locator('#ctx-menu li[data-row-id="channels.compose.attach"]').click()
    await until('four chips', 15_000, async () => (await view(um))?.composer?.attach.chips.length === 4)
    const from = lines.length
    provoked[um]!++
    const took = await person(um, 'Quatro anexos para você.')
    check(took < 5000, `the person's speech with four files came back in ${took} ms (the soul thinks for 5000 ms)`)
    await soulSays(/: posted \d+/, from)

    for (const [name, bytes] of Object.entries(files)) {
      const got = lines.slice(from).map(l => /received (.+), (\d+) bytes, sha256 ([0-9a-f]{64})/.exec(l)).find(m => m?.[1]!.endsWith(`-${name}`))
      check(got?.[3] === sha(bytes), `${name}: sent ${bytes.length} bytes ${sha(bytes).slice(0, 12)}, received ${got ? `${got[2]} bytes ${got[3]!.slice(0, 12)}` : 'nothing'}`)
    }

    const last = (await said(um)).filter(l => l.from.id === soulId()).at(-1)
    check(last, `final speech: ${JSON.stringify(last?.body)}`)
    const asked = (await said(um)).filter(l => l.from.type === 'human').at(-1)!
    const emojis = (await history(um)).reactions.find(r => r.seq === asked.seq)?.tallies.map(t => t.emoji) ?? []
    await pane(um).locator(`.ch-msg[data-seq="${asked.seq}"] .ch-pill`).first().waitFor()
    await photo('3-reaction-and-speech')
    check(emojis.includes('👀'), `reaction on message ${asked.seq}: ${emojis.join(' ') || 'none'}`)
  })

  // ---- 7. another room, another thread ----
  await step('the thread of voo-dois is another', async () => {
    await soulQuiet()
    await open(dois, 'voo-dois')
    const from = lines.length
    provoked[dois]!++
    await person(dois, 'E nesta sala?')
    const thread = (await soulSays(new RegExp(`${dois}: thread: new session kept, (\\S+)`), from))[1]!
    await soulSays(/: posted \d+/, from)
    await photo('4-voo-dois')
    check(thread !== threadUm, `voo-um ${threadUm}, voo-dois ${thread}`)
  })

  // ---- 8. the thread is given back ----
  await step('the soul comes back and finds its thread', async () => {
    await soulQuiet()
    await stopSoul()
    await startSoul(home, keyPath, being.id, 2000)
    await open(um, 'voo-um')
    const from = lines.length
    provoked[um]!++
    await person(um, 'Voltou?')
    const given = (await soulSays(new RegExp(`${um}: thread: session\\(\\) gave ([^,]+),`), from))[1]!
    await soulSays(/: posted \d+/, from)
    check(given === threadUm, `session() gave ${given}, the thread of before was ${threadUm}`)
  })

  // ---- 9. the soul dies with its line on the screen ----
  await step('the soul is killed with its line on the screen', async () => {
    await soulQuiet()
    await stopSoul()
    await startSoul(home, keyPath, being.id, 60_000)
    await open(um, 'voo-um')
    await person(um, 'Pense bastante nesta.')
    await doings(um).waitFor({ timeout: 60_000 })
    await photo('5-before-the-kill')
    const died = await stopSoul()
    await doings(um).waitFor({ state: 'detached', timeout: 90_000 })
    const ms = Date.now() - died
    await photo('6-after-the-kill')
    check(ms < 60_000, `the line left the screen ${ms} ms after the soul died (it would expire by itself at 60000 ms)`)
  })

  // ---- 10. the thread is nobody else's ----
  let outra: Being | undefined
  await step('another member does not see the thread', async () => {
    await stopSoul()
    const read = async (who: Being, id: string, input: Record<string, unknown>): Promise<string> => {
      const r = await who.call('run', { id, input })
      const text = JSON.stringify(r)
      if (r.isError) throw new Error(`${id}: ${text.slice(0, 300)}`)
      return text
    }
    // Its owner does read it (the soul is off: this connection takes nobody's place).
    const owner = await connect(home, keyPath, 'cursor-voo')
    check(threadUm !== '' && (await read(owner, 'channels.props', { canal: 'voo-um' })).includes(threadUm), `its owner reads the thread ${threadUm} in channels.props`)
    const own = await owner.call('run', { id: 'channels.read', input: { canal: 'voo-um', limit: 200 } })
    const ownLines = (own.structuredContent as { output?: { data?: { lines?: Line[] } } }).output?.data?.lines ?? []
    const spoken = ownLines.filter(l => l.kind === 'message')
    const its = spoken.filter(l => l.from.id === soulId()), hers = spoken.filter(l => l.from.type === 'human')
    check(its.length > 0 && its.every(l => l.mine === true), `its own channels.read: ${its.length} speeches of ${soulId()}, all with mine`)
    check(hers.length > 0 && hers.every(l => l.mine === undefined), `and ${hers.length} of the person, type human, none with mine`)
    check(!JSON.stringify(own).includes(being.id), `no ${being.id} in that answer`)
    const users = await read(owner, 'users.list', {})
    check(users.includes(soulId()) && !users.includes(being.id), 'its users.list names it by the id it declared')
    owner.stop()

    const heard: unknown[] = []
    outra = await connect(home, other.keyPath, 'cursor-outra', heard)
    await ask('join', { channel: um, agent: other.being.id })
    await open(um, 'voo-um')
    await person(um, 'Outra, você está aí?')
    await until('the message to reach the other being', 30_000, () => heard.length > 0)
    const seen: Record<string, string> = {
      'channels.read': await read(outra!, 'channels.read', { canal: 'voo-um', limit: 200 }),
      'channels.members': await read(outra!, 'channels.members', { canal: 'voo-um' }),
      'channels.props': await read(outra!, 'channels.props', { canal: 'voo-um' }),
      'channels.list': await read(outra!, 'channels.list', {}),
      'channels.pins': await read(outra!, 'channels.pins', { canal: 'voo-um' }),
      'users.list': await read(outra!, 'users.list', {}),
      'its events': JSON.stringify(heard),
    }
    // Asked by the other one's name: whatever the answer, a refusal included, the thread is not in it.
    seen['channels.props of the other'] = JSON.stringify(await outra!.call('run', { id: 'channels.props', input: { canal: 'voo-um', agent: being.id } }).catch(e => String(e)))
    check([soulId(), being.id].some(id => seen['channels.members']!.includes(id)), 'the other being sees the first one among the members')
    const leaked = Object.entries(seen).filter(([, text]) => text.includes(threadUm)).map(([name]) => name)
    check(threadUm !== '' && leaked.length === 0, `the thread is in none of: ${Object.keys(seen).join(', ')}${leaked.length ? ` (LEAKED in ${leaked.join(', ')})` : ''}`)
  })

  // ---- 11. another being speaks, and the soul never answers itself ----
  await step('the soul answers the other being once, and never itself', async () => {
    if (!outra) throw new Error('the other being is not there')
    await soulQuiet()
    // What the person said while it was off or dying is answered first.
    let from = lines.length
    provoked[um]!++
    await startSoul(home, keyPath, being.id, 1000)
    await soulSays(/: posted \d+/, from)
    await soulQuiet()
    from = lines.length
    provoked[um]!++
    const r = await outra.call('run', { id: 'channels.say', input: { canal: 'voo-um', text: 'Soul, aqui é a Outra.' } })
    if (r.isError) throw new Error(`channels.say: ${JSON.stringify(r).slice(0, 300)}`)
    const asked = (r.structuredContent as { output: { data: { seq: number } } }).output.data.seq
    await soulSays(/: posted \d+/, from)
    await soulQuiet()
    const after = lines.slice(from)
    const handed = after.flatMap(l => /: block of \d+: (.*)$/.exec(l)?.[1]!.split(' ') ?? [])
    const posts = after.filter(l => /: posted \d+/.test(l)).length
    check(handed.includes(String(asked)) && posts === 1, `the other being's speech ${asked}: ${handed.includes(String(asked)) ? 'read' : 'NOT read'}, answered ${posts} time(s)`)
    const reply = await outra.call('run', { id: 'channels.read', input: { canal: 'voo-um', since: asked } })
    const seen = (reply.structuredContent as { output?: { data?: { lines?: Line[] } } }).output?.data?.lines?.find(l => l.from.id === soulId())
    check(seen && seen.mine === undefined, `the other being sees the soul's answer ${seen?.seq ?? '(none)'} without mine`)

    for (const [name, channel] of [['voo-um', um], ['voo-dois', dois]] as const) {
      const own = (await said(channel)).filter(l => l.from.id === soulId()).map(l => String(l.seq))
      const unread = lines.flatMap(l => new RegExp(`${channel}: block of \\d+: (.*)$`).exec(l)?.[1]!.split(' ') ?? [])
      const itself = own.filter(seq => unread.includes(seq))
      check(own.length === provoked[channel] && itself.length === 0, `${name}: ${own.length} speeches of the soul for ${provoked[channel]} turns asked; its own among the unread: ${itself.join(' ') || 'none'}`)
    }
  })
}

try {
  await flight()
} catch (e) {
  check(false, `the flight stopped: ${(e as Error).message}`)
} finally {
  await cleanup()
  console.log(`photos and files: ${out}`)
  console.log(`test house: ${home || 'none'}`)
}
process.exit(failed ? 1 : 0)
