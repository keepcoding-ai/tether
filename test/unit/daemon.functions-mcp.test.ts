// The lean MCP entry end to end: a real tetherd on a test home and pipe, a fake CallerSource, a client that knows only
// find, describe and run over HTTP on localhost, and an app that offers functions over the pipe.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { FunctionInfo } from '../../app/shared/functions.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { CallerRoutes, CallerSource, FunctionCaller } from '../../src/daemon/functions/caller.ts'
import { PROCESS_ASKS } from '../../src/daemon/functions/processes.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const KEY = 'bench-key'
/** Grants one caller, `ana`, when the entry opens. */
class FakeSource implements CallerSource {
  url = ''
  routes: CallerRoutes | undefined
  who: FunctionCaller | undefined = { verb: { slotId: 'ana', state: { slotId: 'ana' } as SlotState, via: 'mcp', proven: true }, by: { as: 'ana' } }
  open(routes: CallerRoutes): void { this.routes = routes; this.url = routes.grant('ana', KEY) }
  callerOf(id: string): FunctionCaller | undefined { return id === 'ana' ? this.who : undefined }
}

const offered = (id: string, over: Partial<FunctionInfo> = {}): FunctionInfo => ({
  id, title: 'Renomear a guia', description: 'Give a pane a name. Longer text.', host: 'window', scope: 'desk',
  input: { type: 'object', properties: { name: { type: 'string', description: 'x'.repeat(600) } }, required: ['name'] }, output: {}, ...over,
})

describe('the lean MCP entry', () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  const source = new FakeSource()
  const door = new DoorHost({ log: () => {} })
  let host: ProcHost
  let daemon: Daemon
  let app: DaemonClient
  let session: string | undefined
  let seq = 0

  async function rpc(method: string, params: unknown = {}, key = KEY) {
    const r = await fetch(source.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${key}`, ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
    })
    const text = await r.text()
    return { status: r.status, session: r.headers.get('mcp-session-id') ?? undefined, body: text ? JSON.parse(text) as Record<string, any> : undefined }
  }
  const tool = async (name: string, args: Record<string, unknown>) => (await rpc('tools/call', { name, arguments: args })).body!.result as Record<string, any>

  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, door, callerSource: source, connectProcHost: () => HostClient.open(hostPipe) })
    app = await DaemonClient.open(daemon.pipe, 'app', { home })
    session = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).session
  })
  after(async () => { app?.close(); await daemon?.close(); await host?.close(); await removeHome(home) })

  test('three tools, on localhost, behind the key', async () => {
    assert.match(source.url, /^http:\/\/localhost:\d+\/mcp\/ana$/)
    assert.deepEqual((await rpc('tools/list')).body!.result.tools.map((t: { name: string }) => t.name), ['find', 'describe', 'run'])
    assert.equal((await rpc('tools/list', {}, 'wrong')).status, 401)
    assert.equal((await rpc('tools/call', { name: 'other' })).body!.error.code, -32602)
  })

  test('find, describe and run a function of the app; an offer of 500 fits the pipe', async () => {
    app.on('function-call', (c) => { void app.request({ t: 'function-result', call: c.call, ok: true, output: { renamed: c.input.name } }).catch(() => {}) })
    const reply = await app.request({ t: 'functions-offer', host: 'window', functions: [offered('command.pane.rename'), ...Array.from({ length: 500 }, (_, i) => offered(`setting.k${i}`, { title: 'Chave' }))] })
    assert.equal(reply.refused, undefined)
    const found = (await tool('find', { query: '> renomear guia' })).structuredContent
    assert.deepEqual(found, { functions: [{ id: 'command.pane.rename', title: 'Renomear a guia', line: 'Give a pane a name.' }], total: 1 })
    assert.deepEqual((await tool('describe', { id: 'command.pane.rename' })).structuredContent, offered('command.pane.rename'))
    const bad = await tool('run', { id: 'command.pane.rename', input: {} })
    assert.equal(bad.isError, true)
    assert.deepEqual(bad.structuredContent.fields, [{ path: 'name', problem: 'missing', expected: 'string' }])
    assert.match(bad.content[0].text, /name: missing; expected string[\s\S]*describe/)
    assert.deepEqual((await tool('run', { id: 'command.pane.rename', input: { name: 'oi' } })).structuredContent, { ok: true, output: { renamed: 'oi' } })
    app.close()
    let gone: Record<string, any>
    do gone = await tool('run', { id: 'command.pane.rename', input: { name: 'oi' } }); while (gone.structuredContent.code === 'app-gone')
    assert.equal(gone.structuredContent.code, 'no-app')
  })

  test('#, @ and ! say they are not connected; a value in the wrong place of run is not repeated', async () => {
    for (const query of ['#1', '@ana', '!room']) {
      const r = await tool('find', { query })
      assert.deepEqual([r.isError, r.structuredContent.code], [true, 'not-connected'])
    }
    const r = await tool('run', { id: 'proc.start', input: 'TOKEN=abc123', abc123: 1 })
    assert.equal(r.isError, true)
    assert.ok(!JSON.stringify(r).includes('abc123'))
  })

  test('processes: every act is a function, and the caller signs what it does, as an agent', async () => {
    for (const t of PROCESS_ASKS) assert.ok(door.functions.get(t.replace('-', '.')), t)
    assert.equal(door.functions.get('proc.reserved'), undefined)
    const run = async (id: string, input: Record<string, unknown> = {}) => (await tool('run', { id, input })).structuredContent
    const started = await run('proc.start', { name: 'web', recipe: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: home, env: { API_TOKEN: 'abc123', PLAIN: 'visible-value' } } })
    assert.equal(started.output?.process.status, 'running', JSON.stringify(started))
    const infoOf = await run('proc.info', { name: 'web' })
    assert.deepEqual([infoOf.output.process.startedBy.label, infoOf.output.process.card.recipeBy], ['ana', 'agent'])
    assert.ok(!JSON.stringify([started, infoOf]).match(/abc123|visible-value/))
    assert.equal((await run('proc.use', { name: 'web', purpose: 'teste' })).output.process.usedBy[0].purpose, 'teste')
    assert.equal((await run('proc.release', { name: 'web' })).output.released, true)
    assert.deepEqual((await run('proc.list')).output.processes.map((p: { name: string }) => p.name), ['web'])
    assert.equal((await run('proc.forget', { name: 'web' })).code, 'proc-not-stopped')
    assert.equal((await run('proc.stop', { name: 'web', reason: 'fim' })).output.process.status, 'stopped')
    assert.deepEqual(await run('proc.forget', { name: 'web' }), { ok: true, output: {} })
    assert.ok((await run('proc.memory')).output.totalMB > 0)
    assert.equal((await run('proc.info', { name: 'web' })).code, 'unknown-proc')
  })

  test('a caller the source no longer knows runs nothing; revoked, its key stops', async () => {
    const was = source.who
    source.who = undefined
    assert.equal((await tool('find', { query: '' })).structuredContent.code, 'unknown-caller')
    source.who = was
    source.routes!.revoke('ana')
    assert.equal((await rpc('tools/list')).status, 401)
  })
})
