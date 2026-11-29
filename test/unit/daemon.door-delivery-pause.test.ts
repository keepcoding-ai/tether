// The delivery under a polite pause (SlotPort.paused): a paused slot gets nothing by any path, every delivery waits in its
// queue in order and the wait does not resume a suspended pane; only the pause extension's own notice (`pausePass`) goes,
// inside. When the pause lets go (pauseReleased) the queue goes by the normal paths; under the daemon's resume claim it goes
// only after the settle. A fake port, channel and clock; no PTY, no daemon.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { slotsDir } from '../../src/core/paths.ts'
import { DeliveryService, DOOR_SETTLE_MS, inboxPath } from '../../src/daemon/door/delivery.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const SLOT = 'c1'
const msg = (body: string): DeliveryMessage => ({ kind: 'notice', from: { name: 'tether', id: 'sys', role: 'system' }, body })

describe('delivery under a polite pause', () => {
  let home: string
  let now: number
  let wakes: boolean
  let paused: boolean
  let wakeCalls: string[]
  const writes: string[] = []
  const channel: string[] = []
  let port: SlotPort
  let svc: DeliveryService
  let own: DisposableStore
  const idle = (): SlotState => ({ slotId: SLOT, kind: 'claude', status: 'running' }) as SlotState

  const make = (): DeliveryService => {
    const s = new DeliveryService({
      port: () => port,
      mcp: { connected: () => wakes, wakes: () => wakes, sendChannel: (_id, body) => { channel.push(body); return true }, onDidStream: () => ({ dispose() {} }) },
      log: () => {},
      now: () => now,
      wake: (id) => { wakeCalls.push(id) },
      typingFor: () => ({ submit: (text: string) => [{ data: text }, { data: '\r' }] }) as never,
    })
    return s
  }

  beforeEach(() => {
    home = tempHome()
    now = 1_000_000
    wakes = false
    paused = true
    wakeCalls = []
    writes.length = 0
    channel.length = 0
    port = {
      home,
      write: (_id: string, data: string) => { writes.push(data) },
      stateOf: (id: string) => (id === SLOT ? idle() : undefined),
      isAlive: () => true,
      meta: (id: string) => (id === SLOT ? { agent: 'claude', held: { ext: 'a', by: 'o' } } : undefined),
      paused: (id: string) => id === SLOT && paused,
    } as unknown as SlotPort
    svc = make()
    svc.attach(port)
    own = new DisposableStore()
  })
  afterEach(async () => { await svc.flush(); svc.dispose(); own.dispose(); await removeHome(home) })

  const typedBodies = (): string[] => writes.filter((w) => w !== '\r')

  test('a paused idle held slot gets nothing by the terminal: queued with a queue receipt, and a suspended pane is not woken', async () => {
    const r = await svc.apiFor('channels', own).deliver(SLOT, msg('espera a pausa'))
    assert.equal(r.state, 'queued')
    assert.deepEqual(writes, [])
    assert.deepEqual(wakeCalls, [], 'the wait does not resume the pane')
    assert.equal(svc.pathOf(SLOT), 'wait')
    assert.match(svc.waitReason(SLOT) ?? '', /pausa gentil/)
    assert.equal(svc.apiFor('channels', own).pending(SLOT).length, 1)
    svc.stateChanged(idle())
    await svc.flush()
    assert.deepEqual(writes, [], 'an edge does not let it out either')
  })

  test('a paused slot with its stream open gets nothing from inside', async () => {
    wakes = true
    const r = await svc.apiFor('channels', own).deliver(SLOT, msg('pelo canal'))
    assert.equal(r.state, 'queued')
    assert.deepEqual(channel, [])
  })

  test('not paused: the same delivery goes as before (the wake is kept for a waiting delivery)', async () => {
    paused = false
    const r = await svc.apiFor('channels', own).deliver(SLOT, msg('livre'))
    assert.equal(r.state, 'typed')
    wakes = false
    port.meta = (() => ({ agent: 'claude' })) as never // not held: it waits
    const w = await svc.apiFor('channels', own).deliver(SLOT, msg('espera'))
    assert.equal(w.state, 'queued')
    assert.deepEqual(wakeCalls, [SLOT])
  })

  test("the pause's notice goes inside with the slot paused, ahead of what waits; the order of the rest holds", async () => {
    await svc.apiFor('channels', own).deliver(SLOT, msg('um'))
    await svc.apiFor('channels', own).deliver(SLOT, msg('dois'))
    wakes = true
    const notice = await svc.apiFor('pause', own).deliver(SLOT, msg('aviso da pausa'), { paths: ['inside'], pausePass: true })
    assert.equal(notice.state, 'inside')
    assert.deepEqual(channel, ['aviso da pausa'])
    assert.equal(svc.apiFor('channels', own).pending(SLOT).length, 2, 'the others still wait')

    wakes = false
    paused = false
    svc.pauseReleased([SLOT])
    await svc.flush()
    assert.equal(typedBodies().length, 1, 'the head goes first; the next waits for the settle')
    assert.match(typedBodies()[0]!, /um/)
    now += DOOR_SETTLE_MS
    svc.stateChanged(idle())
    await svc.flush()
    assert.equal(typedBodies().length, 2)
    assert.match(typedBodies()[1]!, /dois/)
  })

  test('another extension cannot use the pass: its pausePass is ignored and it waits', async () => {
    wakes = true
    const r = await svc.apiFor('channels', own).deliver(SLOT, msg('finge ser a pausa'), { paths: ['inside'], pausePass: true })
    assert.equal(r.state, 'queued')
    assert.deepEqual(channel, [])
    await svc.flush()
    const line = JSON.parse(readFileSync(inboxPath(home, SLOT), 'utf8').trim()) as Record<string, unknown>
    assert.equal(line.pass, undefined, 'nothing of the pass is kept for it')
  })

  test('an expired item still drops while the slot is paused', async () => {
    const receipts: DeliveryReceipt[] = []
    const api = svc.apiFor('channels', own)
    api.onDidDeliver((r) => receipts.push(r))
    await api.deliver(SLOT, msg('vence'), { until: new Date(now + 1_000).toISOString() })
    now += 2_000
    // The clock of the until is the service's `now`; Date.parse(until) compares to it.
    svc.stateChanged(idle())
    await svc.flush()
    assert.deepEqual(receipts.map((r) => r.state), ['dropped'])
    assert.equal(api.pending(SLOT).length, 0)
  })

  test('released under the resume claim: the queue goes only after the claim settled', async () => {
    await svc.apiFor('channels', own).deliver(SLOT, msg('depois da nota'))
    const claim = svc.claim(SLOT, 'retomada da pausa')
    paused = false
    svc.pauseReleased([SLOT])
    await svc.flush()
    assert.deepEqual(writes, [], 'claimed: nothing yet')
    claim.release(true)
    await svc.flush()
    assert.deepEqual(writes, [], 'settling: nothing yet')
    now += DOOR_SETTLE_MS
    svc.stateChanged(idle())
    await svc.flush()
    assert.match(typedBodies()[0] ?? '', /depois da nota/)
  })

  test('pauseReleased without a list looks at every queue', async () => {
    await svc.apiFor('channels', own).deliver(SLOT, msg('geral'))
    paused = false
    svc.pauseReleased()
    await svc.flush()
    assert.match(typedBodies()[0] ?? '', /geral/)
  })

  test('a restarted service keeps a paused slot held; a pass read from disk counts only for the pause extension', async () => {
    mkdirSync(slotsDir(home), { recursive: true })
    const line = (id: string, ext: string, body: string, pass: boolean): string =>
      JSON.stringify({ id, ext, slotId: SLOT, msg: msg(body), paths: ['inside'], at: new Date().toISOString(), ...(pass ? { pass: true } : {}) })
    writeFileSync(inboxPath(home, SLOT), [line('m_1', 'channels', 'forjado', true), line('m_2', 'pause', 'aviso', true), line('m_3', 'channels', 'comum', false)].join('\n') + '\n')
    svc.dispose()
    wakes = true
    svc = make()
    svc.attach(port)
    await svc.ready
    await svc.flush()
    assert.deepEqual(channel, ['aviso'], 'only the pause notice passed')
    assert.equal(svc.apiFor('channels', own).pending(SLOT).length, 2)
    paused = false
    svc.pauseReleased([SLOT])
    await svc.flush()
    assert.deepEqual(channel, ['aviso', 'forjado', 'comum'], 'released: the rest in order')
  })
})
