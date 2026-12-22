// Arch: every npm package the tetherd graph imports must be unpacked from the asar. The packaged tetherd runs under the system
// node from app.asar.unpacked (node cannot read inside an asar), so a package only the asar holds ("Cannot find package 'zod'")
// kills the daemon on start in the installed app while working in the checkout. A package is covered when electron-builder.yml's
// asarUnpack lists it (`node_modules/<name>/**`, `*` as a glob), and so are its own dependencies, transitively.
// Walks the same roots as arch.daemon-no-renderer; `import type` / `export type` (erased) are not imports.
import assert from 'node:assert/strict'
import { builtinModules } from 'node:module'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CODE_EXT = ['.ts', '.mts', '.js', '.mjs', '.cjs']
const rel = (f: string): string => relative(ROOT, f).split('\\').join('/')
const BUILTIN = new Set(builtinModules)
// Listed as a dependency of a native package, but only its build (node-gyp headers) uses it: nothing requires it at run time.
const BUILD_ONLY = new Set(['node-addon-api'])

function specsOf(file: string): string[] {
  const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, '')
  const out: string[] = []
  for (const m of src.matchAll(/(?:^|[;\s}])(?:import|export)\s+(?!type\b)[^'"`;]*?from\s*(['"])([^'"]+)\1/g)) out.push(m[2]!)
  for (const m of src.matchAll(/(?:^|[;\s])import\s*(['"])([^'"]+)\1/g)) out.push(m[2]!)
  for (const m of src.matchAll(/\bimport\s*\(\s*(['"])([^'"]+)\1/g)) out.push(m[2]!)
  return out
}

function resolveSpec(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec)
  const cands = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), ...CODE_EXT.map((e) => base + e), ...CODE_EXT.map((e) => join(base, 'index' + e))]
  return cands.find((c) => CODE_EXT.some((e) => c.endsWith(e)) && existsSync(c) && statSync(c).isFile()) ?? null
}

/** `asarUnpack` entries of electron-builder.yml that name a package folder, as regexes over the package name. */
function unpackedPackages(): RegExp[] {
  const yml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8').split(/\r?\n/)
  const start = yml.findIndex((l) => /^asarUnpack:\s*$/.test(l))
  assert.ok(start >= 0, 'electron-builder.yml has asarUnpack')
  const out: RegExp[] = []
  for (const l of yml.slice(start + 1)) {
    if (/^\S/.test(l)) break // the next top-level key
    const m = /^\s*-\s*"?node_modules\/(.+?)\/\*\*"?\s*(?:#.*)?$/.exec(l)
    if (m) out.push(new RegExp(`^${m[1]!.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`))
  }
  return out
}

test('every package the tetherd graph imports (and its dependencies) is unpacked from the asar', () => {
  const extDir = join(ROOT, 'extensions')
  const roots = [
    join(ROOT, 'src/daemon/main.ts'), join(ROOT, 'src/ptyd/main.ts'), join(ROOT, 'src/remoted/main.ts'), join(ROOT, 'extensions/index.daemon.ts'),
    ...readdirSync(extDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(extDir, d.name, 'daemon.ts')),
  ].filter((f) => existsSync(f))
  assert.ok(roots.length > 3, 'the daemon roots were found')
  const seen = new Set(roots)
  const queue = [...roots]
  const wanted = new Map<string, string>() // package -> first file that imports it
  for (let f; (f = queue.shift());) {
    for (const spec of specsOf(f)) {
      if (spec.startsWith('.')) {
        const to = resolveSpec(f, spec)
        if (to && !rel(to).split('/').includes('vendor') && !seen.has(to)) { seen.add(to); queue.push(to) }
        continue
      }
      if (spec.startsWith('node:') || BUILTIN.has(spec.split('/')[0]!)) continue
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!
      if (!wanted.has(name)) wanted.set(name, rel(f))
    }
  }
  assert.ok(wanted.has('node-pty'), 'the walk reaches the daemon\'s own packages (sanity)')
  // Their dependencies come along: a package unpacked but missing its own dependency fails the same way.
  const needed = new Map(wanted)
  for (const [name, by] of needed) {
    const pkg = join(ROOT, 'node_modules', name, 'package.json')
    if (!existsSync(pkg)) continue
    for (const dep of Object.keys((JSON.parse(readFileSync(pkg, 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {})) {
      if (!needed.has(dep) && !BUILD_ONLY.has(dep)) needed.set(dep, `${by} -> ${name}`)
    }
  }
  const unpacked = unpackedPackages()
  const missing = [...needed].filter(([name]) => !unpacked.some((re) => re.test(name))).map(([name, by]) => `${name}  (imported by ${by})`)
  assert.deepEqual(missing, [], `packages the tetherd loads but electron-builder.yml's asarUnpack leaves inside the asar (add node_modules/<name>/**):\n  ${missing.join('\n  ')}`)
})

// koffi is loaded by a computed require in the executor's operations (src/exec/win-key-file.ts), which the walk above never enters.
test('koffi, which makes the key files of tetherd and of the hosts, is a runtime dependency, unpacked, with its Windows binary', () => {
  assert.match(readFileSync(join(ROOT, 'src/exec/win-key-file.ts'), 'utf8'), /requireNative\('koffi'\)/)
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
  assert.ok(pkg.dependencies.koffi, 'in dependencies: electron-builder leaves devDependencies out')
  assert.ok(unpackedPackages().some((re) => re.test('koffi')), 'electron-builder.yml unpacks node_modules/koffi/**')
  assert.ok(existsSync(join(ROOT, 'node_modules/koffi/build/koffi/win32_x64/koffi.node')), 'the x64 binary comes with the package') // a path: secret-guard:allow
})
