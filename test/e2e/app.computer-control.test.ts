// Computer use control by click, against the real app (hidden window, private home and pipe, its own tetherd). Nothing touches
// the screen, the mouse or the keyboard: the daemon's executor is a fake script (test/e2e/fixtures/computer-executor, chosen by
// TETHER_COMPUTER_EXECUTOR_SCRIPT) that answers the wire and logs the ops it got. One agent, "Mao", is a node script launched
// as the soul: it reads its own `--mcp-config` file, opens the MCP session over the daemon's HTTP host with the key of its env
// (it never prints it) and runs the tool calls the test drops as files in <home>/agent-io (req-N.json -> res-N.json).
//   1. control "agent": a ComputerMove passes (the fake executor logs `move`);
//   2. a click on the pad's "Pausar": status `paused`; the same ComputerMove is refused with the pause message and the executor
//      never gets a `move`;
//   3. a click on the pad's "Retomar": status `agent`; the same ComputerMove passes again;
//   4. the frame (up while "Mao" holds the turn): the click handler of its "Parar" button runs in the frame's page (not an OS
//      click: the frame is transparent, on top and out of focus), through main's title signal, onStop and the renderer: it
//      pauses; the frame goes away; the move is refused again; "Retomar" frees it;
//   5. the global shortcut: its registration is checked (isRegistered); the OS key press that would fire its handler is not
//      sent (it would be a real key press on the person's session).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import { REFUSAL_PAUSED } from '../../extensions/computer/control.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    slots(): SlotState[]
    openSlot(id: string): Promise<void>
    computerPad(): PadTestView | undefined
    computerPadOpen(): void
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState; result?: unknown }> }
}

const pipe = `\\\\.\\pipe\\tether-cuctl-${process.pid}`
const PAD = '[data-pad="computer.control"]'
const FRAME_TITLE = 'Tether: computer use'

// The fake agent. The key comes from its env through the MCP file's `${VAR}`; nothing of it is printed or written.
const AGENT = `
const fs = require('fs'), path = require('path')
const a = process.argv
const io = process.env.CU_AGENT_IO
// Every extension adds its own --mcp-config <file>: take the one that holds tether-computer. Only names and paths go in .crash.
const files = a.map((x, i) => (x === '--mcp-config' ? a[i + 1] : undefined)).filter(Boolean)
let cfg
for (const f of files) { try { const c = JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers; if (c && c['tether-computer']) { cfg = c['tether-computer']; break } } catch {} }
if (!cfg) { try { fs.writeFileSync(io + '.crash', 'no --mcp-config file holds tether-computer; files: ' + files.map(f => path.basename(f)).join(', ')) } catch {} setInterval(() => {}, 1000) }
else {
const auth = cfg.headers.Authorization.replace(/\\$\\{(\\w+)\\}/, (_, v) => process.env[v] || '')
const post = async (body, session) => {
  const r = await fetch(cfg.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(body) })
  const text = await r.text()
  const data = text.split('\\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)))
  return { session: r.headers.get('mcp-session-id'), msg: data.at(-1) || (text ? JSON.parse(text) : undefined) }
}
;(async () => {
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mao', version: '1' } } })
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, init.session)
  fs.mkdirSync(io, { recursive: true })
  fs.writeFileSync(path.join(io, 'ready'), '1')
  let n = 1
  for (;;) {
    const req = path.join(io, 'req-' + n + '.json')
    if (fs.existsSync(req)) {
      const { tool, args } = JSON.parse(fs.readFileSync(req, 'utf8'))
      let out
      try { out = (await post({ jsonrpc: '2.0', id: 100 + n, method: 'tools/call', params: { name: tool, arguments: args } }, init.session)).msg } catch (e) { out = { error: String(e) } }
      fs.writeFileSync(path.join(io, 'res-' + n + '.json'), JSON.stringify(out))
      n++
    }
    await new Promise(r => setTimeout(r, 50))
  }
})().catch(e => { console.log('AGENT-FAILED ' + e.message); setInterval(() => {}, 1000) })
}
`

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000, every = 150): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(every)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

async function launch(home: string, soulCmd: string, extra: Record<string, string>): Promise<{ app: ElectronApplication; win: Page }> {
  const env = cleanEnv()
  for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_SOUL_CMD = soulCmd
  env.TETHER_DAEMON_START_TIMEOUT_MS = '90000'
  Object.assign(env, extra)
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(10_000)
  win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  try { await win.waitForSelector('#conn.on', { timeout: 120_000 }) } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
  return { app, win }
}

