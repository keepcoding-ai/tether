// Drives the built demo (node app/renderer/md-editor/demo/build.mjs first) in a headless Chrome and checks what the
// three modes must keep and do: selection, undo and scroll across mode switches; task box; rendered table; nested
// lists; a drag selection that never moves the text; external edits; Ctrl+click on a link. Screenshots go to out/shots.
// Usage: node app/renderer/md-editor/demo/probe.mjs [path-to-chrome]
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const shots = join(here, 'out', 'shots')
mkdirSync(shots, { recursive: true })
const chrome = process.argv[2] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const browser = await chromium.launch({ executablePath: chrome })
const page = await browser.newPage({ viewport: { width: 1100, height: 520 } })
const errors = []
page.on('pageerror', e => errors.push(String(e)))
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
await page.goto(pathToFileURL(join(here, 'out', 'index.html')).href)
await page.waitForSelector('.cm-content')
await page.evaluate(() => document.fonts.ready)

const results = []
const check = (name, ok, detail) => results.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
const ev = (fn, arg) => page.evaluate(fn, arg)
const setMode = m => ev(m => window.__md.setMode(m), m)
const text = () => ev(() => window.__md.editor.getText())
const view = () => ev(() => { const e = window.__md.editor; return { vs: e.getViewState(), top: e.topLine() } })
const shot = async (name, height = 900) => {
  await page.setViewportSize({ width: 1100, height })
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(shots, name + '.png') })
  await page.setViewportSize({ width: 1100, height: 520 })
  await page.waitForTimeout(100)
}

// ---- screenshots of the three modes, dark and light
for (const m of ['raw', 'formatted', 'rich']) {
  await setMode(m)
  await ev(() => window.__md.editor.reveal(1, 1))
  await ev(() => window.__md.editor.scrollToLine(0))
  await shot(m)
}
// Switching formatted -> rich alone (no edit, no cursor move) must already hide the markers off the cursor line.
{
  const h = await ev(() => { const l = document.querySelector('.cm-line.md-h2'); return l && l.textContent })
  const boxes = await page.locator('.md-task input').count()
  check('switch formatted -> rich redraws at once: markers hidden, task boxes', h && !h.startsWith('#') && boxes > 0, { h, boxes })
}
await ev(() => { document.documentElement.dataset.theme = 'light' })
await shot('rich-light')
await setMode('formatted')
await shot('formatted-light')
await ev(() => { document.documentElement.dataset.theme = 'dark' })

// ---- selection, undo and scroll survive mode switches
await setMode('raw')
const original = await text()
await ev(() => { const e = window.__md.editor; e.focus(); e.reveal(12, 3) })
await page.keyboard.type('zz')
await ev(() => window.__md.editor.reveal(24, 5, 25, 10))
await ev(() => window.__md.editor.scrollToLine(20.5))
await page.waitForTimeout(200)
const before = await view()
const typed = await text()
const seen = []
for (const m of ['formatted', 'rich', 'raw', 'rich', 'formatted', 'raw']) {
  await setMode(m)
  await page.waitForTimeout(200)
  const v = await view()
  seen.push({ m, top: Math.round(v.top * 100) / 100, sel: JSON.stringify(v.vs.selection) === JSON.stringify(before.vs.selection) })
}
check('switch: text unchanged', (await text()) === typed)
check('switch: selection kept in every mode', seen.every(s => s.sel), seen)
check('switch: top line kept within one line', seen.every(s => Math.abs(s.top - before.top) < 1), { before: before.top, seen: seen.map(s => `${s.m}:${s.top}`) })
await ev(() => window.__md.editor.focus())
await page.keyboard.press('Control+z')
check('switch: undo after switches removes the typing', (await text()) === original)

