// The card's actions: where the one strip is, that it survives a repaint, that the issue is read only when a menu is asked for,
// and what is left with the issues' acts off. The page is a stand-in: layout, hover and real focus events are not proven here.
import assert from 'node:assert/strict'
import { beforeEach, describe, mock, test } from 'node:test'
import type { ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { CardActs } from '../../extensions/boards/renderer/card-acts.ts'
import { buildCard, cardSig, cardView } from '../../extensions/boards/renderer/card.ts'
import { reconcile } from '../../extensions/boards/renderer/dom.ts'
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

const NOW = new Date(2026, 11, 22, 15).getTime()
const sum = (n: number, title = `Issue ${n}`): Summary => ({
  id: `i_${n}`, number: n, title, stage: 'doing', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's', openedByName: 'Ana', tags: [],
  created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 22, 9).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 },
})

interface Opened { x: number; y: number; rows: readonly ContextMenuRow[]; opener: FakeElement }

function rig(o: { active?: boolean; menuRows?: (id: string) => Promise<ContextMenuRow[]> } = {}) {
  page.body = new FakeElement('body')
  page.activeElement = null
  const root = new FakeElement('div')
  const columns = [new FakeElement('div'), new FakeElement('div')]
  root.append(...columns)
  page.body.append(root)
  const log: string[] = []
  const opened: Opened[] = []
  const state = { visible: true, busy: false, active: o.active ?? true }
  const acts: IssueActsFeed = {
    get active() { return state.active },
    menu: async (id) => { log.push(`menu:${id}`); return o.menuRows ? o.menuRows(id) : [{ id: 'issues.card-open', icon: 'eye', label: id, run: () => {} }] },
    discuss: (id) => { if (!state.active) return false; log.push(`discuss:${id}`); return true },
    peek: (id) => { if (!state.active) return false; log.push(`peek:${id}`); return true },
    copyLink: (id) => { if (!state.active) return false; log.push(`copyLink:${id}`); return true },
  }
  const cardActs = new CardActs({
    root: root as unknown as HTMLElement, acts,
    menu: (x, y, rows, opener) => { opener.setAttribute('aria-expanded', 'true'); opened.push({ x, y, rows, opener: opener as unknown as FakeElement }) },
    open: (id) => { log.push(`open:${id}`) }, copy: (id) => { log.push(`copy:${id}`) }, say: (t) => { log.push(`say:${t}`) },
    visible: () => state.visible, busy: () => state.busy,
  })
  const paint = (column: number, items: Summary[]): void => {
    reconcile(columns[column]! as unknown as HTMLElement, items.map((s) => cardView(s, NOW, undefined, state.active)), (v) => v.id, cardSig, (v) => buildCard(v))
  }
  const card = (id: string): FakeElement => root.querySelector(`[data-open="${id}"]`)!
  const strips = (): FakeElement[] => root.querySelectorAll('.bd-qa')
  const where = (): string | undefined => strips()[0]?.parentElement?.dataset.open
  const button = (act: string): FakeElement => root.querySelector(`[data-qa="${act}"]`)!
  const over = (id: string): void => { card(id).fire('pointerover') }
  const leave = (): void => { root.fire('pointerleave') }
  const closeMenu = (): void => { opened.at(-1)!.opener.setAttribute('aria-expanded', 'false'); for (const w of watchers) if (w.on) w.changed() }
  const press = (key: string, target: FakeElement): boolean => cardActs.key({ key, target, preventDefault() {}, stopPropagation() {} } as unknown as KeyboardEvent)
  paint(0, [sum(1), sum(2)])
  return { root, cardActs, log, opened, state, paint, card, strips, where, button, over, leave, closeMenu, press }
}
const settled = (): Promise<void> => new Promise((r) => { setImmediate(r) })
const idsOf = (rows: readonly ContextMenuRow[]): (string | undefined)[] => rows.map((r) => (r as ContextMenuItem).id)

beforeEach(() => { watchers.length = 0 })

