// The folds of a whole issue on its tab (the real pane, sections, plan, workflow, attachments and blocks over the fake DOM): what she
// folded is there when the tab is opened again, the button of the whole issue folds and opens everything and keeps it once, a block
// opened by the menu or by an agent brings its line along, and the arrows go from one end of the page to the other.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { doc as page, FNode, setupActs, type ActsRig } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'
import { attachmentItem } from '../../app/shared/tether-url.ts'
import { applyBlock } from '../../extensions/issues/item-rules.ts'
import { EditorSlot } from '../../extensions/issues/renderer/blocks.ts'
import { createFoldMemory, foldMemoryKey } from '../../extensions/issues/renderer/fold-memory.ts'
import type { IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import { MENU_SIGN } from '../../extensions/issues/renderer/item-strip.ts'
import { PlanAccordion } from '../../extensions/issues/renderer/plan-view.ts'
import { ISSUE_ID } from './issues-screen-fixture.ts'

/** What the blocks and the arrows ask of a node and the shared DOM does not have. */
class PNode extends FNode {
  scrollTop = 0
  get parentElement(): FNode | null { return this.parent ?? null }
  get offsetParent(): FNode | null { for (let e: FNode | undefined = this; e; e = e.parent) if (e.hidden) return null; return this.parent ?? null }
  prepend(n: FNode): void { this.insertBefore(n, this.nodes[0] ?? null) }
  click(): void { this.fire('click') }
  override matches(selector: string): boolean {
    return selector.split(',').some((raw) => {
      const s = raw.trim().replace(':scope > ', '')
      const m = /^\[data-(\w+)="([^"]*)"\]$/.exec(s)
      return m ? !this.isText && this.dataset[m[1]!] === m[2] : super.matches(s)
    })
  }
}

const eyes: { tell: (e: { isIntersecting: boolean; target: unknown }[]) => void; rows: Set<unknown> }[] = []
Object.assign(globalThis, {
  ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
  IntersectionObserver: class {
    readonly me: (typeof eyes)[number]
    constructor(tell: (typeof eyes)[number]['tell']) { this.me = { tell, rows: new Set() }; eyes.push(this.me) }
    observe(e: unknown): void { this.me.rows.add(e) }
    unobserve(e: unknown): void { this.me.rows.delete(e) }
    disconnect(): void { this.me.rows.clear() }
  },
})
/** Every row waiting to be seen is seen. */
const look = (): void => { for (const o of [...eyes]) o.tell([...o.rows].map((target) => ({ isIntersecting: true, target }))) }
const settle = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve() }

const AT = '2026-12-12T10:00:00.000Z'
/** One of everything that folds: a question, a deliverable with checks, a task of hers with a block alone (y1) and one with nothing (y2), a plan, a workflow and a file with a block. */
function every(): Scene {
  const s = new Scene('Marco\n  Montar\n  Pintar')
  s.ask('Qual cor?')
  s.deliverables({ text: 'A foto', description: 'abrir', passlist: ['nítida'] })
  s.item({ add: { section: 'yours', text: 'Comprar tinta' } })
  s.item({ add: { section: 'yours', text: 'Avisar' } })
  s.act((d, st) => applyBlock(d, { item: s.items.yours[0]!.id, on: true, text: 'a lista' }, st))
  const by = { at: AT, by: 'a1', byName: 'ana', updated: AT }
  s.items = { ...s.items, workflow: [{ id: 'r1', text: 'Medir', ...by }], dev: [{ id: 'dev1', text: 'Cortou', why: 'pressa', ...by }] } as never
  s.attachments = [{ name: 'a.md', size: 3, block: true, id: 'f1', ...by }] as never
  return s
}

