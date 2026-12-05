// The frontmatter fold of the rich mode (md-editor decorate.ts, widgets.ts): the key names, when the block folds, what
// reveals it, and that a press only asks the host. DOM-free: the widget's DOM is built on a minimal stand-in document.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { EditorView, type Decoration, type DecorationSet } from '@codemirror/view'
import { ensureSyntaxTree } from '@codemirror/language'
import { frontmatterHang, frontmatterKeys, frontmatterRange, mdLanguageSupport, type MdFrontmatterModel } from '../../app/renderer/md-editor/syntax.ts'
import { buildBlocks, buildInline, collapseFrontmatterFacet, collapseFrontmatterSpec, modeExtension, widgetKitFacet } from '../../app/renderer/md-editor/decorate.ts'
import { revealField } from '../../app/renderer/md-editor/reveal.ts'
import { createWidgetKit, FRONTMATTER_LABEL } from '../../app/renderer/md-editor/widgets.ts'

const NOTE = `---
todo: x
agente: atrium
para_que: "algo: com dois pontos"
  indented: no
- item
# comment
pronto_quando:
  - a
estado: on
---

# Title

Text.
`
const FM = frontmatterRange(EditorState.create({ doc: NOTE, extensions: mdLanguageSupport() }))!

const asked: boolean[] = []
const kit = createWidgetKit({ link: () => false, toggleFrontmatter: c => { asked.push(c) } })

const make = (opts: { mode?: 'raw' | 'formatted' | 'rich'; collapse?: boolean; sel?: number | [number, number]; doc?: string } = {}, extra: Extension = []): EditorState => {
  const sel = opts.sel ?? 0
  const s = EditorState.create({
    doc: opts.doc ?? NOTE,
    selection: typeof sel === 'number' ? EditorSelection.cursor(sel) : EditorSelection.range(sel[0], sel[1]),
    extensions: [mdLanguageSupport(), revealField, widgetKitFacet.of(kit), modeExtension(opts.mode ?? 'rich'), opts.collapse === undefined ? [] : collapseFrontmatterFacet.of(opts.collapse), extra],
  })
  ensureSyntaxTree(s, s.doc.length, 5000)
  return s
}
const ranges = (set: DecorationSet): { from: number; to: number; deco: Decoration }[] => {
  const out: { from: number; to: number; deco: Decoration }[] = []
  set.between(0, Number.MAX_SAFE_INTEGER, (from, to, deco) => { out.push({ from, to, deco }) })
  return out
}
const modelOf = (d: Decoration): MdFrontmatterModel | undefined => (d.spec.widget as { model?: MdFrontmatterModel } | undefined)?.model
const lineStart = (n: number) => NOTE.split('\n').slice(0, n - 1).join('\n').length + (n > 1 ? 1 : 0)

test('frontmatterKeys: the body lines that start at column 0 with name:', () => {
  assert.deepEqual(frontmatterKeys(NOTE.slice(FM.from, FM.to)), ['todo', 'agente', 'para_que', 'pronto_quando', 'estado'])
  assert.deepEqual(frontmatterKeys('---\n---'), [])
  assert.deepEqual(frontmatterKeys('---\r\na: 1\r\nb:\r\n---'), ['a', 'b'], 'CRLF lines')
  assert.deepEqual(frontmatterKeys('---\nurl:http://x\n---'), [], 'a colon not followed by a space is no key')
})

test('rich + fold on: one block replacement over the frontmatter, atomic to the next line, with the key names', () => {
  const b = buildBlocks(make({ collapse: true }))
  const [block, ...rest] = ranges(b.deco)
  assert.equal(rest.length, 0)
  assert.deepEqual([block!.from, block!.to], [FM.from, FM.to])
  assert.equal(block!.deco.spec.block, true)
  assert.deepEqual(modelOf(block!.deco), { keys: ['todo', 'agente', 'para_que', 'pronto_quando', 'estado'], collapsed: true, alone: true })
  assert.deepEqual(ranges(b.atomic).map(r => [r.from, r.to]), [[FM.from, FM.to + 1]], 'the arrows step over the block and its line break')
})

test('the cursor at offset 0 (the opening fence) keeps it folded; the inline pass leaves the block alone', () => {
  const s = make({ collapse: true, sel: 0 })
  assert.equal(ranges(buildBlocks(s).deco).length, 1)
  const inline = ranges(buildInline(s, 0, s.doc.length).deco).filter(r => r.from < FM.to)
  assert.deepEqual(inline, [], 'no line class nor toggle under the folded block')
})