describe('the owner\'s piece on a card', () => {
  test('its Alt+click and right click stop there: the card neither peeks the issue nor opens its menu; M with the focus on it still does', async () => {
    const r = rig()
    const log: string[] = []
    const links = { get: () => ({ alive: true }), focus: () => true, peek: (s: string) => { log.push(`peek ${s}`) }, menu: (s: string) => { log.push(`menu ${s}`) } }
    const card = buildCard(cardView({ ...sum(3), owner: 's_a' }, NOW, links, true), links) as unknown as FakeElement
    r.root.children[0]!.append(card)
    const who = card.querySelector('.bd-who')!
    who.fire('click', { altKey: true })
    who.fire('contextmenu', { clientX: 3, clientY: 3 })
    assert.deepEqual(log, ['peek s_a', 'menu s_a'])
    assert.deepEqual(r.log, [])
    who.focus()
    assert.equal(r.press('m', who), true)
    await settled()
    assert.deepEqual(r.log, ['menu:i_3'])
  })
})

describe('where the strip is', () => {
  test('one strip, in the card under the pointer, gone when the pointer leaves; nothing is read', () => {
    const r = rig()
    assert.equal(r.strips().length, 0)
    r.over('i_1')
    assert.equal(r.where(), 'i_1')
    r.over('i_2')
    assert.equal(r.strips().length, 1)
    assert.equal(r.where(), 'i_2')
    r.leave()
    assert.equal(r.strips().length, 0)
    assert.deepEqual(r.log, [])
  })
  test('with the keyboard\'s focus, and it leaves with it', () => {
    const r = rig()
    const title = r.card('i_2').querySelector('.bd-t')!
    title.focus()
    title.fire('focusin')
    assert.equal(r.where(), 'i_2')
    page.activeElement = null
    r.root.fire('focusout', { relatedTarget: null })
    assert.equal(r.strips().length, 0)
  })
  test('a hidden board does nothing', () => {
    const r = rig()
    r.state.visible = false
    r.over('i_1')
    r.card('i_1').fire('contextmenu', { clientX: 5, clientY: 5 })
    assert.equal(r.strips().length, 0)
    assert.equal(r.press('m', r.card('i_1')), false)
    assert.deepEqual(r.log, [])
  })
})

describe('through a repaint', () => {
  test('the strip goes to the new node of the same issue, the focus with it, and is no child of the column', () => {
    const r = rig()
    r.over('i_1')
    const copy = r.button('copy')
    copy.focus()
    const old = r.card('i_1')
    r.cardActs.keep(() => { r.paint(0, [sum(1, 'Outro título'), sum(2)]) })
    assert.ok(r.card('i_1') !== old, 'a new node')
    assert.equal(r.where(), 'i_1')
    assert.equal(r.strips().length, 1)
    assert.ok(page.activeElement === copy)
    assert.equal(r.root.children[0]!.childElementCount, 2)
  })
  test('a card that changes column takes it along; one that leaves drops it', () => {
    const r = rig()
    r.over('i_1')
    r.cardActs.keep(() => { r.paint(0, [sum(2)]); r.cardActs.keep(() => { r.paint(1, [sum(1)]) }) })
    assert.equal(r.where(), 'i_1')
    r.cardActs.keep(() => { r.paint(1, []) })
    assert.equal(r.strips().length, 0)
  })
})

