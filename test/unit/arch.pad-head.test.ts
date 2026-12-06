// Ratchet: every pad wears the core's title bar (app/renderer/sidebars.ts buildWrapper: .pad-card > .pad-head, and for a
// pad that holds panes the frame's tab strip in pad mode, tab-strip.ts .pad-head.pad-tabs). No pad draws its own. The checks:
//   A. nobody declares or handles `absorbsHeader` (the old way for a view to draw the pad's header itself), in the core,
//      in the extensions or in the e2e fixtures;
//   B. the pad contract (PadContribution, PadDescriptor) has no option about the header;
//   C. no extension names the core's pad chrome (its classes), in code or in CSS, so none draws, restyles or reaches into it;
//   D. the core keeps no trace of the absorbed header (`.absorbed`, `.menu-hosted`, `.pad-float`).
// The code is read with TypeScript's parser (comments never count), the CSS with esbuild's (comments dropped).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import ts from 'typescript'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const FIXTURES = 'test/e2e/fixtures'
const SKIP = new Set(['node_modules', 'dist', 'dist-bench', 'vendor'])

/** The classes of the core's pad chrome: the card, its title bar and what is in it, and the states the core puts on it. */
const CHROME = ['pad-card', 'pad-head', 'pad-title', 'pad-context', 'pad-desk', 'pad-tabs', 'pad-more', 'pad-close', 'pad-float', 'absorbed', 'menu-hosted', 'tabs-hosted']
/** The classes of the retired absorbed header: the core must not draw or style them any more. */
const RETIRED = ['absorbed', 'menu-hosted', 'pad-float']
const RETIRED_PROP = 'absorbsHeader'

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) walk(rel, out)
    else out.push(rel)
  }
  return out
}

const isCode = (f: string): boolean => /\.(ts|tsx|mts|js|mjs)$/.test(f) && !f.endsWith('.d.ts')
const isCss = (f: string): boolean => f.endsWith('.css')

function sourceOf(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/** Every identifier and every string (literal, template piece) of the code, comments left out. */
function words(file: string, text: string): { names: string[]; strings: string[] } {
  const names: string[] = []
  const strings: string[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) names.push(n.text)
    else if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) strings.push(n.text)
    ts.forEachChild(n, visit)
  }
  visit(sourceOf(file, text))
  return { names, strings }
}

/** The class tokens of `list` a string names, as a class (`pad-head`) or in a selector (`.pad-head`), never inside a longer name. */
function classTokens(s: string, list: readonly string[]): string[] {
  return list.filter(k => new RegExp(`(^|[^\\w-])${k}([^\\w-]|$)`).test(s))
}

/** The classes of `list` a stylesheet's selectors name (comments dropped by esbuild). */
function cssClasses(file: string, text: string, list: readonly string[]): string[] {
  const code = transformSync(text, { loader: 'css', sourcefile: file }).code
  return list.filter(k => new RegExp(`\\.${k}(?![\\w-])`).test(code))
}

/** Findings of check A on one code file. */
export function declaresRetired(file: string, text: string): boolean {
  const { names, strings } = words(file, text)
  return names.includes(RETIRED_PROP) || strings.some(s => s === RETIRED_PROP)
}

/** Findings of check C on one extension file. */
export function namesChrome(file: string, text: string): string[] {
  if (isCss(file)) return cssClasses(file, text, CHROME)
  return [...new Set(words(file, text).strings.flatMap(s => classTokens(s, CHROME)))]
}

/** Findings of check D on one core file. */
export function keepsRetired(file: string, text: string): string[] {
  if (isCss(file)) return cssClasses(file, text, RETIRED)
  return [...new Set(words(file, text).strings.flatMap(s => classTokens(s, RETIRED)))]
}

const read = (f: string): string => readFileSync(join(ROOT, f), 'utf8')
const coreFiles = walk('app').filter(f => isCode(f) || isCss(f))
const extFiles = [...walk('extensions'), ...walk(FIXTURES)].filter(f => isCode(f) || isCss(f))

