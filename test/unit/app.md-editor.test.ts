// The DOM-free parts of the markdown note editor (app/renderer/md-editor): parser, tasks, headings, mode switch at the
// state level, external edits. The view itself is covered by the demo probe (app/renderer/md-editor/demo/probe.mjs).
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { history, undo, undoDepth } from '@codemirror/commands'
import {
  changeOrigin, externalSpec, fallbackColorize, frontmatterEnd, frontmatterRange, headings, linkAt, mdLanguageSupport,
  minimalChange, refineChanges, tableModel, taskToggle, wikilinks, yamlTokens,
} from '../../app/renderer/md-editor/syntax.ts'
import { buildInline, buildBlocks, modeExtension } from '../../app/renderer/md-editor/decorate.ts'
import { rootLook } from '../../app/renderer/md-editor/editor.ts'
import { revealField, selectionLines, setPointerHeld } from '../../app/renderer/md-editor/reveal.ts'

const make = (doc: string, extra: Extension = []): EditorState => {
  const s = EditorState.create({ doc, extensions: [mdLanguageSupport(), history(), revealField, extra] })
  ensureSyntaxTree(s, s.doc.length, 5000)
  return s
}
const names = (s: EditorState): string[] => {
  const out: string[] = []
  ensureSyntaxTree(s, s.doc.length, 5000)!.iterate({ enter: n => { out.push(n.name) } })
  return out
}

const NOTE = `---
title: "Metas"
tags: [a, b]
count: 3
---

# Metas do soul-sdk

Texto com **negrito** e [[eu-e-o-guga]].

- [ ] fazer
  - [x] feito
1. um

Setext
======

| a | b |
|:-|-:|
| **x** \`c\` | [l](https://e.x) |
`

test('frontmatter: closed leading block is its own node, with no markdown inside', () => {
  const s = make(NOTE)
  const fm = frontmatterRange(s)
  assert.deepEqual(fm, { from: 0, to: NOTE.indexOf('---', 4) + 3 })
  const all = names(s)
  assert.equal(all[1], 'Frontmatter')
  assert.ok(!all.includes('SetextHeading2'), 'the closing fence must not make a setext heading')
  assert.equal(all.filter(n => n === 'HorizontalRule').length, 0)
})

test('frontmatter: absent when unclosed, not on the first line, or with text after the opener', () => {
  assert.equal(frontmatterRange(make('---\ntitle: x\n\n# Heading\n')), null)
  assert.equal(frontmatterRange(make('\n---\na: 1\n---\n')), null)
  assert.equal(frontmatterRange(make('--- x\na: 1\n---\n')), null)
  assert.equal(frontmatterEnd('---\na: 1\n...\nrest'), 12)
  assert.equal(frontmatterEnd('---\na: 1\n---'), 12)
  assert.equal(frontmatterEnd('---\na: 1\n--', false), -1)
})

test('frontmatter: typing the closing fence later turns the top into frontmatter (incremental parse)', () => {
  let s = make('---\ntitle: x\n\n# Heading\n')
  assert.equal(frontmatterRange(s), null)
  s = s.update({ changes: { from: 13, insert: '---\n' } }).state
  ensureSyntaxTree(s, s.doc.length, 5000)
  assert.deepEqual(frontmatterRange(s), { from: 0, to: 16 })
})

test('yaml tokens: key, string, literal, comment, list dash', () => {
  const kinds = (line: string) => yamlTokens(line).map(t => `${t.cls.replace('md-yaml-', '')}:${line.slice(t.from, t.to)}`)
  assert.deepEqual(kinds('title: "Metas"'), ['key:title', 'string:"Metas"'])
  assert.deepEqual(kinds('count: 3 # n'), ['key:count', 'literal:3', 'comment:# n'])
  assert.deepEqual(kinds('  - "[[x]]"'), ['punct:-', 'string:"[[x]]"'])
  assert.deepEqual(kinds('created: 2026-12-04'), ['key:created', 'literal:2026-12-04'])
})

