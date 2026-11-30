// E2E of the note's conflict with a real keyboard, against the real tetherd on a private home/pipe, hidden window.
//   1. the file changes outside while the person types: the question opens and nothing is written;
//   2. Esc closes it: it does not come back, the notice with "Resolver" sits above the editor (not over it), and the
//      text can be selected and copied;
//   3. "Salvar nota como…" is refused with its reason on screen, and the chosen file is not created;
//   4. another change outside does not bring the question; "Resolver" does, once, and "keep" writes the text;
//   5. (second test, skipped until the dialog can open with a neutral focus) no choice has the focus, Enter and Space
//      of someone typing, held keys included, choose nothing, and Tab reaches the choices.
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  openNote(path: string): Promise<void>
  notes(): { id: string; path: string; text: string; dirty: boolean }[]
}
declare const window: { __tether: Hooks }
declare const document: { activeElement: { closest(sel: string): unknown } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const QUESTION = 'dialog.ask[data-dialog="note-conflict"][open]'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

/** The app with one note open on a temporary file, the keyboard in its editor. */
async function withNote(name: string, run: (o: { app: ElectronApplication; page: Page; file: string; dir: string }) => Promise<void>): Promise<void> {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), `tether-${name}-`))
  const dir = mkdtempSync(join(tmpdir(), `tether-${name}-dir-`))
  const file = join(dir, 'note.md')
  writeFileSync(file, 'first')
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, `\\\\.\\pipe\\tether-${name}-${process.pid}`))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.evaluate(path => window.__tether.openNote(path), file)
    await page.waitForFunction(() => window.__tether.notes()[0]?.text === 'first')
    await page.locator('.note-panel .view-lines').click()
    await page.keyboard.press('Control+End')
    await run({ app, page, file, dir })
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const d of [home, dir]) for (let i = 0; i < 5; i++) {
      try { rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
}

/** Types without a pause long enough for the autosave; the file changes outside in the middle of it. */
async function changeWhileTyping(page: Page, file: string): Promise<void> {
  const typing = page.keyboard.type(' mine'.repeat(8), { delay: 40 })
  await sleep(400)
  writeFileSync(file, 'theirs')
  await page.waitForSelector(QUESTION)
  await typing
}

test('app note conflict: Esc leaves a notice with "Resolver" that does not cover the text; save as says why not', async () => {
  await withNote('noteconflict', async ({ app, page, file, dir }) => {
    const question = page.locator(QUESTION)
    const resolveButton = page.locator('.note-panel .note-state button', { hasText: 'Resolver' })
    await changeWhileTyping(page, file)
    assert.equal(readFileSync(file, 'utf8'), 'theirs', 'nothing was written')

    await page.keyboard.press('Escape')
    await question.waitFor({ state: 'detached' })
    await resolveButton.waitFor()
    await sleep(3000)
    assert.equal(await question.count(), 0, 'the question does not come back by itself')
    assert.equal(readFileSync(file, 'utf8'), 'theirs')
    const mine = (await page.evaluate(() => window.__tether.notes()))[0]!
    assert.ok(mine.dirty && mine.text.startsWith('first mine'), mine.text)

    const notice = (await page.locator('.note-panel .note-state').boundingBox())!
    const editor = (await page.locator('.note-panel .note-editor').boundingBox())!
    assert.ok(editor.height > 100, `the editor keeps its room (${editor.height})`)
    assert.ok(notice.y + notice.height <= editor.y + 1, `the notice ends (${notice.y + notice.height}) before the editor begins (${editor.y})`)
    await page.locator('.note-panel .view-lines').click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Control+C')
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), mine.text, 'the text can be copied')

    const copy = join(dir, 'copy.md')
    await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as unknown as typeof dialog.showSaveDialog }, copy)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.save-as')), 'ran')
    const refused = page.locator('dialog.ask[data-dialog="note-save-as-failed"][open]')
    await refused.waitFor()
    assert.match(await refused.innerText(), /mudou fora do Tether/)
    assert.ok(!(await refused.innerText()).includes('first mine'), 'without the note\'s text')
    assert.equal(existsSync(copy), false)
    await page.keyboard.press('Escape')
    await refused.waitFor({ state: 'detached' })

    writeFileSync(file, 'theirs, again')
    await sleep(1500)
    assert.equal(await question.count(), 0, 'another change does not ask')
    await resolveButton.dblclick()
    await question.waitFor()
    assert.equal(await question.count(), 1)
    await question.locator('button.choice[data-choice="keep"]').click()
    await page.waitForFunction(() => window.__tether.notes()[0]?.dirty === false)
    assert.equal(readFileSync(file, 'utf8'), mine.text)
    assert.equal(await page.locator('.note-panel .note-state').isVisible(), false, 'the notice is gone')
  })
})

test('app note conflict: the keys of someone typing choose nothing', { skip: 'waits for the dialog to open with a neutral focus (app/renderer/dialog.ts)' }, async () => {
  for (const key of ['Enter', 'Space']) {
    await withNote(`noteconflict-${key.toLowerCase()}`, async ({ page, file }) => {
      const question = page.locator(QUESTION)
      const focused = (selector: string): Promise<boolean> => page.evaluate(s => !!document.activeElement?.closest(s), selector)
      // The key is held while the question opens: its repeats and its keyup reach the page after it.
      await page.keyboard.type(' mine', { delay: 40 })
      await page.keyboard.down(key)
      writeFileSync(file, 'theirs')
      const until = Date.now() + 10_000
      while (await question.count() === 0 && Date.now() < until) { await page.keyboard.down(key); await sleep(30) }
      await question.waitFor()
      for (let i = 0; i < 10; i++) { await page.keyboard.down(key); await sleep(30) }
      await page.keyboard.up(key)
      assert.equal(await question.count(), 1, `${key} held: the question stays`)
      assert.equal(await focused('dialog.ask'), true, 'the focus is in the dialog')
      assert.equal(await focused('dialog.ask button'), false, 'on no button')

      await page.keyboard.press(key)
      await sleep(500)
      assert.equal(await question.count(), 1, `${key} pressed: the question stays`)
      assert.equal(readFileSync(file, 'utf8'), 'theirs')

      await page.keyboard.press('Tab')
      assert.equal(await focused('dialog.ask button.choice'), true, 'Tab reaches the choices')
      await page.keyboard.press('Escape')
      await question.waitFor({ state: 'detached' })
      assert.equal(readFileSync(file, 'utf8'), 'theirs')
    })
  }
})
