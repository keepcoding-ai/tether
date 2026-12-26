// The owner of a pane sees the command its agent left running in the background, with REAL Claude Code (haiku), interactive in a
// terminal of a PRIVATE tetherd (own home, pipe and pane host). The whole chain: Claude's hook writes the marker, the daemon publishes
// `SlotState.work`, and the verb `agents list`, called in the owner's name through the daemon's pipe, shows it. `agents work`, which
// needs proof of who calls, is asked by a process running in the owner's own slot, with the key this tetherd gave that launch (the key
// never leaves that environment).
// One Claude in a bench folder new and empty, outside the house; its owner is a shell slot running that process. The person types ONE
// prompt: run a command in the background (a line per second for ~25 s, exit code 3), declare its steps and end the turn. Claude
// declares them itself, by the tether's MCP tool `agents_declare`. Then nobody writes to the pane.
//   1. command alive: the pane is idle, `work` has it (title, since, an output file that exists and grows, no `end`), the text says so;
//   2. command over: `end` with the time, how it ended and code 3; the transcript has no user text but the prompt and Claude's own notice;
//   3. the command line is in no marker (`*.work.*`) of the home, at any moment, nor in the list, nor in what `work` says;
//   4. `work` says the output of the live command grew since the owner's last read (and prints, as a diagnostic, how far behind the
//      file's last sign runs), then how it ended;
//   5. `work` says which step the command is in: the count grows while it lives, agrees with the last line of the tail, and ends full.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/work.claude.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { clockOf } from '../../src/daemon/pause.ts'
import type { SlotState, SlotWorkItem } from '../../src/daemon/protocol.ts'
import { resolveClaudeCommand } from '../../src/exec/ops-agents.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { openSlot, pidAlive } from './daemon-driver.ts'
import type { Terminal } from './harness.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const TITLE = 'prova de fundo'
/** A word that exists only in the command line (and in what it prints): where it shows, the command line leaked. */
const MARK = 'zarabatana'
const STEPS = 25
const COMMAND = `for i in $(seq 1 ${STEPS}); do echo ${MARK} $i; sleep 1; done; exit 3`
const DECLARE_TOOL = 'mcp__tether__agents_declare'
const PROMPT = `Use the Bash tool once, with run_in_background true, description exactly "${TITLE}" and command exactly: ${COMMAND}   Then declare its steps with the tether tool agents_declare: total ${STEPS}, mark "${MARK} " (with the trailing space). Then end your turn at once, replying only: feito. Never wait for the command nor read its output, not even when you are told that it ended.`

/** undefined when Claude Code is there, as the daemon would find it; else the reason, to pass as the `skip` of the test. */
function claudeMissing(): string | undefined {
  const command = resolveClaudeCommand()
  if (isAbsolute(command) && existsSync(command)) return undefined
  const reason = `Claude Code ausente ("${command}" não está no PATH); instale o Claude Code e ponha a pasta dele no PATH do usuário`
  console.warn(`# AVISO: e2e do Claude pulado: ${reason}`)
  return reason
}

/** The environment of the test daemon (and so of its agents): no CLAUDE*, no TETHER* and no NODE_TEST_CONTEXT of where this test runs. */
function cleanDaemonEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^CLAUDE/i.test(k) || /^TETHER/i.test(k) || k === 'NODE_TEST_CONTEXT') continue
    env[k] = v
  }
  return Object.assign(env, extra)
}

interface Listed { text: string; pane: { turn: string; work?: SlotWorkItem[] } }

interface WorkRead {
  text: string
  data: {
    readAt: string
    proven?: boolean
    work: (SlotWorkItem & { size?: number; lastSign?: string; grew?: number; previousAt?: string; tail?: string[]; step?: { done: number; total: number; marks: string[] } })[]
    unread: { fact: string; why: string }[]
  }
}

