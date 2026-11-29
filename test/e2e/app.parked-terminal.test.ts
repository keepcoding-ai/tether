// E2E of "a parked terminal out of view releases its xterm" (app/renderer/panel.ts `syncMount()`), against the real app on a
// private home/pipe, hidden window 1366x768, real tetherd, shells only. The rule: the xterm exists if the slot runs, OR the
// pane is in view, OR its body is lent to the peek card. Proved with the probes `termMounted` / `termsMounted` only: a probe
// that reads the buffer (`text`) mounts the xterm on demand, so it is called only once `termMounted` is already true.
//   1. an ended pane (a marker printed first) leaves the view: its xterm is released; a running pane out of view keeps its xterm;
//   2. the ended pane back in view: mounted again, and the marker is back in the buffer (the ring through `attach`);
//   3. the same for a pane stopped as hibernated (`stop` why 'hibernate') and as suspended (`stop` why 'suspend');
//      a whole desk hibernated by the app (`hibernateDesk`): its pane is released too;
//   4. peek of a parked pane out of view: mounted while the card is open and shows the marker, released after it closes
//      (an ended pane and a pane of a hibernated desk);
//   5. a parked pane out of view that starts again (`start`, and `wakeDesk`): the slot runs and the xterm exists.
// Not covered: the app's own "Suspender guia" (suspendPane) is for agents that resume a session (a shell is never suspended),
// so a suspended pane here is a shell stopped with the daemon's `why: 'suspend'` intent, the state the pane sees.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  slots(): SlotState[]
  openSlot(id: string): void
  activate(id: string): void
  text(slotId: string): string
  termMounted(slotId: string): boolean
  termsMounted(): number
  peekPane(paneId: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  activeDesk(): string
  desks(): { id: string; asleep?: boolean }[]
  hibernateDesk(id: string): Promise<void>
  wakeDesk(id: string): string[]
}
declare const window: { __tether: Hooks; tether: { request(b: unknown): Promise<{ t: string; slot?: { slotId: string } }>; notice(n: unknown): void } }
declare const document: { querySelector(s: string): { checkVisibility(o?: unknown): boolean } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

test('terminal parado fora da vista solta o xterm; volta com o anel; espiar e acordar montam', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-parked-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    env.TETHER_PIPE = `\\\\.\\pipe\\tether-parked-${process.pid}`; env.TETHER_HOME = home; env.TETHER_E2E_HIDDEN = '1'
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', e => console.error('renderer error: ' + e.message))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))

    const mounted = (id: string): Promise<boolean> => page.evaluate(id => window.__tether.termMounted(id), id)
    const status = (id: string): Promise<string | undefined> => page.evaluate(id => window.__tether.slots().find(s => s.slotId === id)?.status, id)
    const switchTo = (d: string): Promise<void> => page.evaluate(d => window.__tether.switchDesk(d), d)
    const inView = (id: string): Promise<boolean> => page.evaluate(id => document.querySelector(`.panel[data-slot-id="${id}"]`)?.checkVisibility({ visibilityProperty: true }) ?? false, id)
    const waitMounted = (id: string, want: boolean, what: string): Promise<unknown> =>
      page.waitForFunction(([id, want]) => window.__tether.termMounted(id) === want, [id, want] as const, { timeout: 15_000 }).catch(() => { throw new Error(`${what}: termMounted never became ${want}`) })
    /** Only after `termMounted` is true: reading the buffer mounts the xterm on demand. */
    const waitMarker = (id: string, marker: string, what: string): Promise<unknown> =>
      page.waitForFunction(([id, m]) => window.__tether.termMounted(id) && window.__tether.text(id).includes(m), [id, marker] as const, { timeout: 20_000 }).catch(() => { throw new Error(`${what}: marker ${marker} not in the buffer`) })

    /** A running shell in the ACTIVE desk, with `marker` printed and seen in its buffer. */
    async function shell(marker?: string): Promise<string> {
      const made = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), home)
      assert.equal(made.t, 'ok')
      const id = made.slot!.slotId
      await page.evaluate(id => window.__tether.openSlot(id), id)
      await page.waitForSelector(`.panel[data-slot-id="${id}"] .xterm-helper-textarea`, { state: 'attached' })
      await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', id)
      if (marker) {
        await sleep(2500) // the prompt
        await page.evaluate(([id, m]) => window.tether.notice({ t: 'input', slotId: id, data: `echo ${m}\r` }), [id, marker] as const)
        await waitMarker(id, marker, 'live pane')
        // the typed line AND the output: the marker twice once the shell answered
        await page.waitForFunction(([id, m]) => (window.__tether.text(id).match(new RegExp(m, 'g')) ?? []).length >= 2, [id, marker] as const)
      }
      return id
    }
    const stop = async (id: string, why?: string): Promise<void> => {
      await page.evaluate(([id, why]) => window.tether.request({ t: 'stop', slotId: id, ...(why ? { why } : {}) }), [id, why] as const)
      await page.waitForFunction(id => ['exited', 'error', 'unconfirmed'].includes(window.__tether.slots().find(s => s.slotId === id)?.status ?? ''), id)
    }

    const deskA = await page.evaluate(() => window.__tether.activeDesk())
    const keepA = await shell() // the keyboard's home on desk A, always in view there
    const deskB = await page.evaluate(() => window.__tether.createDesk('after'))
    await switchTo(deskB)
    const running = await shell('MK_RUN') // a running pane that stays behind
    const ended = await shell('MK_END')
    const hib = await shell('MK_HIB')
    const susp = await shell('MK_SUS')

    // ---- 1. ended, hibernated and suspended panes leave the view: the xterm is released; the running one keeps its own ----
    await stop(ended)
    await stop(hib, 'hibernate')
    await stop(susp, 'suspend')
    await page.evaluate(id => window.__tether.activate(id), ended)
    await switchTo(deskA)
    await page.waitForFunction(id => !document.querySelector(`.panel[data-slot-id="${id}"]`)?.checkVisibility({ visibilityProperty: true }), ended)
    for (const [id, name] of [[ended, 'ended'], [hib, 'hibernated'], [susp, 'suspended']] as const) {
      assert.equal(await inView(id), false, `${name} is out of view`)
      await waitMounted(id, false, name)
    }
    assert.equal(await mounted(running), true, 'a running pane out of view keeps its xterm')
    assert.equal(await mounted(keepA), true, 'the pane in view is mounted')
    assert.equal(await page.evaluate(() => window.__tether.termsMounted()), 2, 'only the running panes hold an xterm')
    console.log('step 1 ok')

    // ---- 4. peek of a parked pane out of view: mounted while the card is open, released after it closes ----
    for (const [id, marker, name] of [[ended, 'MK_END', 'ended'], [hib, 'MK_HIB', 'hibernated']] as const) {
      await page.evaluate(id => window.__tether.peekPane(id), id) // `peek` of a stopped slot with a tab only reveals the tab
      await page.waitForSelector('#peek[data-open="true"] .peek-card[data-content="pane"]')
      await waitMounted(id, true, `${name} peeked`)
      await waitMarker(id, marker, `${name} peeked`)
      await page.click('#peek .peek-close')
      await page.waitForSelector('#peek', { state: 'hidden' })
      await waitMounted(id, false, `${name} after the card closed`)
    }
    console.log('step 4 ok')

    // ---- 2 and 3. each parked pane back in view: mounted, with the marker back from the ring ----
    await switchTo(deskB)
    for (const [id, marker, name] of [[ended, 'MK_END', 'ended'], [hib, 'MK_HIB', 'hibernated'], [susp, 'MK_SUS', 'suspended']] as const) {
      await page.evaluate(id => window.__tether.activate(id), id)
      await page.waitForFunction(id => document.querySelector(`.panel[data-slot-id="${id}"]`)?.checkVisibility({ visibilityProperty: true }) === true, id)
      await waitMounted(id, true, `${name} back in view`)
      await waitMarker(id, marker, `${name} back in view`)
      assert.notEqual(await status(id), 'running', `${name} stayed stopped`)
    }
    console.log('step 2/3 ok')

    // ---- 5. a stopped pane out of view starts again: the slot runs and the xterm exists ----
    await page.evaluate(id => window.__tether.activate(id), running)
    await switchTo(deskA)
    await waitMounted(ended, false, 'ended before start')
    await page.evaluate(id => window.tether.request({ t: 'start', slotId: id, choice: 'new' }), ended)
    await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', ended)
    assert.equal(await inView(ended), false, 'still out of view')
    await waitMounted(ended, true, 'ended restarted out of view')
    console.log('step 5 ok')

    // ---- 3b. a whole desk hibernated by the app: its pane is released; peek mounts; wake runs it and mounts ----
    const deskC = await page.evaluate(() => window.__tether.createDesk('after'))
    await switchTo(deskC)
    const sleeper = await shell('MK_DSK')
    await switchTo(deskA)
    assert.equal(await mounted(sleeper), true, 'a running pane of another desk keeps its xterm')
    await page.evaluate(d => window.__tether.hibernateDesk(d), deskC)
    await page.waitForFunction(d => window.__tether.desks().find(x => x.id === d)?.asleep === true, deskC)
    await page.waitForFunction(id => ['exited', 'error', 'unconfirmed'].includes(window.__tether.slots().find(s => s.slotId === id)?.status ?? ''), sleeper)
    await waitMounted(sleeper, false, 'pane of a hibernated desk')
    await page.evaluate(id => window.__tether.peekPane(id), sleeper)
    await page.waitForSelector('#peek[data-open="true"] .peek-card[data-content="pane"]')
    await waitMounted(sleeper, true, 'pane of a hibernated desk, peeked')
    await waitMarker(sleeper, 'MK_DSK', 'pane of a hibernated desk, peeked')
    await page.click('#peek .peek-close')
    await page.waitForSelector('#peek', { state: 'hidden' })
    await waitMounted(sleeper, false, 'pane of a hibernated desk, card closed')
    await page.evaluate(d => window.__tether.wakeDesk(d), deskC)
    await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', sleeper)
    assert.equal(await inView(sleeper), false, 'the desk woke without coming forward')
    await waitMounted(sleeper, true, 'woken desk pane')
    console.log('step 3b ok')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    await stopPtyd(home).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
