import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LEVELS, MenuStateDoc, collapseOrder, barLayout, groupId, pinTip, movePin, moveStar, resolve, setMark, setPin, stateFor,
  type Action, type Group, type MenuStateDocInput, type Resolved, type ResolvedMenuState, type Row,
} from '../../app/shared/actions/index.ts'

const NOVO = groupId('Novo')
const DORMIR = groupId('Dormir')
const SOLO = groupId('Solo')
const VAZIO = groupId('Vazio')

const groups: Group[] = [
  { id: NOVO, label: 'Novo', icon: 'plus' },
  { id: DORMIR, label: 'Dormir', icon: 'moon' },
  { id: SOLO, label: 'Solo' },
  { id: VAZIO, label: 'Vazio', icon: 'x' },
]

const actions: Action[] = [
  { id: 'tab.rename', label: 'Renomear', icon: 'pencil' },
  { id: 'tab.peek', label: 'Espiar' },
  { id: 'new.note', label: 'Nota', icon: 'note', group: NOVO },
  { id: 'new.agent', label: 'Agente', icon: 'robot', group: NOVO },
  { id: 'sleep.hibernate', label: 'Hibernar', group: DORMIR },
  { id: 'sleep.suspend', label: 'Suspender', group: DORMIR },
  { id: 'solo.only', label: 'Sozinha', icon: 'star', group: SOLO },
  { id: 'tab.close', label: 'Fechar', icon: 'x', closeLast: true },
  { id: 'tab.close-others', label: 'Fechar as outras', close: true },
]

const layout = [['tab.rename', 'tab.peek'], [NOVO, DORMIR, SOLO, VAZIO]]
const empty: ResolvedMenuState = { pins: [], starred: [], hidden: [] }
const st = (s: Partial<ResolvedMenuState>): ResolvedMenuState => ({ ...empty, ...s })
const run = (s: Partial<ResolvedMenuState>, opts = {}) => resolve(actions, groups, st(s), { layout, ...opts })

/** A readable flat picture of blocks: 'id' for an action row, 'group:X[a,b]' for a submenu, '|' between blocks. */
function show(rows: Row[]): string[] {
  return rows.map(r => (r.kind === 'action' ? r.action.id : `${r.group.id}[${r.actions.map(a => a.id).join(',')}]`))
}
function showBlocks(blocks: Row[][]): string {
  return blocks.map(b => show(b).join(' ')).join(' | ')
}
const allIds = (blocks: Row[][]) => blocks.flat().flatMap(r => (r.kind === 'action' ? [r.action.id] : r.actions.map(a => a.id)))
function where(r: Resolved, id: string) {
  return {
    strip: r.strip.some(p => p.id === id),
    starred: allIds([r.starred]).includes(id),
    body: allIds(r.body).includes(id),
    hidden: allIds(r.hidden).includes(id),
  }
}

test('resolve: no marks, the body follows the layout; one-item group is a loose row; empty group and block vanish', () => {
  const r = run({})
  assert.equal(showBlocks(r.body), 'tab.rename tab.peek | group:Novo[new.note,new.agent] group:Dormir[sleep.hibernate,sleep.suspend] solo.only')
  assert.deepEqual(r.strip, [])
  assert.deepEqual(r.starred, [])
  assert.deepEqual(r.hidden, [])
  assert.equal(r.hiddenCount, 0)
})

test('resolve: the 8 combinations of the three marks on one action', () => {
  const id = 'tab.rename'
  for (const hide of [false, true]) for (const star of [false, true]) for (const pin of [false, true]) {
    const r = run({ hidden: hide ? [id] : [], starred: star ? [id] : [], pins: pin ? [{ id, side: 'right', menuSide: 'left', mode: 'none', text: false }] : [] })
    const expected = { strip: pin, starred: star, body: !star && !hide, hidden: !star && hide }
    assert.deepEqual(where(r, id), expected, `hide=${hide} star=${star} pin=${pin}`)
    assert.equal(r.hiddenCount, expected.hidden ? 1 : 0)
  }
})

