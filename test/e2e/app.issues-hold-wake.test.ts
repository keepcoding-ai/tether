// E2E of the clock of the impediments (extensions/issues/daemon/hold-clock.ts, issue #138) in the REAL app: private home and pipe,
// hidden offscreen window, the app's own tetherd, five stand-in soul agents, no LLM. A stand-in opens the door's `tether` MCP server as
// Soul does, writes every message its stream brings to a file of the home, and calls the tools it is told to: a notice is observed where
// the owner receives it, and "the owner puts the step to go" is the owner's own `issues_item`.
//   launch 1: the five panes are born; one stays up, three are hibernated and one is suspended; app and tetherd are killed;
//   between:  the impeded issues are written into the home, owned by those panes, the passed deadlines already passed;
//   launch 2: every scene runs in this one boot:
//     1. boot: the app opens with five owners overdue, four of them asleep; one of these is started, the others wait;
//     2. calls: a passed deadline, another issue closing and the person's answer each call the owner, naming the issue and the step;
//     3. still impeded: a call does not move the issue; the owner's `issues_item` with `doing` does, in the record and on the screen;
//     4. asleep: the hibernated owner comes back in its session and gets its notice; a minute later the suspended one, by the delivery;
//     5. resource: the one check two minutes after the boot looks at the memory for both issues: the one that waits for 9000 GB calls
//        nobody, the one that waits for 1 GB calls its owner.
// The pace is asserted on the hours the calls have on the record, not on when a process came up, so a slow machine does not change it.
// Every scene runs even when an earlier one failed; the test fails at the end with the whole list. About 4 minutes.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-hold-wake.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import type { IssueFinder } from '../../extensions/issues/rules.ts'
import { issueFrontMatter, type HoldArgs, type Issue } from '../../extensions/issues/schema.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { findProcesses, killOwned, killTestPtyd } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { Scene } from '../unit/issues-screen-fixture.ts'
import { ask, build, follow, freeRamGB, launch, Owner, sleep, writeSettings } from './boards-kit.ts'

declare const window: any

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Limits of a wait, not delays: a loaded machine takes tens of seconds to bring a process up. */
const UP_MS = 60_000
const NOTICE_MS = 30_000
/** The clock raises one sleeping pane in this time (RAISE_MS) and looks at the machine at this interval (CHECK_MS). */
const RAISE_MS = MINUTE
const CHECK_MS = 2 * MINUTE
/** What "the first seconds" of the boot are, counted from the first call to a sleeping owner. */
const FIRST_MS = 20_000

const id = (n: number): string => `i_${String(n).padStart(7, '0')}`

// ---- the stand-in agent ----

/**
 * What runs in each pane. In the work folder it writes `starts.jsonl` (one line per launch) and, by slot, `got-<slot>.jsonl` (what the
 * MCP stream brought) and `out-<slot>.jsonl` (the outcome of each tool call); it calls the tools asked for in `do-<slot>.jsonl`. The key
 * stays in its environment: no file and no line carries it.
 */
