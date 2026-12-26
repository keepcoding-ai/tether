// Ratchet: a menu row is told apart by its `id`, never by its wording (app/renderer/menu-row-ids.ts). The checks:
//   A. no source compares a menu row's `label` (=== == !== !=, startsWith / includes / endsWith / test / match, so a find over
//      the rows by label too, a compare with an X_LABEL constant). A compare with undefined/null is a presence check, not one. The one reading of labels lives in `isActionRow`
//      (tab-menu-basics.ts), the fallback for a row that declares no id; a rule's wording sits beside its ids (RowRule).
//   B. every row an extension builds for a menu (a literal with `label` and `run`, or `label` and `children`) declares `id`.
// Both are functions of the code, read with TypeScript's parser (comments and strings never count), and are run on examples
// they must catch and must accept. What can not be known from the text (a label travelling through a variable, a row built
// by a function of another file) is out of reach of this test.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const SKIP = new Set(['node_modules', 'dist', 'dist-bench', 'vendor'])
const SOURCE = /\.ts$/
const NOT_SOURCE = /\.(?:test|d)\.ts$/

/** Files that may read a label as the identity of a menu row ("path": the reason). */
const LABEL_READERS: Readonly<Record<string, string>> = {
  'app/renderer/tab-menu-basics.ts': 'isActionRow: the one reading of labels, the fallback for a row with no id (or a derived one)',
  'app/renderer/manager-menu-rules.ts': 'the declared fallback wording of a RowRule, passed to isActionRow beside the ids',
}

/** Files that compare a `label` that is not a menu row's (path: what it is). Keep it as short as it can be. */
const NOT_A_MENU_ROW: Readonly<Record<string, string>> = {
  'app/renderer/door/desk-seal-rules.ts': 'equality of two desk seals (their data), not a menu row',
  'app/renderer/door/tab-emblem-rules.ts': 'equality of two tab emblems (their data), not a menu row',
  'app/renderer/peek.ts': 'the quick view repaints a text only when it changed: compares what a DOM node shows with a head or foot label',
  'extensions/regency/renderer/system-view.ts': 'finds an interval option of a picker (PickItem) by its text: not a menu row',
  'extensions/efforts/renderer/workbench-work.ts': 'NEW_LABEL and EDIT_LABEL name the fields of a held form (an effort label), not a menu row',
  'extensions/conductor-claude/said.ts': 'the options of a question read from the screen of an agent: not a menu row',
  'extensions/conductor-claude/screen.ts': 'the options of a question read from the screen of an agent: not a menu row',
  'extensions/for-agents/daemon/verbs/list.ts': 'finds the panes that wear a label of the tether by its name: not a menu row',
  'extensions/conductor-hands/conductor.ts': 'the options of a CLI prompt read from the screen of an agent: not a menu row',
}

/** Rows of extensions still without an id ("path": how many). Empty today: a new entry is a step back. */
const PENDING_NO_ID: Readonly<Record<string, number>> = {}

/** The rows of `extensions/**` are the ones check B reads. */
const ROW_ROOT = 'extensions'
/** Files that build menu rows: they call the menu API or type the rows. */
const MENU_FILE = /ui\.menus\.context|\btabMenu\b|showContextMenu|ContextMenuItem|ContextMenuEntry|ContextMenuRow/

const FIX_A = 'identify the row by `id` (isActionRow in app/renderer/tab-menu-basics.ts takes ids; a RowRule in manager-menu-rules.ts keeps the wording beside them); if the label is not a menu row\'s, list the file in NOT_A_MENU_ROW with the reason'
const FIX_B = 'give the row an `id` (e.g. id: \'note.reveal\')'

