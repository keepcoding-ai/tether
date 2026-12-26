// The panel that started a background process hears of it even when idle: the lease that ran out and the end nobody it knows of
// asked for go by the door's delivery (DoorSeams.tellSlot), else to the panel's notices file; never both, never twice. A real
// tetherd on a temp home, an in-process host, an injected clock; the panels are shells or a fake `claude`, never a real agent.
// Run: node --test test/unit/daemon.procs-tell-owner.test.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { procEventsPath, slotNoticesPath } from '../../src/core/paths.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { inboxPath } from '../../src/daemon/door/delivery.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { parseNotices } from '../../src/daemon/notices.ts'
import type { ProcEvent } from '../../src/daemon/procs.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const H = 3_600_000
const LOG_LINE = 'linha-do-log'
const settle = (ms = 400): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** `waitUntil` for a condition that asks the daemon. */
async function until15s(cond: () => Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 15_000
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await settle(50)
  }
}

type Mode = 'takes' | 'no-way' | 'fails'
interface Said { slotId: string; text: string; cancelled: boolean }

/** The door with its way to an idle panel replaced by a list. */
class ListeningDoor extends DoorHost {
  mode: Mode = 'takes'
  readonly said: Said[]
  constructor(said: Said[]) { super({ log: () => {} }); this.said = said }
  override async tellSlot(slotId: string, text: string): Promise<{ cancel(): void } | undefined> {
    if (this.mode === 'fails') throw new Error('a entrega falhou')
    if (this.mode === 'no-way') return undefined
    const s: Said = { slotId, text, cancelled: false }
    this.said.push(s)
    return { cancel: () => { s.cancelled = true } }
  }
}

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer()
  s.once('error', reject)
  s.listen(0, 'localhost', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) })
})

