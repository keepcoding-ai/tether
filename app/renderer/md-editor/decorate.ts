// Decorations of the formatted and rich modes, read from the Lezer markdown tree. The document is never rewritten:
//   formatted  every marker stays visible, dimmed; headings, emphasis, code, links, quotes, lists, frontmatter styled
//   rich       markers off the revealed lines (reveal.ts) are replaced by nothing or by a widget; tables become a
//              rendered block, tasks a clickable box, bullets a glyph, the fence opener a language label
// Inline and line decorations cover only the viewport (a ViewPlugin); rendered tables and the frontmatter's bar change
// the vertical layout, which only a StateField may do, and come from a field that walks the block structure alone.
// Widgets are built by an injected WidgetKit (widgets.ts in the editor), so this module stays free of the DOM.
import { EditorSelection, EditorState, Facet, StateEffect, StateField, type Compartment, type Extension, type Line, type Range, type TransactionSpec } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate, type WidgetType } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { fallbackColorize, frontmatterHang, frontmatterRange, frontmatterKeys, inLiteral, tableModel, wikilinks, yamlTokens, type Colorize, type MdFrontmatterModel, type MdTableLoose, type MdTableModel, type MdToken } from './syntax.ts'
import { claimedByMarkdown, foundField, unclaimed } from './links.ts'
import { lineRevealed, rangeRevealed, revealField, type LineRanges } from './reveal.ts'
import { AsyncCodeCache, fenceLanguage, type CodeTokens } from './code-tokens.ts'

export type DecoratedMode = 'formatted' | 'rich'

export interface WidgetKit {
  bullet(depth: number): WidgetType
  task(checked: boolean): WidgetType
  fenceLabel(lang: string): WidgetType
  table(model: MdTableModel): WidgetType
  /** The header bar of the frontmatter (a block widget): with keys, the whole folded block; without, the top of the open box. */
  frontmatter(model: MdFrontmatterModel): WidgetType
}

export const modeFacet = Facet.define<DecoratedMode, DecoratedMode>({ combine: v => v[0] ?? 'formatted' })
/** The rich mode folds the frontmatter to one line (absent: unfolded); the formatted mode ignores it. */
export const collapseFrontmatterFacet = Facet.define<boolean, boolean>({ combine: v => v[0] ?? false })
export const widgetKitFacet = Facet.define<WidgetKit, WidgetKit | null>({ combine: v => v[0] ?? null })
export const colorizeFacet = Facet.define<Colorize, Colorize>({ combine: v => v[0] ?? fallbackColorize })
/** The asynchronous colourer of fenced code (code-tokens.ts); absent: the synchronous one above alone. */
export const codeTokensFacet = Facet.define<CodeTokens, CodeTokens | null>({ combine: v => v[0] ?? null })
/** Results of the asynchronous colourer arrived (or were dropped): the inline decorations are built again. */
export const codeTokensReady = StateEffect.define<null>()

const HIDDEN = Decoration.replace({})

/** A bounded memo of colourer results, one per editor (code blocks are re-coloured on every viewport rebuild otherwise). */
export class ColorCache {
  private readonly map = new Map<string, MdToken[] | null>()
  get(colorize: Colorize, code: string, lang: string): MdToken[] | null {
    const key = lang + '\n' + code
    if (this.map.has(key)) return this.map.get(key)!
    let tokens: MdToken[] | null
    try {
      tokens = colorize(code, lang)
    } catch {
      tokens = null
    }
    if (this.map.size >= 64) this.map.delete(this.map.keys().next().value!)
    this.map.set(key, tokens)
    return tokens
  }
}

interface LineInfo { cls: Set<string>; style: Map<string, string> }

const tableLinesOf = (state: EditorState, n: SyntaxNode): [number, number] => [state.doc.lineAt(n.from).number, state.doc.lineAt(n.to).number]

/** A table renders as a widget in rich mode when it fills whole lines and no revealed line touches it. */
function tableRenders(state: EditorState, n: SyntaxNode, lines: LineRanges): boolean {
  const doc = state.doc
  if (doc.lineAt(n.from).from !== n.from || doc.lineAt(n.to).to !== n.to) return false
  const [a, b] = tableLinesOf(state, n)
  return !rangeRevealed(lines, a, b)
}

