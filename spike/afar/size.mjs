// Spike: whose size the terminal has. The shell itself says its width, before and after the 390 device shows it.
import { chromium } from 'playwright-core'
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const open = async (port, w, h) => { const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage(); await p.goto(`http://localhost:${port}/`); await p.waitForSelector('#conn.on', { state: 'attached' }); await p.waitForTimeout(1500); return p }
const show = p => p.evaluate(() => { const t = window.__tether, d = t.desks().find(d => d.name === 'Obra'); t.switchDesk(d.id); const id = d.panes.find(x => !x.includes(':')); t.activatePanel(id); return id })
const width = async (p, id) => { await p.evaluate(i => window.tether.notice({ t: 'input', slotId: i, data: 'cls; "W=" + [Console]::WindowWidth\r' }), id); await p.waitForTimeout(1500); return /W=\d+/.exec(await p.evaluate(i => window.__tether.text(i), id))?.[0] }
const pc = await open(9101, 1440, 900), id = await show(pc); await pc.waitForTimeout(1200)
console.log('PC alone', await width(pc, id), 'pc term', JSON.stringify(await pc.evaluate(i => window.__tether.termSize(i), id)))
const cel = await open(9102, 390, 844); await show(cel); await cel.waitForTimeout(1500)
console.log('after the phone shows it', await width(pc, id), 'pc term', JSON.stringify(await pc.evaluate(i => window.__tether.termSize(i), id)))
const out = 'C:/atrium/.tmp/afar-spike/shots/'
await cel.screenshot({ path: out + '390-terminal-vivo.png' })
await pc.screenshot({ path: out + '1440-terminal-com-celular.png' })
await b.close()
