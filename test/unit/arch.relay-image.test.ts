// Arch: every module the relay loads at run time must be inside its Docker image. The image takes only what the final
// stage of remote/relay/Dockerfile copies, minus what Dockerfile.dockerignore leaves out of the build context, so one
// import that reaches outside makes the container die on start (ERR_MODULE_NOT_FOUND) while the checkout works.
// The walk follows what Node loads: each file has its types stripped the way Node strips them (`import type` disappears,
// `import { type A } from 'x'` still loads x) and is then parsed, so comments and strings never count as imports.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, join, posix, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ENTRY = 'remote/relay/src/main.ts'

/** Source of a file by its path from the repository root; undefined when there is no such file. */
type Read = (path: string) => string | undefined

const fromDisk: Read = (path) => {
  const file = join(ROOT, path)
  return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : undefined
}

function specifiersOf(path: string, source: string): string[] {
  const js = stripTypeScriptTypes(source)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      assert.ok(ts.isStringLiteral(node.moduleSpecifier), `${path}: import form not understood`)
      found.push(node.moduleSpecifier.text)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0]
      assert.ok(arg && ts.isStringLiteralLike(arg), `${path}: dynamic import without a literal specifier cannot be checked`)
      found.push(arg.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('module.js', js, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS))
  return found
}

/** Offences of the run-time graph of `entry`; each one ends with the chain of imports that led to it. */
function offences(entry: string, read: Read, inImage: (path: string) => boolean, dependencies: ReadonlySet<string>): string[] {
  const out: string[] = []
  const chains = new Map<string, string[]>([[entry, [entry]]])
  // A Map visits the entries added while it is being iterated: breadth first, so each chain is a shortest one.
  for (const [path, chain] of chains) {
    const via = (last: string): string => [...chain, last].join(' -> ')
    if (!inImage(path)) out.push(`${path} is not in the image: ${chain.join(' -> ')}`)
    const source = read(path)
    if (source === undefined) { out.push(`${path} does not exist: ${chain.join(' -> ')}`); continue }
    for (const spec of specifiersOf(path, source)) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = posix.join(posix.dirname(path), spec)
        if (!chains.has(target)) chains.set(target, [...chain, target])
      } else if (!spec.startsWith('node:')) {
        const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')
        if (!dependencies.has(name)) out.push(`${spec} is not a dependency of the relay: ${via(spec)}`)
      }
    }
  }
  return out
}

const linesOf = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'))

const isPlainPath = (p: string): boolean => /^[\w.-]+(\/[\w.-]+)*$/.test(p)

/** Build-context paths the final stage copies, each to the same place under its WORKDIR (the layout imports rely on). */
function copiedPaths(dockerfile: string): string[] {
  const lines = linesOf(dockerfile)
  const stage = lines.slice(lines.findLastIndex((l) => /^FROM\s/i.test(l)))
  const out: string[] = []
  for (const line of stage) {
    assert.ok(!/^ADD\s/i.test(line), `Dockerfile form not understood: ${line}`)
    if (!/^COPY\s/i.test(line)) continue
    const args = line.split(/\s+/).slice(1)
    if (args[0]?.startsWith('--from=')) continue
    const [from, to] = args
    assert.ok(args.length === 2 && isPlainPath(from!) && to === `./${from}`, `Dockerfile form not understood: ${line}`)
    out.push(from!)
  }
  assert.ok(out.length > 0, 'no COPY from the build context found in the Dockerfile')
  return out
}

/** Whether the build context holds a path: deny all, then `!` allowances, then exclusions inside what was allowed. */
function contextFilter(dockerignore: string): (path: string) => boolean {
  const [first, ...rest] = linesOf(dockerignore)
  assert.equal(first, '*', 'Dockerfile.dockerignore must start by denying everything')
  const allowed: string[] = []
  const excluded: RegExp[] = []
  for (const line of rest) {
    if (line.startsWith('!')) {
      assert.ok(excluded.length === 0 && isPlainPath(line.slice(1)), `dockerignore form not understood: ${line}`)
      allowed.push(line.slice(1))
      continue
    }
    // Understood: a plain path, or `**/` followed by a name with at most leading `*`.
    const anyDepth = line.startsWith('**/')
    const body = anyDepth ? line.slice(3) : line
    assert.ok(anyDepth ? /^\*?[\w.-]+$/.test(body) : isPlainPath(body), `dockerignore form not understood: ${line}`)
    const pattern = body.replaceAll('.', '\\.').replace('*', '[^/]*')
    // A match on a folder leaves out everything under it.
    excluded.push(new RegExp(`${anyDepth ? '(^|/)' : '^'}${pattern}(/|$)`))
  }
  return (path) => allowed.some((a) => path === a || path.startsWith(`${a}/`)) && !excluded.some((e) => e.test(path))
}

test('the relay image carries every module the relay loads', () => {
  const copied = copiedPaths(fromDisk('remote/relay/Dockerfile')!)
  const inContext = contextFilter(fromDisk('remote/relay/Dockerfile.dockerignore')!)
  const inImage = (path: string): boolean => inContext(path) && copied.some((c) => path === c || path.startsWith(`${c}/`))
  const pkg = JSON.parse(fromDisk('remote/relay/package.json')!) as { dependencies: Record<string, string> }
  const found = offences(ENTRY, fromDisk, inImage, new Set(Object.keys(pkg.dependencies)))
  assert.deepEqual(found, [], `the relay would not start in its image:\n${found.join('\n')}`)
})

test('the walk reports a file outside the image reached through two hops', () => {
  const files: Record<string, string> = {
    'src/main.ts': [
      "import type { T } from '../app/type-only.ts'",
      "// import '../app/comment.ts'",
      "const text = \"import('../app/string.ts')\"",
      "export * from './mid.ts'",
    ].join('\n'),
    'src/mid.ts': "import { type A, b } from '../app/x.ts'",
    'app/x.ts': 'export const b = 1',
  }
  const found = offences('src/main.ts', (p) => files[p], (p) => p.startsWith('src/'), new Set())
  assert.deepEqual(found, ['app/x.ts is not in the image: src/main.ts -> src/mid.ts -> app/x.ts'])
})