test('resolve: a dynamic row ignores hide, star and pin on its own id, in all 8 combinations; its group\'s marks hold', () => {
  const id = 'tab.wake:p1'
  const withDynamic: Action[] = [...actions, { id, label: 'bancada', dynamic: true }, { id: 'tab.wake:p2', label: 'obra', dynamic: true, group: DORMIR }]
  for (const hide of [false, true]) for (const star of [false, true]) for (const pin of [false, true]) {
    const r = resolve(withDynamic, groups, st({ hidden: hide ? [id] : [], starred: star ? [id] : [], pins: pin ? [{ id, side: 'right', menuSide: 'left', mode: 'none', text: false }] : [] }), { layout })
    assert.deepEqual(where(r, id), { strip: false, starred: false, body: true, hidden: false }, `hide=${hide} star=${star} pin=${pin}`)
    assert.equal(r.hiddenCount, 0)
  }
  const grouped = resolve(withDynamic, groups, st({ hidden: [DORMIR] }), { layout })
  assert.equal(where(grouped, 'tab.wake:p2').hidden, true, 'a hidden group still takes its dynamic rows with it')
})

test('resolve: a hidden group reposes whole under hidden, with the same structure', () => {
  const r = run({ hidden: [NOVO] })
  assert.equal(showBlocks(r.body), 'tab.rename tab.peek | group:Dormir[sleep.hibernate,sleep.suspend] solo.only')
  assert.equal(showBlocks(r.hidden), 'group:Novo[new.note,new.agent]')
  assert.equal(r.hiddenCount, 2)
})

test('resolve: a starred action in a hidden group is not hidden', () => {
  const r = run({ hidden: [NOVO], starred: ['new.note'] })
  assert.equal(showBlocks(r.hidden), 'new.agent')
  assert.equal(r.hiddenCount, 1)
  assert.deepEqual(show(r.starred), ['new.note'])
})

test('resolve: a starred group is a quick submenu with all its actions, out of the body', () => {
  const r = run({ starred: [DORMIR, 'tab.peek'] })
  assert.deepEqual(show(r.starred), ['group:Dormir[sleep.hibernate,sleep.suspend]', 'tab.peek'])
  assert.equal(showBlocks(r.body), 'tab.rename | group:Novo[new.note,new.agent] solo.only')
})

test('resolve: a starred group keeps even its hidden actions out of hidden', () => {
  const r = run({ starred: [DORMIR], hidden: ['sleep.suspend'] })
  assert.equal(r.hiddenCount, 0)
})

test('resolve: a pinned group is a group pin with its actions, and stays in the body', () => {
  const r = run({ pins: [{ id: NOVO, side: 'left', menuSide: 'left', mode: 'primary', text: false }] })
  assert.equal(r.strip.length, 1)
  const p = r.strip[0]!
  assert.equal(p.isGroup, true)
  assert.equal(p.side, 'left')
  assert.equal(p.mode, 'primary')
  assert.deepEqual(show([p.row]), ['group:Novo[new.note,new.agent]'])
  assert.ok(where(r, 'new.note').body)
})

test('resolve: a group pin with one item (or none) is not available', () => {
  const pins = [SOLO, VAZIO].map(id => ({ id, side: 'right' as const, menuSide: 'left' as const, mode: 'none' as const, text: false }))
  assert.deepEqual(run({ pins }).strip, [])
})

test('resolve: text is forced on a pin without icon', () => {
  const r = run({ pins: [{ id: 'tab.peek', side: 'right', menuSide: 'left', mode: 'none', text: false }, { id: 'tab.rename', side: 'right', menuSide: 'left', mode: 'none', text: false }] })
  assert.deepEqual(r.strip.map(p => [p.id, p.text, p.hasIcon]), [['tab.peek', true, false], ['tab.rename', false, true]])
})

test('resolve: a pinned toggle keeps its on state and a pinned disabled action keeps its place in the strip', () => {
  const pins = (['tab.rename', 'tab.peek', 'new.note'] as const).map(id => ({ id, side: 'right' as const, menuSide: 'left' as const, mode: 'none' as const, text: false }))
  const marked = actions.map(a => (a.id === 'tab.rename' ? { ...a, checked: true } : a.id === 'tab.peek' ? { ...a, disabled: true } : a))
  const r = resolve(marked, groups, st({ pins }), { layout })
  assert.deepEqual(r.strip.map(p => p.id), ['tab.rename', 'tab.peek', 'new.note'], 'the disabled pin stays at its position')
  const action = (i: number) => (r.strip[i]!.row.kind === 'action' ? r.strip[i]!.row.action : undefined)
  assert.equal(action(0)?.checked, true)
  assert.equal(action(1)?.disabled, true)
  assert.equal(where(r, 'tab.peek').body, true, 'and in the body of the menu')
})

