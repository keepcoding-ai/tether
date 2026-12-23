// The views of "Issue da guia" and "Issue da mesa" (renderer/own-pad.ts) over fakes: what is requested and when, which issue a view shows,
// the pick and its saving, the pane built only while the view is shown, the draft that keeps a hidden pane, and the badge. No timer, no app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { OwnPadView, OwnPads, type OwnBody, type OwnKind, type OwnPadDeps } from '../../extensions/issues/renderer/own-pad.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { manifest, PAD_ID, TAB_ISSUE_PAD_ID, DESK_ISSUE_PAD_ID } from '../../extensions/issues/manifest.ts'
import { emptySideBars, padsOn, type PadDescriptor } from '../../app/renderer/sidebar-rules.ts'


const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
let n = 0
const mk = (o: { id: string; owner?: string; desk?: string; stage?: string; updated?: string; withYou?: number }): Summary => ({
  number: ++n, title: `titulo ${o.id}`, stage: 'planning', updated: '2026-12-10T10:00:00.000Z', withYou: 0, ...o,
}) as unknown as Summary

class FakeBody implements OwnBody {
  readonly element = new FNode('div') as unknown as HTMLElement
  visible: boolean[] = []
  draft = false
  disposed = false
  readonly id: string
  constructor(id: string) { this.id = id }
  setVisible(v: boolean): void { this.visible.push(v) }
  hasDraft(): boolean { return this.draft }
  dispose(): void { this.disposed = true }
}

function rig(issues: Summary[]) {
  const calls = { list: 0, deskOwnerOf: 0, onDeskOwners: 0 }
  const seen = new Set<(id: string, s: Summary | undefined) => void>()
  const focus = new Set<() => void>()
  const owners = new Set<() => void>()
  const badges: { pad: string; count: number | undefined }[] = []
  const marks: ({ count?: number; attention?: boolean; tooltip?: string } | undefined)[] = []
  const bodies: FakeBody[] = []
  const opened: string[] = []
  const state = { agents: {} as Record<string, string | undefined>, panel: undefined as string | undefined, desk: 'd1' as string | undefined, deskOwner: undefined as string | undefined, picks: [] as (string | undefined)[], issues }
  const deps: OwnPadDeps = {
    client: {
      list: () => { calls.list++; return Promise.resolve({ issues: [...state.issues], total: state.issues.length, counts: {}, broken: 0 } as never) },
      onSeen: (l) => { seen.add(l); return { dispose: () => { seen.delete(l) } } },
      deskOwnerOf: () => { calls.deskOwnerOf++; return state.deskOwner },
      onDeskOwners: (l) => { calls.onDeskOwners++; owners.add(l); return { dispose: () => { owners.delete(l) } } },
    },
    agentOf: (id) => state.agents[id],
    activePanel: () => state.panel,
    activeDesk: () => state.desk,
    onFocus: (l) => { focus.add(l); return { dispose: () => { focus.delete(l) } } },
    pick: () => Promise.resolve(state.picks.shift()),
    openTab: (id) => { opened.push(id) },
    openPad: () => {},
    setBadge: (pad, b) => { badges.push({ pad, count: b?.count }); marks.push(b) },
    body: (id) => { const b = new FakeBody(id); bodies.push(b); return b },
  }
  const pads = new OwnPads(deps)
  const hosts: { persisted: number; menuChanged: number }[] = []
  const view = (kind: OwnKind, key: string, saved?: unknown): OwnPadView => {
    const h = { persisted: 0, menuChanged: 0 }
    hosts.push(h)
    const host = { padId: kind === 'panel' ? 'issues.tab-issue' : 'issues.desk-issue', ...(kind === 'panel' ? { panelId: key } : { deskId: key }), state: saved, persist: () => { h.persisted++ }, menuChanged: () => { h.menuChanged++ } }
    return new OwnPadView(kind, host as never, pads, deps)
  }
  return { calls, seen, focus, owners, badges, marks, bodies, opened, state, view, hosts, emit: (id: string, s: Summary | undefined) => { for (const l of [...seen]) l(id, s) }, fire: () => { for (const l of [...focus]) l() } }
}
const live = (r: ReturnType<typeof rig>): string[] => r.bodies.filter((b) => !b.disposed).map((b) => b.id)

