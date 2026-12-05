// E2E of the window AT REST: with nothing happening, the renderer must stop producing frames. A state like real use (several
// desks with shell panes, one shown and the others hidden; the search pad opened once and hidden again; a due ronda on a
// panel of a hidden desk; desks, pads and panel headers redrawn several times), then a quiet stretch measured through the
// window's own DevTools protocol (Playwright CDP session):
//   A. main frames per second (BeginMainFrame events of a Tracing.start/end capture on the window's renderer main thread);
//   B. style recalculations per second that recalculated at least one element (UpdateLayoutTree slices of the trace with
//      args.elementCount > 0). An empty pass (0 elements) is not counted: a script read layout, or a frame ran, while an animation
//      object was alive, and nothing was restyled. Performance.getMetrics RecalcStyleCount (all passes) is printed beside it;
//      TaskDuration is REPORTED as busy %, not asserted (it depends on the machine's load);
//   C. animations running in hidden places (document.getAnimations(), target or an ancestor hidden or zero-sized);
//   D. live ResizeObserver objects (Runtime.queryObjects) before and after N rounds of redraws: they must not grow;
//   E. who creates the ResizeObservers: the constructor is wrapped before app code runs (Page.addScriptToEvaluateOnNewDocument
//      + reload) and every creation stack is grouped by its first app frame. Printed when the test fails or with
//      TETHER_PERF_CENSUS=1. The census also follows observe/unobserve/disconnect (through WeakRefs only), to tell observers that
//      still observe something (and something in the document) from observers that are merely reachable. TETHER_PERF_DEBUG=1 also prints the frame-related event names of the trace.
//   F. who recalculated style at rest: when B fails or with TETHER_PERF_DEBUG=1, a second quiet stretch is traced with the
//      stack and invalidation-tracking categories (never the measured stretch, so A and B stay what they were) and the
//      renderer main thread's UpdateLayoutTree slices and style-invalidation events are attributed; the window ruler's
//      incidents and summaries of the stretches are read through the window's own `perfGet`.
// The window is the E2E offscreen window (TETHER_E2E_HIDDEN: never on the person's screen, backgroundThrottling off, 30 fps);
// a requestAnimationFrame burst proves it produces frames before a "few frames" reading is trusted.
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE, guarded by electron.ts/app-env.ts; every kill by identity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type CDPSession, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  panelIds(): string[]
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string | undefined
  switchDesk(id: string): void
  togglePad(id: string): void
  openFolder(path: string): void
  search?(): { searching: boolean; count: number } | undefined
  openFile(path: string): void
  notes(): { id: string; path: string }[]
  closePanel(id: string): void
  detachPane(id: string): void
  activatePanel(id: string): void
  activeId(): string | undefined
  closeDesk(id: string): void
  sidebars(): { left: { open?: string }; right: { open?: string }; views: { pad: string; desk?: string; panel?: string; shown: boolean }[] } | undefined
}
/** Per creation site: [site, created, reachable, observing, observing in the document]. */
type SiteRow = [string, number, number, number, number]
type Census = { total: number; alive: number; observing: number; inDoc: number; top: SiteRow[]; all: SiteRow[] }
declare const window: {
  __tether: Hooks
  __roCensus?: () => Census
  requestAnimationFrame(cb: (t: number) => void): number
}
declare const document: { querySelectorAll(selector: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-perf-idle-${process.pid}`
const DESKS = 3
const ROUNDS = 6
const QUIET_S = 4
const SETTLE_MS = 2500
const CENSUS = process.env.TETHER_PERF_CENSUS === '1'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

// Runs in the page before any app code: wraps the ResizeObserver constructor (instances keep the native prototype, so
// Runtime.queryObjects still finds them) and keeps, per creation site, a weak reference to each observer.
const CENSUS_SCRIPT = `(() => {
  const Native = window.ResizeObserver;
  if (!Native || Native.__census) return;
  const sites = new Map();
  const meta = new WeakMap(); // observer -> { targets: WeakRef[] }; nothing here holds an observer or a target strongly
  const site = stack => {
    const lines = String(stack || '').split('\\n').slice(1).map(l => l.trim()).filter(l => l.startsWith('at '));
    const app = lines.filter(l => !/__census|<anonymous>/.test(l));
    const short = l => l.replace(/\\(?(?:file|https?):\\/\\/\\/?[^)]*?([^/\\\\)]+\\.(?:c?js|ts)):(\\d+):\\d+\\)?/, '($1:$2)');
    return app.slice(0, 2).map(short).join(' <- ') || '(no stack)';
  };
  function ResizeObserver(cb) {
    const o = new Native(cb);
    const k = site(new Error().stack);
    let s = sites.get(k); if (!s) { s = []; sites.set(k, s) }
    s.push(new WeakRef(o));
    meta.set(o, { targets: [] });
    return o;
  }
  const P = Native.prototype, nObserve = P.observe, nUnobserve = P.unobserve, nDisconnect = P.disconnect;
  P.observe = function (t, opts) { const m = meta.get(this); if (m && !m.targets.some(r => r.deref() === t)) m.targets.push(new WeakRef(t)); return nObserve.call(this, t, opts) };
  P.unobserve = function (t) { const m = meta.get(this); if (m) m.targets = m.targets.filter(r => { const x = r.deref(); return !!x && x !== t }); return nUnobserve.call(this, t) };
  P.disconnect = function () { const m = meta.get(this); if (m) m.targets = []; return nDisconnect.call(this) };
  ResizeObserver.prototype = Native.prototype;
  ResizeObserver.__census = true;
  window.ResizeObserver = ResizeObserver;
  window.__roCensus = () => {
    let total = 0, alive = 0, observing = 0, inDoc = 0; const all = [];
    for (const [k, refs] of sites) {
      let a = 0, ob = 0, doc = 0;
      for (const r of refs) {
        const o = r.deref(); if (!o) continue;
        a++;
        const live = (meta.get(o) || { targets: [] }).targets.map(x => x.deref()).filter(Boolean);
        if (live.length) ob++;
        if (live.some(t => t.isConnected)) doc++;
      }
      total += refs.length; alive += a; observing += ob; inDoc += doc; all.push([k, refs.length, a, ob, doc]);
    }
    const top = all.slice().sort((x, y) => y[1] - x[1]);
    return { total, alive, observing, inDoc, all, top: top.slice(0, 12).concat(top.slice(12).filter(t => t[2] > 0)) };
  };
})()`

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  ptydEnv(env, undefined)
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  // Keep the renderer producing frames whatever the OS thinks of the window (the window itself is offscreen and unthrottled).
  const switches = ['--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
  const app = await _electron.launch({ executablePath: electronPath, args: [...switches, mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r()) }) }))

/** requestAnimationFrame callbacks in one second: what the window can draw when asked to. */
const rafRate = (page: Page): Promise<number> => page.evaluate(() => new Promise<number>(r => {
  let n = 0
  let t0 = 0
  const tick = (t: number): void => {
    if (!t0) t0 = t
    if (t - t0 >= 1000) { r(Math.round(n * 1000 / (t - t0))); return }
    n++
    window.requestAnimationFrame(tick)
  }
  window.requestAnimationFrame(tick)
}))

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const r = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(r.metrics.map(m => [m.name, m.value]))
}

type StackFrame = { functionName?: string; url?: string; lineNumber?: number; columnNumber?: number }
type TraceEvent = { name: string; ph: string; pid: number; tid: number; ts?: number; dur?: number; args?: { name?: string; elementCount?: number; data?: Record<string, unknown> & { stackTrace?: StackFrame[] }; beginData?: { stackTrace?: StackFrame[] } } }
type Capture = { events: TraceEvent[]; mains: Set<number>; startWall: number; endWall: number }
type Stretch = { beginMainFrame: number; styles: number; stylesWithElements: number; passes: number; passesWithoutCount: number; busyPct: number; span: number; capture: Capture }

const BASE_CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'devtools.timeline.frame', 'disabled-by-default-devtools.timeline.frame', 'cc', 'blink']
const DIAG_CATEGORIES = [...BASE_CATEGORIES, 'disabled-by-default-devtools.timeline.stack', 'disabled-by-default-devtools.timeline.invalidationTracking']

/** Traces `seconds` of the window and counts the main frames of its renderer's main thread. */
async function quietStretch(cdp: CDPSession, rendererPid: number, seconds: number, categories: string[] = BASE_CATEGORIES): Promise<Stretch> {
  const events: TraceEvent[] = []
  let done!: () => void
  const complete = new Promise<void>(r => { done = r })
  const onData = (p: { value: object[] }): void => { events.push(...(p.value as TraceEvent[])) }
  cdp.on('Tracing.dataCollected', onData)
  cdp.once('Tracing.tracingComplete', () => done())
  try {
    const a = await metrics(cdp)
    const startWall = Date.now()
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordUntilFull', includedCategories: categories, excludedCategories: ['*'] } })
    await sleep(seconds * 1000)
    await cdp.send('Tracing.end')
    const endWall = Date.now()
    const b = await metrics(cdp)
    await Promise.race([complete, sleep(30_000)])
    const dt = b.Timestamp! - a.Timestamp!
    const mains = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.pid === rendererPid && e.args?.name === 'CrRendererMain').map(e => e.tid))
    // The main frame's marker on the renderer main thread: `BeginMainThreadFrame` (instant) in this Chromium, with
    // `WebFrameWidgetImpl::BeginMainFrame` / `BeginMainFrame` as the slice; the largest count of the three is the frame count.
    const onMain = (name: string): number => events.filter(e => e.pid === rendererPid && mains.has(e.tid) && e.name === name && e.ph !== 'E' && e.ph !== 'M').length
    const bmf = Math.max(onMain('BeginMainThreadFrame'), onMain('WebFrameWidgetImpl::BeginMainFrame'), onMain('BeginMainFrame'))
    if (process.env.TETHER_PERF_DEBUG === '1') { // the frame-related event names of the capture, to follow a Chromium rename
      const by = new Map<string, number>()
      for (const e of events) if (/Frame|UpdateLayoutTree|thread_name/.test(e.name)) { const k = `${e.name} ${e.ph} pid=${e.pid}${e.pid === rendererPid ? '*' : ''} tid=${e.tid}${mains.has(e.tid) ? '*' : ''} ${e.args?.name ?? ''}`; by.set(k, (by.get(k) ?? 0) + 1) }
      console.log(`trace: ${events.length} events, renderer ${rendererPid}, main tids ${[...mains].join(',')}\n${[...by].sort((x, y) => y[1] - x[1]).slice(0, 40).map(([k, n]) => `${n} ${k}`).join('\n')}`)
    }
    const passes = events.filter(e => e.pid === rendererPid && mains.has(e.tid) && e.name === 'UpdateLayoutTree' && (e.ph === 'X' || e.ph === 'B'))
    const withElements = passes.filter(e => (e.args?.elementCount ?? 0) > 0).length
    const passesWithoutCount = passes.filter(e => typeof e.args?.elementCount !== 'number').length
    return { beginMainFrame: bmf / dt, stylesWithElements: withElements / dt, passes: passes.length, passesWithoutCount, styles: (b.RecalcStyleCount! - a.RecalcStyleCount!) / dt, busyPct: (b.TaskDuration! - a.TaskDuration!) / dt * 100, span: dt, capture: { events, mains, startWall, endWall } }
  } finally {
    cdp.off('Tracing.dataCollected', onData)
  }
}

// ---- F. attribution of style recalculation at rest ----
const baseName = (url?: string): string => (url ?? '').split(/[/\\]/).pop() || '(no url)'
const frameText = (f: StackFrame): string => `${f.functionName || '(anonymous)'} @ ${f.lineNumber}:${f.columnNumber}${f.url ? ` ${baseName(f.url)}` : ''}`
const topFrames = (st: StackFrame[] | undefined, n: number): string => st?.length ? st.slice(0, n).map(frameText).join(' <- ') : '(no stack)'
type Slice = { name: string; ts: number; end: number; args: TraceEvent['args']; ev: TraceEvent }
const FRAME_SLICE = /BeginMainFrame|PageAnimator|UpdateLifecycle|ServiceScriptedAnimations/

function sliceText(s: Slice): string {
  const d = s.args?.data ?? {}
  if (s.name === 'FunctionCall') return `FunctionCall(${String(d.functionName || '(anonymous)')} ${baseName(d.url as string | undefined)}:${String(d.lineNumber)})`
  if (s.name === 'EventDispatch') return `EventDispatch(${String(d.type)})`
  if (s.name === 'TimerFire') return `TimerFire(#${String(d.timerId)})`
  return s.name
}

