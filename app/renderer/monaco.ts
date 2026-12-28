// Monaco (the VS Code editor) for the note tab, bundled by esbuild and served offline (app/build.mjs):
//   - the editor API plus the features a markdown note uses (multi-cursor and column selection, line
//     operations, find/replace with regex, folding, minimap, smart select, cursor undo, links, sticky scroll…);
//     suggest is in for the JSON language service (settings.json completion; the note editor keeps it off for the other
//     languages); the other language-server features (rename, code lens, parameter hints…) stay out, as does Monaco's
//     own F1 palette: the app's palette (Ctrl+Shift+P) lists the editor's actions when a note has the focus;
//   - the JSON language service (validation + completion against the settings.json schema), worker app/dist/json.worker.js;
//   - the markdown language definition (Monarch tokenizer: headings, emphasis, code, links), plus the Monarch
//     grammars of the common file types Quick Open opens (ts/js/json/css/html/yaml/ps1/sh/py/ini/xml/bat);
//   - the editor web worker (word-based features, link detection, diff) as app/dist/editor.worker.js;
//   - two themes built from the app's own tokens (styles.css), redefined on every scheme switch.
// monaco-editor's package exports map `monaco-editor/<path>.js` to `esm/vs/<path>.js`.
import * as monaco from 'monaco-editor/editor.js'
import 'monaco-editor/features/codeEditor/register.js'
import 'monaco-editor/features/codicon/register.js'
import 'monaco-editor/features/anchorSelect/register.js'
import 'monaco-editor/features/bracketMatching/register.js'
import 'monaco-editor/features/caretOperations/register.js'
import 'monaco-editor/features/clipboard/register.js'
import 'monaco-editor/features/comment/register.js'
import 'monaco-editor/features/contextmenu/register.js'
import 'monaco-editor/features/cursorUndo/register.js'
import 'monaco-editor/features/dnd/register.js'
import 'monaco-editor/features/find/register.js'
import 'monaco-editor/features/folding/register.js'
import 'monaco-editor/features/gotoLine/register.js'
import 'monaco-editor/features/hover/register.js'
import 'monaco-editor/features/indentation/register.js'
import 'monaco-editor/features/inPlaceReplace/register.js'
import 'monaco-editor/features/lineSelection/register.js'
import 'monaco-editor/features/linesOperations/register.js'
import 'monaco-editor/features/links/register.js'
import 'monaco-editor/features/longLinesHelper/register.js'
import 'monaco-editor/features/middleScroll/register.js'
import 'monaco-editor/features/multicursor/register.js'
import 'monaco-editor/features/placeholderText/register.js'
import 'monaco-editor/features/readOnlyMessage/register.js'
import 'monaco-editor/features/sectionHeaders/register.js'
import 'monaco-editor/features/smartSelect/register.js'
import 'monaco-editor/features/snippet/register.js'
import 'monaco-editor/features/stickyScroll/register.js'
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js'
// vs/language/json pulls in Monaco's other editor contributions (codelens, drop/paste…); these register the services they ask for.
import 'monaco-editor/editor/contrib/codelens/browser/codeLensCache.js'
import 'monaco-editor/editor/common/services/treeViewsDndService.js'
import 'monaco-editor/features/toggleTabFocusMode/register.js'
import 'monaco-editor/features/tokenization/register.js'
import 'monaco-editor/features/unicodeHighlighter/register.js'
import 'monaco-editor/features/unusualLineTerminators/register.js'
import 'monaco-editor/features/wordHighlighter/register.js'
import 'monaco-editor/features/wordOperations/register.js'
import 'monaco-editor/features/wordPartOperations/register.js'
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'
import 'monaco-editor/languages/definitions/powershell/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/ini/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/bat/register.js'
import { jsonDefaults } from 'monaco-editor/language/json/monaco.contribution.js'
import { SETTINGS_SCHEMA_URI } from '../shared/settings-schema.ts'
import type { ColorScheme } from '../shared/theme.ts'

export { monaco }
export type Editor = monaco.editor.IStandaloneCodeEditor
export type ViewState = monaco.editor.ICodeEditorViewState

// The worker is a sibling of the renderer bundle (app/dist/editor.worker.js, classic script). Same origin
// (file:), so the page's CSP (default-src 'self') admits it; Monaco falls back to the main thread if it fails.
;(globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker: (_id: string, label: string) => new Worker(new URL(label === 'json' ? './json.worker.js' : './editor.worker.js', import.meta.url)),
}

