// Repro (no real agent): a Claude slot created with `--resume <base> --fork-session` forks the BASE again at every resume,
// the empty fork becomes the binding, and the next start fails with `session-missing`. Also proves the recovery gestures.
// Real: tetherd, the Claude adapter (plan, sessionExists), the hook, the CLI (`open --here --new`), the delivery queue.
// Fake: the `claude` process. Its rules are assumptions: the last `--resume` wins (commander) and a fork has no transcript
// until its first turn. Run with TEMP/TMP/TETHER_USER_DIR inside <atrium>/.tmp/tether-* and no inherited TETHER_* variable:
//   node --test test/manual/fork-resume.repro.ts
// It leaves its homes on disk. The delivery goes by the terminal path, so the fake reads no key.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { claudeAdapter, encodeProjectDir } from '../../src/agents/claude.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, PlanInput } from '../../src/agents/types.ts'
import { slotAttentionPath } from '../../src/core/paths.ts'
import { resolveClaudeCommand } from '../../src/exec/ops-agents.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorDelivery, DoorDesks, DoorSlots } from '../../src/daemon/door/types.ts'
import { DaemonClient, type DaemonError } from '../../src/daemon/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { sleep, tempHome, uniquePipe, waitUntil } from '../unit/daemon.basics.ts'
import { guardAppEnv, underTestTmp } from '../e2e/app-env.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const BASE = '18f15a07-0000-4000-8000-000000000001'

const FAKE = String.raw`
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), { randomUUID } = require('node:crypto')
const a = process.argv.slice(2)
const last = (n) => { const i = a.lastIndexOf(n); return i < 0 ? undefined : a[i + 1] }
const { BENCH_DIR: dir, BENCH_PROJECTS: projects, TETHER_SLOT_ID: slot } = process.env
const file = (id) => path.join(projects, id + '.jsonl')
const log = (x) => fs.appendFileSync(path.join(dir, 'fake-' + slot + '.jsonl'), JSON.stringify(x) + '\n')
const hook = (name, p) => cp.spawnSync(process.execPath, [process.env.BENCH_HOOK, name], { input: JSON.stringify({ hook_event_name: name, cwd: process.cwd(), ...p }), windowsHide: true })
const ctl = path.join(dir, 'ctl-' + slot)
const lines = () => (fs.existsSync(ctl) ? fs.readFileSync(ctl, 'utf8').split('\n').slice(0, -1) : [])
let done = lines().length
let id, text = '', source = 'startup'
const from = last('--resume')
if (from) {
  if (!fs.existsSync(file(from))) { log({ refused: from }); process.exit(1) }
  text = fs.readFileSync(file(from), 'utf8')
  id = from; source = 'resume'
  if (a.includes('--fork-session')) { id = randomUUID(); source = 'fork' }
} else id = last('--session-id')
hook('SessionStart', { session_id: id, source })
log({ open: id, from, source, text, resumes: a.filter((x) => x === '--resume').length })
process.stdout.write('READY\r\n')
if (process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.on('data', (d) => log({ typed: d.toString(), into: id })) }
setInterval(() => {
  const all = lines()
  while (done < all.length) {
    const [cmd, arg] = all[done++].split(' ')
    if (cmd === 'turn') { text += arg + '\n'; fs.writeFileSync(file(id), text) }
    if (cmd === '/resume') {
      hook('SessionEnd', { session_id: id, reason: 'resume' })
      id = arg; text = fs.readFileSync(file(id), 'utf8')
      hook('SessionStart', { session_id: id, source: 'resume' })
      log({ open: id, source: 'resume', text })
    }
    if (cmd === '/exit') { hook('SessionEnd', { session_id: id, reason: 'prompt_input_exit' }); process.exit(0) }
  }
}, 100)
`

interface Seen { open?: string; from?: string; source?: string; text?: string; typed?: string; into?: string; resumes?: number }

/** The proposed rule, in the test only: on a resume tether chooses the session, so the birth args that choose one are dropped. */
function withoutSessionChoice(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--fork-session' || a === '-c' || a === '--continue' || /^--(resume|session-id)=/.test(a)) continue
    if (a === '--resume' || a === '-r' || a === '--session-id') { if (args[i + 1] !== undefined && !args[i + 1]!.startsWith('-')) i++; continue }
    out.push(a)
  }
  return out
}

