// The notes and previews open in a pane from afar end to end (tether de bolso, item 6): a paired device, through the REAL relay
// and the real portal, lists the note panes the app's desk map names, reads a note, writes it over the base it read (the file
// on disk changes, items.changed arrives), is refused `conflict` over a stale base (nothing written), reads an image preview
// as bytes, and is refused `read-only` on a preview. The file's path, and the folder it lives in, never reach the device: not
// in an answer, not in an event. A tetherd of the bench in this process (own home and pipe, the note extension on, the
// remote's bench switches) and a test device holding a software presence credential. No agent runs.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/remote.notes.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { decodeOuter, OP_CODES, RES_STATUS, WS_SUBPROTOCOL, type Bytes } from '../../src/remote/index.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from '../unit/remoted.authenticator.ts'
import { benchHome, TestDevice, until, type DeviceSession, type FakeRelay } from '../unit/remoted.helpers.ts'

const root = resolve(import.meta.dirname, '..', '..')
/** The daemon's extensions that only add noise here. */
const OFF = ['web-bridge', 'browser']

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, any>

// ---- the device's leg: Node's WebSocket to the real relay (as in remote.direct) -----------------------------------------

class WsLeg {
  readonly inbox: ReturnType<typeof decodeOuter>[] = []
  closed = false
  route: number | undefined
  readonly #ws: WebSocket
  readonly #pending: Bytes[] = []
  #waiters: (() => void)[] = []

  constructor(url: string) {
    this.#ws = new WebSocket(url, WS_SUBPROTOCOL)
    this.#ws.binaryType = 'arraybuffer'
    this.#ws.onopen = () => { for (const b of this.#pending.splice(0)) this.#ws.send(b) }
    this.#ws.onmessage = (e: MessageEvent) => {
      if (!(e.data instanceof ArrayBuffer)) return
      this.inbox.push(decodeOuter('device', 'relay', new Uint8Array(e.data)))
      this.#wake()
    }
    this.#ws.onclose = () => { this.closed = true; this.#wake() }
    this.#ws.onerror = () => { this.closed = true; this.#wake() }
  }

  #wake(): void { for (const w of this.#waiters.splice(0)) w() }

  async next(ms = 5_000): Promise<ReturnType<typeof decodeOuter>> {
    const end = Date.now() + ms
    while (this.inbox.length === 0) {
      if (this.closed) throw new Error('device leg closed')
      if (Date.now() > end) throw new Error('device leg: nothing arrived')
      await new Promise<void>((r) => { this.#waiters.push(r); setTimeout(r, 50) })
    }
    return this.inbox.shift()!
  }

  send(bytes: Bytes): void {
    if (this.#ws.readyState === WebSocket.OPEN) this.#ws.send(bytes)
    else if (this.#ws.readyState === WebSocket.CONNECTING) this.#pending.push(bytes)
  }

  close(): void { if (!this.closed) { this.closed = true; this.#ws.close() } }
}

function spawnNode(args: string[], event: string, lines: string[]): Promise<{ proc: ChildProcess; line: Record<string, unknown> }> {
  return new Promise((resolveP, reject) => {
    const proc = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } })
    let pending = ''
    let done = false
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`${args[0]}: no ${event} in 15 s`)) } }, 15_000)
    proc.stdout!.on('data', (c: Buffer) => {
      pending += c.toString('utf8')
      let i
      while ((i = pending.indexOf('\n')) >= 0) {
        const l = pending.slice(0, i)
        pending = pending.slice(i + 1)
        lines.push(l)
        try {
          const j = JSON.parse(l) as Record<string, unknown>
          if (!done && j.event === event) { done = true; clearTimeout(timer); resolveP({ proc, line: j }) }
        } catch { /* not JSON */ }
      }
    })
    proc.stderr!.on('data', (c: Buffer) => lines.push(`[stderr] ${c.toString('utf8')}`))
    proc.on('exit', (code) => { if (!done) { done = true; clearTimeout(timer); reject(new Error(`${args[0]} exited ${code}: ${lines.join('\n')}`)) } })
  })
}

/** Our own bench process and its tree, by PID only. */
function killTree(p: ChildProcess | undefined): void {
  if (!p?.pid || p.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
  else p.kill('SIGKILL')
}

async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 150))
  }
}

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, 'localhost', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

