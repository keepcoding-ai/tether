// One-shot build of the note-modes spike (no watch): node spike/note-modes/build.mjs
// Writes spike/note-modes/out/{b,c}.html (+ base.html, the size baseline), their bundles, page.css and the Fira Code font.
// Candidate A (silkdown) has no npm package: see the report; there is no a.html.
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, 'out')
mkdirSync(out, { recursive: true })

const pages = [
  { id: 'base', title: 'Base compartilhada (sem live preview)' },
  { id: 'b', title: 'B: codemirror-live-markdown' },
  { id: 'c', title: 'C: decorações próprias sobre lang-markdown' },
]

await build({
  entryPoints: Object.fromEntries(pages.map((p) => [p.id, join(here, 'src', p.id + '.ts')])),
  outdir: out,
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2024',
  loader: { '.md': 'text' },
  legalComments: 'none',
  logLevel: 'warning',
})

copyFileSync(join(here, 'page.css'), join(out, 'page.css'))
copyFileSync(join(here, '..', '..', 'app', 'renderer', 'fonts', 'FiraCode-VF.woff2'), join(out, 'FiraCode-VF.woff2'))

for (const p of pages) {
  writeFileSync(join(out, p.id + '.html'), `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>${p.title}</title>
<link rel="stylesheet" href="page.css">
</head>
<body class="v-${p.id}">
<header><strong>${p.title}</strong><span id="modes" role="group" aria-label="Modo"></span></header>
<main><div id="ed"></div></main>
<script src="${p.id}.js"></script>
</body>
</html>
`)
}

const kb = (n) => (n / 1024).toFixed(0) + ' KB'
for (const p of pages) {
  const js = join(out, p.id + '.js')
  console.log(`${p.id}.js  ${kb(statSync(js).size)} minified, ${kb(gzipSync(readFileSync(js)).length)} gzip`)
}
console.log('spike build ok → spike/note-modes/out')
