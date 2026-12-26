// The owner of a pane sees the command its agent left running in the background, with REAL Claude Code (haiku), interactive in a
// terminal of a PRIVATE tetherd (own home, pipe and pane host). The whole chain: Claude's hook writes the marker, the daemon publishes
// `SlotState.work`, and the verb `agents list`, called in the owner's name through the daemon's pipe, shows it.
// One Claude in a bench folder new and empty, outside the house; its owner is a shell slot that is never started. The person types ONE
// prompt: run a command in the background (a line per second for ~25 s, exit code 3) and end the turn. Then nobody writes to the pane.
//   1. command alive: the pane is idle, `work` has it (title, since, an output file that exists and grows, no `end`), the text says so;
//   2. command over: `end` with the time, how it ended and code 3; the transcript has no user text but the prompt and Claude's own notice;
//   3. the command line is in no marker (`*.work.*`) of the home, at any moment, nor in the list.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/work.claude.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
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
const COMMAND = `for i in $(seq 1 25); do echo ${MARK} $i; sleep 1; done; exit 3`
const PROMPT = `Use the Bash tool once, with run_in_background true, description exactly "${TITLE}" and command exactly: ${COMMAND}   Then end your turn at once, replying only: feito. Never wait for the command nor read its output, not even when you are told that it ended.`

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

/** Every text that reached the agent as the user's, oldest first (tool results are not text). */
function userTexts(state: SlotState): string[] {
  const b = state.binding
  const file = b && findTranscript({ sessionId: b.sessionId, cwd: b.cwd })
  if (!file || !existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('"type":"user"')).flatMap((l) => {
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

  const owner = (await r.client.request({ t: 'create', kind: 'shell', cwd: r.bench, name: 'dona' })).slot!.slotId
  const pane = (await r.client.request({ t: 'create', kind: 'claude', cwd: r.bench, name: 'bancada', args: ['--model', 'haiku', '--allowedTools', 'Bash'] })).slot!.slotId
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
  console.log(`# alive: ${JSON.stringify(alive.text)}`)

  // ---- 2. the command over, told by nobody ----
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
  const texts = userTexts((await r.state(pane))!)
  assert.equal(texts[0], PROMPT)
  assert.deepEqual(texts.slice(1).filter((t) => !t.startsWith('<task-notification>')), [], 'nobody wrote to the pane after the prompt')

  const left = await r.teardown()
  rig = undefined
  assert.deepEqual(left, [], 'no process left behind')
})
