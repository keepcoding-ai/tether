// Ratchet of the one menu base: every action menu is drawn by `showContextMenu` (app/renderer/main.ts), every action bar by
// `createActionBar` (app/renderer/action-bar.ts), every pin by `pinButton` (app/renderer/pin-button.ts). The checks, over
// `app/renderer/**` and `extensions/**`, read with TypeScript's parser (comments and prose never count):
//   A. no file but the base creates a context menu: an element with id `ctx-menu` / `app-menu`, a class token `menu`, or
//      `role="menu"` (main.ts is the base);
//   B. no file but the base builds an action bar by hand: no own "more" button (the "⋯"/"⋮" glyph, or the `dots-three`
//      icon on a button), no `action-bar` element, no local `actionBar()`-like builder that does not call `createActionBar`;
//   C. `pinButton` is used only by the base: the action bar, the menu's pin strip (main.ts) and the quick-actions editor.
// What can not be known from the text (a "more" button drawn from data, such as the RowAct `icon:` of a regency row, or a
// builder of another name) is out of reach of this test.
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

/** The base that draws the context menu (check A). */
const MENU_BASE = 'app/renderer/main.ts'
/** The base that draws the action bar and its "more" button (check B). */
const BAR_BASE = 'app/renderer/action-bar.ts'
/** Files that may use `pinButton` (path: why). */
const PIN_USERS: Readonly<Record<string, string>> = {
  'app/renderer/action-bar.ts': 'the action bar draws its pins',
  'app/renderer/main.ts': 'the menu\'s pin strip (showContextMenu)',
  'extensions/quick-actions/panel.ts': 'the quick-actions editor draws each pin with its real look',
}

/**
 * Things that are NOT action menus or bars and stay hand-made (path: what it is). A file here may still hold a "more" glyph; the
 * entry is checked to be in use, so it goes when the glyph does. Hand-made things that use none of the glyphs checked here
 * are not listed because nothing would flag them: the desk colour picker, sidebar icons, bell (a list), status-bar and
 * connection popovers, chooser, session search, composer mention, the `pad-ended`/`pad-closed` row bars of the browser
 * extension (they are built by createActionBar through a local helper), the forget-confirm of processes.
 */
const NOT_A_MENU_OR_BAR: Readonly<Record<string, string>> = {
  'app/renderer/desk-switch.ts': 'desk-switch: the selector\'s options button, a desk list popover of its own',
  'app/renderer/drawer-pill-more.ts': 'the "⋯" inside a drawer\'s ⚡ pill (one row, "Converter em mesa"): the pill\'s own menu, the same as its right click; a pill of the capsule, not a bar',
  'app/renderer/sessions-menu.ts': 'sessions list: the "…" at the end of a row (opens the row\'s menu through host.contextMenu)',
  'extensions/channels/renderer/viewer.ts': 'shared screen also bundled by the remote web client (createActionBar is app-only); the app draws its menus through host.menu → showContextMenu',
  'extensions/channels/renderer/channel-pane.ts': 'shared screen also bundled by the remote web client (createActionBar is app-only); the app draws its menus through host.menu → showContextMenu',
  'app/renderer/resource-pad-bar.ts': 'resources pad mold: the "…" at the end of a virtual-list row action bar (the pad opens that row menu through ui.menus.context with what did not fit; a createActionBar per row would put a ResizeObserver on each row in view), and groupMoreButton, the same "…" on a group header that the pads hand to groupExtra',
  'extensions/remote/renderer/devices-view.ts': 'Aparelhos: the "…" of a device row is a toggle (aria-expanded) that opens the row\'s own panel in place, not a menu',
  'extensions/browser/pad-row-actions.ts': 'Browser pad: the "…" at the end of a virtual-list row (opens the row\'s menu through ui.panes.showTabMenu / ui.menus.context; a bar per row would put a ResizeObserver on each row in view)',
  'extensions/issues/renderer/pad-wf.ts': 'Issues pad, workflows side: the "…" at the end of a workflow\'s row (Renomear, Duplicar, Apagar through ui.menus.context; a row of a short list, not a bar: a createActionBar per row would put an observer on each).',
  'extensions/issues/renderer/pad-rows.ts':'Issues pad: the "…" at the end of a virtual-list row (opens the issue\'s own menu through ui.menus.context in renderer.ts padMenu, the same rows as the tab\'s ⋯, the right-click and the M key; a createActionBar per row would put a ResizeObserver on each row in view)',
  'extensions/search/renderer/widget.ts':'the "…" of the search box toggles the details of the search: no menu',
  'extensions/boards/renderer/card-acts.ts': 'Boards cards: the "…" of the ONE floating strip of the board, moved into the card in hand (opens the issue\'s own menu through ui.menus.context, the same rows as the right-click and the M key; a createActionBar would put an observer and pins on something that moves from card to card)',
  'extensions/boards/renderer/list-view.ts':'Boards list: the "…" at the end of an issue row (opens the row\'s menu through ui.menus.context in board-pane.openRowMenu, the same as the right-click and the M key; a createActionBar per row would put a ResizeObserver on each row of the list)',
  'app/renderer/pane-tab.ts': 'an accordion bar\'s own "…" (one per tab, shown on hover only in an accordion): opens the pane\'s menu through host.showMenu, the same as the right-click; a bar per tab would put a ResizeObserver on every tab',
}

