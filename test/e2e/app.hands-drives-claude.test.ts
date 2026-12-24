// E2E probe (issue #83, p2): the Soul agent of a real `hands` pane opens a guia of another engine through the tether MCP, sends a task and reads the answer.
// (p1 text follows) In a real `hands` pane, does the agent see the `agents_*` tools of
// the tether MCP? Everything real: hidden app with own home/pipe/tetherd, the installed hands (no TETHER_HANDS_CMD: the real
// resolution), a Soul served on this machine. The test records the agent's own answer and the evidence; it does NOT assert that
// `agents_*` appear: a missing one is a finding, and the test then looks for where it is lost (slot command, hands /mcp).
// Run alone: node --test test/e2e/app.hands-tether-tools.test.ts   (TETHER_* unset; one E2E at a time)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-83/p2b'
const SOUL_STORE = process.env.HANDS_TOOLS_STORE ?? 'C:/Users/gugac/.soul'
const SOUL_HOST = process.env.HANDS_TOOLS_HOST ?? 'http://localhost:47781'
const SOUL_AGENT = process.env.HANDS_TOOLS_AGENT ?? 'C:/atrium/.tmp/issue-81/being'
const PROFILE = 'hands-drives-e2e'
const CS_PROFILE = 'claude-soul-drives-e2e'
const KIND = process.env.DRIVES_KIND ?? 'claude-soul'
// HANDS_MODE=careful keeps the hands' default mode (to see its approval question); default skips approvals.
const MODE_ARGS = process.env.HANDS_MODE === 'careful' ? [] : ['--dangerously-skip-permissions']
const OPEN_ARGS = KIND === 'claude-soul' ? `kind "claude-soul" e profile "${CS_PROFILE}" (sem model)` : 'kind "claude" e model "haiku"'
const TASK = `Use as ferramentas mcp__tether__agents_*: (1) abra uma guia do Claude Code com agents_open, ${OPEN_ARGS}, brief "Responda só com a palavra pong-83"; (2) leia a resposta SÓ com agents_last_answer na guia aberta, nunca com agents_read_screen; "ainda não tem resposta" NÃO é erro: espere uns 10 segundos e tente de novo, até 12 vezes; (3) escreva numa linha sozinha RESPOSTA-DO-CLAUDE: <o texto que o agents_last_answer devolveu>. Só se uma ferramenta RECUSAR de verdade (não a falta de resposta), escreva numa linha sozinha ERRO-DA-FERRAMENTA: <a mensagem exata> e pare.`
const GOAL = /RESPOSTA-DO-CLAUDE: pong-83/
/** A call of agents_read_screen drawn on the hands' screen (the task's own text names the tool too, never at a line's start after a dot). */
const READ_SCREEN_CALL = /^\s*[●⏺]\s*(?:mcp__tether__)?agents_read_screen\b/m
/** What each agents_last_answer call returned, as the hands draws it: the call's line and the few lines under it. */
const lastAnswers = (text: string): string[] => {
  const lines = text.split('\n')
  const out: string[] = []
  lines.forEach((l, i) => { if (/^\s*[●⏺]\s*(?:mcp__tether__)?agents_last_answer\b/.test(l)) out.push(lines.slice(i, i + 4).join('\n')) })
  return out
}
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

