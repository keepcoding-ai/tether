// The action bar of a list's row: the rules (row-bar-rules.ts), the picker's rows (door/picker-bars.ts) and the members' rows of the
// channel's view (extensions/channels/renderer/member-bars.ts), with the app's real bar on a fake DOM. The fake has no layout: what
// folds in a short row is for the e2e (app.channels-member-bar). What is proven here is what each row shows, what a pin runs, that a
// mark reaches every row, and the cost: the menus' rows are read for the rows in view, never for the list.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FNode } from './issues-pane-rig.ts'
import { rereadPages } from '../../app/renderer/door/picker-rules.ts'
import type { ContextMenuEntry, ContextMenuRow, PickItem } from '../../app/renderer/ext-api.ts'
import { rowBarEntries, rowBarWidth, rowById, rowShare } from '../../app/renderer/row-bar-rules.ts'
import type { HostBar } from '../../extensions/channels/renderer/host.ts'
import type { MemberRow } from '../../extensions/channels/renderer/view-model.ts'

// ---- the page: elements are placed and 200 px wide; the observers are driven by hand ----
Object.defineProperties(FNode.prototype, {
  isConnected: { get: () => true }, clientWidth: { get: () => 200 }, offsetParent: { get: () => null },
  getClientRects: { value: () => [{}] }, parentElement: { get(this: FNode) { return this.parent ?? null } },
})
const resized = new Set<() => void>()
class FakeResize { cb: () => void; constructor(cb: () => void) { this.cb = cb } observe(): void { resized.add(this.cb) } unobserve(): void {} disconnect(): void { resized.delete(this.cb) } }
interface Seen { target: unknown; isIntersecting: boolean }
let watcher: { cb(e: Seen[]): void; targets: Set<unknown> } | undefined
class FakeIntersection {
  targets = new Set<unknown>()
  cb: (e: Seen[]) => void
  constructor(cb: (e: Seen[]) => void) { this.cb = cb; watcher = this }
  observe(t: unknown): void { this.targets.add(t) }
  unobserve(t: unknown): void { this.targets.delete(t) }
  disconnect(): void { this.targets.clear() }
}
Object.assign(globalThis, {
  HTMLElement: FNode, ResizeObserver: FakeResize, IntersectionObserver: FakeIntersection,
  getComputedStyle: () => ({ columnGap: '2px', marginLeft: '0', marginRight: '0' }),
  requestAnimationFrame: (f: () => void) => { f(); return 1 }, cancelAnimationFrame: () => {},
  window: { tether: { onUi: () => {}, setUi: () => {}, getUi: () => Promise.resolve({ menus: { version: 1 } }) } },
})
const layout = (): void => { for (const cb of [...resized]) cb() }
const { barStats, createActionBar } = await import('../../app/renderer/action-bar.ts')
const { applyMark, connectMenuState } = await import('../../app/renderer/menu-state.ts')
const { PickerBars } = await import('../../app/renderer/door/picker-bars.ts')
const { MemberBars } = await import('../../extensions/channels/renderer/member-bars.ts')
await connectMenuState()

const buttons = (e: unknown): string[] => (e as FNode).querySelectorAll('button.ab-act').map(b => (b.classList.contains('ab-more') ? '⋯' : b.dataset.id!))
const press = (e: unknown, id: string): void => { (e as FNode).querySelectorAll('button.ab-act').find(b => b.dataset.id === id)!.fire('click', { stopPropagation() {} }) }

