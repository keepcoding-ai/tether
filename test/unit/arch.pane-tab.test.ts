// Ratchet: the tether has one tab, PaneTab (app/renderer/pane-tab.ts). A pane type gives data and actions (PaneType.tab, the
// contract in pane-tab-rules.ts), never an element, and only the core's CSS gives the tab its look. The checks:
//   A. who draws it: only pane-tab.ts, made only by main.ts;
//   B. nobody reaches into it from outside: an extension names it only where a reason is written, and never to change it;
//   C. the contract holds only data;
//   D. no CSS of an extension reaches it;
//   E. the core's CSS does not style it by its pane type;
//   F. PaneType has no other way to give a tab.
// Every check is a function of text, run on the sources and on examples it must catch and must accept. The code is read with
// TypeScript's parser (comments never count); the CSS with esbuild's, which drops the comments, undoes the escapes and
// flattens the nesting. What can not be known from the text (a class name from a parameter or another file, a walk from a
// `[data-slot]` or from the group's element down to the tab, a clone of a tab) is out of reach of this test.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import ts from 'typescript'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const FIXTURES = 'test/e2e/fixtures'
const ROOTS = ['app', 'extensions', FIXTURES]
/** Third-party bundles (vendor) and builds are left out. */
const SKIP = new Set(['node_modules', 'dist', 'dist-bench', 'vendor'])

const CONTRACT = 'app/renderer/pane-tab-rules.ts'
const DRAWS = 'app/renderer/pane-tab.ts'
const MAKES = 'app/renderer/main.ts'
const REGISTRY = 'app/renderer/pane-registry.ts'
const FIX = `declare \`tab\` in the PaneType; if it can not say something, add an option to the contract in ${CONTRACT}`

// ---------- what the tab is made of ----------

/** dockview's elements around the core's tab, and the tab itself. */
const TAB_NAMES = ['tether-tab', 'dv-tab', 'dv-tabs-container', 'dv-tabs-and-actions-container', 'dv-active-tab', 'dv-inactive-tab']
/** Classes only the tab wears (checked below), so naming one is naming the tab. */
const TAB_ONLY = [
  'tab-fixed', 'tab-unread', 'tab-count', 'tab-pause', 'tab-saving', 'tab-work', 'tab-process', 'tab-owner', 'ronda-mark', 'pin-mark', 'peek-mark',
  'tab-hidden', 'keyboard-tab', 'attention-tab', 'tab-menu', 'lead',
]
/** The emblems' box: the quick view and the panel manager wear it too, so only CSS may not name it. */
const EMBLEMS_BOX = 'ext-emblems'
/** Body classes whose rules are about the tab. */
const TAB_MODES = ['no-tab-close', 'tab-border']
/** Classes the tab shares with other places: an extension may style them under an element of its own, never alone. */
const SHARED = [
  'kind', 'text', 'attn', 'dot', 'close', 'rename', 'unsafe', 'afar-mark', 'ext-emblem', 'ext-line', 'ph',
  'emb-chip', 'emb-l', 'is-letter', 'aid-emblem', 'aid-seal',
  'attention', 'done', 'waiting', 'routed', 'busy', 'hued', 'letter', 'struck',
  'running', 'queued', 'starting', 'exited', 'unconfirmed', 'error', 'asleep', 'suspended', 'loading', 'acting',
]
/** Custom properties that change the tab's look. */
const TAB_VARS = /^--(?:dv-(?:[\w-]*-)?tabs?(?:-[\w-]*)?|group-tabs|tab-underline)$/
/** The core's animations of the tab: the last @keyframes of a name wins, whoever wrote it. */
const TAB_KEYFRAMES = ['tab-pulse', 'afar-pulse', 'attention-tab']
/** The elements inside the tab, and the attributes they can have. */
const TAB_TAGS = new Set(['*', 'div', 'span', 'button', 'input', 'img', 'svg', 'use', 'path'])
const TAB_ATTRS = /^(?:class|title|role|type|hidden|src|alt|style|placeholder|tabindex|draggable|aria-label|data-(?:slot|muted|spied|attention|icon|glyph|mark|state|steps|ended|kind|action))$/

const NAMES_IN_CSS = new Set([...TAB_NAMES, ...TAB_ONLY, EMBLEMS_BOX, ...TAB_MODES])
const NAMES_IN_CODE = [...TAB_NAMES, ...TAB_ONLY, ...TAB_MODES, 'data-pane-type']
const PARTS = new Set([...TAB_NAMES, ...TAB_ONLY, EMBLEMS_BOX, ...SHARED])

const word = (w: string): RegExp => new RegExp(`(?<![\\w-])${w}(?![\\w-])`)

// ---------- the sources ----------

interface Source { path: string; text: string }

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walk(join(dir, e.name)) } else if (e.isFile()) yield join(dir, e.name)
  }
}

const files: Source[] = ROOTS.flatMap(root => [...walk(join(ROOT, root))])
  .filter(f => /\.(?:[cm]?[jt]sx?|html|css)$/.test(f))
  .map(f => ({ path: relative(ROOT, f).replaceAll('\\', '/'), text: readFileSync(f, 'utf8') }))
const isCode = (f: Source): boolean => /\.[cm]?[jt]sx?$/.test(f.path)
const isCss = (f: Source): boolean => f.path.endsWith('.css')
const isHtml = (f: Source): boolean => f.path.endsWith('.html')
const isExtension = (f: Source): boolean => f.path.startsWith('extensions/') || f.path.startsWith(`${FIXTURES}/`)
const sourceOf = (path: string): string => {
  const f = files.find(x => x.path === path)
  assert.ok(f, `${path} exists`)
  return f.text
}

/** Each file's problems as `path: what`. */
const report = (list: readonly Source[], check: (f: Source) => readonly string[]): string[] =>
  list.flatMap(f => check(f).map(what => `${f.path}: ${what}`))

// ---------- reading the code ----------

/** What a piece of a text that is not known stands for. */
const HOLE = '__hole__'

interface Code { root: ts.SourceFile; nodes: readonly ts.Node[]; consts: ReadonlyMap<string, ts.Expression> }

const parsed = new Map<string, Code>()
function parse(text: string): Code {
  let code = parsed.get(text)
  if (code) return code
  const root = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const nodes: ts.Node[] = []
  const consts = new Map<string, ts.Expression>()
  const visit = (n: ts.Node): void => {
    nodes.push(n)
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.getCombinedNodeFlags(n) & ts.NodeFlags.Const) consts.set(n.name.text, n.initializer)
    ts.forEachChild(n, visit)
  }
  visit(root)
  parsed.set(text, code = { root, nodes, consts })
  return code
}

const bare = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e) ? bare(e.expression) : e

/** The text of an expression: literals, templates, `+` and the file's own constants; `HOLE` for the rest. */
function textOf(expr: ts.Expression, code: Code, depth = 0): string {
  const e = bare(expr)
  if (ts.isStringLiteralLike(e)) return e.text
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map(s => textOf(s.expression, code, depth) + s.literal.text).join('')
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return textOf(e.left, code, depth) + textOf(e.right, code, depth)
  if (ts.isIdentifier(e) && depth < 4) { const init = code.consts.get(e.text); if (init) return textOf(init, code, depth + 1) }
  return HOLE
}

interface Text { node: ts.Node; text: string }

/** Every text of the code, once: the whole of a template or of a sum, not its pieces. */
function textsOf(code: Code): Text[] {
  const out: Text[] = []
  const isSum = (n: ts.Node): boolean => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken
  for (const n of code.nodes) {
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n) || isSum(n)) {
      let up = n.parent
      while (ts.isParenthesizedExpression(up)) up = up.parent
      if (isSum(up)) continue
      const text = textOf(n as ts.Expression, code)
      if (text !== HOLE) out.push({ node: n, text })
    }
  }
  return out
}

const nameOf = (n: ts.Node | undefined): string | undefined =>
  n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isPrivateIdentifier(n)) ? n.text
    : n && ts.isComputedPropertyName(n) && ts.isStringLiteralLike(n.expression) ? n.expression.text : undefined

/** The last name of what is called: `a.b.c()` and `a.b['c']()` are 'c'. */
function calleeOf(call: ts.CallExpression | ts.NewExpression): string | undefined {
  const e = bare(call.expression)
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return ts.isElementAccessExpression(e) ? nameOf(e.argumentExpression) : nameOf(e)
}