test('resolve: unknown ids are ignored, and stateFor keeps them in the state', () => {
  const doc: MenuStateDocInput = { version: 1, menus: { tab: { pins: [{ id: 'gone.ext' }], starred: ['gone.ext'], hidden: ['gone.ext', groupId('Gone')] } } }
  const s = stateFor(doc, 'tab')
  const r = resolve(actions, groups, s, { layout })
  assert.deepEqual(r.strip, [])
  assert.deepEqual(r.starred, [])
  assert.equal(r.hiddenCount, 0)
  assert.deepEqual(s.starred, ['gone.ext'])
  const after = setMark(doc, 'tab', 'tab.rename', 'star')
  assert.deepEqual(after.menus?.tab?.starred, ['gone.ext', 'tab.rename'])
  assert.deepEqual(after.menus?.tab?.hidden, ['gone.ext', groupId('Gone')])
})

test('resolve: Fechar is last of the close block even with shuffled input and its id hidden or starred', () => {
  const shuffled = [actions[7]!, actions[0]!, actions[8]!, actions[3]!]
  const r = resolve(shuffled, groups, st({ hidden: ['tab.close', 'tab.close-others'], starred: ['tab.close'] }))
  assert.deepEqual(r.close.map(a => a.id), ['tab.close-others', 'tab.close'])
  assert.equal(r.hiddenCount, 0)
  assert.deepEqual(r.starred, [])
  assert.ok(!allIds(r.body).includes('tab.close'))
})

test('resolve: close rows can be pinned', () => {
  const r = run({ pins: [{ id: 'tab.close', side: 'right', menuSide: 'left', mode: 'risk', text: false }] })
  assert.deepEqual(r.strip.map(p => p.id), ['tab.close'])
})

test('resolve: withStrip false gives the same tree without the strip', () => {
  const s = { pins: [{ id: 'tab.rename', side: 'right' as const, menuSide: 'left' as const, mode: 'none' as const, text: false }], starred: ['tab.peek'] }
  const a = run(s)
  const b = run(s, { withStrip: false })
  assert.equal(a.strip.length, 1)
  assert.deepEqual(b.strip, [])
  assert.deepEqual({ ...b, strip: a.strip }, a)
})

test('resolve: actions without a place in the layout fall in a final block, in input order', () => {
  const r = resolve(actions, groups, empty, { layout: [['tab.peek']] })
  assert.equal(showBlocks(r.body), 'tab.peek | tab.rename group:Novo[new.note,new.agent] group:Dormir[sleep.hibernate,sleep.suspend] solo.only')
})

test('resolve: an action listed loose leaves its group', () => {
  const r = resolve(actions, groups, empty, { layout: [['new.note'], [NOVO, DORMIR]] })
  assert.equal(showBlocks(r.body).split(' | ').slice(0, 2).join(' | '), 'new.note | new.agent group:Dormir[sleep.hibernate,sleep.suspend]')
})

test('resolve: customization decides only what may change; pins already written are still shown', () => {
  const pins = [{ id: 'tab.rename', side: 'right' as const, menuSide: 'left' as const, mode: 'none' as const, text: false }]
  const fixo = run({ pins }, { customization: LEVELS.fixo })
  assert.equal(fixo.strip.length, 1)
  assert.deepEqual(fixo.can, { hide: false, star: false, pin: false, pinStyle: false, reorder: false, editor: false })
  assert.deepEqual(run({}, { customization: LEVELS.ajustar }).can, { hide: true, star: true, pin: true, pinStyle: true, reorder: true, editor: false })
  assert.equal(run({}, { customization: LEVELS.completo }).can.editor, true)
})

test("stateFor: '*' holds for every surface, a named list replaces it, an absent one inherits", () => {
  const doc: MenuStateDocInput = {
    version: 1,
    menus: {
      '*': { pins: [{ id: 'a' }], starred: ['s'], hidden: ['h'] },
      tab: { starred: [], hidden: ['h2'] },
    },
  }
  assert.deepEqual(stateFor(doc, 'tab'), { pins: [{ id: 'a', side: 'right', menuSide: 'left', mode: 'none', text: false }], starred: [], hidden: ['h2'] })
  assert.deepEqual(stateFor(doc, 'other'), { pins: [{ id: 'a', side: 'right', menuSide: 'left', mode: 'none', text: false }], starred: ['s'], hidden: ['h'] })
  assert.deepEqual(stateFor({ version: 1 }, 'tab'), { pins: [], starred: [], hidden: [] })
})

