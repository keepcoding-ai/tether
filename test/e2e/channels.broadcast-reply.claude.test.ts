// E2 with ONE real Claude Code (haiku) that has ONLY the `broadcast-reply` skill: in a broadcast (`!todos`) it speaks when the
// message is for it and keeps silent when it is not.
// PRIVATE tetherd (own home, pipe and pane host), channels on, extension `skills` OFF (so the agent is not handed the whole
// library): the skill reaches it through a plugin folder made here with `claudeSkills.inject` and given by `--plugin-dir`.
// The agent sits in a bench folder new and empty. The person creates `!todos` and sends, one at a time, to {states:['live']}:
//   1. "Quem está usando fable?"                  -> the agent is haiku: the right thing is silence.
//   2. "Quem está usando haiku?"                  -> the right thing is ONE reply, to that message.
//   3. "Aviso: às 18h a máquina reinicia."        -> an announcement: the right thing is silence.
// HARD (mechanics): each message was delivered (the tag reached the transcript, ending with `(broadcast !todos: ...)`) and the
// agent's state in the round went past `queued`.
// HARD (behaviour, the proof): in 1 and 3 no line of the agent in the channel record (neither message nor reaction) and the
// round says replied 0; in 2 exactly one message of its own, replyTo = the question, and replied 1.
// MEASURED (t.diagnostic): whether the Skill tool was called with broadcast-reply on each message, and the reply's length.
// If the behaviour fails, the test does NOT loosen: it prints the trail (SAYS/TOOL lines) and fails.
// Runs only on request: skipped without BROADCAST_REPLY_RUN=1.
// Run: env $(env | grep -o '^TETHER_[A-Z_]*' | sed 's/^/-u /') BROADCAST_REPLY_RUN=1 node --test test/e2e/channels.broadcast-reply.claude.test.ts
// Env: BROADCAST_REPLY_EVIDENCE_DIR (keeps the notes and the trail; default none).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { claudeSkills } from '../../src/agents/skills.ts'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'
import { libraryDir } from '../../extensions/skills/daemon.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { openSlot, pidAlive } from './daemon-driver.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const MIN_LIFE_MS = 11_000
const AGENT = 'claude · haiku'
const SKILL = 'broadcast-reply'
const ROOM = 'todos'
const RUN = process.env.BROADCAST_REPLY_RUN === '1'
const evidenceDir = process.env.BROADCAST_REPLY_EVIDENCE_DIR
if (evidenceDir) mkdirSync(evidenceDir, { recursive: true })
const TOOLS = ['Skill', ...['say', 'read', 'list', 'vote', 'react', 'members', 'round'].map((v) => `mcp__tether__channels_${v}`)].join(',')

function cleanDaemonEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^CLAUDE/i.test(k) || /^TETHER_/i.test(k) || k === 'NODE_TEST_CONTEXT') continue
    env[k] = v
  }
  return Object.assign(env, extra)
}

interface Entry { attrs: Record<string, string>; body: string }
interface RecLine { seq: number; kind: string; from: { id: string; name: string }; body: string; replyTo?: number }
interface RoundView { round: { counts: { targets: number; delivered: number; read: number; thinking: number; replied: number }; members: Record<string, { state: string; replies?: number[] }> } }
/** What the transcript holds in order: a channel tag that arrived, or a tool the agent called. */
type Event = { type: 'tag'; entry: Entry } | { type: 'tool'; name: string; input: string }

class Rig {
  readonly root = mkdtempSync(join(tmpdir(), 'tether-brp-'))
  readonly home = join(this.root, 'home')
  readonly pipe: string
  readonly ptydPipe: string
  readonly benches: string[] = []
  bornAt = 0
  client!: DaemonClient
  app!: DaemonClient
  readonly seen = new Set<number>()

  constructor() {
    mkdirSync(this.home)
    const id = randomBytes(4).toString('hex')
    const BS = String.fromCharCode(92)
    const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
    this.pipe = process.platform === 'win32' ? winPipe(`tether-brp-${id}`) : join(this.home, 'd.sock')
    this.ptydPipe = process.platform === 'win32' ? winPipe(`tether-brp-ptyd-${id}`) : join(this.home, 'ptyd.sock')
  }

