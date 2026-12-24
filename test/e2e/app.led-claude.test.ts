// E2E of working with Claude Code in the hands of one of the person's agents (issue #78, marco 7). Hidden app with its own home, pipe,
// tetherd, user folder and PATH; the hands is a fake (test/unit/fixtures/fake-hands.mjs) that opens no claude, and the "claude" on
// the PATH is an empty file, only looked for. The account is already in. The page to install Claude Code is recorded, never opened.
//   1. Claude Code missing: what is said and "Como instalar"; 2. by mouse: the two ways, "Não permitir", Esc; 3. "Permitir nesta
//   sessão": the exact line the hands got; 4. closed and reopened: the same agent and conversation; 5. "Duplicar": the same agent
//   with no license; 6. by keyboard alone; 7. in a narrow pane; 8. a derived agent with a conductor, made and edited signed out.
// A PNG per step in EVIDENCE_DIR (default C:/atrium/.tmp/issue-78/fotos-m7), window 1280x800.
// Run alone: node --test test/e2e/app.led-claude.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { pidAlive, removeHome, sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { AGENTS, list, ORG, signOut, type Step } from '../unit/fixtures/fake-hands-plan.ts'
import { killElectron } from './electron.ts'

type Snap = { query: string; highlight: string | undefined; focused: boolean }
type Hooks = {
  slots(): SlotState[]
  text(id: string): string
  panelIds(): string[]
  activate(id: string): void
  activeId(): string | undefined
  profiles(): { id: string; agent: string }[]
  connection(): { connected: boolean; pid?: number } | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  empties(): (Snap & { id: string })[]
  empty(id: string): (Snap & { id: string }) | undefined
  chooser(): Snap | undefined
  openProfiles(id?: string): void
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const FAKE_HANDS = join(root, 'test', 'unit', 'fixtures', 'fake-hands.mjs')
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-78/fotos-m7'
/** How long the hidden window may go without drawing; Playwright's waits need frames too. */
const STALL_MS = 45_000
const LICENSE = '--allowedTools=mcp__tether'
const CLAUDE = process.platform === 'win32' ? 'claude.exe' : 'claude'
const talk = (id: string): string => `account:talk:${id}`
const code = (id: string): string => `account:code:${id}`

const until = async (what: string, cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(100) }
}

/** `bin` leads a PATH with no folder that has a claude; `user` is the person's folder, so the real one's ~/.local/bin is out of sight. */
async function launch(home: string, pipe: string, plan: string, bin: string, user: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k.toUpperCase() !== 'PATH' && !/^(?:ELECTRON_|CLAUDE|TETHER_|HANDS_|FAKE_HANDS)/i.test(k)) env[k] = v
  delete env.NODE_TEST_CONTEXT
  const path = Object.entries(process.env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? ''
  env.PATH = [bin, ...path.split(delimiter).filter(d => d && !['claude', 'claude.exe', 'claude.cmd'].some(n => existsSync(join(d, n))))].join(delimiter)
  env.USERPROFILE = user
  env.HOME = user
  env.APPDATA = join(user, 'AppData', 'Roaming')
  env.LOCALAPPDATA = join(user, 'AppData', 'Local')
  mkdirSync(env.APPDATA, { recursive: true })
  mkdirSync(env.LOCALAPPDATA, { recursive: true })
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_PANEL_HOST = '0'
  env.TETHER_HANDS_CMD = `"${process.execPath}" "${FAKE_HANDS}"`
  env.FAKE_HANDS_PLAN = plan
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(STALL_MS)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 60_000 })
    await app.evaluate(({ BrowserWindow, shell }) => {
      const g = globalThis as { __external?: string[] }
      g.__external = []
      shell.openExternal = async (url: string) => { g.__external!.push(url) }
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800)
    })
    return { app, page }
  } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
}