/** The call a text is an argument of. */
const callOf = (n: ts.Node): ts.CallExpression | undefined => {
  let up = n.parent
  while (up && (ts.isParenthesizedExpression(up) || ts.isAsExpression(up) || ts.isConditionalExpression(up) || ts.isBinaryExpression(up))) up = up.parent
  return up && ts.isCallExpression(up) ? up : undefined
}

const MAKERS = /^(?:el|h|node|tag|make|elem|sign|create\w*)$/
const FINDERS = /^(?:querySelector(?:All)?|closest|matches|contains|getElementsByClassName)$/

// ---------- A: who draws the tab ----------

const DOCKVIEW_TAB = new Set(['ITabRenderer', 'TabPartInitParameters'])

/** A member named `name` that is defined (in an object, a class or a type) or assigned. A call of it is not one. */
function defines(code: Code, name: string): ts.Node[] {
  return code.nodes.filter(n => {
    if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isMethodDeclaration(n) || ts.isPropertyDeclaration(n)
      || ts.isPropertySignature(n) || ts.isMethodSignature(n) || ts.isGetAccessorDeclaration(n)) return nameOf(n.name) === name
    if (!ts.isBinaryExpression(n) || n.operatorToken.kind < ts.SyntaxKind.FirstAssignment || n.operatorToken.kind > ts.SyntaxKind.LastAssignment) return false
    const to = bare(n.left)
    return (ts.isPropertyAccessExpression(to) && to.name.text === name)
      || (ts.isElementAccessExpression(to) && nameOf(to.argumentExpression) === name)
  })
}

