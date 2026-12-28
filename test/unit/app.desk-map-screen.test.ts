// What the desk map says for a screen that draws the PC's desks without its layout: the colour, the default desk, the frames with
// their groups in tab order, and what each pane shows (small ids, never a path). Built by the app, checked again by tetherd.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deskMapOf } from '../../app/renderer/door/desk-map.ts'
import { emptyLayout, type DeskLayout, type Layout } from '../../app/renderer/layout.ts'
import { wholeManifest } from '../../app/shared/ext-manifest.ts'
import { PANE_SHOWS_MAX, paneShows } from '../../app/shared/pane-shows.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { PaneTypeContribution } from '../../extensions/types.ts'
import { DeskService, desksPath, parseDeskMap } from '../../src/daemon/door/desks.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'

type Pane = [id: string, component?: string, params?: unknown, title?: string]
const leaf = (data: unknown) => ({ type: 'leaf', data, size: 100 })
const branch = (...data: unknown[]) => ({ type: 'branch', data, size: 100 })
/** A frame as dockview saves it: its groups, one beside the other, each with its tabs in order. */
const frame = (groups: Record<string, Pane[]>) => ({
  grid: { root: branch(...Object.entries(groups).map(([id, panes]) => leaf({ id, views: panes.map(([p]) => p), activeView: panes[0]?.[0] }))) },
  panels: Object.fromEntries(Object.values(groups).flat().map(([id, contentComponent = 'terminal', params, title]) => [id, { id, contentComponent, params, title }])),
})
/** The frames of a desk; `views` in another order than the grid's, as a file has them after a move. */
const framesOf = (frames: Record<string, Record<string, Pane[]>>) => ({
  grid: { root: branch(...Object.keys(frames).map(id => leaf({ id, component: 'frame' }))) },
  views: Object.fromEntries(Object.entries(frames).reverse().map(([id, groups]) => [id, frame(groups)])),
})
const desk = (id: string, frames: Record<string, Record<string, Pane[]>>, more: object = {}): DeskLayout =>
  ({ id, name: id.toUpperCase(), color: 'orange', frames: framesOf(frames), ...more }) as unknown as DeskLayout
const layoutOf = (desks: DeskLayout[], more: object = {}): Layout => ({ ...emptyLayout(), desks, activeDesk: desks[0]!.id, ...more }) as Layout

const types: PaneTypeContribution[] = manifests.flatMap(m => m.contributes?.paneTypes ?? [])
const ofComponent = (c: string) => types.find(t => t.component === c)
const build = (layout: Layout): DeskMap => deskMapOf(layout, c => ofComponent(c)?.id ?? c, undefined, (c, p) => ofComponent(c)?.fileOfParams?.(p), (c, p) => ofComponent(c)?.showsOfParams?.(p))