test('the entries of a row\'s bar: no heading, every row by its id, the submenus too', () => {
  const ran: string[] = []
  const rows: ContextMenuRow[] = [
    { heading: 'Ana' }, { id: 'a.mute', icon: 'x', label: 'Calar', pin: 'icon', run: () => { ran.push('own') } }, 'sep',
    { id: 'a.group', icon: 'x', label: 'Grupo', run: () => {}, children: [{ heading: 'h' }, { id: 'a.in', icon: 'x', label: 'Dentro', run: () => {} }] },
  ]
  const out = rowBarEntries(rows, id => { ran.push(id) })
  assert.deepEqual(out.map(e => (e === 'sep' ? e : e.id)), ['a.mute', 'sep', 'a.group'])
  ;(out[0] as { run(): void }).run()
  ;((out[2] as { children: readonly { run(): void }[] }).children[1]!).run()
  assert.deepEqual(ran, ['a.mute', 'a.in'])
  assert.equal(rowById(rows, 'a.in')?.label, 'Dentro')
  assert.equal(rowById(rows, 'nope'), undefined)
})

test('the room a bar asks for follows what is pinned, a text counted', () => {
  assert.equal(rowBarWidth([{ text: false, label: 'Calar' }, { text: false, label: 'Tirar' }, { text: false, label: '' }]), 78)
  assert.ok(rowBarWidth([{ text: true, label: 'Calar' }]) > rowBarWidth([{ text: false, label: 'Calar' }]))
})

test('the name comes first: the detail leaves, then the buttons from the last, the "⋯" never', () => {
  // A row of the box: three pins and the "⋯" (104 px), "no canal" (46 px) beside a name of 73 px.
  const at = (line: number, room: number, name = 73, bar = true): [boolean, number] => { const s = rowShare({ line, room, name, detail: 46, want: 104, bar }); return [s.detail, Math.floor(s.bar / 26)] }
  assert.deepEqual(at(508, 370), [true, 4], 'the usual width: everything')
  assert.deepEqual(at(400, 233), [true, 4], 'just enough')
  assert.deepEqual(at(400, 232), [false, 4], 'the detail leaves first')
  assert.deepEqual(at(300, 177), [false, 4])
  assert.deepEqual(at(300, 176), [false, 3], 'then one button')
  assert.deepEqual(at(286, 152), [false, 3], 'the box at 300 px')
  assert.deepEqual(at(286, 152, 90), [false, 2], 'a longer name keeps fewer')
  assert.deepEqual(at(286, 152, 120), [false, 1])
  assert.deepEqual(at(286, 152, 400), [false, 1], 'the "⋯" stays even where the name is cut')
  assert.deepEqual(at(286, 152, 400, false), [false, 0], 'a row with no menu gives all its place')
  assert.equal(rowShare({ line: 300, room: 290, name: 40, detail: 0, want: 400, bar: true }).bar, 135, 'many pins: up to a share of the line')
})

test('the picker shares each row once per drawing, and again when the list gets another width', () => {
  let width = 508
  let reads = 0
  const sized = (e: FNode, client: () => number, scroll = 0): FNode => { Object.defineProperties(e, { clientWidth: { get: client }, scrollWidth: { get: () => { reads++; return scroll } } }); return e }
  const list = sized(new FNode('ul'), () => width)
  list.style.setProperty = (() => {}) as never
  const bars = new PickerBars<string>({
    create: createActionBar, surface: { id: 'ext:t:share', label: 'T' }, list: list as never, open: () => {}, run: () => {},
    rows: item => (item.value === 'outsider' ? [] : ['a', 'b', 'c'].map(id => ({ id: `t.${id}`, icon: 'x', label: id, pin: 'icon' as const, run: () => {} }))),
  })
  const row = (value: string, name: number): FNode => {
    const li = sized(new FNode('li'), () => width)
    const holder = bars.holder({ value, label: value }) as unknown as FNode
    const text = new FNode('span'); text.className = 'pk-text'
    const label = sized(new FNode('span'), () => 0, name); label.className = 'pk-label'
    const detail = sized(new FNode('span'), () => 0, 46); detail.className = 'pk-detail'
    sized(holder, () => 0); sized(text, () => width - 134)
    text.append(label as never, detail as never)
    li.append(text as never, holder as never)
    return li
  }
  const els = [row('m1', 72), row('m2', 110), row('outsider', 140)]
  list.replaceChildren(...els)
  bars.sweep()
  const seen = (): [string, boolean][] => els.map(li => [String((li.nodes[1] as FNode).style.width), li.classList.contains('no-detail')])
  assert.deepEqual(seen(), [['104px', false], ['104px', false], ['104px', false]])
  reads = 0
  bars.sweep()
  layout()
  assert.equal(reads, 0, 'the same rows at the same width: nothing is measured')
  width = 286
  layout()
  assert.deepEqual(seen(), [['78px', true], ['26px', true], ['0px', true]])
  width = 508
  layout()
  assert.deepEqual(seen()[1], ['104px', false])
  bars.dispose()
})

