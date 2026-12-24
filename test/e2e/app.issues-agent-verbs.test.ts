// E2E of what the SCREEN does when the agents act by their own VERBS (the CLI of their pane), in the REAL app (private home and pipe,
// hidden window, the app's own tetherd, stand-in agents, no LLM):
//   A. "changing its mind": the issue is open, the person is half way through a new task of hers, the page is scrolled; the owner
//      parks a plan item and adds others, one of them in doing. The parked line stays on show marked as parked, the new ones come with
//      the right state, and the half text, the focus and the scroll stay.
//   B. "staying out": agent A opens an issue FOR agent B with a deliverable, delivers; B approves; A closes. With the issue's tab
//      closed no step puts a seal on the tab of A or B, and nothing else calls the person (bell, toast, counters). The delivered issue
//      opened before the approval says nothing is with the person. Control: the same issue for the person lights the seal on A.
// The agents' identity is the pane's own TETHER_SLOT_ID and TETHER_SLOT_KEY, written by the stand-in engine to a file in a private
// work folder and read only by this test's CLI calls (never printed). Captures go to ISSUE_VERBS_SHOTS_DIR (default C:/atrium/.tmp/issue-real-shots).
// Run alone: node --test test/e2e/app.issues-agent-verbs.test.ts   (one E2E at a time: the build is remade; ISSUE_VERBS_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Json = Record<string, any>
type Hooks = { panelIds(): string[]; padFrames(): { pad: string; panes: string[] }[]; connection(): { pid: number } | undefined; profiles(): unknown[]; closePanel(id: string): void; uiToast(): unknown }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const BIN = join(root, 'bin', 'tether.mjs')
const SHOTS = process.env.ISSUE_VERBS_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
/** How long a "nothing happens" check waits after the daemon has the new state, so an event that would light something has arrived. */
const QUIET_MS = 2000

async function createAgentPane(page: Page, cwd: string, profile: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click(`#dlg-new .ch-item[data-id="${profile}"]`)
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  const added = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
  assert.equal(added.length, 1, `exactly one new pane for profile ${profile}; got ${JSON.stringify(added)}`)
  return added[0]!
}

