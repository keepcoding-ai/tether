// The pad "Processos" (on the resources mold) and the `process` pane (slices 5 and 6 of background processes), against the
// real app built with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe), a REAL tetherd and a REAL
// tether-procd; processes are started through the CLI as an agent would:
//   - the empty state; a process started by the CLI shows up without a reload; the header's counts and the groups by agent;
//   - Parar and Iniciar by the buttons (the history says "você (pelo app)");
//   - a row is one line of name and a dim line of ports and lease; who looks after it, what for and who needs it are the
//     detail's ficha (Dono, Para quê, Quem precisa);
//   - a process killed from outside stays on the list in its owner's group (no "Pedem atenção" pile) with its code, the icon
//     counts 1, and opening it (the detail inside the pad: card and output, "← voltar" and Esc) clears it (showing the pad
//     does not);
//   - looking never acts: opening the pad, switching views, the "⋯", the detail, "Abrir em guia" and closing the pane change
//     no pid, no run, and add no event to any history;
//   - a restart over someone else's use opens the dialog with the board, waiting is the default (and waits), "Reiniciar
//     agora" forces and records the reason;
//   - the ports view shows the process' port and a server outside tether as "fora do tether";
//   - the output pane shows the output live, takes no key (typing reaches nothing), shows the new run after Reiniciar,
//     keeps the output when moved to the drawer, and says "processo esquecido" when its process is forgotten;
//   - a stopped process leaves the board for the closed ones (the footer); "Religar" there starts it again; its ✕ forgets it
//     (out of every agent's list) and an open output pane says "processo esquecido"; a live row offers no Esquecer.
// Captures (light and dark) of the pad with the three groups, of the ports view and of the output pane go to
// test/e2e/artifacts/processes-*.png. The teardown stops the test's host and checks by pid that nothing is left.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.processes.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { ProcEvent, ProcState } from '../../src/daemon/procs.ts'
import { procLogPath } from '../../src/core/paths.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'
import { EMPTY_TEXT } from '../../extensions/processes/proc-rules.ts'

type Row = { name: string; status: string; title: string; use: string; detail: string; memory: string; error: string; waiting: string; actions: string[]; tips: string[] }
type PadSnap = {
  visible: boolean; view: string; mode: string; detail: string | null; footer: string; empty: string; badge: { count: number } | null; ficha: string
  groups: { id: string; title: string; summary: string; rows: Row[] }[]
  ports: { port: number; listening: boolean; who: string; declared: string }[]
}
type OutSnap = { text: string; run: string; card: string; timeline: string[]; forgotten: boolean; stdinDisabled: boolean }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): PadSnap | null
    processesOpenPad(): void
    processesMenuRun(name: string, action: string): void
    processesOutput(name: string): OutSnap | null
    processesDetail(): (OutSnap & { name: string }) | null
    processesPadExpand(owner?: string): void
    togglePad(id: string): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
    closePanel(id: string): void
    movePaneToDrawer(id: string): void
    drawer(): { open: boolean; panes: string[] }
    processesEmbed(op: string, name?: string, arg?: Record<string, unknown>): Promise<EmbedAnswer>
    activeDesk(): string
    createDesk(side: 'before' | 'after', relativeTo?: string): string
    switchDesk(id: string): void
    desks(): { id: string; panes: string[] }[]
    panelIds(): string[]
    peekState(): { open: boolean; screen?: string; screenType?: string }
  }
}
type EmbedAnswer = { ok?: true; refusal?: string; active?: boolean; names?: string[]; hasEnv?: boolean; json?: string }
declare const document: { documentElement: { dataset: Record<string, string> }; activeElement: { dataset?: Record<string, string> } | null; querySelector(s: string): unknown }

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
const PAD_SECTION = '#pads section[data-pad="processes.list"]'
const pipe = `\\\\.\\pipe\\tether-procs-app-${process.pid}`
const artifacts = join(root, 'test', 'e2e', 'artifacts')

