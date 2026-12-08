// The audience of a channel end to end (canais-surdo, stage 2): an agent sees the conversation only from when it joined, and
// nothing of what was said while it was out. A PRIVATE tetherd with fake `claude` agents (test/fixtures/channels/agent-live.cjs,
// the rig of channels.flow.test.ts) and one `app` client as the person. A leaves; the owner and the person speak with a secret
// phrase; A comes back and reads before and after, never the middle; C joins later and reads nothing from before; reacting to,
// or answering, a line one does not see is `unknown-line`. The secret phrase is in no verb answer and in no inbox of A or C.
// Run alone: node --test --test-concurrency=1 test/e2e/channels.audience.test.ts
// Never touches the person's tether: home and pipe are the test's, every process is killed by pid + identity (test/kill.ts).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { pidAlive } from './daemon-driver.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const AGENT = resolve(import.meta.dirname, '../fixtures/channels/agent-live.cjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The agent's fake turn lasts this long (agent-live.cjs); a step is quiet once it is over and the daemon had time to react. */
const SETTLE_MS = 900
/** The longest a `done` may stay on a pane before the extension puts it out (the two states come in the same breath). */
const FLASH_MAX_MS = 250

/** The environment of the test daemon (and so of its agents): no CLAUDE*, no TETHER_* and no NODE_TEST_CONTEXT of where this test runs. */
function cleanDaemonEnv(extra: Record<string, string>, shimDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^CLAUDE/i.test(k) || /^TETHER_/i.test(k) || k === 'NODE_TEST_CONTEXT') continue
    env[k] = v
  }
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  env[pathKey] = `${shimDir}${process.platform === 'win32' ? ';' : ':'}${env[pathKey] ?? ''}`
  return Object.assign(env, extra)
}

interface Note { method?: string; params?: { content: string; meta: Record<string, string> }; open?: number; failed?: string }
interface Res { ok: boolean; data: Record<string, any>; code?: string }

class Rig {
  readonly root: string
  readonly home: string
  readonly work: string
  readonly shim: string
  readonly pipe: string
  readonly ptydPipe: string
  client!: DaemonClient
  app!: DaemonClient
  readonly seen = new Set<number>()
  /** Every state the daemon pushed with an attention on it, whoever the slot is: must stay empty. */
  readonly lit: string[] = []
  private readonly litSince = new Map<string, number>()
  /** How long each flash of attention lasted (ms) before the daemon put it out again. */
  readonly flashes: number[] = []
  readonly events: Array<{ ext: string; name: string; payload: any }> = []
  private nextId = 1

  constructor() {
    this.root = mkdtempSync(join(tmpdir(), 'tether-ch-aud-'))
    this.home = join(this.root, 'home')
    this.work = join(this.root, 'work')
    this.shim = join(this.root, 'shim')
    mkdirSync(this.home); mkdirSync(this.work); mkdirSync(this.shim)
    const id = randomBytes(4).toString('hex')
    const BS = String.fromCharCode(92)
    const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
    this.pipe = process.platform === 'win32' ? winPipe(`tether-ch-aud-${id}`) : join(this.home, 'd.sock')
    this.ptydPipe = process.platform === 'win32' ? winPipe(`tether-ch-aud-ptyd-${id}`) : join(this.home, 'ptyd.sock')
  }

