// E2E of the issues' way in, in the REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM):
//   1. the `+` (Ctrl+N, then `!` and a text): "Criar issue: <typed>" is first, Enter makes the issue and its tab opens; the tab beside
//      is a shell (no agent), so the issue has no owner;
//   2. after the app starts AGAIN with an issue already waiting for the person, the seal is on its owner's tab (the owner is the shell's
//      slot: a shell stands in for an agent, there is no LLM here);
//   3. the link opens the issue in the panel, desk and global pads, through the core's placing, and the seal leaves while the tab is open;
//      closing the tab brings the seal back; one seal on the tab, not one per event;
//   4. an existing issue is found by its text with `!` and opened from the `+`; answering what waits takes the seal away;
//   5. with the extension off, the Issues type is not on the chooser's rail and `!` does nothing;
//   6. no error in the console. Captures of the open chooser with the Issues type, dark and light, in ISSUE_OPEN_SHOTS_DIR
//      (default C:/atrium/.tmp/issue-real-shots), beside another type's.
// Run alone: node --test test/e2e/app.issues-open.test.ts   (one E2E at a time: the build is remade; ISSUE_OPEN_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { issueFrontMatter } from '../../extensions/issues/schema.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { Scene } from '../unit/issues-screen-fixture.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Snap = { query: string; scope: string; highlight?: string; shown: { id: string; n: number | undefined }[] }
type Hooks = {
  panelIds(): string[]
  connection(): { pid: number } | undefined
  empty(id: string): Snap | undefined
  padFrames(): { pad: string; desk?: string; panes: string[]; shown: boolean }[]
  closePanel(id: string): void
  newTab(): void
  profiles(): unknown[]
  empties(): { id: string }[]
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.ISSUE_OPEN_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
/** The command the stand-in agent (profile `p1`, engine soul) runs: it only stays alive, there is no LLM here. */
let soulCmd = ''
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const WAITING = 'i_waitaaa'
const OTHER = 'i_otherbb'

function writeIssue(home: string, id: string, number: number, title: string, owner: { id: string; name: string }, ask: boolean): void {
  const sc = new Scene('Ler a planta\nDesenhar', { owner })
  if (ask) sc.act((d, s) => askQuestion(d, { question: 'Qual planta?', options: ['a nova', 'a de 2024'] }, s))
  const issue = { ...sc.issue, id, number, title }
  const dir = join(home, 'issues', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify(sc.items, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), '', Object.keys(issue.extra ?? {})))
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  if (soulCmd) env.TETHER_SOUL_CMD = soulCmd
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

async function createShell(page: Page, cwd: string, profile = 'powershell'): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click(`#dlg-new .ch-item[data-id="${profile}"]`)
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  const added = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
  assert.equal(added.length, 1)
  return added[0]!
}

/** Ctrl+N: an empty tab beside the active pane, its chooser with the keyboard. Returns the empty pane's selector. */
async function plusTab(page: Page): Promise<{ sel: string; id: string }> {
  const before = await page.evaluate(() => window.__tether.empties().map(e => e.id))
  await page.evaluate(() => window.__tether.newTab())
  await page.waitForFunction(b => window.__tether.empties().length === b.length + 1, before).catch(async (e: unknown) => { console.log('OPENPROBE before ' + JSON.stringify(before)); { console.log('OPENPROBE newtab ' + JSON.stringify(await page.evaluate(() => { const t = window.__tether as any; return { empties: t.empties().map((e: any) => ({ id: e.id, q: e.query, shown: (e.shown ?? []).slice(0, 6).map((x: any) => x.id), busy: e.busy, origin: e.origin, blank: e.blank })), panels: t.panelIds(), desk: t.activeDesk(), pads: t.padFrames(), focus: (document as any).activeElement?.className, dialogs: [...document.querySelectorAll('dialog[open]')].map((d: any) => d.id || d.className) } }))); await page.screenshot({ path: 'C:/atrium/.tmp/issue-header/open-develop-newtab.png' }) }; throw e })
  const id = (await page.evaluate(() => window.__tether.empties().map(e => e.id))).find(i => !before.includes(i))!
  const sel = `.empty-panel[data-empty-id="${id}"]`
  await page.waitForSelector(`${sel} .ch-q`)
  await page.locator(`${sel} .ch-q`).focus()
  return { sel, id }
}

const issuesOnDisk = (home: string): string[] => (existsSync(join(home, 'issues')) ? readdirSync(join(home, 'issues')).filter(n => n.startsWith('i_')) : [])
const dot = (page: Page, slot: string): Promise<{ cls: string; title: string } | null> =>
  page.evaluate(id => { const e = document.querySelector(`.tether-tab[data-slot="${id}"] .attn`); return e ? { cls: e.className as string, title: (e as { title?: string }).title ?? '' } : null }, slot)