describe('the desk map for a screen: what the app says', () => {
  test('the colour and the default desk of a queue desk; an old numeric colour is read as its hue', () => {
    const map = build(layoutOf([desk('d1', {}, { default: true }), desk('d2', {}, { color: 1 })], { systemDesks: { sys: { frames: framesOf({}) } } }))
    assert.deepEqual(map.desks.map(d => [d.id, d.color, d.default]), [['d1', 'orange', true], ['d2', 'green', undefined], ['sys', undefined, undefined]])
  })

  test('the frames in the order of the grid, each with its groups, the panes in tab order; `panes` stays sorted and whole', () => {
    const map = build(layoutOf([desk('d1', { f2: { g7: [['z'], ['a']], g3: [['m']] }, f1: { g1: [['b']] }, f9: { g1: [] } }, { pads: { pad: { frames: framesOf({ p: { g: [['in-pad']] } }) } } })]))
    assert.deepEqual(map.desks[0]!.frames, [
      { id: 'f2', groups: [{ id: 'g7', panes: ['z', 'a'] }, { id: 'g3', panes: ['m'] }] },
      { id: 'f1', groups: [{ id: 'g1', panes: ['b'] }] },
    ])
    assert.deepEqual(map.desks[0]!.panes.map(p => p.id), ['a', 'b', 'in-pad', 'm', 'z'])
  })

  test('a system desk and a drawer say their frames too', () => {
    const map = build(layoutOf([desk('d1', {})], { systemDesks: { sys: { frames: framesOf({ f: { g: [['s2'], ['s1']] } }) } }, drawer: { frames: framesOf({ f: { g: [['w2'], ['w1']] } }) } }))
    assert.deepEqual(map.desks[1]!.frames, [{ id: 'f', groups: [{ id: 'g', panes: ['s2', 's1'] }] }])
    assert.deepEqual(map.drawers![0]!.frames, [{ id: 'f', groups: [{ id: 'g', panes: ['w2', 'w1'] }] }])
  })

  test('a pane says what it shows only by the params its type names; a note, a page and a view say nothing', () => {
    const map = build(layoutOf([desk('d1', { f: { g: [
      ['issue:i_1', 'issues-issue', { issueId: 'i_1', folds: { a: true } }],
      ['workflow:w_1', 'issues-workflow', { workflowId: 'w_1' }], ['workflow:all', 'issues-workflow', {}],
      ['board:b_1', 'boards-board', { boardId: 'b_1' }], ['effort:e_1', 'efforts-effort', { effortId: 'e_1' }],
      ['wb', 'efforts-workbench', { wb: { filter: 'texto livre' } }],
      ['channel:c_1', ofComponentOf('channel'), { channelId: 'c_1' }], ['proc:web', ofComponentOf('process'), { name: 'web', timeline: true }],
      ['n1', ofComponentOf('note'), { note: { path: 'C:/obra/plano.md' } }], ['w1', ofComponentOf('web'), { url: 'http://localhost:1/?token=abc' }],
    ] } })]))
    assert.deepEqual(Object.fromEntries(map.desks[0]!.panes.map(p => [p.id, p.shows])), {
      'issue:i_1': { issueId: 'i_1' }, 'workflow:w_1': { workflowId: 'w_1' }, 'workflow:all': undefined, 'board:b_1': { boardId: 'b_1' }, 'effort:e_1': { effortId: 'e_1' },
      wb: undefined, 'channel:c_1': { channelId: 'c_1' }, 'proc:web': { name: 'web' }, n1: undefined, w1: undefined,
    })
  })

  test('the types that say what they show are exactly these; an extension from outside declares none in its manifest.json', () => {
    assert.deepEqual(types.filter(t => t.showsOfParams).map(t => t.id).sort(), ['boards-board', 'channel', 'efforts-effort', 'issues-issue', 'issues-workflow', 'process'])
    const outside = wholeManifest({ id: 'x', displayName: 'X', contributes: { paneTypes: [{ id: 'x', component: 'x', tabComponent: 'x-tab', showsOfParams: 'oi' }] } })
    assert.equal('showsOfParams' in outside.contributes!.paneTypes![0]!, false)
  })
})
function ofComponentOf(type: string): string { return types.find(t => t.id === type)!.component }

