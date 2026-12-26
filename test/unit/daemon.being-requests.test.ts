// Who may say who the beings are and how far each reaches: the person, through the pipe's `being-*` requests and `tether beings`.
// A real tetherd on a test home and pipe, with for-agents; an agent's pane, a pane that proves nothing and a shell of the person
// where a being typed are refused. No key in a reply, in what the CLI prints or in the log.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { terminalConductor } from '../../extensions/conductor-terminal/conductor.ts'
import { conductorRegistry } from '../../extensions/for-agents/conductor-api.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { manifest } from '../../extensions/for-agents/manifest.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { ASKER_RULES, askerRefusal } from '../../src/daemon/asker-guard.ts'
import type { PaneAsker } from '../../src/daemon/asker.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { beingRequests } from '../../src/daemon/beings/requests.ts'
import { DaemonClient, DaemonError, type RequestBody } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { PIPE_REACH } from '../../src/remoted/reach.ts'
import { removeHome, sleep, tempHome, uniquePipe } from './daemon.helpers.ts'

const BIN = resolve(import.meta.dirname, '../../bin/tether.mjs')
const ECHO = "process.stdin.on('data', (d) => process.stdout.write(d)); setInterval(() => {}, 1000)"

describe('the beings are the person\'s to register and to let reach', () => {
  const home = tempHome()
  const logs: string[] = []
  const said: string[] = []
  const clients: DaemonClient[] = []
  const envBefore: Record<string, string | undefined> = {}
  const conductor = conductorRegistry.get(terminalConductor.id) ? undefined : conductorRegistry.register(terminalConductor)
  let door: DoorHost
  let daemon: Daemon
  let person: DaemonClient

  const open = async (asker?: PaneAsker, kind: 'cli' | 'app' = 'cli'): Promise<DaemonClient> => {
    const c = await DaemonClient.open(daemon.pipe, kind, { home, ...(asker ? { asker } : {}) })
    clients.push(c)
    return c
  }
  /** 'ok', or the code of the refusal; what came back is kept, to look for a key in it. */
  const answer = (c: DaemonClient, body: RequestBody): Promise<string> =>
    c.request(body).then((r) => { said.push(JSON.stringify(r)); return 'ok' }, (e: unknown) => { said.push(String(e)); if (e instanceof DaemonError) return e.code; throw e })
  const cli = (asker: PaneAsker | undefined, ...args: string[]): Promise<{ code: number; out: string; err: string }> => {
    const env: NodeJS.ProcessEnv = { ...process.env, TETHER_HOME: home, TETHER_PIPE: daemon.pipe, ...(asker ? { TETHER_SLOT_ID: asker.slotId, TETHER_SLOT_KEY: asker.key } : {}) }
    delete env.NODE_TEST_CONTEXT
    return new Promise((done) => {
      const child = execFile(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (_e, out, err) => { said.push(out, err); done({ code: child.exitCode ?? -1, out, err }) })
    })
  }
  const pane = async (kind: 'soul' | 'shell'): Promise<string> => {
    const args = kind === 'shell' ? { args: [process.execPath, join(home, 'echo.cjs')] } : {}
    const id = (await person.request({ t: 'create', kind, cwd: home, start: true, ...args })).slot!.slotId
    for (let i = 0; i < 300 && (await person.request({ t: 'list' })).slots!.find((s) => s.slotId === id)?.status !== 'running'; i++) await sleep(50)
    return id
  }
  const identity = (slotId: string): PaneAsker => ({ slotId, key: door.slotKeys.issue(slotId) })
  const REQUESTS: RequestBody[] = [
    { t: 'being-list' }, { t: 'being-add', name: 'Intrusa', desks: 'all', house: 'yes' }, { t: 'being-reach', being: 'being-ana', desks: 'all' },
    { t: 'being-home', being: 'being-ana', home: null }, { t: 'being-renew', being: 'being-ana' }, { t: 'being-remove', being: 'being-ana' },
  ]

  before(async () => {
    const mine: Record<string, string> = { TETHER_HOME: home, TETHER_PIPE: uniquePipe(home) }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_SLOT_KEY', ...Object.keys(mine)]) { envBefore[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, mine)
    writeFileSync(join(home, 'echo.cjs'), ECHO)
    const log = (m: string): void => { logs.push(m) }
    const entry: ExtensionEntry<TetherDaemon> = { manifest, activate: (api) => wire(api).disposables }
    door = new DoorHost({ log, ask: true, beings: true })
    const host = new DaemonExtensionHost({ home, log, door, extensions: [entry], profileStore: { profiles: () => [] } })
    host.activate()
    daemon = await startDaemon({
      home, pipe: mine.TETHER_PIPE!, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, door, onSlot: host.emitSlot, log,
      adapters: { soul: { name: 'soul', plan: (input) => ({ command: process.execPath, args: [join(home, 'echo.cjs')], cwd: input.slot.cwd, env: process.env as Record<string, string> }), sessionExists: async () => 'unknown', title: async (b) => b.title } },
    })
    host.emitStarted()
    person = await open(undefined, 'app')
    await person.request({ t: 'being-add', name: 'Ana', desks: 'own', house: 'no' })
  })
  after(async () => {
    for (const c of clients) c.close()
    await daemon.close().catch(() => {})
    await door.mcp.close()
    conductor?.dispose()
    for (const [k, v] of Object.entries(envBefore)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await removeHome(home)
  })

  test('born total from this account; isolated from the portal and from any other kind of client', async () => {
    const elsewhere = tempHome()
    try {
      const registry = new BeingRegistry(elsewhere, () => {})
      const add = new Map(beingRequests({ registry: () => registry, home: () => elsewhere, log: () => {} })).get('being-add')!
      const born = async (client: string | undefined, name: string, more: object = {}) =>
        (await add({ t: 'being-add', id: 1, name, ...more }, { client, conn: 1 } as never) as { being: { reach: unknown } }).being.reach
      const total = { desks: 'all', house: 'yes' }
      const isolated = { desks: 'own', house: 'no' }
      assert.deepEqual(await born('cli', 'a'), total)
      assert.deepEqual(await born('app', 'b'), total)
      assert.deepEqual(await born('remote', 'c'), isolated)
      assert.deepEqual(await born('remote', 'd', { ...total, origin: 'local' }), isolated)
      assert.deepEqual(await born(undefined, 'e', { client: 'cli' }), isolated)
      assert.equal(PIPE_REACH['being-add'], 'never', 'the portal does not even send it')
    } finally {
      await removeHome(elsewhere)
    }
  })

  test('all of them are of the class person', () => {
    assert.deepEqual(Object.keys(ASKER_RULES).filter((t) => t.startsWith('being-')).sort(), REQUESTS.map((r) => r.t).sort())
    for (const r of REQUESTS) {
      assert.equal(askerRefusal({ who: 'agent', slotId: 'a' }, r, () => 'ok'), 'person-only')
      assert.equal(askerRefusal({ who: 'unproven' }, r, () => 'ok'), 'unproven')
      assert.equal(askerRefusal({ who: 'person' }, r, () => 'ok'), undefined)
    }
  })

  test("refused to an agent's pane, to a pane that proves nothing, and to the person's shell once a being typed in it", async () => {
    const agent = identity(await pane('soul'))
    const shell = identity(await pane('shell'))
    const before = (await person.request({ t: 'being-list' })).beings
    for (const asker of [agent, { slotId: agent.slotId, key: 'errada' }, { slotId: agent.slotId }] as PaneAsker[]) {
      const c = await open(asker)
      for (const r of REQUESTS) assert.equal(await answer(c, r), 'door-denied', r.t)
    }
    const r = await cli(agent, 'beings', 'reach', 'ana', '--desks', 'all')
    assert.deepEqual([r.code, /só a pessoa faz isto/.test(r.err)], [1, true], r.err)

    const hers = await open(shell)
    assert.equal(await answer(hers, { t: 'being-list' }), 'ok', 'her own terminal')
    await person.request({ t: 'being-reach', being: 'being-ana', desks: 'all', house: 'yes' })
    const ana = beingCaller({ id: 'being-ana', name: 'Ana' })
    const done = await door.verbs.run(door.verbs.find('agents', 'type')!, ana, { guia: shell.slotId, text: 'tether beings list' })
    assert.equal(done.isError, undefined, done.text)
    for (const q of REQUESTS) assert.equal(await answer(hers, q), 'door-denied', q.t)
    person.input(shell.slotId, 'x')
    await person.request({ t: 'list' })
    assert.equal(await answer(hers, { t: 'being-list' }), 'ok', 'hers again once she types')
    await person.request({ t: 'being-reach', being: 'being-ana', desks: 'own', house: 'no' })
    assert.deepEqual((await person.request({ t: 'being-list' })).beings, before)
    assert.equal(door.verbs.list('mcp', 'being').some(({ verb }) => /being/.test(`${verb.ns} ${verb.name}`)), false, 'no verb does it')
  })

  test('the CLI in the hands of the person: add, list, reach, renew, remove; the path of the key, never the key', async () => {
    const keys = [readFileSync(join(home, 'beings', 'keys', 'being-ana.key'), 'utf8')]
    const file = join(home, 'beings', 'keys', 'being-lia-2.key')
    const ok = async (...args: string[]): Promise<string> => { const r = await cli(undefined, 'beings', ...args); assert.equal(r.code, 0, r.err); return r.out }
    const added = await ok('add', 'Lia 2')
    assert.ok(added.includes('being-lia-2') && added.includes('nasceu com alcance total: todas as mesas; com a casa') && added.includes(file), added)
    assert.match(await ok('reach', 'lia-2', '--desks', 'own', '--house', 'no'), /só as mesas dele; sem a casa/)
    assert.match(await ok('add', 'Sol', '--isolated'), /nasceu isolado: só as mesas dele; sem a casa/)
    assert.match(await ok('add', 'Mel', '--desks', 'all'), /nasceu com alcance parcial: todas as mesas; sem a casa/)
    assert.match(await ok('add', 'Rui', '--house', 'yes'), /nasceu com alcance parcial: só as mesas dele; com a casa/)
    for (const name of ['Sol', 'Mel', 'Rui']) await ok('remove', name)
    keys.push(readFileSync(file, 'utf8'))
    assert.match(await ok('reach', 'Lia 2', '--desks', 'all'), /todas as mesas; sem a casa/)
    assert.match(await ok('reach', 'lia-2', '--house', 'yes'), /todas as mesas; com a casa/)
    const listed = JSON.parse(await ok('list', '--json')) as { id: string; reach: unknown }[]
    assert.deepEqual(listed.map((b) => [b.id, b.reach]), [['being-ana', { desks: 'own', house: 'no' }], ['being-lia-2', { desks: 'all', house: 'yes' }]])
    assert.deepEqual(Object.keys(listed[0]!).sort(), ['createdAt', 'id', 'keyPath', 'name', 'reach'])
    const place = realpathSync.native(tempHome())
    try {
      mkdirSync(join(place, 'lia'))
      assert.ok((await ok('home', 'Lia 2', '--folder', join(place, 'lia'))).includes(`agora: ${join(place, 'lia')}.`))
      assert.ok((await ok('list')).includes(`  pasta: ${join(place, 'lia')}\n`))
      const no = await cli(undefined, 'beings', 'home', 'lia-2', '--folder', home)
      assert.deepEqual([no.code, /dados do tether/.test(no.err)], [1, true], no.err)
      assert.equal(await answer(person, { t: 'being-home', being: 'being-lia-2' } as RequestBody), 'bad-request', 'taking it away is said, never implied')
      assert.match(await ok('home', 'lia-2', '--clear'), /ficou sem pasta/)
      for (const did of ['mudou a pasta de being-lia-2: ', 'tirou a pasta de being-lia-2']) assert.equal(logs.filter((l) => l.startsWith(`beings: a pessoa ${did}`)).length, 1, did)
    } finally { await removeHome(place) }
    await ok('renew', 'being-lia-2')
    keys.push(readFileSync(file, 'utf8'))
    assert.equal(new Set(keys).size, 3)
    await ok('remove', 'Lia 2')
    assert.equal(existsSync(file), false)
    for (const bad of [['reach', 'ana'], ['reach', 'ana', '--desks', 'x'], ['home', 'ana'], ['home', 'ana', '--folder', 'C:/x', '--clear'], ['add'], ['add', 'x', '--isolated', '--house', 'yes'], ['nada']]) assert.equal((await cli(undefined, 'beings', ...bad)).code, 2, bad.join(' '))
    assert.equal((await cli(undefined, 'beings', 'renew', 'ninguém')).code, 1)

    const text = [...said, ...logs].join('\n')
    assert.ok(logs.some((l) => l.includes('being-lia-2')), 'the change is in the log')
    for (const key of keys) assert.equal(text.includes(key), false)
  })
})
