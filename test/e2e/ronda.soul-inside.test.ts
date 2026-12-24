// The ronda reaches a REAL local Soul (#50): the tether launches it with the ronda's MCP server and `--channels tether-ronda`
// next to the door's `--channels tether` (the flag adds up), so the nudge opens a turn of its own without one byte typed in
// the pane. Proved here:
//   (1) `ronda-set` is accepted and the ronda says channel "listening";
//   (2) with a draft typed and not submitted, the nudge opens a turn, the Soul answers it, the draft stays in the input box;
//       the proof is the channel's header on the Soul's screen with a reply under it, never what the model chose to say;
//   (3) the door's channel (`tether`) still delivers in the same run;
//   (4) once the agent is gone, the ronda's key is revoked (its MCP file is removed).
// Same rig as channels.soul-inside.test.ts: private tetherd, bench being born new by the engine's verbs. Never the user's tether.
// Run alone: node --test test/e2e/ronda.soul-inside.test.ts
// Env: RS_RUN_ROOT (where homes live, default os tmpdir), RS_EVIDENCE_DIR (evidence without keys), E4S_SOUL_BIN (soul-cli bin).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { Screen } from './harness.ts'
import { pidAlive } from './daemon-driver.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const SOUL_BIN = process.env.E4S_SOUL_BIN ?? 'C:/atrium/workspace/soul-cli/bin/soul'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const runRoot = process.env.RS_RUN_ROOT ?? tmpdir()
const evidenceDir = process.env.RS_EVIDENCE_DIR ?? `C:/atrium/.tmp/tether-agents/ronda-soul/run-${new Date().toISOString().replace(/[:.]/g, '-')}`

