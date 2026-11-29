// The desk map the app sends the daemon: what a layout makes of it, and when it goes again.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DeskMapSender, deskMapOf, mapSignature, shouldSendMap } from '../../app/renderer/door/desk-map.ts'
import { emptyLayout, type DeskLayout, type Layout } from '../../app/renderer/layout.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeskService, parseDeskMap } from '../../src/daemon/door/desks.ts'

const typeOf = (component: string): string => (component === 'terminal' ? 'terminal' : component === 'note-pane' ? 'note' : component)

/** A desk whose frames hold `frames` (frame id -> pane id -> component). */
function desk(id: string, name: string, frames: Record<string, Record<string, string>>, asleep = false): DeskLayout {
  const views: Record<string, unknown> = {}
  for (const [frame, panes] of Object.entries(frames)) {
    views[frame] = { grid: {}, panels: Object.fromEntries(Object.entries(panes).map(([pid, contentComponent]) => [pid, { id: pid, contentComponent }])), activeGroup: 'g' }
  }
  return { id, name, color: 'blue', ...(asleep ? { asleep: true } : {}), frames: { grid: {}, views } } as unknown as DeskLayout
}

function layoutOf(desks: DeskLayout[], extra: Partial<Layout> = {}): Layout {
  return { ...emptyLayout(), desks, activeDesk: desks[0]!.id, ...extra }
}

describe('deskMapOf', () => {
  test('lists every pane of every desk, by type, in a stable order', () => {
    const layout = layoutOf([
      desk('d1', 'Mesa 1', { f1: { b: 'terminal', a: 'note-pane' }, f2: { c: 'terminal' } }),
      desk('d2', 'Mesa 2', {}),
    ])
    const map = deskMapOf(layout, typeOf)
    assert.deepEqual(map.desks.map(d => [d.id, d.name, d.kind]), [['d1', 'Mesa 1', 'queue'], ['d2', 'Mesa 2', 'queue']])
    assert.deepEqual(map.desks[0]!.panes, [{ id: 'a', type: 'note' }, { id: 'b', type: 'terminal' }, { id: 'c', type: 'terminal' }])
    assert.deepEqual(map.desks[1]!.panes, [])
    assert.deepEqual(map.drawer, [])
  })

  test('a hibernated desk says so; an awake one carries no flag', () => {
    const map = deskMapOf(layoutOf([desk('d1', 'A', {}, true), desk('d2', 'B', {})]), typeOf)
    assert.equal(map.desks[0]!.asleep, true)
    assert.equal('asleep' in map.desks[1]!, false)
  })

  test('system desks come after the queue, named by the caller or by their id; the drawer is apart', () => {
    const sys = desk('x', 'ignored', { f: { s1: 'terminal' } })
    const layout = layoutOf([desk('d1', 'A', {})], {
      systemDesks: { 'ext.agents': { frames: sys.frames } },
      drawer: { frames: desk('dr', 'dr', { f: { g1: 'terminal' } }).frames },
    })
    const named = deskMapOf(layout, typeOf, id => (id === 'ext.agents' ? 'Agentes' : undefined))
    assert.deepEqual(named.desks.map(d => [d.id, d.name, d.kind]), [['d1', 'A', 'queue'], ['ext.agents', 'Agentes', 'system']])
    assert.deepEqual(named.desks[1]!.panes, [{ id: 's1', type: 'terminal' }])
    assert.deepEqual(named.drawer, [{ id: 'g1', type: 'terminal' }])
    assert.equal(deskMapOf(layout, typeOf).desks[1]!.name, 'ext.agents')
  })

  test('a desk with no name falls back to its id; a panel with no component is a terminal', () => {
    const d = desk('d9', '', { f: { p: 'terminal' } })
    ;(d.frames.views.f as unknown as { panels: Record<string, unknown> }).panels.p = { id: 'p' }
    const map = deskMapOf(layoutOf([d]), typeOf)
    assert.equal(map.desks[0]!.name, 'd9')
    assert.deepEqual(map.desks[0]!.panes, [{ id: 'p', type: 'terminal' }])
  })
})

describe('when the map goes', () => {
  const a: DeskMap = { desks: [{ id: 'd1', name: 'A', kind: 'queue', panes: [{ id: 's1', type: 'terminal' }] }], drawer: [] }
  const b: DeskMap = { ...a, desks: [{ ...a.desks[0]!, panes: [] }] }

  test('the first map goes; the same one again does not; a changed one does', () => {
    assert.equal(shouldSendMap(undefined, a), true)
    assert.equal(shouldSendMap(mapSignature(a), structuredClone(a)), false)
    assert.equal(shouldSendMap(mapSignature(a), b), true)
  })

  test('force sends the same map again', () => {
    assert.equal(shouldSendMap(mapSignature(a), a, true), true)
  })

  test('the sender sends on change, stays quiet on a repeat, and sends again after a reconnection', () => {
    const sent: DeskMap[] = []
    const sender = new DeskMapSender(m => sent.push(m))
    assert.equal(sender.offer(a), true)
    assert.equal(sender.offer(a), false)
    assert.equal(sender.offer(b), true)
    sender.reconnected()
    assert.equal(sender.offer(b), true)
    assert.equal(sender.offer(b, true), true)
    assert.equal(sent.length, 4)
  })
})

