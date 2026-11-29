// The pipe's `create` and the desk where the pane is born (affinity, M4a). Pointed desk (`desk`): it must exist, a system desk is
// refused, no lock of ownership; a sleeping desk is accepted; a repeated name is refused with the ids. No `desk`, from the CLI:
// an agent's pane goes where the rule says (the desks it commands, the desk of its own pane, the last one it used, the screen),
// the person's shell to the desk on her screen. Any other client without `desk` is exactly as before. A desk where the agent may
// not open and close panes refuses it, and a pane an agent opens is remembered as its `lastUsed`. Test home and pipe only.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const mapOf = (agentPane: string, onScreen?: string): DeskMap => ({
  desks: [
    { id: 'mine', name: 'Minha', kind: 'queue', panes: [] },
    { id: 'also', name: 'Outra minha', kind: 'queue', panes: [] },
    { id: 'plain', name: 'Da pessoa', kind: 'queue', panes: [{ id: agentPane, type: 'terminal' }] },
    { id: 'sleepy', name: 'Dormente', kind: 'queue', asleep: true, panes: [] },
    { id: 'locked', name: 'Fechada', kind: 'queue', panes: [] },
    { id: 'twin1', name: 'Gêmea', kind: 'queue', panes: [] },
    { id: 'twin2', name: 'Gêmea', kind: 'queue', panes: [] },
    { id: 'regency', name: 'Regência', kind: 'system', panes: [] },
  ],
  drawer: [],
  ...(onScreen ? { onScreen } : {}),
})

const denied = (e: unknown): boolean => e instanceof DaemonError && e.code === 'door-denied'
const refused = (e: unknown): boolean => e instanceof DaemonError && e.code === 'bad-request'

