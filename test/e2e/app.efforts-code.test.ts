// E2E of the effort's code on the screen (M7 T14): a tetherd in this process on a private home and pipe, with the real efforts
// record and the real code reader over REAL git (a repository made in a temporary folder, a branch two commits ahead open in a
// worktree, no remote), and a fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM); the real app on the same pipe,
// hidden window at 1366x768. Nothing touches the person's tether, home or repositories.
//   1. `code_add` links the repository; the card on the Workbench shows the sign "pronto, não entregue"; an effort with no code shows none;
//   2. the effort's pane has the Código section between Anexos and Atividades with the line "N à frente · sem push · worktree limpo",
//      and the reminder beside "Concluir"; the line unfolds into the subjects, the worktree and the gestures;
//   3. after the branch is merged into the delivery branch, the reload says "no develop", the reminder goes and so does the sign;
//   4. "+ Repositório" with a folder that is no repository is refused in place; "Tirar" takes the repository out.
// Run alone: node --test test/e2e/app.efforts-code.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { gitOps } from '../../src/exec/ops-git.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import { createCodeKit } from '../../extensions/efforts/daemon/code.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { EffortSnapshot } from '../../extensions/efforts/renderer/effort-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  runCommand(id: string): Promise<void> | void
  activeDesk(): string
  systemDesks(): { id: string; panes: string[] }[]
  ext: { efforts: {
    open(): void
    snapshot(): { loaded: boolean } | undefined
    effort(id: string): EffortSnapshot | undefined
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m7'

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commit = (cwd: string, file: string, msg: string): void => { writeFileSync(join(cwd, file), `${msg}\n`); git(cwd, 'add', file); git(cwd, 'commit', '-q', '-m', msg) }

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('efforts code: the section, the sign on the card, the reminder, delivered after a merge', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })

  // A repository made now: develop, and `agent/work` two commits ahead, open in a worktree. No remote.
  const base = mkdtempSync(join(tmpdir(), 'tether-efforts-code-e2e-'))
  const repo = join(base, 'repo')
  const wt = join(base, 'wt')
  const nogit = join(base, 'nogit')
  mkdirSync(repo)
  mkdirSync(nogit)
  git(repo, 'init', '-q', '-b', 'develop')
  commit(repo, 'a.txt', 'init')
  git(repo, 'worktree', 'add', '-q', '-b', 'agent/work', wt, 'develop')
  commit(wt, 'w1.txt', 'work 1')
  commit(wt, 'w2.txt', 'work 2')

  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '0'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    log: m => logs.push(m),
  })
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = {
    store, slots: doorApi.slots, channels: () => undefined, log: m => logs.push(m),
    code: createCodeKit({ run: (cwd, args) => gitOps.gitRun(cwd, args), io: fsIo, home, place: { homedir: join(base, 'nohome') } }),
  }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const waitEffort = async (id: string, what: string, fn: (s: EffortSnapshot) => boolean, ms = 15_000): Promise<EffortSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await page.evaluate(i => window.__tether.ext.efforts.effort(i), id)
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const showWorkbench = async (): Promise<void> => {
      // The Workbench is a fixed tab of the Regency's desk: the command reveals it there, once that desk is the one in view.
      // An effort opened from the Workbench keeps the Regency in view: the command (a toggle) is only for when it is not.
      if (await page.evaluate(() => window.__tether.activeDesk()) !== 'regency.main') await page.evaluate(d => window.__tether.runCommand(`desk.system.${d}`), 'regency.main')
      await page.waitForFunction(d => window.__tether.activeDesk() === d, 'regency.main')
      await page.waitForFunction(() => window.__tether.systemDesks().some(d => d.id === 'regency.main' && d.panes.includes('efforts:workbench')))
      await page.evaluate(() => window.__tether.ext.efforts.open())
      await page.waitForFunction(() => window.__tether.ext.efforts.snapshot()?.loaded === true)
      await page.waitForSelector('.ef-wb:not(.ef-ep) .ef-board')
    }
    const mark = (id: string): ReturnType<Page['locator']> => page.locator(`.ef-card[data-effort="${id}"] .ef-code-mark`)

    // ---- 1. the sign on the card ----
    console.log('step 1')
    const e1 = (await request('create', { title: 'Código no cartão', owner: ana })).id as string
    const e0 = (await request('create', { title: 'Sem código', owner: ana })).id as string
    await showWorkbench()
    await page.waitForSelector(`.ef-card[data-effort="${e1}"]`)    // A common laptop window (as app.efforts-effort does once the Workbench is up).
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1360 && document.documentElement.clientWidth <= 1370)
    await request('code_add', { effort: e1, repo: wt, branch: 'agent/work' })
    await page.waitForSelector(`.ef-card[data-effort="${e1}"] .ef-code-mark[data-signal="ready"]`)
    assert.equal(await mark(e1).getAttribute('aria-label'), 'pronto, não entregue')
    assert.match((await mark(e1).getAttribute('title')) ?? '', /2 à frente de develop/)
    assert.equal(await mark(e0).count(), 0, 'an effort with no code shows no sign')
    await page.screenshot({ path: join(SHOTS, 'code-card-signal.png') })

    // ---- 2. the section, the line, the reminder ----
    console.log('step 2')
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), e1)
    let s = await waitEffort(e1, 'code line', x => x.code.rows.length === 1 && /à frente/.test(x.code.rows[0]!.line))
    assert.deepEqual(s.places, ['ef-place-body', 'ef-place-attachments', 'ef-place-code', 'ef-place-activity'])
    assert.equal(s.code.rows[0]!.line, 'repo · agent/work → develop · 2 à frente · sem push · worktree limpo')
    assert.equal(s.code.count, 1)
    assert.match(s.reminder, /^Sobrou: .*ramo não mesclado em develop \(2 à frente\).*sem push.*worktree aberto em /)
    await page.locator('.ef-cd-line').click()
    s = await waitEffort(e1, 'row unfolded', x => x.code.rows[0]?.expanded === true)
    assert.deepEqual(s.code.rows[0]!.subjects, ['work 2', 'work 1'])
    assert.match(s.code.rows[0]!.where, /^worktree: /)
    assert.deepEqual(s.code.rows[0]!.actions, ['terminal', 'copy', 'edit', 'remove'])
    await page.screenshot({ path: join(SHOTS, 'code-section.png') })

    // ---- 3. delivered: merged into develop, reload ----
    console.log('step 3')
    git(repo, 'merge', '-q', '--ff-only', 'agent/work')
    await page.locator('.ef-cd-reload').click()
    s = await waitEffort(e1, 'delivered', x => /no develop/.test(x.code.rows[0]?.line ?? ''))
    assert.equal(s.reminder, '', 'nothing is left: no reminder')
    await showWorkbench()
    await page.waitForFunction(i => document.querySelector(`.ef-card[data-effort="${i}"] .ef-code-mark`) === null, e1)

    // ---- 4. refused in place; taking the repository out ----
    console.log('step 4')
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    await page.locator('.ef-cd-add').click()
    // choosing the folder fills the branch it is on (editable); a folder that is no repository leaves it empty, with no error
    await page.locator('.ef-cd-form [data-field="folder"]').fill(wt)
    await page.locator('.ef-cd-form [data-field="folder"]').dispatchEvent('change')
    await page.waitForFunction(() => (document.querySelector('.ef-cd-form [data-field="branch"]') as HTMLInputElement | null)?.value === 'agent/work')
    await page.locator('.ef-cd-form [data-field="branch"]').fill('')
    await page.locator('.ef-cd-form [data-field="folder"]').fill(nogit)
    await page.locator('.ef-cd-form [data-field="folder"]').dispatchEvent('change')
    await page.waitForTimeout(500)
    assert.equal(await page.locator('.ef-cd-form [data-field="branch"]').inputValue(), '', 'no repository: no suggestion')
    assert.equal(await page.locator('.ef-cd-form .ef-err').isHidden(), true, 'and no error')
    await page.locator('.ef-cd-form [data-field="branch"]').fill('x')
    await page.locator('.ef-cd-form button[type="submit"]').click()
    await page.waitForFunction(() => (document.querySelector('.ef-cd-form .ef-err') as HTMLElement | null)?.hidden === false)
    assert.match(await page.locator('.ef-cd-form .ef-err').innerText(), /não é uma pasta de repositório git/)
    s = await waitEffort(e1, 'form still open', x => x.code.adding)
    assert.equal(s.code.count, 1, 'the refusal added nothing')
    await page.locator('.ef-cd-form button', { hasText: 'Cancelar' }).click()
    await page.locator('.ef-cd-act[data-act="remove"]').click()
    s = await waitEffort(e1, 'repository taken out', x => x.code.count === 0 && x.code.empty === 'sem código ligado')
    assert.equal(s.code.rows.length, 0)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
    await removeHome(base)
  }
})
