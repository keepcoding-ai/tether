// How a script of the remote web client is bundled, and what a bundle may never hold. One place for the build (build.mjs)
// and for the test that proves the closure (test/unit/remote.web-bundle.test.ts).
//
// The web client imports the Regency's shared screen (extensions/regency/renderer, extensions/channels/renderer). Two
// modules of the app's shell cannot run on the web's page, which enforces Trusted Types, and are swapped here for the web's
// own (remote/web/src):
//   app/renderer/svg-node.ts     -> src/svg-lite.ts   (an icon's text made into elements with no HTML sink)
//   app/renderer/tab-emblems.ts  -> src/ui-lite.ts    (the emblem chip without the sprite and the editor)
//
// The terminal of "Espiar" (RR6) is a script of its own (src/peek-term.ts -> term.js), loaded only when a peek opens: the
// one bundle that may hold a package of @xterm, and only @xterm/xterm. Its page takes no inline style, and xterm writes its
// sheets into <style> elements and, for one rule of contrast, a `style` attribute: the build rewrites those three calls and
// that one (xtermLite below) to a custom element whose sheet is adopted (src/peek-term.ts) and to the CSSOM, and refuses
// the bundle when xterm no longer has them as it had (a new version: look again).
import { build, transform } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')

const SWAPS = new Map([
  [resolve(root, 'app', 'renderer', 'svg-node.ts'), join(here, 'src', 'svg-lite.ts')],
  [resolve(root, 'app', 'renderer', 'tab-emblems.ts'), join(here, 'src', 'ui-lite.ts')],
])

const shellLite = {
  name: 'shell-lite',
  setup(b) {
    b.onResolve({ filter: /(?:svg-node|tab-emblems)\.ts$/ }, (args) => {
      if (!args.path.startsWith('.')) return undefined
      const to = SWAPS.get(resolve(args.resolveDir, args.path))
      return to ? { path: to } : undefined
    })
  },
}

/** The rewrites of xterm's module for the page's CSP: what is replaced, by what, and how many times it must be found. */
const XTERM_PATCHES = [
  { from: 'createElement("style")', to: 'createElement("tether-xterm-style")', times: 3 },
  { from: 't.setAttribute("style",`${t.getAttribute("style")||""}${e};`)', to: 't.style.cssText+=`${e};`', times: 1 },
]
const XTERM_MODULE = /node_modules[\\/]@xterm[\\/]xterm[\\/]lib[\\/]xterm\.mjs$/

// The terminal's script reaches sheet.ts only for `openSheet` (peek-link-view); sheet.ts's pickers draw agents through
// agent-identity.ts, which pulls the app's icon set. The terminal never calls them, so there they are an empty stub.
const IDENTITY_STUB = `const no = () => { throw new Error('agent-identity is not part of the terminal script') }
export const identityMark = no, identityOf = no, letterSquare = no
`
const IDENTITY_MODULE = resolve(root, 'app', 'renderer', 'agent-identity.ts')

const xtermLite = {
  name: 'xterm-lite',
  setup(b) {
    b.onResolve({ filter: /agent-identity\.ts$/ }, (args) => {
      if (!args.path.startsWith('.') || resolve(args.resolveDir, args.path) !== IDENTITY_MODULE) return undefined
      return { path: 'agent-identity-stub', namespace: 'stub' }
    })
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: IDENTITY_STUB, loader: 'js' }))
    b.onLoad({ filter: XTERM_MODULE }, async (args) => {
      let text = await readFile(args.path, 'utf8')
      for (const p of XTERM_PATCHES) {
        const found = text.split(p.from).length - 1
        if (found !== p.times) return { errors: [{ text: `xterm mudou: "${p.from}" aparece ${found} vez(es), esperado ${p.times}` }] }
        text = text.replaceAll(p.from, p.to)
      }
      return { contents: text, loader: 'js' }
    })
  },
}