test('issues by the agents\' verbs: changing its mind keeps the person\'s place; an issue for another agent stays out of the person\'s way', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-issues-verbs-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  // The stand-in engine of every pane: it stays alive and writes who it is (the slot's id and key) once per launch. Nothing prints it.
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const e = process.env
writeFileSync(join(${JSON.stringify(work)}, String(e.TETHER_SLOT_ID) + '.who.json'), JSON.stringify({ id: e.TETHER_SLOT_ID, key: e.TETHER_SLOT_KEY }))
setInterval(() => {}, 1000)
`)
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }, { id: 'p2', name: 'Beta', agent: 'soul', args: [] }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  const stop = async (): Promise<void> => {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    app = undefined
    for (const d of daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
  }
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_SOUL_CMD = `"${process.execPath}" "${stub}"`
    env.TETHER_E2E_HIDDEN = '1'
    delete env.NODE_TEST_CONTEXT
    const errors: string[] = []
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)

    // ---- the agents: two panes, each knows its own slot key ----
    const slots = { alfa: await createAgentPane(page, work, 'p1'), beta: await createAgentPane(page, work, 'p2') }
    const keys: Record<string, string> = {}
    for (const who of ['alfa', 'beta'] as const) {
      const file = join(work, `${slots[who]}.who.json`)
      await waitUntil(() => existsSync(file), 60_000, `the stand-in of ${who} to write who it is (${file}); the profile's engine must start with the slot's env`)
      keys[who] = (JSON.parse(readFileSync(file, 'utf8')) as { key: string }).key
      assert.ok(keys[who], `${who}: the slot has a key in its env; without it the verbs cannot be called as that agent`)
    }
    const cliEnv = (who: 'alfa' | 'beta'): NodeJS.ProcessEnv => {
      const e: NodeJS.ProcessEnv = { ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe }
      for (const k of Object.keys(e)) if (k.startsWith('TETHER_') && k !== 'TETHER_HOME' && k !== 'TETHER_PIPE') delete e[k]
      delete e.NODE_TEST_CONTEXT
      e.TETHER_SLOT_ID = slots[who]
      e.TETHER_SLOT_KEY = keys[who]!
      return e
    }
    /** `tether issues <verb>` as the pane's agent runs it. A failure says the verb, who and the answer (never the key). */
    const agent = (who: 'alfa' | 'beta', verb: string, args: Json): Promise<Json> => new Promise((res, rej) => {
      execFile(process.execPath, [BIN, 'issues', verb, '--json', JSON.stringify(args), '--json'], { env: cliEnv(who), encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
        const text = (code === 0 ? stdout : stderr).trim()
        let data: Json
        try { data = JSON.parse(text) as Json } catch { rej(new Error(`issues ${verb} as ${who}: exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
        if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${verb} as ${who} should work; exit ${code}, answer ${JSON.stringify(data).slice(0, 400)}`))
        else res(data)
      })
    })
    /** The person's read of an issue (the open pipe of the app). */
    const read = (issue: number): Promise<Json> => page.evaluate(n => window.tether.request({ t: 'ext-request', ext: 'issues', name: 'read', args: { issue: n } }).then(r => r.result), issue)
    const planId = async (issue: number, text: string): Promise<string> => {
      const d = await read(issue)
      const it = (d.plan as Json[]).find(p => p.text === text)
      assert.ok(it, `plan item "${text}" should exist in issue ${issue}; the plan has ${JSON.stringify((d.plan as Json[]).map(p => p.text)).slice(0, 400)}`)
      return it.id as string
    }
    const until = async (cond: () => Promise<boolean>, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(150) }
    }
    const follow = async (id: string): Promise<void> => {
      await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, `tether://issue/${id}?pad=global`)
      await page.waitForFunction(i => window.__tether.padFrames().some(f => f.panes.includes(`issue:${i}`)), id, { timeout: 20_000 }).catch(async e => {
        throw new Error(`the link tether://issue/${id} did not open a tab; pads are ${JSON.stringify(await page.evaluate(() => window.__tether.padFrames()))}: ${(e as Error).message}`)
      })
    }
    const closeTab = async (id: string): Promise<void> => {
      await page.evaluate(i => window.__tether.closePanel(`issue:${i}`), id)
      await page.waitForFunction(i => !window.__tether.padFrames().some(f => f.panes.includes(`issue:${i}`)) && !window.__tether.panelIds().includes(`issue:${i}`), id)
    }
    const theme = async (scheme: 'dark' | 'light'): Promise<void> => {
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(sc => document.documentElement.dataset.theme === sc, scheme)
      await page.mouse.move(5, 5)
      await sleep(400)
    }

    // ================= A. changing its mind =================
    const tasks = (p: string, n: number): string => Array.from({ length: n }, (_, i) => `  ${p} ${i + 1}`).join('\n')
    const made = await agent('alfa', 'create', { title: 'Levantar a planta', description: 'Corpo da issue.', plan: `Marco um\n${tasks('Levantar', 40)}\nMarco dois\n${tasks('Medir', 8)}` })
    const A = made.issue as string
    const aNum = made.number as number
    const m1 = await planId(aNum, 'Marco um')
    await agent('alfa', 'item', { issue: aNum, ids: [await planId(aNum, 'Levantar 1')], state: 'doing' })
    // A task for the person, so the list of what is hers (with its `+`) is on the screen.
    await agent('alfa', 'item', { issue: aNum, add: { section: 'yours', text: 'Pedir a chave da sala' } })
    await follow(A)
    await theme('dark')
    const pane = page.locator(`.is-pane:has(.is-title:has-text("Levantar a planta"))`).first()
    await pane.locator('.is-pl[title="Nova tarefa sua"]').waitFor()
    const target = await planId(aNum, 'Levantar 25')
    const rowSel = (id: string): string => `.pa [data-key="${id}"]`
    await pane.locator(rowSel(await planId(aNum, 'Levantar 3'))).waitFor()
    // The person starts a task of hers and writes half of it; then she scrolls so the line to be parked is in view, a few lines below the top.
    await pane.locator('.is-pl[title="Nova tarefa sua"]').click()
    const field = pane.locator('.is-fd .is-in').first()
    await field.waitFor()
    const half = 'Pedir a chave da sala e confe'
    await field.fill(half)
    await field.focus()
    const place = async (): Promise<{ scrollTop: number; anchor: string; anchorTop: number; focused: boolean; value: string }> => pane.evaluate((p, tgt) => {
      const el = p as HTMLElement
      const f = el.querySelector('.is-fd .is-in') as HTMLInputElement | null
      const top = el.getBoundingClientRect().top
      const rows = [...el.querySelectorAll<HTMLElement>('.pa [data-key]')].filter(r => r.getBoundingClientRect().bottom > top + 40)
      const anchor = rows[0]
      void tgt
      return { scrollTop: el.scrollTop, anchor: anchor?.dataset.key ?? '', anchorTop: anchor ? Math.round(anchor.getBoundingClientRect().top - top) : -1, focused: !!f && document.activeElement === f, value: f?.value ?? '' }
    }, target)
    // The list is windowed: scroll down in steps until the line is drawn, then put it a few lines below the top.
    for (let i = 0; i < 60 && await pane.locator(rowSel(target)).count() === 0; i++) { await pane.evaluate(p => { (p as HTMLElement).scrollTop += 250 }); await sleep(100) }
    await pane.evaluate((p, sel) => {
      const el = p as HTMLElement
      const r = el.querySelector(sel) as HTMLElement
      el.scrollTop += r.getBoundingClientRect().top - el.getBoundingClientRect().top - 160
    }, rowSel(target))
    await sleep(500)
    await field.focus()
    const before = await place()
    assert.ok(before.scrollTop > 100, `the page is scrolled before the agent acts; scrollTop is ${before.scrollTop}`)
    assert.equal(before.value, half)
    assert.equal(before.focused, true, 'the half text has the focus before the agent acts')
    const inView = (id: string): Promise<boolean> => pane.evaluate((p, sel) => {
      const el = p as HTMLElement
      const r = el.querySelector(sel) as HTMLElement | null
      if (!r) return false
      const a = r.getBoundingClientRect(), b = el.getBoundingClientRect()
      return a.top >= b.top && a.bottom <= b.bottom
    }, rowSel(id))
    assert.equal(await inView(target), true, 'the line to be parked is in view before the agent acts')

    // The owner changes its mind, by its verbs.
    await agent('alfa', 'item', { issue: aNum, ids: [target], state: 'parked' })
    await agent('alfa', 'item', { issue: aNum, add: { section: 'plan', text: 'Levantar extra A', state: 'doing', under: m1, before: target } })
    await agent('alfa', 'item', { issue: aNum, add: { section: 'plan', text: 'Levantar extra B', state: 'planned', under: m1, before: target } })
    await agent('alfa', 'item', { issue: aNum, ids: [await planId(aNum, 'Levantar 7')], state: 'doing' })
    const extraA = await planId(aNum, 'Levantar extra A')
    const extraB = await planId(aNum, 'Levantar extra B')
    const seven = await planId(aNum, 'Levantar 7')
    await pane.locator(`${rowSel(extraA)}.pa-doing`).waitFor({ timeout: 20_000 })
    await pane.locator(`${rowSel(target)}.pa-parked`).waitFor({ timeout: 20_000 })
    await sleep(600)
    const cls = (id: string): Promise<string> => pane.locator(rowSel(id)).first().evaluate(e => (e as HTMLElement).className)
    const shown = async (id: string): Promise<string> => pane.locator(rowSel(id)).first().innerText()
    assert.equal(await inView(target), true, 'the parked line stays on show (it did not vanish or leave the view)')
    assert.match(await cls(target), /pa-parked/, 'the parked line is marked as parked')
    assert.match(await shown(target), /Levantar 25/, 'the parked line keeps its text')
    assert.match(await cls(extraA), /pa-doing/, 'the new line asked in doing is in doing')
    assert.match(await cls(extraB), /pa-planned/, 'the new line asked planned is planned')
    assert.match(await cls(seven), /pa-doing/, 'the line put in doing is in doing')
    const after = await place()
    console.log(`A: before ${JSON.stringify(before)}\n   after  ${JSON.stringify(after)}; parked line says: ${JSON.stringify(await shown(target))}`)
    assert.equal(after.value, half, `the half text stays; the field holds ${JSON.stringify(after.value)}`)
    assert.equal(after.focused, true, 'the focus stays in the field the person was writing in')
    assert.ok(Math.abs(after.scrollTop - before.scrollTop) <= 2, `the scroll stays: scrollTop ${before.scrollTop} -> ${after.scrollTop}`)
    assert.equal(after.anchor, before.anchor, 'the first line in view is still the same')
    assert.ok(Math.abs(after.anchorTop - before.anchorTop) <= 2, `that line stays at the same place: ${before.anchorTop} -> ${after.anchorTop}`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'agent-verb-parked-dark-wide.png') })
    await theme('light')
    // The pad is about 380 px wide: the narrow form is the usual one here.
    const narrow = await place()
    console.log(`A light: ${JSON.stringify(narrow)}`)
    assert.equal(narrow.value, half, 'the half text stays when the theme changes')
    await page.screenshot({ path: join(SHOTS, 'agent-verb-parked-light-narrow.png') })
    await theme('dark')
    // The half-written task is unsaved work, so closing the tab would ask first; the person drops it, as she would to close.
    await field.fill('')
    await field.press('Escape')
    await closeTab(A)

    // ================= B. staying out =================
    /** What could call the person right now: every seal on the tabs, the panes' bell, the menu dots, the core's toast. */
    const calls = (): Promise<{ seals: Record<string, string>; bells: number; dots: number; toast: unknown }> => page.evaluate(() => {
      const seals: Record<string, string> = {}
      for (const t of document.querySelectorAll('.tether-tab')) { const a = t.querySelector('.attn'); if (a && a.className !== 'attn') seals[(t as HTMLElement).dataset.slot ?? '?'] = a.className }
      return { seals, bells: document.querySelectorAll('.bell:not([hidden])').length, dots: document.querySelectorAll('.attn-dot').length, toast: window.__tether.uiToast() ?? null }
    })
    const quiet = async (step: string): Promise<void> => {
      await sleep(QUIET_MS)
      const c = await calls()
      console.log(`B ${step}: ${JSON.stringify(c)}`)
      assert.deepEqual(c, { seals: {}, bells: 0, dots: 0, toast: null }, `${step}: nothing may call the person, and no seal on the tabs of alfa (${slots.alfa}) or beta (${slots.beta}). Next step: find who lit it (extensions/issues/renderer/seal.ts, summary.withYou for an issue whose \`to\` is an agent)`)
    }
    const forB = await agent('alfa', 'create', { title: 'Pacote para a Beta', to: slots.beta, deliverables: [{ text: 'Pacote', passlist: ['O pacote roda'] }] })
    const B = forB.issue as string
    const bNum = forB.number as number
    const dB = ((await read(bNum)).deliverables as Json[])[0]!.id as string
    assert.equal((await read(bNum)).summary.to, slots.beta, 'the issue is for beta')
    await quiet('created')
    for (const c of (await read(bNum)).deliverables[0].passlist as Json[]) await agent('alfa', 'pass', { issue: bNum, check: c.id })
    await agent('alfa', 'deliver', { issue: bNum, item: dB })
    await until(async () => (await read(bNum)).deliverables[0].state === 'delivered', 20_000, 'the delivery in the daemon')
    assert.equal((await read(bNum)).summary.withYou, 0, 'a delivery for an agent does not wait for the person')
    await quiet('delivered, tab closed')

    // The delivered issue, opened before the approval: what the screen shows the person.
    await follow(B)
    await theme('dark')
    const bPane = page.locator(`.is-pane:has(.is-title:has-text("Pacote para a Beta"))`).first()
    await bPane.locator('.is-t').waitFor()
    await bPane.locator('.is-it[data-id]').first().waitFor()
    await sleep(600)
    const head = (await bPane.locator('.is-head').innerText()).replace(/\s+/g, ' ')
    const acts = await bPane.locator('[data-act="approve"], [data-act="return"]').evaluateAll(els => els.map(e => ({ act: (e as HTMLElement).dataset.act, text: (e as HTMLElement).innerText, cls: (e as HTMLElement).className, shown: (e as HTMLElement).offsetParent !== null })))
    console.log(`B opened delivered: header ${JSON.stringify(head)}; buttons ${JSON.stringify(acts)}`)
    assert.doesNotMatch(head, /com você/i, `the header must not say something is "com você" when the issue is for another agent; it says ${JSON.stringify(head)}`)
    assert.equal(await bPane.locator('.is-wy').count(), 0, 'no "com você" part in the header')
    const primary = acts.filter(a => a.shown && /\bpri\b/.test(a.cls))
    assert.deepEqual(primary, [], `no button that calls the person to act (primary Aprovar/Devolver) on a delivery for another agent; the screen shows ${JSON.stringify(acts)}`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'for-agent-delivered-dark-wide.png') })
    await closeTab(B)
    await quiet('delivered, after the tab was opened and closed')

    await agent('beta', 'approve', { issue: bNum, items: [dB] })
    await until(async () => (await read(bNum)).deliverables[0].state === 'approved', 20_000, 'the approval in the daemon')
    await quiet('approved')
    await agent('alfa', 'close', { issue: bNum })
    await until(async () => (await read(bNum)).summary.stage === 'closed', 20_000, 'the close in the daemon')
    await quiet('closed')

    // ---- control: the same flow for the PERSON lights the seal on alfa's tab, so the checks above can fail ----
    const forMe = await agent('alfa', 'create', { title: 'Pacote para a pessoa', deliverables: [{ text: 'Pacote', passlist: ['O pacote roda'] }] })
    const cNum = forMe.number as number
    const dC = ((await read(cNum)).deliverables as Json[])[0]!.id as string
    for (const c of (await read(cNum)).deliverables[0].passlist as Json[]) await agent('alfa', 'pass', { issue: cNum, check: c.id })
    await agent('alfa', 'deliver', { issue: cNum, item: dC })
    const t0 = Date.now()
    await page.waitForFunction(id => document.querySelector(`.tether-tab[data-slot="${id}"] .attn`)?.className.includes('waiting') === true, slots.alfa, { timeout: 20_000 })
    console.log(`B control: the seal on alfa's tab came ${Date.now() - t0} ms after the delivery for the person`)
    assert.equal((await read(cNum)).summary.withYou, 1)

    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    await stop()
    if (process.env.ISSUE_VERBS_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
  }
})