test('schema: refuses an action pinned, starred or hidden twice; fills the defaults', () => {
  assert.equal(MenuStateDoc.safeParse({ version: 1, menus: { tab: { pins: [{ id: 'a' }, { id: 'a', mode: 'primary' }] } } }).success, false)
  assert.equal(MenuStateDoc.safeParse({ version: 1, menus: { tab: { starred: ['a', 'a'] } } }).success, false)
  assert.equal(MenuStateDoc.safeParse({ version: 1, menus: { tab: { hidden: ['a', 'a'] } } }).success, false)
  assert.equal(MenuStateDoc.safeParse({ version: 2 }).success, false)
  const doc = MenuStateDoc.parse({ version: 1, menus: { tab: { pins: [{ id: 'a' }] } } })
  assert.deepEqual(doc.menus.tab?.pins, [{ id: 'a', side: 'right', menuSide: 'left', mode: 'none', text: false }])
  assert.equal(doc.menus.tab?.starred, undefined) // absent lists stay absent: they inherit '*'
  assert.deepEqual(MenuStateDoc.parse({ version: 1 }).menus, {})
})

test('setMark: toggles, writes the minimum, and returns a valid new doc', () => {
  const doc0: MenuStateDocInput = { version: 1 }
  const doc1 = setMark(doc0, 'tab', 'a', 'pin')
  assert.deepEqual(doc1, { version: 1, menus: { tab: { pins: [{ id: 'a' }] } } })
  assert.deepEqual(doc0, { version: 1 }) // input untouched
  const doc2 = setMark(setMark(doc1, 'tab', 'b', 'star'), 'tab', 'c', 'hide')
  assert.deepEqual(doc2.menus?.tab, { pins: [{ id: 'a' }], starred: ['b'], hidden: ['c'] })
  assert.ok(MenuStateDoc.safeParse(doc2).success)
  const back = setMark(setMark(setMark(doc2, 'tab', 'a', 'pin'), 'tab', 'b', 'star'), 'tab', 'c', 'hide')
  assert.deepEqual(back, { version: 1, menus: {} })
})

test("setMark: on a named surface copies the list of '*' on write, and drops it again when equal", () => {
  const doc: MenuStateDocInput = { version: 1, menus: { '*': { hidden: ['x'] } } }
  const d1 = setMark(doc, 'tab', 'y', 'hide')
  assert.deepEqual(d1.menus?.tab, { hidden: ['x', 'y'] })
  const d2 = setMark(d1, 'tab', 'y', 'hide')
  assert.equal(d2.menus?.tab, undefined)
  const d3 = setMark(doc, 'tab', 'x', 'hide')
  assert.deepEqual(d3.menus?.tab, { hidden: [] }) // empty overrides '*'
})

test('setPin: writes only what differs from the defaults', () => {
  const d1 = setPin({ version: 1, menus: { tab: { pins: [{ id: 'a' }] } } }, 'tab', 'a', { mode: 'primary', text: true })
  assert.deepEqual(d1.menus?.tab?.pins, [{ id: 'a', mode: 'primary', text: true }])
  const d2 = setPin(d1, 'tab', 'a', { mode: 'none', text: false, side: 'right' })
  assert.deepEqual(d2.menus?.tab?.pins, [{ id: 'a' }])
  const d3 = setPin(d2, 'tab', 'b', { side: 'left' })
  assert.deepEqual(d3.menus?.tab?.pins, [{ id: 'a' }, { id: 'b', side: 'left' }])
})

test('movePin and moveStar: reorder, change side, and ignore what is not there', () => {
  const doc: MenuStateDocInput = { version: 1, menus: { tab: { pins: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], starred: ['x', 'y', 'z'] } } }
  assert.deepEqual(movePin(doc, 'tab', 'c', 'a').menus?.tab?.pins, [{ id: 'c' }, { id: 'a' }, { id: 'b' }])
  assert.deepEqual(movePin(doc, 'tab', 'a', null, 'left').menus?.tab?.pins, [{ id: 'b' }, { id: 'c' }, { id: 'a', side: 'left' }])
  assert.equal(movePin(doc, 'tab', 'nope', 'a'), doc)
  assert.deepEqual(moveStar(doc, 'tab', 'z', 'x').menus?.tab?.starred, ['z', 'x', 'y'])
  assert.deepEqual(moveStar(doc, 'tab', 'x', null).menus?.tab?.starred, ['y', 'z', 'x'])
})