/**
 * The frontmatter folds to its one-line widget in rich mode when the option is on and no revealed line touches it,
 * the opening fence excepted: a note opens with the cursor at offset 0, inside the block, and must still open folded.
 */
function frontmatterFolds(state: EditorState, n: SyntaxNode, lines: LineRanges): boolean {
  if (state.facet(modeFacet) !== 'rich' || !state.facet(collapseFrontmatterFacet)) return false
  const doc = state.doc
  if (n.from !== 0 || doc.lineAt(n.to).to !== n.to) return false
  return !rangeRevealed(lines, doc.lineAt(n.from).number + 1, doc.lineAt(n.to).number)
}

/**
 * The transaction that puts the fold option in force through its compartment. Folding is an explicit request, so a
 * selection on the content lines (which would keep the source revealed while the chevron already says folded) leaves
 * the block: the cursor goes to the line after it, or to the opening fence when nothing follows.
 */
export function collapseFrontmatterSpec(state: EditorState, compartment: Compartment, collapse: boolean): TransactionSpec {
  const effects = compartment.reconfigure(collapseFrontmatterFacet.of(collapse))
  const fm = collapse ? frontmatterRange(state) : null
  if (!fm || fm.from !== 0) return { effects }
  const doc = state.doc
  const first = doc.lineAt(fm.from).number + 1, last = doc.lineAt(fm.to).number
  const inside = state.selection.ranges.some(r => doc.lineAt(r.to).number >= first && doc.lineAt(r.from).number <= last)
  if (!inside) return { effects }
  return { effects, selection: EditorSelection.cursor(fm.to < doc.length ? fm.to + 1 : 0) }
}

/**
 * The two fence lines of a frontmatter the rich mode draws as a box under its header bar: a closed block starting the
 * document and ending at a line end. Null otherwise (the fences are then drawn as source, as in the formatted mode).
 */
function frontmatterFences(state: EditorState, n: SyntaxNode): { open: Line; close: Line } | null {
  if (state.facet(modeFacet) !== 'rich' || !state.facet(widgetKitFacet)) return null
  const doc = state.doc
  if (n.from !== 0 || n.getChildren('FrontmatterMark').length < 2) return null
  const open = doc.lineAt(0), close = doc.lineAt(n.to)
  return close.to === n.to && close.number > open.number ? { open, close } : null
}

const LIST = new Set(['BulletList', 'OrderedList'])
function listDepth(n: SyntaxNode): number {
  let d = 0
  for (let p = n.parent; p; p = p.parent) if (LIST.has(p.name)) d++
  return d
}

export interface Built { deco: DecorationSet; atomic: DecorationSet }