test('a selection on any line 2..n of the frontmatter reveals the source while it stays there', () => {
  for (const line of [2, 5, 11]) {
    const s = make({ collapse: true, sel: lineStart(line) })
    const blocks = ranges(buildBlocks(s).deco)
    assert.deepEqual(blocks.map(r => modelOf(r.deco)), [{ collapsed: true }, undefined], `line ${line}: the open bar (▸: the option folds) and the hidden closing fence`)
    const lineCls = ranges(buildInline(s, 0, s.doc.length).deco).filter(r => r.deco.spec.class?.includes('md-fm'))
    assert.equal(lineCls.length, 9, `line ${line}: the content lines are drawn, the fences are not`)
  }
  const folded = (s: EditorState) => ranges(buildBlocks(s).deco).filter(r => modelOf(r.deco)?.keys).length
  assert.equal(folded(make({ collapse: true, sel: [0, NOTE.length] })), 0, 'select all')
  assert.equal(folded(make({ collapse: true, sel: lineStart(13) })), 1, 'a line after the block')
})

test('formatted and raw never fold, and show both fences', () => {
  assert.equal(ranges(buildBlocks(make({ mode: 'formatted', collapse: true })).deco).length, 0)
  const f = make({ mode: 'formatted', collapse: true })
  const inline = ranges(buildInline(f, 0, f.doc.length).deco)
  assert.ok(inline.some(r => r.from === 0 && r.deco.spec.class?.includes('md-fm-open')))
  assert.ok(inline.some(r => r.from === lineStart(11) && r.deco.spec.class?.includes('md-fm-close')))
  assert.equal(inline.filter(r => r.deco.spec.class?.includes('md-fm')).length, 11)
  assert.ok(!inline.some(r => modelOf(r.deco)), 'no bar outside rich')
  const raw = make({ mode: 'raw', collapse: true })
  assert.equal(raw.facet(EditorView.decorations).length, 0, 'raw has no decorations at all')
})

test('rich, unfolded (option off or absent): the bar replaces the opening fence, the closing fence is hidden, both atomic', () => {
  for (const collapse of [undefined, false]) {
    const s = make({ collapse, sel: lineStart(14) })
    const b = buildBlocks(s)
    const close = lineStart(11)
    assert.deepEqual(ranges(b.deco).map(r => [r.from, r.to, r.deco.spec.block, modelOf(r.deco)]), [[0, 3, true, { collapsed: false }], [close, close + 3, true, undefined]])
    assert.deepEqual(ranges(b.atomic).map(r => [r.from, r.to]), [[0, 4], [close - 1, close + 4]], 'each fence with the line break that joins it to the text')
    const inline = ranges(buildInline(s, 0, s.doc.length).deco)
    const fm = inline.filter(r => r.deco.spec.class?.includes('md-fm'))
    assert.deepEqual(fm.map(r => r.from), [2, 3, 4, 5, 6, 7, 8, 9, 10].map(lineStart), 'only the content lines are in the box')
    assert.ok(fm.at(-1)!.deco.spec.class.includes('md-fm-close'), 'the last content line closes the box')
    assert.ok(!fm.some(r => r.deco.spec.class.includes('md-fm-open')))
    assert.ok(!inline.some(r => r.from < 4 && r.deco.spec.class === 'md-mark'), 'no fence mark under the bar')
  }
})

test('an empty frontmatter is the bar alone, atomic to the next line', () => {
  const doc = '---\n---\n\nText.\n'
  const s = make({ doc, sel: 9 })
  const b = buildBlocks(s)
  assert.deepEqual(ranges(b.deco).map(r => [r.from, r.to, modelOf(r.deco)]), [[0, 7, { collapsed: false, alone: true }]])
  assert.deepEqual(ranges(b.atomic).map(r => [r.from, r.to]), [[0, 8]])
  assert.deepEqual(ranges(buildInline(s, 0, s.doc.length).deco).filter(r => r.deco.spec.class?.includes('md-fm')), [])
  const folded = buildBlocks(make({ doc, sel: 9, collapse: true }))
  assert.deepEqual(ranges(folded.deco).map(r => modelOf(r.deco)), [{ keys: [], collapsed: true, alone: true }])
})

