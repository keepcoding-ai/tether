// Markdown syntax for the note editor, free of the DOM so it runs (and is tested) in Node:
// the parser (CommonMark + GFM + a leading YAML frontmatter block), and the questions the editor asks the tree
// (headings, the task under a position, the link under a position, wikilinks, YAML and code-fence colouring).
import { Language, LanguageSupport, ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { commonmarkLanguage } from '@codemirror/lang-markdown'
import { GFM, type BlockContext, type Line, type MarkdownConfig, type MarkdownParser } from '@lezer/markdown'
import { Parser, TreeFragment, type Input, type PartialParse, type SyntaxNode } from '@lezer/common'
import { Annotation, EditorSelection, Transaction, type ChangeSet, type EditorState, type Extension, type Text, type TransactionSpec } from '@codemirror/state'
import { isolateHistory } from '@codemirror/commands'
import { lineHunks } from './diff.ts'
import { flashEdit } from './flash.ts'

export interface MdChange { from: number; to: number; insert: string }
export interface MdToken { from: number; to: number; cls: string }
export type Colorize = (code: string, lang: string) => MdToken[] | null
/**
 * A link under the pointer or the cursor. url / wikilink / path come from the markdown tree; found is a loose link the host's
 * finder located in the text (links.ts): `ref` is whatever the host handed over for it, opaque to the engine.
 */
export interface MdLinkTarget { kind: 'url' | 'wikilink' | 'path' | 'found'; value: string; ref?: unknown }

// ---------------------------------------------------------------- frontmatter

const FM_OPEN = /^---[ \t]*$/
const FM_CLOSE = /^(?:---|\.\.\.)[ \t]*$/
/** How far into the document the closing fence of a frontmatter is looked for. */
const FM_SCAN = 256 * 1024

/**
 * End offset (exclusive, end of the closing fence line) of a YAML frontmatter that opens on the first line with `---`
 * and closes with `---` or `...` on a line of its own; -1 when the document has none. `complete` says whether `head`
 * is the whole document (a cut last line is never taken for a fence).
 */
export function frontmatterEnd(head: string, complete = true): number {
  const first = head.indexOf('\n')
  if (first < 0 || !FM_OPEN.test(stripCr(head.slice(0, first)))) return -1
  let pos = first + 1
  for (;;) {
    const nl = head.indexOf('\n', pos)
    if (nl < 0 && !complete) return -1
    const raw = head.slice(pos, nl < 0 ? head.length : nl)
    const text = stripCr(raw)
    if (FM_CLOSE.test(text)) return pos + text.length
    if (nl < 0) return -1
    pos = nl + 1
  }
}
const stripCr = (s: string): string => (s.endsWith('\r') ? s.slice(0, -1) : s)

function frontmatterEndIn(input: Input): number {
  if (input.length < 4 || input.read(0, 3) !== '---') return -1
  const n = Math.min(input.length, FM_SCAN)
  return frontmatterEnd(input.read(0, n), n === input.length)
}

// The block parser sees one line at a time and cannot look ahead for the closing fence, so it reads the parse input,
// which BlockContext keeps as an (internal) field. Without it the block is never recognised: a document is never turned
// into one open-ended frontmatter.
const frontmatterBlock: MarkdownConfig = {
  defineNodes: [{ name: 'Frontmatter', block: true }, { name: 'FrontmatterMark' }],
  parseBlock: [{
    name: 'Frontmatter',
    before: 'HorizontalRule',
    parse(cx: BlockContext, line: Line): boolean {
      if (cx.lineStart !== 0 || !FM_OPEN.test(line.text)) return false
      const input = (cx as unknown as { input?: Input }).input
      if (!input || frontmatterEndIn(input) < 0) return false
      const marks = [cx.elt('FrontmatterMark', 0, 3)]
      while (cx.nextLine()) {
        if (FM_CLOSE.test(line.text)) {
          const from = cx.lineStart
          const end = from + line.text.length
          marks.push(cx.elt('FrontmatterMark', from, from + 3))
          cx.nextLine()
          cx.addElement(cx.elt('Frontmatter', 0, end, marks))
          return true
        }
      }
      cx.addElement(cx.elt('Frontmatter', 0, cx.prevLineEnd(), marks))
      return true
    },
  }],
}

// Incremental parsing reuses old tree fragments before an edit. Typing the closing fence far below the opening one must
// still turn the top into frontmatter, so fragments covering the frontmatter range are never reused: that range always
// reparses (it is small), the rest of the document stays incremental.
class FrontmatterAwareParser extends Parser {
  readonly inner: MarkdownParser
  constructor(inner: MarkdownParser) {
    super()
    this.inner = inner
  }
  override createParse(input: Input, fragments: readonly TreeFragment[], ranges: readonly { from: number; to: number }[]): PartialParse {
    const end = frontmatterEndIn(input)
    if (end < 0 || fragments.length === 0) return this.inner.createParse(input, fragments, ranges)
    const cut = end + 1
    const kept: TreeFragment[] = []
    for (const f of fragments) {
      if (f.to <= cut) continue
      kept.push(f.from >= cut ? f : new TreeFragment(cut, f.to, f.tree, f.offset, true, f.openEnd))
    }
    return this.inner.createParse(input, kept, ranges)
  }
}

/** The markdown language of the editor: CommonMark + GFM (tables, tasks, strikethrough, autolinks) + frontmatter. */
export const mdLanguage: Language = new Language(
  commonmarkLanguage.data,
  new FrontmatterAwareParser((commonmarkLanguage.parser as MarkdownParser).configure([GFM, frontmatterBlock])),
  [],
  'markdown',
)

export function mdLanguageSupport(extra: Extension = []): LanguageSupport {
  return new LanguageSupport(mdLanguage, extra)
}

/** The frontmatter block of the parsed document: [from, to) of the whole block, or null. */
export function frontmatterRange(state: EditorState): { from: number; to: number } | null {
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, FM_SCAN), 500) ?? syntaxTree(state)
  const first = tree.topNode.firstChild
  return first && first.name === 'Frontmatter' ? { from: first.from, to: first.to } : null
}