test('barLayout: splits by side, in strip order', () => {
  const r = run({ pins: [
    { id: 'tab.rename', side: 'left', menuSide: 'left', mode: 'none', text: false },
    { id: 'tab.peek', side: 'right', menuSide: 'left', mode: 'none', text: false },
    { id: NOVO, side: 'left', menuSide: 'left', mode: 'none', text: false },
  ] })
  const { left, right } = barLayout(r.strip)
  assert.deepEqual(left.map(p => p.id), ['tab.rename', NOVO])
  assert.deepEqual(right.map(p => p.id), ['tab.peek'])
})

test('menuSide: the same stored pin falls on the right in the bar and on the left in the menu strip', () => {
  const doc: MenuStateDocInput = { version: 1, menus: { tab: { pins: [{ id: 'tab.rename' }] } } }
  const [p] = stateFor(doc, 'tab').pins
  assert.equal(p?.side, 'right')
  assert.equal(p?.menuSide, 'left')
  assert.deepEqual(barLayout(stateFor(doc, 'tab').pins).right.map(x => x.id), ['tab.rename'])
})

test('menuSide: stored only when it is right; side only when it is left; neither touches the other', () => {
  const d1 = setPin({ version: 1, menus: { tab: { pins: [{ id: 'a' }] } } }, 'tab', 'a', { menuSide: 'right' })
  assert.deepEqual(d1.menus?.tab?.pins, [{ id: 'a', menuSide: 'right' }])
  const d2 = setPin(d1, 'tab', 'a', { side: 'left' })
  assert.deepEqual(d2.menus?.tab?.pins, [{ id: 'a', side: 'left', menuSide: 'right' }])
  const d3 = setPin(d2, 'tab', 'a', { menuSide: 'left' })
  assert.deepEqual(d3.menus?.tab?.pins, [{ id: 'a', side: 'left' }])
  assert.deepEqual(setPin(d3, 'tab', 'a', { side: 'right' }).menus?.tab?.pins, [{ id: 'a' }])
})

test('movePin with field menuSide: the strip drag changes menuSide and the order, never the side of the bar', () => {
  const doc: MenuStateDocInput = { version: 1, menus: { tab: { pins: [{ id: 'a', side: 'left' }, { id: 'b' }, { id: 'c' }] } } }
  const strip = movePin(doc, 'tab', 'a', 'c', 'right', undefined, 'menuSide')
  assert.deepEqual(strip.menus?.tab?.pins, [{ id: 'b' }, { id: 'a', side: 'left', menuSide: 'right' }, { id: 'c' }])
  const bar = movePin(doc, 'tab', 'b', null, 'left')
  assert.deepEqual(bar.menus?.tab?.pins, [{ id: 'a', side: 'left' }, { id: 'c' }, { id: 'b', side: 'left' }])
  // Back to the left in the strip: the field is dropped from the document.
  assert.deepEqual(movePin(strip, 'tab', 'a', null, 'left', undefined, 'menuSide').menus?.tab?.pins, [{ id: 'b' }, { id: 'c' }, { id: 'a', side: 'left' }])
})

test('collapseOrder: texts go first, then whole pins, by mode and from the end within a mode', () => {
  const steps = collapseOrder([
    { id: 'p', mode: 'primary', text: true },
    { id: 'n1', mode: 'none', text: true },
    { id: 'r', mode: 'risk', text: false },
    { id: 'n2', mode: 'none', text: true, hasIcon: false },
    { id: 'a', mode: 'accent', text: true },
    { id: 's', mode: 'secondary', text: true },
    { id: 'n3', mode: 'none', text: true },
  ])
  assert.deepEqual(steps.map(s => `${s.step}:${s.id}`), [
    'drop-text:n3', 'drop-text:n1', 'drop-text:s', 'drop-text:a', 'drop-text:p',
    'hide:n3', 'hide:n2', 'hide:n1', 'hide:s', 'hide:r', 'hide:a', 'hide:p',
  ])
})

test("pinTip: the label, or the row's own tip that says the reach; the shortcut after either", () => {
  assert.equal(pinTip('Pausar'), 'Pausar')
  assert.equal(pinTip('Pausar', 'Ctrl+P'), 'Pausar (Ctrl+P)')
  assert.equal(pinTip('Pausar', undefined, 'Pausar todas as guias dos agentes'), 'Pausar todas as guias dos agentes')
  assert.equal(pinTip('Pausar', 'Ctrl+P', 'Pausar todas as guias dos agentes'), 'Pausar todas as guias dos agentes (Ctrl+P)')
  assert.equal(pinTip('Pausar', undefined, ''), 'Pausar', 'an empty tip is no tip')
})
