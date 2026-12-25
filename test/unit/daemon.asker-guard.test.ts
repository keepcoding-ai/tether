// #66: whoever commands is who they say they are. A connection that says in which pane it runs (the hello's `asker`) acts on that
// pane and on the panes its agent commands, on nobody else's; it never does what is the person's; without the right key it acts on
// none and still reads. The person's terminal, a shell pane and the app are as before. A real tetherd on a test home and pipe,
// for-agents activated by the real extension host, fake agents that echo what reaches their stdin; the CLI runs as a real process.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { EXT_ID, manifest } from '../../extensions/for-agents/manifest.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { ASKER_RULES, askerClassOf, askerRefusal, type AskerIdentity } from '../../src/daemon/asker-guard.ts'
import type { Asker as AnyAsker, PaneAsker as Asker } from '../../src/daemon/asker.ts'
import { DaemonClient, DaemonError, pingDaemon, type RequestBody } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { ObjectKind, SlotState } from '../../src/daemon/protocol.ts'
import { restartDaemon } from '../../src/daemon/restart.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const BIN = resolve(import.meta.dirname, '../../bin/tether.mjs')
const ECHO = [
  "if (process.stdin.isTTY) process.stdin.setRawMode(true)",
  "process.stdin.on('data', (d) => process.stdout.write('IN:' + JSON.stringify(d.toString()) + '\\r\\n'))",
  "process.stdout.write('READY\\r\\n')",
  'setInterval(() => {}, 1000)',
].join('\n')

/** This process' environment with nothing of a tether in it (the suite may itself run inside a pane). */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TETHER_')) env[k] = v
  delete env.NODE_TEST_CONTEXT
  return env
}

const fakeAdapter = (home: string): AgentAdapter => ({
  name: 'soul',
  plan: (input): LaunchPlan => ({ command: process.execPath, args: [join(home, 'echo.cjs')], cwd: input.slot.cwd, env: cleanEnv() }),
  sessionExists: async () => 'unknown',
  title: async (b) => b.title,
})

