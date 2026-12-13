// Arch: nothing the tetherd loads may import from app/renderer/. The packaged app ships no app/renderer/*.ts (electron-builder.yml
// leaves it out of the package, and the daemon runs from app.asar.unpacked), so one such import makes tetherd die on start
// (ERR_MODULE_NOT_FOUND) in the installed app while working fine in the checkout. Pure logic the daemon needs lives in
// app/shared/ or src/; app/renderer/<x>.ts may re-export it for the window's code.
// Walks the static and dynamic relative imports from the daemon's roots (the same roots as arch.sync-ratchet's tetherd loop,
// plus extensions/index.daemon.ts) and fails with the chain that reaches app/renderer/.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CODE_EXT = ['.ts', '.mts', '.js', '.mjs', '.cjs']
const rel = (f: string): string => relative(ROOT, f).split('\\').join('/')
const inRenderer = (f: string): boolean => rel(f).startsWith('app/renderer/')

function specsOf(file: string): string[] {
  const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, '')
  const out: string[] = []
  for (const m of src.matchAll(/(?:^|[;\s}])(?:import|export)\s+(?!type\b)[^'"`;]*?from\s*(['"])([^'"]+)\1/g)) out.push(m[2]!)
  for (const m of src.matchAll(/(?:^|[;\s])import\s*(['"])([^'"]+)\1/g)) out.push(m[2]!)
  for (const m of src.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1/g)) out.push(m[2]!)
  return out
}

function resolveSpec(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(from), spec)
  const cands = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), ...CODE_EXT.map((e) => base + e), ...CODE_EXT.map((e) => join(base, 'index' + e))]
  return cands.find((c) => CODE_EXT.some((e) => c.endsWith(e)) && existsSync(c) && statSync(c).isFile()) ?? null
}

test('the tetherd graph imports nothing from app/renderer/ (the package does not carry it)', () => {
  const extDir = join(ROOT, 'extensions')
  const roots = [
    join(ROOT, 'src/daemon/main.ts'), join(ROOT, 'src/ptyd/main.ts'), join(ROOT, 'src/remoted/main.ts'), join(ROOT, 'extensions/index.daemon.ts'),
    ...readdirSync(extDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(extDir, d.name, 'daemon.ts')),
  ].filter((f) => existsSync(f))
  assert.ok(roots.length > 3, 'the daemon roots were found')
  const parent = new Map<string, string | null>(roots.map((r) => [r, null]))
  const queue = [...roots]
  const bad: string[] = []
  for (let f; (f = queue.shift());) {
    for (const spec of specsOf(f)) {
      const to = resolveSpec(f, spec)
      if (!to || rel(to).split('/').includes('vendor') || rel(to).startsWith('..')) continue
      if (inRenderer(to)) { bad.push(`${rel(f)} -> ${rel(to)}`); continue }
      if (!parent.has(to)) { parent.set(to, f); queue.push(to) }
    }
  }
  assert.deepEqual(bad, [], `the tetherd graph reaches app/renderer/ (move the pure logic to app/shared/ and re-export it from the renderer):\n  ${bad.join('\n  ')}`)
})