/**
 * What a frontmatter widget of the rich mode draws. With `keys`: the folded block, one line with the chevron and those
 * top-level key names. Without: the chevron alone, on the opening fence of the source. `collapsed` is the fold option.
 */
/**
 * The header bar of the rich frontmatter. `collapsed` is the option (the press asks for its inverse); `keys`, when given,
 * are the top-level names shown after the label (the folded block); `alone`: the bar is the whole block (folded, or an
 * empty frontmatter), so it closes the box itself.
 */
export interface MdFrontmatterModel { collapsed: boolean; keys?: string[]; alone?: boolean }

const FM_KEY = /^([A-Za-z0-9_$][\w$.-]*)[ \t]*:(?:[ \t]|$)/

/**
 * Names of the top-level keys of a frontmatter block, given its whole source (fences included): the body lines that
 * start at column 0 with `name:`. Indented lines, list items, comments and quoted keys are not top-level names.
 */
export function frontmatterKeys(source: string): string[] {
  const body = source.split('\n').slice(1, -1)
  const out: string[] = []
  for (const line of body) {
    const m = FM_KEY.exec(stripCr(line))
    if (m) out.push(m[1]!)
  }
  return out
}

/**
 * The hanging indent, in columns, of one frontmatter content line once it wraps: its continuation lines start under the
 * text (after the leading whitespace and, on a list item, after `- `), and a top-level `key: value` hangs 2 more.
 */
export function frontmatterHang(line: string): number {
  const text = stripCr(line)
  const ws = /^[ \t]*/.exec(text)![0].length
  if (/^-(?:[ \t]|$)/.test(text.slice(ws))) return ws + 2
  if (ws === 0 && FM_KEY.test(text)) return 2
  return ws
}

// ---------------------------------------------------------------- headings

const HEADING = /^(?:ATX|Setext)Heading(\d)$/
const NO_HEADINGS_INSIDE = new Set(['Paragraph', 'FencedCode', 'CodeBlock', 'Table', 'Frontmatter', 'HTMLBlock', 'CommentBlock', 'LinkReference'])

