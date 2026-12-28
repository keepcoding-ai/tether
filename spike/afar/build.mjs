// Spike: bundles the app's renderer AS IT IS plus its own preload (over electron-web.ts) for a plain browser. Out: the folder given.
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { paletteCss } from '../../app/shared/palette.ts'
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '..', '..')
const out = resolve(process.argv[2]), dist = join(out, 'app', 'dist'), minify = process.argv.includes('--minify')
mkdirSync(dist, { recursive: true })
const common = { bundle: true, minify, target: 'es2024', logLevel: 'warning', metafile: true, platform: 'browser', define: { __TETHER_TEST_EXTENSIONS__: 'false' } }
const esm = { ...common, format: 'esm', loader: { '.svg': 'text', '.ttf': 'file' }, assetNames: '[name]' }
const umd = readFileSync(join(root, 'node_modules/dockview-core/dist/dockview-core.js'), 'utf8')
writeFileSync(join(dist, 'dockview.css'), JSON.parse(/s\.textContent = ("(?:[^"\\]|\\.)*");\s*\n\s*document\.head\.appendChild\(s\)/.exec(umd)[1]))
copyFileSync(join(root, 'node_modules/@xterm/xterm/css/xterm.css'), join(dist, 'xterm.css'))
writeFileSync(join(dist, 'palette.css'), paletteCss())
const one = (entry, file, o) => build({ ...o, entryPoints: [entry], outfile: join(dist, file) })
const [ren] = await Promise.all([
  one(join(root, 'app/renderer/main.ts'), 'renderer.js', esm),
  one(join(root, 'app/preload/preload.ts'), 'preload-web.js', { ...common, format: 'iife', alias: { electron: join(here, 'electron-web.ts') } }),
  one(join(root, 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js'), 'editor.worker.js', { ...common, format: 'iife' }),
  one(join(root, 'node_modules/monaco-editor/esm/vs/language/json/json.worker.js'), 'json.worker.js', { ...common, format: 'iife' }),
])
// Weight, by origin.
const js = Object.entries(ren.metafile.outputs).find(([k]) => k.endsWith('renderer.js'))[1], by = {}
for (const [p, { bytesInOutput: n }] of Object.entries(js.inputs)) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(p) ?? /(extensions\/[^/]+)/.exec(p) ?? /(app\/[^/]+|src)/.exec(p)
  by[m?.[1] ?? p] = (by[m?.[1] ?? p] ?? 0) + n
}
const kb = n => Math.round(n / 1024)
for (const f of ['renderer.js', 'renderer.css', 'preload-web.js', 'editor.worker.js', 'json.worker.js']) { const b = readFileSync(join(dist, f)); console.log(f, kb(b.length), 'KB, gzip', kb(gzipSync(b).length), 'KB') }
console.log(Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 22).map(([k, n]) => `${kb(n)} KB ${k}`).join('\n'))