/** What the renderer main thread did about style in a capture: one line per UpdateLayoutTree, then the invalidation counts. */
function attribution(c: Capture, rendererPid: number): string {
  const main = c.events.filter(e => e.pid === rendererPid && c.mains.has(e.tid) && e.ph !== 'M' && typeof e.ts === 'number')
  const t0 = Math.min(...c.events.filter(e => e.ph !== 'M' && typeof e.ts === 'number' && e.ts > 0).map(e => e.ts!))
  // Slices of the main thread: complete events, plus begin/end pairs matched per thread.
  const slices: Slice[] = []
  const open = new Map<number, TraceEvent[]>()
  for (const e of [...main].sort((x, y) => x.ts! - y.ts!)) {
    if (e.ph === 'X') slices.push({ name: e.name, ts: e.ts!, end: e.ts! + (e.dur ?? 0), args: e.args, ev: e })
    else if (e.ph === 'B') { const st = open.get(e.tid) ?? []; st.push(e); open.set(e.tid, st) }
    else if (e.ph === 'E') { const b = open.get(e.tid)?.pop(); if (b) slices.push({ name: b.name, ts: b.ts!, end: e.ts!, args: b.args, ev: b }) }
  }
  const ms = (us: number): string => (us / 1000).toFixed(1)
  const updates = slices.filter(s => s.name === 'UpdateLayoutTree').sort((x, y) => x.ts - y.ts)
  const frames = main.filter(e => e.name === 'BeginMainThreadFrame').map(e => ms(e.ts! - t0))
  const lines = [`   main frames (BeginMainThreadFrame) at ms: ${frames.join(' ') || 'none'}`, `   UpdateLayoutTree on the renderer main thread: ${updates.length}`]
  for (const u of updates) {
    const enc = slices.filter(s => s !== u && s.ts <= u.ts && s.end >= u.end).sort((x, y) => x.ts - y.ts || y.end - x.end)
    const inFrame = enc.some(s => FRAME_SLICE.test(s.name))
    const stack = u.args?.beginData?.stackTrace ?? (u.args?.data?.stackTrace as StackFrame[] | undefined)
    lines.push(`   +${ms(u.ts - t0).padStart(8)} ms  dur ${ms(u.end - u.ts)} ms  elements ${u.args?.elementCount ?? '?'}  ${inFrame ? 'in a main frame' : 'OUTSIDE a main frame'}  slices: ${enc.map(sliceText).join(' > ') || '(none)'}  stack: ${topFrames(stack, 3)}`)
  }
  for (const name of ['ScheduleStyleRecalculation', 'StyleRecalcInvalidationTracking', 'StyleInvalidatorInvalidationTracking']) {
    const evs = main.filter(e => e.name === name)
    const by = new Map<string, number>()
    for (const e of evs) {
      const d = e.args?.data ?? {}
      const k = `node ${String(d.nodeName ?? '?')}  reason ${String(d.reason ?? '?')}${d.extraData ? ` (${String(d.extraData)})` : ''}  at ${topFrames(d.stackTrace, 1)}`
      by.set(k, (by.get(k) ?? 0) + 1)
    }
    lines.push(`   ${name}: ${evs.length} events, top ${Math.min(10, by.size)} groups:`)
    for (const [k, n] of [...by].sort((x, y) => y[1] - x[1]).slice(0, 10)) lines.push(`     ${String(n).padStart(4)}  ${k}`)
  }
  return lines.join('\n')
}

