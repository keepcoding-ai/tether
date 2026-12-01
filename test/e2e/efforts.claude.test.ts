// Efforts, milestone 1 with REAL Claude Code agents (haiku) in a PRIVATE tetherd (own home, pipe and pane host).
// A creates an effort by the MCP tools (status doing, now, a decision with two options, one note); B lists, reads it and answers.
// The proof is read from the store through the requests of the extension, not only from what the agents say.
// Run alone: node --test --test-concurrency=1 test/e2e/efforts.claude.test.ts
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

  async type(slotId: string, text: string): Promise<void> {
    this.client.input(slotId, text)
    await sleep(150)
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

const TITLE = 'Prova do telhado azul'
const NOW = 'medindo as telhas'
const QUESTION = 'Qual cor de telha usamos?'
const OPT_1 = 'barro'
const OPT_2 = 'cinza'
const NOTE = 'telhas medidas pelo agente A'

test('efforts M1: real Claudes: A creates, sets, asks and notes; B lists, reads and reports', { timeout: 900_000 }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  await rig.connect()
  const note = (s: string): void => { t.diagnostic(s); console.log(`# ${s}`) }
  const NAME_A = 'claude · autor'
  const NAME_B = 'claude · leitor'

  const A = await rig.claude(NAME_A, ['create', 'set', 'ask', 'note', 'read', 'list'])
  const B = await rig.claude(NAME_B, ['list', 'read', 'activity'])
  note(`both open: ${A} ${B}`)

  // ---- A: literal orders, by the tether tools ----
  const t0 = Date.now()
  await rig.type(A, `Use as ferramentas efforts do tether, nesta ordem: 1) efforts_create com title "${TITLE}"; 2) efforts_set nesse effort com status "doing" e now "${NOW}"; 3) efforts_ask nesse effort com question "${QUESTION}" e options ["${OPT_1}", "${OPT_2}"]; 4) efforts_note nesse effort com text "${NOTE}". Não faça mais nada.`)
  const created = await rig.waitFor('effort created', async () => {
    const l = await rig.ask('list', {})
    return (l.efforts as Array<{ id: string; title: string }>).find((e) => e.title === TITLE)
  }, 150_000)
  await rig.waitFor('A made its four calls', async () => (await rig.ask('read', { effort: created.id })).activity.some((a: { kind: string; text?: string }) => a.kind === 'note' && a.text === NOTE) || undefined, 150_000)
  await rig.idle(A)
  note(`A done after ${Date.now() - t0} ms; tools: ${Rig.tools(await rig.raw(A)).join(', ')}`)

  // ---- the store, not the talk ----
  const v = await rig.ask('read', { effort: created.id })
  assert.equal(v.effort.title, TITLE)
  assert.equal(v.effort.status, 'doing')
  assert.equal(v.effort.now, NOW)
  assert.ok(v.effort.channel, 'the effort has its channel')
  assert.equal(v.effort.owner, A, 'A owns what it created')
  const open = v.decisions.filter((d: { answeredAt?: string }) => d.answeredAt === undefined)
  assert.equal(open.length, 1, 'one open decision')
  assert.equal(open[0].question, QUESTION)
  assert.deepEqual(open[0].options, [OPT_1, OPT_2])
  const noted = v.activity.find((a: { kind: string; text?: string }) => a.kind === 'note' && a.text === NOTE)
  assert.ok(noted, 'the note is in the Activity')
  assert.equal(noted.by.id ?? noted.by, A, 'the note carries A as author')
  assert.equal(noted.byName, NAME_A)
  assert.ok(v.room, 'the read view names the channel')
  const chans = await rig.app.request({ t: 'ext-request', ext: 'channels', name: 'list' })
  assert.ok(JSON.stringify(chans.result).includes(v.effort.channel), 'the channel exists in the channels extension')

  // ---- B: lists, reads, answers ----
  const tB = Date.now()
  await rig.type(B, `Use as ferramentas efforts do tether: liste os efforts (efforts_list), leia o effort "${TITLE}" (efforts_read) e responda, em uma frase, com o status dele, a pergunta aberta e a anotação da Atividade.`)
  await rig.waitFor('B called list and read', async () => { const n = Rig.tools(await rig.raw(B)); return n.includes('mcp__tether__efforts_list') && n.includes('mcp__tether__efforts_read') ? true : undefined }, 150_000)
  await rig.idle(B)
  const toolsB = Rig.tools(await rig.raw(B))
  const said = Rig.said(await rig.raw(B)).toLowerCase()
  note(`B done after ${Date.now() - tB} ms; tools: ${toolsB.join(', ')}; said: ${said.slice(-300)}`)
  assert.ok(toolsB.includes('mcp__tether__efforts_list'), 'B listed')
  assert.ok(toolsB.includes('mcp__tether__efforts_read'), 'B read')
  assert.ok(/doing|andando/.test(said), 'B reports the status')
  assert.ok(said.includes(QUESTION.toLowerCase().replace('?', '')), 'B reports the open question')
  assert.ok(said.includes('telhas medidas'), 'B reports the note')

  // ---- the person answers: A, who asked, is told in the effort's channel (the line that wakes it) ----
  const tAns = Date.now()
  await rig.ask('answer', { effort: created.id, decision: open[0].id, choice: 0 })
  const heard = await rig.waitFor('A hears the answer', async () => {
    const raw = await rig.raw(A)
    return raw.includes('respondeu a decisão') && raw.includes(OPT_1) ? true : undefined
  }, 150_000)
  assert.ok(heard)
  note(`A heard the answer after ${Date.now() - tAns} ms`)

  const left = await rig.teardown()
  assert.deepEqual(left, [], 'no process left behind')
})