const parse = (src: string, name = 'x.ts'): ts.SourceFile => ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true)
const lineOf = (sf: ts.SourceFile, n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1

/** `x.label` (a property access), looking through `?.`, `!`, parentheses. */
const isLabelAccess = (n: ts.Node): boolean => {
  while (ts.isNonNullExpression(n) || ts.isParenthesizedExpression(n)) n = n.expression
  return ts.isPropertyAccessExpression(n) && n.name.text === 'label'
}
const hasLabelAccess = (n: ts.Node): boolean => {
  let found = false
  const walk = (m: ts.Node): void => { if (found) return; if (isLabelAccess(m)) { found = true; return } ts.forEachChild(m, walk) }
  walk(n)
  return found
}
const isLabelConstant = (n: ts.Node): boolean => ts.isIdentifier(n) && /(?:^|_)LABELS?$/.test(n.text)
const COMPARE = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken])
const STRING_READ = new Set(['startsWith', 'includes', 'endsWith', 'match', 'test', 'localeCompare', 'indexOf'])
const isNothing = (n: ts.Node): boolean => (ts.isIdentifier(n) && n.text === 'undefined') || n.kind === ts.SyntaxKind.NullKeyword

/** Where the source reads a `.label` as identity: line and what it does. */
export function labelComparisons(src: string): { line: number; what: string }[] {
  const sf = parse(src)
  const out: { line: number; what: string }[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && COMPARE.has(n.operatorToken.kind)) {
      if (isNothing(n.left) || isNothing(n.right)) { /* a presence check */ }
      else if (isLabelAccess(n.left) || isLabelAccess(n.right)) out.push({ line: lineOf(sf, n), what: `${n.getText(sf).slice(0, 70)}: a label compared` })
      else if ((isLabelConstant(n.left) || isLabelConstant(n.right)) && (hasLabelAccess(n.left) || hasLabelAccess(n.right) || /label/i.test(n.left.getText(sf) + n.right.getText(sf)))) {
        out.push({ line: lineOf(sf, n), what: `${n.getText(sf).slice(0, 70)}: a label compared with a constant` })
      }
    } else if (ts.isCallExpression(n)) {
      const f = n.expression
      if (ts.isPropertyAccessExpression(f)) {
        if (STRING_READ.has(f.name.text) && isLabelAccess(f.expression)) out.push({ line: lineOf(sf, n), what: `.label.${f.name.text}(): a label read` })
        else if ((f.name.text === 'test' || f.name.text === 'has' || f.name.text === 'includes') && n.arguments.some(isLabelAccess)) out.push({ line: lineOf(sf, n), what: `${f.name.text}(….label): a label matched` })
      }
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

const isToastArgument = (n: ts.Node): boolean => {
  let p = n.parent
  while (ts.isConditionalExpression(p) || ts.isParenthesizedExpression(p)) p = p.parent
  return ts.isCallExpression(p) && /^(showToast|ui\.toast\.show)$/.test(p.expression.getText())
}

/** Literals of a menu row without an id: `label` with `run` or `children`, and no `id` (not even through a spread). */
export function rowsWithoutId(src: string): number[] {
  const sf = parse(src)
  const lines: number[] = []
  const walk = (n: ts.Node): void => {
    // A literal that is the value of a property (a toast's action, a pane's `close`) or an argument of showToast is not a row of a list.
    if (ts.isObjectLiteralExpression(n) && !ts.isPropertyAssignment(n.parent) && !isToastArgument(n)) {
      const names = new Set(n.properties.filter(p => !ts.isSpreadAssignment(p)).map(p => p.name?.getText(sf)))
      const spreadsId = n.properties.some(p => ts.isSpreadAssignment(p) && /\bid\b/.test(p.expression.getText(sf)))
      if (names.has('label') && (names.has('run') || names.has('children')) && !names.has('id') && !spreadsId) lines.push(lineOf(sf, n))
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return lines
}

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* sources(join(dir, e.name)) }
    else if (e.isFile() && SOURCE.test(e.name) && !NOT_SOURCE.test(e.name)) yield join(dir, e.name)
  }
}
const rel = (file: string): string => relative(ROOT, file).replaceAll('\\', '/')

test('no menu row is told apart by its label outside isActionRow and its declared fallback', () => {
  const found = new Map<string, { line: number; what: string }[]>()
  let read = 0
  for (const root of ['app/renderer', 'extensions']) {
    for (const file of sources(join(ROOT, root))) {
      read++
      const hits = labelComparisons(readFileSync(file, 'utf8'))
      if (hits.length > 0) found.set(rel(file), hits)
    }
  }
  assert.ok(read > 300, `the search saw the sources (${read} files)`)
  const allowed = { ...LABEL_READERS, ...NOT_A_MENU_ROW }
  const fresh = [...found].filter(([f]) => !(f in allowed)).flatMap(([f, hits]) => hits.map(h => `${f}:${h.line} ${h.what}`))
  assert.deepEqual(fresh, [], `FIX: ${FIX_A}`)
  assert.deepEqual(Object.keys(allowed).filter(f => !found.has(f)), [], 'an exception with no label compare left: take it off the list')
})

test('every menu row an extension builds declares its id', () => {
  const found = new Map<string, number[]>()
  for (const file of sources(join(ROOT, ROW_ROOT))) {
    const src = readFileSync(file, 'utf8')
    if (!MENU_FILE.test(src)) continue
    const lines = rowsWithoutId(src)
    if (lines.length > 0) found.set(rel(file), lines)
  }
  const fresh = [...found].filter(([f, lines]) => lines.length !== (PENDING_NO_ID[f] ?? 0)).map(([f, lines]) => `${f}:${lines.join(',')} (${PENDING_NO_ID[f] ?? 0} pending)`)
  assert.deepEqual(fresh, [], `FIX: ${FIX_B}; a row you can not name yet goes to PENDING_NO_ID with its count, and the count only goes down`)
  assert.deepEqual(Object.keys(PENDING_NO_ID).filter(f => !found.has(f)), [], 'a pending file with every id done: take it off PENDING_NO_ID')
})

test('the search sees every way of reading a label, and not a word that only looks like it', () => {
  for (const bad of [
    "if (item.label === 'Fechar') x()", "e.label == 'a'", "x.label !== 'b'", "x.label != 'b'", "'a' === x.label", 'e.label.startsWith("Mover")',
    "e.label.includes('x')", 'e?.label?.endsWith("…")', 'if (item.label === COPY_LABEL) y()', 'item.label !== LINK_LABEL', 'LINK_LABEL === (e as Row).label',
    "rows.find(r => r.label === 'x')", 'rows.find(r => RE.test(r.label))', 'rows.findIndex(function (r) { return r.label === a })',
    'RE.test(row.label)',
  ]) assert.notDeepEqual(labelComparisons(bad), [], bad)
  for (const good of [
    "// item.label === 'x'", "const s = \"x.label === 'a'\"", 'rows.map(r => r.label)', 'if (input.label !== undefined) a()', 'COMMON.find(c => isActionRow(e, c.id, c.label))', 'rows.some(r => `${r.label} x`.length > 3)', 'const t = row.label', 'items.filter(i => i.id === "a")',
    "isActionRow(item, 'tab.close', CLOSE_LABEL)", 'a.id === b.id', 'const label = x ?? "y"; if (label === "z") w()', 'run({ label: text, id })',
  ]) assert.deepEqual(labelComparisons(good), [], good)
})

test('the search sees a row without id, and not what only looks like one', () => {
  for (const bad of [
    "const rows: ContextMenuItem[] = [{ label: 'a', run: () => {} }]", "out.push({ icon: 'x', label: 'a', run })", "[{ label: 'g', children: [] }]",
    "return { label, run: () => go() }",
  ]) assert.notDeepEqual(rowsWithoutId(bad), [], bad)
  for (const good of [
    "[{ id: 'a.b', label: 'a', run }]", "out.push({ ...(r.id ? { id: r.id } : {}), label: r.label, run })", "showToast({ text: 't', action: { label: 'Ver', run } })", "showToast(text, ok ? { label: 'Espiar', run } : undefined)",
    "const p = { close: { label: 'Fechar', run } }", "const x = { label: 'a' }", "const x = { run: () => {} }", "[{ id: 'g', label: 'g', children: [] }]",
  ]) assert.deepEqual(rowsWithoutId(good), [], good)
})
