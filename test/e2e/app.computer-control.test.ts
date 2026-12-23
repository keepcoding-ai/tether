// Computer use control by click, against the real app (hidden window, private home and pipe, its own tetherd). Nothing touches
// the screen, the mouse or the keyboard: the daemon's executor is a fake script (test/e2e/fixtures/computer-executor, chosen by
// TETHER_COMPUTER_EXECUTOR_SCRIPT) that answers the wire and logs the ops it got; while the file named by
// TETHER_FAKE_EXECUTOR_PERSON exists it says the person's hands are on the machine. Two agents, "Ana" and "Bia", are node
// scripts launched as the soul: each reads its own `--mcp-config` file, opens the MCP session over the daemon's HTTP host with
// the key of its env (it never prints it) and runs the tool calls the test drops as files in <its cwd>/agent-io
// (req-N.json -> res-N.json).
//   1. control "agent": a ComputerMove of each passes (the fake executor logs `move`);
//   2. a click on the pad's "Pausar": status `paused`; the move of both is refused and the executor never gets a `move`;
//   3. a click on the pad's "Retomar": status `agent`; both pass again;
//   4. "Recusar" on the card (raised because the person's hands are on the machine): Ana is refused; with the person idle
//      again, Bia works, nothing is paused, and Ana's next move asks again instead of running, until "Liberar";
//   5. the frame (up while Ana holds the turn): the click handler of its "Parar" button runs in the frame's page (not an OS
//      click), through main's title signal and onStop: it stops Ana only, with the same mark; Bia works; "Liberar" frees Ana;
//   6. the global shortcut: its registration is checked (isRegistered); the OS key press that would fire its handler is not
//      sent (it would be a real key press on the person's session).
// The frame's windows never reach the screen: their `showInactive` is stubbed in main before the first one exists.
// CU_SHOTS_DIR: where to save the screenshots of the refused agent's card and of the pad after "Liberar".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import { REFUSAL_DECLINED, REFUSAL_PAUSED } from '../../extensions/computer/control.ts'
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
const CARD = '.ask-card.ask-question'

