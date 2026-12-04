// Candidate C: own decorations over @codemirror/lang-markdown's Lezer tree, no live-preview library.
// One StateField builds line/mark/replace decorations from the tree for two modes:
//   fmt  -> every marker stays visible, dimmed; headings, emphasis, code, links... styled
//   rich -> markers off the cursor line are replaced by nothing; tables, task boxes, bullets and fence labels become widgets
import { EditorSelection, EditorState, Facet, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { HighlightStyle, ensureSyntaxTree, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import type { Text } from '@codemirror/state'
import { mount, type Mode, type Variant } from './shell.ts'
import sample from '../sample.md'

const modeFacet = Facet.define<Mode, Mode>({ combine: (v) => v[0] ?? 'raw' })

// The parser does not know YAML frontmatter (its `---` pair becomes a rule plus a setext heading), so the range is found
// by hand and every tree node that starts inside it is ignored.
function frontmatterEnd(doc: Text): number {
  if (doc.lines < 2 || !/^---\s*$/.test(doc.line(1).text)) return -1
  for (let n = 2; n <= doc.lines; n++) if (/^---\s*$/.test(doc.line(n).text)) return doc.line(n).to
  return -1
}

class BulletWidget extends WidgetType {
  override toDOM(): HTMLElement {
    const s = document.createElement('span')
    s.className = 'bullet'
    s.textContent = '•'
    return s
  }
  override eq(): boolean { return true }
}

class LangWidget extends WidgetType {
  readonly label: string
  constructor(label: string) { super(); this.label = label }
  override toDOM(): HTMLElement {
    const s = document.createElement('span')
    s.className = 'cb-lang'
    s.textContent = this.label
    return s
  }
  override eq(o: LangWidget): boolean { return o.label === this.label }
}

// A task box rewrites exactly one character of the document: the space or x between the brackets.
class CheckWidget extends WidgetType {
  readonly checked: boolean
  readonly charOffset: number
  constructor(checked: boolean, charOffset: number) { super(); this.checked = checked; this.charOffset = charOffset }
  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'task-box'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = this.checked
    input.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const at = view.posAtDOM(wrap) + this.charOffset
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.checked ? ' ' : 'x' }, userEvent: 'input.toggle' })
    })
    wrap.append(input)
    return wrap
  }
  override eq(o: CheckWidget): boolean { return o.checked === this.checked && o.charOffset === this.charOffset }
  override ignoreEvent(): boolean { return true }
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
}

class TableWidget extends WidgetType {
  readonly lines: string[]
  constructor(lines: string[]) { super(); this.lines = lines }
  override toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div')
    box.className = 'tblw'
    const table = document.createElement('table')
    const [head, , ...rows] = this.lines.map(splitRow)
    const thead = table.createTHead().insertRow()
    for (const c of head ?? []) thead.append(Object.assign(document.createElement('th'), { textContent: c }))
    const body = table.createTBody()
    for (const r of rows) {
      const tr = body.insertRow()
      for (const c of r) tr.insertCell().textContent = c
    }
    box.append(table)
    // Clicking the rendered table puts the cursor inside it, which flips it back to text.
    box.addEventListener('mousedown', (e) => {
      e.preventDefault()
      view.dispatch({ selection: EditorSelection.cursor(view.posAtDOM(box)), scrollIntoView: true })
      view.focus()
    })
    return box
  }
  override eq(o: TableWidget): boolean { return o.lines.join('\n') === this.lines.join('\n') }
  override ignoreEvent(): boolean { return true }
}

interface Built { deco: DecorationSet; atomic: DecorationSet }

const mk = Decoration.mark({ class: 'mk' })
const cls = (c: string) => Decoration.mark({ class: c })
const lineCls = (c: string, style?: string) => Decoration.line({ class: c, ...(style ? { attributes: { style } } : {}) })
const hidden = Decoration.replace({})

