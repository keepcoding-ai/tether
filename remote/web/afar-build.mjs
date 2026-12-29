// The files of the app's own screen, afar: the front door (index.html), the folder afar/ and the address of before. Built with
// `build.mjs --afar`; the page that pairs goes out beside them as pair.html (build.mjs).
//   index.html         from the template afar.html: the renderer's own page (the body of app/renderer/index.html) under the
//                      web's CSP, the cover, and what makes it installable
//   afar.html          where this screen lived before: it leads to index.html
//   afar/entry.js      src/afar/entry.ts: the session and the lock; it loads the rest once the house answered unlocked
//   afar/c-*.js        the renderer and its parts, split where the source imports them on demand
//   afar/screen.css    the renderer's sheets, in the order its page lists them; afar/cover.css, the cover's
//   afar/*.worker.js   Monaco's two workers, beside the script that starts them
// The renderer is the app's, unchanged: its page needs inline styles and puts icons in as markup, so this page has no Trusted
// Types; what comes from the house is still text (the renderer's own rule), and no script comes from anywhere but here.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dockviewCss } from '../../app/dockview-css.mjs'
import { paletteCss } from '../../app/shared/palette.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const pageDir = join(root, 'app', 'renderer')

/** What the page's script may never hold: the machine's side of anything. */
const FORBIDDEN = [
  [/(^|[\\/])node:|node_modules[\\/](electron|node-pty|koffi|ws)[\\/]/, 'um pacote ou módulo que não é do navegador'],
  [/src[\\/]remote[\\/]testing\.ts$/, 'src/remote/testing.ts (costura de teste)'],
  [/(^|[\\/])app[\\/](main|preload)[\\/]/, 'o processo principal do app'],
  // Of the portal only its private channel's shapes and closed words, which the screen of the devices reads (no import of Node there).
  [/(^|[\\/])src[\\/]remoted[\\/](?!ipc\.ts$)/, 'código do portal'],
]
const ASSETS = { '.svg': 'text', '.ttf': 'file', '.woff2': 'file' }
const common = { bundle: true, minify: true, sourcemap: false, legalComments: 'none', charset: 'utf8', logLevel: 'warning', target: 'es2022', platform: 'browser', write: false, outdir: join(here, 'dist', 'afar') }

/** The sheets of the renderer's page, in its order; the ones the app's build makes are made here. */
function sheets(page, own) {
  const made = {
    '../dist/xterm.css': () => readFileSync(join(root, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'), 'utf8'),
    '../dist/dockview.css': dockviewCss, '../dist/palette.css': paletteCss, '../dist/renderer.css': () => own,
  }
  const links = [...page.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1])
  if (links.length < 20) throw new Error('app/renderer/index.html: não achei as folhas de estilo')
  for (const l of links) if (l.startsWith('../dist/') && !made[l]) throw new Error(`folha do build do app que a web não sabe fazer: ${l}`)
  return { links, made }
}

/** The address of before. No script: the page's own refresh leads on, and leaves no step in the history. */
const MOVED = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">
<meta http-equiv="refresh" content="0; url=./">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Tether</title>
</head>
<body><a href="./">Abrir o Tether</a></body>
</html>
`

/** Path from the published folder → bytes. `startup`: the links of iOS's launch screens (icons.mjs). */
export async function afarFiles({ origin, startup }) {
  const files = new Map()
  const page = readFileSync(join(pageDir, 'index.html'), 'utf8')

  const js = await build({
    ...common, format: 'esm', splitting: true, metafile: true, entryPoints: [join(here, 'src', 'afar', 'entry.ts')], entryNames: '[name]', chunkNames: 'c-[hash]', assetNames: '[name]-[hash]',
    loader: ASSETS, define: { __TETHER_TEST_EXTENSIONS__: 'false' },
  })
  for (const [re, what] of FORBIDDEN) {
    const hit = Object.keys(js.metafile.inputs).find((p) => re.test(p))
    if (hit) throw new Error(`o bundle de longe puxou ${what}: ${hit}`)
  }
  let own = ''
  for (const f of js.outputFiles) if (f.path.endsWith('.css')) own += f.text; else files.set(`afar/${basename(f.path)}`, Buffer.from(f.contents))

  const { links, made } = sheets(page, own)
  const css = await build({
    ...common, entryNames: 'screen', assetNames: '[name]-[hash]', loader: ASSETS,
    // An address already resolved by the script's bundle (Monaco's icon font) stays as it is.
    external: ['./codicon-*'],
    stdin: { contents: links.map((l) => `@import ${JSON.stringify(l)};`).join('\n'), loader: 'css', resolveDir: pageDir, sourcefile: 'screen.css' },
    plugins: [{ name: 'made-sheets', setup(b) {
      b.onResolve({ filter: /^\.\.\/dist\// }, (a) => ({ path: a.path, namespace: 'made' }))
      b.onLoad({ filter: /.*/, namespace: 'made' }, (a) => ({ contents: made[a.path](), loader: 'css', resolveDir: pageDir }))
    } }],
  })
  for (const f of css.outputFiles) files.set(`afar/${f.path.endsWith('.css') ? 'screen.css' : basename(f.path)}`, Buffer.from(f.contents))
  files.set('afar/cover.css', readFileSync(join(here, 'afar.css')))

  const monaco = join(root, 'node_modules', 'monaco-editor', 'esm', 'vs')
  for (const [name, at] of [['editor.worker.js', join(monaco, 'editor', 'editor.worker.js')], ['json.worker.js', join(monaco, 'language', 'json', 'json.worker.js')]]) {
    const w = await build({ ...common, format: 'iife', entryPoints: [at] })
    files.set(`afar/${name}`, Buffer.from(w.outputFiles[0].contents))
  }

  const body = /<body>([\s\S]*)<\/body>/.exec(page)?.[1]?.replace(/<script\b[^>]*><\/script>/g, '')
  if (!body || /<script/i.test(body)) throw new Error('app/renderer/index.html: não achei o corpo da página')
  const html = readFileSync(join(here, 'afar.html'), 'utf8').replaceAll('%CONNECT_SRC%', origin).replaceAll('%RELAY%', origin).replace('%STARTUP_IMAGES%', () => startup)
  if (html.replace('%SCREEN%', '').includes('%')) throw new Error('afar.html com marcador sem valor')
  files.set('index.html', Buffer.from(html.replace('%SCREEN%', () => body)))
  files.set('afar.html', Buffer.from(MOVED))
  return files
}
