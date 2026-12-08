// DIAGNOSTIC draft (not for commit): a NEW pane whose program writes from the first instant (as Claude Code at start).
import { test } from 'node:test'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type Page } from 'playwright-core'
import { SCROLLBACK_RANGE } from '../../app/shared/terminal-theme.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

declare const window: {
  tether: { request(b: unknown): Promise<{ t: string; slot?: { slotId: string } }> }
  __tether: { connection(): { pid?: number } | undefined; openSlot(id: string): void; text(id: string): string; termSize(id: string): { cols: number; rows: number } | undefined; slots(): { slotId: string; ptyHost?: boolean }[] }
}
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

test('diag: new pane, program writing from spawn', { timeout: 180_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-diagnew-'))
  copyFileSync(join(import.meta.dirname, 'fixtures', 'live-footer.cjs'), join(home, 'live-footer.cjs'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ terminal: { scrollback: SCROLLBACK_RANGE.max } }))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = `\\\\.\\pipe\\tether-diagnew-${process.pid}`; env.TETHER_HOME = home; env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: require('electron') as string, args: [join(root, 'app', 'dist', 'main.cjs')], env })
  const daemons: Owned[] = []
  try {
    const page: Page = await app.firstWindow()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: join(root, 'src', 'daemon', 'main.ts'), what: 'tetherd' }))
    const log = join(home, 'footer.log')
    const made = await page.evaluate(([cwd, script, log]) => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), [home, join(home, 'live-footer.cjs'), log] as const)
    const id = made.slot!.slotId
    await page.evaluate(([id, cmd]) => (window as unknown as { tether: { notice(n: unknown): void } }).tether.notice({ t: 'input', slotId: id, data: cmd }), [id, `node "${join(home, 'live-footer.cjs')}" 150 40 "${log}"\r`] as const)
    const t0 = Date.now(); while (!existsSync(log) && Date.now() - t0 < 15_000) await sleep(50)
    await sleep(Number(process.env.DIAG_OPEN_AFTER_MS ?? 300))
    await page.evaluate(id => window.__tether.openSlot(id), id)
    await page.waitForFunction(id => window.__tether.text(id).includes('DONE'), id, { timeout: 30_000 }).catch(async () => { console.log('NO DONE; text head: ' + JSON.stringify((await page.evaluate(id => window.__tether.text(id), id)).slice(0, 600))) })
    await sleep(500)
    const text = await page.evaluate(id => window.__tether.text(id), id)
    console.log('hosted', JSON.stringify(await page.evaluate(() => window.__tether.slots().map(s => s.ptyHost))), 'size', JSON.stringify(await page.evaluate(id => window.__tether.termSize(id), id)))
    if (existsSync(log)) console.log(readFileSync(log, 'utf8').split('\n').filter(l => /start|resize/.test(l)).join(' | '))
    console.log(`footer lines left: ${text.split('\n').filter(l => l.includes('FOOTER')).length}`)
    if (process.env.DIAG_OUT) writeFileSync(join(process.env.DIAG_OUT, `newtab-${process.env.DIAG_TAG ?? 'x'}.txt`), text)
  } finally {
    await killElectron(app, root).catch(() => {})
    await stopPtyd(home).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    await sleep(1000)
    try { rmSync(home, { recursive: true, force: true }) } catch { /* left */ }
  }
})
