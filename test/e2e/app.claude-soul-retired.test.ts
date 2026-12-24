// E2E of the retired "claude-soul" agent (issue #78, marco 8). Hidden app with its own home, pipe, tetherd, user folder and PATH; the
// hands is a fake (test/unit/fixtures/fake-hands.mjs) that opens no claude.
//   A. a new home: it is nowhere, by its old name, its new one or its id: Nova guia, the profile manager, the "Extensões" screen; and
//      it cannot be turned on;
//   B. a home that already used it (the extension on by its choice, the profile it came with, one the person made, an old pane with a
//      session): the old pane reopens in the same conversation; the person's profile opens from Nova guia; both with the agent
//      present (no `--proxy`); the profile it came with is in no list; the switch turns it off, for good.
// A PNG per step in SHOTS_DIR (default C:/atrium/.tmp/issue-78/fotos-m8), window 1280x800.
// Run alone: node --test test/e2e/app.claude-soul-retired.test.ts
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import type { SlotMeta, TetherEvent } from '../../src/core/event.ts'
import { appendEvent, createSlot } from '../../src/core/store-sync.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { pidAlive, removeHome, sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { AGENTS, ORG } from '../unit/fixtures/fake-hands-plan.ts'
import { killElectron } from './electron.ts'

type Choices = { enabled: string[]; disabled: string[] }
type Hooks = {
  slots(): SlotState[]
  text(id: string): string
  panelIds(): string[]
  openSlot(id: string): void
  profiles(): { id: string; agent: string }[]
  connection(): { connected: boolean; pid?: number } | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  openProfiles(id?: string): void
}
declare const window: { __tether: Hooks; tether: { setExtensionEnabled(id: string, on: boolean): Promise<Choices> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const FAKE_HANDS = join(root, 'test', 'unit', 'fixtures', 'fake-hands.mjs')
const SHOTS = process.env.SHOTS_DIR ?? 'C:/atrium/.tmp/issue-78/fotos-m8'
/** How long the hidden window may go without drawing; Playwright's waits need frames too. */
const STALL_MS = 45_000
/** Any of the names it had or has. */
const NAMED = /pela Soul|claude-soul|claude-pela-soul|Claude Code pelo hands/i
const FACTORY = { id: 'claude-pela-soul', name: 'Claude pela Soul', agent: 'claude-soul', args: [], default: true }
const bento = AGENTS[1]!

const until = async (what: string, cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(100) }
}

type Ran = { pid: number; args: string[]; cwd: string }
interface Bench {
  page: Page
  home: string
  work: string
  /** Each Claude Code the hands was asked for, in order. */
  launches(): Ran[]
  /** A real click in the middle of `at`, once it is in view with nothing over it. */
  click(at: Locator): Promise<void>
  shot(name: string, about: Locator): Promise<void>
}

/** One home with its app, from `seed` to the clean-up. */
async function withApp(seed: (home: string, work: string) => void, run: (b: Bench) => Promise<void>): Promise<void> {
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-claude-soul-retired-'))
  const plan = join(work, 'plan.json')
  writeFileSync(plan, '{}')
  const ran = (): Ran[] => (existsSync(`${plan}.log`) ? readFileSync(`${plan}.log`, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Ran) : [])
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    seed(home, work)
    const user = join(work, 'user')
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:ELECTRON_|CLAUDE|TETHER_|HANDS_|FAKE_HANDS)/i.test(k)) env[k] = v
    delete env.NODE_TEST_CONTEXT
    Object.assign(env, {
      USERPROFILE: user, HOME: user, APPDATA: join(user, 'AppData', 'Roaming'), LOCALAPPDATA: join(user, 'AppData', 'Local'),
      TETHER_PIPE: uniquePipe(home), TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_PANEL_HOST: '0',
      TETHER_HANDS_CMD: `"${process.execPath}" "${FAKE_HANDS}"`, FAKE_HANDS_PLAN: plan,
    })
    mkdirSync(env.APPDATA!, { recursive: true })
    mkdirSync(env.LOCALAPPDATA!, { recursive: true })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const running = app
    const page = await app.firstWindow()
    page.setDefaultTimeout(STALL_MS)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 60_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800) })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has a tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await until('the profiles are known', async () => (await page.evaluate(() => window.__tether.profiles())).length > 0)

    /** Brings `at` into view, two frames later says where its middle is and whether it is what is seen there. */
    const seenAt = (at: Locator): Promise<{ x: number; y: number; seen: boolean }> => at.evaluate(async e => {
      const el = e as any
      const g = globalThis as any
      el.scrollIntoView({ block: 'center' })
      await new Promise<void>(done => { g.requestAnimationFrame(() => { g.requestAnimationFrame(() => { done() }) }) })
      const r = el.getBoundingClientRect()
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      const top = el.ownerDocument.elementFromPoint(x, y)
      return { x, y, seen: top !== null && el.contains(top) }
    })
    const click = async (at: Locator): Promise<void> => {
      await at.waitFor()
      const p = await seenAt(at)
      assert.ok(p.seen, `${String(at)} can be clicked`)
      await page.mouse.click(p.x, p.y)
    }
    const shot = async (name: string, about: Locator): Promise<void> => {
      assert.ok((await seenAt(about)).seen, `${name}.png shows ${String(about)}`)
      const b64 = await running.evaluate(async ({ BrowserWindow }) => {
        const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
        return (img.getSize().width > 1280 ? img.resize({ width: 1280, quality: 'best' }) : img).toPNG().toString('base64')
      })
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'))
    }
    await run({ page, home, work, launches: () => ran().filter(r => r.args.includes('launch')), click, shot })
  } catch (e) {
    console.error('claude-soul-retired e2e failed:', (e as Error).stack)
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
}

