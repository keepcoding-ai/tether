// Reserved conversation end to end (canais-surdo, step 5): the person talks with only part of the room. A PRIVATE tetherd with
// fake `claude` agents (test/fixtures/channels/agent-live.cjs, the rig of channels.deafen.test.ts) and one `app` client as the
// person. She reserves the conversation with B; A (the owner) and C are left out and told nothing. A secret phrase said by her
// and by B reaches B (marked `reserved`) and never A nor C: not their screen, stream, inbox or read; their say is refused
// `reserved`. At the end, the next delivery each one gets carries the gap and no word of what was said. Then the person shares her
// secret speech with C (step 6): C gets it marked `shared_by`, reads it and the reactions on it, and the neighbor stays `unknown-line`.
// Run alone: node --test --test-concurrency=1 test/e2e/channels.reserve.test.ts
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
    this.root = mkdtempSync(join(tmpdir(), 'tether-ch-res-'))
    this.home = join(this.root, 'home')
    this.work = join(this.root, 'work')
    this.shim = join(this.root, 'shim')
    mkdirSync(this.home); mkdirSync(this.work); mkdirSync(this.shim)
    const id = randomBytes(4).toString('hex')
    const BS = String.fromCharCode(92)
    const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
    this.pipe = process.platform === 'win32' ? winPipe(`tether-ch-res-${id}`) : join(this.home, 'd.sock')
    this.ptydPipe = process.platform === 'win32' ? winPipe(`tether-ch-res-ptyd-${id}`) : join(this.home, 'ptyd.sock')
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

const SECRET = 'frase-secreta-reservada-4b7d'