const STUB = [
  "import { appendFileSync, existsSync, readFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  'const env = process.env, argv = process.argv, slot = env.TETHER_SLOT_ID, dir = env.HOLD_WAKE_DIR',
  "const log = (name, x) => appendFileSync(join(dir, name), JSON.stringify({ at: new Date().toISOString(), ...x }) + '\\n')",
  "const wait = (ms) => new Promise((r) => setTimeout(r, ms))",
  "const back = argv.lastIndexOf('-r')",
  "const session = back > 0 ? argv[back + 1] : 'stub-' + slot",
  "log('starts.jsonl', { slot, resumed: back > 0, session })",
  // The session report of the real client: with it the slot has a confirmed session, which a wake resumes.
  "const cwd = process.cwd()",
  "appendFileSync(env.SOUL_SESSION_REPORT, JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId: slot, agent: 'soul', kind: 'start', source: back > 0 ? 'resume' : 'startup', sessionId: session, cwd, resume: { cwd, args: ['-r', session] } }) + '\\n')",
  "process.stdout.write('READY\\r\\n')",
  "let server",
  "argv.forEach((a, i) => { if (a === '--mcp-config' && existsSync(argv[i + 1])) server = JSON.parse(readFileSync(argv[i + 1], 'utf8')).mcpServers.tether ?? server })",
  "if (!server) log('got-' + slot + '.jsonl', { failed: 'launched without the tether MCP server' })",
  "const auth = server ? server.headers.Authorization.replace('${TETHER_MCP_KEY}', env.TETHER_MCP_KEY ?? '') : ''",
  "let mcp, seq = 1",
  "const post = async (msg) => {",
  "  const r = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth, ...(mcp ? { 'mcp-session-id': mcp } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...msg }) })",
  "  const text = await r.text()",
  "  const line = text.split('\\n').find((l) => l.startsWith('data: '))",
  "  return { status: r.status, session: r.headers.get('mcp-session-id'), body: line ? JSON.parse(line.slice(6)) : undefined }",
  "}",
  "const listen = async () => {",
  "  mcp = undefined",
  "  const opened = await post({ id: seq++, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } } })",
  "  if (!opened.session) throw new Error('initialize answered ' + opened.status)",
  "  mcp = opened.session",
  "  await post({ method: 'notifications/initialized' })",
  "  const r = await fetch(server.url, { headers: { accept: 'text/event-stream', authorization: auth, 'mcp-session-id': mcp } })",
  "  log('got-' + slot + '.jsonl', { stream: r.status })",
  "  const dec = new TextDecoder()",
  "  let buf = ''",
  "  for await (const part of r.body) {",
  "    buf += dec.decode(part, { stream: true })",
  "    for (let i; (i = buf.indexOf('\\n')) >= 0; buf = buf.slice(i + 1)) {",
  "      const line = buf.slice(0, i).trim()",
  "      if (line.startsWith('data: ')) log('got-' + slot + '.jsonl', { msg: JSON.parse(line.slice(6)) })",
  "    }",
  "  }",
  "}",
  "const listening = async () => { for (;;) { try { await listen() } catch (e) { log('got-' + slot + '.jsonl', { failed: e.message }) } mcp = undefined; await wait(1000) } }",
  "const acting = async () => {",
  "  const orders = join(dir, 'do-' + slot + '.jsonl')",
  "  for (let done = 0; ; await wait(200)) {",
  "    if (!mcp || !existsSync(orders)) continue",
  "    const lines = readFileSync(orders, 'utf8').split('\\n').slice(0, -1)",
  "    for (; done < lines.length; done++) {",
  "      const o = JSON.parse(lines[done])",
  "      try {",
  "        const { status, body } = await post({ id: seq++, method: 'tools/call', params: { name: o.tool, arguments: o.args } })",
  "        log('out-' + slot + '.jsonl', { id: o.id, ok: !!body?.result && !body.result.isError, text: JSON.stringify(body ?? { status }).slice(0, 600) })",
  "      } catch (e) { log('out-' + slot + '.jsonl', { id: o.id, ok: false, text: e.message }) }",
  "    }",
  "  }",
  "}",
  "if (server) { void listening(); void acting() }",
  "setInterval(() => {}, 60000)",
].join('\n')

/** The whole lines of a file the stand-ins append to; a line still being written is left for the next look. */
const jsonl = (path: string): any[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l)) : [])

// ---- the issues ----

const HELD = 'Segundo passo'
interface Seed { number: number; title: string; owner?: { id: string; name: string }; question?: string; hold?: { reason: string; wait?: NonNullable<HoldArgs['wait']>; /** From now, in ms; negative: it passed. */ review: number; /** How long ago it was written, in ms. */ ago: number } }

/** An issue written into the home before the app starts, by the issues' own rules, at the machine's own hour. The id of its held step. */
function seed(home: string, s: Seed): string {
  const sc = new Scene(`x Primeiro passo\n${HELD}\nTerceiro passo`, { owner: s.owner ?? null })
  if (s.question) sc.ask(s.question)
  const step = sc.items.plan.find((p) => p.text === HELD)!.id
  if (s.hold) {
    const { reason, review, ago, wait = { question: sc.items.questions.at(-1)!.id } } = s.hold
    const find: IssueFinder = (ref) => { const n = Number(String(ref).replace('#', '')); return { id: id(n), number: n, closed: false } }
    sc.act((d, stamp) => applyItem(d, { ids: [step], state: 'blocked', hold: { reason, plan: 'Sigo quando isso chegar', wait, review: new Date(Date.now() + review).toISOString() } }, { ...stamp, at: new Date(Date.now() - ago).toISOString(), find }))
  }
  const updated = new Date(Date.now() - (s.hold?.ago ?? HOUR)).toISOString()
  const issue: Issue = { ...sc.issue, id: id(s.number), number: s.number, title: s.title, updated }
  const dir = join(home, 'issues', issue.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify({ ...sc.items, updated }, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), sc.description, Object.keys(issue.extra ?? {})))
  return step
}

