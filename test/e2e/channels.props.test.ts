// A member's own object in a channel (`channels props`), in a tetherd of its own (own home, pipe and pane host), with no app and no
// LLM: two fake `claude` panes (test/fixtures/channels/agent-live.cjs) and a being share a room. Each one reads only its own; the
// object comes with the message, inside and in the being's event; it is there after the daemon restarts; a call with no proven
// identity is refused; it goes with who leaves and stays while the channel is closed.
// The same house shows the identity and the card: the person speaks (the app's request, no window) and the being knows who she is.
// Run alone: node --test test/e2e/channels.props.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { pidAlive } from './daemon-driver.ts'

type BeingEvent = { id: string; from?: Record<string, unknown>; body?: string; data?: Record<string, string> }
type BeingLink = { start(): Promise<unknown>; stop(): void; call(name: string, args?: unknown): Promise<{ content?: { text?: string }[]; structuredContent?: any; isError?: boolean }> }
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as { BeingClient: new (o: Record<string, unknown>) => BeingLink; fileCursorStore(path: string): unknown }

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const AGENT = resolve(import.meta.dirname, '../fixtures/channels/agent-live.cjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until<T>(what: string, get: () => T | undefined | false | Promise<T | undefined | false>, ms = 45_000): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    const got = await get()
    if (got) return got
    if (Date.now() > end) assert.fail(`timed out: ${what}`)
  }
}

