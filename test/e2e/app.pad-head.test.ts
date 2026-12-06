// E2E of the core's pad header (hidden window, private home/pipe, real tetherd, no agent):
//   1. a pad with the core header (Contexto on the right, Processos on the left) draws a card (.pad-card) and the header is
//      its first row: 32 px tall, the tab strip's tone (--pad-head-bg), a rule under it;
//   2. the header's order: title → … → action bar (pins, then the "⋯" as its last button) → close; "⋯" and close 24x24
//      with a 15 px glyph, a thin rule before the "⋯";
//   3. a pad that holds panes with no tab to show (frame-pads.panel with no panel in focus) has the same header, with its
//      name: the core's card, and its line under the header.
// Screenshot of the open pads in <atrium>/.tmp/tether-pad-head.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  processesSetContext(text: string): void
  sidebars(): { left: { strip: string[]; open?: string }; right: { strip: string[]; open?: string } } | undefined
}
type R = { left: number; right: number; top: number; bottom: number; width: number; height: number }
type El = {
  getBoundingClientRect(): R; className: string; parentElement: El | null; children: ArrayLike<El> & Iterable<El>
  querySelector(s: string): El | null; contains(e: El | null): boolean; matches(s: string): boolean
}
declare const window: { __tether: Hooks }
declare const document: { querySelector(s: string): El | null; documentElement: El }
declare const getComputedStyle: (el: El, pseudo?: string) => Record<string, string> & { getPropertyValue(n: string): string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-pad-head-${process.pid}`
const atriumTmp = resolve(root, '..', '..', '.tmp')
const tmpBase = existsSync(atriumTmp) ? atriumTmp : tmpdir()
const shots = process.env.TETHER_SHOTS ?? join(atriumTmp, 'tether-pad-head')
const CONTEXT = 'context.inspector'
const PROCESSES = 'processes.list'
const PANEL_PAD = 'frame-pads.panel'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

/** The header of a shown pad: where it sits, its size and tone, the order of its children, and its "⋯" and close. */
const headOf = (page: Page, pad: string) => page.evaluate(sel => {
  const wrapper = document.querySelector(sel)!
  const card = wrapper.querySelector(':scope > .pad-card')
  const head = wrapper.querySelector('.pad-head')!
  const size = (e: El | null) => { if (!e) return undefined; const r = e.getBoundingClientRect(); return { w: r.width, h: r.height } }
  const more = head.querySelector('.action-bar > .pad-more')
  const close = head.querySelector(':scope > .pad-close')
  const kids = [...head.children].map(c => c.className)
  const cs = getComputedStyle(head)
  const cardCs = card ? getComputedStyle(card) : undefined
  const rule = more ? getComputedStyle(more, '::before') : undefined
  const bar = head.querySelector(':scope > .action-bar')
  return {
    inCard: !!card && card.contains(head), firstRow: !!card && card.children[0] === head,
    cardRadius: cardCs?.borderTopLeftRadius, cardOverflow: cardCs?.overflow,
    height: head.getBoundingClientRect().height, borderBottom: cs.borderBottomWidth,
    bg: cs.backgroundColor, tone: getComputedStyle(wrapper).getPropertyValue('--pad-head-bg').trim(),
    kids, moreIsLastOfBar: !!bar && bar.children[bar.children.length - 1] === more,
    more: size(more), close: size(close),
    moreGlyph: size(more?.querySelector('svg') ?? null), closeGlyph: size(close?.querySelector('svg') ?? null),
    rule: rule && rule.content !== 'none' ? rule.width : undefined,
  }
}, `#pads .pad.shown[data-pad="${pad}"]`)

async function checkHead(page: Page, pad: string): Promise<void> {
  const h = await headOf(page, pad)
  console.log(JSON.stringify({ pad, ...h }))
  assert.ok(h.inCard, `${pad}: the header is inside the pad's card`)
  assert.ok(h.firstRow, `${pad}: the header is the card's first row`)
  assert.notEqual(h.cardRadius, '0px', `${pad}: the card is rounded`)
  assert.equal(h.cardOverflow, 'hidden', `${pad}: the card clips the header's corners`)
  assert.equal(Math.round(h.height), 32, `${pad}: header 32 px`)
  assert.equal(h.borderBottom, '1px', `${pad}: a rule under the header`)
  assert.ok(h.tone.startsWith('color-mix('), `${pad}: --pad-head-bg is the tab strip's mix (${h.tone})`)
  assert.notEqual(h.bg, 'rgba(0, 0, 0, 0)', `${pad}: the header has a fill`)
  // title → (desk) → spacer → action bar → close
  const at = (cls: string): number => h.kids.findIndex(k => k.split(/\s+/).includes(cls))
  assert.equal(at('pad-title'), 0, `${pad}: title first (${h.kids.join(' | ')})`)
  assert.ok(at('action-bar') > at('pad-title'), `${pad}: the action bar after the title`)
  assert.equal(at('pad-close'), h.kids.length - 1, `${pad}: close last`)
  assert.equal(at('action-bar'), h.kids.length - 2, `${pad}: the action bar right before close`)
  assert.ok(h.moreIsLastOfBar, `${pad}: the "⋯" is the action bar's last button, right before close`)
  assert.equal(h.rule, '1px', `${pad}: a thin rule before the "⋯"`)
  for (const [name, s] of [['⋯', h.more], ['close', h.close]] as const) {
    assert.ok(s, `${pad}: ${name} present`)
    assert.equal(Math.round(s.w), 24, `${pad}: ${name} 24 px wide`); assert.equal(Math.round(s.h), 24, `${pad}: ${name} 24 px tall`)
  }
  assert.equal(Math.round(h.moreGlyph!.w), 15, `${pad}: "⋯" glyph 15 px`)
  assert.equal(Math.round(h.closeGlyph!.w), 15, `${pad}: close glyph 15 px`)
}

test('pad head: inside the card, 32 px, title → pins → ⋯ → close', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(shots, { recursive: true })
  const home = mkdtempSync(join(tmpBase, 'tether-pad-head-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ theme: 'dark' }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // ---- 3 first (fresh home, no panel in focus): the per-panel pad has no tab to show, so the core's header with its name ----
    await page.click(`.sb-icon[data-pad="${PANEL_PAD}"]`)
    await page.waitForSelector('#pads .pad-no-target.shown .blank-view')
    await checkHead(page, PANEL_PAD)
    const nt = await page.evaluate(() => {
      const w = document.querySelector('#pads .pad-no-target.shown')!
      return { title: (w.querySelector('.pad-head > .pad-title') as unknown as { textContent: string } | null)?.textContent ?? null, lineInCard: !!w.querySelector('.pad-card > .pad-body .blank-view') }
    })
    console.log(JSON.stringify({ noTarget: nt }))
    assert.deepEqual(nt, { title: 'Prancheta do painel', lineInCard: true }, 'no-target: the name of the pad in the header, its line in the card')

    // ---- 1 and 2: Contexto (right) and Processos (left) ----
    await page.click(`.sb-icon[data-pad="${CONTEXT}"]`)
    await page.click(`.sb-icon[data-pad="${PROCESSES}"]`)
    await page.waitForFunction(({ c, p }) => { const s = window.__tether.sidebars(); return s?.right.open === c && s?.left.open === p }, { c: CONTEXT, p: PROCESSES })
    await sleep(400)
    await checkHead(page, CONTEXT)
    await checkHead(page, PROCESSES)
    const shot = join(shots, 'pad-head-dark.png')
    await page.screenshot({ path: shot })
    console.log(`screenshot: ${shot}`)

    // ---- the context: the dim "· text" after the name, set by the view through the host ----
    const ctxOf = (): Promise<{ text: string; title: string; cls: string; at: number; nodes: number } | null> => page.evaluate(sel => {
      const head = document.querySelector(sel)!
      const e = head.querySelector(':scope > .pad-context')
      return e ? { text: (e as unknown as { textContent: string }).textContent, title: (e as unknown as { title: string }).title, cls: e.className, at: [...head.children].indexOf(e), nodes: head.children.length } : null
    }, `#pads .pad.shown[data-pad="${PROCESSES}"] .pad-head`)
    const setCtx = (t?: string): Promise<void> => page.evaluate(x => window.__tether.processesSetContext(x), t ?? '')
    assert.equal(await ctxOf(), null, 'a global pad with no context: no element, no stray "·"')
    await setCtx('3 rodando')
    const c1 = (await ctxOf())!
    assert.equal(c1.text, '3 rodando'); assert.equal(c1.title, '3 rodando'); assert.equal(c1.at, 1, 'right after the title')
    assert.ok(c1.cls.split(/\s+/).includes('pad-desk'), 'keeps pad-desk')
    const dot = await page.evaluate(sel => getComputedStyle(document.querySelector(sel)!, '::before').content, `#pads .pad.shown[data-pad="${PROCESSES}"] .pad-head .pad-context`)
    assert.match(String(dot), /·/, 'the dim "· " mark')
    // The same text again touches nothing in the header (MutationObserver sees no record).
    await page.evaluate(sel => {
      const w = window as unknown as { __padMut: { records: number } }
      w.__padMut = { records: 0 }
      const Obs = (globalThis as unknown as { MutationObserver: new (cb: (r: unknown[]) => void) => { observe(n: unknown, o: unknown): void } }).MutationObserver
      new Obs(r => { w.__padMut.records += r.length }).observe(document.querySelector(sel), { subtree: true, childList: true, attributes: true, characterData: true })
    }, `#pads .pad.shown[data-pad="${PROCESSES}"] .pad-head`)
    await setCtx('3 rodando'); await setCtx('3 rodando')
    await sleep(100)
    assert.equal(await page.evaluate(() => (window as unknown as { __padMut: { records: number } }).__padMut.records), 0, 'same context twice: zero mutations in the header')
    await setCtx('2 rodando')
    assert.equal((await ctxOf())!.text, '2 rodando')
    await setCtx(undefined)
    assert.equal(await ctxOf(), null, 'cleared: the element is gone')
    await setCtx('')
    assert.equal(await ctxOf(), null)

    // The "⋯" still opens the pad's menu.
    await page.click(`#pads .pad.shown[data-pad="${CONTEXT}"] .pad-head .pad-more`)
    await page.locator('#ctx-menu li', { hasText: 'Fechar' }).first().waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')

    // Light theme: the tokens resolve the same way.
    await page.click('#btn-theme')
    await page.click('#ctx-menu li[data-row-id="theme.light"]')
    await page.waitForFunction(() => (document.documentElement as unknown as { dataset: Record<string, string> }).dataset.theme === 'light')
    await sleep(300)
    await checkHead(page, CONTEXT)
    const light = join(shots, 'pad-head-light.png')
    await page.screenshot({ path: light })
    console.log(`screenshot: ${light}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
