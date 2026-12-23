// E2E of a PDF in the HTML preview's pane (tether#13): the real tetherd on a private home/pipe, an offscreen window, a PowerShell pane.
//   1. Ctrl+click on a printed `...\doc.pdf` shows it in the quick view, and "Abrir nesta mesa" as "Prévia: doc.pdf", a
//      tab of the shell's group, drawn by Chromium's own viewer,
//      nothing refused, nothing handed to the system; the strip has no "Ver código" and offers "Abrir no programa do sistema";
//   2. a link inside the PDF goes to the system browser through the external gate: only with the person's press;
//   3. a reload (the button, the file changed on disk) draws it again: the scroll restore finds nothing to break;
//   4. "Abrir no programa do sistema" hands the file to the system (recorded, not opened);
//   5. a PDF above 5 MB opens in a tab too, and Ctrl+Alt+click ("Espiar") shows a PDF in the quick view;
//   6. a web page gets no viewer, not even one that writes `x.pdf` as its own address (`history.pushState`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { deadline, Progress, waitUntil } from './deadline.ts'

type Html = { id: string; path: string; currentPath: string; contentsId: number | undefined; blocked: Array<{ url: string; reason: string }>; blockedCount: number; loads: number; state: string | undefined }
type Hooks = {
  panelIds(): string[]
  activate(id: string): void
  activeId(): string | undefined
  groupOf(id: string): string | undefined
  connection(): { connected: boolean; pid?: number } | undefined
  notes(): unknown[]
  htmlPreviews(): Html[]
  htmlPreview(id: string): Html | undefined
  openFile(path: string): Promise<void>
  text(id: string): string
  screenPos(id: string, needle: string): { row: number; col: number } | undefined
  cellSize(id: string): { width: number; height: number } | undefined
}
declare const window: { __tether: Hooks }
declare const document: { querySelectorAll(sel: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-pdfpreview-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** A key to the app's window. Playwright's keyboard has no timeout: a window that stops answering held the whole test. */
function press(page: Page, key: string): Promise<void> {
  return deadline(page.keyboard.press(key), 10_000, `keyboard.press ${key} (the window does not answer)`)
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  // No name is resolved but localhost: the page's https CDN fails here, at once, and nothing leaves the machine. `MAP *` also
  // maps IP literals: 127.0.0.1 is excluded, or the previews could not reach their egress proxy.
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(45_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text().slice(0, 300)}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1400, 820))
  // Nothing is really opened: what main hands to the system is recorded.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __external: string[]; __paths: string[] }
    g.__external = []; g.__paths = []
    shell.openExternal = async (url: string) => { g.__external.push(url) }
    shell.openPath = async (p: string) => { g.__paths.push(p); return '' }
  })
  // The previews' proxy resolves only these (every other name fails): example.com plays a public site, its address is this
  // machine (nothing listens on 443 here), so a link to it may leave for the "system browser" and nothing leaves the machine.
  await waitUntil(() => app.evaluate(() => (globalThis as { __htmlPreviews?: unknown }).__htmlPreviews !== undefined))
  await app.evaluate(() => (globalThis as unknown as { __htmlPreviews: { setTestNet(net: unknown): void } }).__htmlPreviews.setTestNet({ hosts: { 'example.com': ['127.0.0.1'] }, publicStandIns: ['example.com'] }))
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<void> {
  const before = await page.locator('.tether-tab').count()
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(n => document.querySelectorAll('.tether-tab').length === n, before + 1)
}

async function focusPane(page: Page, id: string): Promise<void> {
  await page.evaluate(id => window.__tether.activate(id), id)
  await page.locator(`.panel[data-slot-id="${id}"] .panel-term`).click()
  await page.waitForFunction(id => window.__tether.activeId() === id, id)
}

/** Prints `parts` joined (the typed command never contains the printed text, so the text is on screen once) and waits for it. */
async function print(page: Page, id: string, ...parts: string[]): Promise<string> {
  const printed = parts.join('')
  await deadline(page.keyboard.type(`Write-Output (${parts.map(p => `'${p}'`).join('+')})`), 10_000, 'keyboard.type of the command')
  await press(page, 'Enter')
  await page.waitForFunction(([id, needle]) => window.__tether.screenPos(id!, needle!) !== undefined, [id, printed] as [string, string])
    .catch(async e => { throw new Error(`${String(e)}; on screen: ${(await page.evaluate(id => window.__tether.text(id), id)).trim().slice(-600)}`) })
  return printed
}

