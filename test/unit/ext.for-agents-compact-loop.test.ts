// The loop of `agents compact` with `agents context` (contexto das guias, M7) on a real tetherd: a test home and pipe, for-agents
// activated by the real extension host, the real context service and readers, and one soul pane whose engine is a stub. The stub
// is the events file the soul writes (<home>/slots/<id>.jsonl: `turn` lines and `context-state` lines, the shape of
// context.engines.test.ts) plus a FAKE conductor that, when /compact is typed, writes what a soul writes after compacting:
// a new context-state with one compaction more and fewer tokens. The user's home, pipe and tetherd are never touched.
//
// The loop: measure (60 %) -> compact of oneself mid-turn: deferred -> a query before the turn ends shows pendingCompact ->
// the turn ends, /compact is typed with the translated arguments -> the next query shows compactions.count + 1, a smaller
// usedPercent and no pendingCompact.
import assert from 'node:assert/strict'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { conductorRegistry, type Conductor } from '../../extensions/for-agents/conductor-api.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { EXT_ID, manifest } from '../../extensions/for-agents/manifest.ts'
import type { Ownership } from '../../extensions/for-agents/rules.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotEventsPath } from '../../src/core/paths.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorSlots, VerbResult } from '../../src/daemon/door/types.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { DeskMap, ObjectKind } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { ContextService } from '../../src/daemon/context-service.ts'
import { contextOps } from '../../src/exec/ops-context.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const ECHO = [
  "if (process.stdin.isTTY) process.stdin.setRawMode(true)",
  "process.stdin.on('data', (d) => process.stdout.write('IN:' + JSON.stringify(d.toString()) + '\\r\\n'))",
  "process.stdout.write('READY\\r\\n')",
  'setInterval(() => {}, 1000)',
].join('\n')

const SESSION = 'S-compact'
const FILE = 'C:/atrium/.tmp/context-atrium.md'