/** A text that gives an element the class `tether-tab`, instead of naming the tab in a selector. */
function wearsTab({ node, text }: Text): boolean {
  if (!word('tether-tab').test(text)) return false
  const call = callOf(node)
  const callee = call && calleeOf(call)
  if (callee && FINDERS.test(callee)) return false
  if (callee && MAKERS.test(callee)) return true
  if (/class(?:Name)?\s*=\s*\\?["']?[^"'>]*(?<![\w-])tether-tab(?![\w-])/.test(text) && /<[a-z]/i.test(text)) return true
  return /(?<![\w.~^*$|="'[-])tether-tab(?![\w-])/.test(text)
}

function drawsTab(text: string): string[] {
  const code = parse(text)
  const out = new Set<string>()
  for (const n of code.nodes) {
    const name = ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : ''
    if (DOCKVIEW_TAB.has(name)) out.add(name)
    if (ts.isStringLiteralLike(n) && /(?:^|\/)pane-tab(?:\.[jt]s)?$/.test(n.text)) {
      const call = callOf(n)
      if (ts.isImportDeclaration(n.parent) || ts.isExportDeclaration(n.parent) || ts.isLiteralTypeNode(n.parent)
        || (call && (call.expression.kind === ts.SyntaxKind.ImportKeyword || calleeOf(call) === 'require'))) out.add('imports pane-tab.ts')
    }
  }
  if (defines(code, 'createTab').length > 0) out.add('a createTab')
  if (defines(code, 'createTabComponent').length > 0) out.add('a createTabComponent')
  if (textsOf(code).some(wearsTab)) out.add('makes a `tether-tab`')
  return [...out]
}

const htmlDrawsTab = (html: string): string[] =>
  (/class\s*=\s*["']?[^"'>]*(?<![\w-])tether-tab(?![\w-])/i.test(html.replace(/<!--[\s\S]*?-->/g, '')) ? ['makes a `tether-tab`'] : [])

/** main.ts: every createTabComponent is a function that returns `new PaneTab(…)`, alone or through `trackedTab`. */
function makesOtherTab(text: string): string[] {
  const code = parse(text)
  const out: string[] = []
  const isPaneTab = (expr: ts.Expression | undefined): boolean => {
    const e = expr && bare(expr)
    if (!e) return false
    if (ts.isNewExpression(e)) return calleeOf(e) === 'PaneTab'
    return ts.isCallExpression(e) && calleeOf(e) === 'trackedTab' && isPaneTab(e.arguments[0])
  }
  const made = defines(code, 'createTabComponent')
  if (made.length === 0) out.push('no createTabComponent')
  for (const n of made) {
    const fn = ts.isPropertyAssignment(n) ? bare(n.initializer) : n
    const returned: (ts.Expression | undefined)[] = []
    const visit = (c: ts.Node): void => {
      if (ts.isReturnStatement(c)) returned.push(c.expression)
      else if (!ts.isFunctionLike(c)) ts.forEachChild(c, visit)
    }
    if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) && fn.body) {
      if (ts.isBlock(fn.body)) visit(fn.body); else returned.push(fn.body)
    }
    if (returned.length === 0 || !returned.every(isPaneTab)) out.push('a createTabComponent that does not always make a PaneTab')
  }
  if (code.nodes.some(n => ts.isHeritageClause(n) && n.types.some(t => nameOf(t.expression) === 'PaneTab'))) out.push('a class that extends PaneTab')
  return out
}

test('A: only pane-tab.ts draws a tab, and only main.ts makes it', () => {
  const allowed: Readonly<Record<string, readonly string[]>> = {
    [DRAWS]: ['ITabRenderer', 'TabPartInitParameters', 'makes a `tether-tab`'],
    [MAKES]: ['imports pane-tab.ts', 'a createTabComponent'],
  }
  const code = files.filter(isCode)
  assert.ok(code.length > 300, `the search saw the sources (${code.length} files)`)
  assert.ok(code.filter(isExtension).length > 100, 'the search saw the extensions')
  assert.ok(code.some(f => f.path.startsWith(FIXTURES)), 'the search saw the E2E fixtures')
  const found = [
    ...report(code, f => drawsTab(f.text).filter(what => !allowed[f.path]?.includes(what))),
    ...report(files.filter(isHtml), f => htmlDrawsTab(f.text)),
  ]
  assert.deepEqual(found, [], FIX)
  for (const [path, whats] of Object.entries(allowed)) {
    assert.deepEqual(whats.filter(what => !drawsTab(sourceOf(path)).includes(what)), [], `${path} no longer needs this: take it off the list`)
  }
  assert.deepEqual(makesOtherTab(sourceOf(MAKES)), [], 'every tab is a PaneTab')
})

test('A: the search sees every way of drawing one, and not a word that only looks like it', () => {
  for (const bad of [
    "import type { ITabRenderer } from 'dockview-core'", "import type { ITabRenderer as Tab } from 'dockview-core'",
    "type T = import('dockview-core').ITabRenderer", 'class T { init(p: TabPartInitParameters) {} }',
    'ui.panes.register({ create, createTab: () => new T() })', 'const t = { createTab() { return x } }', 'const t = { createTab }',
    'interface P { createTab?(): unknown }', 'type.createTab = () => x', "type['createTab'] ??= make", "const t = { ['createTab']: f }",
    'const o = { createTabComponent: () => x }', 'options.createTabComponent = f',
    "e.className = 'tether-tab'", "e.className = `tether-tab ${more}`", "e.classList.add('a', 'tether-tab')", "const e = el('div', 'tether-tab')",
    "e.setAttribute('class', 'x tether-tab')", "const e = h('div.tether-tab')", 'box.innerHTML = `<div class="x tether-tab"><b></b></div>`',
    "box.innerHTML = '<div class=tether-tab></div>'", "e.className = 'tether' + '-tab'", "const P = 'tether'\ne.className = `${P}-tab`",
    "const CLS = 'tether-tab'", "import { PaneTab } from './pane-tab.ts'", "export * from '../../app/renderer/pane-tab.ts'",
    "const m = await import('../../app/renderer/pane-tab.ts')", "type T = import('./pane-tab.ts').PaneTab",
  ]) assert.notDeepEqual(drawsTab(bad), [], bad)
  for (const good of [
    "import { createTabSession } from './session.ts'\nawait createTabSession(on, log)", 'await backend.createTab(url)', 'host.createTabHeaderless()',
    "const TAB = '.tether-tab[data-slot]'", "document.activeElement?.closest('.tether-tab input.rename')", "e.classList.contains('tether-tab')",
    "document.querySelector('[class~=\"tether-tab\"]')", "e.className = 'tether-table'", "e.className = 'my-tether-tab'",
    "// class T implements ITabRenderer, e.className = 'tether-tab'", '/* createTab: () => x */ const a = 1',
    "import type { PaneTabSpec } from '../../app/renderer/ext-api.ts'", "import { tabPlan } from './pane-tab-rules.ts'",
    'const t = { tabComponent: TAB, tab: spec }', "const s = 'see pane-tab.ts'",
  ]) assert.deepEqual(drawsTab(good), [], good)
  assert.notDeepEqual(htmlDrawsTab('<div class="a tether-tab">'), [])
  assert.deepEqual(htmlDrawsTab('<!-- <div class="tether-tab"> --><div class="tether-table">'), [])

  for (const bad of [
    'const o = {}', 'const o = { createTabComponent: () => new OtherTab() }', 'const o = { createTabComponent: make }',
    'const o = { createTabComponent: o => { if (o.name) return new OtherTab(); return new PaneTab(host) } }',
    'const o = { createTabComponent: o => (o.name ? new OtherTab() : new PaneTab(host)) }', 'const o = { createTabComponent() {} }',
    'const o = { createTabComponent: () => trackedTab(new OtherTab(), tabs) }',
    'class Mine extends PaneTab {}\nconst o = { createTabComponent: () => new PaneTab(host) }',
  ]) assert.notDeepEqual(makesOtherTab(bad), [], bad)
  for (const good of [
    'const o = { createTabComponent: () => new PaneTab(host) }', 'const o = { createTabComponent() { return trackedTab(new PaneTab(host), tabs) } }',
  ]) assert.deepEqual(makesOtherTab(good), [], good)
})

// ---------- B: nobody reaches into the tab ----------

/** What an extension may name of the tab, exactly as written there (`HOLE` for what is not known), and why. Reading only. */
const READS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'extensions/browser/renderer.ts': {
    [`.tether-tab[data-pane-type="web"][data-slot="${HOLE}"]`]: 'the test hook tabInfoOf reads the tab as the person sees it',
    '.tab-owner': 'the same hook: who has the tab',
  },
  'extensions/frame-pads/renderer.ts': {
    '.dv-tabs-and-actions-container': "the manager sits under the frame's tab bar: its height is measured",
    '.dv-tabs-container .dv-tab': 'a click on a tab of the frame leaves the manager: the click is recognised',
  },
}

/** The texts of the code that name the tab or something only the tab has. */
const namesTab = (text: string): string[] =>
  textsOf(parse(text)).map(t => t.text).filter(t => NAMES_IN_CODE.some(n => word(n).test(t)) || selectorsNameTab(t))

/** An attribute selector that reaches the tab without its whole name: `[class*="tether"]`. */
const selectorsNameTab = (text: string): boolean => /\[\s*class\s*[~^$*|]?=/.test(text) && selectorsOf(text).some(s => namesIn(s).length > 0)

const CHANGES = /^(?:append|appendChild|prepend|before|after|remove|removeChild|replaceWith|replaceChild|replaceChildren|insert(?:Before|Adjacent\w+)|set(?:Attribute\w*|Property|HTML\w*)|removeAttribute\w*|removeProperty|toggleAttribute|add|toggle|replace|animate|attachShadow|attributeStyleMap|assign|click|dispatchEvent)$/

/** The ways an extension takes or changes the element of a tab. Each runs wherever the tab is named, in the files of READS too. */
function changesTab(text: string): string[] {
  const code = parse(text)
  const out = new Set<string>()
  const held = new Set<string>()
  /** Whether what `expr` starts from is a tab: found by its name, or a variable that holds one. */
  const fromTab = (expr: ts.Expression): boolean => {
    const e = bare(expr)
    if (ts.isIdentifier(e)) return held.has(e.text)
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return fromTab(e.expression)
    if (ts.isBinaryExpression(e)) return fromTab(e.left) || fromTab(e.right)
    if (ts.isConditionalExpression(e)) return fromTab(e.whenTrue) || fromTab(e.whenFalse)
    if (ts.isSpreadElement(e)) return fromTab(e.expression)
    if (ts.isArrayLiteralExpression(e)) return e.elements.some(fromTab)
    if (!ts.isCallExpression(e)) return false
    const callee = calleeOf(e) ?? ''
    if (FINDERS.test(callee) && callee !== 'matches' && callee !== 'contains' && e.arguments[0] && namesTabText(textOf(e.arguments[0], code))) return true
    return (callee === 'from' && !!e.arguments[0] && fromTab(e.arguments[0])) || fromTab(e.expression)
  }
  // Variables that hold one, a few times over: one may come from another.
  for (let size = -1; size !== held.size;) {
    size = held.size
    for (const n of code.nodes) {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && fromTab(n.initializer)) held.add(n.name.text)
      if (ts.isForOfStatement(n) && ts.isVariableDeclarationList(n.initializer) && fromTab(n.expression)) {
        for (const d of n.initializer.declarations) if (ts.isIdentifier(d.name)) held.add(d.name.text)
      }
      // tabs.forEach(t => …)
      if (ts.isCallExpression(n) && calleeOf(n) === 'forEach' && fromTab(n.expression)) {
        const fn = n.arguments[0]
        const first = fn && ts.isArrowFunction(fn) ? fn.parameters[0]?.name : undefined
        if (first && ts.isIdentifier(first)) held.add(first.text)
      }
    }
  }
  for (const n of code.nodes) {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const to = bare(n.left)
      if ((ts.isPropertyAccessExpression(to) || ts.isElementAccessExpression(to)) && fromTab(to.expression)) out.add(`writes ${to.getText()}`)
    }
    if (ts.isDeleteExpression(n) && fromTab(n.expression)) out.add(`writes ${n.expression.getText()}`)
    if (ts.isCallExpression(n)) {
      const callee = calleeOf(n) ?? ''
      const on = bare(n.expression)
      if (CHANGES.test(callee) && (ts.isPropertyAccessExpression(on) || ts.isElementAccessExpression(on))) {
        if (fromTab(on.expression)) out.add(`calls ${callee} on a tab`)
        if (callee === 'assign' && n.arguments[0] && fromTab(n.arguments[0])) out.add('writes a tab with assign')
      }
    }
    // dockview's way in: `panel.view.tab`, `view.tab.element`.
    const at = ts.isPropertyAccessExpression(n) ? n.name.text : ts.isElementAccessExpression(n) ? nameOf(n.argumentExpression) : undefined
    const parent = at !== undefined ? bare((n as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression) : undefined
    const before = parent && (ts.isPropertyAccessExpression(parent) ? parent.name.text : ts.isElementAccessExpression(parent) ? nameOf(parent.argumentExpression) : nameOf(parent))
    // A `view` of its own (a parameter, say) may have a `tab`; a panel's view is read from the panel.
    const ofPanel = before === 'view' && !ts.isIdentifier(parent!)
    if ((before === 'tab' && at === 'element') || (ofPanel && at === 'tab')) out.add("dockview's tab element")
    if (before === 'dataset' && at === 'paneType') out.add('dataset.paneType')
    if (ts.isBindingElement(n) && nameOf(n.propertyName ?? n.name) === 'tab') {
      const init = ts.isVariableDeclaration(n.parent.parent) ? n.parent.parent.initializer : undefined
      const from = init && bare(init)
      if (from && ts.isPropertyAccessExpression(from) && from.name.text === 'view') out.add("dockview's tab element")
    }
  }
  return [...out]
}
const namesTabText = (text: string): boolean => NAMES_IN_CODE.some(n => word(n).test(text)) || selectorsNameTab(text)

test('B: an extension never changes a tab, and names one only where the reason is written', () => {
  const code = files.filter(f => isExtension(f) && isCode(f))
  const fresh = report(code, f => [
    ...namesTab(f.text).filter(t => READS[f.path]?.[t] === undefined).map(t => `names the tab: ${t}`),
    ...changesTab(f.text),
  ])
  assert.deepEqual(fresh, [], FIX)
  const unused = Object.entries(READS).flatMap(([path, texts]) => {
    const now = new Set(namesTab(sourceOf(path)))
    return Object.keys(texts).filter(t => !now.has(t)).map(t => `${path}: ${t}`)
  })
  assert.deepEqual(unused, [], 'an exception no longer used: take it off the list')
})

test('B: the search sees the ways into a tab, and not what reads it or only looks like it', () => {
  for (const bad of [
    "document.querySelector('.tether-tab')", "const S = '.dv-' + 'tab'", "x.closest('.dv-active-tab')", "q('[data-pane-type=\"web\"]')",
    "document.querySelector('[class*=\"tether-\"]')", "document.getElementsByClassName('dv-tab')", "root.querySelector('.tab-count')",
    "document.body.classList.add('no-tab-close')",
  ]) assert.notDeepEqual(namesTab(bad), [], bad)
  for (const good of [
    "// document.querySelector('.tether-tab')", "el('button', 'rg-tab')", "q('.ef-col-tab')", "open.dataset.action = 'open-tab'",
    "el('span', 'ext-emblems')", "row.querySelector('.close')", "q('[class*=\"ef-\"]')",
  ]) assert.deepEqual(namesTab(good), [], good)

  for (const bad of [
    "document.querySelector('.tether-tab').className = 'x'", "const t = document.querySelector<HTMLElement>('.tether-tab')!\nt.style.color = 'red'",
    "const t = document.querySelector('.tether-tab')\nt?.classList.add('x')", "const t = e.closest('.dv-tab') as HTMLElement\nt.append(badge)",
    "const t = document.querySelector('.tether-tab')\nconst x = t?.querySelector('.text')\nif (x) x.textContent = 'a'",
    "for (const t of document.querySelectorAll('.tether-tab')) t.setAttribute('title', 'a')",
    "document.querySelectorAll('.tether-tab').forEach(t => { t.remove() })", "for (const t of [...document.querySelectorAll('.tether-tab')]) t.remove()",
    "const t = document.querySelector('.tether-tab')\nObject.assign(t.style, { color: 'red' })", "const t = q.querySelector('.tether-tab')\ndelete t.dataset.slot",
    'panel.view.tab.element.append(x)', 'const e = panel.view?.tab?.element', "const e = panel.view['tab']", 'const { tab } = panel.view',
    "t.dataset.paneType = 'web'",
  ]) assert.notDeepEqual(changesTab(bad), [], bad)
  for (const good of [
    "const t = document.querySelector<HTMLElement>('.tether-tab')\nconst s = t?.querySelector('.text')?.textContent ?? ''",
    "const d = document.querySelector('.tether-tab')?.querySelector('.dot')?.classList\nconst on = d?.contains('loading')",
    "const bar = view.element.querySelector('.dv-tabs-and-actions-container')\nro.observe(bar)\nmanager.element.style.top = bar.getBoundingClientRect().bottom + 'px'",
    "if (t?.closest('.dv-tabs-container .dv-tab') && !t.closest('.close')) pad.hide()", 'const id = guide.tab', "row.element.append(x)",
    'view.element.append(manager.element)', 'const { tab } = message', 'const open = activeTab(columns, view?.tab)', "for (const r of document.querySelectorAll('.ef-row')) r.remove()",
  ]) assert.deepEqual(changesTab(good), [], good)
})

// ---------- reading the CSS ----------

interface Rule { selector: string; vars: readonly string[] }
interface Sheet { rules: Rule[]; keyframes: string[] }

/** Walks `text` at the top level (not in strings, parentheses, brackets or braces); `at` returns true to stop there. */
function scan(text: string, from: number, at: (ch: string, i: number) => boolean): number {
  let depth = 0
  let quote = ''
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (depth === 0 && at(ch, i)) return i
    if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
  }
  return text.length
}

function split(text: string, separator: string): string[] {
  const out: string[] = []
  for (let from = 0; from <= text.length;) {
    const end = scan(text, from, ch => ch === separator)
    out.push(text.slice(from, end).trim())
    from = end + 1
  }
  return out.filter(Boolean)
}

/** The rules of a stylesheet, whatever the at-rules around them. `@scope (x)` counts as the selector `x` before each. */
function sheetOf(css: string): Sheet {
  const flat = transformSync(css, { loader: 'css', target: 'chrome100', charset: 'utf8', legalComments: 'none', logLevel: 'silent' }).code
  const out: Sheet = { rules: [], keyframes: [] }
  const read = (text: string, scope: string): void => {
    for (let from = 0; from < text.length;) {
      const open = scan(text, from, ch => ch === '{' || ch === ';')
      if (open === text.length) return
      const prelude = text.slice(from, open).trim()
      if (text[open] === ';') { from = open + 1; continue } // @import, @charset
      const end = scan(text, open + 1, ch => ch === '}')
      const body = text.slice(open + 1, end)
      from = end + 1
      const [, at = '', rest = ''] = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude) ?? []
      if (/keyframes$/.test(at)) out.keyframes.push(rest.trim().replace(/^["']|["']$/g, ''))
      else if (at === 'scope') {
        const inner = rest.startsWith('(') ? rest.slice(1, scan(rest, 1, ch => ch === ')')) : ''
        read(body, inner ? `:is(${inner})` : scope)
      } else if (/^(?:media|supports|layer|container|starting-style|document)$/.test(at)) read(body, scope)
      else if (!at) {
        const vars = split(body, ';').map(d => d.slice(0, d.indexOf(':')).trim()).filter(p => p.startsWith('--'))
        for (const s of split(prelude, ',')) out.rules.push({ selector: scope ? `${scope} ${s.replaceAll(':scope', scope)}` : s, vars })
      } else if (at === 'property' && rest.startsWith('--')) out.rules.push({ selector: ':root', vars: [rest.trim()] })
    }
  }
  read(flat, '')
  return out
}

interface Attr { name: string; op: string; value: string }
interface Pseudo { name: string; args: Compound[][] }
interface Compound { tag: string; ids: string[]; classes: string[]; attrs: Attr[]; pseudos: Pseudo[] }

/** A selector list as complex selectors, each a list of compounds (the last one is what it styles). */
const selectorsOf = (list: string): Compound[][] => split(list, ',').map(complexOf)

function complexOf(selector: string): Compound[] {
  const out: Compound[] = []
  const blank = (): Compound => ({ tag: '', ids: [], classes: [], attrs: [], pseudos: [] })
  let now: Compound | undefined
  const name = /[\w-]|[^\x00-\x7f]|\\./y
  const readName = (from: number): number => {
    let i = from
    for (name.lastIndex = i; name.test(selector); name.lastIndex = i) i = name.lastIndex
    return i
  }
  for (let i = 0; i < selector.length;) {
    const ch = selector[i]!
    if (/[\s>+~|]/.test(ch)) { if (now) out.push(now); now = undefined; i++; continue }
    now ??= blank()
    if (ch === '.' || ch === '#') {
      const end = readName(i + 1)
      ;(ch === '.' ? now.classes : now.ids).push(selector.slice(i + 1, end))
      i = Math.max(end, i + 1)
    } else if (ch === '[') {
      const end = scan(selector, i + 1, c => c === ']')
      const m = /^\s*(?:\w*\|)?([\w-]+)\s*(?:([~^$*|]?=)\s*["']?([\s\S]*?)["']?\s*(?:\s[is])?\s*)?$/i.exec(selector.slice(i + 1, end))
      now.attrs.push({ name: (m?.[1] ?? '').toLowerCase(), op: m?.[2] ?? '', value: m?.[3] ?? '' })
      i = end + 1
    } else if (ch === ':') {
      const start = selector[i + 1] === ':' ? i + 2 : i + 1
      const end = readName(start)
      const pseudo: Pseudo = { name: selector.slice(start, end).toLowerCase(), args: [] }
      i = Math.max(end, start)
      if (selector[i] === '(') {
        const close = scan(selector, i + 1, c => c === ')')
        if (/^(?:is|where|not|has|matches|-webkit-any|host|host-context|slotted)$/.test(pseudo.name)) pseudo.args = selectorsOf(selector.slice(i + 1, close))
        i = close + 1
      }
      now.pseudos.push(pseudo)
    } else if (ch === '*' || ch === '&') { now.tag = '*'; i++ } else {
      const end = readName(i)
      if (end > i) now.tag = selector.slice(i, end).toLowerCase()
      i = Math.max(end, i + 1)
    }
  }
  if (now) out.push(now)
  return out
}

/** Every compound of a selector, with those inside its pseudo-classes. */
function* compoundsOf(complex: readonly Compound[], not = true): Generator<Compound> {
  for (const c of complex) {
    yield c
    for (const p of c.pseudos) if (not || p.name !== 'not') for (const arg of p.args) yield* compoundsOf(arg, not)
  }
}

/** The classes among `known` that a `[class…]` selector matches. */
function classMatches({ name, op, value }: Attr, known: Iterable<string>): string[] {
  if (name !== 'class' || !op || !value) return []
  const last = value.trim().split(/\s+/)
  return [...known].filter(k =>
    op === '*=' ? k.includes(value) : op === '^=' || op === '|=' ? k.startsWith(value) : op === '$=' ? k.endsWith(value) : last.includes(k))
}

/** What a selector names of the tab. `:not(…)` is left out: it keeps a rule away from the tab. */
function namesIn(complex: readonly Compound[]): string[] {
  const out: string[] = []
  for (const c of compoundsOf(complex, false)) {
    for (const k of c.classes) if (NAMES_IN_CSS.has(k)) out.push(`.${k}`)
    for (const a of c.attrs) {
      if (a.name === 'data-pane-type') out.push('[data-pane-type]')
      out.push(...classMatches(a, NAMES_IN_CSS).map(k => `.${k} by [class]`))
    }
  }
  return out
}

const ALTERNATIVES = /^(?:is|where|matches|-webkit-any)$/

/**
 * Whether a compound keeps its selector inside something that is not the tab nor holds it. A class or an id of its own does;
 * one on the page itself (`body.x`) does not, nor do `:not()` and `:has()`.
 */
function scopes(c: Compound): boolean {
  if (/^(?:html|body)$/.test(c.tag) || c.pseudos.some(p => p.name === 'root')) return false
  if (c.tag.includes(HOLE) || c.ids.some(id => !HOLDS_TAB_IDS.has(id))) return true
  if (c.classes.some(k => !PARTS.has(k) && !HOLDS_TAB.has(k) && !k.startsWith('dv-'))) return true
  if (c.attrs.some(a => a.name === 'class' && a.op !== '' && classMatches(a, [...PARTS, ...HOLDS_TAB, 'dv-']).length === 0)) return true
  return c.pseudos.some(p => ALTERNATIVES.test(p.name) && p.args.length > 0 && p.args.every(arg => arg.some(scopes)))
}
/**
 * The core's elements that hold tabs, from the page to dockview (desk-set.ts, desk.ts, drawer.ts, sidebars.ts, frames-pad.ts),
 * plus every class of dockview's (`dv-…`): none of them is a scope of an extension.
 */
const HOLDS_TAB = new Set([
  'desk-set', 'desk-layer', 'desk', 'desk-grid', 'frame', 'frame-dock', 'focused', 'kbd-focused', 'drawer-focused', 'inactive',
  'drawer', 'drawer-card', 'drawer-body', 'drawer-desk', 'sidebar', 'sb-slot', 'pad', 'pad-card', 'pad-body', 'shown', 'pad-frames', 'pad-desk-box',
])
const HOLDS_TAB_IDS = new Set(['workbench', 'dock', 'drawer', 'sidebar-left', 'sidebar-right', 'pads'])

/** Whether a compound can be the tab or something in it. */
function canBePart(c: Compound): boolean {
  if (c.ids.length > 0 || (c.tag && !TAB_TAGS.has(c.tag)) || c.pseudos.some(p => p.name === 'root')) return false
  if (!c.classes.every(k => PARTS.has(k)) || !c.attrs.every(a => TAB_ATTRS.test(a.name))) return false
  return c.pseudos.every(p => !ALTERNATIVES.test(p.name) || p.args.some(arg => arg.length > 0 && canBePart(arg.at(-1)!)))
}

/** A selector with nothing of the extension before it that also takes a part of the tab: `.close`, `button`, `body.x .dot`. */
function isLoose(complex: readonly Compound[]): boolean {
  const subject = complex.at(-1)
  return !!subject && canBePart(subject) && !complex.some(scopes)
}

// ---------- D: the CSS of the extensions ----------

/**
 * How a stylesheet reaches the tab. `ownPage`: it is of a document of its own, where a loose selector is fine. `worn`: classes
 * the same extension puts on a tab it draws (see `tabClasses`).
 */
function reachesTab(css: string, opts: { ownPage?: boolean; worn?: ReadonlySet<string> } = {}): string[] {
  const out = new Set<string>()
  const sheet = sheetOf(css)
  for (const name of sheet.keyframes) if (TAB_KEYFRAMES.includes(name) && !opts.ownPage) out.add(`@keyframes ${name}`)
  for (const { selector, vars } of sheet.rules) {
    for (const v of vars) if (TAB_VARS.test(v)) out.add(`${selector}: sets ${v}`)
    const complex = complexOf(selector)
    const named = namesIn(complex)
    if (named.length > 0) out.add(`${selector}: ${named.join(', ')}`)
    else if (!opts.ownPage && isLoose(complex)) out.add(`${selector}: no class of the extension before it`)
    for (const c of compoundsOf(complex, false)) {
      for (const k of c.classes) if (opts.worn?.has(k)) out.add(`${selector}: .${k} is a class of a tab`)
    }
  }
  return [...out]
}

/**
 * The classes a piece of code puts on a tab of its own. The clash of 29/11 was one of them: `.ef-tab` was on the tab and on
 * a button of the kanban, so each one's rules changed the other. Check A allows no such tab, so today there are none.
 */
function tabClasses(text: string): string[] {
  const code = parse(text)
  const out = new Set<string>()
  const made = new Set(defines(code, 'createTab').flatMap(n => {
    const names: string[] = []
    const visit = (c: ts.Node): void => { if (ts.isNewExpression(c)) names.push(calleeOf(c) ?? ''); ts.forEachChild(c, visit) }
    visit(n)
    return names
  }))
  const add = (e: ts.Expression): void => {
    for (const k of textOf(e, code).split(/\s+/)) if (/^[a-z][\w-]*$/i.test(k) && !PARTS.has(k)) out.add(k)
  }
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = calleeOf(n) ?? ''
      const on = bare(n.expression)
      if (MAKERS.test(callee) && n.arguments[1]) add(n.arguments[1])
      else if (callee === 'icon' && n.arguments[1]) add(n.arguments[1])
      else if (callee === 'add' && ts.isPropertyAccessExpression(on) && on.expression.getText().endsWith('classList')) n.arguments.forEach(add)
    }
    if (ts.isPropertyAssignment(n) && /class(?:Name)?$/i.test(nameOf(n.name) ?? '')) add(n.initializer)
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /\.className$/.test(n.left.getText())) add(n.right)
    ts.forEachChild(n, visit)
  }
  for (const n of code.nodes) {
    if (ts.isClassLike(n) && (made.has(n.name?.text ?? '') || n.heritageClauses?.some(h => h.types.some(t => nameOf(t.expression) === 'ITabRenderer')))) visit(n)
  }
  return [...out]
}

/** The CSS inside a piece of code: what a <style> holds, an inserted rule, and any text with a rule in it. */
function cssInCode(text: string): { css: string; ownPage: boolean }[] {
  const code = parse(text)
  return textsOf(code).flatMap(({ node, text: s }) => {
    const call = callOf(node)
    if (call && /^(?:insertRule|replaceSync)$/.test(calleeOf(call) ?? '')) return [{ css: s, ownPage: false }]
    return cssInHtml(s, /<!doctype html|<html[\s>]/i.test(s))
  })
}

function cssInHtml(text: string, ownPage: boolean): { css: string; ownPage: boolean }[] {
  const styles = [...text.matchAll(/<style\b[^>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi)].map(m => ({ css: m[1]!, ownPage }))
  if (styles.length > 0) return styles
  return /^[^{}<>=]*[\w\])*]\s*\{\s*(?:--)?[a-z][\w-]*\s*:[^{}]*\}/i.test(text.trim()) ? [{ css: text, ownPage }] : []
}

const codeReachesTab = (text: string): string[] => [
  ...cssInCode(text).flatMap(({ css, ownPage }) => reachesTab(css, { ownPage })),
  // style.setProperty('--dv-tab…'), { '--dv-tab…': x }: a name alone. Reading one is fine.
  ...textsOf(parse(text)).filter(t => TAB_VARS.test(t.text) && calleeOf(callOf(t.node) ?? NO_CALL) !== 'getPropertyValue').map(t => `sets ${t.text}`),
  // style="--dv-tab…: 0", cssText.
  ...textsOf(parse(text)).filter(t => !t.text.includes('{')).flatMap(t =>
    [...t.text.matchAll(/(?<![\w(-])(--[\w-]+)\s*:/g)].filter(m => TAB_VARS.test(m[1]!)).map(m => `sets ${m[1]}`)),
]
const NO_CALL = ts.factory.createCallExpression(ts.factory.createIdentifier(''), undefined, [])

const extensionOf = (f: Source): string => (f.path.startsWith(FIXTURES) ? f.path.split('/').slice(0, 4) : f.path.split('/').slice(0, 2)).join('/')

test('D: no CSS of an extension reaches the tab', () => {
  const ours = files.filter(isExtension)
  const css = ours.filter(isCss)
  assert.ok(css.length > 15, `the search saw the stylesheets (${css.length} files)`)
  const rules = css.reduce((n, f) => n + sheetOf(f.text).rules.length, 0)
  assert.ok(rules > 1500, `and their rules (${rules})`)
  const inCode = ours.filter(isCode).reduce((n, f) => n + cssInCode(f.text).length, 0)
  assert.ok(inCode >= 3, `and the CSS in the code (${inCode} pieces)`)
  const worn = new Map<string, Set<string>>()
  for (const f of ours.filter(isCode)) worn.set(extensionOf(f), new Set([...worn.get(extensionOf(f)) ?? [], ...tabClasses(f.text)]))
  const found = [
    ...report(css, f => reachesTab(f.text, { worn: worn.get(extensionOf(f)) ?? new Set() })),
    ...report(ours.filter(isHtml), f => cssInHtml(f.text, true).flatMap(s => reachesTab(s.css, s))),
    ...report(ours.filter(isCode), f => codeReachesTab(f.text)),
  ]
  assert.deepEqual(found, [], `only the core styles the tab: put a class of the extension before the selector; for the tab, ${FIX}`)
})

test('D: the search sees every selector that reaches the tab, and not those of the extension', () => {
  for (const bad of [
    '.tether-tab { color: red }', '.ef-pane .tether-tab { top: 0 }', '.dv-tab{}', '.dv-tabs-container > * {}', '.dv-tabs-and-actions-container {}',
    '.dv-inactive-tab {}', '[data-pane-type="web"] {}', '.x[data-pane-type] {}', 'body.no-tab-close .x {}', 'body.tab-border .x {}',
    '.x { --dv-tab-margin: 0 }', ':root { --dv-activegroup-visiblepanel-tab-color: red }', '.x { --dv-tabs-container-scrollbar-color: red }',
    '.x { --group-tabs: red }', '@property --dv-tab-margin { syntax: "*"; inherits: true }',
    ...TAB_ONLY.map(k => `.x .${k} { color: red }`), '.ext-emblems { gap: 0 }',
    '.close {}', '.attn.done {}', '.kind .ph {}', 'button.close:hover {}', 'span {}', '* {}', 'button, .ef-x {}', '[title] {}', '::selection {}',
    '#dock .close {}', '.desk .dot {}', '.drawer-desk span {}', '.dv-resize-container .text {}', 'body.ef-on .close {}', ':root[data-theme="light"] .dot {}', '.frame .close {}', '.dv-groupview .text {}', ':not(.ef-x) {}', ':root:has(.ef-x) .close {}',
    ':is(.ef-x, .frame) .close {}', ':is(.close, .ef-x) {}', '[data-slot] {}', '[class*="tether"] {}', '[class^="dv-"] {}', '[class~=close] {}',
    '@media (min-width: 1px) { .close {} }', '@supports (top: 0) { @layer a { .dot {} } }', '@scope (.tether-tab) { .x {} }', '@scope (body) { .close {} }',
    '.ef-x { .tether-tab & { top: 0 } }', '.frame { .close { top: 0 } }', 'body { & .close { top: 0 } }', '.\\74 ether-tab {}', '.ef-a{} /* } */ .dot {}',
    '.ef-x::before { content: "}" } .close { top: 0 }', '@keyframes tab-pulse { 50% { opacity: 0 } }',
  ]) assert.notDeepEqual(reachesTab(bad), [], bad)
  for (const good of [
    '/* .tether-tab {} */ .ef-x { top: 0 }', '.ef-x .close {}', '.ef-x > .attn.done {}', '#ef-root .text {}', 'dialog.rg-cr button {}', '.xp-pin .ph {}',
    ':is(.rg-cl, .rg-desk) > .dot {}', '.ef-x:not(.close) {}', '.ef-x :is(button, input):where(:not(.ch-pane *)) {}', '.ef-x button:not(.tether-tab *) {}',
    '.close.ef-x {}', '[class^="ef-"] .dot {}', '[data-tier="mobile"] > .ef-cl {}', 'th[aria-sort] .cx-th::after {}', ':root { --br-chip-bg: 1px }',
    ':root[data-theme="light"] { --br-x: 1 }', '.tether-table {}', '.x-dv-tab {}', '.ef-x { height: var(--dv-tabs-and-actions-container-height) }',
    '.ef-x { .close { top: 0 } &:hover .dot { top: 0 } @media print { .text { top: 0 } } }', '@scope (.ef-x) { .close {} }',
    '.ef-x::before { content: ".tether-tab { }" }', '@keyframes ef-in { from { opacity: 0 } }', '@font-face { font-family: x }', '.rg-tab {}', '.wb-tab {}',
  ]) assert.deepEqual(reachesTab(good), [], good)

  for (const bad of [
    "s.insertRule('.close { top: 0 }')", "sheet.replaceSync('.tether-tab { top: 0 }')", "style.textContent = '.dv-tab { top: 0 }'",
    "head.innerHTML = '<style>.dot{top:0}</style>'", 'const CSS = `\n.ef-x { top: 0 }\n.close { color: ${red} }`', "style.textContent = '.tether' + '-tab { top: 0 }'",
    "const page = '<!doctype html><style>.tether-tab { top: 0 }</style>'", "root.style.setProperty('--dv-tab-margin', '0')",
    "root.style.cssText = 'top:0;--group-tabs:red'",
  ]) assert.notDeepEqual(codeReachesTab(bad), [], bad)
  for (const good of [
    "s.insertRule('.ef-x .close { top: 0 }')", "const page = '<!doctype html><style>.dot { top: 0 } button { top: 0 }</style>'",
    'const CSS = `${SCOPE} .close { top: 0 }`', "const doc = '{ kind: string, close: number }'", "// '.close { top: 0 }'\nconst a = 1",
    "getComputedStyle(e).getPropertyValue('--dv-tab-margin')", "e.style.height = 'var(--dv-tabs-and-actions-container-height)'",
    "const t = `import { x } from 'y'`",
  ]) assert.deepEqual(codeReachesTab(good), [], good)
})

test('D: a class of a tab is never a class of something else too (the clash of 29/11)', () => {
  const css = '.ef-tab { display: flex; height: 100% }\n.ef-tab { border-radius: 999px }'
  const kanban = "const btn = el('button', 'ef-tab')"
  const tab = "class EffortTab implements ITabRenderer { readonly element = el('div', 'ef-tab') }"
  // Bad: one class on the tab and on the kanban's button.
  assert.deepEqual(tabClasses(`${tab}\n${kanban}`), ['ef-tab'])
  assert.deepEqual(reachesTab(css, { worn: new Set(tabClasses(`${tab}\n${kanban}`)) }), ['.ef-tab: .ef-tab is a class of a tab'])
  assert.deepEqual(tabClasses("class T { readonly element = el('div', 'ef-tab') }\nui.panes.register({ createTab: () => new T() })"), ['ef-tab'])
  assert.deepEqual(tabClasses("class T implements ITabRenderer { private h = createTabHeader({ className: 'br-tab', textClass: 'br-title' }) }"), ['br-tab', 'br-title'])
  // Good: the buttons have a class of their own, and the tab gets only data.
  const now = "const btn = el('button', 'ef-col-tab')\nui.panes.register({ create, tab: { describe: () => ({ title: 'x' }) } })"
  assert.deepEqual(tabClasses(now), [])
  assert.deepEqual(reachesTab('.ef-col-tab { border-radius: 999px }', { worn: new Set(tabClasses(now)) }), [])
})

test('D: the lists of what the tab is made of are the truth', () => {
  // What pane-tab.ts draws is in one of the two lists, so a new mark is not left out.
  const code = parse(sourceOf(DRAWS))
  const drawn = new Set<string>()
  const add = (e: ts.Expression | undefined): void => { if (e) for (const k of textOf(e, code).split(/\s+/)) if (k && !k.includes(HOLE)) drawn.add(k) }
  for (const n of code.nodes) {
    if (ts.isCallExpression(n) && calleeOf(n) === 'sign') add(n.arguments[0])
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /\.className$/.test(n.left.getText())) add(n.right)
  }
  assert.ok(drawn.size >= 14, `the search saw the classes (${[...drawn].join(', ')})`)
  assert.deepEqual([...drawn].filter(k => !PARTS.has(k)), [], 'a new class on the tab: put it in TAB_ONLY, or in SHARED if something else wears it')

  // A class of TAB_ONLY is written only by the core's files that mark the tab.
  const marks = new Set([DRAWS, 'app/renderer/tab-marks.ts', 'app/renderer/tab-strip.ts'])
  const elsewhere = report(files.filter(f => isCode(f) && !marks.has(f.path)), f =>
    textsOf(parse(f.text)).filter(t => TAB_ONLY.some(k => new RegExp(`^(?:[\\w-]+ )*${k}(?: [\\w-]+)*$`).test(t.text))).map(t => t.text))
  assert.deepEqual(elsewhere, [], 'no longer only of the tab: move it to SHARED')
  const all = [...marks].map(sourceOf).join('\n')
  assert.deepEqual(TAB_ONLY.filter(k => !word(k).test(all)), [], 'no longer on the tab: take it off TAB_ONLY')
  const core = files.filter(f => isCss(f) && !isExtension(f)).flatMap(f => sheetOf(f.text).keyframes)
  assert.deepEqual(TAB_KEYFRAMES.filter(k => !core.includes(k)), [], 'no longer an animation of the core')
})

// ---------- E: the core's CSS ----------

/** Selectors that read `data-pane-type`. Something else that has it (the quick view's card) says so with its own id or class. */
const stylesByType = (css: string): string[] => sheetOf(css).rules.map(r => r.selector).filter(selector =>
  [...compoundsOf(complexOf(selector))].some(c => c.attrs.some(a => a.name === 'data-pane-type') && !scopes(c)))

test("E: the core's CSS does not style a tab by its pane type", () => {
  const core = files.filter(f => !isExtension(f))
  const css = core.filter(isCss)
  assert.ok(css.length >= 8, `the search saw the stylesheets (${css.length} files)`)
  assert.ok(css.reduce((n, f) => n + sheetOf(f.text).rules.length, 0) > 1000, 'and their rules')
  const found = [
    ...report(css, f => stylesByType(f.text)),
    ...report(core.filter(isHtml), f => cssInHtml(f.text, false).flatMap(s => stylesByType(s.css))),
    ...report(core.filter(isCode), f => cssInCode(f.text).flatMap(s => stylesByType(s.css))),
  ]
  assert.deepEqual(found, [], `a tab looks by what it shows, not by its type: ${FIX}`)
})

test('E: the search sees the type in any part of a selector', () => {
  for (const bad of [
    '.tether-tab[data-pane-type="web"] .kind {}', '[data-pane-type] {}', '.dv-tab:has(.tether-tab[data-pane-type="note"]) {}',
    '.tether-tab:not([data-pane-type=web]) {}', '.tether-tab { &[data-pane-type^="efforts"] { top: 0 } }', '@media print { [data-pane-type] .dot {} }',
    ':is(.a, .tether-tab[data-pane-type]) {}', '[data\\-pane-type] {}',
  ]) assert.notDeepEqual(stylesByType(bad), [], bad)
  for (const good of [
    '.tether-tab[data-muted="true"] .kind {}', '/* [data-pane-type] */ .a {}', '.a::before { content: "[data-pane-type]" }',
    '#peek[data-pane-type="web"] {}', '[data-pane-types] {}',
  ]) assert.deepEqual(stylesByType(good), [], good)
})

// ---------- C and F: the types ----------

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true,
  allowImportingTsExtensions: true, skipLibCheck: true, types: [], lib: ['lib.es2024.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
}
const CONTRACT_TYPES = ['PaneTabSpec', 'PaneTabView', 'PaneTabMark', 'PaneTabRename']
/** The built-in types data may use; what they hold is checked. */
const PLAIN = new Set(['Array', 'ReadonlyArray', 'Promise', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Date'])
const LOOK = new Set(['class', 'classes', 'style', 'styles', 'css', 'html', 'element', 'el', 'dom', 'svg', 'render', 'renderer'])
const COLOR = new Set(['color', 'colour', 'background', 'foreground', 'fill', 'stroke', 'tint', 'hue'])
const wordsOf = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_-]+/)

/** A program of the real files (by path) with the given texts beside them, as files that do not exist. */
function programOf(texts: Readonly<Record<string, string>>): ts.Program {
  const host = ts.createCompilerHost(OPTIONS)
  const virtual = new Map(Object.entries(texts).map(([path, text]) => [resolve(ROOT, path).replaceAll('\\', '/').toLowerCase(), text]))
  const find = (path: string): string | undefined => virtual.get(resolve(path).replaceAll('\\', '/').toLowerCase())
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = path => find(path) !== undefined || fileExists.call(host, path)
  host.readFile = path => find(path) ?? readFile.call(host, path)
  host.getSourceFile = (path, version, ...rest) => {
    const text = find(path)
    return text === undefined ? getSourceFile.call(host, path, version, ...rest) : ts.createSourceFile(path, text, version, true)
  }
  return ts.createProgram([CONTRACT, REGISTRY, ...Object.keys(texts)].map(p => join(ROOT, p)), OPTIONS, host)
}

function exported(program: ts.Program, path: string, name: string): ts.Type | undefined {
  const checker = program.getTypeChecker()
  const file = program.getSourceFiles().find(f => resolve(f.fileName) === resolve(ROOT, path))
  const module = file && checker.getSymbolAtLocation(file)
  const symbol = module && checker.getExportsOfModule(module).find(s => s.name === name)
  return symbol && checker.getDeclaredTypeOfSymbol(symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)
}

/**
 * What is not data in a type, followed through everything it is made of: an element (any DOM type), a type of a library, a
 * name of looks (`className`, `style`…), a free colour, and, in what the type gives, a hole anything fits (any, unknown,
 * object, an open index). What the core hands to the type's functions may have such holes (a pane's params).
 */
function notData(program: ts.Program, root: ts.Type, name: string): string[] {
  const checker = program.getTypeChecker()
  const out = new Set<string>()
  const seen = [new Set<ts.Type>(), new Set<ts.Type>()] as const
  const libs = dirname(ts.getDefaultLibFilePath(OPTIONS)).replaceAll('\\', '/').toLowerCase()
  const free = (t: ts.Type): boolean => (t.isUnion() ? t.types.some(free) : !!(t.flags & (ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.TemplateLiteral)))
  const visit = (type: ts.Type, at: string, given: boolean): void => {
    if (type.flags & ts.TypeFlags.Any) { out.add(`${at}: any`); return }
    if (type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.NonPrimitive)) { if (given) out.add(`${at}: ${checker.typeToString(type)}`); return }
    const done = seen[given ? 0 : 1]
    if (done.has(type)) return
    done.add(type)
    if (type.flags & ts.TypeFlags.StringLiteral && /<[a-z]/i.test((type as ts.StringLiteralType).value)) out.add(`${at}: HTML`)
    if (type.isUnionOrIntersection()) { for (const t of type.types) visit(t, at, given); return }
    if (type.flags & ts.TypeFlags.TypeParameter) { const c = checker.getBaseConstraintOfType(type); if (c) visit(c, at, given); else if (given) out.add(`${at}: a free type`); return }
    if (!(type.flags & ts.TypeFlags.Object)) return
    for (const t of type.aliasTypeArguments ?? []) visit(t, at, given)
    if (checker.isTupleType(type)) { for (const t of checker.getTypeArguments(type as ts.TypeReference)) visit(t, at, given); return }
    const symbol = type.symbol as ts.Symbol | undefined
    const home = symbol?.declarations?.[0]?.getSourceFile().fileName.replaceAll('\\', '/').toLowerCase() ?? ''
    const mapped = !!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)
    if (home.startsWith(libs) && symbol && !mapped && !(symbol.flags & ts.SymbolFlags.TypeLiteral)) {
      if (!PLAIN.has(symbol.name)) out.add(`${at}: ${symbol.name}`)
      else for (const t of checker.getTypeArguments(type as ts.TypeReference)) visit(t, at, given)
      return
    }
    if (home.includes('/node_modules/') && !mapped) { out.add(`${at}: ${symbol?.name} (a library's)`); return }
    const props = checker.getPropertiesOfType(type)
    const calls = [...type.getCallSignatures(), ...type.getConstructSignatures()]
    const indexes = checker.getIndexInfosOfType(type)
    if (given && props.length === 0 && calls.length === 0 && indexes.length === 0) out.add(`${at}: {}`)
    for (const index of indexes) { if (given) out.add(`${at}: an open index`); visit(index.type, `${at}[]`, given) }
    for (const prop of props) {
      const where = `${at}.${prop.name}`
      const t = checker.getTypeOfSymbol(prop)
      const words = wordsOf(prop.name)
      if (words.some(w => LOOK.has(w))) out.add(`${where}: a name of looks`)
      if (words.some(w => COLOR.has(w)) && free(t)) out.add(`${where}: a free colour`)
      visit(t, where, given)
    }
    for (const call of calls) {
      for (const p of call.getParameters()) visit(checker.getTypeOfSymbol(p), `${at}(${p.name})`, !given)
      visit(call.getReturnType(), `${at}()`, given)
    }
  }
  visit(root, name, true)
  return [...out]
}