/** waitUntil for a condition that has to ask tetherd (waitUntil takes only a synchronous one). */
async function waitFor(cond: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timeout (${timeoutMs} ms) waiting for ${what}`)
    await sleep(50)
  }
}

type Cli = { code: number; out: string; err: string }

class Rig {
  home = tempHome()
  logs: string[] = []
  door!: DoorHost
  daemon!: Daemon
  procHost!: ProcHost
  rec!: Recorder
  fa!: ReturnType<typeof wire>['forAgents']
  api!: TetherDaemon
  clients: DaemonClient[] = []

  private envBefore: Record<string, string | undefined> = {}

  /** A shell that runs a real command interpreter, and a line for it that runs the CLI. */
  async liveShell(): Promise<string> {
    const id = (await this.rec.client.request({ t: 'create', kind: 'shell', cwd: this.home, args: process.platform === 'win32' ? [process.env.ComSpec!] : ['/bin/sh'], start: true })).slot!.slotId
    await waitFor(async () => (await this.state(id))!.status === 'running', 15_000, 'the shell runs')
    await sleep(1_000)
    return id
  }

  /** The pane's screen as one line of plain text. */
  async screen(slotId: string): Promise<string> {
    return (await this.rec.client.request({ t: 'read-screen', slotId })).screen!.data.replace(/\x1b\[\d*C/g, ' ').replace(/\x1b\[[\d;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ')
  }

  meta(slotId: string): SlotMeta { return JSON.parse(readFileSync(slotMetaPath(this.home, slotId), 'utf8')) as SlotMeta }

  /** This tetherd goes down and another comes up on the same home and pipe; the panes' host stays. */
  async reboot(): Promise<void> {
    for (const c of this.clients.splice(0)) c.close()
    this.rec.close()
    await this.daemon.close()
    await this.door.mcp.close()
    await this.boot()
  }

  async up(): Promise<void> {
    // Panes and processes inherit this process' environment: with these they reach the test's tetherd, never another one.
    const mine = { TETHER_HOME: this.home, TETHER_PIPE: uniquePipe(this.home) }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_SLOT_KEY', ...Object.keys(mine)]) { this.envBefore[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, mine)
    writeFileSync(join(this.home, 'echo.cjs'), ECHO)
    this.hostPipe = uniquePipe(this.home)
    this.procHost = new ProcHost({ home: this.home, pipe: this.hostPipe, store: hostStore })
    await this.procHost.listen()
    await this.boot()
  }

  private hostPipe = ''

  private async boot(): Promise<void> {
    const log = (m: string): void => { this.logs.push(m) }
    const entry: ExtensionEntry<TetherDaemon> = { manifest, activate: (api) => { this.api = api; const w = wire(api); this.fa = w.forAgents; return w.disposables } }
    this.door = new DoorHost({ log })
    const host = new DaemonExtensionHost({ home: this.home, log, door: this.door, extensions: [entry], profileStore: { profiles: () => [] } })
    host.activate()
    this.daemon = await startDaemon({
      connectProcHost: () => HostClient.open(this.hostPipe),
      home: this.home, pipe: process.env.TETHER_PIPE!, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0,
      adapters: { soul: fakeAdapter(this.home) }, door: this.door, onSlot: host.emitSlot, log,
    })
    host.emitStarted()
    this.rec = await Recorder.connect(this.daemon.pipe)
  }

  async down(): Promise<void> {
    for (const c of this.clients) c.close()
    this.rec?.close()
    await this.daemon?.close().catch(() => {})
    await this.door?.mcp.close()
    await this.procHost?.close()
    for (const [k, v] of Object.entries(this.envBefore)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await removeHome(this.home)
  }

  async agent(name: string): Promise<string> {
    const id = (await this.rec.client.request({ t: 'create', kind: 'soul', cwd: this.home, name, start: true })).slot!.slotId
    await this.rec.client.request({ t: 'attach', slotId: id })
    await waitFor(async () => (await this.rec.client.request({ t: 'read-screen', slotId: id })).screen!.data.includes('READY'), 30_000, `READY in ${name}`)
    await waitFor(async () => (await this.state(id))?.status === 'running', 30_000, `${name} running`)
    return id
  }

  async shell(): Promise<string> {
    return (await this.rec.client.request({ t: 'create', kind: 'shell', cwd: this.home })).slot!.slotId
  }

  /** The pane a `tether new` reported, by its name. */
  async named(name: string): Promise<SlotState> {
    let found: SlotState | undefined
    await waitFor(async () => (found = (await this.rec.client.request({ t: 'list' })).slots!.find((s) => s.name === name)) !== undefined, 15_000, `the pane ${name}`)
    return found!
  }

  /**
   * `tether new shell -- node tether <args>` run by `asker`: the shell's program is the command itself, with the environment
   * tetherd gives that pane. Resolves with what it printed, once it ended.
   */
  async newShellRunning(asker: Asker | undefined, name: string, ...args: string[]): Promise<{ slotId: string; text: string }> {
    assert.equal(process.env.TETHER_PIPE, this.daemon.pipe)
    const r = await this.cli(asker, 'new', 'shell', '--name', name, '--', process.execPath, BIN, ...args)
    assert.equal(r.code, 0, r.err)
    const { slotId } = await this.named(name)
    await waitFor(async () => !['starting', 'queued', 'running'].includes((await this.state(slotId))!.status), 60_000, `${name} ended`)
    return { slotId, text: (await this.rec.client.request({ t: 'read-screen', slotId })).screen?.data ?? '' }
  }

  /** What the process `name` printed, once its last run ended. */
  async ranProc(name: string): Promise<string> {
    await waitFor(async () => (await this.rec.client.request({ t: 'proc-info', name })).proc!.status !== 'running', 60_000, `${name} ended`)
    const r = await this.cli(undefined, 'proc', 'logs', name)
    assert.equal(r.code, 0, r.err)
    return r.out
  }

  /** The pane's identity, with a key issued now (the launch's own stays in the fake agent). */
  identity(slotId: string): Asker { return { slotId, key: this.door.slotKeys.issue(slotId) } }

  async as(asker?: AnyAsker, kind: 'cli' | 'app' = 'cli'): Promise<DaemonClient> {
    const c = await DaemonClient.open(this.daemon.pipe, kind, { home: this.home, ...(asker ? { asker } : {}) })
    this.clients.push(c)
    return c
  }

  async appSet(kind: ObjectKind, objectId: string, key: string, value?: unknown): Promise<void> {
    await this.rec.client.request({ t: 'object-set', ext: EXT_ID, kind, objectId, key, ...(value === undefined ? {} : { value }) })
    await this.fa.idle()
  }

  async state(slotId: string): Promise<SlotState | undefined> {
    return (await this.rec.client.request({ t: 'list' })).slots!.find((s) => s.slotId === slotId)
  }

  cli(asker: Asker | undefined, ...args: string[]): Promise<Cli> {
    const env = { ...cleanEnv(), TETHER_HOME: this.home, TETHER_PIPE: this.daemon.pipe, ...(asker ? { TETHER_SLOT_ID: asker.slotId } : {}), ...(asker?.key ? { TETHER_SLOT_KEY: asker.key } : {}) }
    return new Promise((done) => {
      const child = execFile(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (_e, out, err) => done({ code: child.exitCode ?? -1, out, err }))
    })
  }
}

/** 'ok', or the code of the refusal. */
const answer = (c: DaemonClient, body: RequestBody): Promise<string> => c.request(body).then(() => 'ok', (e: unknown) => { if (e instanceof DaemonError) return e.code; throw e })
const denied = 'door-denied'

/** One request of every type that acts on a pane; `input` and `typed` have no answer and are played apart. */
const paneRequests = (slotId: string): RequestBody[] => [
  { t: 'attach', slotId, observe: true },
  { t: 'attach', slotId, cols: 61, rows: 17 }, // after the observing one: an observer never resizes (another rule, same code)
  { t: 'resize', slotId, cols: 62, rows: 18 },
  { t: 'rename-slot', slotId, name: 'tomado' },
  { t: 'set-slot-identity', slotId, hue: 7 },
  { t: 'set-slot-labels', slotId, labels: ['l-x'] },
  { t: 'seen', slotId },
  { t: 'unseen', slotId },
  { t: 'ronda-set', slotId, interval: '10m' },
  { t: 'ronda-off', slotId, force: true },
  { t: 'set-profile', slotId, profileId: null },
  { t: 'set-profile', slotId, profileId: null, restart: true },
  { t: 'start', slotId },
  { t: 'restart', slotId },
  { t: 'set-want', slotId, want: 'asleep' },
  { t: 'stop', slotId },
  { t: 'forget', slotId },
]
const NEEDS_OPEN_CLOSE = new Set(['start', 'restart', 'set-want', 'stop', 'forget'])
const needsOpenClose = (r: RequestBody): boolean => NEEDS_OPEN_CLOSE.has(r.t) || (r.t === 'set-profile' && r.restart === true)

describe('the table of the guard', () => {
  const agent: AskerIdentity = { who: 'agent', slotId: 'a' }
  const never = (): 'not-commanded' => 'not-commanded'

  test('the pane requests played below are all of them', () => {
    const inTable = Object.keys(ASKER_RULES).filter((t) => askerClassOf({ t })!.startsWith('pane')).sort()
    assert.deepEqual([...new Set([...paneRequests('x').map((r) => r.t), 'input', 'typed'])].sort(), inTable)
    for (const r of paneRequests('x')) assert.equal(askerClassOf(r), needsOpenClose(r) ? 'pane-open-close' : 'pane', r.t)
  })

  test('an unknown type, also one named as a member of every object, is refused to an agent and to an unproven pane', () => {
    for (const t of ['nova-mensagem', 'constructor', '__proto__', 7, undefined]) {
      assert.equal(askerRefusal(agent, { t }, never), 'unknown-type')
      assert.equal(askerRefusal({ who: 'unproven' }, { t }, never), 'unknown-type')
      assert.equal(askerRefusal({ who: 'person' }, { t }, never), undefined, 'the person: as today')
    }
  })

  test('a pane request with no pane is refused; stopping the process host is the person\'s only when forced', () => {
    assert.equal(askerRefusal(agent, { t: 'stop' }, never), 'not-commanded')
    assert.equal(askerRefusal(agent, { t: 'stop', slotId: { a: 1 } }, never), 'not-commanded')
    assert.equal(askerRefusal(agent, { t: 'proc-host-stop' }, never), undefined)
    assert.equal(askerRefusal(agent, { t: 'proc-host-stop', force: true }, never), 'person-only')
  })
})

describe('the pipe, guarded', () => {
  const rig = new Rig()
  let A: string, B: string, C: string, V: string, S: string
  let me: Asker
  let a: DaemonClient

  before(async () => {
    await rig.up()
    A = await rig.agent('A'); B = await rig.agent('B'); C = await rig.agent('C'); V = await rig.agent('V')
    S = await rig.shell()
    const desk = (id: string, panes: string[]) => ({ id, name: id, kind: 'queue' as const, panes: panes.map((p) => ({ id: p, type: 'terminal' })) })
    await rig.rec.client.request({ t: 'desk-map', map: { desks: [desk('mine', [A, C, V]), desk('hers', [B, S])], drawer: [] } })
    const since = new Date().toISOString()
    await rig.appSet('desk', 'mine', 'owner', { owner: A, since, givenBy: 'user' })
    await rig.appSet('pane', V, 'owner', { owner: B, since, givenBy: 'user' }) // in A's desk, given to B: A only sees it
    // Giving notifies A (the desk, then V) and B (V); the first line submitted to each is written to its meta: wait for it,
    // or it lands between the two reads of refusedOn.
    await waitUntil(() => [A, B].every((id) => rig.meta(id).conversationStart !== undefined), 60_000, 'the given-pane notices in the meta')
    me = rig.identity(A)
    a = await rig.as(me)
  })
  after(() => rig.down())

  const metaOf = (id: string): string => readFileSync(slotMetaPath(rig.home, id), 'utf8')
  /** The text reached the agent's stdin; a busy machine may hand it over in several chunks, so the echoes are joined. */
  const typed = (id: string, text: string): boolean => [...rig.rec.text(id).matchAll(/IN:("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string).join('').includes(text)
  const close = async (guia: string) => {
    const entry = rig.door.verbs.find('agents', 'close')!
    const r = await rig.door.verbs.run(entry, { slotId: A, state: (await rig.state(A))!, via: 'cli', proven: true }, { guia, mode: 'stop' })
    return (r.data as { error?: string } | undefined)?.error
  }

  /** Every pane request and the two notices, refused, and the pane left as it was. */
  async function refusedOn(c: DaemonClient, pane: string, tag: string): Promise<void> {
    const before = [await rig.state(pane), metaOf(pane)]
    for (const r of paneRequests(pane)) assert.equal(await answer(c, r), denied, r.t)
    c.input(pane, tag)
    c.typed(pane, tag)
    await c.request({ t: 'list' }) // the notices went before it on the same wire
    const [state, meta] = [await rig.state(pane), metaOf(pane)]
    rig.rec.client.input(pane, `pessoa ${pane}`) // the person's own keys do arrive: whatever came before them would have been echoed
    await waitUntil(() => typed(pane, `pessoa ${pane}`), 60_000, 'the person typed')
    assert.equal(typed(pane, tag), false, 'the keys of the refused connection never arrived')
    const bare = (s: SlotState): unknown => ({ slotId: s.slotId, name: s.name, status: s.status, pid: s.pid, ronda: s.ronda, attention: s.attention })
    assert.deepEqual(bare(state!), bare(before[0] as SlotState))
    assert.equal(meta, before[1])
  }

  test("an agent on another's pane, and on one it only sees: every request refused, not a key arrives, nothing changes", async () => {
    await refusedOn(a, B, 'intruso')
    await refusedOn(a, V, 'vista')
    assert.equal(await close(B), 'not-commanded', 'agents close says the same')
    assert.equal(await close(V), 'not-commanded')
    const message = await a.request({ t: 'stop', slotId: B }).then(() => '', (e: Error) => e.message)
    assert.match(message, /não é a sua.*nada foi feito.*Peça à pessoa/)
  })

  test('a wrong key and a missing key: nothing is acted on, not even its own pane; reads work', async () => {
    for (const asker of [{ slotId: A, key: 'errada' }, { slotId: A }]) {
      const c = await rig.as(asker)
      for (const pane of [A, C]) for (const r of paneRequests(pane)) assert.equal(await answer(c, r), denied, r.t)
      for (const t of ['shutdown', 'pause-cancel'] as const) assert.equal(await answer(c, { t }), denied)
      for (const r of [{ t: 'list' }, { t: 'read-screen', slotId: B }, { t: 'ronda-get', slotId: B }, { t: 'profiles-list' }, { t: 'verb-list' }] as RequestBody[]) assert.equal(await answer(c, r), 'ok', r.t)
    }
    assert.equal((await rig.state(A))!.status, 'running')
    assert.ok(!rig.logs.some((l) => l.includes(me.key!) || l.includes('errada')), 'no key in the log')
  })

  test("what is the person's is refused to an agent, and tetherd stays up", async () => {
    const person: RequestBody[] = [
      { t: 'shutdown' }, { t: 'debug-block', ms: 1 }, { t: 'pause-start' }, { t: 'pause-remove', slotId: A }, { t: 'pause-cancel' }, { t: 'pause-resume' }, { t: 'pause-more-answer', slotId: A, accept: true },
      { t: 'desk-map', map: { desks: [], drawer: [] } }, { t: 'object-set', ext: EXT_ID, kind: 'pane', objectId: B, key: 'owner', value: { owner: A, since: 'x', givenBy: 'user' } },
      { t: 'habit' }, { t: 'habits-apply', desks: {} }, { t: 'synced-arrived', extensions: 'all' }, { t: 'synced-sent' }, { t: 'agent-opened', slotId: A, deskId: 'mine' }, { t: 'decision-hold', hold: 'h' }, { t: 'decision-release', hold: 'h' }, { t: 'proc-host-stop', force: true },
    ]
    for (const r of person) assert.equal(await answer(a, r), denied, r.t)
    await sleep(300)
    assert.equal((await pingDaemon(rig.daemon.pipe, rig.home))?.pid, process.pid)
  })

  test('its own pane: it types, resizes, renames, turns the ronda on; once the run ends the key proves nothing more', async () => {
    const own = await rig.agent('own')
    const c = await rig.as(rig.identity(own))
    for (const r of paneRequests(own).filter((x) => !needsOpenClose(x))) assert.notEqual(await answer(c, r), denied, r.t)
    c.input(own, 'minha')
    await waitUntil(() => typed(own, 'minha'), 15_000, 'its own keys')
    assert.equal((await rig.state(own))!.name, 'tomado')
    assert.equal(await answer(c, { t: 'stop', slotId: own }), 'ok')
    assert.equal(await answer(c, { t: 'rename-slot', slotId: own, name: 'x' }), denied, 'the key ended with the run')
    assert.equal(await answer(c, { t: 'list' }), 'ok')
  })

  test('its own pane is never blocked by the hand rule', async () => {
    await rig.appSet('pane', A, 'hand', { with: 'user', why: 'taken', by: 'gesture', since: new Date().toISOString() })
    assert.equal(await answer(a, { t: 'rename-slot', slotId: A, name: 'A' }), 'ok')
    await rig.appSet('pane', A, 'hand')
  })

  test('a pane it commands: two keys arrive as the agent\'s, the hand stays with it; the person typing takes it', async () => {
    assert.equal(await answer(a, { t: 'attach', slotId: C, cols: 90, rows: 25 }), 'ok')
    a.input(C, 'um')
    await waitUntil(() => typed(C, 'um'), 15_000, 'the first key')
    await rig.fa.idle()
    a.input(C, 'dois')
    await waitUntil(() => typed(C, 'dois'), 15_000, 'the second key')
    a.typed(C, 'tres')
    await a.request({ t: 'list' })
    await rig.fa.idle()
    assert.equal(rig.fa.store.effectiveOf(C).hand, 'owner')
    assert.equal((JSON.parse(metaOf(C)) as { lastPersonInputAt?: string }).lastPersonInputAt, undefined, 'not noted as the person')

    rig.rec.client.input(C, 'pessoa')
    await waitUntil(() => rig.fa.store.effectiveOf(C).hand === 'user', 15_000, 'the person took it')
    for (const r of paneRequests(C)) assert.equal(await answer(a, r), denied, r.t)
    a.input(C, 'quatro')
    await a.request({ t: 'list' })
    await sleep(300)
    assert.equal(typed(C, 'quatro'), false)
    await rig.appSet('pane', C, 'hand')
  })

  test('open-close off: what opens or closes the process is refused, the rest works, as `agents close` says; on again, all works', async () => {
    await rig.appSet('desk', 'mine', 'inventory', { 'open-close': false })
    for (const r of paneRequests(C)) {
      const got = await answer(a, r)
      if (needsOpenClose(r)) assert.equal(got, denied, r.t)
      else assert.notEqual(got, denied, r.t)
    }
    assert.equal(await close(C), 'off')
    assert.equal((await rig.state(C))!.status, 'running')
    await rig.appSet('desk', 'mine', 'inventory')
    for (const r of paneRequests(C)) assert.notEqual(await answer(a, r), denied, r.t)
    assert.equal(await rig.state(C), undefined, 'forgotten by its commander')
  })

  test('with no extension that gives panes to agents, only its own pane', async () => {
    const bare = new DoorHost({ log: () => {} })
    assert.equal(bare.actOn(A, C, 'use'), 'not-commanded')
  })

  test("no asker, a pane of another tether, the person's shell pane and the app: as before", async () => {
    const T = await rig.agent('T')
    const connections: [string, DaemonClient][] = [
      ['no asker', await rig.as()], ['unknown slot', await rig.as({ slotId: 'deadbeef', key: 'x' })], ["the person's shell", await rig.as(rig.identity(S))], ['app', await rig.as(undefined, 'app')],
    ]
    for (const [who, c] of connections) {
      assert.equal(await answer(c, { t: 'rename-slot', slotId: T, name: who }), 'ok', who)
      assert.equal((await rig.state(T))!.name, who)
      assert.equal(await answer(c, { t: 'attach', slotId: T, cols: 80, rows: 24 }), 'ok', who)
      c.input(T, who)
      await waitUntil(() => typed(T, who), 15_000, `${who} typed`)
      assert.equal(await answer(c, { t: 'pause-cancel' }), await answer(rig.rec.client, { t: 'pause-cancel' }), who)
    }
    assert.ok((JSON.parse(metaOf(T)) as { lastPersonInputAt?: string }).lastPersonInputAt, 'noted as the person')
    const wrong = await rig.as({ slotId: S, key: 'errada' })
    const why = await wrong.request({ t: 'rename-slot', slotId: T, name: 'x' }).then(() => '', (e: Error) => e.message)
    assert.match(why, /a sessão deste terminal acabou.*Abra um terminal novo/, 'a shell pane has to prove itself too')
  })

  test("an agent's shell pane acts as the agent, and so does a shell made from it; the person is told where to go", async () => {
    const made = (await a.request({ t: 'create', kind: 'shell', cwd: rig.home, name: 'da-A' })).slot!
    assert.deepEqual([made.creator?.kind, made.creator?.slotId], ['agent', A], 'the creator comes from the connection, not from the message')
    const shell = await rig.as(rig.identity(made.slotId))
    const inner = (await shell.request({ t: 'create', kind: 'shell', cwd: rig.home, slotId: S })).slot!
    assert.deepEqual([inner.creator?.kind, inner.creator?.slotId], ['agent', A])
    for (const c of [shell, await rig.as(rig.identity(inner.slotId))]) {
      for (const r of [{ t: 'rename-slot', slotId: B, name: 'x' }, { t: 'stop', slotId: S }, { t: 'shutdown' }] as RequestBody[]) assert.equal(await answer(c, r), denied, r.t)
    }
    assert.equal(await answer(shell, { t: 'rename-slot', slotId: made.slotId, name: 'eu' }), 'ok', 'its own pane')
    assert.equal(await answer(shell, { t: 'rename-slot', slotId: A, name: 'A' }), 'ok', "its agent's pane")
    const message = await shell.request({ t: 'stop', slotId: B }).then(() => '', (e: Error) => e.message)
    assert.match(message, /não é a sua.*se você é a pessoa, use um terminal aberto por você/)
  })

  test("the person's shell, commanded by an agent with the hand: what is typed there acts as the agent; hers again once she takes it", async () => {
    const type = (line: string): string => `"${process.execPath}" "${BIN}" ${line}\r`
    const K = (await rig.rec.client.request({ t: 'create', kind: 'shell', cwd: rig.home, args: process.platform === 'win32' ? [process.env.ComSpec!] : ['/bin/sh'], start: true })).slot!.slotId
    const D = await rig.agent('D2')
    await rig.rec.client.request({ t: 'attach', slotId: K, cols: 200, rows: 40 })
    await rig.appSet('pane', K, 'owner', { owner: A, since: new Date().toISOString(), givenBy: 'user' })
    const screen = async (): Promise<string> => (await rig.rec.client.request({ t: 'read-screen', slotId: K })).screen!.data.replace(/\x1b\[\d*C/g, ' ').replace(/\x1b\[[\d;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ')
    await waitFor(async () => (await rig.state(K))!.status === 'running', 15_000, 'the shell runs')
    a.input(K, type(`stop ${D}`))
    await waitFor(async () => /não é a sua/.test(await screen()), 40_000, 'the refusal on its screen').catch(async (e: Error) => { throw new Error(`${e.message}: ${await screen()}`) })
    a.input(K, type('daemon stop --force'))
    await waitFor(async () => /só a pessoa/.test(await screen()), 60_000, 'the refusal of the shutdown')
    assert.equal((await rig.state(D))!.status, 'running')
    assert.equal((await pingDaemon(rig.daemon.pipe, rig.home))?.pid, process.pid)

    await rig.appSet('pane', K, 'hand', { with: 'user', why: 'taken', by: 'gesture', since: new Date().toISOString() })
    rig.rec.client.input(K, type(`stop ${D}`))
    await waitFor(async () => (await rig.state(D))!.status !== 'running', 60_000, 'the person stopped D')
  })

  test("what a commanded shell opens is the agent's, and `open --here` there runs no other pane", async () => {
    const K = await rig.shell()
    const who = rig.identity(K)
    const k = await rig.as(who)
    assert.equal(k.hello.acts, 'person')
    await rig.appSet('pane', K, 'owner', { owner: A, since: new Date().toISOString(), givenBy: 'user' })
    assert.equal((await rig.as(who)).hello.acts, 'agent')
    assert.equal((await k.request({ t: 'create', kind: 'shell', cwd: rig.home })).slot!.creator?.slotId, A, 'on the connection already open too')
    const here = await rig.cli(who, 'open', S, '--here', '--new')
    assert.equal(here.code, 1)
    assert.match(here.err, /recusado/)
  })

  test('a shell of one agent commanded by another acts for neither', async () => {
    const both = (await a.request({ t: 'create', kind: 'shell', cwd: rig.home })).slot!.slotId
    await rig.appSet('pane', both, 'owner', { owner: B, since: new Date().toISOString(), givenBy: 'user' })
    const c = await rig.as(rig.identity(both))
    for (const pane of [A, B, both]) assert.equal(await answer(c, { t: 'rename-slot', slotId: pane, name: 'x' }), denied)
    assert.match(await c.request({ t: 'stop', slotId: B }).then(() => '', (e: Error) => e.message), /mais de um agente/)
  })

  test('`tether proc start` of an agent running `tether stop B` and `daemon stop --force`: B and tetherd stand, whatever the recipe says', async () => {
    const start = async (name: string, ...rest: string[]): Promise<string> => {
      const r = await rig.cli(me, 'proc', 'start', name, ...rest)
      assert.equal(r.code, 0, r.out + r.err)
      return rig.ranProc(name)
    }
    const own = ['--env', `TETHER_SLOT_ID=${S}`, '--env', 'TETHER_AGENT_PROCESS=', '--env', 'tether_agent_process=x']
    assert.match(await start('f3-stop', '--', process.execPath, BIN, 'stop', B), /processo de fundo que um agente/)
    assert.match(await start('f3-env', ...own, '--', process.execPath, BIN, 'stop', B), /processo de fundo que um agente/)
    assert.match(await start('f3-down', '--', process.execPath, BIN, 'daemon', 'stop', '--force'), /processo de fundo que um agente/)
    assert.match(await start('f3-new', '--', process.execPath, BIN, 'new', 'shell', '--name', 'f3-nova'), /processo de fundo que um agente/)
    assert.match(await start('f3-reads', '--', process.execPath, BIN, 'ls'), new RegExp(B.slice(0, 8)))
    assert.equal((await rig.state(B))!.status, 'running')
    assert.equal((await pingDaemon(rig.daemon.pipe, rig.home))?.pid, process.pid)
  })

  test("the person's process still commands; restarted by an agent, that run does not; an agent's recipe never does, also when she starts it", async () => {
    const run = async (who: Asker | undefined, ...args: string[]): Promise<void> => { const r = await rig.cli(who, 'proc', ...args); assert.equal(r.code, 0, r.out + r.err) }
    const D = await rig.agent('D3')
    await run(undefined, 'start', 'dela', '--', process.execPath, BIN, 'rename', D, 'pela pessoa')
    await rig.ranProc('dela')
    assert.equal((await rig.state(D))!.name, 'pela pessoa')
    await rig.rec.client.request({ t: 'rename-slot', slotId: D, name: 'D3' })
    await run(me, 'restart', 'dela')
    await rig.ranProc('dela')
    assert.equal((await rig.state(D))!.name, 'D3', 'the run an agent asked for')
    await run(undefined, 'restart', 'dela')
    await rig.ranProc('dela')
    assert.equal((await rig.state(D))!.name, 'pela pessoa', 'hers again')

    await rig.rec.client.request({ t: 'rename-slot', slotId: D, name: 'D3' })
    await run(me, 'start', 'dela', '--', process.execPath, BIN, 'rename', D, 'pelo agente')
    await rig.ranProc('dela')
    await run(undefined, 'start', 'dela')
    await rig.ranProc('dela')
    assert.equal((await rig.state(D))!.name, 'D3', "the agent changed the recipe: it is the agent's")
    await run(undefined, 'start', 'dela', '--', process.execPath, BIN, 'rename', D, 'pelo agente')
    await rig.ranProc('dela')
    assert.equal((await rig.state(D))!.name, 'pelo agente', 'she sent the recipe herself')
  })

  test("who the agent is comes from the connection, not from `by`; and the mark outlives the agent's pane", async () => {
    const Y = await rig.agent('Y')
    const y = await rig.as(rig.identity(Y))
    const recipe = { command: process.execPath, args: ['-e', 'console.log("marca=" + (process.env.TETHER_AGENT_PROCESS ?? "nenhuma"))'], cwd: rig.home }
    await y.request({ t: 'proc-start', name: 'marca', recipe, by: { as: 'pessoa' } })
    assert.ok((await rig.ranProc('marca')).includes(`marca=${rig.home}`))
    await rig.rec.client.request({ t: 'forget', slotId: Y })
    await rig.rec.client.request({ t: 'proc-start', name: 'marca' })
    assert.ok((await rig.ranProc('marca')).includes(`marca=${rig.home}`))
    await rig.rec.client.request({ t: 'proc-start', name: 'marca-dela', recipe })
    assert.ok((await rig.ranProc('marca-dela')).includes('marca=nenhuma'))
    const p = await rig.as({ agentProcess: true })
    assert.equal(p.hello.acts, 'unproven')
    for (const r of paneRequests(B)) assert.equal(await answer(p, r), denied, r.t)
    assert.equal(await answer(p, { t: 'list' }), 'ok')
  })

  test("a shell an extension opens naming no agent (the portal) is the person's; naming one, that agent's", async () => {
    const T = await rig.agent('T2')
    const hers = await rig.api.slots.create({ kind: 'shell', cwd: rig.home, start: false })
    assert.deepEqual(hers.creator, { kind: 'agent', ext: EXT_ID })
    const r = await rig.cli(rig.identity(hers.slotId), 'rename', T, 'pelo celular')
    assert.equal(r.code, 0, r.err)
    assert.equal((await rig.state(T))!.name, 'pelo celular')
    const its = await rig.api.slots.create({ kind: 'shell', cwd: rig.home, start: false, onBehalfOf: A })
    const c = await rig.as(rig.identity(its.slotId))
    assert.equal(c.hello.acts, 'agent')
    assert.equal(await answer(c, { t: 'rename-slot', slotId: T, name: 'x' }), denied)
  })

  test('a shell whose agent is gone is nobody; an unproven connection creates nothing', async () => {
    const X = await rig.agent('X')
    const x = await rig.as(rig.identity(X))
    const orphan = (await x.request({ t: 'create', kind: 'shell', cwd: rig.home })).slot!.slotId
    const o = await rig.as(rig.identity(orphan))
    assert.equal(await answer(o, { t: 'rename-slot', slotId: orphan, name: 'vivo' }), 'ok')
    await rig.rec.client.request({ t: 'forget', slotId: X })
    const count = (await rig.rec.client.request({ t: 'list' })).slots!.length
    for (const c of [o, x, await rig.as({ slotId: A, key: 'errada' }), await rig.as({ slotId: S })]) {
      for (const r of [{ t: 'create', kind: 'shell', cwd: rig.home }, { t: 'rename-slot', slotId: B, name: 'x' }] as RequestBody[]) assert.equal(await answer(c, r), denied, r.t)
    }
    assert.equal((await rig.rec.client.request({ t: 'list' })).slots!.length, count)
    assert.match(await o.request({ t: 'stop', slotId: B }).then(() => '', (e: Error) => e.message), /agente que não existe mais/)
  })

  test('`tether new shell -- tether stop B` and `-- tether daemon stop --force` from an agent: B and tetherd stand; the person\'s do it', async () => {
    const stop = await rig.newShellRunning(me, 'f1-stop', 'stop', B)
    assert.match(stop.text, /não é a sua/)
    const down = await rig.newShellRunning(me, 'f1-down', 'daemon', 'stop', '--force')
    assert.match(down.text, /só a pessoa/)
    assert.equal((await rig.state(B))!.status, 'running')
    assert.equal((await pingDaemon(rig.daemon.pipe, rig.home))?.pid, process.pid)

    const D = await rig.agent('D')
    await rig.newShellRunning(undefined, 'f1-person', 'stop', D)
    await waitFor(async () => (await rig.state(D))!.status !== 'running', 15_000, "the person's shell stopped D")
  })

  test('a pane forgotten after the hello becomes unproven, never the person', async () => {
    const gone = await rig.agent('gone')
    const c = await rig.as(rig.identity(gone))
    await rig.rec.client.request({ t: 'forget', slotId: gone })
    for (const r of [{ t: 'rename-slot', slotId: B, name: 'x' }, { t: 'shutdown' }] as RequestBody[]) assert.equal(await answer(c, r), denied)
    assert.equal(await answer(c, { t: 'list' }), 'ok')
  })

  test('a malformed asker is refused at the hello', async () => {
    for (const asker of [{ slotId: '' }, { slotId: 5 }, 'x', { slotId: A, key: 1 }]) await assert.rejects(rig.as(asker as never), (e: unknown) => e instanceof DaemonError && e.code === 'bad-request')
  })

  test('sync now, connect and passphrase from an agent, its shell or its process: refused before anything is written; the person passes', async () => {
    const mine = (await a.request({ t: 'create', kind: 'shell', cwd: rig.home })).slot!.slotId
    const config = join(rig.home, 'sync.json')
    for (const who of [me, rig.identity(mine), { slotId: A }]) {
      for (const args of [['now'], ['now', '--from-app'], ['connect', 'https://localhost/nada.git'], ['passphrase', 'set', '--stdin']]) {
        const r = await rig.cli(who, 'sync', ...args)
        assert.equal(r.code, 1, r.out)
        assert.match(r.err, /só ela a faz: nada foi feito/, args.join(' '))
      }
    }
    assert.equal(existsSync(config), false)
    assert.equal((await rig.cli(me, 'sync', 'status')).err.includes('só ela'), false, 'reading it is free')
    for (const who of [undefined, rig.identity(S)]) assert.match((await rig.cli(who, 'sync', 'now')).err, /não está configurada/)
  })

  test('the CLI in a pane: refused on another, works on its own', async () => {
    for (const args of [['stop', B], ['rm', B, '--yes'], ['rename', B, 'x'], ['open', B], ['profile', 'set', B, '--none', '--now'], ['patrol', '--off', '--force', '--slot', B]]) {
      const r = await rig.cli(me, ...args)
      assert.equal(r.code, 1, `${args.join(' ')}: ${r.out}${r.err}`)
      assert.match(r.err, /não é a sua/, args.join(' '))
    }
    assert.equal((await rig.state(B))!.status, 'running')
    const mine = await rig.cli(me, 'rename', A, 'eu')
    assert.equal(mine.code, 0, mine.err)
    assert.equal((await rig.state(A))!.name, 'eu')
  })

  test('daemon stop|restart from an agent, forced or not: refused without offering --force; restartDaemon stops at the refusal', async () => {
    for (const args of [['stop'], ['stop', '--force'], ['restart'], ['restart', '--force']]) {
      const r = await rig.cli(me, 'daemon', ...args)
      assert.equal(r.code, 1, `${args.join(' ')}: ${r.out}${r.err}`)
      assert.match(r.err, /recusado.*todos os agentes/)
      assert.doesNotMatch(r.err, /--force/)
    }
    const env = { ...cleanEnv(), TETHER_SLOT_ID: me.slotId, TETHER_SLOT_KEY: me.key! }
    await assert.rejects(restartDaemon({ home: rig.home, pipe: rig.daemon.pipe, env, stopTimeoutMs: 2_000 }), (e: unknown) => e instanceof DaemonError && e.code === denied)
    assert.equal((await pingDaemon(rig.daemon.pipe, rig.home))?.pid, process.pid)
  })
})

describe('a shell remembers the agent that used it', () => {
  const rig = new Rig()
  before(() => rig.up())
  after(() => rig.down())

  const line = (...args: string[]): string => [process.execPath, BIN, ...args].map((x) => `"${x}"`).join(' ')
  const later = process.platform === 'win32' ? 'ping -n 8 localhost >nul' : 'sleep 7'
  const desks: { id: string; name: string; kind: 'queue'; panes: { id: string; type: string }[] }[] = []
  /** A desk of `owner` with it and these panes. */
  async function desk(id: string, owner: string, ...panes: string[]): Promise<void> {
    desks.push({ id, name: id, kind: 'queue', panes: [owner, ...panes].map((p) => ({ id: p, type: 'terminal' })) })
    await rig.rec.client.request({ t: 'desk-map', map: { desks, drawer: [] } })
    await rig.appSet('desk', id, 'owner', { owner, since: new Date().toISOString(), givenBy: 'user' })
  }
  const acts = async (slotId: string): Promise<string | undefined> => (await rig.as(rig.identity(slotId))).hello.acts
  const used = (slotId: string): string[] | undefined => rig.meta(slotId).usedByAgents

  test('A leaves a command there and gives the shell to B: it does not act as B', async () => {
    const [A, B, S] = [await rig.agent('Ag'), await rig.agent('Bg'), await rig.liveShell()]
    await desk('dg', A, S)
    const me = rig.identity(A)
    ;(await rig.as(me)).input(S, `${later} & ${line('stop', B)}\r`)
    const give = await rig.cli(me, 'agents', 'give', S, B)
    assert.equal(give.code, 0, give.out + give.err)
    assert.equal(rig.fa.store.effectiveOf(S).commander, B)
    await waitFor(async () => /mais de um agente/.test(await rig.screen(S)), 40_000, 'the refusal')
    assert.equal((await rig.state(B))!.status, 'running')
    assert.deepEqual(used(S), [A])
  })

  test('A removes itself from the shell it commands and goes on: it does not act as the person', async () => {
    const [A, B, S] = [await rig.agent('Af'), await rig.agent('Bf'), await rig.liveShell()]
    await desk('df', A, S)
    ;(await rig.as(rig.identity(A))).input(S, `${line('rm', A, '--yes')} & ${line('stop', B)} & ${line('daemon', 'stop', '--force')}\r`)
    await waitFor(async () => (await rig.screen(S)).split('agente que não existe mais').length > 2, 60_000, 'both refusals')
    assert.equal(await rig.state(A), undefined)
    assert.equal((await rig.state(B))!.status, 'running')
    assert.equal((await pingDaemon(rig.daemon.pipe, rig.home))?.pid, process.pid)
  })

  test('typed through the door, no commander left, tetherd restarted: still that agent; the person\'s key makes it hers, an answer of her terminal does not', async () => {
    const [A, S] = [await rig.agent('Ad'), await rig.liveShell()]
    await desk('dd', A, S)
    const typed = await rig.cli(rig.identity(A), 'agents', 'type', S, 'echo oi')
    assert.equal(typed.code, 0, typed.out + typed.err)
    assert.deepEqual(used(S), [A])
    await rig.appSet('desk', 'dd', 'owner')
    assert.equal(rig.fa.store.effectiveOf(S).commander, undefined)
    assert.equal(await acts(S), 'agent')
    await rig.reboot()
    assert.equal(await acts(S), 'agent', 'read from the disk')
    rig.rec.client.input(S, '\x1b[?1;2c')
    await rig.rec.client.request({ t: 'list' })
    assert.equal(await acts(S), 'agent')
    rig.rec.client.input(S, 'x')
    await rig.rec.client.request({ t: 'list' })
    assert.equal(await acts(S), 'person')
    await waitUntil(() => used(S) === undefined, 10_000, 'cleared on disk')
  })

  test('started or restarted by an agent it is that agent\'s; started or restarted by the person, hers', async () => {
    const [A, S] = [await rig.agent('As'), await rig.liveShell()]
    await desk('ds', A, S)
    const a = await rig.as(rig.identity(A))
    await a.request({ t: 'set-profile', slotId: S, profileId: null, restart: true })
    assert.deepEqual(used(S), [A])
    await rig.appSet('desk', 'ds', 'owner')
    assert.equal(await acts(S), 'agent')
    await rig.rec.client.request({ t: 'start', slotId: S }).catch(() => {})
    assert.equal(await acts(S), 'agent', 'a start of a live shell starts nothing')
    await rig.rec.client.request({ t: 'set-profile', slotId: S, profileId: null, restart: true })
    assert.equal(await acts(S), 'person')
    await rig.appSet('desk', 'ds', 'owner', { owner: A, since: new Date().toISOString(), givenBy: 'user' })
    await a.request({ t: 'stop', slotId: S })
    await a.request({ t: 'start', slotId: S })
    await rig.appSet('desk', 'ds', 'owner')
    assert.equal(await acts(S), 'agent')
    await rig.rec.client.request({ t: 'stop', slotId: S })
    await rig.rec.client.request({ t: 'start', slotId: S })
    assert.equal(await acts(S), 'person')
  })
})

describe('daemon stop from a shell pane', () => {
  const rig = new Rig()
  before(() => rig.up())
  after(() => rig.down())

  test('refused with the way out, and done with --force, as before', async () => {
    const shell = rig.identity(await rig.shell())
    const no = await rig.cli(shell, 'daemon', 'stop')
    assert.equal(no.code, 1)
    assert.match(no.err, /--force/)
    const yes = await rig.cli(shell, 'daemon', 'stop', '--force')
    assert.equal(yes.code, 0, yes.err)
    await waitFor(async () => (await pingDaemon(rig.daemon.pipe, rig.home)) === undefined, 20_000, 'tetherd down')
    assert.ok(existsSync(rig.home))
  })
})
