// Screenshots of an agent-resources pad at its real width, for the pad tests (TETHER_PAD_SHOTS=<dir>; nothing without it): the
// pad box is forced to PAD_SHOT_WIDTH px and only that box is captured, so the picture is what she sees on a pad, not a window.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'

export const PAD_SHOT_WIDTH = 330

/** Saves `<dir>/<name>.png`: the pad whose content is `padSelector`, at PAD_SHOT_WIDTH px wide; the width goes back after. */
export async function padShot(app: ElectronApplication, win: Page, dir: string | undefined, padSelector: string, name: string): Promise<void> {
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  const sel = padSelector.startsWith('#') ? padSelector : `#pads ${padSelector}`
  const w = PAD_SHOT_WIDTH
  await win.evaluate(([s, px]) => { const p = document.querySelector<HTMLElement>(s)?.closest<HTMLElement>('.pad'); if (p) p.style.width = `${px}px` }, [sel, w] as const)
  await new Promise(r => setTimeout(r, 500))
  const rect = await win.evaluate(s => {
    const r = document.querySelector(s)?.closest('.pad')?.getBoundingClientRect()
    return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null
  }, sel)
  if (!rect) throw new Error(`padShot: no pad for ${padSelector}`)
  const b64 = await app.evaluate(async ({ BrowserWindow }, r) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(r)).toPNG().toString('base64'), rect)
  writeFileSync(join(dir, `${name}.png`), Buffer.from(b64, 'base64'))
  // The test goes on at the width the pad had.
  await win.evaluate(s => { const p = document.querySelector<HTMLElement>(s)?.closest<HTMLElement>('.pad'); if (p) p.style.removeProperty('width') }, sel)
}
