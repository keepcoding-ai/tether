// What a being gets when the link was down: a tetherd of its own (own home, preferences and pipe), the reference client with a
// file cursor, and events that come by the real path (a shell pane of the being rings its bell, the for-agents notices deliver
// it). The app, window hidden, is only there to make the desk and the panes; it is quit before the first event, so the daemon is
// stopped and started by the test alone. Each step and each event is printed with its time; the being's key never is.
// Run with every TETHER_* and CLAUDE* variable unset:
//   node --test test/e2e/daemon.being-resume.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { KILL_WAIT_CAP_MS, type SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, identify, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'

type BeingEvent = { id: string; at: string; kind: string; body?: string }
type ToolResult = { content?: { type: string; text?: string }[]; structuredContent?: any; isError?: boolean }
type Client = { start(): Promise<unknown>; stop(): void; call(name: string, args?: unknown): Promise<ToolResult> }
type Module = { BeingClient: new (o: Record<string, unknown>) => Client; fileCursorStore(path: string): unknown }
// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as Module

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const t0 = Date.now()
const say = (line: string): void => console.log(`# ${new Date().toISOString().slice(11, 23)} +${((Date.now() - t0) / 1000).toFixed(1)}s ${line}`)

async function until<T>(what: string, ms: number, get: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    const got = await get()
    if (got) return got
    if (Date.now() > end) assert.fail(`timed out: ${what}`)
  }
}

/** A shell pane's program: once the trigger file exists, prints its marker and rings the bell. */
const BELL = `const fs = require('node:fs')
const [tag, trigger] = process.argv.slice(2)
console.log('armed ' + tag)
const wait = setInterval(() => {
  if (!fs.existsSync(trigger)) return
  clearInterval(wait)
  process.stdout.write('FIRED-' + tag + '-END\\r\\n\\x07')
  setInterval(() => {}, 60000)
}, 25)
`

/** The marker of the pane an event tells about. */
const tagOf = (e: BeingEvent): string | undefined => /FIRED-([a-z0-9]+)-END/.exec(e.body ?? '')?.[1]