/** Inline and line decorations of [from, to) for the decorated modes. */
export function buildInline(state: EditorState, from: number, to: number, cache = new ColorCache(), codeCache?: AsyncCodeCache): Built {
  const mode = state.facet(modeFacet)
  const rich = mode === 'rich'
  const kit = state.facet(widgetKitFacet)
  const colorize = state.facet(colorizeFacet)
  const codeTokens = codeCache ? state.facet(codeTokensFacet) : null
  const reveal = state.field(revealField, false)
  const revealedLines = reveal ? reveal.lines : []
  const doc = state.doc
  const out: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  const lines = new Map<number, LineInfo>()
  const marks = new Map<string, Decoration>()
  const mark = (cls: string): Decoration => {
    let d = marks.get(cls)
    if (!d) marks.set(cls, (d = Decoration.mark({ class: cls })))
    return d
  }

  const lineOf = (pos: number): LineInfo => {
    const at = doc.lineAt(pos).from
    let info = lines.get(at)
    if (!info) lines.set(at, (info = { cls: new Set(), style: new Map() }))
    return info
  }
  const lineCls = (pos: number, ...cls: string[]) => {
    const info = lineOf(pos)
    for (const c of cls) info.cls.add(c)
  }
  /** Every line of [a, b] that lies in the built range. */
  const eachLine = (a: number, b: number, fn: (lineFrom: number, n: number, first: boolean, last: boolean) => void) => {
    const first = doc.lineAt(a).number, last = doc.lineAt(b).number
    const lo = Math.max(first, doc.lineAt(from).number), hi = Math.min(last, doc.lineAt(to).number)
    for (let n = lo; n <= hi; n++) fn(doc.line(n).from, n, n === first, n === last)
  }
  const revealedAt = (pos: number) => lineRevealed(revealedLines, doc.lineAt(pos).number)
  const sameLine = (a: number, b: number) => doc.lineAt(a).to >= b
  const add = (cls: string, a: number, b: number) => { if (a < b) out.push(mark(cls).range(a, b)) }
  /** Replace [a, b) by nothing or a widget; the cursor steps over it. Only inside one line. */
  const hide = (a: number, b: number, widget?: WidgetType | null) => {
    if (a >= b || !sameLine(a, b)) return
    const d = widget ? Decoration.replace({ widget }) : HIDDEN
    out.push(d.range(a, b))
    atomic.push(d.range(a, b))
  }
  /** A markdown marker: hidden off the revealed lines in rich mode, dimmed otherwise. */
  const marker = (a: number, b: number) => {
    if (a >= b) return
    if (rich && !revealedAt(a) && sameLine(a, b)) hide(a, b)
    else add('md-mark', a, b)
  }
  const spaceAfter = (p: number) => (/[ \t]/.test(doc.sliceString(p, p + 1)) ? p + 1 : p)

  // Wikilinks are not CommonMark: found by line, and the tree's own reading of their brackets is ignored.
  const wiki: [number, number][] = []
  for (let n = doc.lineAt(from).number, end = doc.lineAt(to).number; n <= end; n++) {
    const line = doc.line(n)
    for (const w of wikilinks(line.text)) {
      const a = line.from + w.from, b = line.from + w.to
      if (inLiteral(state, a)) continue
      wiki.push([a, b])
      const labelFrom = line.from + w.labelFrom
      if (rich && !revealedAt(a)) {
        hide(a, labelFrom)
        hide(b - 2, b)
        add('md-wikilink', labelFrom, b - 2)
      } else {
        add('md-mark', a, labelFrom)
        add('md-wikilink', labelFrom, b - 2)
        add('md-mark', b - 2, b)
      }
    }
  }
  const inWiki = (a: number, b: number) => wiki.some(([x, y]) => a >= x && b <= y)

  syntaxTree(state).iterate({
    from,
    to,
    enter(n) {
      const name = n.name
      const a = n.from, b = n.to
      switch (name) {
        case 'Document': return undefined
        case 'Frontmatter': {
          if (rich && kit && frontmatterFolds(state, n.node, revealedLines)) return false
          // Rich: the fences are hidden by the block field (the header bar stands for the opening one); the content lines
          // are the box under the bar, the last one closing it, each with its hanging indent for wrapped lines.
          const fences = rich ? frontmatterFences(state, n.node) : null
          if (fences) {
            if (fences.close.number - fences.open.number < 2) return false
            eachLine(fences.open.to + 1, fences.close.from - 1, (lf, ln, _first, last) => {
              const info = lineOf(lf)
              info.cls.add('md-fm')
              if (last) info.cls.add('md-fm-close')
              const text = doc.line(ln).text
              const hang = frontmatterHang(text)
              if (hang > 0) info.style.set('--md-hang', `${hang}ch`)
              for (const t of yamlTokens(text)) add(t.cls, lf + t.from, lf + t.to)
            })
            return false
          }
          eachLine(a, b, (lf, ln, first, last) => {
            lineCls(lf, 'md-fm', ...(first ? ['md-fm-open'] : []), ...(last ? ['md-fm-close'] : []))
            const text = doc.line(ln).text
            if (first || last) add('md-mark', lf, lf + text.length)
            else for (const t of yamlTokens(text)) add(t.cls, lf + t.from, lf + t.to)
          })
          return false
        }
        case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3': case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6':
          lineCls(a, 'md-h', 'md-h' + name.slice(-1))
          return undefined
        case 'SetextHeading1': case 'SetextHeading2': {
          const under = n.node.getChild('HeaderMark')
          eachLine(a, under ? under.from - 1 : b, lf => lineCls(lf, 'md-h', 'md-h' + name.slice(-1)))
          if (under) {
            lineCls(under.from, 'md-setext-under')
            marker(under.from, under.to)
          }
          return undefined
        }
        case 'HeaderMark': {
          const p = n.node.parent
          if (!p || p.name.startsWith('Setext')) return false
          if (a === p.from) marker(a, spaceAfter(b))
          else {
            let s = a
            while (s > p.from && /[ \t]/.test(doc.sliceString(s - 1, s))) s--
            marker(s, b)
          }
          return false
        }
        case 'StrongEmphasis': add('md-strong', a, b); return undefined
        case 'Emphasis': add('md-em', a, b); return undefined
        case 'Strikethrough': add('md-strike', a, b); return undefined
        case 'EmphasisMark': case 'StrikethroughMark': marker(a, b); return false
        case 'InlineCode': {
          add('md-code', a, b)
          for (const m of n.node.getChildren('CodeMark')) marker(m.from, m.to)
          return false
        }
        case 'Escape': if (rich && !revealedAt(a)) hide(a, a + 1); return false
        case 'Link': case 'Image': {
          if (inWiki(a, b)) return false
          const url = n.node.getChild('URL')
          const marks = n.node.getChildren('LinkMark')
          const open = marks[0], close = marks[1]
          if (!open || !close) return undefined
          add(name === 'Image' ? 'md-image' : 'md-link', open.to, close.from)
          marker(open.from, open.to)
          if (url) {
            if (rich && !revealedAt(close.from) && sameLine(close.from, b)) hide(close.from, b)
            else {
              add('md-mark', close.from, b)
              add('md-url', url.from, url.to)
            }
          } else for (const m of marks.slice(1)) marker(m.from, m.to)
          return undefined
        }
        case 'Autolink': {
          const marks = n.node.getChildren('LinkMark')
          for (const m of marks) marker(m.from, m.to)
          const url = n.node.getChild('URL')
          if (url) add('md-link', url.from, url.to)
          return false
        }
        case 'URL': {
          const p = n.node.parent
          if (!p || !['Link', 'Image', 'Autolink'].includes(p.name)) add('md-link', a, b)
          return false
        }
        case 'Blockquote':
          eachLine(a, b, lf => lineCls(lf, 'md-quote'))
          return undefined
        case 'QuoteMark': marker(a, spaceAfter(b)); return false
        case 'ListItem': {
          const depth = listDepth(n.node)
          const firstLine = doc.lineAt(a).from
          eachLine(a, b, lf => {
            const info = lineOf(lf)
            const cur = Number(info.style.get('--md-depth') ?? -1)
            if (depth - 1 > cur) info.style.set('--md-depth', String(depth - 1))
            if (lf !== firstLine) info.cls.add('md-li-cont')
          })
          return undefined
        }
        case 'ListMark': {
          const item = n.node.parent
          const list = item?.parent
          const line = doc.lineAt(a)
          const ordered = list?.name === 'OrderedList'
          const task = item?.getChild('Task')?.getChild('TaskMarker') ?? null
          const checked = !!task && doc.sliceString(task.from + 1, task.from + 2) !== ' '
          const info = lineOf(a)
          info.cls.delete('md-li-cont')
          info.cls.add('md-li')
          info.cls.add(ordered ? 'md-ol' : 'md-ul')
          if (task) info.cls.add('md-task-line')
          if (checked) info.cls.add('md-done')
          const markEnd = spaceAfter(b)
          if (!rich) {
            const contentFrom = task ? spaceAfter(task.to) : markEnd
            info.style.set('--md-hang', `${contentFrom - line.from}ch`)
            add('md-list-mark', a, b)
            if (task) add('md-task-mark', task.from, task.to)
            return false
          }
          // Rich: the indentation becomes padding (by depth), so the leading whitespace is always hidden.
          hide(line.from, a)
          if (task) {
            hide(a, spaceAfter(task.to), kit ? kit.task(checked) : null)
            if (!kit) add('md-task-mark', task.from, task.to)
          } else if (!ordered && !revealedAt(a) && kit) {
            hide(a, markEnd, kit.bullet(listDepth(n.node.parent ?? n.node) - 1))
          } else {
            add(ordered ? 'md-list-mark md-ol-mark' : 'md-list-mark', a, b)
            hide(b, markEnd)
          }
          return false
        }
        case 'Paragraph': {
          if (rich && n.node.parent?.name === 'ListItem') {
            const itemLine = doc.lineAt(n.node.parent.from).from
            eachLine(a, b, lf => {
              if (lf === itemLine) return
              const text = doc.lineAt(lf).text
              const ws = text.length - text.trimStart().length
              if (ws > 0) hide(lf, lf + ws)
            })
          }
          return undefined
        }
        case 'FencedCode': {
          const marks = n.node.getChildren('CodeMark')
          const info = n.node.getChild('CodeInfo')
          const open = marks[0]
          const close = marks.length > 1 ? marks[marks.length - 1]! : null
          const closesBlock = !!close && doc.lineAt(close.from).number > doc.lineAt(a).number
          eachLine(a, b, (lf, _n, first, last) => lineCls(lf, 'md-fence', ...(first ? ['md-fence-open'] : []), ...(last && closesBlock ? ['md-fence-close'] : [])))
          const lang = info ? doc.sliceString(info.from, info.to).split(/\s/)[0]! : ''
          if (open) {
            const end = info ? info.to : open.to
            if (rich && !revealedAt(open.from)) hide(open.from, doc.lineAt(open.from).to, kit ? kit.fenceLabel(lang) : null)
            else {
              add('md-mark', open.from, open.to)
              if (info) add('md-fence-info', info.from, end)
            }
          }
          if (close && closesBlock) marker(close.from, close.to)
          const text = n.node.getChild('CodeText')
          if (text && lang) {
            const code = doc.sliceString(text.from, text.to)
            const tokens = (codeTokens && codeCache ? codeCache.get(codeTokens, fenceLanguage(lang), code) : null) ?? cache.get(colorize, code, lang)
            if (tokens) {
              for (const t of tokens) {
                const ta = text.from + t.from, tb = text.from + t.to
                if (tb > from && ta < to && ta < tb && tb <= text.to) add(t.cls, ta, tb)
              }
            }
          }
          return false
        }
        case 'CodeBlock':
          eachLine(a, b, lf => lineCls(lf, 'md-fence', 'md-indented-code'))
          return false
        case 'Table': {
          if (rich && kit && tableRenders(state, n.node, revealedLines)) return false
          eachLine(a, b, lf => lineCls(lf, 'md-table-row'))
          return undefined
        }
        case 'TableHeader': lineCls(a, 'md-table-head'); return undefined
        case 'TableDelimiter': {
          if (doc.lineAt(a).from === a && b - a > 1) lineCls(a, 'md-table-sep')
          add('md-table-delim', a, b)
          return false
        }
        case 'HorizontalRule': {
          lineCls(a, 'md-hr')
          if (rich && !revealedAt(a)) {
            lineCls(a, 'md-hr-drawn')
            hide(a, b)
          } else add('md-mark', a, b)
          return false
        }
        case 'HTMLBlock': case 'HTMLTag': case 'CommentBlock': case 'Comment':
          add('md-html', a, b)
          return false
        default:
          return undefined
      }
    },
  })

  for (const [at, info] of lines) {
    if (at < from && doc.lineAt(from).from !== at) continue
    const style = [...info.style].map(([k, v]) => `${k}:${v}`).join(';')
    out.push(Decoration.line({ class: [...info.cls].join(' '), ...(style ? { attributes: { style } } : {}) }).range(at))
  }
  return { deco: Decoration.set(out, true), atomic: Decoration.set(atomic, true) }
}

