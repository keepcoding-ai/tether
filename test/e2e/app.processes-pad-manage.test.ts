// The pad "Processos" on the management of the mold (modelo das pranchetas de gestão), against the real app built with
// TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe), a REAL tetherd and tether-procd, the pad at a real width of 330 px:
//   - a row's bar by state: a running one ⏹ Parar + ▤ Ver saída, one that ended ✕ Fechar + ↻ Religar + ▤ Ver saída;
//   - in use (running and another agent declared it needs it) asks before it stops, "Manter" leaves it running; abandoned (ended
//     with someone who needed it) is what "Limpar N" takes, never the running one nor the one in use;
//   - "Limpar N" on the agent's header, no question: the ended ones go (to the reserve) and the footer says "Desfazer", which
//     brings them back; a free one stops with no question and waits in Fechados;
//   - the person's pins (the row surface's setting) decide which icons show, the red one always; the red icon is red; an ended
//     process reads "terminou (0) às HH:MM" with a grey dot, a crashed one "caiu (N) às HH:MM" with a red dot, never the ⚠;
//   - the pad bar's "Limpar N" is only in the list; ↺ in Fechados keeps the focus in the pad, so Esc goes back.
// TETHER_PAD_SHOTS=<dir> saves processes-list.png (a row hovered), processes-group-hover.png, processes-confirm.png, processes-undo.png
// and processes-closed.png there.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.processes-pad-manage.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Row = { name: string; status: string; use: string; dot: string; detail: string; memory: string; actions: string[]; tips: string[] }
type PadSnap = { visible: boolean; mode: string; footer: string; undo: string; groups: { id: string; rows: Row[] }[] }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): PadSnap | null
    processesOpenPad(): void
    processesPadExpand(owner?: string): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  }
  tether: { getUi(): Promise<Record<string, unknown>>; setUi(ui: Record<string, unknown>): void }
}
declare const getComputedStyle: (e: never) => { color: string }
declare const document: { activeElement: { closest(s: string): unknown } | null; querySelector(s: string): { getBoundingClientRect(): { width: number }; closest(s: string): { dataset: Record<string, string> } | null } | null; getElementById(id: string): { style: { setProperty(k: string, v: string): void } } | null }

const CLI = join(root, 'bin', 'tether.mjs')
const PAD_SECTION = '#pads section[data-pad="processes.list"]'
const PAD = '#pads div[data-pad="processes.list"]'
const pipe = `\\\\.\\pipe\\tether-procs-manage-${process.pid}`
const WIDTH = 330

