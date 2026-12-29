// RR3 gate B-8: tetherd checks the reach of the `remote` client itself, by the tables the portal sends by
// (src/remoted/reach.ts). Proved on a bench tetherd with a portal credential of its own (never the person's tether):
// - an ext-request of a pair outside the reach is refused (`door-denied`), the handler never runs, the pipe stays up;
// - every pair of the reach passes and reaches its handler as `remote`;
// - every type PIPE_REACH marks `never` is refused to that client (a request with `door-denied`, a keystroke dropped), and
//   so is an `input` into a slot the connection does not observe (RR6 6.2; the observed case is in daemon.observe);
// - `cli` and `app` keep the whole pipe;
// - the log line of a refusal names the type alone, never the extension, the name nor the arguments;
// - parity: the portal's own sender (pipeReads) through a real `remote` connection is never refused by tetherd.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { desksPath } from '../../src/daemon/door/desks.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { setPortalCredential } from '../../src/daemon/handshake.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { EXT_READS, EXT_WRITES, PIPE_REACH, REMOTE_EXT_PAIRS, type ExtReadOp, type ExtWriteOp, type PipeType } from '../../src/remoted/gate.ts'
import { pipeReads, type ExtRequestFn } from '../../src/remoted/reads.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { ActError, pipeActs } from '../../src/remoted/acts.ts'
import { manageArgs, type ManageOp } from '../../src/remote/manage.ts'
import { opByName } from '../../src/remote/index.ts'
import { removeHome, uniquePipe } from './daemon.helpers.ts'
import { benchHome, until } from './remoted.helpers.ts'

const MARKER = `canary${randomBytes(8).toString('hex')}`
const denied = (e: unknown): boolean => e instanceof DaemonError && e.code === 'door-denied'

/** The handlers of two bench extensions: the reads of the reach and writes beside them, each recording who called. */
const HANDLERS: Record<string, readonly string[]> = {
  // The reads, the person's speech and her managing a channel (RR5) of the reach, and beside them what stays outside it.
  channels: ['list', 'pins', 'round', 'reserve', 'edit', 'pin', 'unpin', 'quiet', 'marks', 'history', 'say', 'react', 'vote', 'poll', 'seen', 'create', 'join', 'remove', 'mute', 'unmute', 'close', 'reopen', 'rename', 'give', 'poll-close', 'star', 'leave', 'members', 'asks'],
  // RR5 5.1: `act` is the bridge of the app's gestures; RR5 5.3: the choices and the creation of "+ Novo".
  regency: ['tree.read', 'tree.publish', 'act', 'act.take', 'create.options', 'create', 'shot'],
  // RR6 6.4: an agent's last answer, one read beside the verbs of the same extension, which stay outside the reach.
  // The agent's last answer, and the Direto from afar (the reads, then the person's text and her answer).
  'for-agents': ['last-answer', 'direct.open', 'direct.close', 'direct.read', 'direct.card', 'direct.send', 'direct.answer', 'direct.reply', 'direct.interrupt', 'direct.controls', 'direct.control'],
  // The Soul's conversation in a tab: joined, read and answered from afar; started, reopened and closed on the PC.
  soul: ['chat.open', 'chat.read', 'chat.send', 'chat.answer', 'chat.interrupt', 'chat.resume', 'chat.close'],
  // Issues, boards and efforts from afar (tether de bolso, item 5): the reads and the person's acts of the reach, and beside
  // them the requests that create, remove, take or give a path, or hold the screen, which stay outside it.
  issues: ['list', 'read', 'activity', 'set', 'resolve', 'approve', 'return', 'close', 'reopen', 'create', 'attach', 'detach', 'path', 'workflow', 'desk', 'suspend', 'hibernate',
    'desk-owners', 'channel', 'item', 'ask', 'block', 'discuss', 'seen', 'vision-seen', 'vision-restore', 'resume'],
  boards: ['list', 'read', 'issues', 'more', 'create', 'remove', 'set', 'act', 'hand', 'watch', 'folders', 'unwatch', 'handstate', 'choice'],
  efforts: ['list', 'read', 'activity', 'answer', 'create', 'write', 'owner', 'attach', 'path', 'code_probe', 'label',
    'labels', 'code_many', 'ask', 'note', 'set', 'close', 'reopen', 'tag', 'check', 'unanswer', 'edit_decision'],
  // The notes open in a pane (tether de bolso, item 6): list, read and write by pane; `saved` is the app's alone.
  note: ['list', 'read', 'write', 'saved'],
}
const NEVER = Object.entries(PIPE_REACH).filter(([, r]) => r === 'never').map(([t]) => t as PipeType)
const KEYSTROKES: readonly PipeType[] = ['input', 'typed']

