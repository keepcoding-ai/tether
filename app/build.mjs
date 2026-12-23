// One-shot esbuild build of the Electron app into app/dist (no watch mode):
//   main.cjs      Electron main process (CommonJS, node platform, electron external)
//   launcher.cjs  the installed tether's launcher (app/main/launcher-entry.ts), loaded by main.cjs' banner
//   preload.cjs   sandboxed preload (CommonJS)
//   browser-child.cjs  the browser process (extensions/browser/process-child.ts); koffi (user32, native) stays external
//   file-index-worker.cjs  Quick Open's file index (worker thread of main). It runs rg from node_modules/@vscode/ripgrep-<platform>-<arch>
//                 (resolved from the repo root at run time, never bundled: the app runs from this repo, no asar)
//   text-search-worker.cjs  "Search in files" (worker thread of main): ripgrep runs and is parsed away from the main process
//   renderer.js   browser bundle (ESM) with xterm + dockview-core
//   dockview.css  dockview-core's stylesheet. The ESM build of dockview-core 8 ships no CSS file: the
//                 styles exist only as a string injected by its UMD bundle, so they are extracted from it.
//   xterm.css     @xterm/xterm's stylesheet, copied as it is
//   palette.css   the 12 desk hues (--x-{hue}, -foreground, -text) for both schemes, generated from app/shared/palette.ts
//   renderer.css  the stylesheets Monaco's modules import (esbuild gathers CSS imported from JS into a sibling file);
//                 codicon.ttf (its icon font) is copied next to it
//   editor.worker.js  Monaco's editor web worker (classic script; app/renderer/monaco.ts points MonacoEnvironment at it)
//   json.worker.js  Monaco's JSON language service worker (settings.json schema validation and completion; same pointing)
//   dialog.js     browser bundle (ESM) of the standalone dialog window (shown before the main window exists)
//   tether.ico/icns/png the app icon (window, taskbar, Start Menu shortcut, Tether.app bundle)
//   tray.png, tray-active.png, tray-attention.png  the tray icon (32 px): plain, green dot while an agent runs, amber dot when one finished or waits for you
// The icon files are COPIED from brand/assets/app/, where `npm run brand:derive` (app/brand-derive.mjs) commits them
// derived from brand/src/light/icon.svg (rasterised by Electron offscreen) together with icons.derived.json and
// mask.json (the 24x24 currentColor monogram app/shared/brand.ts imports, from mask.svg). The build never
// rasterises: it checks those manifests against the SVGs and fails, naming the command, when they are stale.
// The Phosphor icons (@phosphor-icons/core) are inlined as strings: only the ones app/renderer/icons.ts imports.
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertBrandAssetsFresh, copyIconAssets } from './brand-icons.ts'
import { paletteCss } from './shared/palette.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const out = join(here, 'dist')

// A packaged app always starts main.cjs whatever the arguments: the browser process (extensions/browser/process-host.ts sets
// TETHER_BROWSER_PIPE for it) turns into browser-child.cjs before anything of the app runs.
const CHILD_SWITCH = "if (process.env.TETHER_BROWSER_PIPE) { require(require('node:path').join(__dirname, 'browser-child.cjs')); return; }"
// `--tether-launcher=<root>` (src/update/launch-command.ts) turns the executable into the launcher, the same way.
const LAUNCHER_SWITCH = "if (process.argv.some(a => a.startsWith('--tether-launcher='))) { require(require('node:path').join(__dirname, 'launcher.cjs')); return; }"
// The public key(s) of the signed update channel (src/update/manifest.ts). Unset: updates are off in this build.
const updatePubkey = JSON.stringify(process.env.TETHER_UPDATE_PUBKEY ?? '')
const common = { bundle: true, sourcemap: true, logLevel: 'warning', target: 'es2024' }
// src/daemon/client.ts reads import.meta.url only as spawnDaemon's default mainPath (the app always passes one); CJS has none.
const browser = { platform: 'browser', format: 'esm', loader: { '.svg': 'text', '.ttf': 'file' }, assetNames: '[name]' }
// jsonc-parser: its "main" is a UMD wrapper with dynamic require("./impl/*") that esbuild can't inline; use the ESM build.
const node = { platform: 'node', format: 'cjs', external: ['electron'], alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' }, logOverride: { 'empty-import-meta': 'silent' } }

function extractDockviewCss() {
  const umd = readFileSync(join(here, '..', 'node_modules', 'dockview-core', 'dist', 'dockview-core.js'), 'utf8')
  const m = /s\.textContent = ("(?:[^"\\]|\\.)*");\s*\n\s*document\.head\.appendChild\(s\)/.exec(umd)
  if (!m) throw new Error('dockview-core: CSS string not found in dist/dockview-core.js (did the package layout change?)')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'dockview.css'), JSON.parse(m[1]))
}