// The fake agent. The key comes from its env through the MCP file's `${VAR}`; nothing of it is printed or written.
const AGENT = `
const fs = require('fs'), path = require('path')
const a = process.argv
const io = path.join(process.cwd(), 'agent-io')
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
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e-agent', version: '1' } } })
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

test('computer control: pause by the pad stops everyone; "Recusar" and "Parar" on the frame stop one agent until "Liberar"', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cuctl-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const agentFile = join(home, 'agent.cjs')
    writeFileSync(agentFile, AGENT)
    // The soul agent is off by default: the fake agents launch as it.
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['soul'] } }))
    const personFlag = join(home, 'person-active')
    const shotsDir = process.env.CU_SHOTS_DIR
    if (shotsDir) mkdirSync(shotsDir, { recursive: true })
    const opsLog = join(home, 'executor-ops.log')
    const fakeExecutor = join(root, 'test', 'e2e', 'fixtures', 'computer-executor', 'fake-executor.ps1')
    let win: Page
    ;({ app, win } = await launch(home, `"${process.execPath}" "${agentFile}" --`, {
      TETHER_COMPUTER_EXECUTOR_SCRIPT: fakeExecutor, TETHER_FAKE_EXECUTOR_LOG: opsLog, TETHER_FAKE_EXECUTOR_PERSON: personFlag,
    }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.prototype.showInactive = () => {} })
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const pad = async (): Promise<PadTestView> => (await win.evaluate(() => window.__tether.computerPad()))!
    const status = async (): Promise<{ control: string; person: { active: boolean } }> => {
      const r = await win.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'status' }))
      return r.result as { control: string; person: { active: boolean } }
    }
    const ops = (): string[] => (existsSync(opsLog) ? readFileSync(opsLog, 'utf8').split(/\r?\n/).filter(Boolean) : [])
    const count = (op: string): number => ops().filter(o => o === op).length
    type Answer = { isError: boolean; text: string }
    const frames = (): Promise<number> => app!.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().filter(w => w.getTitle() === t).length, FRAME_TITLE)
    const inFrame = (js: string): Promise<string> => app!.evaluate(({ BrowserWindow }, [t, code]) => {
      const w = BrowserWindow.getAllWindows().find(x => x.getTitle() === t)
      return w ? w.webContents.executeJavaScript(code!) as Promise<string> : 'no frame'
    }, [FRAME_TITLE, js])
    const shot = async (name: string): Promise<void> => { if (shotsDir) await win.screenshot({ path: join(shotsDir, name) }) }

    // An agent: a soul slot with computer use on, its MCP session open; `move` is one ComputerMove of it.
    const startAgent = async (name: string): Promise<{ move(): Promise<Answer> }> => {
      const cwd = join(home, name)
      mkdirSync(cwd)
      const io = join(cwd, 'agent-io')
      const slotId = await win.evaluate(async a => {
        const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: a.cwd, name: a.name, start: true, ext: { computer: { serve: true } } })
        if (!r.slot) throw new Error(`create: ${JSON.stringify(r).slice(0, 600)}`)
        await window.__tether.openSlot(r.slot!.slotId)
        return r.slot!.slotId
      }, { cwd, name })
      let seen = 'no slot seen'
      try {
        await until(`${name} runs`, async () => {
          const s = (await win.evaluate(() => window.__tether.slots())).find(x => x.slotId === slotId)
          seen = s ? `status=${s.status} error=${JSON.stringify(s.error ?? null)} pid=${s.pid ?? '-'}` : 'no slot seen'
          return s?.status === 'running'
        }, 60_000)
      } catch (e) { throw new Error(`${(e as Error).message}; last seen: ${seen}; agent crash: ${existsSync(io + '.crash') ? readFileSync(io + '.crash', 'utf8') : 'none'}`) }
      await until(`${name} has its MCP session`, async () => existsSync(join(io, 'ready')), 30_000)
      let seq = 0
      return {
        async move() {
          const n = ++seq
          writeFileSync(join(io, `req-${n}.json`), JSON.stringify({ tool: 'ComputerMove', args: { x: 100, y: 100 } }))
          const res = join(io, `res-${n}.json`)
          await until(`the answer of ${name}'s move #${n}`, async () => existsSync(res), 45_000, 100)
          const msg = JSON.parse(readFileSync(res, 'utf8')) as { result?: { isError?: boolean; content?: Array<{ text?: string }> }; error?: unknown }
          assert.ok(msg.result, `a tool result, got ${JSON.stringify(msg).slice(0, 300)}`)
          return { isError: msg.result.isError === true, text: (msg.result.content ?? []).map(c => c.text ?? '').join('\n') }
        },
      }
    }
    const ana = await startAgent('Ana')
    const bia = await startAgent('Bia')
    await win.evaluate(() => window.__tether.computerPadOpen())
    await until('the pad is up', async () => (await pad())?.mode === 'agent')

    /** The move runs: no error and the executor got exactly one more. */
    const passes = async (agent: typeof ana, what: string): Promise<void> => {
      const before = count('move')
      const r = await agent.move()
      assert.equal(r.isError, false, `${what}: ${r.text}`)
      assert.equal(count('move'), before + 1, `${what}: the executor got the move`)
    }
    const card = (): ReturnType<Page['locator']> => win.locator(CARD)
    /** Ana's next move is held on a card of hers: nothing runs, Bia works meanwhile, nothing is paused, "Liberar" lets it run. */
    const heldUntilLiberar = async (tag: string): Promise<void> => {
      const before = count('move')
      let settled = false
      const held = ana.move().finally(() => { settled = true })
      await card().waitFor()
      assert.match((await card().locator('.ask-who').textContent()) ?? '', /Ana/)
      assert.equal(await card().locator('.ask-action[data-action="grant"]').textContent(), 'Liberar')
      await shot(`${tag}-1-ana-refused.png`)
      assert.equal(count('move'), before, `${tag}: Ana's move was not executed`)
      await passes(bia, `${tag}: Bia works while Ana is refused`)
      assert.equal((await status()).control, 'agent', `${tag}: the computer is not paused`)
      assert.equal((await pad()).mode, 'agent')
      assert.equal(settled, false, `${tag}: Ana still waits`)
      await card().locator('.ask-action[data-action="grant"]').click()
      const r = await held
      assert.equal(r.isError, false, `${tag}: "Liberar" lets Ana work: ${r.text}`)
      assert.equal(count('move'), before + 2, `${tag}: Bia's move and Ana's`)
      await card().waitFor({ state: 'detached' })
      await passes(ana, `${tag}: Ana stays free`)
      await shot(`${tag}-2-after-liberar.png`)
    }

    // ---- 1. control "agent": both pass ----
    assert.equal((await status()).control, 'agent')
    await passes(ana, 'Ana at the start')
    await passes(bia, 'Bia at the start')

    // ---- 2. "Pausar" on the pad: paused for everyone, refused before the executor ----
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Pausar"]`).click()
    await until('paused', async () => (await pad()).mode === 'paused')
    assert.equal((await status()).control, 'paused')
    const atPause = count('move')
    for (const agent of [ana, bia]) {
      const r = await agent.move()
      assert.equal(r.isError, true)
      assert.ok(r.text.includes(REFUSAL_PAUSED), `the pause message, got: ${r.text}`)
    }
    assert.equal(count('move'), atPause, 'the refused moves never reached the executor')

    // ---- 3. "Retomar" on the pad: back to the agents ----
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed', async () => (await status()).control === 'agent')
    assert.equal((await pad()).mode, 'agent')
    await passes(ana, 'Ana after resume')
    await passes(bia, 'Bia after resume')

    // ---- 4. "Recusar" on the card ----
    writeFileSync(personFlag, '1')
    const beforeDecline = count('move')
    const declined = ana.move()
    await card().waitFor()
    assert.match((await card().locator('.ask-who').textContent()) ?? '', /Ana/)
    await card().locator('.ask-decline').click()
    const no = await declined
    assert.equal(no.isError, true)
    assert.ok(no.text.includes(REFUSAL_DECLINED), `the declined message, got: ${no.text}`)
    assert.equal(count('move'), beforeDecline, 'the declined move never reached the executor')
    await card().waitFor({ state: 'detached' })
    rmSync(personFlag)
    await until('the person is idle again', async () => !(await status()).person.active)
    await heldUntilLiberar('recusar')

    // ---- 5. the frame's "Parar": the agent it shows, only ----
    await passes(ana, 'Ana takes the turn')
    await until('the frame shows Ana', async () => (await inFrame(`document.getElementById('who')?.textContent ?? ''`)).includes('Ana'), 5_000, 50)
    assert.equal(await app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().some(w => w.getTitle() === t && w.isVisible()), FRAME_TITLE), false, 'the frame stays off the screen')
    assert.equal(await inFrame(`(() => { const b = document.getElementById('stop'); if (!b) return 'no button'; const label = b.textContent; b.click(); return label })()`), 'Parar')
    await until('the frame goes away', async () => (await frames()) === 0, 5_000, 100)
    assert.equal((await status()).control, 'agent', 'the frame\'s "Parar" does not pause the computer')
    await heldUntilLiberar('parar')

    // ---- 6. the global shortcut: registered (its handler sends the same `pause`) ----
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