test('task toggle rewrites exactly one character, both ways, from anywhere on the marker', () => {
  const s = make(NOTE)
  const at = NOTE.indexOf('- [ ] fazer')
  for (const pos of [at, at + 1, at + 3]) {
    const c = taskToggle(s, pos)
    assert.deepEqual(c, { from: at + 3, to: at + 4, insert: 'x' })
  }
  const done = NOTE.indexOf('- [x] feito')
  const c = taskToggle(s, done)!
  assert.equal(c.to - c.from, 1)
  assert.equal(c.insert, ' ')
  const after = s.update({ changes: c }).state.doc.toString()
  assert.equal(after.length, NOTE.length)
  let diff = 0
  for (let i = 0; i < NOTE.length; i++) if (after[i] !== NOTE[i]) diff++
  assert.equal(diff, 1)
  assert.equal(taskToggle(s, NOTE.indexOf('1. um')), null)
})

test('headings: ATX and setext, inline markup stripped, 1-based lines, none from frontmatter', () => {
  const s = make(NOTE + '\n## Com **negrito** e [[alvo|rótulo]] ##\n\n```\n# not a heading\n```\n')
  assert.deepEqual(headings(s), [
    { level: 1, text: 'Metas do soul-sdk', line: 7 },
    { level: 1, text: 'Setext', line: 15 },
    { level: 2, text: 'Com negrito e rótulo', line: 22 },
  ])
})

test('links: wikilink, markdown link and bare URL under a position', () => {
  const s = make('Veja [[nota|a nota]], [site](https://e.x) e https://bare.example e [rel](../a.md).\n')
  const d = s.doc.toString()
  assert.deepEqual(linkAt(s, d.indexOf('a nota')), { kind: 'wikilink', value: 'nota' })
  assert.deepEqual(linkAt(s, d.indexOf('site')), { kind: 'url', value: 'https://e.x' })
  assert.deepEqual(linkAt(s, d.indexOf('bare')), { kind: 'url', value: 'https://bare.example' })
  assert.deepEqual(linkAt(s, d.indexOf('rel')), { kind: 'path', value: '../a.md' })
  assert.equal(linkAt(s, d.indexOf('Veja')), null)
  assert.deepEqual(wikilinks('a [[x]] b [[y|z]]').map(w => w.target), ['x', 'y'])
})

test('table model keeps bold, code and links of the cells, and the alignment', () => {
  const s = make(NOTE)
  let table = null as Parameters<typeof tableModel>[1] | null
  ensureSyntaxTree(s, s.doc.length, 5000)!.iterate({ enter: n => { if (n.name === 'Table') table = n.node } })
  const m = tableModel(s, table!)
  assert.deepEqual(m.align, ['left', 'right'])
  assert.equal(m.rows.length, 2)
  assert.deepEqual(m.rows[1]![0]!.inline, [{ t: 'strong', c: ['x'] }, ' ', { t: 'code', text: 'c' }])
  assert.deepEqual(m.rows[1]![1]!.inline, [{ t: 'link', href: 'https://e.x', c: ['l'] }])
})

test('switching modes keeps text, selection and undo history; every mode builds its decorations', () => {
  const modeC = new Compartment()
  let s = make(NOTE, modeC.of(modeExtension('raw')))
  s = s.update({ changes: { from: NOTE.indexOf('Texto'), insert: 'zz' }, userEvent: 'input.type' }).state
  s = s.update({ selection: EditorSelection.create([EditorSelection.range(40, 60), EditorSelection.cursor(90)]) }).state
  const text = s.doc.toString(), sel = s.selection.toJSON(), depth = undoDepth(s)
  for (const m of ['formatted', 'rich', 'raw', 'rich', 'formatted'] as const) {
    s = s.update({ effects: modeC.reconfigure(modeExtension(m)) }).state
    assert.equal(s.doc.toString(), text)
    assert.deepEqual(s.selection.toJSON(), sel)
    assert.equal(undoDepth(s), depth)
    if (m !== 'raw') {
      const built = buildInline(s, 0, s.doc.length)
      assert.ok(built.deco.size > 0)
      if (m === 'rich') assert.ok(built.atomic.size > 0, 'rich hides markers off the cursor lines')
      buildBlocks(s)
    }
  }
  let undone: EditorState | null = null
  undo({ state: s, dispatch: tr => { undone = tr.state } })
  assert.equal(undone!.doc.toString(), NOTE)
})

