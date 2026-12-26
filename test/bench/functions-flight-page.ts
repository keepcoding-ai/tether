// What the bench flight (functions-flight.ts) opens in a browser tab, and how it looks at one: an html page with an image beside
// it, a PDF, and a photo of the tab's web contents by the browser's own debugger. Both files have a block of MARK, so that a
// page that was drawn is told from one that only has a size.
import type { ElectronApplication } from 'playwright-core'

/** Red, green, blue of the block. */
export const MARK = [200, 30, 90] as const

/** Its script sets the title once the image is there: the title says that both worked. `image` is a file beside it. */
export const htmlPage = (image: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>not set by the script</title></head>
<body style="margin:24px;background:#fff"><h1>Bench page</h1><img id="i" src="${image}" width="64" height="64">
<div style="margin-top:16px;width:400px;height:240px;background:rgb(${MARK.join(',')})"></div>
<script>addEventListener('load', () => { document.title = 'set by the script, image ' + document.getElementById('i').naturalWidth })</script></body></html>\n`

/** One page, with a line of text and a block that covers about a third of it. */
export function pdfFile(text: string): Buffer {
  const drawn = `${MARK.map(c => (c / 255).toFixed(3)).join(' ')} rg 60 250 492 380 re f\n0 0 0 rg BT /F1 36 Tf 60 700 Td (${text}) Tj ET`
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${drawn.length}>>stream\n${drawn}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', // PDF syntax, no secret: secret-guard:allow
  ]
  let out = '%PDF-1.7\n'
  const at = objects.map((o, i) => { const start = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return start })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(a => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** `why`: there is no photo. `top`: the share of the commonest colour. `mark`: the share of MARK. */
export type TabShot = { why: string } | { png: string; width: number; height: number; colours: number; top: number; mark: number }

/**
 * Runs in the process of the browser, from its source: it can use nothing of this module. A tab nobody looks at draws no frame, so
 * a photo by the debugger waits for ever: captures run beside it to make it draw, as app/main/surfaces.ts `whileDrawing` does.
 */
async function photograph(electron: any, a: { file: string; mark: readonly number[]; ms: number }): Promise<TabShot> {
  const all = electron.webContents.getAllWebContents() as any[]
  const wc = all.find(w => !w.isDestroyed() && String(w.getURL()).split(/[?#]/)[0]!.endsWith(`/${a.file}`))
  if (!wc) return { why: `no web contents at ${a.file}; there are ${all.length}` }
  const mine = !wc.debugger.isAttached()
  if (mine) wc.debugger.attach('1.3')
  let done = false
  const pump = (async () => {
    while (!done && !wc.isDestroyed()) {
      try { await wc.capturePage() } catch { return }
      await new Promise(r => setTimeout(r, 50))
    }
  })()
  try {
    const shot = await Promise.race([
      wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }) as Promise<{ data: string }>,
      new Promise<undefined>(r => setTimeout(() => r(undefined), a.ms)),
    ])
    if (!shot) return { why: `Page.captureScreenshot did not answer in ${a.ms} ms` }
    const image = electron.nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
    const { width, height } = image.getSize()
    const bits = image.toBitmap() as Uint8Array // blue, green, red, alpha
    const seen = new Map<number, number>()
    let mark = 0
    for (let i = 0; i + 3 < bits.length; i += 4) {
      const [b, g, r] = [bits[i]!, bits[i + 1]!, bits[i + 2]!]
      const colour = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      seen.set(colour, (seen.get(colour) ?? 0) + 1)
      if (Math.abs(r - a.mark[0]!) < 40 && Math.abs(g - a.mark[1]!) < 40 && Math.abs(b - a.mark[2]!) < 40) mark++
    }
    const total = bits.length / 4
    return { png: shot.data, width, height, colours: seen.size, top: total ? Math.max(...seen.values()) / total : 1, mark: total ? mark / total : 0 }
  } finally {
    done = true
    // Bounded: a capture that never comes back does not hold the answer.
    await Promise.race([pump, new Promise(r => setTimeout(r, 500))])
    if (mine && !wc.isDestroyed()) wc.debugger.detach()
  }
}

/** The tab whose address ends with the file `file`, as it is drawn now. The browser lives in a process of its own: the app relays. */
export const shotOfTab = (app: ElectronApplication, file: string, ms = 4_000): Promise<TabShot> =>
  app.evaluate((_e, x) => {
    const relay = (globalThis as Record<string, unknown>).__browserEval as ((src: string, a: unknown) => Promise<unknown>) | undefined
    return relay ? relay(x.src, x.a) : { why: 'the app has no way into the process of the browser' }
  }, { src: photograph.toString(), a: { file, mark: MARK, ms } }) as Promise<TabShot>

export const isDrawn = (s: TabShot): boolean => !('why' in s) && s.mark > 0.01
export const isBlank = (s: TabShot): boolean => !('why' in s) && s.top > 0.995
export const shotText = (s: TabShot): string => ('why' in s ? s.why
  : `${s.width}x${s.height}, ${s.colours} colours, the commonest ${(s.top * 100).toFixed(1)}%, the block ${(s.mark * 100).toFixed(1)}%: ${isBlank(s) ? 'BLANK' : isDrawn(s) ? 'drawn' : 'NOT blank, and without the block of the page'}`)