describe('the menu', () => {
  test('asked once, and only on opening: by right click, by "⋯" and by M', async () => {
    const r = rig()
    r.over('i_1')
    r.card('i_1').fire('contextmenu', { clientX: 30, clientY: 40 })
    await settled()
    assert.deepEqual(r.log, ['menu:i_1'])
    assert.deepEqual([r.opened[0]!.x, r.opened[0]!.y, r.opened[0]!.opener.className], [30, 40, 'bd-t'])
    r.closeMenu()
    r.button('more').fire('click')
    await settled()
    assert.ok(r.opened[1]!.opener === r.button('more'))
    r.closeMenu()
    r.over('i_2')
    assert.equal(r.press('m', r.root), true)
    await settled()
    assert.deepEqual(r.log, ['menu:i_1', 'menu:i_1', 'menu:i_2'])
    assert.equal(r.opened.length, 3)
  })
  test('M takes the focused card before the pointed one; never while typing or with a dialog of the board open', () => {
    const r = rig()
    r.over('i_1')
    assert.equal(r.press('m', new FakeElement('input')), false)
    r.state.busy = true
    assert.equal(r.press('m', r.root), false)
    r.state.busy = false
    r.card('i_2').querySelector('.bd-t')!.focus()
    assert.equal(r.press('M', r.root), true)
    assert.deepEqual(r.log, ['menu:i_2'])
  })
  test('a second request drops the late first one; a disposed pane opens nothing', async () => {
    const waiting = new Map<string, (rows: ContextMenuRow[]) => void>()
    const r = rig({ menuRows: (id) => new Promise((done) => { waiting.set(id, done) }) })
    const rows: ContextMenuRow[] = [{ id: 'issues.card-open', icon: 'eye', label: 'x', run: () => {} }]
    r.card('i_1').fire('contextmenu', { clientX: 1, clientY: 1 })
    r.card('i_2').fire('contextmenu', { clientX: 2, clientY: 2 })
    waiting.get('i_2')!(rows)
    waiting.get('i_1')!(rows)
    await settled()
    assert.deepEqual(r.opened.map((o) => o.x), [2])
    r.closeMenu()
    r.card('i_1').fire('contextmenu', { clientX: 3, clientY: 3 })
    r.cardActs.dispose()
    waiting.get('i_1')!(rows)
    await settled()
    assert.equal(r.opened.length, 1)
  })
  test('while it is open the card stays lit and keeps the strip, also through a repaint', async () => {
    const r = rig()
    r.over('i_1')
    r.button('more').fire('click')
    await settled()
    r.leave()
    r.cardActs.keep(() => { r.paint(0, [sum(1, 'Outro'), sum(2)]) })
    assert.equal(r.where(), 'i_1')
    assert.equal(r.card('i_1').classList.contains('held'), true)
    r.closeMenu()
    assert.equal(r.card('i_1').classList.contains('held'), false)
    assert.equal(r.strips().length, 0)
    assert.equal(watchers.filter((w) => w.on).length, 0)
  })
})

describe('the buttons and Alt+click', () => {
  const click = (target: FakeElement, o: Record<string, unknown> = {}): boolean => {
    let taken = false
    target.fire('click', { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { taken = true }, ...o })
    return taken
  }
  test('discuss and copy act on the card in hand; the link turns into a check for 1.8 s', () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const r = rig()
      r.over('i_2')
      assert.equal(click(r.button('talk')), true)
      click(r.button('copy'))
      assert.deepEqual(r.log, ['discuss:i_2', 'copyLink:i_2'])
      assert.equal(r.button('copy').title, 'Link copiado')
      mock.timers.tick(1799)
      assert.equal(r.button('copy').classList.contains('ok'), true)
      mock.timers.tick(1)
      assert.equal(r.button('copy').title, 'Copiar link')
      assert.equal(r.button('copy').classList.contains('ok'), false)
    } finally { mock.timers.reset() }
  })
  test('Alt+click peeks and is taken from the click that opens; a plain click is left to the pane', () => {
    const r = rig()
    assert.equal(click(r.card('i_1')), false)
    assert.equal(click(r.card('i_1'), { altKey: true }), true)
    assert.deepEqual(r.log, ['peek:i_1'])
    assert.match(r.card('i_1').querySelector('.bd-t')!.title, /Clique: abrir a issue\nAlt\+clique: espiar$/)
  })
  test('with the issues\' acts off: Abrir and Copiar link, no Discutir, Alt+click opens', async () => {
    const r = rig({ active: false })
    r.over('i_1')
    assert.equal(r.button('talk').hidden, true)
    assert.equal(r.card('i_1').querySelector('.bd-t')!.title.includes('Alt+clique'), false)
    assert.equal(click(r.card('i_1'), { altKey: true }), false)
    r.button('more').fire('click')
    await settled()
    assert.deepEqual(idsOf(r.opened[0]!.rows), ['boards.card-open', 'boards.card-copy'])
    for (const row of r.opened[0]!.rows) (row as ContextMenuItem).run()
    click(r.button('copy'))
    assert.deepEqual(r.log, ['open:i_1', 'copy:i_1', 'copy:i_1'])
    r.cardActs.dispose()
  })
})
