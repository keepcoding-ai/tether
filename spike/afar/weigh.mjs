// Spike: the weight without the editor and the terminal (stubbed, only to measure), and of today's remote/web with what it already shares.
import { build } from 'esbuild'
import { gzipSync } from 'node:zlib'
import { bundle } from '../../remote/web/bundle.mjs'
const kb = b => `${Math.round(b.length / 1024)} KB, gzip ${Math.round(gzipSync(b).length / 1024)} KB`
const without = re => ({ name: 'x', setup(b) { b.onResolve({ filter: re }, a => ({ path: a.path, namespace: 'gone' })); b.onLoad({ filter: /.*/, namespace: 'gone' }, () => ({ contents: 'module.exports = new Proxy(function(){}, { get: (t, k) => k === "__esModule" ? false : module.exports })', loader: 'js' })) } })
for (const [n, re] of [['whole', /^$never/], ['no monaco', /^monaco-editor/], ['no monaco, no xterm', /^(monaco-editor|@xterm)/]]) {
  const r = await build({ bundle: true, minify: true, write: false, outfile: 'x.js', platform: 'browser', format: 'esm', target: 'es2024', logLevel: 'error', loader: { '.svg': 'text', '.ttf': 'file' }, define: { __TETHER_TEST_EXTENSIONS__: 'false' }, plugins: [without(re)], entryPoints: ['app/renderer/main.ts'] })
  console.log(n, kb(r.outputFiles.find(f => f.path.endsWith('.js')).contents))
}
const w = await bundle('remote/web/src/main.ts', undefined, undefined, { minify: true })
console.log('remote/web today', kb(Buffer.from(w.js)), w.refusal ?? '')
const by = {}; for (const p of w.inputs) { const k = /^(extensions\/[^/]+|app\/[^/]+|remote\/web|src\/remote|node_modules\/[^/]+)/.exec(p)?.[1] ?? p; by[k] = (by[k] ?? 0) + 1 }
console.log(JSON.stringify(by))