// ---- frontmatter fold (rich): opens folded with the cursor at 0; the arrows step over it; the chevron asks the host
await setMode('rich')
{
  await ev(() => { const e = window.__md.editor; e.focus(); e.reveal(1, 1); e.scrollToLine(0) })
  await page.waitForTimeout(200)
  const keys = await ev(() => document.querySelector('.md-fm-collapsed .md-fm-keys')?.textContent ?? null)
  check('fold: folded with the cursor at offset 0, the key names on one line', keys === 'title · type · up · created · tags', keys)
  await shot('rich-fm-collapsed', 520)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(150)
  const after = await ev(() => ({ line: window.__md.editor.getViewState().selection.ranges[0].head, folded: !!document.querySelector('.md-fm-collapsed') }))
  const lineAfter = await ev(() => window.__md.editor.getText().indexOf('\n---\n') + 5)
  check('fold: ArrowRight steps over the block, which stays folded', after.folded && after.line === lineAfter, { after, lineAfter })
  await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(150)
  check('fold: ArrowLeft steps back to offset 0, still folded', await ev(() => window.__md.editor.getViewState().selection.ranges[0].head === 0 && !!document.querySelector('.md-fm-collapsed')))
  const text0 = await text()
  await page.locator('.md-fm-collapsed .md-fm-chevron').click()
  await page.waitForTimeout(200)
  const open = await ev(() => { const c = document.querySelector('.cm-line.md-fm-open .md-fm-chevron'); return c && { t: c.textContent, exp: c.getAttribute('aria-expanded'), folded: !!document.querySelector('.md-fm-collapsed') } })
  check('fold: the chevron unfolds (through the host), the opening fence shows the ▾', open && open.t === '▾' && open.exp === 'true' && !open.folded, open)
  check('fold: the document never changes', (await text()) === text0)
  const topOpen = await ev(() => window.__md.editor.topLine())
  check('fold: unfolding at the top keeps the opening fence at the top', topOpen < 0.05, topOpen)
  await shot('rich-fm-expanded', 520)
  await page.locator('.cm-line.md-fm-open .md-fm-chevron').click()
  await page.waitForTimeout(200)
  check('fold: the ▾ folds again', await ev(() => !!document.querySelector('.md-fm-collapsed')))
  await ev(() => window.__md.editor.reveal(3, 1))
  await page.waitForTimeout(150)
  const inside = await ev(() => ({ folded: !!document.querySelector('.md-fm-collapsed'), open: !!document.querySelector('.cm-line.md-fm-open') }))
  check('fold: a selection inside (line 3) shows the source', !inside.folded && inside.open, inside)
  // Away from the top, switching the option keeps the line at the top edge where it was.
  await ev(() => { const e = window.__md.editor; e.reveal(30, 1); e.scrollToLine(20) })
  await page.waitForTimeout(200)
  const tops = [await ev(() => window.__md.editor.topLine())]
  for (const b of [false, true]) {
    await ev(b => window.__md.editor.setCollapseFrontmatter(b), b)
    await page.waitForTimeout(200)
    tops.push(await ev(() => window.__md.editor.topLine()))
  }
  check('fold: switching the option keeps the top line', tops.every(t => Math.abs(t - tops[0]) < 0.5), tops)
}

// ---- task box: rich mode, one character, origin user
await ev(() => { window.__md.editor.reveal(1, 1); window.__md.editor.scrollToLine(18) })
await page.waitForTimeout(200)
const boxes = await page.locator('.md-task input').count()
check('task: boxes rendered', boxes >= 4, boxes)
{
  const d0 = await text()
  const log0 = await ev(() => window.__md.log.length)
  await page.locator('.md-task input').nth(2).click()
  await page.waitForTimeout(150)
  const d1 = await text()
  let diff = 0
  for (let i = 0; i < Math.max(d0.length, d1.length); i++) if (d0[i] !== d1[i]) diff++
  check('task: toggle rewrites exactly one character', diff === 1 && d0.length === d1.length, { diff })
  const origin = await ev(n => window.__md.log.slice(n).map(l => l.origin), log0)
  check('task: change reported as user', origin.length === 1 && origin[0] === 'user', origin)
  await page.locator('.md-task input').nth(2).click()
  await page.waitForTimeout(150)
  check('task: toggling back restores the text', (await text()) === d0)
}

// ---- nested lists in rich mode
await ev(() => { const e = window.__md.editor; e.reveal(1, 1); e.scrollToLine(52) })
await page.waitForTimeout(250)
const nested = await ev(() => [...document.querySelectorAll('.cm-line.md-li')].map(l => ({ depth: l.style.getPropertyValue('--md-depth'), pad: getComputedStyle(l).paddingLeft, text: l.textContent.slice(0, 24) })))
const depths = new Set(nested.map(n => n.depth))
check('nested lists: three depths with growing padding', depths.has('0') && depths.has('1') && depths.has('2'), nested.slice(0, 8))
check('nested lists: no source indentation or "-" shown off the cursor', nested.filter(n => n.depth !== '0').every(n => !/^\s|^- /.test(n.text)))
await shot('rich-nested')