/** The ways PaneType gives a tab besides `tab`: a member about tabs, or one that gives dockview's tab renderer. */
function otherTabs(program: ts.Program, paneType: ts.Type): string[] {
  const checker = program.getTypeChecker()
  const out = new Set<string>()
  const isRenderer = (t: ts.Type): boolean => {
    if (t.isUnionOrIntersection()) return t.types.some(isRenderer)
    if ([t.symbol?.name, t.aliasSymbol?.name].some(n => n !== undefined && DOCKVIEW_TAB.has(n))) return true
    return (t.getBaseTypes?.() ?? []).some(isRenderer) || t.getCallSignatures().some(c => isRenderer(c.getReturnType()))
      || (checker.isArrayType(t) && checker.getTypeArguments(t as ts.TypeReference).some(isRenderer))
  }
  for (const prop of checker.getPropertiesOfType(paneType)) {
    if (/^(?:create|make|render|mount|build|draw)\w*Tab|tab\w*(?:Renderer|Element|Header|Class|Style)/i.test(prop.name)) out.add(prop.name)
    const t = checker.getTypeOfSymbol(prop)
    if (isRenderer(t)) out.add(`${prop.name}: ${checker.typeToString(t)}`)
    if (prop.name === 'tab') {
      const spec = checker.getNonNullableType(t)
      if (spec.symbol?.name !== 'PaneTabSpec') out.add(`tab: ${checker.typeToString(t)}, not PaneTabSpec`)
    }
  }
  if (!checker.getPropertyOfType(paneType, 'tab')) out.add('no `tab`')
  return [...out]
}

