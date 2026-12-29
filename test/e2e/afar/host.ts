// The bench's stand-in for app/main/main.ts, with no Electron: serves the built renderer and answers the preload's channels over
// a WebSocket, one tetherd connection per page. Two ports of one house: `pc` owns layout.json and lets everything through;
// `afar` refuses, and counts, what a device must never send. Run by house.ts: node host.ts <webDir> (TETHER_HOME, TETHER_PIPE).
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { release } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { DaemonClient, DaemonError } from '../../../src/daemon/client.ts'
import type { Reply } from '../../../src/daemon/protocol.ts'
import { createExecutor } from '../../../src/exec/executor.ts'
import { DoorObjects } from '../../../app/main/door-objects.ts'
import { MainExtDaemon } from '../../../app/main/ext-daemon.ts'
import { MainExtensionHost, type MainHostDeps } from '../../../app/main/ext-host.ts'
import { registerFileOpen } from '../../../app/main/file-open-main.ts'
import { loadLayoutFile, saveLayoutFile } from '../../../app/main/layout-file.ts'
import { setMainExecutor } from '../../../app/main/main-executor.ts'
import { SettingsStore } from '../../../app/main/settings-store.ts'
import { registerTerminalLinks } from '../../../app/main/terminal-links-main.ts'
import { CORE_SETTINGS } from '../../../app/shared/core-settings.ts'
import { extensionCatalog } from '../../../app/shared/ext-catalog.ts'
import { normalizeAppearance } from '../../../app/shared/terminal-theme.ts'
import { normalizeTheme } from '../../../app/shared/theme.ts'
import { normalizeUi } from '../../../app/shared/ui-settings.ts'
import { isValidSetting, readExtensionsSettings, settingPath, writeExtensionsSettings } from '../../../app/shared/vscode-configuration-registry.ts'
import { windowsPtyFor } from '../../../app/shared/windows-pty.ts'
import { extensions as mainExtensions } from '../../../extensions/index.main.ts'
import { houseLabels } from '../../../src/remote/afar/house.ts'
import { WsConn } from '../../unit/remoted.helpers.ts'

const home = process.env.TETHER_HOME!, pipe = process.env.TETHER_PIPE!
const webDir = resolve(process.argv[2]!), root = resolve(import.meta.dirname, '..', '..', '..')
const exec = createExecutor()
setMainExecutor(exec)
const log = (m: string): void => { appendFileSync(join(home, 'afar-host.log'), `${new Date().toISOString()} ${m}\n`) }
/** Extensions whose main half needs Electron itself. */
const NATIVE = new Set(['browser', 'computer', 'web-bridge', 'sync'])
/** What a device must never send, by type (`attach` only without `observe`). */
const NEVER = new Set(['desk-map', 'resize', 'set-want', 'functions-offer', 'attach'])
const refused: Record<string, number> = {}
/** What a device's page may send but must never send on its own: let through, and counted. */
const COUNTED = new Set(['start', 'create', 'restart', 'stop', 'forget', 'object-set'])
const asked: Record<string, number> = {}
const refuse = (type: string): string => { refused[type] = (refused[type] ?? 0) + 1; return `refused from afar: ${type}` }

