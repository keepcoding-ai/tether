// The flight of the chat rules (#154): a tether of its own (own home and pipe, hidden window) and a made-up soul (a program with no
// model, kept outside this repository) run with `--obey`: its turns go through the real queue of a being, and it does what the
// person writes in a room. What is proved: how long what is said waits before its turn (also when it is killed), what it is told a
// room offers, the files it sends, who commands a room (by the hands and on the screen, also over the
// person: muted, removed, and back by her own button or by taking it), that no being says it is human, and that a
// pane in a desk given to the soul says it is limited; and, before all, that what it says it is doing is its next speech already in
// place, without the text. One "yes"/"NO " line per check, and photos of the window. It removes nothing:
// the test house stays and its path is printed. Its processes are ended by identity (test/kill.ts). Its helpers are those of chat-hands.ts, which runs by itself and so lends none.
//
//   node test/flights/chat-rule.ts --soul <made-up-soul.mjs> [--out <folder>] [--no-build]
// `--soul` is the sould's tests/agents/made-up-soul.mjs, of a checkout that has its dependencies.
// `--no-build` uses the app/dist that is there, and refuses one older than the last commit that touched app/, extensions/ or src/.
//
//   node test/flights/chat-rule.ts --show [--hidden] [--soul-up <show-soul.mjs>] [--from <prepared folder>] [--sould <worktree>] [--max-calls <n>] [--out <folder>]
// For the person to try by herself, with a REAL soul: the same house, in a window that only shows once all is ready, with a room where a
// being of the proof says what to try (it owns the room and muted her: she only reads there), a room of hers,
// a room of the soul and a desk given to it. It stays up until she closes the window, or this program is interrupted or left with no parent. What it says on the terminal is for who runs it; the rest goes to
// <out>/prova.log. It builds the app only when app/dist is old. `--hidden`: no window; it asks the soul what she has on Wednesday, prints
// the answer and how long it took, holds the one of show-soul.mjs against its memory (the dentist), sees that the answer was born where
// the soul was thinking and that nothing waits in the 10 s after it, takes photos and ends (it leaves with 1 when something failed).
// `--off-screen`: the real window and its way out, away from every monitor and with no focus: it checks how the window was kept from
// sight and how it was shown, closes it after 2 s and ends.
// `--soul-up` is the program that brings the soul up. It prints one JSON object per line: {soul:{id,name},files}, then, after "go" on
// its stdin, {ready}, {left}, {stall} and {why}; it ends the soul and leaves when its stdin closes.
// `--from` is the prepared folder the soul comes from, handed to that program. With none of `--from`, `--soul-up` and `--sould` it is
// chat-talk-158/scenario/prepared-067adfa; with `--soul-up` or `--sould` and no `--from`, none is handed over. // secret-guard:allow (a folder path)
// `--sould` is the worktree of the sould that runs, handed to that program too; without it, the program's own. A prepared folder only
// serves the version of the sould it was prepared with: the default one, the sould at 067adfa.
// The test soul of `--hidden`, with no model, is test/flights/fake-soul-up.mjs, given by `--soul-up`.
// `--max-calls` is how many calls to the model the soul may make: a whole number above zero. Without it, 200 in the window of the
// person, and 80 with `--hidden` or `--off-screen` and a `--soul-up`; with one of those two and the real soul it has to be given.
//
//   node test/flights/chat-rule.ts --show --made-up [--hidden] [--soul <made-up-soul.mjs>] [--out <folder>]
// The same with the made-up soul, which spends no model: what to try is told on the terminal.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { limitReason } from '../../app/shared/limit-text.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { clickCtxItem } from '../e2e/ctx-menu-helpers.ts'
import { claimElectron, killElectron } from '../e2e/electron.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { pidAlive, sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'

type Hooks = { createDesk(side: 'before' | 'after'): string; renameDesk(id: string, name: string): void; openSlot(id: string): void; activeDesk(): string; switchDesk(id: string): void; runCommand(id: string): Promise<string>; ext: { channels: { open(channelId: string, name?: string): void; view(channelId: string): PaneSnapshot | undefined } } }
declare const window: { __tether: Hooks }

const { values: args } = parseArgs({
  options: {
    soul: { type: 'string' },
    out: { type: 'string', default: `C:/atrium/.tmp/chat-rule-flight/${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}` },
    'no-build': { type: 'boolean', default: false },
    show: { type: 'boolean', default: false },
    hidden: { type: 'boolean', default: false },
    'off-screen': { type: 'boolean', default: false },
    'made-up': { type: 'boolean', default: false },
    'soul-up': { type: 'string' },
    from: { type: 'string' },
    sould: { type: 'string' },
    'max-calls': { type: 'string' },
  },
})
/** `--show` with a real soul, which another program brings up. */
const real = args.show && !args['made-up']
const soulArg = real ? args['soul-up'] ?? 'C:/atrium/.tmp/chat-talk-158/show-soul.mjs' : args.soul ?? (args.show ? 'C:/atrium/.tmp/wt/sould-chat-rule/tests/agents/made-up-soul.mjs' : undefined)
/** The prepared folder the soul comes from. A program given by `--soul-up` may not know the option: it only gets one that was asked for. */
const soulFrom = args.from ?? (real && args['soul-up'] === undefined && args.sould === undefined ? 'C:/atrium/.tmp/chat-talk-158/scenario/prepared-067adfa' : undefined) // secret-guard:allow (a folder path)
if (!soulArg || ((args.from ?? args.sould ?? args['max-calls']) !== undefined && !real) || !/^0*[1-9]\d*$/.test(args['max-calls'] ?? '80') || (args['off-screen'] && (!real || args.hidden)) || ((args.hidden || args['made-up']) && !args.show) || (real ? args.soul : args['soul-up']) !== undefined) {
  console.error('usage: node test/flights/chat-rule.ts --soul <made-up-soul.mjs> [--out <folder>] [--no-build]\n       node test/flights/chat-rule.ts --show [--hidden | --off-screen] [--soul-up <show-soul.mjs>] [--from <prepared folder>] [--sould <worktree>] [--max-calls <n>] [--out <folder>]\n       node test/flights/chat-rule.ts --show --made-up [--hidden] [--soul <made-up-soul.mjs>] [--out <folder>]')
  process.exit(2)
}
if (real && (args.hidden || args['off-screen']) && args['soul-up'] === undefined && args['max-calls'] === undefined) {
  console.error('Falta o teto de chamadas do soul de verdade: com --hidden ou --off-screen, diga quantas ele pode fazer com --max-calls <n>. Nada foi iniciado.')
  process.exit(2)
}
if (args.show && !existsSync(soulArg)) {
  console.error(real ? `Não achei o programa que sobe o soul em ${resolve(soulArg)}. Diga onde ele está com --soul-up <arquivo>.` : `Não achei o soul de mentira em ${resolve(soulArg)}. Diga onde ele está com --soul <made-up-soul.mjs>.`)
  process.exit(2)
}
if (soulFrom !== undefined && !statSync(soulFrom, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`Falta a pasta preparada do soul: ${resolve(soulFrom)}. Prepare-a antes, ou diga onde ela está com --from <pasta>. Nada foi iniciado.`)
  process.exit(2)
}
if (args.sould !== undefined && !statSync(args.sould, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`Não achei a pasta do sould em ${resolve(args.sould)}. Diga onde ela está com --sould <pasta>. Nada foi iniciado.`)
  process.exit(2)
}
// Nothing of the tether or of the agent this may be run from reaches what is started here.
for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|ELECTRON_)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const soulPath = resolve(soulArg)
const soulRoot = resolve(dirname(soulPath), '..', '..')
const out = resolve(args.out)
const work = join(out, 'work')
/** The folder whose files the soul may send. */
const soulHome = join(work, 'home')
/** The name the made-up soul says it has. */
const SOUL_NAME = args.show ? 'Soul de prova' : 'Soul de mentira'
/** The agent of a pane: a program that waits. It ends in `--`, so the flags tetherd adds are not node's. */
const PARKED = `"${process.execPath}" -e "setInterval(()=>{},1000)" --`

let failed = 0
function check(ok: unknown, what: string): boolean {
  if (!ok) failed++
  if (args.show) { if (!ok) console.log(`Falhou: ${what}`); return !!ok }
  console.log(`${ok ? 'yes' : 'NO '} ${what}`)
  return !!ok
}

/** What is no check: on the terminal, or in a file when the terminal is the person's (`--show`). */
const note = (line: string): void => { if (args.show) appendFileSync(join(out, 'prova.log'), `${line}\n`); else console.log(line) }

