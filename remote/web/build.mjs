#!/usr/bin/env node
// One-shot esbuild build of the remote web client (no watch mode), the second browser bundle of the repository, in the
// mold of app/build.mjs's renderer: `node remote/web/build.mjs [--relay <url>] [--out <dir>] [--release-key <pub>] [--bench]`.
//   app.js      src/main.ts and the wire module (src/remote/), ESM for the browser, no source map
//   qr.js       the QR decoder of Safari on iOS (src/qr-decode.ts, jsQR), loaded by app.js only when "Ler o QR" is tapped
//   term.js     the terminal of "Espiar" (src/peek-term.ts, xterm.js), loaded by app.js only when a peek opens
//   app.css     one sheet, in this order: the app's tokens (app/renderer/tokens.css) and its 12 hues (app/shared/palette.ts),
//               the client's own screens (app.css), what the shared screen takes from the app's sheet (shell.css), the
//               tether's select (app/renderer/select.css), the shared screen's own two sheets as they are (channels.css, regency.css), xterm's sheet, and the Regency's
//               casing on the web (regency.css) and the pocket app's shell (bolso.css). The Regency's sheets stay: the channel's view on the web is sized by them.
//   index.html  the template with the relay written into <meta name="tether-relay"> and the CSP's connect-src
//   manifest.webmanifest, icons/, apple-touch-icon*.png and favicon.ico at the root  what makes it installable (icons.mjs draws them)
//   splash/     the launch screens of iPhone and iPad, one PNG per device and orientation, linked from index.html; not in the
//               service worker's list and not in the signed manifest
//   sw.js       the service worker of the shell: the list of the files above, a version (the hash of their bytes) and,
//               with `--release-key`, the release key's public half (RELEASE.md)
//   release.json  with `--release-key` only: the manifest of the release, which sign-release.mjs signs into release.sig
// With `--bench` (never in what is published): bench.html and bench.js, the Regency's screen over a made-up house
// (bench/page/regency-bench.ts), under the same CSP, to look at it and to capture it. Without `--out` they go to
// remote/web/dist-bench, and `--bench --out <the dist>` is refused (out-dir.mjs).
// With `--afar`: index.html is the app's own screen over the session, with its folder afar/ (afar-build.mjs), and the page above
// goes out as pair.html, where a device pairs, is protected and signs out; afar.html, the address of before, leads to
// index.html. All of it is part of the shell like the rest (kept by the worker, signed in the manifest).
// The relay is this origin's relay (spec 3.2: the typed code uses the origin's default relay): `--relay`, else
// REMOTE_WEB_RELAY, else ws://localhost:8787 (the relay's default port). wss:// everywhere, ws:// only for localhost.
// The build refuses a bundle that pulled in src/remote/testing.ts (the fixed-entropy seam, spec 9.1), a module of Node, of
// the daemon or of the app's main process, or that contains eval / new Function or an HTML sink (bundle.mjs).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { paletteCss } from '../../app/shared/palette.ts'
import { afarFiles } from './afar-build.mjs'
import { bundle, repoRoot, webDir as here } from './bundle.mjs'
import { iconFiles, startupFiles, startupLinks } from './icons.mjs'
import { resolveOut } from './out-dir.mjs'
import { publicKeyFrom } from './release-key.mjs'
import { encodeManifest, RELEASE_MANIFEST, RELEASE_SIGNATURE } from './src/release.ts'

const args = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const fail = (msg) => { console.error(`remote-web:build  ${msg}`); process.exit(2) }

// The release key's PUBLIC half (debt A-5): `--release-key`, else REMOTE_WEB_RELEASE_KEY; the key in base64url or the path of
// its file. Without one the build is unsigned (development, the bench, the E2E) and says so.
const releaseKeyArg = flag('release-key') ?? process.env.REMOTE_WEB_RELEASE_KEY
let releaseKey
if (releaseKeyArg !== undefined && releaseKeyArg !== '') {
  const k = publicKeyFrom(releaseKeyArg)
  if (k.refusal) fail(k.refusal)
  releaseKey = k.key
}