describe('processes: who started one is told', () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  const said: Said[] = []
  let host: ProcHost
  let daemon: Daemon
  let door: ListeningDoor
  let rec: Recorder
  let person: DaemonClient
  let now = Date.now()
  let mia = ''
  let bia = ''
  const by = (slotId: string) => ({ slotId, user: 'guga' })
  const run = (code: string) => ({ command: process.execPath, args: ['-e', `console.log("${LOG_LINE}"); ${code}`], cwd: home })
  const IDLE = 'setInterval(() => {}, 1000)'
  /** Lives until the file exists, then exits with `code`. */
  const until = (file: string, code = 0): string => `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(file)})) process.exit(${code}) }, 50)`

  const boot = async (): Promise<void> => {
    door = new ListeningDoor(said)
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, door, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300, procNow: () => now, procLeaseSweepMs: 50 })
    rec = await Recorder.connect(daemon.pipe)
    person = await DaemonClient.open(daemon.pipe, 'app')
  }
  const down = async (): Promise<void> => { rec?.close(); person?.close(); await daemon?.close() }
  const events = (name: string): ProcEvent[] => readFileSync(procEventsPath(home, name), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as ProcEvent)
  const about = (name: string): Said[] => said.filter((s) => s.text.includes(`tether proc logs ${name}`))
  const filed = (slotId: string, name: string): string[] => {
    const f = slotNoticesPath(home, slotId)
    return existsSync(f) ? parseNotices(readFileSync(f, 'utf8')).map((n) => n.text).filter((t) => t.includes(name)) : []
  }
  const start = async (name: string, code: string, slotId = mia): Promise<void> => { await rec.client.request({ t: 'proc-start', name, recipe: run(code), by: by(slotId) }) }
  const ended = (name: string): Promise<void> => waitUntil(() => existsSync(procEventsPath(home, name)) && events(name).some((e) => e.kind === 'ended'), 15_000, `${name} ended`)
  /** The one text told to `slotId` of `name`, once things settled; nothing in the file. */
  const only = async (name: string, slotId = mia): Promise<string> => {
    await waitUntil(() => about(name).length > 0, 10_000, `${name} told`)
    await settle()
    assert.equal(about(name).length, 1, `${name}: told once`)
    assert.equal(about(name)[0]!.slotId, slotId)
    assert.deepEqual(filed(slotId, name), [], `${name}: not in the file too`)
    return about(name)[0]!.text
  }

  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    await boot()
    const panel = async (name: string): Promise<string> => (await rec.client.request({ t: 'create', kind: 'shell', cwd: home, name })).slot!.slotId
    mia = await panel('mia')
    bia = await panel('bia')
  })
  beforeEach(() => { door.mode = 'takes' })
  after(async () => {
    for (const s of said) for (const secret of [LOG_LINE, 'setInterval', 'process.exit', process.execPath]) assert.ok(!s.text.includes(secret), `no log nor command: ${s.text}`)
    await down()
    await host?.close()
    await removeHome(home)
  })

  test('it ends by itself, well or with an error: told once', async () => {
    await start('bem', 'setTimeout(() => process.exit(0), 300)')
    assert.match(await only('bem'), /^\[tether\] processes: bem, que você iniciou, terminou bem \(código 0\)\. Rodou \d+ s\. Para ler: tether proc logs bem$/)
    await start('mal', 'setTimeout(() => process.exit(7), 300)')
    assert.match(await only('mal'), /mal, que você iniciou, terminou com erro \(código 7\)\. Rodou \d+ s\./)
  })

  test('one who also declared a use hears the end once', async () => {
    const f = join(home, 'go-usado')
    await start('usado', until(f, 3))
    await rec.client.request({ t: 'proc-use', name: 'usado', purpose: 'e2e', by: by(mia) })
    await rec.client.request({ t: 'proc-use', name: 'usado', purpose: 'carga', by: by(bia) })
    writeFileSync(f, '')
    await only('usado')
    assert.match(filed(bia, 'usado').at(-1)!, /usado encerrou sozinho às .* com código 3/, 'another user still hears it as before')
  })

  test('it asked for the stop or the restart itself: silence', async () => {
    await start('meu', IDLE)
    await rec.client.request({ t: 'proc-restart', name: 'meu', by: by(mia) })
    await rec.client.request({ t: 'proc-stop', name: 'meu', by: by(mia) })
    await settle()
    assert.deepEqual([about('meu'), filed(mia, 'meu')], [[], []])
  })

  test('stopped by another agent or by the person: told who and why', async () => {
    await start('alheio', IDLE)
    await rec.client.request({ t: 'proc-stop', name: 'alheio', reason: 'preciso da porta', by: by(bia) })
    assert.match(await only('alheio'), /alheio, que você iniciou, foi parado por bia \(shell\), motivo: "preciso da porta"\. Rodou \d+ s\./)
    await start('dapessoa', IDLE)
    await person.request({ t: 'proc-stop', name: 'dapessoa', reason: 'chega' })
    assert.match(await only('dapessoa'), /dapessoa, que você iniciou, foi parado pela pessoa, motivo: "chega"\./)
  })

  test('restarted by another: one notice, saying so; the new run is of who restarted it', async () => {
    await start('gira', IDLE)
    await rec.client.request({ t: 'proc-restart', name: 'gira', reason: 'config nova', by: by(bia) })
    assert.match(await only('gira'), /gira, que você iniciou, foi reiniciado por bia \(shell\), motivo: "config nova"\./)
    await rec.client.request({ t: 'proc-stop', name: 'gira', by: by(mia) })
    await waitUntil(() => about('gira').length === 2, 10_000, 'the new starter told')
    assert.equal(about('gira')[1]!.slotId, bia)
  })

  test("restarted by another over the starter's own use: told as a user, not twice", async () => {
    await start('giro', IDLE)
    await rec.client.request({ t: 'proc-use', name: 'giro', purpose: 'e2e', by: by(mia) })
    await rec.client.request({ t: 'proc-restart', name: 'giro', force: 'urgente', by: by(bia) })
    await waitUntil(() => filed(mia, 'giro').some((t) => t.includes('foi reiniciado')), 10_000, 'the user notice')
    await settle()
    assert.equal(filed(mia, 'giro').filter((t) => t.includes('foi reiniciado')).length, 1)
    assert.deepEqual(about('giro'), [])
    await person.request({ t: 'proc-stop', name: 'giro', force: 'fim' })
  })

  test("the person's process: nobody is told", async () => {
    await person.request({ t: 'proc-start', name: 'dela', recipe: run('setTimeout(() => process.exit(1), 300)') })
    await ended('dela')
    await settle()
    assert.deepEqual(about('dela'), [])
  })

  test('the panel is gone: its process is stopped, nobody told, no error', async () => {
    const gone = (await rec.client.request({ t: 'create', kind: 'shell', cwd: home, name: 'some' })).slot!.slotId
    await start('orfao', IDLE, gone)
    await rec.client.request({ t: 'forget', slotId: gone })
    await ended('orfao')
    await settle()
    assert.deepEqual(about('orfao'), [])
    assert.equal(existsSync(slotNoticesPath(home, gone)), false)
  })

  test('no way to the panel, or the delivery fails: in the file, once', async () => {
    for (const mode of ['no-way', 'fails'] as const) {
      door.mode = mode
      const name = `cai-${mode}`
      await start(name, 'setTimeout(() => process.exit(2), 300)')
      await waitUntil(() => filed(mia, name).length > 0, 10_000, `${name} in the file`)
      await settle()
      assert.equal(filed(mia, name).length, 1)
      assert.match(filed(mia, name)[0]!, /terminou com erro \(código 2\)/)
      assert.deepEqual(about(name), [])
    }
  })

  test('the lease ran out: told the same way; taken back once it is renewed or the run ends', async () => {
    now = Date.now()
    await start('longo', IDLE)
    now += 4 * H + 60_000
    assert.match(await only('longo'), /longo roda há 4 h( 1 min)? e o prazo venceu/)
    assert.equal(about('longo')[0]!.cancelled, false)
    await rec.client.request({ t: 'proc-lease', name: 'longo', duration: '8h', reason: 'carga', by: by(mia) })
    await waitUntil(() => about('longo')[0]!.cancelled, 5_000, 'taken back on the renewal')
    now += 8 * H + 60_000
    await waitUntil(() => about('longo').length === 2, 10_000, 'the next call')
    await rec.client.request({ t: 'proc-stop', name: 'longo', by: by(mia) })
    await waitUntil(() => about('longo')[1]!.cancelled, 5_000, 'taken back at the end')
    now = Date.now()
  })

  test('the person stops it to free a port: its starter hears it once', async () => {
    const port = await freePort()
    const listen = `require("node:net").createServer().listen(${port}, "localhost")`
    // The one that wants the port fell earlier; the other holds it now.
    await rec.client.request({ t: 'proc-start', name: 'chega-tarde', recipe: { ...run('process.exit(1)'), ports: [port] }, by: by(bia) })
    await ended('chega-tarde')
    await rec.client.request({ t: 'proc-start', name: 'segura', recipe: { ...run(listen), ports: [port] }, by: by(mia) })
    await until15s(async () => (await rec.client.request({ t: 'proc-info', name: 'segura' })).proc!.ports?.[0]?.listening === true, 'it listens')
    let id = ''
    await until15s(async () => {
      const p = (await person.request({ t: 'proc-problems' })).problems!.find((x) => x.options.some((o) => o.id === 'stop-holder'))
      id = p?.id ?? ''
      return id !== ''
    }, 'the problem')
    // What the sweep itself had told of the conflict is another matter.
    const earlier = filed(mia, 'segura').length
    await person.request({ t: 'proc-problem', problem: id, option: 'stop-holder' })
    await waitUntil(() => about('segura').length > 0, 10_000, 'told')
    await settle()
    assert.equal(about('segura').length, 1)
    assert.match(about('segura')[0]!.text, new RegExp(`foi parado pela pessoa, motivo: "liberar a porta ${port} para chega-tarde`))
    assert.deepEqual(filed(mia, 'segura').slice(earlier).filter((t) => t.includes('a pessoa parou')), [])
  })

  test('an end found at boot: told once; the next boot says nothing', async () => {
    const f = join(home, 'go-ausente')
    await start('ausente', until(f, 4))
    await down()
    writeFileSync(f, '')
    await settle(1_500)
    await boot()
    assert.match(await only('ausente'), /terminou com erro \(código 4\)/)
    await down()
    await boot()
    await settle()
    assert.equal(about('ausente').length, 1)
  })
})