/** Plain text of a markdown fragment as an outline shows it: link and emphasis markup removed. */
export function plainInline(s: string): string {
  return s
    .replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, '$2')
    .replace(/\[\[([^\]\n]+)\]\]/g, '$1')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .trim()
}

/** Every heading of the document, in order; `line` is 1-based. */
export function headings(state: EditorState, timeoutMs = 300): { level: number; text: string; line: number }[] {
  const tree = ensureSyntaxTree(state, state.doc.length, timeoutMs) ?? syntaxTree(state)
  const doc = state.doc
  const out: { level: number; text: string; line: number }[] = []
  tree.iterate({
    enter(n) {
      const m = HEADING.exec(n.name)
      if (m) {
        let text: string
        if (n.name.startsWith('ATX')) {
          text = doc.sliceString(n.from, n.to).replace(/^#{1,6}[ \t]*/, '').replace(/(^|[ \t]+)#+[ \t]*$/, '')
        } else {
          const under = n.node.getChild('HeaderMark')
          text = doc.sliceString(n.from, under ? under.from : n.to).replace(/\s+/g, ' ')
        }
        out.push({ level: Number(m[1]), text: plainInline(text), line: doc.lineAt(n.from).number })
        return false
      }
      return NO_HEADINGS_INSIDE.has(n.name) ? false : undefined
    },
  })
  return out
}

// ---------------------------------------------------------------- tasks

/** The TaskMarker (`[ ]`/`[x]`) of the list item at `pos` (anywhere on the item's marker or task), or null. */
export function taskMarkerAt(state: EditorState, pos: number): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
      if (n.name === 'TaskMarker') return n
      if (n.name === 'Task') return n.getChild('TaskMarker')
      if (n.name === 'ListItem') return n.getChild('Task')?.getChild('TaskMarker') ?? null
    }
  }
  return null
}

/** The edit that toggles the task at `pos`: always exactly one character, the one between the brackets. */
export function taskToggle(state: EditorState, pos: number): MdChange | null {
  const m = taskMarkerAt(state, pos)
  if (!m) return null
  const ch = state.doc.sliceString(m.from + 1, m.from + 2)
  return { from: m.from + 1, to: m.from + 2, insert: ch === ' ' ? 'x' : ' ' }
}

// ---------------------------------------------------------------- links

const WIKILINK = /\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/g

export interface Wikilink { from: number; to: number; target: string; labelFrom: number }

/** Wikilinks (`[[target]]`, `[[target|label]]`) of one line; offsets relative to the line. */
export function wikilinks(text: string): Wikilink[] {
  if (!text.includes('[[')) return []
  const out: Wikilink[] = []
  for (const m of text.matchAll(WIKILINK)) {
    const from = m.index
    out.push({ from, to: from + m[0].length, target: m[1]!.trim(), labelFrom: m[2] !== undefined ? from + 2 + m[1]!.length + 1 : from + 2 })
  }
  return out
}

const CODE_NODES = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText', 'Frontmatter', 'HTMLBlock', 'CommentBlock'])

/** Whether `pos` is inside code, frontmatter or raw HTML, where markdown and wikilinks mean nothing. */
export function inLiteral(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (CODE_NODES.has(n.name)) return true
  return false
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
/** A Windows drive (`C:/`, `C:\`): it looks like a one-letter scheme, and it is a path. */
const DRIVE = /^[a-z]:[\\/]/i
/** What a link destination is: an address (it has a scheme) or a path (a drive-letter path included). */
export const linkKindOf = (v: string): 'url' | 'path' => (SCHEME.test(v) && !DRIVE.test(v) ? 'url' : 'path')

/** A markdown link with the span of text it covers. */
export interface MdLinkSpan { target: MdLinkTarget; from: number; to: number }

/** The markdown link under `pos` (a wikilink, the destination of `[text](dest)`, an autolink or a bare URL) and the span it covers. */
export function linkSpanAt(state: EditorState, pos: number): MdLinkSpan | null {
  const line = state.doc.lineAt(pos)
  for (const w of wikilinks(line.text)) {
    const from = line.from + w.from, to = line.from + w.to
    if (pos >= from && pos <= to && !inLiteral(state, from)) return { target: { kind: 'wikilink', value: w.target }, from, to }
  }
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
      if (n.name === 'Link' || n.name === 'Image' || n.name === 'Autolink') {
        const url = n.getChild('URL')
        if (!url) break
        const value = state.doc.sliceString(url.from, url.to)
        return { target: { kind: linkKindOf(value), value }, from: n.from, to: n.to }
      }
      if (n.name === 'URL') {
        const value = state.doc.sliceString(n.from, n.to)
        return { target: { kind: linkKindOf(value), value }, from: n.from, to: n.to }
      }
    }
  }
  return null
}