/** The host's loose links (links.ts) inside [from, to) that markdown does not claim, offsets relative to `from`. */
function looseInTable(state: EditorState, from: number, to: number): MdTableLoose[] {
  const inside = (state.field(foundField, false) ?? []).filter(l => l.from >= from && l.to <= to)
  if (inside.length === 0) return []
  return unclaimed(inside, claimedByMarkdown(state, from, to)).map(l => ({ offset: l.from - from, text: state.sliceDoc(l.from, l.to), ref: l.ref }))
}

/** The block replacements of the rich mode; `atomic` holds the ones the cursor steps over as one unit. */
export interface Blocks { deco: DecorationSet; atomic: DecorationSet }
const NO_BLOCKS: Blocks = { deco: Decoration.none, atomic: Decoration.none }

/** A whole hidden line: a block replacement with no widget, which CodeMirror draws as an empty block. */
const HIDDEN_LINE = Decoration.replace({ block: true })

/**
 * Block replacements of the rich mode over whole lines, from the block structure of the whole document: rendered
 * tables and the frontmatter. A table is entered by the cursor (which turns it back into source). The frontmatter
 * always opens with its header bar: folded, the bar is the whole block; unfolded, the bar replaces the opening fence and
 * the closing fence is hidden. Every hidden part is atomic together with the line break that joins it to the visible
 * text, so the arrows land on the first content line, the line after the block, or the end of the last content line,
 * and never on a fence (or the last line of a folded block, which would unfold it).
 */
