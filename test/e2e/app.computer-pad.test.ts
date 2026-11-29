// The pad "Computador" (computer use, slice D2) against the real app (hidden window, private home and pipe, its own tetherd).
// One inert "soul" agent, Sonda, whose computer-use log is written into the test home before the pad opens (nobody touches
// the screen, the mouse or the keyboard: no tool call runs, the executor never starts):
//   1. the pad lists Sonda's recent actions, newest first, a page of 20 with "Mostrar mais antigas", the thumbnail an entry
//      names (request `shot`) drawn; the state "Com os agentes" and the global shortcut's line;
//   2. "Mostrar mais antigas" brings the rest (the log's `next`);
//   3. "Pausar" on the pad's header: the pad says "Pausado", the daemon is paused, "Retomar" is the header's action; "Retomar"
//      brings the agents back;
//   4. main's "pause" (what the frame's "Parar" and the shortcut send) pauses through the renderer;
//   5. no frame window ever appears (no agent holds the turn): the frame is for the proof with a real agent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, FAKE_SOUL_CMD, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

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

const pipe = `\\\\.\\pipe\\tether-cupad-${process.pid}`
const PAD = '[data-pad="computer.control"]'

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

async function launch(home: string): Promise<{ app: ElectronApplication; win: Page }> {
  const env = cleanEnv()
  for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_SOUL_CMD = FAKE_SOUL_CMD
  env.TETHER_DAEMON_START_TIMEOUT_MS = '90000'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(10_000)
  win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  try { await win.waitForSelector('#conn.on', { timeout: 30_000 }) } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
  return { app, win }
}

test('computer pad: the log by agent, a thumbnail, more, pause and resume', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cupad-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, win } = await launch(home))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const windows = (): Promise<number> => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    const pad = async (): Promise<PadTestView> => (await win.evaluate(() => window.__tether.computerPad()))!
    const status = async (): Promise<{ control: string }> => {
      const r = await win.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'status' }))
      return r.result as { control: string }
    }

    // An inert agent and its log: 25 entries, the newest one names a thumbnail.
    const sonda = await win.evaluate(async a => {
      const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: a, name: 'Sonda', start: true })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, home)
    await until('Sonda runs', async () => (await win.evaluate(() => window.__tether.slots())).find(s => s.slotId === sonda)?.status === 'running', 20_000)
    const jpeg = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(8 * 8 * 4, 200), { width: 8, height: 8 }).toJPEG(80).toString('base64'))
    const shotDir = join(home, 'computer', 'shots', sonda)
    mkdirSync(shotDir, { recursive: true })
    writeFileSync(join(shotDir, '1-1.jpg'), Buffer.from(jpeg, 'base64'))
    const logDir = join(home, 'computer', 'log')
    mkdirSync(logDir, { recursive: true })
    const t0 = Date.now() - 60_000
    const lines = Array.from({ length: 25 }, (_, i) => JSON.stringify({
      at: t0 + i * 1000, tool: i % 2 ? 'ComputerClick' : 'ComputerType', args: i % 2 ? { x: i, y: 2 * i } : { text: `linha ${i}` },
      ok: i !== 23, result: i === 23 ? 'janela sumiu' : `feito ${i}`, ms: 40 + i, control: 'agent',
      ...(i === 24 ? { shots: ['1-1.jpg'] } : {}),
    }))
    writeFileSync(join(logDir, `${sonda}.jsonl`), `${lines.join('\n')}\n`)

    // ---- 1. the pad: state, shortcut, the newest page, the thumbnail ----
    await win.evaluate(() => window.__tether.computerPadOpen())
    let v = await until('the log in the pad', async () => { const x = await pad(); return x?.agents.length === 1 && x.agents[0]!.entries.length === 20 ? x : undefined }, 20_000)
    assert.equal(v.mode, 'agent')
    assert.equal(v.label, 'Com os agentes')
    assert.ok(v.hint !== '', 'the shortcut line')
    console.log(`shortcut line: ${v.hint}`)
    assert.deepEqual(v.header, ['Pausar'])
    const a = v.agents[0]!
    assert.deepEqual([a.slotId, a.name, a.count, a.more], [sonda, 'Sonda', '25 ações', true])
    assert.deepEqual([a.entries[0]!.tool, a.entries[0]!.text, a.entries[0]!.shots], ['Digitar', 'feito 24', 1])
    assert.deepEqual([a.entries[1]!.outcome, a.entries[1]!.text], ['failed', 'Falhou: janela sumiu'])
    await until('the thumbnail decoded', async () => (await pad()).agents[0]!.entries[0]!.shotsLoaded === 1)

    // ---- 2. older entries ----
    await win.locator(`${PAD} .cu-more`).click()
    v = await until('the rest of the log', async () => { const x = await pad(); return x.agents[0]!.entries.length === 25 ? x : undefined })
    assert.equal(v.agents[0]!.more, false)
    assert.equal(v.agents[0]!.entries[24]!.text, 'feito 0')

    // ---- 3. pause and resume from the header ----
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Pausar"]`).click()
    v = await until('paused', async () => { const x = await pad(); return x.mode === 'paused' ? x : undefined })
    assert.equal(v.label, 'Pausado')
    assert.deepEqual(v.header, ['Retomar'])
    assert.equal((await status()).control, 'paused', 'the daemon is paused')
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed', async () => (await pad()).mode === 'agent')
    assert.equal((await status()).control, 'agent')

    // ---- 4. main's "pause" (the frame's button, the shortcut) goes through the renderer ----
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.send('ext:computer:pause') })
    await until('paused by main', async () => (await status()).control === 'paused')
    await until('the pad follows', async () => (await pad()).mode === 'paused')
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed again', async () => (await status()).control === 'agent')

    // ---- 5. no frame without a turn ----
    assert.equal(await windows(), 1, 'only the app window')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
