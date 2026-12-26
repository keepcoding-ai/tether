// E2E of the background commands on a guia's tab: the dot, "17/21", how each one ended, and the tooltip's lines. A tetherd in
// this process on a private home and pipe with the real for-agents daemon side, fake `claude` agents (no LLM; a script written
// into the home) and the real app, hidden window at twice the scale. The whole chain is the real one: the hook
// (src/report/claude-hook.mjs) is run with Claude's JSON on stdin and writes the markers, the agent itself runs
// `tether agents declare` with the key of its own launch, and the daemon's clock counts the output file. Only the output file
// is written by the test (it stands for the command).
// Three guias matter: "ana" (in front, no command), "bia" (behind, running commands) and "caio" (behind, commands that end).
//   1. running, not declared: a quiet dot, no number; the tooltip has the title and "rodando desde";
//   2. 21 steps declared and 17 marks in the output: "17/21" with nobody asking; the output grows, "18/21";
//   3. pointer on the tab: title, "passo 18 de 21" and "sinal há …"; with 7 commands, 5 lines and "e mais 2";
//   4. keyboard focus on the tab: the tooltip brings the sign too;
//   5. each end (well, failed with its code, stopped, unknown): a mark on the tab that is not in front, gone once seen;
//   6. neither the path of an output nor a command line in any text of the window, nor in the state that reaches it;
//   7. the tab with a mark keeps the height, grows at most by the mark's box and the row's gap (never shrinks), the next tab
//      begins where it ends, and nothing moves while the steps count ("9/21", "17/21", "18/21").
// The tooltip is a native `title`: a capture can not show it, so it is read from the attribute and printed in the log.
// Nothing stops at the first difference (nor at a step that fails): everything is listed at the end. The one exception is a
// window that is visible or focused: the test fails at once.
// Screenshots go to TETHER_SHOT_DIR (default test/e2e/artifacts): tab-work-*.png, the strip enlarged, dark and light.
// Run alone: node --test --test-force-exit test/e2e/app.tab-work.test.ts   (TETHER_WORK_NOBUILD=1 keeps the built app/dist)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, sleep, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { Problems, saveStack, stripPieces } from './tab-gallery-kit.ts'

type Hooks = {
  panelIds(): string[]
  groupOf(id: string): string | undefined
  openSlot(id: string): void
  slots(): SlotState[]
}
declare const window: { __tether: Hooks; innerWidth: number; innerHeight: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const CLI = join(root, 'bin', 'tether.mjs')
const HOOK = join(root, 'src', 'report', 'claude-hook.mjs')
const SHOTS = process.env.TETHER_SHOT_DIR ?? join(root, 'test', 'e2e', 'artifacts')
const SCHEMES = ['dark', 'light'] as const
const SCHEME_NAME = { dark: 'escuro', light: 'claro' } as const
/** A word that exists only in the command lines: where it shows, a command line leaked. */
const LEAK_WORD = 'zarabatana'
const COMMAND = `./rodar-tudo.sh --alvo ${LEAK_WORD}`
const TOTAL = 21
/** How much a tab or a neighbour may move, in CSS px. */
const SLACK = 1

/** The fake agent: prints READY and runs, with its own environment (the slot's key never leaves it), the CLI calls it is told. */
const AGENT = `
const fs = require('node:fs')
const { execFile } = require('node:child_process')
process.stdout.write('READY\\r\\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdin.on('data', () => {})
let done = 0
setInterval(() => {
  let text = ''
  try { text = fs.readFileSync(process.env.CMD_FILE, 'utf8') } catch { return }
  const lines = text.split('\\n').slice(0, -1)
  for (; done < lines.length; done++) {
    const { id, argv } = JSON.parse(lines[done])
    if (argv[0] === 'exit') process.exit(0)
    execFile(process.execPath, [process.env.CLI, ...argv], { windowsHide: true, encoding: 'utf8', timeout: 30000 },
      (err, stdout, stderr) => fs.appendFileSync(process.env.OUT_FILE, JSON.stringify({ id, code: err ? 1 : 0, stdout, stderr }) + '\\n'))
  }
}, 100)
`

/** What a tab says of its commands now. */
interface Shown { state?: string; steps?: string; markTitle: string; tabTitle: string }
interface Box { left: number; width: number; height: number; nextLeft: number | undefined }

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  // Drawn in memory, never shown: the owner of this machine must not see a window nor lose the focus.
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_E2E_SCALE = '2'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  app.context().on('dialog', () => {})
  try {
    await assertHidden(app)
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
    page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await assertHidden(app)
    return { app, page }
  } catch (e) {
    await killElectron(app, root).catch(() => {})
    throw e
  }
}