test('the hanging indent of the content lines: under the text, 2 more on a top-level key', () => {
  assert.equal(frontmatterHang('todo: x'), 2, 'top-level key')
  assert.equal(frontmatterHang('why: >-'), 2)
  assert.equal(frontmatterHang('  O Guga vê cada prancheta'), 2, 'folded scalar line: under its text')
  assert.equal(frontmatterHang('  indented: no'), 2, 'nested key: under its text')
  assert.equal(frontmatterHang('  - as dez pranchetas'), 4, 'nested list item: after the dash')
  assert.equal(frontmatterHang('- item'), 2, 'list item at column 0')
  assert.equal(frontmatterHang('# comment'), 0)
  assert.equal(frontmatterHang('    deep: x\r'), 4)
  const s = make({ sel: lineStart(14) })
  const hang = new Map(ranges(buildInline(s, 0, s.doc.length).deco).filter(r => r.deco.spec.class?.includes('md-fm')).map(r => [r.from, r.deco.spec.attributes?.style]))
  assert.equal(hang.get(lineStart(2)), '--md-hang:2ch')
  assert.equal(hang.get(lineStart(5)), '--md-hang:2ch')
  assert.equal(hang.get(lineStart(6)), '--md-hang:2ch')
  assert.equal(hang.get(lineStart(7)), undefined, 'a comment does not hang')
  assert.equal(hang.get(lineStart(9)), '--md-hang:4ch')
  const f = make({ mode: 'formatted', sel: lineStart(14) })
  assert.ok(!ranges(buildInline(f, 0, f.doc.length).deco).some(r => r.deco.spec.attributes?.style?.includes('--md-hang')), 'formatted keeps its lines as they were')
})

test('Backspace and Delete with a plain cursor never remove a hidden fence; a selection over it deletes', () => {
  const close = lineStart(11)
  const del = (s: EditorState, from: number, to: number, userEvent: string) => s.update({ changes: { from, to }, userEvent }).state.doc.toString()
  for (const collapse of [false, true]) {
    assert.equal(del(make({ collapse, sel: lineStart(2) }), 0, 4, 'delete.backward'), NOTE, `collapse ${collapse}: Backspace at the first content line`)
    assert.equal(del(make({ collapse, sel: close - 1 }), close - 1, close + 4, 'delete.forward'), NOTE, 'Delete at the end of the last content line')
    assert.equal(del(make({ collapse, sel: close + 4 }), close - 1, close + 4, 'delete.backward'), NOTE, 'Backspace on the line after the block')
  }
  assert.notEqual(del(make({ sel: lineStart(3) }), lineStart(3) - 1, lineStart(3), 'delete.backward'), NOTE, 'a Backspace between content lines deletes')
  assert.equal(del(make({ sel: [0, lineStart(3)] }), 0, lineStart(3), 'delete.selection'), NOTE.slice(lineStart(3)), 'a selection over the fence deletes it')
  assert.equal(del(make({ mode: 'formatted', sel: lineStart(2) }), 3, 4, 'delete.backward'), NOTE.slice(0, 3) + NOTE.slice(4), 'formatted: the fences are plain text')
})

test('the block field follows the option through its compartment, and the document never changes', () => {
  const c = new Compartment()
  const bars = (s: EditorState) => s.facet(EditorView.decorations).filter((d): d is DecorationSet => typeof d !== 'function').flatMap(d => ranges(d).map(r => modelOf(r.deco)).filter(m => m))
  let s = make({}, c.of(collapseFrontmatterFacet.of(false)))
  assert.deepEqual(bars(s), [{ collapsed: false }])
  s = s.update({ effects: c.reconfigure(collapseFrontmatterFacet.of(true)) }).state
  assert.deepEqual(bars(s), [{ keys: ['todo', 'agente', 'para_que', 'pronto_quando', 'estado'], collapsed: true, alone: true }])
  s = s.update({ selection: EditorSelection.cursor(lineStart(3)) }).state
  assert.deepEqual(bars(s), [{ collapsed: true }], 'revealed by the selection')
  s = s.update({ selection: EditorSelection.cursor(lineStart(14)) }).state
  assert.equal(bars(s)[0]!.keys?.length, 5, 'folded again when the selection leaves')
  assert.equal(s.doc.toString(), NOTE)
})