/** The link under `pos`: a wikilink, the destination of `[text](dest)`, an autolink or a bare URL. */
export function linkAt(state: EditorState, pos: number): MdLinkTarget | null {
  return linkSpanAt(state, pos)?.target ?? null
}

// ---------------------------------------------------------------- tables

export type MdInline =
  | string
  | { t: 'strong' | 'em' | 'strike'; c: MdInline[] }
  | { t: 'code'; text: string }
  | { t: 'link'; href: string; c: MdInline[] }
  | { t: 'wikilink'; target: string; text: string }

export interface MdTableCell { from: number; inline: MdInline[] }
/** A loose link the host found inside the table: its text, the table-relative offset it starts at, and what the host wants back. */
export interface MdTableLoose { offset: number; text: string; ref: unknown }
export interface MdTableModel {
  /** The source text of the table: equal sources render equal tables. */
  source: string
  /** Loose links (links.ts finds) inside the table; the widget draws them in the cell that holds them. */
  loose?: MdTableLoose[]
  /** Header row first. Cell offsets are relative to the table start. */
  rows: MdTableCell[][]
  align: ('left' | 'center' | 'right' | null)[]
}

const SKIP_IN_INLINE = new Set(['EmphasisMark', 'CodeMark', 'LinkMark', 'StrikethroughMark', 'URL', 'LinkTitle', 'LinkLabel', 'TableDelimiter'])

/** The inline content of a node between `from` and `to` as a small tree (marks dropped). */
export function inlineOf(state: EditorState, node: SyntaxNode, from: number, to: number): MdInline[] {
  const doc = state.doc
  const children: SyntaxNode[] = []
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.to > from && c.from < to) children.push(c)
  // Wikilinks are not in the tree (their brackets parse as text and links): they win over the nodes they cover,
  // except inside inline code.
  const wiki = wikilinks(doc.sliceString(from, to))
    .map(w => ({ from: from + w.from, to: from + w.to, target: w.target, text: doc.sliceString(from + w.labelFrom, from + w.to - 2) }))
    .filter(w => !children.some(c => c.name === 'InlineCode' && c.from <= w.from && c.to >= w.to))
  type Item = { from: number; to: number; node?: SyntaxNode; wiki?: { target: string; text: string } }
  const items: Item[] = [
    ...children.filter(c => !wiki.some(w => c.from < w.to && c.to > w.from)).map(c => ({ from: c.from, to: c.to, node: c })),
    ...wiki.map(w => ({ from: w.from, to: w.to, wiki: { target: w.target, text: w.text } })),
  ].sort((x, y) => x.from - y.from)
  const out: MdInline[] = []
  const text = (a: number, b: number) => { if (b > a) out.push(doc.sliceString(a, b)) }
  let pos = from
  for (const it of items) {
    text(pos, Math.max(pos, it.from))
    pos = Math.max(pos, it.to)
    if (it.wiki) {
      out.push({ t: 'wikilink', ...it.wiki })
      continue
    }
    const c = it.node!
    switch (c.name) {
      case 'StrongEmphasis': out.push({ t: 'strong', c: inlineOf(state, c, c.from, c.to) }); break
      case 'Emphasis': out.push({ t: 'em', c: inlineOf(state, c, c.from, c.to) }); break
      case 'Strikethrough': out.push({ t: 'strike', c: inlineOf(state, c, c.from, c.to) }); break
      case 'InlineCode': {
        const marks = c.getChildren('CodeMark')
        out.push({ t: 'code', text: doc.sliceString(marks[0]?.to ?? c.from, marks[1]?.from ?? c.to).replace(/^ (.*) $/, '$1') })
        break
      }
      case 'Link': {
        const marks = c.getChildren('LinkMark')
        const url = c.getChild('URL')
        const open = marks[0], close = marks[1]
        if (url && open && close) out.push({ t: 'link', href: doc.sliceString(url.from, url.to), c: inlineOf(state, c, open.to, close.from) })
        else text(c.from, c.to)
        break
      }
      case 'Escape': out.push(doc.sliceString(c.from + 1, c.to)); break
      default:
        if (!SKIP_IN_INLINE.has(c.name)) text(c.from, c.to)
    }
  }
  text(pos, to)
  return out
}

