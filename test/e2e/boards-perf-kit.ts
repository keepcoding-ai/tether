// Shared by the boards' performance E2E files: the counters installed in the window before the app code (timers, frames, fetches), the
// requests of the window to tetherd counted in the main process, and the memory of every process of the app and of tetherd.
import { spawnSync } from 'node:child_process'
import type { CDPSession, ElectronApplication, Page } from 'playwright-core'
import { sleep } from './boards-kit.ts'

declare const window: any

export const DESKS = 6
export const PANES = 200
export const REST_S = 5

// Runs in the page before any app code: every timer, frame, fetch and XHR is recorded with the stack that made it, and (for a timer)
// each time it fires; nothing is kept while `on` is false except the creation site of the timer (to name who fires).
export const COUNTER_SCRIPT = `(() => {
  const c = window.__cnt = { on: false, made: [], fired: [], frames: 0, fetches: 0 };
  const site = () => String(new Error().stack || '').split('\\n').slice(3, 9).map(l => l.trim()).join(' | ');
  const wrapTimer = (name) => {
    const native = window[name];
    window[name] = function (fn, ...rest) {
      const s = site();
      if (c.on) c.made.push([name, s]);
      if (typeof fn !== 'function') return native.call(this, fn, ...rest);
      return native.call(this, function (...a) { if (c.on) c.fired.push([name, s]); return fn.apply(this, a) }, ...rest);
    };
  };
  wrapTimer('setTimeout'); wrapTimer('setInterval');
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (fn) { const s = site(); if (c.on) c.made.push(['raf', s]); return raf.call(this, function (t) { if (c.on) c.fired.push(['raf', s]); return fn(t) }) };
  const f = window.fetch;
  window.fetch = function (...a) { if (c.on) c.fetches++; return f.apply(this, a) };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...a) { if (c.on) c.fetches++; return open.apply(this, a) };
})()`

export interface Count { made: number; fired: number; boardMade: number; boardFired: number; fetches: number; requests: number; boardRequests: number; byKind: Record<string, number> }

/** A frame of the board's own code: its classes (BoardPane, BoardFeed, BoardsClient, BoardData) and its view watcher. The file path says nothing: this checkout is called `boards`. */
export const BOARD_STACK = /\bat (?:new )?(?:Board\w*|ViewWatcher|ListView|PanelView)[. ]/

export async function mark(page: Page, app: ElectronApplication, on: boolean): Promise<void> {
  await page.evaluate(v => { const c = window.__cnt; if (v) { c.made.length = 0; c.fired.length = 0; c.fetches = 0 } c.on = v }, on)
  await app.evaluate(({ ipcMain }, v) => {
    const g = globalThis as any
    if (!g.__ipc) {
      g.__ipc = { on: false, n: 0, board: 0 }
      const m = (ipcMain as any)._invokeHandlers as Map<string, (...a: unknown[]) => unknown>
      const orig = m.get('tether:request')!
      m.set('tether:request', (e: unknown, body: any, ...rest: unknown[]) => {
        if (g.__ipc.on) { g.__ipc.n++; if (body?.t === 'ext-request' && body.ext === 'boards') g.__ipc.board++ }
        return orig(e, body, ...rest)
      })
    }
    if (v) { g.__ipc.n = 0; g.__ipc.board = 0 }
    g.__ipc.on = v
  }, on)
}

export async function counted(page: Page, app: ElectronApplication): Promise<Count> {
  const c = await page.evaluate(() => { const k = window.__cnt; return { made: k.made as [string, string][], fired: k.fired as [string, string][], fetches: k.fetches as number } })
  const ipc = await app.evaluate(() => (globalThis as any).__ipc as { n: number; board: number })
  const byKind: Record<string, number> = {}
  for (const [k] of c.fired) byKind[`fired ${k}`] = (byKind[`fired ${k}`] ?? 0) + 1
  for (const [k] of c.made) byKind[`made ${k}`] = (byKind[`made ${k}`] ?? 0) + 1
  return {
    made: c.made.length, fired: c.fired.length, boardMade: c.made.filter(([, s]) => BOARD_STACK.test(s)).length, boardFired: c.fired.filter(([, s]) => BOARD_STACK.test(s)).length,
    fetches: c.fetches, requests: ipc.n, boardRequests: ipc.board, byKind,
  }
}

/** A stretch at rest: nothing is done by the test, everything is counted. */
export async function rest(page: Page, app: ElectronApplication, seconds: number): Promise<Count> {
  await mark(page, app, true)
  await sleep(seconds * 1000)
  const c = await counted(page, app)
  await mark(page, app, false)
  return c
}

export const mb = (kb: number): number => Math.round(kb / 102.4) / 10
export const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

export interface Mem { appMB: number; rendererMB: number; processes: number; daemonMB: number; heapMB: number; nodes: number }

/** Every process of the app (Electron's metrics: working set) and tetherd's (the OS's), after a garbage collection of the window; the median of three. */
export async function memory(page: Page, app: ElectronApplication, cdp: CDPSession, daemonPid: number): Promise<Mem> {
  const samples: Mem[] = []
  for (let i = 0; i < 3; i++) {
    await cdp.send('HeapProfiler.collectGarbage')
    await sleep(1200)
    const m = await app.evaluate(({ app }) => { const ms = app.getAppMetrics(); return { all: ms.reduce((n, p) => n + p.memory.workingSetSize, 0), renderer: ms.filter(p => p.type === 'Tab').reduce((n, p) => n + p.memory.workingSetSize, 0), n: ms.length } })
    const d = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${daemonPid}).WorkingSet64`], { encoding: 'utf8' })
    const heap = await cdp.send('Runtime.getHeapUsage') as { usedSize: number }
    const dom = await cdp.send('Memory.getDOMCounters') as { nodes: number }
    samples.push({ appMB: mb(m.all), rendererMB: mb(m.renderer), processes: m.n, daemonMB: Math.round(Number(d.stdout.trim()) / 1048576 * 10) / 10, heapMB: Math.round(heap.usedSize / 104857.6) / 10, nodes: dom.nodes })
  }
  return {
    appMB: median(samples.map(s => s.appMB)), rendererMB: median(samples.map(s => s.rendererMB)), processes: samples[0]!.processes, daemonMB: median(samples.map(s => s.daemonMB)),
    heapMB: median(samples.map(s => s.heapMB)), nodes: median(samples.map(s => s.nodes)),
  }
}

