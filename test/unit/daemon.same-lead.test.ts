// "Duplicar" a Claude Code conducted by an agent: `create` with `sameLeadAs` gives the new slot the same agent and never the
// license of the first one's session. Test home and pipe only; the slots are not started, nothing is run.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { ledClaude } from '../../extensions/hands/daemon.ts'
import { TETHER_LICENSE } from '../../src/agents/led-by.ts'
import { agentRegistry } from '../../src/agents/registry.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const WHO = ['-H', 'https://agentes.exemplo.com', '-a', 'sara']
let home: string
let daemon: Daemon
let rec: Recorder
let reg: { dispose(): void } | undefined

before(async () => {
  home = tempHome()
  if (!agentRegistry.has('led-claude')) reg = agentRegistry.register(ledClaude)
  daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, door: new DoorHost({ log: () => {} }), log: () => {} })
  rec = await Recorder.connect(daemon.pipe)
})
after(async () => { rec?.close(); await daemon?.close(); reg?.dispose(); await removeHome(home) })

const create = async (kind: string, extra: Record<string, unknown> = {}) => (await rec.client.request({ t: 'create', kind, cwd: home, ...extra } as never)).slot!
const argsOf = (id: string): string[] => (JSON.parse(readFileSync(slotMetaPath(home, id), 'utf8')) as { args: string[] }).args

test('the same agent, without the license; the original keeps its own', async () => {
  const first = await create('led-claude', { name: 'Sara', args: [...WHO, TETHER_LICENSE] })
  const copy = await create('led-claude', { name: 'Sara', sameLeadAs: first.slotId })
  assert.deepEqual([argsOf(copy.slotId), copy.name], [WHO, 'Sara'])
  assert.deepEqual(argsOf((await create('led-claude', { sameLeadAs: copy.slotId })).slotId), WHO, 'a copy of the copy')
  assert.deepEqual(argsOf(first.slotId), [...WHO, TETHER_LICENSE])
  assert.ok(!JSON.stringify(first).includes('agentes.exemplo.com'), 'who conducts is not told in the slot\'s state')
})

test('another agent, or a slot that is gone, gives nothing', async () => {
  const first = await create('led-claude', { args: WHO })
  assert.deepEqual(argsOf((await create('shell', { sameLeadAs: first.slotId })).slotId), [])
  assert.deepEqual(argsOf((await create('led-claude', { sameLeadAs: 'nobody' })).slotId), [])
})
