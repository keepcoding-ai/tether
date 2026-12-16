// E2E of the corner card speaking the app's links (#73), in the REAL app: private home and pipe, hidden window, the app's own tetherd,
// one stand-in agent, no LLM. The agent opens an issue by its own verb and tells the person about it with `person notify`, citing the
// issue (`issue#N`), its own pane (tether://tab/<slot>) and a file. The card shows the issue as the channel does (a quote with its
// number, title and state), the pane and the file as links; a click on the issue opens the issue's pane. Captures of the card in both
// themes go to NOTICE_LINKS_SHOTS_DIR (default C:/atrium/.tmp/notice-links-shots).
// Run alone: node --test test/e2e/app.notice-links.test.ts   (one E2E at a time: the build is remade; NOTICE_LINKS_KEEP=1 keeps the home)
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
type Hooks = { panelIds(): string[]; padFrames(): { pad: string; panes: string[] }[]; connection(): { pid: number } | undefined; profiles(): unknown[] }
declare const window: { __tether: Hooks; tether: { setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const BIN = join(root, 'bin', 'tether.mjs')
const SHOTS = process.env.NOTICE_LINKS_SHOTS_DIR ?? 'C:/atrium/.tmp/notice-links-shots'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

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

test('a notice of an agent says the issue, the pane and the file as the channel does, and the issue opens on a click', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-notice-links-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  // The stand-in engine: it stays alive and writes who it is (the slot's id and key) once per launch. Nothing prints it.
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const e = process.env
writeFileSync(join(${JSON.stringify(work)}, String(e.TETHER_SLOT_ID) + '.who.json'), JSON.stringify({ id: e.TETHER_SLOT_ID, key: e.TETHER_SLOT_KEY }))
setInterval(() => {}, 1000)
`)
  const file = join(work, 'relato.md')
  writeFileSync(file, '# Relato\n')
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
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
    await page.waitForFunction(() => window.__tether.profiles().length >= 2)

    // ---- the agent: one pane that knows its own slot key ----
    const slot = await createAgentPane(page, work, 'p1')
    const who = join(work, `${slot}.who.json`)
    await waitUntil(() => existsSync(who), 60_000, `the stand-in to write who it is (${who})`)
    const key = (JSON.parse(readFileSync(who, 'utf8')) as { key: string }).key
    assert.ok(key, 'the slot has a key in its env')
    const cliEnv = (): NodeJS.ProcessEnv => {
      const e: NodeJS.ProcessEnv = { ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe }
      for (const k of Object.keys(e)) if (k.startsWith('TETHER_') && k !== 'TETHER_HOME' && k !== 'TETHER_PIPE') delete e[k]
      delete e.NODE_TEST_CONTEXT
      e.TETHER_SLOT_ID = slot
      e.TETHER_SLOT_KEY = key
      return e
    }
    /** `tether <ns> <verb>` as the pane's agent runs it. A failure says the verb and the answer (never the key). */
    const agent = (ns: string, verb: string, args: Json): Promise<Json> => new Promise((res, rej) => {
      execFile(process.execPath, [BIN, ns, verb, '--json', JSON.stringify(args), '--json'], { env: cliEnv(), encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
        const text = (code === 0 ? stdout : stderr).trim()
        let data: Json
        try { data = JSON.parse(text) as Json } catch { rej(new Error(`${ns} ${verb}: exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
        if (code !== 0 || data.error !== undefined) rej(new Error(`${ns} ${verb} should work; exit ${code}, answer ${JSON.stringify(data).slice(0, 400)}`))
        else res(data)
      })
    })

    // ---- the issue, and the notice that cites it, the pane and the file ----
    const title = 'Ligar os avisos aos links do tether'
    const made = await agent('issues', 'create', { title })
    const n = made.number as number
    const issueId = made.issue as string
    assert.ok(n > 0 && issueId, `the issue was made: ${JSON.stringify(made)}`)
    await agent('person', 'notify', { title: `Novidade na issue#${n}`, body: `issue#${n}\nA guia: tether://tab/${slot}\nO relato: ${file}`, persistent: true })

    const card = page.locator('.ask-card')
    await card.waitFor()
    // The issue as the channel says it: a quote with its number, title and state, in the title and in the text.
    const quote = card.locator('.ask-body .is-quote')
    await quote.waitFor()
    await page.waitForFunction(t => document.querySelector('.ask-card .ask-body .is-quote')?.textContent.includes(t), title)
    const quoted = await quote.innerText()
    assert.match(quoted, new RegExp(`#${n}\\b`), `the quote names the number: ${quoted}`)
    assert.ok(quoted.includes(title), `the quote names the title: ${quoted}`)
    assert.match(quoted, /planejando|andando|apresentando|encerrada/, `the quote names the state: ${quoted}`)
    assert.equal(await card.locator('.ask-text .is-quote').count(), 1, 'the title cites the issue the same way')
    // The pane and the file as the app's links (the file once the disk said it exists).
    assert.equal(await card.locator('.ask-body a.tether-link', { hasText: `tether://tab/${slot}` }).count(), 1, 'the pane is a link')
    await page.waitForFunction(f => [...document.querySelectorAll('.ask-card .ask-body a.tether-link')].some((a: any) => a.textContent === f), file, { timeout: 10_000 })

    // ---- captures of the real card ----
    for (const scheme of ['dark', 'light'] as const) {
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(sc => document.documentElement.dataset.theme === sc, scheme)
      await page.mouse.move(5, 5)
      await sleep(400)
      await card.screenshot({ path: join(SHOTS, `notice-${scheme}.png`) })
      await page.screenshot({ path: join(SHOTS, `notice-${scheme}-window.png`) })
    }

    // ---- a click on the issue opens its pane ----
    const paneId = `issue:${issueId}`
    const open = (): Promise<boolean> => page.evaluate(id => window.__tether.panelIds().includes(id) || window.__tether.padFrames().some(f => f.panes.includes(id)), paneId)
    assert.equal(await open(), false, 'the issue is not open before the click')
    await quote.locator('.is-quote-btn').first().click()
    await page.waitForFunction(id => window.__tether.panelIds().includes(id) || window.__tether.padFrames().some(f => f.panes.includes(id)), paneId, { timeout: 15_000 })
    await sleep(500)
    await page.screenshot({ path: join(SHOTS, 'notice-clicked-issue-open.png') })

    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    if (process.env.NOTICE_LINKS_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
  }
})