/** Evidence never carries a key: anything that looks like a secret token is replaced (uuids and paths are kept). */
function sanitized(text: string): string {
  assert.ok(!/TETHER_(SLOT|MCP|RONDA_MCP)_KEY=/.test(text), 'evidence carries a key assignment')
  return text.replace(/([A-Za-z]:[\\/][^\s"']+)|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{32,}/g, (m, path: string | undefined) => {
    if (path || !/^(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}$/.test(m)) return m
    return `<redacted ${m.length} chars>`
  })
}
const evidence = (name: string, text: string): void => {
  mkdirSync(evidenceDir, { recursive: true })
  writeFileSync(join(evidenceDir, name), sanitized(text))
}

/** The test daemon's environment (and so its agents'): no CLAUDE*, no TETHER_* and no NODE_TEST_CONTEXT of where this test runs. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^CLAUDE/i.test(k) || /^TETHER_/i.test(k) || k === 'NODE_TEST_CONTEXT') continue
    env[k] = v
  }
  return Object.assign(env, extra)
}

const BEING_SOURCE = `---
persona_slug: sonda
persona_name: Sonda
persona_summary: Ser de bancada, descartavel.
persona_description: "Sonda is a bench being: a disposable agent that exists only to prove engine mechanisms. It speaks little, in plain Brazilian Portuguese, says when it does not know, and keeps nothing it was not asked to keep. It is created, exercised and thrown away."
persona_native_language: pt-BR
---

Eu sou a Sonda, um ser de bancada: existo para provar mecanismos do motor.
Falo pouco, em portugues claro, e digo quando nao sei.
Sou descartavel e sei disso; nao guardo nada que nao me peçam.
`

class Rig {
  readonly root: string
  readonly home: string
  readonly ser: string
  readonly pipe: string
  readonly ptydPipe: string
  client!: DaemonClient
  app!: DaemonClient
  readonly seen = new Set<number>()
  readonly screen = new Screen(120, 40)
  /** Everything the pane printed, raw (the screen scrolls; the order of the answers is read here). */
  raw = ''

  constructor() {
    mkdirSync(runRoot, { recursive: true })
    this.root = mkdtempSync(join(runRoot, 'tether-rs-'))
    this.home = join(this.root, 'home')
    this.ser = join(mkdtempSync(join(tmpdir(), 'tether-rs-bench-')), 'ser')
    mkdirSync(this.home); mkdirSync(this.ser)
    const id = randomBytes(4).toString('hex')
    const BS = String.fromCharCode(92)
    const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
    this.pipe = process.platform === 'win32' ? winPipe(`tether-rs-${id}`) : join(this.home, 'd.sock')
    this.ptydPipe = process.platform === 'win32' ? winPipe(`tether-rs-ptyd-${id}`) : join(this.home, 'ptyd.sock')
  }

  soul(...args: string[]): void {
    const r = spawnSync(process.execPath, [SOUL_BIN, ...args], { cwd: this.ser, encoding: 'utf8', env: cleanEnv({}), timeout: 120_000 })
    assert.equal(r.status, 0, `soul ${args.join(' ')} failed (${r.status}):\n${`${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-1500)}`)
  }

  async connect(): Promise<void> {
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['soul', 'channels'], disabled: ['web-bridge', 'browser'] } }))
    const env = cleanEnv({ TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: this.ptydPipe, TETHER_SOUL_CMD: `node ${SOUL_BIN}`, TETHER_RONDA_TEST_SECONDS: '1' })
    this.client = await DaemonClient.connect({ home: this.home, pipe: this.pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 45_000 })
    this.seen.add(this.client.hello.pid)
    await claim(this.client.hello.pid, { cmdIncludes: MAIN, what: 'tetherd (ronda soul inside)' })
    this.client.on('data', (_slotId: string, data: string) => { this.screen.write(data); this.raw += data })
    this.app = await DaemonClient.open(this.pipe, 'app', { home: this.home })
  }

  async state(slotId: string): Promise<SlotState | undefined> {
    return ((await this.client.request({ t: 'list' })).slots ?? []).find((s: SlotState) => s.slotId === slotId)
  }
  daemonLog(): string { const p = join(this.home, 'tetherd.log'); return existsSync(p) ? readFileSync(p, 'utf8') : '' }
  /** The pane's text with no escape sequences and no whitespace (a TUI wraps and pads freely). */
  flat(): string { return this.raw.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][A-Za-z0-9]|\x1b./g, '').replace(/\s+/g, '') }

  async waitFor<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeout = 90_000): Promise<T> {
    const deadline = Date.now() + timeout
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > deadline) throw new Error(`timeout (${timeout} ms) waiting for ${what}\n--- daemon log (tail) ---\n${this.daemonLog().slice(-2000)}\n--- screen ---\n${this.screen.text()}`)
      await sleep(250)
    }
  }

  async ask<T = any>(name: string, args?: unknown): Promise<T> {
    return (await this.app.request({ t: 'ext-request', ext: 'channels', name, ...(args !== undefined ? { args } : {}) })).result as T
  }

  async teardown(): Promise<string[]> {
    try {
      const slots: SlotState[] = (await this.client.request({ t: 'list' })).slots ?? []
      for (const s of slots) if (s.pid) await this.client.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined)
      for (const end = Date.now() + 40_000; Date.now() < end; await sleep(250)) {
        if (((await this.client.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every((s: SlotState) => !s.pid)) break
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
      const owned = await claim(pid, { what: 'ronda soul inside e2e process' }).catch(() => undefined)
      if (owned) await killOwned(owned, { tree: true })
    }
    for (const end = Date.now() + 8_000; [...this.seen].some(pidAlive) && Date.now() < end; await sleep(150));
    const left = [...this.seen].filter(pidAlive).map(String)
    for (const dir of [resolve(this.ser, '..'), this.root]) {
      for (let i = 0; i < 5; i++) { try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) } }
    }
    return left
  }
}

const rigs: Rig[] = []
after(async () => { for (const r of rigs) await r.teardown().catch(() => undefined) })

const skip = existsSync(SOUL_BIN) ? false : `the Soul is not available (${SOUL_BIN})`

test('a real local Soul takes the ronda: the nudge opens a turn and the draft stays; the door channel still delivers; the key goes with the agent', { timeout: 900_000, skip }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  const t0 = Date.now()
  const log: string[] = []
  const note = (s: string): void => { const l = `[+${Math.round((Date.now() - t0) / 1000)}s] ${s}`; log.push(l); t.diagnostic(l) }
  const DRAFT = 'rascunho ainda nao enviado XQ7'
  const result: Record<string, string> = {}
  const dump = (extra: string): void => {
    evidence('summary.txt', `${log.join('\n')}\n${extra}\n`)
    evidence('daemon-log.txt', rig.daemonLog())
    evidence('soul-screen-final.txt', `${rig.screen.text()}\n`)
    evidence('soul-raw-flat.txt', `${rig.flat()}\n`)
  }
  /** The screen lines that hold the draft (the input box; a submitted draft would also echo above it). */
  const draftLines = (): string[] => rig.screen.text().split('\n').filter((l) => l.includes(DRAFT))
  /** A reply (`●`) on the screen under the last channel header matching `header`: that turn came from that channel. */
  const answered = (header: RegExp): boolean => {
    const lines = rig.screen.text().split('\n')
    const at = lines.findLastIndex((l) => header.test(l))
    return at >= 0 && lines.slice(at + 1).some((l) => /^\s*● \S/.test(l))
  }
  let left: string[] = []
  try {
    writeFileSync(join(rig.root, 'soul.md'), BEING_SOURCE)
    rig.soul('init', '-f', join(rig.root, 'soul.md'), '--replace')
    rig.soul('profiles', 'create', 'ana-teste', '--name', 'Ana Teste')
    await rig.connect()
    const client = rig.client

    // `-g`: without it the soul-cli reads an empty provider pool from the bench being (see channels.soul-inside.test.ts).
    const args = ['-g', '--model', 'cheap', '--effort', 'low', '-P', 'ana-teste', '--strategy', 'economy', '--yolo']
    const pane = (await client.request({ t: 'create', kind: 'soul', cwd: rig.ser, name: 'soul · ronda', args, start: true })).slot!.slotId
    await client.request({ t: 'attach', slotId: pane, cols: 120, rows: 40 })
    const st = await rig.waitFor('the Soul running', async () => { const s = await rig.state(pane); return s?.pid ? s : undefined }, 60_000)
    rig.seen.add(st.pid!)
    const cmdline = await rig.waitFor('the Soul command line', () => {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${st.pid} -or $_.ProcessId -eq ${st.pid} } | ForEach-Object { $_.CommandLine }`], { encoding: 'utf8' })
      return /--channels/.test(r.stdout) ? r.stdout : undefined
    }, 20_000)
    evidence('launch-cmdline.txt', cmdline)
    assert.match(cmdline, /--channels\s+tether-ronda/, 'the ronda channel is on the command line')
    assert.match(cmdline, /--channels\s+tether(?![-\w])/, 'the door channel is on the command line')

    const rondaFile = join(rig.home, 'ronda', 'mcp', `${pane}.json`)
    assert.ok(existsSync(rondaFile), 'the ronda MCP file is on disk while the agent runs')
    evidence('ronda-mcp-file.json', readFileSync(rondaFile, 'utf8'))
    const idle = async (what: string, timeout = 150_000): Promise<void> => {
      await rig.waitFor(what, async () => { const s = await rig.state(pane); return s?.status === 'running' && s.turn !== 'busy' && s.attention !== 'waiting' && rig.flat().length > 0 }, timeout)
    }
    await rig.waitFor('the Soul listening on the ronda channel', () => rig.daemonLog().includes(`slot ${pane}: ronda channel listening`), 120_000)
    await sleep(3000)
    await idle('the Soul idle at start')

    // ---- (1) and (2): a draft in the box, then the ronda ----
    {
      client.input(pane, DRAFT)
      await rig.waitFor('the draft in the input box', () => draftLines().length === 1, 30_000)
      evidence('1-draft-screen.txt', `${rig.screen.text()}\n`)
      const boxBefore = draftLines()[0]!.trimEnd()
      const on = await client.request({
        t: 'ronda-set', slotId: pane, interval: '8s',
        nudge: 'Ronda de bancada: não há trabalho pendente; diga isso em uma frase curta.',
      })
      note(`(1) ronda-set ${on.rondaOutcome}; channel ${on.ronda?.channel}`)
      assert.equal(on.rondaOutcome, 'created')
      assert.equal(on.ronda?.channel, 'listening')
      result.set = 'ok'
      await rig.waitFor('(2) the nudge sent through the channel', () => rig.daemonLog().includes(`slot ${pane}: ronda sent through the channel`), 60_000)
      // One nudge is enough: off before the next one is due (the one already sent stays with the Soul).
      await client.request({ t: 'ronda-off', slotId: pane, force: true })
      await rig.waitFor('(2) a turn opened', async () => (await rig.state(pane))?.turn === 'busy', 60_000)
      note('(2) turn busy')
      await rig.waitFor('(2) a reply under the tether-ronda channel header', () => answered(/▌ Channel tether-ronda\b/), 180_000)
      await idle('(2) idle again')
      await sleep(2000)
      assert.ok(answered(/▌ Channel tether-ronda\b/), 'the Soul answered the turn that came from the ronda channel')
      evidence('2-nudge-screen.txt', `${rig.screen.text()}\n`)
      // Still one line with the draft, the same as before the nudge: not submitted, and nothing typed next to it.
      assert.deepEqual(draftLines().map((l) => l.trimEnd()), [boxBefore], 'the draft is intact in the input box')
      note(`(2) ronda turn answered; draft line intact: ${JSON.stringify(boxBefore)}`)
      result.nudge = 'ok'
    }

    // ---- (3): the door's channel in the same run, the draft still there ----
    {
      const { channel } = await rig.ask('create', { name: 'bancada', title: 'Bancada de teste' })
      const CH: string = channel.id
      await rig.waitFor('the Soul joined with route inside', async () => {
        await rig.ask('join', { channel: CH, agent: pane }).catch(() => undefined)
        const m = await rig.ask('members', { channel: CH })
        return (m.members as { id: string; path?: string }[]).find((x) => x.id === pane)?.path === 'inside'
      }, 120_000)
      await sleep(3000)
      await idle('the Soul idle after the entry notice')
      const r = await rig.ask('say', { channel: CH, text: 'Teste de canal. Responda aqui na sua guia, sem ferramentas, com uma frase curta.' })
      note(`(3) said; receipt ${JSON.stringify(r.receipts)}`)
      assert.equal(r.receipts[pane], 'inside')
      // The entry notice is `from tether`; the line said here has another author.
      const said = /▌ Channel tether · room bancada · from (?!tether\b)/
      await rig.waitFor('(3) a reply under the door channel header', () => answered(said), 180_000)
      await idle('(3) idle again')
      await sleep(2000)
      evidence('3-door-screen.txt', `${rig.screen.text()}\n`)
      assert.equal(draftLines().length, 1, 'the draft is still in the input box')
      result.door = 'ok'
    }

    // ---- (4): the agent leaves, the ronda's key goes with it ----
    {
      assert.ok(existsSync(rondaFile))
      await client.request({ t: 'stop', slotId: pane })
      await rig.waitFor('(4) the agent gone', async () => !(await rig.state(pane))?.pid, 60_000)
      await rig.waitFor('(4) the ronda MCP file removed', () => !existsSync(rondaFile), 15_000)
      note('(4) agent stopped; ronda MCP file removed')
      result.revoked = 'ok'
    }
    dump(JSON.stringify(result))
  } catch (e) {
    dump(`FAILED: ${(e as Error).message}\n${JSON.stringify(result)}`)
    throw e
  } finally {
    left = await rig.teardown()
    note(`left behind: ${JSON.stringify(left)}`)
    evidence('summary.txt', `${log.join('\n')}\n${JSON.stringify(result)}\n`)
  }
  assert.deepEqual(left, [], 'no process left behind')
})

