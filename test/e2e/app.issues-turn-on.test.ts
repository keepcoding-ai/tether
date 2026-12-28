// E2E of how the Issues extension is turned ON by the person, in the REAL app (private home and pipe, hidden window, the app's own
// tetherd, no LLM), and of two marks of the `+` and the tabs that belong to it. The build is NOT remade here: it runs what
// `npm run app:build` left in app/dist.
//   A. Turning on, as the person does it. The home has no `extensions` in settings.json, so the type is off:
//      1. the `+` has no Issues on its rail and `!` is only text;
//      2. the ≡ menu "Extensões" opens the screen (peek card), the row "Issues" is "Desligada"; the switch is clicked: settings.json lists
//         issues as enabled and the screen offers "Reiniciar o app" (capture turn-on-extensions-dark.png);
//      3. "Reiniciar o app" is the command `app.relaunch`: it spawns a detached next process that Playwright cannot drive, so the same
//         effect is made by closing the app and opening it again on the same home and pipe, keeping the tetherd ALIVE (same pid).
//         What the person sees then is recorded (the `+` type, what creating an issue answers; capture turn-on-after-app-restart-dark.png);
//      4. "Reiniciar o tetherd…" (≡ > Ferramentas, then the dialog's "Reiniciar o tetherd") brings a NEW tetherd that reads the
//         settings: creating an issue from the `+` works and its tab opens (capture turn-on-after-daemon-restart-dark.png);
//      5. what happened to a terminal tab that was open is recorded at each restart (slot pid and status, the tab).
//   B. The seal: an issue with an open question whose owner is a tab shows the seal on that tab; CLOSING the issue from its screen
//      (⋯ > "Fechar a issue") takes the seal away for good (it does not come back when the issue's own tab is closed).
//      Captures seal-{before,after}-dark.png.
//   C. The counter: a channel row of the `+` with unread lines shows the small count (`.selo.badge`, 16 px high), measured and
//      captured dark and light (chooser-channel-count-{dark,light}.png).
// Captures go to ISSUE_TURN_ON_SHOTS_DIR (default C:/atrium/.tmp/issue-real-shots). ISSUE_TURN_ON_KEEP=1 keeps the homes.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-turn-on.test.ts   (one E2E at a time)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { issueFrontMatter } from '../../extensions/issues/schema.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { Scene } from '../unit/issues-screen-fixture.ts'
import { pidAlive, removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { clickMenuItem } from './menu-helpers.ts'

type SlotView = { slotId: string; status: string; pid?: number }
type Hooks = {
  panelIds(): string[]
  connection(): { connected: boolean; pid: number } | undefined
  slots(): SlotView[]
  empty(id: string): { query: string; scope: string; shown: { id: string }[] } | undefined
  closePanel(id: string): void
  newTab(): void
  profiles(): unknown[]
  empties(): { id: string }[]
  padFrames(): { pad: string; panes: string[] }[]
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.ISSUE_TURN_ON_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
/** Like waitUntil, but the condition may be asynchronous (the shared one takes only a sync condition: a Promise would always pass). */
async function until(cond: () => Promise<boolean> | boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timeout (${timeoutMs} ms) waiting for ${what}`)
    await sleep(100)
  }
}
const note = (s: string): void => console.log(`# turn-on: ${s}`)

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  const added = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
  assert.equal(added.length, 1, 'one new tab for the shell')
  return added[0]!
}

/** Ctrl+N: an empty tab beside the active pane, its chooser with the keyboard. */
async function plusTab(page: Page): Promise<{ sel: string; id: string }> {
  const before = await page.evaluate(() => window.__tether.empties().map(e => e.id))
  await page.evaluate(() => window.__tether.newTab())
  await page.waitForFunction(b => window.__tether.empties().length === b.length + 1, before)
  const id = (await page.evaluate(() => window.__tether.empties().map(e => e.id))).find(i => !before.includes(i))!
  const sel = `.empty-panel[data-empty-id="${id}"]`
  await page.waitForSelector(`${sel} .ch-q`)
  await page.locator(`${sel} .ch-q`).focus()
  return { sel, id }
}

async function theme(page: Page, scheme: 'dark' | 'light'): Promise<void> {
  await page.evaluate(sc => window.tether.setTheme(sc), scheme)
  await page.waitForFunction(sc => document.documentElement.dataset.theme === sc, scheme)
  await page.mouse.move(5, 5)
  await sleep(400)
}

/** Stops what a test started, by identity only: the app (never the tetherd) with `app`, every claimed tetherd with `daemons`. */
function reaper(): { daemons: Owned[]; app: () => ElectronApplication | undefined; set(a: ElectronApplication | undefined): void; stopApp(): Promise<void>; stop(): Promise<void> } {
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  const stopApp = async (): Promise<void> => {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    app = undefined
  }
  return {
    daemons, app: () => app, set: a => { app = a }, stopApp,
    stop: async () => {
      await stopApp()
      for (const d of daemons.splice(0)) {
        const r = await killOwned(d, { tree: true })
        if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
      }
    },
  }
}

const settingsOf = (home: string): { enabled: string[] } => {
  const ext = (parseSettings(readFileSync(join(home, 'settings.json'), 'utf8')).value as { extensions?: { enabled?: string[] } }).extensions
  return { enabled: ext?.enabled ?? [] }
}
const issuesOnDisk = (home: string): string[] => (existsSync(join(home, 'issues')) ? readdirSync(join(home, 'issues')).filter(n => n.startsWith('i_')) : [])
const slotOf = (page: Page, id: string): Promise<SlotView | undefined> => page.evaluate(i => window.__tether.slots().find(s => s.slotId === i), id)

test('issues turn-on: the person turns Issues on in Extensões; what each restart gives her', { timeout: 600_000 }, async () => {
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-issues-turn-on-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ theme: 'dark' }))
  const pipe = uniquePipe(home)
  const run = reaper()
  const errors: string[] = []
  try {
    // ---- the app as it comes: no `extensions` in settings.json, the type is off ----
    let page: Page, errs: string[]
    let app: ElectronApplication
    ;({ app, page, errors: errs } = await launch(home, pipe))
    run.set(app)
    const pid1 = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid1 && pidAlive(pid1), 'the app spawned its own tetherd')
    run.daemons.push(await claim(pid1, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    await theme(page, 'dark')
    const shell = await createShell(page, work)
    await until(async () => (await slotOf(page, shell))?.status === 'running', 30_000, 'the shell tab is running')
    const shellPid1 = (await slotOf(page, shell))!.pid

    const first = await plusTab(page)
    assert.equal(await page.locator(`${first.sel} .ch-rail`).innerText().then(t => /Issues/.test(t)), false, 'the type is off: no Issues on the rail')
    await page.keyboard.type('!')
    await sleep(400)
    assert.notEqual(await page.evaluate(i => window.__tether.empty(i)?.scope, first.id), 'issue', '`!` picks no type while it is off')
    await page.evaluate(i => window.__tether.closePanel(i), first.id)

    // ---- 1. ≡ > Extensões > the switch of "Issues" ----
    await page.click('#btn-menu')
    await page.waitForSelector('#app-menu:not([hidden])')
    await clickMenuItem(page, 'extensions.show')
    await page.waitForSelector('#peek .ext-pane .ext-row[data-ext="issues"]')
    const row = page.locator('#peek .ext-row[data-ext="issues"]')
    assert.equal(await row.locator('.ext-name').innerText(), 'Issues')
    assert.equal(await row.getAttribute('data-state'), 'disabled', 'off by default')
    const toggle = row.locator('.ext-toggle')
    assert.equal(await toggle.innerText(), 'Desligada')
    assert.equal(await page.locator('#peek .ext-restart').isHidden(), true, 'nothing to restart yet')
    await toggle.click()
    await waitUntil(() => settingsOf(home).enabled.includes('issues'), 10_000, 'settings.json lists issues as enabled')
    await page.waitForSelector('#peek .ext-restart:not([hidden])')
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    assert.equal(await toggle.innerText(), 'Ligada')
    assert.equal(await page.locator('#peek .ext-restart button.ext-relaunch').innerText(), 'Reiniciar o app')
    note(`row after the switch: "${(await row.innerText()).replace(/\s+/g, ' ')}"; banner: "${(await page.locator('#peek .ext-restart').innerText()).replace(/\s+/g, ' ')}"`)
    assert.match(await row.innerText(), /Reiniciar o tetherd/, 'the row of Issues (it has a daemon part) says the tetherd must restart too')
    await sleep(300)
    await page.screenshot({ path: join(SHOTS, 'turn-on-extensions-dark.png') })
    note(`settings.json enabled after the switch: ${JSON.stringify(settingsOf(home).enabled)}`)
    assert.ok(settingsOf(home).enabled.includes('issues'))
    errors.push(...errs)

    // ---- 2. "Reiniciar o app" (the app goes, the tetherd stays) ----
    await run.stopApp()
    assert.ok(pidAlive(pid1), 'closing the app leaves the tetherd alive, as "Reiniciar o app" does')
    ;({ app, page, errors: errs } = await launch(home, pipe))
    run.set(app)
    const pid2 = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.equal(pid2, pid1, 'the app came back to the SAME tetherd (the old one, which read the settings before the switch)')
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), shell, { timeout: 30_000 })
    const afterApp = (await slotOf(page, shell))!
    note(`terminal tab after the app restart: same slot ${afterApp.slotId}, status ${afterApp.status}, pid ${afterApp.pid} (before: ${shellPid1})`)
    assert.equal(afterApp.pid, shellPid1, 'the terminal kept running through "Reiniciar o app"')
    await theme(page, 'dark')

    const second = await plusTab(page)
    const railTwo = await page.locator(`${second.sel} .ch-rail`).innerText()
    note(`the + rail after the app restart: ${JSON.stringify(railTwo.replace(/\s+/g, ' '))}`)
    assert.equal(/Issues/.test(railTwo), true, 'the app already offers the type')
    await page.keyboard.type('!Trocar o ícone da barra')
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown[0]?.id === id, [second.id, 'src:issue:new:Trocar o ícone da barra'] as const, { timeout: 20_000 })
    await page.keyboard.press('Enter')
    await page.locator('dialog.is-nw[open]').waitFor()
    await page.keyboard.press('Enter')
    const settled = await Promise.race([
      page.waitForFunction(() => window.__tether.panelIds().some(i => i.startsWith('issue:'))).then(() => 'tab' as const),
      sleep(8_000).then(() => 'none' as const),
    ])
    await sleep(500)
    const seenText = await page.evaluate(() => {
      const bits: string[] = []
      for (const e of document.querySelectorAll('.empty-panel, [role="alert"], [role="status"], dialog[open], .toast, .notice, .ch-err')) { const t = (e.innerText ?? '').replace(/\s+/g, ' ').trim(); if (t) bits.push(`${e.className || e.tagName}: ${t.slice(0, 300)}`) }
      return bits
    })
    note(`after Enter on "Criar issue" with only the app restarted: ${settled === 'tab' ? 'an issue tab opened' : 'NO issue tab'}; issues on disk ${issuesOnDisk(home).length}; text on screen: ${JSON.stringify(seenText)}`)
    await page.screenshot({ path: join(SHOTS, 'turn-on-after-app-restart-dark.png') })
    note(`console errors while the tetherd was old: ${errs.length}`)
    const oldWindow = errs.length
    const madeAfterApp = issuesOnDisk(home).length
    // A refusal stays in the dialog, which is over the page: it leaves before the menu is pressed.
    if (await page.locator('dialog.is-nw[open]').count() > 0) await page.locator('dialog.is-nw [data-nw="cancel"]').click()

    // ---- 3. "Reiniciar o tetherd…" (≡ > Ferramentas, then the dialog) ----
    await page.click('#btn-menu')
    await page.waitForSelector('#app-menu:not([hidden])')
    await clickMenuItem(page, 'daemon.restart')
    await page.locator('dialog.ask[data-dialog="restart-daemon"][open]').waitFor()
    note(`the restart dialog says: ${JSON.stringify((await page.locator('dialog.ask[data-dialog="restart-daemon"]').innerText()).replace(/\s+/g, ' ').slice(0, 400))}`)
    await page.locator('button.choice[data-choice="restart"]').click()
    let pid3 = 0
    await until(async () => { const p = (await page.evaluate(() => window.__tether.connection()))?.pid; if (p !== undefined && p !== pid1 && pidAlive(p)) pid3 = p; return pid3 !== 0 }, 40_000, 'a new tetherd')
    run.daemons.push(await claim(pid3, { cmdIncludes: daemonMain, what: 'new tetherd' }))
    await waitUntil(() => !pidAlive(pid1), 15_000, 'the old tetherd to exit')
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), shell, { timeout: 30_000 })
    await until(async () => (await slotOf(page, shell))?.status === 'running', 40_000, 'the terminal tab comes back')
    const afterDaemon = (await slotOf(page, shell))!
    note(`terminal tab after the tetherd restart: same slot ${afterDaemon.slotId}, status ${afterDaemon.status}, pid ${afterDaemon.pid} (a new process: ${afterDaemon.pid !== shellPid1})`)

    const third = await plusTab(page)
    await page.keyboard.type('!Trocar o ícone da barra')
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown[0]?.id === id, [third.id, 'src:issue:new:Trocar o ícone da barra'] as const, { timeout: 20_000 })
    await page.keyboard.press('Enter')
    await page.locator('dialog.is-nw[open]').waitFor()
    await page.keyboard.press('Enter')
    await waitUntil(() => issuesOnDisk(home).length === madeAfterApp + 1, 20_000, 'the issue is created by the new tetherd')
    const madeId = issuesOnDisk(home).find(n => n !== undefined && readFileSync(join(home, 'issues', n, 'ISSUE.md'), 'utf8').includes('Trocar o ícone da barra'))!
    await page.waitForFunction(id => window.__tether.panelIds().includes(`issue:${id}`), madeId, { timeout: 20_000 })
    await page.waitForSelector('.is-pane .is-v0 [data-vision="edit"]')
    await sleep(500)
    await page.screenshot({ path: join(SHOTS, 'turn-on-after-daemon-restart-dark.png') })
    errors.push(...errs.slice(oldWindow))
    assert.deepEqual(errors, [], 'no error in the console outside the window where the tetherd was old')
  } finally {
    await run.stop()
    const left = run.daemons.length
    assert.equal(left, 0)
    if (process.env.ISSUE_TURN_ON_KEEP === '1') console.log(`home kept: ${home}`)
    else {
      if (existsSync(home)) await removeHome(home).catch(() => {})
      if (existsSync(work)) await removeHome(work).catch(() => {})
    }
  }
})

