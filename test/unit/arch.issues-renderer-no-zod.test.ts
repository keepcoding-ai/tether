// The issues screen's renderer must not load zod: every file reachable at run time from extensions/issues/renderer/** (type-only
// imports do not count, they are erased) must be free of a run-time import of zod. A file that does, even far down a chain, fails
// here with the chain, so the daemon-only code (schema.ts) cannot leak into the window.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const RENDERER = join(ROOT, 'extensions', 'issues', 'renderer')

/** The run-time module specifiers of a source: `import type`, all-type named imports and `export type` are erased. */
export function runtimeSpecifiers(text: string): string[] {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const c = node.importClause
      const erased = c && (c.isTypeOnly || (!c.name && c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)))
      if (!erased) out.push(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      out.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      out.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

const sourcesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourcesUnder(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [join(dir, e.name)] : []))

const resolveRelative = (from: string, spec: string): string | undefined => {
  const base = resolve(dirname(from), spec)
  return [base, base.replace(/\.js$/, '.ts'), `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((p) => /\.tsx?$/.test(p) && existsSync(p))
}

/** The chain to the first run-time zod import reachable from the entries, or undefined. */
export function zodChain(entries: readonly string[], read: (path: string) => string = (p) => readFileSync(p, 'utf8')): string[] | undefined {
  const seen = new Set<string>()
  const walk = (file: string, chain: string[]): string[] | undefined => {
    if (seen.has(file)) return undefined
    seen.add(file)
    for (const spec of runtimeSpecifiers(read(file))) {
      if (spec === 'zod' || spec.startsWith('zod/')) return [...chain, file, spec]
      if (!spec.startsWith('.')) continue
      const next = resolveRelative(file, spec)
      const found = next && walk(next, [...chain, file])
      if (found) return found
    }
    return undefined
  }
  for (const e of entries) { const found = walk(e, []); if (found) return found }
  return undefined
}

test('nothing reachable at run time from the issues renderer imports zod', () => {
  const chain = zodChain(sourcesUnder(RENDERER))
  assert.equal(chain, undefined, `zod reached: ${chain?.map((p) => (p.startsWith(ROOT) ? relative(ROOT, p) : p)).join(' -> ')}`)
})

test('the check sees a chain and ignores type-only imports (examples)', () => {
  assert.deepEqual(runtimeSpecifiers("import type { A } from './a.ts'\nimport { type B } from './b.ts'\nimport { C } from './c.ts'\nexport * from './d.ts'\nexport type { E } from './e.ts'"), ['./c.ts', './d.ts'])
  assert.deepEqual(runtimeSpecifiers("import { z } from 'zod'"), ['zod'])
})
