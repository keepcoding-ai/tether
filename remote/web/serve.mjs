#!/usr/bin/env node
// Serves the built remote web client (remote/web/dist) on localhost, for the proof on a phone over a USB cable
// (`adb reverse tcp:<port> tcp:<port>`, then the phone opens http://localhost:<port>). Serve mode only (no watch, no rebuild):
// `node remote/web/serve.mjs [--dir <folder>] [--port N]` (default folder: dist; default port 8780; port 0 picks a free one).
// Prints one JSON line `{"event":"web.listening","port":N,"dir":...}` on stdout, the same as bench/serve.ts.
//
// It listens only on localhost, answers GET and HEAD, serves files of the folder and nothing else (no directory listing, no
// way out of the folder by `..`, by an encoded one, by a backslash or by a link), and sends what suits whoever hosts the
// shell: no-cache for the files whose version must be read afresh (index.html, pair.html, afar.html, sw.js, release.json, release.sig), and the
// security headers that fit whoever hosts the page: frame-ancestors 'none' (a <meta> CSP cannot say it), nosniff, no-referrer.
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.sig': 'application/octet-stream',
}

/** The files whose version must be read from the server every time (the shell's own update depends on them). */
const FRESH = new Set(['index.html', 'pair.html', 'afar.html', 'sw.js', 'release.json', 'release.sig'])

const SECURITY = {
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

/** The published path a request asks for ('index.html' for the root), or undefined when it is not a plain path inside the folder. */
export function publishedPath(rawUrl) {
  const raw = String(rawUrl ?? '/').split(/[?#]/, 1)[0]
  if (!raw.startsWith('/')) return undefined
  let decoded
  try { decoded = decodeURIComponent(raw) } catch { return undefined }
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined
  const parts = decoded.slice(1).split('/')
  if (parts.some((p) => p === '..' || p === '.')) return undefined
  const rel = parts.join('/')
  return rel === '' ? 'index.html' : rel
}

/** A server over `dir` (not listening yet). */
export function createWebServer(dir) {
  const root = resolve(dir)
  const send = (res, status, headers, body) => { res.writeHead(status, { ...SECURITY, ...headers }); res.end(body) }
  return createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }, 'método não permitido'); return }
    const rel = publishedPath(req.url)
    const notFound = () => send(res, 404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, 'não encontrado')
    if (rel === undefined) { notFound(); return }
    try {
      // The real path must stay inside the real folder (a link inside the folder does not lead out of it).
      const real = await realpath(join(root, rel))
      const realRoot = await realpath(root)
      if (real !== realRoot && !real.startsWith(realRoot + sep)) { notFound(); return }
      if (!(await stat(real)).isFile()) { notFound(); return }
      const body = await readFile(real)
      send(res, 200, {
        'content-type': TYPES[extname(rel).toLowerCase()] ?? 'application/octet-stream',
        'content-length': body.length,
        'cache-control': FRESH.has(rel) ? 'no-cache' : 'public, max-age=60',
      }, req.method === 'HEAD' ? undefined : body)
    } catch { notFound() }
  })
}

// Run as a command (not when a test imports the functions above).
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
  const fail = (msg) => { console.error(`remote-web:serve  ${msg}`); process.exit(2) }
  const dir = resolve(flag('dir') ?? join(fileURLToPath(new URL('.', import.meta.url)), 'dist'))
  const port = Number(flag('port') ?? 8780)
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('porta inválida (0 a 65535)')
  try { if (!(await stat(join(dir, 'index.html'))).isFile()) throw new Error() } catch { fail(`${dir} não tem index.html: rode npm run remote:web:build antes`) }
  const server = createWebServer(dir)
  server.listen(port, 'localhost', () => {
    const a = server.address()
    process.stdout.write(`${JSON.stringify({ event: 'web.listening', port: typeof a === 'object' && a ? a.port : port, dir })}\n`)
  })
  const stop = () => { server.close(() => process.exit(0)) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