const WAITING = 'i_waitaaa'

function writeIssue(home: string, id: string, number: number, title: string, owner: { id: string; name: string }): void {
  const sc = new Scene('Ler a planta\nDesenhar', { owner })
  sc.act((d, s) => askQuestion(d, { question: 'Qual planta?', options: ['a nova', 'a de 2024'] }, s))
  const issue = { ...sc.issue, id, number, title }
  const dir = join(home, 'issues', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify(sc.items, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), '', Object.keys(issue.extra ?? {})))
}

test('issues seal and channel count: closing the issue takes the seal off the tab; the + shows the small unread count', { timeout: 600_000 }, async () => {
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-issues-seal-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ theme: 'dark', extensions: { enabled: ['issues', 'channels'] } }))
  const pipe = uniquePipe(home)
  const run = reaper()
  const all: string[] = []
  try {
    // First start only to have a terminal tab (its slot id is the owner of the issue); then everything stops and the record is seeded.
    let page: Page, errs: string[]
    let app: ElectronApplication
    ;({ app, page, errors: errs } = await launch(home, pipe))
    run.set(app)
    const pidA = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pidA)
    run.daemons.push(await claim(pidA, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    const shell = await createShell(page, work)
    await sleep(500)
    await run.stop()

    // The record: an issue with an open question owned by the terminal tab; channels with unread lines from an agent (the person's mark `seenByUser` is 0).
    writeIssue(home, WAITING, 7, 'Seletor de nova guia', { id: shell, name: 'powershell' })
    const store = await openStore(fsIo, home)
    const agent = { seat: 'a1b2c3d4', id: 'a1b2c3d4', name: 'Kai', role: 'member' as const }
    const mk = async (name: string, lines: number): Promise<void> => {
      const made = await store.create({ name, owner: { kind: 'user' }, createdBy: USER })
      assert.ok(made.ok, `channel ${name} created`)
      for (let i = 0; i < lines; i++) await store.append(made.channel.id, { kind: 'message', from: agent, body: `linha ${i + 1} de ${name}` })
    }
    await mk('obra', 3)
    await mk('rotina', 12)
    await mk('quieto', 0)

    ;({ app, page, errors: errs } = await launch(home, pipe))
    run.set(app)
    const pidB = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pidB)
    run.daemons.push(await claim(pidB, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), shell, { timeout: 30_000 })
    const sealOf = (): Promise<{ cls: string; title: string } | null> => page.evaluate(id => { const e = document.querySelector(`.tether-tab[data-slot="${id}"] .attn`); return e ? { cls: e.className as string, title: (e as { title?: string }).title ?? '' } : null }, shell)
    await page.waitForFunction(id => document.querySelector(`.tether-tab[data-slot="${id}"] .attn`)?.className.includes('waiting') === true, shell, { timeout: 30_000 })
    const seal = (await sealOf())!
    assert.match(seal.title, /Seletor de nova guia/, 'the seal says which issue waits')
    assert.match(seal.title, /1 coisa espera por você/)
    await theme(page, 'dark')
    await page.screenshot({ path: join(SHOTS, 'seal-before-dark.png') })

    // ---- B. close the issue from its screen ----
    const tabId = `issue:${WAITING}`
    await app.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, `tether://issue/${WAITING}?pad=global`)
    await page.waitForFunction(i => window.__tether.padFrames().some(f => f.panes.includes(i)), tabId, { timeout: 20_000 })
    await page.waitForFunction(id => !document.querySelector(`.tether-tab[data-slot="${id}"] .attn`)?.className.includes('waiting'), shell)
    const pane = page.locator('.is-pane').first()
    await pane.locator('.action-bar .ab-more').click()
    const closeRow = page.locator('li[data-command="issues.close"], [role="menuitem"]:has-text("Fechar a issue")').first()
    await closeRow.waitFor()
    await closeRow.click()
    await page.waitForFunction(() => /Issue fechada/.test(document.body.innerText) || /fechada/i.test(document.querySelector('.is-pane')?.innerText ?? ''), undefined, { timeout: 20_000 })
    await page.evaluate(i => window.__tether.closePanel(i), tabId)
    await page.waitForFunction(i => !window.__tether.panelIds().includes(i) && !window.__tether.padFrames().some(f => f.panes.includes(i)), tabId)
    await sleep(1500)
    const after = await sealOf()
    assert.equal(after?.cls.includes('waiting') ?? false, false, `the seal is gone and stays gone after the issue's tab closes (got ${JSON.stringify(after)})`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'seal-after-dark.png') })

    // ---- C. the unread count of the channel rows in the + ----
    const { sel, id: eid } = await plusTab(page)
    await page.keyboard.type('#')
    await page.waitForFunction(i => window.__tether.empty(i)?.scope === 'channel', eid)
    const rows = page.locator(`${sel} .ch-item`)
    await page.waitForFunction(s => document.querySelectorAll(`${s} .ch-item .selo.badge`).length >= 2, sel, { timeout: 20_000 }).catch(async e => {
      throw new Error(`no unread count on the channel rows; rows: ${JSON.stringify(await page.locator(`${sel} .ch-item`).allInnerTexts())}; channels on disk: ${existsSync(join(home, 'channels')) ? readdirSync(join(home, 'channels')).join(',') : 'none'}; ${String(e)}`)
    })
    for (const scheme of ['dark', 'light'] as const) {
      await theme(page, scheme)
      const badges = await page.evaluate(s => (Array.from(document.querySelectorAll(`${s} .ch-item`)) as any[]).map(r => {
        const b = r.querySelector('.selo.badge') as HTMLElement | null
        return { name: (r.querySelector('.ch-name') as HTMLElement | null)?.innerText.split('\n')[0]?.trim() ?? '', badge: b ? { text: b.textContent, h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width } : null }
      }), sel)
      note(`channel rows (${scheme}): ${JSON.stringify(badges)}`)
      const by = (n: string) => badges.find(b => b.name.includes(n))
      assert.equal(by('obra')?.badge?.text, '3')
      assert.equal(by('rotina')?.badge?.text, '12')
      assert.equal(by('quieto')?.badge ?? null, null, 'no count on a channel with nothing unread')
      for (const n of ['obra', 'rotina']) assert.equal(by(n)?.badge?.h, 16, `the count of #${n} is 16 px high (${scheme})`)
      await page.screenshot({ path: join(SHOTS, `chooser-channel-count-${scheme}.png`) })
    }
    assert.ok((await rows.count()) >= 3)
    all.push(...errs)
    assert.deepEqual(all, [], 'no error in the console')
  } finally {
    await run.stop()
    if (process.env.ISSUE_TURN_ON_KEEP === '1') console.log(`home kept: ${home}`)
    else {
      if (existsSync(home)) await removeHome(home).catch(() => {})
      if (existsSync(work)) await removeHome(work).catch(() => {})
    }
  }
})
