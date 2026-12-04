// E2E of a HIBERNATED pane moved to another desk by the person (no verb), then the app AND tetherd restarted: it must stay
// hibernated with no process. The real app (hidden window) and the real tetherd as its own process, every extension that has no
// side effect outside the home on (channels and for-agents included), on a private home, pipe and ptyd pipe; `claude` on the
// daemon's PATH is the fake of test/fixtures/channels/agent-live.cjs (no LLM).
//   1. desks A, B and S, each given to an agent (so each has a channel, which a move leaves and enters);
//   2. an agent and a shell hibernated one by one ("Hibernar guia") in A go to B: "Mover…" and movePaneToDesk (the Regência's);
//   3. an agent and a shell asleep with their desk ("Hibernar mesa" on S) go to B the same two ways, S still asleep;
//   4. the app is closed and opened; then the app and tetherd (killed by pid) are; then the terminal-pane host goes down too.
// A hibernated shell is the sharp probe: the boot starts any shell whose intent is 'run', with no session to confirm. A live
// shell is the control: the last boot must relaunch it, or the test would prove nothing.
// Run alone (the build is remade). TETHER_E2E_KEEP_HOME=1 keeps the temp folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, sleep } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { clickCtxItem } from './ctx-menu-helpers.ts'
import { stopPtyd } from './ptyd-driver.ts'