test('a real local Soul turns its ronda off with the patrol_off tool: the slot has no ronda and nothing else is sent', { timeout: 900_000, skip }, async (t) => {
  const rig = new Rig(); rigs.push(rig)
  const note = (s: string): void => t.diagnostic(s)
  const count = (re: RegExp): number => rig.daemonLog().split('\n').filter((l) => re.test(l)).length
  /** The session's lines that record a call of a tool (kept by the engine, not said by the model). */
  const toolCalls = (): string[] => {
    const dir = join(rig.ser, '.soul', 'profiles', 'ana-teste', 'sessions')
    if (!existsSync(dir)) return []
    return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
      .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n')).filter((l) => /"tool_use"/.test(l) && /mcp__tether-ronda__patrol_off/.test(l))
  }
  let left: string[] = []
  try {
    writeFileSync(join(rig.root, 'soul.md'), BEING_SOURCE)
    rig.soul('init', '-f', join(rig.root, 'soul.md'), '--replace')
    rig.soul('profiles', 'create', 'ana-teste', '--name', 'Ana Teste')
    await rig.connect()
    const client = rig.client
    const args = ['-g', '--model', 'cheap', '--effort', 'low', '-P', 'ana-teste', '--strategy', 'economy', '--yolo']
    const pane = (await client.request({ t: 'create', kind: 'soul', cwd: rig.ser, name: 'soul · patrol_off', args, start: true })).slot!.slotId
    await client.request({ t: 'attach', slotId: pane, cols: 120, rows: 40 })
    const st = await rig.waitFor('the Soul running', async () => { const s = await rig.state(pane); return s?.pid ? s : undefined }, 60_000)
    rig.seen.add(st.pid!)
    await rig.waitFor('the Soul listening on the ronda channel', () => rig.daemonLog().includes(`slot ${pane}: ronda channel listening`), 120_000)
    await sleep(3000)
    await rig.waitFor('the Soul idle at start', async () => (await rig.state(pane))?.turn !== 'busy', 150_000)

    const on = await client.request({
      t: 'ronda-set', slotId: pane, interval: '8s',
      nudge: 'Não há trabalho pendente nesta bancada: desligue a ronda pela ferramenta patrol_off.',
    })
    assert.equal(on.ronda?.channel, 'listening')
    assert.ok((await rig.state(pane))?.ronda, 'the ronda is on in the slot')
    const sent = new RegExp(`slot ${pane}: ronda sent through the channel`)
    const off = new RegExp(`slot ${pane}: ronda off\\b`)
    await rig.waitFor('the nudge sent through the channel', () => count(sent) >= 1, 60_000)
    // From here on the test sends no ronda request: only the agent can switch it off.
    await rig.waitFor('the ronda off in the slot', async () => { const s = await rig.state(pane); return !!s && !s.ronda }, 240_000)
    // The log is written behind the state: wait for the line, then there is exactly one.
    await rig.waitFor('the ronda off in the daemon log', () => count(off) > 0, 30_000)
    assert.equal(count(off), 1, 'the daemon logged the ronda off')
    const sentAtOff = count(sent)
    await rig.waitFor('the tool call in the session record', () => toolCalls().length > 0, 60_000)
    note(`ronda off by the tool; nudges sent before it: ${sentAtOff}`)
    await rig.waitFor('idle after the turn', async () => (await rig.state(pane))?.turn !== 'busy', 150_000)
    await sleep(30_000) // more than three intervals
    assert.equal(count(sent), sentAtOff, 'no nudge after the ronda was off')
    assert.ok(!(await rig.state(pane))?.ronda, 'the ronda stays off')
    evidence('off-screen.txt', `${rig.screen.text()}\n`)
    evidence('off-daemon-log.txt', rig.daemonLog())
    evidence('off-tool-calls.txt', `${toolCalls().map((l) => l.slice(0, 1500)).join('\n')}\n`)
  } catch (e) {
    evidence('off-daemon-log.txt', rig.daemonLog())
    evidence('off-screen.txt', `${rig.screen.text()}\n`)
    throw e
  } finally {
    left = await rig.teardown()
    note(`left behind: ${JSON.stringify(left)}`)
  }
  assert.deepEqual(left, [], 'no process left behind')
})
