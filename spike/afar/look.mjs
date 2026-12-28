// Spike: opens the bench in a plain Chromium and says what the page did. node look.mjs <url> <shot.png> [w h] [touch]
import { chromium } from 'playwright-core'
const [url, shot, w = 1440, h = 900, touch] = process.argv.slice(2)
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const p = await b.newPage({ viewport: { width: +w, height: +h }, ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) })
const seen = []
p.on('pageerror', e => seen.push(`pageerror ${e.stack?.slice(0, 500)}`)); p.on('console', m => { if (m.type() !== 'log') seen.push(`${m.type()} ${m.text().slice(0, 300)}`) }); p.on('requestfailed', r => seen.push(`failed ${r.url()}`)); p.on('response', r => { if (r.status() >= 400) seen.push(`${r.status()} ${r.url()}`) })
const t = Date.now(); await p.goto(url)
await p.waitForSelector('#conn.on', { timeout: 20000 }).then(() => console.log('connected in', Date.now() - t, 'ms'), () => console.log('NOT connected'))
await p.waitForTimeout(2500)
console.log(JSON.stringify(await p.evaluate(() => ({ el: typeof window.process, desks: window.__tether?.desks?.(), panes: window.__tether?.panelIds?.(), ext: Object.keys(window.__tether?.ext ?? {}) }))))
await p.screenshot({ path: shot }); console.log([...new Set(seen)].join('\n')); await b.close()