describe('tetherd: the reach of the remote client (B-8)', () => {
  const home = benchHome('tether-remote-reach-')
  const pipe = uniquePipe(home)
  const cred = randomBytes(32)
  const logs: string[] = []
  const calls: { ext: string; name: string; client: string | undefined }[] = []
  let daemon: Daemon
  let host: DaemonExtensionHost
  let remote: DaemonClient
  let doorRef: DoorHost

  before(async () => {
    const door = new DoorHost({ log: () => {} })
    doorRef = door
    const extensions = Object.entries(HANDLERS).map(([id, names]) => ({
      manifest: { id, version: '0.0.0', displayName: id, description: id, hosts: ['daemon'] },
      activate: (api: { requests: { handle: (name: string, fn: (args: unknown, ctx: { client?: string }) => unknown) => unknown } }) => {
        for (const name of names) api.requests.handle(name, (_args, ctx) => { calls.push({ ext: id, name, client: ctx.client }); return { ext: id, name } })
        return []
      },
    }))
    host = new DaemonExtensionHost({ home, log: () => {}, door, extensions: extensions as never, enabled: ['regency', 'issues', 'boards', 'efforts'] })
    host.activate()
    // What an agent tells or asks the person, and her answer: the core's own two requests (src/daemon/ask.ts), here with the bench's handlers.
    const core = (door as unknown as { extRequests: { register(ext: string, name: string, handler: (args: unknown, ctx: { client?: string }) => unknown): unknown } }).extRequests
    for (const name of ['ask:items', 'ask:answer']) core.register('core', name, (_args, ctx) => { calls.push({ ext: 'core', name, client: ctx.client }); return { ext: 'core', name } })
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m) })
    host.emitStarted()
    setPortalCredential(home, cred)
    remote = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
  })
  after(async () => { remote?.close(); setPortalCredential(home, undefined); host?.dispose(); await daemon?.close(); await removeHome(home) })

  test('the connection is the portal: tetherd took it as remote', async () => {
    const hello = await remote.request({ t: 'list' })
    assert.ok(Array.isArray(hello.slots))
    calls.length = 0
    await remote.request({ t: 'ext-request', ext: 'regency', name: 'tree.read' })
    assert.deepEqual(calls, [{ ext: 'regency', name: 'tree.read', client: 'remote' }])
  })

  test('a pair outside the reach is refused, its handler never runs, and the pipe stays up', async () => {
    calls.length = 0
    const from = logs.length
    for (const [ext, name] of [['channels', 'leave'], ['channels', 'reserve'], ['regency', 'act.take'], ['regency', 'tree.publish'], ['remote', 'device.revoke'], [MARKER, MARKER], ['channels', 7], [undefined, 'marks'], ['channels', '__proto__']] as const)
      await assert.rejects(remote.request({ t: 'ext-request', ext, name, args: { text: MARKER } } as never), denied, `${String(ext)} ${String(name)}`)
    assert.deepEqual(calls, [], 'no handler ran')
    assert.ok(Array.isArray((await remote.request({ t: 'list' })).slots), 'the same connection still answers')
    const lines = logs.slice(from)
    assert.equal(lines.filter((l) => l === 'remote client: an ext-request outside its reach refused').length, 9, lines.join('\n'))
    assert.equal(lines.some((l) => l.includes(MARKER) || /leave|reserve|act\.take|tree\.publish|device\.revoke/.test(l)), false, 'the log names no extension, request nor argument')
  })

  test("RR6 6.4 canaries: a process's record is read only; its two messages carry a name and nothing else, and no write type opens", async () => {
    const from = logs.length
    // By name alone they reach tetherd, which answers for the process (it knows none of this name): never `door-denied`.
    await assert.rejects(remote.request({ t: 'proc-attach', name: 'nada' } as never), (e: unknown) => e instanceof DaemonError && e.code === 'unknown-proc')
    await remote.request({ t: 'proc-detach', name: 'nada' } as never)
    let refused = 0
    for (const m of [
      { t: 'proc-attach', name: 'nada', by: { kind: 'agent' } }, { t: 'proc-attach', name: 'nada', observe: true }, { t: 'proc-attach' },
      { t: 'proc-attach', name: '../nada' }, { t: 'proc-attach', name: 'Nada' }, { t: 'proc-attach', name: 7 }, { t: 'proc-attach', name: 'x'.repeat(65) },
      { t: 'proc-detach', name: 'nada', force: true }, { t: 'proc-detach' },
    ]) { await assert.rejects(remote.request(m as never), denied, JSON.stringify(m)); refused++ }
    // Nothing writes to a process, and no other process message is of the reach.
    for (const t of ['proc-adopt', 'proc-ports', 'proc-seen', 'proc-host', 'proc-host-stop']) await assert.rejects(remote.request({ t, name: 'nada' } as never), denied, t)
    const lines = logs.slice(from)
    assert.equal(lines.filter((l) => l === 'remote client: a proc-attach outside its reach refused' || l === 'remote client: a proc-detach outside its reach refused').length, refused, lines.join('\n'))
    assert.ok(Array.isArray((await remote.request({ t: 'list' })).slots), 'the pipe stays up')
  })

  test('RR4 B-1: a second hello never relabels the portal; it is refused and logged, and the reach still holds', async () => {
    const from = logs.length
    calls.length = 0
    for (const client of ['app', 'cli', 'remote'] as const)
      await assert.rejects(remote.request({ t: 'hello', v: 3, client } as never), (e: unknown) => e instanceof DaemonError && e.code === 'bad-request', client)
    await assert.rejects(remote.request({ t: 'ext-request', ext: 'channels', name: 'leave', args: { name: MARKER } }), denied, 'still remote after the hellos')
    await assert.rejects(remote.request({ t: 'shutdown' } as never), denied, 'a never type is still refused')
    assert.deepEqual(calls, [], 'no handler ran')
    await remote.request({ t: 'ext-request', ext: 'regency', name: 'tree.read' })
    assert.deepEqual(calls, [{ ext: 'regency', name: 'tree.read', client: 'remote' }], 'the connection is still the portal')
    assert.equal(logs.slice(from).filter((l) => l === 'client refused: a second hello (remote)').length, 3, logs.slice(from).join('\n'))
    const app = await DaemonClient.open(pipe, 'app', { home })
    await assert.rejects(app.request({ t: 'hello', v: 3, client: 'remote' } as never), (e: unknown) => e instanceof DaemonError && e.code === 'bad-request', 'nor does an app relabel')
    app.close()
  })

  test("a user's card: read by its id, never written, and nothing else in the message", async () => {
    const mine = await remote.request({ t: 'user-card' }) as unknown as { user: { type: string }; card: object }
    assert.deepEqual([mine.user.type, mine.card], ['human', {}])
    await assert.rejects(remote.request({ t: 'user-card', user: 'ninguem' }), (e: unknown) => e instanceof DaemonError && e.code === 'bad-request')
    for (const m of [{ t: 'user-card-set', card: { bio: MARKER } }, { t: 'user-card', card: {} }, { t: 'user-card', user: 7 }])
      await assert.rejects(remote.request(m as never), denied, JSON.stringify(m))
    assert.deepEqual((await remote.request({ t: 'user-card' }) as unknown as { card: object }).card, {}, 'nothing was written')
  })

  test('every pair of the reach passes and reaches its handler as remote', async () => {
    calls.length = 0
    for (const p of REMOTE_EXT_PAIRS) assert.deepEqual((await remote.request({ t: 'ext-request', ext: p.ext, name: p.name, args: {} })).result, { ext: p.ext, name: p.name })
    assert.deepEqual(calls, REMOTE_EXT_PAIRS.map((p) => ({ ext: p.ext, name: p.name, client: 'remote' })))
  })

  test("every type PIPE_REACH marks `never` is refused to the remote client, a keystroke dropped; the pipe stays up", async () => {
    const from = logs.length
    const requests = NEVER.filter((t) => !KEYSTROKES.includes(t))
    assert.ok(requests.includes('shutdown') && requests.includes('verb') && requests.includes('create'))
    for (const t of requests)
      await assert.rejects(remote.request({ t, slotId: MARKER, name: MARKER } as never), denied, t)
    remote.input(MARKER, MARKER)
    remote.typed(MARKER, MARKER)
    await assert.rejects(remote.request({ t: `x-${MARKER}` } as never), denied, 'a type the pipe does not know')
    await until(() => logs.slice(from).includes('remote client: a message of unknown type refused') || undefined, 5_000, 'the refusal of the unknown type')
    const lines = logs.slice(from)
    for (const t of NEVER) assert.ok(lines.includes(`remote client: ${t} refused`), `${t} logged`)
    // RR6 6.2: `input` has a path, but only into a slot this connection observes; into any other it is dropped and logged.
    assert.equal(NEVER.includes('input'), false)
    assert.ok(lines.includes('remote client: a input outside its reach refused'), 'the keys into a slot the portal does not observe were dropped')
    assert.equal(lines.some((l) => l.includes(MARKER)), false, 'the log carries no content of the message')
    assert.ok(Array.isArray((await remote.request({ t: 'list' })).slots), 'tetherd is up and the connection answers')
  })

  test('a device touches nothing of the desks: the map, the data kept on them, the intent and the size of a terminal stay as the app left them', async () => {
    const app = await DaemonClient.open(pipe, 'app', { home })
    const heard: unknown[] = []
    try {
      const { slotId } = (await app.request({ t: 'create', kind: 'shell', cwd: home, start: true })).slot!
      await app.request({ t: 'attach', slotId, cols: 120, rows: 30 })
      const map = { desks: [{ id: 'd1', name: 'Do PC', kind: 'queue', color: 'red', panes: [{ id: slotId, type: 'terminal' }, { id: 'n1', type: 'note' }] }], drawer: [] }
      await app.request({ t: 'desk-map', map } as never)
      await app.request({ t: 'object-set', ext: 'channels', kind: 'desk', objectId: 'd1', key: 'k', value: 'da mesa' })
      await app.request({ t: 'object-set', ext: 'channels', kind: 'pane', objectId: 'n1', key: 'k', value: 'da guia' })
      await doorRef.desks.flush()
      const size = async (): Promise<unknown> => { const r = await remote.request({ t: 'attach', slotId, observe: true }); await remote.request({ t: 'detach', slotId }); return [r.cols, r.rows] }
      const house = async (): Promise<unknown> => ({
        map: (await app.request({ t: 'desks-get' })).desks, disk: readFileSync(desksPath(home), 'utf8'), objects: (await app.request({ t: 'object-get', ext: 'channels' })).objects,
        want: (await app.request({ t: 'list' })).slots!.find((s) => s.slotId === slotId)!.want, size: await size(),
      })
      const before = await house() as { map: unknown; objects: unknown; size: unknown }
      assert.deepEqual([before.map, before.size], [map, [120, 30]])
      assert.match(JSON.stringify(before.objects), /da mesa.*da guia/)
      for (const event of ['desks', 'object'] as const) app.on(event as never, ((...a: unknown[]) => { heard.push(a) }) as never)

      // What a phone that opened its own layout would send: its one desk, its own size, its own wish for the agent.
      for (const m of [
        { t: 'desk-map', map: { desks: [{ id: 'desk-1', name: 'Do celular', kind: 'queue', panes: [] }], drawer: [] } }, { t: 'desk-map', map: { desks: [], drawer: [] } }, { t: 'object-get', ext: 'channels' }, { t: 'desks-get', ext: 'channels' },
        { t: 'resize', slotId, cols: 35, rows: 60 }, { t: 'set-want', slotId, want: 'stopped' }, { t: 'object-set', ext: 'channels', kind: 'desk', objectId: 'd1', key: 'k' },
        { t: 'attach', slotId }, { t: 'attach', slotId, cols: 35, rows: 60 }, { t: 'attach', slotId, observe: true, cols: 35, rows: 60 },
      ]) await assert.rejects(remote.request(m as never), denied, JSON.stringify(m))
      // The screen afar reads the desks (src/remote/afar/house.ts): the map as every client gets it.
      assert.deepEqual((await remote.request({ t: 'desks-get' })).desks, map)
      await doorRef.desks.flush()
      assert.deepEqual(await house(), before)
      assert.deepEqual(heard, [], 'and the app heard of no change')
    } finally { app.close() }
  })

  test('cli and app keep the whole pipe: the writes reach their handlers and a `never` type answers', async () => {
    for (const kind of ['cli', 'app'] as const) {
      const c = await DaemonClient.open(pipe, kind, { home })
      calls.length = 0
      await c.request({ t: 'ext-request', ext: 'channels', name: 'say', args: { text: 'x' } })
      await c.request({ t: 'ext-request', ext: 'regency', name: 'tree.publish' })
      assert.deepEqual(calls.map((x) => [x.name, x.client]), [['say', kind], ['tree.publish', kind]])
      assert.ok((await c.request({ t: 'perf' })).perf, `${kind}: perf`)
      assert.ok(Array.isArray((await c.request({ t: 'verb-list' })).verbs), `${kind}: verb-list`)
      await assert.rejects(c.request({ t: 'ext-request', ext: MARKER, name: MARKER }), (e: unknown) => e instanceof DaemonError && e.code === 'unknown-request', `${kind}: an unknown pair is unknown, not denied`)
      c.close()
    }
  })

  test("parity: the portal's own sender, through a real remote connection, is never refused by tetherd", async () => {
    const request: ExtRequestFn = async (b) => await remote.request(b)
    const reads = pipeReads(request)
    calls.length = 0
    for (const op of Object.keys(EXT_READS) as ExtReadOp[]) assert.deepEqual(await reads.read(op, {}), { ext: EXT_READS[op].ext, name: EXT_READS[op].name }, op)
    assert.deepEqual(calls.map((c) => c.client), Object.keys(EXT_READS).map(() => 'remote'))
    // The same for the portal's write path: every pair of EXT_WRITES reaches its handler as remote.
    const writes = pipeWrites(request)
    calls.length = 0
    for (const op of Object.keys(EXT_WRITES) as ExtWriteOp[]) assert.deepEqual(await writes.write(op, {}).answer, { ext: EXT_WRITES[op].ext, name: EXT_WRITES[op].name }, op)
    assert.deepEqual(calls.map((c) => [c.name, c.client]), Object.values(EXT_WRITES).map((p) => [p.name, 'remote']))
    // And the reach tetherd enforces is exactly what the portal's tables list: the reads, then the writes.
    assert.deepEqual(REMOTE_EXT_PAIRS, [...Object.values(EXT_READS), ...Object.values(EXT_WRITES)])
  })

  test('RR5 5.2 parity: every act the portal builds passes the reach; a target that does not exist is unknown, never denied', async () => {
    const acts = pipeActs(async (m) => await remote.request(m as never) as Record<string, unknown>)
    const bodies: Record<ManageOp, Record<string, unknown>> = {
      'agents.stop': { slotId: MARKER }, 'agents.start': { slotId: MARKER, choice: 'resume' }, 'agents.restart': { slotId: MARKER },
      'agents.rename': { slotId: MARKER, name: 'novo' }, 'agents.forget': { slotId: MARKER },
      'ronda.get': { slotId: MARKER }, 'ronda.set': { slotId: MARKER, interval: '10m', nudge: 'oi', criterion: '' }, 'ronda.off': { slotId: MARKER },
      'procs.list': {}, 'procs.info': { name: 'nada' }, 'procs.start': { name: 'nada' }, 'procs.stop': { name: 'nada', reason: 'r' },
      'procs.stop-force': { name: 'nada', reason: 'r' }, 'procs.restart': { name: 'nada' }, 'procs.restart-force': { name: 'nada', reason: 'r' },
      'procs.use': { name: 'nada', duration: '5m', purpose: 'p' }, 'procs.release': { name: 'nada' }, 'procs.forget': { name: 'nada' },
      'procs.forget-force': { name: 'nada', reason: 'r' },
    }
    const from = logs.length
    for (const [op, body] of Object.entries(bodies) as [ManageOp, Record<string, unknown>][]) {
      const a = manageArgs(op, body)
      assert.ok(typeof a !== 'string', op)
      const run = opByName(op)!.mutates ? acts.act(a.msg).answer : acts.read(a.msg)
      try {
        const reply = await run
        assert.ok(op === 'procs.list' || op === 'procs.release', `${op}: ${JSON.stringify(reply)}`)
      } catch (e) {
        assert.ok(e instanceof ActError && e.why === 'refused' && e.code !== 'door-denied' && e.code !== 'outside-reach', `${op}: ${String(e)}`)
        assert.ok(['unknown-slot', 'unknown-proc', 'proc-host'].includes(e.code!), `${op}: ${e.code}`)
      }
    }
    assert.equal(logs.slice(from).some((l) => l.startsWith('remote client:')), false, logs.slice(from).join('\n'))
  })

  test('RR5 5.2: an act with a field outside its rule is refused by tetherd itself (never by, a recipe, a wait, another why)', async () => {
    const from = logs.length
    for (const m of [
      { t: 'stop', slotId: MARKER, why: 'hibernate' }, { t: 'proc-stop', name: 'nada', by: { slotId: MARKER } }, { t: 'proc-forget', name: 'nada', waitMs: 10 },
      { t: 'proc-start', name: 'nada', recipe: { command: MARKER, args: [], cwd: '.' } }, { t: 'proc-start', name: 'nada', force: true },
      { t: 'ronda-off', slotId: MARKER, force: false }, { t: 'proc-use', name: 'nada', purpose: 'p', by: { as: MARKER } },
    ]) await assert.rejects(remote.request(m as never), denied, JSON.stringify(m))
    const lines = logs.slice(from)
    assert.equal(lines.filter((l) => /^remote client: a [\w-]+ outside its reach refused$/.test(l)).length, 7, lines.join('\n'))
    assert.equal(lines.some((l) => l.includes(MARKER)), false, 'the log names the type alone')
  })

  test('RR6 B-4: stop, restart and forget from the remote client answer with-user while the person types in the slot; free, they pass; other clients are not held', async () => {
    const app = await DaemonClient.open(pipe, 'app', { home })
    const realFree = doorRef.userFree
    try {
      const withUser = (e: unknown): boolean => e instanceof DaemonError && e.code === 'with-user'
      const first = (await app.request({ t: 'create', kind: 'shell', cwd: home })).slot!.slotId
      const second = (await app.request({ t: 'create', kind: 'shell', cwd: home })).slot!.slotId
      doorRef.userFree = (slotId: string): boolean => slotId !== first
      for (const m of [{ t: 'stop', slotId: first, why: 'end' }, { t: 'restart', slotId: first }, { t: 'forget', slotId: first }])
        await assert.rejects(remote.request(m as never), withUser, m.t)
      assert.ok(((await remote.request({ t: 'list' })).slots ?? []).some((s) => s.slotId === first), 'the slot is untouched')
      await app.request({ t: 'stop', slotId: first, why: 'end' }) // the app and the CLI are not held by this interlock
      await remote.request({ t: 'stop', slotId: second, why: 'end' })
      await remote.request({ t: 'forget', slotId: second })
      doorRef.userFree = (): boolean => true
      await remote.request({ t: 'forget', slotId: first })
    } finally { doorRef.userFree = realFree; app.close() }
  })
})
