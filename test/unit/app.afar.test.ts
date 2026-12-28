// The afar mode's own part (app/renderer/afar.ts): the PC's desk map drawn as a Layout, each pane rebuilt from what the map says
// or kept in place by its stand-in, and this screen's arrangement, small and read with tolerance.
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { AFAR_PANE_TYPE, AfarScreen, afarPaneLayout, afarWhyOf, arrangementOf, isAfar, layoutOfMap, paneOptionsOf, personIsHere, readArrangement, type AfarArrangement, type AfarPanes } from '../../app/renderer/afar.ts'
import { CORE_PANE_LAYOUTS } from '../../app/renderer/core-pane-layouts.ts'
import { deskMapOf } from '../../app/renderer/door/desk-map.ts'
import { migrateLayout, planRestore, type Layout } from '../../app/renderer/layout.ts'
import { PaneRegistry, type PaneLayout } from '../../app/renderer/pane-registry.ts'
import type { AfarStore } from '../../app/shared/api.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { DeskMap, DeskMapPane, Reply } from '../../src/daemon/protocol.ts'

const types = new PaneRegistry<PaneLayout>()
for (const t of [...CORE_PANE_LAYOUTS, afarPaneLayout, ...manifests.flatMap(m => m.contributes?.paneTypes ?? [])]) types.register({ hasSlot: false, ...t } as PaneLayout)
const panesWith = (slots: readonly string[], off: readonly string[] = []): AfarPanes => ({ type: id => (off.includes(id) ? undefined : types.get(id)), hasSlot: id => slots.includes(id) })
const panes = panesWith(['s1', 's2', 's3', 's4'])

const ISSUE: DeskMapPane = { id: 'issue:abc', type: 'issues-issue', title: '#12 Porta', shows: { issueId: 'i_1' } }
const NOTE: DeskMapPane = { id: 'note:n1', type: 'note', title: 'Compras' }
const HTML: DeskMapPane = { id: 'preview:h1', type: 'html-preview', title: 'Prévia: a.html' }
const term = (id: string, more: Partial<DeskMapPane> = {}): DeskMapPane => ({ id, type: 'terminal', title: `Agente ${id}`, ...more })

/** The PC: Casa (two frames, the second split in two groups), Obra (one split frame), one asleep, an agent's, a system desk and a drawer. */
const MAP: DeskMap = {
  desks: [
    { id: 'desk-1', name: 'Casa', kind: 'queue', color: 'orange', default: true, panes: [ISSUE, NOTE, term('s1', { noSuspend: true }), term('s2')],
      frames: [{ id: 'frame-1', groups: [{ id: '1', panes: ['s1', 'issue:abc'] }] }, { id: 'frame-4', groups: [{ id: '1', panes: ['note:n1'] }, { id: '3', panes: ['s2'] }] }] },
    { id: 'desk-7', name: 'Obra', kind: 'queue', color: 'teal', panes: [term('s3', { suspended: true }), term('pad-pane')],
      frames: [{ id: 'frame-2', groups: [{ id: 'a', panes: ['s3'] }] }] },
    { id: 'desk-8', name: 'Dorme', kind: 'queue', asleep: true, panes: [term('s4', { asleep: true })], frames: [{ id: 'frame-1', groups: [{ id: '1', panes: ['s4'] }] }] },
    { id: 'desk-9', name: 'Do agente', kind: 'queue', agent: true, panes: [], frames: [] },
    { id: 'browser', name: 'Navegador', kind: 'system', panes: [], frames: [] },
  ],
  drawer: [], drawers: [{ id: 'drawer', panes: [], frames: [] }, { id: 'drawer-2', panes: [NOTE], frames: [{ id: 'frame-1', groups: [{ id: '1', panes: ['note:n1'] }] }] }],
  onScreen: 'desk-7',
}
const layoutFor = (kept?: AfarArrangement, wide = true, map = MAP): Layout => {
  const layout = layoutOfMap(map, kept, wide, panes)
  assert.ok(layout)
  return layout
}
interface Node { type: string; data: Node[] & { id?: string; views?: string[]; activeView?: string }; size: number }
const frameSizes = (l: Layout, desk: string): number[] => (l.desks.find(d => d.id === desk)!.frames.grid.root as unknown as Node).data.map(n => n.size)
const view = (l: Layout, desk: string, frame: string) => l.desks.find(d => d.id === desk)!.frames.views[frame]!
const groupsOf = (l: Layout, desk: string, frame: string): Node[] => (view(l, desk, frame).grid.root as unknown as Node).data

