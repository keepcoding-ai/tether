// Spike: two windows of one house. What one does to what the other keeps: layout.json, desks.json (desk-map), the desks' data, the terminal's size.
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const H = 'C:/atrium/.tmp/afar-spike/home/', read = f => { try { return JSON.parse(readFileSync(H + f, 'utf8')) } catch { return undefined } }
const names = () => ({ 'layout.json': read('layout.json')?.desks.map(d => d.name), 'layout.web.json': read('layout.web.json')?.desks.map(d => d.name), 'desks.json': (read('desks.json')?.desks ?? read('desks.json')?.map?.desks)?.map(d => `${d.name}(${d.panes.length})`) })
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const open = async (port, w = 1440, h = 900) => { const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage(); await p.goto(`http://localhost:${port}/`); await p.waitForSelector('#conn.on', { state: 'attached' }); await p.waitForTimeout(1500); return p }
const desk = async (p, name) => { await p.evaluate(() => window.__tether.runCommand('desk.new-empty')); await p.waitForTimeout(300); await p.evaluate(n => window.__tether.renameDesk(window.__tether.activeDesk(), n), name); await p.waitForTimeout(1800) }
const objs = p => p.evaluate(async () => (await window.tether.request({ t: 'object-get', ext: 'boards' })).objects)
const size = p => p.evaluate(async () => { const s = (await window.tether.request({ t: 'list' })).slots[0]; return `${s.cols}x${s.rows}` })
console.log('start', JSON.stringify(names()))
const pc = await open(9101), pc2 = await open(9101)
await desk(pc, 'Do PC'); console.log('1. PC makes "Do PC"', JSON.stringify(names()))
await desk(pc2, 'Da outra'); console.log('2. a second window on the SAME layout.json makes "Da outra"', JSON.stringify(names()))
await pc2.context().close()
await pc.evaluate(() => { const t = window.__tether; const d = t.desks().findLast(d => d.name === 'Do PC').id; return window.tether.request({ t: 'object-set', ext: 'boards', kind: 'desk', objectId: d, key: 'prova', value: 'dado da mesa Do PC' }) })
await desk(pc, 'Do PC 2')
console.log('3. PC again; the desk "Do PC" has data', JSON.stringify(names()), JSON.stringify(await objs(pc)))
const web = await open(9102, 390, 844)
await web.evaluate(() => { const t = window.__tether, d = t.desks().find(d => d.name === 'Obra'); t.switchDesk(d.id); t.activatePanel(d.panes.find(p => !p.includes(':'))) }); await web.waitForTimeout(1500)
console.log('4. the 390 device, its OWN layout, opens and only LOOKS', JSON.stringify(names()), JSON.stringify(await objs(pc)), 'terminal', await size(pc))
await desk(web, 'Do celular')
console.log('5. it makes a desk', JSON.stringify(names()), JSON.stringify(await objs(pc)))
console.log('   what the PC shows', JSON.stringify(await pc.evaluate(() => window.__tether.desks().map(d => d.name))))
const s = await pc.evaluate(async () => { const t = window.__tether, d = t.desks().find(d => d.name === 'Obra'); t.switchDesk(d.id); const id = d.panes.find(p => !p.includes(':')); t.activatePanel(id); return id }); await pc.waitForTimeout(1500)
console.log('6. PC looks at the terminal', await size(pc)); void s
await b.close()