test('revealed lines follow the selection, and freeze while the pointer is held', () => {
  let s = make('a\nb\nc\nd\n')
  s = s.update({ selection: EditorSelection.cursor(2) }).state
  assert.deepEqual(s.field(revealField).lines, [[2, 2]])
  s = s.update({ effects: setPointerHeld.of(true) }).state
  s = s.update({ selection: EditorSelection.range(2, 6) }).state
  assert.deepEqual(s.field(revealField).lines, [[2, 2]], 'frozen while held')
  s = s.update({ effects: setPointerHeld.of(false) }).state
  assert.deepEqual(s.field(revealField).lines, [[2, 4]])
  assert.deepEqual(selectionLines(make('a\nb\nc', EditorState.allowMultipleSelections.of(true)).update({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2), EditorSelection.cursor(4)]) }).state), [[1, 3]])
})

test('external edits: own undo step, flagged external, cursor mapped; typing is user', () => {
  let s = make('hello world\n')
  s = s.update({ selection: EditorSelection.cursor(6) }).state
  const spec = externalSpec(s, { fullText: 'well, hello world\n' })!
  const tr = s.update(spec)
  assert.equal(changeOrigin(tr), 'external')
  assert.equal(tr.state.doc.toString(), 'well, hello world\n')
  assert.equal(tr.state.selection.main.head, 12)
  assert.equal(undoDepth(tr.state), 1)
  assert.equal(externalSpec(tr.state, { fullText: 'well, hello world\n' }), null)
  assert.equal(changeOrigin(s.update({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' })), 'user')
  assert.equal(changeOrigin(tr.state.update(externalSpec(tr.state, [{ from: 0, to: 4, insert: 'Well' }])!)), 'external')
  assert.deepEqual(minimalChange('abcdef', 'abXdef'), { from: 2, to: 3, insert: 'X' })
})

test('external edits keep the selection on the lines they leave as they were, even when the host replaces whole lines around it', () => {
  const lines = ['1. one', '2. two tether', '3. three', '4. four']
  const was = lines.join('\n') + '\n'
  const now = ['1. one (edited)', lines[1], '3. three (edited)', lines[3]].join('\n') + '\n'
  const at = was.indexOf('tether')
  const s = make(was).update({ selection: EditorSelection.range(at, at + 6) }).state
  // What the note panel sends for a disk reload: the whole run of lines from the first changed one to the last.
  const wholeLines = [{ from: 0, to: was.indexOf('4. four'), insert: now.slice(0, now.indexOf('4. four')) }]
  for (const input of [wholeLines, { fullText: now }]) {
    const tr = s.update(externalSpec(s, input)!)
    assert.equal(tr.state.doc.toString(), now)
    const r = tr.state.selection.main
    assert.equal(tr.state.sliceDoc(r.from, r.to), 'tether', 'the match on the untouched line is still selected')
    assert.equal(r.anchor < r.head, true, 'and not turned inside out')
  }
  // Cursor at the start of an edited line stays there: only the end of the line changed.
  const c = make(was).update({ selection: EditorSelection.cursor(0) }).state
  assert.equal(c.update(externalSpec(c, wholeLines)!).state.selection.main.head, 0)
})

test('external edits: a selection whose text was replaced becomes a cursor at the start of the replacement, never an inside-out range', () => {
  const s = make('alpha\nbeta gamma\ndelta\n').update({ selection: EditorSelection.range(12, 15) }).state
  const tr = s.update(externalSpec(s, { fullText: 'alpha\nbeta GAMMA!\ndelta\n' })!)
  const r = tr.state.selection.main
  assert.deepEqual([r.anchor, r.head], [11, 11], 'the selected "amm" was replaced with the rest of its word')
  const gone = make('abc def ghi').update({ selection: EditorSelection.range(4, 7) }).state
  const after = gone.update(externalSpec(gone, [{ from: 2, to: 9, insert: 'XYZ' }])!).state.selection.main
  assert.deepEqual([after.anchor, after.head], [2, 2])
})

test('refineChanges cuts a change along the lines it keeps and trims it to the differing characters', () => {
  const doc = make('a\nb\nc\nd\n').doc
  assert.deepEqual(refineChanges(doc, [{ from: 0, to: 6, insert: 'a!\nb\nc!\n' }]), [{ from: 1, to: 1, insert: '!' }, { from: 5, to: 5, insert: '!' }])
  assert.deepEqual(refineChanges(doc, [{ from: 0, to: 2, insert: 'a\n' }]), [], 'a no-op change vanishes')
  assert.deepEqual(refineChanges(doc, [{ from: 2, to: 2, insert: 'x\n' }]), [{ from: 2, to: 2, insert: 'x\n' }], 'a pure insertion')
  const emoji = make('x\u{1F600}y').doc
  assert.deepEqual(refineChanges(emoji, [{ from: 0, to: 4, insert: 'x\u{1F601}y' }]), [{ from: 1, to: 3, insert: '\u{1F601}' }], 'a surrogate pair is never cut in half')
})

test('fallback colouring: known languages tokenised, unknown ones left alone', () => {
  const code = 'const x = "s" // c\nfoo(42)'
  const t = fallbackColorize(code, 'ts')!.map(k => `${k.cls.replace('md-tok-', '')}:${code.slice(k.from, k.to)}`)
  assert.deepEqual(t, ['keyword:const', 'string:"s"', 'comment:// c', 'func:foo', 'number:42'])
  assert.equal(fallbackColorize('x', 'brainfuck'), null)
})

test('table cells: a wikilink wins over the brackets the parser reads as links; not inside code', () => {
  const s = make('| a | b |\n|---|---|\n| ver [[nota]] | `[[no]]` |\n')
  let table = null as Parameters<typeof tableModel>[1] | null
  ensureSyntaxTree(s, s.doc.length, 5000)!.iterate({ enter: n => { if (n.name === 'Table') table = n.node } })
  const m = tableModel(s, table!)
  assert.deepEqual(m.rows[1]![1]!.inline, [{ t: 'code', text: '[[no]]' }])
  assert.deepEqual(m.rows[1]![0]!.inline.filter(p => typeof p !== 'string'), [{ t: 'wikilink', target: 'nota', text: 'nota' }])
})

test('rootLook: the class and the custom properties the stylesheet reads for a look', () => {
  const base = { mode: 'formatted', bigHeadings: true, richFont: 'ui', richWidth: 820, fitNarrow: true } as const
  const a = rootLook(base)
  assert.equal(a.className, 'md-editor md-mode-formatted md-big-headings')
  assert.equal(a.vars['--md-rich-width'], '820px')
  assert.match(a.vars['--md-rich-font']!, /^var\(--ui/)
  assert.equal(rootLook({ ...base, bigHeadings: false }).className, 'md-editor md-mode-formatted', 'the class goes with the option')
  assert.equal(rootLook({ ...base, mode: 'rich' }).className, 'md-editor md-mode-rich md-big-headings')
  assert.match(rootLook({ ...base, richFont: 'serif' }).vars['--md-rich-font']!, /Georgia/)
  assert.equal(rootLook({ ...base, richWidth: 640 }).vars['--md-rich-width'], '640px')
  assert.equal(rootLook({ ...base, richWidth: null }).vars['--md-rich-width'], 'none', 'the whole width')
  assert.equal(rootLook({ ...base, mode: 'rich', fitNarrow: false }).className, 'md-editor md-mode-rich md-big-headings md-rich-fixed', 'fixed width: the column keeps it')
  assert.equal(rootLook({ ...base, mode: 'rich', fitNarrow: false, richWidth: null }).className, 'md-editor md-mode-rich md-big-headings', 'the full width is no width to keep')
})

test('rootLook: fitContent adds the fit class; without it the root keeps filling its parent', () => {
  const base = { mode: 'formatted' as const, bigHeadings: false, richFont: 'ui' as const, richWidth: null, fitNarrow: true }
  assert.equal(rootLook(base).className, 'md-editor md-mode-formatted', 'absent: today\'s class, untouched')
  assert.equal(rootLook({ ...base, fitContent: true }).className, 'md-editor md-mode-formatted md-fit')
  const css = readFileSync(new URL('../../app/renderer/md-editor/md-editor.css', import.meta.url), 'utf8')
  assert.match(css, /\.md-editor \{[^}]*height: 100%/s, 'the default root still has height 100%')
  assert.match(css, /\.md-editor \.cm-editor \{ height: 100%/, 'the default editor still has height 100%')
  assert.match(css, /\.md-editor\.md-fit, \.md-editor\.md-fit \.cm-editor \{ height: auto; \}/, 'height auto only under .md-fit')
  assert.match(css, /\.md-editor\.md-fit \.cm-scroller \{ overflow-y: visible; \}/, 'no vertical scroll only under .md-fit')
})