describe('deskMapOf: the panes of pads', () => {
  const padState = (panes: Record<string, string>): unknown => ({ frames: { grid: {}, views: { f: { grid: {}, panels: Object.fromEntries(Object.entries(panes).map(([id, contentComponent]) => [id, { id, contentComponent }])) } } } })
  test('the guides of a panel pad belong to the desk of their panel; those of a desk pad, to their desk', () => {
    const d1 = { ...desk('d1', 'Mesa 1', { f1: { A: 'terminal' } }), pads: { 'x.desk-pad': padState({ dp: 'terminal' }) } } as DeskLayout
    const d2 = desk('d2', 'Mesa 2', { f1: { B: 'terminal' } })
    const layout = layoutOf([d1, d2], { sidebars: { ...emptyLayout().sidebars, pads: { 'frame-pads.panel@A': padState({ c1: 'terminal', n1: 'note-pane' }), 'frame-pads.panel@B': padState({ c2: 'terminal' }), 'frame-pads.panel@gone': padState({ z: 'terminal' }) } } })
    const map = deskMapOf(layout, typeOf)
    assert.deepEqual(map.desks[0]!.panes.map(p => p.id), ['A', 'c1', 'dp', 'n1'])
    assert.deepEqual(map.desks[1]!.panes.map(p => p.id), ['B', 'c2'])
    assert.deepEqual(map.desks.flatMap(d => d.panes).filter(p => p.id === 'z'), [], 'a pad whose panel is on no desk adds nothing')
  })
  test('a layout with no pad state makes the map it always made', () => {
    assert.deepEqual(deskMapOf(layoutOf([desk('d1', 'A', { f: { a: 'terminal' } })]), typeOf).desks[0]!.panes, [{ id: 'a', type: 'terminal' }])
  })
})

describe('the desk on the screen', () => {
  test('the map carries the active desk of the layout, a system desk too, and a switch changes the signature', () => {
    const base = layoutOf([desk('d1', 'A', {}), desk('d2', 'B', {})], { systemDesks: { 'ext.agents': { frames: desk('x', 'x', {}).frames } } })
    const at = (id: string) => deskMapOf({ ...base, activeDesk: id }, typeOf)
    assert.equal(at('d2').onScreen, 'd2')
    assert.equal(at('ext.agents').onScreen, 'ext.agents')
    assert.notEqual(mapSignature(at('d1')), mapSignature(at('d2')))
  })

  test('the daemon keeps the field when it adopts a map and drops one that is not a text', () => {
    const map = deskMapOf(layoutOf([desk('d1', 'A', {})]), typeOf)
    assert.equal(parseDeskMap(JSON.parse(JSON.stringify(map)))!.onScreen, 'd1')
    assert.equal('onScreen' in parseDeskMap({ ...map, onScreen: 7 })!, false)
    assert.equal('onScreen' in parseDeskMap({ desks: [], drawer: [] })!, false)
  })

  test('the service answers it from the last map', async () => {
    const svc = new DeskService({ log: () => {} })
    assert.equal(svc.onScreen(), undefined)
    const port = { home: mkdtempSync(join(tmpdir(), 'desk-onscreen-')), broadcast: () => {}, list: () => [], meta: () => undefined } as never
    ;(svc as unknown as { port: unknown }).port = port
    ;(svc as unknown as { resolveReady(): void }).resolveReady()
    await svc.handleMap({ t: 'desk-map', map: deskMapOf(layoutOf([desk('d1', 'A', {}), desk('d2', 'B', {})], { activeDesk: 'd2' }), typeOf) } as never, undefined as never)
    await svc.flush()
    assert.equal(svc.onScreen(), 'd2')
  })
  test('a map that differs only in onScreen updates it and tells nobody; a changed pane does', async () => {
    const svc = new DeskService({ log: () => {} })
    const port = { home: mkdtempSync(join(tmpdir(), 'desk-onscreen-')), broadcast: () => { broadcasts++ }, list: () => [], meta: () => undefined } as never
    let broadcasts = 0
    let heard = 0
    ;(svc as unknown as { port: unknown }).port = port
    ;(svc as unknown as { resolveReady(): void }).resolveReady()
    svc.onDidChange(() => { heard++ })
    const send = (layout: Layout) => svc.handleMap({ t: 'desk-map', map: deskMapOf(layout, typeOf) } as never, undefined as never)
    const two = [desk('d1', 'A', { f: { p1: 'terminal' } }), desk('d2', 'B', {})]
    await send(layoutOf(two, { activeDesk: 'd1' }))
    assert.deepEqual([heard, broadcasts], [1, 1])
    await send(layoutOf(two, { activeDesk: 'd2' }))
    assert.equal(svc.onScreen(), 'd2')
    assert.deepEqual([heard, broadcasts], [1, 1])
    await send(layoutOf([desk('d1', 'A', { f: { p1: 'terminal', p2: 'terminal' } }), two[1]!], { activeDesk: 'd2' }))
    assert.deepEqual([heard, broadcasts], [2, 2])
    assert.equal(svc.onScreen(), 'd2')
    await svc.flush()
  })
})
