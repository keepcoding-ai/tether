// E2E of the person's own words on an agent's question (#45), in the REAL app: private home and pipe, hidden window, the app's own
// tetherd, one stand-in agent, no LLM. The agent asks with `person ask`; the expanded card shows the quiet line, a click turns it into
// the box with the focus, Shift+Enter breaks the line, Esc goes back to the line with the card still expanded, Enter sends and the
// card leaves. Captures in both themes go to ASK_REPLY_SHOTS_DIR (default C:/atrium/.tmp/reply-text).
// Run alone: node --test test/e2e/app.ask-reply.test.ts   (one E2E at a time: the build is remade; ASK_REPLY_KEEP=1 keeps the home)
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
const SHOTS = process.env.ASK_REPLY_SHOTS_DIR ?? 'C:/atrium/.tmp/reply-text'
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

test('the expanded question takes the person\'s own text: the line, the box, Esc and Enter', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-ask-reply-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['soul'] } }))
  // The stand-in engine: it stays alive and writes who it is (the slot's id and key) once per launch. Nothing prints it.
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const e = process.env
writeFileSync(join(${JSON.stringify(work)}, String(e.TETHER_SLOT_ID) + '.who.json'), JSON.stringify({ id: e.TETHER_SLOT_ID, key: e.TETHER_SLOT_KEY }))
setInterval(() => {}, 1000)
`)
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.startsWith('TETHER_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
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

    // ---- the question, as the computer extension words it ----
    // Only what the card does counts here: the errors of the app's start (extensions reading the desks too early) are printed, not judged.
    const atStart = errors.splice(0)
    if (atStart.length) console.log(`errors before the question: ${JSON.stringify(atStart.map(e => e.split('\n')[0]))}`)
    await agent('person', 'ask', {
      title: 'Posso usar a máquina?', body: 'Quero usar o mouse e o teclado.',
      actions: [{ id: 'grant', label: 'Liberar', primary: true, hint: 'Libera por 5 minutos; o prazo muda em Ampliar.' }],
      advanced: { options: [{ id: 'window', label: 'Liberar por', type: 'select', value: '5m', choices: [{ id: '1m', label: '1 minuto' }, { id: '5m', label: '5 minutos' }] }] },
    })
    await page.locator('.ask-card').waitFor()
    assert.equal(await page.locator('.ask-say').count(), 0, 'the corner card has no line')
    await page.click('.ask-more')
    const dlg = page.locator('.ask-dlg')
    const line = dlg.locator('.ask-say')
    const box = dlg.locator('.ask-reply textarea')
    await line.waitFor()
    assert.equal(await box.count(), 0, 'the box is not open by itself')

    const shoot = async (name: string, what = dlg): Promise<void> => {
      for (const scheme of ['dark', 'light'] as const) {
        await page.evaluate(sc => window.tether.setTheme(sc), scheme)
        await page.waitForFunction(sc => document.documentElement.dataset.theme === sc, scheme)
        await page.mouse.move(5, 5)
        await sleep(400)
        await what.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) })
      }
    }
    await shoot('line')

    await line.click()
    await box.waitFor()
    assert.equal(await box.evaluate((e: any) => document.activeElement === e), true, 'the box has the focus')
    await shoot('box-empty')
    await page.keyboard.type('Não usa o mouse.')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('Tira o print pela janela.')
    assert.equal(await box.inputValue(), 'Não usa o mouse.\nTira o print pela janela.')
    await shoot('box')

    await page.keyboard.press('Escape')
    await line.waitFor()
    assert.equal(await dlg.count(), 1, 'Esc keeps the card expanded')
    await line.click()
    assert.equal(await box.inputValue(), 'Não usa o mouse.\nTira o print pela janela.', 'the draft is kept')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.ask-dlg, .ask-card') === null)

    // ---- a plain question, with nothing advanced: it expands and takes the text as well ----
    await agent('person', 'ask', { title: 'Em qual branch eu entrego?', options: [{ id: 'develop', label: 'develop' }, { id: 'main', label: 'main' }] })
    const small = page.locator('.ask-card')
    await small.waitFor()
    assert.equal(await page.locator('.ask-say').count(), 0, 'the corner card has no line')
    await shoot('plain-small', small)
    await page.click('.ask-more')
    await line.waitFor()
    await shoot('plain-expanded')
    await line.click()
    await page.keyboard.type('Em nenhuma por enquanto.')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.ask-dlg, .ask-card') === null)

    assert.deepEqual(errors, [], 'no error in the console from the question on')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    if (process.env.ASK_REPLY_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
  }
})
