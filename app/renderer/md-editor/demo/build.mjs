// One-shot build of the markdown editor demonstration (no watch): node app/renderer/md-editor/demo/build.mjs
// Writes app/renderer/md-editor/demo/out/: index.html, demo.js (the editor and the page), md-editor.css, the tether
// tokens (tokens.css, palette.css) and the Fira Code font; prints the size of the editor bundle alone (engine.js).
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { paletteCss } from '../../../shared/palette.ts'

const here = dirname(fileURLToPath(import.meta.url))
const engine = join(here, '..')
const renderer = join(engine, '..')
const out = join(here, 'out')
mkdirSync(out, { recursive: true })

const common = { bundle: true, minify: true, platform: 'browser', target: 'es2024', legalComments: 'none', logLevel: 'warning' }
await build({ ...common, format: 'iife', entryPoints: [join(here, 'main.ts')], outfile: join(out, 'demo.js'), loader: { '.md': 'text' } })
// The engine alone, as the app would bundle it (ESM, nothing of the page): its weight is what the note tab adds.
await build({ ...common, format: 'esm', entryPoints: [join(engine, 'editor.ts')], outfile: join(out, 'engine.js'), metafile: false })

copyFileSync(join(engine, 'md-editor.css'), join(out, 'md-editor.css'))
copyFileSync(join(renderer, 'tokens.css'), join(out, 'tokens.css'))
copyFileSync(join(renderer, 'fonts', 'FiraCode-VF.woff2'), join(out, 'FiraCode-VF.woff2'))
writeFileSync(join(out, 'palette.css'), paletteCss())
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html lang="pt-BR" data-theme="dark">
<head>
<meta charset="utf-8">
<title>Editor de nota: três modos</title>
<link rel="stylesheet" href="tokens.css">
<link rel="stylesheet" href="palette.css">
<link rel="stylesheet" href="md-editor.css">
<style>
  @font-face { font-family: "Fira Code"; font-weight: 300 700; font-display: block; src: url("FiraCode-VF.woff2") format("woff2"); }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--frame-bg); color: var(--fg); font: 13px var(--ui); }
  header { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; padding: 8px 14px; background: var(--bg-2); border-bottom: 1px solid var(--border); }
  #modes { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  #modes button { font: inherit; color: var(--fg-dim); background: none; border: 0; padding: 5px 14px; cursor: pointer; }
  #modes button + button { border-left: 1px solid var(--border); }
  #modes button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); }
  label { display: inline-flex; gap: 5px; align-items: center; color: var(--fg-dim); }
  #status { margin-left: auto; color: var(--fg-dim); font-variant-numeric: tabular-nums; }
  main { flex: 1; min-height: 0; }
  #ed { height: 100%; }
</style>
</head>
<body>
<header>
  <strong>Nota em três modos</strong>
  <span id="modes" role="group" aria-label="Modo"></span>
  <label><input type="checkbox" id="o-big" checked> Títulos grandes</label>
  <label><input type="checkbox" id="o-wrap" checked> Quebra de linha</label>
  <label><input type="checkbox" id="o-lines"> Números de linha</label>
  <label><input type="checkbox" id="o-serif"> Serifa no rico</label>
  <label><input type="checkbox" id="o-ro"> Só leitura</label>
  <label><input type="checkbox" id="o-light"> Tema claro</label>
  <span id="status"></span>
</header>
<main><div id="ed"></div></main>
<script src="demo.js"></script>
</body>
</html>
`)

const kb = (n) => (n / 1024).toFixed(0) + ' KB'
for (const f of ['engine.js', 'demo.js']) {
  const p = join(out, f)
  console.log(`${f}  ${kb(statSync(p).size)} minified, ${kb(gzipSync(readFileSync(p)).length)} gzip`)
}
console.log('md-editor demo ok -> app/renderer/md-editor/demo/out/index.html')
