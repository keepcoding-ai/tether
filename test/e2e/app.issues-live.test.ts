// E2E of what the issue's tab does while the app is LIVE, in the REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM).
// The home holds a full issue with a plan of 300 rows (six milestones) beside a question, something of the person's, and a newborn issue.
//   1. B1  turning the extension off while the `+` is open does NOT take the Issues type off the rail (extensions change at the next start:
//          the switch only writes settings.json); after the restart the type is gone;
//   2. B2  with reduced motion, folding the plan makes no animation and the flash of an item has no in-between frames (steps);
//          the same gestures without that preference DO animate (so the check can fail);
//   3. B3  the width of the pane changes with the plan's window active (300 rows): the rows drawn stay few, touch each other without
//          overlap or hole, and the row that was in view stays in view;
//   4. B4  a change from outside, in a REAL narrow pane (the tab beside a note, a split): the row changes in place, the scroll and the
//          half-written text stay. Captures of the newborn screen there (newborn-{dark,light}-narrow.png) in ISSUE_LIVE_SHOTS_DIR
//          (default C:/atrium/.tmp/issue-real-shots).
// Run alone: node --test test/e2e/app.issues-live.test.ts   (one E2E at a time: the build is remade; ISSUE_LIVE_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { issueFrontMatter, type ItemsDoc } from '../../extensions/issues/schema.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { Scene, PERSON } from '../unit/issues-screen-fixture.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Snap = { query: string; scope: string; shown: { id: string }[] }
type Hooks = {
  panelIds(): string[]; openNote(path: string): Promise<void>; connection(): { pid: number } | undefined
  empty(id: string): Snap | undefined; empties(): { id: string }[]; newTab(): void; activate?(id: string): void
  ext: { issues: { issue(id: string): { rows: string[]; light: boolean } | undefined } }
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void>; setExtensionEnabled(id: string, on: boolean): Promise<unknown> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.ISSUE_LIVE_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
/** The easing of every keyframe of a CSS animation is a step: no in-between frames. */
const steps = (easing: string): boolean => easing.split("|").every(e => e.startsWith("steps"))
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const BIG = 'i_bigaaaa'
const NEWB = 'i_newbbbb'
const MILESTONES = 6
const PER = 49

const idOf = (doc: ItemsDoc, text: string): string => {
  const it = [...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables].find(i => i.text === text)
  if (!it) throw new Error(`no item "${text}"`)
  return it.id
}

function bigIssue(): { scene: Scene; q: string; y: string; task: string; task2: string } {
  const outline: string[] = []
  for (let m = 1; m <= MILESTONES; m++) {
    outline.push(`Marco ${m}`)
    for (let t = 1; t <= PER; t++) outline.push(`  Tarefa ${m}.${t}: um texto um pouco mais longo, para quebrar em mais de uma linha quando a guia fica estreita`)
  }
  const sc = new Scene(outline.join('\n'), { owner: { id: 'a1', name: 'god' } })
  sc.act((d, s) => askQuestion(d, { question: 'Deixo no alto?', why: 'Com a barra lateral, ele pode virar um tipo entre os outros.', options: ['Fica no alto', 'Vira um tipo'] }, s))
  const stamp = sc.stamp(PERSON)
  const yours = [{ id: 'y90', text: 'Reiniciar o tether para pegar a barra nova', done: false }].map(y => ({ ...y, at: stamp.at, by: stamp.by, byName: stamp.byName, updated: stamp.at }))
  sc.items = { ...sc.items, yours, next: Math.max(sc.items.next, 92) }
  return { scene: sc, q: idOf(sc.items, 'Deixo no alto?'), y: 'y90', task: idOf(sc.items, 'Tarefa 3.20: um texto um pouco mais longo, para quebrar em mais de uma linha quando a guia fica estreita'), task2: idOf(sc.items, 'Tarefa 1.5: um texto um pouco mais longo, para quebrar em mais de uma linha quando a guia fica estreita') }
}

const DESCRIPTION = 'Texto da descrição, com `código` e um bloco:\n\n```ts\nconst answer: number = 42 // a comment\nexport function f(s: string) { return s + "x" }\n```\n'

function writeIssue(home: string, id: string, scene: Scene, number: number, title: string): void {
  const issue = { ...scene.issue, id, number, title, tags: [] as string[] }
  const dir = join(home, 'issues', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify(scene.items, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), scene.description, Object.keys(issue.extra ?? {})))
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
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

test('issues live: the extension off, reduced motion, the pane\'s width with 300 rows, a change from outside in a real narrow pane', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const big = bigIssue()
  big.scene.description = DESCRIPTION
  writeIssue(home, BIG, big.scene, 1, 'Seletor de nova guia')
  const born = new Scene('', { owner: null })
  writeIssue(home, NEWB, born, 2, 'Trocar o ícone da prancheta')
  const notes = join(home, 'notas')
  mkdirSync(notes)
  const notePath = join(notes, 'ao-lado.md')
  writeFileSync(notePath, '# Ao lado\n\nUma nota para dividir a guia.\n')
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
    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function')

    const itemsOf = (id: string): ItemsDoc => JSON.parse(readFileSync(join(home, 'issues', id, 'items.json'), 'utf8'))
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const size = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(400)
    }
    /** The tab on show: the pane with a width (the others of its group are hidden). */
    const paneW = (): Promise<number> => page.evaluate(() => ([...document.querySelectorAll('.is-pane')] as { clientWidth: number }[]).find(p => p.clientWidth > 0)?.clientWidth ?? 0)
    /** The window that gives the shown tab about `want` px; `gain` 2 when the tab has half of the window (a split). */
    const sizeTo = async (want: number, h = 1000, gain = 1): Promise<number> => {
      let w = want * gain + 60
      for (let i = 0; i < 5; i++) {
        await size(Math.round(w), h)
        const got = await paneW()
        if (Math.abs(got - want) <= 12) return got
        w += (want - got) * gain
      }
      return paneW()
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    const openIssue = async (id: string, item?: string): Promise<void> => {
      await follow(`tether://issue/${id}${item ? `?item=${item}` : ''}`)
      await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id)
      await page.waitForFunction(i => (window.__tether.ext.issues.issue(i)?.rows.length ?? 0) > 0 || document.querySelector('.is-empty') !== null, id)
    }
    const row = (id: string): ReturnType<Page['locator']> => page.locator(`.is-pane .is-it[data-id="${id}"]`)
    const planRows = (): Promise<number> => page.evaluate(() => document.querySelectorAll('.is-pane .pa-r').length)

    // ---- the full issue, every milestone open: 300 rows, so the plan draws only a window ----
    await size(1366, 1000)
    await openIssue(BIG)
    await page.waitForSelector('.is-pane .pa-m')
    for (let i = 0; i < MILESTONES + 2; i++) {
      const closed = page.locator('.is-pane .pa-m:not(.open) .pa-hd')
      if ((await closed.count()) === 0) break
      await closed.first().click()
      await sleep(120)
    }
    assert.equal(await page.locator('.is-pane .pa-m:not(.open)').count(), 0, 'every milestone is open')
    const planTotal = MILESTONES * (PER + 1)
    const drawn0 = await planRows()
    console.log(`plan ${planTotal} rows, ${drawn0} in the DOM`)
    assert.ok(drawn0 < planTotal / 2, `the plan draws a window, not its ${planTotal} rows (${drawn0})`)

    // ---- B3: the width changes with the window active ----
    /** The gaps between neighbours the plan draws (no hole, no overlap), the rows in the DOM, and where the anchor row stands in the pane. */
    const geometry = (anchor?: string): Promise<{ rows: number; gaps: number[]; anchor?: { top: number; bottom: number; pane: [number, number] } | 'gone'; scrollMax: number }> => page.evaluate(a => {
      const pane = ([...document.querySelectorAll('.is-pane')] as any[]).find(p => p.clientWidth > 0)
      const p = pane.getBoundingClientRect()
      const gaps: number[] = []
      for (const parent of pane.querySelectorAll('.pa, .pa-b')) {
        const kids = [...parent.children].filter((k: any) => k.classList.contains('pa-r') || k.classList.contains('pa-m') || k.classList.contains('pa-f') || k.classList.contains('pa-sp'))
        for (let i = 1; i < kids.length; i++) {
          const x = kids[i - 1] as any, y = kids[i] as any
          if (x.classList.contains('pa-sp') || y.classList.contains('pa-sp')) continue
          gaps.push(Math.round((y.getBoundingClientRect().top - x.getBoundingClientRect().bottom) * 10) / 10)
        }
      }
      const el = a ? pane.querySelector(`[data-key="${a}"]`) : undefined
      const r = el?.getBoundingClientRect()
      return { rows: pane.querySelectorAll('.pa-r').length, gaps, ...(a ? { anchor: r ? { top: r.top, bottom: r.bottom, pane: [p.top, p.bottom] as [number, number] } : 'gone' as const } : {}), scrollMax: pane.scrollHeight - pane.clientHeight }
    }, anchor)
    const aligned = (g: { gaps: number[] }, what: string): void => {
      assert.ok(g.gaps.length > 5, `${what}: neighbours were compared (${g.gaps.length})`)
      const bad = g.gaps.filter(x => x < -0.6 || x > 14)
      assert.deepEqual(bad, [], `${what}: rows touch each other, no overlap and no hole (${[...new Set(g.gaps)].join(',')})`)
    }
    await sizeTo(1000, 900)
    await page.evaluate(() => { const p = ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0); p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2) })
    await sleep(500)
    // The anchor: the first task fully in view.
    const anchor = await page.evaluate(() => {
      const pane = ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0)
      const p = pane.getBoundingClientRect()
      for (const e of pane.querySelectorAll('.pa-t[data-key]')) { const r = e.getBoundingClientRect(); if (r.top >= p.top + 40 && r.bottom <= p.bottom - 40) return e.dataset.key as string }
      return undefined
    })
    assert.ok(anchor, 'a task is in view in the middle of the plan')
    let g = await geometry(anchor)
    aligned(g, 'wide')
    assert.ok(g.rows < planTotal / 2 && g.rows >= 10, `few rows in the DOM, wide (${g.rows})`)
    for (const want of [380, 700, 1000]) {
      await sizeTo(want, 900)
      await sleep(300)
      g = await geometry(anchor)
      const got = await paneW()
      console.log(`B3 pane ${got}px: ${g.rows} rows in the DOM, gaps ${[...new Set(g.gaps)].join(',')}, anchor ${JSON.stringify(g.anchor)}`)
      aligned(g, `pane ${got}`)
      assert.ok(g.rows < planTotal / 2, `few rows in the DOM at ${got}px (${g.rows})`)
      assert.notEqual(g.anchor, 'gone', `the row that was in view is still drawn at ${got}px`)
      const a = g.anchor as { top: number; bottom: number; pane: [number, number] }
      assert.ok(a.bottom > a.pane[0] && a.top < a.pane[1], `the row that was in view is still in view at ${got}px (${JSON.stringify(a)})`)
    }

    // ---- B2: reduced motion ----
    await sizeTo(1000, 900)
    const animationsOf = (): Promise<{ name: string; kind: string; easing: string }[]> => page.evaluate(() => document.getAnimations()
      .filter((a: any) => a.effect?.target?.closest?.('.is-pane'))
      .map((a: any) => ({ name: a.animationName ?? a.transitionProperty ?? '', kind: a.constructor.name, easing: (a.effect.getKeyframes() as { easing: string }[]).map(k => k.easing).join("|") })))
    const foldTop = (): Promise<unknown> => page.evaluate(() => { (document.querySelector('.is-pane .pa-m .pa-hd') as any).click() })
    const folding = async (): Promise<{ name: string; kind: string; easing: string }[]> => {
      await page.evaluate(() => { ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0).scrollTop = 0 })
      await sleep(300)
      await foldTop() // folds the first milestone
      const folded = await animationsOf()
      await sleep(300)
      await foldTop() // opens it again
      const opened = await animationsOf()
      await sleep(300)
      return [...folded, ...opened]
    }
    const flashing = async (item: string, want: string): Promise<{ name: string; kind: string; easing: string }[]> => {
      await follow(`tether://issue/${BIG}?item=${item}`)
      await page.waitForSelector(`.is-pane .${want}.hit`, { timeout: 10_000 }).catch(() => undefined)
      const a = await animationsOf()
      await page.waitForFunction(() => document.querySelector('.is-pane .hit') === null, undefined, { timeout: 10_000 })
      return a
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const normalFold = await folding()
    const normalFlash = await flashing(big.task, 'pa-r')
    assert.ok(normalFold.some(a => a.name === 'pa-in'), `without the preference the plan folds with an animation (${JSON.stringify(normalFold)})`)
    assert.ok(normalFlash.some(a => a.name === 'pa-hit' && !steps(a.easing)), `and the flash fades (${JSON.stringify(normalFlash)})`)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reducedFold = await folding()
    assert.deepEqual(reducedFold, [], 'reduced motion: the plan folds and opens with no animation and no transition')
    const reducedFlash = await flashing(big.task2, 'pa-r')
    assert.ok(reducedFlash.length > 0, 'the flash still marks where the link arrived')
    assert.ok(reducedFlash.every(a => steps(a.easing)), `reduced motion: the flash has no in-between frames (${JSON.stringify(reducedFlash)})`)
    const reducedItem = await flashing(big.q, 'is-it')
    assert.ok(reducedItem.length > 0 && reducedItem.every(a => steps(a.easing)), `reduced motion: the flash of a question has no in-between frames (${JSON.stringify(reducedItem)})`)
    await page.emulateMedia({ reducedMotion: 'no-preference' })


    // ---- the description follows the theme live (a frame painted once would stay in the old colours) ----
    const frameLook = (): Promise<{ scheme: string; text: string; back: string; token: string; font: string } | null> => page.evaluate(() => {
      const f = ([...document.querySelectorAll('.is-pane iframe.is-md')] as HTMLIFrameElement[]).find(x => x.clientWidth > 0)
      const d = f?.contentDocument
      const root = d?.getElementById('root')
      const code = d?.querySelector('pre [class*="mtk"]')
      if (!d || !root || !code) return null
      const cs = (e: Element) => (d.defaultView as Window).getComputedStyle(e)
      return { scheme: cs(d.documentElement).colorScheme, text: cs(root.querySelector('p') ?? root).color, back: cs(root.querySelector('pre') ?? root).backgroundColor, token: cs(code).color, font: cs(root.querySelector('code') ?? root).fontFamily }
    })
    const lookNow = async (what: string): Promise<NonNullable<Awaited<ReturnType<typeof frameLook>>>> => {
      await page.waitForFunction(() => ([...document.querySelectorAll('.is-pane iframe.is-md')] as HTMLIFrameElement[]).some(x => x.clientWidth > 0 && x.contentDocument?.querySelector('pre [class*="mtk"]')))
      const l = await frameLook()
      assert.ok(l, `${what}: the description is drawn`)
      console.log(`description ${what}: ${JSON.stringify(l)}`)
      return l
    }
    const openDescription = async (): Promise<void> => {
      await page.evaluate(() => { const p = ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0); p.scrollTop = 0 })
      if ((await page.locator('.is-pane .is-dsc').first().getAttribute('aria-expanded')) !== 'true') await page.locator('.is-pane .is-dsc').first().click()
    }
    const switchLook = async (scheme: 'light' | 'dark', shot: string | undefined): Promise<Awaited<ReturnType<typeof lookNow>>> => {
      await setTheme(scheme)
      await page.evaluate(() => { const p = ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0); p.scrollTop = 0 })
      const l = await lookNow(`after the switch to ${scheme}`)
      if (shot) await page.screenshot({ path: join(SHOTS, shot) })
      return l
    }
    const themeRound = async (label: 'wide' | 'narrow'): Promise<void> => {
      await setTheme('dark')
      await openDescription()
      const dark0 = await lookNow(`${label} dark at start`)
      assert.equal(dark0.scheme.includes('dark'), true, `${label}: the frame starts dark`)
      const light = await switchLook('light', `theme-switch-light-${label}.png`)
      assert.equal(light.scheme.includes('light'), true, `${label}: color-scheme is light after the switch`)
      for (const k of ['text', 'back', 'token'] as const) assert.notEqual(light[k], dark0[k], `${label}: the ${k} colour changed with the theme`)
      const dark1 = await switchLook('dark', label === 'wide' ? 'theme-switch-dark-wide.png' : undefined)
      assert.deepEqual(dark1, dark0, `${label}: back to dark, the frame is as it was`)
    }
    await sizeTo(1200, 1000)
    await themeRound('wide')
    all.push(...errors)

    // ---- B4: a real narrow pane: the tab beside a note, split ----
    await sizeTo(1000, 900)
    await page.evaluate(p => window.__tether.openNote(p), notePath)
    await page.waitForSelector('.cm-content')
    await sleep(500)
    const tab = page.locator('.dv-tab', { hasText: 'ao-lado.md' }).first()
    const tb = (await tab.boundingBox())!
    const gb = (await page.locator('.dv-groupview').first().boundingBox())!
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
    await page.mouse.down()
    await page.mouse.move(tb.x + tb.width / 2 + 20, tb.y + 60, { steps: 6 })
    await page.mouse.move(gb.x + gb.width - 40, gb.y + gb.height / 2, { steps: 12 })
    await sleep(300)
    await page.mouse.up()
    await sleep(500)
    assert.equal(await page.locator('.dv-groupview').count() >= 2, true, 'the issue and the note are side by side (a split)')
    // The issue's group is the narrow one: the window is made so that the pane has about 380 px.
    const narrow = await sizeTo(380, 700, 2)
    console.log('B4 narrow pane', narrow)
    assert.ok(narrow > 300 && narrow < 460, `a narrow pane (${narrow})`)
    assert.equal(await page.evaluate(() => document.querySelectorAll('.dv-groupview').length >= 2), true, 'still a split')
    assert.equal(await page.evaluate(() => (document.querySelector('.is-pane') as any).style.width), '', 'no style width: the pane is narrow because the group is')
    await themeRound('narrow')
    // The newborn screen, in that pane.
    await openIssue(NEWB)
    await page.waitForSelector('.is-pane .is-v0 [data-vision="edit"]')
    for (const scheme of ['dark', 'light'] as const) {
      await setTheme(scheme)
      await page.screenshot({ path: join(SHOTS, `newborn-${scheme}-narrow.png`) })
    }
    await setTheme('dark')
    // Back to the full issue: a half-written answer, scrolled, and a change from outside.
    await openIssue(BIG)
    await row(big.q).getByRole('button', { name: 'Resolver' }).click()
    const half = row(big.q).locator('.is-in')
    await half.waitFor()
    await half.fill('Deixo no alto, mas')
    await half.focus()
    await page.evaluate(() => { const p = ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0); p.scrollTop = Math.min(160, p.scrollHeight - p.clientHeight) })
    await sleep(300)
    const before = await page.evaluate(id => {
      const p = ([...document.querySelectorAll('.is-pane')] as any[]).find(q => q.clientWidth > 0)
      return { top: p.scrollTop, y: document.querySelector(`.is-pane .is-it[data-id="${id}"]`)?.getBoundingClientRect().top }
    }, big.y)
    assert.ok(before.top > 0, `the tab scrolls (${JSON.stringify(before)})`)
    const answer = await page.evaluate(([i, y]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: 'item', args: { issue: i, ids: [y], done: true } }), [BIG, big.y] as const)
    assert.ok(answer?.t === 'ok' || answer?.result, `the outside change was taken: ${JSON.stringify(answer).slice(0, 300)}`)
    await page.waitForFunction(id => (document.querySelector(`.is-pane .is-it[data-id="${id}"] input[type="checkbox"]`) as { checked?: boolean } | null)?.checked === true, big.y)
    // The file is read once, after the tab shows it: polling it while the daemon renames over it makes Windows refuse the rename.
    assert.equal(itemsOf(BIG).yours.find(y => y.id === big.y)?.done, true, 'the outside change reached the daemon')
    const after = await page.evaluate(([q, y]) => {
      const f = document.querySelector(`.is-pane .is-it[data-id="${q}"] .is-in`) as { value: string } | null
      const p = ([...document.querySelectorAll('.is-pane')] as any[]).find(r => r.clientWidth > 0)
      return { value: f?.value, focused: document.activeElement === f, top: p.scrollTop, y: document.querySelector(`.is-pane .is-it[data-id="${y}"]`)?.getBoundingClientRect().top }
    }, [big.q, big.y] as const)
    assert.equal(after.value, 'Deixo no alto, mas', 'the half-written text stays')
    assert.equal(after.focused, true, 'the focus stays in the field')
    assert.ok(Math.abs(after.top - before.top) <= 1, `the scroll stays (${before.top} -> ${after.top})`)
    assert.ok(Math.abs((after.y ?? 0) - (before.y ?? 0)) <= 1, `the row changed in place (${before.y} -> ${after.y})`)
    await page.keyboard.press('Escape')
    all.push(...errors)

    // ---- B1: the extension off while the `+` is open ----
    await sizeTo(1200, 900)
    const before1 = await page.evaluate(() => window.__tether.empties().map(e => e.id))
    await page.evaluate(() => window.__tether.newTab())
    await page.waitForFunction(b => window.__tether.empties().length === b.length + 1, before1)
    const eid = (await page.evaluate(() => window.__tether.empties().map(e => e.id))).find(i => !before1.includes(i))!
    const sel = `.empty-panel[data-empty-id="${eid}"]`
    await page.waitForSelector(`${sel} .ch-q`)
    await page.locator(`${sel} .ch-q`).focus()
    await page.keyboard.type('!')
    await page.waitForFunction(i => window.__tether.empty(i)?.scope === 'issue', eid)
    await page.waitForFunction(i => window.__tether.empty(i)!.shown.length > 0, eid, { timeout: 20_000 })
    assert.match(await page.locator(`${sel} .ch-rail`).innerText(), /Issues/, 'the Issues type is on the rail')
    const choices = await page.evaluate(() => window.tether.setExtensionEnabled('issues', false)) as { enabled?: string[] }
    assert.ok(!choices.enabled?.includes('issues'), `the choice is written (${JSON.stringify(choices)})`)
    await sleep(800)
    assert.match(await page.locator(`${sel} .ch-rail`).innerText(), /Issues/, 'the open `+` still has the Issues type: an extension changes at the next start')
    assert.equal(await page.evaluate(i => window.__tether.empty(i)?.scope, eid), 'issue', 'and its scope')
    assert.ok(await page.evaluate(i => window.__tether.empty(i)!.shown.length, eid) > 0, 'and its rows')
    all.push(...errors)
    await stop()

    // ---- after the restart the type is gone ----
    ;({ app, page, errors } = await launch(home, pipe))
    const pid2 = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid2)
    daemons.push(await claim(pid2, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const before2 = await page.evaluate(() => window.__tether.empties().map(e => e.id))
    await page.evaluate(() => window.__tether.newTab())
    await page.waitForFunction(b => window.__tether.empties().length === b.length + 1, before2)
    const eid2 = (await page.evaluate(() => window.__tether.empties().map(e => e.id))).find(i => !before2.includes(i))!
    await page.waitForSelector(`.empty-panel[data-empty-id="${eid2}"] .ch-rail`)
    assert.equal(await page.locator(`.empty-panel[data-empty-id="${eid2}"] .ch-rail`).innerText().then(t => /Issues/.test(t)), false, 'after the restart: no Issues on the rail')
    all.push(...errors)
    assert.deepEqual(all, [], 'no error in the console')
  } finally {
    await stop()
    if (process.env.ISSUE_LIVE_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
  }
})