test('channels reserve: the secret reaches only who hears, marked reserved; who is out gets nothing, is refused, and gets the gap after the end', { timeout: 600_000 }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  await rig.connect()
  const NAME_A = 'claude · dona'
  const NAME_B = 'claude · ouvinte'
  const NAME_C = 'claude · fora'
  const [A, B, C] = await Promise.all([rig.agent(NAME_A, 'dona'), rig.agent(NAME_B, 'ouvinte'), rig.agent(NAME_C, 'fora')]) as [string, string, string]
  t.diagnostic(`agents ${A} ${B} ${C}`)

  assert.ok((await rig.cli(A, 'create', 'sala')).ok)
  assert.ok((await rig.cli(A, 'join', 'sala', NAME_B)).ok)
  assert.ok((await rig.cli(A, 'join', 'sala', NAME_C)).ok)
  const first = await rig.cli(A, 'say', 'sala', 'linha de antes')
  assert.ok(first.ok, JSON.stringify(first))
  const CH = first.data.channel.id as string
  await rig.waitFor('B and C hear the line before', () => rig.notes(B).some((n) => n.content === 'linha de antes') && rig.notes(C).some((n) => n.content === 'linha de antes'))

  // ---- only the owner commands: the person takes A's channel first ----
  await rig.ask('give', { channel: CH, to: 'user' })
  await sleep(SETTLE_MS)

  // ---- the person reserves with B: nothing delivered to anyone ----
  const notesA = rig.notes(A).length
  const notesB = rig.notes(B).length
  const notesC = rig.notes(C).length
  await assert.rejects(rig.ask('reserve', { channel: CH, heard: [B] }, rig.client), (e: unknown) => e instanceof DaemonError && (e.code as string) === 'not-moderator')
  const r = await rig.ask('reserve', { channel: CH, heard: [B] })
  assert.deepEqual(r.channel.reserved.heard, [B])
  assert.deepEqual([...r.out].sort(), [A, C].sort())
  await sleep(SETTLE_MS)
  assert.equal(rig.notes(A).length + rig.notes(B).length + rig.notes(C).length, notesA + notesB + notesC, 'starting delivers nothing (decision 5)')
  const members = await rig.ask('members', { channel: CH })
  assert.equal(members.members.find((m: { id: string }) => m.id === C).outside, true)
  assert.equal(members.members.find((m: { id: string }) => m.id === B).outside, undefined)

  // ---- the secret: to B, marked reserved; A and C refused ----
  const said = await rig.ask('say', { channel: CH, text: `${SECRET} da pessoa`, audRev: r.channel.audRev })
  assert.deepEqual(Object.keys(said.receipts), [B])
  const got = await rig.waitFor('B gets the secret', () => rig.notes(B).find((n) => n.content.includes(SECRET)))
  assert.equal(got.meta.reserved, 'true', 'the delivery says it is of the reserved conversation')
  assert.ok((await rig.mcp(B, 'say', { canal: 'sala', text: `${SECRET} do ouvinte` })).ok)
  const sayA = await rig.cli(A, 'say', 'sala', 'e eu?')
  assert.equal(sayA.code, 'reserved', JSON.stringify(sayA))
  const sayC = await rig.mcp(C, 'say', { canal: 'sala', text: 'falo?' })
  assert.equal(sayC.code, 'reserved', JSON.stringify(sayC))
  const readB = await rig.cli(B, 'read', 'sala', '--since', '0', '--limit', '200')
  assert.ok(readB.ok && readB.data.lines.some((l: { body: string; reserved?: boolean }) => l.body.includes(SECRET) && l.reserved === true), 'B reads the speech, marked reserved')

  await sleep(SETTLE_MS)
  for (const [who, n] of [[A, notesA], [C, notesC]] as const) {
    assert.equal(rig.notes(who).length, n, `deliveries reached ${who} while out: ${JSON.stringify(rig.notes(who).slice(n))}`)
    assert.ok(!rig.inbox(who).some((i) => JSON.stringify(i).includes(SECRET)), `the secret waits in no inbox of ${who}`)
    const screen = (await rig.client.request({ t: 'read-screen', slotId: who } as never)) as { screen?: { data: string } }
    assert.ok(!(screen.screen?.data ?? '').includes(SECRET), `the secret is not on ${who}'s screen`)
    const read = await rig.cli(who, 'read', 'sala', '--since', '0', '--limit', '200')
    assert.ok(read.ok && !JSON.stringify(read).includes(SECRET), `${who} reads nothing of it`)
  }

  // ---- the end: no delivery now; the next one carries the gap ----
  const end = await rig.ask('unreserve', { channel: CH })
  assert.equal(end.already, false)
  assert.equal(end.channel.reserved, undefined)
  const stale = await rig.ask('say', { channel: CH, text: 'com a tela velha', audRev: r.channel.audRev }).then(() => 'ok', (e: unknown) => (e as DaemonError).code)
  assert.equal(stale, 'audience-changed')
  assert.ok((await rig.ask('say', { channel: CH, text: 'linha de depois' })))
  const backC = await rig.waitFor('C gets the line after', () => rig.notes(C).find((n) => n.content === 'linha de depois'))
  assert.match(backC.meta.gap ?? '', /^\d\d:\d\d a \d\d:\d\d$/, 'the gap rides on the next delivery')
  assert.equal(backC.meta.reserved, undefined)
  assert.ok(!rig.notes(C).some((n) => n.content.includes(SECRET) || JSON.stringify(n.meta).includes(SECRET)), 'the secret never reached C')
  assert.ok((await rig.mcp(C, 'say', { canal: 'sala', text: 'voltei' })).ok)
  const person = await rig.ask('history', { channel: CH })
  assert.ok(person.lines.some((l: { body: string; reserved?: boolean }) => l.body.includes(SECRET) && l.reserved === true), 'the person sees every line, marked')

  // ---- share (step 6): the person shares her secret speech with C; C reads only it and its reactions, the neighbor stays unknown ----
  const shared = person.lines.find((l: { body: string }) => l.body === `${SECRET} da pessoa`) as { seq: number }
  const neighbor = person.lines.find((l: { body: string }) => l.body === `${SECRET} do ouvinte`) as { seq: number }
  assert.ok(shared && neighbor, 'both secret speeches are in the record')
  assert.ok((await rig.mcp(B, 'react', { canal: 'sala', seq: shared.seq, reaction: 'agree' })).ok)
  assert.ok((await rig.mcp(B, 'react', { canal: 'sala', seq: neighbor.seq, reaction: 'seen' })).ok)
  await assert.rejects(rig.ask('share', { channel: CH, agent: C, from: shared.seq }, rig.client), (e: unknown) => e instanceof DaemonError && (e.code as string) === 'not-moderator')
  const share = await rig.ask('share', { channel: CH, agent: C, from: shared.seq })
  assert.equal(share.delivered, 1)
  const gotShared = await rig.waitFor('C gets the shared speech', () => rig.notes(C).find((n) => n.content.startsWith(`${SECRET} da pessoa`)))
  assert.ok(gotShared.meta.shared_by, 'the delivery says who shared it')
  assert.ok(!rig.notes(C).some((n) => n.content.includes(`${SECRET} do ouvinte`)), 'the neighbor is never delivered')
  const readC = await rig.cli(C, 'read', 'sala', '--since', '0', '--limit', '200')
  assert.ok(readC.ok, JSON.stringify(readC))
  const textC = JSON.stringify(readC.data)
  assert.ok(textC.includes(`${SECRET} da pessoa`), 'C reads the shared speech')
  const lineC = (readC.data.lines as Array<{ seq: number; reactions?: unknown }>).find((l) => l.seq === shared.seq)
  assert.ok(lineC && JSON.stringify(lineC.reactions ?? '').includes(NAME_B), `and the reaction on it: ${JSON.stringify(lineC)}`)
  assert.ok(!textC.includes(`${SECRET} do ouvinte`), 'never the neighbor')
  const onNeighbor = await rig.mcp(C, 'react', { canal: 'sala', seq: neighbor.seq, reaction: 'seen' })
  assert.equal(onNeighbor.code, 'unknown-line', JSON.stringify(onNeighbor))
  const record = await rig.ask('history', { channel: CH })
  assert.ok(record.lines.some((l: { seq: number; event?: { type: string } }) => l.seq === share.seq && l.event?.type === 'share'), 'one line in the channel says it')
})
