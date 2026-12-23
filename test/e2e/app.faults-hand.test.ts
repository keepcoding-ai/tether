// E2E of the Falhas screen and the hand-over of one fault (#53), in the REAL app: private home and pipe, hidden window, the app's
// own tetherd, two stand-in agents that open the tether's channel (test/fixtures/channels/agent-live.cjs), no LLM.
// Errors with secrets made up at run time are injected in the window; the list and the report show them removed; the report is
// handed to an open agent and to a new one; a fault that leaves or changes between the screen and the confirmation is refused.
// Run alone: node --test test/e2e/app.faults-hand.test.ts   (FAULTS_SHOTS=<folder> writes the captures; FAULTS_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { clickMenuItem } from './menu-helpers.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): unknown[] }
declare const window: { __tether: Hooks; tether: { reportFault(f: unknown): void } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent-live.cjs', import.meta.url))
const SHOTS = process.env.FAULTS_SHOTS

async function createAgentPane(page: Page, cwd: string, profile: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click(`#dlg-new .ch-item[data-id="${profile}"]`)
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  return (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))[0]!
}

test('a recorded fault is listed redacted and handed to an agent, or refused', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-faults-work-'))
  const userProfile = join(work, 'userprofile')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['soul'], disabled: ['browser', 'web-bridge', 'computer', 'remote', 'for-agents', 'hands', 'sync', 'skills'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }, { id: 'p2', name: 'Beta', agent: 'soul', args: [], cwd: work }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.startsWith('TETHER_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_SOUL_CMD = `"${process.execPath}" "${AGENT}"`
    env.TETHER_E2E_HIDDEN = '1'
    env.USERPROFILE = userProfile
    env.APPDATA = join(userProfile, 'AppData', 'Roaming')
    env.LOCALAPPDATA = join(userProfile, 'AppData', 'Local')
    mkdirSync(env.APPDATA, { recursive: true })
    mkdirSync(env.LOCALAPPDATA, { recursive: true })
    delete env.NODE_TEST_CONTEXT

    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.waitForSelector('#conn.on', { timeout: 120_000 })
    await page.setViewportSize({ width: 1400, height: 900 })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(resolve(userData), resolve(home, 'electron'), 'userData is inside the private home')
    console.log(`isolated: home=${home} pipe=${pipe} main tetherd pid=${pid}`)
    await page.waitForFunction(() => window.__tether.profiles().length >= 2)

    const chan = (slot: string): { method?: string; params?: { content?: string } }[] => {
      const file = join(home, 'bench', `${slot}.chan.jsonl`)
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
    }
    const delivered = (slot: string): string[] => chan(slot).filter(m => m.method === 'notifications/claude/channel').map(m => m.params!.content!)
    const allDelivered = (): string[] => existsSync(join(home, 'bench')) ? readdirSync(join(home, 'bench')).filter(f => f.endsWith('.chan.jsonl')).flatMap(f => delivered(f.replace('.chan.jsonl', ''))) : []

    const open = await createAgentPane(page, work, 'p1')
    await waitUntil(() => existsSync(join(home, 'bench', `${open}.ready`)), 60_000, 'the open stand-in to open its channel')

    // ---- the injected errors, with secrets that exist only in this run ----
    const rnd = (): string => randomBytes(18).toString('hex')
    const secrets = { key: `sk-${rnd()}`, password: rnd(), bearer: rnd(), url: rnd() }
    const noSecret = (text: string, where: string): void => {
      for (const [name, value] of Object.entries(secrets)) assert.ok(!text.includes(value), `${where} shows the ${name} secret`)
    }
    const inject = (message: string): Promise<void> => page.evaluate(m => { setTimeout(() => { throw new Error(m) }, 0) }, message)
    const has = (word: string): Promise<void> => waitUntil(() => {
      const file = join(home, 'faults', 'faults.jsonl')
      return existsSync(file) && readFileSync(file, 'utf8').includes(word)
    }, 30_000, `the fault "${word}" in the registry: ${existsSync(join(home, 'faults', 'faults.jsonl')) ? readFileSync(join(home, 'faults', 'faults.jsonl'), 'utf8').slice(0, 3000) : 'no file'}`)
    await inject(`sincronizacao falhou com ${secrets.key} password=${secrets.password} em postgres://admin:${secrets.url}@localhost/db`)
    await page.evaluate(b => window.tether.reportFault({ kind: 'load', ext: 'soul', message: `ativacao recusada: Authorization: Bearer ${b}`, stack: '' }), secrets.bearer)
    await inject('painel quebrou ao desenhar a grade')
    await inject('relogio parou no meio da troca de mesa')
    for (const w of ['sincronizacao', 'ativacao', 'painel', 'relogio']) await has(w)

    const show = async (): Promise<void> => {
      await page.click('#btn-menu')
      await page.waitForSelector('#app-menu')
      await clickMenuItem(page, 'faults.show')
      await page.locator('[data-faults="pane"]').waitFor()
    }
    const row = (word: string) => page.locator('.fl-row', { hasText: word })
    const shot = async (name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }
    const pane = page.locator('[data-faults="pane"]')

    await show()
    await row('sincronizacao').waitFor()
    await row('ativacao').waitFor()
    noSecret(await pane.innerText(), 'the list')
    await shot('e2e-lista')

    await row('sincronizacao').click()
    const report = await page.locator('.fl-report').innerText()
    assert.match(report, /\[removido\]/)
    noSecret(report, 'the report')
    noSecret(await pane.innerText(), 'the screen')
    noSecret(readFileSync(join(home, 'faults', 'faults.jsonl'), 'utf8'), 'the registry')
    await shot('e2e-relato')
    await row('ativacao').click()
    const extReport = await page.locator('.fl-report').innerText()
    assert.match(extReport, /extensão soul/)
    assert.match(extReport, /\[removido\]/)
    noSecret(extReport, 'the extension report')
    await shot('e2e-relato-extensao')
    assert.deepEqual(allDelivered(), [], 'nothing is sent by looking')

    /** Selects the fault, picks the target and stops at the confirmation. */
    const choose = async (word: string, target: 'Alfa' | 'novo'): Promise<void> => {
      await row(word).click()
      await page.click('.fl-send')
      const item = (text: string) => page.locator('#ctx-menu li[role^="menuitem"]', { hasText: text })
      if (target === 'Alfa') await page.locator(`#ctx-menu li[data-row-id="faults.to.${open}"]`).click()
      else {
        await item('Novo agente…').click()
        await item('Beta').click()
      }
      await page.getByText('Mandar este relato para').waitFor()
    }
    const confirm = (): Promise<void> => page.getByRole('button', { name: /^Mandar(?! para)/ }).click()

    // ---- to the open agent ----
    await choose('sincronizacao', 'Alfa')
    assert.deepEqual(allDelivered(), [], 'nothing is sent before the confirmation')
    await shot('e2e-confirma')
    await confirm()
    await waitUntil(() => delivered(open).length === 1, 30_000, 'the open agent to receive the report')
    assert.equal(delivered(open)[0]!.trim(), report.trim(), 'the agent received the text the screen showed')
    noSecret(delivered(open)[0]!, 'the delivered text')
    console.log(`delivered to the open agent ${open}:\n${delivered(open)[0]}`)
    await shot('e2e-entregue-aberto')

    // ---- to a new agent ----
    await show()
    const before = await page.evaluate(() => window.__tether.panelIds())
    await choose('painel', 'novo')
    await confirm()
    await waitUntil(() => allDelivered().length === 2, 60_000, 'the new agent to receive the report')
    const born = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
    assert.equal(born.length, 1, 'one new pane')
    assert.match(delivered(born[0]!)[0]!, /painel quebrou/)
    console.log(`delivered to the new agent ${born[0]}: ${delivered(born[0]!)[0]!.split('\n')[0]}`)
    await shot('e2e-entregue-novo')

    // ---- the registry moves between the screen and the confirmation ----
    const registry = join(home, 'faults', 'faults.jsonl')
    const rewrite = (word: string, change: (line: Record<string, unknown>) => Record<string, unknown> | undefined): void => {
      const lines = readFileSync(registry, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
      const next = lines.flatMap(l => String(l.message).includes(word) ? change(l) ?? [] : l)
      writeFileSync(registry, next.map(l => `${JSON.stringify(l)}\n`).join(''))
    }

    // It changes: refused, said on the screen, the list reads again.
    await show()
    await choose('relogio', 'Alfa')
    rewrite('relogio', l => ({ ...l, message: 'relogio parou de outro jeito' }))
    await confirm()
    await page.locator('.fl-error', { hasText: 'não está mais no registro. Nada foi enviado. A lista foi atualizada' }).waitFor()
    await row('outro jeito').waitFor()
    assert.match(await page.locator('.fl-report').innerText(), /outro jeito/, 'the report shows the new text')
    await shot('e2e-recusa-mudou')

    // It leaves: refused, said in a toast, the row goes away.
    await choose('outro jeito', 'Alfa')
    rewrite('relogio', () => undefined)
    await confirm()
    await page.getByText('esta falha não está mais no registro. Nada foi enviado.').waitFor()
    await row('relogio').waitFor({ state: 'detached' })
    await shot('e2e-recusa-sumiu')
    assert.equal(allDelivered().length, 2, 'a refusal sends nothing')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      console.log(`tetherd cleanup: pid ${d.pid} ${r}`)
    }
    // A start that failed before the claim leaves its tetherd behind: found by the private home in its command line.
    for (const d of await findProcesses({ name: 'tetherd.exe', cmdIncludes: home })) console.log(`tetherd left over: pid ${d.pid} ${await killOwned(d, { tree: true })}`)
    if (process.env.FAULTS_KEEP === '1') console.log(`home kept: ${home}`)
    else {
      if (existsSync(home)) await removeHome(home).catch(() => {})
      if (existsSync(work)) await removeHome(work).catch(() => {})
    }
  }
})