/** Opens Nova guia with `work` as the folder. */
async function newTab({ page, click, work }: Bench): Promise<Locator> {
  await click(page.locator('#btn-new'))
  await page.waitForSelector('#dlg-new[open]')
  const box = page.locator('#dlg-new')
  await box.locator('.ch-item[data-id="claude"]').waitFor()
  await box.locator('.ch-path-input').fill(work)
  return box
}

async function closeBox(page: Page, selector: string): Promise<void> {
  const box = page.locator(selector)
  const isOpen = (): Promise<boolean> => box.evaluate(d => (d as unknown as { open: boolean }).open)
  for (let i = 0; i < 4 && await isOpen(); i++) { await page.keyboard.press('Escape'); await sleep(150) }
  assert.equal(await isOpen(), false, `Esc closed ${selector}`)
}

const agentRadio = (page: Page): Locator => page.locator('#dlg-profiles input[name="agent"][value="claude-soul"]')

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
})

test('A. a new home: the retired agent is nowhere, and cannot be turned on', { timeout: 300_000 }, async () => {
  await withApp(home => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['hands'], disabled: ['browser', 'computer'] } }))
  }, async b => {
    const { page, home, shot } = b
    const box = await newTab(b)
    assert.doesNotMatch(await box.innerText(), NAMED)
    assert.ok(!(await page.evaluate(() => window.__tether.profiles())).some(p => p.agent === 'claude-soul'))
    await shot('a1-nova-guia', box.locator('.ch-item[data-id="claude"]'))
    await closeBox(page, '#dlg-new')

    await page.evaluate(() => { window.__tether.openProfiles('new') })
    const manager = page.locator('#dlg-profiles')
    await manager.locator('input[name="agent"][value="claude"]').first().waitFor({ state: 'attached' })
    assert.doesNotMatch(await manager.innerText(), NAMED)
    assert.equal(await agentRadio(page).count(), 0)
    await shot('a2-perfis', manager.locator('#profiles-list'))
    await closeBox(page, '#dlg-profiles')

    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    await page.locator('.ext-pane .ext-row[data-ext="hands"]').waitFor()
    assert.doesNotMatch(await page.locator('.ext-pane').innerText(), NAMED)
    await shot('a3-extensoes', page.locator('.ext-pane .ext-row[data-ext="hands"]'))
    const after = await page.evaluate(() => window.tether.setExtensionEnabled('claude-soul', true))
    assert.ok(!after.enabled.includes('claude-soul'), 'it cannot be turned on')
    assert.doesNotMatch(readFileSync(join(home, 'settings.json'), 'utf8') + readFileSync(join(home, 'profiles.json'), 'utf8'), NAMED)
  })
})