async function pointOf(page: Page, id: string, needle: string, offset = 2): Promise<{ x: number; y: number }> {
  const pos = await page.evaluate(([id, n]) => window.__tether.screenPos(id!, n!), [id, needle])
  assert.ok(pos, `${needle} is on screen`)
  const cell = (await page.evaluate(id => window.__tether.cellSize(id), id))!
  const box = (await page.locator(`.panel[data-slot-id="${id}"] .xterm-screen`).boundingBox())!
  return { x: box.x + (pos.col + offset + 0.5) * cell.width, y: box.y + (pos.row + 0.5) * cell.height }
}

/** Ctrl+click, or with `alt` Ctrl+Alt+click (the quick view). */
async function ctrlClick(page: Page, p: { x: number; y: number }, alt = false): Promise<void> {
  await page.mouse.move(5, 5)
  await page.keyboard.down('Control')
  await page.mouse.move(p.x, p.y, { steps: 3 })
  await sleep(300)
  await page.mouse.move(p.x + 10, p.y); await sleep(100); await page.mouse.move(p.x, p.y)
  await sleep(400)
  if (alt) await page.keyboard.down('Alt')
  await page.mouse.down(); await page.mouse.up()
  if (alt) await page.keyboard.up('Alt')
  await page.keyboard.up('Control')
  await page.mouse.move(5, 5)
}

/** A followed link to what has no tab yet is seen in the quick view first: "Abrir nesta mesa" makes it the tab, as the link did. */
async function keep(page: Page): Promise<void> {
  await page.waitForSelector('#peek[data-open="true"]')
  await page.locator('#peek button.peek-open:visible').click()
  await page.waitForSelector('#peek[data-open="true"]', { state: 'detached' })
}

async function shot(app: ElectronApplication, name: string): Promise<void> {
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
    return img.resize({ width: Math.round(img.getSize().width / 2), quality: 'best' }).toPNG().toString('base64')
  })
  writeFileSync(join(artifacts, `${name}.png`), Buffer.from(b64, 'base64'))
}

/** Runs code in the page of a preview's guest, from main (the app itself has no way into a guest). */
function inGuest<T>(app: ElectronApplication, contentsId: number, code: string): Promise<T> {
  // A page that never loads would hold executeJavaScript forever: the test fails here, saying what it was waiting for.
  return Promise.race([
    app.evaluate(({ webContents }, [id, src]) => {
      const wc = webContents.fromId(id as number)
      if (!wc) throw new Error(`no guest ${id}`)
      return wc.executeJavaScript(src as string)
    }, [contentsId, code] as const) as Promise<T>,
    sleep(15_000).then(() => { throw new Error(`the guest ${contentsId} did not run: ${code.slice(0, 80)}`) }),
  ])
}