export function buildBlocks(state: EditorState): Blocks {
  const kit = state.facet(widgetKitFacet)
  if (!kit || state.facet(modeFacet) !== 'rich') return NO_BLOCKS
  const lines = state.field(revealField, false)?.lines ?? []
  const len = state.doc.length
  const out: Range<Decoration>[] = []
  const atomic: Range<Decoration>[] = []
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name === 'Frontmatter') {
        if (frontmatterFolds(state, n.node, lines)) {
          const keys = frontmatterKeys(state.sliceDoc(n.from, n.to))
          out.push(Decoration.replace({ widget: kit.frontmatter({ keys, collapsed: true, alone: true }), block: true }).range(n.from, n.to))
          atomic.push(HIDDEN.range(n.from, Math.min(len, n.to + 1)))
          return false
        }
        const fences = frontmatterFences(state, n.node)
        if (!fences) return false
        const { open, close } = fences
        const collapsed = state.facet(collapseFrontmatterFacet)
        if (close.number === open.number + 1) {
          out.push(Decoration.replace({ widget: kit.frontmatter({ collapsed, alone: true }), block: true }).range(open.from, close.to))
          atomic.push(HIDDEN.range(open.from, Math.min(len, close.to + 1)))
          return false
        }
        out.push(Decoration.replace({ widget: kit.frontmatter({ collapsed }), block: true }).range(open.from, open.to))
        out.push(HIDDEN_LINE.range(close.from, close.to))
        atomic.push(HIDDEN.range(open.from, open.to + 1))
        atomic.push(HIDDEN.range(close.from - 1, Math.min(len, close.to + 1)))
        return false
      }
      if (n.name === 'Table') {
        if (tableRenders(state, n.node, lines)) {
          const model = tableModel(state, n.node)
          model.loose = looseInTable(state, n.from, n.to)
          out.push(Decoration.replace({ widget: kit.table(model), block: true }).range(n.from, n.to))
        }
        return false
      }
      return n.name === 'Document' || n.name === 'Blockquote' || LIST.has(n.name) || n.name === 'ListItem' ? undefined : false
    },
  })
  return { deco: Decoration.set(out), atomic: Decoration.set(atomic) }
}

