// What the tests of `agents work` with REAL Claude Code share: a PRIVATE tetherd (own home, pipe and pane host), a bench folder new and
// empty where Claude runs, and the owner of its pane, a shell slot running a process that asks `agents work` with the proof of who it
// is (the key this tetherd gave that launch, which never leaves that environment). Loading this file starts nothing: the folders are
// made by `new Rig()` and the processes by its methods. Whoever makes a rig ends it with `teardown`.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AgentEntry } from '../../extensions/for-agents/daemon/verbs/work-agents.ts'
import type { SilenceState } from '../../extensions/for-agents/daemon/work-silence.ts'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState, SlotWorkItem } from '../../src/daemon/protocol.ts'
import { resolveClaudeCommand } from '../../src/exec/ops-agents.ts'
import { HostClient } from '../../src/procd/client.ts'
import { procdPipePath } from '../../src/procd/protocol.ts'
import { claim, killOwned } from '../kill.ts'
import { openSlot, pidAlive } from './daemon-driver.ts'
import type { Terminal } from './harness.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** undefined when Claude Code is there, as the daemon would find it; else the reason, to pass as the `skip` of the test. */
export function claudeMissing(): string | undefined {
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

export interface WorkRead {
  text: string
  data: {
    readAt: string
    proven?: boolean
    work: (SlotWorkItem & { size?: number; lastSign?: string; grew?: number; previousAt?: string; tail?: string[]; step?: { done: number; total: number; marks: string[] }; silence?: SilenceState })[]
    agents: AgentEntry[]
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

export class Rig {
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

  /** The owner: a shell slot running the process that asks with its own proof (`work`). */
  async startOwner(): Promise<string> {
    const ownerFile = join(this.root, 'owner.mjs')
    writeFileSync(ownerFile, ownerScript(this.root, this.home, this.pipe))
    const owner = (await this.client.request({ t: 'create', kind: 'shell', cwd: this.root, name: 'dona', args: [process.execPath, ownerFile], start: true })).slot!.slotId
    this.seen.add((await this.waitFor('the owner process runs', async () => { const s = await this.state(owner); return s?.status === 'running' && s.pid ? s : undefined }, 30_000)).pid!)
    return owner
  }

  /** A slot for Claude Code (haiku) in the bench folder, not started (`open`). `tools`: what it may use without asking. */
  async createPane(tools: string): Promise<string> {
    return (await this.client.request({ t: 'create', kind: 'claude', cwd: this.bench, name: 'bancada', args: ['--model', 'haiku', '--allowedTools', tools] })).slot!.slotId
  }

  /** The person gives the pane to the owner. What is typed in it after this takes the pane back to the person (`hand`), as in the app. */
  async give(pane: string, owner: string): Promise<void> {
    await this.client.request({ t: 'object-set', ext: 'for-agents', kind: 'pane', objectId: pane, key: 'owner', value: { owner, since: new Date().toISOString(), givenBy: 'user' } })
  }

  /** Starts the agent of the pane and waits for its prompt. */
  async open(pane: string): Promise<void> {
    this.terminal = await openSlot(this.client, pane)
    this.seen.add((await this.state(pane))!.pid!)
  }

  /** Types a prompt the way the app does: text, a pause, Enter. */
  async type(pane: string, prompt: string): Promise<void> {
    this.client.input(pane, prompt)
    await sleep(150)
    this.client.input(pane, '\r')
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
    // The process host exists only once a process was started through this tetherd, and outlives it too. Its pipe comes from this
    // daemon's alone (no environment: this test may run inside a tether whose own host is named there).
    const procd = await HostClient.ping(procdPipePath(this.pipe, this.home, {}), this.home).catch(() => undefined)
    if (procd) this.seen.add(procd.pid)
    try { await this.client.request({ t: 'shutdown' }) } catch { /* gone */ }
    try { this.client.close() } catch { /* gone */ }
    // The hosts outlive their daemon by design: only the daemon is waited for.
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

/** The file of the pane's conversation, once there is one. */
export function transcriptFile(state: SlotState): string | undefined {
  const b = state.binding
  return b && findTranscript({ sessionId: b.sessionId, cwd: b.cwd })
}

export function transcriptLines(state: SlotState): string[] {
  const file = transcriptFile(state)
  return file && existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []
}