test('the pages are read again up to what was shown, and dropped when the ask moved on', async () => {
  const all = ['a', 'b', 'c', 'd', 'e'].map((v): PickItem<string> => ({ value: v, label: v }))
  const asked: (string | undefined)[] = []
  const page = async (q: { cursor?: string }): Promise<{ items: PickItem<string>[]; next?: string }> => {
    asked.push(q.cursor)
    const at = Number(q.cursor ?? 0)
    return { items: all.slice(at, at + 2), ...(at + 2 < all.length ? { next: String(at + 2) } : {}) }
  }
  const got = await rereadPages(page, { query: '', tags: [] }, 4, () => true)
  assert.deepEqual([got!.items.map(i => i.value), got!.next, asked], [['a', 'b', 'c', 'd'], '4', [undefined, '2']])
  assert.equal(await rereadPages(page, { query: '', tags: [] }, 4, () => false), undefined)
})

test('the picker: the pins are on the row, a mark reaches every row in view, a pin runs the row of the click, the rows out of view cost nothing', async () => {
  const SURFACE = 'ext:t:picker'
  let reads = 0
  const ran: string[] = []
  const opened: unknown[] = []
  const widths: string[] = []
  const muted = new Set<string>()
  const list = new FNode('ul')
  list.style.setProperty = ((_k: string, v: string) => { widths.push(v) }) as never
  const rows = (item: PickItem<string>, at?: { x: number; y: number }): ContextMenuRow[] => {
    reads++
    if (item.value === 'outsider') return []
    return [
      { heading: item.label }, { id: 't.go', icon: 'arrow-square-out', label: 'Ir', run: () => { ran.push(`go ${item.value} ${at?.y}`) } },
      { id: 't.mute', icon: 'speaker-slash', label: muted.has(item.value) ? 'Devolver a voz' : 'Calar', pin: 'icon', run: () => { ran.push(`mute ${item.value} ${at?.y}`) } },
    ]
  }
  const bars = new PickerBars<string>({
    create: createActionBar, surface: { id: SURFACE, label: 'T' }, rows, list: list as never,
    open: (item, _x, _y, _more, sub) => { opened.push([item.value, sub]) }, run: (id, run) => { ran.push(`via ${id}`); run() },
  })
  // A list of 500 whose window draws 12 rows: 12 menus read, 12 bars.
  const items = Array.from({ length: 500 }, (_, i): PickItem<string> => ({ value: `m${i}`, label: `membro ${i}` }))
  const draw = (from: number, to: number): FNode[] => {
    const els = items.slice(from, to).map(i => { const li = new FNode('li'); li.append(bars.holder(i) as never); return li })
    list.replaceChildren(...els)
    bars.sweep()
    layout()
    return els
  }
  const before = barStats.live
  let els = draw(0, 12)
  assert.deepEqual(buttons(els[0]), ['t.mute', '⋯'])
  assert.equal(bars.size, 12)
  assert.ok(reads <= 12, `one read per row in view (${reads})`)
  assert.equal(widths.at(-1), '52px')

  // Scrolled: the rows still in view keep their bar, the ones that left let theirs go.
  const kept = buttons(els[11]) && els[11]!.querySelector('.pk-more')
  reads = 0
  els = draw(10, 22)
  assert.equal(els[1]!.querySelector('.pk-more'), kept, 'the same "⋯": a menu open under it stays anchored')
  assert.deepEqual([bars.size, barStats.live - before, reads], [12, 12, 10])

  // "Ir" pinned in the menu: a button on every row in view, and only those are read again.
  reads = 0
  await applyMark(SURFACE, 't.go', 'pin', [{ id: 't.mute' }])
  for (const li of els) assert.deepEqual(new Set(buttons(li)), new Set(['t.go', 't.mute', '⋯']))
  assert.equal(reads, 12)
  assert.equal(widths.at(-1), '78px')
  await applyMark(SURFACE, 't.go', 'pin', [{ id: 't.mute' }])
  for (const li of els) assert.deepEqual(buttons(li), ['t.mute', '⋯'])

  // A pin runs the row read at the click, with the place of its button; the "⋯" opens the menu with no rows of its own.
  press(els[0], 't.mute')
  assert.deepEqual(ran, ['via t.mute', 'mute m10 20'])
  els[0]!.querySelector('.pk-more')!.fire('click', { stopPropagation() {} })
  assert.deepEqual(opened, [['m10', undefined]])

  // The state changed: the same bar says the other face. An agent with no menu keeps an empty place.
  muted.add('m10')
  bars.refresh()
  assert.equal(els[0]!.querySelectorAll('button.ab-act')[0]!.dataset.label, 'Devolver a voz')
  assert.deepEqual(buttons(bars.holder({ value: 'outsider', label: 'fora' })), [])
  bars.dispose()
  assert.equal(barStats.live, before)
})