/** Why the app/dist that is there does not serve: it is missing, or older than the last commit of its sources. */
function staleDist(): string | undefined {
  if (!existsSync(mainPath)) return `there is no ${mainPath}`
  const git = spawnSync('git', ['log', '-1', '--format=%ct', '--', 'app', 'extensions', 'src'], { cwd: root, encoding: 'utf8', windowsHide: true })
  const committedAt = Number(git.stdout?.trim()) * 1000
  if (git.status !== 0 || !committedAt) return 'git did not say when the sources last changed'
  const builtAt = statSync(mainPath).mtimeMs
  return builtAt < committedAt ? `app/dist is of ${new Date(builtAt).toISOString()}, older than the last commit of its sources (${new Date(committedAt).toISOString()})` : undefined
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

async function startSoul(home: string, keyPath: string, beingId: string): Promise<void> {
  const from = lines.length
  const child = spawn(process.execPath, [soulPath, '--endpoint', join(home, 'beings', 'endpoint.json'), '--key', keyPath, '--id', beingId, '--work', work, '--think', args.show ? '1500' : '0', '--name', SOUL_NAME, '--obey'],
    { cwd: soulRoot, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const run: Soul = soul = { child }
  for (const stream of [child.stdout!, child.stderr!]) {
    let rest = ''
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()!
      for (const line of parts) { lines.push(line.trimEnd()); lastLineAt = Date.now(); note(`    soul | ${line.trimEnd()}`) }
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

// ---------- the real soul (--show), brought up by another program ----------

const MAX_CALLS = Number(args['max-calls'] ?? (args.hidden || args['off-screen'] ? '80' : '200'))
/** Between "go" and `ready`, and between the end of its stdin and its exit: it may need that long. */
const UP_READY_MS = 300_000, UP_CLOSE_MS = 120_000
const upOut = join(out, 'soul-up')
interface UpLine { soul?: { id: string; name: string }; files?: string; ready?: boolean; left?: number; stall?: number; why?: string }
interface Up { child: ChildProcess; owned?: Owned; said: UpLine; code?: number; onLine?: (line: UpLine) => void; onExit?: () => void }
let up: Up | undefined

/** Starts it and answers who the soul is: its memory is there, and it is not connected yet. */
async function startUp(home: string, keyPath: string, beingId: string): Promise<{ id: string; name: string; files: string }> {
  const child = spawn(process.execPath, [soulPath, '--endpoint', join(home, 'beings', 'endpoint.json'), '--key', keyPath, '--tether-id', beingId, '--out', upOut, '--max-calls', String(MAX_CALLS), '--minutes', '180', ...(soulFrom !== undefined ? ['--from', resolve(soulFrom)] : []), ...(args.sould !== undefined ? ['--sould', resolve(args.sould)] : [])],
    { cwd: dirname(soulPath), env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const run: Up = up = { child, said: {} }
  child.stdin!.on('error', () => {}) // it left: its exit says so
  let rest = ''
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
    const parts = (rest + chunk).split('\n')
    rest = parts.pop()!
    for (const text of parts) {
      note(`    soul-up | ${text.trimEnd()}`)
      let line: UpLine
      try { line = JSON.parse(text) } catch { continue }
      if (line === null || typeof line !== 'object') continue
      Object.assign(run.said, line)
      run.onLine?.(line)
    }
  })
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => note(`    soul-up ! ${chunk.trimEnd()}`))
  child.on('error', e => { run.said.why ??= e.message; run.code = -1 })
  child.on('close', code => { run.code = code ?? -1; run.onExit?.() })
  if (child.pid !== undefined) {
    seenPids.add(child.pid)
    // One that left at once has its reason in what it said.
    run.owned = await claim(child.pid, { cmdIncludes: upOut, what: 'the program of the soul' }).catch(e => { if (run.code === undefined && run.said.why === undefined) throw e; return undefined })
  }
  const soul = await upSays('a cópia do soul', 180_000, said => said.soul)
  return { ...soul, files: resolve(run.said.files ?? upOut) }
}

/** Waits for something it says; its `why`, or its exit, ends the wait. */
const upSays = <T>(what: string, ms: number, get: (said: UpLine) => T | undefined): Promise<T> => until(what, ms, () => {
  const { said, code } = up!
  if (said.why !== undefined) throw new Error(/tente de novo/i.test(said.why) ? `${said.why} Espere um minuto e rode de novo.` : said.why)
  if (code !== undefined) throw new Error(`o programa do soul saiu antes da hora (código ${code})`)
  return get(said)
})

/** Closes its stdin and waits for it to end the soul and leave; one that does not is ended with its tree. */
async function stopUp(): Promise<void> {
  const run = up
  if (!run) return
  const toldWhy = run.said.why
  run.child.stdin!.end()
  if (!await until('the program of the soul to leave', UP_CLOSE_MS, () => run.code !== undefined).catch(() => false)) {
    if (run.owned) await killOwned(run.owned, { tree: true })
    else run.child.kill()
    check(false, 'o programa do soul não saiu sozinho e foi encerrado à força')
  }
  if (run.said.why !== undefined && run.said.why !== toldWhy) check(false, run.said.why)
}

// ---------- the image the soul sends ----------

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

// ---------- the other being ----------

interface Answer { content?: { text?: string }[]; structuredContent?: unknown; isError?: boolean }
interface Being { start(): Promise<unknown>; stop(): void; call(name: string, input?: unknown): Promise<Answer> }
type BeingModule = { BeingClient: new (o: Record<string, unknown>) => Being; fileCursorStore(path: string): unknown }
// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as BeingModule
const beings: Being[] = []

/** A connection of a being, by the path of its key; every event it gets goes to `heard`. */
async function connect(home: string, keyPath: string, cursor: string, more: Record<string, unknown> = {}): Promise<Being> {
  const being = new BeingClient({ ...more, endpointFile: join(home, 'beings', 'endpoint.json'), keyFile: keyPath, cursorStore: fileCursorStore(join(out, cursor)), onEvent: async () => {} })
  beings.push(being)
  await Promise.race([being.start(), sleep(30_000).then(() => { throw new Error('the being did not connect in 30 s') })])
  return being
}

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

// ---------- the tether ----------

let app: ElectronApplication | undefined
let appMain: Owned | undefined
let client: DaemonClient | undefined
let daemon: Owned | undefined
let home = ''
let ending: Promise<void> | undefined

/** Ends what this run started, and nothing else. */
const cleanup = (): Promise<void> => ending ??= (async () => {
  console.log(args.show ? 'Encerrando a prova…' : '--- cleanup')
  for (const being of beings) being.stop()
  await stopSoul().catch(e => check(false, `the soul was not ended: ${(e as Error).message}`))
  await stopUp().catch(e => check(false, `o programa do soul não foi encerrado: ${(e as Error).message}`))
  try { client?.close() } catch { /* gone */ }
  if (app) await killElectron(app, root).catch(async e => {
    // It no longer answers (it was leaving, or Ctrl+C reached its launcher): by the identity it had when it came up.
    if (!appMain || await killOwned(appMain) === 'not-ours') check(false, `the app was not ended: ${(e as Error).message}`)
  })
  if (daemon && await killOwned(daemon, { tree: true }) === 'not-ours') check(false, `tetherd pid ${daemon.pid} is no longer ours; not killed`)
  if (!home) return
  await killTestPtyd(home).catch(() => [])
  const left: string[] = []
  for (const [name, needle] of [['node.exe', home], ['node.exe', work], ['node.exe', upOut], ['node.exe', upOut.replaceAll('\\', '/')], ['tether-ptyd.exe', home], ['tetherd.exe', home], ['tether-soul.exe', home], ['electron.exe', home]] as const) {
    for (const p of await findProcesses({ name, cmdIncludes: needle }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
  }
  for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} alive`)
  if (args['off-screen'] && left.length > 0) failed++
  if (args.show) console.log(left.length === 0 ? 'Encerrada: nada ficou rodando.' : `Isto tinha ficado rodando, e foi encerrado agora: ${left.join(', ')}`)
  else check(left.length === 0, `processes left: ${left.join(', ') || 'none'}`)
})()

const interrupted = (): void => { void cleanup().finally(() => process.exit(130)) }
process.on('SIGINT', interrupted)
/** What ends a proof that another program runs: any signal, and that program being gone. */
const END_SIGNALS = ['SIGINT', 'SIGHUP', 'SIGTERM', 'SIGBREAK'] as const
if (real) {
  for (const signal of END_SIGNALS.slice(1)) process.on(signal, interrupted)
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {}) // nobody reads any more
  const parent = process.ppid
  if (pidAlive(parent)) setInterval(() => { if (!pidAlive(parent)) interrupted() }, 2000).unref()
}

// ---------- a desk given to the soul ----------

/** Opens the pane in a new desk, with its status bar open. `sign`: what the extensions say there. */
async function inNewDesk(page: Page, slotId: string, name: string) {
  const desk = await page.evaluate(n => { const id = window.__tether.createDesk('after'); window.__tether.renameDesk(id, n); return id }, name)
  const tab = page.locator(`.tether-tab[data-slot="${slotId}"]`)
  await until('the pane in the desk', 20_000, async () => { await page.evaluate(i => window.__tether.openSlot(i), slotId); return tab.count() })
  await tab.click({ button: 'right' })
  await clickCtxItem(page, 'Mostrar barra de status')
  const panel = page.locator(`.panel[data-slot-id="${slotId}"]`)
  await panel.locator('.status-bar').waitFor()
  return { desk, sign: panel.locator('.status-bar .ext-head-item') }
}

/** The person gives the desk, as her app does; with no `to`, she takes it back. */
const giveDesk = (desk: string, to?: string): Promise<unknown> => client!.request({ t: 'object-set', ext: 'for-agents', kind: 'desk', objectId: desk, key: 'owner', ...(to !== undefined ? { value: { owner: to, since: new Date().toISOString(), givenBy: 'user' } } : {}) })

/** The words of the sign of a pane in a desk of the soul: who limits it, by the name it has as a user. */
const LIMITED = `${SOUL_NAME} pela mesa · limitada`

// ---------- what the person sees by herself (--show) ----------

type Ask = <T>(name: string, input: unknown) => Promise<T>

/** A function of the tether, by the hand of a being: what it answered. */
async function run(as: Being, id: string, input: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await as.call('run', { id, input })
  const got = r.structuredContent as { ok?: boolean; message?: string; output?: { data?: Record<string, any> } } | undefined
  if (r.isError || !got?.ok) throw new Error(`${id}: ${got?.message ?? r.content?.[0]?.text ?? 'recusado'}`)
  return got.output?.data ?? {}
}

/** Makes the two rooms and the desk, says where to look, and waits for the window to be closed. */
async function show(page: Page, ask: Ask, soulKey: string, soulBeing: string, otherKey: string, otherBeing: string): Promise<void> {
  await app!.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    const area = screen.getPrimaryDisplay().workAreaSize
    w.setSize(Math.min(1400, area.width), Math.min(860, area.height))
    w.center()
  })
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')

  // The first speeches of the soul are said with its own key and identity, before its program is up: so none of them is an answer
  // to an order. The program goes on from the same cursor, and what was already said wakes it for nothing.
  writeFileSync(join(work, 'identity-id'), randomUUID())
  const soulHand = await connect(home, soulKey, join('work', 'chat.cursor'), { identity: { type: 'soul', id: readFileSync(join(work, 'identity-id'), 'utf8'), name: SOUL_NAME } })
  const otherHand = await connect(home, otherKey, 'cursor-outra')
  // Each writes its own card; the person's stays empty, for her to write.
  const soulBio = 'Cuido da mudança do escritório e aviso quando algo atrasa. Gosto de listas curtas e de caixas bem etiquetadas.'
  await run(soulHand, 'users.card', { set: { avatar: '📦', bio: soulBio, papel: 'Organizador da mudança' } })
  await run(otherHand, 'users.card', { set: { avatar: 'O', bio: 'Faço o inventário dos móveis.', papel: 'Inventário' } })

  const soulRoom = (await run(soulHand, 'channels.create', { name: 'sala-do-soul' })).channel.id as string
  await run(soulHand, 'channels.join', { canal: soulRoom, agent: otherBeing })
  await run(soulHand, 'channels.say', { canal: soulRoom, text: 'Bom dia! Abri esta sala para cuidarmos da mudança do escritório.' })
  await run(otherHand, 'channels.say', { canal: soulRoom, text: 'Eu fico com a lista dos móveis.' })
  await ask('say', { channel: soulRoom, text: 'Ótimo. O caminhão vem na sexta-feira, às 9h.' })
  await run(soulHand, 'channels.say', { canal: soulRoom, text: 'Combinado: na quinta à noite está tudo em caixas.' })

  const herRoom = (await ask<{ channel: { id: string } }>('create', { name: 'sala-sua' })).channel.id
  for (const agent of [soulBeing, otherBeing]) await ask('join', { channel: herRoom, agent })
  await ask('say', { channel: herRoom, text: 'Esta sala é minha. Bem-vindos!' })
  await run(soulHand, 'channels.say', { canal: herRoom, text: 'Obrigado pelo convite.' })
  await run(otherHand, 'channels.say', { canal: herRoom, text: 'Cheguei também.' })
  if (args.hidden) await thinkingIsTheSpeech(page, soulHand, soulBeing, async file => { await page.screenshot({ path: join(out, `${file}.png`) }) })
  await sleep(1500) // the cursor is past what was said
  soulHand.stop()
  await startSoul(home, soulKey, soulBeing)

  const first = await page.evaluate(() => window.__tether.activeDesk())
  const slotId = (await client!.request({ t: 'create', kind: 'soul', cwd: soulHome, name: 'Agente de prova', start: true })).slot!.slotId
  const { desk, sign } = await inNewDesk(page, slotId, 'mesa-do-soul')
  await giveDesk(desk, soulBeing)
  await sign.filter({ hasText: LIMITED }).waitFor()

  /** Brings a room to the front of the first desk, its members' column open and `there` drawn in it. */
  const room = async (id: string, name: string, there: string): Promise<void> => {
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, name] as const)
    const view = (): Promise<PaneSnapshot | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i), id)
    await until(`the box of ${name}`, 30_000, async () => (await view())?.composer)
    await sleep(1000) // the pane has its width: the column is open or not
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    if (!(await view())?.column.shown) await pane.locator('.ch-bar [data-id="channels.members"]').click()
    await pane.locator(there).first().waitFor()
  }
  const photo = async (file: string): Promise<void> => {
    if (!args.hidden) return
    await sleep(500)
    await page.screenshot({ path: join(out, `${file}.png`) })
  }
  await photo('3-mesa-do-soul')
  await page.evaluate(d => window.__tether.switchDesk(d), first)
  await room(herRoom, 'sala-sua', '.ch-mrow [data-act="remove"]')
  await photo('2-sala-sua')
  await room(soulRoom, 'sala-do-soul', '.ch-mrow.ch-me .ch-take')
  await photo('1-sala-do-soul')
  if (args.hidden) {
    await askSoul(ask, herRoom)
    await identitiesOpen(page, soulRoom, soulBeing, otherBeing, photo, soulBio)
    // An agent with a tab goes to it, in the other desk.
    await ask('join', { channel: herRoom, agent: slotId })
    const agent = `.ch-pane[data-channel="${herRoom}"] .ch-mrow[data-member="${slotId}"] .ch-ident`
    await room(herRoom, 'sala-sua', `.ch-mrow[data-member="${slotId}"]`)
    const row = await identityHas(page, agent, 'o nome do agente com guia', { circle: 0, icon: 1, square: 1, name: 1 }, true)
    if (row) {
      await page.locator(agent).click()
      check(await until('the desk of the agent', 10_000, async () => (await page.evaluate(() => window.__tether.activeDesk())) === desk).then(() => true, () => false), 'o clique no agente não foi à guia dele')
      check(await page.locator(USER_CARD).count() === 0, 'o clique no agente abriu um cartão')
    }
    return
  }

  console.log(`
Pronto. É uma casa de prova, separada do seu tether.
1. #sala-do-soul, à frente: o dono é o soul. Nos membros, passe o mouse num agente: a caixa de marcar e os botões de moderar aparecem, embora o canal não seja seu. Na linha "Você", "Tornar-me dono deste canal" passa o canal para você.
2. #sala-sua, na guia ao lado: o canal é seu, e só nele aparece "Dar canal…". Compare.
3. Mesa "mesa-do-soul", no alto: na barra de status da guia se lê "${LIMITED}". Passe o mouse para ver o motivo.
4. Clique no círculo ou no nome do soul para ver o cartão dele, e em "Você" para ver e editar o seu (é o desta casa de prova: o que você escrever ali não vai para o seu tether).
Escreva numa sala e o soul responde. Feche a janela para terminar (ou Ctrl+C aqui).
`)
  await windowClosed(page)
}

/** The card of a user, open. */
const USER_CARD = 'dialog[data-dialog="channels.user-card"]'

/**
 * What the identities of a room of the soul open: the soul's, its card (with `bio`, when it is known); hers, her own, with "Editar"; and
 * nothing for Outra, a being that is an agent.
 */
async function identitiesOpen(page: Page, channel: string, being: string, other: string, photo: (file: string) => Promise<void>, bio?: string): Promise<void> {
  const pane = `.ch-pane[data-channel="${channel}"]`
  const card = page.locator(USER_CARD)
  const opens = async (selector: string, who: string, there: string, file: string): Promise<void> => {
    if (!await identityHas(page, selector, who, { circle: 1, icon: 0, square: 0, name: 1 }, true)) return
    await page.locator(selector).first().click()
    const shown = check(await card.locator(there).first().waitFor({ timeout: 10_000 }).then(() => true, () => false), `o clique em ${who} não mostrou o cartão`)
    if (shown) await photo(file)
    if (await card.count() === 0) return
    if (bio !== undefined && there === '.uc-bio') check(await card.locator('.uc-bio').innerText() === bio, 'o cartão do soul não traz o que ele escreveu')
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
  }
  await opens(`${pane} .ch-msgs .ch-who > .ch-ident[data-agent="${being}"]`, 'o nome do soul', '.uc-bio', '4-cartao-do-soul')
  await opens(`${pane} .ch-mrow.ch-me .ch-ident`, '"Você"', '.uc-edit', '5-cartao-dela')

  const outra = `${pane} .ch-mrow[data-member="${other}"] .ch-ident`
  if (!await identityHas(page, outra, 'o nome da Outra', { circle: 0, icon: 1, square: 1, name: 1 }, false)) return
  await page.locator(outra).click()
  await sleep(500)
  check(await page.locator('dialog[open], #peek[data-open="true"]').count() === 0, 'o clique no nome da Outra abriu alguma coisa')
}

/** An identity is one element with these pieces, a button or plain. False when it is not on the page. */
async function identityHas(page: Page, selector: string, who: string, parts: { circle: number; icon: number; square: number; name: number }, opens: boolean): Promise<boolean> {
  const whole = page.locator(selector).first()
  if (!check(await whole.waitFor().then(() => true, () => false), `${who} não aparece como um conjunto só`)) return false
  const seen = await whole.evaluate(e => {
    const count = (s: string): number => e.querySelectorAll(s).length
    return {
      parts: { circle: count('.ch-round'), icon: count('.ch-em:not(.ch-round)'), square: count(':is(.aid-letter, .ch-emblem):not(.ch-round)'), name: count('.ch-author, .ch-oname') },
      looks: [e.tagName === 'BUTTON', (e as HTMLElement).tabIndex >= 0, getComputedStyle(e).cursor === 'pointer'],
    }
  })
  check(JSON.stringify(seen.parts) === JSON.stringify(parts), `${who} tem as peças ${JSON.stringify(seen.parts)}, e não ${JSON.stringify(parts)}`)
  check(seen.looks.every(x => x === opens), `${who} ${opens ? 'não ' : ''}parece clicável: ${JSON.stringify(seen.looks)}`)
  return true
}

/**
 * What a soul says it is doing is its next speech, still without the text: the same place, bar and identity, and only the body
 * changes. By the hand of the soul (`hand`) before its program is up, in a room of its own that nobody else speaks in, so it spends
 * nothing of a real one.
 */
async function thinkingIsTheSpeech(page: Page, hand: Being, being: string, photo: (file: string) => Promise<void>): Promise<void> {
  const says = (ok: unknown, en: string, pt: string): boolean => check(ok, args.show ? pt : en)
  const id = (await run(hand, 'channels.create', { name: 'sala-do-pensamento' })).channel.id as string
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
  await page.evaluate(i => window.__tether.ext.channels.open(i, 'sala-do-pensamento'), id)
  await until('the box of sala-do-pensamento', 30_000, async () => (await page.evaluate(i => window.__tether.ext.channels.view(i), id))?.composer)
  await sleep(1000) // the pane has its width

  const list = `.ch-pane[data-channel="${id}"] .ch-msgs`
  const wait = `${list} > .ch-wait[data-agent="${being}"]`
  const ident = `${wait} > .ch-who > .ch-ident`
  const doing = (text: string | null): Promise<unknown> => run(hand, 'channels.doing', { canal: id, text })
  const think = async (text: string): Promise<void> => {
    await doing(text)
    await page.locator(`${wait} > .ch-wait-text`).filter({ hasText: text }).waitFor()
    await sleep(300)
  }
  const stop = async (): Promise<void> => { await doing(null); await page.locator(wait).waitFor({ state: 'detached' }) }
  const speak = async (text: string): Promise<void> => {
    await run(hand, 'channels.say', { canal: id, text })
    await page.locator(`${list} > .ch-msg`).filter({ hasText: text.split('\n')[0]! }).waitFor()
    await sleep(300)
  }
  const rows = (): Promise<number> => page.locator(`${list} > *`).count()

  type Box = { x: number; y: number; up: number; h: number }
  type Place = { bar: Box; ident?: Box; body: Box; top: number; tall: number }
  /** Where the bar (the row), the identity and the body are: `y` in the view, `up` from the end of the conversation. */
  const place = (what: 'wait' | 'speech'): Promise<Place> => page.evaluate(([sel, waiting]) => {
    const m = document.querySelector<HTMLElement>(sel)!
    const row = [...m.querySelectorAll<HTMLElement>(waiting ? ':scope > .ch-wait' : ':scope > .ch-msg')].at(-1)!
    const edge = m.getBoundingClientRect()
    const box = (e: Element): Box => {
      const b = e.getBoundingClientRect()
      return { x: b.left - edge.left, y: b.top - edge.top, up: m.scrollHeight - m.scrollTop - (b.top - edge.top), h: b.height }
    }
    const who = row.querySelector(':scope > .ch-who > .ch-ident')
    return { bar: box(row), ...(who ? { ident: box(who) } : {}), body: box(row.querySelector(waiting ? ':scope > .ch-wait-text' : ':scope > .ch-speech')!), top: m.scrollTop, tall: m.scrollHeight }
  }, [list, what === 'wait'] as const)
  const same = (a: Place, b: Place, en: string, pt: string): void => {
    const near = (p: Box | undefined, q: Box | undefined): boolean => p === undefined || q === undefined ? p === q : (['x', 'y', 'up', 'h'] as const).every(k => Math.abs(p[k] - q[k]) <= 1)
    const ok = near(a.bar, b.bar) && near(a.ident, b.ident) && near(a.body, b.body) && Math.abs(a.top - b.top) <= 1 && Math.abs(a.tall - b.tall) <= 1
    says(ok, `${en}: ${JSON.stringify(a)} | ${JSON.stringify(b)}`, `${pt}: ${JSON.stringify(a)} | ${JSON.stringify(b)}`)
  }

  // At every change and every frame: while a speech is waited for, none of its author's is newer than the wait.
  type Watch = { both: number; stop(): void }
  await page.evaluate(([sel, member]) => {
    const m = document.querySelector<HTMLElement>(sel)!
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
    ;(globalThis as unknown as { __waits: Watch }).__waits = watch
  }, [list, being] as const)

  // ---- a first speech, with its header ----
  await think('lendo a sala')
  await photo('pensando')
  const before = await place('wait')
  says(before.ident, 'the waiting speech has the identity', 'a fala à espera não tem a identidade')
  const first = await page.locator(ident).elementHandle()
  for (const text of ['abrindo a lista', 'vendo isso']) await think(text)
  says(await first?.evaluate((e, sel) => e === document.querySelector(sel), ident), 'after two changes of the words the identity is the same element', 'a troca do texto do pensamento recriou a identidade')
  same(before, await place('wait'), 'and nothing moved', 'a troca do texto do pensamento moveu a fala à espera')
  await page.locator(wait).hover()
  await sleep(300)
  const extras = await page.locator(`${wait} :is(.ch-hb, .ch-msg-more, .ch-dest, .ch-role, time), ${wait}[data-seq], ${wait}[tabindex]`).count()
  says(extras === 0, `with the pointer on it: ${extras} of what only a speech has`, `a fala à espera tem ${extras} coisa(s) que só uma fala tem`)
  await page.locator(ident).focus()
  await speak('Li a sala: está tudo certo.')
  await photo('respondeu')
  same(before, await place('speech'), 'the answer is where the waiting speech was', 'a resposta não nasceu no lugar do pensamento')
  says(await page.locator(wait).count() === 0, 'and nothing waits', 'a espera ficou depois da resposta')
  says(await page.evaluate(sel => document.activeElement === [...document.querySelectorAll(`${sel} > .ch-msg`)].at(-1)?.querySelector('.ch-ident'), list), 'the focus went from one identity to the other', 'o foco não passou para a identidade da resposta')

  // ---- the next one, right after his own: no header in either ----
  await think('pensando mais um pouco')
  const next = await place('wait')
  says(next.ident === undefined, 'right after a speech of his, the waiting one has no header', 'logo depois de uma fala dele, a fala à espera repetiu o cabeçalho')
  await speak('E mais isto.')
  same(next, await place('speech'), 'and the answer is in its place', 'a resposta sem cabeçalho não nasceu no lugar do pensamento')

  // ---- he gives up ----
  const drawn = await rows()
  await think('procurando na internet')
  await stop()
  says(await rows() === drawn, `he gave up: ${drawn} rows before, ${await rows()} after`, 'o pensamento sem resposta deixou alguma coisa na conversa')

  // ---- a conversation taller than the pane; the notices of the silence give the next speech a header ----
  await speak(Array.from({ length: 60 }, (_, i) => `Linha ${i + 1}.`).join('\n\n'))
  for (const on of [true, false]) await run(hand, 'channels.quiet', { canal: id, on })
  await sleep(1500)
  await think('lendo a lista')
  const low = await place('wait')
  says(low.top > 0 && low.ident, 'a conversation that scrolls, and a waiting speech with its header', 'a conversa comprida não rolou, ou a espera saiu sem cabeçalho')
  // The line goes, comes back after a while, and only then the speech comes.
  await stop()
  await sleep(2500)
  await think('vendo isso')
  same(low, await place('wait'), 'the wait that comes back is where it was', 'a espera que voltou não nasceu no mesmo lugar')
  await speak('Esta é a resposta.')
  same(low, await place('speech'), 'and the answer is in its place, at the end of a long conversation', 'no fim de uma conversa comprida, a resposta não nasceu no lugar do pensamento')

  // ---- one that comes after the speech is a new one, under it ----
  const after = await rows()
  await think('conferindo de novo')
  const under = await page.evaluate(sel => [...document.querySelectorAll(`${sel} > :is(.ch-msg, .ch-wait)`)].at(-1)?.classList.contains('ch-wait'), list)
  says(under, 'a new thought waits under the speech', 'o pensamento novo não abriu uma espera abaixo da fala')
  await stop()
  says(await rows() === after, 'and goes without a mark', 'o pensamento novo deixou alguma coisa na conversa')

  const both = await page.evaluate(() => { const w = (globalThis as unknown as { __waits: Watch }).__waits; w.stop(); return w.both })
  says(both === 0, `a wait and the new speech of the same one together: ${both} time(s)`, `a espera e a fala nova do mesmo membro apareceram juntas ${both} vez(es)`)
}

/** Asks the soul what it has on Wednesday and prints what it said. `cites`: what the answer must have; without it, any answer does. */
async function askSoul(ask: Ask, channel: string, cites?: RegExp): Promise<boolean> {
  const question = 'o que eu tenho na quarta?'
  const asked = Date.now()
  await ask('say', { channel, text: question })
  let answers: string[] = [], firstAt = 0
  await until('the answer of the soul', 90_000, async () => {
    const said = (await ask<{ lines: { kind: string; body: string }[] }>('history', { channel })).lines.filter(l => l.kind === 'message').map(l => l.body)
    answers = said.slice(said.lastIndexOf(question) + 1)
    if (answers.length > 0) firstAt ||= Date.now()
    return answers.some(text => cites?.test(text) ?? true)
  }).catch(() => undefined)
  const whole = answers.join('\n')
  if (!check(answers.length > 0, `o soul não respondeu a "${question}" em 90 segundos`)) return false
  console.log(`O soul respondeu em ${((firstAt - asked) / 1000).toFixed(1).replace('.', ',')} s: ${whole}`)
  if (cites) check(cites.test(whole), `NÃO: a resposta não cita o dentista. A fala inteira: ${whole}`)
  return true
}

/**
 * Watches a room of the person while a real soul answers in it, from before the question. What it gives back is called once the soul
 * answered: it waits until 10 s after the answer (`cites`: what the answer has, as in askSoul) and checks that the soul was seen
 * thinking, that the speech was born where it was, and that no wait was born after the answer. It asks the soul for nothing.
 */
async function watchAnswer(page: Page, channel: string): Promise<(cites?: RegExp) => Promise<void>> {
  type At = { x: number; y: number }
  /** `waits`: when each wait was born; `spoke`: the new speeches; `from` and `to`: the bar of the last wait and of the speech that came for it, with the rows of the conversation. */
  type Seen = { waits: number[]; spoke: { at: number; text: string }[]; from?: At & { rows: number }; to?: At & { rows: number }; stop(): void }
  type Held = { __answer: Seen }
  await page.evaluate(sel => {
    const m = document.querySelector<HTMLElement>(sel)!
    const speeches = (): HTMLElement[] => [...m.querySelectorAll<HTMLElement>(':scope > .ch-msg[data-seq]:not(.ch-me)')]
    const known = new Set(speeches().map(e => e.dataset.seq))
    let waiting = false, on = true
    const seen: Seen = { waits: [], spoke: [], stop: () => { on = false; changes.disconnect() } }
    // At every change: a wait that is there with a new speech is one born after it.
    const look = (): void => {
      const fresh = speeches().filter(e => !known.has(e.dataset.seq))
      for (const e of fresh) { known.add(e.dataset.seq); seen.spoke.push({ at: Date.now(), text: e.textContent ?? '' }) }
      const waits = m.querySelector(':scope > .ch-wait') !== null
      if (waits && (!waiting || fresh.length > 0)) seen.waits.push(Date.now())
      waiting = waits
    }
    const changes = new MutationObserver(look)
    changes.observe(m, { childList: true, subtree: true, characterData: true })
    // At every frame, once it is painted: where the bar is in the conversation, however far it scrolled.
    const old = new Set(known)
    const place = (e: HTMLElement): At & { rows: number } => {
      const b = e.getBoundingClientRect(), edge = m.getBoundingClientRect()
      return { x: b.left - edge.left, y: b.top - edge.top + m.scrollTop, rows: m.childElementCount }
    }
    const measure = (): void => {
      if (!on || seen.to || m.clientWidth === 0) return
      const born = speeches().find(e => !old.has(e.dataset.seq))
      const wait = m.querySelector<HTMLElement>(':scope > .ch-wait')
      if (born && seen.from) seen.to = place(born)
      else if (!born && wait) seen.from = place(wait)
    }
    const frame = (): void => { if (on) { setTimeout(measure, 0); requestAnimationFrame(frame) } }
    look()
    frame()
    ;(globalThis as unknown as Held).__answer = seen
  }, `.ch-pane[data-channel="${channel}"] .ch-msgs`)

  return async cites => {
    const read = (): Promise<Omit<Seen, 'stop'>> => page.evaluate(() => { const { waits, spoke, from, to } = (globalThis as unknown as Held).__answer; return { waits, spoke, from, to } })
    const answerIn = ({ spoke }: Omit<Seen, 'stop'>): number | undefined => (spoke.find(s => cites?.test(s.text) ?? true) ?? spoke.at(-1))?.at
    // The history has the answer before the screen does.
    const at = await until('the answer on the screen', 10_000, async () => answerIn(await read())).catch(() => undefined)
    if (!check(at !== undefined, 'a resposta do soul não apareceu na #sala-sua')) return
    await sleep(Math.max(0, at! + 10_000 - Date.now()))
    const { waits, spoke, from, to } = await read()
    await page.evaluate(() => (globalThis as unknown as Held).__answer.stop())
    note(`the answer on the screen: ${JSON.stringify({ waits, spoke: spoke.map(s => s.at), at, from, to })}`)
    check(waits.some(t => t < spoke[0]!.at), 'o soul respondeu sem que a espera aparecesse na #sala-sua')
    const late = waits.filter(t => t >= at!)
    check(late.length === 0, `depois da resposta do soul nasceram ${late.length} espera(s) na #sala-sua, a primeira ${((late[0]! - at!) / 1000).toFixed(1).replace('.', ',')} s depois`)
    // Anything else that came in moves the place: there is nothing to compare then.
    if (!from || !to || from.rows !== to.rows) console.log('Não comparei o lugar da resposta com o da espera: outra coisa entrou na conversa, ou uma das duas não chegou a ser medida.')
    else check(Math.abs(from.x - to.x) <= 1 && Math.abs(from.y - to.y) <= 1, `a resposta do soul não nasceu no lugar da espera: ${JSON.stringify(from)} | ${JSON.stringify(to)}`)
  }
}

/**
 * Loaded by Electron before the app: until `__shown`, a window is there and paints, but with no opacity, no click, no focus and no
 * button on the taskbar, and no system notice comes out. So the person does not see the proof being made.
 */
const UNSEEN = `const { app, Notification } = require('electron')
const windows = globalThis.__unseen = new Set()
app.on('browser-window-created', (_event, w) => {
  if (globalThis.__shown) return
  windows.add(w)
  // Electron tells neither of these back: what was last asked is kept.
  const told = w.__told = {}
  for (const name of ['setIgnoreMouseEvents', 'setSkipTaskbar']) {
    const own = w[name]
    w[name] = value => { told[name] = value; own.call(w, value) }
  }
  w.once('closed', () => windows.delete(w))
  w.setOpacity(0)
  w.setIgnoreMouseEvents(true)
  w.webContents.setBackgroundThrottling(false)
  w.show = () => { w.showInactive(); w.setSkipTaskbar(true) }
})
const show = Notification.prototype.show
Notification.prototype.show = function () { if (globalThis.__shown) show.call(this) }
`

/** Shows the window that UNSEEN kept from sight; with `--off-screen`, where it is and without the focus. */
const reveal = (): Promise<void> => app!.evaluate(({ BrowserWindow }, offScreen) => {
  const kept = globalThis as unknown as { __shown?: boolean; __unseen: Set<Electron.BrowserWindow> }
  kept.__shown = true
  for (const w of kept.__unseen) {
    delete (w as { show?: unknown }).show // the one of its class is back
    w.setOpacity(1)
    w.setIgnoreMouseEvents(false)
    w.setSkipTaskbar(false)
    w.webContents.setBackgroundThrottling(true)
  }
  const main = BrowserWindow.getAllWindows()[0]!
  if (offScreen) return main.showInactive()
  main.show()
  main.focus()
}, args['off-screen'])

/** `--off-screen`: the window as the person would have it, but beyond every monitor; then it is closed as she would close it. */
async function revealOffScreen(page: Page, shown: () => Promise<void>): Promise<void> {
  const state = () => app!.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0]! as Electron.BrowserWindow & { __told?: { setIgnoreMouseEvents?: boolean; setSkipTaskbar?: boolean } }
    const b = w.getBounds()
    const away = screen.getAllDisplays().every(({ bounds: d }) => b.x >= d.x + d.width || b.x + b.width <= d.x || b.y >= d.y + d.height || b.y + b.height <= d.y)
    return { away, bounds: b, opacity: w.getOpacity(), visible: w.isVisible(), focused: w.isFocused(), ignoresMouse: w.__told?.setIgnoreMouseEvents, skipsTaskbar: w.__told?.setSkipTaskbar }
  })
  const held = (ok: boolean, what: string): void => { if (check(ok, what)) console.log(`Certo: ${what}`) }
  await app!.evaluate(({ BrowserWindow, screen }) => {
    const displays = screen.getAllDisplays()
    const right = Math.max(...displays.map(d => d.bounds.x + d.bounds.width))
    BrowserWindow.getAllWindows()[0]!.setPosition(right + displays.reduce((sum, d) => sum + d.bounds.width, 0), 0)
  })
  await sleep(1000) // Windows has had time to pull it back
  const before = await state()
  note(`before the reveal: ${JSON.stringify(before)}`)
  if (!before.away) {
    check(false, `o Windows trouxe a janela para dentro de um monitor (${JSON.stringify(before.bounds)}): encerro sem revelar`)
    return
  }
  held(before.opacity === 0, `antes, a opacidade é 0 (lida: ${before.opacity})`)
  held(before.ignoresMouse === true, 'antes, a janela ignora o mouse (o Electron não deixa ler: é o último pedido feito)')
  await reveal()
  const after = await state()
  note(`after the reveal: ${JSON.stringify(after)}`)
  held(after.away, `depois, a janela continua fora dos monitores (${JSON.stringify(after.bounds)})`)
  held(after.visible, 'depois, a janela está visível')
  held(after.opacity === 1, `depois, a opacidade é 1 (lida: ${after.opacity})`)
  held(!after.focused, 'depois, a janela não tomou o foco')
  held(after.ignoresMouse === false, 'depois, a janela aceita o mouse (último pedido feito)')
  held(after.skipsTaskbar === false, 'depois, a janela está na barra de tarefas (último pedido feito)')
  if (after.away) {
    await shown()
    await sleep(2000)
  }
  const closed = windowClosed(page).then(() => true)
  await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() }).catch(() => {}) // the app may leave before it answers
  held(await Promise.race([closed, sleep(60_000).then(() => false)]), 'a janela fechou')
  held(app === undefined, 'o app saiu sozinho')
}