/** A stand-in for the few DOM calls the fold widget makes. */
function fakeDocument() {
  const make = (tag: string) => {
    const el = {
      tag, className: '', textContent: '', title: '', type: '', tabIndex: 0, children: [] as unknown[], attrs: {} as Record<string, string>,
      listeners: {} as Record<string, (e: unknown) => void>,
      setAttribute(k: string, v: string) { el.attrs[k] = v },
      append(...c: unknown[]) { el.children.push(...c) },
      addEventListener(t: string, fn: (e: unknown) => void) { el.listeners[t] = fn },
    }
    return el
  }
  return { createElement: make }
}
type FakeEl = ReturnType<ReturnType<typeof fakeDocument>['createElement']>
const press = (el: FakeEl) => {
  let prevented = false
  el.listeners.mousedown!({ button: 0, preventDefault: () => { prevented = true }, stopPropagation() {} })
  return prevented
}

test('the bar in both states: aria-expanded, title, label, keys only when folded; a press asks the host for the inverse', () => {
  const view = { dom: { ownerDocument: fakeDocument() } } as unknown as EditorView
  asked.length = 0
  const folded = kit.frontmatter({ keys: ['todo', 'estado'], collapsed: true, alone: true }).toDOM(view) as unknown as FakeEl
  assert.deepEqual([folded.tag, folded.type, folded.className, folded.attrs['aria-expanded'], folded.title], ['button', 'button', 'md-fm-bar', 'false', 'Expandir propriedades'])
  assert.deepEqual((folded.children as FakeEl[]).map(c => [c.className, c.textContent]), [['md-fm-chevron', '▸'], ['md-fm-label', FRONTMATTER_LABEL], ['md-fm-keys', 'todo · estado']])
  assert.ok(press(folded), 'the press does not move the selection')
  const open = kit.frontmatter({ collapsed: false }).toDOM(view) as unknown as FakeEl
  assert.deepEqual([open.className, open.attrs['aria-expanded'], open.title], ['md-fm-bar md-fm-bar-open', 'true', 'Recolher propriedades'])
  assert.deepEqual((open.children as FakeEl[]).map(c => [c.className, c.textContent]), [['md-fm-chevron', '▾'], ['md-fm-label', FRONTMATTER_LABEL]], 'no key list under an open bar')
  press(open)
  assert.deepEqual(asked, [false, true])
  const empty = kit.frontmatter({ keys: [], collapsed: true, alone: true }).toDOM(view) as unknown as FakeEl
  assert.equal(empty.children.length, 2, 'no keys: chevron and label')
})

test('a press that folds with the cursor inside the block folds it (the cursor leaves the block), and a second press unfolds', () => {
  const c = new Compartment()
  const bars = (s: EditorState) => s.facet(EditorView.decorations).filter((d): d is DecorationSet => typeof d !== 'function').flatMap(d => ranges(d).map(r => modelOf(r.deco)).filter(m => m))
  const contentLines = (s: EditorState) => ranges(buildInline(s, 0, s.doc.length).deco).filter(r => r.deco.spec.class?.includes('md-fm')).length
  let s = make({ sel: lineStart(3) }, c.of(collapseFrontmatterFacet.of(false)))
  assert.deepEqual(bars(s), [{ collapsed: false }])
  assert.equal(contentLines(s), 9, 'unfolded: the content lines are drawn')
  s = s.update(collapseFrontmatterSpec(s, c, true)).state
  assert.deepEqual(bars(s), [{ keys: ['todo', 'agente', 'para_que', 'pronto_quando', 'estado'], collapsed: true, alone: true }], 'folded: one bar over the whole block')
  assert.equal(contentLines(s), 0, 'folded: no content line is drawn')
  assert.equal(s.selection.main.head, FM.to + 1, 'the cursor goes to the line after the block')
  s = s.update(collapseFrontmatterSpec(s, c, false)).state
  assert.deepEqual(bars(s), [{ collapsed: false }])
  assert.equal(contentLines(s), 9, 'unfolded again')
  assert.equal(s.doc.toString(), NOTE)
  const end = make({ doc: '---\na: 1\n---', sel: 5 }, c.of(collapseFrontmatterFacet.of(false)))
  assert.equal(end.update(collapseFrontmatterSpec(end, c, true)).state.selection.main.head, 0, 'no line after the block: the opening fence')
})