/** What a path of the bundle's inputs may never be: Node, Electron, the daemon, the app's main process, the dockview, a terminal, an editor. */
const FORBIDDEN_INPUT = [
  [/(^|[\\/])node:/, 'um módulo do Node'],
  [/src[\\/]remote[\\/]testing\.ts$/, 'src/remote/testing.ts (costura de teste)'],
  [/(^|[\\/])src[\\/](daemon|remoted|ptyd|agents|exec)[\\/]/, 'código do daemon'],
  // Of src/core only two pure modules, named one by one (the app's renderer reads both): the rule of what looks like a secret
  // (redact-args.ts: no import; "Novo processo" from afar bars a secret by it before anything is sent) and the rule of which
  // motors are shown (motor-shown.ts: only a type import; agent-ui.ts reads it). Any other module of core is refused.
  [/(^|[\\/])src[\\/]core[\\/](?!(?:redact-args|motor-shown)\.ts$)/, 'código do daemon'],
  [/(^|[\\/])app[\\/](main|preload)[\\/]/, 'o processo principal do app'],
  [/(^|[\\/])app[\\/]renderer[\\/](svg-node|tab-emblems)\.ts$/, 'um módulo da casca do app que a web troca pelo seu'],
  [/node_modules[\\/](electron|dockview-core|monaco-editor|@xterm|node-pty|koffi|ws)[\\/]/, 'um pacote que não é do navegador'],
]

/** What the bundle's text may never hold: an HTML sink (the page enforces Trusted Types), code from a string, a style written as an attribute. */
const FORBIDDEN_TEXT = [
  [/\beval\s*\(|new\s+Function\s*\(/, 'eval ou new Function'],
  [/\.\s*(?:innerHTML|outerHTML)\s*[+]?=[^=]|\binsertAdjacentHTML\s*\(|\bcreateContextualFragment\s*\(|\bdocument\s*\.\s*write(?:ln)?\s*\(|new\s+DOMParser\b/, 'um sumidouro de HTML (innerHTML, DOMParser e parentes)'],
  [/setAttribute\s*\(\s*["']style["']/, 'estilo escrito como atributo (a CSP só aceita o CSSOM)'],
  [/\brequire\s*\(\s*["']/, 'require() de um módulo'],
]

/**
 * Bundles `entry` for the browser (`define`: constants the build writes into the text, e.g. the service worker's file list).
 * `terminal`: the terminal's own script (src/peek-term.ts), the one that may hold @xterm/xterm, rewritten for the CSP.
 * Returns the text, the inputs and, when the bundle holds what it may not, why
 * (`refusal`, in the words the build prints).
 */
export async function bundle(entry, outfile, define, o = {}) {
  let result
  try {
    result = await build({
      bundle: true, platform: 'browser', format: 'esm', target: 'es2022', logLevel: 'warning', sourcemap: false,
      legalComments: 'none', metafile: true, charset: 'utf8', write: false, ...(define ? { define } : {}),
      loader: { '.svg': 'text' }, plugins: o.terminal ? [shellLite, xtermLite] : [shellLite],
      // The terminal's script is minified: it is the one big package of the web, loaded when a peek opens.
      ...(o.terminal || o.minify ? { minify: true } : {}),
      entryPoints: [entry], outfile: outfile ?? join(here, 'dist', 'out.js'),
    })
  } catch (e) {
    const why = e?.errors?.[0]?.text ?? String(e)
    return { js: '', inputs: [], refusal: why }
  }
  const js = result.outputFiles[0].text
  const inputs = Object.keys(result.metafile.inputs)
  let refusal
  const allowed = (p) => o.terminal === true && /node_modules[\\/]@xterm[\\/]xterm[\\/]/.test(p)
  for (const [re, what] of FORBIDDEN_INPUT) {
    const hit = inputs.find((p) => re.test(p) && !allowed(p))
    if (hit) { refusal = `o bundle puxou ${what}: ${hit}`; break }
  }
  if (!refusal) {
    // The text is looked at without its comments (a comment may well say "never innerHTML").
    const code = (await transform(js, { minifyWhitespace: true, legalComments: 'none', charset: 'utf8' })).code
    for (const [re, what] of FORBIDDEN_TEXT) if (re.test(code)) { refusal = `o bundle tem ${what}`; break }
  }
  return { js, inputs, refusal }
}

export { here as webDir, root as repoRoot }
