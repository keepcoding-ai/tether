// Drives the built pages in a headless Chrome (playwright-core) and checks what the three modes must keep:
// cursor, selection, scroll and undo history across mode switches; clickable task; table round trip; screenshots.
// Usage: node spike/note-modes/probe.mjs [b|c ...]   (needs a built spike/note-modes/out)
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const shots = join(here, 'out', 'shots')
mkdirSync(shots, { recursive: true })
const pages = process.argv.length > 2 ? process.argv.slice(2) : ['b', 'c']
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
const report = {}

for (const id of pages) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 420 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(pathToFileURL(join(here, 'out', id + '.html')).href)
  await page.waitForSelector('.cm-content')
  await page.evaluate(() => document.fonts.ready)
  const r = (report[id] = { errors })
  const mode = (m) => page.evaluate((m) => { window.__spike.setMode(m) }, m)
  const state = () => page.evaluate(() => {
    const v = window.__spike.view, s = v.state.selection.main
    return { anchor: s.anchor, head: s.head, undo: window.__spike.undo, scrollTop: Math.round(v.scrollDOM.scrollTop), topLine: v.state.doc.lineAt(v.posAtCoords({ x: v.contentDOM.getBoundingClientRect().left + 40, y: v.scrollDOM.getBoundingClientRect().top + 6 }) ?? 0).number, doc: v.state.doc.length }
  })
  const shot = async (name) => { await page.setViewportSize({ width: 1000, height: 900 }); await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${id}-${name}.png`) }); await page.setViewportSize({ width: 1000, height: 420 }) }

  for (const m of ['raw', 'fmt', 'rich']) { await mode(m); await page.mouse.click(5, 5).catch(() => {}); await shot(m) }

  // Cursor, selection, undo and scroll survive mode changes: type, select a range, scroll, then cycle the modes.
  await mode('raw')
  await page.evaluate(() => {
    const v = window.__spike.view
    v.focus()
    v.dispatch({ selection: { anchor: 40, head: 40 } })
  })
  await page.keyboard.type('zz')
  await page.evaluate(() => {
    const v = window.__spike.view
    v.dispatch({ selection: { anchor: 700, head: 760 } })
  })
  await page.waitForTimeout(300)
  await page.evaluate(() => { window.__spike.view.scrollDOM.scrollTop = 300 })
  await page.waitForTimeout(400)
  const before = await state()
  const docBefore = await page.evaluate(() => window.__spike.view.state.doc.toString())
  const seen = []
  for (const m of ['fmt', 'rich', 'raw', 'rich', 'fmt', 'raw']) { await mode(m); await page.waitForTimeout(150); seen.push({ m, ...(await state()) }) }
  const docAfter = await page.evaluate(() => window.__spike.view.state.doc.toString())
  await page.evaluate(() => { const v = window.__spike.view; v.focus() })
  await page.keyboard.press('Control+z')
  const afterUndo = await page.evaluate(() => window.__spike.view.state.doc.sliceString(38, 44))
  Object.assign(r, { before, seen, docUnchangedBySwitch: docBefore === docAfter, afterUndoSlice: afterUndo })

  // Rich mode: markers hidden off the cursor line, task toggle writes one char, table widget present.
  await mode('rich')
  await page.evaluate(() => window.__spike.view.dispatch({ selection: { anchor: 0 } }))
  await page.waitForTimeout(200)
  r.richHasTable = await page.evaluate(() => !!document.querySelector('table'))
  r.richCheckboxes = await page.evaluate(() => document.querySelectorAll('input[type=checkbox]').length)
  r.richVisibleHashes = await page.evaluate(() => [...document.querySelectorAll('.cm-line')].filter((l) => /^#{1,3} /.test(l.textContent)).length)
  const box = page.locator('.cm-line input[type=checkbox]').last()
  if (await box.count()) {
    const d0 = await page.evaluate(() => window.__spike.view.state.doc.toString())
    await box.click({ force: true }).catch((e) => { r.checkboxClickError = String(e).slice(0, 120) })
    await page.waitForTimeout(150)
    const d1 = await page.evaluate(() => window.__spike.view.state.doc.toString())
    let diff = 0
    for (let i = 0; i < Math.max(d0.length, d1.length); i++) if (d0[i] !== d1[i]) diff++
    r.checkboxToggleChangedChars = diff
    r.checkboxToggleLen = d1.length - d0.length
  }
  await shot('rich-after')
  const bottom = async (name) => { await page.evaluate(() => { window.__spike.view.scrollDOM.scrollTop = 1e5 }); await shot(name) }
  await bottom('rich-bottom')
  await mode('fmt'); await bottom('fmt-bottom'); await mode('rich')
  // Cursor inside the table reveals its source.
  const tpos = await page.evaluate(() => { const d = window.__spike.view.state.doc.toString(); return d.indexOf('| medida') })
  await page.evaluate((p) => window.__spike.view.dispatch({ selection: { anchor: p + 3 } }), tpos)
  await page.waitForTimeout(250)
  r.tableTextWhenCursorInside = await page.evaluate(() => !document.querySelector('table'))
  await shot('rich-table-source')
  await page.close()
}
await browser.close()
console.log(JSON.stringify(report))