test('B. a home that used it: the old pane and the person\'s profile open, with the agent present', { timeout: 300_000 }, async () => {
  const SLOT = 'c1a0de50'
  const SESSION = '0b6f1111-2222-4333-8444-555555555555'
  await withApp((home, work) => {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['hands', 'claude-soul'], disabled: ['browser', 'computer'] } }))
    writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
      { id: 'claude', name: 'Claude', agent: 'claude', args: [], default: true },
      FACTORY,
      { id: 'bento-na-obra', name: 'Bento na obra', agent: 'claude-soul', args: ['-H', ORG, '-a', bento.id] },
    ] }))
    const createdAt = '2026-12-01T10:00:00.000Z'
    const meta: SlotMeta = { v: 1, slotId: SLOT, name: 'Guia antiga', agent: 'claude-soul', cwd: work, args: [], createdAt, profileId: FACTORY.id, profileArgs: [] }
    createSlot(home, meta)
    const start: TetherEvent = { v: 1, ts: createdAt, slotId: SLOT, agent: 'claude-soul', kind: 'start', source: 'startup', sessionId: SESSION, cwd: work }
    appendEvent(home, start)
    // The conversation, where the hands' claude left it.
    const project = join(home, 'hands', 'data', 'launch', 'claude', 'home', 'projects', work.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, `${SESSION}.jsonl`), JSON.stringify({ type: 'user', message: { role: 'user', content: 'oi' } }) + '\n')
  }, async b => {
    const { page, home, work, launches, click, shot } = b
    const slots = (): Promise<SlotState[]> => page.evaluate(() => window.__tether.slots())
    const terminalOf = (id: string): Locator => page.locator(`.panel[data-slot-id="${id}"] .panel-term`)
    /** Launch number `count`: `lead` are the hands' args, up to `launch`; answers claude's own, without what the tether always gives. */
    const ownArgs = async (id: string, count: number, lead: string[]): Promise<string[]> => {
      await until(`launch number ${count}`, () => launches().length === count)
      const { args, cwd } = launches().at(-1)!
      assert.ok(!args.includes('--proxy'), 'the agent is present')
      assert.equal(cwd, work)
      const at = args.indexOf('--')
      assert.deepEqual(args.slice(0, at + 1), [...lead, 'launch', 'claude', '--'])
      const own = args.slice(at + 1)
      assert.deepEqual(own.slice(0, 4), ['--plugin-dir', join(home, 'skills', 'claude', 'tether'), '--settings', join(home, 'claude-soul-settings.json')])
      await until('it is on screen', async () => (await page.evaluate(x => window.__tether.text(x), id)).includes('HANDS-FAKE CLAUDE'))
      return own.slice(4)
    }

    // ---- 1. the old pane, in the same conversation ----
    await until('the old pane is known', async () => (await slots()).some(s => s.slotId === SLOT))
    await page.evaluate(id => { window.__tether.openSlot(id) }, SLOT)
    assert.deepEqual((await ownArgs(SLOT, 1, [])).slice(0, 2), ['--resume', SESSION])
    const old = (await slots()).find(s => s.slotId === SLOT)
    assert.deepEqual([old?.kind, old?.name, old?.profileName], ['claude-soul', 'Guia antiga', 'Claude Code pelo hands'])
    await shot('b1-guia-antiga', terminalOf(SLOT))

    // ---- 2. Nova guia: the person's profile, and not the one it came with ----
    const had = await page.evaluate(() => window.__tether.panelIds())
    const box = await newTab(b)
    const hers = box.locator('.ch-item[data-id="bento-na-obra"]')
    await hers.waitFor()
    assert.equal(await box.locator(`.ch-item[data-id="${FACTORY.id}"]`).count(), 0)
    assert.doesNotMatch(await box.innerText(), /pela Soul/)
    await click(hers)
    await shot('b2-nova-guia', hers)
    await click(box.locator('.btn.primary.go'))
    const fresh = async (): Promise<string | undefined> => (await page.evaluate(() => window.__tether.panelIds())).find(x => !had.includes(x) && !x.startsWith('empty'))
    await until('a new tab', async () => (await fresh()) !== undefined)
    const id = (await fresh())!
    assert.equal((await ownArgs(id, 2, ['-H', ORG, '-a', bento.id]))[0], '--session-id')
    await shot('b3-perfil-da-pessoa', terminalOf(id))

    // ---- 3. the profile manager: the same, and a new profile does not start from it ----
    await page.evaluate(() => { window.__tether.openProfiles('bento-na-obra') })
    const manager = page.locator('#dlg-profiles')
    const list = manager.locator('#profiles-list')
    await list.locator('[data-id="bento-na-obra"]').waitFor()
    assert.equal(await list.locator(`[data-id="${FACTORY.id}"]`).count(), 0)
    assert.doesNotMatch(await manager.innerText(), /pela Soul/)
    assert.equal(await agentRadio(page).isChecked(), true, 'her profile keeps its agent')
    await shot('b4-perfis', list.locator('[data-id="bento-na-obra"]'))
    await closeBox(page, '#dlg-profiles')
    await page.evaluate(() => { window.__tether.openProfiles('new') })
    await until('a new profile has no such agent', async () => (await agentRadio(page).count()) === 0)
    await closeBox(page, '#dlg-profiles')
    const kept = (JSON.parse(readFileSync(join(home, 'profiles.json'), 'utf8')) as { profiles: { id: string }[] }).profiles
    assert.deepEqual(kept.find(p => p.id === FACTORY.id), FACTORY, 'it is still in the file, for the pane that uses it')

    // ---- 4. "Extensões": there to be turned off, and then for good ----
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const row = page.locator('.ext-pane .ext-row[data-ext="claude-soul"]')
    await row.waitFor()
    assert.match(await row.innerText(), /Claude Code pelo hands/)
    await shot('b5-extensoes', row)
    await click(row.locator('.ext-toggle'))
    await until('it has no switch any more', async () => (await row.locator('.ext-toggle').count()) === 0)
    assert.match(await row.innerText(), /Ainda em execução[\s\S]*Desliga depois de/)
    await shot('b6-desligada', row)
    const after = await page.evaluate(() => window.tether.setExtensionEnabled('claude-soul', true))
    assert.deepEqual([after.enabled.includes('claude-soul'), after.disabled.includes('claude-soul')], [false, true])
  })
})