describe('nothing before a view exists', () => {
  test('no request, no hearing; a panel view reads the issues once and never asks for the desk owners', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    assert.deepEqual([r.calls.list, r.seen.size, r.focus.size, r.calls.deskOwnerOf, r.calls.onDeskOwners], [0, 0, 0, 0, 0])
    const v = r.view('panel', 'p1')
    await tick()
    assert.deepEqual([r.calls.list, r.seen.size, r.focus.size, r.calls.deskOwnerOf, r.calls.onDeskOwners], [1, 1, 1, 0, 0])
    v.dispose()
    assert.deepEqual([r.seen.size, r.focus.size], [0, 0])
  })
  test('a desk view asks for the owners, and lets go of them with the last desk view', async () => {
    const r = rig([mk({ id: 'a', desk: 'd1' })])
    const panel = r.view('panel', 'p1')
    const desk = r.view('desk', 'd1')
    await tick()
    desk.setVisible(true)
    assert.equal(r.calls.onDeskOwners, 1)
    assert.ok(r.calls.deskOwnerOf > 0)
    desk.dispose()
    assert.equal(r.owners.size, 0)
    assert.equal(r.seen.size, 1)
    panel.dispose()
  })
})

describe('Issue da guia', () => {
  test('builds the pane only while shown and follows the panel\'s agent', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' }), mk({ id: 'b', owner: 's2' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    assert.deepEqual(live(r), [])
    v.setVisible(true)
    assert.deepEqual(live(r), ['a'])
    r.state.agents.p1 = 's2'
    r.fire()
    assert.deepEqual(live(r), ['b'])
    assert.equal(r.bodies.length, 2)
    v.dispose()
  })
  test('an event that does not change the shown issue does not rebuild the pane', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    r.emit('a', mk({ id: 'a', owner: 's1', updated: '2026-12-11T10:00:00.000Z' }))
    r.fire()
    assert.equal(r.bodies.length, 1)
    v.dispose()
  })
  test('hidden: the pane is disposed and nothing is drawn by events; shown again: built again', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' }), mk({ id: 'b', owner: 's1', updated: '2026-12-11T10:00:00.000Z' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    v.setVisible(false)
    assert.deepEqual(live(r), [])
    r.emit('c', mk({ id: 'c', owner: 's1', updated: '2026-12-12T10:00:00.000Z' }))
    assert.equal(r.bodies.length, 1)
    v.setVisible(true)
    assert.deepEqual(live(r), ['c'])
    v.dispose()
  })
  test('hidden with unsent text: the pane stays, out of sight, until the text is gone; then it is disposed on the next event', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    const body = r.bodies[0]!
    body.draft = true
    v.setVisible(false)
    assert.equal(body.disposed, false)
    assert.equal(body.visible.at(-1), false)
    r.fire()
    assert.equal(body.disposed, false)
    v.setVisible(true)
    assert.equal(r.bodies.length, 1)
    assert.equal(body.visible.at(-1), true)
    v.setVisible(false)
    body.draft = false
    r.fire()
    assert.equal(body.disposed, true)
    v.dispose()
  })
  test('disposing the view disposes the pane even with a draft', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    r.bodies[0]!.draft = true
    v.setVisible(false)
    v.dispose()
    assert.equal(r.bodies[0]!.disposed, true)
  })
  test('the shown issue changing under a pane with a draft parks it instead of losing the text', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' }), mk({ id: 'b', owner: 's2' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    r.bodies[0]!.draft = true
    r.state.agents.p1 = 's2'
    r.fire()
    assert.equal(r.bodies[0]!.disposed, false)
    assert.deepEqual(live(r), ['a', 'b'])
    r.bodies[0]!.draft = false
    r.fire()
    assert.deepEqual(live(r), ['b'])
    v.dispose()
  })
  test('no agent: the empty state, with the way to pick', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    const el = v.element as unknown as FNode
    assert.equal(el.querySelector('.op-empty')?.hidden, false)
    assert.equal(el.querySelector('.op-empty')?.textContent, 'Nenhuma issue nesta prancheta.Escolher uma')
    assert.deepEqual(live(r), [])
    v.dispose()
  })
})