type Handler = (e: unknown, ...a: any[]) => unknown
async function page(conn: WsConn, afar: boolean): Promise<void> {
  const handles = new Map<string, Handler>(), ons = new Map<string, Handler[]>()
  const ipc = { handle: (c: string, f: Handler) => { handles.set(c, f) }, removeHandler: (c: string) => { handles.delete(c) }, on: (c: string, f: Handler) => { ons.set(c, [...(ons.get(c) ?? []), f]) }, removeListener: (c: string, f: Handler) => { ons.set(c, (ons.get(c) ?? []).filter(x => x !== f)) } }
  const push = (c: string, ...a: unknown[]): void => conn.send(new TextEncoder().encode(JSON.stringify({ c, a })))
  const answer = (r: number, rest: { v: unknown } | { e: string }): void => conn.send(new TextEncoder().encode(JSON.stringify({ r, ...rest })))
  // Requests of the page wait until the daemon and the extensions are up.
  let ready!: () => void
  const up = new Promise<void>(r => { ready = r })
  conn.onBinary = b => {
    void up.then(async () => {
      const m = JSON.parse(new TextDecoder().decode(b)) as { i?: number; c: string; a: unknown[] }
      if (m.i === undefined) { for (const f of ons.get(m.c) ?? []) f({}, ...m.a); return }
      const h = handles.get(m.c)
      if (!h) return answer(m.i, { e: `the bench does not answer ${m.c}` })
      try { answer(m.i, { v: (await h({}, ...m.a)) ?? null }) } catch (e) { log(`${m.c}: ${(e as Error).message}`); answer(m.i, { e: (e as Error).message }) }
    })
  }
  const store: SettingsStore = new SettingsStore({ path: join(home, 'settings.json'), executor: exec, log, onChange: k => push('tether:settings-changed', k), onErrors: e => push('tether:settings-errors', e), onWriteFailed: m => push('tether:settings-write-failed', m), keyOf: p => p.length })
  const settings = (): Record<string, any> => store.value as Record<string, any>
  const client = await DaemonClient.open(pipe, 'app', { home })
  conn.onClose = () => client.close()
  client.on('close', () => conn.close())
  const request = async (body: any): Promise<Reply> => {
    try { return await client.request(body) } catch (e) { return { t: 'error', id: 0, code: e instanceof DaemonError ? e.code : 'internal', message: (e as Error).message } as Reply }
  }
  const objects = new DoorObjects(request as never), extDaemon = new MainExtDaemon(request as never)
  const ext = new MainExtensionHost(mainExtensions.filter(e => !NATIVE.has(e.manifest.id)), {
    catalog: extensionCatalog(), home, userDir: home, dist: join(root, 'app', 'dist'), ipc: ipc as unknown as MainHostDeps['ipc'], broadcast: push, window: () => undefined,
    readSettings: () => readExtensionsSettings(settings().extensions), writeSettings: s => { store.assign(['extensions'], writeExtensionsSettings(s)) },
    readFile: () => store.value, writeFile: f => { store.assign([], f) }, log, objects, daemon: extDaemon,
  })
  ext.configuration.registerConfiguration(CORE_SETTINGS)
  log(`main halves failed: ${JSON.stringify(ext.activate().failed)}`)
  const event = (e: unknown): void => push('tether:event', e)
  // The catalog of labels, as a device gets it: `house.labels` out of the tree the PC published, read again when the tree changes
  // (`house.labels.changed`), and put in the map of the desks, which never waits for it (src/remoted/afar/house.ts and the device's
  // remote/web/src/afar/house.ts).
  let map: object | undefined, labels: unknown[] | undefined, reading = false, old = true
  const withLabels = (m: object): object => (afar && labels ? { ...m, labels } : m)
  const readLabels = async (): Promise<void> => {
    if (!afar || reading) return
    reading = true
    try {
      while (old) {
        old = false
        const r = await request({ t: 'ext-request', ext: 'regency', name: 'tree.read', args: {} }) as { t: string; message?: string; result?: unknown }
        if (r.t === 'error') { log(`house.labels: ${r.message}`); continue }
        const next = houseLabels(r.result, home)?.map(l => ({ ...l, icon: 'tag' }))
        if (JSON.stringify(next) === JSON.stringify(labels)) continue
        labels = next
        if (map) event({ t: 'desks', map: withLabels(map) })
      }
    } finally { reading = false }
  }
  client.on('state', slot => event({ t: 'state', slot })); client.on('data', (slotId, data) => event({ t: 'data', slotId, data })); client.on('removed', slotId => event({ t: 'removed', slotId }))
  client.on('sessions-changed', v => event({ t: 'sessions-changed', v })); client.on('pause', batch => event({ t: 'pause', batch })); client.on('proc', proc => event({ t: 'proc', proc }))
  client.on('proc-removed', name => event({ t: 'proc-removed', name })); client.on('proc-data', (name, data) => event({ t: 'proc-data', name, data })); client.on('desks', m => { map = m ?? undefined; event({ t: 'desks', map: m && withLabels(m) }) })
  client.on('ext-event', e => { if (e.ext === 'regency' && e.name === 'tree.changed') { old = true; void readLabels() } extDaemon.event(e); event({ t: 'ext-event', ...e }) }); client.on('object', e => { ext.objectEvent(e); event({ t: 'object', ...e }) })
  extDaemon.connected() // the object mirrors read tetherd at their first use: this connection is already up

  const layout = join(home, 'layout.json')
  ipc.handle('layout:load', () => (afar ? null : loadLayoutFile(exec, layout)))
  ipc.handle('layout:save', (_e, l) => { if (afar) throw new Error(refuse('saveLayout')); return saveLayoutFile(exec, layout, l) })
  ipc.handle('layout:waiting-slots', () => []); ipc.handle('layout:backup', () => undefined)
  ipc.handle('tether:request', (_e, b) => {
    if (afar && NEVER.has(b.t) && !(b.t === 'attach' && b.observe)) return { t: 'error', id: 0, code: 'refused', message: refuse(b.t) }
    if (afar && COUNTED.has(b.t)) asked[b.t] = (asked[b.t] ?? 0) + 1
    if (afar && b.t === 'desks-get') return request(b).then(r => {
      const got = r as Reply & { desks?: object }
      if (!got.desks) return r
      map = got.desks
      void readLabels()
      return { ...got, desks: withLabels(map) }
    })
    return request(b)
  })
  ipc.on('tether:notice', (_e, n) => { if (n.t === 'input') client.input(n.slotId, n.data) })
  // The app's main turns this message into the `functions-offer` request; the bench offers no window function.
  ipc.on('functions:offer', () => { if (afar) refuse('functions-offer') })
  ipc.handle('tether:connection', () => ({ connected: true, pipe, pid: client.hello.pid, version: client.hello.version }))
  ipc.handle('recent:list', () => []); ipc.handle('derived-agents:list', () => ({ agents: [] }))
  ipc.handle('profiles:list', async () => ({ profiles: ((await request({ t: 'profiles-list' })) as { profiles?: unknown[] }).profiles ?? [] }))
  ipc.handle('terminal:get', () => normalizeAppearance(settings().terminal)); ipc.on('terminal:set', (_e, v) => { store.assign(['terminal'], v); push('tether:terminal', normalizeAppearance(v)) })
  ipc.handle('ui:get', () => normalizeUi(settings().ui)); ipc.on('ui:set', (_e, v) => { store.assign(['ui'], normalizeUi(v)); push('tether:ui', normalizeUi(v)) })
  ipc.handle('theme:get', () => { const setting = normalizeTheme(settings().theme); return { setting, scheme: setting === 'light' ? 'light' : 'dark' } })
  ipc.handle('confirmations:get', () => settings().confirmations ?? {}); ipc.handle('keybindings:read', () => ({ path: join(home, 'keybindings.json'), text: null }))
  ipc.handle('attention:get', () => ({ items: [], unseen: 0 })); ipc.handle('update:get', () => ({ current: '', kind: 'unknown', notes: [] }))
  ipc.handle('extensions:outside-list', () => ({ installed: [], removed: [], apart: [] })); ipc.handle('extensions:external-step', () => undefined)
  ipc.handle('settings:list', () => { const reg = ext.configuration; return { entries: reg.properties().map(p => ({ key: p.key, node: p.node, nodeTitle: p.node, schema: p.schema, value: reg.readAt(store.value, p.key), configured: reg.isConfigured(store.value, p.key) })), errors: [] } })
  ipc.handle('settings:set', (_e, k, v) => { const s = ext.configuration.schemaAt(k); if (!s || !isValidSetting(s, v)) return { ok: false, message: 'Valor inválido.' }; store.set(settingPath(k), v); return { ok: true } })
  ipc.handle('settings:file', () => ({ path: store.path, text: store.fileText, errors: [] }))
  registerFileOpen(ipc as never, {} as never); registerTerminalLinks(ipc as never)
  for (const c of ['update:ask-pending', 'tether-link:pending', 'hands-account:by-sign-in']) ipc.handle(c, () => undefined)
  ready()
  push('tether:connection', { connected: true, pipe, pid: client.hello.pid, version: client.hello.version })
}