const BAD_DATA = [
  'icon?: HTMLElement', 'icon?: Element', 'icon?: Node', 'icon?: SVGSVGElement', 'draw?(): HTMLElement', 'onMount?(el: HTMLElement): void', 'mount?(into: Element): void',
  'parts?: readonly Node[]', 'part?: { deep?: { icon?: Node } }', 'part?: Promise<Node>', 'className?: string', 'iconClass?: string', 'style?: string',
  'style?: CSSStyleDeclaration', 'css?: string', 'titleHtml?: string', 'color?: string', 'badgeColor?: Text2', 'background?: `#${string}`', 'hue?: number',
  'color?: "red" | (string & {})', 'extra?: any', 'extra?: unknown', 'extra?: object', 'extra?: {}', 'extra?: Record<string, string>', 'extra?: { [k: string]: number }',
  'extra?: Partial<Record<"a", Node>>', 'tag?: "<b>"', 'sheet?: StyleSheet', 'draw?: Function', 'pair?: [number, Node]', 'of?: Box<Node>', 'event?(e: MouseEvent): void',
]
const GOOD_DATA = [
  'title?: string', 'color?: "red" | "blue"', 'select?: [number, number]', 'marks?: readonly { kind: "a"; tip: string }[]', 'classify?: boolean',
  'describe?(pane: { id: string; params: Record<string, unknown> }): { title: string }', 'onDidChange?(id: string, changed: () => void): { dispose(): void }',
  'rename?: { begin(id: string): { value: string } | undefined }', 'at?: Date', 'later?: Promise<string>', 'nodeId?: string', 'part?: Partial<Record<"a", string>>',
]
const example = (path: string, body: string): [string, string] =>
  [`app/renderer/${path}.ts`, `type Text2 = string\ninterface Box<T> { of: T }\nexport interface Example { ${body} }\nexport type Uses = [Text2, Box<string>]\n`]

