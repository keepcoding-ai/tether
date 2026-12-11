// The note's "⋯" menu carries the tab's preferences (app/renderer/note-strip.ts) over the real NotePanel
// (support/note-panel-rig.ts): one "Preferências ›" submenu with the "Nesta guia" box's groups and headings, each preference a
// row with its control (menu-control.ts), dim with the box's hint where it does nothing now, and last the box itself. The
// value is the box's (one source). Each row takes the app's marks as any row does (menu-tree.ts with the menu state's own
// mutations): the star brings it to the top of the menu, the pin puts it in the note's bar, where it flips or goes round.
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { liveBarList, Rig, type Note, type RigBar } from './support/note-panel-rig.ts'
import { menuTree, type MenuTreeOps, type TreeEntry } from '../../app/renderer/menu-tree.ts'
import { presetPins, setMark, stateFor, type MenuStateDocInput } from '../../app/shared/actions/index.ts'
import { NOTE_PREFS } from '../../app/shared/note-prefs.ts'

/** What the test reads of a row (the strip's ContextMenuItem; its types need the DOM, which the root typecheck does not have). */
interface Control { kind: 'switch' | 'choice'; options?: { value: string; label: string }[]; get(): boolean | string; set(v: boolean | string): void }
interface Item { id?: string; label: string; icon?: string; pin?: 'highlight' | 'primary' | 'icon'; checked?: boolean; tip?: string; aside?: string; control?: Control; run(): void; children?: TreeEntry<Item>[] }

const SURFACE = 'ext:note:note-strip'
const ops: MenuTreeOps<Item> = {
  closeKind: () => undefined,
  hiddenRow: (children, count) => ({ id: 'menu.hidden', label: `Ocultos ${count}`, children, run: () => {} }),
  quickActionsRow: () => ({ id: 'menu.quick-actions', label: 'Ações rápidas…', run: () => {} }),
}

let rig: Rig
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  rig = new Rig()
  rig.disk.set(rig.path, '# Plano\n\ntexto\n')
})
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

/** The note's bar (the last one made: the note just opened). */
const barOf = (): RigBar => liveBarList().at(-1)!
const entries = (): TreeEntry<Item>[] => barOf().entries() as TreeEntry<Item>[]
const isItem = (e: TreeEntry<Item>): e is Item => e !== 'sep' && !('heading' in e)
const prefsMenu = (rows: readonly TreeEntry<Item>[] = entries()): Item => rows.filter(isItem).find(e => e.label === 'Preferências')!
const show = (rows: readonly TreeEntry<Item>[]): string[] => rows.map(e => (e === 'sep' ? '---' : 'heading' in e ? `# ${e.heading}` : e.control ? `${e.label} [${e.control.kind}]` : e.label))
const rowOf = (id: string, rows: readonly TreeEntry<Item>[] = prefsMenu().children!): Item => rows.filter(isItem).find(e => e.id === `note.pref.${id}`)!
const boxRow = (n: Note, id: string) => n.prefsBox.snapshot().groups.flatMap(g => g.rows).find(r => r.id === id)!
/** The menu as drawn with `doc`'s marks (the bar's preset counts while nothing was written, as the real menu does). */
const tree = (doc: MenuStateDocInput) => { const rows = entries(); return menuTree<Item>(rows, stateFor(doc, SURFACE, presetPins(rows)), ops) }
const EMPTY: MenuStateDocInput = { version: 1, menus: {} }

test('a markdown note: one "Preferências ›" with the box\'s four groups under headings, every preference with its control, the box last', async () => {
  await rig.note()
  const own = entries()
  assert.deepEqual(show(own.filter(e => isItem(e) ? !e.children : true)).slice(-1), ['---'], 'a separator before the submenu')
  assert.equal(own.at(-1), prefsMenu(own), 'the submenu closes the note\'s own rows')
  assert.deepEqual(show(prefsMenu().children!), [
    '# Geral', 'Quebra de linha [switch]', 'Minimapa [switch]', 'Números de linha [switch]',
    '# Markdown', 'Sumário [choice]', 'Lado da lateral [choice]',
    '# Markdown › Formatado', 'Títulos maiores [switch]',
    '# Markdown › Rico', 'Fonte do texto [choice]', 'Largura do texto [choice]', 'Ajustar à guia estreita [switch]', 'Recolher propriedades [switch]',
    '---', 'Abrir a caixa “Nesta guia”…',
  ])
  assert.deepEqual(rowOf('richWidth').control!.options!.map(o => o.label), ['Estreita', 'Média', 'Larga', 'Inteira'])
  const open = prefsMenu().children!.filter(isItem).at(-1)!
  assert.equal(open.id, 'note.strip-prefs', 'the box\'s row keeps its id: its pin in the bar stays the same button')
})