// The owner's own process: each line of `cmd.jsonl` is the args of an `agents work`, asked with the identity of the slot it runs in
// (what the CLI does), and the whole result (text and data of one same read) goes to `out.jsonl`.
function ownerScript(dir: string, home: string, pipe: string): string {
  return `
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DaemonClient } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, '../../src/daemon/client.ts')).href)}
const dir = ${JSON.stringify(dir)}
const client = await DaemonClient.connect({ home: ${JSON.stringify(home)}, pipe: ${JSON.stringify(pipe)}, client: 'cli', spawn: false })
process.stdin.resume()
let done = 0
for (;;) {
  const file = join(dir, 'cmd.jsonl')
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\\n').slice(0, -1) : []
  for (; done < lines.length; done++) {
    const { id, args } = JSON.parse(lines[done])
    const answer = await client.request({ t: 'verb', ns: 'agents', name: 'work', args, slotId: process.env.TETHER_SLOT_ID, key: process.env.TETHER_SLOT_KEY })
      .then((r) => ({ id, verb: r.verb }), (e) => ({ id, error: String(e) }))
    appendFileSync(join(dir, 'out.jsonl'), JSON.stringify(answer) + '\\n')
  }
  await new Promise((r) => setTimeout(r, 100))
}
`
}

class Rig {
  readonly root = mkdtempSync(join(tmpdir(), 'tether-work-'))
  readonly home = join(this.root, 'home')
  /** Outside the house: no CLAUDE.md up the tree. */
  readonly bench = join(this.root, 'bench')
  readonly pipe: string
  readonly ptydPipe: string
  client!: DaemonClient
  terminal: Terminal | undefined
  readonly seen = new Set<number>()

  constructor() {
    mkdirSync(this.home)
    mkdirSync(this.bench)
    const id = randomBytes(4).toString('hex')
    const BS = String.fromCharCode(92)
    const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
    this.pipe = process.platform === 'win32' ? winPipe(`tether-work-${id}`) : join(this.home, 'd.sock')
    this.ptydPipe = process.platform === 'win32' ? winPipe(`tether-work-ptyd-${id}`) : join(this.home, 'ptyd.sock')
  }

  async connect(): Promise<void> {
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser'] } }))
    const env = cleanDaemonEnv({ TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: this.ptydPipe })
    this.client = await DaemonClient.connect({ home: this.home, pipe: this.pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 45_000 })
    this.seen.add(this.client.hello.pid)
    await claim(this.client.hello.pid, { cmdIncludes: MAIN, what: 'tetherd (work)' })
  }

  async states(): Promise<SlotState[]> { return (await this.client.request({ t: 'list' })).slots ?? [] }
  async state(slotId: string): Promise<SlotState | undefined> { return (await this.states()).find((s) => s.slotId === slotId) }

  /** `agents list` in the owner's name, by the daemon's request the CLI itself sends. */
  async list(owner: string, pane: string): Promise<Listed> {
    const { verb } = await this.client.request({ t: 'verb', ns: 'agents', name: 'list', args: {}, slotId: owner })
    assert.ok(verb && !verb.isError, `agents list: ${JSON.stringify(verb)}`)
    const entry = (verb.data as { panes: ({ id: string } & Listed['pane'])[] }).panes.find((p) => p.id === pane)
    assert.ok(entry, `the owner sees the pane: ${verb.text}`)
    return { text: verb.text, pane: entry }
  }

  private nextRead = 1

  /** `agents work <args>` asked by the owner's process, with its proof. */
  async work(args: { guia: string; lines?: number }): Promise<WorkRead> {
    const id = this.nextRead++
    appendFileSync(join(this.root, 'cmd.jsonl'), JSON.stringify({ id, args }) + '\n')
    const out = join(this.root, 'out.jsonl')
    type Answer = { id: number; error?: string; verb?: WorkRead & { isError?: boolean } }
    const answer = await this.waitFor(`the owner's agents work #${id}`, () => (existsSync(out)
      ? readFileSync(out, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as Answer).find((a) => a.id === id)
      : undefined), 20_000)
    assert.ok(answer.verb && !answer.verb.isError, `agents work: ${JSON.stringify(answer)}`)
    assert.notEqual(answer.verb.data.proven, false, 'the owner proved who it is')
    return { text: answer.verb.text, data: answer.verb.data }
  }

  /** The markers of background commands in the home, wherever they are (a temp of the atomic write included). */
  markers(): { name: string; text: string }[] {
    return readdirSync(this.home, { recursive: true, encoding: 'utf8' }).filter((n) => /\.work\./.test(n)).flatMap((name) => {
      try { return [{ name, text: readFileSync(join(this.home, name), 'utf8') }] } catch { return [] } // renamed or removed meanwhile
    })
  }

