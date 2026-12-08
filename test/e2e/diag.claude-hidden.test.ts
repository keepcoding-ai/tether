// DIAGNOSTIC draft (not for commit): real Claude Code (haiku) answering while its tab is hidden; dumps both buffers.
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'
import { CLAUDE_DIALECT } from './harness.ts'

declare const window: {
  tether: { request(b: unknown): Promise<{ t: string; slot?: { slotId: string } }> }
  __tether: { connection(): { pid?: number } | undefined; openSlot(id: string): void; activate(id: string): void; text(id: string): string; termSize(id: string): { cols: number; rows: number } | undefined; termOptions(id: string): { renderer: string } | undefined; buffers(id: string): { active: string; normal: string[]; alt: string[] } | undefined }
}
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const TRUST = /trust this folder/i
const TRUST_YES = /^\s*❯\s*Yes, I trust/m
const hasPrompt = (text: string): boolean => { const lines = text.split('\n'); return lines.some((_, i) => CLAUDE_DIALECT.isPrompt(lines, i)) }
const busy = (text: string): boolean => CLAUDE_DIALECT.busy(text, '')

test('diag: claude answering in a hidden tab', { timeout: 600_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-diagclaude-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-diagclaude-work-'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = `\\\\.\\pipe\\tether-diagclaude-${process.pid}`; env.TETHER_HOME = home; env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_CLAUDE_ARGS = '--model haiku'
  ptydEnv(env, undefined)
  const app: ElectronApplication = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const daemons: Owned[] = []
  const out = process.env.DIAG_OUT!
  const tag = process.env.DIAG_TAG ?? 'x'
  try {
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', e => console.error('renderer error: ' + e.message))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const text = (id: string): Promise<string> => page.evaluate(id => window.__tether.text(id), id)
    const until = async (id: string, cond: (t: string) => boolean, ms: number, quiet = 0): Promise<string> => {
      const end = Date.now() + ms; let last = ''; let since = Date.now()
      for (;;) { const t = await text(id); if (t !== last) { last = t; since = Date.now() } if (cond(t) && Date.now() - since >= quiet) return t; if (Date.now() > end) throw new Error('timeout\n' + t); await sleep(200) }
    }
    const made = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'claude', cwd, start: true }), work)
    const a = made.slot!.slotId
    await page.evaluate(id => window.__tether.openSlot(id), a)
    const sh = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), work)
    const b = sh.slot!.slotId
    await page.evaluate(id => window.__tether.openSlot(id), b)
    await page.evaluate(id => window.__tether.activate(id), a)
    const focus = (): Promise<void> => page.locator(`.panel[data-slot-id="${a}"] .panel-term`).click()
    await until(a, t => TRUST.test(t) || hasPrompt(t), 90_000)
    if (TRUST.test(await text(a))) {
      await focus(); await until(a, () => true, 5000, 500)
      for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); await sleep(600); if (TRUST_YES.test(await text(a))) break }
      await page.keyboard.press('Enter')
    }
    await until(a, t => hasPrompt(t) && !busy(t), 90_000, 1500)
    const size = (): Promise<unknown> => page.evaluate(id => ({ s: window.__tether.termSize(id), r: window.__tether.termOptions(id)?.renderer, buf: window.__tether.buffers(id)?.active }), a)
    console.log('ready', JSON.stringify(await size()))
    await page.evaluate(id => { const w = window as unknown as { __trace: string[] }; w.__trace = []; let last = ''; const t0 = Date.now(); setInterval(() => { const s = window.__tether.termSize(id); const r = window.__tether.termOptions(id)?.renderer; const bb = window.__tether.buffers(id)?.active; const k = `${s?.cols}x${s?.rows} ${r} ${bb}`; if (k !== last) { last = k; w.__trace.push(`${Date.now() - t0} ${k}`) } }, 50) }, a)
    await focus()
    await page.keyboard.type('Sem usar ferramentas, escreva 30 paragrafos numerados, de 4 linhas cada, sobre a historia dos terminais de computador.', { delay: 5 })
    await sleep(500)
    await page.keyboard.press('Enter')
    await until(a, t => busy(t), 30_000)
    console.log('busy', JSON.stringify(await size()))
    await sleep(3000)
    await page.evaluate(id => window.__tether.activate(id), b) // hide a
    await sleep(Number(process.env.DIAG_HIDDEN_MS ?? 60_000))
    console.log('hidden', JSON.stringify(await size()))
    await page.evaluate(id => window.__tether.activate(id), a)
    await sleep(500)
    console.log('shown', JSON.stringify(await size()))
    await until(a, t => hasPrompt(t) && !busy(t), 240_000, 3000)
    console.log((await page.evaluate(() => (window as unknown as { __trace: string[] }).__trace)).join(' | '))
    const bufs = await page.evaluate(id => window.__tether.buffers(id), a)
    writeFileSync(join(out, `claude-${tag}-normal.txt`), bufs!.normal.join('\n'))
    writeFileSync(join(out, `claude-${tag}-alt.txt`), bufs!.alt.join('\n'))
    const all = bufs!.normal.join('\n') + '\n' + bufs!.alt.join('\n')
    console.log(`active=${bufs!.active} normal=${bufs!.normal.length} alt=${bufs!.alt.length} bypass=${(all.match(/bypass permissions/g) ?? []).length} esc=${(all.match(/esc to interrupt/g) ?? []).length}`)
  } finally {
    await killElectron(app, root).catch(e => console.error(String(e)))
    await stopPtyd(home).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    await sleep(1500)
    for (const d of [home, work]) try { rmSync(d, { recursive: true, force: true }) } catch { /* left */ }
  }
})