test('the members\' rows: a bar only while the row is in view, kept across redraws, following the member and gone with him', () => {
  let reads = 0
  const member = (id: string, muted = false): MemberRow => ({ id, name: id, muted } as MemberRow)
  const bars = new MemberBars({
    sign: m => String(m.muted),
    build: (rec, onRefresh) => createActionBar({
      surface: 'ext:t:member', label: 'x', onRefresh, openMenu: () => {},
      entries: (): ContextMenuEntry[] => { reads++; return [{ id: 't.mute', icon: 'speaker-slash', label: rec.m.muted ? 'Devolver a voz' : 'Calar', pin: 'icon', run: () => {} }] },
    }) as HostBar,
  })
  const root = new FNode('div')
  const paint = (n: number): FNode[] => {
    const rows = Array.from({ length: n }, (_, i) => { const row = new FNode('div'); row.append(bars.holder(member(`m${i}`)) as never); return row })
    root.replaceChildren(...rows)
    bars.prune(root as never)
    return rows
  }
  let rows = paint(300)
  assert.deepEqual([bars.size, reads], [0, 0], 'drawing 300 members reads no menu')
  const see = (from: number, to: number, isIntersecting = true): void => watcher!.cb(rows.slice(from, to).map(r => ({ target: r.nodes[0], isIntersecting })))
  see(0, 8)
  assert.deepEqual([bars.size, reads], [8, 8])
  assert.deepEqual([buttons(rows[0]), buttons(rows[9])], [['t.mute', '⋯'], []])

  // A redraw moves the holders: nothing is read again. A member muted: his bar alone.
  const held = rows[0]!.nodes[0]
  rows = paint(300)
  assert.equal(rows[0]!.nodes[0], held)
  assert.equal(reads, 8)
  bars.sync(id => member(id, id === 'm3' || id === 'm200'))
  assert.equal(reads, 9)
  assert.equal(rows[3]!.querySelectorAll('button.ab-act')[0]!.dataset.label, 'Devolver a voz')

  // Out of view, or no longer a member, or no longer drawn: no bar.
  see(0, 4, false)
  assert.equal(bars.size, 4)
  bars.sync(id => (id === 'm4' ? undefined : member(id)))
  assert.deepEqual([bars.size, buttons(rows[4])], [3, []])
  rows = paint(6)
  assert.deepEqual([bars.size, watcher!.targets.size], [2, 6])
  bars.dispose()
  assert.equal(bars.size, 0)
})
