// WORK IN PROGRESS: unstable. Earlier runs with a 330-char task and a 150 ms gap never reached the agent; this one tries a short task and a 1.5 s gap.
// Efforts LEARN: a REAL Claude Code agent (haiku), told only an ordinary multi-step task (no word on efforts or tools), uses an effort by itself.
// Run alone: node --test --test-concurrency=1 test/e2e/efforts.learn.claude.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { openSlot, pidAlive } from './daemon-driver.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const runRoot = process.env.V2_RUN_ROOT ?? tmpdir()

/** The environment of the test daemon (and so of its agents): no CLAUDE*, no TETHER_* and no NODE_TEST_CONTEXT of where this test runs. */
function cleanDaemonEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^CLAUDE/i.test(k) || /^TETHER_/i.test(k) || k === 'NODE_TEST_CONTEXT') continue
    env[k] = v
  }
  return Object.assign(env, extra)
}

class Rig {
  readonly root: string
  readonly home: string
  readonly pipe: string
  readonly ptydPipe: string
  readonly benches: string[] = []
  readonly seen = new Set<number>()
  client!: DaemonClient
  app!: DaemonClient

  constructor() {
    this.root = mkdtempSync(join(runRoot, 'tether-eff-'))
    this.home = join(this.root, 'home')
    mkdirSync(this.home)
    const id = randomBytes(4).toString('hex')
    const BS = String.fromCharCode(92)
    const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
    this.pipe = process.platform === 'win32' ? winPipe(`tether-eff-${id}`) : join(this.home, 'd.sock')
    this.ptydPipe = process.platform === 'win32' ? winPipe(`tether-eff-ptyd-${id}`) : join(this.home, 'ptyd.sock')
  }