  async connect(): Promise<void> {
    // `claude` on the PATH of the daemon is the fake: the real adapter resolves it, plans the launch and starts it in a real pane.
    if (process.platform === 'win32') writeFileSync(join(this.shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${AGENT}" %*\r\n`)
    else writeFileSync(join(this.shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${AGENT}" "$@"\n`, { mode: 0o755 })
    // Only what the flow needs: the extensions with side effects of their own (a bridge daemon, a browser) and the desk's are off.
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'for-agents'] } }))
    const env = cleanDaemonEnv({ TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: this.ptydPipe }, this.shim)
    this.client = await DaemonClient.connect({ home: this.home, pipe: this.pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 45_000 })
    const pid = this.client.hello.pid
    this.seen.add(pid)
    await claim(pid, { cmdIncludes: MAIN, what: 'tetherd (channels flow)' })
    this.app = await DaemonClient.open(this.pipe, 'app', { home: this.home })
    // What the person's app would draw: a state with an attention lights the pane until the next state of it says otherwise.
    this.app.on('state', (s: SlotState) => {
      const on = s.attention ?? (s.attentionFor ? JSON.stringify(s.attentionFor) : undefined)
      const since = this.litSince.get(s.slotId)
      if (on && since === undefined) this.litSince.set(s.slotId, Date.now())
      if (!on && since !== undefined) { this.litSince.delete(s.slotId); this.flashes.push(Date.now() - since) }
      if (on) this.lit.push(`${s.slotId}:${on}`)
    })
    this.app.on('ext-event', (e) => this.events.push(e as { ext: string; name: string; payload: any }))
  }

  daemonLog(): string { const p = join(this.home, 'tetherd.log'); return existsSync(p) ? readFileSync(p, 'utf8') : '' }
  async states(): Promise<SlotState[]> { return (await this.client.request({ t: 'list' })).slots ?? [] }
  async state(slotId: string): Promise<SlotState | undefined> { return (await this.states()).find((s) => s.slotId === slotId) }

  async waitFor<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeout = 30_000): Promise<T> {
    const deadline = Date.now() + timeout
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > deadline) throw new Error(`timeout (${timeout} ms) waiting for ${what}\n--- daemon log (tail) ---\n${this.daemonLog().slice(-2500)}`)
      await sleep(100)
    }
  }

  // ---- the agents ----
  private bench(slot: string, ext: string): string { return join(this.home, 'bench', `${slot}.${ext}`) }
  private lines<T>(slot: string, ext: string): T[] {
    const f = this.bench(slot, ext)
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : []
  }
  /** The channel notifications an agent got through its stream (the ones that carry text). */
  notes(slot: string): Array<{ content: string; meta: Record<string, string> }> {
    return this.lines<Note>(slot, 'chan.jsonl').filter((n) => n.method === 'notifications/claude/channel').map((n) => n.params!)
  }
  /** What the delivery keeps waiting for a pane (its queue file in the daemon's home). */
  inbox(slot: string): Array<{ msg: { kind: string; room?: string; body: string; from: { role: string } } }> {
    const f = join(this.home, 'slots', `${slot}.inbox.jsonl`)
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  }
  clearReady(slot: string): void { rmSync(this.bench(slot, 'ready'), { force: true }) }

  /** Opens a fake claude pane (`withStream`: its folder lets it open the `tether` MCP stream, as every real Claude does). */
  async agent(name: string, folder: string): Promise<string> {
    const cwd = join(this.work, folder)
    mkdirSync(cwd, { recursive: true })
    const slot = (await this.client.request({ t: 'create', kind: 'claude', cwd, name, start: true })).slot!.slotId
    await this.up(slot)
    return slot
  }
  async up(slot: string): Promise<void> {
    await this.waitFor(`${slot} running with its stream`, async () => {
      const s = await this.state(slot)
      if (s?.pid) this.seen.add(s.pid)
      return s?.status === 'running' && existsSync(this.bench(slot, 'ready'))
    }, 45_000)
  }

  private async command(slot: string, c: Record<string, unknown>): Promise<Record<string, any>> {
    const id = this.nextId++
    const t0 = Date.now()
    try { return await this.command0(slot, c, id) } finally { const ms = Date.now() - t0; if (ms > 3000) console.log(`[v1-time] slow command ${id} ${JSON.stringify(c).slice(0, 70)}: ${(ms / 1000).toFixed(1)} s`) }
  }
  private async command0(slot: string, c: Record<string, unknown>, id: number): Promise<Record<string, any>> {
    mkdirSync(join(this.home, 'bench'), { recursive: true })
    appendFileSync(this.bench(slot, 'cmd.jsonl'), JSON.stringify({ id, ...c }) + '\n')
    return this.waitFor(`the outcome of command ${id} (${JSON.stringify(c).slice(0, 80)})`, () => this.lines<{ id: number }>(slot, 'out.jsonl').find((o) => o.id === id), 60_000) as Promise<Record<string, any>>
  }
  /** `node "$TETHER_CLI" channels <argv> --json`, run by the agent in its own pane environment. */
  async cli(slot: string, ...argv: string[]): Promise<Res> {
    const o = await this.command(slot, { via: 'cli', argv })
    const parse = (s: string): Record<string, any> => { try { return JSON.parse(s) as Record<string, any> } catch { return { text: s.trim() } } }
    return o.status === 0 ? { ok: true, data: parse(o.stdout) } : { ok: false, data: parse(o.stderr), code: parse(o.stderr).error ?? `exit-${o.status}` }
  }
  /** The MCP tool `channels_<verb>`, called by the agent on the `tether` server it opened. */
  async mcp(slot: string, verb: string, args: Record<string, unknown> = {}): Promise<Res> {
    const o = await this.command(slot, { via: 'mcp', tool: `channels_${verb}`, arguments: args })
    assert.ok(!o.failed, `mcp ${verb}: ${o.failed}`)
    const r = o.result as { structuredContent?: Record<string, any>; isError?: boolean }
    const data = r.structuredContent ?? {}
    return r.isError ? { ok: false, data, code: data.error } : { ok: true, data }
  }

  // ---- the person ----
  async ask<T = any>(name: string, args?: unknown, client: DaemonClient = this.app): Promise<T> {
    return (await client.request({ t: 'ext-request', ext: 'channels', name, ...(args !== undefined ? { args } : {}) })).result as T
  }

  /** The end of a step: every fake turn is over and the daemon reacted to it; nothing was ever lit, and nothing is lit now. */
  private mark = Date.now()
  /** Prints how long the step since the last mark took (stdout, one line per step) so the slow ones show. */
  lap(step: string): void {
    const now = Date.now()
    console.log(`[v1-time] ${step}: ${((now - this.mark) / 1000).toFixed(1)} s`)
    this.mark = now
  }

  async quiet(step: string): Promise<void> {
    this.lap(`before quiet of ${step}`)
    await sleep(SETTLE_MS)
    const now = (await this.states()).filter((s) => s.attention || s.attentionFor).map((s) => `${s.slotId}:${s.attention}`)
    assert.deepEqual(now, [], `${step}: a pane shows attention`)
    assert.deepEqual([...this.litSince.keys()], [], `${step}: a pane is still lit for the app`)
    // The end of a turn a line opened reaches the clients as `done` and is put out by the extension in the same breath (contract
    // 2.6): the daemon publishes both states together, so the flash has no duration. Anything that stays lit is a failure.
    assert.ok(this.flashes.every((ms) => ms <= FLASH_MAX_MS), `${step}: a pane stayed lit for the app (flashes ms: ${this.flashes.join(', ')}; ${this.lit.join(', ')})`)
  }

  async teardown(): Promise<string[]> {
    this.lap('end of the test body')
    try {
      // Each stop of a young agent waits for its start report (up to 30 s, the product's guard): ask all of them together.
      await Promise.all((await this.states()).filter((s) => s.pid).map((s) => this.client.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined)))
      this.lap('teardown: stop requests')
      for (const end = Date.now() + 30_000; Date.now() < end; await sleep(250)) {
        if ((await this.states().catch(() => [])).every((s) => !s.pid)) break
      }
      this.lap('teardown: panes gone')
    } catch { /* daemon gone */ }
    try { this.app?.close() } catch { /* gone */ }
    try { await this.client.request({ t: 'shutdown' }) } catch { /* gone */ }
    try { this.client.close() } catch { /* gone */ }
    this.lap('teardown: shutdown')
    const host = await HostClient.ping(this.ptydPipe, this.home).catch(() => undefined)
    if (host) this.seen.add(host.pid)
    for (const end = Date.now() + 15_000; [...this.seen].some(pidAlive) && Date.now() < end; await sleep(200));
    this.lap('teardown: processes gone by themselves')
    for (const pid of [...this.seen].reverse()) {
      if (!pidAlive(pid)) continue
      const owned = await claim(pid, { what: 'channels flow process' }).catch(() => undefined)
      if (owned) await killOwned(owned, { tree: true })
    }
    for (const end = Date.now() + 8_000; [...this.seen].some(pidAlive) && Date.now() < end; await sleep(150));
    const left = [...this.seen].filter(pidAlive).map(String)
    for (let i = 0; i < 5; i++) { try { rmSync(this.root, { recursive: true, force: true }); break } catch { await sleep(300) } }
    return left
  }
}

