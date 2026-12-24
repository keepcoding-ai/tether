// E2E of "Seus agentes" in the chooser (issue #78), with the hands extension OFF at the start and a shell running. Hidden app with
// its own home, pipe and tetherd; the hands is a fake (test/unit/fixtures/fake-hands.mjs, through TETHER_HANDS_CMD) that opens no
// browser and ends a sign-in only when the test creates a file. The test never presses "Abrir o navegador de novo".
//   1. the chooser offers "Entrar na sua conta"; 2. "Entrar" turns the extension on with no restart (same tetherd, same shell);
//   3. address, code, and the same code after closing and reopening; 4. done: the three agents; 5. search + Enter: a tab with the
//   agent's name and `-H <address> -a <id>`; 6. no answer, no agents, expired; 7. "Sair": the first row again; 8. all by keyboard.
// A PNG per step in EVIDENCE_DIR (default C:/atrium/.tmp/issue-78/fotos), window 1280x800, and the list in a narrow pane.
// Run alone: node --test test/e2e/app.your-agents.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { pidAlive, removeHome, sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { AGENTS, CODE, expired, list, ORG, signIn, signOut, unreachable, type Step } from '../unit/fixtures/fake-hands-plan.ts'
import { killElectron } from './electron.ts'

type Snap = { query: string; highlight: string | undefined; focused: boolean }
type Hooks = {
  slots(): SlotState[]
  text(id: string): string
  panelIds(): string[]
  openSlot(id: string): void
  activate(id: string): void
  activeId(): string | undefined
  profiles(): { id: string; agent: string }[]
  connection(): { connected: boolean; pid?: number } | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  empties(): (Snap & { id: string })[]
  empty(id: string): (Snap & { id: string }) | undefined
  chooser(): Snap | undefined
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const FAKE_HANDS = join(root, 'test', 'unit', 'fixtures', 'fake-hands.mjs')
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-78/fotos'
const SIGN_IN = 'account:sign-in'
const talk = (id: string): string => `account:talk:${id}`

const until = async (what: string, cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(100) }
}

async function launch(home: string, pipe: string, plan: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:ELECTRON_|CLAUDE|TETHER_|HANDS_|FAKE_HANDS)/i.test(k)) env[k] = v
  delete env.NODE_TEST_CONTEXT
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_PANEL_HOST = '0'
  env.TETHER_HANDS_CMD = `"${process.execPath}" "${FAKE_HANDS}"`
  env.FAKE_HANDS_PLAN = plan
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 60_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
    return { app, page }
  } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
}