describe("processes: the door's own delivery", () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let door: DoorHost
  let own: DisposableStore
  let rec: Recorder
  const echo = join(home, 'echo.log')
  const typed = (): string => (existsSync(echo) ? readFileSync(echo, 'utf8') : '')
  const queued = (slotId: string): string[] => (existsSync(inboxPath(home, slotId)) ? readFileSync(inboxPath(home, slotId), 'utf8').trim().split('\n') : [])
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = echo
      return { command: process.execPath, args: [join(home, 'fake-agent.cjs')], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const boot = async (): Promise<void> => {
    door = new DoorHost({ log: () => {} })
    own = new DisposableStore()
    door.apiFor('probe', own).delivery.enable()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300 })
    rec = await Recorder.connect(daemon.pipe)
  }
  const down = async (): Promise<void> => {
    await door.delivery.flush()
    own.dispose()
    door.delivery.dispose()
    rec.close()
    await daemon.close()
    await door.mcp.close()
  }
  // The fake is `node <script>`: node would read the channel's flag (see daemon.door-delivery.test.ts).
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(async () => {
    contribution.channels = () => []
    writeFileSync(join(home, 'fake-agent.cjs'), String.raw`
process.stdout.write('READY\r\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', (d) => require('node:fs').appendFileSync(process.env.ECHO_LOG, d.toString()))
setInterval(() => {}, 60000)
`)
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    await boot()
  })
  after(async () => {
    contribution.channels = savedChannels
    await down().catch(() => {})
    await host?.close()
    await removeHome(home)
  })
  const start = (name: string, code: string, slotId: string) => rec.client.request({ t: 'proc-start', name, recipe: { command: process.execPath, args: ['-e', code], cwd: home }, by: { slotId, user: 'guga' } })

  test('an idle agent receives the end in its terminal, as a notice of the tether, and nothing goes to the file', async () => {
    const slots = door.apiFor('probe', own).slots
    const id = (await slots.create({ kind: 'claude', cwd: home, name: 'parada' })).slotId
    await waitUntil(() => slots.get(id)?.status === 'running' && slots.readScreen(id).data.includes('READY'), 30_000, 'the agent is up')
    await slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
    await start('acorda', 'setTimeout(() => process.exit(0), 300)', id)
    await waitUntil(() => typed().includes('tether proc logs acorda'), 30_000, 'typed to the idle agent')
    assert.equal(typed().split('tether proc logs acorda').length, 2, 'once')
    assert.equal(existsSync(slotNoticesPath(home, id)), false)
    await slots.forget(id)
  })

  test('found at boot with the panel not back: one item waits in its queue, and the next boot adds none', async () => {
    const id = (await door.apiFor('probe', own).slots.create({ kind: 'claude', cwd: home, name: 'fora', start: false })).slotId
    const f = join(home, 'go')
    await start('sumiu', `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(f)})) process.exit(0) }, 50)`, id)
    await down()
    writeFileSync(f, '')
    await settle(1_500)
    await boot()
    await waitUntil(() => queued(id).length > 0, 15_000, 'queued')
    await down()
    await boot()
    await settle(1_000)
    const items = queued(id).map((l) => JSON.parse(l) as { msg: { kind: string; from: { role: string }; body: string } })
    assert.equal(items.length, 1)
    assert.deepEqual([items[0]!.msg.kind, items[0]!.msg.from.role], ['notice', 'system'])
    assert.match(items[0]!.msg.body, /sumiu, que você iniciou, terminou bem \(código 0\)/)
    assert.equal(existsSync(slotNoticesPath(home, id)), false)
  })
})