// Files opened by Quick Open get the language of their extension (Monaco picks it from the model's URI). The other
// languages are Monarch tokenizers only (colouring, brackets, comments). JSON is Monaco's language service
// (vs/language/json: tokens, comments/brackets configuration, validation, completion; its worker is
// app/dist/json.worker.js), which registers the `json` id itself; the extra extensions below are additive.
monaco.languages.register({ id: 'json', extensions: ['.jsonc', '.json5', '.code-workspace'], filenames: ['.prettierrc'] })

/**
 * Hands the JSON language service the schema of the user's settings.json (app/shared/settings-schema.ts): that file alone
 * (fileMatch is its URI) gets validation, completion and hovers; other .json files stay plain. Comments are allowed and
 * trailing commas ignored, the settings-file behaviour of VS Code (the readers parse with jsonc-parser). Called again
 * whenever the registry changes.
 */
export function setSettingsSchema(filePath: string, schema: object): void {
  jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: 'ignore',
    schemaValidation: 'error',
    schemas: [{ uri: SETTINGS_SCHEMA_URI, fileMatch: [monaco.Uri.file(filePath).toString(true)], schema }],
  })
}

/**
 * Monaco caches the width of a character per font key. An editor created before its web font loaded cached the
 * fallback font's widths, so the caret (placed by those widths) drifts right of the painted text as the line grows.
 * Dropping the cache makes every editor measure the font that is rendered now.
 */
export function remeasureEditorFonts(): void {
  monaco.editor.remeasureFonts()
}

export const THEME_NAME: Record<ColorScheme, string> = { light: 'tether-light', dark: 'tether-dark' }

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` → `#rrggbb[aa]` (Monaco wants hex); anything else → undefined. */
export function cssColorToHex(value: string): string | undefined {
  const v = value.trim()
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) return v.toLowerCase()
  if (/^#[0-9a-f]{3,4}$/i.test(v)) return `#${[...v.slice(1)].map(c => c + c).join('')}`.toLowerCase()
  const m = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(v)
  if (!m) return undefined
  const hex = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  let out = `#${hex(Number(m[1]))}${hex(Number(m[2]))}${hex(Number(m[3]))}`
  if (m[4] !== undefined) {
    const a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4])
    out += hex(a * 255)
  }
  return out
}

/** The app's tokens the editor theme is painted with (styles.css), read from the document. */
export function readTokens(el: Element = document.documentElement): Record<string, string> {
  const style = getComputedStyle(el)
  const out: Record<string, string> = {}
  for (const name of ['--bg', '--bg-2', '--bg-3', '--bg-hover', '--fg', '--fg-dim', '--accent', '--border', '--frame-bg', '--frame-border', '--err', '--warn']) {
    const hex = cssColorToHex(style.getPropertyValue(name))
    if (hex) out[name] = hex
  }
  return out
}

/** With-alpha variant of a 6-digit hex. */
function alpha(hex: string, a: number): string {
  return `${hex.slice(0, 7)}${Math.round(a * 255).toString(16).padStart(2, '0')}`
}

/**
 * (Re)defines the theme of a scheme from the tokens painted right now: the editor sits inside a frame card, so
 * its background is the frame's; selection, cursor and widgets follow the accent; line numbers the dim text.
 */