/** A process that prints "pronto", a tick every 300 ms, echoes what it reads, and listens on a port when given one. */
const FIXTURE = `
import { createServer } from 'node:http'
const port = Number(process.argv[2] || 0)
if (port) createServer((q, s) => s.end('ok')).listen(port, 'localhost')
console.log('pronto ' + process.pid)
let n = 0
setInterval(() => console.log('tick ' + n++), 300)
process.stdin.on('data', d => console.log('got:' + String(d).trim()))
`

function freePort(): Promise<number> {
  return new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)) }) })
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('processes pad and output pane: empty, live list, acts, attention, looking never acts, in-use dialog, ports, output, forget', { timeout: 480_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-app-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-work-'))
  const fixture = join(work, 'proc.mjs')
  writeFileSync(fixture, FIXTURE)
  const webPort = await freePort()
  const outsidePort = await freePort()
  const daemons: Owned[] = []
  /** Every pid of the test's host and processes: none may be left at the end. */
  const seen = new Set<number>()
  let outside: Server | undefined
  let app: ElectronApplication | undefined

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const env: NodeJS.ProcessEnv = { ...cleanEnv(), TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_PROCD_PIPE', 'TETHER_CLAUDE_ARGS']) delete env[k]
    return new Promise(res => execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  }
  const ok = async (args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }
  const list = async (): Promise<ProcState[]> => JSON.parse(await ok(['proc', 'ls', '--json'])) as ProcState[]
  const proc = async (name: string): Promise<ProcState | undefined> => (await list()).find(p => p.name === name)
  const history = async (name: string): Promise<ProcEvent[]> => JSON.parse(await ok(['proc', 'history', name, '--json'])) as ProcEvent[]
  const track = async (name: string): Promise<ProcState> => { const p = (await proc(name))!; if (p.pid) seen.add(p.pid); return p }

  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 820))
    const pad = async (): Promise<PadSnap> => (await win.evaluate(() => window.__tether.processesPad()))!
    /** "Portas" is a toggle of the pad's header: one click there, one click back. */
    const view = async (v: 'procs' | 'ports'): Promise<void> => {
      if ((await pad()).view === v) return
      await win.locator(`${PAD_SECTION} .pad-head .ab-act[data-id="processes.ports"]`).click()
      await until(`the ${v} view`, async () => (await pad()).view === v)
    }
    /** The groups are folded by default: every group open (as a click on each header), then the rows in view. */
    const rowOf = async (name: string): Promise<Row | undefined> => {
      await win.evaluate(() => window.__tether.processesPadExpand())
      return (await pad()).groups.flatMap(g => g.rows).find(r => r.name === name)
    }
    const groupOf = async (name: string): Promise<string | undefined> => { await rowOf(name); return (await pad()).groups.find(g => g.rows.some(r => r.name === name))?.id }
    const statusOf = async (name: string): Promise<string | undefined> => (await rowOf(name))?.status
    const ROW = (name: string): string => `${PAD} .rpad-row[data-key="r:${name}"]`
    /** The row's icons (the mold's bar: 'stop' is its red close, 'start' is Religar) or its "⋯" ('more'); Reiniciar is in the "⋯". */
    const ICON: Record<string, string> = { output: 'output', stop: 'resource.close', start: 'start', more: 'more' }
    const click = async (name: string, action: string): Promise<void> => {
      await until(`${name}'s row in view`, async () => !!(await rowOf(name)))
      // The row's actions show on hover, in the same row (modelo das pranchetas).
      await win.locator(ROW(name)).hover()
      if (action === 'restart') {
        await win.locator(`${ROW(name)} button[data-ract="more"]`).click()
        await win.locator('#ctx-menu li[data-row-id="processes.restart"]').click()
        return
      }
      await win.locator(`${ROW(name)} button[data-ract="${ICON[action]}"]`).click()
    }
    /** The row's "⋯", then one of its rows. */
    const menuRow = async (name: string, id: string): Promise<void> => {
      await click(name, 'more')
      await win.locator(`#ctx-menu li[data-row-id="${id}"]`).click()
    }
    const output = async (name: string): Promise<OutSnap> => (await win.evaluate(n => window.__tether.processesOutput(n), name))!
    const detail = async (): Promise<(OutSnap & { name: string }) | null> => win.evaluate(() => window.__tether.processesDetail())
    /** From the detail back to the list (Esc, as the person). */
    const back = async (): Promise<void> => {
      await win.keyboard.press('Escape')
      await until('back in the list', async () => (await pad()).mode === 'list')
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      await win.click('#btn-theme')
      await win.click(`#ctx-menu li[data-row-id="theme.${scheme}"]`)
      await win.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await sleep(300)
    }

    // ---- empty state, opened by the palette's command ----
    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list .rpad-empty:not([hidden])`)
    let v = await pad()
    assert.equal(v.visible, true)
    assert.equal(v.empty, EMPTY_TEXT)
    assert.equal(v.footer, '', 'nothing closed: no footer')
    assert.equal(v.badge, null)

    // ---- started by the CLI: shows up without a reload, summary and groups ----
    await ok(['proc', 'start', 'web', '--port', String(webPort), '--desc', 'servidor de teste', '--as', 'kai', '--purpose', 'servidor de teste do quadro', '--need', 'ana:e2e do checkout', '--', 'node', fixture, String(webPort)])
    await track('web')
    await until('web running, in kai\'s group', async () => (await statusOf('web')) === 'running' && (await groupOf('web')) === 'kai')
    const web = await until('web shows its port', async () => { const r = await rowOf('web'); return r?.detail.startsWith(`:${webPort}`) ? r : undefined })
    assert.match(web.detail, /^:\d+ · até \d\d:\d\d · servidor de teste do quadro$/, 'the detail: ports · lease · purpose')
    assert.equal(web.use, 'use', 'web is needed by ana: in use, so a clean never touches it')
    assert.equal(web.title, 'servidor de teste')
    assert.deepEqual(web.actions, ['resource.close', 'output', 'more'], 'the red close, the output, the ⋯')
    assert.deepEqual(web.tips.slice(0, 2), ['Parar', 'Ver saída'])
    // the ficha (the detail): who looks after it, what it is for and who still needs it
    await click('web', 'output')
    await until('the ficha of web', async () => { const p = await pad(); return p.mode === 'detail' && p.ficha.includes('Quem precisa') })
    const ficha = (await pad()).ficha
    assert.match(ficha, /Dono kai/)
    assert.match(ficha, /Para quê "servidor de teste do quadro"/)
    assert.match(ficha, /Quem precisa ana/)
    await back()
    await ok(['proc', 'start', 'worker', '--', 'node', fixture])
    await ok(['proc', 'start', 'crash', '--', 'node', fixture])
    await track('worker')
    const crash = await track('crash')
    // the header's context: '3 rodando', then '3 rodando · N MB' once tetherd's first memory samples come (~5 s after a spawn)
    await win.waitForFunction(() => /^3 rodando( · .+)?$/.test((document.querySelector('#pads .pad[data-pad="processes.list"] .pad-head .pad-context') as unknown as { textContent?: string } | null)?.textContent ?? ''))

    // ---- Parar and Iniciar by the buttons: "você (pelo app)" ----
    await click('worker', 'stop')
    await until('worker stopped: off the board, behind the footer', async () => (await proc('worker'))?.status === 'stopped' && !(await rowOf('worker')) && (await pad()).footer.startsWith('Fechados 1 '))
    assert.equal((await history('worker')).filter(e => e.kind === 'stop-requested').at(-1)?.by?.kind, 'app')
    await win.locator(`${PAD} .rpad-foot-label`).click()
    const workerClosed = win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:worker"]`)
    await workerClosed.waitFor()
    assert.match((await workerClosed.locator('.rpad-sub').textContent()) ?? '', /você fechou/, 'who stopped it')
    await workerClosed.hover()
    await workerClosed.locator('[data-act="reopen"]').click()
    await until('worker started again', async () => (await proc('worker'))?.status === 'running')
    // The reopened row left the DOM with the focus (the mold gives it no new one): the trail's ‹ goes back, Esc needs focus in the pad.
    await win.locator(`${PAD_SECTION} .pad-head .pad-crumb-back`).click()
    await until('back in the list', async () => (await pad()).mode === 'list')
    await until('worker back on the board', async () => !!(await rowOf('worker')))
    await until('worker running again', async () => (await statusOf('worker')) === 'running')
    const started = (await history('worker')).filter(e => e.kind === 'started').at(-1)!
    assert.equal(started.by?.kind, 'app')
    assert.match(await ok(['proc', 'history', 'worker']), /você \(pelo app\)\s+iniciou \(execução 2/)
    await track('worker')
    await click('worker', 'stop')
    await until('worker stopped', async () => (await proc('worker'))?.status === 'stopped' && !(await rowOf('worker')))

    // ---- killed from outside, with the pad hidden: it is closed at once (Fechados), never on the list, the badge ignores it ----
    await win.evaluate(() => window.__tether.togglePad('processes.list'))
    await until('pad hidden', async () => !(await pad()).visible)
    assert.equal(await killOwned(await claim(crash.pid!, { what: 'crash fixture' }), { tree: true }), 'killed')
    await until('crash ended', async () => (await proc('crash'))?.status !== 'running')
    await win.evaluate(() => window.__tether.processesOpenPad())
    await until('pad shown', async () => (await pad()).visible)
    await until('crash is closed', async () => (await groupOf('crash')) === undefined && (await pad()).footer.startsWith('Fechados 2 '))
    v = await pad()
    assert.equal(v.badge, null, 'an end is not a request')
    assert.ok(!v.groups.some(g => g.id === 'attention'), 'no "Pedem atenção" pile')
    // Fechados says why: it ended by itself with a code
    await win.locator(`${PAD} .rpad-foot-label`).click()
    const note = await until('crash in Fechados', async () => { const t = await win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:crash"] .rpad-sub`).textContent().catch(() => null); return t || undefined })
    assert.match(note, /caiu \(\d+\)|terminou \(0\)/)
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')

    // ---- looking never acts ----
    const snapshot = async (): Promise<string> => JSON.stringify(await Promise.all(['web', 'worker', 'crash'].map(async n => {
      const p = (await proc(n))!
      return [n, p.pid ?? null, p.run ?? null, p.status, (await history(n)).length]
    })))
    const before = await snapshot()
    await view('ports')
    await until('ports view', async () => (await pad()).ports.length > 0)
    await view('procs')
    await click('web', 'more')
    await win.waitForSelector('#ctx-menu')
    await win.keyboard.press('Escape')
    await win.locator(ROW('web')).hover()
    await click('web', 'output')
    await until('the detail shows web\'s output', async () => (await detail())?.text.includes('pronto'))
    // "Abrir em guia": the same card and output as a tab (the pane of always)
    await win.locator(`${PAD} .pr-out[data-proc="web"] .pr-card button[data-action="pane"]`).click()
    await until('output pane shows web', async () => (await output('web'))?.text.includes('pronto'))
    await win.evaluate(() => window.__tether.processesOpenPad())
    // The trail's ‹ in the pad's bar (the mold's own ← voltar is hidden when the bar carries the trail).
    await win.locator(`${PAD_SECTION} .pad-head .pad-crumb-back`).waitFor({ state: 'visible' })
    await win.locator(`${PAD_SECTION} .pad-head .pad-crumb-back`).click()
    await until('back in the list', async () => (await pad()).mode === 'list')
    await win.evaluate(() => window.__tether.processesMenuRun('crash', 'pane'))
    await until('output pane shows crash', async () => (await output('crash')) !== null)
    await win.evaluate(() => { window.__tether.closePanel('process:web'); window.__tether.closePanel('process:crash') })
    await until('output panes closed', async () => (await output('web')) === null && (await output('crash')) === null)
    await sleep(500)
    assert.equal(await snapshot(), before, 'looking changed a process or its history')

    // ---- a restart over someone else's use: the board, waiting by default, then "Reiniciar agora" forces ----
    await ok(['proc', 'use', 'web', '10m', 'e2e do checkout', '--as', 'kai'])
    // the use shows in the ficha's "Quem precisa"
    await click('web', 'output')
    await until('the use in the ficha', async () => { const p = await pad(); return p.mode === 'detail' && /Quem precisa ana, kai/.test(p.ficha) })
    await back()
    const run1 = (await proc('web'))!.run!
    await click('web', 'restart')
    const dlg = win.locator('dialog[data-dialog="processes-in-use"][open]')
    await dlg.waitFor()
    const board = await dlg.innerText()
    assert.match(board, /web está em uso/)
    assert.match(board, /kai .* e2e do checkout/)
    assert.equal(await win.evaluate(() => document.activeElement?.dataset?.choice), 'wait', 'waiting is the default')
    await win.keyboard.press('Enter')
    await until('the row waits', async () => (await rowOf('web'))?.waiting.startsWith('esperando o uso acabar'))
    assert.equal((await proc('web'))!.run, run1, 'nothing restarted while the use holds')
    await ok(['proc', 'release', 'web', '--as', 'kai'])
    await until('restarted once the use ended', async () => { const p = await proc('web'); return p?.status === 'running' && p.run === run1 + 1 })
    await track('web')
    await until('the row no longer waits', async () => (await rowOf('web'))?.waiting === '')
    await ok(['proc', 'use', 'web', '10m', 'e2e do checkout', '--as', 'kai'])
    await click('web', 'restart')
    await dlg.waitFor()
    await dlg.locator('button.choice[data-choice="force"]').click()
    await until('forced restart', async () => (await proc('web'))?.run === run1 + 2)
    await track('web')
    const forced = (await history('web')).filter(e => e.kind === 'forced').at(-1)!
    assert.equal(forced.reason, 'decisão da pessoa, pelo app')
    assert.equal(forced.by?.kind, 'app')
    await ok(['proc', 'release', 'web', '--as', 'kai'])

    // ---- the ports view: the process' port and a server outside tether ----
    outside = createServer(() => {}).listen(outsidePort, '127.0.0.1')
    await new Promise(r => outside!.once('listening', r))
    await view('ports')
    await win.locator(`${PAD} .pr-ports-bar button`).click()
    v = await until('both ports listed', async () => { const p = await pad(); return p.ports.some(r => r.port === outsidePort) && p.ports.some(r => r.port === webPort && r.who === 'web') ? p : undefined })
    const out = v.ports.find(r => r.port === outsidePort)!
    assert.match(out.who, new RegExp(`^fora do tether: .*pid ${process.pid}$`))

    // ---- captures: the groups, the ports view, light and dark ----
    await setTheme('light')
    await win.locator(PAD_SECTION).screenshot({ path: join(artifacts, 'processes-ports-light.png') })
    await setTheme('dark')
    await win.locator(PAD_SECTION).screenshot({ path: join(artifacts, 'processes-ports-dark.png') })
    await view('procs')
    await win.waitForSelector(`${PAD} .rpad-row.rpad-group`)
    await win.locator(PAD_SECTION).screenshot({ path: join(artifacts, 'processes-pad-dark.png') })
    await setTheme('light')
    await win.locator(PAD_SECTION).screenshot({ path: join(artifacts, 'processes-pad-light.png') })

    // ---- the output pane: live, read only, the new run after Reiniciar, moved to the drawer, its timeline ----
    await menuRow('web', 'processes.pane')
    let o = await until('live output', async () => { const x = await output('web'); return x && /tick \d+/.test(x.text) ? x : undefined })
    assert.equal(o.stdinDisabled, true)
    assert.match(o.run, /^── execução \d+ ──$/)
    const ticks = (t: string): number => Math.max(-1, ...[...t.matchAll(/tick (\d+)/g)].map(m => Number(m[1])))
    const t0 = ticks(o.text)
    await until('ticks keep coming', async () => ticks((await output('web')).text) > t0 + 2)
    await win.locator('.pr-out[data-proc="web"] .pr-term').click()
    await win.keyboard.type('segredo')
    await win.keyboard.press('Enter')
    await sleep(1500)
    const runNow = (await proc('web'))!.run!
    const log = readFileSync(procLogPath(home, 'web', runNow), 'utf8')
    assert.doesNotMatch(log, /got:/, 'a key reached the process')
    assert.doesNotMatch((await output('web')).text, /got:/)
    assert.deepEqual((await output('web')).timeline, [], '"Abrir em guia" opens with the timeline folded')
    await win.locator('.pr-out[data-proc="web"] .pr-card button[data-action="timeline"]').click()
    await until('the timeline shows the forced restart', async () => (await output('web')).timeline.some(t => /você \(pelo app\)forçou reiniciar sobre o uso de kai/.test(t)))
    await setTheme('dark')
    await win.locator('.pr-out[data-proc="web"]').screenshot({ path: join(artifacts, 'processes-output-dark.png') })
    await setTheme('light')
    await win.locator('.pr-out[data-proc="web"]').screenshot({ path: join(artifacts, 'processes-output-light.png') })
    await win.locator('.pr-out[data-proc="web"] .pr-card button[data-action="restart"]').click()
    o = await until('the new run in the pane', async () => { const x = await output('web'); return x && x.run === `── execução ${runNow + 1} ──` && /pronto \d+/.test(x.text) ? x : undefined })
    const newPid = (await track('web')).pid!
    assert.ok(o.text.includes(`pronto ${newPid}`), 'the new run\'s output')
    assert.equal(o.text.match(/pronto \d+/g)?.length, 1, 'the screen was cleared for the new run')
    await win.evaluate(() => window.__tether.movePaneToDrawer('process:web'))
    await until('pane in the drawer', async () => (await win.evaluate(() => window.__tether.drawer())).panes.includes('process:web'))
    await until('output kept after the move', async () => { const x = await output('web'); return x && x.text.includes('pronto') && /tick \d+/.test(x.text) })

    // ---- a live row offers no Esquecer (stop it first); a closed row's ✕ forgets; a forgotten process' pane says so ----
    await win.evaluate(() => window.__tether.processesOpenPad())
    await click('web', 'more')
    await win.waitForSelector('#ctx-menu')
    assert.equal(await win.locator('#ctx-menu li[data-row-id="processes.forget"]').count(), 0, 'no Esquecer on a running process')
    await win.keyboard.press('Escape')
    await win.evaluate(() => window.__tether.processesMenuRun('worker', 'pane'))
    await until('worker pane', async () => (await output('worker')) !== null)
    await win.evaluate(() => window.__tether.processesOpenPad())
    await win.locator(`${PAD} .rpad-foot-label`).click()
    const workerRow = win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:worker"]`)
    await workerRow.hover()
    await workerRow.locator('.rpad-remove').click()
    await until('worker forgotten', async () => (await proc('worker')) === undefined)
    await until('worker gone from the closed view', async () => (await workerRow.count()) === 0)
    await until('the pane says forgotten', async () => (await output('worker'))?.forgotten)
    assert.match((await output('worker')).card, /processo esquecido/)
    // The forgotten row left the DOM with the focus: the trail's ‹ goes back (Esc needs focus inside the pad).
    await win.locator(`${PAD_SECTION} .pad-head .pad-crumb-back`).click()
    await until('back in the list', async () => (await pad()).mode === 'list')

    // ---- the feed (the Regency's "Sistema"): the list without env, the record on another desk, a peek with no tab, stop and start ----
    const feed = (op: string, name?: string, arg?: Record<string, unknown>): Promise<EmbedAnswer> => win.evaluate(a => window.__tether.processesEmbed(a.op, a.name, a.arg), { op, name, arg })
    const read = await feed('read')
    assert.equal(read.active, true)
    assert.ok(read.names!.includes('web') && !read.names!.includes('worker'), 'the feed lists what the pad lists')
    assert.equal(read.hasEnv, false, 'no env in the feed')
    const here = await win.evaluate(() => window.__tether.activeDesk())
    const other = await win.evaluate(h => window.__tether.createDesk('after', h), here)
    await win.evaluate(h => window.__tether.switchDesk(h), here)
    await win.waitForFunction(h => window.__tether.activeDesk() === h, here)
    await win.evaluate(() => window.__tether.closePanel('process:web'))
    await until('web record closed', async () => (await output('web')) === null)
    const panesOf = (deskId: string): Promise<string[]> => win.evaluate(d => window.__tether.desks().find(x => x.id === d)?.panes ?? [], deskId)
    // The record as a tab on the other desk: the desk in view does not change.
    assert.deepEqual(await feed('output', 'web', { deskId: other }), { ok: true })
    assert.ok((await panesOf(other)).includes('process:web'), 'the record is a tab on the other desk')
    assert.equal(await win.evaluate(() => window.__tether.activeDesk()), here, 'the person was not moved')
    assert.match((await feed('output', 'web', { deskId: other })).refusal ?? '', /já está aberto como guia/)
    assert.match((await feed('output', 'nope-proc', { deskId: other })).refusal ?? '', /não existe mais/)
    await win.evaluate(() => window.__tether.closePanel('process:web'))
    await until('the tab left the other desk', async () => !(await panesOf(other)).includes('process:web'))
    // A peek with no tab: the card shows the lines arriving, and no `process:` pane is in the layout.
    assert.deepEqual(await feed('peekOutput', 'web'), { ok: true })
    await until('the card is the record', async () => { const s = await win.evaluate(() => window.__tether.peekState()); return s.open && s.screenType === 'process' })
    const first = await until('lines in the card', async () => { const x = await output('web'); return x && /tick \d+/.test(x.text) ? x : undefined })
    await until('lines keep arriving in the card', async () => ticks((await output('web')).text) > ticks(first.text) + 2)
    assert.ok(!(await win.evaluate(() => window.__tether.panelIds())).includes('process:web'), 'no pane of the record in the layout')
    assert.ok(!(await win.evaluate(() => window.__tether.drawer())).panes.includes('process:web'), 'nor in the drawer')
    assert.equal(await win.evaluate(() => window.__tether.activeDesk()), here)
    await win.click('#peek .peek-close')
    await win.waitForSelector('#peek', { state: 'hidden' })
    await until('the card record is gone', async () => (await output('web')) === null)
    // Stop and start by the feed, as the person.
    const runBefore = (await proc('web'))!.run!
    assert.deepEqual(await feed('stop', 'web'), { ok: true })
    await until('web stopped by the feed', async () => (await proc('web'))?.status === 'stopped')
    assert.equal((await history('web')).filter(e => e.kind === 'stop-requested').at(-1)?.by?.kind, 'app')
    assert.deepEqual(await feed('start', 'web'), { ok: true })
    await until('web started by the feed', async () => { const p = await proc('web'); return p?.status === 'running' && p.run === runBefore + 1 })
    await track('web')
    // Others' uses refuse with who, until when and what for; waiting is not forced.
    await ok(['proc', 'use', 'web', '10m', 'e2e do checkout', '--as', 'kai'])
    await until('the use is in the feed', async () => JSON.parse((await feed('read')).json!).some((p: { name: string; uses?: unknown[] }) => p.name === 'web' && p.uses?.length))
    const refused = await feed('stop', 'web') as { refusal: string; inUse?: { lines: string[]; exits: { id: string }[] } }
    assert.match(refused.refusal, /parar "web"/)
    assert.match(refused.inUse!.lines.join('\n'), /kai usa até daqui a .*e2e do checkout/)
    assert.deepEqual(refused.inUse!.exits.map(e => e.id), ['wait', 'force', 'cancel'])
    assert.equal((await proc('web'))!.status, 'running', 'the refusal stopped nothing')
    assert.match((await feed('stop', 'web', { force: ' ' })).refusal ?? '', /motivo/)
    assert.deepEqual(await feed('stop', 'web', { force: 'e2e do feed' }), { ok: true })
    await until('web stopped over the use', async () => (await proc('web'))?.status === 'stopped')
    assert.equal((await history('web')).filter(e => e.kind === 'forced').at(-1)?.reason, 'e2e do feed')
    await ok(['proc', 'release', 'web', '--as', 'kai'])
  } finally {
    outside?.close()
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