type PerfView = { renderer?: { summaries: { at: number; windowMs: number; rafGapMaxMs: number; longFrames: { count: number; maxMs: number } }[]; incidents: { at: number; kind: string; ms: number; detail?: string }[] } }

/** What the window ruler reported (main-process store, read through the window's own `perfGet`) from `from` on. */
async function rulerReport(page: Page, windows: [string, number, number][]): Promise<string> {
  const got = await page.evaluate(() => (window as unknown as { tether: { perfGet(): Promise<unknown> } }).tether.perfGet()) as PerfView
  const r = got.renderer
  if (!r) return '   the window ruler answered without a renderer part'
  const tag = (at: number): string => windows.find(([, a, b]) => at >= a && at <= b)?.[0] ?? 'outside the stretches'
  const from = Math.min(...windows.map(w => w[1]))
  const inc = r.incidents.filter(i => i.at >= from)
  const sum = r.summaries.filter(s => s.at >= from)
  return [
    `   store holds ${r.incidents.length} incidents and ${r.summaries.length} summaries in all (in memory of the main process; no file); since the measured stretch began: ${inc.length} incidents, ${sum.length} summaries`,
    ...inc.map(i => `   incident  ${tag(i.at)}  kind ${i.kind}  ${i.ms} ms${i.detail ? `  ${i.detail}` : ''}`),
    ...sum.map(s => `   summary   ${tag(s.at)}  windowMs ${s.windowMs}  rafGapMaxMs ${s.rafGapMaxMs}  longFrames ${s.longFrames.count} (max ${s.longFrames.maxMs} ms)`),
  ].join('\n')
}