  async waitFor<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeout: number): Promise<T> {
    const deadline = Date.now() + timeout
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > deadline) {
        const log = join(this.home, 'tetherd.log')
        throw new Error(`timeout (${timeout} ms) waiting for ${what}\n--- markers ---\n${JSON.stringify(this.markers())}\n--- screen ---\n${this.terminal?.screen() ?? '(none)'}\n--- daemon log (tail) ---\n${existsSync(log) ? readFileSync(log, 'utf8').slice(-2000) : ''}`)
      }
      await sleep(250)
    }
  }

  /** Stops the agent through the daemon, asks the daemon to leave, and ends by identity only what is left of what this test started. */
  async teardown(): Promise<string[]> {
    try {
      for (const s of await this.states()) if (s.pid) { this.seen.add(s.pid); await this.client.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
      for (const end = Date.now() + 40_000; Date.now() < end; await sleep(250)) {
        if ((await this.states().catch(() => [])).every((s) => !s.pid)) break
      }
    } catch { /* daemon gone */ }
    const host = await HostClient.ping(this.ptydPipe, this.home).catch(() => undefined)
    if (host) this.seen.add(host.pid)
    try { await this.client.request({ t: 'shutdown' }) } catch { /* gone */ }
    try { this.client.close() } catch { /* gone */ }
    // The pane host outlives its daemon by design: only the daemon is waited for.
    const daemon = this.client?.hello.pid
    for (const end = Date.now() + 15_000; daemon && pidAlive(daemon) && Date.now() < end; await sleep(100));
    for (const pid of [...this.seen].reverse()) {
      if (!pidAlive(pid)) continue
      const owned = await claim(pid, { what: 'work e2e process' }).catch(() => undefined)
      if (owned) await killOwned(owned, { tree: true })
    }
    for (const end = Date.now() + 8_000; [...this.seen].some(pidAlive) && Date.now() < end; await sleep(150));
    for (let i = 0; i < 5; i++) { try { rmSync(this.root, { recursive: true, force: true }); break } catch { await sleep(300) } }
    return [...this.seen].filter(pidAlive).map(String)
  }
}

function transcriptLines(state: SlotState): string[] {
  const b = state.binding
  const file = b && findTranscript({ sessionId: b.sessionId, cwd: b.cwd })
  return file && existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []
}

/** The names of the tools the agent called, oldest first. */
function toolNames(state: SlotState): string[] {
  return transcriptLines(state).flatMap((l) => {
    try {
      const c = (JSON.parse(l) as { message?: { content?: unknown } }).message?.content
      return Array.isArray(c) ? (c as { type?: string; name?: string }[]).filter((x) => x.type === 'tool_use').map((x) => x.name!) : []
    } catch { return [] }
  })
}

/** Every text that reached the agent as the user's, oldest first (tool results are not text). */
function userTexts(state: SlotState): string[] {
  return transcriptLines(state).filter((l) => l.includes('"type":"user"')).flatMap((l) => {
    let j: { type?: string; isMeta?: boolean; message?: { content?: unknown } }
    try { j = JSON.parse(l) as typeof j } catch { return [] }
    if (j.type !== 'user' || j.isMeta) return []
    const c = j.message?.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? (c as { type?: string; text?: string }[]).filter((x) => x.type === 'text').map((x) => x.text ?? '').join('\n') : ''
    return text.trim() ? [text.trim()] : []
  })
}

let rig: Rig | undefined
after(async () => { await rig?.teardown() })

const missing = claudeMissing()

