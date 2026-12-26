// The desk map the app sends the daemon: what a layout makes of it, and when it goes again.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DeskMapSender, deskMapOf, mapSignature, shouldSendMap } from '../../app/renderer/door/desk-map.ts'
import { emptyLayout, type DeskLayout, type Layout } from '../../app/renderer/layout.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { mkdtempSync, readFileSync } from 'node:fs'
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

  test('the four drawers go by id in `drawers`; `drawer` stays the first one\'s', () => {
    // A drawer is read as one only with a grid that has a root.
    const framesOf = (id: string, pane: string) => { const f = desk(id, id, { f: { [pane]: 'terminal' } }).frames as unknown as { grid: object }; f.grid = { root: {} }; return f }
    const layout = layoutOf([desk('d1', 'A', {})], {
      drawer: { frames: framesOf('dr', 'g1') },
      moreDrawers: { 'drawer-3': { frames: framesOf('dr3', 'g3') } },
    } as never)
    const map = deskMapOf(layout, typeOf)
    assert.deepEqual(map.drawers!.map(d => [d.id, d.panes.map(p => p.id)]), [['drawer', ['g1']], ['drawer-2', []], ['drawer-3', ['g3']], ['drawer-4', []]])
    assert.deepEqual(map.drawer, [{ id: 'g1', type: 'terminal' }])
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
    // An agent's desk opens over it: the screen's desk stays, and the one in front is told apart.
    assert.equal(svc.inFront(), 'd2')
    const over = parseDeskMap({ ...deskMapOf(layoutOf([desk('d1', 'A', { f: { p1: 'terminal', p2: 'terminal' } }), two[1]!], { activeDesk: 'd2' }), typeOf), front: 'd1' })
    await svc.handleMap({ t: 'desk-map', map: over } as never, undefined as never)
    assert.deepEqual([svc.onScreen(), svc.inFront()], ['d2', 'd1'])
    assert.deepEqual([heard, broadcasts], [2, 2])
    await svc.flush()
  })
})

describe('the title and the file of each pane (tether de bolso, item 6)', () => {
  /** A desk whose one frame holds panes with their saved title and params (pane id -> [component, title, params]). */
  function deskWith(id: string, panes: Record<string, [string, string?, Record<string, unknown>?]>): DeskLayout {
    const panels = Object.fromEntries(Object.entries(panes).map(([pid, [contentComponent, title, params]]) => [pid, { id: pid, contentComponent, ...(title !== undefined ? { title } : {}), ...(params ? { params } : {}) }]))
    return { id, name: id, color: 'blue', frames: { grid: {}, views: { f: { grid: {}, panels, activeGroup: 'g' } } } } as unknown as DeskLayout
  }
  const fileOf = (component: string, params: unknown): string | undefined =>
    component === 'note-pane' ? ((params as { note?: { path?: string } } | undefined)?.note?.path) : undefined

  test('every pane says its tab\'s title; only the types that show a file say it, read off the params by their fileOfParams', () => {
    const layout = layoutOf([deskWith('d1', {
      t1: ['terminal', 'knot'],
      n1: ['note-pane', 'plano.md', { note: { path: 'C:/obra/plano.md' } }],
      n2: ['note-pane', ''],
      b1: ['browser.tab', 'Site', { url: 'http://localhost:1', path: 'C:/não/é/arquivo' }],
    })])
    const map = deskMapOf(layout, typeOf, undefined, fileOf)
    assert.deepEqual(map.desks[0]!.panes, [
      { id: 'b1', type: 'browser.tab', title: 'Site' },
      { id: 'n1', type: 'note', title: 'plano.md', file: 'C:/obra/plano.md' },
      { id: 'n2', type: 'note' },
      { id: 't1', type: 'terminal', title: 'knot' },
    ])
    assert.deepEqual(deskMapOf(layout, typeOf).desks[0]!.panes.find(p => p.id === 'n1'), { id: 'n1', type: 'note', title: 'plano.md' }, 'without fileOf no file')
  })

  test('the note\'s layouts read the file of a note and of every preview, nothing else', async () => {
    const { noteLayout, mdPreviewLayout, htmlPreviewLayout, imagePreviewLayout } = await import('../../extensions/note/layouts.ts')
    assert.equal(noteLayout.fileOfParams!({ note: { path: 'C:/a.md' } }), 'C:/a.md')
    assert.equal(noteLayout.fileOfParams!({}), undefined)
    for (const l of [mdPreviewLayout, htmlPreviewLayout, imagePreviewLayout]) assert.equal(l.fileOfParams!({ preview: { path: 'C:/b.png', kind: 'image' } }), 'C:/b.png')
  })

  test('the daemon keeps title and file (text within their ceilings) and drops anything else of a pane', () => {
    const raw = { desks: [{ id: 'd1', name: 'A', kind: 'queue', panes: [
      { id: 'n1', type: 'note', title: 'plano.md', file: 'C:/obra/plano.md', extra: 1 },
      { id: 'n2', type: 'note', title: 7, file: '' },
      { id: 'n3', type: 'note', title: 'x'.repeat(401), file: 'y'.repeat(4097) },
    ] }], drawer: [{ id: 'n4', type: 'note', file: 'C:/g.md' }] }
    const map = parseDeskMap(raw)!
    assert.deepEqual(map.desks[0]!.panes, [{ id: 'n1', type: 'note', title: 'plano.md', file: 'C:/obra/plano.md' }, { id: 'n2', type: 'note' }, { id: 'n3', type: 'note' }])
    assert.deepEqual(map.drawer, [{ id: 'n4', type: 'note', file: 'C:/g.md' }])
  })

  test('a map that differs only in titles or files is kept and written to disk, and tells nobody; a moved pane does', async () => {
    const svc = new DeskService({ log: () => {} })
    const home = mkdtempSync(join(tmpdir(), 'desk-labels-'))
    let broadcasts = 0
    let heard = 0
    const port = { home, broadcast: () => { broadcasts++ }, list: () => [], meta: () => undefined } as never
    ;(svc as unknown as { port: unknown }).port = port
    ;(svc as unknown as { resolveReady(): void }).resolveReady()
    svc.onDidChange(() => { heard++ })
    const send = (layout: Layout) => svc.handleMap({ t: 'desk-map', map: deskMapOf(layout, typeOf, undefined, fileOf) } as never, undefined as never)
    await send(layoutOf([deskWith('d1', { t1: ['terminal', '✳ knot'], n1: ['note-pane', 'a.md', { note: { path: 'C:/a.md' } }] })]))
    assert.deepEqual([heard, broadcasts], [1, 1])
    await send(layoutOf([deskWith('d1', { t1: ['terminal', '⠂ knot'], n1: ['note-pane', 'b.md', { note: { path: 'C:/b.md' } }] })]))
    assert.deepEqual([heard, broadcasts], [1, 1], 'a title and a file changed: no listener, no broadcast')
    assert.deepEqual(svc.map()!.desks[0]!.panes, [{ id: 'n1', type: 'note', title: 'b.md', file: 'C:/b.md' }, { id: 't1', type: 'terminal', title: '⠂ knot' }])
    await svc.flush()
    assert.equal(JSON.parse(readFileSync(join(home, 'desks.json'), 'utf8')).desks[0].panes[0].file, 'C:/b.md', 'the new file is on disk')
    await send(layoutOf([deskWith('d1', { t1: ['terminal', '⠂ knot'] })]))
    assert.deepEqual([heard, broadcasts], [2, 2], 'a pane closed: the listeners hear it')
    await svc.flush()
  })
})