const typeBad = [
  'createTab(): unknown', 'createTab?: () => ITabRenderer', 'head?(): ITabRenderer', 'head?: ITabRenderer', 'head?(): ITabRenderer | undefined', 'head?: Alias',
  'head?(): Mine', 'tabRenderer?: string', 'tabClass?: string', 'renderTab?(): void',
]
const typeGood = ['create(): IContentRenderer', 'tabComponent: string', 'tabMenu?(id: string): void']
const paneExample = (path: string, body: string): [string, string] =>
  [`app/renderer/${path}.ts`, `import type { IContentRenderer, ITabRenderer } from 'dockview-core'
import type { PaneTabSpec } from './pane-tab-rules.ts'
type Alias = ITabRenderer
interface Mine extends ITabRenderer { more: string }
export interface Example { tab?: PaneTabSpec; ${body} }
export type Uses = [IContentRenderer, Alias, Mine]
`]

let shared: ts.Program | undefined
const program = (): ts.Program => shared ??= programOf(Object.fromEntries([
  ...BAD_DATA.map((b, i) => example(`__arch-bad-data-${i}`, b)), ...GOOD_DATA.map((b, i) => example(`__arch-good-data-${i}`, b)),
  ...typeBad.map((b, i) => paneExample(`__arch-bad-type-${i}`, b)), ...typeGood.map((b, i) => paneExample(`__arch-good-type-${i}`, b)),
  ['app/renderer/__arch-no-tab.ts', 'export interface Example { icon: string }\n'],
  ['app/renderer/__arch-loose-tab.ts', 'export interface Example { tab?: { describe(): unknown } }\n'],
]))
const exampleType = (path: string): ts.Type => {
  const type = exported(program(), `app/renderer/${path}.ts`, 'Example')
  assert.ok(type, `${path} was read`)
  return type
}