/** The model a rendered table is drawn from. */
export function tableModel(state: EditorState, table: SyntaxNode): MdTableModel {
  const doc = state.doc
  const rows: MdTableCell[][] = []
  let align: MdTableModel['align'] = []
  for (let r = table.firstChild; r; r = r.nextSibling) {
    if (r.name === 'TableHeader' || r.name === 'TableRow') {
      rows.push(r.getChildren('TableCell').map(c => ({ from: c.from - table.from, inline: inlineOf(state, c, c.from, c.to) })))
    } else if (r.name === 'TableDelimiter' && doc.lineAt(r.from).from === r.from) {
      align = doc.sliceString(r.from, r.to).replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(s => {
        const t = s.trim()
        return t.startsWith(':') && t.endsWith(':') ? 'center' : t.endsWith(':') ? 'right' : t.startsWith(':') ? 'left' : null
      })
    }
  }
  return { source: doc.sliceString(table.from, table.to), rows, align }
}

// ---------------------------------------------------------------- YAML (frontmatter) colouring

/** Tokens of one YAML line (offsets relative to the line): keys, scalars, strings, comments, list dashes. */
export function yamlTokens(text: string): MdToken[] {
  const out: MdToken[] = []
  const comment = /(^|\s)#.*$/.exec(text)
  const end = comment ? comment.index + comment[1]!.length : text.length
  const body = text.slice(0, end)
  const m = /^(\s*)(-\s+)?([^\s:#'"[\]{},][^:#]*?|"[^"]*"|'[^']*')(\s*:)(?=\s|$)/.exec(body)
  let valueFrom = 0
  if (m) {
    const dashFrom = m[1]!.length
    if (m[2]) out.push({ from: dashFrom, to: dashFrom + 1, cls: 'md-yaml-punct' })
    const keyFrom = dashFrom + (m[2]?.length ?? 0)
    out.push({ from: keyFrom, to: keyFrom + m[3]!.length, cls: 'md-yaml-key' })
    valueFrom = m[0].length
  } else {
    const d = /^(\s*)-(?=\s|$)/.exec(body)
    if (d) {
      out.push({ from: d[1]!.length, to: d[1]!.length + 1, cls: 'md-yaml-punct' })
      valueFrom = d[0].length
    }
  }
  const raw = body.slice(valueFrom)
  const lead = raw.length - raw.trimStart().length
  const value = raw.trim()
  if (value) {
    const from = valueFrom + lead
    const cls = /^["']/.test(value) ? 'md-yaml-string'
      : /^(?:true|false|yes|no|null|~|-?\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?|\d{4}-\d\d-\d\d(?:[T ][\d:.]+Z?)?)$/i.test(value) ? 'md-yaml-literal'
        : 'md-yaml-value'
    out.push({ from, to: from + value.length, cls })
  }
  if (comment) out.push({ from: end, to: text.length, cls: 'md-yaml-comment' })
  return out
}

// ---------------------------------------------------------------- fallback code colouring

interface LangRules { keywords: Set<string>; line?: string; block?: [string, string]; strings: string; types?: boolean }
const words = (s: string): Set<string> => new Set(s.split(' '))
const JS = words('abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield')
const PY = words('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self')
const SH = words('if then else elif fi for while until do done case esac in function return local export readonly set unset echo exit source alias cd')
const CSS = words('important inherit initial unset none auto')
const RULES: Record<string, LangRules> = {
  js: { keywords: JS, line: '//', block: ['/*', '*/'], strings: '"\'`', types: true },
  json: { keywords: words('true false null'), strings: '"' },
  py: { keywords: PY, line: '#', strings: '"\'', types: true },
  sh: { keywords: SH, line: '#', strings: '"\'' },
  css: { keywords: CSS, block: ['/*', '*/'], strings: '"\'' },
  yaml: { keywords: words('true false null yes no'), line: '#', strings: '"\'' },
}
const ALIASES: Record<string, string> = {
  js: 'js', javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', typescript: 'js', tsx: 'js', mts: 'js',
  json: 'json', jsonc: 'json', json5: 'json',
  py: 'py', python: 'py',
  sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
  css: 'css', scss: 'css', less: 'css',
  yaml: 'yaml', yml: 'yaml',
}

/** A small built-in colouring for a few fence languages, used when no colourer is injected; null for the others. */
export function fallbackColorize(code: string, lang: string): MdToken[] | null {
  const key = ALIASES[lang.trim().toLowerCase()]
  const rules = key ? RULES[key] : undefined
  if (!rules) return null
  const out: MdToken[] = []
  const n = code.length
  let i = 0
  while (i < n) {
    const ch = code[i]!
    if (rules.line && code.startsWith(rules.line, i) && (rules.line !== '#' || i === 0 || /\s/.test(code[i - 1]!))) {
      const e = code.indexOf('\n', i)
      const to = e < 0 ? n : e
      out.push({ from: i, to, cls: 'md-tok-comment' })
      i = to
    } else if (rules.block && code.startsWith(rules.block[0], i)) {
      const e = code.indexOf(rules.block[1], i + 2)
      const to = e < 0 ? n : e + rules.block[1].length
      out.push({ from: i, to, cls: 'md-tok-comment' })
      i = to
    } else if (rules.strings.includes(ch)) {
      let j = i + 1
      while (j < n && code[j] !== ch && (ch === '`' || code[j] !== '\n')) j += code[j] === '\\' ? 2 : 1
      const to = Math.min(n, j + 1)
      out.push({ from: i, to, cls: key === 'json' && /^\s*:/.test(code.slice(to, to + 3)) ? 'md-tok-prop' : 'md-tok-string' })
      i = to
    } else if (/[0-9]/.test(ch) && (i === 0 || !/[\w$]/.test(code[i - 1]!))) {
      const m = /^(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[-+]?\d+)?)/i.exec(code.slice(i, i + 40))
      const len = m ? m[0].length : 1
      out.push({ from: i, to: i + len, cls: 'md-tok-number' })
      i += len
    } else if (/[A-Za-z_$]/.test(ch) && (i === 0 || !/[\w$]/.test(code[i - 1]!))) {
      const m = /^[\w$-]*/.exec(code.slice(i, i + 80))!
      let w = m[0]
      if (key !== 'sh' && key !== 'css' && key !== 'yaml') w = /^[\w$]*/.exec(w)![0]
      const to = i + w.length
      const cls = rules.keywords.has(w) ? 'md-tok-keyword'
        : /^\s*\(/.test(code.slice(to, to + 4)) ? 'md-tok-func'
          : rules.types && /^[A-Z]/.test(w) ? 'md-tok-type'
            : null
      if (cls) out.push({ from: i, to, cls })
      i = to
    } else i++
  }
  return out
}

// ---------------------------------------------------------------- external edits and origin

/** Marks a transaction that applies an edit which did not come from typing in this editor. */
export const externalEdit = Annotation.define<boolean>()

/** The smallest single replacement that turns `a` into `b` (common prefix and suffix kept), or null when equal. */
export function minimalChange(a: string, b: string): MdChange | null {
  if (a === b) return null
  const max = Math.min(a.length, b.length)
  let p = 0
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++
  let s = 0
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) }
}

/** The common prefix and suffix of two strings, never cutting a surrogate pair in half. */
function commonEnds(a: string, b: string): { head: number; tail: number } {
  const max = Math.min(a.length, b.length)
  let head = 0
  while (head < max && a.charCodeAt(head) === b.charCodeAt(head)) head++
  if (head && /[\uD800-\uDBFF]/.test(a[head - 1]!)) head--
  let tail = 0
  while (tail < max - head && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++
  if (tail && /[\uDC00-\uDFFF]/.test(a[a.length - tail]!)) tail--
  return { head, tail }
}

const withEol = (s: string): string[] => (s ? s.split(/(?<=\n)/) : [])

/**
 * The smallest edits that make the document what `changes` say: each change is cut along the lines it leaves as they were
 * and trimmed to the characters that differ. A host that replaces a run of whole lines (the disk reload does) would
 * otherwise swallow the untouched lines inside it, and the cursor or selection on them with them.
 */
export function refineChanges(doc: Text, changes: readonly MdChange[]): MdChange[] {
  const out: MdChange[] = []
  for (const c of changes) {
    const was = withEol(doc.sliceString(c.from, c.to)), now = withEol(c.insert)
    const start = (lines: string[], at: number): number => lines.slice(0, at).reduce((n, l) => n + l.length, 0)
    const hunks = lineHunks(was, now)
    // Equal text (a no-op change) has no hunk; an empty one needs none either.
    for (const h of hunks) {
      const old = was.slice(h.aFrom, h.aTo).join(''), neu = now.slice(h.bFrom, h.bTo).join('')
      const { head, tail } = commonEnds(old, neu)
      const from = c.from + start(was, h.aFrom) + head
      const to = c.from + start(was, h.aTo) - tail
      const insert = neu.slice(head, neu.length - tail)
      if (to > from || insert) out.push({ from, to, insert })
    }
  }
  return out
}

/**
 * The selection after `changes`, where the one CodeMirror maps would be wrong: a range whose both ends sat inside text the
 * edit replaced turns inside out (it would span the whole new text, head at its start) and stays drawn for good. Such a
 * range becomes a cursor at the start of the replacement. Null when every range maps as it is.
 */
function selectionAfter(state: EditorState, changes: ChangeSet): EditorSelection | null {
  let inside = false
  const ranges = state.selection.ranges.map(r => {
    if (r.empty) return r.map(changes)
    const from = changes.mapPos(r.from, 1), to = changes.mapPos(r.to, -1)
    if (from <= to) return r.map(changes)
    inside = true
    return EditorSelection.cursor(to)
  })
  return inside ? EditorSelection.create(ranges, state.selection.mainIndex) : null
}

/** The transaction of an external edit: its own undo step, the selection mapped through it, flagged as external (with `flash`, its changed lines are marked to flash). */
export function externalSpec(state: EditorState, input: MdChange[] | { fullText: string }, flash = false): TransactionSpec | null {
  const asked = Array.isArray(input) ? input : [minimalChange(state.doc.toString(), input.fullText)].filter((c): c is MdChange => c !== null)
  const changes = refineChanges(state.doc, asked)
  if (changes.length === 0) return null
  const selection = selectionAfter(state, state.changes(changes))
  return { changes, ...(selection ? { selection } : {}), annotations: [externalEdit.of(true), isolateHistory.of('full'), Transaction.userEvent.of('external'), ...(flash ? [flashEdit.of(true)] : [])] }
}

export function changeOrigin(tr: Transaction): 'user' | 'external' {
  return tr.annotation(externalEdit) ? 'external' : 'user'
}

/** The changes of a transaction as plain replacements, in positions of the document before it. */
export function changesOf(tr: Transaction): MdChange[] {
  const out: MdChange[] = []
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => out.push({ from: fromA, to: toA, insert: inserted.toString() }))
  return out
}
