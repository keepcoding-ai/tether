// E2E of the markdown engine of the note tab: against the real tetherd on a private home/pipe, hidden window.
//   1. a `.md` file opens in the new editor (`.md-editor` inside `.note-editor`, no Monaco), typing lands on disk exactly;
//   2. the three modes (`note.mode.raw|formatted|rich`) change the editor's class and nothing else: the file stays as it
//      was and the note never turns dirty;
//   3. the mode belongs to the tab: it survives the pane going to the drawer and back, and the app being killed and relaunched;
//   4. the file changed outside while the note is clean reloads the text;
//   5. a `.ts` file in the same session opens in Monaco (`.monaco-editor`, no `.md-editor`);
//   6. the strip over the editor: three modes on the markdown note, a click switches and the file stays; Alt+Z flips the
//      word wrap there; the `.ts` offers Cru and Formatado, and Cru draws every token in one colour without touching the
//      model's language nor the file; a `.txt` has no switcher; a narrow pane keeps the strip on one line;
//   7. the language box (the chip): TypeScript chosen on a `.md` turns the editor into Monaco with the file untouched, the choice
//      survives a relaunch, "Detectar" brings the markdown editor back; the rich mode draws no line numbers;
//   8. the outline: the strip's "Sumário" opens the box with the document's sections, a row takes the cursor to its line;
//      Alt+S opens it and Esc gives the keyboard back; the pin makes it a column at the LEFT of the editor, the side setting
//      moves it to the right, a narrow pane turns it back into the box (and widening brings the column back); a `.ts` has no
//      outline button.
//  10. links: a loose `tether://tab/<id>` in a quote is drawn as a link in Cru, Formatado and Rico, a plain click only puts the cursor,
//      the hover tip names the gestures, Ctrl+click follows it, the right button shows the menu of a link (and the editor's own off a link).
//   9. find (Ctrl+F) on the markdown note: the bar at the editor's corner, the count while typing, Enter / Shift+Enter / F3 round the
//      ends, a match inside a rendered table revealed as text, the case switch, edits, Esc and the text remembered, a narrow pane;
//      a `.ts` keeps Monaco's own find.
//  12. the tab's preferences box ("Nesta guia"): the strip's button opens it (Tab walks inside, Esc gives the keyboard back); a control
//      writes the tab's own value and the editor follows, the button takes the accent while the tab differs, "↺" gives one back and
//      "Voltar tudo" all, the palette commands act, a narrow pane holds the box; a `.ts` lists only "Geral".
// With NOTE_STRIP_SHOTS set to a folder, the window is captured there at each look the strip has.
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Note = { id: string; path: string; text: string; savedText: string; dirty: boolean; focused: boolean; error: string | undefined; cursor: { lineNumber: number } | undefined }
type Outline = { form: string; open: boolean; count: string; pin: string; sections: Array<{ level: number; text: string; line: number; here: boolean }>; override: string | null; column: { left: number; width: number } | undefined; editor: { left: number; width: number } | undefined }
type Hooks = {
  panelIds(): string[]
  connection(): { connected: boolean; pid?: number } | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  notes(): Note[]
  note(id: string): Note | undefined
  openNote(path: string): Promise<void>
  inDrawer(id: string): boolean
  movePaneToDrawer(id: string): void
  movePaneFromDrawer(id: string): void
  layout(): unknown
  noteStrip(id: string): { shown: boolean; modes: string[]; current: string; switcher: string; language: string; languageId: string; mode: string } | undefined
  wordWrap(): { setting: boolean }
  activatePanel(id: string): void
  noteOutline(id: string): Outline | undefined
  noteSetting(key: string, value: string | boolean): void
  noteLook(id: string): { className: string; richFont: string; richWidth: string; effective: Record<string, unknown>; overrides: Record<string, unknown>; text: string; topLine: number; cursor: { lineNumber: number; column: number } | undefined } | undefined
  noteSetPref(id: string, pref: string, value: string | boolean | undefined): void
  activeId(): string | undefined
}
declare const window: { __tether: Hooks }
declare const document: { querySelectorAll(sel: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-note-markdown-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text().slice(0, 300)}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<void> {
  const before = await page.locator('.tether-tab').count()
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id=\"powershell\"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(n => document.querySelectorAll('.tether-tab').length === n, before + 1)
}

const noteOf = (page: Page, id: string) => page.evaluate(id => window.__tether.note(id), id)
const panel = (id: string) => `.note-panel[data-note-id="${id}"]`
const modeClass = (page: Page, id: string) => page.locator(`${panel(id)} .note-editor .md-editor`).getAttribute('class')
const waitSaved = (page: Page, id: string, text: string) => page.waitForFunction(([id, text]) => { const n = window.__tether.note(id!); return !!n && n.text === text && !n.dirty }, [id, text] as const)

/** Switches the mode through its command and waits for the editor to wear it. */
async function setMode(page: Page, id: string, mode: 'raw' | 'formatted' | 'rich'): Promise<void> {
  assert.equal(await page.evaluate(m => window.__tether.runCommand(`note.mode.${m}`), mode), 'ran', `note.mode.${mode} ran`)
  await page.waitForFunction(([sel, m]) => { const el = (document as unknown as { querySelector(s: string): { className: string } | null }).querySelector(sel!); return !!el && el.className.split(' ').includes(`md-mode-${m}`) }, [`${panel(id)} .md-editor`, mode] as const)
}

test('app note markdown: new editor for .md, exact autosave, three modes that leave the file alone, mode kept by the tab, outside change, .ts on Monaco', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-notemd-'))
  const dir = mkdtempSync(join(tmpdir(), 'tether-notemd-dir-'))
  mkdirSync(join(dir, 'src'))
  const mdPath = join(dir, 'ideias.md')
  const tsPath = join(dir, 'src', 'codigo.ts')
  const txtPath = join(dir, 'leia.txt')
  writeFileSync(txtPath, 'só texto\n')
  const shots = process.env.NOTE_STRIP_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, name) }) } }
  writeFileSync(mdPath, '')
  writeFileSync(tsPath, 'export const x: number = 1\n')
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await createShell(page, dir)

    // 1. A .md opens in the new editor; typing is written to disk exactly.
    await page.evaluate(p => window.__tether.openNote(p), mdPath)
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const noteId = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    await page.locator(`${panel(noteId)} .note-editor .md-editor`).waitFor()
    assert.equal(await page.locator(`${panel(noteId)} .monaco-editor`).count(), 0, 'no Monaco on a markdown note')
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    await page.keyboard.type('# Titulo')
    await page.keyboard.press('Enter')
    await page.keyboard.type('texto com acentuacao: ação, coração')
    const note = (await noteOf(page, noteId))!
    await waitSaved(page, noteId, note.text)
    const eol = note.text.includes('\r\n') ? '\r\n' : '\n'
    const typed = `# Titulo${eol}texto com acentuacao: ação, coração`
    await waitSaved(page, noteId, typed)
    assert.equal(readFileSync(mdPath, 'utf8'), typed, 'the file on disk is exactly what was typed')

    // 2. The three modes: the editor changes, the file does not, the note never turns dirty.
    for (const mode of ['raw', 'formatted', 'rich', 'raw'] as const) {
      await setMode(page, noteId, mode)
      await sleep(700) // longer than the save debounce: a spurious write would show by now
      const n = (await noteOf(page, noteId))!
      assert.equal(n.dirty, false, `${mode}: not dirty`)
      assert.equal(n.text, typed, `${mode}: same text`)
      assert.equal(readFileSync(mdPath, 'utf8'), typed, `${mode}: the file is untouched`)
    }

    // 3. The mode belongs to the tab: rich, then the drawer round trip and a kill + relaunch keep it.
    await setMode(page, noteId, 'rich')
    await sleep(600) // the layout debounce
    assert.match(JSON.stringify(await page.evaluate(() => window.__tether.layout())), /"mode":"rich"/, 'the layout carries the mode in the tab params')
    await page.evaluate(id => window.__tether.movePaneToDrawer(id), noteId)
    await page.waitForFunction(id => window.__tether.inDrawer(id), noteId)
    await page.evaluate(id => window.__tether.movePaneFromDrawer(id), noteId)
    await page.waitForFunction(id => !window.__tether.inDrawer(id), noteId)
    await page.locator(`${panel(noteId)} .md-editor.md-mode-rich`).waitFor()
    await sleep(600)
    await killElectron(app, root)
    app = undefined
    ;({ app, page } = await launch(home))
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    await page.waitForFunction(id => window.__tether.note(id)?.text.length! > 0, noteId)
    await page.locator(`${panel(noteId)} .md-editor.md-mode-rich`).waitFor()
    assert.equal((await noteOf(page, noteId))!.text, typed, 'the text came back')
    assert.equal(readFileSync(mdPath, 'utf8'), typed, 'and the file was not rewritten by the relaunch')

    // 4. Changed outside while clean: the text reloads.
    const outside = `# Titulo${eol}texto mudado por fora`
    writeFileSync(mdPath, outside)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, outside] as const)
    const reloaded = (await noteOf(page, noteId))!
    assert.equal(reloaded.dirty, false)
    assert.equal(await page.evaluate(() => document.querySelectorAll('dialog.ask[open]').length), 0, 'no conflict dialog for a clean note')
    assert.equal(await modeClass(page, noteId).then(c => c?.includes('md-mode-rich')), true, 'the mode stays after the reload')

    // 6a. The strip of the markdown note: three modes, a click switches the editor and the file stays as it was.
    const strip = (id: string) => `${panel(id)} .note-strip`
    await page.locator(strip(noteId)).waitFor()
    assert.deepEqual((await page.evaluate(id => window.__tether.noteStrip(id), noteId))!.modes, ['raw', 'formatted', 'rich'])
    assert.equal(await page.locator(`${strip(noteId)} .ns-mode`).count(), 3)
    await page.locator(`${strip(noteId)} .ns-mode[data-mode="formatted"]`).click()
    await page.locator(`${panel(noteId)} .md-editor.md-mode-formatted`).waitFor()
    assert.equal(await page.locator(`${strip(noteId)} .ns-mode[data-mode="formatted"]`).getAttribute('aria-pressed'), 'true')
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId) // the click gives the keyboard back
    await sleep(700)
    assert.equal(readFileSync(mdPath, 'utf8'), outside, 'switching by the strip leaves the file alone')
    assert.equal((await noteOf(page, noteId))!.dirty, false)
    await shot(page, '1-markdown-formatado.png')
    await page.locator(`${strip(noteId)} .ns-mode[data-mode="rich"]`).click()
    await page.locator(`${panel(noteId)} .md-editor.md-mode-rich`).waitFor()
    await shot(page, '2-markdown-rico.png')
    // Alt+Z in the markdown editor flips the word wrap, as it does in Monaco.
    const wrap = (await page.evaluate(() => window.__tether.wordWrap())).setting
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.keyboard.press('Alt+z')
    await page.waitForFunction(w => window.__tether.wordWrap().setting === !w, wrap)
    await page.keyboard.press('Alt+z')
    await page.waitForFunction(w => window.__tether.wordWrap().setting === w, wrap)
    assert.equal(readFileSync(mdPath, 'utf8'), outside, 'Alt+Z typed nothing')

    // 7a. Rich draws no line numbers; Cru has them.
    const gutter = `${panel(noteId)} .md-editor .cm-lineNumbers`
    assert.equal(await page.locator(gutter).count(), 0, 'rich: no line numbers')
    await shot(page, '6-rico-sem-numeros.png')
    await page.locator(`${strip(noteId)} .ns-mode[data-mode="raw"]`).click()
    await page.locator(gutter).waitFor()
    await page.locator(`${strip(noteId)} .ns-mode[data-mode="rich"]`).click()
    await page.locator(`${panel(noteId)} .md-editor.md-mode-rich`).waitFor()

    // 7b. The language box: filter, choose TypeScript, the editor is Monaco and the file stays.
    const langBox = `${panel(noteId)} .nl-box`
    const chip = `${strip(noteId)} [data-action="language"]`
    const openBox = async (): Promise<void> => { await page.locator(chip).click(); await page.locator(`${langBox}:not([hidden])`).waitFor() }
    await openBox()
    assert.equal(await page.locator(`${langBox} .nl-how`).textContent(), 'detectada pelo nome')
    assert.equal(await page.locator(`${langBox} .nb-row.here .t`).textContent(), 'Detectar pelo nome do arquivo')
    assert.equal(await page.locator(`${langBox} .nb-row.here .n`).textContent(), 'Markdown')
    await page.waitForFunction(sel => (document as unknown as { activeElement: { className: string } }).activeElement.className === sel, 'nb-filter')
    await shot(page, '5-caixa-linguagem.png')
    await page.keyboard.type('type')
    assert.equal(await page.locator(`${langBox} .nb-row`).count(), 1, 'the filter keeps TypeScript only')
    await page.keyboard.press('Enter')
    await page.locator(`${panel(noteId)} .monaco-editor`).waitFor()
    assert.equal(await page.locator(`${panel(noteId)} .md-editor`).count(), 0, 'the markdown engine is gone')
    assert.equal((await page.evaluate(id => window.__tether.noteStrip(id), noteId))!.language, 'TypeScript')
    await sleep(700)
    assert.equal(readFileSync(mdPath, 'utf8'), outside, 'changing the language leaves the file alone')
    const swapped = (await noteOf(page, noteId))!
    assert.equal(swapped.dirty, false)
    assert.equal(swapped.text, outside)
    await sleep(600)
    assert.match(JSON.stringify(await page.evaluate(() => window.__tether.layout())), /"lang":"typescript"/, 'the layout carries the language in the tab params')
    // Escape closes the box and gives the keyboard back to the editor.
    await openBox()
    await page.keyboard.press('Escape')
    await page.locator(`${langBox}[hidden]`).waitFor({ state: 'attached' })
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)

    // 7c. The choice survives a relaunch; "Detectar" brings the markdown editor back.
    await killElectron(app, root)
    app = undefined
    ;({ app, page } = await launch(home))
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    await page.locator(`${panel(noteId)} .monaco-editor`).waitFor()
    assert.equal(await page.locator(`${panel(noteId)} .md-editor`).count(), 0, 'still Monaco after the relaunch')
    assert.equal(readFileSync(mdPath, 'utf8'), outside, 'the relaunch did not rewrite the file')
    await openBox()
    assert.equal(await page.locator(`${langBox} .nl-how`).textContent(), 'escolhida por você')
    await page.locator(`${langBox} .nb-row`).first().click()
    await page.locator(`${panel(noteId)} .note-editor .md-editor`).waitFor()
    assert.equal(await page.locator(`${panel(noteId)} .monaco-editor`).count(), 0, 'a new markdown editor again')
    await sleep(700)
    assert.equal(readFileSync(mdPath, 'utf8'), outside)
    assert.equal((await noteOf(page, noteId))!.dirty, false)

    // 8. The outline. A document with sections in three levels comes from outside (the note is clean: it reloads).
    const outlineDoc = ['# Plano do trimestre', 'Uma linha de abertura.', '', '## Metas', 'texto', '', '### Receita', 'texto', '', '### Equipe', 'texto', '',
      '## Riscos', '```', '# não é título', '```', '', '### Prazo', 'texto', '', '## Próximos passos', 'texto', ''].join(eol)
    writeFileSync(mdPath, outlineDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, outlineDoc] as const)
    const outlineOf = () => page.evaluate(id => window.__tether.noteOutline(id), noteId)
    const tocBox = `${panel(noteId)} .no-box`
    const tocBtn = `${strip(noteId)} [data-action="toc"]`
    assert.equal(await page.locator(tocBtn).isVisible(), true, 'a markdown note has the outline button')
    assert.equal(await page.locator(tocBtn).isDisabled(), false)
    await page.locator(tocBtn).click()
    await page.locator(`${tocBox}:not([hidden])`).waitFor()
    await page.waitForFunction(sel => (document as unknown as { activeElement: { className: string } }).activeElement.className === sel, 'nb-filter')
    const opened = (await outlineOf())!
    assert.equal(opened.form, 'menu')
    assert.deepEqual(opened.sections.map(s => `${s.level} ${s.text}`), ['1 Plano do trimestre', '2 Metas', '3 Receita', '3 Equipe', '2 Riscos', '3 Prazo', '2 Próximos passos'], 'the headings, none from the code block')
    assert.equal(opened.count, '7 seções')
    assert.equal(await page.locator(`${tocBox} .nb-row`).count(), 7)
    await shot(page, '7-sumario-caixinha.png')
    const target = opened.sections.find(s => s.text === 'Prazo')!
    await page.locator(`${tocBox} .nb-row[data-line="${target.line}"]`).click()
    await page.locator(`${tocBox}[hidden]`).waitFor({ state: 'attached' })
    await page.waitForFunction(([id, line]) => window.__tether.note(id as string)?.cursor?.lineNumber === line, [noteId, target.line] as const)
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    // Alt+S opens it from the editor, with the cursor's section marked; Esc closes it and gives the keyboard back.
    await page.keyboard.press('Alt+s')
    await page.locator(`${tocBox}:not([hidden])`).waitFor()
    assert.equal(await page.locator(`${tocBox} .nb-row[aria-current="location"] .t`).textContent(), 'Prazo', 'the section of the cursor is marked')
    await page.keyboard.press('Escape')
    await page.locator(`${tocBox}[hidden]`).waitFor({ state: 'attached' })
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    assert.equal(readFileSync(mdPath, 'utf8'), outlineDoc, 'the outline typed nothing')
    // The pin: a column at the left of the editor, kept by the tab.
    await page.locator(tocBtn).click()
    await page.locator(`${tocBox}:not([hidden])`).waitFor()
    assert.equal(await page.locator(`${tocBox} .nb-pin`).getAttribute('title'), 'Fixar na lateral')
    await page.locator(`${tocBox} .nb-pin`).click()
    await page.waitForFunction(id => { const o = window.__tether.noteOutline(id); return !!o && o.form === 'left' && !!o.column && !!o.editor && o.column.left < o.editor.left }, noteId)
    const left = (await outlineOf())!
    assert.equal(left.override, 'side', 'the pin is the tab own shape')
    assert.ok(left.column!.width > 200 && left.column!.width < 280, `about 240 px (${left.column!.width})`)
    assert.equal(await page.locator(`${tocBox} .nb-pin`).getAttribute('title'), 'Desafixar (voltar à caixinha)')
    assert.equal(await page.locator(tocBtn).getAttribute('aria-pressed'), 'true', 'the strip button is on while the column shows')
    await sleep(600)
    assert.match(JSON.stringify(await page.evaluate(() => window.__tether.layout())), /"outline":"side"/, 'the layout carries the shape in the tab params')
    await shot(page, '8-sumario-lateral-esquerda.png')
    // The side setting moves the column to the right of the editor.
    await page.evaluate(() => window.__tether.noteSetting('outlineSide', 'right'))
    await page.waitForFunction(id => { const o = window.__tether.noteOutline(id); return !!o && o.form === 'right' && !!o.column && !!o.editor && o.column.left > o.editor.left }, noteId)
    await shot(page, '9-sumario-lateral-direita.png')
    // A narrow pane: the box again, whatever the shape; wide again, the column comes back.
    const setWidth = (w: string) => page.evaluate(([sel, w]) => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel!)
      if (el) { el.style.width = w!; el.style.maxWidth = w! }
    }, [panel(noteId), w] as const)
    await setWidth('420px')
    await page.waitForFunction(id => { const o = window.__tether.noteOutline(id); return !!o && o.form === 'menu' && !o.open }, noteId)
    await page.locator(tocBtn).click()
    await page.locator(`${tocBox}:not([hidden])`).waitFor()
    assert.equal((await outlineOf())!.column, undefined, 'a box, not a column')
    await page.keyboard.press('Escape')
    await setWidth('')
    await page.waitForFunction(id => { const o = window.__tether.noteOutline(id); return !!o && o.form === 'right' && o.open }, noteId)
    // Unpinned again: the box, for the rest of the test.
    await page.locator(`${tocBox} .nb-pin`).click()
    await page.waitForFunction(id => window.__tether.noteOutline(id)?.form === 'menu', noteId)

    // 8b. The look of the markdown modes (settings `bigHeadings`, `richFont`, `richWidth`, and the tab's own value over them): the
    // class and the style change in the same editor, with the text, the cursor and the file untouched.
    const lookOf = () => page.evaluate(id => window.__tether.noteLook(id), noteId)
    const diskBefore = readFileSync(mdPath, 'utf8')
    await setMode(page, noteId, 'formatted')
    const before = (await lookOf())!
    assert.match(before.className, /md-big-headings/, 'bigger headings by default')
    await page.evaluate(() => window.__tether.noteSetting('bigHeadings', false))
    await page.waitForFunction(id => !/md-big-headings/.test(window.__tether.noteLook(id)?.className ?? 'md-big-headings'), noteId)
    const off = (await lookOf())!
    assert.match(off.className, /md-mode-formatted/, 'still the formatted mode')
    assert.equal(off.text, before.text, 'the text did not change')
    assert.deepEqual(off.cursor, before.cursor, 'the cursor stayed')
    await page.evaluate(id => window.__tether.noteSetPref(id, 'bigHeadings', true), noteId)
    await page.waitForFunction(id => /md-big-headings/.test(window.__tether.noteLook(id)?.className ?? ''), noteId)
    assert.match(JSON.stringify(await page.evaluate(() => window.__tether.layout())), /"bigHeadings":true/, "the layout carries the tab's own choice")
    await page.evaluate(id => window.__tether.noteSetPref(id, 'bigHeadings', undefined), noteId)
    await page.waitForFunction(id => !/md-big-headings/.test(window.__tether.noteLook(id)?.className ?? 'md-big-headings'), noteId)
    await page.evaluate(() => window.__tether.noteSetting('bigHeadings', true))
    await page.waitForFunction(id => /md-big-headings/.test(window.__tether.noteLook(id)?.className ?? ''), noteId)
    await setMode(page, noteId, 'rich')
    const columnWidth = () => page.locator(`${panel(noteId)} .md-mode-rich .cm-content`).evaluate(el => el.getBoundingClientRect().width)
    assert.equal((await lookOf())!.richWidth, '820px', 'the width the mode always had')
    assert.ok((await columnWidth()) <= 820 + 1, 'the column is at most 820 px')
    await page.evaluate(() => window.__tether.noteSetting('richWidth', 'narrow'))
    await page.waitForFunction(id => window.__tether.noteLook(id)?.richWidth === '640px', noteId)
    assert.ok((await columnWidth()) <= 641, 'narrow')
    await page.evaluate(() => window.__tether.noteSetting('richWidth', 'full'))
    await page.waitForFunction(id => window.__tether.noteLook(id)?.richWidth === 'none', noteId)
    assert.ok((await columnWidth()) > 900, 'the whole width of the pane')
    await page.evaluate(id => window.__tether.noteSetPref(id, 'richWidth', 'narrow'), noteId)
    await page.waitForFunction(id => window.__tether.noteLook(id)?.richWidth === '640px', noteId)
    assert.equal((await lookOf())!.effective.richWidth, 'narrow', "the tab's own width over the general one")
    await page.evaluate(id => window.__tether.noteSetPref(id, 'richWidth', undefined), noteId)
    await page.evaluate(() => window.__tether.noteSetting('richWidth', 'medium'))
    await page.waitForFunction(id => window.__tether.noteLook(id)?.richWidth === '820px', noteId)
    // fitNarrow: in a narrow tab (about 450 px) with a fixed width, off keeps the width and the editor scrolls sideways; on shrinks the text.
    const paneWidth = (w: string) => page.evaluate(([sel, w]) => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel!)
      if (el) { el.style.width = w!; el.style.maxWidth = w! }
    }, [panel(noteId), w] as const)
    const sideScroll = () => page.locator(`${panel(noteId)} .md-mode-rich .cm-scroller`).evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    await paneWidth('450px')
    await sleep(300)
    let side = await sideScroll()
    assert.ok(side.scroll <= side.client + 1, `fitting (default): no sideways scroll (${side.scroll} > ${side.client})`)
    assert.ok((await columnWidth()) <= side.client + 1, 'fitting: the column shrinks to the tab')
    await page.evaluate(() => window.__tether.noteSetting('fitNarrow', false))
    await page.waitForFunction(id => /md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? ''), noteId)
    side = await sideScroll()
    assert.ok(side.scroll > side.client, `not fitting (setting): the editor scrolls sideways (${side.scroll} <= ${side.client})`)
    assert.ok(Math.abs((await columnWidth()) - 820) <= 1, 'not fitting: the column keeps 820 px')
    await shot(page, '14-fit-narrow.png')
    await page.evaluate(() => window.__tether.noteSetting('fitNarrow', true))
    await page.waitForFunction(id => !/md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? 'md-rich-fixed'), noteId)
    side = await sideScroll()
    assert.ok(side.scroll <= side.client + 1, 'fitting again: no sideways scroll')
    await page.evaluate(id => window.__tether.noteSetPref(id, 'fitNarrow', false), noteId)
    await page.waitForFunction(id => /md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? ''), noteId)
    side = await sideScroll()
    assert.ok(side.scroll > side.client, "the tab's own choice keeps the width too")
    assert.equal((await lookOf())!.text, before.text, 'the text did not change')
    await page.evaluate(id => window.__tether.noteSetPref(id, 'fitNarrow', undefined), noteId)
    await page.waitForFunction(id => !/md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? 'md-rich-fixed'), noteId)
    await paneWidth('')
    await sleep(200)
    await page.evaluate(() => window.__tether.noteSetting('richFont', 'serif'))
    await page.waitForFunction(id => /Georgia/.test(window.__tether.noteLook(id)?.richFont ?? ''), noteId)
    assert.match(await page.locator(`${panel(noteId)} .md-mode-rich .cm-content`).evaluate(el => getComputedStyle(el).fontFamily), /Georgia/, 'the serif font is drawn')
    await page.evaluate(() => window.__tether.noteSetting('richFont', 'ui'))
    await page.waitForFunction(id => !/Georgia/.test(window.__tether.noteLook(id)?.richFont ?? 'Georgia'), noteId)
    assert.deepEqual(Object.keys((await lookOf())!.overrides).filter(k => ['bigHeadings', 'richFont', 'richWidth'].includes(k)), [], 'no own look left in the tab')
    assert.equal((await lookOf())!.text, before.text, 'the text never changed')
    assert.equal(readFileSync(mdPath, 'utf8'), diskBefore, 'the look typed nothing into the file')

    // 9. Find (Ctrl+F) in the markdown note: a bar over the editor's corner, every match in the whole text, one of them current.
    const findDoc = ['# Busca', 'A maçã vermelha e a Maçã verde.', '', '| fruta | cor |', '|---|---|', '| maçã | vermelha |', '| pera | verde |', '', 'Mais uma maçã no fim, com **maçã** em negrito.', ''].join(eol)
    writeFileSync(mdPath, findDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, findDoc] as const)
    await setMode(page, noteId, 'rich')
    const bar = `${panel(noteId)} .nf-bar`
    const barCount = () => page.locator(`${bar} .nf-count`).textContent()
    const inField = () => page.evaluate(() => (document as unknown as { activeElement: { className: string } }).activeElement.className)
    const waitCount = (text: RegExp | string) => page.waitForFunction(([sel, t]) => { const s = (document as unknown as { querySelector(q: string): { textContent: string } | null }).querySelector(sel!)?.textContent ?? ''; return new RegExp(t!).test(s) }, [`${bar} .nf-count`, typeof text === 'string' ? `^${text}$` : text.source] as const)
    const current = `${panel(noteId)} .md-editor .md-find-current`
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+f')
    await page.locator(`${bar}:not([hidden])`).waitFor()
    assert.equal(await inField(), 'nf-input', 'the field has the keyboard')
    assert.equal(await barCount(), '', 'nothing typed, nothing counted')
    const geo = await page.evaluate(([b, ed, st]) => {
      const q = (s: string) => (document as unknown as { querySelector(q: string): { getBoundingClientRect(): { top: number; right: number; bottom: number; left: number } } | null }).querySelector(s)!.getBoundingClientRect()
      return { bar: q(b!), editor: q(ed!), strip: q(st!) }
    }, [bar, `${panel(noteId)} .note-editor`, strip(noteId)] as const)
    assert.ok(geo.bar.top >= geo.strip.bottom - 1, 'the bar does not cover the strip')
    assert.ok(geo.bar.top - geo.editor.top < 16 && geo.editor.right - geo.bar.right < 40, 'at the top right of the editor, over the text')
    await page.keyboard.type('maçã')
    await waitCount('1 de 5')
    assert.equal(await page.locator(current).textContent(), 'maçã')
    assert.ok(await page.locator(`${panel(noteId)} .md-editor .md-find`).count() >= 4, 'every match outside the rendered table is marked')
    assert.equal(await page.locator(`${panel(noteId)} .md-table-widget`).count(), 1, 'the table is drawn')
    await page.keyboard.press('Enter')
    await waitCount('2 de 5')
    assert.equal(await page.locator(current).textContent(), 'Maçã', 'case is ignored by default')
    await page.keyboard.press('Enter')
    await waitCount('3 de 5')
    // The match inside the rendered table: its line is revealed, the table is text again and the match is seen.
    await page.waitForFunction(sel => (document as unknown as { querySelectorAll(q: string): { length: number } }).querySelectorAll(sel!).length === 0, `${panel(noteId)} .md-table-widget`)
    await page.locator(current).waitFor()
    assert.equal(await page.locator(current).isVisible(), true, 'the match in the table can be seen')
    assert.match(await page.locator(`${panel(noteId)} .md-editor .cm-line:has(.md-find-current)`).textContent() ?? '', /\| maçã \| vermelha \|/)
    await shot(page, '10-busca.png')
    await page.keyboard.press('Enter')
    await waitCount('4 de 5')
    await page.waitForFunction(sel => (document as unknown as { querySelectorAll(q: string): { length: number } }).querySelectorAll(sel!).length === 1, `${panel(noteId)} .md-table-widget`)
    await page.keyboard.press('Enter')
    await waitCount('5 de 5')
    assert.equal(await page.locator(current).textContent(), 'maçã', 'a match inside **bold**: its line shows the markers, the match is seen')
    await page.keyboard.press('Enter')
    await waitCount('1 de 5')
    await page.keyboard.press('Shift+Enter')
    await waitCount('5 de 5')
    // F3 and Shift+F3, from the field and from the editor.
    await page.keyboard.press('F3')
    await waitCount('1 de 5')
    await page.keyboard.press('Shift+F3')
    await waitCount('5 de 5')
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    await page.keyboard.press('F3')
    await waitCount('1 de 5')
    assert.equal((await noteOf(page, noteId))!.text, findDoc, 'searching typed nothing')
    // The case switch.
    await page.keyboard.press('Control+f')
    assert.equal(await inField(), 'nf-input', 'Ctrl+F with the bar open gives the field the keyboard back')
    await page.locator(`${bar} .nf-case`).click()
    assert.equal(await page.locator(`${bar} .nf-case`).getAttribute('aria-pressed'), 'true')
    await waitCount(/^\d de 4$/)
    await page.locator(`${bar} .nf-case`).click()
    await waitCount(/^\d de 5$/)
    // An edit with the bar open: the count follows (and undo takes it back).
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' maçã')
    await waitCount(/^\d de 6$/)
    await page.keyboard.press('Control+z')
    await waitCount(/^\d de 5$/)
    // Esc closes it from the field: marks gone, keyboard in the editor, the text comes back with Ctrl+F.
    await page.keyboard.press('Control+f')
    await page.keyboard.press('Escape')
    await page.locator(`${bar}[hidden]`).waitFor({ state: 'attached' })
    assert.equal(await page.locator(`${panel(noteId)} .md-editor .md-find`).count(), 0, 'the marks are gone')
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    assert.equal(await page.evaluate(() => (document as unknown as { activeElement: { className: string } }).activeElement.className.includes('cm-content')), true, 'the keyboard is in the editor')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await page.keyboard.press('Control+f')
    await page.locator(`${bar}:not([hidden])`).waitFor()
    assert.equal(await page.locator(`${bar} .nf-input`).inputValue(), 'maçã', 'the text is remembered')
    await waitCount(/^\d de 5$/)
    // The modes keep the bar and its matches.
    for (const mode of ['raw', 'formatted', 'rich'] as const) {
      await setMode(page, noteId, mode)
      assert.equal(await page.locator(`${bar}:not([hidden])`).count(), 1, `${mode}: the bar stays`)
      await waitCount(/^\d de 5$/)
    }
    // A narrow pane: the bar shrinks ("3/5") and never passes the pane.
    await page.evaluate(sel => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel!)
      if (el) { el.style.width = '320px'; el.style.maxWidth = '320px' }
    }, panel(noteId))
    await waitCount(/^\d\/5$/)
    const narrow = await page.evaluate(([b, p]) => {
      const q = (s: string) => (document as unknown as { querySelector(q: string): { getBoundingClientRect(): { left: number; right: number } } | null }).querySelector(s)!.getBoundingClientRect()
      return { bar: q(b!), pane: q(p!) }
    }, [bar, panel(noteId)] as const)
    assert.ok(narrow.bar.left >= narrow.pane.left && narrow.bar.right <= narrow.pane.right, 'the bar stays inside the pane')
    await shot(page, '11-busca-estreita.png')
    // Under 440 px the bar is a strip across the top of the editor and nothing is under it: the first line starts below it.
    const strip440 = await page.evaluate(([b, ed]) => {
      const q = (s: string) => (document as unknown as { querySelector(q: string): { getBoundingClientRect(): { left: number; right: number; top: number; bottom: number } } | null }).querySelector(s)!.getBoundingClientRect()
      return { bar: q(b!), host: q(`${ed} .md-editor`), line: q(`${ed} .md-editor .cm-line`), pane: q(ed!) }
    }, [bar, `${panel(noteId)} .note-editor`] as const)
    assert.ok(Math.abs(strip440.bar.left - strip440.pane.left) <= 1 && Math.abs(strip440.bar.right - strip440.pane.right) <= 1, 'the strip takes the width of the pane')
    assert.ok(strip440.line.top >= strip440.bar.bottom - 1, 'the first line is below the strip')
    await shot(page, '20-find-narrow.png')
    await page.evaluate(sel => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel!)
      if (el) { el.style.width = ''; el.style.maxWidth = '' }
    }, panel(noteId))
    await waitCount(/^\d de 5$/)
    await page.keyboard.press('Escape')
    await page.locator(`${bar}[hidden]`).waitFor({ state: 'attached' })
    // A match far down the text is brought to the middle of the view.
    const longDoc = Array.from({ length: 300 }, (_, i) => (i === 250 ? 'aqui está o ALVO da busca' : `linha ${i + 1} de enchimento`)).join(eol) + eol
    writeFileSync(mdPath, longDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, longDoc] as const)
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+f')
    await page.locator(`${bar}:not([hidden])`).waitFor()
    await page.keyboard.type('alvo')
    await waitCount('1 de 1')
    await page.waitForFunction(([cur, ed]) => {
      const q = (s: string) => (document as unknown as { querySelector(q: string): { getBoundingClientRect(): { top: number; bottom: number } } | null }).querySelector(s)?.getBoundingClientRect()
      const a = q(cur!), b = q(ed!)
      return !!a && !!b && a.top > b.top && a.bottom < b.bottom
    }, [current, `${panel(noteId)} .md-editor .cm-scroller`] as const)
    await page.keyboard.type('zzz')
    await waitCount('Sem resultados')
    await page.keyboard.press('Escape')
    await page.locator(`${bar}[hidden]`).waitFor({ state: 'attached' })
    await sleep(700)
    assert.equal(readFileSync(mdPath, 'utf8'), longDoc, 'finding never touches the file')
    assert.equal((await noteOf(page, noteId))!.dirty, false)

    // 10. Links. A link written loose in the text (the guide of an agent in a quote) is a link in every mode, and follows the one link piece.
    const shellId = (await page.evaluate(() => window.__tether.panelIds())).find(id => /^[0-9a-f]{8}$/.test(id))
    assert.ok(shellId, 'the shell pane is there')
    const tetherLink = `tether://tab/${shellId}`
    const linkDoc = ['# Links', '', `> Guia do agente: ${tetherLink}`, '', 'texto sem link', ''].join(eol)
    writeFileSync(mdPath, linkDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, linkDoc] as const)
    const looseLink = `${panel(noteId)} .md-editor .cm-line .md-link`
    for (const mode of ['raw', 'formatted', 'rich'] as const) {
      await setMode(page, noteId, mode)
      await page.locator(looseLink).first().waitFor()
      assert.equal(await page.locator(looseLink).first().textContent(), tetherLink, `${mode}: the whole address is the link`)
      assert.equal(await page.locator(looseLink).count(), 1, `${mode}: drawn once`)
    }
    await page.evaluate(id => window.__tether.activatePanel(id), noteId)
    await page.waitForFunction(id => window.__tether.activeId() === id, noteId)
    // The hover tip names the gestures of a link (Ctrl is the link key in a text editor).
    // The same address loose inside a rendered table (Rico): drawn as a link, and Ctrl+click follows it; a plain click turns the table into text.
    const tableDoc = ['# Tabela', '', '| quem | guia |', '|---|---|', `| agente | ${tetherLink} |`, '', 'fim', ''].join(eol)
    writeFileSync(mdPath, tableDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, tableDoc] as const)
    await setMode(page, noteId, 'rich')
    const tableLink = `${panel(noteId)} .md-table-widget .md-link[data-found]`
    await page.locator(tableLink).waitFor()
    assert.equal(await page.locator(tableLink).textContent(), tetherLink, 'the loose address in the cell is a link')
    await page.evaluate(id => window.__tether.activatePanel(id), noteId)
    await page.locator(tableLink).click({ modifiers: ['Control'] })
    await page.waitForFunction(id => window.__tether.activeId() === id, shellId)
    await page.evaluate(id => window.__tether.activatePanel(id), noteId)
    await page.waitForFunction(id => window.__tether.activeId() === id, noteId)
    await shot(page, '21-table-link.png')
    await page.locator(tableLink).click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    assert.ok((await page.locator('#ctx-menu li').allTextContents()).some(r => /Abrir/.test(r)), 'the menu of a link opens from the cell')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => (document as unknown as { getElementById(id: string): unknown }).getElementById('ctx-menu') === null)
    writeFileSync(mdPath, linkDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, linkDoc] as const)
    await page.locator(looseLink).first().waitFor()
    await page.locator(looseLink).first().hover()
    await page.locator('.md-editor .cm-tooltip .md-link-tip').waitFor()
    assert.match((await page.locator('.md-editor .cm-tooltip .md-link-tip').textContent())!, /^Ctrl\+clique: abrir · Ctrl\+Alt\+clique: espiar · Ctrl\+Shift\+clique: visualizar · botão direito: menu$/)
    await shot(page, '13-link.png')
    // A plain click is the text's: the cursor goes there and nothing is followed.
    await page.locator(looseLink).first().click()
    await sleep(500)
    assert.equal(await page.evaluate(() => window.__tether.activeId()), noteId, 'a plain click follows nothing')
    // Ctrl held: the link is underlined (the hand), and the click follows it: the pane the address names comes forward.
    await page.keyboard.down('Control')
    await page.locator(looseLink).first().hover()
    await page.waitForFunction(sel => (document as unknown as { querySelector(s: string): unknown }).querySelector(sel) !== null, `${panel(noteId)} .md-editor.md-link-key`)
    await page.keyboard.up('Control')
    await page.locator(looseLink).first().click({ modifiers: ['Control'] })
    await page.waitForFunction(id => window.__tether.activeId() === id, shellId)
    await page.evaluate(id => window.__tether.activatePanel(id), noteId)
    await page.waitForFunction(id => window.__tether.activeId() === id, noteId)
    // The right button on the link shows the menu of a link; off a link the editor has no link menu.
    await page.locator(looseLink).first().click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const rows = await page.locator('#ctx-menu li').allTextContents()
    assert.ok(rows.some(r => /Abrir/.test(r)), `the menu of a link offers to open it (${rows.join(' | ')})`)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => (document as unknown as { getElementById(id: string): unknown }).getElementById('ctx-menu') === null)
    assert.equal(readFileSync(mdPath, 'utf8'), linkDoc, 'following links typed nothing')
    assert.equal((await noteOf(page, noteId))!.dirty, false)
    await setMode(page, noteId, 'rich')

    // 12. The tab's preferences box ("Nesta guia"): the strip's button opens it; a control writes the tab's own value and the editor
    // follows; the button takes the accent while the tab differs; "↺" gives one back, "Voltar tudo" all; Esc gives the keyboard back.
    const prefsBtn = `${strip(noteId)} [data-action="prefs"]`
    const prefsBox = `${panel(noteId)} .np-box`
    const prefsOpen = async (): Promise<void> => { await page.locator(prefsBtn).click(); await page.locator(`${prefsBox}:not([hidden])`).waitFor() }
    const prefsDiffer = (): Promise<boolean> => page.locator(prefsBtn).evaluate(b => b.classList.contains('differs'))
    const prefsRow = (id: string) => `${prefsBox} .np-row[data-pref="${id}"]`
    const prefsFocusInside = (): Promise<boolean> => page.evaluate(sel => { const a = (document as unknown as { activeElement: { closest(s: string): unknown } | null }).activeElement; return !!a && !!a.closest(sel) }, prefsBox)
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    assert.equal(await page.locator(prefsBtn).isDisabled(), false, 'the preferences button is on')
    assert.equal(await prefsDiffer(), false, 'nothing differs: the button keeps its colour')
    const prefsBtnWidth = (await page.locator(prefsBtn).boundingBox())!.width
    await prefsOpen()
    assert.deepEqual(await page.locator(`${prefsBox} .nb-label`).allTextContents(), ['Geral', 'Markdown', 'Markdown › Formatado', 'Markdown › Rico'])
    assert.equal(await page.locator(`${prefsBox} .nb-head .nb-hint`).textContent(), 'segue o geral')
    assert.equal(await prefsFocusInside(), true, 'the box has the keys')
    assert.equal(await page.locator(`${prefsBox} .nb-foot [data-action="prefs-reset-all"]`).isDisabled(), true, '"Voltar tudo" is off while nothing differs')
    assert.equal(await page.locator(`${prefsRow('bigHeadings')}.na`).count(), 1, 'in Rico, "Títulos maiores" is dim')
    assert.match((await page.locator(prefsRow('bigHeadings')).getAttribute('title')) ?? '', /modo Formatado/, 'and says where it acts')
    assert.equal(await page.locator(`${prefsRow('richWidth')}.na`).count(), 0)
    assert.equal(await page.locator(`${prefsBox} button.np-opt[data-pref="richWidth"][data-value="medium"]`).getAttribute('aria-pressed'), 'true', 'the value in force')
    // A choice: the editor follows the tab, the general setting stays.
    await page.locator(`${prefsBox} button.np-opt[data-pref="richWidth"][data-value="wide"]`).click()
    await page.waitForFunction(id => window.__tether.noteLook(id)?.richWidth === '1100px', noteId)
    assert.equal(await prefsDiffer(), true, 'the button takes the accent')
    assert.equal((await page.locator(prefsBtn).boundingBox())!.width, prefsBtnWidth, 'and keeps its width')
    assert.equal(await page.locator(`${prefsRow('richWidth')}.differs`).count(), 1)
    assert.equal(await page.locator(`${prefsBox} .nb-head .nb-hint`).textContent(), '1 diferente do geral')
    assert.equal(await page.locator(`${prefsRow('richWidth')} .np-reset`).isEnabled(), true)
    assert.equal(await page.locator(`${prefsRow('richFont')} .np-reset`).isEnabled(), false)
    assert.equal(await prefsFocusInside(), true, 'the keys stayed in the box')
    assert.match(String((await lookOf())!.overrides.richWidth), /wide/)
    const colorOf = (sel: string) => page.locator(sel).evaluate(b => getComputedStyle(b).color)
    assert.notEqual(await colorOf(prefsBtn), await colorOf(`${strip(noteId)} [data-action="language"]`), 'the accent is drawn')
    await shot(page, '15-prefs-nota.png')
    // A switch.
    await page.locator(`${prefsBox} .np-switch[data-pref="fitNarrow"]`).click()
    await page.waitForFunction(id => /md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? ''), noteId)
    assert.equal(await page.locator(`${prefsBox} .np-switch[data-pref="fitNarrow"]`).getAttribute('aria-checked'), 'false')
    assert.equal(await page.locator(`${prefsBox} .nb-head .nb-hint`).textContent(), '2 diferentes do geral')
    // "↺" of one: only that one goes back, and the button still differs.
    await page.locator(`${prefsRow('richWidth')} .np-reset`).click()
    await page.waitForFunction(id => window.__tether.noteLook(id)?.richWidth === '820px', noteId)
    assert.equal(await page.locator(`${prefsRow('richWidth')}.differs`).count(), 0)
    assert.equal(await prefsDiffer(), true, 'fitNarrow still differs')
    assert.match(String((await lookOf())!.className), /md-rich-fixed/)
    assert.equal(await prefsFocusInside(), true, 'the keys stay in the box after the "↺" goes away')
    // "Voltar tudo".
    await page.locator(`${prefsBox} [data-action="prefs-reset-all"]`).click()
    await page.waitForFunction(id => !/md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? 'md-rich-fixed'), noteId)
    assert.equal(await prefsDiffer(), false, 'the button is normal again')
    assert.deepEqual(Object.keys((await lookOf())!.overrides), [], 'no own preference left in the tab')
    assert.equal(await page.locator(`${prefsBox} [data-action="prefs-reset-all"]`).isDisabled(), true)
    assert.equal(await prefsFocusInside(), true)
    // Tab walks inside the box; Esc closes it and gives the keyboard back to the editor.
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
    assert.equal(await prefsFocusInside(), true, 'Tab stays among the box\'s controls')
    await page.keyboard.press('Escape')
    await page.locator(`${prefsBox}[hidden]`).waitFor({ state: 'attached' })
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    // The button toggles; a click outside closes.
    await prefsOpen()
    await page.locator(prefsBtn).click()
    await page.locator(`${prefsBox}[hidden]`).waitFor({ state: 'attached' })
    await prefsOpen()
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.locator(`${prefsBox}[hidden]`).waitFor({ state: 'attached' })
    // The commands of the palette.
    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.fit-narrow')), 'ran')
    await page.waitForFunction(id => /md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? ''), noteId)
    assert.equal(await prefsDiffer(), true)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.prefs')), 'ran')
    await page.locator(`${prefsBox}:not([hidden])`).waitFor()
    assert.equal(await page.locator(`${prefsRow('fitNarrow')}.differs`).count(), 1)
    await page.keyboard.press('Escape')
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, noteId)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.prefs.reset')), 'ran')
    await page.waitForFunction(id => !/md-rich-fixed/.test(window.__tether.noteLook(id)?.className ?? 'md-rich-fixed'), noteId)
    assert.equal(await prefsDiffer(), false)
    // A narrow pane: the box fits inside it, and nothing in it spills out sideways.
    await page.evaluate(sel => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel)
      if (el) { el.style.width = '320px'; el.style.maxWidth = '320px' }
    }, panel(noteId))
    await sleep(300)
    await prefsOpen()
    const fit = await page.evaluate(([p, b]) => {
      const q = (s: string) => (document as unknown as { querySelector(q: string): { getBoundingClientRect(): { left: number; right: number }; scrollWidth: number; clientWidth: number } | null }).querySelector(s)!
      const pane = q(p!).getBoundingClientRect(), box = q(b!).getBoundingClientRect(), list = q(`${b} .nb-list`)
      return { inside: box.left >= pane.left - 0.5 && box.right <= pane.right + 0.5, spill: list.scrollWidth - list.clientWidth }
    }, [panel(noteId), prefsBox] as const)
    assert.equal(fit.inside, true, 'the box is inside the narrow pane')
    assert.ok(fit.spill <= 1, `no sideways spill in the box (${fit.spill}px)`)
    await shot(page, '15b-prefs-estreita.png')
    await page.keyboard.press('Escape')
    await page.evaluate(sel => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel)
      if (el) { el.style.width = ''; el.style.maxWidth = '' }
    }, panel(noteId))
    await sleep(200)

    // 12c. The minimap of the markdown note (`extensions.note.minimap`, on by default): a column at the right in Cru and Formatado,
    // none in Rico; a press scrolls the editor there and a drag of the visible region follows; the tab's own value and the general
    // setting turn it off.
    const mm = `${panel(noteId)} .md-minimap`
    type MinimapEditors = { minimap(): { editors: Array<{ id: string; enabled: boolean; shown: { option: boolean; width: number } }> } }
    const mdMinimapOf = () => page.evaluate(id => (window.__tether as unknown as MinimapEditors).minimap().editors.find(e => e.id === id), noteId)
    const topOf = async (): Promise<number> => (await lookOf())!.topLine
    assert.equal(await page.locator(mm).count(), 0, 'Rico has no minimap')
    assert.deepEqual((await mdMinimapOf())!.shown, { option: false, width: 0 })
    await prefsOpen()
    assert.equal(await page.locator(`${prefsRow('minimap')}.na`).count(), 1, 'in Rico, "Minimapa" is dim')
    assert.match((await page.locator(prefsRow('minimap')).getAttribute('title')) ?? '', /modos Cru e Formatado/)
    await page.keyboard.press('Escape')
    const textBeforeMinimap = (await noteOf(page, noteId))!.text
    const mapDoc = Array.from({ length: 600 }, (_, i) => (i % 50 === 0 ? `## Seção ${i / 50 + 1}` : `linha ${i} ${'texto '.repeat(i % 9)}`)).join(eol)
    writeFileSync(mdPath, mapDoc)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, mapDoc] as const)
    await setMode(page, noteId, 'formatted')
    await page.locator(mm).waitFor()
    // The column is placed in a frame after the scrollbar shows: wait for it to settle against the scrollbar, then measure.
    await page.waitForFunction(sel => {
      const q = (s: string) => (document as unknown as { querySelector(q: string): { getBoundingClientRect(): { right: number }; offsetWidth: number; clientWidth: number } | null }).querySelector(s)
      const col = q(sel.mm), sc = q(sel.sc)
      return !!col && !!sc && sc.offsetWidth > sc.clientWidth && Math.abs(col.getBoundingClientRect().right - (sc.getBoundingClientRect().right - (sc.offsetWidth - sc.clientWidth))) <= 1
    }, { mm, sc: `${panel(noteId)} .md-editor .cm-scroller` })
    const mmBox = (await page.locator(mm).boundingBox())!
    const paneBox = (await page.locator(panel(noteId)).boundingBox())!
    assert.ok(mmBox.width >= 40 && mmBox.width <= 120, `a narrow column (${mmBox.width}px)`)
    // Left of the vertical scrollbar, as Monaco's: the column ends where the scrollbar begins, and the scrollbar is at the pane's edge.
    const scroller = await page.locator(`${panel(noteId)} .md-editor .cm-scroller`).evaluate(el => ({ sb: (el as HTMLElement).offsetWidth - el.clientWidth, right: el.getBoundingClientRect().right }))
    assert.ok(scroller.sb > 0, `the editor shows a vertical scrollbar (${scroller.sb}px)`)
    assert.ok(Math.abs(mmBox.x + mmBox.width - (scroller.right - scroller.sb)) <= 2, 'the minimap ends where the scrollbar begins')
    assert.ok(scroller.right <= paneBox.x + paneBox.width + 2 && scroller.right >= paneBox.x + paneBox.width - 40, 'the scrollbar is at the right edge')
    assert.ok((await mdMinimapOf())!.shown.width > 0 && (await mdMinimapOf())!.shown.option)
    await prefsOpen()
    assert.equal(await page.locator(`${prefsRow('minimap')}.na`).count(), 0, 'in Formatado, "Minimapa" acts')
    await page.keyboard.press('Escape')
    // A press near the bottom brings the end of the document; the canvas is drawn.
    await page.mouse.click(mmBox.x + mmBox.width / 2, mmBox.y + mmBox.height * 0.9)
    await page.waitForFunction(id => (window.__tether.noteLook(id)?.topLine ?? 0) > 400, noteId)
    const inked = await page.locator(`${mm} canvas`).evaluate(c => {
      const cv = c as unknown as { width: number; height: number; getContext(k: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } }
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data
      let n = 0
      for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n++
      return n
    })
    assert.ok(inked > 200, `the miniature is drawn (${inked} pixels)`)
    await shot(page, '17-minimap.png')
    await shot(page, '22-minimap-left.png')
    // A drag of the visible region up to the top brings the start back.
    const region = (await page.locator(`${mm} .md-minimap-view`).boundingBox())!
    await page.mouse.move(region.x + region.width / 2, region.y + region.height / 2)
    await page.mouse.down()
    for (const f of [0.6, 0.3, 0]) await page.mouse.move(region.x + region.width / 2, mmBox.y + (region.y - mmBox.y) * f + region.height / 2, { steps: 3 })
    await page.mouse.up()
    await page.waitForFunction(id => (window.__tether.noteLook(id)?.topLine ?? 99) < 5, noteId)
    assert.ok(await topOf() < 5)
    // Cru keeps it.
    await setMode(page, noteId, 'raw')
    assert.equal(await page.locator(mm).count(), 1, 'Cru has the minimap')
    // The tab's own value turns it off and "↺" gives it back; the general setting does the same for every tab.
    await prefsOpen()
    await page.locator(`${prefsBox} .np-switch[data-pref="minimap"]`).click()
    await page.locator(mm).waitFor({ state: 'detached' })
    await page.locator(`${prefsRow('minimap')} .np-reset`).click()
    await page.locator(mm).waitFor()
    await page.keyboard.press('Escape')
    await page.evaluate(async key => { const t = (globalThis as unknown as { tether: { settingsList(): Promise<{ entries: { key: string; value: unknown }[] }>; settingsSet(key: string, value: unknown): Promise<unknown> } }).tether; await t.settingsSet(key, !(await t.settingsList()).entries.find(e => e.key === key)!.value) }, 'extensions.note.minimap')
    await page.locator(mm).waitFor({ state: 'detached' })
    await page.evaluate(async key => { const t = (globalThis as unknown as { tether: { settingsList(): Promise<{ entries: { key: string; value: unknown }[] }>; settingsSet(key: string, value: unknown): Promise<unknown> } }).tether; await t.settingsSet(key, !(await t.settingsList()).entries.find(e => e.key === key)!.value) }, 'extensions.note.minimap')
    await page.locator(mm).waitFor()
    writeFileSync(mdPath, textBeforeMinimap)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, textBeforeMinimap] as const)
    await setMode(page, noteId, 'rich')

    // 5. A .ts file in the same session opens in Monaco.
    await page.evaluate(p => window.__tether.openNote(p), tsPath)
    await page.waitForFunction(() => window.__tether.notes().length === 2)
    const tsNote = (await page.evaluate(() => window.__tether.notes())).find(n => n.path.toLowerCase().endsWith('codigo.ts'))!
    await page.locator(`${panel(tsNote.id)} .monaco-editor`).waitFor()
    assert.equal(await page.locator(`${panel(tsNote.id)} .md-editor`).count(), 0, 'no markdown engine on a .ts note')
    assert.equal(tsNote.text, 'export const x: number = 1\n')

    // 6b. The .ts: Cru and Formatado. Cru draws every token in one colour; the model keeps its language and the file stays.
    const tokenColors = (id: string) => page.evaluate(sel => {
      const spans = (document as unknown as { querySelectorAll(s: string): ArrayLike<Element> }).querySelectorAll(sel)
      return new Set(Array.from(spans, s => getComputedStyle(s).color)).size
    }, `${panel(id)} .monaco-editor .view-lines span[class*="mtk"]`)
    const tsStrip = () => page.evaluate(id => window.__tether.noteStrip(id), tsNote.id)
    await page.locator(`${strip(tsNote.id)}`).waitFor()
    assert.deepEqual((await tsStrip())!.modes, ['raw', 'formatted'])
    assert.equal(await page.locator(`${strip(tsNote.id)} [data-action="toc"]`).isVisible(), false, 'no outline for code')
    assert.equal((await tsStrip())!.mode, 'formatted')
    await page.waitForFunction(id => (document as unknown as { querySelectorAll(s: string): { length: number } }).querySelectorAll(`.note-panel[data-note-id="${id}"] .view-lines span[class*="mtk"]`).length > 2, tsNote.id)
    assert.ok(await tokenColors(tsNote.id) > 1, 'Formatado: the tokens have their colours')
    await shot(page, '3-ts-formatado.png')
    await page.locator(`${strip(tsNote.id)} .ns-mode[data-mode="raw"]`).click()
    await page.waitForFunction(id => window.__tether.noteStrip(id)?.mode === 'raw', tsNote.id)
    assert.equal(await tokenColors(tsNote.id), 1, 'Cru: one colour for every token')
    assert.equal((await tsStrip())!.languageId, 'typescript', 'the model keeps its language')
    assert.equal((await tsStrip())!.language, 'TypeScript', 'and the chip shows it')
    await sleep(700)
    assert.equal(readFileSync(tsPath, 'utf8'), 'export const x: number = 1\n', 'switching leaves the .ts alone')
    assert.equal((await noteOf(page, tsNote.id))!.dirty, false)
    await shot(page, '3b-ts-cru.png')
    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.mode.formatted')), 'ran', 'the mode commands act on code')
    await page.waitForFunction(id => window.__tether.noteStrip(id)?.current === 'formatted', tsNote.id)
    assert.ok(await tokenColors(tsNote.id) > 1, 'Formatado again: colours back')

    // 9b. A code file keeps Monaco's own find: Ctrl+F opens its widget and not the note's bar.
    await page.locator(`${panel(tsNote.id)} .monaco-editor .view-lines`).click()
    await page.keyboard.press('Control+f')
    await page.locator(`${panel(tsNote.id)} .monaco-editor .find-widget.visible`).waitFor()
    assert.equal(await page.locator(`${panel(tsNote.id)} .nf-bar:not([hidden])`).count(), 0, 'no bar of the note on code')
    await page.keyboard.press('Escape')
    await page.locator(`${panel(tsNote.id)} .monaco-editor .find-widget.visible`).waitFor({ state: 'detached' })

    // 12b. The preferences box of a code file: only the "Geral" group; the minimap is the tab's own, and "↺" gives it back.
    await page.locator(`${panel(tsNote.id)} .monaco-editor .view-lines`).click()
    const tsPrefsBtn = `${strip(tsNote.id)} [data-action="prefs"]`
    const tsPrefsBox = `${panel(tsNote.id)} .np-box`
    await page.locator(tsPrefsBtn).click()
    await page.locator(`${tsPrefsBox}:not([hidden])`).waitFor()
    assert.deepEqual(await page.locator(`${tsPrefsBox} .nb-label`).allTextContents(), ['Geral'], 'a code file: only the general group')
    assert.deepEqual(await page.locator(`${tsPrefsBox} .np-row`).evaluateAll(rows => rows.map(r => (r as unknown as { dataset: { pref: string } }).dataset.pref)), ['wordWrap', 'minimap', 'lineNumbers'])
    assert.equal(await page.locator(`${tsPrefsBox} .np-row.na`).count(), 0, 'all three act in a code file')
    assert.equal(await page.locator(tsPrefsBtn).evaluate(b => b.classList.contains('differs')), false)
    const minimapOf = () => page.evaluate(id => (window.__tether as unknown as { minimap(): { editors: Array<{ id: string; enabled: boolean; override: boolean | null }> } }).minimap().editors.find(e => e.id === id), tsNote.id)
    assert.equal((await minimapOf())!.enabled, true, 'the minimap is on by default')
    await page.locator(`${tsPrefsBox} .np-switch[data-pref="minimap"]`).click()
    await page.waitForFunction(id => (window.__tether as unknown as { minimap(): { editors: Array<{ id: string; enabled: boolean }> } }).minimap().editors.find(e => e.id === id)?.enabled === false, tsNote.id)
    assert.equal((await minimapOf())!.override, false, 'the tab\'s own value')
    assert.equal(await page.locator(tsPrefsBtn).evaluate(b => b.classList.contains('differs')), true)
    assert.equal((await page.evaluate(() => (window.__tether as unknown as { minimap(): { setting: boolean } }).minimap().setting)), true, 'the general setting is not touched')
    await shot(page, '16-prefs-codigo.png')
    await page.locator(`${tsPrefsBox} .np-row[data-pref="minimap"] .np-reset`).click()
    await page.waitForFunction(id => (window.__tether as unknown as { minimap(): { editors: Array<{ id: string; enabled: boolean }> } }).minimap().editors.find(e => e.id === id)?.enabled === true, tsNote.id)
    assert.equal(await page.locator(tsPrefsBtn).evaluate(b => b.classList.contains('differs')), false)
    await page.keyboard.press('Escape')
    await page.locator(`${tsPrefsBox}[hidden]`).waitFor({ state: 'attached' })
    await page.waitForFunction(id => window.__tether.note(id)?.focused === true, tsNote.id)
    assert.equal(readFileSync(tsPath, 'utf8'), 'export const x: number = 1\n', 'the preferences typed nothing into the file')

    // 6c. A .txt: plain text, no switcher.
    await page.evaluate(p => window.__tether.openNote(p), txtPath)
    await page.waitForFunction(() => window.__tether.notes().length === 3)
    const txtNote = (await page.evaluate(() => window.__tether.notes())).find(n => n.path.toLowerCase().endsWith('leia.txt'))!
    await page.locator(`${strip(txtNote.id)}`).waitFor()
    assert.equal(await page.locator(`${panel(txtNote.id)} .ns-mode:visible`).count(), 0, 'no switcher for plain text')
    assert.equal((await page.evaluate(id => window.__tether.noteStrip(id), txtNote.id))!.switcher, 'none')
    assert.equal((await page.evaluate(id => window.__tether.noteStrip(id), txtNote.id))!.language, 'Texto simples')

    // 6d. A narrow pane: the markdown note in a column of about 320 px keeps the strip on one line.
    await page.evaluate(id => window.__tether.activatePanel(id), noteId)
    await page.locator(strip(noteId)).waitFor()
    await page.evaluate(sel => {
      const el = (document as unknown as { querySelector(s: string): { style: Record<string, string> } | null }).querySelector(sel)
      if (el) { el.style.width = '320px'; el.style.maxWidth = '320px' }
    }, panel(noteId))
    await sleep(300)
    const box = await page.evaluate(sel => {
      const el = (document as unknown as { querySelector(s: string): { clientWidth: number; scrollWidth: number; getBoundingClientRect(): { height: number } } | null }).querySelector(sel)
      return el ? { height: el.getBoundingClientRect().height, client: el.clientWidth, scroll: el.scrollWidth } : undefined
    }, strip(noteId))
    assert.ok(box, 'the strip is there')
    assert.ok(box.height <= 31, `one line (${box.height}px)`)
    assert.ok(box.scroll <= box.client + 1, `nothing overflows (${box.scroll} > ${box.client})`)
    await shot(page, '4-guia-estreita.png')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const d of [home, dir]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})