describe('the pick', () => {
  test('a pick wins over the rule and is saved as the view\'s state', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' }), mk({ id: 'b', owner: 's2' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    r.state.picks.push('b')
    const pickEntry = v.menu().find((m) => m !== 'sep' && m.id === 'issues.own-pick')
    if (!pickEntry || pickEntry === 'sep') throw new Error('pick entry missing')
    pickEntry.run?.()
    await tick()
    assert.deepEqual(live(r), ['b'])
    assert.deepEqual(v.serialize(), { kind: 'chosen', id: 'b' })
    assert.equal(r.hosts[0]!.persisted, 1)
    v.dispose()
  })
  test('a cancelled pick changes nothing', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    r.state.picks.push(undefined)
    ;(v.menu()[0] as { run(): void }).run()
    await tick()
    assert.equal(r.hosts[0]!.persisted, 0)
    assert.equal(v.serialize(), undefined)
    v.dispose()
  })
  test('"Tirar da prancheta" empties the view and saves it', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    const ids = v.menu().map((m) => (m === 'sep' ? 'sep' : m.id))
    assert.deepEqual(ids, ['issues.own-pick', 'issues.own-open-tab', 'issues.own-remove'])
    ;(v.menu().find((m) => m !== 'sep' && m.id === 'issues.own-remove') as { run(): void }).run()
    assert.deepEqual(v.serialize(), { kind: 'emptied' })
    assert.deepEqual(live(r), [])
    assert.equal((v.element as unknown as FNode).querySelector('.op-empty')?.hidden, false)
    assert.deepEqual(v.menu().map((m) => (m === 'sep' ? 'sep' : m.id)), ['issues.own-pick'])
    v.dispose()
  })
  test('a saved pick is read back; a chosen issue that closes falls back to the rule', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' }), mk({ id: 'b', owner: 's2' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1', { kind: 'chosen', id: 'b' })
    await tick()
    v.setVisible(true)
    assert.deepEqual(live(r), ['b'])
    r.emit('b', mk({ id: 'b', owner: 's2', stage: 'closed', updated: '2026-12-12T10:00:00.000Z' }))
    assert.deepEqual(live(r), ['a'])
    v.dispose()
  })
  test('"Abrir como guia" opens the shown issue', async () => {
    const r = rig([mk({ id: 'a', owner: 's1' })])
    r.state.agents.p1 = 's1'
    const v = r.view('panel', 'p1')
    await tick()
    v.setVisible(true)
    ;(v.menu().find((m) => m !== 'sep' && m.id === 'issues.own-open-tab') as { run(): void }).run()
    assert.deepEqual(r.opened, ['a'])
    v.dispose()
  })
})