describe('the desk map for a screen: what tetherd keeps', () => {
  const deskRaw = (more: object, panes: object[] = [{ id: 'a', type: 'terminal' }, { id: 'b', type: 'terminal' }]) => ({ desks: [{ id: 'd1', name: 'A', kind: 'queue', panes, ...more }], drawer: [] })

  test('a map of an older app, or an older desks.json, reads as it did', () => {
    assert.deepEqual(parseDeskMap(deskRaw({})), deskRaw({}))
  })

  test('what the app builds goes through as it is', () => {
    const map = build(layoutOf([desk('d1', { f: { g: [['b'], ['issue:i_1', 'issues-issue', { issueId: 'i_1' }]] } }, { default: true })]))
    assert.deepEqual(parseDeskMap(JSON.parse(JSON.stringify(map))), map)
  })

  test('an unknown colour and malformed frames are dropped and the map stays; a pane the desk lacks, or shown twice, is not in the frames', () => {
    assert.deepEqual(parseDeskMap(deskRaw({ color: 'url(x)', default: 'yes', frames: 'x' })), deskRaw({}))
    for (const frames of [[7], [null], [{ id: 'f' }], [{ id: 'f', groups: [{ id: 'g' }] }], [{ id: 'f', groups: [null] }]]) assert.equal(parseDeskMap(deskRaw({ frames }))!.desks[0]!.frames, undefined, JSON.stringify(frames))
    const frames = [{ id: 'f', groups: [{ id: 'g', panes: ['b', 'gone', 7, 'b'] }, { id: 'h', panes: ['gone'] }] }, { id: 'e', groups: [] }]
    assert.deepEqual(parseDeskMap(deskRaw({ frames }))!.desks[0]!.frames, [{ id: 'f', groups: [{ id: 'g', panes: ['b'] }] }])
  })

  test('of what a pane shows only small ids, numbers and booleans stay: no path, address, text nor object', () => {
    const shows = { id: 'i_1', n: 3, on: false, win: 'C:\\Users\\x', unix: '/home/x', unc: '\\\\srv\\x', home: '~/x', url: 'https://x.y/?token=1', text: 'texto livre', long: 'x'.repeat(129) }
    const first = Object.fromEntries(Object.entries(shows).slice(0, 7))
    const last = Object.fromEntries(Object.entries(shows).slice(7))
    const read = (s: unknown) => parseDeskMap(deskRaw({}, [{ id: 'a', type: 'x', shows: s }]))!.desks[0]!.panes[0]!
    assert.deepEqual(read(first).shows, { id: 'i_1', n: 3, on: false })
    assert.deepEqual(read(last), { id: 'a', type: 'x' })
    for (const bad of ['x', 7, null, ['i_1'], { o: { a: 1 }, l: ['x'], z: null, inf: Infinity, '': 'x', 'a b': 'x', '__proto__x/': 'y' }]) assert.equal('shows' in read(bad), false, JSON.stringify(bad))
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]))
    assert.equal(Object.keys(paneShows(many(PANE_SHOWS_MAX))!).length, PANE_SHOWS_MAX)
    assert.equal(paneShows(many(PANE_SHOWS_MAX + 1)), undefined)
  })

  test('the broadcast goes when a colour, the default desk, the frames or what a pane shows changes, not on a title or a file; the listeners hear only panes', async () => {
    const svc = new DeskService({ log: () => {} })
    const home = mkdtempSync(join(tmpdir(), 'desk-look-'))
    const sent: DeskMap[] = []
    let heard = 0
    svc.attach({ home, broadcast: (e: { map: DeskMap }) => { sent.push(e.map) }, list: () => [], meta: () => undefined } as never)
    svc.onDidChange(() => { heard++ })
    const note = (path: string, title: string): Pane => ['n', ofComponentOf('note'), { note: { path } }, title]
    const tell = async (d: DeskLayout) => { await svc.handleMap({ t: 'desk-map', map: build(layoutOf([d])) } as never, undefined as never); return [heard, sent.length] }
    const issue = (id: string): Pane => ['issue:x', 'issues-issue', { issueId: id }]
    assert.deepEqual(await tell(desk('d1', { f: { g: [note('C:/a.md', 'a'), issue('i_1')] } })), [1, 1])
    assert.deepEqual(await tell(desk('d1', { f: { g: [note('C:/b.md', 'b'), issue('i_1')] } })), [1, 1], 'a title and a file')
    assert.deepEqual(await tell(desk('d1', { f: { g: [note('C:/b.md', 'b'), issue('i_1')] } }, { color: 'red' })), [1, 2], 'the colour')
    assert.deepEqual(await tell(desk('d1', { f: { g: [note('C:/b.md', 'b'), issue('i_1')] } }, { color: 'red', default: true })), [1, 3], 'the default desk')
    assert.deepEqual(await tell(desk('d1', { f: { g: [issue('i_1'), note('C:/b.md', 'b')] } }, { color: 'red', default: true })), [1, 4], 'the order of the tabs')
    assert.deepEqual(await tell(desk('d1', { f: { g: [issue('i_2'), note('C:/b.md', 'b')] } }, { color: 'red', default: true })), [1, 5], 'what a pane shows')
    assert.deepEqual(await tell(desk('d1', { f: { g: [issue('i_2'), note('C:/b.md', 'b')] } }, { color: 'red', default: true })), [1, 5], 'the same again')
    assert.equal(svc.deskOf('n')?.color, 'red', 'the desk of a pane is the one of the last map')
    assert.equal(JSON.stringify(sent).includes('C:/'), false, 'no broadcast says a file')
    assert.equal(svc.map()!.desks[0]!.panes.find(p => p.id === 'n')!.file, 'C:/b.md', 'tetherd keeps it')
    await svc.flush()
    assert.deepEqual(parseDeskMap(JSON.parse(readFileSync(desksPath(home), 'utf8'))), svc.map(), 'and the whole map is on disk')
    assert.deepEqual(await tell(desk('d1', { f: { g: [note('C:/b.md', 'b')] } }, { color: 'red', default: true })), [2, 6], 'a pane gone: the listeners too')
    await svc.flush()
  })
})