const blockField = StateField.define<Blocks>({
  create: buildBlocks,
  update(value, tr) {
    const changed = tr.docChanged || tr.startState.field(foundField, false) !== tr.state.field(foundField, false) || tr.startState.field(revealField, false) !== tr.state.field(revealField, false) || tr.startState.facet(collapseFrontmatterFacet) !== tr.state.facet(collapseFrontmatterFacet) || syntaxTree(tr.startState) !== syntaxTree(tr.state)
    return changed ? buildBlocks(tr.state) : value
  },
  provide: f => [EditorView.decorations.from(f, b => b.deco), EditorView.atomicRanges.of(view => view.state.field(f, false)?.atomic ?? Decoration.none)],
})

/**
 * Backspace and Delete with plain cursors never remove a hidden part of the frontmatter: next to an atomic range the
 * delete commands widen the deletion to the whole range (a fence, or the folded block), which the person cannot see.
 * Such a transaction is dropped; a selection that spans a hidden part deletes as usual.
 */
const guardHiddenFrontmatter = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !(tr.isUserEvent('delete.backward') || tr.isUserEvent('delete.forward'))) return tr
  if (!tr.startState.selection.ranges.every(r => r.empty)) return tr
  const hidden = tr.startState.field(blockField, false)?.atomic
  if (!hidden || hidden.size === 0) return tr
  let hit = false
  tr.changes.iterChangedRanges((fa, ta) => {
    if (fa < ta) hidden.between(fa, ta, (f, t) => { if (fa < t && ta > f) { hit = true; return false } return undefined })
  })
  return hit ? [] : tr
})

