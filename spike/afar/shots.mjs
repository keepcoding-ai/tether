// Spike: the scene at 1440, 1024 and 390 in a plain Chromium, each pane in front, plus measures of what does not fit or needs a hover.
import { chromium } from 'playwright-core'
const port = process.argv[2] ?? '9102', tag = process.argv[3] ?? ''
const out = 'C:/atrium/.tmp/afar-spike/shots/'
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
for (const [w, h, touch] of [[1440, 900], [1024, 768], [390, 844, true]]) {
  const c = await b.newContext({ viewport: { width: w, height: h }, ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) }), p = await c.newPage(), errs = new Set()
  p.on('pageerror', e => errs.add(`pageerror ${e.message.slice(0, 200)}`)); p.on('console', m => { if (m.type() === 'error') errs.add(m.text().slice(0, 220)) })
  const t = Date.now(); await p.goto(`http://localhost:${port}/`); await p.waitForSelector('#conn.on', { state: 'attached' }); const ms = Date.now() - t; await p.waitForTimeout(2000)
  const desks = await p.evaluate(() => window.__tether.desks().map(d => ({ id: d.id, panes: d.panes })))
  for (const d of desks) for (const id of d.panes) {
    await p.evaluate(([d, id]) => { window.__tether.switchDesk(d); window.__tether.activatePanel(id) }, [d.id, id]); await p.waitForTimeout(900)
    await p.screenshot({ path: `${out}${tag}${w}-${/^(issue|board|channel|note)/.exec(id)?.[0] ?? 'shell'}.png` })
  }
  console.log(w, 'boot', ms, 'ms', JSON.stringify(await p.evaluate(() => {
    const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const btns = [...document.querySelectorAll('button,[role=tab],[role=button]')].filter(vis)
    return { pageW: document.documentElement.scrollWidth, toolbarW: document.querySelector('#toolbar').scrollWidth, offscreen: btns.filter(e => { const r = e.getBoundingClientRect(); return r.left >= innerWidth || r.right <= 0 }).length, buttons: btns.length, under32: btns.filter(e => { const r = e.getBoundingClientRect(); return r.width < 32 || r.height < 32 }).length, hiddenTillHover: btns.filter(e => +getComputedStyle(e).opacity < 0.05).length }
  })), [...errs].join(' | '))
  await c.close()
}
await b.close()