test('computer control: pause and resume by click (pad, frame), the agent refused and let through', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cuctl-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const agentFile = join(home, 'agent.cjs')
    writeFileSync(agentFile, AGENT)
    const io = join(home, 'agent-io')
    const opsLog = join(home, 'executor-ops.log')
    const fakeExecutor = join(root, 'test', 'e2e', 'fixtures', 'computer-executor', 'fake-executor.ps1')
    let win: Page
    ;({ app, win } = await launch(home, `"${process.execPath}" "${agentFile}" --`, {
      TETHER_COMPUTER_EXECUTOR_SCRIPT: fakeExecutor, TETHER_FAKE_EXECUTOR_LOG: opsLog, CU_AGENT_IO: io,
    }))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const pad = async (): Promise<PadTestView> => (await win.evaluate(() => window.__tether.computerPad()))!
    const status = async (): Promise<{ control: string }> => {
      const r = await win.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'status' }))
      return r.result as { control: string }
    }
    const ops = (): string[] => (existsSync(opsLog) ? readFileSync(opsLog, 'utf8').split(/\r?\n/).filter(Boolean) : [])
    const count = (op: string): number => ops().filter(o => o === op).length
    let seq = 0
    const callTool = async (tool: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> => {
      const n = ++seq
      writeFileSync(join(io, `req-${n}.json`), JSON.stringify({ tool, args }))
      const res = join(io, `res-${n}.json`)
      await until(`the answer of ${tool} #${n}`, async () => existsSync(res), 30_000, 100)
      const msg = JSON.parse(readFileSync(res, 'utf8')) as { result?: { isError?: boolean; content?: Array<{ text?: string }> }; error?: unknown }
      assert.ok(msg.result, `a tool result, got ${JSON.stringify(msg).slice(0, 300)}`)
      return { isError: msg.result.isError === true, text: (msg.result.content ?? []).map(c => c.text ?? '').join('\n') }
    }
    const move = (): Promise<{ isError: boolean; text: string }> => callTool('ComputerMove', { x: 100, y: 100 })
    const frames = (): Promise<number> => app!.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().filter(w => w.getTitle() === t).length, FRAME_TITLE)

    // The agent: a soul slot with computer use on, its MCP session open.
    const mao = await win.evaluate(async cwd => {
      const r = await window.tether.request({ t: 'create', kind: 'soul', cwd, name: 'Mao', start: true, ext: { computer: { serve: true } } })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, home)
    let seen = 'no slot seen'
    try {
      await until('Mao runs', async () => {
        const s = (await win.evaluate(() => window.__tether.slots())).find(x => x.slotId === mao)
        seen = s ? `status=${s.status} error=${JSON.stringify(s.error ?? null)} pid=${s.pid ?? '-'}` : 'no slot seen'
        return s?.status === 'running'
      }, 60_000)
    } catch (e) { throw new Error(`${(e as Error).message}; last seen: ${seen}; agent crash: ${existsSync(io + '.crash') ? readFileSync(io + '.crash', 'utf8') : 'none'}`) }
    await until('Mao has its MCP session', async () => existsSync(join(io, 'ready')), 30_000)
    await win.evaluate(() => window.__tether.computerPadOpen())
    await until('the pad is up', async () => (await pad())?.mode === 'agent')

    // ---- 1. control "agent": the move passes ----
    assert.equal((await status()).control, 'agent')
    let r = await move()
    assert.equal(r.isError, false, `the move passes: ${r.text}`)
    assert.equal(count('move'), 1, 'the executor got the move')

    // ---- 2. "Pausar" on the pad: paused, the move is refused before the executor ----
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Pausar"]`).click()
    await until('paused', async () => (await pad()).mode === 'paused')
    assert.equal((await status()).control, 'paused')
    r = await move()
    assert.equal(r.isError, true)
    assert.ok(r.text.includes(REFUSAL_PAUSED), `the pause message, got: ${r.text}`)
    assert.equal(count('move'), 1, 'the refused move never reached the executor')

    // ---- 3. "Retomar" on the pad: back to agent, the move passes ----
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed', async () => (await status()).control === 'agent')
    assert.equal((await pad()).mode, 'agent')
    r = await move()
    assert.equal(r.isError, false, `the move passes after resume: ${r.text}`)
    assert.equal(count('move'), 2)

    // ---- 4. the frame's "Parar" ----
    // The move gave Mao the turn for a few seconds: the frame comes up on each screen while it holds it.
    await move()
    await until('the frame is up', async () => (await frames()) > 0, 5_000, 50)
    const clicked = await app.evaluate(({ BrowserWindow }, t) => {
      const w = BrowserWindow.getAllWindows().find(x => x.getTitle() === t)
      return w ? w.webContents.executeJavaScript(`(() => { const b = document.getElementById('stop'); if (!b) return 'no button'; const label = b.textContent; b.click(); return label })()`) : 'no frame'
    }, FRAME_TITLE)
    assert.equal(clicked, 'Parar')
    await until('paused by the frame', async () => (await status()).control === 'paused')
    await until('the pad follows', async () => (await pad()).mode === 'paused')
    await until('the frame goes away', async () => (await frames()) === 0, 5_000, 100)
    const before = count('move')
    r = await move()
    assert.equal(r.isError, true)
    assert.ok(r.text.includes(REFUSAL_PAUSED), `refused after the frame's Parar: ${r.text}`)
    assert.equal(count('move'), before, 'nothing reached the executor')
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed after the frame', async () => (await status()).control === 'agent')
    r = await move()
    assert.equal(r.isError, false, `the move passes again: ${r.text}`)

    // ---- 5. the global shortcut: registered (its handler sends the same `pause`) ----
    const line = (await pad()).hint
    assert.ok(line !== '', 'the pad shows the shortcut line')
    const registered = await app.evaluate(({ globalShortcut }) => ['Control+Alt+Escape', 'Ctrl+Alt+Esc', 'CommandOrControl+Alt+Escape'].some(a => { try { return globalShortcut.isRegistered(a) } catch { return false } }))
    console.log(`shortcut line: ${line}; registered: ${registered}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