/** Of the owner that is up. */
const DEADLINE = 41, AWAITS = 42, ASKS = 43, NO_MEMORY = 44, MEMORY = 45, AWAITED = 50
/** Of the four that sleep, the most overdue first: the order the clock takes them in. */
const OF_HIBERNATED = 61, OF_SUSPENDED = 62, OF_QUEUED = [63, 64] as const

/** Nothing of the run reaches the machine's clipboard, browser or file manager; and the hidden window is asked to paint, or input and reads may wait for a frame. */
async function takeOver(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain, clipboard, shell, BrowserWindow }) => {
    ipcMain.removeAllListeners('clipboard:write')
    ipcMain.on('clipboard:write', () => {})
    ipcMain.removeHandler('clipboard:read')
    ipcMain.handle('clipboard:read', () => '')
    Object.assign(clipboard, { writeText: () => {}, readText: () => '', write: () => {}, writeHTML: () => {}, writeRTF: () => {}, writeImage: () => {}, writeBookmark: () => {}, writeBuffer: () => {}, clear: () => {} })
    Object.assign(shell, { openExternal: async () => {}, openPath: async () => '', showItemInFolder: () => {}, beep: () => {} })
    const timer = setInterval(() => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.invalidate() }, 250)
    timer.unref()
  })
}

/** Waits for `fn`; when it gives up it says what `saw` shows. */
async function until(what: string, fn: () => Promise<boolean> | boolean, ms: number, saw: () => unknown = () => undefined): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await Promise.resolve().then(fn).catch(() => false)) return
  const seen = await Promise.resolve().then(saw).catch((e: unknown) => `(not readable: ${String(e)})`)
  throw new Error(`timed out (${ms} ms) waiting for ${what}; saw ${(JSON.stringify(seen) ?? 'nothing').slice(0, 1200)}`)
}

