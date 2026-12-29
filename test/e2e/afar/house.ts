// A throwaway house for the afar tests: its own tetherd (temp home, own pipe, no relay, no agent), host.ts serving the app's
// renderer on two free ports, and plain Chrome. Seeded through the PC's page, the person's path. `close` ends it by its pids.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build as bundle, stop as stopBundler } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { DaemonClient } from '../../../src/daemon/client.ts'
import { claim, killOwned, type Owned } from '../../kill.ts'
import { removeHome, uniquePipe } from '../../unit/daemon.basics.ts'
import { guardAppEnv } from '../app-env.ts'
import { ask, build, daemonMain, root, seedIssue, sleep, untilTrue } from '../boards-kit.ts'

export type Role = 'pc' | 'afar'
export interface Viewport { width: number; height: number }
export interface ShownDesk { id: string; name: string; panes: string[]; active: boolean }
/** `remote`: with the extension that takes the house out through a relay. `env`: more of the environment of its processes. */
/** `prepare`: writes more into the home before its tetherd starts. */
export interface HouseOptions { remote?: boolean; env?: Record<string, string>; prepare?(home: string): Promise<void> }
/** The seeded desks, by what each holds. `split` has two shells in frames side by side. */
export const DESKS = { issue: 'Issue', board: 'Quadro', channel: 'Canal', note: 'Nota', shell: 'Shell', split: 'Lado a lado' } as const

const HOST = join(import.meta.dirname, 'host.ts')
const json = <T = any>(path: string): T | undefined => { try { return JSON.parse(readFileSync(path, 'utf8')) as T } catch { return undefined } }

/** The desks as a page shows them. */
export function desksShown(page: Page): Promise<ShownDesk[]> {
  return page.evaluate(() => {
    const t = (window as any).__tether
    return t.desks().map((d: ShownDesk) => ({ id: d.id, name: d.name, panes: d.panes, active: d.id === t.activeDesk() }))
  })
}

