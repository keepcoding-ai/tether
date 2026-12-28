// Spike: a BENCH stand-in for app/main/main.ts with no Electron. Serves the browser build and answers the preload's channels over
// a local WebSocket, one tetherd connection per page. Reuses the app's own main-side modules (settings, extension host, door objects).
// Run: node --import ./spike/afar/node-hook.mjs spike/afar/host.ts <webDir> <port>   (env: TETHER_HOME and TETHER_PIPE of the bench)
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { release } from 'node:os'
import { extname, join, normalize, resolve } from 'node:path'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import type { Reply } from '../../src/daemon/protocol.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { setMainExecutor } from '../../app/main/main-executor.ts'
import { SettingsStore } from '../../app/main/settings-store.ts'
import { MainExtensionHost, type MainHostDeps } from '../../app/main/ext-host.ts'
import { MainExtDaemon } from '../../app/main/ext-daemon.ts'
import { DoorObjects } from '../../app/main/door-objects.ts'
import { loadLayoutFile, saveLayoutFile } from '../../app/main/layout-file.ts'
import { registerFileOpen } from '../../app/main/file-open-main.ts'
import { registerTerminalLinks } from '../../app/main/terminal-links-main.ts'
import { extensions as mainExtensions } from '../../extensions/index.main.ts'
import { extensionCatalog } from '../../app/shared/ext-catalog.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import { normalizeUi } from '../../app/shared/ui-settings.ts'
import { normalizeAppearance } from '../../app/shared/terminal-theme.ts'
import { normalizeTheme } from '../../app/shared/theme.ts'
import { windowsPtyFor } from '../../app/shared/windows-pty.ts'
import { isValidSetting, readExtensionsSettings, settingPath, writeExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { WsConn } from '../../test/unit/remoted.helpers.ts'

const home = process.env.TETHER_HOME, pipe = process.env.TETHER_PIPE
if (!home || !pipe || !normalize(home).toLowerCase().includes(normalize('.tmp/afar-spike').toLowerCase())) throw new Error('bancada: TETHER_HOME em .tmp/afar-spike e TETHER_PIPE próprio são obrigatórios')
const webDir = resolve(process.argv[2]!), port = Number(process.argv[3]), root = resolve(import.meta.dirname, '..', '..')
const exec = createExecutor()
setMainExecutor(exec)
const log = (m: string): void => { appendFileSync(join(home, 'afar-host.log'), `${new Date().toISOString()} ${m}\n`) }
/** Extensions whose main half needs Electron itself: they stay out here. */
const NATIVE = new Set(['browser', 'computer', 'web-bridge', 'sync'])
/** Every channel the page used, and how it was answered: the inventory of what is indispensable. */
const used = new Map<string, number>(), refused = new Map<string, number>()
const count = (m: Map<string, number>, k: string): void => { m.set(k, (m.get(k) ?? 0) + 1) }

type Handler = (e: any, ...a: any[]) => unknown
async function page(conn: WsConn, device: string): Promise<void> {
  const handles = new Map<string, Handler>(), ons = new Map<string, Handler[]>()
  const ipc = { handle: (c: string, f: Handler) => { handles.set(c, f) }, removeHandler: (c: string) => { handles.delete(c) }, on: (c: string, f: Handler) => { ons.set(c, [...(ons.get(c) ?? []), f]) }, removeListener: (c: string, f: Handler) => { ons.set(c, (ons.get(c) ?? []).filter(x => x !== f)) } }
  const put = (m: unknown): void => conn.send(new TextEncoder().encode(JSON.stringify(m)))
  const push = (c: string, ...a: unknown[]): void => put({ c, a })
  // Requests of the page wait until the daemon and the extensions are up.
  let ready!: () => void
  const up = new Promise<void>(r => { ready = r })
  conn.onBinary = b => {
    void up.then(async () => {
      const m = JSON.parse(new TextDecoder().decode(b)) as { i?: number; c: string; a: unknown[] }
      count(used, m.c)
      if (m.i === undefined) { const l = ons.get(m.c); if (!l) count(refused, m.c); for (const f of l ?? []) f({}, ...m.a); return }
      const h = handles.get(m.c)
      if (!h) { count(refused, m.c); put({ r: m.i, e: `De longe não dá: ${m.c}` }); return }
      try { put({ r: m.i, v: (await h({}, ...m.a)) ?? null }) } catch (e) { log(`${m.c}: ${(e as Error).message}`); put({ r: m.i, e: (e as Error).message }) }
    })
  }
  const store: SettingsStore = new SettingsStore({ path: join(home!, 'settings.json'), executor: exec, log, onChange: k => push('tether:settings-changed', k), onErrors: e => push('tether:settings-errors', e), onWriteFailed: m => push('tether:settings-write-failed', m), keyOf: p => p.length })
  const settings = (): Record<string, any> => store.value as Record<string, any>
  const client = await DaemonClient.open(pipe!, 'app', { home: home! })
  conn.onClose = () => client.close()
  const request = async (body: any): Promise<Reply> => {
    count(used, `request ${body.t}${body.t === 'ext-request' ? ` ${body.ext}.${body.name}` : ''}`)
    try { return await client.request(body) } catch (e) { return { t: 'error', id: 0, code: e instanceof DaemonError ? e.code : 'internal', message: (e as Error).message } as Reply }
  }
  const objects = new DoorObjects(request as never), extDaemon = new MainExtDaemon(request as never)
  const ext = new MainExtensionHost(mainExtensions.filter(e => !NATIVE.has(e.manifest.id)), {
    catalog: extensionCatalog(), home: home!, userDir: home!, dist: join(webDir, 'app', 'dist'), ipc: ipc as unknown as MainHostDeps['ipc'], broadcast: push, window: () => undefined,
    readSettings: () => readExtensionsSettings(settings().extensions), writeSettings: s => { store.assign(['extensions'], writeExtensionsSettings(s)) },
    readFile: () => store.value, writeFile: f => { store.assign([], f) }, log, objects, daemon: extDaemon,
  })
  ext.configuration.registerConfiguration(CORE_SETTINGS)
  const active = ext.activate()
  log(`main halves with no Electron: ${active.active.join(', ')}; failed: ${JSON.stringify(active.failed)}`)
  const event = (e: unknown): void => push('tether:event', e)
  client.on('state', slot => event({ t: 'state', slot })); client.on('data', (slotId, data) => event({ t: 'data', slotId, data })); client.on('removed', slotId => event({ t: 'removed', slotId }))
  client.on('sessions-changed', v => event({ t: 'sessions-changed', v })); client.on('pause', batch => event({ t: 'pause', batch })); client.on('proc', proc => event({ t: 'proc', proc }))
  client.on('proc-removed', name => event({ t: 'proc-removed', name })); client.on('proc-data', (name, data) => event({ t: 'proc-data', name, data })); client.on('desks', map => event({ t: 'desks', map }))
  client.on('ext-event', e => { extDaemon.event(e); event({ t: 'ext-event', ...e }) }); client.on('object', e => { ext.objectEvent(e); event({ t: 'object', ...e }) })
  client.on('close', () => conn.close())
  extDaemon.connected() // the object mirrors read tetherd at their first use: this connection is already up

  // The layout: each device keeps its own arrangement (AFAR_LAYOUT=shared reads and writes the PC's, to see what it breaks).
  const layoutPath = join(home!, process.env.AFAR_LAYOUT === 'shared' ? 'layout.json' : `layout.${device}.json`)
  ipc.handle('layout:load', async () => (await loadLayoutFile(exec, layoutPath)) ?? (process.env.AFAR_LAYOUT === 'empty' ? null : loadLayoutFile(exec, join(home!, 'layout.json'))))
  ipc.handle('layout:save', (_e, l) => saveLayoutFile(exec, layoutPath, l))
  ipc.handle('layout:waiting-slots', () => []); ipc.handle('layout:backup', () => undefined)
  ipc.handle('tether:request', (_e, b) => b.t === 'desk-map' && process.env.AFAR_DESKMAP === 'mute' ? { t: 'ok', id: 0 } : request(b))
  ipc.on('tether:notice', (_e, n) => { if (n.t === 'input') client.input(n.slotId, n.data) })
  ipc.handle('tether:connection', () => ({ connected: true, pipe: pipe!, pid: client.hello.pid, version: client.hello.version }))
  ipc.handle('recent:list', () => []); ipc.handle('profiles:list', async () => { const r = await request({ t: 'profiles-list' }) as any; return { profiles: r.profiles ?? [] } })
  ipc.handle('derived-agents:list', () => ({ agents: [] }))
  ipc.handle('terminal:get', () => normalizeAppearance(settings().terminal)); ipc.on('terminal:set', (_e, v) => { store.assign(['terminal'], v); push('tether:terminal', normalizeAppearance(v)) })
  ipc.handle('ui:get', () => normalizeUi(settings().ui)); ipc.on('ui:set', (_e, v) => { store.assign(['ui'], normalizeUi(v)); push('tether:ui', normalizeUi(v)) })
  ipc.handle('theme:get', () => { const setting = normalizeTheme(settings().theme); return { setting, scheme: setting === 'light' ? 'light' : 'dark' } })
  ipc.handle('confirmations:get', () => settings().confirmations ?? {}); ipc.handle('keybindings:read', () => ({ path: join(home!, 'keybindings.json'), text: null }))
  ipc.handle('attention:get', () => ({ items: [], unseen: 0 })); ipc.handle('update:get', () => ({ current: '', kind: 'unknown', notes: [] }))
  ipc.handle('extensions:outside-list', () => ({ installed: [], removed: [], apart: [] })); ipc.handle('extensions:external-step', () => undefined)
  ipc.handle('settings:list', () => { const reg = ext.configuration; return { entries: reg.properties().map(p => ({ key: p.key, node: p.node, nodeTitle: p.node, schema: p.schema, value: reg.readAt(store.value, p.key), configured: reg.isConfigured(store.value, p.key) })), errors: [] } })
  ipc.handle('settings:set', (_e, k, v) => { const s = ext.configuration.schemaAt(k); if (!s || !isValidSetting(s, v)) return { ok: false, message: 'Valor inválido.' }; store.set(settingPath(k), v); return { ok: true } })
  ipc.handle('settings:file', () => ({ path: store.path, text: store.fileText, errors: [] }))
  registerFileOpen(ipc as never, {} as never); registerTerminalLinks(ipc as never)
  for (const c of ['update:ask-pending', 'tether-link:pending', 'hands-account:by-sign-in']) ipc.handle(c, () => undefined)
  for (const c of ['functions:offer', 'toast:ready', 'perf:renderer', 'attention:seen', 'panel:visible', 'desk:active']) ipc.on(c, () => {}) // heard and let go
  ready()
  push('tether:connection', { connected: true, pipe, pid: client.hello.pid, version: client.hello.version })
}

const MIME: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }
/** AFAR_CSP=web: the policy of remote/web's page, to see what the app's page breaks under it. */
const STRICT = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; require-trusted-types-for 'script'"
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname)
  if (path === '/afar/used') { res.end(JSON.stringify({ used: Object.fromEntries(used), refused: Object.fromEntries(refused) })); return }
  if (path === '/afar/boot.js') {
    let ext: unknown = {}
    try { ext = (JSON.parse(readFileSync(join(home!, 'settings.json'), 'utf8')) as any).extensions ?? {} } catch { /* none */ }
    res.setHeader('content-type', 'text/javascript')
    res.end(`window.__afarBoot=${JSON.stringify({ sync: { 'terminal:windows-pty-sync': windowsPtyFor(process.platform, release()), 'extsettings:get-sync': readExtensionsSettings(ext), 'extensions:external-sync': [] } })}`)
    return
  }
  if (path === '/afar/tt.js') { res.setHeader('content-type', 'text/javascript'); res.end("trustedTypes.createPolicy('default', { createHTML: s => s, createScriptURL: s => s })"); return }
  if (path === '/') { res.writeHead(302, { location: '/app/renderer/index.html' }); res.end(); return }
  if (path.includes('..') || !/^\/(app\/(renderer|dist)|extensions|brand)\//.test(path)) { res.writeHead(404); res.end(); return }
  const file = path.startsWith('/app/dist/') ? join(webDir, path) : join(root, path)
  if (!existsSync(file)) { res.writeHead(404); res.end(); return }
  res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream')
  if (!path.endsWith('index.html')) { res.end(readFileSync(file)); return }
  let html = readFileSync(file, 'utf8').replace('<meta charset="utf-8">', '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">')
  html = html.replace(/<script type="module"/, '<script src="/afar/boot.js"></script><script src="../dist/preload-web.js"></script><script type="module"')
  // ?csp=style | tt | policy: one directive at a time; `policy` keeps Trusted Types on and lets a default policy through.
  const mode = new URL(req.url!, 'http://localhost').searchParams.get('csp')
  if (mode === 'policy') html = html.replace('<script src="/afar/boot.js">', '<script src="/afar/tt.js"></script><script src="/afar/boot.js">')
  if (process.env.AFAR_CSP === 'web' && mode) { html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''); res.setHeader('content-security-policy', mode === 'style' ? STRICT.split('; require')[0]! : mode === 'nostyle-tt' ? STRICT.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'").split('; require')[0]! : STRICT.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")) } else if (process.env.AFAR_CSP === 'web') { html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''); res.setHeader('content-security-policy', STRICT) }
  res.end(html)
})
server.on('upgrade', (req, socket) => {
  if (req.headers.origin !== `http://localhost:${port}`) { socket.destroy(); return }
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64') // the public GUID of RFC 6455, no secret. secret-guard:allow
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  const conn = new WsConn(socket as Socket)
  page(conn, 'web').catch(e => { log(`page: ${(e as Error).stack}`); conn.close() })
})
server.listen(port, 'localhost', () => console.log(`bancada em http://localhost:${port} (pid ${process.pid})`))