function build(state: EditorState): Built {
  const mode = state.facet(modeFacet)
  const rich = mode === 'rich'
  const doc = state.doc
  const out: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  const active = new Set<number>()
  for (const r of state.selection.ranges) for (let n = doc.lineAt(r.from).number; n <= doc.lineAt(r.to).number; n++) active.add(n)
  const isActive = (pos: number) => active.has(doc.lineAt(pos).number)
  const touches = (from: number, to: number) => state.selection.ranges.some((r) => r.from <= to && r.to >= from)

  // A marker: hidden off the cursor line in rich mode, dimmed otherwise.
  const marker = (from: number, to: number) => {
    if (from >= to) return
    if (rich && !isActive(from)) {
      out.push(hidden.range(from, to))
      atomic.push(hidden.range(from, to))
    } else out.push(mk.range(from, to))
  }
  const fmEnd = frontmatterEnd(doc)
  if (fmEnd >= 0) {
    const last = doc.lineAt(fmEnd).number
    for (let n = 1; n <= last; n++) {
      const line = doc.line(n)
      out.push(lineCls('fm').range(line.from))
      const key = /^([A-Za-z_][\w-]*)(?=:)/.exec(line.text)
      if (key) out.push(cls('k').range(line.from, line.from + key[1]!.length))
      if (n === 1 || n === last) out.push(mk.range(line.from, line.to))
    }
  }

  const codeRanges: [number, number][] = []
  const tree = ensureSyntaxTree(state, doc.length, 100)
  tree?.iterate({
    enter(n) {
      if (n.name === 'Document') return
      if (n.from < fmEnd) return false
      const name = n.name
      const { from, to } = n
      let m: RegExpExecArray | null
      if ((m = /^ATXHeading(\d)$/.exec(name))) out.push(lineCls('h' + m[1]).range(doc.lineAt(from).from))
      else if (name === 'HeaderMark') marker(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to)
      else if (name === 'StrongEmphasis') out.push(cls('b').range(from, to))
      else if (name === 'Emphasis') out.push(cls('i').range(from, to))
      else if (name === 'Strikethrough') out.push(cls('st').range(from, to))
      else if (name === 'EmphasisMark' || name === 'StrikethroughMark') marker(from, to)
      else if (name === 'InlineCode') {
        codeRanges.push([from, to])
        out.push(cls('cd').range(from, to))
      } else if (name === 'CodeMark' && n.node.parent?.name === 'InlineCode') marker(from, to)
      else if (name === 'Link') {
        const url = n.node.getChild('URL')
        if (!url) return false // `[[x]]` parses as a bare Link with no URL: handled by the wikilink pass
        const marks = n.node.getChildren('LinkMark')
        const open = marks[0], close = marks[1]
        if (open && close) {
          out.push(cls('lk').range(open.to, close.from))
          marker(open.from, open.to)
          marker(close.from, to) // `](url "title")`
        }
        return false
      } else if (name === 'Blockquote') {
        for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) out.push(lineCls('q').range(doc.line(l).from))
      } else if (name === 'QuoteMark') marker(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to)
      else if (name === 'ListMark') {
        const line = doc.lineAt(from)
        const task = /^\[( |x|X)\]/.exec(doc.sliceString(to + 1, to + 5))
        const checked = !!task && task[1] !== ' '
        const ind = to + 1 - line.from
        out.push(lineCls('li ' + (n.node.parent?.parent?.name === 'OrderedList' ? 'ol' : 'ul') + (task ? ' task' : '') + (checked ? ' done' : ''), `--ind:${ind}ch`).range(line.from))
        if (rich && task) {
          // "- [ ]" becomes one box; the whole range is replaced even on the cursor line, otherwise it could never be clicked.
          const w = Decoration.replace({ widget: new CheckWidget(checked, to + 2 - from) })
          out.push(w.range(from, to + 4))
          atomic.push(w.range(from, to + 4))
        } else if (rich && !isActive(from) && n.node.parent?.parent?.name === 'BulletList') {
          const w = Decoration.replace({ widget: new BulletWidget() })
          out.push(w.range(from, to))
          atomic.push(w.range(from, to))
        } else out.push(cls('lm').range(from, to))
      } else if (name === 'TaskMarker' && !rich) out.push(cls('tb').range(from, to))
      else if (name === 'FencedCode') {
        codeRanges.push([from, to])
        const first = doc.lineAt(from), last = doc.lineAt(to)
        for (let l = first.number; l <= last.number; l++) {
          const c = 'cb' + (l === first.number ? ' cb-open' : '') + (l === last.number && last.number > first.number && /^\s*(`{3,}|~{3,})\s*$/.test(last.text) ? ' cb-close' : '')
          out.push(lineCls(c).range(doc.line(l).from))
        }
        const marks = n.node.getChildren('CodeMark')
        const info = n.node.getChild('CodeInfo')
        const open = marks[0]
        if (open) {
          const end = info ? info.to : open.to
          if (rich && !isActive(open.from)) {
            const w = Decoration.replace({ widget: new LangWidget(info ? doc.sliceString(info.from, info.to) : '') })
            out.push(w.range(open.from, end))
            atomic.push(w.range(open.from, end))
          } else out.push(mk.range(open.from, end))
        }
        const close = marks[1]
        if (close) marker(close.from, close.to)
        return false
      } else if (name === 'Table') {
        if (rich && !touches(from, to)) {
          const lines: string[] = []
          for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) lines.push(doc.line(l).text)
          out.push(Decoration.replace({ widget: new TableWidget(lines), block: true }).range(from, to))
          return false
        }
        for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) out.push(lineCls('trow').range(doc.line(l).from))
      } else if (name === 'TableDelimiter') out.push(cls('tb').range(from, to))
      return undefined
    },
  })

  // Wikilinks: not part of CommonMark/GFM, so a regex over each line outside code and frontmatter.
  const inCode = (p: number) => p < fmEnd || codeRanges.some(([a, b]) => p >= a && p < b)
  for (let l = 1; l <= doc.lines; l++) {
    const line = doc.line(l)
    if (!line.text.includes('[[')) continue
    for (const m of line.text.matchAll(/\[\[([^\]\n|]+)(\|[^\]\n]+)?\]\]/g)) {
      const from = line.from + m.index
      if (inCode(from)) continue
      const to = from + m[0].length
      if (rich && !isActive(from)) {
        const labelFrom = m[2] ? from + 2 + m[1]!.length + 1 : from + 2
        out.push(hidden.range(from, labelFrom), hidden.range(to - 2, to), cls('wl').range(labelFrom, to - 2))
        atomic.push(hidden.range(from, labelFrom), hidden.range(to - 2, to))
      } else out.push(cls('wl').range(from, to))
    }
  }
  return { deco: Decoration.set(out, true), atomic: Decoration.set(atomic, true) }
}

const field = StateField.define<Built>({
  create: (state) => build(state),
  update(value, tr) {
    const modeChanged = tr.startState.facet(modeFacet) !== tr.state.facet(modeFacet)
    return tr.docChanged || tr.selection || modeChanged ? build(tr.state) : value
  },
  provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), EditorView.atomicRanges.of((view) => view.state.field(f).atomic)],
})

// Only code tokens are coloured; markdown's own tags (heading, strong...) are styled by the decorations above.
const codeColours = syntaxHighlighting(HighlightStyle.define([
  { tag: t.comment, color: '#7a8190', fontStyle: 'italic' },
  { tag: t.string, color: '#a8d18d' },
  { tag: [t.number, t.bool], color: '#d7a65f' },
  { tag: [t.keyword, t.operatorKeyword, t.controlKeyword], color: '#c594e6' },
  { tag: [t.typeName, t.className], color: '#6fc3d6' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#7fb2ff' },
  { tag: t.propertyName, color: '#e6a37a' },
]))

const variant: Variant = {
  base: [],
  mode(mode) {
    if (mode === 'raw') return []
    return [modeFacet.of(mode), field, codeColours]
  },
}

mount(variant, sample)