function fakeAdapter(home: string): AgentAdapter {
  return {
    name: 'soul',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'echo.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
}

const data = (r: VerbResult): Record<string, unknown> => r.data as Record<string, unknown>

describe('agents compact + agents context: the loop on a real tetherd', () => {
  let home: string
  let daemon: Daemon
  let door: DoorHost
  let rec: Recorder
  let slots: DoorSlots
  let fa: ReturnType<typeof wire>['forAgents']
  let unregister: { dispose(): void }
  let context: ContextService
  let setAside: Conductor[] = []
  const probe = new DisposableStore()
  const logs: string[] = []
  const typed: { name: string; args?: string }[] = []
  let A: string

  const line = (o: Record<string, unknown>): string => `${JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId: A, agent: 'soul', ...o })}\n`
  const state = (usedTokens: number, count: number): string => line({
    kind: 'context-state', sessionId: SESSION, cwd: home, usedTokens, windowTokens: 1_000_000, percentLeft: 100 - usedTokens / 10_000,
    level: 'normal', autoCompact: true, autoCompactBufferTokens: 150_000, compacting: false,
    compactions: { count, lastAt: count > 0 ? new Date().toISOString() : null, sinceStart: true },
  })
  const turn = (s: 'busy' | 'idle'): string => line({ kind: 'turn', state: s })
  const events = (text: string): void => appendFileSync(slotEventsPath(home, A), text)

  /** The soul's engine, as far as compaction goes: /compact runs a turn and leaves one compaction more and 10 % used. */
  const fake: Conductor = {
    id: 'compactfake',
    match: (t) => (t.type === 'terminal' && t.slot?.kind === 'soul' ? 10 : undefined),
    capabilities: [{ id: 'command', label: 'Comandos' }],
    detect: async () => ({ state: 'idle' }),
    command: async (ctx, name, args) => {
      await ctx.write([{ data: `/${name}${args ? ` ${args}` : ''}` }, { data: '\r', waitMs: 20 }])
      typed.push({ name, ...(args !== undefined ? { args } : {}) })
      if (name === 'compact') events(turn('busy') + state(100_000, 1) + turn('idle'))
      return { value: undefined, proven: true }
    },
  }

  before(async () => {
    home = tempHome()
    writeFileSync(join(home, 'echo.cjs'), ECHO)
    unregister = conductorRegistry.register(fake)
    const entry: ExtensionEntry<TetherDaemon> = { manifest, activate: (api) => { const w = wire(api); fa = w.forAgents; return w.disposables } }
    door = new DoorHost({ log: (m) => logs.push(m) })
    // The real readers, called in this thread instead of the worker lane (the lane's own test is context.service.timing);
    // staleMs 0: every query reads again, so the loop sees each line the stub writes.
    context = new ContextService({ exec: { run: async (_op, args) => contextOps.contextRead(...args) }, home, minIntervalMs: 0, staleMs: 0 })
    const profiles: Profile[] = [{ id: 'soul', name: 'soul', agent: 'soul', args: [], default: true }]
    writeProfiles(home, profiles)
    const host = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, extensions: [entry], profileStore: { profiles: () => profiles }, context })
    host.activate()
    daemon = await startDaemon({
      home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { soul: fakeAdapter(home) }, door,
      transformPlan: host.transformPlan, onSlot: host.emitSlot, log: (m) => logs.push(m), context,
    })
    await door.releaseInactive(host.activated)
    host.emitStarted()
    // Same isolation as ext.for-agents-verbs.test.ts: the real conductors would answer for the soul pane instead of the fake.
    agentRegistry.names()
    const list = (conductorRegistry as unknown as { list: Conductor[] }).list
    setAside = list.filter((c) => c !== fake)
    list.splice(0, list.length, fake)
    rec = await Recorder.connect(daemon.pipe)
    slots = door.apiFor('probe', probe).slots
    A = (await slots.create({ kind: 'soul', cwd: home, name: 'Atrium' })).slotId
    await waitUntil(() => slots.readScreen(A).data.includes('READY'), 30_000, 'READY in Atrium')
    const map: DeskMap = { desks: [{ id: 'cena', name: 'cena', kind: 'queue', panes: [{ id: A, type: 'terminal' }] }], drawer: [] }
    await rec.client.request({ t: 'desk-map', map })
    await fa.idle()
    await appSet('pane', A, 'owner', { owner: A, since: new Date().toISOString(), givenBy: 'user' } satisfies Ownership)
  })
  after(async () => {
    unregister.dispose()
    ;(conductorRegistry as unknown as { list: Conductor[] }).list.push(...setAside)
    probe.dispose()
    rec.close()
    await daemon.close().catch(() => {})
    context.dispose()
    await door.mcp.close()
    await removeHome(home)
  })

  const appSet = async (kind: ObjectKind, objectId: string, key: string, value?: unknown): Promise<void> => {
    await rec.client.request({ t: 'object-set', ext: EXT_ID, kind, objectId, key, ...(value === undefined ? {} : { value }) })
    await fa.idle()
  }
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<VerbResult> => {
    const entry = door.verbs.find('agents', name)
    assert.ok(entry, `verb ${name} registered`)
    return door.verbs.run(entry, { slotId: A, state: slots.get(A)!, via: 'mcp', proven: true }, args)
  }
  /** Asks `agents context` until `ok` holds (the service reads on the end of a turn, on its lane). */
  const contextUntil = async (ok: (d: Record<string, unknown>) => boolean, what: string): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 30_000
    for (;;) {
      const last = data(await call('context'))
      if (ok(last)) return last
      if (Date.now() > deadline) throw new Error(`timeout (30000 ms) waiting for ${what}: ${JSON.stringify(last)}`)
      await sleep(200)
    }
  }

  test('measure, compact of oneself deferred, pendingCompact before the turn ends, count + 1 and less used after', async () => {
    // The agent is mid-turn at 60 %: its turn began and the soul measured the context.
    writeFileSync(slotEventsPath(home, A), turn('busy') + state(600_000, 0))
    await waitUntil(() => slots.get(A)?.turn === 'busy', 20_000, 'the pane busy from its turn line')
    // The service reads on events (end of turn, session, launch); the slot's launch already queued a first read.
    const before = await contextUntil((d) => d.usedPercent === 60, 'the gauge at 60 %')
    assert.equal(before.pendingCompact, undefined)
    assert.deepEqual(before.compactions, { count: 0, sinceStart: true })

    const r = await call('compact', { file: FILE, instructions: 'Keep the milestone list.' })
    assert.equal(r.isError, undefined, r.text)
    assert.deepEqual([data(r).deferred, data(r).return], [true, true])
    assert.deepEqual(typed, [], 'nothing typed inside the turn')

    const pending = data(await call('context'))
    assert.equal(pending.pendingCompact, true, 'a query before the end of the turn shows the compaction waiting')
    assert.equal(slots.get(A)?.turn, 'busy')

    // The turn ends: the deferred /compact goes, with the arguments written for a soul.
    events(turn('idle'))
    await waitUntil(() => typed.length > 0, 30_000, '/compact typed after the turn')
    assert.deepEqual(typed, [{ name: 'compact', args: `Also retain the information in ${FILE}. Keep the milestone list.` }])

    const after = await contextUntil((d) => (d.compactions as { count?: number } | undefined)?.count === 1, 'the gauge after the compaction')
    assert.equal(after.usedPercent, 10)
    assert.ok((after.usedPercent as number) < (before.usedPercent as number))
    assert.equal(after.pendingCompact, undefined, 'nothing waits any more')
  })
})