/**
 * LEFTOVERS: a hand-made "more" button outside the base that is not in the list above (path: how many glyphs). Found by the
 * sweep that wrote this test, reported to the conductor, NOT moved onto the base here. The count only goes down; an entry whose
 * button moved to createActionBar goes off the list. A new file here is a step back.
 */
const LEFTOVERS: Readonly<Record<string, number>> = {
}

const FIX_A = 'draw the menu with showContextMenu (app/renderer/main.ts; extensions: ui.menus.context)'
const FIX_B = 'build the bar with createActionBar (app/renderer/action-bar.ts); its "more" button is the base\'s'
const FIX_C = 'a pin is drawn by the base only: give the bar entries to createActionBar or the pin strip of the menu'

type Hit = { line: number; what: string }
const parse = (src: string, name = 'x.ts'): ts.SourceFile => ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true)
const lineOf = (sf: ts.SourceFile, n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
const isText = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)
const unwrap = (n: ts.Expression): ts.Expression => { while (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) n = n.expression; return n }
/** The callee's last name: `a.b.c(…)` is "c", `f(…)` is "f". */
const calleeName = (c: ts.CallExpression): string => { const f = c.expression; return ts.isPropertyAccessExpression(f) ? f.name.text : ts.isIdentifier(f) ? f.text : '' }
/** The text pieces of a literal or template (the static parts only). */
const pieces = (n: ts.Node): string[] => isText(n) ? [n.text] : ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map(s => s.literal.text)] : []

/** What a literal `n` is doing: the property it is assigned to, or the call and argument index it is given to. */
function usage(n: ts.Node): { prop?: string; call?: ts.CallExpression; arg?: number } {
  let p = n.parent
  let child: ts.Node = n
  while (ts.isParenthesizedExpression(p) || ts.isConditionalExpression(p) || ts.isBinaryExpression(p) && p.operatorToken.kind !== ts.SyntaxKind.EqualsToken || ts.isAsExpression(p)) { child = p; p = p.parent }
  if (ts.isBinaryExpression(p) && p.right === child && ts.isPropertyAccessExpression(p.left)) return { prop: p.left.name.text }
  if (ts.isCallExpression(p)) return { call: p, arg: p.arguments.indexOf(child as ts.Expression) }
  return {}
}