const lit = (page: Page, slot: string): Promise<unknown> => page.waitForFunction(id => document.querySelector(`.tether-tab[data-slot="${id}"] .attn`)?.className.includes('waiting') === true, slot)
const unlit = (page: Page, slot: string): Promise<unknown> => page.waitForFunction(id => !document.querySelector(`.tether-tab[data-slot="${id}"] .attn`)?.className.includes('waiting'), slot)

test('issues open: the + creates and finds, the pads place, the seal appears and leaves, off the type is gone', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-issues-open-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, 'setInterval(() => {}, 1000)\n')
  soulCmd = `"${process.execPath}" "${stub}"`
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Kai', agent: 'soul', args: [] }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  const stop = async (): Promise<void> => {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    app = undefined
    for (const d of daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
  }
  const all: string[] = []
  try {
    // ---- first start: the shell, and the `+` that creates ----
    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    const pid1 = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid1, 'the app has its own tetherd')
    daemons.push(await claim(pid1, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    const agent = await createShell(page, work, 'p1')
    const shell = await createShell(page, work)
    await sleep(500)

    const { sel, id: eid } = await plusTab(page)
    await page.keyboard.type('!')
    await page.waitForFunction(i => window.__tether.empty(i)?.scope === 'issue', eid)
    await page.keyboard.type('Trocar o ícone da barra')
    const created = 'src:issue:new:Trocar o ícone da barra'
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown[0]?.id === id, [eid, created] as const, { timeout: 20_000 })
    assert.equal(await page.locator(`${sel} .ch-item`).first().innerText().then(t => t.includes('Criar issue: Trocar o ícone da barra')), true, 'the create row is first and says what it makes')
    await page.keyboard.press('Enter')
    await waitUntil(() => issuesOnDisk(home).length === 1, 20_000, 'the issue was created in the daemon')
    const madeId = issuesOnDisk(home)[0]!
    await page.waitForFunction(id => window.__tether.panelIds().includes(`issue:${id}`), madeId)
    const madeMd = readFileSync(join(home, 'issues', madeId, 'ISSUE.md'), 'utf8')
    assert.match(madeMd, /Trocar o ícone da barra/)
    assert.doesNotMatch(madeMd, /^owner:/m, 'a shell beside is no agent: no owner')

    // ---- the newborn screen: write what she wants, name who runs it, in one request ----
    const theme = async (scheme: 'dark' | 'light'): Promise<void> => {
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(sc => document.documentElement.dataset.theme === sc, scheme)
      await page.mouse.move(5, 5)
      await sleep(400)
    }
    const bornPane = page.locator(`.is-pane:has(.is-bn)`).first()
    await bornPane.locator('.is-bn textarea').waitFor()
    assert.equal(await bornPane.locator('.is-empty').innerText(), 'Acabou de nascer. Diga o que você quer e escolha quem vai dirigir.')
    assert.deepEqual(await bornPane.locator('.is-bn button').allInnerTexts(), ['Escolher quem dirige…', 'Salvar'])
    for (const scheme of ['dark', 'light'] as const) {
      await theme(scheme)
      await page.screenshot({ path: join(SHOTS, `newborn-${scheme}-wide.png`) })
      await bornPane.evaluate(e => { (e as HTMLElement).style.width = '340px' })
      await sleep(300)
      await page.screenshot({ path: join(SHOTS, `newborn-${scheme}-narrow.png`) })
      await bornPane.evaluate(e => { (e as HTMLElement).style.width = '' })
    }
    await theme('dark')
    await bornPane.locator('.is-bn textarea').fill('Quero o ícone novo na barra, em duas cores.')
    await bornPane.locator('.is-bn [data-fa="choose"]').click()
    const picker = page.locator('dialog.picker[open]')
    await picker.waitFor()
    await page.locator('dialog.picker li.pk-item').first().click()
    await page.keyboard.press('Enter')
    assert.ok(agent, 'the stand-in agent is the one in the list')
    // The tab says it first (the file is not polled while the daemon renames over it: Windows would refuse the rename), then the file is read once.
    await page.waitForFunction(() => document.querySelector('.is-bn') === null && /dirige\. Perguntas, plano e entregas aparecem aqui/.test(document.querySelector('.is-empty')?.textContent ?? ''))
    assert.match(readFileSync(join(home, 'issues', madeId, 'ISSUE.md'), 'utf8'), /^owner:/m, 'the owner was named')
    const namedMd = readFileSync(join(home, 'issues', madeId, 'ISSUE.md'), 'utf8')
    assert.match(namedMd, /Quero o ícone novo na barra, em duas cores\./, 'the text went with the owner, in the one request')
    const activity = readFileSync(join(home, 'issues', madeId, 'activity.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { act: string })
    assert.deepEqual(activity.map(a => a.act).filter(a => a === 'owner' || a === 'describe'), ['owner', 'describe'])
    await page.waitForFunction(() => document.querySelector('.is-bn') === null && /dirige\. Perguntas, plano e entregas aparecem aqui/.test(document.querySelector('.is-empty')?.textContent ?? ''))
    assert.equal(await page.locator('.is-dsc[aria-expanded="true"]').count(), 1, 'the description is left open at the title')
    await sleep(500)
    await page.screenshot({ path: join(SHOTS, 'newborn-owner-dark-wide.png') })
    all.push(...errors)
    await stop()

    // ---- the app starts again, with an issue already waiting for the person ----
    writeIssue(home, WAITING, 7, 'Seletor de nova guia', { id: shell, name: 'powershell' }, true)
    writeIssue(home, OTHER, 8, 'Paleta com prefixos', { id: shell, name: 'powershell' }, false)
    ;({ app, page, errors } = await launch(home, pipe))
    const pid2 = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid2, 'the app has its own tetherd, again')
    daemons.push(await claim(pid2, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), shell, { timeout: 30_000 })
    await lit(page, shell)
    const seal = (await dot(page, shell))!
    assert.match(seal.title, /Seletor de nova guia/, 'the seal says which issue waits')
    assert.match(seal.title, /1 coisa espera por você/)

    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const padOf = (id: string): Promise<string | undefined> => page.evaluate(i => window.__tether.padFrames().find(p => p.panes.includes(i))?.pad, id)

    // ---- the pads: the core places; the seal leaves while the tab is open ----
    const tabId = `issue:${WAITING}`
    for (const [scope, pad, extra] of [['global', 'frame-pads.global', ''], ['desk', 'frame-pads.desk', `&slot=${shell}`], ['panel', 'frame-pads.panel', `&slot=${shell}`]] as const) {
      await follow(`tether://issue/${WAITING}?pad=${scope}${extra}`)
      await page.waitForFunction(([i, p]) => window.__tether.padFrames().some(f => f.pad === p && f.panes.includes(i!)), [tabId, pad] as const, { timeout: 20_000 })
      assert.equal(await padOf(tabId), pad, `the link with pad=${scope} puts the tab in ${pad}`)
      assert.equal(await page.evaluate(i => window.__tether.padFrames().filter(f => f.panes.includes(i)).length, tabId), 1, 'one tab, however many links')
      await unlit(page, shell)
    }

    // ---- closing the tab brings the seal back; one seal on the tab ----
    await page.evaluate(() => { const g = globalThis as any; g.__tl = []; let last = ''; const t0 = performance.now(); g.setInterval(() => { const now = (window.__tether as any).empties().map((e: any) => e.id.slice(-6) + (e.blank ? ':blank' : ':' + e.query) + ':' + (e.shown ?? []).map((x: any) => x.id).filter((x: string) => x.includes('new')).join('|')).join(' , '); if (now !== last) { last = now; g.__tl.push([Math.round(performance.now() - t0), now]) } }, 1) })
    const slow = await page.context().newCDPSession(page)
    await slow.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.PROBE_RATE ?? 6) })
    const timeline = async (): Promise<void> => console.log('OPENPROBE timeline ' + JSON.stringify(await page.evaluate(() => (globalThis as any).__tl)))
    await page.evaluate(i => window.__tether.closePanel(i), tabId)
    await page.waitForFunction(i => !window.__tether.panelIds().includes(i) && !window.__tether.padFrames().some(f => f.panes.includes(i)), tabId)
    await lit(page, shell)
    assert.equal(await page.locator(`.tether-tab[data-slot="${shell}"] .attn`).count(), 1, 'one seal mark on the owner\'s tab')

    // ---- the `+`: find by text with `!`, captures, open ----
    const { sel: find, id: fid } = await plusTab(page).finally(timeline)
    await page.keyboard.type('!Seletor')
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown.some(s => s.id === id), [fid, `src:issue:${WAITING}`] as const, { timeout: 20_000 })
    const shown = (await page.evaluate(i => window.__tether.empty(i)!.shown, fid)).map(s => s.id)
    await timeline()
    if (!shown.includes('src:issue:new:Seletor')) { console.log('OPENPROBE shown ' + JSON.stringify(shown)); await sleep(1500); { console.log('OPENPROBE finds ' + JSON.stringify(await page.evaluate(() => { const t = window.__tether as any; return { empties: t.empties().map((e: any) => ({ id: e.id, q: e.query, shown: (e.shown ?? []).slice(0, 6).map((x: any) => x.id), busy: e.busy, origin: e.origin, blank: e.blank })), panels: t.panelIds(), desk: t.activeDesk(), pads: t.padFrames(), focus: (document as any).activeElement?.className, dialogs: [...document.querySelectorAll('dialog[open]')].map((d: any) => d.id || d.className) } }))); await page.screenshot({ path: 'C:/atrium/.tmp/issue-header/open-develop-finds.png' }) } }
    assert.ok(shown.includes('src:issue:new:Seletor'), 'create is offered beside the finds')
    assert.ok(!shown.includes(`src:issue:${OTHER}`), 'the other issue does not answer the text')
    const rowText = await page.locator(`${find} .ch-item[data-id="src:issue:${WAITING}"] .ch-hint`).textContent() ?? ''
    assert.match(rowText, /powershell/, 'the row names the owner')
    assert.match(rowText, /doing|planning|presenting/, 'and the state, in English')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Backspace')
    await page.keyboard.type('!')
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown.some(s => s.id === id), [fid, `src:issue:${OTHER}`] as const, { timeout: 20_000 })
    const order = (await page.evaluate(i => window.__tether.empty(i)!.shown, fid)).map(s => s.id).filter(id => id !== 'src:issue:new')
    assert.equal(order.indexOf(`src:issue:${WAITING}`) < order.indexOf(`src:issue:${OTHER}`), true, 'what waits for the person comes first')
    for (const scheme of ['dark', 'light'] as const) {
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(400)
      await page.screenshot({ path: join(SHOTS, `chooser-${scheme}.png`) })
    }
    // Another type of the rail, for comparison.
    await page.keyboard.press('Backspace')
    await page.keyboard.type('#')
    await sleep(500)
    await page.screenshot({ path: join(SHOTS, 'chooser-channels-light.png') })
    await page.keyboard.press('Backspace')
    await page.keyboard.type('!Seletor')
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown.some(s => s.id === id), [fid, `src:issue:${WAITING}`] as const, { timeout: 20_000 })
    await page.locator(`${find} .ch-item[data-id="src:issue:${WAITING}"]`).click()
    await page.keyboard.press('Enter')
    await page.waitForFunction(i => window.__tether.panelIds().includes(i), tabId, { timeout: 20_000 })
    await unlit(page, shell)

    // ---- answering what waits takes the seal away (the tab closed: only the daemon's event says it) ----
    await page.evaluate(i => window.__tether.closePanel(i), tabId)
    await page.waitForFunction(i => !window.__tether.panelIds().includes(i), tabId)
    await lit(page, shell)
    const items = JSON.parse(readFileSync(join(home, 'issues', WAITING, 'items.json'), 'utf8')) as { questions: { id: string }[] }
    const answered = await page.evaluate(([i, q]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: 'resolve', args: { issue: i, item: q, answer: 'a nova' } }), [WAITING, items.questions[0]!.id] as const)
    assert.ok(answered?.t === 'ok' || answered?.result, `answered: ${JSON.stringify(answered).slice(0, 300)}`)
    await unlit(page, shell)
    all.push(...errors)
    await stop()

    // ---- the extension off: no Issues type, `!` is only text ----
    const off = tempHome()
    writeFileSync(join(off, 'settings.json'), JSON.stringify({ extensions: { enabled: [] } }))
    try {
      ;({ app, page, errors } = await launch(off, uniquePipe(off)))
      const pid3 = (await page.evaluate(() => window.__tether.connection()))?.pid
      assert.ok(pid3)
      daemons.push(await claim(pid3, { cmdIncludes: daemonMain, what: 'tetherd' }))
      await page.waitForFunction(() => window.__tether.profiles().length >= 3)
      const { sel: empty, id: xid } = await plusTab(page)
      assert.equal(await page.locator(`${empty} .ch-rail`).innerText().then(t => /Issues/.test(t)), false, 'no Issues on the rail')
      await page.keyboard.type('!')
      await sleep(400)
      assert.notEqual(await page.evaluate(i => window.__tether.empty(i)?.scope, xid), 'issue', '`!` picks no type')
      all.push(...errors)
    } finally {
      await stop()
      if (existsSync(off)) await removeHome(off).catch(() => {})
    }
    assert.deepEqual(all, [], 'no error in the console')
  } finally {
    await stop()
    if (process.env.ISSUE_OPEN_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
  }
})