test('the owner of a pane sees the command it left in the background, alive and then ended, without writing to it', { skip: missing ?? false, timeout: 240_000 }, async () => {
  rig = new Rig()
  const r = rig
  await r.connect()

  const ownerFile = join(r.root, 'owner.mjs')
  writeFileSync(ownerFile, ownerScript(r.root, r.home, r.pipe))
  const owner = (await r.client.request({ t: 'create', kind: 'shell', cwd: r.root, name: 'dona', args: [process.execPath, ownerFile], start: true })).slot!.slotId
  r.seen.add((await r.waitFor('the owner process runs', async () => { const s = await r.state(owner); return s?.status === 'running' && s.pid ? s : undefined }, 30_000)).pid!)
  const pane = (await r.client.request({ t: 'create', kind: 'claude', cwd: r.bench, name: 'bancada', args: ['--model', 'haiku', '--allowedTools', `Bash,${DECLARE_TOOL}`] })).slot!.slotId
  await r.client.request({ t: 'object-set', ext: 'for-agents', kind: 'pane', objectId: pane, key: 'owner', value: { owner, since: new Date().toISOString(), givenBy: 'user' } })
  r.terminal = await openSlot(r.client, pane)
  r.seen.add((await r.state(pane))!.pid!)
  assert.equal((await r.list(owner, pane)).pane.work, undefined, 'nothing in the background yet')

  /** The list and the markers of one moment; the command line is in none of them. */
  const look = async (): Promise<Listed> => {
    const listed = await r.list(owner, pane)
    for (const m of r.markers()) assert.ok(!m.text.includes(MARK), `the marker ${m.name} carries the command line: ${m.text}`)
    assert.ok(!JSON.stringify(listed).includes(MARK), `the list carries the command line: ${JSON.stringify(listed)}`)
    return listed
  }

  /** One `agents work` of the pane; neither the text nor the data carry the command line (what the command printed is the tail,
   *  and the mark is there as the one declared). */
  const read = async (lines?: number): Promise<WorkRead> => {
    const got = await r.work({ guia: pane, ...(lines === undefined ? {} : { lines }) })
    // The declared mark is in the data of the step, and only there is it let through.
    const whole = JSON.stringify(got, (key, value: unknown) => {
      if (key !== 'marks') return value
      assert.deepEqual(value, [`${MARK} `], 'the marks are the declared ones')
      return undefined
    })
    for (const piece of [COMMAND, 'seq 1 25', `echo ${MARK}`, 'exit 3']) assert.ok(!whole.includes(piece), `work carries the command line: ${whole}`)
    assert.ok(!whole.replace(new RegExp(`${MARK} \\d+`, 'g'), '').includes(MARK), `work carries the command line: ${whole}`)
    if (lines === undefined) assert.ok(!whole.includes(MARK), `work shows output nobody asked for: ${whole}`)
    assert.equal(got.data.work.length, 1, whole)
    assert.deepEqual(got.data.unread.filter((u) => /^(output|tail):/.test(u.fact)), [], whole)
    return got
  }

  /** The step of a read with a tail: of the declared total, and at the last line printed, give or take one. */
  const stepOf = (got: WorkRead): number => {
    const { step, tail } = got.data.work[0]!
    assert.ok(step, got.text)
    assert.equal(step.total, STEPS, got.text)
    const printed = Number(tail!.at(-1)!.split(' ')[1])
    assert.ok(step.done > 0 && Math.abs(step.done - printed) <= 1, `step ${step.done}, last line ${printed}: ${got.text}`)
    assert.ok(got.text.includes(`passo ${step.done} de ${STEPS} (contado pela marca)`), got.text)
    return step.done
  }

  // The only thing anyone writes to the pane: text, a pause, Enter, the way the app does.
  const typedAt = Date.now()
  r.client.input(pane, PROMPT)
  await sleep(150)
  r.client.input(pane, '\r')

  // ---- 1. the command alive, the pane idle ----
  const alive = await r.waitFor('an idle pane with a command in the background', async () => {
    const l = await look()
    return l.pane.turn === 'idle' && l.pane.work?.length ? l : undefined
  }, 60_000)
  assert.equal(alive.pane.work!.length, 1, JSON.stringify(alive.pane.work))
  const work = alive.pane.work![0]!
  assert.equal(work.title, TITLE)
  assert.equal(work.end, undefined, 'the command is still running')
  assert.ok(Date.parse(work.since) >= typedAt - 1_000 && Date.parse(work.since) <= Date.now(), `since: ${work.since}`)
  assert.ok(alive.text.includes(`bancada (claude, parada); ao fundo: ${TITLE} desde ${clockOf(work.since)}`), alive.text)
  assert.ok(work.output && existsSync(work.output), `the output file exists: ${work.output}`)
  const size = statSync(work.output).size
  await r.waitFor('the output file to grow', () => statSync(work.output!).size > size, 10_000)
  assert.ok(r.markers().length > 0, 'the marker is on the disk, where it was looked at')
  const called = toolNames((await r.state(pane))!)
  assert.ok(called.includes(DECLARE_TOOL), `Claude declared by the tether's tool (called: ${called.join(', ')})`)
  console.log(`# alive: ${JSON.stringify(alive.text)}`)

  // ---- 2. `work` on the live command: the first read has nothing to compare with, a later one says it grew ----
  const first = await read(3)
  const seen = first.data.work[0]!
  assert.ok(seen.size! > 0, first.text)
  assert.equal(seen.grew, undefined, 'the first read has nothing to compare with')
  assert.equal(seen.end, undefined, first.text)
  assert.ok(seen.tail?.length && seen.tail.every((l) => new RegExp(`^${MARK} \\d+$`).test(l)), `tail: ${JSON.stringify(seen.tail)}`)
  const firstStep = stepOf(first)
  console.log(`# work, first: ${JSON.stringify(first.text)}`)
  await sleep(3_000)
  let previous = first.data.readAt
  const grown = await r.waitFor('work to say the output grew', async () => {
    const got = await read()
    if (got.data.work[0]!.grew! > 0) return got
    previous = got.data.readAt
    return undefined
  }, 8_000)
  assert.equal(grown.data.work[0]!.previousAt, previous, 'compared with the read before this one')
  assert.ok(grown.text.includes('a saída cresceu (+'), grown.text)
  console.log(`# work, grown: ${JSON.stringify(grown.text)}`)
  const second = await read(3)
  assert.equal(second.data.work[0]!.end, undefined, second.text)
  assert.ok(stepOf(second) > firstStep, `the step advanced from ${firstStep}: ${second.text}`)
  console.log(`# work, second step: ${JSON.stringify(second.text)}`)

  // Diagnostic, no assertion: does `lastSign` follow `size` while the writer holds the file open?
  for (let i = 1; i <= 5; i++) {
    await sleep(1_000)
    const got = await read()
    const w = got.data.work[0]!
    console.log(`# lastSign ${i}: size=${w.size} grew=${w.grew} readAt=${got.data.readAt} lastSign=${w.lastSign} behind=${Date.parse(got.data.readAt) - Date.parse(w.lastSign!)} ms${w.end ? ' (ended)' : ''}`)
  }

  // ---- 3. the command over, told by nobody ----
  const over = await r.waitFor('the end of the command, the pane idle again', async () => {
    const l = await look()
    return l.pane.turn === 'idle' && l.pane.work?.[0]?.end ? l : undefined
  }, 60_000)
  assert.equal(over.pane.work!.length, 1, JSON.stringify(over.pane.work))
  const { end, ...rest } = over.pane.work![0]!
  console.log(`# over: ${JSON.stringify(over.text)} end=${JSON.stringify(end)}`)
  assert.deepEqual(rest, work, 'the same command, only ended')
  assert.equal(end!.how, 'failed')
  assert.equal(end!.code, 3)
  const lasted = Date.parse(end!.at) - Date.parse(work.since)
  assert.ok(lasted >= 20_000 && Date.parse(end!.at) <= Date.now(), `it ended ${lasted} ms after it began`)
  assert.ok(over.text.includes(`bancada (claude, parada); ao fundo acabou: ${TITLE}, com falha (código 3) às ${clockOf(end!.at)}`), over.text)
  const last = await read()
  assert.equal(last.data.work[0]!.end?.how, 'failed', last.text)
  assert.equal(last.data.work[0]!.end?.code, 3, last.text)
  assert.ok(last.text.includes('acabou com falha (código 3)'), last.text)
  assert.equal(last.data.work[0]!.step?.done, STEPS, last.text)
  assert.ok(last.text.includes(`passo ${STEPS} de ${STEPS}`), last.text)
  console.log(`# work, over: ${JSON.stringify(last.text)}`)
  // Read after every `work`: none of them wrote to the pane.
  const texts = userTexts((await r.state(pane))!)
  assert.equal(texts[0], PROMPT)
  assert.deepEqual(texts.slice(1).filter((t) => !t.startsWith('<task-notification>')), [], 'nobody wrote to the pane after the prompt')

  const left = await r.teardown()
  rig = undefined
  assert.deepEqual(left, [], 'no process left behind')
})