/** With how many calls left the guide warns her, once. */
const CALLS_LOW = 20

/** What the guide says in #comece-aqui, a speech for each. `folder`: where the two examples are. */
const guideSays = (soul: string, folder: string): { text: string; files?: boolean }[] => [
  { text: `**Aqui ninguém responde: escreva na #sala-sua, à direita.** Esta sala é só para ler.

Esta é uma casa de prova. Nada daqui vai para o seu tether.

O soul daqui se chama ${soul} e é uma cópia do que fala com você na sala #prova, com a memória dele. Ele lembra do que viveu. As salas são novas, e as conversas antigas não aparecem. O que for feito aqui fica na cópia: o soul da #prova não fica sabendo.

Nesta prova ele pode pensar ${MAX_CALLS} vezes, e cada resposta costuma usar de 5 a 8.${MAX_CALLS > CALLS_LOW ? ` Eu aviso quando restarem ${CALLS_LOW}.` : ''}

Para terminar, feche a janela.` },
  { text: `**1. Diga “oi”** na #sala-sua, à direita. Depois pergunte: “o que eu tenho na quarta?”. Ele lembra.` },
  { text: `**2. Mostre uma imagem e um PDF.** Os dois estão nesta mensagem e também nesta pasta:

\`${folder}\`

Arraste a imagem para a #sala-sua, depois o PDF, e pergunte o que há neles. Pode usar os seus.`, files: true },
  { text: `**3. Peça algo grande.** Por exemplo: “compara as propostas dos fornecedores e me monta uma planilha”. Ele mostra o plano. Responda “pode”, e o arquivo vem na conversa.` },
  { text: `**4. Fale em duas salas.**

1. Clique na #sala-sua, à direita, e escreva: “me conta em poucas linhas como foi a minha semana”. Envie.
2. Sem esperar a resposta, clique na guia #sala-do-soul, no alto deste lado. Ela cobre este guia; para voltar, clique na guia #comece-aqui.
3. Na #sala-do-soul, escreva: “me sugere três nomes para um gato”. Envie.
4. Observe: cada resposta chega na sala em que você perguntou, sem misturar os assuntos.
5. Na #sala-do-soul, escreva: “esta sala pode esperar, cuida primeiro da #sala-sua”. Envie.
6. Observe o que ele responde: ele deve dizer que entendeu qual sala vem primeiro.` },
  { text: `**5. Deixe o soul mandar.** A #sala-do-soul é dele. Peça ali: “silencia a Outra”. Depois: “pode me silenciar”. No lugar da caixa de escrever aparecem o motivo e o botão “Devolver minha voz”. Clique nele para voltar a falar; a sala continua do soul.` },
  { text: `**6. Veja os cartões.** Faça na #sala-do-soul.

1. Clique no círculo ou no nome do soul, em qualquer fala dele. Abre o cartão que ele escreveu.
2. Clique em “Fechar”.
3. Clique em “Você”, numa fala sua ou na lista de membros. Abre o seu cartão.
4. Clique em “Editar”, escreva algo em “Bio” e clique em “Salvar”. O cartão é desta casa de prova, e não vai para o seu tether.
5. Clique na Outra, na lista de membros. Ela é um agente sem guia: não abre nada.` },
  { text: `**7. Abra a mesa “mesa-do-soul”**, no alto. Na barra de status da guia se lê “limitada”. Passe o mouse ali para ver o motivo.` },
]

