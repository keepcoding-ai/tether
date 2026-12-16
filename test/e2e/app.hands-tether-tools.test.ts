// E2E probe (issue #83, p1): in a real `hands` pane (the door to a remote Soul agent), does the agent see the `agents_*` tools of
// the tether MCP? Everything real: hidden app with own home/pipe/tetherd, the installed hands (no TETHER_HANDS_CMD: the real
// resolution), a Soul served on this machine. The test records the agent's own answer and the evidence; it does NOT assert that
// `agents_*` appear: a missing one is a finding, and the test then looks for where it is lost (slot command, hands /mcp).
// Run alone: node --test test/e2e/app.hands-tether-tools.test.ts   (TETHER_* unset; one E2E at a time)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, identify, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'
import { showsDevChannels } from './startup-dialogs.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): { id: string }[] }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-83/p1'
const SOUL_STORE = process.env.HANDS_TOOLS_STORE ?? 'C:/Users/gugac/.soul'
const SOUL_HOST = process.env.HANDS_TOOLS_HOST ?? 'http://localhost:47781'
const SOUL_AGENT = process.env.HANDS_TOOLS_AGENT ?? 'C:/atrium/.tmp/issue-81/being'
const PROFILE = 'hands-tools-e2e'
const QUESTION = "Liste, uma por linha, os nomes exatos das suas ferramentas que começam com mcp__tether__agents_. Depois escreva FIM-P1 numa linha sozinha. Não chame nenhuma ferramenta."
const END = 'FIM-P1'
const REQUIRED = ['mcp__tether__agents_list', 'mcp__tether__agents_open', 'mcp__tether__agents_send', 'mcp__tether__agents_last_answer']
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
/** Evidence carries no keys: any header/token-looking value is blanked. */
const scrub = (s: string): string => s
  .replace(/(Bearer\s+)[^\s"']+/gi, '$1***')
  .replace(/((?:KEY|TOKEN|SECRET|Authorization)[A-Za-z_]*["']?\s*[=:]\s*["']?)[^\s"',}]+/gi, '$1***')

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k) && !/^HANDS_/i.test(k)) env[k] = v
  delete env.NODE_TEST_CONTEXT
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_PANEL_HOST = '0'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('hands: does the remote agent see the tether `agents_*` tools?', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-hands-tools-work-'))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
    { id: PROFILE, name: 'Hands (teste de ferramentas)', agent: 'hands', args: ['-S', SOUL_STORE, '-H', SOUL_HOST, '-a', SOUL_AGENT] },
  ] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let slotId = ''
  const seen: string[] = []
  const note = (what: string): void => { seen.push(what); console.log(`# ${new Date().toLocaleTimeString('pt-BR', { hour12: false })} ${what}`) }
  const save = (name: string, text: string): void => writeFileSync(join(EVIDENCE, name), scrub(text))

  const stateOf = async (): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)
  const screenOf = async (): Promise<string> => {
    const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
    if (!r) return ''
    const sc = new Screen(r.cols, r.rows)
    sc.write(r.data)
    return sc.text()
  }
  const ext = async (page: Page, name: string, args: unknown): Promise<any> =>
    (await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'for-agents', name: n, args: a }), [name, args] as const))?.result

  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1280, 860) })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    await page.waitForFunction(id => window.__tether.profiles().some(p => p.id === id), PROFILE)

    // ---- the pane, opened by the app's own dialog ----
    const before = await page.evaluate(() => window.__tether.panelIds())
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click(`#dlg-new .ch-item[data-id="${PROFILE}"]`)
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
    await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
    slotId = (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
    for (let i = 0; i < 120 && !(await stateOf())?.pid; i++) await sleep(500)
    const first = await stateOf()
    assert.ok(first?.pid, `the pane did not start: ${JSON.stringify(first)}`)
    assert.equal(first.kind, 'hands')
    const cmd = (await identify(first.pid))?.cmd ?? ''
    save('slot-command.txt', cmd.replace(/--settings\s+\S+/, '--settings …'))
    note(`guia aberta ${slotId}, pid ${first.pid}; --mcp-config na linha: ${/--mcp-config/.test(cmd)}; --channels: ${/--channels/.test(cmd)}`)
    await page.mouse.move(1, 1)

    // ---- wait for the prompt, answering start dialogs as the person would ----
    let trustAnswered = false
    for (let quiet = 0, tries = 0, last = ''; quiet < 6; await sleep(700)) {
      if (++tries > 300) throw new Error(`no prompt in 3.5 min; screen:\n${await screenOf()}`)
      const text = await screenOf()
      if (/trust this folder|trust the files|Yes, I trust/i.test(text)) {
        if (!seen.includes('tela: confiança da pasta')) note('tela: confiança da pasta')
        quiet = 0
        if (/^\s*❯\s*(1\.\s*)?Yes/m.test(text)) { if (!trustAnswered || tries % 4 === 0) { watcher.input(slotId, '\r'); trustAnswered = true } } else watcher.input(slotId, '\x1b[B')
        continue
      }
      if (showsDevChannels(text)) {
        if (!seen.includes('tela: canais de desenvolvimento')) note('tela: canais de desenvolvimento')
        quiet = 0
        if (tries % 3 === 0) watcher.input(slotId, '\r')
        continue
      }
      const st = await stateOf()
      quiet = text === last && st?.turn !== 'busy' && /▪ connected/.test(text) ? quiet + 1 : 0
      last = text
    }
    save('screen-before.txt', await screenOf())
    note('hands estável na tela')

    // ---- ask ----
        let sent: any
    for (let i = 0; i < 40; i++) {
      sent = await ext(page, 'direct.send', { slot: slotId, text: QUESTION })
      if (sent?.ok || (sent?.reason !== 'with-user' && sent?.reason !== 'busy')) break
      if (i === 0) note(`envio adiado: ${String(sent?.reason)}`)
      await sleep(1_000)
    }
    assert.equal(sent?.ok, true, `direct.send refused: ${JSON.stringify(sent)}`)
    note(`enviado (proven=${String(sent.proven)})`)
    // The hands reports no turn events, so read the pane's text in a loop until FIM-P1 shows beyond its one echo in the question.
    let answer = ''
    const paneText = (): Promise<string> => page.evaluate(id => (window.__tether as any).text(id) as string, slotId)
    const count = (t: string): number => t.split(END).length - 1
    const deadline = Date.now() + 240_000
    for (;;) {
      answer = await paneText()
      if (count(answer) >= 2) break
      if (Date.now() > deadline) { note('FIM-P1 não apareceu em 4 min'); break }
      await sleep(2_000)
    }
    note('resposta lida da tela do painel')
    await sleep(1_500)
    save('answer.txt', answer)
    save('screen-after.txt', await screenOf())
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(EVIDENCE, 'guia.png') })

    const mentioned = [...new Set(answer.slice(Math.max(0, answer.lastIndexOf('Não chame nenhuma'))).match(/(?:mcp__)?tether__[a-z_]+/g)?.map(n => n.replace(/^(?:mcp__)?/, 'mcp__')) ?? [])]
    const agentsTools = mentioned.filter(n => /agents_/.test(n))
    note(`ferramentas com tether na resposta: ${mentioned.join(', ') || '(nenhuma)'}`)
    note(`AGENTS_* VISTAS: ${agentsTools.length > 0 ? 'SIM: ' + agentsTools.join(', ') : 'NAO'}`)
    save('result.txt', `agents_* seen: ${agentsTools.length > 0 ? 'YES' : 'NO'}\nlist: ${mentioned.join(', ')}\n\nanswer:\n${answer}\n`)
    for (const need of REQUIRED) assert.ok(mentioned.includes(need), `the answer lists ${need}: ${mentioned.join(", ")}`)
  } finally {
    console.log(`# visto:\n${seen.map(s => `  - ${s}`).join('\n')}`)
    try { if (slotId && watcher) await watcher.request({ t: 'stop', slotId }) } catch { /* tetherd gone */ }
    watcher?.close()
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    await removeHome(home)
  }
})
