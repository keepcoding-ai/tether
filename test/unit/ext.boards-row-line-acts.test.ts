// The strip and the menu on a row of the list and on a line of the panel: the same CardActs as a card's, the node in hand when the
// issue is drawn twice, the list's menu (the issue's heading, the row's own acts, the issue's rows), the pane's two exceptions and
// its keys. The page is a stand-in: hover, focus order and layout are not proven here.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { BoardPane } from '../../extensions/boards/renderer/board-pane.ts'
import { CardActs, type OwnRows } from '../../extensions/boards/renderer/card-acts.ts'
import { reconcile } from '../../extensions/boards/renderer/dom.ts'
import { buildRow, rowSig, rowView } from '../../extensions/boards/renderer/list-view.ts'
import { PanelView } from '../../extensions/boards/renderer/panel-view.ts'
import { panelOf } from '../../extensions/boards/view-rules.ts'
import type { IssueActsFeed } from '../../extensions/issues/renderer/issue-acts-feed.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { FakeElement, page } from './support/channel-dom.ts'

const watchers: FakeWatcher[] = []
class FakeWatcher {
  on = false
  readonly changed: () => void
  constructor(changed: () => void) { this.changed = changed; watchers.push(this) }
  observe(): void { this.on = true }
  disconnect(): void { this.on = false }
}
Object.assign(globalThis, { document: page, MutationObserver: FakeWatcher })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })
page.body = new FakeElement('body')

const NOW = new Date(2026, 11, 22, 15).getTime()
const sum = (n: number, extra: Partial<Summary> = {}): Summary => ({
  id: `i_${n}`, number: n, title: `Issue ${n}`, stage: 'doing', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 22, 9).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...extra,
})
const item = (id: string): ContextMenuItem => ({ id, icon: 'eye', label: id, run: () => {} })
const idsOf = (rows: readonly ContextMenuRow[]): string => rows.map((r) => (r === 'sep' ? '|' : 'heading' in r ? `# ${r.heading}` : r.id)).join()
const settled = (): Promise<void> => new Promise((r) => { setImmediate(r) })

interface Opened { rows: readonly ContextMenuRow[]; opener: FakeElement }

/** A list grouped by tag with issue 1 in both groups. */
function rig(o: { own?: (issue: string, row: HTMLElement) => OwnRows | undefined } = {}) {
  page.body = new FakeElement('body')
  page.activeElement = null
  const root = new FakeElement('div')
  page.body.append(root)
  const groups = ['a', 'b'].map((gk) => {
    const section = new FakeElement('section')
    section.className = 'bd-gg'
    section.dataset.gk = gk
    const rows = new FakeElement('div')
    section.append(rows)
    root.append(section)
    return rows
  })
  const log: string[] = []
  const opened: Opened[] = []
  const acts: IssueActsFeed = {
    active: true,
    menu: async (id) => { log.push(`menu:${id}`); return [{ heading: '#1 Issue 1' }, item('issues.card-open'), 'sep', item('issues.tags')] },
    discuss: () => true,
    peek: (id) => { log.push(`peek:${id}`); return true },
    copyLink: () => true,
  }
  const cardActs = new CardActs({
    root: root as unknown as HTMLElement, acts,
    menu: (_x, _y, rows, opener) => { opener.setAttribute('aria-expanded', 'true'); opened.push({ rows, opener: opener as unknown as FakeElement }) },
    open: () => {}, copy: () => {}, say: () => {}, visible: () => true, busy: () => false,
    ...(o.own ? { own: o.own } : {}),
  })
  const paint = (group: number, items: Summary[]): void => {
    reconcile(groups[group]! as unknown as HTMLElement, items.map((s) => rowView(s, NOW, false, undefined, undefined, undefined, true)), (v) => v.id, rowSig, (v) => buildRow(v))
  }
  const row = (group: number): FakeElement => groups[group]!.querySelector('.bd-lr')!
  const strips = (): number => root.querySelectorAll('.bd-qa').length
  const where = (): number => groups.findIndex((g) => g.querySelector('.bd-qa') !== null)
  paint(0, [sum(1)])
  paint(1, [sum(1)])
  return { root, cardActs, log, opened, paint, row, strips, where }
}
const click = (target: FakeElement, o: Record<string, unknown> = {}): boolean => {
  let taken = false
  target.fire('click', { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { taken = true }, ...o })
  return taken
}

beforeEach(() => { watchers.length = 0 })

describe('a row drawn twice', () => {
  test('the strip and the menu stay on the row in hand, through a repaint that keeps it and one that rebuilds it', async () => {
    const r = rig()
    r.row(1).fire('pointerover')
    assert.equal(r.where(), 1)
    r.row(1).querySelector('[data-qa="more"]')!.fire('click', { preventDefault() {} })
    await settled()
    r.cardActs.keep(() => {})
    assert.equal(r.where(), 1)
    const old = r.row(1)
    r.cardActs.keep(() => { r.paint(0, [sum(1, { title: 'Outro' })]); r.paint(1, [sum(1, { title: 'Outro' })]) })
    assert.ok(r.row(1) !== old, 'a new node')
    assert.equal(r.where(), 1)
    assert.equal(r.strips(), 1)
    assert.equal(r.row(1).classList.contains('lit'), true)
    assert.equal(r.row(0).classList.contains('lit'), false)
    assert.equal(r.row(1).classList.contains('held'), false, 'held is the drag\'s')
  })
  test('the menu hangs from the title of the row asked, not of the first one', async () => {
    const r = rig()
    r.row(1).fire('contextmenu', { clientX: 1, clientY: 1 })
    await settled()
    assert.ok(r.opened[0]!.opener === r.row(1).querySelector('.bd-lt'))
  })
})