describe('Issue da mesa and the badge', () => {
  test('the desk view shows the issue of the desk\'s owner', async () => {
    const r = rig([mk({ id: 'a', desk: 'd1', owner: 's1' }), mk({ id: 'b', desk: 'd1', owner: 's2' })])
    r.state.deskOwner = 's2'
    const v = r.view('desk', 'd1')
    await tick()
    v.setVisible(true)
    assert.deepEqual(live(r), ['b'])
    v.dispose()
  })
  test('the badge is the "com você" count of the current view\'s issue; it follows events and the focus; it goes with the last view', async () => {
    const r = rig([mk({ id: 'a', owner: 's1', withYou: 2 }), mk({ id: 'b', owner: 's2', withYou: 0 })])
    r.state.agents.p1 = 's1'
    r.state.agents.p2 = 's2'
    r.state.panel = 'p1'
    const v1 = r.view('panel', 'p1')
    const v2 = r.view('panel', 'p2')
    await tick()
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: 2 })
    r.emit('a', mk({ id: 'a', owner: 's1', withYou: 3, updated: '2026-12-11T10:00:00.000Z' }))
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: 3 })
    r.state.panel = 'p2'
    r.fire()
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: undefined })
    const sent = r.badges.length
    r.fire()
    assert.equal(r.badges.length, sent)
    assert.ok(r.badges.every((b) => b.pad === 'issues.tab-issue'))
    r.state.panel = 'p1'
    r.fire()
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: 3 })
    v1.dispose()
    assert.equal(r.seen.size, 1)
    v2.dispose()
    // The last view clears the badge and stops every hearing.
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: undefined })
    assert.deepEqual([r.seen.size, r.focus.size], [0, 0])
  })
  test('the pick of the current view decides the badge', async () => {
    const r = rig([mk({ id: 'a', owner: 's1', withYou: 1 }), mk({ id: 'b', owner: 's2', withYou: 4 })])
    r.state.agents.p1 = 's1'
    r.state.panel = 'p1'
    const v = r.view('panel', 'p1', { kind: 'chosen', id: 'b' })
    await tick()
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: 4 })
    v.dispose()
    assert.deepEqual(r.badges.at(-1), { pad: 'issues.tab-issue', count: undefined })
  })

  test('the badge is orange (attention) with a tooltip in the plural of its count', async () => {
    const r = rig([mk({ id: 'a', owner: 's1', withYou: 1 })])
    r.state.agents.p1 = 's1'
    r.state.panel = 'p1'
    const v = r.view('panel', 'p1')
    await tick()
    assert.deepEqual(r.marks.at(-1), { count: 1, attention: true, tooltip: '1 item espera por você' })
    r.emit('a', mk({ id: 'a', owner: 's1', withYou: 3, updated: '2026-12-11T10:00:00.000Z' }))
    assert.deepEqual(r.marks.at(-1), { count: 3, attention: true, tooltip: '3 itens esperam por você' })
    v.dispose()
  })
})

describe('default order of the issues pads', () => {
  const orders = Object.fromEntries((manifest.contributes?.pads ?? []).map(p => [p.id, p.order]))
  const stub = (id: string, side: 'left' | 'right', order: number, scope: PadDescriptor['scope'] = 'global'): PadDescriptor =>
    ({ id, title: id, icon: 'folder', defaultSide: side, scope, order }) as PadDescriptor
  test('Issues 12, Issue da guia 14 on the left after files (10) and before browser (20); Issue da mesa 7 on the right after push-pin (5)', () => {
    assert.deepEqual([orders[PAD_ID], orders[TAB_ISSUE_PAD_ID], orders[DESK_ISSUE_PAD_ID]], [12, 14, 7])
    const left = [stub('files', 'left', 10), stub('browser', 'left', 20), ...(manifest.contributes?.pads ?? []).filter(p => p.defaultSide === 'left')] as PadDescriptor[]
    assert.deepEqual(padsOn(left, emptySideBars(), 'left').map(p => p.id), ['files', PAD_ID, TAB_ISSUE_PAD_ID, 'browser'])
    const right = [stub('frame-pads.panel', 'right', 5, 'panel'), stub('frame-pads.desk', 'right', 10, 'desk'), ...(manifest.contributes?.pads ?? []).filter(p => p.defaultSide === 'right')] as PadDescriptor[]
    assert.deepEqual(padsOn(right, emptySideBars(), 'right').map(p => p.id), ['frame-pads.panel', DESK_ISSUE_PAD_ID, 'frame-pads.desk'])
  })
})