/** Live ResizeObserver objects in the page (queryObjects collects garbage first). */
async function liveObservers(cdp: CDPSession, ctor = 'ResizeObserver'): Promise<number> {
  await cdp.send('HeapProfiler.collectGarbage')
  const proto = await cdp.send('Runtime.evaluate', { expression: `${ctor}.prototype` })
  const objs = await cdp.send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId! })
  const len = await cdp.send('Runtime.callFunctionOn', { objectId: objs.objects.objectId!, functionDeclaration: 'function(){return this.length}', returnByValue: true })
  await cdp.send('Runtime.releaseObject', { objectId: objs.objects.objectId! })
  await cdp.send('Runtime.releaseObject', { objectId: proto.result.objectId! })
  return len.result.value as number
}

type HiddenAnim = { name: string; target: string; hiddenBy: string }
/** Running animations whose target (or an ancestor) is hidden, undisplayed or has no size. */
const hiddenAnimations = (page: Page): Promise<HiddenAnim[]> => page.evaluate(() => {
  type El = { tagName: string; className: unknown; parentElement: El | null; getBoundingClientRect(): { width: number; height: number } }
  type Anim = { playState: string; animationName?: string; transitionProperty?: string; effect: { target: El | null; pseudoElement?: string | null } | null }
  const d = document as unknown as { getAnimations(): Anim[] }
  const w = window as unknown as { getComputedStyle(e: El): { visibility: string; display: string } }
  const label = (e: El): string => {
    const c = typeof e.className === 'string' ? e.className : String((e.className as { baseVal?: string })?.baseVal ?? '')
    return e.tagName.toLowerCase() + (c.trim() ? '.' + c.trim().split(/\s+/).slice(0, 3).join('.') : '')
  }
  const out: { name: string; target: string; hiddenBy: string }[] = []
  for (const a of d.getAnimations()) {
    if (a.playState !== 'running') continue
    const t = a.effect?.target
    if (!t) continue
    let hiddenBy = ''
    for (let x: El | null = t; x; x = x.parentElement) {
      const s = w.getComputedStyle(x)
      if (s.display === 'none') { hiddenBy = `${label(x)} (display:none)`; break }
      if (s.visibility === 'hidden') { hiddenBy = `${label(x)} (visibility:hidden)`; break }
    }
    if (!hiddenBy) { const r = t.getBoundingClientRect(); if (r.width === 0 || r.height === 0) hiddenBy = 'zero size' }
    if (hiddenBy) out.push({ name: a.animationName || a.transitionProperty || 'animation', target: label(t) + (a.effect?.pseudoElement ?? ''), hiddenBy })
  }
  return out
})