test('"Seus agentes": turned on by one click, signed in, talked to, and out, by mouse and by keyboard', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-your-agents-work-'))
  const planFile = join(work, 'plan.json')
  const gone = [join(work, 'go-1'), join(work, 'go-2')] as const
  const steps: Record<string, Step> = { login: signIn(gone[0]), logout: signOut, agents: list() }
  /** What the fake answers from now on. */
  const plan = (change: Record<string, Step> = {}): void => { Object.assign(steps, change); writeFileSync(planFile, JSON.stringify(steps)) }
  const ran = (): { pid: number; args: string[] }[] => (existsSync(`${planFile}.log`) ? readFileSync(`${planFile}.log`, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { pid: number; args: string[] }) : [])
  plan()
  // hands is off from the factory; the two others only have servers of their own to start.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser', 'computer'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, uniquePipe(home), planFile))
    const running = app
    // A hidden window draws no frame of its own, and Playwright's click and scroll, and the chooser's own scroll to the highlight,
    // wait for one. A capture makes one: one after the other while this test runs.
    await running.evaluate(({ BrowserWindow }) => {
      const g = globalThis as { __frames?: ReturnType<typeof setInterval> }
      let taking = false
      g.__frames = setInterval(() => {
        const w = BrowserWindow.getAllWindows()[0]
        if (taking || !w || w.isDestroyed()) return
        taking = true
        // One that never ends does not stop the next ones.
        void Promise.race([w.webContents.capturePage().catch(() => {}), new Promise(r => setTimeout(r, 1000))]).then(() => { taking = false })
      }, 50)
    })
    /** Two frames went by: what the page left for the next one is done. */
    const frames = (): Promise<void> => page.evaluate(() => new Promise<void>((done, fail) => {
      const g = globalThis as any
      const late = setTimeout(() => { fail(new Error('the hidden window drew no frame in 5 s')) }, 5000)
      g.requestAnimationFrame(() => { g.requestAnimationFrame(() => { clearTimeout(late); done() }) })
    }))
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
    const firstDaemon = await daemonPid()
    assert.ok(firstDaemon, 'the app has a tetherd')
    daemons.push(await claim(firstDaemon, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await until('the profiles are known', async () => (await page.evaluate(() => window.__tether.profiles())).length > 0)

    // A shell running, whose process has to live through everything.
    const shell = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!.slotId, work)
    await until('the window knows the shell', async () => (await slots()).some(s => s.slotId === shell))
    await page.evaluate(id => { window.__tether.openSlot(id) }, shell)
    const shellPid = async (): Promise<number | undefined> => (await slots()).find(s => s.slotId === shell)?.pid
    await until('the shell runs', async () => (await shellPid()) !== undefined)
    const firstShell = (await shellPid())!
    const sameProcesses = async (when: string): Promise<void> => {
      assert.deepEqual([await daemonPid(), await shellPid()], [firstDaemon, firstShell], `${when}: the same tetherd and the same shell`)
      assert.ok(pidAlive(firstDaemon) && pidAlive(firstShell), `${when}: both alive`)
    }

    const box = page.locator('#dlg-new')
    const row = (id: string, at: Locator = box): Locator => at.locator(`.ch-item[data-id="${id}"]`)
    const open = async (): Promise<void> => { await click(page.locator('#btn-new')); await page.waitForSelector('#dlg-new[open]') }
    /** Esc until the box is closed: the sign-in goes back to the list first. */
    const close = async (): Promise<void> => {
      for (let i = 0; i < 4 && await box.evaluate(d => (d as unknown as { open: boolean }).open); i++) { await page.keyboard.press('Escape'); await sleep(150) }
      assert.equal(await box.evaluate(d => (d as unknown as { open: boolean }).open), false, 'Esc closed the box')
    }
    const agentsShown = async (at: Locator = box): Promise<void> => { for (const a of AGENTS) await row(talk(a.id), at).waitFor() }
    /** The tab of the conversation with `agent`, open and with the arguments it must have. */
    const talking = async (agent: (typeof AGENTS)[number], before: string[]): Promise<string> => {
      await until(`a tab for ${agent.name}`, async () => (await page.evaluate(() => window.__tether.panelIds())).some(id => !before.includes(id) && !id.startsWith('empty')))
      const id = (await page.evaluate(() => window.__tether.panelIds())).find(x => !before.includes(x) && !x.startsWith('empty'))!
      const slot = (await slots()).find(s => s.slotId === id)
      assert.deepEqual([slot?.kind, slot?.name, slot?.cwd], ['hands', agent.name, work])
      await until('the conversation is on screen', async () => (await page.evaluate(x => window.__tether.text(x), id)).includes(`arg: ${agent.id}`))
      const args = (await page.evaluate(x => window.__tether.text(x), id)).split('\n').filter(l => l.startsWith('arg: ')).map(l => l.slice(5).trim())
      const at = args.indexOf('-H')
      assert.deepEqual(args.slice(at, at + 4), ['-H', ORG, '-a', agent.id])
      assert.ok(await page.locator('.dv-tab', { hasText: agent.name }).count() >= 1, 'the tab has the name of the agent')
      return id
    }

    // ---- 1. off: the row to sign in ----
    assert.ok(!(await page.evaluate(() => window.__tether.profiles())).some(p => p.agent === 'hands'), 'the extension starts off')
    await open()
    await row(SIGN_IN).waitFor()
    assert.match(await row(SIGN_IN).innerText(), /Entrar na sua conta[\s\S]*Para usar os agentes da sua organização/)
    // Nothing going on: the list is not drawn again.
    const rest = await box.locator('.ch-list').evaluate(async list => {
      const g = globalThis as any
      let drawn = 0, frames = 0, on = true
      const seen = new g.MutationObserver((m: unknown[]) => { drawn += m.length })
      seen.observe(list, { childList: true, subtree: true })
      const frame = (): void => { frames++; if (on) g.requestAnimationFrame(frame) }
      g.requestAnimationFrame(frame)
      await new Promise(r => setTimeout(r, 1500))
      on = false; seen.disconnect()
      return { drawn, frames, visibility: g.document.visibilityState as string }
    })
    console.log(`at rest: ${JSON.stringify(rest)}`)
    assert.equal(rest.drawn, 0, 'the list rests')
    assert.ok(rest.frames > 0, 'the captures give the hidden window its frames')
    await shot('1-fora-da-conta', row(SIGN_IN))

    // ---- 2. one click turns it on, with nothing restarted ----
    await click(row(SIGN_IN).locator('.ch-act'))
    const address = box.locator('.ch-acct-in')
    await address.waitFor()
    const tall = (await address.boundingBox())!.height
    assert.ok(tall < 48, `the address is a field of one line (${tall}px)`)
    await sameProcesses('after turning on')
    await until('tetherd has its default profile', async () => (await page.evaluate(() => window.__tether.profiles())).some(p => p.agent === 'hands'))
    await shot('2-ligou-sem-reiniciar', address)

    // ---- 3. the address, the code, and the same code after closing ----
    await address.fill(ORG)
    await address.press('Enter')
    const code = box.locator('.ch-acct-code')
    await code.waitFor()
    assert.equal((await code.innerText()).trim(), CODE)
    assert.match(await box.locator('.ch-acct').innerText(), /Confira este código no navegador que abriu[\s\S]*Esperando você confirmar…/)
    await shot('3a-codigo', code)
    await close()
    await open()
    await code.waitFor()
    assert.equal((await code.innerText()).trim(), CODE, 'the same code')
    assert.equal(ran().filter(r => r.args[0] === 'login').length, 1, 'the same sign-in, not another')
    await shot('3b-mesmo-codigo', code)

    // ---- 4. confirmed: the three agents ----
    writeFileSync(gone[0], '')
    await agentsShown()
    assert.equal(await box.locator('.ch-item[data-id^="account:talk:"]').count(), AGENTS.length)
    // What "Entrar" turned on is not offered by its own name: no row, no heading, not even searched. The window has its profile.
    const noHands = async (when: string): Promise<void> => {
      assert.ok((await page.evaluate(() => window.__tether.profiles())).some(p => p.agent === 'hands'), `${when}: the profile is known`)
      assert.equal(await box.locator('.ch-item[data-group="hands"]').count(), 0, `${when}: no row of the hands`)
      assert.ok(!(await box.locator('.ch-sep').allInnerTexts()).some(t => t.trim().toLowerCase() === 'hands'), `${when}: no heading of the hands`)
    }
    await noHands('signed in')
    await box.locator('.ch-q').fill('hands')
    await until('the search', async () => (await page.evaluate(() => window.__tether.chooser()))?.query === 'hands')
    await noHands('searched')
    await box.locator('.ch-q').fill('')
    await until('the whole list again', async () => (await page.evaluate(() => window.__tether.chooser()))?.query === '')
    await agentsShown()
    const foot = box.locator('.ch-acct-foot')
    assert.match(await foot.innerText(), /agentes\.exemplo\.com[\s\S]*Trocar de conta[\s\S]*Sair/)
    await shot('4-tres-agentes', row(talk(AGENTS[1]!.id)))

    // ---- 5. by the name, and Enter ----
    const bento = AGENTS[1]!
    await box.locator('.ch-path-input').fill(work)
    await box.locator('.ch-q').fill('bento')
    await until('the agent is the highlight', async () => (await page.evaluate(() => window.__tether.chooser()))?.highlight === talk(bento.id))
    await shot('5a-busca', row(talk(bento.id)))
    let before = await page.evaluate(() => window.__tether.panelIds())
    await box.locator('.ch-q').press('Enter')
    const conversationOf = (id: string): Locator => page.locator(`.panel[data-slot-id="${id}"] .panel-term`)
    const withBento = await talking(bento, before)
    await sameProcesses('after the conversation')
    await shot('5b-conversa', conversationOf(withBento))

    // ---- 6. no answer (the last list stays), no agents, expired ----
    plan({ agents: unreachable })
    await open()
    await row('account:retry').waitFor()
    assert.match(await row('account:retry').innerText(), /Não consegui falar com a sua organização[\s\S]*agentes\.exemplo\.com não respondeu/)
    await agentsShown()
    await shot('6a-sem-resposta', row('account:retry'))
    plan({ agents: list([]) })
    await click(row('account:retry').locator('.ch-act'))
    const none = box.getByText('Nenhum agente nesta conta.')
    await none.waitFor()
    await box.getByText('Buscando os seus agentes…').waitFor({ state: 'detached' })
    await shot('6b-nenhum-agente', none)
    await close()
    plan({ agents: expired })
    await open()
    await box.getByText('A sua entrada venceu', { exact: true }).waitFor()
    assert.equal((await row(SIGN_IN).locator('.ch-act').innerText()).trim(), 'Entrar')
    await shot('6c-entrada-vencida', row(SIGN_IN))

    // ---- 7. out: back to the first row ----
    await click(foot.getByText('Sair', { exact: true }))
    await box.getByText('Entrar na sua conta', { exact: true }).waitFor()
    assert.equal(await foot.count(), 0)
    assert.equal(ran().filter(r => r.args[0] === 'logout').length, 1)
    await noHands('signed out')
    await shot('7-saiu', row(SIGN_IN))
    await close()

    // ---- 8. by the keyboard alone, from the shell ----
    plan({ agents: list(), login: signIn(gone[1]) })
    const sara = AGENTS[0]!
    for (let i = 0; i < 4 && (await page.evaluate(() => window.__tether.activeId())) !== shell; i++) { await page.evaluate(id => { window.__tether.activate(id) }, shell); await sleep(300) }
    await click(conversationOf(shell)) // only to put the keyboard in the shell
    before = await page.evaluate(() => window.__tether.panelIds())
    await page.keyboard.press('Control+N')
    await until('an empty tab with the keyboard in the search', async () => (await page.evaluate(() => window.__tether.empties()))[0]?.focused === true)
    const emptyId = (await page.evaluate(() => window.__tether.empties()))[0]!.id
    const pane = page.locator(`.empty-panel[data-empty-id="${emptyId}"]`)
    const highlighted = async (): Promise<string | undefined> => (await page.evaluate(id => window.__tether.empty(id), emptyId))?.highlight
    await page.keyboard.type('entrar na sua')
    await row(SIGN_IN, pane).waitFor()
    for (let i = 0; i < 15 && (await highlighted()) !== SIGN_IN; i++) await page.keyboard.press('ArrowDown')
    assert.equal(await highlighted(), SIGN_IN, 'the arrows reach the row')
    await shot('8a-teclado-linha', row(SIGN_IN, pane))
    await page.keyboard.press('Enter')
    await pane.locator('.ch-acct-in').waitFor()
    await until('the keyboard is in the address', () => pane.locator('.ch-acct-in').evaluate(e => (e as unknown as { matches(s: string): boolean }).matches(':focus')))
    await page.keyboard.press('Control+A')
    await page.keyboard.type(ORG)
    await page.keyboard.press('Enter')
    await pane.locator('.ch-acct-code').waitFor()
    await shot('8b-teclado-codigo', pane.locator('.ch-acct-code'))
    writeFileSync(gone[1], '')
    await agentsShown(pane)
    await until('the keyboard is back in the search', async () => (await page.evaluate(id => window.__tether.empty(id), emptyId))?.focused === true)
    await until('the first agent is the highlight', async () => (await highlighted()) === talk(sara.id))
    await shot('8c-teclado-agentes', row(talk(AGENTS[1]!.id), pane))
    await page.keyboard.press('Enter')
    const conversation = await talking(sara, [...before, emptyId])
    await sameProcesses('at the end')
    await shot('8d-teclado-conversa', conversationOf(conversation))

    // ---- the list in a narrow pane ----
    await page.evaluate(id => { window.__tether.activate(id) }, conversation)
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
    await agentsShown(last)
    await shot('9-lista-estreita', row(talk(AGENTS[1]!.id), last))
    const over = await last.locator('.ch-list').evaluate(e => { const l = e as unknown as { scrollWidth: number; clientWidth: number }; return l.scrollWidth - l.clientWidth })
    assert.ok(over <= 1, `nothing leaves the narrow list by the side (${over}px)`)
  } catch (e) {
    console.error('your-agents e2e failed:', (e as Error).stack)
    try { console.error(`--- tetherd.log\n${readFileSync(join(home, 'tetherd.log'), 'utf8').slice(-2500)}`) } catch { /* no log */ }
    throw e
  } finally {
    // Raced: an app that no longer answers must not keep the clean-up waiting.
    if (app) await Promise.race([app.evaluate(() => { clearInterval((globalThis as { __frames?: ReturnType<typeof setInterval> }).__frames) }).catch(() => {}), sleep(2000)])
    if (app) await killElectron(app, root).catch(() => {})
    // A sign-in left waiting (the test failed there) ends by itself once its file exists.
    for (const g of gone) writeFileSync(g, '')
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    await until('every fake hands to end', () => ran().every(r => !pidAlive(r.pid)), 10_000).catch(e => console.error((e as Error).message))
    await removeHome(home)
    await removeHome(work)
  }
})