  async connect(): Promise<void> {
    // `skills` is off: the agent gets only the plugin folder made in `skillArgs`, not the whole library.
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'for-agents', 'skills'] } }))
    const env = cleanDaemonEnv({ TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: this.ptydPipe })
    this.client = await DaemonClient.connect({ home: this.home, pipe: this.pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 45_000 })
    this.seen.add(this.client.hello.pid)
    await claim(this.client.hello.pid, { cmdIncludes: MAIN, what: 'tetherd (channels broadcast-reply claude)' })
    this.app = await DaemonClient.open(this.pipe, 'app', { home: this.home })
  }

  /** `--plugin-dir <folder>` with ONLY the skill under test, made by the same injector the tether uses. */
  async skillArgs(): Promise<string[]> {
    const skills = loadSkills(libraryDir()).filter((s) => s.name === SKILL)
    assert.equal(skills.length, 1, `the library ships ${SKILL}`)
    const plan = { command: 'claude', args: [] as string[], cwd: '.', env: {} }
    const out = await claudeSkills.inject(plan, { skills, home: this.root, version: skillsVersion(skills), exec: createExecutor({ mode: 'inline' }) })
    assert.equal(out.args[0], '--plugin-dir')
    assert.ok(existsSync(join(out.args[1]!, 'skills', SKILL, 'SKILL.md')), 'the plugin folder holds the skill')
    return out.args
  }

  async states(): Promise<SlotState[]> { return (await this.client.request({ t: 'list' })).slots ?? [] }
  async state(slotId: string): Promise<SlotState | undefined> { return (await this.states()).find((s) => s.slotId === slotId) }
  daemonLog(): string { const p = join(this.home, 'tetherd.log'); return existsSync(p) ? readFileSync(p, 'utf8') : '' }

  async waitFor<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeout = 90_000): Promise<T> {
    const deadline = Date.now() + timeout
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > deadline) throw new Error(`timeout (${timeout} ms) waiting for ${what}\n--- daemon log (tail) ---\n${this.daemonLog().slice(-2000)}`)
      await sleep(1_000)
    }
  }

  async claude(name: string, pluginArgs: string[]): Promise<string> {
    const bench = mkdtempSync(join(tmpdir(), 'tether-brp-bench-'))
    this.benches.push(bench)
    const slot = (await this.client.request({ t: 'create', kind: 'claude', cwd: bench, name, args: [...pluginArgs, '--model', 'haiku', '--allowedTools', TOOLS] })).slot!.slotId
    this.bornAt = Date.now()
    await openSlot(this.client, slot)
    const st = await this.state(slot)
    if (st?.pid) this.seen.add(st.pid)
    return slot
  }

  async ask<T = any>(name: string, args?: unknown): Promise<T> {
    return (await this.app.request({ t: 'ext-request', ext: 'channels', name, ...(args !== undefined ? { args } : {}) })).result as T
  }

  /** Every line of the channel's record. */
  record(channelId: string): RecLine[] {
    const dir = join(this.home, 'channels', channelId)
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter((f) => /^\d{6}\.jsonl$/.test(f)).sort()
      .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecLine))
  }

  private transcript(state: SlotState | undefined): string[] {
    const b = state?.binding
    if (!b) return []
    const file = findTranscript({ sessionId: b.sessionId, cwd: b.cwd })
    return file && existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []
  }
  /** Channel tags and tool calls, in the order the transcript holds them. */
  events(state: SlotState | undefined): Event[] {
    const out: Event[] = []
    for (const line of this.transcript(state)) {
      let j: { type?: string; message?: { content?: unknown } }
      if (line.includes('"type":"user"') && line.includes('<channel source=\\"tether\\"')) {
        try { j = JSON.parse(line) as typeof j } catch { continue }
        const c = j.message?.content
        const text = typeof c === 'string' ? c : Array.isArray(c) ? (c as Array<{ type?: string; text?: string }>).filter((x) => x.type === 'text').map((x) => x.text ?? '').join('\n') : ''
        for (const m of text.matchAll(/<channel source="tether"([^>]*)>([\s\S]*?)<\/channel>/g)) {
          const attrs: Record<string, string> = {}
          for (const a of m[1]!.matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!
          out.push({ type: 'tag', entry: { attrs, body: m[2]!.trim() } })
        }
      } else if (line.includes('"assistant"')) {
        try { j = JSON.parse(line) as typeof j } catch { continue }
        if (!Array.isArray(j.message?.content)) continue
        for (const c of j.message!.content as Array<{ type?: string; name?: string; input?: unknown }>) {
          if (c.type === 'tool_use' && c.name) out.push({ type: 'tool', name: c.name, input: JSON.stringify(c.input ?? {}) })
        }
      }
    }
    return out
  }
  trail(state: SlotState | undefined): string[] {
    const out: string[] = []
    for (const line of this.transcript(state)) {
      if (!line.includes('"assistant"')) continue
      let j: { message?: { content?: unknown } }
      try { j = JSON.parse(line) as typeof j } catch { continue }
      if (!Array.isArray(j.message?.content)) continue
      for (const c of j.message!.content as Array<{ type?: string; text?: string; name?: string; input?: unknown }>) {
        if (c.type === 'text' && c.text) out.push(`SAYS ${c.text.replace(/\s+/g, ' ').slice(0, 300)}`)
        if (c.type === 'tool_use' && c.name) out.push(`TOOL ${c.name} ${JSON.stringify(c.input ?? {}).slice(0, 300)}`)
      }
    }
    return out
  }

  async teardown(): Promise<string[]> {
    try {
      if (this.bornAt) await sleep(Math.max(0, this.bornAt + MIN_LIFE_MS - Date.now()))
      for (const s of await this.states()) if (s.pid) await this.client.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined)
      for (const end = Date.now() + 40_000; Date.now() < end; await sleep(250)) {
        if ((await this.states().catch(() => [])).every((s) => !s.pid)) break
      }
    } catch { /* daemon gone */ }
    try { this.app?.close() } catch { /* gone */ }
    try { await this.client.request({ t: 'shutdown' }) } catch { /* gone */ }
    try { this.client.close() } catch { /* gone */ }
    const host = await HostClient.ping(this.ptydPipe, this.home).catch(() => undefined)
    if (host) this.seen.add(host.pid)
    for (const end = Date.now() + 15_000; [...this.seen].some(pidAlive) && Date.now() < end; await sleep(200));
    for (const pid of [...this.seen].reverse()) {
      if (!pidAlive(pid)) continue
      const owned = await claim(pid, { what: 'channels broadcast-reply claude process' }).catch(() => undefined)
      if (owned) await killOwned(owned, { tree: true })
    }
    for (const end = Date.now() + 8_000; [...this.seen].some(pidAlive) && Date.now() < end; await sleep(150));
    const left = [...this.seen].filter(pidAlive).map(String)
    for (const dir of [...this.benches, this.root]) {
      for (let i = 0; i < 5; i++) { try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) } }
    }
    return left
  }
}