async function assertHidden(app: ElectronApplication): Promise<void> {
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ visible: w.isVisible(), focused: w.isFocused() })))
  assert.deepEqual(windows.filter(w => w.visible || w.focused), [], 'no window of the test is visible or focused')
}

const tabSelector = (id: string): string => `.tether-tab[data-slot="${id}"]`

function shown(page: Page, id: string): Promise<Shown> {
  return page.evaluate(sel => {
    const tab = document.querySelector<HTMLElement>(sel)
    if (!tab) throw new Error(`no tab ${sel}`)
    const mark = tab.querySelector<HTMLElement>('.tab-work')
    return { state: mark?.dataset.state, steps: mark?.dataset.steps, markTitle: mark?.title ?? '', tabTitle: tab.title }
  }, tabSelector(id))
}

/** The tab's box and where the next one of its strip begins. */
function box(page: Page, id: string): Promise<Box> {
  return page.evaluate(sel => {
    const dv = document.querySelector(sel)!.closest<HTMLElement>('.dv-tab')!
    const r = dv.getBoundingClientRect()
    const next = dv.nextElementSibling?.getBoundingClientRect()
    return { left: r.left, width: r.width, height: r.height, nextLeft: next?.left }
  }, tabSelector(id))
}

test('a guia tab shows its background commands: the dot, the step and how each one ended', { timeout: 420_000 }, async () => {
  if (process.env.TETHER_WORK_NOBUILD !== '1') {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', windowsHide: true })
    assert.equal(build.status, 0, 'app build failed')
  }
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const pipe = uniquePipe(home)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser'] } }))
  const agentFile = join(home, 'agent.cjs')
  writeFileSync(agentFile, AGENT)
  const tasks = join(home, 'tasks')
  mkdirSync(tasks)
  const testContext = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT

  /** The environment of what this test starts: nothing of the pane or of the Claude session it may be run from. */
  const cleanEnv = (): Record<string, string> => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|TETHER)/i.test(k)) env[k] = v
    return env
  }

  const problems = new Problems()
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const id = input.slot.slotId
      const env = {
        ...cleanEnv(), TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SLOT_ID: id,
        CLI, CMD_FILE: join(home, `cmd-${id}.jsonl`), OUT_FILE: join(home, `out-${id}.jsonl`),
      }
      return { command: process.execPath, args: [agentFile], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []
  const profiles: Profile[] = [{ id: 'claude', name: 'claude', agent: 'claude', args: [], default: true }]
  writeProfiles(home, profiles)
  const entries: ExtensionEntry<TetherDaemon>[] = [{ manifest: forAgents, activate: api => wire(api).disposables }]
  const host = new DaemonExtensionHost({ home, log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  const agents: string[] = []
  try {
    const agent = async (name: string): Promise<string> => {
      // Created without a desk, so that `openSlot` in the window opens each one as a tab of the same strip.
      const id = (await api.slots.create({ kind: 'claude', cwd: home, name })).slotId
      agents.push(id)
      await waitUntil(() => api.slots.get(id)?.status === 'running' && api.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      return id
    }
    const front = await agent('ana')
    const busy = await agent('bia')
    const ending = await agent('caio')
    const last = await agent('duda') // so that "caio" has a neighbour to push

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const electron = app

    // ---------- what the steps do ----------

    const step = async (what: string, run: () => Promise<void>): Promise<void> => {
      console.log(`step: ${what}`)
      try { await run() } catch (e) {
        problems.add(`step failed: ${what}`, (e as Error).stack?.split('\n').filter(l => !l.includes('node:internal')).slice(0, 6).join(' / ') ?? String(e), what)
        await page.screenshot({ path: join(SHOTS, `tab-work-debug-${what.replace(/[^\p{L}\d]+/gu, '-')}.png`), scale: 'css' }).catch(() => {})
        await page.mouse.move(2, 2).catch(() => {})
      }
    }
    const until = async <T>(what: string, read: () => Promise<T>, good: (v: T) => boolean, ms = 20_000): Promise<T> => {
      const end = Date.now() + ms
      for (;;) {
        const v = await read()
        if (good(v)) return v
        if (Date.now() > end) throw new Error(`timeout: ${what}; last seen ${JSON.stringify(v)}`)
        await sleep(100)
      }
    }
    const settle = (): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))))
    /** The person brings a guia to the front with the mouse, which then leaves the strip. */
    const see = async (id: string): Promise<void> => {
      await page.locator(tabSelector(id)).click({ position: { x: 30, y: 8 } })
      await page.waitForSelector(`.dv-tab.dv-active-tab ${tabSelector(id)}`)
      await page.mouse.move(2, 2)
      await settle()
    }
    const pointAt = async (id: string): Promise<void> => {
      const b = await box(page, id)
      const y = await page.locator(tabSelector(id)).boundingBox().then(r => r!.y + r!.height / 2)
      await page.mouse.move(b.left + 30, y)
    }
    const theme = async (scheme: typeof SCHEMES[number]): Promise<void> => {
      await page.click('#btn-theme')
      await page.click(`#ctx-menu li[data-row-id="theme.${scheme}"]`)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await sleep(300)
    }
    const capture = async (name: string): Promise<void> => {
      for (const scheme of SCHEMES) {
        await theme(scheme)
        await page.mouse.move(2, 2)
        await settle()
        await saveStack(electron, await stripPieces(page, front), join(SHOTS, `tab-work-${name}-${SCHEME_NAME[scheme]}.png`))
      }
      await theme('dark')
      await page.mouse.move(2, 2)
    }

    /** Claude's hook, as Claude runs it: its JSON on stdin and the slot in the environment. */
    const hook = (slot: string, name: string, payload: Record<string, unknown>): Promise<void> => new Promise((res, rej) => {
      const child = execFile(process.execPath, [HOOK, name], { env: { ...cleanEnv(), TETHER_HOME: home, TETHER_SLOT_ID: slot }, windowsHide: true, timeout: 30_000 },
        err => (err ? rej(err) : res()))
      child.stdin!.end(JSON.stringify({ session_id: `sess-${slot}`, cwd: home, hook_event_name: name, ...payload }))
    })
    const outputOf = (task: string): string => join(tasks, `${task}.output`)
    const workOf = (slot: string): NonNullable<SlotState['work']> => api.slots.get(slot)?.work ?? []
    const commands: string[] = []
    /** A command sent to the background: the output file and the marker the hook writes for it. */
    const start = async (slot: string, task: string, title: string): Promise<void> => {
      commands.push(task)
      writeFileSync(outputOf(task), '')
      await hook(slot, 'WorkStart', {
        tool_name: 'Bash', tool_input: { command: COMMAND, description: title, run_in_background: true },
        tool_response: { backgroundTaskId: task, backgroundOutputPath: outputOf(task) },
      })
      await waitUntil(() => workOf(slot).some(w => w.id === task && !w.end), 20_000, `the daemon knows of ${task}`)
    }
    let asked = 0
    /** `tether agents declare`, run by the agent itself. */
    const declare = async (slot: string, task: string): Promise<void> => {
      const id = ++asked
      appendFileSync(join(home, `cmd-${slot}.jsonl`), JSON.stringify({ id, argv: ['agents', 'declare', '--total', String(TOTAL), '--mark', 'ok ', '--id', task] }) + '\n')
      const file = join(home, `out-${slot}.jsonl`)
      const read = (): { id: number; code: number; stdout: string; stderr: string } | undefined => (existsSync(file)
        ? readFileSync(file, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l) as { id: number; code: number; stdout: string; stderr: string }).find(a => a.id === id)
        : undefined)
      await waitUntil(() => read() !== undefined, 40_000, `agents declare answered`)
      const answer = read()!
      assert.equal(answer.code, 0, `agents declare: ${answer.stderr}${answer.stdout}`)
      console.log(`declare: ${answer.stdout.trim()}`)
    }
    const print = (task: string, from: number, to: number): void => {
      for (let i = from; i <= to; i++) appendFileSync(outputOf(task), `rodando o passo ${i}\nok ${i}\n`)
    }

    /** No output path and no command line in the window's texts and attributes, nor in the state it holds. */
    const noLeak = async (where: string): Promise<void> => {
      const seen = await page.evaluate(() => {
        const attributes = [...document.querySelectorAll('*')].flatMap(el => [...el.attributes].map(a => a.value))
        return { texts: [document.body.textContent ?? '', ...attributes].join('\n'), state: JSON.stringify(window.__tether.slots()) }
      })
      const forbidden = [LEAK_WORD, 'rodar-tudo', ...commands.map(c => `${c}.output`), tasks, tasks.replaceAll('\\', '/'), JSON.stringify(tasks).slice(1, -1)]
      for (const [what, text] of Object.entries(seen)) {
        for (const piece of forbidden) if (text.includes(piece)) problems.add(`leak in the window's ${what}`, piece, where)
      }
    }

    // ---------- the screen ----------
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1366, 768) })
    await page.waitForFunction(() => Math.abs(window.innerWidth - 1366) <= 1)
    // The offscreen window may not count as focused, and what a guia's end needs to be "seen" is a document with the focus.
    // It is emulated inside the page: no window gets the focus of the machine.
    if (!await page.evaluate(() => document.hasFocus())) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      console.log('focus emulated by CDP')
    }
    assert.equal(await page.evaluate(() => document.hasFocus()), true, 'the page believes it has the focus')
    await assertHidden(app)

    for (const id of [front, busy, ending, last]) {
      await page.waitForFunction(p => window.__tether.slots().some(s => s.slotId === p), id)
      await page.evaluate(p => { window.__tether.openSlot(p) }, id)
      await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
      assert.equal(await page.evaluate(p => window.__tether.groupOf(p), id), await page.evaluate(p => window.__tether.groupOf(p), front), 'the guias share a strip')
    }
    await theme('dark')
    for (const id of [last, ending, busy, front]) await see(id)

    /** The tabs without any command: what they are compared with. */
    const bare = new Map([[busy, await box(page, busy)], [ending, await box(page, ending)]])
    /** The mark's own room: the width of its box plus the column gap of the flex row that holds it. */
    const markRoom = (id: string): Promise<number> => page.evaluate(sel => {
      const mark = document.querySelector<HTMLElement>(`${sel} .tab-work`)
      if (!mark) return 0
      let row = mark.parentElement!
      while (!getComputedStyle(row).display.includes('flex') && row.parentElement) row = row.parentElement
      return mark.getBoundingClientRect().width + (parseFloat(getComputedStyle(row).columnGap) || 0)
    }, tabSelector(id))
    const sameRoom = async (id: string, what: string): Promise<Box> => {
      await settle()
      const a = bare.get(id)!
      const b = await box(page, id)
      const room = await markRoom(id)
      console.log(`box ${what}: without command ${JSON.stringify(a)}, now ${JSON.stringify(b)}, mark and gap ${room}`)
      if (Math.abs(b.height - a.height) > SLACK) problems.add('the tab changed height', `${a.height} -> ${b.height}`, what)
      if (b.width < a.width - SLACK) problems.add('the tab shrank', `${a.width} -> ${b.width}`, what)
      if (b.width > a.width + room + SLACK) problems.add('the tab grew by more than its mark', `${a.width} -> ${b.width}, mark and gap ${room}`, what)
      if (a.nextLeft !== undefined && (b.nextLeft === undefined || Math.abs(b.nextLeft - (b.left + b.width)) > SLACK)) {
        problems.add('the next tab does not begin where this one ends', `${b.left + b.width} -> ${b.nextLeft}`, what)
      }
      return b
    }
    /** Between two counting steps of the same tab nothing moves. */
    const still = (a: Box, b: Box, what: string): void => {
      for (const k of ['left', 'width', 'nextLeft'] as const) {
        if (Math.abs((b[k] ?? NaN) - (a[k] ?? NaN)) > SLACK) problems.add(`the count moved the tab's ${k}`, `${a[k]} -> ${b[k]}`, what)
      }
    }

    // ---------- 1. running, not declared ----------
    await step('ponto', async () => {
      await start(busy, 'bwork1', 'compilar tudo')
      const s = await until('a quiet dot', () => shown(page, busy), v => v.state === 'running')
      assert.equal(s.steps, undefined, 'no number without a declaration')
      assert.equal(await page.locator(`${tabSelector(busy)} .tab-work`).textContent(), '', 'the dot has no text')
      console.log(`tooltip, running: ${JSON.stringify(s.tabTitle)}`)
      for (const title of [s.tabTitle, s.markTitle]) assert.match(title, /compilar tudo · rodando desde \d\dh\d\d/)
      await sameRoom(busy, 'ponto')
      await noLeak('ponto')
      await capture('ponto')
    })

    // ---------- 2. declared: the count comes by itself ----------
    await step('17 de 21', async () => {
      print('bwork1', 1, 9)
      await declare(busy, 'bwork1')
      // Nobody points at the tab nor asks: the clock of the daemon tells the window.
      await until('9/21', () => shown(page, busy), v => v.state === 'steps' && v.steps === '9/21')
      const nine = await sameRoom(busy, '9/21')
      print('bwork1', 10, 17)
      await until('17/21', () => shown(page, busy), v => v.steps === '17/21')
      const seventeen = await sameRoom(busy, '17/21')
      still(nine, seventeen, '9/21 -> 17/21')
      await capture('17-de-21')
      // Read again: the capture changes the theme, and tabs to the left may have grown meanwhile.
      const before = await sameRoom(busy, '17/21')
      print('bwork1', 18, 18)
      await until('18/21', () => shown(page, busy), v => v.steps === '18/21')
      still(before, await sameRoom(busy, '18/21'), '17/21 -> 18/21')
    })

    // ---------- 3. the pointer on the tab ----------
    await step('dica com o ponteiro', async () => {
      await pointAt(busy)
      const s = await until('the sign in the tooltip', () => shown(page, busy), v => v.markTitle.includes('sinal há'))
      console.log(`tooltip, pointer: ${JSON.stringify(s.tabTitle)}`)
      for (const title of [s.tabTitle, s.markTitle]) assert.match(title, /compilar tudo · passo 18 de 21 · sinal há \d+ (s|min)/)
      await noLeak('dica com o ponteiro')
      await page.mouse.move(2, 2)
    })

    // ---------- 4. the keyboard on the tab ----------
    await step('dica com o foco do teclado', async () => {
      await page.mouse.move(2, 2)
      await until('no sign while nobody looks', () => shown(page, busy), v => !v.markTitle.includes('sinal há'))
      const dv = page.locator(`.dv-tab:has(${tabSelector(busy)})`)
      // A tab has tabindex -1, so Tab does not reach it. A real non-modifier key before a programmatic focus gives it
      // :focus-visible (after a mouse click it would not), which is what counts as looking.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press('Tab')
      await dv.focus()
      assert.equal(await dv.evaluate(e => e === document.activeElement && e.matches(':focus-visible')), true, 'the tab has the focus of the keyboard')
      const s = await until('the sign in the tooltip', () => shown(page, busy), v => v.markTitle.includes('sinal há'))
      console.log(`tooltip, keyboard: ${JSON.stringify(s.tabTitle)}`)
      assert.match(s.tabTitle, /passo 18 de 21 · sinal há/)
      await dv.evaluate(e => (e as HTMLElement).blur())
    })

    await step('sete comandos', async () => {
      for (let i = 2; i <= 7; i++) await start(busy, `bwork${i}`, `tarefa ${i}`)
      const s = await until('five lines and the rest counted', () => shown(page, busy), v => v.markTitle.endsWith('\ne mais 2'))
      await pointAt(busy)
      const looked = await shown(page, busy)
      console.log(`tooltip, seven commands: ${JSON.stringify(looked.tabTitle)}`)
      assert.equal(s.markTitle.split('\n').length, 6, `5 lines and "e mais 2": ${s.markTitle}`)
      assert.ok(looked.tabTitle.endsWith(looked.markTitle), 'the tooltip of the tab ends with the same lines')
      assert.equal(looked.steps, '18/21', 'the mark is still the step of the one that is known')
      await noLeak('sete comandos')
      await page.mouse.move(2, 2)
    })

    // ---------- 5. each end, on a tab that is not in front ----------
    const notify = (task: string, status: string, code?: number): string =>
      `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command ${status}${code === undefined ? '' : ` with exit code ${code}`}</summary>\n</task-notification>`
    const stop = (running: string[]): Promise<void> => hook(ending, 'Stop', {
      background_tasks: running.map(id => ({ id, type: 'shell', status: 'running', description: 'fim', command: COMMAND })),
    })
    const ends = [
      { how: 'completed', name: 'bem', line: /acabou bem às \d\dh\d\d/, run: async (t: string) => { await hook(ending, 'UserPromptSubmit', { prompt: notify(t, 'completed', 0) }); await stop([]) } },
      { how: 'failed', name: 'com-falha', line: /acabou com falha \(código 3\) às \d\dh\d\d/, run: async (t: string) => { await hook(ending, 'UserPromptSubmit', { prompt: notify(t, 'failed', 3) }); await stop([]) } },
      { how: 'killed', name: 'parado', line: /acabou parado às \d\dh\d\d/, run: async (t: string) => { await hook(ending, 'SubagentKill', { tool_name: 'TaskStop', tool_input: { task_id: t } }) } },
      // A turn that ends with the command no longer listed, and no notification said how it went.
      { how: 'unknown', name: 'sem-saber', line: /acabou sem saber como às \d\dh\d\d/, run: async () => { await stop([]) } },
    ]
    for (const [i, end] of ends.entries()) {
      await step(`fim ${end.name}`, async () => {
        await see(front)
        const task = `cend${i + 1}`
        const title = `entrega ${i + 1}`
        await start(ending, task, title)
        await until('the dot of the running one', () => shown(page, ending), v => v.state === 'running')
        await end.run(task)
        const s = await until(`the mark of ${end.how}`, () => shown(page, ending), v => v.state === end.how)
        assert.equal(await page.locator(`.dv-tab:not(.dv-active-tab) ${tabSelector(ending)} .tab-work`).count(), 1, 'the mark is on a tab that is not in front')
        console.log(`tooltip, ${end.name}: ${JSON.stringify(s.tabTitle)}`)
        assert.match(s.markTitle.split('\n')[0]!, end.line)
        assert.ok(s.markTitle.startsWith(`${title} · `), s.markTitle)
        await sameRoom(ending, `fim ${end.name}`)
        await noLeak(`fim ${end.name}`)
        await capture(`fim-${end.name}`)
        await see(ending)
        await until('the mark is gone once seen', () => shown(page, ending), v => v.state === undefined)
        await see(front)
        const after = await shown(page, ending)
        assert.equal(after.state, undefined, 'it does not come back when the guia leaves the front')
        assert.match(after.tabTitle, end.line, 'the tooltip still tells how it ended')
      })
    }

    // ---------- 6. the state that reached the window ----------
    await step('estado sem caminho nem comando', async () => {
      const work = await page.evaluate(id => window.__tether.slots().find(s => s.slotId === id)?.work, busy)
      assert.equal(work?.length, 7, 'the commands are in the state of the window, so the search below means something')
      await noLeak('no fim')
    })
    await assertHidden(app)

    assert.equal(problems.size, 0, `${problems.size} problems (listed above)`)
  } finally {
    console.log(`problems: ${problems.size}\n${problems.lines().join('\n')}`)
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    // The fake agents leave by themselves.
    for (const id of agents) appendFileSync(join(home, `cmd-${id}.jsonl`), JSON.stringify({ id: 0, argv: ['exit'] }) + '\n')
    await sleep(500)
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext
    await removeHome(home)
  }
})