test('the clock of the impediments (#138): what calls the owner, the resource, the sleeping owners and a boot with many overdue', { timeout: 540_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  const work = join(home, 'work')
  mkdirSync(work, { recursive: true })
  // `soul` is off by default; `channels` turns on the delivery that reaches an agent from inside.
  writeSettings(home, { extensions: { enabled: ['issues', 'channels', 'soul'] } })
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, STUB)
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  // TETHER_NO_TRAY: no icon in the person's tray, even when the shell that runs the test asks for one.
  const env = { TETHER_SOUL_CMD: `"${process.execPath}" "${stub}"`, TETHER_NO_TRAY: '1', HOLD_WAKE_DIR: work }
  const own = new Owner()
  const failures: string[] = []
  const check = (ok: boolean, what: string): void => { if (!ok) { failures.push(what); console.log(`FAIL ${what}`) } }
  const same = (got: string | number | boolean | undefined, want: string | number | boolean, what: string): void => check(got === want, `${what}: got ${String(got)}, want ${String(want)}`)
  const scene = async (name: string, limit: number, run: () => Promise<void>): Promise<void> => {
    const t0 = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([run(), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`scene over ${limit} ms`)), limit) })])
    } catch (e) {
      check(false, `${name}: stopped: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 3).join(' / ')}`)
    } finally {
      clearTimeout(timer)
      console.log(`${name}: ${Date.now() - t0} ms`)
    }
  }

  const starts = (slot: string): any[] => jsonl(join(work, 'starts.jsonl')).filter((s) => s.slot === slot)
  /** The lines of the tether's notices that reached the agent of a slot, about one issue. */
  const told = (slot: string, n: number): string[] => jsonl(join(work, `got-${slot}.jsonl`))
    .filter((g) => g.msg?.method === 'notifications/claude/channel' && g.msg.params.meta.kind === 'notice' && g.msg.params.meta.role === 'system')
    .flatMap((g) => String(g.msg.params.content).split('\n')).filter((l) => l.startsWith(`#${n} `))
  /** The end of what an agent got, for a wait that gives up. */
  const got = (slot: string): unknown => jsonl(join(work, `got-${slot}.jsonl`)).slice(-4)
  const start = async (): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> => {
    const l = await launch(home, uniquePipe(home), env)
    own.app = l.app
    await own.claimDaemon(l.page)
    await takeOver(l.app)
    await l.page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function', undefined, { timeout: UP_MS })
    return l
  }

  try {
    // ================= launch 1: the panes, and how each one is left =================
    const t1 = Date.now()
    let { page } = await start()
    const slotOf = async (slot: string): Promise<SlotState | undefined> => ((await page.evaluate(() => window.tether.request({ t: 'list' }))).slots as SlotState[]).find((s) => s.slotId === slot)
    const desk = await page.evaluate(() => window.__tether.activeDesk() as string)
    const born = async (name: string): Promise<{ id: string; name: string }> => {
      const made = await page.evaluate(([d, n, cwd]) => window.__tether.createSlotOn({ deskId: d, kind: 'soul', cwd, profileId: 'p1', name: n, front: true }), [desk, name, work] as const) as { paneId?: string; error?: string }
      if (!made.paneId) throw new Error(`the stand-in ${name} was not created: ${made.error}`)
      const slot = made.paneId
      await until(`${name} to run with its session`, async () => { const s = await slotOf(slot); return s?.status === 'running' && s.canRestart === true }, UP_MS, async () => ({ slot: await slotOf(slot), starts: starts(slot), got: got(slot) }))
      return { id: slot, name }
    }
    const hibernated = await born('Hiberna'), suspended = await born('Suspensa'), queued = [await born('Fila Um'), await born('Fila Dois')]
    // The last one born is in front, so no sleeping pane is on screen in the next launch.
    const awake = await born('Vigia')
    const sleepers = [hibernated, suspended, ...queued]
    // The stop the pane's menu asks for: the intent goes to disk before the process stops.
    await Promise.all(sleepers.map(async (s) => {
      const why = s === suspended ? 'suspend' : 'hibernate'
      const r = await page.evaluate(([slotId, w]) => window.tether.request({ t: 'stop', slotId, why: w }), [s.id, why] as const) as { t: string; message?: string }
      if (r.t === 'error') throw new Error(`${s.name} did not stop: ${r.message}`)
    }))
    const wantOnDisk = (slot: string): string | undefined => (JSON.parse(readFileSync(slotMetaPath(home, slot), 'utf8')) as { want?: string }).want
    const layoutOnDisk = (): { text: string; asleep: string[]; suspended: string[] } => {
      const text = readFileSync(join(home, 'layout.json'), 'utf8')
      const l = JSON.parse(text) as { asleepPanes?: string[]; suspendedPanes?: string[] }
      return { text, asleep: l.asleepPanes ?? [], suspended: l.suspendedPanes ?? [] }
    }
    await until('the four to be asleep, on disk too', async () => {
      for (const s of sleepers) if ((await slotOf(s.id))?.pid !== undefined || wantOnDisk(s.id) !== (s === suspended ? 'suspended' : 'asleep')) return false
      const l = layoutOnDisk()
      return wantOnDisk(awake.id) === 'run' && l.text.includes(awake.id) && l.suspended.includes(suspended.id) && [hibernated, ...queued].every((s) => l.asleep.includes(s.id))
    }, UP_MS, () => ({ wants: [awake, ...sleepers].map((s) => [s.name, wantOnDisk(s.id)]), asleep: layoutOnDisk().asleep, suspended: layoutOnDisk().suspended }))
    await own.stop()
    const left = own.alive()
    if (left.length > 0) throw new Error(`the first launch left processes: ${left.join(', ')}`)
    console.log(`launch 1, the panes and their sleep: ${Date.now() - t1} ms`)

    // ================= between: the issues, with the owners' real ids =================
    const steps = new Map<number, string>()
    const put = (s: Seed): void => { steps.set(s.number, seed(home, s)) }
    const byDate = (number: number, owner: Seed['owner'], minutesLate: number): void => put({ number, title: `Prazo que passou, da issue ${number}`, owner, hold: { reason: 'Espera a data combinada', wait: { date: true }, review: -minutesLate * MINUTE, ago: 3 * HOUR } })
    byDate(DEADLINE, awake, 10)
    byDate(OF_HIBERNATED, hibernated, 50)
    byDate(OF_SUSPENDED, suspended, 40)
    byDate(OF_QUEUED[0], queued[0], 30)
    byDate(OF_QUEUED[1], queued[1], 20)
    put({ number: AWAITED, title: 'Ícone novo da bandeja' })
    put({ number: AWAITS, title: 'Instalador que espera o ícone', owner: awake, hold: { reason: 'Falta o ícone novo', wait: { issue: `#${AWAITED}` }, review: 20 * HOUR, ago: HOUR } })
    put({ number: ASKS, title: 'Aviso que espera a resposta', owner: awake, question: 'O aviso some sozinho?', hold: { reason: 'O aviso some sozinho?', review: 20 * HOUR, ago: HOUR } })
    // The one that never fits waits for longer: it is looked at first and does not hold the other.
    put({ number: NO_MEMORY, title: 'Medida que pede memória demais', owner: awake, hold: { reason: 'Falta memória', wait: { resource: 'memory', free: 9000 }, review: 20 * HOUR, ago: 2 * HOUR } })
    put({ number: MEMORY, title: 'Medida que cabe na memória', owner: awake, hold: { reason: 'Falta memória', wait: { resource: 'memory', free: 1 }, review: 20 * HOUR, ago: HOUR } })
    const startsBefore = new Map([awake, ...sleepers].map((s) => [s.id, starts(s.id).length]))
    /** The launches of a pane since the second boot. */
    const startsNow = (slot: string): any[] => starts(slot).slice(startsBefore.get(slot) ?? 0)

    // ================= launch 2: the scenes =================
    const boot = Date.now()
    const second = await start()
    page = second.page
    page.setDefaultTimeout(10_000)
    console.log(`launch 2, the app open with five owners overdue: ${Date.now() - boot} ms`)
    const read = (n: number): Promise<any> => ask<any>(page, 'issues', 'read', { issue: id(n) })
    const heldOf = async (n: number): Promise<any> => (await read(n)).plan.find((p: any) => p.id === steps.get(n))
    const stage = async (n: number): Promise<string> => (await read(n)).summary.stage
    /** When the clock called for the held step, as the record has it. */
    const calledAt = async (n: number): Promise<number | undefined> => { const w = (await heldOf(n))?.hold?.woke; return w ? Date.parse(w.at) : undefined }
    /** The owner's notice of one issue that says `fact`, once it reached the agent. */
    const notice = async (slot: string, n: number, fact: string, ms = NOTICE_MS): Promise<string> => {
      const which = (): string[] => told(slot, n).filter((l) => l.includes(fact))
      await until(`the owner of #${n} to be told "${fact}"`, () => which().length > 0, ms, async () => ({ about: told(slot, n), last: got(slot), hold: (await heldOf(n))?.hold, starts: startsNow(slot) }))
      return which()[0]!
    }
    /** The notice of a call names the issue, the step to review and its text. */
    const names = (line: string, n: number): void => {
      const step = steps.get(n)!
      check(line.includes(` ${step}: `) && line.includes(`"${HELD}"`), `the notice of #${n} names the step ${step}: ${line.slice(0, 300)}`)
    }
    const once = (slot: string, n: number, fact: string): void => same(told(slot, n).filter((l) => l.includes(fact)).length, 1, `notices of #${n} with "${fact}"`)
    let orders = 0
    /** A tool call made by the agent of the slot, over its own MCP session. */
    const act = async (slot: string, tool: string, args: object): Promise<void> => {
      const order = ++orders
      appendFileSync(join(work, `do-${slot}.jsonl`), `${JSON.stringify({ id: order, tool, args })}\n`)
      const out = (): any => jsonl(join(work, `out-${slot}.jsonl`)).find((o) => o.id === order)
      await until(`${tool} of the agent to answer`, () => out() !== undefined, NOTICE_MS, () => got(slot))
      if (!out().ok) throw new Error(`${tool} ${JSON.stringify(args)} was refused: ${out().text}`)
    }

    const DUE = 'o prazo para rever venceu em'
    const closedFact = `a #${AWAITED}, que este passo esperava, fechou`
    const ANSWERED = 'que continua impedido: agora é a sua vez'
    const FITS = 'a memória livre chegou a'

    await scene('1 boot: many overdue, one sleeping owner started', UP_MS + FIRST_MS + 30_000, async () => {
      const numbers = [OF_HIBERNATED, OF_SUSPENDED, ...OF_QUEUED]
      await until('the five panes to be back in the window', () => page.evaluate((l) => l.every((p) => window.__tether.panelIds().includes(p)), [awake, ...sleepers].map((s) => s.id)), UP_MS, () => page.evaluate(() => window.__tether.panelIds()))
      await until('the first sleeping owner to be started', () => startsNow(hibernated.id).length > 0, UP_MS, async () => ({ hold: (await heldOf(OF_HIBERNATED)).hold, slot: await slotOf(hibernated.id) }))
      const first = (await calledAt(OF_HIBERNATED))!
      while (Date.now() < first + FIRST_MS) await sleep(200)
      const called = await Promise.all(numbers.map(calledAt))
      const early = called.filter((at) => at !== undefined && at < first + FIRST_MS).length
      const up = sleepers.filter((s) => startsNow(s.id).some((x) => Date.parse(x.at) < first + FIRST_MS)).length
      console.log(`  in the first ${FIRST_MS / 1000} s after the first call: ${early} of ${numbers.length} sleeping owners called, ${up} started`)
      same(early, 1, 'sleeping owners called in the first seconds')
      same(up, 1, 'sleeping owners started in the first seconds')
    })

    await scene('2 calls: the deadline, the awaited issue, the answer', 3 * NOTICE_MS + UP_MS, async () => {
      names(await notice(awake.id, DEADLINE, DUE, UP_MS), DEADLINE)
      same(told(awake.id, AWAITS).length, 0, `notices of #${AWAITS} before #${AWAITED} closes`)
      same(told(awake.id, ASKS).length, 0, `notices of #${ASKS} before the answer`)
      await ask(page, 'issues', 'close', { issue: id(AWAITED) })
      names(await notice(awake.id, AWAITS, closedFact), AWAITS)
      const question = (await read(ASKS)).questions[0].id as string
      await ask(page, 'issues', 'resolve', { issue: id(ASKS), item: question, answer: 'Espera eu fechar' })
      const line = await notice(awake.id, ASKS, ANSWERED)
      check(line.includes(` ${question}: `) && line.includes(`${steps.get(ASKS)} "${HELD}"`), `the notice of the answer names the question and the step it holds: ${line.slice(0, 300)}`)
      once(awake.id, DEADLINE, DUE)
      once(awake.id, AWAITS, closedFact)
      once(awake.id, ASKS, ANSWERED)
    })

    await scene('3 still impeded until the owner moves it', 3 * NOTICE_MS + UP_MS, async () => {
      for (const n of [DEADLINE, AWAITS, ASKS]) {
        same(await stage(n), 'impeded', `#${n} after its owner was called`)
        same((await heldOf(n)).state, 'blocked', `the step of #${n} after its owner was called`)
      }
      // The word under the title, in the issue's own tab.
      const pane = `issue:${id(AWAITS)}`
      const word = (): Promise<string[]> => page.locator(`.pane-shell[data-pane="${pane}"] .is-imp`).allInnerTexts()
      await follow(second.app, `tether://issue/${id(AWAITS)}`)
      await until(`the tab of #${AWAITS} to say it is impeded`, async () => (await word()).join() === 'impedida', NOTICE_MS, async () => ({ word: await word(), panes: await page.evaluate(() => window.__tether.panelIds()) }))
      await act(awake.id, 'issues_item', { issue: `#${AWAITS}`, ids: [steps.get(AWAITS)], state: 'doing' })
      await until(`#${AWAITS} to be under way`, async () => (await stage(AWAITS)) === 'doing', NOTICE_MS, () => read(AWAITS).then((d) => d.summary))
      await until(`the tab of #${AWAITS} to stop saying it`, async () => (await word()).length === 0, NOTICE_MS, word)
      same(await stage(DEADLINE), 'impeded', `#${DEADLINE}, whose owner did nothing`)
    })

    await scene('4 asleep: the hibernated and the suspended owner', 2 * RAISE_MS + 2 * UP_MS, async () => {
      names(await notice(hibernated.id, OF_HIBERNATED, DUE, UP_MS), OF_HIBERNATED)
      names(await notice(suspended.id, OF_SUSPENDED, DUE, RAISE_MS + UP_MS), OF_SUSPENDED)
      for (const [s, n] of [[hibernated, OF_HIBERNATED], [suspended, OF_SUSPENDED]] as const) {
        once(s.id, n, DUE)
        const runs = startsNow(s.id)
        check(runs.length === 1 && runs[0].resumed === true && runs[0].session === starts(s.id)[0].session, `${s.name} came back once, in its own session: ${JSON.stringify(runs)}`)
        same(await stage(n), 'impeded', `#${n} after its owner came back`)
      }
      // The delivery says in the daemon's own log that it resumed the suspended pane.
      const log = readFileSync(join(home, 'tetherd.log'), 'utf8')
      check(log.includes(`guia suspensa ${suspended.id} retomada (entrega)`), 'the suspended pane was resumed by the delivery')
      // The one that came back acts as any owner.
      await act(hibernated.id, 'issues_item', { issue: `#${OF_HIBERNATED}`, ids: [steps.get(OF_HIBERNATED)], state: 'doing' })
      same(await stage(OF_HIBERNATED), 'doing', `#${OF_HIBERNATED} after its owner moved the step`)
      // Not asserted: whether the window still marks as hibernated a pane that came back before the layout was read.
      const marks = await page.evaluate(() => { const l = window.__tether.layout(); return { asleep: l.asleepPanes ?? [], suspended: l.suspendedPanes ?? [] } }) as { asleep: string[]; suspended: string[] }
      console.log(`  the window marks the pane that came back as hibernated: ${marks.asleep.includes(hibernated.id)}; as suspended, the other: ${marks.suspended.includes(suspended.id)}`)
    })

    await scene('5 resource: one check, one owner called', CHECK_MS + UP_MS + NOTICE_MS, async () => {
      names(await notice(awake.id, MEMORY, FITS, CHECK_MS + UP_MS), MEMORY)
      once(awake.id, MEMORY, FITS)
      same(await stage(MEMORY), 'impeded', `#${MEMORY} after its owner was called`)
      const { checks = [], summary } = await read(NO_MEMORY)
      const seen = (checks as { resource: string; at: string; free?: number }[]).find((c) => c.resource === 'memory')
      const at = await calledAt(MEMORY)
      check(seen !== undefined && Date.parse(seen.at) >= boot && seen.free !== undefined && seen.free < 9000, `the memory was looked at for #${NO_MEMORY}: ${JSON.stringify(checks)}`)
      same((await heldOf(NO_MEMORY)).hold.woke === undefined, true, `#${NO_MEMORY} has no call on the record after the check`)
      same(told(awake.id, NO_MEMORY).length, 0, `notices of #${NO_MEMORY}, whose memory is missing`)
      same(summary.stage, 'impeded', `#${NO_MEMORY} after the check`)
      console.log(`  checked ${seen ? Date.parse(seen.at) - boot : '?'} ms after the boot: ${seen?.free?.toFixed(1)} GB free; #${MEMORY} called at ${at === undefined ? '?' : at - boot} ms`)
    })

    await scene('6 pace: a minute between two sleeping owners', NOTICE_MS, async () => {
      const at = (await Promise.all([OF_HIBERNATED, OF_SUSPENDED, ...OF_QUEUED].map(calledAt))).filter((x) => x !== undefined).sort((a, b) => a - b)
      const gaps = at.slice(1).map((x, i) => x - at[i]!)
      console.log(`  ${at.length} sleeping owners called so far, ${gaps.join(', ')} ms apart`)
      check(at.length >= 2 && gaps.every((g) => g >= RAISE_MS), `the calls to sleeping owners are at least ${RAISE_MS} ms apart: ${gaps.join(', ')}`)
    })

    check(second.errors.length === 0, `the window logged errors: ${second.errors.slice(0, 5).map((e) => e.split('\n')[0]).join(' / ')}`)
  } finally {
    await own.stop()
    // A launch that failed before its tetherd was claimed: whatever still runs from this home's own executable is the test's.
    for (const d of await findProcesses({ name: process.platform === 'win32' ? 'tetherd.exe' : 'tetherd', cmdIncludes: home }).catch(() => [])) await killOwned(d, { tree: true })
    await killTestPtyd(home).catch(() => [])
    await removeHome(home)
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
  assert.equal(failures.length, 0, `${failures.length} failed:\n${failures.join('\n')}`)
})
