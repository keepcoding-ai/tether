// The frontmatter fold of the rich mode (md-editor decorate.ts, widgets.ts): the key names, when the block folds, what
// reveals it, and that a press only asks the host. DOM-free: the widget's DOM is built on a minimal stand-in document.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { EditorView, type Decoration, type DecorationSet } from '@codemirror/view'
import { ensureSyntaxTree } from '@codemirror/language'
import { frontmatterKeys, frontmatterRange, mdLanguageSupport, type MdFrontmatterModel } from '../../app/renderer/md-editor/syntax.ts'
import { buildBlocks, buildInline, collapseFrontmatterFacet, modeExtension, widgetKitFacet } from '../../app/renderer/md-editor/decorate.ts'
import { revealField } from '../../app/renderer/md-editor/reveal.ts'
import { createWidgetKit } from '../../app/renderer/md-editor/widgets.ts'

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
  assert.deepEqual(modelOf(block!.deco), { keys: ['todo', 'agente', 'para_que', 'pronto_quando', 'estado'], collapsed: true })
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
    assert.equal(ranges(buildBlocks(s).deco).length, 0, `line ${line}`)
    const lineCls = ranges(buildInline(s, 0, s.doc.length).deco).filter(r => r.deco.spec.class?.includes('md-fm'))
    assert.equal(lineCls.length, 11, `line ${line}: the source frontmatter is drawn`)
    const toggles = ranges(buildInline(s, 0, s.doc.length).deco).filter(r => modelOf(r.deco))
    assert.deepEqual(toggles.map(r => modelOf(r.deco)), [{ collapsed: true }], `line ${line}: the chevron alone (▸), no folded block inside the line`)
  }
  assert.equal(ranges(buildBlocks(make({ collapse: true, sel: [0, NOTE.length] })).deco).length, 0, 'select all')
  assert.equal(ranges(buildBlocks(make({ collapse: true, sel: lineStart(13) })).deco).length, 1, 'a line after the block')
})

test('formatted and raw never fold', () => {
  assert.equal(ranges(buildBlocks(make({ mode: 'formatted', collapse: true })).deco).length, 0)
  const f = make({ mode: 'formatted', collapse: true })
  const inline = ranges(buildInline(f, 0, f.doc.length).deco)
  assert.ok(inline.some(r => r.deco.spec.class?.includes('md-fm-open')))
  assert.ok(!inline.some(r => modelOf(r.deco)), 'no toggle outside rich')
  const raw = make({ mode: 'raw', collapse: true })
  assert.equal(raw.facet(EditorView.decorations).length, 0, 'raw has no decorations at all')
})

test('fold off: the decorations of the unfolded frontmatter, plus the toggle at the end of the opening fence', () => {
  for (const collapse of [undefined, false]) {
    const s = make({ collapse, sel: lineStart(14) })
    assert.equal(ranges(buildBlocks(s).deco).length, 0)
    const inline = ranges(buildInline(s, 0, s.doc.length).deco)
    assert.equal(inline.filter(r => r.deco.spec.class?.includes('md-fm')).length, 11)
    const toggles = inline.filter(r => modelOf(r.deco))
    assert.deepEqual(toggles.map(r => [r.from, r.to, modelOf(r.deco)!.collapsed]), [[3, 3, false]])
  }
})

test('the block field follows the option through its compartment, and the document never changes', () => {
  const c = new Compartment()
  const blocks = (s: EditorState) => s.facet(EditorView.decorations).filter((d): d is DecorationSet => typeof d !== 'function').reduce((n, d) => n + ranges(d).filter(r => r.deco.spec.block).length, 0)
  let s = make({}, c.of(collapseFrontmatterFacet.of(false)))
  assert.equal(blocks(s), 0)
  s = s.update({ effects: c.reconfigure(collapseFrontmatterFacet.of(true)) }).state
  assert.equal(blocks(s), 1)
  s = s.update({ selection: EditorSelection.cursor(lineStart(3)) }).state
  assert.equal(blocks(s), 0, 'revealed by the selection')
  s = s.update({ selection: EditorSelection.cursor(lineStart(14)) }).state
  assert.equal(blocks(s), 1, 'folded again when the selection leaves')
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

test('a press on the fold asks the host for the inverse state and changes nothing itself', () => {
  const view = { dom: { ownerDocument: fakeDocument() } } as unknown as EditorView
  asked.length = 0
  const folded = kit.frontmatter({ keys: ['todo', 'estado'], collapsed: true }).toDOM(view) as unknown as FakeEl
  assert.equal(folded.className, 'md-fm-collapsed')
  const [chevron, names] = folded.children as FakeEl[]
  assert.deepEqual([chevron!.textContent, chevron!.attrs['aria-expanded'], chevron!.title], ['▸', 'false', 'Expandir frontmatter'])
  assert.equal(names!.textContent, 'todo · estado')
  assert.ok(press(folded), 'the press does not move the selection')
  const open = kit.frontmatter({ collapsed: false }).toDOM(view) as unknown as FakeEl
  assert.deepEqual([open.textContent, open.attrs['aria-expanded'], open.title], ['▾', 'true', 'Recolher frontmatter'])
  press(open)
  assert.deepEqual(asked, [false, true])
  const ahead = kit.frontmatter({ collapsed: true }).toDOM(view) as unknown as FakeEl
  assert.deepEqual([ahead.className, ahead.textContent], ['md-fm-chevron', '▸'], 'without keys: the chevron alone, even folded')
  const empty = kit.frontmatter({ keys: [], collapsed: true }).toDOM(view) as unknown as FakeEl
  assert.equal((empty.children[1] as FakeEl).textContent, 'frontmatter')
})