test('C: the contract of the tab holds only data', () => {
  for (const name of CONTRACT_TYPES) {
    const type = exported(program(), CONTRACT, name)
    assert.ok(type, `${CONTRACT} exports ${name}`)
    assert.ok(!(type.flags & ts.TypeFlags.Any), `${name} was resolved`)
    assert.deepEqual(notData(program(), type, name), [], 'the contract has only data and actions: say what the tab shows, and draw it in pane-tab.ts')
  }
})

test('C: the search sees what is not data, however deep, and accepts data', () => {
  BAD_DATA.forEach((body, i) => { assert.notDeepEqual(notData(program(), exampleType(`__arch-bad-data-${i}`), 'Example'), [], body) })
  GOOD_DATA.forEach((body, i) => { assert.deepEqual(notData(program(), exampleType(`__arch-good-data-${i}`), 'Example'), [], body) })
})

test('F: PaneType gives a tab only by `tab`, a PaneTabSpec', () => {
  const type = exported(program(), REGISTRY, 'PaneType')
  assert.ok(type, `${REGISTRY} exports PaneType`)
  assert.ok(program().getTypeChecker().getPropertiesOfType(type).length > 15, 'the search saw its members')
  assert.deepEqual(otherTabs(program(), type), [], FIX)
  // The registrations themselves are in the files of check A, which allows no createTab.
  const registers = files.filter(isCode).reduce((n, f) => n + parse(f.text).nodes.filter(c =>
    ts.isCallExpression(c) && /(?:^|\.)(?:panes|paneTypes)\??\.register$/.test(c.expression.getText())).length, 0)
  assert.ok(registers >= 8, `check A saw the registrations (${registers})`)
})

test('F: the search sees another way to give a tab', () => {
  typeBad.forEach((body, i) => { assert.notDeepEqual(otherTabs(program(), exampleType(`__arch-bad-type-${i}`)), [], body) })
  typeGood.forEach((body, i) => { assert.deepEqual(otherTabs(program(), exampleType(`__arch-good-type-${i}`)), [], body) })
  assert.notDeepEqual(otherTabs(program(), exampleType('__arch-no-tab')), [])
  assert.notDeepEqual(otherTabs(program(), exampleType('__arch-loose-tab')), [])
})