test('perf: the window at rest draws no frames, recalculates no style, animates nothing hidden and leaks no observers', { timeout: 420_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-idle-'))
  const project = join(home, 'project')
  mkdirSync(join(project, 'src'), { recursive: true })
  for (let i = 0; i < 12; i++) writeFileSync(join(project, 'src', `file-${i}.ts`), `export const needle${i} = 'needle ${i}'\n// needle again\n`)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))!.pid!
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // The census hook must run before the app's code: install it for new documents and reload the (still empty) window.
    let cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CENSUS_SCRIPT })
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    assert.ok(await page.evaluate(() => typeof window.__roCensus === 'function'), 'the ResizeObserver census is installed before the app code')
    await cdp.detach()
    cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const rendererPid = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(x => /\/renderer\/index\.html(\?|$)/.test(x.webContents.getURL()))
      return w!.webContents.getOSProcessId()
    })

    // ---- the scenario: DESKS desks with a shell each, the project's search run once, a due ronda on a hidden desk ----
    await page.evaluate(f => window.__tether.openFolder(f), project)
    const shells: string[] = [await createShell(page, project)]
    for (let i = 1; i < DESKS; i++) {
      await page.keyboard.press('Control+Shift+N')
      await page.waitForFunction(n => window.__tether.desks().length === n, i + 1)
      shells.push(await createShell(page, project))
    }
    for (const id of shells) await page.waitForFunction(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running'), id, { timeout: 30_000 })
    const deskIds = (await page.evaluate(() => window.__tether.desks())).map(d => d.id)
    assert.ok(deskIds.length >= DESKS, `${DESKS} desks: ${deskIds.join(',')}`)

    await page.keyboard.press('Control+Shift+F')
    await page.waitForSelector('.pad[data-pad="search.view"]')
    await page.keyboard.type('needle')
    await page.waitForFunction(() => { const s = window.__tether.search?.(); return !!s && !s.searching && s.count > 0 }, undefined, { timeout: 20_000 }).catch(() => console.log('search: no results reached (the pad was opened all the same)'))

    const send = (s: SlotState): Promise<void> => app!.evaluate(({ BrowserWindow }, ev) => {
      const w = BrowserWindow.getAllWindows().find(x => /\/renderer\/index\.html(\?|$)/.test(x.webContents.getURL()))
      w!.webContents.send('tether:event', ev)
    }, { t: 'state', slot: s })
    const rondaSlot = shells[shells.length - 1]!
    const now = Date.now()
    const ronda = { v: 1, intervalMs: 600_000, createdAt: new Date(now - 700_000).toISOString(), nextAt: new Date(now - 100_000).toISOString(), due: true }
    const injectRonda = async (): Promise<void> => {
      const s = (await page.evaluate(() => window.__tether.slots())).find(x => x.slotId === rondaSlot)!
      await send({ ...s, ronda } as SlotState)
    }
    /** One round of redraws: every desk shown in turn, the search and processes pads opened and hidden, every slot re-sent. */
    const round = async (): Promise<void> => {
      for (const d of deskIds) { await page.evaluate(id => window.__tether.switchDesk(id), d); await frames(page) }
      for (const pad of ['search.view', 'processes.list']) {
        await page.evaluate(p => window.__tether.togglePad(p), pad); await frames(page)
        await page.evaluate(p => window.__tether.togglePad(p), pad); await frames(page)
      }
      for (const s of await page.evaluate(() => window.__tether.slots())) await send(s.slotId === rondaSlot ? { ...s, ronda } as SlotState : s)
      await frames(page)
      await page.evaluate(id => window.__tether.switchDesk(id), deskIds[0]!)
      await frames(page)
    }
    await round() // the first round creates what is created once (pad views, panes' bars)
    // The search pad ends hidden; the active desk is the first, the ronda's desk is hidden.
    const searchShown = async (): Promise<boolean> => page.evaluate(() => {
      const p = (document as unknown as { querySelector(s: string): { getBoundingClientRect(): { width: number } } | null }).querySelector('.pad[data-pad="search.view"]')
      return !!p && p.getBoundingClientRect().width > 0
    })
    if (await searchShown()) await page.evaluate(() => window.__tether.togglePad('search.view'))
    await sleep(SETTLE_MS)
    const roBefore = await liveObservers(cdp)
    const ioBefore = await liveObservers(cdp, 'IntersectionObserver')
    for (let i = 0; i < ROUNDS; i++) await round()
    if (await searchShown()) await page.evaluate(() => window.__tether.togglePad('search.view'))
    await injectRonda()
    await sleep(SETTLE_MS)
    const roAfter = await liveObservers(cdp)
    const ioAfter = await liveObservers(cdp, 'IntersectionObserver')

    const state = await page.evaluate(([ronda]) => {
      const q = (s: string): number => document.querySelectorAll(s).length
      return { activeDesk: window.__tether.activeDesk(), rondaDue: q('.status-bar .ronda.due'), rondaFor: ronda, actionBars: q('.action-bar'), srchProgress: q('.srch-progress') }
    }, [rondaSlot])
    const rondaDesk = (await page.evaluate(() => window.__tether.desks())).find(d => d.panes.includes(rondaSlot))?.id

    // ---- the window can draw: a requestAnimationFrame burst reaches the window's frame rate ----
    const raf = await rafRate(page)
    assert.ok(raf >= 20, `the window produces frames when asked (requestAnimationFrame burst: ${raf}/s); a lower rate means the measure below cannot be trusted`)
    await sleep(SETTLE_MS)

    // ---- the quiet stretch ----
    const quiet = await quietStretch(cdp, rendererPid, QUIET_S)
    const hidden = await hiddenAnimations(page)
    const DEBUG = process.env.TETHER_PERF_DEBUG === '1'
    let whoStyle = ''
    if (quiet.stylesWithElements > 2 || DEBUG) {
      // A second quiet stretch with the stack and invalidation-tracking categories: it never replaces the measured one.
      const diag = await quietStretch(cdp, rendererPid, QUIET_S, DIAG_CATEGORIES)
      whoStyle = [
        `F. who recalculated style at rest (second stretch, ${diag.span.toFixed(1)} s, with the stack and invalidation-tracking categories; its own A ${diag.beginMainFrame.toFixed(1)}/s, B ${diag.styles.toFixed(1)}/s)`,
        attribution(diag.capture, rendererPid),
        'G. what the window ruler reported:',
        await rulerReport(page, [['measured stretch', quiet.capture.startWall, quiet.capture.endWall], ['diagnostic stretch', diag.capture.startWall, diag.capture.endWall]]),
      ].join('\n')
    }

    // ---- D loops: things that go away must take their ResizeObservers with them ----
    type Loop = { name: string; n: number; before: number; after: number; obs: [number, number]; doc: [number, number]; changed: string[]; error?: string; unrestored?: string }
    const loops: Loop[] = []
    /**
     * `state`, when given, is what the loop must give back (desks, panels, shown pads): read before and after, and a loop
     * that does not restore it is reported as such instead of being judged on its observers.
     */
    const measureLoop = async (name: string, n: number, once: (i: number) => Promise<void>, state?: () => Promise<Record<string, string>>): Promise<void> => {
      await sleep(500)
      const stateBefore = await state?.()
      const before = await liveObservers(cdp) // collects garbage first
      const snapBefore = await page.evaluate(() => window.__roCensus!())
      let error: string | undefined
      try { for (let i = 0; i < n; i++) await once(i) } catch (e) { error = (e as Error).message.split('\n')[0] }
      await frames(page)
      await sleep(1000)
      const stateAfter = await state?.()
      const unrestored = stateBefore && stateAfter
        ? Object.keys(stateBefore).filter(k => stateBefore[k] !== stateAfter[k]).map(k => `${k} ${stateBefore[k]} -> ${stateAfter[k]}`).join('; ')
        : ''
      const after = await liveObservers(cdp)
      const snapAfter = await page.evaluate(() => window.__roCensus!())
      // The creators whose numbers moved during this loop: created / reachable / observing / observing in the document.
      const was = new Map(snapBefore.all.map(r => [r[0], r] as const))
      const deltas = snapAfter.all.map(r => { const o = was.get(r[0]) ?? ([r[0], 0, 0, 0, 0] as SiteRow); return { k: r[0], d: [r[1] - o[1], r[2] - o[2], r[3] - o[3], r[4] - o[4]] as const } })
        .filter(x => x.d.some(v => v !== 0)).sort((x, y) => Math.abs(y.d[1]) - Math.abs(x.d[1]) || y.d[0] - x.d[0]).slice(0, 8)
      const sg = (v: number): string => (v >= 0 ? '+' : '') + v
      loops.push({ name, n, before, after, obs: [snapBefore.observing, snapAfter.observing], doc: [snapBefore.inDoc, snapAfter.inDoc],
        changed: deltas.map(x => `${sg(x.d[0]).padStart(4)} created / ${sg(x.d[1]).padStart(4)} reachable / ${sg(x.d[2]).padStart(4)} observing / ${sg(x.d[3]).padStart(4)} in the document  ${x.k}`),
        ...(error ? { error } : {}), ...(unrestored ? { unrestored } : {}) })
    }
    /**
     * Opens or hides a pad the way its strip icon does (togglePad flips it), reading the side bars' own state: a hidden pad's
     * wrapper keeps its width (`.pad` is visibility:hidden, never display:none), so the DOM's size cannot tell shown from hidden.
     */
    const ensurePad = async (pad: string, open: boolean): Promise<void> => {
      const isOpen = (): Promise<boolean> => page.evaluate(p => { const s = window.__tether.sidebars(); return s?.left.open === p || s?.right.open === p }, pad)
      if ((await isOpen()) !== open) await page.evaluate(p => window.__tether.togglePad(p), pad)
      const reached = await page.waitForFunction(([p, o]) => {
        const s = window.__tether.sidebars()
        return (s?.left.open === p || s?.right.open === p) === o && (!o || !!s?.views.some(v => v.pad === p && v.shown))
      }, [pad, open] as const, { timeout: 5000 }).then(() => true, () => false)
      if (!reached) padMisses.push(`${pad} did not ${open ? 'open' : 'hide'}`)
      await frames(page)
    }
    const padMisses: string[] = []
    /** What a D loop must give back: the desks, the panels and the pads shown on the side bars. */
    const loopState = (): Promise<Record<string, string>> => page.evaluate(() => {
      const t = window.__tether
      const s = t.sidebars()
      return {
        desks: t.desks().map(d => d.id).join(',') + ` (active ${t.activeDesk()})`,
        panels: [...t.panelIds()].sort().join(','),
        'shown pads': `left ${s?.left.open ?? '-'}, right ${s?.right.open ?? '-'}`,
      }
    })
    /** The pad views mounted (shown or not), printed beside a loop's numbers. */
    const padViews = (): Promise<string> => page.evaluate(() => (window.__tether.sidebars()?.views ?? []).map(v => `${v.pad}${v.desk ? `@${v.desk}` : ''}${v.panel ? `@panel:${v.panel}` : ''}${v.shown ? '*' : ''}`).join(' '))
    /** Names the step that fails inside a loop. */
    const step = async <T>(what: string, f: () => Promise<T>): Promise<T> => { try { return await f() } catch (e) { throw new Error(`${what}: ${(e as Error).message.split('\n')[0]}`) } }

    // (i) a note tab opened on a markdown file and closed
    for (let i = 0; i < 5; i++) writeFileSync(join(project, `note-${i}.md`), `# nota ${i}\n\ntexto\n`)
    await measureLoop('note tab opened and closed', 5, async i => {
      const path = join(project, `note-${i}.md`)
      await page.evaluate(p => window.__tether.openFile(p), path)
      await page.waitForFunction(p => window.__tether.notes().some(n => n.path.toLowerCase() === p.toLowerCase()), path)
      const id = (await page.evaluate(() => window.__tether.notes())).find(n => n.path.toLowerCase() === path.toLowerCase())!.id
      await frames(page)
      await page.evaluate(id => window.__tether.closePanel(id), id)
      await page.waitForFunction(id => !window.__tether.notes().some(n => n.id === id), id)
    })

    // (ii) a desk created, the explorer, search and desk pads opened there, hidden again, the desk closed. In this order, as a
    // person puts things away: the side bars' open pads are the window's, not the desk's, so a pad left open when its desk
    // closes stays open on the next desk (and the desk pad builds that desk's own view, which lives as long as that desk).
    const deskPads = ['explorer.files', 'search.view', 'frame-pads.desk']
    // The explorer's view is built the first time the pad opens and is then kept (the search pad's already was, above).
    await ensurePad('explorer.files', true)
    await ensurePad('explorer.files', false)
    const deskViews: [string, string] = [await padViews(), '']
    await measureLoop('desk with explorer, search and desk pads, closed', 3, async () => {
      const before = (await page.evaluate(() => window.__tether.desks())).map(d => d.id)
      const from = await page.evaluate(() => window.__tether.activeDesk())
      await page.keyboard.press('Control+Shift+N')
      await step('new desk', () => page.waitForFunction(n => window.__tether.desks().length === n + 1, before.length))
      const id = (await page.evaluate(() => window.__tether.desks())).map(d => d.id).find(d => !before.includes(d))!
      await step('new desk active', () => page.waitForFunction(id => window.__tether.activeDesk() === id, id))
      for (const p of deskPads) await ensurePad(p, true)
      for (const p of [...deskPads].reverse()) await ensurePad(p, false)
      // "Fechar mesa…": a desk holding only its blank pane closes without asking; the desk layer and its pads' views go with it.
      await page.evaluate(id => window.__tether.closeDesk(id), id)
      await step('desk closed', () => page.waitForFunction(id => !window.__tether.desks().some(d => d.id === id) && !window.__tether.sidebars()?.views.some(v => v.desk === id), id))
      if (from) await page.evaluate(id => window.__tether.switchDesk(id), from)
      await step('back on the first desk', () => page.waitForFunction(id => window.__tether.activeDesk() === id, from))
    }, loopState)
    deskViews[1] = await padViews()

    // (iii) a per-panel pad opened on a shell's panel, hidden again, the panel then closed the way a person closes a tab with
    // a shell running: the close dialog, "Encerrar o shell" (the process ends; "Só fechar a guia" would leave it running in
    // the daemon). The panel's pad frame, empty, is dropped by the app's frames check right after.
    await page.evaluate(id => window.__tether.switchDesk(id), deskIds[0]!)
    const panelViews: [string, string] = [await padViews(), '']
    await measureLoop('per-panel pad on a panel that closes', 3, async i => {
      const was = await page.evaluate(() => window.__tether.activeId())
      const id = await step(`new shell (iteration ${i + 1})`, () => createShell(page, project))
      await step('shell running', () => page.waitForFunction(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running'), id, { timeout: 30_000 }))
      await page.evaluate(id => window.__tether.activatePanel(id), id)
      await ensurePad('frame-pads.panel', true)
      await ensurePad('frame-pads.panel', false)
      await page.evaluate(id => window.__tether.closePanel(id), id)
      await step('close dialog', () => page.click('dialog[open] [data-choice="stop"]'))
      await step('panel closed', () => page.waitForFunction(id => !window.__tether.panelIds().includes(id) && !window.__tether.sidebars()?.views.some(v => v.panel === id), id))
      await step('shell ended', () => page.waitForFunction(id => !window.__tether.slots().some(s => s.slotId === id && (s.status === 'running' || s.status === 'starting')), id, { timeout: 15_000 }))
      if (was) await page.evaluate(id => window.__tether.activatePanel(id), was)
    }, loopState)
    panelViews[1] = await padViews()

    const census = await page.evaluate(() => window.__roCensus!())
    const byAlive = [...census.top].sort((x, y) => y[2] - x[2]).filter(t => t[2] > 0)

    const report = [
      `scenario: ${deskIds.length} desks (active ${state.activeDesk}), ronda due on desk ${rondaDesk} (.ronda.due elements: ${state.rondaDue}), .srch-progress elements: ${state.srchProgress}, .action-bar elements: ${state.actionBars}`,
      `frames available: requestAnimationFrame burst ${raf}/s`,
      `A. main frames at rest: ${quiet.beginMainFrame.toFixed(1)}/s (BeginMainFrame over ${quiet.span.toFixed(1)} s)`,
      `B. style recalcs at rest: ${quiet.stylesWithElements.toFixed(1)}/s with elements (all passes, empty ones included: ${quiet.styles.toFixed(1)}/s; trace UpdateLayoutTree ${quiet.passes}, without elementCount ${quiet.passesWithoutCount}; main thread busy ${quiet.busyPct.toFixed(1)}%, TaskDuration, reported only)`,
      `C. running animations in hidden places: ${hidden.length}${hidden.map(h => `\n     ${h.name} @ ${h.target} — hidden by ${h.hiddenBy}`).join('')}`,
      `D. live ResizeObserver: ${roBefore} before ${ROUNDS} rounds of redraws, ${roAfter} after (IntersectionObserver ${ioBefore} -> ${ioAfter})`,
      ...loops.map((l, i) => `D${i + 1}. ${l.name} x${l.n}: reachable ${l.before} -> ${l.after} (${l.after - l.before >= 0 ? '+' : ''}${l.after - l.before}, ${((l.after - l.before) / l.n).toFixed(1)} per iteration), observing ${l.obs[0]} -> ${l.obs[1]}, in the document ${l.doc[0]} -> ${l.doc[1]}${l.error ? ` — loop stopped: ${l.error}` : ''}${l.unrestored ? ` — the loop did not restore the state: ${l.unrestored}` : ''}\n     creators that changed in this loop (top 8):${l.changed.map(c => `\n       ${c}`).join('') || ' none'}`),
      `   pad views mounted (shown*): before D2 ${deskViews[0]}; after D2 ${deskViews[1]}; before D3 ${panelViews[0]}; after D3 ${panelViews[1]}`,
      `   pads that did not reach the wanted state in the loops: ${padMisses.length ? [...new Set(padMisses)].join('; ') : 'none'}`,
      `E. ResizeObserver census: ${census.total} created, ${census.alive} alive at the end; top creators (created / reachable / observing / observing in the document; ${census.observing} observing, ${census.inDoc} in the document in all):${census.top.slice(0, 12).map(([k, n, a, o, d]) => `\n     ${String(n).padStart(5)} / ${String(a).padStart(5)} / ${String(o).padStart(5)} / ${String(d).padStart(5)}  ${k}`).join('')}`,
      `   creators still alive at the end, most first:${byAlive.map(([k, , a, o, d]) => `\n     ${String(a).padStart(5)} reachable / ${String(o).padStart(5)} observing / ${String(d).padStart(5)} in the document  ${k}`).join('')}`,
      ...(whoStyle ? [whoStyle] : []),
    ].join('\n')

    // Every check is collected and the test fails once, naming all that fail: a fix shows which ones remain.
    const failed: string[] = []
    if (quiet.beginMainFrame > 2) failed.push(`A: ${quiet.beginMainFrame.toFixed(1)} main frames per second at rest (≤ 2)`)
    if (quiet.stylesWithElements > 2) failed.push(`B: ${quiet.stylesWithElements.toFixed(1)} style recalcs with elements per second at rest (≤ 2)`)
    if (hidden.length > 0) failed.push(`C: ${hidden.length} running animations in hidden places (0)`)
    if (roAfter > roBefore) failed.push(`D: live ResizeObservers grew from ${roBefore} to ${roAfter} across ${ROUNDS} rounds of redraws`)
    loops.forEach((l, i) => {
      if (l.error) failed.push(`D${i + 1}: ${l.name}: the loop could not run (${l.error})`)
      else if (l.unrestored) failed.push(`D${i + 1}: ${l.name}: the loop did not give back the state it started from (${l.unrestored}); its observers are not judged`)
      else if (l.after !== l.before) failed.push(`D${i + 1}: ${l.name}: live ResizeObservers ${l.before} -> ${l.after} over ${l.n} iterations (must stay equal)`)
    })
    if (failed.length || CENSUS || DEBUG) console.log(`\n${report}\n`)
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root)
    for (const d of daemons) await killOwned(d, { tree: true })
    await stopPtyd(home)
    try { rmSync(home, { recursive: true, force: true }) } catch { /* daemon files may linger a moment */ }
  }
})