export function defineTheme(scheme: ColorScheme, tokens: Record<string, string> = readTokens()): string {
  const name = THEME_NAME[scheme]
  const bg = tokens['--frame-bg'] ?? (scheme === 'dark' ? '#1e1e23' : '#fbfbfd')
  const fg = tokens['--fg'] ?? (scheme === 'dark' ? '#d8d8dc' : '#24292f')
  const dim = tokens['--fg-dim'] ?? (scheme === 'dark' ? '#9a9aa3' : '#5f6368')
  const accent = tokens['--accent'] ?? (scheme === 'dark' ? '#6aa6ff' : '#1f6fe0')
  const widget = tokens['--bg-2'] ?? bg
  const border = tokens['--border'] ?? dim
  monaco.editor.defineTheme(name, {
    base: scheme === 'dark' ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': bg,
      'editor.foreground': fg,
      'editorLineNumber.foreground': alpha(dim, 0.7),
      'editorLineNumber.activeForeground': fg,
      'editorCursor.foreground': accent,
      'editor.selectionBackground': alpha(accent, scheme === 'dark' ? 0.35 : 0.25),
      'editor.inactiveSelectionBackground': alpha(accent, 0.15),
      'editor.selectionHighlightBackground': alpha(accent, 0.18),
      'editor.wordHighlightBackground': alpha(accent, 0.15),
      'editor.findMatchBackground': alpha(accent, 0.45),
      'editor.findMatchHighlightBackground': alpha(accent, 0.22),
      'editor.lineHighlightBackground': alpha(fg, 0.04),
      'editor.lineHighlightBorder': '#00000000',
      'editorIndentGuide.background1': alpha(dim, 0.2),
      'editorIndentGuide.activeBackground1': alpha(dim, 0.45),
      'editorWhitespace.foreground': alpha(dim, 0.3),
      'editorGutter.background': bg,
      'editorWidget.background': widget,
      'editorWidget.border': border,
      'editorWidget.foreground': fg,
      'editorSuggestWidget.background': widget,
      'editorHoverWidget.background': widget,
      'editorHoverWidget.border': border,
      'menu.background': widget,
      'menu.foreground': fg,
      'menu.selectionBackground': alpha(accent, scheme === 'dark' ? 0.35 : 0.22),
      'menu.selectionForeground': fg,
      'menu.separatorBackground': border,
      'menu.border': border,
      'widget.shadow': alpha('#000000', scheme === 'dark' ? 0.5 : 0.18),
      'editorSuggestWidget.border': border,
      'editorSuggestWidget.foreground': fg,
      'editorSuggestWidget.selectedBackground': alpha(accent, 0.3),
      'editorHoverWidget.foreground': fg,
      'input.background': tokens['--bg'] ?? widget,
      'input.foreground': fg,
      'input.border': border,
      'focusBorder': accent,
      'scrollbarSlider.background': alpha(dim, 0.25),
      'scrollbarSlider.hoverBackground': alpha(dim, 0.4),
      'scrollbarSlider.activeBackground': alpha(dim, 0.55),
      'scrollbar.shadow': '#00000000',
      'minimap.background': bg,
      'minimap.selectionHighlight': alpha(accent, 0.6),
      'editorOverviewRuler.border': '#00000000',
      'editorBracketMatch.background': alpha(accent, 0.2),
      'editorBracketMatch.border': alpha(accent, 0.6),
      'editorStickyScroll.background': bg,
      'editorStickyScroll.shadow': alpha(fg, 0.12),
      'list.hoverBackground': tokens['--bg-hover'] ?? alpha(fg, 0.08),
      'list.activeSelectionBackground': alpha(accent, 0.3),
      'list.focusBackground': alpha(accent, 0.3),
      'button.background': accent,
      'badge.background': alpha(accent, 0.3),
      'badge.foreground': fg,
      'errorForeground': tokens['--err'] ?? '#ef6a6a',
      'editorError.foreground': tokens['--err'] ?? '#ef6a6a',
      'editorWarning.foreground': tokens['--warn'] ?? '#e6b450',
    },
  })
  return name
}

let themeProbe: HTMLElement | undefined
// Only what the context menu and the widgets hung from <body> paint with. Mirroring every variable Monaco defines (~2000)
// puts them all inline on :root, and a theme switch then stalls rendering for seconds.
const MIRRORED_VSCODE_VAR = /^--vscode-(menu|widget|foreground|focusBorder|descriptionForeground|disabledForeground|editorWidget|editorSuggestWidget|editorHoverWidget|list-(hover|active|focus)|keybindingLabel|font)/

/**
 * Monaco scopes its theme variables (`--vscode-*`) to `.monaco-editor`, but with `fixedOverflowWidgets` its
 * context menu lives in a shadow root hung from <body>, outside any editor: every variable is unset there and the
 * menu paints transparent. This copies the current ones onto :root, from a hidden `.monaco-component` probe (which
 * the same rule covers). Call it after every `monaco.editor.setTheme`.
 */
export function mirrorThemeVars(): void {
  if (!themeProbe) {
    themeProbe = document.createElement('div')
    themeProbe.className = 'monaco-component'
    themeProbe.hidden = true
    document.body.appendChild(themeProbe)
  }
  const style = getComputedStyle(themeProbe)
  const root = document.documentElement.style
  // All read before any is written: a write on :root makes the next read restyle the whole window.
  const mirrored = Array.from(style).filter(name => MIRRORED_VSCODE_VAR.test(name)).map(name => [name, style.getPropertyValue(name)] as const)
  for (const [name, value] of mirrored) if (root.getPropertyValue(name) !== value) root.setProperty(name, value)
}

// ---------- colouring code for the markdown preview ----------