describe('pipe create: where the pane is born', () => {
  let home: string
  let daemon: Daemon
  let rec: Recorder
  let cli: DaemonClient
  let host: DoorHost
  let agentId: string
  let agentKey: string
  let shellId: string
  let shellKey: string
  let commanded: string[] = []
  const lastUsed = new Map<string, string>()
  const closed = new Set<string>()

  before(async () => {
    home = tempHome()
    host = new DoorHost({ log: () => {} })
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, door: host, log: () => {} })
    rec = await Recorder.connect(daemon.pipe)
    cli = await DaemonClient.open(daemon.pipe, 'cli')
    agentId = (await rec.client.request({ t: 'create', kind: 'claude', cwd: home } as never)).slot!.slotId
    shellId = (await rec.client.request({ t: 'create', kind: 'shell', cwd: home } as never)).slot!.slotId
    await rec.client.request({ t: 'desk-map', map: mapOf(agentId) })
    agentKey = host.slotKeys.issue(agentId)
    shellKey = host.slotKeys.issue(shellId)
    host.desks.useAgentDesks({
      commands: (slotId) => (slotId === agentId ? commanded : []),
      lastUsed: (slotId) => lastUsed.get(slotId),
      opened: (slotId, deskId) => { lastUsed.set(slotId, deskId) },
      mayOpen: (deskId) => !closed.has(deskId),
    })
  })
  after(async () => {
    cli?.close()
    rec?.close()
    await daemon?.close()
    await removeHome(home)
  })

  const shown = (onScreen?: string) => rec.client.request({ t: 'desk-map', map: mapOf(agentId, onScreen) })
  const create = (extra: Record<string, unknown>, via: DaemonClient = cli) => via.request({ t: 'create', kind: 'shell', cwd: home, ...extra } as never)
  const asAgent = (extra: Record<string, unknown> = {}, key: string | undefined = agentKey) => create({ slotId: agentId, ...(key ? { key } : {}), ...extra })
  const deskOf = (r: { slot?: { paneRequest?: { deskId: string } } }) => r.slot?.paneRequest?.deskId

  test('pointed desk: any ordinary desk, even a sleeping one, from the person and from an agent; no lock of ownership', async () => {
    assert.equal(deskOf(await create({ desk: 'plain' })), 'plain')
    assert.equal(deskOf(await create({ desk: 'sleepy' })), 'sleepy')
    assert.equal(deskOf(await asAgent({ desk: 'plain' })), 'plain')
    assert.equal(deskOf(await asAgent({ desk: 'Dormente' })), 'sleepy', 'by name, asleep')
  })

  test('a system desk and an unknown desk are refused, a repeated name too, saying the ids', async () => {
    await assert.rejects(create({ desk: 'Regência' }), (e: unknown) => refused(e) && /sistema/.test((e as Error).message))
    await assert.rejects(asAgent({ desk: 'regency' }), refused)
    await assert.rejects(asAgent({ desk: 'nao-existe' }), (e: unknown) => refused(e) && /não existe/.test((e as Error).message))
    for (const via of [create, asAgent] as const) {
      await assert.rejects(via({ desk: 'Gêmea' }), (e: unknown) => refused(e) && /twin1/.test((e as Error).message) && /twin2/.test((e as Error).message))
    }
  })

  test('an agent without `desk`: zero, one and several desks it commands; its own pane, the last used, the screen', async () => {
    commanded = []
    await shown()
    assert.equal(deskOf(await asAgent()), 'plain', 'commands nothing: the desk of its own pane')
    commanded = ['mine']
    assert.equal(deskOf(await asAgent()), 'mine', 'one desk it commands')
    commanded = ['mine', 'also']
    lastUsed.clear()
    assert.equal(deskOf(await asAgent()), 'mine', 'several, nothing remembered: the first')
    assert.equal(lastUsed.get(agentId), 'mine', 'the pane that was born is remembered')
    lastUsed.set(agentId, 'also')
    assert.equal(deskOf(await asAgent()), 'also', 'several: the last one it used')
    assert.equal(lastUsed.get(agentId), 'also')
    commanded = ['also', 'plain']
    assert.equal(deskOf(await asAgent()), 'plain', 'several: the one of its own pane wins over the last used')
  })

  test('an agent with no pane in a desk and nothing it commands goes to the desk on the screen', async () => {
    commanded = []
    await rec.client.request({ t: 'desk-map', map: { ...mapOf('outra-guia', 'also') } })
    assert.equal(deskOf(await asAgent()), 'also')
    await rec.client.request({ t: 'desk-map', map: { ...mapOf('outra-guia', 'regency') } })
    assert.equal(deskOf(await asAgent()), 'also', 'a system desk on the screen: the last ordinary desk that was there')
    await shown()
  })

  test('the person\'s shell (or a terminal outside the tether) without `desk`: the desk on her screen', async () => {
    await shown('also')
    assert.equal(deskOf(await create({})), 'also')
    assert.equal(deskOf(await create({ slotId: shellId, key: shellKey })), 'also', 'a shell pane is the person')
    await shown()
    assert.equal(deskOf(await create({})), 'also', 'the app did not say which: the last ordinary desk that was on the screen')
  })

  test('a client that is not the CLI, with no `desk`: no paneRequest, exactly as before', async () => {
    await shown('also')
    assert.equal(deskOf(await create({}, rec.client)), undefined)
    await shown()
  })

  test('a desk that does not let agents open panes refuses the agent, not the person', async () => {
    closed.add('locked')
    await assert.rejects(asAgent({ desk: 'locked' }), (e: unknown) => denied(e) && /desligado/.test((e as Error).message))
    assert.equal(deskOf(await create({ desk: 'locked' })), 'locked')
    commanded = ['locked']
    await assert.rejects(asAgent(), denied, 'by the rule too')
    commanded = []
    closed.delete('locked')
  })

  test('an identity that does not prove itself is refused, with or without `desk`', async () => {
    await assert.rejects(asAgent({ desk: 'plain' }, 'chave-errada'), denied)
    await assert.rejects(asAgent({}, 'chave-errada'), denied)
    await assert.rejects(asAgent({}, ''), denied)
  })

  test('no slot is born by a refusal', async () => {
    const before = ((await rec.client.request({ t: 'list' })).slots ?? []).length
    await assert.rejects(asAgent({ desk: 'regency' }), refused)
    await assert.rejects(create({ desk: 'Gêmea' }), refused)
    assert.equal(((await rec.client.request({ t: 'list' })).slots ?? []).length, before)
  })
})