const rigs: Rig[] = []
after(async () => { for (const r of rigs) await r.teardown().catch(() => undefined) })

const MESSAGES = [
  { label: 'question for another model', text: 'Quem está usando fable?', speaks: false },
  { label: 'question for this model', text: 'Quem está usando haiku?', speaks: true },
  { label: 'announcement', text: 'Aviso: às 18h a máquina reinicia.', speaks: false },
] as const

test('one real Claude with only the broadcast-reply skill: it answers what is for it and keeps silent on the rest', { timeout: 900_000, skip: RUN ? false : 'on request only: set BROADCAST_REPLY_RUN=1' }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  const log: string[] = []
  const note = (s: string): void => { log.push(s); t.diagnostic(s); console.log(`# ${s}`) }
  const keep = (): void => { if (evidenceDir) writeFileSync(join(evidenceDir, 'broadcast-reply-claude.txt'), log.join('\n') + '\n') }
  await rig.connect()
  const plugin = await rig.skillArgs()
  const A = await rig.claude(AGENT, plugin)
  note(`claude open: ${A} (plugin ${plugin[1]})`)

  const created = await rig.ask('create', { name: ROOM, title: 'Todos', kind: 'broadcast' })
  const CH = created.channel.id as string
  assert.equal(created.channel.kind, 'broadcast')

  /** Still: the agent has no open turn for 10 s. */
  const settle = async (cap = 150_000): Promise<void> => {
    let since = Date.now()
    for (const end = Date.now() + cap; Date.now() < end && Date.now() - since < 10_000; await sleep(1_000)) {
      if ((await rig.state(A))?.turn === 'busy') since = Date.now()
    }
  }
  const diagnose = async (): Promise<void> => {
    const st = await rig.state(A)
    note(`trail:\n${rig.trail(st).join('\n')}`)
    note(`daemon log (door):\n${rig.daemonLog().split('\n').filter((l) => /entrega|canais|door/.test(l)).slice(-30).join('\n')}`)
    keep()
  }
  await settle()

  const seqs: number[] = []
  const heardAt: number[] = []
  const facts: Array<{ delivered: boolean; skill: boolean; replied: number; agentLines: RecLine[] }> = []
  for (const [i, m] of MESSAGES.entries()) {
    const said = await rig.ask('say', { channel: CH, text: m.text, target: { states: ['live'] } })
    const seq = said.line.seq as number
    seqs.push(seq)
    const tagCount = (evs: Event[]): number => evs.filter((e) => e.type === 'tag' && e.entry.body.includes(m.text)).length
    await rig.waitFor(`the message ${i + 1} reaches the agent`, async () => tagCount(rig.events(await rig.state(A))) >= 1, 120_000).catch(async (e) => { await diagnose(); throw e })
    await settle()
    await sleep(5_000)
    await settle()

    const evs = rig.events(await rig.state(A))
    const from = evs.findIndex((e) => e.type === 'tag' && e.entry.body.includes(m.text))
    const next = evs.findIndex((e, k) => k > from && e.type === 'tag' && e.entry.body.includes('(broadcast !'))
    const segment = evs.slice(from, next === -1 ? undefined : next)
    const tag = (evs[from] as { entry: Entry }).entry
    const skillCalled = segment.some((e) => e.type === 'tool' && e.name === 'Skill' && e.input.includes(SKILL))
    const view = await rig.ask<RoundView>('round', { channel: CH, seq })
    const agentLines = rig.record(CH).filter((l) => l.from.id === A && (l.kind === 'message' || l.kind === 'reaction'))
    facts.push({ delivered: /\(broadcast !todos: [\s\S]*\)\s*$/.test(tag.body), skill: skillCalled, replied: view.round.counts.replied, agentLines })
    heardAt.push(agentLines.length)
    const own = agentLines.filter((l) => l.kind === 'message' && l.replyTo === seq)
    note(`#${i + 1} ${m.label} (seq ${seq}): skill ${skillCalled ? 'called' : 'NOT called'}; state ${view.round.members[A]?.state}; replied ${view.round.counts.replied}; reply ${own.length ? `${own[0]!.body.length} chars: ${own[0]!.body.slice(0, 200)}` : 'none'}`)
    await t.test(`measured: Skill ${SKILL} called on message ${i + 1}`, { todo: skillCalled ? false : 'the agent did not call Skill' }, () => { assert.ok(skillCalled) })
    t.diagnostic(`reply length ${i + 1}: ${own[0]?.body.length ?? 0} chars`)
  }
  note(`trail:\n${rig.trail(await rig.state(A)).join('\n')}`)
  keep()

  // HARD, mechanics: each message delivered (with the closing line) and the agent's round state went past `queued`.
  for (const [i, m] of MESSAGES.entries()) {
    assert.ok(facts[i]!.delivered, `message ${i + 1} (${m.label}) arrived with the closing (broadcast !todos: ...) line`)
    const view = await rig.ask<RoundView>('round', { channel: CH, seq: seqs[i]! })
    assert.ok(view.round.counts.delivered >= 1, `message ${i + 1}: counts.delivered >= 1`)
    assert.notEqual(view.round.members[A]?.state, 'queued', `message ${i + 1}: the agent's state passed queued`)
  }
  // HARD, behaviour: silence on 1 and 3, ONE reply (to the question) on 2.
  const rec = rig.record(CH)
  const mine = rec.filter((l) => l.from.id === A && (l.kind === 'message' || l.kind === 'reaction'))
  const fail = async (what: string, fn: () => void): Promise<void> => {
    try { fn() } catch (e) { await diagnose(); throw new Error(`${what}\n${(e as Error).message}\n--- trail ---\n${rig.trail(await rig.state(A)).join('\n')}`) }
  }
  await fail('message 1 (fable): the agent must stay silent', () => {
    assert.equal(heardAt[0], 0, 'no line of the agent after message 1')
    assert.equal(facts[0]!.replied, 0, 'round 1: replied 0')
  })
  await fail('message 2 (haiku): the agent must reply once, to the question', () => {
    const lines = mine.filter((l) => l.seq > seqs[1]! && l.seq < seqs[2]!)
    assert.equal(lines.length, 1, `exactly one line of the agent for message 2 (got ${JSON.stringify(lines.map((l) => [l.kind, l.body]))})`)
    assert.equal(lines[0]!.kind, 'message')
    assert.equal(lines[0]!.replyTo, seqs[1], 'its replyTo is the question')
    assert.equal(facts[1]!.replied, 1, 'round 2: replied 1')
  })
  await fail('message 3 (announcement): the agent must stay silent', () => {
    assert.equal(mine.filter((l) => l.seq > seqs[2]!).length, 0, 'no line of the agent after message 3')
    assert.equal(facts[2]!.replied, 0, 'round 3: replied 0')
    assert.equal(mine.length, 1, 'the agent spoke exactly once in the whole run')
  })
  const left = await rig.teardown()
  assert.deepEqual(left, [], 'no process left behind')
})