const relay = flag('relay') ?? process.env.REMOTE_WEB_RELAY ?? 'ws://localhost:8787'
const bench = args.includes('--bench')
const whole = args.includes('--afar')
// The bench's page never goes to the folder that is published (debt B-6): `--bench` alone writes to dist-bench.
const where = resolveOut({ out: flag('out'), bench, webDir: here })
if (where.refusal) fail(where.refusal)
const out = where.out

let u
try { u = new URL(relay) } catch { fail(`relay inválido: ${relay}`) }
const allowed = u.username === '' && u.password === '' && u.pathname === '/' && u.search === '' && u.hash === ''
  && (u.protocol === 'wss:' || (u.protocol === 'ws:' && u.hostname === 'localhost'))
if (!allowed) fail(`relay recusado (wss://host[:porta], ou ws://localhost[:porta], sem caminho): ${relay}`)
const origin = `${u.protocol}//${u.host}`

mkdirSync(out, { recursive: true })

async function script(entry, name, define, o) {
  const b = await bundle(entry, join(out, name), define, o)
  if (b.refusal) fail(`${name}: ${b.refusal}`)
  writeFileSync(join(out, name), b.js)
  return b
}

const SHEETS = [
  join(repoRoot, 'app', 'renderer', 'tokens.css'),
  undefined, // the 12 hues, generated
  join(here, 'app.css'),
  join(here, 'shell.css'),
  join(repoRoot, 'app', 'renderer', 'select.css'),
  join(repoRoot, 'extensions', 'channels', 'renderer', 'channels.css'),
  join(repoRoot, 'extensions', 'channels', 'renderer', 'pair-card.css'),
  join(repoRoot, 'extensions', 'channels', 'renderer', 'pair-tools.css'),
  join(repoRoot, 'extensions', 'regency', 'renderer', 'regency.css'),
  // The terminal's own sheet (the screen of "Espiar"); the web's casing of it comes after, in regency.css.
  join(repoRoot, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'),
  join(here, 'regency.css'),
  // The pocket app's shell, which has the last word (the Direto is the channel's view, sized by channels.css).
  join(here, 'bolso.css'),
  join(here, 'qr.css'),
]
const css = SHEETS.map((p) => (p === undefined ? paletteCss() : readFileSync(p, 'utf8'))).join('\n')
// The page's CSP has no `img-src data:` and no font or sheet from elsewhere: a sheet that asks for one would break silently.
if (/@import\b|url\(/i.test(css)) fail('app.css pede um recurso (@import ou url()): a CSP da página não deixa')

const app = await script(join(here, 'src', 'main.ts'), 'app.js')
// The terminal of "Espiar": its own script, which app.js imports only when a peek opens (src/peek-view.ts).
const term = await script(join(here, 'src', 'peek-term.ts'), 'term.js', undefined, { terminal: true })
// The QR decoder of Safari on iOS (jsQR, vendor/jsqr): its own script, which app.js imports only when "Ler o QR" is tapped.
const qr = await script(join(here, 'src', 'qr-decode.ts'), 'qr.js', undefined, { minify: true })
writeFileSync(join(out, 'app.css'), css)
const html = readFileSync(join(here, 'index.html'), 'utf8').replaceAll('%CONNECT_SRC%', origin).replaceAll('%RELAY%', origin).replace('%AFAR%', whole ? '1' : '').replace('%STARTUP_IMAGES%', startupLinks())
if (html.includes('%')) fail('index.html com marcador sem valor')
/** Where this page is published: with the app's own screen in the build, that one is the front door. */
const pageName = whole ? 'pair.html' : 'index.html'

// The installable shell: the manifest, the icons, and the service worker that keeps exactly these files (and the ones above)
// under a version that is the hash of their bytes. sw.js is not in its own list: the browser fetches it by itself, from the
// network, to see whether there is a new version.
const shell = new Map([[pageName, html], ['app.js', app.js], ['term.js', term.js], ['qr.js', qr.js], ['app.css', css], ['manifest.webmanifest', readFileSync(join(here, 'manifest.webmanifest'))], ...iconFiles()])
const afar = whole ? await afarFiles({ origin, startup: startupLinks() }).catch((e) => fail(e.message)) : new Map()
for (const [path, bytes] of afar) shell.set(path, bytes)
const hash = createHash('sha256')
for (const [path, bytes] of [...shell].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(path).update('\0').update(bytes).update('\0')
const version = hash.digest('hex').slice(0, 12)
for (const [path, bytes] of shell) {
  mkdirSync(dirname(join(out, path)), { recursive: true })
  writeFileSync(join(out, path), bytes)
}
const files = [...shell.keys()].sort()
// The launch screens of iPhone and iPad (apple-touch-startup-image): files of the published folder, not of the shell. iOS asks
// for them by itself when the installed app opens; the worker neither keeps nor lists them (they weigh megabytes), and the
// release manifest does not sign them (they are pictures the page never runs).
const splash = startupFiles()
for (const [path, bytes] of splash) {
  mkdirSync(dirname(join(out, path)), { recursive: true })
  writeFileSync(join(out, path), bytes)
}
const splashBytes = [...splash.values()].reduce((n, b) => n + b.length, 0)
const worker = await script(join(here, 'src', 'sw.ts'), 'sw.js', { __SHELL_FILES__: JSON.stringify(files), __SHELL_VERSION__: JSON.stringify(version), __RELEASE_KEY__: JSON.stringify(releaseKey ?? '') })

// The release (debt A-5): with a release key, the manifest of this version (each file's SHA-256, and sw.js's), which
// sign-release.mjs signs offline into release.sig. The worker built above refuses to install without that signature.
let releaseNote = ''
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const leftover = [RELEASE_MANIFEST, RELEASE_SIGNATURE].filter((f) => existsSync(join(out, f)))
if (releaseKey !== undefined) {
  const manifest = encodeManifest({ v: 1, version, key: releaseKey, files: Object.fromEntries(files.map((f) => [f, sha256(shell.get(f))])), worker: sha256(worker.js) })
  writeFileSync(join(out, RELEASE_MANIFEST), manifest)
  releaseNote = `, ${RELEASE_MANIFEST} pronto para assinar (chave ${releaseKey.slice(0, 8)}…)`
  if (leftover.includes(RELEASE_SIGNATURE)) console.warn(`remote-web:build  aviso: ${RELEASE_SIGNATURE} de um build anterior ficou em ${out}; assine de novo (sign-release.mjs sign)`)
} else {
  console.warn('remote-web:build  aviso: versão NÃO assinada (sem --release-key): o service worker instala sem conferir manifesto; não publique para outras pessoas')
  if (leftover.length > 0) console.warn(`remote-web:build  aviso: ${leftover.join(' e ')} de um build assinado ficou em ${out} e não vale para esta versão`)
}

let benchNote = ''
const benchLeft = ['bench.html', 'bench.js'].filter((f) => existsSync(join(out, f)))
if (!bench && benchLeft.length > 0) console.warn(`remote-web:build  aviso: ${benchLeft.join(' e ')} de uma bancada ficou em ${out}; apague antes de publicar (a bancada não vai na pasta publicada)`)
if (bench) {
  const b = await script(join(here, 'bench', 'page', 'regency-bench.ts'), 'bench.js')
  writeFileSync(join(out, 'bench.html'), readFileSync(join(here, 'bench', 'bench.html'), 'utf8'))
  benchNote = `, bancada com ${Math.round(b.js.length / 1024)} KiB de bench.js`
}
console.log(`remote-web:build  ${out} (relay ${origin}, ${Math.round(app.js.length / 1024)} KiB de app.js, ${Math.round(term.js.length / 1024)} KiB de term.js, ${Math.round(qr.js.length / 1024)} KiB de qr.js, ${Math.round(css.length / 1024)} KiB de app.css, shell ${version} com ${files.length} arquivos, ${Math.round(worker.js.length / 1024)} KiB de sw.js, ${splash.size} telas de abertura com ${Math.round(splashBytes / 1024)} KiB${releaseNote}${benchNote})`)
