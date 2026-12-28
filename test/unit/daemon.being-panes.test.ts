// A pane that comes from a being, through the pipe and the MCP door: a shell the isolated being opened, and a shell that one
// opened, see what the being reaches and nothing else, and what is outside answers as an invented id does; a pane of the total
// being, of any kind, has the person's power and signs with its name beside the being's; a pane of the person is as it was. A real tetherd on a test home and
// pipe, with for-agents, the desks of two beings and one of the person.
// Run: node --test test/unit/daemon.being-panes.test.ts
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { EXT_ID, manifest } from '../../extensions/for-agents/manifest.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { ASKER_RULES, askerRefusal, BEING_PANE_RULES } from '../../src/daemon/asker-guard.ts'
import { askerFrom, markAgentProcess, type Asker, type PaneAsker } from '../../src/daemon/asker.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import { DaemonClient, DaemonError, type OkReply, type RequestBody } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, sleep, tempHome, uniquePipe } from './daemon.helpers.ts'

const ECHO = "process.stdout.write('READY'); process.stdin.on('data', (d) => process.stdout.write(d)); setInterval(() => {}, 1000)"
const ANA = 'being-ana'
const BIA = 'being-bia'
const SOL = 'being-sol'
const NOPE = 'nao-existe'

describe('a pane that comes from a being', () => {
  const home = tempHome()
  const logs: string[] = []
  const clients: DaemonClient[] = []
  const envBefore: Record<string, string | undefined> = {}
  let door: DoorHost
  let daemon: Daemon
  let api: TetherDaemon
  let procHost: ProcHost
  let person: DaemonClient
  /** The panes: of the person, of the being Bia, the shell Ana opened, the shell that one opened, and an agent Ana opened. */
  let hers = ''
  let bias = ''
  let first = ''
  let second = ''
  let agent = ''
  let total = ''

  const open = async (asker?: Asker, kind: 'cli' | 'app' = 'cli'): Promise<DaemonClient> => {
    const c = await DaemonClient.open(daemon.pipe, kind, { home, ...(asker ? { asker } : {}) })
    clients.push(c)
    return c
  }
  const keys = new Map<string, PaneAsker>()
  const identity = (slotId: string): PaneAsker => keys.get(slotId) ?? keys.set(slotId, { slotId, key: door.slotKeys.issue(slotId) }).get(slotId)!
  const running = async (slotId: string): Promise<string> => {
    for (let i = 0; i < 600; i++) {
      if ((await person.request({ t: 'list' })).slots!.find((s) => s.slotId === slotId)?.status === 'running') return slotId
      await sleep(50)
    }
    throw new Error(`${slotId} did not run`)
  }
  const shellArgs = (): string[] => [process.execPath, join(home, 'echo.cjs')]
  const openedBy = async (being: string, desk: string, kind: 'shell' | 'soul' = 'shell'): Promise<string> => {
    if (kind === 'soul') return running((await door.reach.run(being, () => api.slots.create({ kind, cwd: home, desk, onBehalfOf: being }))).slotId)
    const r = await door.verbs.run(door.verbs.find('agents', 'open')!, beingCaller({ id: being, name: being }), { kind, cwd: home, desk, args: shellArgs() })
    assert.equal(r.isError, undefined, r.text)
    return running((r.data as { pane: string }).pane)
  }
  const own = (desk: string, owner: string): Promise<OkReply> =>
    person.request({ t: 'object-set', ext: EXT_ID, kind: 'desk', objectId: desk, key: 'owner', value: { owner, since: new Date().toISOString(), givenBy: owner } })
  const pane = (id: string) => ({ id, type: 'terminal' })
  const map = (): DeskMap => ({
    desks: [
      { id: 'desk-1', name: 'Pessoa', kind: 'queue', panes: [hers].filter(Boolean).map(pane) },
      { id: 'desk-a', name: 'Ana', kind: 'queue', agent: true, panes: [first, second, agent].filter(Boolean).map(pane) },
      { id: 'desk-b', name: 'Bia', kind: 'queue', agent: true, panes: [bias].filter(Boolean).map(pane) },
    ],
    drawer: [], onScreen: 'desk-1',
  })
  const showMap = (): Promise<OkReply> => person.request({ t: 'desk-map', map: map() })
  /** The whole answer, with the id asked about blanked. */
  const said = async (c: DaemonClient, id: string, body: RequestBody): Promise<string> => {
    const text = await c.request(body).then((r) => JSON.stringify({ ...r, id: 0 }), (e: unknown) => { if (e instanceof DaemonError) return `${e.code} ${e.message}`; throw e })
    return text.replaceAll(id, '<id>')
  }
  const code = (c: DaemonClient, body: RequestBody): Promise<string> => c.request(body).then(() => 'ok', (e: unknown) => { if (e instanceof DaemonError) return e.code; throw e })
  const ids = (r: OkReply): string[] => r.slots!.map((s) => s.slotId).sort()
  const verb = (slotId: string, ns: string, name: string, args: Record<string, unknown> = {}): RequestBody => ({ t: 'verb', ns, name, args, ...identity(slotId) }) as RequestBody

  before(async () => {
    const mine: Record<string, string> = { TETHER_HOME: home, TETHER_PIPE: uniquePipe(home) }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_SLOT_KEY', ...Object.keys(mine)]) { envBefore[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, mine)
    writeFileSync(join(home, 'echo.cjs'), ECHO)
    const log = (m: string): void => { logs.push(m) }
    const hostPipe = uniquePipe(home)
    procHost = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    const entry: ExtensionEntry<TetherDaemon> = { manifest, activate: (a) => { api = a; return wire(a).disposables } }
    door = new DoorHost({ log, ask: true, beings: true })
    const host = new DaemonExtensionHost({ home, log, door, extensions: [entry], profileStore: { profiles: () => [] } })
    host.activate()
    daemon = await startDaemon({
      home, pipe: mine.TETHER_PIPE!, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, door, onSlot: host.emitSlot, log,
      connectProcHost: () => HostClient.open(hostPipe),
      adapters: { soul: { name: 'soul', plan: (input) => ({ command: process.execPath, args: [join(home, 'echo.cjs')], cwd: input.slot.cwd, env: process.env as Record<string, string> }), sessionExists: async () => 'unknown', title: async (b) => b.title } },
    })
    host.emitStarted()
    api.verbs.register({ ns: 'agents', name: 'closed-probe', description: 'x', help: 'x', input: { type: 'object' }, run: (c) => ({ text: c.slotId }) })
    api.requests.handle('probe', () => 'answered')
    person = await open(undefined, 'app')
    for (const name of ['Ana', 'Bia']) await person.request({ t: 'being-add', name, desks: 'own', house: 'no' })
    await person.request({ t: 'being-add', name: 'Sol', desks: 'all', house: 'yes' })
    await showMap()
    await own('desk-a', ANA)
    await own('desk-b', BIA)
    hers = await running((await person.request({ t: 'create', kind: 'soul', cwd: home, name: 'dela', start: true })).slot!.slotId)
    bias = await openedBy(BIA, 'desk-b')
    first = await openedBy(ANA, 'desk-a')
    agent = await openedBy(ANA, 'desk-a', 'soul')
    total = await openedBy(SOL, 'desk-1')
    await showMap()
    second = await running((await (await open(identity(first))).request({ t: 'create', kind: 'shell', cwd: home, name: 'neta', args: shellArgs(), start: true, desk: 'desk-a' })).slot!.slotId)
    await showMap()
    const recipe = { command: process.execPath, args: [join(home, 'echo.cjs')], cwd: home }
    await person.request({ t: 'proc-start', name: 'dela-proc', recipe })
  })
  after(async () => {
    await person?.request({ t: 'proc-host-stop', force: true }).catch(() => {})
    for (const c of clients) c.close()
    await daemon?.close().catch(() => {})
    await door?.mcp.close()
    await procHost?.close()
    for (const [k, v] of Object.entries(envBefore)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await removeHome(home)
  })

  /** What each request that names a target answers, for each of the ids given. */
  const aimed: { of: string; others: () => string[]; body: (id: string) => RequestBody }[] = [
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'read-screen', slotId }) },
    { of: 'pane', others: () => [hers, bias], body: (slot) => ({ t: 'context', slot }) },
    { of: 'pane', others: () => [hers, bias], body: (slot) => ({ t: 'context', slot, composition: true }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'ronda-get', slotId }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'detach', slotId }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'attach', slotId, observe: true }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'rename-slot', slotId, name: 'x' }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'stop', slotId }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'forget', slotId }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'place-for-agent', slotId }) },
    { of: 'pane', others: () => [hers, bias], body: (slotId) => ({ t: 'verb', ns: 'agents', name: 'list', args: {}, slotId }) },
    { of: 'desk', others: () => ['desk-1', 'desk-b', 'Pessoa', 'Bia'], body: (desk) => ({ t: 'create', kind: 'shell', cwd: home, desk }) },
    { of: 'desk', others: () => ['desk-1', 'desk-b'], body: (deskId) => ({ t: 'habits', deskId }) },
    { of: 'proc', others: () => ['dela-proc'], body: (name) => ({ t: 'proc-info', name }) },
    { of: 'proc', others: () => ['dela-proc'], body: (name) => ({ t: 'proc-stop', name }) },
    { of: 'proc', others: () => ['dela-proc'], body: (name) => ({ t: 'proc-start', name }) },
    { of: 'proc', others: () => ['dela-proc'], body: (name) => ({ t: 'proc-attach', name }) },
    { of: 'proc', others: () => ['dela-proc'], body: (name) => ({ t: 'proc-forget', name }) },
  ]

  test('the table answers for every message, and denies whatever the guard keeps for the person', () => {
    assert.deepEqual(Object.keys(BEING_PANE_RULES).sort(), Object.keys(ASKER_RULES).sort())
    for (const [t, rule] of Object.entries(ASKER_RULES)) {
      if (rule === 'person') assert.equal(BEING_PANE_RULES[t as keyof typeof BEING_PANE_RULES], 'denied', t)
      if (rule === 'free' && !['auth', 'hello'].includes(t)) assert.notEqual(BEING_PANE_RULES[t as keyof typeof BEING_PANE_RULES], 'guarded', `${t} is free: it needs its own answer`)
    }
    for (const who of [{ who: 'agent', slotId: 'a' }, { who: 'unproven' }] as const) assert.equal(askerRefusal(who, { t: 'perf' }, () => 'ok', true), 'person-only')
  })

  for (const which of ['the shell the being opened', 'the shell that shell opened', 'an agent the being opened']) {
    const me = (): string => (which.startsWith('an agent') ? agent : which.endsWith('being opened') ? first : second)

    test(`${which}: lists hold only what the being reaches`, async () => {
      const c = await open(identity(me()))
      const mine = [first, second, agent].sort()
      const list = await c.request({ t: 'list' })
      assert.deepEqual(ids(list), mine)
      const { sessions } = await c.request({ t: 'sessions-query', query: {} })
      assert.deepEqual([sessions!.total, sessions!.rows.map((r) => r.slotId).sort()], [3, mine])
      assert.equal((await c.request({ t: 'sessions-query', query: { text: 'dela' } })).sessions!.total, 0)
      assert.equal((await c.request({ t: 'sessions-summary' })).summary!.total, 3)
      const everything = [
        list, await c.request({ t: 'context', all: true }), await c.request({ t: 'context', all: true, slots: [hers, bias, first] }), await c.request({ t: 'agent-names' }),
        await c.request({ t: 'object-get', ext: EXT_ID }), await c.request({ t: 'habits' }), await c.request({ t: 'desks-get' }), await c.request({ t: 'pause-get' }), await c.request({ t: 'proc-list' }),
        await c.request({ t: 'profiles-list' }), await c.request({ t: 'sessions-query', query: { group: 'desk' } }), await c.request(verb(me(), 'agents', 'list')),
      ]
      const text = JSON.stringify(everything)
      for (const other of [hers, bias, total, 'desk-1', 'desk-b', 'dela', 'Pessoa', BIA]) assert.equal(text.includes(other), false, `${other} shows in ${text}`)
      assert.deepEqual((await c.request({ t: 'proc-list' })).procs, [])
      assert.deepEqual((await c.request({ t: 'habits' })).habits!.global, { folders: [], profiles: [] })
    })

    test(`${which}: what is outside answers as an invented id`, async () => {
      const c = await open(identity(me()))
      for (const { others, body } of aimed) {
        const none = await said(c, NOPE, body(NOPE))
        for (const other of others()) assert.equal(await said(c, other, body(other)), none, JSON.stringify(body(other)))
      }
      assert.equal((await person.request({ t: 'proc-info', name: 'dela-proc' })).proc!.status, 'running')
      assert.equal((await person.request({ t: 'list' })).slots!.filter((s) => s.desk?.id === 'desk-1' || s.paneRequest?.deskId === 'desk-1').length >= 1, true)
      for (const t of ['perf', 'proc-ports', 'proc-memory', 'proc-host', 'agents-reload', 'being-list', 'shutdown'] as const) assert.equal(await code(c, { t } as RequestBody), 'door-denied', t)
      assert.equal(await code(c, { t: 'ext-request', ext: EXT_ID, name: 'probe' }), 'door-denied')
      assert.equal(await code(c, { t: 'being-reach', being: ANA, desks: 'all', house: 'yes' }), 'door-denied')
    })

    test(`${which}: only the verbs offered to beings exist, on the CLI and as tools`, async () => {
      const c = await open(identity(me()))
      assert.equal((await said(c, 'closed-probe', verb(me(), 'agents', 'closed-probe'))), await said(c, NOPE, verb(me(), 'agents', NOPE)))
      const names = (await c.request({ t: 'verb-list' })).verbs!.map((v) => v.name)
      assert.deepEqual([names.includes('closed-probe'), names.includes('list')], [false, true])
      const tools = door.mcp.tools(me()).map((t) => t.name)
      assert.deepEqual([tools.includes('agents_closed_probe'), tools.includes('agents_list')], [false, true])
      const blank = (r: unknown, name: string): string => JSON.stringify(r).replaceAll(name, '<name>')
      assert.equal(blank(await door.mcp.call(me(), { name: 'agents_closed_probe' }), 'agents_closed_probe'), blank(await door.mcp.call(me(), { name: 'agents_nope' }), 'agents_nope'))
      const opened = async (desk: string): Promise<string> => blank(await door.mcp.call(me(), { name: 'agents_open', arguments: { kind: 'shell', cwd: home, desk } }), desk)
      assert.equal(await opened('desk-1'), await opened(NOPE))
      assert.equal(await opened('desk-b'), await opened(NOPE))
    })

    test(`${which}: works on itself and in the being's desk`, async () => {
      const c = await open(identity(me()))
      assert.match((await c.request({ t: 'read-screen', slotId: first })).screen!.data, /READY/)
      assert.equal((await c.request({ t: 'rename-slot', slotId: me(), name: 'eu mesma' })).slot!.name, 'eu mesma')
      const born = (await c.request({ t: 'create', kind: 'shell', cwd: home, desk: 'desk-a' })).slot!
      assert.deepEqual([born.creator?.kind, born.creator?.slotId, born.paneRequest?.deskId], ['agent', me(), 'desk-a'])
      assert.deepEqual((await c.request({ t: 'create', kind: 'shell', cwd: home })).slot!.paneRequest?.deskId, 'desk-a', 'with no desk named: its own')
      for (const s of (await c.request({ t: 'list' })).slots!) if (![first, second, agent].includes(s.slotId)) await person.request({ t: 'forget', slotId: s.slotId })
    })
  }

  test('live events: only those of what the being reaches', async () => {
    const c = await open(identity(first))
    const heard: string[] = []
    c.on('state', (s) => heard.push(`state ${s.slotId}`))
    c.on('removed', (id) => heard.push(`removed ${id}`))
    const raw = (c as unknown as { socket: { on(e: 'data', l: (d: string) => void): void } }).socket
    let wire = ''
    raw.on('data', (d) => { wire += d })
    const made = async (by: DaemonClient): Promise<string> => { const id = (await by.request({ t: 'create', kind: 'shell', cwd: home })).slot!.slotId; await person.request({ t: 'forget', slotId: id }); return id }
    const outside = await made(person)
    const inside = await made(c)
    await person.request({ t: 'rename-slot', slotId: hers, name: 'dela' })
    await person.request({ t: 'proc-seen', name: 'dela-proc' })
    await person.request({ t: 'object-set', ext: EXT_ID, kind: 'desk', objectId: 'desk-1', key: 'k', value: 1 })
    await sleep(1_300) // the sessions' version goes out at most once a second
    await c.request({ t: 'list' })
    assert.ok(heard.includes(`state ${inside}`) && heard.includes(`removed ${inside}`), heard.join('\n'))
    for (const other of [outside, hers, bias, 'desk-1', 'dela-proc', 'sessions-changed']) assert.equal(wire.includes(other), false, other)
  })

  test('a process it registers is its own, runs with the sight of the being, and takes no name of others', async () => {
    const c = await open(identity(second))
    const recipe = { command: process.execPath, args: [join(home, 'echo.cjs')], cwd: home }
    const taken = await said(c, 'dela-proc', { t: 'proc-start', name: 'dela-proc', recipe })
    assert.match(taken, /^proc-exists o nome <id> não está livre/)
    const telling = { ...recipe, args: ['-e', "console.log('BEING=' + process.env.TETHER_AGENT_BEING); setInterval(() => {}, 1000)"] }
    const { proc } = await c.request({ t: 'proc-start', name: 'ana-proc', recipe: telling, by: { slotId: hers, as: 'outra' } })
    assert.deepEqual([proc!.status, proc!.startedBy?.slotId], ['running', second], 'whoever the message says')
    assert.deepEqual((await c.request({ t: 'proc-list' })).procs!.map((p) => p.name), ['ana-proc'])
    assert.equal((await person.request({ t: 'proc-list' })).procs!.length, 2)
    let printed = ''
    for (let i = 0; i < 200 && !printed.includes('BEING='); i++) { await sleep(50); printed = (await c.request({ t: 'proc-attach', name: 'ana-proc' })).scrollback ?? '' }
    assert.match(printed, /BEING=being-ana/)
    const env = markAgentProcess({ TETHER_AGENT_BEING: BIA }, home, ANA)
    assert.deepEqual([askerFrom(env, home), askerFrom(markAgentProcess(env, home), home)], [{ agentProcess: true, being: ANA }, { agentProcess: true }])
    const inside = await open(askerFrom(env, home))
    assert.deepEqual(ids(await inside.request({ t: 'list' })), [first, second, agent].sort())
    assert.equal(await code(inside, { t: 'read-screen', slotId: hers }), 'unknown-slot')
    await c.request({ t: 'proc-stop', name: 'ana-proc' })
    await c.request({ t: 'proc-forget', name: 'ana-proc' })
  })

  test('the reach widened and taken back holds at the next message of the same connection', async () => {
    const c = await open(identity(second))
    const all = async (): Promise<boolean> => ids(await c.request({ t: 'list' })).includes(hers)
    assert.equal(await all(), false)
    await person.request({ t: 'being-reach', being: ANA, desks: 'all' })
    assert.equal(await all(), true)
    assert.equal(await code(c, { t: 'ext-request', ext: EXT_ID, name: 'probe' }), 'door-denied', 'every desk is not yet the person')
    await person.request({ t: 'being-reach', being: ANA, house: 'yes' })
    assert.equal(await code(c, { t: 'being-list' }), 'ok')
    await c.request({ t: 'attach', slotId: hers })
    await person.request({ t: 'being-reach', being: ANA, desks: 'own', house: 'no' })
    let heard = ''
    c.on('data', (id, data) => { if (id === hers) heard += data })
    assert.equal(await all(), false)
    assert.equal(await code(c, { t: 'being-list' }), 'door-denied')
    assert.equal(await code(c, { t: 'read-screen', slotId: hers }), 'unknown-slot')
    person.input(hers, 'segredo\r')
    await sleep(500)
    await c.request({ t: 'list' })
    assert.equal(heard, '', 'the output it was watching stops')
  })

  test("a pane of the person's desk given to the being is seen while it owns it, and the desk around it is not", async () => {
    const c = await open(identity(second))
    await api.objects.set('pane', hers, 'owner', { owner: ANA, since: new Date().toISOString(), givenBy: 'user' })
    const list = await c.request({ t: 'list' })
    assert.deepEqual(ids(list), [first, second, agent, hers].sort())
    const text = JSON.stringify([list, await c.request(verb(second, 'agents', 'list')), await c.request({ t: 'object-get', ext: EXT_ID })])
    for (const other of ['desk-1', 'Pessoa', total, bias]) assert.equal(text.includes(other), false, other)
    assert.equal(await code(c, { t: 'read-screen', slotId: hers }), 'ok')
    await api.objects.set('pane', hers, 'owner', undefined)
    assert.equal(ids(await c.request({ t: 'list' })).includes(hers), false)
    assert.equal(await code(c, { t: 'read-screen', slotId: hers }), 'unknown-slot')
    await api.objects.set('pane', first, 'owner', { owner: BIA, since: new Date().toISOString(), givenBy: 'user' })
    assert.ok(ids(await c.request({ t: 'list' })).includes(first), 'one of its desk given to another')
    await api.objects.set('pane', first, 'owner', undefined)
  })

  test('a pane in between that is gone, a run that ended and a wrong key take nobody out of the sight', async () => {
    const middle = await running((await (await open(identity(first))).request({ t: 'create', kind: 'shell', cwd: home, args: shellArgs(), start: true, desk: 'desk-a' })).slot!.slotId)
    const last = await running((await (await open(identity(middle))).request({ t: 'create', kind: 'shell', cwd: home, args: shellArgs(), start: true, desk: 'desk-a' })).slot!.slotId)
    const old = await open(identity(middle))
    await person.request({ t: 'forget', slotId: middle })
    const sees = async (c: DaemonClient): Promise<boolean> => ids(await c.request({ t: 'list' })).includes(hers)
    assert.equal(await sees(await open(identity(last))), false)
    assert.equal(await sees(old), false, 'a connection of the pane that is gone')
    const wrong = await open({ slotId: last, key: 'errada' })
    assert.equal(await sees(wrong), false)
    assert.equal(await code(wrong, { t: 'create', kind: 'shell', cwd: home }), 'door-denied', 'still unproven')
    await person.request({ t: 'forget', slotId: last })
  })

  test("a shell of the total being lists all, commands the person's pane and signs with both names", async () => {
    const c = await open(identity(total))
    assert.deepEqual(ids(await c.request({ t: 'list' })), ids(await person.request({ t: 'list' })))
    assert.equal((await c.request({ t: 'rename-slot', slotId: hers, name: 'dela' })).slot!.name, 'dela')
    assert.equal(await code(c, { t: 'being-list' }), 'ok')
    const born = (await c.request({ t: 'create', kind: 'shell', cwd: home, desk: 'desk-1' })).slot!
    assert.deepEqual([born.creator?.slotId, born.creator?.name?.startsWith('Sol, na guia ')], [total, true])
    assert.deepEqual(JSON.parse(readFileSync(slotMetaPath(home, born.slotId), 'utf8')).creator, born.creator)
    assert.equal(await code(await open(identity(born.slotId)), { t: 'being-list' }), 'ok', 'and so does the shell it opened')
    await c.request({ t: 'forget', slotId: born.slotId })
    const typed = await c.request(verb(total, 'agents', 'label', { guia: hers, add: [] }))
    assert.doesNotMatch(typed.verb!.text, /not-commanded/)
    await c.request({ t: 'being-add', name: 'Nova', desks: 'own', house: 'no' })
    await c.request({ t: 'being-remove', being: 'being-nova' })
    assert.ok(logs.some((l) => l.includes(`o ser ${SOL}, na guia ${total}, registrou being-nova`)) && !logs.some((l) => l.includes('a pessoa registrou being-nova')))
    const r = await c.request({ t: 'proc-start', name: 'sol-proc', recipe: { command: process.execPath, args: [join(home, 'echo.cjs')], cwd: home } })
    assert.match(r.proc!.startedBy?.label ?? '', /^Sol, na guia /)
    await c.request({ t: 'proc-stop', name: 'sol-proc' })
  })

  test('an agent pane of the total being has the power of the person, signs with both names, and so does the shell it opens', async () => {
    const soul = await openedBy(SOL, 'desk-1', 'soul')
    await person.request({ t: 'rename-slot', slotId: soul, name: 'regente' })
    const c = await open(identity(soul))
    assert.equal(c.hello.acts, 'agent')
    assert.ok(ids(await c.request({ t: 'list' })).includes(hers))
    assert.ok((await c.request({ t: 'being-list' })).beings!.some((b) => b.id === ANA))
    const { being } = await c.request({ t: 'being-add', name: 'Lia' }) as { being?: { id: string } }
    assert.equal(being!.id, 'being-lia')
    await c.request({ t: 'being-reach', being: 'being-lia', desks: 'own', house: 'no' })
    await c.request({ t: 'being-remove', being: 'being-lia' })
    for (const did of ['registrou being-lia', 'mudou o alcance de being-lia', 'removeu being-lia']) {
      assert.ok(logs.some((l) => l.includes(`o ser ${SOL}, na guia ${soul}, ${did}`)), did)
      assert.equal(logs.some((l) => l.includes(`a pessoa ${did}`)), false, did)
    }
    assert.equal((await c.request({ t: 'rename-slot', slotId: hers, name: 'dela' })).slot!.name, 'dela')
    assert.ok(logs.some((l) => l.includes(`rename-slot on slot ${hers} by ${SOL} in slot ${soul}`)))

    // for-agents, on the CLI and as tools: a pane of the person commanded, given and taken back.
    const pad = await running((await person.request({ t: 'create', kind: 'soul', cwd: home, name: 'caderno', start: true })).slot!.slotId)
    const cli = async (name: string, args: Record<string, unknown>): Promise<unknown> => { const { verb: r } = await c.request(verb(soul, 'agents', name, args)); assert.equal(r!.isError, undefined, `${name}: ${r!.text}`); return r }
    const mcp = async (name: string, args: Record<string, unknown>): Promise<void> => { const r = await door.mcp.call(soul, { name: `agents_${name}`, arguments: args }) as { isError?: boolean }; assert.notEqual(r.isError, true, JSON.stringify(r)) }
    const ownerOfPad = (): Record<string, unknown> | undefined => { const o = api.objects.get<Record<string, unknown>>('pane', pad, 'owner'); return o && { owner: o.owner, givenBy: o.givenBy, being: o.being } }
    const heard = await open(undefined, 'app')
    let echoed = ''
    heard.on('data', (id, data) => { if (id === pad) echoed += data })
    await heard.request({ t: 'attach', slotId: pad })
    for (const [how, act] of [['cli', cli], ['mcp', mcp]] as const) {
      await act('type', { guia: pad, text: `por-${how}` })
      for (let i = 0; i < 100 && !echoed.includes(`por-${how}`); i++) await sleep(50)
      assert.ok(echoed.includes(`por-${how}`), how)
      await act('give', { guia: pad, to: agent })
      assert.deepEqual(ownerOfPad(), { owner: agent, givenBy: soul, being: SOL }, how)
      await act('revoke', { guia: pad })
      assert.equal(ownerOfPad(), undefined, how)
    }
    assert.ok(logs.some((l) => l.includes(`deu a guia ${pad} a ${agent}`) && l.includes(`${SOL} na guia ${soul}`)), 'the log of the ownership')

    // Unproven: what it had before.
    const wrong = await open({ slotId: soul, key: 'errada' })
    assert.equal(await code(wrong, { t: 'being-list' }), 'door-denied')
    const told = (await wrong.request({ t: 'verb', ns: 'agents', name: 'list', args: {}, slotId: soul, key: 'errada' })).verb!
    assert.equal(JSON.stringify(told).includes(hers), false, told.text)

    const shell = (await c.request({ t: 'create', kind: 'shell', cwd: home, args: shellArgs(), start: true })).slot!
    assert.deepEqual(shell.creator, { kind: 'agent', ext: 'cli', slotId: soul, name: 'Sol, na guia regente' })
    const inside = await open(identity(await running(shell.slotId)))
    assert.equal(await code(inside, { t: 'being-list' }), 'ok')
    assert.equal((await inside.request(verb(shell.slotId, 'agents', 'give', { guia: pad, to: agent }))).verb!.isError, undefined)
    assert.deepEqual(ownerOfPad(), { owner: agent, givenBy: shell.slotId, being: SOL })
    assert.equal((await inside.request(verb(shell.slotId, 'agents', 'revoke', { guia: pad }))).verb!.isError, undefined)

    // A shell of the person it types in acts as that pane, until she types there.
    const typedIn = await running((await person.request({ t: 'create', kind: 'shell', cwd: home, args: shellArgs(), start: true })).slot!.slotId)
    await cli('type', { guia: typedIn, text: 'x' })
    const hersNow = await open(identity(typedIn))
    assert.equal(hersNow.hello.acts, 'agent')
    const made = (await hersNow.request({ t: 'create', kind: 'shell', cwd: home })).slot!
    assert.deepEqual([made.creator?.slotId, made.creator?.name], [soul, 'Sol, na guia regente'])

    // Taken back between two messages of the same connections.
    await person.request({ t: 'being-reach', being: SOL, desks: 'own', house: 'no' })
    for (const x of [c, inside]) {
      assert.equal(await code(x, { t: 'being-list' }), 'door-denied')
      assert.equal(ids(await x.request({ t: 'list' })).includes(hers), false)
      assert.equal(await said(x, hers, { t: 'read-screen', slotId: hers }), await said(x, NOPE, { t: 'read-screen', slotId: NOPE }))
      assert.equal(await said(x, hers, { t: 'stop', slotId: hers }), await said(x, NOPE, { t: 'stop', slotId: NOPE }))
    }
    const refused = async (guia: string): Promise<string> => JSON.stringify((await c.request(verb(soul, 'agents', 'type', { guia, text: 'x' }))).verb).replaceAll(guia, '<id>')
    assert.equal(await refused(hers), await refused(NOPE))
    await person.request({ t: 'being-reach', being: SOL, desks: 'all', house: 'yes' })
    assert.equal(await code(c, { t: 'being-list' }), 'ok')
    for (const id of [made.slotId, typedIn, shell.slotId, soul, pad]) await person.request({ t: 'forget', slotId: id })
  })

  test('an agent pane with no being, and one of the isolated being, are refused as before', async () => {
    for (const id of [hers, agent]) {
      const c = await open(identity(id))
      for (const body of [{ t: 'being-list' }, { t: 'being-add', name: 'X' }, { t: 'being-reach', being: ANA, desks: 'all', house: 'yes' }, { t: 'shutdown' }, { t: 'stop', slotId: bias }] as RequestBody[]) assert.equal(await code(c, body), 'door-denied', `${id} ${body.t}`)
      for (const [name, args] of [['type', { guia: bias, text: 'x' }], ['give', { guia: bias, to: agent }], ['revoke', { guia: bias }], ['revoke', { desk: 'desk-b' }]] as const) {
        assert.equal((await c.request(verb(id, 'agents', name, args))).verb!.isError, true, `${id} ${name}`)
      }
    }
  })

  test('a shell of the person the isolated being types in has its sight until she types again', async () => {
    const shell = await running((await person.request({ t: 'create', kind: 'shell', cwd: home, args: shellArgs(), start: true })).slot!.slotId)
    const c = await open(identity(shell))
    assert.ok(ids(await c.request({ t: 'list' })).includes(hers))
    await api.objects.set('pane', shell, 'owner', { owner: ANA, since: new Date().toISOString(), givenBy: 'user' })
    assert.equal(ids(await c.request({ t: 'list' })).includes(hers), false)
    await api.objects.set('pane', shell, 'owner', undefined)
    person.input(shell, 'x')
    await person.request({ t: 'list' })
    assert.ok(ids(await c.request({ t: 'list' })).includes(hers))
    await person.request({ t: 'forget', slotId: shell })
  })

  test('a pane of the person sees and does what it did', async () => {
    const shell = await running((await person.request({ t: 'create', kind: 'shell', cwd: home, args: shellArgs(), start: true })).slot!.slotId)
    for (const id of [shell, hers]) {
      const c = await open(identity(id))
      for (const body of [{ t: 'list' }, { t: 'agent-names' }, { t: 'object-get', ext: EXT_ID }, { t: 'habits' }, { t: 'profiles-list' }, { t: 'proc-list' }, { t: 'sessions-summary' }, { t: 'verb-list' }] as RequestBody[]) {
        assert.equal(await said(c, NOPE, body), await said(person, NOPE, body), body.t)
      }
      for (const body of [{ t: 'read-screen', slotId: bias }, { t: 'proc-info', name: 'dela-proc' }, { t: 'ext-request', ext: EXT_ID, name: 'probe' }, { t: 'perf' }] as RequestBody[]) assert.equal(await code(c, body), 'ok', body.t)
      assert.equal((await c.request(verb(id, 'agents', 'closed-probe'))).verb!.text, id)
    }
    assert.equal(await code(await open(identity(shell)), { t: 'being-list' }), 'ok')
    assert.equal(await code(await open(identity(hers)), { t: 'being-list' }), 'door-denied')
    await person.request({ t: 'forget', slotId: shell })
  })

  test('the being removed: its panes reach the panes that come from it, and nothing else', async () => {
    await person.request({ t: 'being-remove', being: ANA })
    const c = await open(identity(second))
    assert.deepEqual(ids(await c.request({ t: 'list' })), [first, second, agent].sort())
    assert.equal(await said(c, 'desk-a', { t: 'create', kind: 'shell', cwd: home, desk: 'desk-a' }), await said(c, NOPE, { t: 'create', kind: 'shell', cwd: home, desk: NOPE }))
    assert.equal(await code(c, { t: 'read-screen', slotId: hers }), 'unknown-slot')
  })
})