const MIME: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }

function serve(afar: boolean): Promise<number> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname)
    if (path === '/afar/refused') { res.end(JSON.stringify(refused)); return }
    if (path === '/afar/asked') { res.end(JSON.stringify(asked)); return }
    if (path === '/afar/boot.js') {
      const extensions = (JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as { extensions?: unknown }).extensions ?? {}
      res.setHeader('content-type', 'text/javascript')
      res.end(`window.__afarBoot=${JSON.stringify({ afar, sync: { 'terminal:windows-pty-sync': windowsPtyFor(process.platform, release()), 'extsettings:get-sync': readExtensionsSettings(extensions), 'extensions:external-sync': [] } })}`)
      return
    }
    if (path === '/') { res.writeHead(302, { location: '/app/renderer/index.html' }); res.end(); return }
    const file = path === '/app/dist/preload-web.js' ? join(webDir, 'preload-web.js') : join(root, path)
    if (path.includes('..') || !/^\/(app\/(renderer|dist)|extensions|brand)\//.test(path) || !existsSync(file)) { res.writeHead(404); res.end(); return }
    res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream')
    if (!path.endsWith('index.html')) { res.end(readFileSync(file)); return }
    res.end(readFileSync(file, 'utf8')
      .replace('<meta charset="utf-8">', '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">')
      .replace('<script type="module"', '<script src="/afar/boot.js"></script><script src="../dist/preload-web.js"></script><script type="module"'))
  })
  server.on('upgrade', (req, socket) => {
    if (req.headers.origin !== `http://localhost:${(server.address() as AddressInfo).port}`) { socket.destroy(); return }
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64') // the public GUID of RFC 6455, no secret. secret-guard:allow
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const conn = new WsConn(socket as Socket)
    page(conn, afar).catch(e => { log(`page: ${(e as Error).stack}`); conn.close() })
  })
  return new Promise(r => server.listen(0, 'localhost', () => r((server.address() as AddressInfo).port)))
}

console.log(JSON.stringify({ pc: await serve(false), afar: await serve(true) }))