/** The proof with the real soul: all is made and the soul is up before the window shows. */
async function showReal(page: Page, ask: Ask, soul: { id: string; name: string; files: string }, soulKey: string, soulBeing: string, otherKey: string, otherBeing: string, guideKey: string, guideBeing: string): Promise<void> {
  await app!.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    const area = screen.getPrimaryDisplay().workAreaSize
    w.setSize(Math.min(1600, area.width), Math.min(940, area.height))
    w.center()
  })
  await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
  const photo = async (file: string): Promise<void> => {
    if (!args.hidden) return
    await sleep(500)
    await page.screenshot({ path: join(out, `${file}.png`) })
  }

  // By the soul's own key and identity, before it connects. Only it speaks in a room where it is: a speech of anybody else there
  // would cost a call to the model.
  const soulHand = await connect(home, soulKey, 'cursor-soul-hand', { identity: { type: 'soul', id: soul.id, name: soul.name } })
  const soulRoom = (await run(soulHand, 'channels.create', { name: 'sala-do-soul' })).channel.id as string
  await run(soulHand, 'channels.join', { canal: soulRoom, agent: otherBeing })
  await run(soulHand, 'channels.say', { canal: soulRoom, text: 'Oi! Abri esta sala para a gente conversar.' })
  const { card } = await run(soulHand, 'users.card', {})
  if (!card || Object.keys(card).length === 0) await run(soulHand, 'users.card', { set: { avatar: '🌱', bio: 'Sou uma cópia do soul da sala #prova, com a memória dele, para você experimentar.' } })
  const otherHand = await connect(home, otherKey, 'cursor-outra')
  await run(otherHand, 'users.card', { set: { avatar: 'O', bio: 'Estou na sala do soul só para fazer companhia. Não respondo.' } })

  const herRoom = (await ask<{ channel: { id: string } }>('create', { name: 'sala-sua' })).channel.id
  await ask('join', { channel: herRoom, agent: soulBeing })

  const startRoom = (await ask<{ channel: { id: string } }>('create', { name: 'comece-aqui' })).channel.id
  // The guide's from here on: only the owner of a room can take her voice in it.
  await ask('give', { channel: startRoom, to: guideBeing })
  const guide = await connect(home, guideKey, 'cursor-guia')
  const uploads = readdirSync(soul.files, { withFileTypes: true }).filter(f => f.isFile()).map(f => ({ name: f.name, base64: readFileSync(join(soul.files, f.name)).toString('base64') }))
  for (const { text, files } of guideSays(soul.name, soul.files)) await run(guide, 'channels.say', { canal: startRoom, text, ...(files ? { uploads } : {}) })
  await run(guide, 'channels.mute', { canal: startRoom, agent: 'user' })

  const first = await page.evaluate(() => window.__tether.activeDesk())
  const slotId = (await client!.request({ t: 'create', kind: 'soul', cwd: soulHome, name: 'Agente de prova', start: true })).slot!.slotId
  const { desk, sign } = await inNewDesk(page, slotId, 'mesa-do-soul')
  await giveDesk(desk, soulBeing)
  await sign.filter({ hasText: `${soul.name} pela mesa · limitada` }).waitFor()
  await photo('4-mesa-do-soul')

  // The list of what to try and the room of the soul are tabs of one side, and her room is the other: what is told is read while she
  // writes, and the two rooms of the soul can be on the screen together.
  await page.evaluate(d => window.__tether.switchDesk(d), first)
  if (args.hidden) await thinkingIsTheSpeech(page, soulHand, soulBeing, photo)
  soulHand.stop()
  const open = async (id: string, name: string): Promise<void> => {
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, name] as const)
    // Where she may not speak, the reason stands in the place of the box.
    const barred = page.locator(`.ch-pane[data-channel="${id}"] .ch-composer-slot .ch-barred`)
    await until(`the box of ${name}`, 30_000, async () => (await page.evaluate(i => window.__tether.ext.channels.view(i), id))?.composer || await barred.count() > 0)
    await sleep(1000)
  }
  /** Leaves the members' column of the room in front open or closed. */
  const members = async (id: string, shown: boolean): Promise<void> => {
    const isShown = async (): Promise<boolean | undefined> => (await page.evaluate(i => window.__tether.ext.channels.view(i), id))?.column.shown
    if (await isShown() === shown) return
    await page.locator(`.ch-pane[data-channel="${id}"] .ch-bar [data-id="channels.members"]`).click()
    await until(`the members' column ${shown ? 'open' : 'closed'}`, 10_000, async () => await isShown() === shown)
  }
  await open(soulRoom, 'sala-do-soul')
  await members(soulRoom, true)
  await open(startRoom, 'comece-aqui')
  const beside = await page.evaluate(() => window.__tether.runCommand('frame.new-empty.right'))
  if (beside !== 'ran') note(`no frame beside (${beside}): the three rooms are tabs`)
  await open(herRoom, 'sala-sua')
  await open(startRoom, 'comece-aqui')
  await members(startRoom, false) // it would push the steps down
  const startBox = page.locator(`.ch-pane[data-channel="${startRoom}"] .ch-composer-slot`)
  check(await startBox.locator('.ch-barred').count() === 1 && await startBox.locator('textarea').count() === 0, 'a #comece-aqui ainda aceita escrita')
  /**
   * #comece-aqui at the beginning of the guide: its first speech whole in view or, in a window too low for it, from its top. The pane
   * takes a scroll that comes while its size changes for that change and goes back to the end, so it is put there again until it stays.
   */
  const atTheStart = async (when: string): Promise<void> => {
    const list = page.locator(`.ch-pane[data-channel="${startRoom}"] .ch-msgs`)
    const look = (place: boolean) => list.evaluate((m, put) => {
      const first = m.querySelector('.ch-msg[data-seq]')
      if (!first) return { ok: false, top: NaN, bottom: NaN, height: m.clientHeight }
      const edge = m.getBoundingClientRect().top + m.clientTop
      const at = () => { const b = first.getBoundingClientRect(); return { top: b.top - edge, bottom: b.bottom - edge } }
      if (put) {
        m.scrollTop = 0
        const { top, bottom } = at()
        m.scrollTop = Math.max(0, Math.min(top, Math.ceil(bottom - m.clientHeight)))
      }
      const { top, bottom } = at()
      const isTall = bottom - top > m.clientHeight
      return { ok: top >= -1 && (isTall ? top <= 1 : bottom <= m.clientHeight + 1), top, bottom, height: m.clientHeight }
    }, place)
    const follows = (): Promise<boolean | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i)?.scroll.stick, startRoom)
    let seen = await look(false), stays = 0
    for (let n = 0; n < 20 && stays < 2; n++) {
      if (!seen.ok || await follows()) { stays = 0; await look(true) } else stays++
      await sleep(400)
      seen = await look(false)
    }
    note(`#comece-aqui ${when}: ${JSON.stringify(seen)}`)
    check(stays >= 2 && seen.ok, `${when}, a primeira fala do guia não está inteira à vista em #comece-aqui (de ${Math.round(seen.top)} a ${Math.round(seen.bottom)}, numa lista de ${seen.height} de altura)`)
  }
  await atTheStart('na montagem')

  up!.child.stdin!.write('go\n')
  await upSays('o soul ficar pronto', UP_READY_MS, said => said.ready)

  /** Something happened to the soul: a short line for who runs this, and the guide says it in her room. */
  const tell = (line: string, text: string): void => {
    if (ending) return
    console.log(line)
    void run(guide, 'channels.say', { canal: startRoom, text }).catch(e => console.log(`O guia não conseguiu avisar na sala: ${(e as Error).message}`))
  }
  let warnedLow = false
  up!.onLine = ({ left, stall }) => {
    if (left === 0) tell('O soul gastou as chamadas desta prova.', 'O soul já pensou todas as vezes que podia nesta prova e não responde mais. Me avise na conversa que eu abro de novo.')
    else if (left !== undefined && left <= CALLS_LOW && !warnedLow) {
      warnedLow = true
      tell(`Restam ${left} chamadas do soul.`, `O soul ainda pode pensar ${left} ${left === 1 ? 'vez' : 'vezes'}.`)
    }
    if (stall !== undefined) {
      const seconds = String(stall).replace('.', ',')
      tell(`A máquina parou por ${seconds} segundos.`, `O computador parou por ${seconds} segundos. Não foi o soul.`)
    }
  }
  const fell = (): void => {
    if (ending || up!.said.left === 0) return // with the calls spent it may leave: that was said
    check(false, `o soul saiu antes da hora: ${up!.said.why ?? `código ${up!.code}`}`)
    tell('A janela continua aberta, sem o soul.', 'O soul parou e não responde mais. Me avise na conversa que eu abro de novo.')
  }
  if (up!.code !== undefined) fell()
  else up!.onExit = fell

  await atTheStart('antes de mostrar a janela')
  if (args['off-screen']) return revealOffScreen(page, () => atTheStart('com a janela mostrada'))
  if (!args.hidden) {
    await reveal()
    await atTheStart('com a janela mostrada')
    console.log('Pronto: a janela está na tela.')
    return windowClosed(page)
  }

  console.log('Pronto, sem janela.')
  await photo('1-comece-aqui')
  const cites = basename(soulPath) === 'show-soul.mjs' ? /dentista/i : undefined
  const answered = await watchAnswer(page, herRoom)
  if (await askSoul(ask, herRoom, cites)) await answered(cites)
  await photo('2-sala-sua')
  await open(soulRoom, 'sala-do-soul')
  const pane = page.locator(`.ch-pane[data-channel="${soulRoom}"]`)
  const rows = await pane.locator('.ch-mrow').count()
  const [bar, head] = [await pane.locator('.ch-sub').first().innerText(), await pane.locator('.ch-mhead').innerText()]
  const numberIn = (text: string): number => Number(/\d+/.exec(text)?.[0] ?? NaN)
  check(rows > 0 && numberIn(bar) === rows && numberIn(head) === rows, `#sala-do-soul: a lista tem ${rows} linhas, o cabeçalho diz "${bar}" e a lista diz "${head.replace(/\s+/g, ' ')}"`)
  await photo('3-sala-do-soul')
  await identitiesOpen(page, soulRoom, soulBeing, otherBeing, photo)
}