assertBrandAssetsFresh(root)
extractDockviewCss()
// @xterm/xterm is a devDependency, left out of the package: its stylesheet goes to app/dist, which is shipped.
copyFileSync(join(root, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'), join(out, 'xterm.css'))
writeFileSync(join(out, 'palette.css'), paletteCss())
copyIconAssets(root, out)
await Promise.all([
  // TETHER_TEST_EXTENSIONS=1 (E2E only) builds in the probes of extensions/index.main.ts and index.renderer.ts; every other build drops them.
  build({ ...common, ...node, external: [...node.external, 'koffi'], define: { __TETHER_TEST_EXTENSIONS__: String(process.env.TETHER_TEST_EXTENSIONS === '1'), __TETHER_UPDATE_PUBKEY__: updatePubkey }, entryPoints: [join(here, 'main', 'main.ts')], outfile: join(out, 'main.cjs'), banner: { js: `${CHILD_SWITCH}\n${LAUNCHER_SWITCH}` } }),
  build({ ...common, ...node, entryPoints: [join(here, 'main', 'launcher-entry.ts')], outfile: join(out, 'launcher.cjs') }),
  build({ ...common, ...node, entryPoints: [join(here, 'preload', 'preload.ts')], outfile: join(out, 'preload.cjs') }),
  build({ ...common, ...node, entryPoints: [join(here, 'preload', 'surface-shield.ts')], outfile: join(out, 'surface-shield.cjs') }),
  // The browser process (extensions/browser/process-child.ts): the browser extension's main side, away from the app's process.
  build({ ...common, ...node, external: [...node.external, 'koffi'], define: { __TETHER_TEST_EXTENSIONS__: String(process.env.TETHER_TEST_EXTENSIONS === '1') }, entryPoints: [join(root, 'extensions', 'browser', 'process-child.ts')], outfile: join(out, 'browser-child.cjs') }),
  build({ ...common, ...node, entryPoints: [join(here, 'main', 'file-index-worker.ts')], outfile: join(out, 'file-index-worker.cjs') }),
  build({ ...common, ...node, entryPoints: [join(here, 'main', 'file-index-shard-worker.ts')], outfile: join(out, 'file-index-shard-worker.cjs') }),
  build({ ...common, ...node, entryPoints: [join(here, 'main', 'text-search-worker.ts')], outfile: join(out, 'text-search-worker.cjs') }),
  // The main process' executor (src/exec): the worker is started by path, the table is loaded by file URL in the TETHER_EXECUTOR=inline fallback.
  build({ ...common, ...node, entryPoints: [join(root, 'src', 'exec', 'worker.ts')], outfile: join(out, 'exec-worker.cjs') }),
  build({ ...common, ...node, entryPoints: [join(root, 'src', 'exec', 'table.ts')], outfile: join(out, 'exec-table.cjs') }),
  // TETHER_TEST_EXTENSIONS=1 (E2E only) builds in the probes of extensions/index.renderer.ts; every other build drops them.
  build({ ...common, ...browser, define: { __TETHER_TEST_EXTENSIONS__: String(process.env.TETHER_TEST_EXTENSIONS === '1') }, entryPoints: [join(here, 'renderer', 'main.ts')], outfile: join(out, 'renderer.js') }),
  build({ ...common, platform: 'browser', format: 'iife', entryPoints: [join(here, '..', 'node_modules', 'monaco-editor', 'esm', 'vs', 'editor', 'editor.worker.js')], outfile: join(out, 'editor.worker.js') }),
  build({ ...common, platform: 'browser', format: 'iife', entryPoints: [join(here, '..', 'node_modules', 'monaco-editor', 'esm', 'vs', 'language', 'json', 'json.worker.js')], outfile: join(out, 'json.worker.js') }),
  build({ ...common, ...browser, entryPoints: [join(here, 'renderer', 'dialog-window.ts')], outfile: join(out, 'dialog.js') }),
])
console.log('app build ok → app/dist')