// ---- rendered table: formatting inside cells, click turns it back into text
await ev(() => window.__md.editor.scrollToLine(1e6))
await page.waitForTimeout(250)
const table = await ev(() => {
  const tables = [...document.querySelectorAll('.md-table-widget')]
  const last = tables[tables.length - 1]
  return { count: tables.length, strong: !!last?.querySelector('td strong'), em: !!last?.querySelector('td em'), code: !!last?.querySelector('td code'), link: !!last?.querySelector('td .md-link'), wiki: !!last?.querySelector('td .md-wikilink'), align: last?.querySelector('th:last-child')?.style.textAlign }
})
check('table: rendered with bold, italic, code, link and wikilink in cells, alignment', table.count >= 1 && table.strong && table.em && table.code && table.link && table.wiki && table.align === 'right', table)
{
  const cell = page.locator('.md-table-widget').last().locator('td code').first()
  await cell.click()
  await page.waitForTimeout(250)
  const after = await ev(() => ({ widgets: document.querySelectorAll('.md-table-widget').length, line: window.__md.editor.getViewState().selection }))
  check('table: click puts the cursor in the source and shows it as text', after.widgets === table.count - 1, after)
  await shot('rich-table-source')
}

// ---- drag selection: nothing moves while the button is held; the dragged lines reveal on release
await ev(() => { const e = window.__md.editor; e.reveal(1, 1); e.scrollToLine(13) })
await page.waitForTimeout(250)
{
  const visible = await ev(() => { const top = document.querySelector('.cm-scroller').getBoundingClientRect().top; return [...document.querySelectorAll('.cm-line')].findIndex(l => l.getBoundingClientRect().top > top + 4) })
  const lines = page.locator('.cm-line')
  const geometry = () => ev(i => [...document.querySelectorAll('.cm-line')].slice(i, i + 14).map(l => { const r = l.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height), l.textContent.length] }), visible)
  const start = await lines.nth(visible + 1).boundingBox()
  const end = await lines.nth(visible + 6).boundingBox()
  const g0 = await geometry()
  await page.mouse.move(start.x + 60, start.y + start.height / 2)
  await page.mouse.down()
  const g1 = await geometry()
  for (let i = 1; i <= 8; i++) await page.mouse.move(start.x + 60 + i * 10, start.y + (end.y - start.y) * i / 8 + start.height / 2)
  await page.waitForTimeout(120)
  const g2 = await geometry()
  const sel = await ev(() => window.__md.editor.getViewState().selection.ranges[0])
  await page.mouse.up()
  await page.waitForTimeout(150)
  const g3 = await geometry()
  check('drag: nothing moves on press', JSON.stringify(g0) === JSON.stringify(g1))
  check('drag: nothing moves while dragging, and a range is selected', JSON.stringify(g0) === JSON.stringify(g2) && sel.anchor !== sel.head, sel)
  check('drag: the selected lines reveal their markers after release', JSON.stringify(g3) !== JSON.stringify(g2))
  await shot('rich-after-drag')
}

// ---- external edit: undoable, reported as external only
{
  const log0 = await ev(() => window.__md.log.length)
  const d0 = await text()
  await ev(() => window.__md.editor.applyExternal({ fullText: window.__md.editor.getText().replace('Metas do soul-sdk', 'Metas do motor') }))
  const origins = await ev(n => window.__md.log.slice(n).map(l => l.origin), log0)
  check('external: reported once, as external', origins.length === 1 && origins[0] === 'external', origins)
  await ev(() => window.__md.editor.focus())
  await page.keyboard.press('Control+z')
  check('external: undoable', (await text()) === d0)
}

// ---- Ctrl+click on a link calls openLink
await setMode('formatted')
await ev(() => { const e = window.__md.editor; e.reveal(1, 1); e.scrollToLine(15) })
await page.waitForTimeout(200)
{
  const target = page.locator('.md-wikilink').first()
  await target.click({ modifiers: ['Control'] })
  const status = await page.locator('#status').textContent()
  check('ctrl+click: wikilink opens', /abrir wikilink: eu-e-o-guga/.test(status), status)
}

// ---- large document: decorations stay bounded to the viewport
{
  const big = await ev(() => {
    const e = window.__md.editor
    const t0 = performance.now()
    e.applyExternal({ fullText: Array.from({ length: 400 }, (_, i) => `## Seção ${i}\n\nTexto **forte** e [[nota-${i}]] e \`code\`.\n\n- [ ] item ${i}\n`).join('\n') })
    e.setMode('rich')
    const t1 = performance.now()
    e.reveal(1, 1)
    for (let i = 0; i < 30; i++) e.reveal(1 + i * 50, 1)
    const t2 = performance.now()
    return { lines: document.querySelectorAll('.cm-line').length, load: Math.round(t1 - t0), moves: Math.round(t2 - t1), headings: e.headings().length }
  })
  check('large document: only the viewport is in the DOM; outline complete', big.lines < 300 && big.headings === 400, big)
}

check('no page errors', errors.length === 0, errors)
await browser.close()
const failed = results.filter(r => !r.ok)
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok || r.detail === undefined ? '' : '  ' + JSON.stringify(r.detail)}`)
console.log(`${results.length - failed.length}/${results.length} ok`)
process.exit(failed.length ? 1 : 0)