describe('the PC\'s desks as a Layout', () => {
  test('the desks are the PC\'s: ids, names, colours, order, and what each one is', () => {
    const l = layoutFor()
    assert.deepEqual(l.desks.map(d => [d.id, d.name, d.color, d.asleep, d.agent, d.default]), [
      ['desk-1', 'Casa', 'orange', undefined, undefined, true], ['desk-7', 'Obra', 'teal', undefined, undefined, undefined],
      ['desk-8', 'Dorme', 'blue', true, undefined, undefined], ['desk-9', 'Do agente', 'blue', undefined, true, undefined],
    ])
    assert.deepEqual(Object.keys(l.systemDesks), ['browser'])
    assert.deepEqual([l.asleepPanes, l.suspendedPanes, l.noSuspendPanes], [['s4'], ['s3'], ['s1']])
  })

  test('told again as a map, the frames, the groups and the tabs are the ones the PC told; a pane of a pad is in no frame', () => {
    const back = deskMapOf(migrateLayout(layoutFor())!.layout, c => c)
    assert.deepEqual(back.desks.map(d => d.frames), MAP.desks.map(d => d.frames))
    assert.deepEqual(back.drawers?.find(d => d.id === 'drawer-2')?.frames, MAP.drawers![1]!.frames)
    assert.deepEqual(back.desks[1]!.panes.map(p => p.id), ['s3'])
  })

  test('the normal restore takes it as it is, and with no word on the waiting slots it drops no pane', () => {
    const l = layoutFor()
    const plan = planRestore(l, new Set(['s1']), () => false, null)
    assert.deepEqual([plan.orphaned, plan.migrated, plan.from], [[], false, 4])
    assert.deepEqual(plan.layout?.desks, l.desks)
  })

  test('frames side by side; the groups of a split frame stacked, or side by side when the desk has one frame', () => {
    const l = layoutFor()
    assert.equal(l.desks[0]!.frames.grid.orientation, 'HORIZONTAL')
    assert.equal(view(l, 'desk-1', 'frame-4').grid.orientation, 'VERTICAL')
    const one = layoutFor(undefined, true, { ...MAP, desks: [{ ...MAP.desks[0]!, frames: [MAP.desks[0]!.frames![1]!] }] })
    assert.equal(view(one, 'desk-1', 'frame-4').grid.orientation, 'HORIZONTAL')
  })

  test('a map of an older app, with no frames: every pane in one frame', () => {
    const { frames: _, ...old } = MAP.desks[0]!
    const l = layoutFor(undefined, true, { desks: [old], drawer: [NOTE] })
    assert.deepEqual(groupsOf(l, 'desk-1', 'frame-1').map(g => g.data.views), [['issue:abc', 'note:n1', 's1', 's2']])
    assert.deepEqual(Object.keys(Object.values(l.drawer!.frames.views)[0]!.panels), ['note:n1'])
  })

  test('a pane told twice is drawn once, and one the desk does not have is not drawn', () => {
    const l = layoutFor(undefined, true, { ...MAP, desks: [{ ...MAP.desks[1]!, frames: [{ id: 'f', groups: [{ id: '1', panes: ['s3', 'ghost'] }, { id: '2', panes: ['s3'] }] }] }] })
    assert.deepEqual(groupsOf(l, 'desk-7', 'f').map(g => g.data.views), [['s3']])
  })

  test('no desk of the queue: nothing to draw', () => {
    assert.equal(layoutOfMap({ desks: [MAP.desks[4]!], drawer: [] }, undefined, true, panes), undefined)
  })
})