describe('the notes open in a pane from afar end to end, through the real relay', () => {
  const home = benchHome('tether-remote-notes-')
  const pipe = uniquePipe(home)
  /** The folder of the person's files: a name of its own, so a leak of it is seen in any answer. */
  const folder = join(home, 'pastasecreta-obra')
  const notePath = join(folder, 'plano.md')
  const htmlPath = join(folder, 'pagina.html')
  const imgPath = join(folder, 'foto.png')
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 7, 7])
  const logs: string[] = []
  const relayLines: string[] = []
  const saved: Record<string, string | undefined> = {}
  /** Every body the device received: answers and events. */
  const seen: unknown[] = []
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let door: DoorHost | undefined
  let relay: ChildProcess | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let device: TestDevice
  let auth: SoftAuthenticator
  let s: DeviceSession

  const OP = (n: keyof typeof OP_CODES): number => OP_CODES[n]
  const req = async (n: keyof typeof OP_CODES, body: Record<string, unknown>, opts?: { actId: Bytes }): Promise<{ status: number; body: Record<string, any> }> => {
    const r = await s.request(OP(n), body, opts as never)
    seen.push(r.body)
    return r
  }
  const changes = (from: number, id: string): number =>
    s.events.slice(from).filter((e) => e.evt === EVT.itemsChanged.code && e.body.kind === 'note' && e.body.id === id).length
  const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')

  before(async () => {
    mkdirSync(folder, { recursive: true })
    writeFileSync(notePath, '# Plano\nprimeira versão\n')
    writeFileSync(htmlPath, '<p>oi</p>')
    writeFileSync(imgPath, PNG)
    const port = await freePort()
    const aud = `localhost:${port}`
    relay = (await spawnNode(['remote/relay/src/main.ts', 'serve', '--port', String(port), '--aud', aud], 'relay.listening', relayLines)).proc

    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: resolve(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' })

    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF, enabled: ['note'] })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false, transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    // The app's desk map: a note and its preview in a desk, an HTML preview, and an image preview in the drawer.
    const map: DeskMap = {
      desks: [{ id: 'd1', name: 'Obra', kind: 'queue', panes: [
        { id: 'note:n1', type: 'note', title: 'plano.md', file: notePath },
        { id: 'preview:p1', type: 'md-preview', title: 'Prévia: plano.md', file: notePath },
        { id: 'preview:h1', type: 'html-preview', title: 'Prévia: pagina.html', file: htmlPath },
      ] }],
      drawer: [{ id: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png', file: imgPath }],
    }
    await app.request({ t: 'desk-map', map })
    assert.equal((await ext(cli, 'list', {}, 'note').catch((e: Error) => ({ refused: e.message }))).refused !== undefined, true, 'a cli never reads the notes')

    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `ws://${aud}/v1/house`, webUrl: `${ORIGIN}/` }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await new Promise((res) => setTimeout(res, 200)) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    device = await TestDevice.make({ device: () => new WsLeg(`ws://${aud}/v1/device`), aud } as unknown as FakeRelay)
    const begun = await ext(app, 'pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Telefone das notas' })
    const digits = await sas
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'waiting-sas'; i++) await new Promise((res) => setTimeout(res, 100))
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits })
    const first = await done
    assert.ok(!('failed' in first), `pairing: ${JSON.stringify(first)}`)
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'done'; i++) await new Promise((res) => setTimeout(res, 100))
    auth = await registerAndUnlock(first, device.kD.pub)
    first.leg.close()
    const c = await device.connect()
    assert.ok(!('failed' in c), `session: ${JSON.stringify(c)}`)
    assert.equal((await present(c, auth)).status, RES_STATUS.ok, 'unlocked by the presence credential')
    s = c
  })

  after(async () => {
    s?.leg.close()
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    killTree(relay)
    for (const k of ['TETHER_TEST_REMOTE', 'TETHER_TEST_REMOTE_NOTICE', 'TETHER_TEST_REMOTE_TICK_MS']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('1. the device lists the note and preview panes, by pane, type, title and desk', async () => {
    const listed = await req('notes.list', {})
    assert.equal(listed.status, RES_STATUS.ok, JSON.stringify(listed.body))
    assert.deepEqual(listed.body.notes, [
      { paneId: 'note:n1', type: 'note', title: 'plano.md', desk: { id: 'd1', name: 'Obra' } },
      { paneId: 'preview:p1', type: 'md-preview', title: 'Prévia: plano.md', desk: { id: 'd1', name: 'Obra' } },
      { paneId: 'preview:h1', type: 'html-preview', title: 'Prévia: pagina.html', desk: { id: 'd1', name: 'Obra' } },
      { paneId: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png', desk: { id: 'drawer', name: 'Gaveta' } },
    ])
  })

  test('2. it reads a note and writes it over the base it read: the file changes, items.changed arrives, the new base reads back', async () => {
    const read = await req('notes.read', { paneId: 'note:n1' })
    assert.equal(read.status, RES_STATUS.ok, JSON.stringify(read.body))
    assert.deepEqual([read.body.kind, read.body.text, read.body.base], ['text', '# Plano\nprimeira versão\n', sha(readFileSync(notePath))])
    const from = s.events.length
    const text = '# Plano\nescrito de longe ✓\n'
    const wrote = await req('notes.write', { paneId: 'note:n1', text, base: read.body.base }, { actId: actId() })
    assert.equal(wrote.status, RES_STATUS.ok, JSON.stringify(wrote.body))
    assert.equal(readFileSync(notePath, 'utf8'), text, 'the file on the machine')
    assert.equal(wrote.body.base, sha(text))
    await until(() => (changes(from, 'note:n1') >= 1 && changes(from, 'preview:p1') >= 1) || undefined, 10_000, `items.changed\n${JSON.stringify(s.events.slice(from))}`)
    assert.equal((await req('notes.read', { paneId: 'note:n1' })).body.base, wrote.body.base)
    // The app saved the same note (its editor): the panes of the file hear of it from afar too.
    const fromApp = s.events.length
    await ext(app, 'saved', { path: notePath }, 'note')
    await until(() => changes(fromApp, 'note:n1') >= 1 || undefined, 10_000, 'items.changed of an app save')
  })

  test('3. over a stale base the write is a conflict and nothing is written', async () => {
    const read = await req('notes.read', { paneId: 'note:n1' })
    writeFileSync(notePath, 'o app gravou por cima\n')
    const refused = await req('notes.write', { paneId: 'note:n1', text: 'de longe, velho', base: read.body.base }, { actId: actId() })
    assert.deepEqual([refused.status, refused.body], [RES_STATUS.failed, { error: 'conflict' }])
    assert.equal(readFileSync(notePath, 'utf8'), 'o app gravou por cima\n', 'nothing written')
  })

  test('4. it reads an image preview as bytes and an HTML preview as text; a preview is read only', async () => {
    const img = await req('notes.read', { paneId: 'preview:i1' })
    assert.equal(img.status, RES_STATUS.ok, JSON.stringify(img.body))
    assert.deepEqual([img.body.kind, img.body.mime, img.body.size, img.body.base], ['image', 'image/png', PNG.length, sha(PNG)])
    assert.deepEqual(Uint8Array.from(Buffer.from(img.body.data as string, 'base64url')), PNG)
    const html = await req('notes.read', { paneId: 'preview:h1' })
    assert.deepEqual([html.body.kind, html.body.text], ['text', '<p>oi</p>'])
    const refused = await req('notes.write', { paneId: 'preview:h1', text: 'x', base: html.body.base }, { actId: actId() })
    assert.deepEqual([refused.status, refused.body], [RES_STATUS.failed, { error: 'read-only' }])
    assert.equal(readFileSync(htmlPath, 'utf8'), '<p>oi</p>')
    assert.equal((await req('notes.read', { paneId: 'note:nada' })).status, RES_STATUS.notFound)
  })

  test('5. no path ever reached the device: not the file, not its folder, not the home', async () => {
    const all = JSON.stringify([...seen, ...s.events.map((e) => e.body)])
    assert.ok(seen.length >= 10, `answers seen: ${seen.length}`)
    for (const leak of ['pastasecreta', home, home.replace(/\\/g, '\\\\'), notePath, imgPath]) assert.equal(all.includes(leak), false, `leak: ${leak}`)
  })
})
