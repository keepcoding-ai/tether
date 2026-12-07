// M7c of the management pads, Computador on the common mold, against the real app (hidden window, private home and pipe, its own
// tetherd). Nothing touches the screen, the mouse or the keyboard: the daemon's executor is a fake script (as in
// app.computer-control.test.ts) and the agent "Mao" is a node script that opens the MCP session and runs the tool calls the test
// drops as files. A third agent's sessions are written into the home before the app opens (ended ones, with their screens).
//   1. the list: Mao's live session (one move: it holds the mouse for 3 s) is "in use", its bar ⏹ Parar and ▶; the earlier
//      agent's sessions that ended by themselves are abandoned, their bar ✕ Fechar and ▶; the one its agent closed is in the
//      Fechados; "Limpar 2" on the earlier agent's header and its ⋯ ("Fechar tudo") on hover;
//   2. ⏹ on the session Mao holds asks first (Manter changes nothing); Parar stops it at the daemon (closed by the person, the
//      turn goes back), and Desfazer puts it on the list again as ended;
//   3. ✕ on an abandoned session closes it with no question, at the daemon (closed by the person); Desfazer reopens it;
//   4. "Limpar 2" on the earlier agent's header closes its abandoned sessions with no question; Desfazer brings both back;
//   5. the row's ⋯ holds "Exportar sessão"; ▶ opens the replay; the Fechados show what was closed and by whom.
// Shots at the pad's real width (330 px) go to TETHER_PAD_SHOTS: list, group-hover, confirm, undo and closed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import type { ComputerSession } from '../../extensions/computer/sessions.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions, writeShots } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    slots(): SlotState[]
    openSlot(id: string): Promise<void>
    computerPad(reset?: boolean): PadTestView | undefined
    computerPadOpen(): void
    computerPadExpand(owner: string): void
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState; result?: unknown }> }
}

const pipe = `\\\\.\\pipe\\tether-cupad-m7c-${process.pid}`
const PAD = '[data-pad="computer.control"]'
const SHOTS = process.env.TETHER_PAD_SHOTS
const ANTIGO = 'antigo-cu'