const inlinePlugin = ViewPlugin.fromClass(class {
  built: Built
  readonly cache = new ColorCache()
  readonly codeCache: AsyncCodeCache
  private readySoon = false
  private destroyed = false
  constructor(view: EditorView) {
    // Arriving results are gathered into one rebuild, dispatched outside any update.
    this.codeCache = new AsyncCodeCache(() => {
      if (this.readySoon) return
      this.readySoon = true
      queueMicrotask(() => {
        this.readySoon = false
        if (!this.destroyed) view.dispatch({ effects: codeTokensReady.of(null) })
      })
    })
    this.built = this.build(view)
  }
  build(view: EditorView): Built {
    const { from, to } = view.viewport
    this.codeCache.begin()
    return buildInline(view.state, from, to, this.cache, this.codeCache)
  }
  update(u: ViewUpdate): void {
    // The plugin instance survives a switch between the decorated modes (same plugin, new facet value): rebuild then too.
    const facetsChanged = u.startState.facet(modeFacet) !== u.state.facet(modeFacet) || u.startState.facet(widgetKitFacet) !== u.state.facet(widgetKitFacet) || u.startState.facet(colorizeFacet) !== u.state.facet(colorizeFacet) || u.startState.facet(codeTokensFacet) !== u.state.facet(codeTokensFacet) || u.startState.facet(collapseFrontmatterFacet) !== u.state.facet(collapseFrontmatterFacet)
    const codeReady = u.transactions.some(tr => tr.effects.some(e => e.is(codeTokensReady)))
    if (facetsChanged || codeReady || u.docChanged || u.viewportChanged || u.startState.field(revealField, false) !== u.state.field(revealField, false) || syntaxTree(u.startState) !== syntaxTree(u.state)) {
      if (u.startState.facet(codeTokensFacet) !== u.state.facet(codeTokensFacet)) this.codeCache.clear()
      this.built = this.build(u.view)
    }
  }
  destroy(): void {
    this.destroyed = true
    this.codeCache.dispose()
  }
}, {
  decorations: p => p.built.deco,
  provide: p => EditorView.atomicRanges.of(view => view.plugin(p)?.built.atomic ?? Decoration.none),
})

/** Drops what the asynchronous colourer said (the classes it names now mean other colours) and colours the code again. */
export function refreshCodeTokens(view: EditorView): void {
  const plugin = view.plugin(inlinePlugin)
  if (!plugin) return
  plugin.codeCache.clear()
  view.dispatch({ effects: codeTokensReady.of(null) })
}

/** The extensions of one mode; raw has none. Swapped through a compartment, so the document and history never change. */
export function modeExtension(mode: 'raw' | DecoratedMode): Extension {
  if (mode === 'raw') return []
  return [modeFacet.of(mode), inlinePlugin, mode === 'rich' ? [blockField, guardHiddenFrontmatter] : []]
}