/** Two pages of text; a link to https://example.com/from-pdf covers the whole first one. `padding` bytes of comment make it big. */
function pdf(word: string, padding = 0): Buffer {
  const content = (n: number): string => { const c = `BT /F1 36 Tf 60 700 Td (${word} pagina ${n}) Tj ET`; return `<</Length ${c.length}>>stream\n${c}\nendstream` }
  const page = (contents: number, more = ''): string => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${contents} 0 R/Resources<</Font<</F1 5 0 R>>>>${more}>>`
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R 7 0 R]/Count 2>>', page(4, '/Annots[6 0 R]'), content(1),
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', '<</Type/Annot/Subtype/Link/Rect[0 0 612 792]/A<</S/URI/URI(https://example.com/from-pdf)>>>>', page(8), content(2)] // PDF syntax, no secret: secret-guard:allow
  let out = `%PDF-1.7\n${padding ? `%${'x'.repeat(padding)}\n` : ''}`
  const at = objects.map((o, i) => { const start = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return start })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(a => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'

/** The PDF as the viewer has it: its number of pages, 0 while it is not drawn (or there is no viewer in the guest). */
function pagesShown(app: ElectronApplication, contentsId: number): Promise<number> {
  return deadline(app.evaluate(async ({ webContents }, [id, viewer]) => {
    const frame = webContents.fromId(id as number)?.mainFrame.framesInSubtree.find(f => f.url === viewer)
    if (!frame) return 0
    return await frame.executeJavaScript("(() => { const v = document.querySelector('pdf-viewer'); return v && v.documentDimensions ? v.documentDimensions.pageDimensions.length : 0 })()") as number
  }, [contentsId, VIEWER] as const), 10_000, 'the PDF viewer does not answer').catch(() => 0)
}

/**
 * The press as Electron tells main of one in any frame of the guest. An offscreen window (this test's) does not route the mouse
 * to frames inside a guest, so the event is emitted here instead of clicked.
 */
async function pressInFrame(app: ElectronApplication, contentsId: number): Promise<void> {
  await app.evaluate(({ webContents }, id) => { webContents.fromId(id)!.emit('before-mouse-event', {}, { type: 'mouseDown', x: 1, y: 1 }) }, contentsId)
}

const SCENARIO_MS = 240_000
test('app pdf-preview: a PDF opens in a tab, in Chromium\'s viewer; its links, the system program, the quick view; a web page gets no viewer', { timeout: SCENARIO_MS + 60_000 }, async () => {
  const progress = new Progress()
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-pdfp-'))
  // The computer extension registers a real system-wide shortcut (Ctrl+Alt+Esc): off, or the test takes it from the person.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['computer'] } }))
  const base = mkdtempSync(join(tmpdir(), 'tether-pdf-files-'))
  const dir = join(base, 'docs')
  mkdirSync(dir)
  const doc = join(dir, 'doc.pdf')
  const big = join(dir, 'big.pdf')
  const peeked = join(dir, 'peek.pdf')
  const hostile = join(dir, 'hostile.html')
  writeFileSync(doc, pdf('Tether'))
  writeFileSync(big, pdf('Grande', 6 * 1024 * 1024))
  writeFileSync(peeked, pdf('Espiada'))
  writeFileSync(hostile, `<!doctype html><title>h</title><script>
var add = function (src) { var f = document.createElement('iframe'); f.src = src; document.body.append(f) }
onload = function () { try { history.pushState(null, '', 'x.pdf') } catch (e) {} document.title = location.pathname; add('${VIEWER}'); add('/doc.pdf') }
</script><body><h1>web</h1></body>`)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  const scenario = async (): Promise<void> => {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const external = (): Promise<string[]> => app!.evaluate(() => (globalThis as unknown as { __external: string[] }).__external)
    const systemPaths = (): Promise<string[]> => app!.evaluate(() => (globalThis as unknown as { __paths: string[] }).__paths)
    const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
    const previewOf = async (path: string): Promise<Html> => {
      await waitUntil(async () => (await page.evaluate(() => window.__tether.htmlPreviews())).some(h => same(h.path, path) && h.contentsId !== undefined), 15_000, `a preview of ${path}`)
      return (await page.evaluate(() => window.__tether.htmlPreviews())).find(h => same(h.path, path))!
    }
    const drawn = (id: number, what: string): Promise<unknown> => waitUntil(async () => (await pagesShown(app!, id)) === 2, 15_000, what)

    progress.mark('1. Ctrl+click on a printed path')
    await createShell(page, base)
    const [shell] = await page.evaluate(() => window.__tether.panelIds())
    await focusPane(page, shell!)
    await page.waitForFunction(id => /PS .*>/.test(window.__tether.text(id)), shell!, { timeout: 20_000 })
    const click = async (path: string, alt = false): Promise<void> => {
      const half = Math.floor(path.length / 2)
      const printed = await print(page, shell!, path.slice(0, half), path.slice(half))
      await ctrlClick(page, await pointOf(page, shell!, printed, 3), alt)
    }
    await click(doc)
    await previewOf(doc)
    assert.equal(await page.locator('#peek[data-open="true"] .html-preview').count(), 1, 'seen in the quick view first')
    await keep(page)
    await page.waitForFunction(() => window.__tether.htmlPreviews().length === 1)
    const first = await previewOf(doc)
    const gid = first.contentsId!
    await drawn(gid, 'the PDF is drawn, both pages')
    assert.equal(await page.evaluate(([a, b]) => window.__tether.groupOf(a!) === window.__tether.groupOf(b!), [first.id, shell!] as const), true, 'in the shell\'s tab group')
    assert.equal(await page.locator('.tether-tab[data-pane-type="html-preview"] .text').innerText(), 'Prévia: doc.pdf')
    assert.equal((await page.evaluate(() => window.__tether.notes())).length, 0, 'not as a note')
    assert.deepEqual(await systemPaths(), [], 'not in the system\'s program')
    const strip = page.locator(`.html-preview[data-preview-id="${first.id}"] .hp-strip`)
    assert.equal(await strip.locator('.ab-act[data-action="source"]').count(), 0, 'no "Ver código"')
    assert.match(await strip.locator('.ab-act[data-action="browser"]').evaluate(e => `${(e as unknown as { textContent: string }).textContent} ${(e as unknown as { title: string }).title}`), /Abrir no programa do sistema/)
    assert.deepEqual((await page.evaluate(id => window.__tether.htmlPreview(id)!, first.id)).blocked, [], 'nothing the viewer needs was refused')
    await sleep(800)
    await shot(app, 'pdf-preview')

    progress.mark('2. a link inside the PDF')
    // Asked by a script, with no press of the person: held back by the gate.
    await inGuest(app, gid, "location.href = 'https://example.com/no-press'; 1").catch(() => undefined)
    await waitUntil(async () => (await page.evaluate(id => window.__tether.htmlPreview(id)!.blocked, first.id)).some(b => b.url.includes('no-press')), 5_000, 'the link with no press is refused')
    assert.deepEqual(await external(), [])
    await pressInFrame(app, gid)
    await inGuest(app, gid, "location.href = 'https://example.com/from-pdf'; 1").catch(() => undefined)
    await waitUntil(async () => (await external()).length === 1, 5_000, 'the link of the PDF reached the system browser')
      .catch(async e => { throw new Error(`${String(e)} ${JSON.stringify(await page.evaluate(id => window.__tether.htmlPreview(id), first.id))}`) })
    assert.deepEqual(await external(), ['https://example.com/from-pdf'])
    assert.ok(same((await page.evaluate(id => window.__tether.htmlPreview(id)!, first.id)).currentPath, doc), 'and the PDF stays')

    progress.mark('3. reloads')
    const loads = async (): Promise<number> => (await page.evaluate(id => window.__tether.htmlPreview(id)!, first.id)).loads
    let before = await loads()
    await strip.locator('.ab-act[data-action="reload"]').click()
    await waitUntil(async () => (await loads()) > before, 8_000, 'the button reloads')
    await drawn(gid, 'drawn after the button')
    before = await loads()
    writeFileSync(doc, pdf('Mudou'))
    await waitUntil(async () => (await loads()) > before, 8_000, 'a change on disk reloads')
    await drawn(gid, 'drawn after the change')
    assert.equal((await page.evaluate(id => window.__tether.htmlPreview(id)!, first.id)).state, undefined, 'no error state')

    progress.mark('4. the system program')
    await strip.locator('.ab-act[data-action="browser"]').click()
    await waitUntil(async () => (await systemPaths()).length === 1, 5_000, 'handed to the system')
    assert.ok(same((await systemPaths())[0]!, doc))

    progress.mark('5. above 5 MB, and the quick view')
    await page.evaluate(path => window.__tether.openFile(path), big)
    await drawn((await previewOf(big)).contentsId!, 'the big PDF is drawn')
    await focusPane(page, shell!)
    await click(peeked, true)
    await page.waitForSelector('#peek[data-open="true"] .html-preview')
    await drawn((await previewOf(peeked)).contentsId!, 'the peeked PDF is drawn')
    await sleep(800)
    await shot(app, 'pdf-preview-peek')
    assert.equal((await systemPaths()).length, 1, 'neither went to the system')
    await press(page, 'Escape')

    progress.mark('6. a web page gets no viewer')
    await page.evaluate(path => window.__tether.openFile(path), hostile)
    const web = await previewOf(hostile)
    await waitUntil(async () => (await inGuest<string>(app!, web.contentsId!, 'document.title')) === '/x.pdf', 5_000, 'the page passes for x.pdf in its address')
    await waitUntil(async () => (await page.evaluate(id => window.__tether.htmlPreview(id)!.blocked, web.id)).some(b => b.url === VIEWER), 8_000, 'the viewer of the PDF it embeds is refused')
    assert.equal(await pagesShown(app, web.contentsId!), 0)
    const frames = await app.evaluate(({ webContents }, id) => webContents.fromId(id)!.mainFrame.framesInSubtree.map(f => f.url), web.contentsId!)
    assert.ok(!frames.includes(VIEWER), frames.join(' '))
    // A press in a frame of a web page lets no link leave (only a PDF is drawn in frames of its own).
    await pressInFrame(app, web.contentsId!)
    await inGuest(app, web.contentsId!, "location.href = 'https://example.com/from-frame'; 1").catch(() => undefined)
    await waitUntil(async () => (await page.evaluate(id => window.__tether.htmlPreview(id)!.blocked, web.id)).some(b => b.url.includes('from-frame')), 5_000, 'held back')
    assert.equal((await external()).length, 1)
  }
  try {
    await deadline(scenario(), SCENARIO_MS, `the scenario stuck after step "${progress.at}"`)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const d of [home, base]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})