/** Check A: where the source creates a context menu. */
export function menuElements(src: string): Hit[] {
  const sf = parse(src)
  const out: Hit[] = []
  const add = (n: ts.Node, what: string): void => { out.push({ line: lineOf(sf, n), what }) }
  const walk = (n: ts.Node): void => {
    for (const text of pieces(n)) {
      if (/\bid\s*=\s*["']?(?:ctx|app)-menu\b/.test(text)) add(n, 'markup with id="ctx-menu"/"app-menu"')
      if (/\bclass\s*=\s*["'][^"']*\bmenu\b/.test(text)) add(n, 'markup with class="menu"')
    }
    if (isText(n)) {
      const u = usage(n)
      const tokens = n.text.split(/\s+/)
      if ((tokens.includes('ctx-menu') || tokens.includes('app-menu')) && (u.prop === 'id' || u.call && calleeName(u.call) === 'setAttribute' && u.arg === 1 && isText(u.call.arguments[0]!) && (u.call.arguments[0] as ts.StringLiteral).text === 'id')) add(n, `an element with id "${n.text}"`)
      if (tokens.includes('menu')) {
        if (u.prop === 'className') add(n, 'className with the class "menu"')
        else if (u.call && /^(?:add|toggle)$/.test(calleeName(u.call)) && u.call.expression.getText(sf).includes('classList')) add(n, 'classList with the class "menu"')
        else if (u.call && calleeName(u.call) === 'setAttribute' && u.arg === 1 && isText(u.call.arguments[0]!) && (u.call.arguments[0] as ts.StringLiteral).text === 'class') add(n, 'class attribute with "menu"')
        else if (u.call && /^(?:el|make|h|div|createElement)$/.test(calleeName(u.call)) && (u.arg ?? 0) >= 1) add(n, 'an element built with the class "menu"')
      }
      if (n.text === 'menu' && u.call && calleeName(u.call) === 'setAttribute' && u.arg === 1 && isText(u.call.arguments[0]!) && (u.call.arguments[0] as ts.StringLiteral).text === 'role') add(n, 'role="menu"')
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** Check B, the "more" button: the glyph "⋯"/"⋮" as text, or the `dots-three` icon handed to a call (a button builder); not the same icon as the value of a data property. */
export function moreButtons(src: string): Hit[] {
  const sf = parse(src)
  const out: Hit[] = []
  const walk = (n: ts.Node): void => {
    if (isText(n)) {
      if (n.text === '⋯' || n.text === '⋮') out.push({ line: lineOf(sf, n), what: `the "${n.text}" glyph` })
      else if (n.text === 'dots-three' && usage(n).call) out.push({ line: lineOf(sf, n), what: 'the dots-three icon on a button' })
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

const BAR_NAME = /action-?bar/i
/** Check B, the bar itself: an element of class `action-bar`, or a function named like a bar builder that does not call createActionBar. */
export function handMadeBars(src: string): Hit[] {
  const sf = parse(src)
  const out: Hit[] = []
  const callsBase = (n: ts.Node): boolean => { let found = false; const w = (m: ts.Node): void => { if (found) return; if (ts.isCallExpression(m) && /^(?:createActionBar|barIn)$/.test(calleeName(m))) { found = true; return } ts.forEachChild(m, w) }; w(n); return found }
  const walk = (n: ts.Node): void => {
    if (isText(n) && n.text.split(/\s+/).includes('action-bar') && (usage(n).prop === 'className' || usage(n).call && /^(?:el|make|h|div|createElement|add)$/.test(calleeName(usage(n).call!)))) out.push({ line: lineOf(sf, n), what: 'an element with the class "action-bar"' })
    let name: string | undefined, body: ts.Node | undefined
    if (ts.isFunctionDeclaration(n) && n.name) { name = n.name.text; body = n.body }
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const init = unwrap(n.initializer)
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) { name = n.name.text; body = init.body }
    }
    if (name !== undefined && body !== undefined && (BAR_NAME.test(name) || name === 'bar' || name === 'barIn') && !callsBase(body)) out.push({ line: lineOf(sf, n), what: `${name}(): a bar builder that does not call createActionBar` })
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** Check C: where the source imports or calls `pinButton`. */
export function pinButtonUses(src: string): Hit[] {
  const sf = parse(src)
  const out: Hit[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === 'pinButton') out.push({ line: lineOf(sf, n), what: 'imports pinButton' })
    else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'pinButton') out.push({ line: lineOf(sf, n), what: 'calls pinButton' })
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* sources(join(dir, e.name)) }
    else if (e.isFile() && SOURCE.test(e.name) && !NOT_SOURCE.test(e.name)) yield join(dir, e.name)
  }
}
const rel = (file: string): string => relative(ROOT, file).replaceAll('\\', '/')

/** Every renderer source with what `detect` finds in it (path → hits). */
function sweep(detect: (src: string) => Hit[]): { found: Map<string, Hit[]>; read: number } {
  const found = new Map<string, Hit[]>()
  let read = 0
  for (const root of ['app/renderer', 'extensions']) {
    for (const file of sources(join(ROOT, root))) {
      read++
      const hits = detect(readFileSync(file, 'utf8'))
      if (hits.length > 0) found.set(rel(file), hits)
    }
  }
  assert.ok(read > 300, `the search saw the sources (${read} files)`)
  return { found, read }
}
const lines = (found: Map<string, Hit[]>, skip: (f: string) => boolean): string[] =>
  [...found].filter(([f]) => !skip(f)).flatMap(([f, hits]) => hits.map(h => `${f}:${h.line} ${h.what}`))

test('only the base creates a context menu (ctx-menu, app-menu, class menu, role menu)', () => {
  const { found } = sweep(menuElements)
  assert.deepEqual(lines(found, f => f === MENU_BASE), [], `FIX: ${FIX_A}`)
  assert.ok(found.has(MENU_BASE), 'the base still draws the menu (the search is alive)')
})

test('only the base builds an action bar: no own more button, no local bar builder', () => {
  const more = sweep(moreButtons).found
  const allowed = { ...NOT_A_MENU_OR_BAR }
  const fresh = lines(more, f => f === BAR_BASE || f in allowed || f in LEFTOVERS)
  assert.deepEqual(fresh, [], `FIX: ${FIX_B}; if it is not an action menu (a row's own "…", a toggle) list it in NOT_A_MENU_OR_BAR with the reason`)
  assert.deepEqual(Object.keys(allowed).filter(f => !more.has(f)), [], 'an exception with no more button left: take it off NOT_A_MENU_OR_BAR')
  assert.ok(more.has(BAR_BASE), 'the base still draws the more button (the search is alive)')
  const hand = sweep(handMadeBars).found
  assert.deepEqual(lines(hand, f => f === BAR_BASE), [], `FIX: ${FIX_B}`)
})

test('the leftovers (hand-made more buttons the sweep found) only go down', () => {
  const more = sweep(moreButtons).found
  const wrong = Object.entries(LEFTOVERS).filter(([f, n]) => (more.get(f)?.length ?? 0) !== n).map(([f, n]) => `${f}: ${more.get(f)?.length ?? 0} found, ${n} listed`)
  assert.deepEqual(wrong, [], 'LEFTOVERS is the count of what is still hand-made: move the button onto createActionBar and take it off (or lower) the list')
})

test('only the base uses pinButton', () => {
  const { found } = sweep(pinButtonUses)
  assert.deepEqual(lines(found, f => f in PIN_USERS), [], `FIX: ${FIX_C}`)
  assert.deepEqual(Object.keys(PIN_USERS).filter(f => !found.has(f)), [], 'a base file that no longer uses pinButton: take it off PIN_USERS')
})

test('the search sees a hand-made menu, and not a word that only looks like one', () => {
  for (const bad of [
    "menu.id = 'ctx-menu'", "el.id = 'app-menu'", "n.setAttribute('id', 'ctx-menu')", "menu.className = 'menu'", "menu.className = 'menu big'", "u.classList.add('menu')",
    "const u = el('ul', 'menu')", "document.createElement('ul'); ul.setAttribute('role', 'menu')", 'h.innerHTML = `<ul id="ctx-menu"></ul>`', "root.innerHTML = '<div class=\"x menu\"></div>'",
    "u.setAttribute('class', 'menu')", "menu.id = cond ? 'ctx-menu' : 'x'",
  ]) assert.notDeepEqual(menuElements(bad), [], bad)
  for (const good of [
    "// menu.id = 'ctx-menu'", "const s = \"menu.className = 'menu'\"", "document.getElementById('ctx-menu')?.remove()", "document.querySelector('#app-menu li')", "t.closest('#ctx-menu, #peek')",
    "b.className = 'peek-menu ib'", "el('button', 'wb-menu-btn')", "u.className = 'submenu'", "x.setAttribute('role', 'menuitem')", "const label = 'menu'",
  ]) assert.deepEqual(menuElements(good), [], good)
})

test('the search sees a hand-made bar or more button, and not what only looks like one', () => {
  for (const bad of ["b.textContent = '⋯'", "const m = '⋮'", "more.append(icon('dots-three'))", "iconButton('ic more', 'dots-three', 'Mais')", "this.actionBtn('x', 'Mais', 'dots-three', () => {})"]) assert.notDeepEqual(moreButtons(bad), [], bad)
  for (const good of ["// b.textContent = '⋯'", "const t = { icon: 'dots-three' }", "const t = 'a ⋯ b'", "{ id: 'more', icon: 'dots-three', tip: 'x' }", "open.append(icon('folder-open'))"]) assert.deepEqual(moreButtons(good), [], good)
  for (const bad of [
    "function actionBar() { return document.createElement('div') }", "const buildActionBar = () => el('div')", "bar.className = 'action-bar'", "const bar = (t: string) => { const d = el('div'); return d }",
    "function barIn(root: HTMLElement) { root.append(el('span')) }",
  ]) assert.notDeepEqual(handMadeBars(bad), [], bad)
  for (const good of [
    'function actionBar(p) { return createActionBar({ entries }) .element }', 'const bar = (t: string) => createActionBar({ label: t })', "// bar.className = 'action-bar'", 'function setupToolbarOverflow() {}',
    'function createFilterBar() {}', "const x = el('div', 'bar')",
  ]) assert.deepEqual(handMadeBars(good), [], good)
})

test('the search sees a pinButton use, and not a word that only looks like one', () => {
  for (const bad of ["import { pinButton } from './pin-button.ts'", "import { pinButton as pin } from '../x/pin-button.ts'", "const b = pinButton({ label: 'a' }, () => {})"]) assert.notDeepEqual(pinButtonUses(bad), [], bad)
  for (const good of ["import { hasPinIcon } from './pin-button.ts'", '// pinButton({})', "const s = 'pinButton'", 'const pinButtons = []']) assert.deepEqual(pinButtonUses(good), [], good)
})