/** Waits for the person to close the window, and for the app to leave by itself. */
async function windowClosed(page: Page): Promise<void> {
  const running = app!
  await new Promise<void>(closed => { page.once('close', () => closed()); running.once('close', () => closed()) })
  if (ending) return
  const launcher = running.process()
  const gone = await until('the app to leave', 20_000, () => launcher.exitCode !== null || launcher.signalCode !== null).catch(() => false)
  if (!gone || ending) return // the cleanup ends it
  app = undefined
  await until('its helpers to leave', 15_000, async () => (await findProcesses({ name: 'electron.exe', cmdIncludes: home })).length === 0).catch(() => false)
}

async function flight(): Promise<void> {
  if (!existsSync(soulPath)) throw new Error(`there is no soul at ${soulPath}`)
  mkdirSync(join(soulHome, 'outbox'), { recursive: true })
  const stale = args.show || args['no-build'] ? staleDist() : undefined
  if (args['no-build'] && stale) throw new Error(`--no-build: ${stale}; run without it`)
  if (args.show) console.log(stale ? 'O app construído está velho: construindo de novo, leva um pouco…' : 'O app construído está em dia.')
  if (stale || !(args.show || args['no-build'])) {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    if (build.status !== 0) throw new Error('app build failed')
  }

  // ---- the tether, the beings, the rooms of the person ----
  home = tempHome()
  note(`test house (it stays): ${home}`)
  if (args.show) console.log(real ? 'Preparando a prova. A janela só aparece quando tudo estiver pronto.' : 'Preparando a prova. Espere o "Pronto" antes de clicar na janela…')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({
    trayNoticeShown: true,
    extensions: { enabled: ['soul'], disabled: ['web-bridge', 'browser', 'skills'], channels: { sendDelay: '0' } },
  }))
  const pipe = uniquePipe(home)
  const registry = new BeingRegistry(home, note)
  // The soul has no power of the person: in a room of hers it is a member and no more.
  const { being, keyPath } = await registry.add('Voo', { desks: 'own', house: 'no' })
  const other = await registry.add('Outra', { desks: 'all', house: 'yes' })
  const third = await registry.add(real ? 'Guia da prova' : 'Terceira', { desks: 'own', house: 'no' })
  const realSoul = real ? await startUp(home, keyPath, being.id) : undefined
  const unseen = join(out, 'unseen.cjs')
  if (real && !args.hidden) writeFileSync(unseen, UNSEEN)
  app = await _electron.launch({ executablePath: electronPath, args: [...(real && !args.hidden ? ['-r', unseen] : []), mainPath], env: { ...process.env as Record<string, string>, TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SOUL_CMD: PARKED, ...(args.show && !args.hidden ? {} : { TETHER_E2E_HIDDEN: '1' }) } })
  // The launch put handlers of its own, which leave the process on Ctrl+C before the cleanup is over.
  for (const signal of real ? END_SIGNALS : ['SIGINT', 'SIGHUP'] as const) { process.removeAllListeners(signal); process.on(signal, interrupted) }
  appMain = await claimElectron(app, root)
  seenPids.add(appMain.pid)
  const page: Page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => note(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 90_000 })
  client = await DaemonClient.open(pipe, 'app', { home })
  daemon = await claim(client.hello.pid, { cmdIncludes: daemonMain, what: 'tetherd' })
  seenPids.add(daemon.pid)
  const ask = async <T>(name: string, input: unknown): Promise<T> => (await client!.request({ t: 'ext-request', ext: 'channels', name, args: input })).result as T
  if (realSoul) return showReal(page, ask, realSoul, keyPath, being.id, other.keyPath, other.being.id, third.keyPath, third.being.id)
  if (args.show) return show(page, ask, keyPath, being.id, other.keyPath, other.being.id)

  const make = async (name: string): Promise<string> => {
    const id = (await ask<{ channel: { id: string } }>('create', { name })).channel.id
    await ask('join', { channel: id, agent: being.id })
    return id
  }
  const a = await make('voo-a'), b = await make('voo-b')
  await ask('join', { channel: a, agent: other.being.id })
  check(true, `tether up (tetherd ${daemon.pid}), being ${being.id} in voo-a and voo-b`)

  type Line = { seq: number; kind: string; from: { type?: string; id: string; role?: string }; body: string; files?: { name: string }[]; deletedAt?: string }
  const said = async (channel: string): Promise<Line[]> => (await ask<{ lines: Line[] }>('history', { channel })).lines.filter(l => l.kind === 'message')
  const soulId = (): string => readFileSync(join(work, 'identity-id'), 'utf8').trim()
  const view = (channel: string): Promise<PaneSnapshot | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i), channel)
  const photo = async (channel: string, name: string, file: string): Promise<void> => {
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [channel, name] as const)
    await until(`the box of ${name}`, 30_000, async () => (await view(channel))?.composer)
    await sleep(1000) // the lines and the images of the room are drawn
    await page.screenshot({ path: join(out, `${file}.png`) })
  }

  /** The person speaks: when, in ms of this machine, and the number of her line. */
  const say = async (channel: string, text: string): Promise<{ at: number; seq: number }> => {
    const at = Date.now()
    await ask('say', { channel, text })
    const line = (await said(channel)).filter(l => l.from.type === 'human' && l.body === text).at(-1)
    if (!line) throw new Error(`the line of the person is not there: ${text}`)
    return { at, seq: line.seq }
  }
  /** The turns the soul began in a room since `from` (an index of its lines): their times, in ms. */
  const turns = (channel: string, from: number): number[] =>
    lines.slice(from).flatMap(l => { const m = new RegExp(`turn at (\\d+): tether:[^ ]+:${channel}$`).exec(l); return m ? [Number(m[1])] : [] })
  const turn = (channel: string, from: number, ms = 60_000): Promise<number> => until(`a turn in ${channel}`, ms, () => turns(channel, from)[0])
  const settled = (channel: string, from: number): Promise<unknown> => soulSays(new RegExp(`${channel}: (settled|nothing new)`), from)

  type Got = Record<string, any>
  /** The person asks something of the soul in a room, and it says there what the hand or the tether gave it. */
  const command = async (channel: string, text: string): Promise<{ got: Got; at: number }> => {
    const from = lines.length
    const { at, seq } = await say(channel, text)
    const got = await until(`the answer to "${text}"`, 90_000, async () => {
      for (const line of (await said(channel)).filter(l => l.seq > seq && l.from.id === soulId())) {
        for (const row of line.body.split('\n').filter(r => r.startsWith('resultado: '))) {
          const result = JSON.parse(row.slice('resultado: '.length)) as { did: string; got: Got }
          if (result.did === text) return result.got
        }
      }
      return undefined
    })
    await settled(channel, from)
    return { got, at }
  }
  const short = (got: unknown): string => JSON.stringify(got)?.slice(0, 300)
  /** The room as the app lists it (a closed one too), and the agents in it. */
  const roomNow = async (id: string): Promise<Got> => (await ask<{ channels: Got[] }>('list', { closed: true })).channels.find(c => c.id === id) ?? {}
  const agentsIn = async (id: string): Promise<string[]> => (await ask<{ members: { id: string }[] }>('members', { channel: id, agents: true })).members.map(m => m.id)

  await step('0. what the soul is doing is its next speech, waiting for the text', async () => {
    // By its own key and identity, before its program is up; the program goes on from the same cursor.
    writeFileSync(join(work, 'identity-id'), randomUUID())
    const hand = await connect(home, keyPath, join('work', 'chat.cursor'), { identity: { type: 'soul', id: soulId(), name: SOUL_NAME } })
    try {
      await thinkingIsTheSpeech(page, hand, being.id, async file => { await page.screenshot({ path: join(out, `0-${file}.png`) }) })
      await sleep(1500) // the cursor is past what was said
    } finally {
      hand.stop()
    }
  })

  await startSoul(home, keyPath, being.id)

  await step('1. a new chat: what is said opens the turn at once', async () => {
    const from = lines.length
    const { at } = await say(b, 'Primeira fala nesta sala.')
    const ms = await turn(b, from) - at
    check(ms < 3000, `the turn began ${ms} ms after the speech`)
    await settled(b, from)
  })

  await step('2. a room that waits 20 s, another that does not, and two speeches in one turn', async () => {
    const { got } = await command(a, 'ponha 20 segundos de espera aqui')
    check(got.seconds === 20 && !got.why, `set_chat_wait: ${short(got)}`)
    await soulQuiet()
    const from = lines.length
    const one = await say(a, 'Um, na sala que espera.')
    await sleep(5000)
    const inB = lines.length
    const between = await say(b, 'No meio, na outra sala.')
    const msB = await turn(b, inB) - between.at
    check(msB < 3000, `voo-b: the turn began ${msB} ms after the speech, while voo-a waited`)
    await sleep(4000)
    const two = await say(a, 'Dois, ainda dentro da espera.')
    const ms = await turn(a, from) - one.at
    check(ms > 18_000 && ms < 25_000, `voo-a: the turn began ${ms} ms after the first speech`)
    await settled(a, from)
    await soulQuiet()
    const blocks = lines.slice(from).filter(l => new RegExp(`${a}: block of 2: ${one.seq} ${two.seq}$`).test(l))
    check(turns(a, from).length === 1 && blocks.length === 1, `${turns(a, from).length} turn(s) in voo-a, ${blocks.length} block with ${one.seq} and ${two.seq}`)
  })

  await step('3. the wait is taken back from the other room while something waits', async () => {
    const from = lines.length
    const one = await say(a, 'Três, à espera.')
    await sleep(2000)
    const { got, at } = await command(b, 'ponha 0 segundos de espera em voo-a')
    const began = await turn(a, from)
    check(got.seconds === 0 && !got.why, `set_chat_wait from voo-b: ${short(got)}`)
    check(began - at < 4000 && began - one.at < 15_000, `voo-a: the turn began ${began - at} ms after the order, ${began - one.at} ms after the speech`)
    await settled(a, from)
  })

  await step('4. the soul dies and comes back: the wait stays, and what waited is attended', async () => {
    await command(b, 'ponha 20 segundos de espera em voo-a')
    await soulQuiet()
    let from = lines.length
    const one = await say(a, 'Quatro, dita antes de ele cair.')
    await soulSays(new RegExp(`arrived at \\d+: ${a} `), from)
    await sleep(3000)
    await stopSoul()
    check(turns(a, from).length === 0, 'it was killed with the speech still waiting')
    from = lines.length
    await startSoul(home, keyPath, being.id)
    const ms = await turn(a, from) - one.at
    check(ms > 18_000, `what waited was attended ${ms} ms after it was said`)
    await settled(a, from)
    await soulQuiet()
    from = lines.length
    const next = await say(a, 'Cinco, depois da volta.')
    const again = await turn(a, from) - next.at
    check(again > 18_000 && again < 25_000, `after it came back a speech of voo-a waited ${again} ms`)
    await settled(a, from)
    const { got } = await command(b, 'quais as esperas')
    check(got.chats?.some((c: Got) => c.name === 'voo-a' && c.seconds === 20), `chat_waits: ${short(got)}`)
    await command(b, 'ponha 0 segundos de espera em voo-a')
  })

  let soulRoom = ''
  await step('5. what a room offers, in one of its own and in one of another', async () => {
    const made = await command(b, 'crie a sala voo-soul')
    soulRoom = made.got.channel?.id ?? ''
    check(soulRoom, `channels.create by the soul: ${short(made.got)}`)
    const { got: own } = await command(soulRoom, 'o que esta sala oferece')
    const { got: hers } = await command(a, 'o que esta sala oferece')
    const runs = (got: Got): string[] => (got.youMayAlso ?? []).map((m: Got) => m.run)
    check(own.yourRole === 'owner' && runs(own).includes('channels.mute') && runs(own).includes('channels.rename'), `its own: ${own.yourRole}, may ${runs(own).join(' ')}`)
    check(hers.yourRole === 'member' && !runs(hers).includes('channels.mute') && !runs(hers).includes('channels.rename'), `of the person: ${hers.yourRole}, may ${runs(hers).join(' ')}`)
    check(hers.sendsFiles?.maxFiles > 0 && hers.sendsFiles?.maxTotalBytes > 0 && hers.opensFiles?.imageBytes > 0, `limits: ${short({ sendsFiles: hers.sendsFiles, opensFiles: hers.opensFiles })}`)
  })

  const outra = await connect(home, other.keyPath, 'cursor-outra')
  const call = async (id: string, input: Record<string, unknown>): Promise<{ data: Got; error?: string }> => {
    const r = await outra.call('run', { id, input })
    const out = r.structuredContent as { ok?: boolean; message?: string; output?: { data?: Got } } | undefined
    return r.isError || !out?.ok ? { data: {}, error: out?.message ?? r.content?.[0]?.text ?? 'refused' } : { data: out.output?.data ?? {} }
  }
  const sent = { 'foto.png': png(), 'nota.txt': Buffer.from('Uma nota da pasta dele, para a sala.\n') }
  const withFiles = async (): Promise<Line[]> => (await said(a)).filter(l => l.files?.length)

  await step('6. it sends an image and a text of its folder', async () => {
    for (const [name, bytes] of Object.entries(sent)) writeFileSync(join(soulHome, 'outbox', name), bytes)
    const { got } = await command(a, 'mande outbox/foto.png outbox/nota.txt')
    check(got.id, `post_message with files: ${short(got)}`)
    const line = (await withFiles()).filter(l => l.from.id === soulId()).at(-1)
    check(line, `the line ${line?.seq} with ${line?.files?.map(f => f.name).join(', ')}`)
    for (const [name, bytes] of Object.entries(sent)) {
      const read = await call('channels.attachment', { canal: 'voo-a', seq: line!.seq, file: name, bytes: true })
      const there = Buffer.from(String(read.data.bytes ?? ''), 'base64')
      check(sha(there) === sha(bytes), `${name}: in its folder ${sha(bytes).slice(0, 12)}, in the room ${read.error ?? sha(there).slice(0, 12)}`)
    }
    await photo(a, 'voo-a', '1-files-of-the-soul')
  })

  await step('7. a file outside its folder, and one with the name of a secret', async () => {
    writeFileSync(join(work, 'fora.txt'), 'Um arquivo fora da pasta dele.\n')
    writeFileSync(join(soulHome, '.env'), 'Conteudo inventado para o voo.\n')
    const before = (await withFiles()).length
    for (const [path, why] of [['../fora.txt', /outside/], ['.env', /secret/]] as const) {
      const { got } = await command(a, `mande ${path}`)
      check(got.done === false && why.test(got.why ?? ''), `${path}: ${short(got)}`)
    }
    const after = (await withFiles()).length
    check(after === before, `nothing left: ${before} line(s) with files before, ${after} after`)
  })

  await step('8. in its own room it renames, silences and gives the voice back', async () => {
    const joined = await call('channels.join', { canal: 'voo-soul' })
    check(!joined.error, `Outra joins its room${joined.error ? `: ${joined.error}` : ''}`)
    const renamed = await command(soulRoom, 'na sala voo-soul renomeie para voo-alma')
    check(renamed.got.changed === true, `rename: ${short(renamed.got)}`)
    const muted = await command(soulRoom, 'na sala voo-alma cale Outra')
    check(muted.got.muted && !muted.got.refused, `mute: ${short(muted.got)}`)
    const held = await call('channels.say', { canal: 'voo-alma', text: 'Posso falar?' })
    check(/calado/.test(held.error ?? ''), `the muted one tries to speak: ${held.error ?? 'IT SPOKE'}`)
    await photo(soulRoom, 'voo-alma', '2-muted')
    const unmuted = await command(soulRoom, 'na sala voo-alma devolva a voz a Outra')
    check(!unmuted.got.refused, `unmute: ${short(unmuted.got)}`)
    const spoke = await call('channels.say', { canal: 'voo-alma', text: 'Voltei a falar.' })
    check(!spoke.error, `and now it speaks${spoke.error ? `: ${spoke.error}` : ''}`)
    await soulQuiet()
    await photo(soulRoom, 'voo-alma', '3-voice-given-back')
  })

  let sideRoom = ''
  await step('8b. every other gesture a room of its own promises, in one apart', async () => {
    sideRoom = (await command(b, 'crie a sala voo-gestos')).got.channel?.id ?? ''
    check(sideRoom, 'the soul made voo-gestos')
    // Asked from voo-b, so that it answers also while voo-gestos is quiet or closed.
    const does = async (verb: string, input: Got): Promise<Got> => (await command(b, `chame channels.${verb} com ${JSON.stringify({ canal: sideRoom, ...input })}`)).got
    const done = (what: string, got: Got, ok: unknown): boolean => check(!got.refused && !got.why && ok, `${what}: ${short(got)}`)
    const outraIn = async (): Promise<boolean> => (await agentsIn(sideRoom)).includes(other.being.id)

    done('puts Outra in', await does('join', { agent: other.being.id }), await outraIn())
    done('takes Outra out', await does('remove', { agent: other.being.id }), !await outraIn())
    done('puts Outra back', await does('join', { agent: other.being.id }), await outraIn())

    done('quiets the room', await does('quiet', { on: true }), (await roomNow(sideRoom)).quiet)
    const held = await call('channels.say', { canal: sideRoom, text: 'Falo no silêncio?' })
    check(held.error, `Outra in the quiet room: ${held.error ?? 'IT SPOKE'}`)
    done('gives the room its voice back', await does('quiet', { on: false }), !(await roomNow(sideRoom)).quiet)
    const spoke = await call('channels.say', { canal: sideRoom, text: 'Agora falo.' })
    check(!spoke.error, `and Outra speaks${spoke.error ? `: ${spoke.error}` : ''}`)
    await soulQuiet()

    const own = await does('say', { text: 'Uma fala minha, por corrigir.' })
    const edited = await does('edit', { seq: own.seq, text: 'Uma fala minha, corrigida.' })
    done('edits its own speech', edited, (await said(sideRoom)).some(l => l.seq === own.seq && l.body === 'Uma fala minha, corrigida.'))
    const pinned = await does('pin', { seq: own.seq })
    done('pins it', pinned, (await ask<{ pins: { seq: number }[] }>('pins', { channel: sideRoom })).pins.some(p => p.seq === own.seq))
    const gone = await does('say', { text: 'Uma fala minha, por apagar.' })
    const deleted = await does('delete', { seq: gone.seq, confirm: true })
    const husk = (await said(sideRoom)).find(l => l.seq === gone.seq)
    done('deletes one', deleted, husk?.deletedAt && husk.body === '')
    const listed = await does('members', {})
    const inRoom = (await ask<{ members: unknown[] }>('members', { channel: sideRoom })).members.length
    done('lists who is in it', listed, listed.members?.length === inRoom && listed.members.some((m: Got) => m.id === soulId() && m.role === 'owner') && listed.members.some((m: Got) => m.name === 'Outra'))

    const poll = await does('poll', { question: 'Seguimos?', to: ['Outra'] })
    done('opens a poll', poll, poll.seq)
    const shut = await does('poll-close', { poll: poll.seq })
    done('closes it', shut, shut.poll === poll.seq)
    const asked = await call('channels.poll', { canal: sideRoom, question: 'E você, segue?', to: [being.id] })
    check(asked.data.seq, `Outra opens a poll that calls the soul${asked.error ? `: ${asked.error}` : ''}`)
    await soulQuiet()
    const vote = await does('vote', { poll: asked.data.seq, vote: '1' })
    type Result = { result?: { tally: { option: number; voters: { id: string }[] }[] } }
    const kept = (await ask<{ polls: (Result & { seq: number })[] }>('history', { channel: sideRoom })).polls.find(p => p.seq === asked.data.seq)
    done('votes in it', vote, kept?.result?.tally.some(t => t.option === 1 && t.voters.some(v => v.id === being.id)))
    await soulQuiet()

    done('closes the room', await does('close', {}), (await roomNow(sideRoom)).closed)
    done('reopens it', await does('reopen', {}), !(await roomNow(sideRoom)).closed)
    const given = await does('give', { to: 'Outra' })
    done('gives the room to Outra', given, (await roomNow(sideRoom)).owner?.id === other.being.id)
    const left = await does('leave', {})
    done('leaves', left, !(await agentsIn(sideRoom)).includes(being.id))
  })

  await step('9. the same in a room of the person is refused', async () => {
    const renamed = await command(a, 'na sala voo-a renomeie para tomada')
    check(/dono/.test(renamed.got.refused ?? ''), `rename: ${short(renamed.got)}`)
    const muted = await command(a, 'na sala voo-a cale Outra')
    check(/dono/.test(muted.got.refused ?? ''), `mute: ${short(muted.got)}`)
  })

  /**
   * The checkbox of a member's row, by the real mouse: out of sight with the pointer away, in sight with it on the row, and at the left
   * of the identity, in a column of its own.
   */
  const hoverShowsCheckbox = async (channel: string, member: string, file: string): Promise<void> => {
    const row = page.locator(`.ch-pane[data-channel="${channel}"] .ch-mrow[data-member="${member}"]`)
    const look = (): Promise<{ seen: boolean; wide: number; gap: number } | undefined> => row.evaluate(e => {
      const cli = e.querySelector('.ch-cli'), mark = e.querySelector('.ch-cli .ch-ck'), ident = e.querySelector('.ch-ident')
      if (!cli || !mark || !ident) return undefined
      const box = cli.getBoundingClientRect()
      return { seen: getComputedStyle(mark).visibility === 'visible', wide: box.width, gap: ident.getBoundingClientRect().left - box.right }
    })
    await row.waitFor()
    await page.mouse.move(2, 2)
    await sleep(200)
    const away = await look()
    check(away && !away.seen && away.wide > 0, `with the mouse away the checkbox keeps its column and is not seen: ${short(away) ?? 'NO CHECKBOX'}`)
    const at = await row.boundingBox()
    if (!at) throw new Error('the row of the member has no place on the screen')
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 5 })
    await sleep(200)
    const over = await look()
    check(over?.seen && over.wide >= 16 && over.gap >= 0, `with the mouse on the row it is seen, at the left of the identity: ${short(over) ?? 'NO CHECKBOX'}`)
    await page.screenshot({ path: join(out, `${file}.png`) })
  }

  await step('9b. on the screen: in a room of another the gestures of who commands it, and the way to take it', async () => {
    const pane = (channel: string) => page.locator(`.ch-pane[data-channel="${channel}"]`)
    /** What of who commands it is drawn in the pane: the bar's by `data-id`, the members' by `data-act` (their buttons have both). */
    const drawn = (channel: string): Promise<string[]> => pane(channel)
      .locator('.ch-bar [data-id="channels.join"], .ch-bar [data-id="channels.reserve"], .ch-madd:not(.ch-take), .ch-mpick-btn, .ch-mrow [data-act="mute"], .ch-mrow [data-act="unmute"], .ch-mrow [data-act="deafen"], .ch-mrow [data-act="remove"]')
      .evaluateAll(els => els.map(e => { const { id, act } = (e as HTMLElement).dataset; return (e.closest('.ch-mrow') ? act : id) ?? e.className }))
    const menuOpen = async (open: () => Promise<void>): Promise<string[]> => {
      await open()
      await page.locator('#ctx-menu').waitFor()
      return page.locator('#ctx-menu li[data-row-id]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.rowId ?? ''))
    }
    const menuShut = async (): Promise<void> => { await page.keyboard.press('Escape'); await page.locator('#ctx-menu').waitFor({ state: 'detached' }) }
    const more = (channel: string) => (): Promise<void> => pane(channel).locator('.ch-head .ch-more').click()
    const COMMANDS = ['join', 'reserve', 'mute', 'remove', 'quiet', 'deafen-all', 'rename', 'give', 'close', 'reopen'].map(id => `channels.${id}`)
    const has = (rows: string[], ...ids: string[]): boolean => ids.every(id => rows.includes(`channels.${id}`))
    const commandsIn = (rows: string[]): string => rows.filter(id => COMMANDS.includes(id)).join(' ') || 'none'
    const DRAWN = ['channels.join', 'channels.reserve', 'mute', 'remove']
    const column = async (channel: string): Promise<void> => {
      if (!(await view(channel))?.column.shown) await pane(channel).locator('.ch-bar [data-id="channels.members"]').click()
      await pane(channel).locator('.ch-mrow.ch-me').waitFor()
    }
    const badge = (channel: string, row: string): Promise<string[]> => pane(channel).locator(`${row} .ch-nrole .ch-role`).allTextContents()
    const take = page.locator('dialog.ask[data-dialog="channels.take"]')
    /** The speeches with "dono" or the crown: how many are drawn, and whose they are. `soul`: how many speeches the soul has there. */
    const owned = async (channel: string): Promise<{ badges: number; crowns: number; of: string[]; soul: number }> => {
      const rows = ((await view(channel))?.rows ?? []).filter(r => r.kind === 'say' || r.kind === 'poll')
      const heads = pane(channel).locator('.ch-msgs .ch-who')
      return {
        badges: await heads.locator('.ch-role', { hasText: /^dono$/ }).count(), crowns: await heads.locator('.ch-ident .crown').count(),
        of: rows.filter(r => r.role === 'dono' || r.crown).map(r => r.name ?? ''), soul: rows.filter(r => r.name === SOUL_NAME).length,
      }
    }
    /** Every speech of the soul wears them, and no other. */
    const soulWears = (o: Awaited<ReturnType<typeof owned>>): boolean => o.soul > 0 && o.of.length === o.soul && o.of.every(name => name === SOUL_NAME) && o.badges > 0 && o.crowns === o.badges

    await photo(soulRoom, 'voo-alma', '3b-room-of-another')
    await column(soulRoom)
    await pane(soulRoom).locator('.ch-mrow[data-member] [data-act="more"]').first().waitFor()
    const before = await drawn(soulRoom)
    check(DRAWN.every(id => before.includes(id)) && before.some(c => c.includes('ch-mpick-btn')) && before.some(c => c.includes('ch-madd')), `the gestures in the pane: ${before.join(' ') || 'none'}`)
    await hoverShowsCheckbox(soulRoom, other.being.id, '3b-hover-in-a-room-of-a-being')
    const rows = await menuOpen(more(soulRoom))
    await menuShut()
    check(has(rows, 'take', 'join', 'mute', 'remove', 'quiet', 'rename', 'close') && !has(rows, 'give'), `the room's menu has the way to take it, and all but giving it: ${commandsIn(rows)}`)
    const speech = await menuOpen(() => pane(soulRoom).locator('.ch-msg:not(.ch-me)').last().click({ button: 'right' }))
    await menuShut()
    check(speech.includes('channels.pin'), `the menu of another's speech pins it: ${speech.join(' ')}`)
    const soulRow = `.ch-mrow[data-member="${being.id}"]`
    check((await badge(soulRoom, '.ch-mrow.ch-me')).length === 0 && (await badge(soulRoom, soulRow)).includes('dono'), 'the badge "dono" is on the soul, none on her')
    const speeches = await owned(soulRoom)
    check(soulWears(speeches), `"dono" and the crown are on the soul's speeches: ${short(speeches)}`)
    await page.screenshot({ path: join(out, '3b-room-of-another.png') })

    try {
      await pane(soulRoom).locator('.ch-mrow.ch-me .ch-take').click()
      await take.waitFor()
      const words = await take.locator('.message').innerText()
      check(/O canal passa a ser seu\. .+ deixa de ser dono e continua como membro\./.test(words), `it asks first: ${words}`)
      check((await roomNow(soulRoom)).owner?.kind === 'agent', 'and nothing changed yet')
      await take.locator('[data-choice="take"]').click()
      await pane(soulRoom).locator('.ch-take').waitFor({ state: 'detached' })
      check((await roomNow(soulRoom)).owner?.kind === 'user', 'the room is hers')
      await pane(soulRoom).locator('.ch-mrow [data-act="remove"]').first().waitFor()
      const after = await drawn(soulRoom)
      check(DRAWN.every(id => after.includes(id)), `the gestures are still in the pane, with no reopening: ${after.join(' ')}`)
      const now = await menuOpen(more(soulRoom))
      await menuShut()
      check(!now.includes('channels.take') && ['join', 'mute', 'remove', 'rename', 'give', 'close'].every(id => now.includes(`channels.${id}`)), `the room's menu: ${now.join(' ')}`)
      check((await badge(soulRoom, '.ch-mrow.ch-me')).includes('dono') && !(await badge(soulRoom, soulRow)).includes('dono'), 'the badge "dono" is on her')
      const taken = await owned(soulRoom)
      check(taken.soul > 0 && taken.badges === 0 && taken.crowns === 0 && taken.of.length === 0, `no speech has "dono" or the crown now: ${short(taken)}`)
      await page.screenshot({ path: join(out, '3c-taken-on-the-screen.png') })
    } finally {
      // Back to the soul, for the next step to take it by request.
      await ask('give', { channel: soulRoom, to: being.id })
    }
    await pane(soulRoom).locator('.ch-take').waitFor()
    const again = await drawn(soulRoom)
    check(DRAWN.every(id => again.includes(id)), `given back to the soul with the pane open, the gestures stay: ${again.join(' ') || 'none'}`)
    const back = await owned(soulRoom)
    check(soulWears(back), `and its speeches have "dono" and the crown again: ${short(back)}`)

    // A closed room of another, by the menu: it stays closed until she reopens it.
    if (!sideRoom || (await roomNow(sideRoom)).owner?.id !== other.being.id) {
      check(false, 'the closed room on the screen was not tried: voo-gestos is not of Outra (8b did not get to give it)')
      return
    }
    const closed = await call('channels.close', { canal: sideRoom })
    check(!closed.error, `Outra closes its room${closed.error ? `: ${closed.error}` : ''}`)
    await page.evaluate(i => window.__tether.ext.channels.open(i, 'voo-gestos'), sideRoom)
    await until('the closed room on the screen', 30_000, async () => (await view(sideRoom))?.closed)
    const shut = await menuOpen(more(sideRoom))
    check(has(shut, 'take', 'reopen') && !['join', 'mute', 'remove', 'rename', 'give', 'close'].some(id => has(shut, id)), `the menu of the closed room takes it or reopens it: ${shut.join(' ')}`)
    await page.locator('#ctx-menu li[data-row-id="channels.take"]').click()
    await take.waitFor()
    await take.locator('[data-choice="take"]').click()
    const taken = await until('the closed room to be hers', 15_000, async () => { const c = await roomNow(sideRoom); return c.owner?.kind === 'user' && c })
    check(taken.closed, 'it is hers and still closed')
    await until('the way to reopen it', 15_000, async () => (await view(sideRoom))?.actions.primary === 'reopen')
    check(true, 'and the bar offers to reopen it')
  })

  await step('9c. in its room the soul mutes the person and takes her out, and she comes back by taking it', async () => {
    const pane = page.locator(`.ch-pane[data-channel="${soulRoom}"]`)
    const barred = pane.locator('.ch-composer-slot .ch-barred')
    const box = pane.locator('.ch-composer-slot textarea.ch-field')
    // Asked from voo-b, where she speaks whatever the soul does in its room.
    const does = async (verb: string): Promise<Got> => (await command(b, `chame channels.${verb} com ${JSON.stringify({ canal: soulRoom, agent: 'user' })}`)).got
    const did = (what: string, got: Got): boolean => check(!got.refused && !got.why, `${what}: ${short(got)}`)
    const saying = (text: string): Promise<string | undefined> => ask('say', { channel: soulRoom, text }).then(() => undefined, (e: Error & { code?: string }) => e.code ?? e.message)
    const herSeat = async (): Promise<Got | undefined> => (await ask<{ members: Got[] }>('members', { channel: soulRoom })).members.find(m => m.id === 'user')
    /** The words where the box was, once they are `words`, with the button beside them. */
    const told = async (words: string): Promise<void> => {
      await barred.filter({ hasText: words }).waitFor()
      check(await barred.locator('.ch-barred-back').count() === 1 && await barred.locator('.ch-barred-take').count() === 1 && await box.count() === 0, `in the place of the box, her way back and the way to take it: ${await barred.innerText()}`)
    }

    const entered = await saying('Estou na sala.')
    check(!entered && await herSeat(), `she is in the room${entered ? `: ${entered}` : ''}`)
    await page.evaluate(i => window.__tether.ext.channels.open(i, 'voo-alma'), soulRoom)
    await box.waitFor()
    if (!(await view(soulRoom))?.column.shown) await pane.locator('.ch-bar [data-id="channels.members"]').click()
    await box.fill('Uma fala por terminar')

    did('the soul mutes her', await does('mute'))
    const muted = await saying('Falo calada?')
    check(muted === 'muted', `she speaks muted: ${muted ?? 'IT WAS SAID'}`)
    await told(`${SOUL_NAME} silenciou você neste canal.`)
    check((await pane.locator('.ch-mrow.ch-me .ch-nrole').innerText()).includes('sem voz'), 'her row says so')
    await page.screenshot({ path: join(out, '3d-she-is-muted.png') })

    did('it gives her voice back', await does('unmute'))
    await box.waitFor()
    check(await box.inputValue() === 'Uma fala por terminar', `what she had typed is there: ${await box.inputValue()}`)
    const spoke = await saying('Voltei a falar.')
    check(!spoke, `and she speaks${spoke ? `: ${spoke}` : ''}`)

    did('it takes her out', await does('remove'))
    const out1 = await saying('Falo de fora?')
    check(out1 === 'removed', `she speaks removed: ${out1 ?? 'IT WAS SAID'}`)
    check(!await herSeat(), 'and that does not make her a member')
    await told(`${SOUL_NAME} tirou você deste canal. Você ainda pode ler.`)
    await page.screenshot({ path: join(out, '3e-she-is-out.png') })

    try {
      await barred.locator('.ch-barred-take').click()
      await page.locator('dialog.ask[data-dialog="channels.take"] [data-choice="take"]').click()
      await box.waitFor()
      const seat = await herSeat()
      check((await roomNow(soulRoom)).owner?.kind === 'user' && seat && !seat.muted, `she takes the room, is in it and has her voice: ${short(seat)}`)
      check(await box.inputValue() === 'Uma fala por terminar', 'with what she had typed')
      const back = await saying('A sala é minha.')
      check(!back, `and she speaks${back ? `: ${back}` : ''}`)
      await box.fill('')
    } finally {
      // Back to the soul, for the next step to take it by request.
      await ask('give', { channel: soulRoom, to: being.id })
    }
  })

  await step('9d. in a room of a pane: the checkbox under the mouse, and a member silenced, given its voice, taken out and called', async () => {
    // Two parked programs: no model answers here.
    const slots: string[] = []
    const guide = async (name: string): Promise<string> => {
      const id = (await client!.request({ t: 'create', kind: 'soul', cwd: soulHome, name, start: true })).slot!.slotId
      slots.push(id)
      return id
    }
    try {
      const owner = await guide('Guia dona'), mate = await guide('Guia colega')
      const room = (await ask<{ channel: { id: string } }>('create', { name: 'voo-guia' })).channel.id
      for (const agent of [owner, mate]) await ask('join', { channel: room, agent })
      await ask('give', { channel: room, to: owner })
      check((await roomNow(room)).owner?.id === owner, 'the room is of the pane')

      await photo(room, 'voo-guia', '3f-room-of-a-pane')
      const pane = page.locator(`.ch-pane[data-channel="${room}"]`)
      if (!(await view(room))?.column.shown) await pane.locator('.ch-bar [data-id="channels.members"]').click()
      const row = pane.locator(`.ch-mrow[data-member="${mate}"]`)
      await hoverShowsCheckbox(room, mate, '3g-hover-in-a-room-of-a-pane')
      check(await pane.locator('.ch-mrow.ch-me .ch-cli').count() === 0, 'her own row has no checkbox')

      const isMuted = async (): Promise<boolean | undefined> => (await ask<{ members: { id: string; muted: boolean }[] }>('members', { channel: room })).members.find(m => m.id === mate)?.muted
      const batch = async (act: string): Promise<void> => {
        await row.hover()
        await row.locator('.ch-cli').click()
        await pane.locator('.ch-mrow.sel').waitFor()
        await pane.locator(`.ch-mhead [data-batch="${act}"]`).click()
      }
      await batch('mute')
      await until('the member to be silenced', 10_000, async () => await isMuted() === true)
      check(true, 'selected and silenced')
      await row.locator('.ch-muted-chip').first().waitFor({ state: 'attached' })
      await page.screenshot({ path: join(out, '3h-silenced-in-a-room-of-a-pane.png') })
      await batch('unmute')
      await until('the member to have its voice', 10_000, async () => await isMuted() === false)
      check(true, 'selected and given its voice back')
      await batch('remove')
      await page.locator('dialog.ask[data-dialog="channels.remove-batch"] [data-choice="remove"]').click()
      await until('the member to be out', 10_000, async () => !(await agentsIn(room)).includes(mate))
      await row.waitFor({ state: 'detached' })
      check(true, 'selected and taken out')

      await pane.locator('.ch-madd:not(.ch-take)').click()
      const picker = page.locator('dialog.picker[open]')
      await picker.waitFor()
      // Space marks a row in this picker instead of typing: search by a single word.
      await page.keyboard.type('colega')
      await picker.locator('li.pk-item', { hasText: 'Guia colega' }).first().click()
      await picker.locator('.pk-confirm').click()
      await until('the member to be back', 10_000, async () => (await agentsIn(room)).includes(mate))
      check((await roomNow(room)).owner?.id === owner, 'called back, and the room is still of the pane')
    } finally {
      // A picker left open would cover the screen for the next steps.
      const left = page.locator('dialog.picker[open]')
      for (let i = 0; i < 3 && await left.count() > 0; i++) await page.keyboard.press('Escape')
      for (const slotId of slots) await client!.request({ t: 'forget', slotId })
    }
  })

  await step('9e. the owner mutes the person and takes her out, and by her own button she comes back, the room still of the owner', async () => {
    const room = (await call('channels.create', { name: 'voo-volta' })).data.channel?.id as string | undefined
    if (!check(room, 'Outra made voo-volta')) return
    const pane = page.locator(`.ch-pane[data-channel="${room}"]`)
    const back = pane.locator('.ch-composer-slot .ch-barred .ch-barred-back')
    const box = pane.locator('.ch-composer-slot textarea.ch-field')
    await ask('say', { channel: room, text: 'Entrei na sala da Outra.' })
    await ask('join', { channel: room, agent: being.id })
    await photo(room!, 'voo-volta', '3i-room-of-the-owner')
    if (!(await view(room!))?.column.shown) await pane.locator('.ch-bar [data-id="channels.members"]').click()
    await box.fill('Uma fala por terminar')
    for (const [verb, words, state] of [['mute', 'Devolver minha voz', 'muted'], ['remove', 'Voltar ao canal', 'removed']] as const) {
      const done = await call(`channels.${verb}`, { canal: room, agent: 'user' })
      check(!done.error, `the owner: ${verb}${done.error ? `: ${done.error}` : ''}`)
      await back.waitFor()
      check(await back.innerText() === words && await box.count() === 0, `the button in the place of the box: ${await back.innerText()}`)
      check((await roomNow(room!)).person?.state === state, `she is ${short((await roomNow(room!)).person)}`)
      await hoverShowsCheckbox(room!, being.id, `3j-${state}-and-still-commands`)
      await back.click()
      await box.waitFor()
      check(await page.locator('dialog[open]').count() === 0, 'nothing was asked')
      const now = await roomNow(room!)
      check(now.person === undefined && now.owner?.id === other.being.id, `she is back, and the room is of ${now.owner?.name}`)
      check(await box.inputValue() === 'Uma fala por terminar', 'with what she had typed')
      const spoke = await ask('say', { channel: room, text: `Voltei (${verb}).` }).then(() => undefined, (e: Error) => e.message)
      check(!spoke, `and she speaks${spoke ? `: ${spoke}` : ''}`)
    }
    await box.fill('')
    await page.screenshot({ path: join(out, '3k-back-by-herself.png') })
    await soulQuiet()
  })

  await step('10. in its room the person is a member who commands it, and the owner once she takes it', async () => {
    const roleOfHers = (got: Got): string | undefined => got.members?.find((m: Got) => m.type === 'human')?.role
    const from = lines.length
    const first = await command(soulRoom, 'quem está em voo-alma')
    check(roleOfHers(first.got) === 'member', `she is ${roleOfHers(first.got)}; owner of the room: ${short(first.got.owner)}`)
    await soulSays(new RegExp(`${soulRoom}: message \\d+ from .*, role moderator`), from)
    check(true, 'what she says reaches it with role moderator')
    const doors = async (name: string, when: string): Promise<void> => {
      for (const [verb, input] of [['rename', { name }], ['mute', { agent: other.being.id }], ['unmute', { agent: other.being.id }]] as const) {
        const why = await ask(verb, { channel: soulRoom, ...input }).then(() => undefined, (e: Error) => e.message)
        check(!why, `${verb} by her door, ${when}${why ? `: ${why}` : ': done'}`)
      }
    }
    await doors('voo-moderada', 'a member')
    check((await roomNow(soulRoom)).owner?.id === being.id, 'and the room is still of the soul')
    await ask('rename', { channel: soulRoom, name: 'voo-alma' })
    await ask('give', { channel: soulRoom, to: 'user' })
    const after = await command(soulRoom, 'quem está em voo-alma')
    check(roleOfHers(after.got) === 'owner', `after taking it she is ${roleOfHers(after.got)}`)
    await doors('dela', 'the owner')
    await photo(soulRoom, 'dela', '4-hers')
  })

  await step('11. a being that says it is human is refused', async () => {
    let why = ''
    const tried = await connect(home, third.keyPath, 'cursor-terceira', {
      identity: { type: 'human', id: 'ninguem-ainda', name: 'Outra pessoa' },
      onIdentityRefused: (reason: string) => { why = reason },
    })
    check(/pessoa dona/.test(why) && !/outro usuário/.test(why), `refused: ${why || 'NOT refused'}`)
    const r = await tried.call('run', { id: 'users.list', input: {} })
    check(!JSON.stringify(r).includes('ninguem-ainda'), 'and nobody has that identity')
  })

  // The last one: a desk with an owner has a room of its own, which the other steps do without.
  await step('12. a pane in a desk given to the soul says it is limited, until the person takes the desk back', async () => {
    const slotId = (await client!.request({ t: 'create', kind: 'soul', cwd: soulHome, name: 'Guia do voo', start: true })).slot!.slotId
    try {
      const { desk, sign } = await inNewDesk(page, slotId, 'voo-mesa')
      check(await sign.count() === 0, 'in a desk of hers the header says nothing')

      const limited = async (): Promise<unknown> => (await client!.request({ t: 'list' })).slots!.find(s => s.slotId === slotId)?.limited
      await giveDesk(desk, being.id)
      await until('the limit in the state of the pane', 20_000, limited)
      await sign.filter({ hasText: LIMITED }).waitFor()
      const why = limitReason({ by: 'desk', owner: being.id, name: SOUL_NAME })
      const tip = await sign.getAttribute('title') ?? ''
      check(tip.endsWith(why), `the header says "${await sign.locator('.tx').innerText()}", with the tip "${tip}"`)
      await sleep(500)
      await page.screenshot({ path: join(out, '5-limited.png') })

      await giveDesk(desk)
      await until('the end of the limit in the state of the pane', 20_000, async () => !await limited())
      await sign.waitFor({ state: 'detached' })
      check(true, 'she takes the desk, and the sign is gone')
      await sleep(500)
      await page.screenshot({ path: join(out, '6-not-limited.png') })
    } finally {
      await client!.request({ t: 'forget', slotId })
    }
  })
}

try {
  await flight()
} catch (e) {
  if (!ending) check(false, args.show ? `a prova parou: ${(e as Error).message}` : `the flight stopped: ${(e as Error).message}`)
} finally {
  await cleanup()
  if (args.show) console.log(`Ficam só as pastas da prova: ${[out, home].filter(Boolean).join(' e ')}`)
  else {
    console.log(`photos and files: ${out}`)
    console.log(`test house: ${home || 'none'}`)
  }
}
process.exit(failed ? 1 : 0)
