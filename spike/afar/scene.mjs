// Spike: builds the PC's scene through the page of 9101 (two desks: an issue, a board, a channel, a note, a shell) and lets it save layout.json.
import { chromium } from 'playwright-core'
const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const p = await b.newPage({ viewport: { width: 1440, height: 900 } })
p.on('pageerror', e => console.log('pageerror', e.stack?.slice(0, 400)))
await p.goto('http://localhost:9101/'); await p.waitForSelector('#conn.on'); await p.waitForTimeout(1500)
const ask = (ext, name, args) => p.evaluate(async a => { const r = await window.tether.request({ t: 'ext-request', ext: a[0], name: a[1], args: a[2] }); if (r.t === 'error') throw new Error(`${a[1]}: ${r.code} ${r.message}`); return r.result }, [ext, name, args])
const link = async u => { await p.evaluate(x => window.__afarPush('tether:link', x), u); await p.waitForTimeout(1200) }
const home = 'C:/atrium/.tmp/afar-spike/home'
await p.evaluate(() => window.__tether.renameDesk(window.__tether.activeDesk(), 'Casa'))
const ch = await ask('channels', 'create', { name: 'obra', title: 'Obra' }); const cid = ch.channel?.id ?? ch.id
for (const text of ['Chegou a tinta. Alguém confere a cor?', 'Conferi: é a **branca fosca**.\n\n- 2 latas\n- 1 rolo', 'Fechado. Começo pela sala amanhã.']) await ask('channels', 'say', { channel: cid, text })
const board = (await ask('boards', 'create', { name: 'Reforma', filter: { mom: ['planning', 'doing', 'presenting'] } })).board.id
await link('tether://issue/i_0000001'); await link(`tether://board/${board}`)
await p.evaluate(() => window.__tether.runCommand('desk.new-empty')); await p.waitForTimeout(500)
const d2 = await p.evaluate(() => window.__tether.desks().at(-1).id)
await p.evaluate(d => { window.__tether.switchDesk(d); window.__tether.renameDesk(d, 'Obra') }, d2); await p.waitForTimeout(500)
await p.evaluate(id => window.__tether.ext.channels.open(id, 'obra'), cid); await p.waitForTimeout(1200)
await p.evaluate(f => window.__tether.openNote(f), `${home}/notes/plano.md`); await p.waitForTimeout(1200)
const s = await p.evaluate(async cwd => { const r = await window.tether.request({ t: 'create', kind: 'shell', cwd, start: true, name: 'terminal' }); window.__tether.addSlotPane(r.slot.slotId); return r.slot.slotId }, home.replaceAll('/', '\\'))
await p.waitForTimeout(3500)
console.log(JSON.stringify({ cid, board, shell: s, desks: await p.evaluate(() => window.__tether.desks().map(d => [d.id, d.name, d.panes])) }))
await p.screenshot({ path: 'C:/atrium/.tmp/afar-spike/shots/00-pc-cena.png' }); await b.close()
