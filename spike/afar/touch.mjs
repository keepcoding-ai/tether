// Spike: a finger at 390. What a tap reaches, what only the mouse had, and a desk split side by side.
import { chromium } from 'playwright-core'
const out = 'C:/atrium/.tmp/afar-spike/shots/'
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }), p = await c.newPage()
p.on('console', m => m.type() === 'log' && console.log('page:', m.text().slice(0, 400)))
await p.goto('http://localhost:9102/'); await p.waitForSelector('#conn.on', { state: 'attached' }); await p.waitForTimeout(1500)
console.log('hover none / coarse', await p.evaluate(() => [matchMedia('(hover: none)').matches, matchMedia('(pointer: coarse)').matches]))
const go = async (n, re) => { await p.evaluate(([n, re]) => { const t = window.__tether, d = t.desks().find(d => d.name === n); t.switchDesk(d.id); t.activatePanel(d.panes.find(x => new RegExp(re).test(x))) }, [n, re]); await p.waitForTimeout(900) }
const shot = n => p.screenshot({ path: `${out}390-${n}.png` })
await go('Casa', '^issue')
const invisible = async sel => p.evaluate(s => [...document.querySelectorAll(s)].filter(e => { const r = e.getBoundingClientRect(), g = getComputedStyle(e); return g.display === 'none' || g.visibility === 'hidden' || +g.opacity < 0.05 || r.width === 0 }).length + '/' + document.querySelectorAll(s).length, sel)
await go('Casa', '^board'); await p.evaluate(() => console.log([...document.querySelectorAll('.bd-pane button')].map(b => b.getAttribute('aria-label') ?? b.title).join(';'))); await p.locator('.bd-pane button:visible').filter({ has: p.locator('svg') }).nth(1).tap(); await p.waitForTimeout(700); await shot('toque-lista')
console.log('board list: grip', await invisible('.bd-gr'), 'check', await invisible('.bd-ck'))
// a desk chosen by finger, and the desk's overflow
await p.locator('#desk-switch').getByText(/^\+\d$/).tap(); await p.waitForTimeout(500); await shot('toque-mesas'); await p.keyboard.press('Escape')
// a pad opened by finger
await p.locator('.sb-icon:visible').nth(1).tap().catch(e => console.log('pad', e.message.slice(0, 120))); await p.waitForTimeout(900); await shot('toque-prancheta')
await p.keyboard.press('Escape')
// long press: does the context menu come?
await go('Obra', '^channel'); const m = await p.locator('.ch-msg').nth(1).boundingBox(); const cdp = await c.newCDPSession(p)
await cdp.send('Input.synthesizeTapGesture', { x: m.x + 30, y: m.y + 20, duration: 1200, gestureSourceType: 'touch' }); await p.waitForTimeout(500); await shot('toque-longo')
console.log('long press menu', await p.evaluate(() => { const e = document.querySelector('#ctx-menu'); return !!e && e.getBoundingClientRect().height > 0 }), 'message actions', await invisible('.ch-msg .ch-hb'))
await p.keyboard.press('Escape')
// a write by finger: the note's checkbox
await go('Obra', '^note'); await p.locator('.note-panel input[type=checkbox]:visible, .cm-content input[type=checkbox]').nth(1).tap({ timeout: 5000 }).catch(e => console.log('checkbox', e.message.slice(0, 200))); await p.waitForTimeout(1500)
console.log('note on disk', JSON.stringify((await import('node:fs')).readFileSync('C:/atrium/.tmp/afar-spike/home/notes/plano.md', 'utf8').split('\n').slice(4, 7)))
// the split
await go('Casa', '^board'); console.log('split', await p.evaluate(() => window.__tether.commands().filter(c => /split|divid|direita|lado/i.test(JSON.stringify(c))).map(c => c.id).slice(0, 12)))
// the frames side by side, as a PC would leave them
await p.evaluate(() => { const t = window.__tether, d = t.desks().find(d => d.name === 'Casa'); t.switchDesk(d.id); t.activatePanel(d.panes.find(x => x.startsWith('board'))) })
console.log('ran', await p.evaluate(() => window.__tether.runCommand('pane.split-empty.pane.right') )); await p.waitForTimeout(800); await shot('divisao')
await b.close()