test('the checks catch what they must and accept what they must', () => {
  assert.equal(declaresRetired('x.ts', 'export const pad = { id: "a.b", absorbsHeader: true }'), true)
  assert.equal(declaresRetired('x.ts', 'interface P { absorbsHeader?: boolean }'), true)
  assert.equal(declaresRetired('x.ts', 'if (pad.absorbsHeader) go()'), true)
  assert.equal(declaresRetired('x.ts', 'const k = "absorbsHeader"'), true)
  assert.equal(declaresRetired('x.ts', '// absorbsHeader was retired\nconst a = 1'), false)
  assert.deepEqual(namesChrome('x.ts', 'el.className = "pad-head"'), ['pad-head'])
  assert.deepEqual(namesChrome('x.ts', 'root.querySelector(".pad-card > .pad-title")'), ['pad-card', 'pad-title'])
  assert.deepEqual(namesChrome('x.ts', 'el("h4", "br-pad-head", t); el("span", "br-pad-title")'), [])
  assert.deepEqual(namesChrome('x.ts', 'const t = `x ${a} pad-more`'), ['pad-more'])
  assert.deepEqual(namesChrome('x.css', '/* the core draws .pad-card */ .ex-list { color: red }'), [])
  assert.deepEqual(namesChrome('x.css', '.ex-pane .pad-head { height: 40px }'), ['pad-head'])
  assert.deepEqual(namesChrome('x.css', '.br-pad-head { margin: 0 }'), [])
  assert.deepEqual(keepsRetired('x.css', '.pad.absorbed .pad-body { padding: 0 }'), ['absorbed'])
  assert.deepEqual(keepsRetired('x.css', '.pad-float-sash { width: 6px }'), [])
  assert.deepEqual(keepsRetired('x.ts', 'float.className = "pad-float"'), ['pad-float'])
  assert.deepEqual(keepsRetired('x.ts', 'el.className = "pad-float-sash"'), [])
})

test('A: nobody declares or handles absorbsHeader', () => {
  const found = [...coreFiles, ...extFiles].filter(isCode).filter(f => declaresRetired(f, read(f)))
  assert.deepEqual(found, [], `every pad wears the core's title bar; drop \`${RETIRED_PROP}\` from: ${found.join(', ')}`)
})

test('B: the pad contract has no option about the header', () => {
  const contracts: Array<[string, string]> = [['extensions/types.ts', 'PadContribution'], ['app/renderer/sidebar-rules.ts', 'PadDescriptor']]
  for (const [file, name] of contracts) {
    const sf = sourceOf(file, read(file))
    let members: string[] | undefined
    const visit = (n: ts.Node): void => {
      if (ts.isInterfaceDeclaration(n) && n.name.text === name) members = n.members.map(m => (m.name && ts.isIdentifier(m.name) ? m.name.text : ''))
      ts.forEachChild(n, visit)
    }
    visit(sf)
    assert.ok(members, `${relative(ROOT, join(ROOT, file))}: interface ${name} not found`)
    const header = members.filter(m => /header|chrome|titlebar/i.test(m))
    assert.deepEqual(header, [], `${name} (${file}): the core draws every pad's title bar; a view says what goes in it (title, context, menu), not how it looks`)
  }
})

test('C: no extension names the core pad chrome', () => {
  const found = extFiles.map(f => [f, namesChrome(f, read(f))] as const).filter(([, ks]) => ks.length > 0).map(([f, ks]) => `${f}: ${ks.join(', ')}`)
  assert.deepEqual(found, [], 'the pad title bar is the core\'s (setContext, menu() and menuChanged fill it); an extension neither draws nor styles it')
})

test('D: the core keeps no trace of the absorbed header', () => {
  const found = coreFiles.map(f => [f, keepsRetired(f, read(f))] as const).filter(([, ks]) => ks.length > 0).map(([f, ks]) => `${f}: ${ks.join(', ')}`)
  assert.deepEqual(found, [], 'the absorbed header is retired')
})
