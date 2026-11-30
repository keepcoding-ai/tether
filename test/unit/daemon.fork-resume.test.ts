// A Claude slot created with `--resume <base> --fork-session` forks the base once, at its first open: two tetherd boots, a
// restart, suspend and hibernate all come back to the slot's own conversation. The plan, the session check and the hook are the
// real ones; only the process is a fake, which picks its session as Claude does (the last `--resume` wins, `--fork-session`
// makes a new id) and writes the transcript at once. Home, pipe and Claude config folder are the test's own.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { claudeAdapter, encodeProjectDir } from '../../src/agents/claude.ts'
import type { AgentAdapter } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const FAKE = String.raw`
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process')
const args = process.argv.slice(2)
const from = args[args.lastIndexOf('--resume') + 1]
const id = args.includes('--fork-session') ? require('node:crypto').randomUUID() : from
fs.appendFileSync(path.join(process.env.FAKE_PROJECT, id + '.jsonl'), '')
cp.spawnSync(process.execPath, [process.env.FAKE_HOOK, 'SessionStart'], { input: JSON.stringify({ session_id: id, cwd: process.cwd(), source: id === from ? 'resume' : 'fork' }), windowsHide: true })
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ id, from }) + '\n')
setInterval(() => {}, 60000)
`

const home = tempHome()
const savedConfig = process.env.CLAUDE_CONFIG_DIR
let daemon: Daemon | undefined
let rec: Recorder | undefined

async function shutdown(): Promise<void> {
  rec?.close()
  await daemon?.close()
  daemon = undefined
}
after(async () => {
  await shutdown()
  if (savedConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfig
  await removeHome(home)
})

test('the slot keeps its conversation through two boots, a restart, suspend and hibernate', async () => {
  const cwd = join(home, 'work')
  const config = join(home, 'claude-config')
  const project = join(config, 'projects', encodeProjectDir(cwd))
  const script = join(home, 'fake-claude.cjs')
  const log = join(home, 'opens.jsonl')
  mkdirSync(cwd)
  mkdirSync(project, { recursive: true })
  writeFileSync(script, FAKE)
  appendFileSync(join(project, 'base.jsonl'), '')
  process.env.CLAUDE_CONFIG_DIR = config

  const adapter: AgentAdapter = {
    ...claudeAdapter,
    plan: async (input) => {
      const p = await claudeAdapter.plan(input)
      delete p.env.NODE_TEST_CONTEXT
      const env = { ...p.env, FAKE_PROJECT: project, FAKE_LOG: log, FAKE_HOOK: resolve(import.meta.dirname, '../../src/report/claude-hook.mjs') }
      return { ...p, command: process.execPath, args: [script, ...p.args], env }
    },
  }
  const boot = async (): Promise<Recorder> => {
    daemon = await startDaemon({ home, pipe: uniquePipe(home), adapters: { claude: adapter }, panelHost: false, memoryIntervalMs: 0, minAgentAgeMs: 0, readyFallbackMs: 60_000 })
    rec = await Recorder.connect(daemon.pipe)
    return rec
  }
  const opens = (): { id: string; from: string }[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id: string; from: string }) : [])
  const args = ['--model', 'opus', '--resume', 'base', '--fork-session']

  let r = await boot()
  const slotId = (await r.client.request({ t: 'create', kind: 'claude', cwd, args, start: true })).slot!.slotId
  /** Waits for the nth open, then for the daemon to see this run's report (`canRestart`). */
  const opened = async (nth: number, how: string): Promise<{ id: string; from: string }> => {
    await waitUntil(() => opens().length >= nth, 15_000, how)
    await waitUntil(() => daemon!.slots().find((s) => s.slotId === slotId)?.canRestart === true, 10_000, `${how}: reported`)
    assert.equal(opens().length, nth, how)
    return opens()[nth - 1]!
  }
  const first = await opened(1, 'the first open')
  assert.equal(first.from, 'base')
  assert.notEqual(first.id, 'base', 'the first open forks')
  const same = { id: first.id, from: first.id }

  for (const nth of [2, 3]) {
    await shutdown()
    r = await boot()
    assert.deepEqual(await opened(nth, `boot ${nth - 1}`), same)
  }
  await r.client.request({ t: 'restart', slotId })
  assert.deepEqual(await opened(4, 'restart'), same)
  let nth = 5
  for (const why of ['suspend', 'hibernate'] as const) {
    await r.client.request({ t: 'stop', slotId, why })
    await r.client.request({ t: 'start', slotId })
    assert.deepEqual(await opened(nth++, why), same)
  }
  assert.equal(daemon!.slots().find((s) => s.slotId === slotId)?.binding?.sessionId, first.id)
  assert.deepEqual((JSON.parse(readFileSync(slotMetaPath(home, slotId), 'utf8')) as SlotMeta).args, args, 'the stored args stay')
})