// The fake agent: its MCP session over the daemon's HTTP host with the key of its env (never printed); the tool calls come as files.
const AGENT = `
const fs = require('fs'), path = require('path')
const a = process.argv
const io = process.env.CU_AGENT_IO
const files = a.map((x, i) => (x === '--mcp-config' ? a[i + 1] : undefined)).filter(Boolean)
let cfg
for (const f of files) { try { const c = JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers; if (c && c['tether-computer']) { cfg = c['tether-computer']; break } } catch {} }
if (!cfg) { try { fs.writeFileSync(io + '.crash', 'no --mcp-config file holds tether-computer') } catch {} setInterval(() => {}, 1000) }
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

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000, every = 100): Promise<T> {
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

test('computer pad M7c: the common mold (row bar, scopes, close at the daemon, confirm, undo)', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cupad-m7c-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const agentFile = join(home, 'agent.cjs')
    writeFileSync(agentFile, AGENT)
    const io = join(home, 'agent-io')
    const fakeExecutor = join(root, 'test', 'e2e', 'fixtures', 'computer-executor', 'fake-executor.ps1')
    // The earlier agent's sessions, before the daemon starts: two that ended by themselves (the control went back after an error;
    // its agent left) and one its agent closed. The seed gives them the same screens as the pad shows.
    const t0 = Date.now() - 2 * 3_600_000
    const seeded = seedSessions(home, [
      { slotId: ANTIGO, name: 'Antigo', startedAt: t0, actions: 8, shotsAt: [0, 3], failAt: [5], closedBy: 'idle', lastError: 'janela sumiu' },
      { slotId: ANTIGO, name: 'Antigo', startedAt: t0 - 3_600_000, actions: 4, shotsAt: [1], closedBy: 'ended' },
      { slotId: ANTIGO, name: 'Antigo', startedAt: t0 - 2 * 3_600_000, actions: 3, shotsAt: [2], closedBy: 'agent' },
    ])
    const [idleS, endedS, agentS] = seeded as [typeof seeded[0], typeof seeded[0], typeof seeded[0]]
    let win: Page
    ;({ app, win } = await launch(home, `"${process.execPath}" "${agentFile}" --`, { TETHER_COMPUTER_EXECUTOR_SCRIPT: fakeExecutor, TETHER_FAKE_EXECUTOR_LOG: join(home, 'executor-ops.log'), CU_AGENT_IO: io }))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    const jpeg = await app.evaluate(({ nativeImage }) => {
      const w = 320, h = 180, buf = Buffer.alloc(w * h * 4)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const inWin = x > 30 && x < 290 && y > 20 && y < 160, bar = inWin && y < 34
        const v = bar ? 210 : inWin ? 243 : 28
        const o = (y * w + x) * 4
        buf[o] = v; buf[o + 1] = v; buf[o + 2] = inWin ? v : 34; buf[o + 3] = 255
      }
      return nativeImage.createFromBitmap(buf, { width: w, height: h }).toJPEG(80).toString('base64')
    })
    writeShots(home, seeded, jpeg)
    const pad = async (): Promise<PadTestView> => (await win.evaluate(() => window.__tether.computerPad()))!
    const sessions = async (): Promise<ComputerSession[]> => (await win.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'sessions' }))).result as ComputerSession[]
    const status = async (): Promise<{ control: string; turn: { slotId: string } | null }> => (await win.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'status' }))).result as { control: string; turn: { slotId: string } | null }
    const shotsDir = SHOTS
    // The pad at its real width (330 px), the way a person keeps it beside the work.
    const snap = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      const el = win.locator(`section${PAD}`)
      await el.evaluate(e => { (e as HTMLElement).style.width = '330px'; (e as HTMLElement).style.maxWidth = '330px' })
      await sleep(600)
      writeFileSync(join(shotsDir, `${name}.png`), await el.screenshot())
      await el.evaluate(e => { (e as HTMLElement).style.width = ''; (e as HTMLElement).style.maxWidth = '' })
    }
    let seq = 0
    const callTool = async (tool: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> => {
      const n = ++seq
      writeFileSync(join(io, `req-${n}.json`), JSON.stringify({ tool, args }))
      const res = join(io, `res-${n}.json`)
      await until(`the answer of ${tool} #${n}`, async () => existsSync(res), 30_000, 100)
      const msg = JSON.parse(readFileSync(res, 'utf8')) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }
      assert.ok(msg.result, 'a tool result')
      return { isError: msg.result.isError === true, text: (msg.result.content ?? []).map(c => c.text ?? '').join('\n') }
    }

    // The agent: a soul slot with computer use on, its MCP session open.
    const mao = await win.evaluate(async cwd => {
      const r = await window.tether.request({ t: 'create', kind: 'soul', cwd, name: 'Mao', start: true, ext: { computer: { serve: true } } })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, home)
    await until('Mao runs', async () => (await win.evaluate(() => window.__tether.slots())).find(x => x.slotId === mao)?.status === 'running', 60_000)
    await until('Mao has its MCP session', async () => existsSync(join(io, 'ready')), 30_000)
    await win.evaluate(() => window.__tether.computerPadOpen())
    const rowOf = (v: PadTestView, id: string) => v.rows.find(r => r.kind === 'item' && r.id === id)
    const rowSel = (id: string): string => `${PAD} .rpad-row[data-key="r:${id}"]`
    const move = async (): Promise<void> => { const r = await callTool('ComputerMove', { x: 100, y: 100 }); assert.equal(r.isError, false, r.text) }

    // ---- 1. the list ----
    let v = await until('the earlier agent\'s sessions', async () => { const x = await pad(); return x?.view.footer.startsWith('Fechados 1 ') && rowOf(x, idleS.id) ? x : undefined }, 30_000)
    assert.deepEqual([rowOf(v, idleS.id)!.use, rowOf(v, idleS.id)!.bar], ['abandoned', 'resource.close,computer.replay,more'], 'ended by itself: abandoned, ✕ and ▶')
    assert.deepEqual([rowOf(v, endedS.id)!.use], ['abandoned'])
    assert.equal(rowOf(v, agentS.id), undefined, 'the one its agent closed is in the Fechados')
    assert.equal(rowOf(v, idleS.id)!.actions, '8 ações')
    assert.equal(rowOf(v, idleS.id)!.failures, '1 falha')
    assert.equal(rowOf(v, idleS.id)!.duration, '7 min')
    await move()
    await win.evaluate(o => window.__tether.computerPadExpand(o), mao)
    v = await until('Mao\'s live session, in use', async () => { const x = await pad(); const r = x.rows.find(y => y.kind === 'item' && y.state === 'active'); return r?.use === 'use' ? x : undefined }, 5_000, 50)
    const live = v.rows.find(r => r.kind === 'item' && r.state === 'active')!
    assert.equal(live.bar, 'resource.close,computer.replay,more', 'a live session: ⏹ and ▶')
    assert.equal(await win.locator(`${rowSel(live.id!)} [data-ract="resource.close"]`).getAttribute('title'), 'Parar')
    assert.equal(await win.locator(`${rowSel(idleS.id)} [data-ract="resource.close"]`).getAttribute('title'), 'Fechar')
    await win.hover(rowSel(idleS.id))
    await snap('list')
    await win.hover(`${PAD} .rpad-row[data-key="g:${ANTIGO}"]`)
    assert.match((await win.locator(`${PAD} .rpad-row[data-key="g:${ANTIGO}"] .rpad-gclean`).textContent()) ?? '', /Limpar 2/)
    await snap('group-hover')

    // ---- 2. ⏹ on the session Mao holds: asks first; Manter changes nothing; Parar stops it at the daemon ----
    const stopLive = async (): Promise<void> => {
      for (let i = 0; i < 4; i++) {
        await move()
        const asked = await win.evaluate(sel => {
          const b = document.querySelector<HTMLElement>(`${sel} .rpad-item[data-state="active"][data-use="use"] [data-ract="resource.close"]`)
          if (b) b.click()
          return !!b
        }, PAD)
        if (asked) return
      }
      throw new Error('the live session never showed as in use')
    }
    await stopLive()
    await until('the question', async () => (await win.locator(`${PAD} .rpad-confirm`).count()) > 0, 3_000, 50)
    assert.match((await win.locator(`${PAD} .rpad-confirm-title`).textContent()) ?? '', /^Fechar .+, que Mao está usando\?$/)
    await snap('confirm')
    await win.keyboard.press('Escape')
    await until('Manter', async () => (await win.locator(`${PAD} .rpad-confirm`).count()) === 0)
    assert.equal((await sessions()).find(s => s.id === live.id)!.state, 'active', 'Manter: still running')
    await stopLive()
    await until('the question again', async () => (await win.locator(`${PAD} .rpad-confirm`).count()) > 0, 3_000, 50)
    await win.locator(`${PAD} .rpad-confirm-act`).click()
    await until('stopped at the daemon', async () => { const s = (await sessions()).find(x => x.id === live.id); return s?.state === 'closed' && s.closedBy === 'user' ? s : undefined })
    assert.equal((await status()).turn, null, 'the turn went back')
    v = await until('the undo line', async () => { const x = await pad(); return x.undo !== '' && !rowOf(x, live.id!) ? x : undefined })
    assert.match(v.undo, /^Fechado: Sessão das [0-9][0-9]:[0-9][0-9]$/)
    await snap('undo')
    await win.locator(`${PAD} .rpad-undo-btn`).click()
    v = await until('back on the list as ended', async () => { const x = await pad(); return rowOf(x, live.id!)?.use === 'abandoned' ? x : undefined })
    assert.equal((await sessions()).find(s => s.id === live.id)!.closedBy, 'ended')

    // ---- 3. ✕ on an abandoned session: no question, at the daemon; Desfazer ----
    await win.hover(rowSel(endedS.id))
    await win.locator(`${rowSel(endedS.id)} [data-ract="resource.close"]`).click()
    await until('closed by the person', async () => (await sessions()).find(s => s.id === endedS.id)?.closedBy === 'user')
    assert.equal(await win.locator(`${PAD} .rpad-confirm`).count(), 0, 'nothing in use: no question')
    await until('off the list, undo offered', async () => { const x = await pad(); return !rowOf(x, endedS.id) && x.undo !== '' ? x : undefined })
    await win.locator(`${PAD} .rpad-undo-btn`).click()
    await until('reopened', async () => { const s = (await sessions()).find(x => x.id === endedS.id); return s?.closedBy === 'ended' ? s : undefined })
    await until('back on the list', async () => rowOf(await pad(), endedS.id)?.use === 'abandoned')

    // ---- 4. "Limpar N" on the earlier agent's header: its abandoned, no question; Desfazer ----
    await win.hover(`${PAD} .rpad-row[data-key="g:${ANTIGO}"]`)
    await win.locator(`${PAD} .rpad-row[data-key="g:${ANTIGO}"] .rpad-gclean`).click()
    await until('both closed by the person', async () => (await sessions()).filter(s => s.slotId === ANTIGO && s.closedBy === 'user').length === 2)
    await until('off the list', async () => { const x = await pad(); return !rowOf(x, idleS.id) && !rowOf(x, endedS.id) ? x : undefined })
    await snap('closed-by-clean')
    await win.locator(`${PAD} .rpad-undo-btn`).click()
    await until('both back', async () => { const x = await pad(); return rowOf(x, idleS.id)?.use === 'abandoned' && rowOf(x, endedS.id)?.use === 'abandoned' ? x : undefined })

    // ---- 5. the ⋯ holds "Exportar sessão"; ▶ is the replay; the Fechados say who closed what ----
    await win.hover(rowSel(idleS.id))
    await win.locator(`${rowSel(idleS.id)} [data-ract="more"]`).click()
    await until('the row menu', async () => (await win.locator('text=Exportar sessão').count()) > 0)
    await win.keyboard.press('Escape')
    await win.hover(rowSel(idleS.id))
    await win.locator(`${rowSel(idleS.id)} [data-ract="computer.replay"]`).click()
    await until('the replay', async () => { const x = await pad(); return x.view.mode === 'detail' && x.replay && !x.replay.loading ? x : undefined })
    await win.keyboard.press('Escape')
    await until('the list again', async () => (await pad()).view.mode === 'list')
    await win.locator(`${PAD} .rpad-foot-label`).click()
    await until('the Fechados', async () => { const x = await pad(); return x.view.mode === 'closed' && x.view.closedRows >= 1 })
    const notes = await win.evaluate(sel => [...document.querySelectorAll<HTMLElement>(`${sel} .rpad-closed .rpad-row .rpad-sub`)].map(e => e.textContent ?? ''), PAD)
    assert.ok(notes.some(n => /fechou ao terminar/.test(n)), `the one its agent closed: ${notes.join(' | ')}`)
    assert.ok(notes.every(n => /(< 1|\d+) min/.test(n)), `every closed row keeps the session's duration: ${notes.join(' | ')}`)
    await snap('computer-closed')
    await win.keyboard.press('Escape')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
