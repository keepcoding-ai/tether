// Deafen end to end (canais-surdo, step 3): the person puts B out of the conversation and calls it back. A PRIVATE tetherd with
// fake `claude` agents (test/fixtures/channels/agent-live.cjs, the rig of channels.audience.test.ts) and one `app` client as the
// person. B is told it is out; the person and the owner speak with a secret phrase; neither B's screen nor its stream nor its
// inbox has the body, not one delivery reaches B while it is out, and B's say is refused `deafened`. Called back, the next
// delivery B gets carries the gap (`gap`) and no word of what was said.
// Run alone: node --test --test-concurrency=1 test/e2e/channels.deafen.test.ts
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

const SECRET = 'frase-secreta-surdo-9c2e'

test('channels deafen: out, B gets nothing of what is said and cannot speak; back, the next delivery carries the gap', { timeout: 600_000 }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  await rig.connect()
  const NAME_A = 'claude · dona'
  const NAME_B = 'claude · surdo'
  const [A, B] = await Promise.all([rig.agent(NAME_A, 'dona'), rig.agent(NAME_B, 'surdo')]) as [string, string]
  t.diagnostic(`agents ${A} ${B}`)

  // ---- A opens the room with B in it; a first line B hears ----
  assert.ok((await rig.cli(A, 'create', 'sala')).ok)
  assert.ok((await rig.cli(A, 'join', 'sala', NAME_B)).ok)
  const first = await rig.cli(A, 'say', 'sala', 'linha de antes')
  assert.ok(first.ok, JSON.stringify(first))
  const CH = first.data.channel.id as string
  await rig.waitFor('B hears the line before', () => rig.notes(B).some((n) => n.content === 'linha de antes'))

  // ---- only the owner commands: the person takes A's channel first ----
  await rig.ask('give', { channel: CH, to: 'user' })

  // ---- the person deafens B: one notice, and from then on nothing ----
  const out = await rig.ask('deafen', { channel: CH, agent: B })
  assert.equal(out.already, false)
  await rig.waitFor('B told it is out', () => rig.notes(B).some((n) => n.content.includes('você está fora da conversa de #sala até ser chamado de volta')))
  const members = await rig.ask('members', { channel: CH })
  assert.equal(members.members.find((m: { id: string }) => m.id === B).deafened, true)
  await assert.rejects(rig.ask('deafen', { channel: CH, agent: B }, rig.client), (e: unknown) => e instanceof DaemonError && (e.code as string) === 'not-moderator')
  const notesOut = rig.notes(B).length

  await rig.ask('say', { channel: CH, text: `${SECRET} da pessoa` })
  assert.ok((await rig.cli(A, 'say', 'sala', `${SECRET} da dona`)).ok)
  const sayB = await rig.mcp(B, 'say', { canal: 'sala', text: 'ainda falo?' })
  assert.equal(sayB.code, 'deafened', JSON.stringify(sayB))
  const sayCli = await rig.cli(B, 'say', 'sala', 'e pela cli?')
  assert.equal(sayCli.code, 'deafened', JSON.stringify(sayCli))
  const readB = await rig.cli(B, 'read', 'sala')
  assert.ok(readB.ok)
  assert.ok(!JSON.stringify(readB).includes(SECRET), 'B reads nothing of the gap')

  // ---- the criterion: zero deliveries to B while it is out; the body in no screen, stream or inbox of B ----
  await sleep(SETTLE_MS)
  assert.equal(rig.notes(B).length, notesOut, `deliveries reached B while it was out: ${JSON.stringify(rig.notes(B).slice(notesOut))}`)
  assert.equal(rig.inbox(B).length, 0, 'nothing waits for B either')
  const screen = (await rig.client.request({ t: 'read-screen', slotId: B } as never)) as { screen?: { data: string } }
  assert.ok(!(screen.screen?.data ?? '').includes(SECRET), 'the secret is not on B\'s screen')
  assert.ok(!rig.notes(B).some((n) => n.content.includes(SECRET) || JSON.stringify(n.meta).includes(SECRET)), 'the secret never reached B live')
  assert.ok(!rig.inbox(B).some((i) => JSON.stringify(i).includes(SECRET)), 'the secret waits in no inbox of B')

  // ---- called back: the next delivery carries the gap; then B hears and speaks again ----
  const back = await rig.ask('undeafen', { channel: CH, agent: B })
  assert.equal(back.already, false)
  assert.match(back.gap, /^\d\d:\d\d a \d\d:\d\d$/)
  const ret = await rig.waitFor('B gets the return notice', () => rig.notes(B).slice(notesOut)[0])
  assert.equal(ret.meta.gap, back.gap, 'the gap rides as an attribute on the next delivery')
  assert.ok(ret.content.includes(`você esteve fora de ${back.gap}`), ret.content)
  assert.ok(!ret.content.includes(SECRET) && !JSON.stringify(ret.meta).includes(SECRET))
  assert.ok((await rig.cli(A, 'say', 'sala', 'linha de depois')).ok)
  await rig.waitFor('B hears the line after', () => rig.notes(B).some((n) => n.content === 'linha de depois'))
  assert.ok((await rig.mcp(B, 'say', { canal: 'sala', text: 'voltei' })).ok)
  const readBack = await rig.cli(B, 'read', 'sala', '--since', '0', '--limit', '200')
  assert.ok(readBack.ok)
  assert.ok(!JSON.stringify(readBack).includes(SECRET), 'back, it still reads nothing of the gap')
  assert.ok(JSON.stringify(readBack).includes('linha de antes') && JSON.stringify(readBack).includes('linha de depois'))
  const person = await rig.ask('history', { channel: CH })
  assert.ok(person.lines.some((l: { body: string }) => l.body.includes(SECRET)), 'the person sees every line')
})
