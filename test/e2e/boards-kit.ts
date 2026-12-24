// Shared bits of the boards E2E files (app.boards-live, app.perf-boards): the app launched hidden with a private home and pipe, the
// issues extension and the boards extension turned on, a few issues seeded through the REAL requests (the person's path), the `+`
// that creates a board, the link that opens one, and the cleanup that leaves no process of ours behind.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { issueFrontMatter } from '../../extensions/issues/schema.ts'
import { claim, findProcesses, killOwned, testHomeOfDaemon, type Owned } from '../kill.ts'
import { Scene } from '../unit/issues-screen-fixture.ts'
import { killElectron } from './electron.ts'

const require = createRequire(import.meta.url)
export const root = resolve(import.meta.dirname, '..', '..')
export const electronPath = require('electron') as string
export const mainPath = join(root, 'app', 'dist', 'main.cjs')
export const daemonMain = join(root, 'src', 'daemon', 'main.ts')
export const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** The free physical memory in GB, as the house measures it before every run. */
export function freeRamGB(): number {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB,1)'], { encoding: 'utf8' })
  return Number(r.stdout.trim().replace(',', '.'))
}

export function build(): void {
  if (process.env.BOARDS_NO_BUILD === '1') return
  const b = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  if (b.status !== 0) throw new Error('app build failed')
}

/** `settings.json` with both extensions on: boards is off in the factory list and requires issues. */
export function writeSettings(home: string, extra: Record<string, unknown> = {}): void {
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues', 'boards'] }, ...extra }))
}

export async function launch(home: string, pipe: string, extraEnv: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  delete env.TETHER_CLAUDE_ARGS
  Object.assign(env, extraEnv)
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  // The caller only gets `app` on success, so a failure past this point closes here what the launch started.
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 120_000 }) // a limit, not a delay: a loaded machine is slow to open the daemon
    return { app, page, errors }
  } catch (err) {
    await closeFailedLaunch(app, home).catch(e => console.error(`cleanup of the failed launch: ${String(e)}`))
    throw err
  }
}

/** Kills the app and the tetherd of `home`. A daemon whose command line does not tell its home is only reported. */
async function closeFailedLaunch(app: ElectronApplication, home: string): Promise<void> {
  await killElectron(app, root).catch(e => console.error(`cleanup of the failed launch: ${String(e)}`))
  const key = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))
  // The daemon runs under its own name, or as plain node when the renamed copy could not be made.
  for (const name of process.platform === 'win32' ? ['tetherd.exe', 'node.exe'] : ['tetherd', 'node']) {
    for (const d of await findProcesses({ name, cmdIncludes: daemonMain })) {
      const its = testHomeOfDaemon(d)
      if (its === undefined) console.error(`cleanup of the failed launch: tetherd pid ${d.pid} has no known home; not killed`)
      else if (key(its) === key(home)) await killOwned(d, { tree: true })
    }
  }
}

/** The app and its tetherd as this test owns them: `stop` leaves none of them alive (also after a failure). */
export class Owner {
  app: ElectronApplication | undefined
  readonly daemons: Owned[] = []
  /** Every pid the test started and still has to see gone. */
  readonly pids = new Set<number>()

  async claimDaemon(page: Page): Promise<number> {
    const pid = (await page.evaluate(() => (window as any).__tether.connection()))?.pid as number | undefined
    if (!pid) throw new Error('the app has no tetherd')
    await this.claimPid(pid)
    return pid
  }

  /** A tetherd this test started (by identity; once). */
  async claimPid(pid: number): Promise<void> {
    if (this.pids.has(pid)) return
    this.daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    this.pids.add(pid)
  }

  async stop(): Promise<void> {
    if (this.app) {
      const main = await this.app.evaluate(() => process.pid).catch(() => undefined)
      if (main) this.pids.add(main)
      await killElectron(this.app, root).catch(e => console.error(String(e)))
    }
    this.app = undefined
    for (const d of this.daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
  }

  /** Pids this test started that are still running (should be none after `stop`). */
  alive(): number[] {
    return [...this.pids].filter(pid => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } })
  }
}

/** A request of the person's window to an extension's daemon half; the result, or the refusal as an Error. */
export async function ask<T = any>(page: Page, ext: string, name: string, args?: unknown): Promise<T> {
  const reply = await page.evaluate(([e, n, a]) => (window as any).tether.request({ t: 'ext-request', ext: e, name: n, ...(a === undefined ? {} : { args: a }) }), [ext, name, args] as const) as { t: string; code?: string; message?: string; result?: T }
  if (reply.t === 'error') throw new Error(`${ext}.${name}: ${reply.code}: ${reply.message}`)
  return reply.result as T
}

/** `page.waitForFunction` tests the predicate's return synchronously (an async one returns a truthy Promise), so async checks are polled from node. */
export async function untilTrue(what: string, check: () => Promise<boolean>, timeout = 20_000): Promise<void> {
  const end = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out after ${timeout} ms waiting for ${what}`)
    await sleep(100)
  }
}

/** The link as the OS hands it to the running app (what a click on `tether://board/<id>` does). */
export async function follow(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url)
}

export interface Seed { id: string; number: number; title: string }
export type StageName = 'planning' | 'doing' | 'presenting' | 'closed'