describe('a pane out of the map', () => {
  const why = (p: DeskMapPane, on = panes) => { const o = paneOptionsOf(p, on); return [o.id, o.component === AFAR_PANE_TYPE, o.title, afarWhyOf(o.params)] }

  test('a terminal opens by its slot, an issue by what it shows', () => {
    assert.deepEqual({ ...paneOptionsOf(term('s1'), panes) }, { id: 's1', component: 'terminal', tabComponent: 'slot-tab', title: 'Agente s1', params: { slotId: 's1' } })
    const issue = paneOptionsOf(ISSUE, panes)
    assert.deepEqual([issue.id, issue.component, issue.params], ['issue:abc', types.get('issues-issue')!.component, { issueId: 'i_1' }])
  })

  test('one that cannot open here keeps its id and its title in a stand-in that says why', () => {
    assert.deepEqual(why(HTML), ['preview:h1', true, 'Prévia: a.html', 'pc'], 'known by its file, and it cannot open by the pane')
    assert.deepEqual(why({ id: 'web:1', type: 'web', title: 'Página' }), ['web:1', true, 'Página', 'pc'])
    assert.deepEqual(why({ ...ISSUE, shows: undefined } as never), ['issue:abc', true, '#12 Porta', 'pc'], 'nothing said of which issue')
    assert.deepEqual(why(ISSUE, panesWith([], ['issues-issue'])), ['issue:abc', true, '#12 Porta', 'off'])
    assert.deepEqual(why({ id: 'x:1', type: 'never-heard-of' }), ['x:1', true, 'x:1', 'off'])
    assert.deepEqual(why(term('gone')), ['gone', true, 'Agente gone', 'gone'])
  })

  test('the stand-in is found by its params, before the prefix of the id it keeps; any other pane is found as ever', () => {
    const saved = paneOptionsOf(HTML, panes)
    assert.equal(types.bySaved({ id: saved.id, params: saved.params as Record<string, unknown> })?.id, AFAR_PANE_TYPE)
    assert.deepEqual(types.optionsOf({ id: saved.id, title: 'Prévia: a.html', params: saved.params as Record<string, unknown> }), saved, 'moved to another desk it is still the stand-in')
    assert.equal(types.bySaved({ id: 'note:n1', params: { path: '/x.md' } })?.id, 'note')
    assert.equal(types.bySaved({ id: 's1', params: { slotId: 's1' } })?.id, 'terminal')
  })
})

describe('the arrangement of this screen', () => {
  const KEPT: AfarArrangement = { v: 1, desk: 'desk-1', front: { 'desk-1': 's2' }, sizes: { 'desk-1': { 'frame-1': 0.25, 'frame-4': 0.75, 'frame-4/1': 0.4, 'frame-4/3': 0.6 } } }

  test('the desk in front: the one kept here, else the PC\'s, else the first; never a sleeping one or an agent\'s', () => {
    assert.equal(layoutFor(KEPT).activeDesk, 'desk-1')
    assert.equal(layoutFor().activeDesk, 'desk-7')
    for (const desk of ['desk-8', 'desk-9', 'gone']) assert.equal(layoutFor({ v: 1, desk }).activeDesk, 'desk-7')
    assert.equal(layoutFor({ v: 1, desk: 'gone' }, true, { ...MAP, onScreen: 'desk-8' }).activeDesk, 'desk-1')
  })

  test('the pane in front of a desk brings its frame and its group forward', () => {
    const l = layoutFor(KEPT)
    assert.equal(l.desks[0]!.activeFrame, 'frame-4')
    assert.equal(view(l, 'desk-1', 'frame-4').activeGroup, '3')
    const tab = layoutFor({ v: 1, front: { 'desk-1': 'issue:abc' } })
    assert.deepEqual(groupsOf(tab, 'desk-1', 'frame-1').map(g => g.data.activeView), ['issue:abc'])
    assert.equal(layoutFor({ v: 1, front: { 'desk-1': 'closed-on-the-pc' } }).desks[0]!.activeFrame, 'frame-1')
  })

  test('the shares are applied when there is room, and a split they do not know is equal', () => {
    assert.deepEqual(frameSizes(layoutFor(KEPT), 'desk-1'), [300, 900])
    assert.deepEqual(groupsOf(layoutFor(KEPT), 'desk-1', 'frame-4').map(n => n.size), [320, 480])
    assert.deepEqual(frameSizes(layoutFor(KEPT, false), 'desk-1'), [600, 600])
    assert.deepEqual(frameSizes(layoutFor({ v: 1, sizes: { 'desk-1': { 'frame-1': 0.2, 'frame-9': 0.8 } } }), 'desk-1'), [600, 600])
  })

  test('what is read off the screen is what draws it again', () => {
    assert.deepEqual(arrangementOf(layoutFor(KEPT), MAP, true, undefined), KEPT)
    assert.deepEqual(arrangementOf(layoutFor(), MAP, true, undefined), { v: 1, desk: 'desk-7' }, 'as the PC told it, only the desk is said')
  })

  test('a narrow screen keeps the shares a wide one left; a wide one with equal splits lets them go', () => {
    assert.deepEqual(arrangementOf(layoutFor(KEPT, false), MAP, false, KEPT).sizes, KEPT.sizes)
    assert.equal(arrangementOf(layoutFor(), MAP, true, KEPT).sizes, undefined)
  })

  test('it names only desks and panes of the PC\'s map: no name, no title, nothing made on this screen', () => {
    const l = layoutFor(KEPT)
    const mine = { ...l, desks: [...l.desks, { ...l.desks[0]!, id: 'desk-99', name: 'Só aqui' }], activeDesk: 'desk-99' }
    const kept = arrangementOf(mine, MAP, true, KEPT)
    assert.deepEqual(kept, KEPT)
    assert.doesNotMatch(JSON.stringify(kept), /Casa|Obra|Compras|Agente|desk-99/)
  })

  test('another version or anything else is no arrangement; what cannot be read of one is left out', () => {
    for (const raw of [undefined, null, 7, 'x', [], {}, { v: 2, desk: 'desk-1' }, { desk: 'desk-1' }]) assert.equal(readArrangement(raw), undefined)
    assert.deepEqual(readArrangement({ v: 1, desk: 3, front: { a: 'b', c: 4 }, sizes: { d: { f: 0.5, g: 9, h: 'x' }, e: 1, z: {} }, names: ['Casa'] }), { v: 1, front: { a: 'b' }, sizes: { d: { f: 0.5 } } })
    assert.deepEqual(readArrangement(JSON.parse('{"v":1,"front":{"__proto__":"x"}}'))?.desk, undefined)
    assert.deepEqual(readArrangement(JSON.parse(JSON.stringify(KEPT))), KEPT)
  })
})