test('a code file: only "Geral"', async () => {
  await rig.note(rig.path.replace(/a\.md$/, 'b.ts'))
  assert.deepEqual(show(prefsMenu().children!), ['# Geral', 'Quebra de linha [switch]', 'Minimapa [switch]', 'Números de linha [switch]', '---', 'Abrir a caixa “Nesta guia”…'])
})

test('a preference that does nothing in the mode the tab is in carries the box\'s hint, dim; it follows the mode', async () => {
  const n = await rig.note()
  assert.equal(n.mode(), 'rich')
  assert.equal(rowOf('wordWrap').aside, 'Age só nos modos Cru e Formatado')
  assert.equal(rowOf('wordWrap').aside, boxRow((n.openPrefsBox(), n), 'wordWrap').why, 'the same words as the box')
  assert.equal(rowOf('bigHeadings').aside, 'Age só no modo Formatado')
  assert.equal(rowOf('richWidth').aside, undefined, 'it acts in rich mode')
  n.setMode('raw')
  assert.equal(rowOf('wordWrap').aside, undefined)
  assert.equal(rowOf('richWidth').aside, 'Age só no modo Rico')
})

test('one source: the menu\'s control writes the tab\'s own value and the box shows it; the box\'s change shows in the menu', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  const width = rowOf('richWidth').control!
  assert.equal(width.get(), 'medium')
  width.set('full')
  assert.equal(n.prefOverrides().richWidth, 'full', 'the tab\'s own value, never the general setting')
  assert.equal(boxRow(n, 'richWidth').value, 'full')
  assert.equal(boxRow(n, 'richWidth').differs, true)
  const wrap = rowOf('wordWrap').control!
  wrap.set(false)
  assert.equal(boxRow(n, 'wordWrap').value, 'false')
  n.setPrefOverride('richWidth', 'narrow')
  assert.equal(width.get(), 'narrow', 'the row reads the value where it lives')
})

test('a value moved redraws the bar once (its pins follow); nothing moved, no redraw', async () => {
  const n = await rig.note()
  const bar = barOf()
  const before = bar.refreshes
  const minimap = rowOf('minimap').control!
  minimap.set(!minimap.get())
  assert.equal(bar.refreshes, before + 1)
  n.refreshPrefsUi()
  assert.equal(bar.refreshes, before + 1, 'the same values: the bar is not drawn again')
})

test('the star: a preference leaves its group and goes to the top of the menu, with its control', async () => {
  await rig.note()
  const doc = setMark(EMPTY, SURFACE, 'note.pref.richWidth', 'star')
  const t = tree(doc)
  const top = t.rows.filter(isItem)[0]!
  assert.equal(top.id, 'note.pref.richWidth')
  assert.equal(top.control?.kind, 'choice')
  const sub = prefsMenu(t.rows)
  assert.equal(sub.children!.filter(isItem).some(e => e.id === 'note.pref.richWidth'), false, 'not in its group any more')
  assert.deepEqual(t.marksOf(rowOf('wordWrap', sub.children!))?.marks, ['hide', 'pin', 'star'], 'every preference takes the app\'s marks')
})

test('the pin: a preference goes to the note\'s bar, where a switch flips and shows pressed, and a choice goes round', async () => {
  const n = await rig.note()
  n.openPrefsBox()
  const preset = presetPins(entries())
  let doc = setMark(EMPTY, SURFACE, 'note.pref.lineNumbers', 'pin', preset)
  doc = setMark(doc, SURFACE, 'note.pref.richWidth', 'pin', preset)
  const strip = (): Item[] => tree(doc).strip.map(p => p.item)
  assert.deepEqual(strip().map(i => i.id), ['note.strip-language', 'note.strip-toc', 'note.strip-prefs', 'note.pref.lineNumbers', 'note.pref.richWidth'], 'the app\'s own pins stay')
  const nums = (): Item => strip().find(i => i.id === 'note.pref.lineNumbers')!
  assert.equal(nums().checked, true)
  assert.equal(nums().tip, 'Números de linha: ligado')
  nums().run()
  assert.equal(n.prefOverrides().lineNumbers, false)
  assert.equal(nums().checked, false, 'the pin shows the new value')
  assert.equal(boxRow(n, 'lineNumbers').value, 'false', 'the box shows it too')
  const width = (): Item => strip().find(i => i.id === 'note.pref.richWidth')!
  assert.equal(width().checked, undefined, 'a choice is not a pressed button')
  assert.equal(width().tip, 'Largura do texto: Média (clique para alternar)')
  width().run(); width().run(); width().run()
  assert.equal(n.prefOverrides().richWidth, 'narrow', 'medium → wide → full → narrow')
  assert.equal(boxRow(n, 'richWidth').value, 'narrow')
})

test('every preference of the list has an icon for its row and its pin', () => {
  for (const d of NOTE_PREFS) assert.match(d.icon, /^[a-z][a-z0-9-]+$/, d.id)
})
