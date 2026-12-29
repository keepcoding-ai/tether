// What folds in the workflow of an issue: the section over the field being written, a deviation, a rule with a block, and everything at
// once; and the "…" of the strips.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FNode, type Ev } from './issues-pane-rig.ts'
import { ItemStrips, MENU_SIGN } from '../../extensions/issues/renderer/item-strip.ts'
import { localFolds } from '../../extensions/issues/renderer/fold-memory.ts'
import { WF_WRITING, WorkflowSection, type WfSectionPorts } from '../../extensions/issues/renderer/workflow-section.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'

const AT = '2026-12-12T10:00:00.000Z'
const issue = (block = true): IssueDocument => ({
  workflow: [{ id: 'r1', text: 'testar antes', at: AT, updated: AT, ...(block ? { block: true } : {}) }, { id: 'r2', text: 'avisar no canal', at: AT, updated: AT }],
  dev: [{ id: 'dev1', text: 'publicou sem revisar', why: 'era urgente', by: 'a1', byName: 'ana', at: AT, updated: AT }],
}) as unknown as IssueDocument

const seen: { tell: (e: { isIntersecting: boolean; target: unknown }[]) => void; rows: Set<unknown> }[] = []
Object.assign(globalThis, { IntersectionObserver: class {
  readonly me: (typeof seen)[number]
  constructor(tell: (typeof seen)[number]['tell']) { this.me = { tell, rows: new Set() }; seen.push(this.me) }
  observe(e: unknown): void { this.me.rows.add(e) }
  unobserve(e: unknown): void { this.me.rows.delete(e) }
  disconnect(): void { this.me.rows.clear() }
} })
const look = (): void => { for (const o of [...seen]) o.tell([...o.rows].map((target) => ({ isIntersecting: true, target }))) }

/** The blocks as the section asks of them. */
function fakeBlocks() {
  const open = new Map<string, FNode>()
  const listeners = new Set<(id: string, open: boolean) => void>()
  const told = (id: string, is: boolean): void => { for (const l of listeners) l(id, is) }
  return {
    open,
    show: (id: string) => { if (!open.has(id)) { open.set(id, new FNode('div')); told(id, true) } return undefined },
    close: async (id: string) => { open.delete(id); told(id, false) },
    elementOf: (id: string) => open.get(id) as never,
    onDidFold: (l: (id: string, is: boolean) => void) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
  }
}

function mount(doc = issue()) {
  const root = new FNode('div')
  const state = { folded: false }
  const blocks = fakeBlocks()
  const folds = localFolds()
  const menus: object[] = []
  const strips = new ItemStrips({ root: root as never, visible: () => true, template: () => [], rows: () => [], discuss: () => {}, other: () => {}, copy: async () => true, menu: (id, at) => { menus.push({ id, ...at }) } })
  const ports: WfSectionPorts = {
    linkify: (t) => document.createTextNode(t), strips, onMenu: () => {}, onRow: () => {}, bar: () => ({ element: new FNode('span'), dispose: () => {} }) as never, now: () => Date.parse(AT),
    folded: () => state.folded, toggle: () => { state.folded = !state.folded; sec.refold() }, save: async () => {}, say: () => {}, who: (_id, name) => ({ key: name, build: () => new FNode('i') as never }), openModel: () => {}, folds, blocks,
  }
  const sec: WorkflowSection = new WorkflowSection(ports)
  const el = sec.element as unknown as FNode
  root.append(el)
  sec.update(doc)
  const row = (id: string): FNode => el.querySelectorAll('.is-it').find((e) => e.dataset.id === id)!
  const line = (id: string): FNode => row(id).querySelector('.is-ih')!
  return { sec, el, state, blocks, folds, menus, row, line, open: (id: string) => line(id).getAttribute('aria-expanded'), all: () => el.querySelector('.is-all')!, press: (e: FNode): Ev => e.fire('click') }
}

test('folding the section over the field hides it, whole; opened again it is the same field with the same text', () => {
  const t = mount()
  t.sec.write()
  const field = t.el.querySelector('.is-wf-in')!
  field.value = 'pela metade'
  t.press(t.el.querySelector('.is-fh')!)
  const body = t.el.querySelector('.is-fbd')!
  assert.deepEqual([body.hidden, body.contains(field), t.sec.editing, t.sec.hasDraft], [true, true, true, true])
  const line = t.el.querySelector('.is-sl')!
  assert.deepEqual([line.hidden, line.textContent], [false, WF_WRITING])
  t.sec.update(issue(false))
  t.press(line)
  assert.equal(body.hidden, false)
  assert.equal(t.el.querySelector('.is-wf-in') === field, true)
  assert.equal(field.value, 'pela metade')
  t.state.folded = true; t.sec.refold()
  t.sec.write()
  assert.deepEqual([t.state.folded, field.value], [false, 'pela metade'], 'asked to write, the section opens')
})

test('folded, the section still says its first rule and how many more there are', () => {
  const t = mount()
  t.press(t.el.querySelector('.is-fh')!)
  assert.equal(t.el.querySelector('.is-sl')!.children.map((c) => c.textContent).join('|'), 'testar antes|e mais 2')
  assert.equal(t.all().disabled, true)
})

test('a deviation folds to what was done; a rule opens its block; one with nothing inside is no button', async () => {
  const t = mount()
  assert.deepEqual([t.open('dev1'), t.open('r1'), t.open('r2'), t.line('r2').tag], ['true', 'false', null, 'div'])
  t.press(t.line('dev1'))
  assert.deepEqual([t.open('dev1'), t.row('dev1').classList.contains('shut'), t.folds.of('i:dev1')], ['false', true, true])
  assert.match(t.row('dev1').textContent, /era urgente/, 'folding hides, it takes nothing away')
  t.press(t.line('r1'))
  assert.deepEqual([t.open('r1'), [...t.blocks.open.keys()], t.folds.of('i:r1')], ['true', ['r1'], false])
  // Closed by its sign or its menu, the line follows.
  await t.blocks.close('r1')
  assert.deepEqual([t.open('r1'), t.folds.of('i:r1')], ['false', true])
})

test('all at once: closed while anything is open, then open, a block only when its row is seen', async () => {
  const t = mount()
  assert.deepEqual([t.sec.hasFolds(), t.sec.anyOpen(), t.all().title], [true, true, 'Recolher tudo em Workflow'])
  t.press(t.all())
  assert.deepEqual([t.sec.anyOpen(), t.open('dev1'), t.open('r1')], [false, 'false', 'false'])
  assert.equal(t.all().title, 'Expandir tudo em Workflow')
  t.press(t.all())
  assert.deepEqual([t.open('dev1'), t.open('r1'), t.blocks.open.size], ['true', 'true', 0])
  look()
  assert.deepEqual([...t.blocks.open.keys()], ['r1'])
  t.press(t.all())
  await Promise.resolve()
  assert.deepEqual([t.sec.anyOpen(), t.blocks.open.size], [false, 0])
})

test('the "…" is the last sign and opens the item\'s menu', () => {
  const t = mount()
  const strip = t.row('r2').querySelector('.is-ia')!
  const dots = strip.children.at(-1)!
  assert.deepEqual([dots.dataset.do, dots.className], [MENU_SIGN, 'is-dots'])
  t.press(dots)
  assert.deepEqual(t.menus, [{ id: 'r2', x: 0, y: 20 }])
})
