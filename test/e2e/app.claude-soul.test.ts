// E2E of a pane of the retired claude-soul agent (extensions/claude-soul), on for who already had its choice written, with everything real in the middle: the app (hidden window, own home and pipe) starts its own
// tetherd; the pane runs the hands (TETHER_HANDS_CMD), which connects to a Soul served on this machine and launches Claude Code with
// the Soul agent present, which also serves the model. Nothing touches the person's tether. Steps:
//   1. the profile (agent `claude-soul`, the hands' connection flags) is seeded in profiles.json; the pane is opened by the app's own
//      "+ Novo painel" dialog;
//   2. the test waits for Claude Code's prompt, answering the start dialogs the hands' fresh Claude home shows (folder trust,
//      development channels) with the keys the person would press;
//   3. a short message goes through the conductor (the Direto's send, as the person's app sends it);
//   4. the answer is read back through `last-answer` (the Stop hook's file) and must carry the word asked for;
//   5. the app and its tetherd are killed (panes inside tetherd: the agent dies too, as on a reboot); the app is opened again, the
//      pane comes back on the same session id with `--resume` in its command line, and a second message proves the context.
// Needs: a Soul serving on SOUL_HOST with the agent at SOUL_AGENT, and the hands at HANDS_CMD (defaults below are issue #81's bench).
// Run alone: node --test test/e2e/app.claude-soul.test.ts   (TETHER_* unset; one E2E at a time: the build is remade)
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
const SHOTS = process.env.SHOTS_DIR ?? 'C:/atrium/.tmp/issue-81/fotos'
const HANDS_CMD = process.env.CLAUDE_SOUL_HANDS_CMD ?? 'C:/Users/gugac/.local/node/node.exe C:/atrium/.tmp/issue-81/wt-soul-merge/bin/hands'
const SOUL_STORE = process.env.CLAUDE_SOUL_STORE ?? 'C:/Users/gugac/.soul'
const SOUL_HOST = process.env.CLAUDE_SOUL_HOST ?? 'http://localhost:47781'
const SOUL_AGENT = process.env.CLAUDE_SOUL_AGENT ?? 'C:/atrium/.tmp/issue-81/being'
const PROFILE = 'claude-soul-e2e'
const WORD = 'pong-81'
/** Claude Code counts a fullscreen session that dies within 10 s as a boot strike: no agent is killed younger than this. */
const MIN_UPTIME_MS = 11_000
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k)) env[k] = v
  delete env.NODE_TEST_CONTEXT
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_HANDS_CMD = HANDS_CMD
  // Panes inside tetherd: killing tetherd ends the agent, so the reopened app must resume it (--resume), not adopt it.
  env.TETHER_PANEL_HOST = '0'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('claude-soul: the hands opens Claude Code on a Soul agent, it answers through the conductor and resumes its session', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-claude-soul-work-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['claude-soul'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
    { id: PROFILE, name: 'Claude Code pelo hands (teste)', agent: 'claude-soul', args: ['-S', SOUL_STORE, '-H', SOUL_HOST, '-a', SOUL_AGENT] },
  ] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let slotId = ''
  const seen: string[] = []
  const note = (what: string): void => { seen.push(what); console.log(`# ${new Date().toLocaleTimeString('pt-BR', { hour12: false })} ${what}`) }

  const stateOf = async (): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)
  const screenOf = async (): Promise<string> => {
    const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
    if (!r) return ''
    const sc = new Screen(r.cols, r.rows)
    sc.write(r.data)
    return sc.text()
  }
  const connect = async (page: Page): Promise<void> => {
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    watcher?.close()
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
  }
  /** Waits for Claude Code's idle prompt, answering the start dialogs as the person would; returns when the prompt showed. */
  const awaitPrompt = async (what: string): Promise<number> => {
    let trustAnswered = false
    for (let quiet = 0, tries = 0; quiet < 4; await sleep(700)) {
      if (++tries > 300) throw new Error(`${what}: no prompt in 3.5 min; screen:\n${await screenOf()}`)
      const text = await screenOf()
      if (/trust this folder/i.test(text)) {
        if (!seen.includes('tela: confiança da pasta')) note('tela: confiança da pasta')
        quiet = 0
        if (/^\s*❯\s*Yes, I trust/m.test(text)) { if (!trustAnswered || tries % 4 === 0) { watcher!.input(slotId, '\r'); trustAnswered = true } } else watcher!.input(slotId, '\x1b[B')
        continue
      }
      if (showsDevChannels(text)) {
        if (!seen.includes('tela: canais de desenvolvimento')) note('tela: canais de desenvolvimento')
        quiet = 0
        if (tries % 3 === 0) watcher!.input(slotId, '\r')
        continue
      }
      quiet = /^❯/m.test(text) && (await stateOf())?.turn !== 'busy' ? quiet + 1 : 0
    }
    return Date.now()
  }
  const ext = async (page: Page, name: string, args: unknown): Promise<any> =>
    (await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'for-agents', name: n, args: a }), [name, args] as const))?.result
  /** Sends through the conductor (the Direto's send, the person's app as the client) and waits for a NEW last answer. */
  const askAgent = async (page: Page, text: string): Promise<string> => {
    const before = await ext(page, 'last-answer', { slotId })
    // The keys that answered the trust dialog count as the person typing: the conductor holds off for USER_QUIET_MS after them.
    let sent: any
    for (let i = 0; i < 30; i++) {
      sent = await ext(page, 'direct.send', { slot: slotId, text })
      if (sent?.ok || (sent?.reason !== 'with-user' && sent?.reason !== 'busy')) break
      if (i === 0) note(`envio adiado: ${String(sent?.reason)}`)
      await sleep(1_000)
    }
    assert.equal(sent?.ok, true, `direct.send refused: ${JSON.stringify(sent)}`)
    note(`enviado pelo condutor: "${text}" (proven=${String(sent.proven)})`)
    const deadline = Date.now() + 180_000
    for (;;) {
      const r = await ext(page, 'last-answer', { slotId })
      if (r && !r.none && r.at !== before?.at) { note(`resposta (${r.source}): ${String(r.text).slice(0, 200)}`); return String(r.text) }
      if (Date.now() > deadline) throw new Error(`no answer to "${text}" in 3 min; screen:\n${await screenOf()}`)
      await sleep(1_000)
    }
  }
  const shot = async (page: Page, name: string): Promise<void> => { await page.mouse.move(1, 1); await page.screenshot({ path: join(SHOTS, name) }) }

  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1280, 860) })
    await connect(page)
    await page.waitForFunction(id => window.__tether.profiles().some(p => p.id === id), PROFILE)

    // ---- 1. the pane, opened by the app's own dialog with the seeded profile ----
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
    assert.equal(first.kind, 'claude-soul')
    const cmd1 = (await identify(first.pid))?.cmd ?? ''
    note(`guia aberta ${slotId}, pid ${first.pid}: ${cmd1.replace(/--settings\s+\S+/, '--settings …').slice(0, 400)}`)
    assert.match(cmd1, /launch claude --(?: |$)/, 'the hands launches claude')
    await shot(page, '01-guia-aberta.png')

    // ---- 2. Claude Code's prompt ----
    let readyAt = await awaitPrompt('first start')
    note('Claude Code no prompt')
    await shot(page, '02-claude.png')

    // ---- 3 and 4. a message through the conductor, the answer through last-answer ----
    const answer = await askAgent(page, `Responda só: ${WORD}`)
    assert.ok(answer.includes(WORD), `the answer carries ${WORD}: ${answer}`)
    await shot(page, '03-resposta.png')
    const bound = (await stateOf())?.binding?.sessionId
    assert.ok(bound, 'the pane is bound to a session')
    note(`sessão ${bound}`)

    // ---- 5. the app and its tetherd die; the reopened app resumes the session ----
    await sleep(Math.max(0, readyAt + MIN_UPTIME_MS - Date.now()))
    watcher?.close(); watcher = undefined
    await killElectron(app, root)
    app = undefined
    assert.equal(await killOwned(daemons.at(-1)!, { tree: true }), 'killed', 'the first tetherd is killed by identity')
    note('app e tetherd mortos')
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1280, 860) })
    await connect(page)
    let back: SlotState | undefined
    for (let i = 0; i < 240; i++) { back = await stateOf(); if (back?.pid && back.pid !== first.pid) break; await sleep(500) }
    assert.ok(back?.pid && back.pid !== first.pid, `the pane came back with a new process: ${JSON.stringify(back)}`)
    const cmd2 = (await identify(back.pid))?.cmd ?? ''
    note(`retomada pid ${back.pid}: ${cmd2.replace(/--settings\s+\S+/, '--settings …').slice(0, 400)}`)
    assert.ok(cmd2.includes(`--resume ${bound}`) || cmd2.includes(`--resume "${bound}"`), `resumed with --resume ${bound}: ${cmd2}`)
    if (!(await page.evaluate(() => window.__tether.panelIds())).includes(slotId)) await page.evaluate(id => (window.__tether as any).openSlot?.(id), slotId)
    readyAt = await awaitPrompt('resume')
    assert.equal((await stateOf())?.binding?.sessionId, bound, 'same session id in the binding')
    const again = await askAgent(page, 'Qual palavra eu pedi para você responder antes? Responda só a palavra.')
    assert.ok(again.includes(WORD), `the resumed session remembers ${WORD}: ${again}`)
    await shot(page, '04-retomada.png')
    await sleep(Math.max(0, readyAt + MIN_UPTIME_MS - Date.now()))
  } finally {
    console.log(`# visto:\n${seen.map(s => `  - ${s}`).join('\n')}`)
    try { if (slotId && watcher) await watcher.request({ t: 'stop', slotId }) } catch { /* tetherd gone */ }
    watcher?.close()
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    await removeHome(home)
  }
})