interface Rig extends ActsRig { writes: () => number; saves: () => number; kept: () => { folds: Record<string, boolean>; plan: Record<string, boolean> }; all: FNode; open: (key: string) => string | null; y: string; q: string; d: string }
function storage() {
  const map = new Map<string, string>()
  const s = { writes: 0, map, getItem: (k: string): string | null => map.get(k) ?? null, setItem: (k: string, v: string): void => { s.writes++; map.set(k, v) } }
  return s
}
async function tab(scene = every(), store = storage(), host: Partial<IssueHost> = {}): Promise<Rig> {
  page.createElement = (tag) => new PNode(tag)
  page.activeElement = new PNode('body')
  let saves = 0
  const r = await setupActs(scene, {
    host: {
      folds: createFoldMemory(() => store), saved: () => { saves++ },
      mountPlan: (o) => new PlanAccordion(o),
      files: { pickFile: async () => null, pathOf: () => '', open: () => {}, openFolder: async () => ({ ok: true }) },
      editors: { slot: new EditorSlot(), factory: async (parent, o) => { const n = new PNode('textarea'); (parent as unknown as FNode).append(n); return { text: () => o.text, cursor: () => 0, insert: () => {}, replace: () => {}, focus: () => {}, dispose: () => {} } } },
      ...host,
    },
  })
  await settle()
  const line = (key: string): FNode => {
    const sec = r.el.all().find((e) => key.startsWith('s:') && e.dataset.sec === key.slice(2) && e.dataset.line !== undefined) ?? r.el.all().find((e) => key.startsWith('s:') && e.dataset.sec === key.slice(2))?.querySelector('[data-line]')
    const e = sec ?? r.el.all().find((x) => x.dataset.foldItem === key || (x.dataset.key !== undefined && `i:${x.dataset.key}` === key))
    assert.ok(e, `line ${key}`)
    return e
  }
  return Object.assign(r, {
    writes: () => store.writes, saves: () => saves, kept: () => JSON.parse(store.map.get(foldMemoryKey(ISSUE_ID))!), all: r.el.all().find((e) => e.dataset.all === 'issue')!,
    open: (key: string) => line(key).getAttribute('aria-expanded'), y: scene.items.yours[0]?.id ?? '', q: scene.items.questions[0]?.id ?? '', d: scene.items.deliverables[0]?.id ?? '',
  })
}
const SECTIONS = ['s:needs', 's:deliv', 's:plan', 's:yours', 's:files', 's:workflow']

test('closed and opened again, the tab keeps what she folded, of every section; what she did not touch follows the defaults', async () => {
  const scene = every(), store = storage()
  const a = await tab(scene, store)
  const press = (key: string): void => { a.el.all().find((e) => e.dataset.foldItem === key)!.fire('click') }
  press(`i:${a.q}`)
  press(`i:${a.d}`)
  press('i:dev1')
  a.el.all().find((e) => e.dataset.files === 'head')!.fire('click')
  a.el.all().find((e) => e.dataset.key === 'p1')!.querySelector('[data-fold]')!.fire('click')
  const p1 = a.open('i:p1')
  assert.deepEqual([a.open(`i:${a.q}`), a.open(`i:${a.d}`), a.open('i:dev1'), a.open('s:files')], ['false', 'true', 'false', 'false'])
  assert.equal(a.writes(), 5, 'one per gesture, none lost')
  a.pane.dispose()
  const b = await tab(scene, store)
  assert.deepEqual([b.open(`i:${b.q}`), b.open(`i:${b.d}`), b.open('i:dev1'), b.open('s:files'), b.open('i:p1')], ['false', 'true', 'false', 'false', p1])
  assert.deepEqual([b.open(`i:${b.y}`), b.open('s:needs')], ['false', 'true'])
  assert.equal(b.kept().folds[`i:${b.y}`], undefined, 'only what she chose is kept')
  b.pane.dispose()
})

test('the button of the whole issue folds every section and every item, then opens them all; each press is kept once', async () => {
  const r = await tab()
  assert.deepEqual([r.all.hidden, r.all.title, r.all.parent!.className, r.all.parent!.children.at(-1) === r.all], [false, 'Recolher tudo', 'is-title', true])
  r.all.fire('click'); await settle()
  assert.deepEqual([r.writes(), r.saves()], [1, 1])
  for (const s of SECTIONS) assert.equal(r.open(s), 'false', s)
  const { folds, plan } = r.kept()
  for (const k of [`i:${r.q}`, `i:${r.d}`, `p:${r.d}`, `i:${r.y}`, 'i:dev1']) assert.equal(folds[k], true, k)
  assert.equal(plan.p1, false)
  assert.equal(r.all.title, 'Expandir tudo')
  r.all.fire('click'); await settle()
  assert.deepEqual([r.writes(), r.saves()], [2, 2])
  for (const k of [...SECTIONS, `i:${r.q}`, `i:${r.d}`, `p:${r.d}`, `i:${r.y}`, 'i:dev1', 'i:p1', `i:${attachmentItem('a.md')}`]) assert.equal(r.open(k), 'true', k)
  assert.equal(r.pane.snapshot().blocks.frames, 0, 'the blocks wait to be seen')
  look(); await settle()
  assert.deepEqual(r.pane.snapshot().blocks.open.sort(), [attachmentItem('a.md'), r.y].sort())
  assert.equal(r.writes(), 2, 'seeing them is no choice of hers')
  // With only one section left open, the press still folds.
  r.all.fire('click'); await settle()
  r.el.all().find((e) => e.dataset.wf === 'head')!.fire('click')
  assert.equal(r.all.title, 'Recolher tudo')
  r.all.fire('click')
  assert.equal(r.open('s:workflow'), 'false')
  r.pane.dispose()
})