describe('the menu of a row', () => {
  const ask = async (own: OwnRows | undefined): Promise<{ ids: string; read: number }> => {
    const r = rig({ own: () => own })
    r.row(0).fire('contextmenu', { clientX: 1, clientY: 1 })
    await settled()
    return { ids: idsOf(r.opened[0]!.rows), read: r.log.length }
  }
  test('heading, the row\'s own acts, a separator, the rest of the issue\'s menu', async () => {
    assert.deepEqual(await ask({ whole: false, rows: [item('boards.choose')] }), { ids: '# #1 Issue 1,boards.choose,|,issues.card-open,|,issues.tags', read: 1 })
  })
  test('a whole menu of the surface\'s reads no issue; a surface with nothing to add shows the issue\'s alone', async () => {
    assert.deepEqual(await ask({ whole: true, rows: [item('boards.tags')] }), { ids: 'boards.tags', read: 0 })
    assert.deepEqual(await ask(undefined), { ids: '# #1 Issue 1,issues.card-open,|,issues.tags', read: 1 })
  })
  test('Alt+click peeks the row; on its cells and in its open answer it does nothing of the sort; their right click is left alone', async () => {
    const r = rig()
    assert.equal(click(r.row(0), { altKey: true }), true)
    assert.equal(click(r.row(0).querySelector('.bd-tg')!, { altKey: true }), false)
    const panel = new FakeElement('div')
    panel.className = 'bd-ra'
    const field = new FakeElement('input')
    panel.append(field)
    r.row(0).append(panel)
    assert.equal(click(field, { altKey: true }), false)
    field.fire('contextmenu', { clientX: 2, clientY: 2 })
    await settled()
    assert.deepEqual(r.log, ['peek:i_1'])
    assert.match(r.row(0).querySelector('.bd-lt')!.title, /Alt\+clique: espiar$/)
  })
})

describe('a line of the panel', () => {
  test('gets the strip; with the same issue in two sections it stays in the one in hand', () => {
    page.body = new FakeElement('body')
    const view = new PanelView()
    const root = view.element as unknown as FakeElement
    page.body.append(root)
    const cardActs = new CardActs({ root: root as unknown as HTMLElement, menu: () => {}, open: () => {}, copy: () => {}, say: () => {}, visible: () => true, busy: () => false })
    const waiting = (title: string): Summary => sum(1, { title, withYou: 1, questions: 1 })
    const paint = (title: string): void => { view.paint(panelOf([waiting(title)], ['doing'], NOW), ['doing'], {}, NOW) }
    paint('Um')
    const lines = (): FakeElement[] => root.querySelectorAll('.bd-pr')
    assert.equal(lines().length, 2, 'it waits for her and it is under way')
    lines()[1]!.fire('pointerover')
    cardActs.keep(() => { paint('Outro') })
    assert.equal(lines()[1]!.querySelectorAll('.bd-qa').length, 1)
    assert.equal(lines()[0]!.querySelectorAll('.bd-qa').length, 0)
  })
})

describe('the pane of the board', () => {
  type Own = (this: unknown, id: string, row: FakeElement) => OwnRows | undefined
  const rowOwn = (BoardPane.prototype as unknown as { rowOwn: Own }).rowOwn
  const own = (chosen: string[], active: boolean, cls = 'bd-lr'): OwnRows | undefined => {
    const row = new FakeElement('div')
    row.className = cls
    return rowOwn.call({
      listV: { groupOfRow: () => undefined, scopeOf: () => ['i_0', 'i_1', 'i_2'], sorted: () => undefined },
      shownById: new Map([['i_1', sum(1, { withYou: 1, questions: 1 })]]), chosen: new Set(chosen), summariesOf: () => [sum(1)], host: { issueActs: { active } },
    }, 'i_1', row)
  }
  test('one row, the acts on: only what the issue\'s menu does not have; "Soltar" when it is the chosen one', () => {
    const one = own([], true)!
    assert.equal(one.whole, false)
    assert.equal(idsOf(one.rows), 'boards.answer,boards.put-first,boards.put-last,boards.choose')
    assert.equal((own(['i_1'], true)!.rows.at(-1) as ContextMenuItem).label, 'Soltar')
    assert.equal(own(['i_1'], true)!.whole, false)
    assert.equal(own(['i_2', 'i_0'], true)!.whole, false, 'others chosen, not this one')
  })
  test('one of several chosen, or the acts off: today\'s menu, whole', () => {
    for (const rows of [own(['i_1', 'i_2'], true)!, own([], false)!]) {
      assert.equal(rows.whole, true)
      assert.match(idsOf(rows.rows), /boards\.tags,boards\.desk,boards\.owner/)
    }
    assert.equal(own([], true, 'bd-pr'), undefined)
  })
  test('Space on a button of the strip presses it; on the title it chooses the row', () => {
    const element = new FakeElement('div')
    const row = new FakeElement('div')
    row.className = 'bd-lr'
    row.dataset.key = 'i_1'
    const title = new FakeElement('button')
    const strip = new FakeElement('span')
    strip.className = 'bd-qa float'
    const more = new FakeElement('button')
    strip.append(more)
    row.append(title, strip)
    element.append(row)
    const chosen: string[] = []
    const press = (t: FakeElement): boolean => (BoardPane.prototype as unknown as { listKey(this: unknown, e: unknown, t: FakeElement): boolean }).listKey.call(
      { listV: { element }, view: () => 'list', chooseRow: (id: string) => { chosen.push(id) } },
      { key: ' ', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} }, t)
    assert.equal(press(more), false)
    assert.equal(press(title), true)
    assert.equal(chosen.join(), 'i_1')
  })
})
