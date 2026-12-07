// DIAGNOSTIC draft: a hidden terminal fed Claude-Code-like output; logs sizes and counts footer copies in the buffer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { SCROLLBACK_RANGE } from '../../app/shared/terminal-theme.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

declare const window: {
  tether: { request(b: unknown): Promise<{ t: string; slot?: { slotId: string } }>; notice(n: unknown): void }
  __tether: { connection(): { pid?: number } | undefined; openSlot(id: string): void; activate(id: string): void; text(id: string): string; termSize(id: string): { cols: number; rows: number } | undefined; desks(): { id: string; panes: string[] }[]; switchDesk(id: string): void; termOptions(id: string): { renderer: string } | undefined }
}
declare const document: { querySelector(s: string): { checkVisibility(o?: unknown): boolean } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

test('diag: hidden terminal with a live footer', { timeout: 240_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-printdiag-'))
  copyFileSync(join(import.meta.dirname, 'fixtures', 'live-footer.cjs'), join(home, 'live-footer.cjs'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ terminal: { scrollback: SCROLLBACK_RANGE.max } }))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = `\\\\.\\pipe\\tether-printdiag-${process.pid}`; env.TETHER_HOME = home; env.TETHER_E2E_HIDDEN = '1'
  const app: ElectronApplication = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const daemons: Owned[] = []
  try {
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', e => console.error('renderer error: ' + e.message))
    page.on('console', m => { if (/xterm|webgl|error/i.test(m.text())) console.log('console: ' + m.text()) })
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    daemons.push(await claim(pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const shell = async (): Promise<string> => {
      if (process.env.DIAG_MODE === 'reload') {
        const before = await page.evaluate(() => (window as unknown as { __tether: { panelIds(): string[] } }).__tether.panelIds())
        await page.click('#btn-new')
        await page.waitForSelector('#dlg-new[open]')
        await page.fill('#dlg-new .ch-path-input', home)
        await page.click('#dlg-new .ch-item[data-id="powershell"]')
        await page.click('#dlg-new .btn.primary.go')
        await page.waitForFunction(before => (window as unknown as { __tether: { panelIds(): string[] } }).__tether.panelIds().some(id => !before.includes(id)), before)
        const id = (await page.evaluate(() => (window as unknown as { __tether: { panelIds(): string[] } }).__tether.panelIds())).find(id => !before.includes(id))!
        await page.waitForSelector(`.panel[data-slot-id="${id}"] .xterm-helper-textarea`, { state: 'attached' })
        return id
      }
      const made = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), home)
      const id = made.slot!.slotId
      await page.evaluate(id => window.__tether.openSlot(id), id)
      await page.waitForSelector(`.panel[data-slot-id="${id}"] .xterm-helper-textarea`, { state: 'attached' })
      return id
    }
    const mode = process.env.DIAG_MODE ?? 'tab'
    const desk = mode.startsWith('desk')
    const a = await shell()
    if (desk) { await page.keyboard.press('Control+Shift+N'); await page.waitForFunction(() => window.__tether.desks().length === 2) }
    const b = await shell()
    await sleep(3000)
    const deskA = (await page.evaluate(() => window.__tether.desks())).find(d => d.panes.includes(a))!.id
    const deskB = (await page.evaluate(() => window.__tether.desks())).find(d => d.panes.includes(b))!.id
    const hide = (): Promise<void> => desk ? page.evaluate(id => window.__tether.switchDesk(id), deskB) : page.evaluate(id => window.__tether.activate(id), b)
    const show = (): Promise<void> => desk ? page.evaluate(id => window.__tether.switchDesk(id), deskA) : page.evaluate(id => window.__tether.activate(id), a)
    await show()
    await sleep(1500)
    await page.evaluate(id => { const w = window as unknown as { __trace: string[] }; w.__trace = []; let last = ''; const t0 = Date.now(); setInterval(() => { const s = window.__tether.termSize(id); const r = window.__tether.termOptions(id)?.renderer; const k = `${s?.cols}x${s?.rows} ${r}`; if (k !== last) { last = k; w.__trace.push(`${Date.now() - t0} ${k}`) } }, 20) }, a)
    const size = (): Promise<unknown> => page.evaluate(([a, b]) => ({ a: window.__tether.termSize(a!), b: window.__tether.termSize(b!), ra: window.__tether.termOptions(a!)?.renderer }), [a, b] as const)
    console.log('start', JSON.stringify(await size()))
    const logFile = join(home, 'footer.log')
    await page.evaluate(([id, cmd]) => window.tether.notice({ t: 'input', slotId: id, data: cmd }), [a, `cls; node "${join(home, 'live-footer.cjs')}" ${mode === 'reload' ? 600 : 250} 40 "${logFile}"\r`] as const)
    await sleep(2000)
    console.log('running', JSON.stringify(await size()))
    // hide a
    await hide()
    await sleep(1500)
    console.log('hidden', JSON.stringify(await size()))
    if (mode.endsWith('resize')) {
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; const [x, y] = w.getSize(); w.setSize(x! - 200, y!) })
      await sleep(1500)
      console.log('hidden+resized', JSON.stringify(await size()))
    }
    if (mode === 'reload') {
      await sleep(2500)
      await page.reload()
      await page.waitForSelector('#conn.on', { timeout: 30_000 })
      console.log('layout saved:', existsSync(join(home, 'layout.json')))
      await page.waitForFunction(id => (window as unknown as { __tether: { panelIds(): string[] } }).__tether.panelIds().includes(id), a, { timeout: 30_000 })
      await sleep(1000)
      console.log('mounted after reload:', await page.evaluate(id => (window as unknown as { __tether: { termMounted(id: string): boolean } }).__tether.termMounted(id), a))
      console.log('reloaded', JSON.stringify(await size()), await page.evaluate(id => document.querySelector(`.panel[data-slot-id="${id}"]`)?.checkVisibility({ visibilityProperty: true }), a))
      await sleep(4000)
      console.log('reloaded+4s', JSON.stringify(await size()))
    }
    await sleep(3000)
    await show()
    await sleep(500)
    console.log('shown', JSON.stringify(await size()))
    await page.waitForFunction(id => window.__tether.text(id).includes('DONE'), a, { timeout: 30_000 })
    await sleep(1000)
    console.log('end', JSON.stringify(await size()))
    const text = await page.evaluate(id => window.__tether.text(id), a)
    if (existsSync(logFile)) console.log(readFileSync(logFile, 'utf8'))
    console.log((await page.evaluate(() => (window as unknown as { __trace?: string[] }).__trace ?? [])).join(' | '))
    {
      type P = { renderer: string; model: string[]; view: string[]; ydisp: number }
      const painted = (n: number): Promise<P> => page.evaluate(([id, n]) => (window as unknown as { __tether: { painted(id: string, n: number): P } }).__tether.painted(id as string, n as number), [a, n] as const)
      const frames = (): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      let first = await painted(0); await frames(); first = await painted(0)
      let bad = 0; let pages = 0
      const check = (p: P): void => { pages++; const diff = p.view.findIndex((l, i) => l !== p.model[i]); if (diff >= 0) { bad++; if (bad <= 3) console.log(`paint differs at ydisp ${p.ydisp} row ${diff}:\n  view : ${p.view[diff]}\n  model: ${p.model[diff]}`) } }
      check(first)
      await painted(-100000); await frames()
      for (let i = 0; i < 40; i++) { const p = await painted(0); check(p); await painted(30); await frames() }
      console.log(`paint check: renderer=${first.renderer} pages=${pages} differing=${bad}`)
    }
    const footers = (text.match(/Kneading/g) ?? []).length
    console.log(`footers left in buffer: ${footers}`)
    if (process.env.DIAG_OUT) writeFileSync(join(process.env.DIAG_OUT, `print-diag-${mode}-${process.env.DIAG_TAG ?? 'x'}.txt`), text)
    assert.ok(true)
  } finally {
    await killElectron(app, root).catch(e => console.error(String(e)))
    await stopPtyd(home).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    await sleep(1000)
    try { rmSync(home, { recursive: true, force: true }) } catch { /* left */ }
  }
})