test('folding everything keeps the answer being written, in the same field', async () => {
  const r = await tab()
  r.by(r.row(r.q), '[data-act]').fire('click')
  const input = r.input(r.q)
  input.value = 'azul'
  r.all.fire('click'); await settle()
  assert.equal(r.open('s:needs'), 'false')
  r.all.fire('click'); await settle()
  assert.ok(r.input(r.q) === input && input.value === 'azul')
  r.pane.dispose()
})

test('with nothing to fold there is no button', async () => {
  // A closed issue with no vision has no section at all (an open one still offers to write the vision, which folds).
  const scene = new Scene()
  scene.close()
  const r = await tab(scene)
  assert.equal(r.el.all().find((e) => e.dataset.all === 'issue')!.hidden, true)
  r.pane.dispose()
})

test('a block opened by the menu opens its line, and closed by it folds the line that holds nothing else', async () => {
  const r = await tab()
  assert.equal(r.open(`i:${r.y}`), 'false')
  const dots = r.row(r.y).querySelector('.is-ia')!.children.find((b) => b.dataset.do === MENU_SIGN)!
  dots.fire('click')
  assert.equal(r.menus.at(-1)!.surface, 'item')
  r.menuRow('issues.block-toggle').run(); await settle()
  assert.deepEqual([r.open(`i:${r.y}`), r.pane.snapshot().blocks.open], ['true', [r.y]])
  dots.fire('click')
  r.menuRow('issues.block-toggle').run(); await settle()
  assert.deepEqual([r.open(`i:${r.y}`), r.pane.snapshot().blocks.open], ['false', []])
  r.head(r.y).fire('click'); look(); await settle()
  assert.deepEqual(r.pane.snapshot().blocks.open, [r.y], 'its line opens it too')
  r.pane.dispose()
})

test('a block an agent writes comes open in a line she left alone, and never opens what she folded', async () => {
  const scene = every()
  scene.issue = { ...scene.issue, channel: 'c1' }
  const r = await tab(scene, storage(), { channelBeside: () => true })
  const bare = scene.items.yours[1]!.id
  r.daemon.emit(scene.act((d, st) => applyBlock(d, { item: bare, on: true, text: 'x' }, st))); await settle()
  assert.deepEqual([r.pane.snapshot().blocks.open, r.open(`i:${bare}`)], [[bare], 'true'])
  r.head(r.d).fire('click'); r.head(r.d).fire('click')
  assert.equal(r.open(`i:${r.d}`), 'false')
  r.daemon.emit(scene.act((d, st) => applyBlock(d, { item: r.d, on: true, text: 'x' }, st))); await settle()
  assert.equal(r.open(`i:${r.d}`), 'false')
  r.pane.dispose()
})

test('the arrows walk the whole page, the plan included; Home and End are the page\'s', async () => {
  const r = await tab()
  const lines = r.el.querySelector('.is-secs')!.querySelectorAll('[data-line]').filter((e) => (e as PNode).offsetParent !== null)
  lines[0]!.focus()
  for (const l of lines.slice(1)) { page.activeElement.fire('keydown', { key: 'ArrowDown' }); assert.ok(page.activeElement === l, l.textContent) }
  const p2 = r.el.all().find((e) => e.dataset.key === 'p1')!
  p2.focus()
  p2.fire('keydown', { key: 'End' })
  assert.ok(page.activeElement === lines.at(-1))
  p2.focus()
  p2.fire('keydown', { key: 'Home' })
  assert.ok(page.activeElement === lines[0])
  r.pane.dispose()
})