/** Monaco's language id for the name a fenced block gives (`ts`, `typescript`, `sh`, `yml`, an extension…), or undefined for one Monaco has no grammar of. */
export function languageIdFor(name: string): string | undefined {
  const key = name.trim().toLowerCase().replace(/^\./, '')
  if (key === '') return undefined
  for (const l of monaco.languages.getLanguages()) {
    if (l.id === key || l.aliases?.some(a => a.toLowerCase() === key) || l.extensions?.some(e => e.toLowerCase() === `.${key}`)) return l.id
  }
  return undefined
}

/**
 * `code` coloured with the editor's own tokenizer and theme: the inner HTML of a `<code>` (spans with `mtkN` classes,
 * newlines as newlines), or undefined when the language is unknown or plain. The classes need `tokenColorsCss()`.
 */
export async function colorizeCode(code: string, lang: string): Promise<string | undefined> {
  const id = languageIdFor(lang)
  if (!id || id === 'plaintext') return undefined
  const html = await monaco.editor.colorize(code, id, { tabSize: 4 })
  // Monaco writes spaces as &nbsp; (for its own line boxes); in a <pre> plain spaces keep the text copyable.
  return html.replace(/<br\s*\/?>/g, '\n').replace(/&nbsp;/g, ' ')
}

const tokenizerReady = new Map<string, Promise<void>>()
const TOKENIZER_PROBE = 'a = "b" 1 # c // d <e>'
/**
 * Resolves once language `id` has a tokenizer. Monarch grammars load when asked, but a language service (JSON) only
 * registers its tokenizer when its language is first met, which a model of it causes, and asynchronously: colorize
 * alone would paint such code plain. Waits at most about a second, once per language.
 */
function tokenizerOf(id: string): Promise<void> {
  let ready = tokenizerReady.get(id)
  if (!ready) {
    monaco.editor.createModel('', id).dispose()
    const has = (): boolean => monaco.editor.tokenize(TOKENIZER_PROBE, id).some(line => line.some(t => t.type !== ''))
    ready = (async () => {
      for (let i = 0; i < 50 && !has(); i++) await new Promise(r => setTimeout(r, 20))
    })()
    tokenizerReady.set(id, ready)
  }
  return ready
}

/**
 * `code` coloured with the editor's own tokenizer and theme as runs of text per line (class `mtkN…`), or undefined when
 * the language is unknown or plain. The classes are painted by Monaco's own stylesheet, in the theme in force (see
 * applySchemeTheme). Tabs go in as single spaces, so each run spells its piece of the code exactly.
 */
export async function colorizeSpans(code: string, lang: string): Promise<{ text: string; cls: string }[][] | undefined> {
  const id = languageIdFor(lang)
  if (!id || id === 'plaintext') return undefined
  await tokenizerOf(id)
  const html = await monaco.editor.colorize(code.replace(/\t/g, ' '), id, { tabSize: 1 })
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  const lines: { text: string; cls: string }[][] = [[]]
  const walk = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (!(child instanceof HTMLElement)) continue
      if (child.tagName === 'BR') lines.push([])
      else if (/(^|\s)mtk\d/.test(child.className) && child.childElementCount === 0) {
        lines[lines.length - 1]!.push({ text: (child.textContent ?? '').replace(/ /g, ' '), cls: child.className })
      } else walk(child)
    }
  }
  walk(tpl.content)
  return lines
}

let schemeTheme: ColorScheme | undefined
/**
 * Makes the theme of `scheme` Monaco's global one (the `mtkN` classes of colorizeSpans name its colours); true when
 * it changed. A Monaco editor created later sets the same theme again.
 */
export function applySchemeTheme(scheme: ColorScheme): boolean {
  if (schemeTheme === scheme) return false
  schemeTheme = scheme
  monaco.editor.setTheme(defineTheme(scheme))
  return true
}

/** Calls `fn` after each switch of the app's colour scheme (the `data-theme` of the document root). */
export function watchSchemeSwitch(fn: () => void): { dispose(): void } {
  const watch = new MutationObserver(fn)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return { dispose: () => watch.disconnect() }
}

/** The stylesheet rules that give the `mtkN` classes their colours in the theme in force (Monaco writes them into the page's styles). */
export function tokenColorsCss(): string {
  const out: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try { rules = sheet.cssRules } catch { continue }
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule && /(^|\s)\.mtk[a-z0-9]*\s*$/i.test(rule.selectorText)) out.push(`${rule.selectorText.replace(/^.*\s(?=\.mtk)/, '')}{${rule.style.cssText}}`)
    }
  }
  return out.join('\n')
}