async function bench(t: { after(fn: () => Promise<void>): void }) {
  const home = tempHome()
  assert.ok(underTestTmp(home), `home outside the bench: ${home}`)
  const cwd = join(home, 'work')
  const config = join(home, 'claude-config')
  const projects = join(config, 'projects', encodeProjectDir(cwd))
  const bin = join(home, 'fakebin')
  for (const d of [cwd, projects, bin]) mkdirSync(d, { recursive: true })
  writeFileSync(join(projects, `${BASE}.jsonl`), 'BASE\n')
  const fake = join(bin, 'fake.cjs')
  writeFileSync(fake, FAKE)
  writeFileSync(join(bin, 'claude.cmd'), `@"${process.execPath}" "${fake}" %*\r\n`)
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH')!
  const oldPath = process.env[pathKey]
  process.env[pathKey] = `${bin};${oldPath}`
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: config, BENCH_DIR: home, BENCH_PROJECTS: projects, BENCH_HOOK: join(ROOT, 'src/report/claude-hook.mjs') })
  assert.equal(resolveClaudeCommand({ PATH: process.env[pathKey]! }), join(bin, 'claude.cmd'), 'only the fake can run')
  const pipe = uniquePipe(home)

  const state = { fixed: false }
  const adapter: AgentAdapter = {
    ...claudeAdapter,
    plan: async (input: PlanInput) => {
      const slot = state.fixed && input.resume ? { ...input.slot, args: withoutSessionChoice(input.slot.args) } : input.slot
      const p = await claudeAdapter.plan({ ...input, slot })
      delete p.env.NODE_TEST_CONTEXT
      return { ...p, command: process.execPath, args: [fake, ...p.args] }
    },
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  contribution.channels = () => []

  let daemon!: Daemon
  let door!: DoorHost
  let own!: DisposableStore
  let up = false
  const b = {
    home, cwd, projects, pipe, state,
    client: undefined as unknown as DaemonClient,
    slots: undefined as unknown as DoorSlots,
    delivery: undefined as unknown as DoorDelivery,
    desks: undefined as unknown as DoorDesks,
    async boot() {
      door = new DoorHost({ log: () => {} })
      own = new DisposableStore()
      daemon = await startDaemon({ home, pipe, panelHost: false, memoryIntervalMs: 0, readyFallbackMs: 5_000, minAgentAgeMs: 0, adapters: { claude: adapter }, channelOf: () => undefined, door, log: (m) => appendFileSync(join(home, 'bench.log'), m + '\n') })
      up = true
      b.client = await DaemonClient.open(pipe, 'test')
      const api = door.apiFor('probe', own)
      b.slots = api.slots
      b.delivery = api.delivery
      b.desks = api.desks
      b.delivery.enable()
      await door.delivery.ready
    },
    async shutdown() {
      if (!up) return
      up = false
      await door.delivery.flush()
      own.dispose()
      door.delivery.dispose()
      b.client.close()
      await daemon.close()
      await door.mcp.close()
    },
    async slot(id: string) { return (await b.client.request({ t: 'list' })).slots!.find((s) => s.slotId === id)! },
    seen: (id: string): Seen[] => {
      const f = join(home, `fake-${id}.jsonl`)
      return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Seen) : []
    },
    opens: (id: string): Seen[] => b.seen(id).filter((x) => x.open),
    typed: (id: string): Seen[] => b.seen(id).filter((x) => x.typed !== undefined),
    ctl: (id: string, line: string) => appendFileSync(join(home, `ctl-${id}`), line + '\n'),
    has: (session: string) => existsSync(join(projects, `${session}.jsonl`)),
    /** Waits for the nth open of the slot's agent to be the daemon's binding; returns its id. */
    async bound(id: string, nth: number): Promise<string> {
      await waitUntil(() => b.opens(id).length >= nth, 15_000, `open #${nth}`)
      const want = b.opens(id)[nth - 1]!.open!
      for (let i = 0; i < 200; i++) { if ((await b.slot(id)).binding?.sessionId === want) return want; await sleep(50) }
      throw new Error(`the binding never became ${want}`)
    },
    async missing(id: string): Promise<void> {
      for (let i = 0; i < 100 && (await b.slot(id)).error === undefined; i++) await sleep(50)
      assert.equal((await b.slot(id)).error?.code, 'session-missing')
    },
    /** The case: birth fork F1 with work in it, tetherd restart, empty fork F2 bound, second restart. */
    async broken() {
      await b.boot()
      const made = await b.client.request({ t: 'create', kind: 'claude', name: 'workbench', cwd, start: true, args: ['--model', 'opus', '--effort', 'high', '--resume', BASE, '--fork-session'] })
      const id = made.slot!.slotId
      const f1 = await b.bound(id, 1)
      b.ctl(id, 'turn WORK')
      await waitUntil(() => b.has(f1), 5_000, 'F1 transcript')
      await b.shutdown()
      await b.boot() // the boot resumes the slot by itself
      const f2 = await b.bound(id, 2)
      const reopened = { ...b.opens(id)[1]!, confirmed: (await b.slot(id)).binding?.confirmed }
      await b.shutdown()
      await b.boot()
      await b.missing(id)
      return { id, f1, f2, reopened }
    },
    async place(id: string) {
      await b.slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
      await b.client.request({ t: 'desk-map', map: { desks: [{ id: 'd1', name: 'Mesa', kind: 'queue', panes: [{ id, type: 'terminal' }] }], drawer: [] } })
    },
    async where(id: string) {
      const s = await b.slot(id)
      return { slotId: s.slotId, name: s.name, cwd: s.cwd, held: s.held, desk: b.desks.deskOf(id)?.id }
    },
    async queue(id: string) {
      await b.slots.setHeld(id, { ext: 'probe', by: 'owner-slot' })
      const r = await b.delivery.deliver(id, { kind: 'message', room: 'sala', from: { name: 'A', id: 'a1', role: 'member' }, body: 'PENDENTE' })
      assert.equal(r.state, 'queued')
    },
    /** `tether open <slot> --here --new`, then /resume inside, then /exit: no door, so nothing is delivered. */
    async rebindHere(id: string, target: string) {
      const n = b.opens(id).length
      const env = guardAppEnv({ ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_USER_DIR: join(home, 'user') }, {})
      delete env.NODE_TEST_CONTEXT
      const cli = spawn(process.execPath, [join(ROOT, 'bin/tether.mjs'), 'open', id, '--here', '--new'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      let out = ''
      cli.stdout.on('data', (d) => { out += String(d) })
      cli.stderr.on('data', (d) => { out += String(d) })
      const exit = new Promise<number | null>((r) => cli.once('exit', r))
      await waitUntil(() => b.opens(id).length > n, 15_000, 'the here run').catch((e: Error) => { throw new Error(`${e.message}\n${out}`) })
      const first = b.opens(id)[n]!
      b.ctl(id, `/resume ${target}`)
      await b.bound(id, n + 2)
      const inside = b.opens(id)[n + 1]!
      b.ctl(id, '/exit')
      assert.equal(await exit, 0, out)
      return { first, inside }
    },
  }
  t.after(async () => { await b.shutdown(); process.env[pathKey] = oldPath })
  return b
}

test('cause: the resume forks the base again, the empty fork is the confirmed binding, the next boot is session-missing', async (t) => {
  const b = await bench(t)
  const { id, f1, f2, reopened } = await b.broken()
  assert.equal(reopened.resumes, 2, 'two --resume on the command line')
  assert.equal(reopened.from, BASE, "the slot's own --resume came last")
  assert.equal(reopened.text, 'BASE\n', 'the work of F1 is not in what opened')
  assert.equal(reopened.source, 'fork')
  assert.equal(reopened.confirmed, true)
  assert.notEqual(f2, f1)
  assert.deepEqual([b.has(f1), b.has(f2)], [true, false])
  assert.equal((await b.slot(id)).binding?.sessionId, f2)
  await assert.rejects(b.client.request({ t: 'start', slotId: id }), (e: DaemonError) => e.code === 'session-missing')
})

test('hazard: rebinding without the fix opens the base again and the pending message goes there', async (t) => {
  const b = await bench(t)
  const { id, f1 } = await b.broken()
  await b.queue(id)
  await b.rebindHere(id, f1)
  const n = b.opens(id).length
  await b.client.request({ t: 'start', slotId: id })
  const opened = await b.bound(id, n + 1)
  assert.notEqual(opened, f1)
  assert.equal(b.opens(id)[n]!.text, 'BASE\n')
  await waitUntil(() => b.typed(id).some((x) => x.typed!.includes('PENDENTE')), 20_000, 'the pending message')
  assert.equal(b.typed(id).find((x) => x.typed!.includes('PENDENTE'))!.into, opened, 'delivered to the wrong conversation')
})

test('recovery: fixed plan, rebind with open --here --new and /resume, a general pause holds the queue until the check; the next boot keeps it', async (t) => {
  const b = await bench(t)
  const { id, f1, f2 } = await b.broken()
  await b.queue(id)
  // The fix goes live with a restart: the slot still fails safe and the message still waits.
  await b.shutdown()
  b.state.fixed = true
  await b.boot()
  await b.missing(id)
  assert.equal((await b.slot(id)).binding?.sessionId, f2)
  assert.equal(b.delivery.pending(id).length, 1)
  await b.place(id)
  const before = await b.where(id)
  assert.deepEqual([before.held?.by, before.desk], ['owner-slot', 'd1'])
  // Rebind outside the door.
  const { first, inside } = await b.rebindHere(id, f1)
  assert.equal(first.from, BASE, 'the here run opens the base until /resume')
  assert.deepEqual([inside.open, inside.text], [f1, 'BASE\nWORK\n'], 'checked on the screen before anything is sent')
  assert.equal((await b.slot(id)).binding?.sessionId, f1)
  assert.deepEqual([b.delivery.pending(id).length, b.typed(id).length], [1, 0])
  // A general pause needs one busy agent; a slot that starts later is held too.
  const helper = (await b.client.request({ t: 'create', kind: 'claude', cwd: b.cwd, start: true })).slot!.slotId
  await b.bound(helper, 1)
  writeFileSync(slotAttentionPath(b.home, helper), JSON.stringify({ ts: new Date().toISOString(), kind: 'start' }) + '\n')
  for (let i = 0; i < 100 && (await b.slot(helper)).turn !== 'busy'; i++) await sleep(50)
  await b.client.request({ t: 'pause-start' })
  const n = b.opens(id).length
  await b.client.request({ t: 'start', slotId: id })
  assert.equal(await b.bound(id, n + 1), f1)
  assert.deepEqual([b.opens(id)[n]!.source, b.opens(id)[n]!.text, b.opens(id)[n]!.resumes], ['resume', 'BASE\nWORK\n', 1])
  await sleep(3_000)
  assert.deepEqual([b.delivery.pending(id).length, b.typed(id).length], [1, 0], 'running and checked, still nothing sent')
  await b.client.request({ t: 'pause-cancel' })
  await waitUntil(() => b.typed(id).some((x) => x.typed!.includes('PENDENTE')), 20_000, 'the pending message')
  assert.ok(b.typed(id).every((x) => x.into === f1), 'only into the right conversation')
  assert.deepEqual(await b.where(id), before, 'same slot, owner and desk')
  // The next restart, with no turn since: the same conversation.
  await b.shutdown()
  const m = b.opens(id).length
  await b.boot()
  assert.equal(await b.bound(id, m + 1), f1)
  assert.deepEqual([b.opens(id)[m]!.source, b.opens(id)[m]!.text], ['resume', 'BASE\nWORK\n'])
})

test('live: "new session" forks the base (one --resume) and takes the queue; /resume in the same process brings the right one back, the new one stays', async (t) => {
  const b = await bench(t)
  const { id, f1 } = await b.broken()
  await b.queue(id)
  await b.place(id)
  const before = await b.where(id)
  const n = b.opens(id).length
  await b.client.request({ t: 'start', slotId: id, choice: 'new' })
  const f3 = await b.bound(id, n + 1)
  assert.deepEqual([b.opens(id)[n]!.from, b.opens(id)[n]!.resumes, b.opens(id)[n]!.text], [BASE, 1, 'BASE\n'])
  await waitUntil(() => b.typed(id).some((x) => x.typed!.includes('PENDENTE')), 20_000, 'the pending message')
  assert.equal(b.typed(id).find((x) => x.typed!.includes('PENDENTE'))!.into, f3)
  b.ctl(id, 'turn NEW')
  await waitUntil(() => b.has(f3), 5_000, 'F3 transcript')
  const pid = (await b.slot(id)).pid
  // The pane is live and idle: a pause of this pane alone holds its queue.
  await b.client.request({ t: 'pause-start', slotIds: [id] })
  await b.queue(id)
  const typed = b.typed(id).length
  await sleep(3_000)
  b.ctl(id, `/resume ${f1}`)
  assert.equal(await b.bound(id, n + 2), f1)
  assert.equal(b.opens(id)[n + 1]!.text, 'BASE\nWORK\n')
  await sleep(3_000)
  assert.deepEqual([b.delivery.pending(id).length, b.typed(id).length], [1, typed], 'switched and checked, nothing sent')
  assert.equal((await b.slot(id)).pid, pid, 'same process')
  assert.deepEqual(await b.where(id), before, 'same slot, owner and desk')
  assert.equal(readFileSync(join(b.projects, `${f3}.jsonl`), 'utf8'), 'BASE\nNEW\n', 'the new conversation is whole')
  await b.client.request({ t: 'pause-cancel' })
  await waitUntil(() => b.typed(id).length > typed, 20_000, 'the second message')
  assert.ok(b.typed(id).slice(typed).every((x) => x.into === f1))
  await b.shutdown()
  b.state.fixed = true
  const m = b.opens(id).length
  await b.boot()
  assert.equal(await b.bound(id, m + 1), f1)
  assert.equal(b.opens(id)[m]!.text, 'BASE\nWORK\n')
})