describe('the screen', () => {
  const ok = (desks: DeskMap | null): Reply => ({ t: 'ok', id: 1, desks }) as Reply
  const screen = (reply: Reply, kept?: unknown, over: Partial<AfarStore> = {}) => {
    const asked: unknown[] = []
    const saved: unknown[] = []
    const s = new AfarScreen({
      store: { loadArrangement: async () => kept, saveArrangement: async a => { saved.push(a) }, ...over },
      ask: async body => { asked.push(body); return reply }, panes, wide: () => true,
    })
    return { s, asked, saved }
  }

  test('it reads the desks with one request and writes nothing by opening', async () => {
    const { s, asked, saved } = screen(ok(MAP), { v: 1, desk: 'desk-1' })
    const l = await s.read()
    assert.equal(l?.activeDesk, 'desk-1')
    await s.save(l!)
    assert.deepEqual([asked, saved], [[{ t: 'desks-get' }], []])
  })

  test('a change here goes to the arrangement alone, once', async () => {
    const { s, asked, saved } = screen(ok(MAP), { v: 1, desk: 'desk-1' })
    const l = await s.read()
    await s.save({ ...l!, activeDesk: 'desk-7' })
    await s.save({ ...l!, activeDesk: 'desk-7' })
    assert.deepEqual(saved, [{ v: 1, desk: 'desk-7' }])
    assert.equal(asked.length, 1)
  })

  test('an arrangement that is wrong or cannot be read or kept is nobody\'s error', async () => {
    assert.equal((await screen(ok(MAP), 'lixo').s.read())?.activeDesk, 'desk-7')
    const { s } = screen(ok(MAP), undefined, { loadArrangement: () => Promise.reject(new Error('x')), saveArrangement: () => Promise.reject(new Error('cheio')) })
    const l = await s.read()
    assert.equal(l?.activeDesk, 'desk-7')
    const warn = console.warn
    console.warn = () => {}
    try { await s.save({ ...l!, activeDesk: 'desk-1' }) } finally { console.warn = warn }
  })

  test('before the PC told its desks there is nothing to draw and nothing to keep; the last map told is held', async () => {
    const { s, saved } = screen(ok(null))
    assert.equal(await s.read(), null)
    await s.save(layoutFor())
    assert.deepEqual([saved, s.map], [[], undefined])
    s.desksTold(MAP)
    assert.equal(s.map, MAP)
    await assert.rejects(screen({ t: 'error', id: 1, code: 'bad-request', message: 'velho' }).s.read(), /velho/)
  })
})

describe('the mode', () => {
  const g = globalThis as { window?: unknown }
  const had = g.window
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  afterEach(() => { if (had === undefined) delete g.window; else g.window = had; if (nav) Object.defineProperty(globalThis, 'navigator', nav) })
  const touched = (hasBeenActive: boolean): void => { Object.defineProperty(globalThis, 'navigator', { value: { userActivation: { hasBeenActive } }, configurable: true }) }

  test('only `tether.afar` says it', () => {
    assert.equal(isAfar(), false)
    g.window = { tether: {} }
    assert.equal(isAfar(), false)
    g.window = { tether: { afar: {} } }
    assert.equal(isAfar(), true)
  })

  test('afar the person is here from the first gesture on; on the PC, always', () => {
    touched(false)
    g.window = { tether: {} }
    assert.equal(personIsHere(), true)
    g.window = { tether: { afar: {} } }
    assert.equal(personIsHere(), false)
    touched(true)
    assert.equal(personIsHere(), true)
  })
})
