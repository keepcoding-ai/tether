// The Direto end to end (tether de bolso, step 2): a PRIVATE tetherd in this process (own home, own pipe, the extensions on as
// the app has them), a fake `claude` (test/fixtures/for-agents/direct-claude.cjs, no LLM) in a real pane, and its transcript a
// fixture file under a CLAUDE_CONFIG_DIR of the test. The person's app (an `app` client) opens the Direto, reads a page, gets
// an appended line on the feed, sends text (typed through the Claude conductor into the fake's box, which writes it to the
// transcript, so it comes back on the feed too) and gets `no-request` on an answer with no card. Another client is refused.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/for-agents.direct.test.ts
import assert from 'node:assert/strict'
import { appendFileSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { encodeProjectDir } from '../../src/agents/claude-like.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome } from '../unit/remoted.helpers.ts'

async function until<T>(f: () => T | Promise<T>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

const FAKE = resolve(import.meta.dirname, '../fixtures/for-agents/direct-claude.cjs')
const FIXTURE = resolve(import.meta.dirname, '../fixtures/direct-log/claude.jsonl')
const SESSION = '0d1ec7a0-0000-4000-8000-000000000001'
const OFF = ['web-bridge', 'browser']

interface Ev { ext: string; name: string; payload?: any }

describe('the Direto end to end', () => {
  const home = benchHome('tether-direct-')
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const shim = join(home, 'shim')
  const cfg = join(home, 'claude-cfg')
  const work = join(home, 'obra')
  const transcript = join(cfg, 'projects', encodeProjectDir(work), `${SESSION}.jsonl`)
  const logs: string[] = []
  const events: Ev[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let procHost: ProcHost | undefined
  let door: DoorHost | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let slotId = ''

  const ask = async (c: DaemonClient, name: string, args: Record<string, unknown>): Promise<any> =>
    (await c.request({ t: 'ext-request', ext: 'for-agents', name, args })).result
  const fed = (): { id: string; kind: string; text: string }[] => events.filter((e) => e.ext === 'for-agents' && e.name === 'direct.events').flatMap((e) => e.payload.events)

  before(async () => {
    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    mkdirSync(shim, { recursive: true })
    mkdirSync(work, { recursive: true })
    mkdirSync(join(cfg, 'projects', encodeProjectDir(work)), { recursive: true })
    copyFileSync(FIXTURE, transcript)
    // `claude` on the PATH is the fake: the real adapter resolves it and starts it in a real pane.
    if (process.platform === 'win32') writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${FAKE}" %*\r\n`)
    else writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    saved[pathKey] = process.env[pathKey]
    process.env[pathKey] = `${shim}${process.platform === 'win32' ? ';' : ':'}${process.env[pathKey] ?? ''}`
    // The daemon looks the transcript up under this folder; the fake gets its own path and session by its own variables.
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: cfg, DIRECTFAKE_TRANSCRIPT: transcript, DIRECTFAKE_SESSION: SESSION })
    mkdirSync(procHome, { recursive: true })
    procHost = new ProcHost({ home: procHome, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF })
    extHost.activate()
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false,
      transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, connectProcHost: () => HostClient.open(hostPipe, 5_000, { home: procHome }),
    })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    app.on('ext-event', (e) => events.push(e as Ev))
    slotId = (await cli.request({ t: 'create', kind: 'claude', cwd: work, name: 'direto', start: true })).slot!.slotId
    await app.request({ t: 'attach', slotId, cols: 100, rows: 30 })
    await until(async () => {
      const s = ((await cli.request({ t: 'list' })).slots ?? []).find((x) => x.slotId === slotId)
      return s?.status === 'running' && s.binding?.sessionId === SESSION
    }, 45_000, `the fake claude running with its session\n${logs.slice(-30).join('\n')}`)
  })

  after(async () => {
    try {
      const slots = (await cli.request({ t: 'list' })).slots ?? []
      await Promise.all(slots.filter((x) => x.pid).map((x) => cli.request({ t: 'stop', slotId: x.slotId }).catch(() => undefined)))
      for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250)))
        if (((await cli.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every((x) => !x.pid)) break
    } catch { /* tetherd gone */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    await procHost?.close()
    for (const k of ['CLAUDE_CONFIG_DIR', 'DIRECTFAKE_TRANSCRIPT', 'DIRECTFAKE_SESSION']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('open, read a page, an appended line on the feed, send, no-request on answer', async () => {
    // Only the person's app.
    await assert.rejects(ask(cli, 'direct.read', { slot: slotId }), (e: { code?: string }) => e.code === 'app-only')

    const opened = await ask(app, 'direct.open', { slot: slotId })
    assert.deepEqual(opened, { readers: 1, degraded: false, found: true })

    const page = await ask(app, 'direct.read', { slot: slotId, limit: 5 })
    assert.equal(page.degraded, false)
    assert.equal(page.events.length, 5)
    assert.ok(typeof page.cursor === 'string', 'a cursor to read further back')
    const older = await ask(app, 'direct.read', { slot: slotId, cursor: page.cursor, limit: 5 })
    assert.ok(older.events.length > 0)
    assert.equal(older.events.some((e: { id: string }) => page.events.some((p: { id: string }) => p.id === e.id)), false, 'the older page repeats nothing')

    // A line appended to the transcript reaches the feed.
    appendFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'e2e-a1', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'resposta acrescentada' }] } }) + '\n')
    await until(() => fed().some((e) => e.kind === 'agent' && e.text === 'resposta acrescentada'), 15_000, `the appended line on the feed\n${JSON.stringify(events)}`)

    // The card as the Claude conductor reads the fake's screen: idle, nothing asked.
    const card = await ask(app, 'direct.card', { slot: slotId })
    assert.equal(card.state, 'idle', JSON.stringify(card))

    // Text sent: typed into the box, submitted, written by the fake to the transcript, back on the feed as the person's.
    const sent = await ask(app, 'direct.send', { slot: slotId, text: 'olá do Direto' })
    assert.deepEqual(sent, { ok: true, proven: true }, `${JSON.stringify(sent)}\n${logs.slice(-20).join('\n')}`)
    await until(() => fed().some((e) => e.kind === 'me' && e.text === 'olá do Direto'), 15_000, `the sent text on the feed\n${JSON.stringify(events.slice(-5))}`)

    // Nothing asked on the screen: the answer types nothing.
    assert.deepEqual(await ask(app, 'direct.answer', { slot: slotId, choice: 'yes', id: '00000000-1' }), { ok: false, reason: 'no-request' })

    assert.deepEqual(await ask(app, 'direct.close', { slot: slotId }), { readers: 0 })
    const before = fed().length
    appendFileSync(transcript, JSON.stringify({ type: 'assistant', uuid: 'e2e-a2', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'ninguém lê' }] } }) + '\n')
    await new Promise((r) => setTimeout(r, 800))
    assert.equal(fed().length, before, 'a closed Direto sends nothing')
  })
})