test('app note markdown: the lines a disk reload changed flash in the three modes and fade; typing does not flash', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-noteflash-'))
  const dir = mkdtempSync(join(tmpdir(), 'tether-noteflash-dir-'))
  const mdPath = join(dir, 'pisca.md')
  const base = (a: string, b: string) => `# Pisca\n\nprimeira linha\n\n${a}\n\nlinha do meio\n\n${b}\n\núltima linha\n`
  writeFileSync(mdPath, base('segunda', 'terceira'))
  const shots = process.env.NOTE_STRIP_SHOTS
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await createShell(page, dir)
    await page.evaluate(p => window.__tether.openNote(p), mdPath)
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const noteId = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    await page.locator(`${panel(noteId)} .note-editor .md-editor`).waitFor()
    const flashing = () => page.evaluate(sel => {
      const d = document as unknown as { querySelectorAll(s: string): ArrayLike<{ textContent: string | null }> }
      return Array.from(d.querySelectorAll(`${sel} .cm-line.md-flash`)).map(l => l.textContent ?? '')
    }, panel(noteId))

    let n = 0
    for (const mode of ['raw', 'formatted', 'rich'] as const) {
      await setMode(page, noteId, mode)
      assert.deepEqual(await flashing(), [], `${mode}: nothing flashes before a reload`)
      n++
      const a = `segunda ${mode} ${n}`, b = `terceira ${mode} ${n}`
      const text = base(a, b)
      writeFileSync(mdPath, text)
      await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, text] as const)
      await page.waitForFunction(sel => document.querySelectorAll(`${sel} .cm-line.md-flash`).length >= 2, panel(noteId), { timeout: 1200 })
      const lit = await flashing()
      assert.equal(lit.length, 2, `${mode}: only the two changed lines flash (${JSON.stringify(lit)})`)
      assert.ok(lit[0]!.includes(a) && lit[1]!.includes(b), `${mode}: the changed lines flash`)
      if (mode === 'rich' && shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, '19-flash.png') }) }
      await page.waitForFunction(sel => document.querySelectorAll(`${sel} .cm-line.md-flash`).length === 0, panel(noteId), { timeout: 4000 })
      assert.equal((await noteOf(page, noteId))!.dirty, false, `${mode}: a reload never dirties the note`)
      assert.equal(readFileSync(mdPath, 'utf8'), text, `${mode}: the file is untouched`)
    }

    // A reload that rewrites the lines around a selection leaves the selection on its own (unchanged) line: the disk reload
    // replaces whole lines, and the selection inside that run used to turn into a range from the first edited line to the last
    // (drawn as two stray bars in the rich mode, for good).
    await setMode(page, noteId, 'rich')
    const list = (a: string, c: string) => `# Lista\n\n1. um${a}\n2. dois alvo\n3. tres${c}\n4. quatro\n`
    const selectionsOf = () => page.evaluate(id => ((window.__tether.note(id) as unknown) as { selections: Array<{ startLineNumber: number; endLineNumber: number }> }).selections, noteId)
    const barsOf = () => page.evaluate(sel => (document as unknown as { querySelectorAll(s: string): { length: number } }).querySelectorAll(`${sel} .cm-selectionBackground`).length, panel(noteId))
    writeFileSync(mdPath, list('', ''))
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, list('', '')] as const)
    await page.waitForFunction(sel => document.querySelectorAll(`${sel} .cm-line.md-flash`).length === 0, panel(noteId), { timeout: 4000 })
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.keyboard.press('Control+f')
    await page.locator(`${panel(noteId)} .nf-bar:not([hidden])`).waitFor()
    await page.keyboard.type('alvo')
    await sleep(300)
    await page.keyboard.press('Escape')
    assert.deepEqual((await selectionsOf()).map(s => [s.startLineNumber, s.endLineNumber]), [[4, 4]], 'the found word is selected')
    const edited = list(' (editado)', ' (editado)')
    writeFileSync(mdPath, edited)
    await page.waitForFunction(([id, t]) => window.__tether.note(id!)?.text === t, [noteId, edited] as const)
    await page.waitForFunction(sel => document.querySelectorAll(`${sel} .cm-line.md-flash`).length >= 2, panel(noteId), { timeout: 1200 })
    await sleep(300)
    assert.deepEqual((await selectionsOf()).map(s => [s.startLineNumber, s.endLineNumber]), [[4, 4]], 'the selection stays on the line the reload left alone')
    assert.equal(await barsOf(), 1, 'only the found word is drawn selected: no stray bars after the reload')
    await page.waitForFunction(sel => document.querySelectorAll(`${sel} .cm-line.md-flash`).length === 0, panel(noteId), { timeout: 4000 })
    assert.equal(await barsOf(), 1, 'and still one when the flash is gone')

    // Typing is not a reload: no mark.
    await setMode(page, noteId, 'raw')
    await page.locator(`${panel(noteId)} .md-editor .cm-content`).click()
    await page.keyboard.type('digitado')
    await sleep(200)
    assert.deepEqual(await flashing(), [], 'typing does not flash')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const d of [home, dir]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})