type SavedLayout = { asleepPanes?: string[]; deskSleptPanes?: string[]; desks: { id: string; asleep?: boolean }[] }
type Hooks = {
  activeDesk(): string
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  renameDesk(id: string, name: string): void
  deskOf(id: string): string | undefined
  movePaneToDesk(id: string, deskId: string): void
  openMove(id: string): void
  activate(id: string): void
  layout(): SavedLayout
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const repo = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(repo, 'app', 'dist', 'main.cjs')
const daemonMain = join(repo, 'src', 'daemon', 'main.ts')
const AGENT = join(repo, 'test', 'fixtures', 'channels', 'agent-live.cjs')

test('a hibernated pane the person moves to another desk stays asleep through the app and tetherd restarts', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(repo, 'app', 'build.mjs')], { cwd: repo, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const root = mkdtempSync(join(tmpdir(), 'tether-move-asleep-'))
  const [home, work, shim, conf] = ['home', 'work', 'shim', 'claude'].map(d => { const p = join(root, d); mkdirSync(p); return p }) as [string, string, string, string]
  const id = randomBytes(4).toString('hex')
  const pipe = `\\\\.\\pipe\\tether-move-asleep-${id}`
  const ptydPipe = `\\\\.\\pipe\\tether-move-asleep-ptyd-${id}`
  writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${AGENT}" %*\r\n`)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'remote', 'sync', 'computer'] } }))

  const cleanEnv = (): Record<string, string> => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|TETHER_|ELECTRON_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
    return env
  }
  const daemonEnv = cleanEnv()
  const pathKey = Object.keys(daemonEnv).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
  daemonEnv[pathKey] = `${shim};${daemonEnv[pathKey] ?? ''}`
  Object.assign(daemonEnv, { TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: ptydPipe, CLAUDE_CONFIG_DIR: conf })

  let client: DaemonClient | undefined
  let tetherd: Owned | undefined
  let app: ElectronApplication | undefined
  let page!: Page
  const bootTetherd = async (): Promise<void> => {
    client = await DaemonClient.connect({ home, pipe, client: 'test', mainPath: daemonMain, env: daemonEnv, startTimeoutMs: 45_000 })
    tetherd = await claim(client.hello.pid, { cmdIncludes: daemonMain, what: 'tetherd' })
  }
  const killTetherd = async (): Promise<void> => {
    client?.close()
    client = undefined
    assert.equal(await killOwned(tetherd!), 'killed')
    tetherd = undefined
  }
  const openApp = async (): Promise<void> => {
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env: { ...cleanEnv(), TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_PTYD_PIPE: ptydPipe, TETHER_E2E_HIDDEN: '1' } })
    page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
  }
  const closeApp = async (): Promise<void> => { const a = app!; app = undefined; await killElectron(a, repo) }

  const log = (): string => existsSync(join(home, 'tetherd.log')) ? readFileSync(join(home, 'tetherd.log'), 'utf8') : ''
  const states = async (): Promise<SlotState[]> => (await client!.request({ t: 'list' })).slots ?? []
  const state = async (slot: string): Promise<SlotState | undefined> => (await states()).find(s => s.slotId === slot)
  const until = async (what: string, fn: () => Promise<unknown>, ms = 45_000): Promise<void> => {
    const end = Date.now() + ms
    while (!(await fn())) {
      if (Date.now() > end) throw new Error(`timeout: ${what}\n${log().slice(-2500)}`)
      await sleep(150)
    }
  }
  const create = async (kind: 'claude' | 'shell', name: string, desk: string): Promise<string> => {
    const cwd = join(work, name)
    mkdirSync(cwd)
    const slot = (await client!.request({ t: 'create', kind, cwd, name, start: true, desk })).slot!.slotId
    await until(`${name} running in ${desk}`, async () => (await state(slot))?.status === 'running'
      && (kind === 'shell' || existsSync(join(home, 'bench', `${slot}.ready`))) // the fake's own mark: never a real claude
      && await page.evaluate(s => window.__tether.deskOf(s), slot) === desk)
    return slot
  }
  const seg = (desk: string): string => `#desk-switch .seg[data-desk="${desk}"]`
  const tab = (slot: string): string => `.tether-tab[data-slot="${slot}"]`
  const pick = async (target: string, label: string): Promise<void> => {
    await page.locator(target).first().click({ button: 'right' })
    await clickCtxItem(page, label)
  }
  const show = async (desk: string): Promise<void> => {
    await page.evaluate(d => window.__tether.switchDesk(d), desk)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk)
  }
  /** The "Mover…" dialog, already open: as a tab of desk `to`'s only group. */
  const finishMove = async (slot: string, to: string): Promise<void> => {
    await page.waitForSelector('dialog.move[open]')
    await page.click(`dialog.move .mv-row.f[data-scope="${to}"]`)
    await page.click('dialog.move .mv-pn .z-tab')
    await page.click('#mv-go')
    await page.waitForSelector('dialog.move', { state: 'detached' })
    await page.waitForFunction(([s, d]) => window.__tether.deskOf(s) === d, [slot, to] as const)
  }

  try {
    await bootTetherd()
    await openApp()

    // ---- 1. three desks with their agents, each desk with its owner ----
    console.log('step 1')
    const A = await page.evaluate(() => window.__tether.activeDesk())
    const B = await page.evaluate(a => window.__tether.createDesk('after', a), A)
    const S = await page.evaluate(b => window.__tether.createDesk('after', b), B)
    for (const [d, n] of [[A, 'MA'], [B, 'MB'], [S, 'MS']] as const) await page.evaluate(([d, n]) => window.__tether.renameDesk(d, n), [d, n] as const)
    await show(A)
    await create('claude', 'dona', A)
    const control = await create('shell', 'controle', B)
    const own = { agent: await create('claude', 'sozinho', A), shell: await create('shell', 'sozinho-sh', A) }
    const withDesk = { agent: await create('claude', 'com-mesa', S), shell: await create('shell', 'com-mesa-sh', S) }
    const sleepers: Record<string, string> = { 'Hibernar guia, agent': own.agent, 'Hibernar guia, shell': own.shell, 'Hibernar mesa, agent': withDesk.agent, 'Hibernar mesa, shell': withDesk.shell }
    for (const d of [A, B, S]) {
      await pick(seg(d), 'Dar a mesa a um agente…')
      await page.locator('dialog.picker li.pk-item').filter({ has: page.locator('.pk-label', { hasText: /^dona$/ }) }).click()
      await page.locator('dialog.ask[data-dialog="for-agents.give-desk"] button.choice[data-choice="give"]').click()
      await page.locator('dialog.ask[open]').waitFor({ state: 'detached' })
    }
    await sleep(3_000) // the owner's notices and the channels' entries settle (a busy agent would make hibernating ask)

    const stopped = async (slot: string): Promise<boolean> => { const s = await state(slot); return s?.want === 'asleep' && s.pid === undefined && s.status !== 'running' && s.status !== 'starting' && s.status !== 'queued' }
    let mark = 0 // where the log was when the last pane fell asleep: no start of a sleeper may come after
    /** The whole claim: where it is, its intent, no process, the pane's mark in the layout, no start in the log. */
    const asleepInB = async (when: string): Promise<void> => {
      await page.waitForFunction(([ids, b]) => ids.every(i => window.__tether.deskOf(i) === b), [Object.values(sleepers), B] as const)
      await sleep(4_000) // room for a late start (the app's, the boot's queue, a channel's delivery)
      const layout = await page.evaluate(() => window.__tether.layout())
      const added = log().slice(mark)
      const bad: string[] = []
      for (const [what, slot] of Object.entries(sleepers)) {
        const s = await state(slot)
        if (!(await stopped(slot))) bad.push(`${what}: want ${s?.want}, status ${s?.status}, pid ${s?.pid}`)
        if (!layout.asleepPanes?.includes(slot)) bad.push(`${what}: not in asleepPanes`)
        for (const l of added.split('\n')) if (l.includes(`slot ${slot}: `) && /spawned pid|relaunching|adopted pid|restarting/.test(l)) bad.push(`${what}: log "${l}"`)
      }
      console.log(`[${when}] asleepPanes ${layout.asleepPanes?.length}, deskSlept ${Object.entries(sleepers).filter(([, s]) => layout.deskSleptPanes?.includes(s)).map(([w]) => w).join('; ') || 'none'}`)
      assert.deepEqual(bad, [], when)
    }

    // ---- 2. hibernated one by one, 3. hibernated with their desk ----
    console.log('step 2')
    await show(A)
    for (const slot of [own.agent, own.shell]) {
      await pick(tab(slot), 'Hibernar guia')
      await until('the pane hibernated', () => stopped(slot))
    }
    await pick(seg(S), 'Hibernar mesa')
    await page.waitForFunction(d => window.__tether.layout().desks.find(x => x.id === d)?.asleep === true, S)
    for (const slot of [withDesk.agent, withDesk.shell]) await until('the desk\'s pane hibernated', () => stopped(slot))
    await sleep(500)
    mark = log().length

    await pick(tab(own.agent), 'Mover…')
    await finishMove(own.agent, B)
    await page.evaluate(([s, b]) => window.__tether.movePaneToDesk(s, b), [own.shell, B] as const)
    console.log('step 3')
    await page.evaluate(s => window.__tether.openMove(s), withDesk.agent)
    await finishMove(withDesk.agent, B)
    await page.evaluate(([s, b]) => window.__tether.movePaneToDesk(s, b), [withDesk.shell, B] as const)
    assert.equal(await page.evaluate(d => window.__tether.layout().desks.find(x => x.id === d)?.asleep, S), true, 'the desk left behind still sleeps')
    await asleepInB('after the moves')
    // Looking at them is not waking them: B in view, each one the active tab.
    await show(B)
    for (const slot of Object.values(sleepers)) { await page.evaluate(s => window.__tether.activate(s), slot); await sleep(300) }
    await asleepInB('after looking at each one')

    // ---- 4. the restarts ----
    console.log('step 4: the app')
    await closeApp()
    await openApp()
    await asleepInB('after the app restart')
    console.log('step 4: the app and tetherd')
    await closeApp()
    await killTetherd()
    await bootTetherd()
    await openApp()
    await asleepInB('after the app and tetherd restart')
    assert.equal((await state(control))?.status, 'running', 'the live shell was adopted')
    console.log('step 4: the app, tetherd and the terminal-pane host')
    await closeApp()
    await killTetherd()
    await stopPtyd(home)
    const beforeBoot = log().length
    await bootTetherd()
    await openApp()
    await until('the control shell relaunched by the boot', async () => (await state(control))?.status === 'running' && log().slice(beforeBoot).includes(`slot ${control}: relaunching at boot`))
    await asleepInB('after everything restarted')
  } finally {
    if (app) await killElectron(app, repo).catch(() => {})
    client?.close()
    if (tetherd) await killOwned(tetherd, { tree: true }).catch(() => {})
    await stopPtyd(home).catch(() => {})
    if (process.env.TETHER_E2E_KEEP_HOME) console.log(`kept: ${root}`)
    else await removeHome(root)
  }
})