test('what happened while the link was down arrives, in order and once', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const userDir = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-being-resume-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ trayNoticeShown: true }))
  writeFileSync(join(work, 'bell.cjs'), BELL)
  const pipe = uniquePipe(home)
  process.env.TETHER_USER_DIR = userDir // the daemon and the app inherit it: neither reads the person's preferences
  const { being, keyPath } = await new BeingRegistry(home, say).add('Voo')

  /** Every delivery to the handler, across all clients. */
  const got: BeingEvent[] = []
  const tags = (): string[] => got.flatMap(e => tagOf(e) ?? [])
  const newClient = (): Client => new BeingClient({
    endpointFile: join(home, 'beings', 'endpoint.json'),
    keyFile: keyPath,
    cursorStore: fileCursorStore(join(home, 'being-cursor')),
    onEvent: async (e: BeingEvent) => {
      got.push(e)
      say(`event ${e.id} at ${e.at.slice(11, 23)} ${e.kind} ${tagOf(e) ?? JSON.stringify(e.body?.split('\n')[0])}`)
    },
    onGap: async (g: unknown) => assert.fail(`gap ${JSON.stringify(g)}`),
    onReplaced: () => say('replaced'),
    onState: (s: string, reason?: string) => say(`client ${s}${reason ? `: ${reason}` : ''}`),
  })
  const start = (c: Client): Promise<unknown> =>
    Promise.race([c.start(), sleep(30_000).then(() => assert.fail('the being did not connect in 30 s'))])

  /** The ids the server keeps for the being, in order: what a delivery is confirmed by. */
  const logged = (): { id: string; tag: string | undefined }[] => {
    const dir = join(home, 'beings', 'events', being.id)
    if (!existsSync(dir)) return []
    const epoch = readFileSync(join(dir, 'epoch'), 'utf8').trim()
    return readdirSync(dir).filter(n => n.endsWith('.jsonl')).sort().flatMap(n => readFileSync(join(dir, n), 'utf8').split('\n').slice(0, -1))
      .map(line => { const { seq, event } = JSON.parse(line) as { seq: number; event: BeingEvent }; return { id: `${epoch}-${seq}`, tag: tagOf(event) } })
  }

  const daemons: Owned[] = []
  /** The panes' processes, by identity: a pid alone is reused by the system. */
  const shells: Owned[] = []
  const own = async (pid: number | undefined): Promise<void> => {
    const found = pid ? await identify(pid) : undefined
    if (found) shells.push(found)
  }
  let daemon: DaemonClient | undefined
  let app: ElectronApplication | undefined
  let client: Client | undefined
  let failure: unknown
  const startDaemon = async (): Promise<void> => {
    daemon = await DaemonClient.connect({ home, pipe, client: 'test', startTimeoutMs: 90_000 })
    daemons.push(await claim(daemon.hello.pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    say(`tetherd up (pid ${daemon.hello.pid})`)
  }
  /** Fires the panes waiting on `name`. */
  const fire = (name: string): void => { say(`fire ${name}`); writeFileSync(join(work, name), '') }
  const arrived = (tag: string): Promise<unknown> => until(`event ${tag}`, 30_000, () => tags().includes(tag))
  const kept = (tag: string): Promise<unknown> => until(`${tag} in the being's log`, 30_000, () => logged().some(e => e.tag === tag))
  const cursorCaughtUp = (): Promise<unknown> =>
    until('the cursor saved', 10_000, () => readFileSync(join(home, 'being-cursor'), 'utf8').trim() === got.at(-1)?.id)

  try {
    await startDaemon()
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && k !== 'NODE_TEST_CONTEXT') env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    await (await app.firstWindow()).waitForSelector('#conn.on', { timeout: 90_000 })
    say('app up')

    client = newClient()
    await start(client)
    /** Runs a function of the registry: its output's data. */
    const run = async (id: string, input: Record<string, unknown>): Promise<any> => {
      const r = await client!.call('run', { id, input })
      const text = r.content?.map(c => c.text ?? '').join('\n') ?? ''
      assert.ok(!r.isError, `${id}: ${text}`)
      return r.structuredContent.output.data
    }
    const made = Date.now()
    const desk: string = (await run('desks.create', {})).desk.id
    say(`desk ${desk} (${Date.now() - made} ms)`)

    // One pane per event: a bell already rung is not rung again until someone types in the pane.
    const panes = new Map<string, string>()
    for (const tag of ['a1', 'b1', 'b2', 'b3', 'c1', 'c2']) {
      panes.set(tag, (await run('agents.open', { kind: 'shell', desk, cwd: work })).pane)
    }
    /** The being types the bell program in the pane, once its shell is at a prompt, and waits until it runs. */
    const arm = async (tag: string, trigger: string): Promise<void> => {
      const pane = panes.get(tag)!
      const screen = async (): Promise<string> => (await daemon!.request({ t: 'attach', slotId: pane, cols: 120, rows: 40 })).scrollback ?? ''
      await until(`pane ${tag} at its prompt`, 60_000, async () => (await screen()).includes('>'))
      await run('agents.send', { guia: pane, text: `node bell.cjs ${tag} ${trigger}` })
      await until(`pane ${tag} armed`, 30_000, async () => (await screen()).includes(`armed ${tag}`))
      await own((await daemon!.request({ t: 'list' })).slots?.find((x: SlotState) => x.slotId === pane)?.pid)
      say(`armed ${tag}`)
    }
    for (const tag of ['a1', 'b1', 'b2', 'b3', 'c1']) await arm(tag, tag === 'a1' ? 'a' : tag)
    await killElectron(app, root)
    app = undefined
    say('app quit')

    // ---- a: connected ----
    fire('a')
    await arrived('a1')

    // ---- b: the client is away ----
    await cursorCaughtUp()
    client.stop()
    const before = got.length
    for (const n of ['b1', 'b2', 'b3']) { fire(n); await kept(n) }
    await sleep(500)
    assert.equal(got.length, before, 'nothing reaches a stopped client')
    client = newClient()
    await start(client)
    await arrived('b3')
    await sleep(1000)
    assert.deepEqual(got.slice(before).flatMap(e => tagOf(e) ?? []), ['b1', 'b2', 'b3'])
    say('b: the three arrived, in order')

    // ---- c: clean restart, the client connected ----
    fire('c1')
    await kept('c1') // the stop follows at once: the delivery and the cursor may still be on their way
    say('tetherd: shutdown')
    const first = daemon!.hello.pid
    await daemon!.request({ t: 'shutdown' }).catch(() => undefined)
    await until('tetherd gone', KILL_WAIT_CAP_MS + 10_000, () => !pidAlive(first))
    daemon!.close()
    say('tetherd gone')
    await startDaemon()
    // A clean stop ends the panes and the next boot opens new shells in them: what runs after it is typed again.
    await arm('c2', 'c2')
    fire('c2')
    await arrived('c2')
    await arrived('c1')

    await sleep(5000) // anything told again would come now

    const log = logged()
    say(`log: ${log.map(e => e.tag ?? '-').join(' ')}`)
    say(`handler: ${got.map(e => tagOf(e) ?? '-').join(' ')}`)
    assert.equal(new Set(got.map(e => e.id)).size, got.length, 'no id repeated to the handler')
    assert.deepEqual(got.map(e => e.id), log.map(e => e.id), 'every event kept reached the handler, in order')
    assert.equal(new Set(tags()).size, tags().length, 'no happening told twice')
    assert.deepEqual(tags(), ['a1', 'b1', 'b2', 'b3', 'c1', 'c2'])
    say('passed')
  } catch (e) {
    failure = e
    say(`log at failure: ${logged().map(x => `${x.id}=${x.tag ?? '-'}`).join(' ')}`)
    throw e
  } finally {
    client?.stop()
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    try {
      daemon?.close()
      daemon = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
      for (const s of (await daemon.request({ t: 'list' })).slots ?? []) {
        if (s.pid) { await own(s.pid); await daemon.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
      }
      for (const stop = Date.now() + 40_000; Date.now() < stop; await sleep(250)) {
        if ((await daemon.request({ t: 'list' })).slots?.every((s: SlotState) => !s.pid)) break
      }
      daemon.close()
    } catch { /* daemon gone */ }
    for (const d of daemons) {
      if (pidAlive(d.pid) && await killOwned(d, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    await killTestPtyd(home).catch(() => [])
    const left: string[] = []
    for (const name of ['node.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe', 'powershell.exe', 'cmd.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (const p of [...daemons, ...shells]) if ((await identify(p.pid))?.created === p.created) left.push(`pid ${p.pid} still alive`)
    say(`processes of the test home left: ${left.length === 0 ? 'none' : left.join(', ')}`)
    for (const dir of [home, userDir, work]) if (existsSync(dir)) await removeHome(dir).catch(() => {})
    if (!failure) assert.deepEqual(left, [], 'no process of the test home was left')
  }
})