test('app note markdown: fenced code coloured by the Monaco tokenizer in formatted and rich, never in raw', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-notecode-'))
  const dir = mkdtempSync(join(tmpdir(), 'tether-notecode-dir-'))
  const mdPath = join(dir, 'codigo.md')
  const text = '# Blocos de código\n\nUm script:\n\n```python\ndef soma(a, b):\n    # devolve a soma\n    return a + b  # fim\n\nprint(soma(1, 2), "ok")\n```\n\nE uma configuração:\n\n```json\n{\n  "nome": "tether",\n  "versao": 3,\n  "ativo": true\n}\n```\n'
  writeFileSync(mdPath, text)
  const shots = process.env.NOTE_STRIP_SHOTS
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await createShell(page, dir)
    await page.evaluate(p => window.__tether.openNote(p), mdPath)
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const noteId = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    await page.locator(`${panel(noteId)} .note-editor .md-editor`).waitFor()

    /** Monaco-coloured spans per fence language (by the text of the block's lines), and whether they carry a colour. */
    const coloured = () => page.evaluate(sel => {
      type El = { className: string; textContent: string | null; closest(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> }
      const d = document as unknown as { querySelectorAll(s: string): ArrayLike<El> }
      const spans = Array.from(d.querySelectorAll(`${sel} .cm-line.md-fence [class*="mtk"]`))
      const colours = new Set(spans.map(s => getComputedStyle(s as unknown as Element).color))
      const of = (word: string) => spans.filter(s => (s.closest('.cm-line')?.textContent ?? '').includes(word)).length
      return { python: of('soma') + of('return'), json: of('"nome"') + of('"versao"'), colours: colours.size }
    }, panel(noteId))

    for (const mode of ['formatted', 'rich'] as const) {
      await setMode(page, noteId, mode)
      await page.waitForFunction(sel => {
        const d = document as unknown as { querySelectorAll(s: string): ArrayLike<{ closest(s: string): { textContent: string | null } | null }> }
        const spans = Array.from(d.querySelectorAll(`${sel} .cm-line.md-fence [class*="mtk"]`))
        return spans.some(s => s.closest('.cm-line')?.textContent?.includes('return')) && spans.some(s => s.closest('.cm-line')?.textContent?.includes('"nome"'))
      }, panel(noteId), { timeout: 10_000 })
      const c = await coloured()
      assert.ok(c.python > 0, `${mode}: python block coloured`)
      assert.ok(c.json > 0, `${mode}: json block coloured`)
      assert.ok(c.colours >= 3, `${mode}: several colours (${c.colours})`)
      if (mode === 'rich' && shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, '18-code.png') }) }
    }
    await setMode(page, noteId, 'raw')
    await sleep(300)
    assert.equal(await page.locator(`${panel(noteId)} .cm-content [class*="mtk"]`).count(), 0, 'raw: no colouring')
    await sleep(700)
    const n = (await noteOf(page, noteId))!
    assert.equal(n.dirty, false, 'never dirty')
    assert.equal(readFileSync(mdPath, 'utf8'), text, 'the file is untouched')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const d of [home, dir]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})