test('each member keeps its own object, gets it with the message, and finds it after a restart', { timeout: 240_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tether-ch-props-'))
  const [home, work, shim] = ['home', 'work', 'shim'].map((n) => { const d = join(root, n); mkdirSync(d); return d }) as [string, string, string]
  const tag = randomBytes(4).toString('hex')
  const win = process.platform === 'win32'
  const pipeOf = (n: string): string => (win ? `\\\\.\\pipe\\tether-props-${n}-${tag}` : join(home, `${n}.sock`))
  const [pipe, ptydPipe] = [pipeOf('d'), pipeOf('ptyd')]
  if (win) writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${AGENT}" %*\r\n`)
  else writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${AGENT}" "$@"\n`, { mode: 0o755 })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'for-agents'], channels: { moderatorName: 'Nina', card: { bio: 'dona da casa' } } } }))
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|TETHER_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  Object.assign(env, { [pathKey]: `${shim}${win ? ';' : ':'}${env[pathKey] ?? ''}`, TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: ptydPipe, TETHER_USER_DIR: join(root, 'user') })

  const { being, keyPath } = await new BeingRegistry(home, () => {}).add('Voo')
  const seen = new Set<number>()
  let daemon!: DaemonClient
  let link: BeingLink | undefined
  const up = async (): Promise<void> => {
    daemon = await DaemonClient.connect({ home, pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 60_000 })
    seen.add(daemon.hello.pid)
  }
  const bench = (slot: string, ext: string): string => join(home, 'bench', `${slot}.${ext}`)
  const lines = (slot: string, ext: string): any[] => (existsSync(bench(slot, ext)) ? readFileSync(bench(slot, ext), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const pane = async (name: string): Promise<string> => {
    const cwd = join(work, name)
    mkdirSync(cwd)
    const slot = (await daemon.request({ t: 'create', kind: 'claude', cwd, name, start: true })).slot!.slotId
    await until(`${name} up`, () => existsSync(bench(slot, 'ready')))
    return slot
  }
  let n = 0
  const command = async (slot: string, c: Record<string, unknown>): Promise<any> => {
    const id = ++n
    appendFileSync(bench(slot, 'cmd.jsonl'), `${JSON.stringify({ id, ...c })}\n`)
    return until(`command ${id}`, () => lines(slot, 'out.jsonl').find((o) => o.id === id))
  }
  const cli = async (slot: string, ...argv: string[]): Promise<any> => { const o = await command(slot, { via: 'cli', argv }); return JSON.parse(o.status === 0 ? o.stdout : o.stderr) }
  const mcp = async (slot: string, verb: string, args: unknown): Promise<any> => { const o = await command(slot, { via: 'mcp', tool: `channels_${verb}`, arguments: args }); assert.ok(o.result?.content, JSON.stringify(o)); return JSON.parse(o.result.content.at(-1).text) }
  const heard = (slot: string, body: string): Promise<Record<string, string>> =>
    until(`${slot} hears ${body}`, () => lines(slot, 'chan.jsonl').find((m) => m.params?.content === body)?.params.meta)
  const events: BeingEvent[] = []
  const asBeing = async (id: string, input: unknown): Promise<any> => { const r = await link!.call('run', { id, input }); return r.isError ? { refused: r.content?.map((c) => c.text).join('') } : r.structuredContent.output.data }
  const beingHears = (body: string): Promise<BeingEvent> => until(`the being hears ${body}`, () => events.find((e) => e.body?.startsWith(body)))
  const linkUp = async (): Promise<void> => {
    link = new BeingClient({ endpointFile: join(home, 'beings', 'endpoint.json'), keyFile: keyPath, cursorStore: fileCursorStore(join(home, 'being-cursor')), onEvent: async (e: BeingEvent) => { events.push(e) }, onGap: async () => {}, onReplaced: () => {}, onState: () => {} })
    await Promise.race([link.start(), sleep(30_000).then(() => assert.fail('the being did not connect'))])
  }

  try {
    await up()
    const [A, B] = await Promise.all([pane('ana'), pane('bia')]) as [string, string]
    await linkUp()
    const room: string = (await cli(A, 'create', 'mesa')).channel.id
    await cli(A, 'join', 'mesa', B)
    await cli(A, 'join', 'mesa', being.id)

    // ---- each one its own: the CLI, the MCP tool, the being's function ----
    const ofA = { session: 'sess-ana', turn: 3, open: true, none: null }
    const ofB = { note: 'a [1]  <b> "c" \n ç' }
    const ofBeing = { session: '0b9f6f0e-6f1e-4c55-9d5e-3d1f3f5f0a11' }
    assert.deepEqual((await cli(A, 'props', 'mesa')).props, {}, 'nothing kept yet')
    assert.deepEqual(await cli(A, 'props', 'mesa', '--set', JSON.stringify(ofA)), { channel: { id: room, name: 'mesa' }, props: ofA })
    assert.deepEqual((await mcp(B, 'props', { canal: 'mesa', set: ofB })).props, ofB)
    assert.deepEqual((await asBeing('channels.props', { canal: 'mesa', set: ofBeing })).props, ofBeing)
    const all = async (): Promise<unknown[]> => [(await cli(A, 'props', 'mesa')).props, (await cli(B, 'props', 'mesa')).props, (await asBeing('channels.props', { canal: 'mesa' })).props]
    assert.deepEqual(await all(), [ofA, ofB, ofBeing])
    t.diagnostic('each one reads only its own')

    // ---- it comes with the message, each one with its own ----
    await cli(A, 'say', 'mesa', 'primeira')
    assert.deepEqual(JSON.parse((await heard(B, 'primeira')).props!), ofB)
    const event = await beingHears('primeira')
    assert.deepEqual(JSON.parse(event.data!.props!), ofBeing)
    await cli(B, 'say', 'mesa', 'segunda')
    assert.deepEqual(JSON.parse((await heard(A, 'segunda')).props!), ofA)
    t.diagnostic(`it comes with the message: ${JSON.stringify(event)}`)

    // ---- the person is a user as they are: her identity comes with what she says, and each one has a card ----
    const person = await DaemonClient.connect({ home, pipe, client: 'app', mainPath: MAIN, env })
    try { await person.request({ t: 'ext-request', ext: 'channels', name: 'say', args: { channel: room, text: 'bom dia' } } as never) } finally { person.close() }
    const nina = { type: 'human', id: userInfo().username, name: 'Nina' }
    const spoken = await beingHears('bom dia')
    assert.deepEqual(spoken.from, { id: 'user', name: 'Nina', role: 'moderator', identity: nina })
    const line = (await asBeing('channels.read', { canal: 'mesa' })).lines.find((l: any) => l.body === 'bom dia')
    assert.deepEqual(line.from.identity, nina)
    assert.deepEqual(await asBeing('channels.card', { canal: 'mesa', user: line.from.id }), { channel: { id: room, name: 'mesa' }, identity: nina, card: { bio: 'dona da casa' } })
    assert.deepEqual((await cli(A, 'card', 'mesa', '--set', '{"bio":"testa"}')).identity, { type: 'agent', id: A, name: 'ana' })
    assert.deepEqual((await asBeing('channels.card', { canal: 'mesa', user: A })).card, { bio: 'testa' })
    const forged = (await daemon.request({ t: 'verb', ns: 'channels', name: 'card', args: { canal: 'mesa', set: { bio: 'x' } }, slotId: A } as never) as any).verb
    assert.equal(forged.data.error, 'unproven')
    t.diagnostic(`event: ${JSON.stringify(spoken)}`)
    t.diagnostic(`line: ${JSON.stringify(line)}`)

    // ---- nobody else sees it ----
    const members = JSON.stringify(await cli(B, 'members', 'mesa')) + JSON.stringify(await cli(B, 'read', 'mesa')) + JSON.stringify(await cli(B, 'list')) + readFileSync(join(home, 'channels', 'index.json'), 'utf8')
    for (const secret of [ofA.session, ofBeing.session]) assert.ok(!members.includes(secret), 'not in members, read, list nor the index')

    // ---- refusals ----
    const verb = async (extra: object, args: object = {}): Promise<any> => (await daemon.request({ t: 'verb', ns: 'channels', name: 'props', args: { canal: 'mesa', ...args }, slotId: A, ...extra } as never) as any).verb
    for (const extra of [{}, { key: 'wrong' }]) for (const args of [{}, { set: { session: 'x' } }]) {
      const r = await verb(extra, args)
      assert.equal(r.data.error, 'unproven')
      assert.ok(!JSON.stringify(r).includes(ofA.session))
    }
    const big = await cli(A, 'props', 'mesa', '--set', JSON.stringify({ x: 'y'.repeat(600) }))
    assert.deepEqual([big.error, big.bytes, big.max], ['props-too-large', 608, 512])
    assert.equal((await cli(A, 'props', 'mesa', '--set', '{"x":[1]}')).error, 'bad-request')
    const foreign = (await cli(A, 'create', 'outra')).channel.id
    assert.equal((await cli(B, 'props', foreign)).error, 'not-member')
    assert.deepEqual(await all(), [ofA, ofB, ofBeing], 'a refusal wrote nothing')
    t.diagnostic('no identity: unproven; too large: props-too-large')

    // ---- a restart ----
    link!.stop()
    await Promise.all([A, B].map((slotId) => daemon.request({ t: 'stop', slotId })))
    await until('the panes gone', async () => ((await daemon.request({ t: 'list' })).slots ?? []).every((s) => !s.pid))
    // The fake agent reads its commands from the start of the file: a new process gets a new file.
    for (const slot of [A, B]) for (const ext of ['cmd.jsonl', 'ready']) rmSync(bench(slot, ext))
    const was = daemon.hello.pid
    await daemon.request({ t: 'shutdown' }).catch(() => undefined)
    daemon.close()
    await until('the daemon gone', () => !pidAlive(was))
    await up()
    assert.notEqual(daemon.hello.pid, was)
    for (const slotId of [A, B]) await daemon.request({ t: 'start', slotId, choice: 'new' })
    for (const slot of [A, B]) await until(`${slot} back`, () => existsSync(bench(slot, 'ready')))
    await linkUp()
    assert.deepEqual(await all(), [ofA, ofB, ofBeing])
    assert.deepEqual((await cli(A, 'card', 'mesa')).card, { bio: 'testa' })
    await cli(A, 'say', 'mesa', 'depois')
    assert.deepEqual(JSON.parse((await beingHears('depois')).data!.props!), ofBeing)
    t.diagnostic(`it survived the restart (pid ${was} -> ${daemon.hello.pid})`)

    // ---- closed keeps, leaving drops, {} clears ----
    await cli(A, 'close', 'mesa')
    assert.deepEqual(await all(), [ofA, ofB, ofBeing])
    await cli(A, 'reopen', 'mesa')
    assert.deepEqual(await all(), [ofA, ofB, ofBeing])
    await cli(B, 'leave', 'mesa')
    assert.ok(!readFileSync(join(home, 'channels', room, 'props.json'), 'utf8').includes(B), 'gone from the disk')
    await cli(B, 'join', 'mesa')
    await cli(A, 'props', 'mesa', '--set', '{}')
    assert.deepEqual(await all(), [{}, {}, ofBeing])
  } finally {
    link?.stop()
    for (const s of (await daemon.request({ t: 'list' }).catch(() => undefined))?.slots ?? []) if (s.pid) { seen.add(s.pid); await daemon.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
    await daemon.request({ t: 'shutdown' }).catch(() => undefined)
    daemon.close()
    const host = await HostClient.ping(ptydPipe, home).catch(() => undefined)
    if (host) seen.add(host.pid)
    for (const end = Date.now() + 10_000; [...seen].some(pidAlive) && Date.now() < end; await sleep(200));
    for (const pid of seen) if (pidAlive(pid)) { const owned = await claim(pid, { what: 'channels props process' }).catch(() => undefined); if (owned) await killOwned(owned, { tree: true }) }
    for (let i = 0; i < 5; i++) { try { rmSync(root, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