test('Claude Code conducted by an agent: asked, refused, allowed, reopened, duplicated, missing, and in a derived agent', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-led-claude-work-'))
  const bin = join(work, 'bin')
  mkdirSync(bin)
  const planFile = join(work, 'plan.json')
  const steps: Record<string, Step> = { agents: list(), logout: signOut }
  writeFileSync(planFile, JSON.stringify(steps))
  type Ran = { pid: number; args: string[]; cwd: string }
  const ran = (): Ran[] => (existsSync(`${planFile}.log`) ? readFileSync(`${planFile}.log`, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Ran) : [])
  /** Each Claude Code the hands was asked for, in order. */
  const launches = (): Ran[] => ran().filter(r => r.args.includes('launch'))
  // The hands is on and the account is in from the start: signing in is app.your-agents.test.ts.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['hands'], disabled: ['browser', 'computer'] } }))
  mkdirSync(join(home, 'hands'), { recursive: true })
  writeFileSync(join(home, 'hands', 'account.json'), JSON.stringify({ v: 1, address: ORG }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, uniquePipe(home), planFile, bin, join(work, 'user')))
    const running = app
    /**
     * Two frames went by: what the page left for the next one is done. The hidden window of a loaded machine may go many seconds
     * without a frame and then carry on by itself (measured: 11 s, before the chooser was even opened): it is waited for, and said.
     */
    const frames = async (): Promise<void> => {
      const ms = await page.evaluate(limit => new Promise<number>((done, fail) => {
        const g = globalThis as any
        const from = Date.now()
        const late = setTimeout(() => { fail(new Error(`the hidden window drew no frame in ${limit / 1000} s`)) }, limit)
        g.requestAnimationFrame(() => { g.requestAnimationFrame(() => { clearTimeout(late); done(Date.now() - from) }) })
      }), STALL_MS)
      if (ms > 2000) console.log(`the hidden window went ${ms} ms without drawing`)
    }
    /** Whether the middle of `at` is on screen with nothing over it, and where. */
    const seenAt = (at: Locator): Promise<{ x: number; y: number; seen: boolean }> => at.evaluate(e => {
      const el = e as any
      const r = el.getBoundingClientRect()
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      const top = el.ownerDocument.elementFromPoint(x, y)
      return { x, y, seen: top !== null && el.contains(top) }
    })
    const bring = async (at: Locator): Promise<void> => { await frames(); await at.evaluate(e => { (e as any).scrollIntoView({ block: 'center' }) }) }
    /** A real click in the middle of `at`, once, where it is. */
    const click = async (at: Locator): Promise<void> => {
      await at.waitFor()
      await bring(at)
      const p = await seenAt(at)
      assert.ok(p.seen, `${String(at)} can be clicked`)
      await page.mouse.click(p.x, p.y)
    }
    /** The picture of a step, with what it is about in view. */
    const shot = async (name: string, about: Locator): Promise<void> => {
      await bring(about)
      const b64 = await running.evaluate(async ({ BrowserWindow }) => {
        const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
        return (img.getSize().width > 1280 ? img.resize({ width: 1280, quality: 'best' }) : img).toPNG().toString('base64')
      })
      writeFileSync(join(EVIDENCE, `${name}.png`), Buffer.from(b64, 'base64'))
      assert.ok((await seenAt(about)).seen, `${name}.png shows ${String(about)}`)
    }
    const daemonPid = async (): Promise<number | undefined> => (await page.evaluate(() => window.__tether.connection()))?.pid
    const slots = (): Promise<SlotState[]> => page.evaluate(() => window.__tether.slots())
    const panels = (): Promise<string[]> => page.evaluate(() => window.__tether.panelIds())
    const firstDaemon = await daemonPid()
    assert.ok(firstDaemon, 'the app has a tetherd')
    daemons.push(await claim(firstDaemon, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await until('the profiles are known', async () => (await page.evaluate(() => window.__tether.profiles())).length > 0)

    const [sara, bento] = [AGENTS[0]!, AGENTS[1]!]
    const box = page.locator('#dlg-new')
    const row = (id: string, at: Locator = box): Locator => at.locator(`.ch-item[data-id="${id}"]`)
    const way = (id: string, at: Locator = box): Locator => at.locator(`.ch-way[data-way="${id}"]`)
    const button = (name: string, at: Locator = box): Locator => at.locator('.ch-acct button', { hasText: name })
    const inPanel = (at: Locator = box): Locator => at.locator('.ch-acct')
    const focusedText = (): Promise<string> => page.evaluate(() => String((globalThis as any).document.activeElement?.textContent ?? ''))
    const open = async (): Promise<void> => {
      await click(page.locator('#btn-new'))
      await page.waitForSelector('#dlg-new[open]')
      await row(talk(sara.id)).waitFor()
      await box.locator('.ch-path-input').fill(work)
    }
    const isOpen = (): Promise<boolean> => box.evaluate(d => (d as unknown as { open: boolean }).open)
    /** Esc until the box is closed: a panel in the list's place goes back to the list first. */
    const close = async (): Promise<void> => {
      for (let i = 0; i < 4 && await isOpen(); i++) { await page.keyboard.press('Escape'); await sleep(150) }
      assert.equal(await isOpen(), false, 'Esc closed the box')
    }
    const terminalOf = (id: string): Locator => page.locator(`.panel[data-slot-id="${id}"] .panel-term`)
    /** The new tab of Claude Code with `agent`, and what the hands got: the args before claude's, and claude's own without its settings and session. */
    const working = async (agent: (typeof AGENTS)[number], before: string[], count: number): Promise<{ id: string; ran: Ran; own: string[] }> => {
      const fresh = async (): Promise<string | undefined> => (await panels()).find(x => !before.includes(x) && !x.startsWith('empty'))
      await until(`a tab for ${agent.name}`, async () => (await fresh()) !== undefined)
      const id = (await fresh())!
      const slot = (await slots()).find(s => s.slotId === id)
      assert.deepEqual([slot?.kind, slot?.name, slot?.cwd], ['led-claude', agent.name, work])
      return { id, ...(await lineOf(agent, id, count)) }
    }
    const lineOf = async (agent: (typeof AGENTS)[number], id: string, count: number): Promise<{ ran: Ran; own: string[] }> => {
      await until(`launch number ${count}`, () => launches().length === count)
      const last = launches().at(-1)!
      const at = last.args.indexOf('--')
      assert.deepEqual(last.args.slice(0, at + 1), ['-H', ORG, '-a', agent.id, 'launch', 'claude', '--'])
      const own = last.args.slice(at + 1)
      // What the tether always gives, after `--`: its skills, then the settings with its hooks.
      assert.deepEqual(own.slice(0, 4), ['--plugin-dir', join(home, 'skills', 'claude', 'tether'), '--settings', join(home, 'led-claude-settings.json')])
      await until('it is on screen', async () => (await page.evaluate(x => window.__tether.text(x), id)).includes('HANDS-FAKE CLAUDE'))
      return { ran: last, own: own.slice(4) }
    }
    const licensed = (args: string[]): string[] => args.filter(a => /allowed-?tools/i.test(a))

    // ---- 1. Claude Code is not on this machine ----
    await open()
    assert.equal(await box.locator('.ch-way').count(), 0, 'no agent is highlighted: no way shows')
    await click(row(talk(sara.id)))
    await way(code(sara.id)).waitFor()
    assert.match(await way(talk(sara.id)).innerText(), /^Conversar/)
    assert.match(await way(code(sara.id)).innerText(), /^Trabalhar com o Claude Code/)
    assert.equal(await way(talk(sara.id)).getAttribute('aria-selected'), 'true', 'talking is the first')
    await shot('1a-dois-jeitos', row(talk(sara.id)))
    await click(way(code(sara.id)))
    await inPanel().waitFor()
    assert.match(await inPanel().innerText(), /O Claude Code não está nesta máquina[\s\S]*Você ainda pode conversar com Sara/)
    await shot('1b-sem-claude-code', inPanel())
    await click(button('Como instalar'))
    await until('the page to install it', async () => (await running.evaluate(() => (globalThis as { __external?: string[] }).__external!.length)) === 1)
    assert.deepEqual(await running.evaluate(() => (globalThis as { __external?: string[] }).__external), ['https://code.claude.com/docs/en/setup'])
    await click(button('Voltar'))
    await row(talk(sara.id)).waitFor()
    await close()
    assert.equal(launches().length, 0)

    // ---- 2. there it is: asked, and refused by the button and by Esc ----
    writeFileSync(join(bin, CLAUDE), '', { mode: 0o755 })
    const atFirst = await panels()
    await open()
    await click(row(talk(sara.id)))
    await click(way(code(sara.id)))
    await button('Permitir nesta sessão').waitFor()
    assert.match(await inPanel().innerText(), /Sara quer usar o Claude Code nesta sessão\.[\s\S]*Sara vai comandar as suas guias do tether sem perguntar a cada vez\. Para mexer em arquivos e rodar comandos, o Claude Code ainda pede licença\./)
    await until('the first button has the keyboard', async () => (await focusedText()) === 'Permitir nesta sessão')
    await shot('2-licenca', inPanel())
    await click(button('Não permitir'))
    await row(talk(sara.id)).waitFor()
    assert.equal(await inPanel().count(), 0)
    await click(way(code(sara.id)))
    await button('Permitir nesta sessão').waitFor()
    await page.keyboard.press('Escape')
    await row(talk(sara.id)).waitFor()
    assert.equal(await isOpen(), true, 'Esc goes back to the list, not out of the box')
    assert.deepEqual([await panels(), launches().length], [atFirst, 0], 'nothing opened')

    // ---- 3. allowed: the exact line ----
    await click(way(code(sara.id)))
    await click(button('Permitir nesta sessão'))
    const first = await working(sara, atFirst, 1)
    assert.equal(first.own[0], '--session-id')
    const session = first.own[1]!
    assert.deepEqual(licensed(first.ran.args), [LICENSE], 'one license, of the tether\'s tools alone')
    assert.ok(await page.locator('.dv-tab', { hasText: 'Sara' }).count() >= 1, 'the tab has the name of the agent')
    await shot('3-trabalhando', terminalOf(first.id))

    // ---- 4. closed and reopened: the same agent, in the same conversation ----
    await until('the session is known', async () => (await slots()).find(s => s.slotId === first.id)?.binding?.sessionId === session)
    await page.evaluate(id => window.tether.request({ t: 'stop', slotId: id }), first.id)
    await until('it ended', async () => (await slots()).find(s => s.slotId === first.id)?.pid === undefined && !pidAlive(first.ran.pid))
    await page.evaluate(id => window.tether.request({ t: 'start', slotId: id }), first.id)
    const again = await lineOf(sara, first.id, 2)
    assert.deepEqual(again.own.slice(0, 2), ['--resume', session])
    await shot('4-reaberta', terminalOf(first.id))

    // ---- 5. "Duplicar": the same agent, and no license ----
    let before = await panels()
    for (let i = 0; i < 4 && (await page.evaluate(() => window.__tether.activeId())) !== first.id; i++) { await page.evaluate(id => { window.__tether.activate(id) }, first.id); await sleep(300) }
    assert.equal(await page.evaluate(() => window.__tether.runCommand('pane.duplicate.pane.right')), 'ran')
    const copy = await working(sara, before, 3)
    assert.deepEqual(licensed(copy.ran.args), [], 'the license is of the first session')
    assert.notEqual(copy.own[1], session, 'a conversation of its own')
    await shot('5-duplicada', terminalOf(copy.id))

    // ---- 6. by the keyboard alone ----
    await click(terminalOf(copy.id)) // only to put the keyboard in the window
    before = await panels()
    await page.keyboard.press('Control+N')
    await until('an empty tab with the keyboard in the search', async () => (await page.evaluate(() => window.__tether.empties()))[0]?.focused === true)
    const emptyId = (await page.evaluate(() => window.__tether.empties()))[0]!.id
    const pane = page.locator(`.empty-panel[data-empty-id="${emptyId}"]`)
    const highlighted = async (): Promise<string | undefined> => (await page.evaluate(id => window.__tether.empty(id), emptyId))?.highlight
    await row(talk(bento.id), pane).waitFor()
    await page.keyboard.type('bento')
    await until('the agent is the highlight', async () => (await highlighted()) === talk(bento.id))
    await page.keyboard.press('ArrowRight')
    await until('the second way is the one in use', async () => (await way(code(bento.id), pane).getAttribute('aria-selected')) === 'true')
    await shot('6a-teclado-jeito', row(talk(bento.id), pane))
    await page.keyboard.press('Enter')
    await button('Permitir nesta sessão', pane).waitFor()
    await until('the first button has the keyboard', async () => (await focusedText()) === 'Permitir nesta sessão')
    await page.keyboard.press('Tab')
    assert.equal(await focusedText(), 'Não permitir')
    await page.keyboard.press('Enter')
    await until('back in the search', async () => (await page.evaluate(id => window.__tether.empty(id), emptyId))?.focused === true && await inPanel(pane).count() === 0)
    // The other way in: the words of the way with the name.
    await page.keyboard.press('Control+A')
    await page.keyboard.type('claude code bento')
    await until('the search finds the way', async () => (await highlighted()) === code(bento.id))
    await shot('6b-teclado-busca', row(code(bento.id), pane))
    await page.keyboard.press('Enter')
    await until('the license has the keyboard', async () => (await focusedText()) === 'Permitir nesta sessão')
    await page.keyboard.press('Enter')
    const byKeys = await working(bento, [...before, emptyId], 4)
    assert.deepEqual(licensed(byKeys.ran.args), [LICENSE])
    await shot('6c-teclado-trabalhando', terminalOf(byKeys.id))

    // ---- 7. a narrow pane ----
    await page.evaluate(id => { window.__tether.activate(id) }, byKeys.id)
    let last = pane
    let width = Infinity
    for (let i = 0; i < 4 && width > 420; i++) {
      const had = (await page.evaluate(() => window.__tether.empties())).map(e => e.id)
      const fresh = async (): Promise<string | undefined> => (await page.evaluate(() => window.__tether.empties())).find(e => !had.includes(e.id))?.id
      assert.equal(await page.evaluate(() => window.__tether.runCommand('pane.split-empty.pane.right')), 'ran')
      await until('an empty pane beside', async () => (await fresh()) !== undefined)
      last = page.locator(`.empty-panel[data-empty-id="${await fresh()}"]`)
      await sleep(300)
      width = (await last.boundingBox())!.width
    }
    assert.ok(width <= 420, `narrow enough: ${width}px`)
    await click(row(talk(bento.id), last))
    await way(code(bento.id), last).waitFor()
    await shot('7a-estreita', way(code(bento.id), last))
    const over = (at: Locator): Promise<number> => at.evaluate(e => { const l = e as unknown as { scrollWidth: number; clientWidth: number }; return l.scrollWidth - l.clientWidth })
    assert.ok(await over(last.locator('.ch-list')) <= 1, 'nothing leaves the narrow list by the side')
    for (const w of [way(talk(bento.id), last), way(code(bento.id), last)]) assert.ok(await over(w) <= 1, 'the text of the way is whole')
    await click(way(code(bento.id), last))
    await button('Permitir nesta sessão', last).waitFor()
    assert.ok(await over(inPanel(last)) <= 1, 'nor the license')
    await shot('7b-estreita-licenca', inPanel(last))
    await click(button('Não permitir', last))

    // ---- 8. a derived agent with a conductor ----
    const agentsFile = join(home, 'agents.json')
    const savedAgent = (): { conductor?: unknown; command?: string; name: string } | undefined => (existsSync(agentsFile) ? (JSON.parse(readFileSync(agentsFile, 'utf8')) as { agents: { name: string; command?: string; conductor?: unknown }[] }).agents[0] : undefined)
    const form = page.locator('#form-derived')
    const conductor = { address: ORG, agentId: sara.id, agentName: sara.name }
    await page.evaluate(() => { window.__tether.openProfiles() })
    await click(page.locator('#dlg-profiles .derive-link'))
    await form.locator('input[name="name"]').fill('Sara no projeto')
    assert.equal(await form.locator('input[name="conductor"][value="self"]').isChecked(), true, 'Claude Code itself is the default')
    assert.equal(await form.locator('#derived-command-field').isVisible(), true)
    await shot('8a-derivado-proprio', form.locator('#derived-conductor'))
    await click(form.locator('.derived-way', { hasText: 'Um dos seus agentes' }))
    assert.deepEqual([await form.locator('#derived-command-field').isVisible(), await form.locator('#derived-config-field').isVisible()], [false, false])
    await click(form.locator('.derived-conductor-pick .tsel'))
    await click(page.locator('#ctx-menu').getByText(sara.name, { exact: true }))
    await shot('8b-derivado-com-a-sara', form.locator('#derived-conductor'))
    await click(form.locator('#btn-derived-save'))
    await until('the agent is saved', () => savedAgent() !== undefined)
    assert.deepEqual([savedAgent()!.name, savedAgent()!.conductor, savedAgent()!.command], ['Sara no projeto', conductor, ''])
    // Signed out: it still says who conducts, and gives it back as it was.
    await page.evaluate(() => (window as unknown as { tether: { signOutHands(): Promise<unknown> } }).tether.signOutHands())
    await click(page.locator('#profiles-list .group-agent', { hasText: 'Sara no projeto' }))
    assert.equal((await form.locator('.derived-conductor-pick .tsel-t').innerText()).trim(), sara.name)
    await form.getByText('entre na sua conta em Nova guia').waitFor()
    await shot('8c-derivado-fora-da-conta', form.locator('#derived-conductor'))
    await form.locator('input[name="name"]').fill('Sara na obra')
    await click(form.locator('#btn-derived-save'))
    await until('the change is saved', () => savedAgent()?.name === 'Sara na obra')
    assert.deepEqual(savedAgent()!.conductor, conductor)
    // Alone it says nothing of who conducts: it is in no list.
    assert.equal(await page.locator('#dlg-profiles input[name="agent"][value="led-claude"]').count(), 0)
    assert.ok(!(await page.locator('#profiles-list .group-agent').allInnerTexts()).some(t => t.trim() === 'Claude Code'))
  } catch (e) {
    console.error('led-claude e2e failed:', (e as Error).stack)
    try { console.error(`--- tetherd.log\n${readFileSync(join(home, 'tetherd.log'), 'utf8').slice(-2500)}`) } catch { /* no log */ }
    throw e
  } finally {
    // Raced: an app that no longer answers must not keep the clean-up waiting.
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    await until('every fake hands to end', () => ran().every(r => !pidAlive(r.pid)), 10_000).catch(e => console.error((e as Error).message))
    await removeHome(home)
    await removeHome(work)
  }
})