export async function screenshot(page: Page, dir: string, name: string): Promise<string> {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.png`)
  await page.screenshot({ path })
  return path
}

interface Listed extends Owned { parent: number }

/** Every process as the OS lists it now, in one listing (`identify` costs one per pid, and Chrome is many). Its `created` is identify's. */
function processes(): Listed[] {
  if (process.platform !== 'win32') return []
  const out = execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CreationDate.ToFileTime())`t$($_.Name)`t$($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 1 << 24 })
  return out.split('\n').filter(l => l.includes('\t')).map(l => { const [pid, parent, created, name, ...cmd] = l.trim().split('\t'); return { pid: Number(pid), parent: Number(parent), created: Number(created), name: name!, cmd: cmd.join(' ') } })
}

/** What runs below this test process: the house's processes and everything they started. */
function descendants(): Listed[] {
  const rows = processes(), seen = new Set([process.pid]), found: Listed[] = []
  for (let grew = true; grew;) {
    grew = false
    // `powershell` is the listing itself.
    for (const r of rows) if (seen.has(r.parent) && !seen.has(r.pid)) { seen.add(r.pid); grew = true; if (r.name !== 'powershell.exe') found.push(r) }
  }
  return found
}

export class House {
  readonly home = mkdtempSync(join(tmpdir(), 'tether-afar-'))
  readonly pipe = uniquePipe(this.home)
  private readonly env: Record<string, string>
  private readonly owned: Owned[] = []
  /** What ran below the owned processes, taken just before they were killed. */
  private readonly below: Owned[] = []
  private ports = { pc: 0, afar: 0 }
  private browser: Browser | undefined
  private daemon: Owned | undefined
  /** The test's own connection to the house's tetherd. */
  client!: DaemonClient

  private readonly o: HouseOptions

  private constructor(o: HouseOptions) {
    this.o = o
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|CLAUDE|ELECTRON_|ANTHROPIC_|NODE_TEST_CONTEXT)/i.test(k)) env[k] = v
    this.env = guardAppEnv({ ...env, TETHER_HOME: this.home, TETHER_PIPE: this.pipe, TETHER_PANEL_HOST: '0', ...o.env })
  }

  static async start(o: HouseOptions = {}): Promise<House> {
    const house = new House(o)
    try { await house.up(); return house } catch (e) { await house.close().catch(c => console.error(String(c))); throw e }
  }

  private async up(): Promise<void> {
    build()
    const web = join(this.home, 'web')
    await bundle({ entryPoints: [join(root, 'app', 'preload', 'preload.ts')], outfile: join(web, 'preload-web.js'), bundle: true, format: 'iife', platform: 'browser', target: 'es2024', logLevel: 'warning', alias: { electron: join(import.meta.dirname, 'electron-web.ts') } })
    await stopBundler()
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ theme: 'dark', extensions: { enabled: ['issues', 'boards', 'efforts', ...(this.o.remote ? ['remote'] : [])], disabled: ['web-bridge', 'browser', 'computer', 'sync', ...(this.o.remote ? [] : ['remote'])] } }))
    mkdirSync(join(this.home, 'notes'))
    writeFileSync(join(this.home, 'notes', 'plano.md'), '# Plano da semana\n\n- [x] Medir a sala\n- [ ] Comprar a tinta\n')
    const issue = seedIssue(this.home, 1, 'Pintar a sala', 'doing', ['casa'])

    await this.o.prepare?.(this.home)

    await this.startDaemon()
    const hook = (file: string): string[] => ['--import', pathToFileURL(resolve(root, 'test', file)).href]
    const host = await this.spawn([...hook('svg-hook.mjs'), ...hook('e2e/afar/node-hook.mjs'), HOST, web], 'host', true)
    let said = ''
    host.stdout!.on('data', d => { said += d })
    await untilTrue('the host to listen', async () => said.includes('\n'), 60_000)
    this.ports = JSON.parse(said)
    this.browser = await chromium.launch({ channel: 'chrome', headless: true })
    await this.seed(issue.id)
  }

  private async spawn(args: string[], name: string, piped = false): Promise<ChildProcess> {
    const log = openSync(join(this.home, `${name}.log`), 'a')
    const child = spawn(process.execPath, args, { cwd: root, env: this.env, stdio: ['ignore', piped ? 'pipe' : log, log], windowsHide: true })
    this.owned.push(await claim(child.pid!, { cmdIncludes: args.at(piped ? -2 : -1)!, what: name }))
    return child
  }

  /** A page on the house, connected. `afar` pages are each a new device (empty browser storage). */
  async open(role: Role, viewport: Viewport = { width: 1440, height: 900 }): Promise<Page> {
    const context = await this.browser!.newContext({ viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await page.goto(`http://localhost:${this.ports[role]}/`)
    await page.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
    return page
  }

  /** An empty page of the house's Chrome, a device of its own. */
  async blank(viewport: Viewport): Promise<Page> {
    const page = await (await this.browser!.newContext({ viewport })).newPage()
    page.setDefaultTimeout(20_000)
    return page
  }

  /** How many of each forbidden thing the afar pages sent, by type (the pc's are never counted). */
  async refused(): Promise<Record<string, number>> {
    return await (await fetch(`http://localhost:${this.ports.afar}/afar/refused`)).json() as Record<string, number>
  }

  /** How many `start`, `create`, `restart`, `stop`, `forget` and `object-set` the afar pages sent, by type (the refused are not here). */
  async asked(): Promise<Record<string, number>> {
    return await (await fetch(`http://localhost:${this.ports.afar}/afar/asked`)).json() as Record<string, number>
  }

  /** Leaves a shell as an older app did: ended, with no `want` on disk. It restarts the house's tetherd: no page may be open. */
  async endAsLegacy(slotId: string): Promise<void> {
    const file = join(this.home, 'slots', `${slotId}.json`)
    this.client.input(slotId, 'exit\r')
    await untilTrue('the shell to end', async () => json(file)?.endedAt !== undefined, 30_000)
    this.client.close()
    await killOwned(this.daemon!, { tree: true })
    const meta = json(file)
    delete meta.want
    writeFileSync(file, JSON.stringify(meta))
    await this.startDaemon()
  }

  private async startDaemon(): Promise<void> {
    await this.spawn([daemonMain], 'tetherd')
    this.daemon = this.owned.at(-1)
    for (let i = 0; ; i++) {
      try { this.client = await DaemonClient.open(this.pipe, 'test', { home: this.home }); return } catch (e) { if (i > 150) throw e; await sleep(200) }
    }
  }

  desksFile(): any { return json(join(this.home, 'desks.json')) }
  layoutFile(): any { return json(join(this.home, 'layout.json')) }

  /** What an extension keeps on a desk. */
  async deskObjects(ext: string, deskId: string): Promise<Record<string, unknown>> {
    return (await this.client.request({ t: 'object-get', ext })).objects?.desk[deskId] ?? {}
  }

  /** The terminal's size as the shell in it says it (types a command there). */
  async terminalSize(slotId: string): Promise<{ cols: number; rows: number }> {
    const client = this.client
    const tag = `SIZE${Date.now()}`
    let said = ''
    const hear = (id: string, data: string): void => { if (id === slotId) said += data }
    client.on('data', hear)
    try {
      await client.request({ t: 'attach', slotId, observe: true })
      client.input(slotId, process.platform === 'win32' ? `"${tag}=$([Console]::WindowWidth)x$([Console]::WindowHeight)."\r` : `echo "${tag}=$(tput cols)x$(tput lines)."\r`)
      let found: RegExpExecArray | null = null
      await untilTrue('the shell to say its size', async () => (found = new RegExp(`${tag}=(\\d+)x(\\d+)\\.`).exec(said)) !== null, 30_000)
      return { cols: Number(found![1]), rows: Number(found![2]) }
    } finally {
      client.off('data', hear)
      await client.request({ t: 'detach', slotId })
    }
  }

  private async seed(issue: string): Promise<void> {
    const page = await this.open('pc')
    const panes = async (): Promise<string[]> => (await desksShown(page)).flatMap(d => d.panes)
    const desk = async (name: string): Promise<string> => page.evaluate(n => {
      const t = (window as any).__tether
      const id = t.createDesk('after')
      t.renameDesk(id, n)
      t.switchDesk(id)
      return id as string
    }, name)
    /** Runs `open` and brings the pane it made to the desk. */
    const born = async (id: string, open: () => Promise<unknown>): Promise<string> => {
      const before = await panes()
      await open()
      await untilTrue(`a pane in ${id}`, async () => (await panes()).some(p => !before.includes(p))).catch(async (e: Error) => {
        // What the page shows says why no pane came: a dialog or a notice.
        const shown = await page.evaluate(() => ({ dialogs: [...document.querySelectorAll('dialog[open]')].map(d => d.textContent), toast: (window as any).__tether.uiToast() }))
        throw new Error(`${e.message}; page: ${JSON.stringify({ ...shown, desks: await desksShown(page) })}`)
      })
      const pane = (await panes()).find(p => !before.includes(p))!
      if (!(await desksShown(page)).find(d => d.id === id)!.panes.includes(pane)) await page.evaluate(([p, d]) => (window as any).__tether.movePaneToDesk(p, d), [pane, id] as const)
      return pane
    }
    // The renderer listens to links only once it is through with its start, after `#conn.on`: said again until somebody hears.
    const follow = async (url: string): Promise<void> => { await page.waitForFunction(u => (window as any).__afarPush('tether:link', u) > 0, url) }
    const shell = (id: string): Promise<string> => born(id, () => page.evaluate(([d, cwd]) => (window as any).__tether.createSlotOn({ deskId: d, kind: 'shell', cwd }), [id, this.home] as const))

    const board = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Obra' })).board.id
    const channel = (await ask<{ channel: { id: string } }>(page, 'channels', 'create', { name: 'obra' })).channel.id
    const i = await desk(DESKS.issue)
    await born(i, () => follow(`tether://issue/${issue}`))
    const b = await desk(DESKS.board)
    await born(b, () => follow(`tether://board/${board}`))
    const c = await desk(DESKS.channel)
    // A channel link is answered from the page's own channel list, read again a moment after a change: before that it says
    // "this channel no longer exists" and opens nothing. The list is what the channels' status shows.
    await page.waitForFunction(id => (window as any).__tether.ext.channels?.status?.().rows.some((r: { id: string }) => r.id === id), channel)
    await born(c, () => follow(`tether://channel/${channel}`))
    const n = await desk(DESKS.note)
    await born(n, () => page.evaluate(p => (window as any).__tether.openFile(p), join(this.home, 'notes', 'plano.md')))
    await shell(await desk(DESKS.shell))
    const s = await desk(DESKS.split)
    const left = await shell(s)
    await born(s, () => page.evaluate(p => (window as any).__tether.duplicate(p, 'right', 'desk'), left))

    const all = await panes()
    await untilTrue('the seeded desks to be saved', async () => {
      const layout = JSON.stringify(this.layoutFile() ?? {}), map = JSON.stringify(this.desksFile() ?? {})
      return all.every(p => layout.includes(JSON.stringify(p)) && map.includes(JSON.stringify(p)))
    })
    await page.context().close()
  }

  /** Pids of this house still running: the ones it started, what they started, and whoever names its home. */
  alive(): number[] {
    const mine = [...this.owned, ...this.below]
    return processes().filter(p => mine.some(m => m.pid === p.pid && m.created === p.created) || (p.name !== 'powershell.exe' && p.cmd!.includes(this.home))).map(p => p.pid)
  }

  async close(): Promise<void> {
    this.client?.close()
    this.below.push(...descendants())
    await this.browser?.close()
    for (const p of [...this.owned].reverse()) await killOwned(p, { tree: true })
    await removeHome(this.home)
  }
}