/**
 * An issue written into the home BEFORE the app starts, in the stage asked, by the issues' own rules (the same fixture the issue
 * screen's tests use: a plan is the agent's, so the person's requests cannot make one). `n` makes the id and the number.
 */
export function seedIssue(home: string, n: number, title: string, stage: StageName, tags: string[] = [], extra: { owner?: { id: string; name: string } | null; updated?: string; asks?: { question: string; suggestion?: string; options?: string[] }[]; deliveries?: { text: string; passlist: string[] }[] } = {}): Seed {
  const sc = new Scene('Marco\n  Passo 1', { owner: extra.owner === undefined ? { id: 'a1', name: 'god' } : extra.owner })
  const step = sc.items.plan.find(p => p.text === 'Passo 1')!.id
  if (stage === 'doing') sc.item({ ids: [step], state: 'doing' })
  if (stage === 'presenting') { // all done and every deliverable approved: ready, nothing pending, and nothing waits for the person
    sc.item({ ids: [step], state: 'done' })
    sc.deliverables({ text: 'Entrega pronta', passlist: ['Já conferida'] })
    const d = sc.items.deliverables.at(-1)!.id
    sc.deliver(d)
    sc.approve(d)
  }
  for (const a of extra.asks ?? []) sc.act((d, st) => askQuestion(d, a, st))
  for (const x of extra.deliveries ?? []) { sc.deliverables({ text: x.text, passlist: x.passlist }); sc.deliver(sc.items.deliverables.at(-1)!.id) }
  if (stage === 'closed') sc.close()
  const id = `i_${String(n).padStart(7, '0')}`
  // A closed one was closed at its last change, not at the fixture's fixed clock: past 7 days it would leave the rows for the archive (#54).
  const issue = { ...sc.issue, id, number: n, title, tags, ...(extra.updated ? { updated: extra.updated, ...(stage === 'closed' ? { closedAt: extra.updated } : {}) } : {}) }
  const dir = join(home, 'issues', id)
  mkdirSync(dir, { recursive: true })
  const items = extra.updated ? { ...sc.items, updated: extra.updated } : sc.items // the summary's `updated` is the later of the issue's and the items'
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify(items, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), sc.description, Object.keys(issue.extra ?? {})))
  return { id, number: n, title }
}

/** The stage the daemon holds for an issue. */
export async function stageNow(page: Page, issue: string): Promise<string> {
  return (await ask<any>(page, 'issues', 'read', { issue })).summary.stage
}

/** Ctrl+N: an empty tab beside the active pane with its chooser focused. */
export async function plusTab(page: Page): Promise<{ sel: string; id: string }> {
  const before = await page.evaluate(() => (window as any).__tether.empties().map((e: { id: string }) => e.id) as string[])
  await page.evaluate(() => (window as any).__tether.newTab())
  await page.waitForFunction(b => (window as any).__tether.empties().length === b.length + 1, before)
  const id = (await page.evaluate(() => (window as any).__tether.empties().map((e: { id: string }) => e.id) as string[])).find(i => !before.includes(i))!
  const sel = `.empty-panel[data-empty-id="${id}"]`
  await page.waitForSelector(`${sel} .ch-q`)
  await page.locator(`${sel} .ch-q`).focus()
  return { sel, id }
}

/** The cut every board had at birth before "desta mesa": the seeded issues are in no desk, so a board born in a desk would be empty for them. */
export const OPEN_CUT = ['planning', 'impeded', 'doing', 'presenting'] as const

/**
 * Creates a board the way a person does: the `+`, the `*` prefix, a name, Enter. Returns the board's id once its tab is open.
 * The board is then put back on the old cut ("em aberto") through the same door the tests use, unless `asBorn` asks for it as it was born.
 */
export async function createBoardByPlus(page: Page, name: string, opts: { asBorn?: boolean } = {}): Promise<string> {
  const id = await bornByPlus(page, name)
  if (!opts.asBorn) await ask(page, 'boards', 'set', { id, filter: { mom: [...OPEN_CUT] } })
  return id
}

async function bornByPlus(page: Page, name: string): Promise<string> {
  const before = await page.evaluate(() => (window as any).__tether.panelIds() as string[])
  const { sel, id: eid } = await plusTab(page)
  await page.keyboard.type('*')
  await page.waitForFunction(i => (window as any).__tether.empty(i)?.scope === 'board', eid)
  await page.keyboard.type(name)
  const wanted = `src:board:new:${name}`
  await page.waitForFunction(([i, w]) => (window as any).__tether.empty(i)?.shown[0]?.id === w, [eid, wanted] as const, { timeout: 20_000 })
  const first = await page.locator(`${sel} .ch-item`).first().innerText()
  if (!first.includes(`Criar quadro: ${name}`)) throw new Error(`the create row is not first: ${first}`)
  await page.keyboard.press('Enter')
  await page.waitForFunction(b => (window as any).__tether.panelIds().some((p: string) => p.startsWith('board:') && !b.includes(p)), before, { timeout: 20_000 })
  const added = (await page.evaluate(() => (window as any).__tether.panelIds() as string[])).filter(p => p.startsWith('board:') && !before.includes(p))
  return added[0]!.slice('board:'.length)
}

/** The board's snapshot as the pane tells it (the extension's test door). */
export const snap = (page: Page, board: string): Promise<any> => page.evaluate(b => (window as any).__tether.ext.boards.board(b), board)