test('hands drives a guia of another engine through the tether MCP', { timeout: 1_500_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-hands-drives-work-'))
  const soulArgs = ['-S', SOUL_STORE, '-H', SOUL_HOST, '-a', SOUL_AGENT]
  // claude-soul is retired: on only with its choice written.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['hands', 'claude-soul'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
    { id: PROFILE, name: 'Hands (teste)', agent: 'hands', args: [...soulArgs, ...MODE_ARGS] },
    { id: CS_PROFILE, name: 'Claude Code pelo hands (teste)', agent: 'claude-soul', args: soulArgs },
  ] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let slotId = ''
  const seen: string[] = []
  const approvals: string[] = []
  const note = (what: string): void => { seen.push(what); console.log(`# ${new Date().toLocaleTimeString('pt-BR', { hour12: false })} ${what}`) }
  const save = (name: string, text: string): void => writeFileSync(join(EVIDENCE, name), scrub(text))
  const render = (r: any): string => { if (!r) return ''; const sc = new Screen(r.cols, r.rows); sc.write(r.data); return sc.text() }
  const slots = async (): Promise<SlotState[]> => (await watcher!.request({ t: 'list' })).slots ?? []
  const stateOf = async (): Promise<SlotState | undefined> => (await slots()).find(s => s.slotId === slotId)
  const screenOf = async (id = slotId): Promise<string> => render((await watcher!.request({ t: 'read-screen', slotId: id })).screen)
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
    await page.mouse.move(1, 1)
    note(`hands aberto ${slotId}; modo: ${MODE_ARGS.length ? 'sem aprovações' : 'careful (padrão)'}`)

    // Answers what asks for an answer on a pane, by the keys the person would press; every one is recorded.
    const answerDialogs = async (id: string, label: string, text: string, st: { trust: number; chan: number; appr: number }, tries: number): Promise<boolean> => {
      // Only a pane that shows the dialog AS ITS OWN LIVE MENU (the options with the cursor) is answered: the hands' text may narrate it.
      if (label !== 'hands' && /Quick safety check|trust this folder/i.test(text) && /^\s*❯\s*(No, exit|Yes, I trust)/m.test(text)) {
        if (st.trust++ === 0) { approvals.push(`${label}: confiança da pasta -> Yes`); note(`${label}: tela de confiança da pasta`) }
        if (/^\s*❯\s*Yes/m.test(text)) watcher!.input(id, '\r'); else if (st.trust % 3 === 1) watcher!.input(id, '\x1b[B')
        return true
      }
      if (showsDevChannels(text)) {
        if (st.chan++ === 0) { approvals.push(`${label}: canais de desenvolvimento -> Enter`); note(`${label}: canais de desenvolvimento`) }
        if (tries % 3 === 0) watcher!.input(id, '\r')
        return true
      }
      // A tool approval: a menu with "Yes" / "No" options and a question (the hands' own text is recorded as seen).
      if (/Do you want to|Allow this|Permission required|Approve/i.test(text) && /\bYes\b/.test(text) && /\bNo\b/.test(text) && /^\s*[❯>]\s*(1\.\s*)?Yes/m.test(text)) {
        const lines = text.split('\n').map(l => l.trimEnd()).filter(Boolean)
        const at = lines.findIndex(l => /Do you want to|Allow this|Permission required|Approve/i.test(l))
        const q = lines.slice(Math.max(0, at - 3), at + 8).join(' | ')
        if (st.appr++ === 0 || tries % 10 === 0) { approvals.push(`${label}: APROVAÇÃO "${q}" -> Enter (Yes)`); note(`${label}: aprovação: ${q}`) }
        if (tries % 2 === 0) watcher!.input(id, '\r')
        return true
      }
      return false
    }

    // ---- wait for the hands prompt ----
    const hst = { trust: 0, chan: 0, appr: 0 }
    for (let quiet = 0, tries = 0, last = ''; quiet < 6; await sleep(700)) {
      if (++tries > 300) throw new Error(`no prompt in 3.5 min; screen:\n${await screenOf()}`)
      const text = await screenOf()
      if (await answerDialogs(slotId, 'hands', text, hst, tries)) { quiet = 0; continue }
      const st = await stateOf()
      quiet = text === last && st?.turn !== 'busy' && /▪ connected/.test(text) ? quiet + 1 : 0
      last = text
    }
    save('hands-screen-before.txt', await screenOf())
    note('hands estável na tela')

    // ---- the gift of a desk, by the real gesture of the pill menu ----
    const deskId = await page.evaluate(() => (window.__tether as any).activeDesk() as string)
    await page.locator(`#desk-switch .seg[data-desk="${deskId}"]`).click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    await page.locator('#ctx-menu > li', { hasText: /^\s*Dar a mesa a um agente…\s*$/ }).click()
    await page.locator('dialog.picker input').waitFor({ state: 'visible' })
    const labels = await page.locator('dialog.picker li.pk-item .pk-label').allInnerTexts()
    note(`agentes no seletor: ${labels.join(' | ')}`)
    await page.locator('dialog.picker li.pk-item').first().click()
    await page.locator('dialog.ask[data-dialog="for-agents.give-desk"]').waitFor()
    await page.locator('dialog.ask[data-dialog="for-agents.give-desk"] button.choice[data-choice="give"]').click()
    await page.waitForFunction(() => document.querySelector('dialog.ask[data-dialog="for-agents.give-desk"]') === null)
    await page.mouse.move(1, 1)
    note(`mesa ${deskId} dada ao agente do hands`)
    await sleep(3_000)

    // ---- the task ----
    let sent: any
    for (let i = 0; i < 40; i++) {
      sent = await ext(page, 'direct.send', { slot: slotId, text: TASK })
      if (sent?.ok || (sent?.reason !== 'with-user' && sent?.reason !== 'busy')) break
      if (i === 0) note(`envio adiado: ${String(sent?.reason)}`)
      await sleep(1_000)
    }
    assert.equal(sent?.ok, true, `direct.send refused: ${JSON.stringify(sent)}`)
    note('tarefa enviada ao agente do hands')

    const paneText = (id: string): Promise<string> => page.evaluate(i => (window.__tether as any).text(i) as string, id)
    const cst = { trust: 0, chan: 0, appr: 0 }
    const deadline = Date.now() + 420_000
    let answer = '', childId = '', childKind = '', toolError = '', readScreenSeen = ''
    for (let tries = 0; ; tries++, await sleep(1_500)) {
      const htext = await screenOf()
      await answerDialogs(slotId, 'hands', htext, hst, tries)
      const kids = (await slots()).filter(s => s.slotId !== slotId && (s.kind === 'claude' || s.kind === 'claude-soul'))
      if (kids[0] && kids[0].slotId !== childId) { childId = kids[0].slotId; childKind = kids[0].kind; note(`guia nova: ${childKind} ${childId}`) }
      // The child gets no answer from the test: its trust dialog is the conductor's boot, its brief the tether's delivery.
      if (childId) { const ct = await screenOf(childId); if (/Quick safety check/i.test(ct) && cst.trust++ === 0) note(`filha(${childKind}): tela de confiança da pasta (o condutor responde)`); if (tries % 20 === 0) save('child-screen-progress.txt', ct) }
      answer = await paneText(slotId)
      if (!readScreenSeen && READ_SCREEN_CALL.test(answer + '\n' + htext)) { readScreenSeen = (answer + '\n' + htext).match(READ_SCREEN_CALL)![0]; note('o agente chamou agents_read_screen') }
      // The task's own text, echoed in the pane, says `ERRO-DA-FERRAMENTA: <a mensagem exata>` (wrapped at any column): a real one never starts with `<`.
      const err = answer.match(/ERRO-DA-FERRAMENTA:[^\n]*/g)?.find(l => !/ERRO-DA-FERRAMENTA:\s*(<|$)/.test(l))
      if (err) { toolError = err; note(`ERRO relatado pelo agente: ${err}`); break }
      if (GOAL.test(answer)) break
      if (Date.now() > deadline) { note('RESPOSTA-DO-CLAUDE: pong-83 não apareceu em 7 min'); break }
    }
    await sleep(1_500)
    save('hands-answer.txt', answer)
    save('hands-screen-after.txt', await screenOf())
    if (childId) save('child-screen.txt', await screenOf(childId))
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(EVIDENCE, 'print.png') })
    save('approvals.txt', approvals.length ? approvals.join('\n') + '\n' : '(nenhuma aprovação vista)\n')
    const all = await slots()
    save('slots.txt', all.map(s => `${s.slotId} kind=${s.kind} status=${s.status} turn=${s.turn}`).join('\n') + '\n')

    // ---- which MCP server failed? ask the hands for /mcp ----
    try {
      await sleep(3_000)
      watcher.input(slotId, '/mcp\r')
      await sleep(6_000)
      save('hands-mcp.txt', await screenOf())
      watcher.input(slotId, '\x1b')
    } catch (e) { note(`/mcp falhou: ${String(e)}`) }

    save('result.txt', `kind=${KIND} mode=${MODE_ARGS.length ? 'skip' : 'careful'}\nchild=${childKind} ${childId}\ntoolError=${toolError}\ngoal=${GOAL.test(answer)}\napprovals:\n${approvals.join('\n')}\n`)
    assert.ok(childId, `no new claude/claude-soul guia appeared (toolError: ${toolError})`)
    assert.ok(GOAL.test(answer), `the hands agent did not write RESPOSTA-DO-CLAUDE: pong-83 (${toolError})`)
    const finalText = answer + '\n' + (await screenOf())
    assert.equal(readScreenSeen || (READ_SCREEN_CALL.exec(finalText)?.[0] ?? ''), '', 'the hands agent read the child with agents_read_screen')
    const answers = lastAnswers(finalText)
    note(`agents_last_answer visto ${answers.length}x; o último: ${JSON.stringify(answers.at(-1) ?? '')}`)
    assert.ok(answers.some(a => a.includes('pong-83')), `agents_last_answer never returned pong-83: ${JSON.stringify(answers)}`)
    assert.ok(!/raw["']?\s*:\s*true/.test(answer), 'the hands agent needed agents_send raw: true')
    assert.ok(!approvals.some(a => a.startsWith('filha')), `the test answered the child: ${approvals.join('; ')}`)
  } finally {
    console.log(`# visto:\n${seen.map(s => `  - ${s}`).join('\n')}`)
    try { if (watcher) for (const s of await slots()) await watcher.request({ t: 'stop', slotId: s.slotId }) } catch { /* tetherd gone */ }
    watcher?.close()
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    try { save('tetherd.log', readFileSync(join(home, 'tetherd.log'), 'utf8')) } catch (e) { console.log(`# tetherd.log: ${String(e)}`) }
    await removeHome(home)
  }
})