/** Stays up until stopped. */
const STAY = `console.log('pronto ' + process.pid); setInterval(() => {}, 1 << 30)`
/** Ends by itself, with a code, after a moment. */
const QUICK = `console.log('some'); setTimeout(() => process.exit(3), 2500)`
/** Finishes by itself with code 0. */
const DONE = `console.log('fim'); setTimeout(() => process.exit(0), 2500)`

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('processes pad on the management: the bar by state, in use asks, "Limpar N" with Desfazer, a free one stops and waits in Fechados', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const shotsDir = process.env.TETHER_PAD_SHOTS
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-manage-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-manage-work-'))
  writeFileSync(join(work, 'stay.mjs'), STAY)
  writeFileSync(join(work, 'quick.mjs'), QUICK)
  writeFileSync(join(work, 'done.mjs'), DONE)
  const daemons: Owned[] = []
  const seen = new Set<number>()
  let app: ElectronApplication | undefined

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const env: NodeJS.ProcessEnv = { ...cleanEnv(), TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_PROCD_PIPE', 'TETHER_CLAUDE_ARGS']) delete env[k]
    return new Promise(res => execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  }
  const ok = async (args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }
  const ls = async (): Promise<{ name: string; status: string; pid?: number }[]> => JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string; status: string; pid?: number }[]

  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 820))
    const pad = async (): Promise<PadSnap> => (await win.evaluate(() => window.__tether.processesPad()))!
    const rowOf = async (name: string): Promise<Row | undefined> => {
      await win.evaluate(() => window.__tether.processesPadExpand())
      return (await pad()).groups.flatMap(g => g.rows).find(r => r.name === name)
    }
    const ROW = (name: string): string => `${PAD} .rpad-row[data-key="r:${name}"]`
    const shot = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await sleep(400)
      await win.locator(PAD_SECTION).screenshot({ path: join(shotsDir, `processes-${name}.png`) })
    }

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list`)
    // A real pad width: the person's gesture, a drag of the pad's sash, until the pad measures 330 px.
    const side = await win.evaluate(() => (document.querySelector('#pads .pad[data-pad="processes.list"]') as unknown as { dataset: Record<string, string> }).dataset.side)
    const measure = (): Promise<number> => win.evaluate(s => document.querySelector(s)!.getBoundingClientRect().width, PAD_SECTION)
    const sash = win.locator(`.sb-sash`).locator('visible=true').first()
    for (let i = 0; i < 3 && Math.abs((await measure()) - WIDTH) > 2; i++) {
      const w = await measure()
      const box = (await sash.boundingBox())!
      const x = box.x + box.width / 2, y = box.y + box.height / 2
      await win.mouse.move(x, y)
      await win.mouse.down()
      await win.mouse.move(x + (side === 'left' ? WIDTH - w : w - WIDTH), y, { steps: 6 })
      await win.mouse.up()
      await sleep(300)
    }
    const width = await measure()
    console.log(`pad width ${width} px`)
    assert.ok(Math.abs(width - WIDTH) <= 2, `the pad is ${WIDTH} px wide (${width})`)

    // kai: two free ones, one in use (ana needs it), two that end by themselves with someone who needed them (abandoned)
    for (const [n, extra] of [['svc-a', ['--purpose', 'preview do quadro', '--port', '45101']], ['svc-b', []], ['web', ['--need', 'ana:e2e do checkout', '--purpose', 'servidor do quadro']]] as const) {
      await ok(['proc', 'start', n, '--as', 'kai', ...extra, '--', 'node', join(work, 'stay.mjs')])
    }
    for (const n of ['gone-a', 'gone-b']) await ok(['proc', 'start', n, '--as', 'kai', '--need', 'bia:build', '--', 'node', join(work, 'quick.mjs')])
    for (const p of await ls()) if (p.pid) seen.add(p.pid)
    const gone = await until('both ended ones stay on the list, abandoned', async () => {
      const a = await rowOf('gone-a'), b = await rowOf('gone-b')
      return a && b && a.status === 'exited' && b.status === 'exited' ? [a, b] : undefined
    })
    for (const r of gone) {
      assert.equal(r.use, 'abandoned', r.name)
      assert.deepEqual(r.actions, ['resource.close', 'start', 'output', 'more'], 'ended: ✕ Fechar, ↻ Religar, ▤ Ver saída')
      assert.deepEqual(r.tips.slice(0, 3), ['Fechar', 'Religar', 'Ver saída'])
      // It fell with code 3: a red dot (never the ⚠, which is for a real request) and "caiu (3) às HH:MM".
      assert.equal(r.dot, 'crash', `${r.name}: red dot`)
      assert.match(r.detail, /^caiu \(3\) às \d\d:\d\d/, r.detail)
    }
    const web = (await rowOf('web'))!
    assert.equal(web.use, 'use', 'running and needed: in use')
    assert.deepEqual(web.actions, ['resource.close', 'output', 'more'], 'running: ⏹ Parar, ▤ Ver saída')
    assert.deepEqual(web.tips.slice(0, 2), ['Parar', 'Ver saída'])
    const a = (await rowOf('svc-a'))!
    assert.equal(a.use, 'free')
    assert.match(a.detail, /^:45101 · .+ · preview do quadro$/, 'the detail: ports · lease · purpose')

    // ---- the person's pins: only the pinned icons stay out of the ⋯, the red one always ----
    const setPins = (menus: Record<string, unknown>): Promise<void> => win.evaluate(async m => { const t = window.tether; t.setUi({ ...(await t.getUi()), menus: m }) }, menus)
    await setPins({ version: 1, menus: { 'ext:processes:row': { pins: [{ id: 'output' }] } } })
    await until('only Ver saída is pinned', async () => { const r = await rowOf('gone-a'); return r && r.actions.join() === 'resource.close,output,more' ? r : undefined })
    await setPins({ version: 1, menus: { 'ext:processes:row': { pins: [] } } })
    await until('nothing pinned: the red one alone', async () => { const r = await rowOf('gone-a'); return r && r.actions.join() === 'resource.close,more' ? r : undefined })
    await setPins({ version: 1, menus: {} })
    await until('no setting: every action shows', async () => { const r = await rowOf('gone-a'); return r && r.actions.join() === 'resource.close,start,output,more' ? r : undefined })

    // ---- one that finished with 0: a grey dot and "terminou (0) às HH:MM" ----
    await ok(['proc', 'start', 'done-0', '--as', 'kai', '--need', 'bia:build', '--', 'node', join(work, 'done.mjs')])
    for (const p of await ls()) if (p.pid) seen.add(p.pid)
    const done = await until('done-0 ended', async () => { const r = await rowOf('done-0'); return r && r.status === 'exited' ? r : undefined })
    assert.equal(done.dot, 'ended', 'grey dot')
    assert.match(done.detail, /^terminou \(0\) às \d\d:\d\d/, done.detail)

    // ---- processes-list.png: a row hovered, its bar in the value's place; the red icon is red ----
    await win.locator(ROW('gone-a')).hover()
    await win.locator(`${ROW('gone-a')} .rpad-rbar`).waitFor({ state: 'visible' })
    const tone = (sel: string): Promise<number[]> => win.evaluate(s => (getComputedStyle(document.querySelector(s) as never).color.match(/[\d.]+/g) ?? []).map(Number).slice(0, 3), sel)
    const [rr = 0, rg = 0, rb = 0] = await tone(`${ROW('gone-a')} button[data-ract="resource.close"]`)
    assert.ok(rr > rg + 40 && rr > rb + 40, `the red slot icon is red (rgb ${rr},${rg},${rb})`)
    await shot('list')

    // ---- group-hover.png: the header of kai's group, "Limpar 2" ----
    // By its key: the virtual list reuses rows, so the DOM order is not the order on screen (the "Receitas" group sits last).
    const head = win.locator(`${PAD} .rpad-row.rpad-group[data-key="g:kai"]`)
    await head.hover()
    const clean = head.locator('.rpad-gclean')
    await clean.waitFor({ state: 'visible' })
    assert.equal((await clean.textContent())?.trim(), 'Limpar 3', 'the three abandoned ones, not the running ones')
    await shot('group-hover')

    // ---- confirm.png: closing the one in use asks; "Manter" leaves it running ----
    await win.locator(ROW('web')).hover()
    await win.locator(`${ROW('web')} button[data-ract="resource.close"]`).click()
    const box = win.locator(`${PAD} .rpad-confirm`)
    await box.waitFor({ state: 'visible' })
    await shot('confirm')
    await box.locator('.rpad-btn:not(.rpad-confirm-act)').first().click()
    await box.waitFor({ state: 'detached' })
    assert.equal((await ls()).find(p => p.name === 'web')?.status, 'running', 'Manter: web keeps running')

    // ---- "Limpar 2": no question, the ended ones go; Desfazer brings them back ----
    await head.hover()
    await clean.click()
    await until('the ended ones are gone from the list and the board', async () => {
      const names = (await ls()).map(p => p.name)
      return !names.includes('gone-a') && !names.includes('gone-b') && !(await rowOf('gone-a')) ? names : undefined
    })
    const after = await ls()
    assert.deepEqual(after.filter(p => p.status === 'running').map(p => p.name).sort(), ['svc-a', 'svc-b', 'web'], 'a clean never touches what runs')
    const undo = await until('the undo line', async () => (await pad()).undo || undefined)
    assert.match(undo, /Limpos 3/, undo)
    await shot('undo')
    await win.locator(`${PAD} .rpad-undo-btn`).click()
    await until('both are back', async () => { const n = (await ls()).map(p => p.name); return n.includes('gone-a') && n.includes('gone-b') && (await rowOf('gone-a')) ? n : undefined })

    // ---- a free one stops with no question and waits in Fechados ----
    await win.locator(ROW('svc-b')).hover()
    await win.locator(`${ROW('svc-b')} button[data-ract="resource.close"]`).click()
    await until('svc-b stopped, in Fechados', async () => (await ls()).find(p => p.name === 'svc-b')?.status === 'stopped' && !(await rowOf('svc-b')) && (await pad()).footer.startsWith('Fechados 1 '))
    // The pad bar's "Limpar N" is the list's: it shows there, and goes in Fechados (where it sat over the trail).
    const BAR_CLEAN = win.locator('#pads .pad[data-pad="processes.list"] .ab-act', { hasText: /^Limpar \d+$/ })
    await until('the bar invites to clean in the list', async () => (await BAR_CLEAN.count()) === 1)
    await win.locator(`${PAD} .rpad-foot-label`).click()
    await until('the closed view', async () => (await pad()).mode === 'closed')
    const closedRow = win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:svc-b"]`)
    await closedRow.waitFor()
    await until('the bar has no "Limpar N" in Fechados', async () => (await BAR_CLEAN.count()) === 0)
    await shot('closed')

    // ---- ↺ Reabrir in Fechados: the row goes, the focus stays in the pad, Esc goes back ----
    await closedRow.hover()
    await closedRow.locator('button[data-act="reopen"]').click()
    await until('svc-b runs again and its closed row is gone', async () => (await ls()).find(p => p.name === 'svc-b')?.status === 'running' && (await closedRow.count()) === 0)
    await until('the focus is still inside Fechados', async () => win.evaluate(() => document.activeElement?.closest('.rpad-closed') != null))
    await win.keyboard.press('Escape')
    await until('Esc went back to the list', async () => (await pad()).mode === 'list')
    await until('the bar invites to clean again', async () => (await BAR_CLEAN.count()) === 1)
  } finally {
    try {
      const h = await cli(['proc', 'host', '--json'])
      const host = h.code === 0 ? JSON.parse(h.stdout) as { pid: number } | null : null
      if (host) seen.add(host.pid)
      await cli(['proc', 'host', 'stop', '--force'])
    } catch { /* tetherd gone: the host goes when its processes are stopped below */ }
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && (daemons.some(d => pidAlive(d.pid)) || [...seen].some(pidAlive)); i++) await sleep(500)
    const left = [...seen].filter(pidAlive)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
    assert.deepEqual(left, [], 'processes left after the test')
  }
})
