// Ratchet: the tether has one select, app/renderer/select-button.ts. No source of the app's pages, of an extension or of the
// remote web may make a system <select>: not by createElement, not by an `el('select')` helper, not in HTML (a file or a
// string), and none may be typed as one. Comments are left out of the search; third-party bundles (vendor) and builds too.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const ROOTS = ['app', 'extensions', join('remote', 'web')]
const SKIP = new Set(['node_modules', 'dist', 'dist-bench', 'vendor'])
const SOURCE = /\.(ts|mts|js|mjs|cjs|html)$/

/** Files that may hold a system select ("path with /": the reason). */
const EXCEPTIONS: Readonly<Record<string, string>> = {}

const NATIVE: readonly (readonly [RegExp, string])[] = [
  [/<select(?=[\s>/]|$)/im, 'a <select> in HTML'],
  [/\bcreateElement\w*\s*(?:<[^>()]*>)?\(\s*(?:['"][^'"]*['"]\s*,\s*)?['"`]select['"`]/i, "createElement('select')"],
  [/(?<![\w.])(?:el|h|node|tag|make|elem)\s*(?:<[^>()]*>)?\(\s*['"`]select['"`]/, "an element helper called with 'select'"],
  [/\bHTMLSelectElement\b/, 'HTMLSelectElement'],
  [/\bnew\s+Option\s*\(/, 'new Option()'],
]

const withoutComments = (src: string): string =>
  src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/[^\n]*/g, '$1')

const nativeSelects = (src: string): string[] => {
  const code = withoutComments(src)
  return NATIVE.filter(([re]) => re.test(code)).map(([, what]) => what)
}

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* sources(join(dir, e.name)) }
    else if (e.isFile() && SOURCE.test(e.name)) yield join(dir, e.name)
  }
}

test('no system <select> outside the exceptions: createSelect (app/renderer/select-button.ts) is the one select', () => {
  const found = new Map<string, string[]>()
  let read = 0
  for (const root of ROOTS) {
    for (const file of sources(join(ROOT, root))) {
      read++
      const hits = nativeSelects(readFileSync(file, 'utf8'))
      if (hits.length > 0) found.set(relative(ROOT, file).replaceAll('\\', '/'), hits)
    }
  }
  assert.ok(read > 300, `the search saw the sources (${read} files)`)
  const fresh = [...found].filter(([file]) => !(file in EXCEPTIONS)).map(([file, hits]) => `${file}: ${hits.join(', ')}`)
  assert.deepEqual(fresh, [], 'use createSelect of app/renderer/select-button.ts')
  assert.deepEqual(Object.keys(EXCEPTIONS).filter(f => !found.has(f)), [], 'an exception with no select left: take it off the list')
})

test('the search sees every way of making one, and not a word that only looks like it', () => {
  for (const bad of [
    "const s = document.createElement('select')", 'x = createElement("select")', "document.createElementNS('http://www.w3.org/1999/xhtml', 'select')",
    "const s = el('select', 'ef-sel')", "const s = el<'select'>('select')", 'box.innerHTML = `<label><select class="x"><option>1</option></select></label>`',
    '<select\n  id="a">', "q<HTMLSelectElement>('.a')", "s.append(new Option('a', 'b'))",
  ]) assert.notDeepEqual(nativeSelects(bad), [], bad)
  for (const good of [
    "ui.test.expose('select', fn)", "const mode: 'radio' | 'select' = 'select'", 'pane.select(id)', 'createSelect({ rows })',
    "// replaces document.createElement('select')", '/* the old <select> */ const a = 1', '<!-- <select> -->', "host.panel('select')",
  ]) assert.deepEqual(nativeSelects(good), [], good)
})