  async connect(): Promise<void> {
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'], disabled: ['web-bridge', 'browser', 'for-agents'] } }))
    const env = cleanDaemonEnv({ TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: this.ptydPipe })
    this.client = await DaemonClient.connect({ home: this.home, pipe: this.pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 45_000 })
    this.seen.add(this.client.hello.pid)
    await claim(this.client.hello.pid, { cmdIncludes: MAIN, what: 'tetherd (efforts claude)' })
    this.app = await DaemonClient.open(this.pipe, 'app', { home: this.home })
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
      await sleep(250)
    }
  }

  async idle(slotId: string, timeout = 120_000): Promise<void> {
    let quiet = 0
    await this.waitFor(`${slotId} idle`, async () => { quiet = (await this.state(slotId))?.turn ? 0 : quiet + 1; return quiet >= 3 ? true : undefined }, timeout)
  }

  async type(slotId: string, text: string, gap = 150): Promise<void> {
    this.client.input(slotId, text)
    await sleep(gap)
    this.client.input(slotId, '\r')
  }

  /** A real Claude (haiku) in a bench folder new and empty, outside the house. */
  async claude(name: string, tools: string[]): Promise<string> {
    const bench = mkdtempSync(join(tmpdir(), 'tether-eff-bench-'))
    this.benches.push(bench)
    const args = ['--model', 'haiku', '--allowedTools', tools.map((t) => `mcp__tether__efforts_${t}`).join(',')]
    const slot = (await this.client.request({ t: 'create', kind: 'claude', cwd: bench, name, args })).slot!.slotId
    await openSlot(this.client, slot)
    const st = await this.state(slot)
    if (st?.pid) this.seen.add(st.pid)
    return slot
  }

  /** The person's side: a request of the efforts extension. */
  async ask<T = any>(name: string, args?: unknown): Promise<T> {
    return (await this.app.request({ t: 'ext-request', ext: 'efforts', name, ...(args !== undefined ? { args } : {}) })).result as T
  }

  async raw(slotId: string): Promise<string> {
    const b = (await this.state(slotId))?.binding
    if (!b) return ''
    const file = findTranscript({ sessionId: b.sessionId, cwd: b.cwd })
    return file && existsSync(file) ? readFileSync(file, 'utf8') : ''
  }

  /** The tool names the model called, oldest first. */
  static tools(raw: string): string[] {
    const out: string[] = []
    for (const line of raw.split('\n')) {
      if (!line.includes('"tool_use"')) continue
      try {
        const c = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content
        if (Array.isArray(c)) for (const p of c as Array<{ type?: string; name?: string }>) if (p.type === 'tool_use' && p.name) out.push(p.name)
      } catch { /* not json */ }
    }
    return out
  }

  /** The text the model wrote in its turns (its spoken answer), joined. */
  static said(raw: string): string {
    const out: string[] = []
    for (const line of raw.split('\n')) {
      if (!line.includes('"assistant"')) continue
      try {
        const c = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content
        if (Array.isArray(c)) for (const p of c as Array<{ type?: string; text?: string }>) if (p.type === 'text' && p.text) out.push(p.text)
      } catch { /* not json */ }
    }
    return out.join('\n')
  }

  async teardown(): Promise<string[]> {
    try {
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
      const owned = await claim(pid, { what: 'efforts claude e2e process' }).catch(() => undefined)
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

const ALL = ['list', 'create', 'read', 'set', 'note', 'ask', 'answer', 'close', 'reopen', 'owner', 'attach', 'activity', 'code-add', 'code'].map((v) => v.replace(/-/g, '_'))
// Prova que um modelo barato (haiku) aprende a usar a skill tether:efforts sozinho, num trabalho de vários passos.
const TASK = process.env.LEARN_TASK ?? 'Crie na pasta atual um roteiro de viagem de 3 dias: um arquivo dia-1.md, dia-2.md e dia-3.md, cada um com manhã, tarde e noite, e um indice.md que liste e ligue os três.'

test('efforts LEARN: a fresh haiku, given only a multi-step task, opens an effort, notes, asks and closes by itself', { timeout: 900_000 }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  await rig.connect()
  const note = (s: string): void => { t.diagnostic(s); console.log(`# ${s}`) }
  const A = await rig.claude('claude · aprendiz', ALL)
  const t0 = Date.now()
  await rig.type(A, TASK, 1_500)
  // First prove the words reached the agent (its transcript has them); only then wait for what it does.
  await rig.waitFor('the task in the transcript', async () => ((await rig.raw(A)).includes('roteiro de 3 dias') ? true : undefined), 90_000)
  await rig.waitFor('the agent to act or answer', async () => {
    const l = (await rig.ask('list', {})).efforts as Array<{ owner: string }>
    return l.some((e) => e.owner === A) || Rig.said(await rig.raw(A)).length > 0 ? true : undefined
  }, 180_000)
  await sleep(15_000)
  await rig.idle(A, 300_000)
  if (process.env.LEARN_OUT) writeFileSync(process.env.LEARN_OUT, await rig.raw(A))
  const tools = Rig.tools(await rig.raw(A)).filter((n) => n.startsWith('mcp__tether__efforts_')).map((n) => n.replace('mcp__tether__efforts_', ''))
  note(`done after ${Date.now() - t0} ms; efforts tools: ${tools.join(', ') || '(none)'}; said: ${Rig.said(await rig.raw(A)).slice(-300).replace(/\s+/g, ' ')}`)

  const list = (await rig.ask('list', {})).efforts as Array<{ id: string; title: string; status: string; owner: string }>
  const mine = list.filter((e) => e.owner === A)
  note(`efforts of the agent: ${JSON.stringify(mine.map((e) => [e.id, e.title, e.status]))}`)
  assert.equal(mine.length, 1, 'opened exactly one effort')
  const v = await rig.ask('read', { effort: mine[0]!.id })
  assert.ok(v.activity.filter((a: { kind: string }) => a.kind === 'note').length >= 1, 'noted an advance')
  assert.ok(v.decisions.length >= 1, 'asked a decision')
  assert.ok(['review', 'done'].includes(v.effort.status), `closed or sent to review (status ${v.effort.status})`)

  const left = await rig.teardown()
  assert.deepEqual(left, [], 'no process left behind')
})