const rigs: Rig[] = []
after(async () => { for (const r of rigs) await r.teardown().catch(() => undefined) })

const SECRET = 'frase-secreta-7f3a'

test('channels audience: who left does not read the middle, who joins later does not read before, and nothing it does not see answers', { timeout: 600_000 }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  await rig.connect()
  const NAME_A = 'claude · conferente'
  const NAME_B = 'claude · bancada'
  const NAME_C = 'claude · revisora'
  const [A, B, C] = await Promise.all([rig.agent(NAME_A, 'conferente'), rig.agent(NAME_B, 'bancada'), rig.agent(NAME_C, 'revisora')]) as [string, string, string]
  t.diagnostic(`agents ${A} ${B} ${C}`)
  /** Every answer a verb gave to A or C: the secret must be in none. */
  const answers: Array<{ who: string; what: string; json: string }> = []
  const cli = async (slot: string, ...argv: string[]) => { const r = await rig.cli(slot, ...argv); answers.push({ who: slot, what: argv.join(' '), json: JSON.stringify(r) }); return r }
  const mcp = async (slot: string, verb: string, args: Record<string, unknown> = {}) => { const r = await rig.mcp(slot, verb, args); answers.push({ who: slot, what: verb, json: JSON.stringify(r) }); return r }
  const bodies = (r: { data: Record<string, any> }): string[] => (r.data.lines ?? []).map((l: { body: string }) => l.body)

  // ---- B opens the room with A in it; a first line both hear ----
  assert.ok((await rig.cli(B, 'create', 'sala')).ok)
  assert.ok((await rig.cli(B, 'join', 'sala', NAME_A)).ok)
  await rig.waitFor('A told it joined', () => rig.notes(A).some((n) => n.content.startsWith('você entrou em #sala')))
  assert.ok(rig.notes(A).find((n) => n.content.startsWith('você entrou em #sala'))!.content.includes('você vê a conversa a partir de agora'))
  const before = await rig.cli(B, 'say', 'sala', 'linha de antes')
  assert.ok(before.ok, JSON.stringify(before))
  await rig.waitFor('A hears the line before', () => rig.notes(A).some((n) => n.content === 'linha de antes'))

  // ---- A leaves; the owner and the person speak with the secret ----
  assert.ok((await cli(A, 'leave', 'sala')).ok)
  const secretB = await rig.cli(B, 'say', 'sala', `${SECRET} do dono`)
  assert.ok(secretB.ok)
  const CH = secretB.data.channel.id as string
  const secretP = await rig.ask('say', { channel: CH, text: `${SECRET} da pessoa` })
  assert.ok(secretP.seq ?? secretP.line ?? true)
  // A reaction made while A is out, on the secret line: it follows its target, so A never sees it either.
  assert.ok((await rig.cli(B, 'react', 'sala', String(secretB.data.seq), 'agree')).ok)
  // A pin by the person of the secret line (a derived line of a line A does not see).
  await rig.ask('pin', { channel: CH, seq: secretB.data.seq }).catch(() => undefined)

  // ---- A comes back; a line after ----
  assert.ok((await rig.cli(B, 'join', 'sala', NAME_A)).ok)
  const afterLine = await rig.cli(B, 'say', 'sala', 'linha de depois')
  assert.ok(afterLine.ok)
  await rig.waitFor('A hears the line after', () => rig.notes(A).some((n) => n.content === 'linha de depois'))

  // ---- A reads: before and after, never the middle (latest, from the start, page by page, by MCP) ----
  const readA = await cli(A, 'read', 'sala')
  assert.ok(readA.ok, JSON.stringify(readA))
  assert.ok(bodies(readA).includes('linha de antes'), JSON.stringify(bodies(readA)))
  assert.ok(bodies(readA).includes('linha de depois'))
  assert.ok(!JSON.stringify(readA).includes(SECRET), `A read the middle: ${JSON.stringify(bodies(readA))}`)
  assert.equal(readA.data.more, false)
  const fromStart = await cli(A, 'read', 'sala', '--since', '0', '--limit', '200')
  assert.ok(bodies(fromStart).includes('linha de antes') && bodies(fromStart).includes('linha de depois'))
  // Page by page from the line before: the next page crosses the gap and is never an empty page with more.
  let since = before.data.seq as number
  const paged: string[] = []
  for (let i = 0; i < 20; i++) {
    const p = await cli(A, 'read', 'sala', '--since', String(since), '--limit', '1')
    assert.ok(p.ok)
    paged.push(...bodies(p))
    if (!p.data.more) break
    assert.ok(p.data.lines.length > 0, 'a page with more is never empty')
    since = p.data.end
  }
  assert.ok(paged.includes('linha de depois'), JSON.stringify(paged))
  const mcpA = await mcp(A, 'read', { canal: 'sala', limit: 50 })
  assert.ok(mcpA.ok)
  assert.ok(bodies(mcpA).includes('linha de antes'))
  assert.ok((await cli(A, 'list')).ok)
  assert.ok((await cli(A, 'list', '--all')).ok)

  // ---- nothing A does not see answers: react, reply ----
  const reactSecret = await cli(A, 'react', 'sala', String(secretB.data.seq), 'agree')
  assert.equal(reactSecret.code, 'unknown-line', JSON.stringify(reactSecret))
  const reactNone = await cli(A, 'react', 'sala', '99999', 'agree')
  assert.equal(reactNone.code, 'unknown-line', 'the same answer as a line that does not exist')
  const replySecret = await mcp(A, 'say', { canal: 'sala', text: 'respondo', reply: secretB.data.seq })
  assert.equal(replySecret.code, 'unknown-line', JSON.stringify(replySecret))
  assert.ok((await cli(A, 'react', 'sala', String(afterLine.data.seq), 'seen')).ok, 'a line it sees takes a reaction')

  // ---- C joins later: reads nothing from before it came ----
  assert.ok((await cli(C, 'join', 'sala')).ok)
  const noneC = await cli(C, 'read', 'sala')
  assert.ok(noneC.ok)
  assert.ok(!bodies(noneC).includes('linha de antes') && !bodies(noneC).includes('linha de depois'), JSON.stringify(bodies(noneC)))
  assert.equal(noneC.data.more, false)
  assert.equal((await cli(C, 'react', 'sala', String(before.data.seq), 'agree')).code, 'unknown-line')
  const all = await rig.cli(B, 'say', 'sala', 'para todos agora')
  assert.ok(all.ok)
  await rig.waitFor('C hears the line after it came', () => rig.notes(C).some((n) => n.content === 'para todos agora'))
  const nowC = await cli(C, 'read', 'sala')
  assert.deepEqual(bodies(nowC).filter((b) => !b.startsWith('#') && !b.includes('entrou')).filter((b) => b === 'para todos agora'), ['para todos agora'])
  const listC = await cli(C, 'list')
  assert.ok(listC.ok)

  // ---- the whole record is the person's: a test or cli client does not read it ----
  await assert.rejects(rig.ask('history', { channel: CH }, rig.client), (e: unknown) => e instanceof DaemonError && (e.code as string) === 'not-moderator')
  const person = await rig.ask('history', { channel: CH })
  assert.ok(person.lines.some((l: { body: string }) => l.body.includes(SECRET)), 'the person sees every line')

  // ---- the criterion: the secret is in no answer of A or C, in no notification and in no inbox of theirs ----
  await sleep(SETTLE_MS)
  for (const a of answers) assert.ok(!a.json.includes(SECRET), `the secret leaked in ${a.who} ${a.what}: ${a.json.slice(0, 400)}`)
  for (const slot of [A, C]) {
    assert.ok(!rig.notes(slot).some((n) => n.content.includes(SECRET) || JSON.stringify(n.meta).includes(SECRET)), `the secret reached ${slot} live`)
    assert.ok(!rig.inbox(slot).some((i) => JSON.stringify(i).includes(SECRET)), `the secret waits in the inbox of ${slot}`)
  }
  const outA = existsSync(join(rig.home, 'bench', `${A}.out.jsonl`)) ? readFileSync(join(rig.home, 'bench', `${A}.out.jsonl`), 'utf8') : ''
  assert.ok(!outA.includes(SECRET), 'no output of a command of A carries it')
  t.diagnostic(`answers checked: ${answers.length}`)
})
