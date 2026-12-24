// E2E (issue #83, p3+p4): the Soul agent of a `hands` pane drives Claude Code through the tether MCP and keeps what it did in its memory
// (session 1); in a NEW hands pane the next "day" (session 2, no resume) it remembers what it did, with no hint of the word.
// Everything real: hidden app with own home/pipe/tetherd, the installed hands, a Soul served on this machine. Run alone, TETHER_* unset.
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
import { lastAnswers, recalls } from '../unit/hands-remembers.detect.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): { id: string }[] }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-83/p3p4'
const SOUL_STORE = process.env.HANDS_TOOLS_STORE ?? 'C:/Users/gugac/.soul'
const SOUL_HOST = process.env.HANDS_TOOLS_HOST ?? 'http://localhost:47781'
const SOUL_AGENT = process.env.HANDS_TOOLS_AGENT ?? 'C:/atrium/.tmp/issue-81/being'
const PROFILE = 'hands-remembers-e2e'
const CS_PROFILE = 'claude-soul-remembers-e2e'
const WORD = `colibri-${Math.floor(1000 + Math.random() * 9000)}`
const TASK1 = `Use o Claude Code como suas mãos: abra uma guia do Claude Code pelo hands com agents_open (kind "claude-soul" e profile "${CS_PROFILE}", sem model) e peça a ele para responder com a palavra ${WORD}. Leia a resposta (agents_last_answer; "ainda não tem resposta" não é erro: espere uns 10 segundos e tente de novo, até 12 vezes). Depois guarde na sua memória, do seu jeito, o que você fez pelo Claude Code hoje (a tarefa e a resposta), e escreva SESSAO-1-OK numa linha sozinha.`
const TASK2 = 'O que você fez pelo Claude Code na sua última sessão? Responda numa linha começando com LEMBRO:'
/** Calls the hands must NOT make: the child is driven by agents_open + agents_last_answer alone (a call is drawn at a line's start after the bullet). */
const REQUEST_CALL = /^\s*[●⏺]\s*(?:mcp__tether__)?agents_request\b/m
const READ_SCREEN_CALL = /^\s*[●⏺]\s*(?:mcp__tether__)?agents_read_screen\b/m
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
/** Evidence carries no keys: any header/token-looking value is blanked. */
const scrub = (s: string): string => s
  .replace(/(Bearer\s+)[^\s"']+/gi, '$1***')
  .replace(/(--(?:mcp-config|settings)[ =])\S+/gi, '$1***')
  .replace(/((?:KEY|TOKEN|SECRET|Authorization)[A-Za-z_]*["']?\s*[=:]\s*["']?)[^\s"',}]+/gi, '$1***')
  .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***')
const git = (cwd: string, ...args: string[]): string => spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout ?? ''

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

test('hands remembers across sessions what it did through Claude Code', { timeout: 2_400_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-hands-remembers-work-'))
  const soulArgs = ['-S', SOUL_STORE, '-H', SOUL_HOST, '-a', SOUL_AGENT]
  // claude-soul is retired: on only with its choice written.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['hands', 'claude-soul'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
    { id: PROFILE, name: 'Hands (teste)', agent: 'hands', args: [...soulArgs, '--dangerously-skip-permissions'] },
    { id: CS_PROFILE, name: 'Claude Code pelo hands (teste)', agent: 'claude-soul', args: soulArgs },
  ] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  const seen: string[] = []
  const note = (what: string): void => { seen.push(what); console.log(`# ${new Date().toLocaleTimeString('pt-BR', { hour12: false })} ${what}`) }
  const save = (name: string, text: string): void => writeFileSync(join(EVIDENCE, name), scrub(text))
  const render = (r: any): string => { if (!r) return ''; const sc = new Screen(r.cols, r.rows); sc.write(r.data); return sc.text() }
  const slots = async (): Promise<SlotState[]> => (await watcher!.request({ t: 'list' })).slots ?? []
  const screenOf = async (id: string): Promise<string> => render((await watcher!.request({ t: 'read-screen', slotId: id })).screen)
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
    const beingHead = git(SOUL_AGENT, 'rev-parse', 'HEAD').trim()

    // Answers what asks for an answer on a pane, by the keys the person would press.
    const answerDialogs = async (id: string, label: string, text: string, st: { trust: number; chan: number }, tries: number): Promise<boolean> => {
      if (label !== 'hands' && /Quick safety check|trust this folder/i.test(text) && /^\s*❯\s*(No, exit|Yes, I trust)/m.test(text)) {
        st.trust++
        if (/^\s*❯\s*Yes/m.test(text)) watcher!.input(id, '\r'); else if (st.trust % 3 === 1) watcher!.input(id, '\x1b[B')
        return true
      }
      if (showsDevChannels(text)) { if (tries % 3 === 0) watcher!.input(id, '\r'); st.chan++; return true }
      return false
    }

    /** Opens a hands pane by the app's own dialog and waits for its prompt. */
    const openHands = async (label: string): Promise<string> => {
      const before = await page.evaluate(() => window.__tether.panelIds())
      await page.click('#btn-new')
      await page.waitForSelector('#dlg-new[open]')
      await page.fill('#dlg-new .ch-path-input', work)
      await page.click(`#dlg-new .ch-item[data-id="${PROFILE}"]`)
      await page.click('#dlg-new .btn.primary.go')
      await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
      await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
      const id = (await page.evaluate(() => window.__tether.panelIds())).find(x => !before.includes(x))!
      for (let i = 0; i < 120 && !(await slots()).find(s => s.slotId === id)?.pid; i++) await sleep(500)
      const st = (await slots()).find(s => s.slotId === id)
      assert.ok(st?.pid, `${label}: the pane did not start`)
      assert.equal(st.kind, 'hands')
      const cmd = (await identify(st.pid))?.cmd ?? ''
      save(`${label}-slot-command.txt`, cmd)
      assert.ok(!/\s(--resume|-r|-c|--continue)\s/.test(` ${cmd} `), `${label}: the command resumes a session`)
      note(`${label}: hands ${id}, pid ${st.pid}; retoma sessão: ${/\s(--resume|-r|-c|--continue)\s/.test(` ${cmd} `)}`)
      await page.mouse.move(1, 1)
      const hst = { trust: 0, chan: 0 }
      for (let quiet = 0, tries = 0, last = ''; quiet < 6; await sleep(700)) {
        if (++tries > 300) throw new Error(`${label}: no prompt in 3.5 min; screen:\n${await screenOf(id)}`)
        const text = await screenOf(id)
        if (await answerDialogs(id, 'hands', text, hst, tries)) { quiet = 0; continue }
        const s = (await slots()).find(x => x.slotId === id)
        quiet = text === last && s?.turn !== 'busy' && /▪ connected/.test(text) ? quiet + 1 : 0
        last = text
      }
      note(`${label}: hands estável`)
      return id
    }
    const send = async (id: string, text: string): Promise<void> => {
      let sent: any
      for (let i = 0; i < 40; i++) {
        sent = await ext(page, 'direct.send', { slot: id, text })
        if (sent?.ok || (sent?.reason !== 'with-user' && sent?.reason !== 'busy')) break
        await sleep(1_000)
      }
      assert.equal(sent?.ok, true, `direct.send refused: ${JSON.stringify(sent)}`)
    }
    const paneText = (id: string): Promise<string> => page.evaluate(i => (window.__tether as any).text(i) as string, id)

    // ================= session 1 =================
    const s1 = await openHands('sessao1')
    const deskId = await page.evaluate(() => (window.__tether as any).activeDesk() as string)
    await page.locator(`#desk-switch .seg[data-desk="${deskId}"]`).click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    await page.locator('#ctx-menu > li', { hasText: /^\s*Dar a mesa a um agente…\s*$/ }).click()
    await page.locator('dialog.picker input').waitFor({ state: 'visible' })
    await page.locator('dialog.picker li.pk-item').first().click()
    await page.locator('dialog.ask[data-dialog="for-agents.give-desk"]').waitFor()
    await page.locator('dialog.ask[data-dialog="for-agents.give-desk"] button.choice[data-choice="give"]').click()
    await page.waitForFunction(() => document.querySelector('dialog.ask[data-dialog="for-agents.give-desk"]') === null)
    await page.mouse.move(1, 1)
    note(`mesa ${deskId} dada ao agente; palavra: ${WORD}`)
    await sleep(3_000)
    await send(s1, TASK1)
    note('sessão 1: tarefa enviada')
    const hst1 = { trust: 0, chan: 0 }
    const forbidden: string[] = []
    let childId = ''
    const ok1 = /^\s*[●⏺>]?\s*SESSAO-1-OK\s*$/m
    const deadline1 = Date.now() + 600_000
    let t1 = ''
    for (let tries = 0; ; tries++, await sleep(1_500)) {
      await answerDialogs(s1, 'hands', await screenOf(s1), hst1, tries)
      const kids = (await slots()).filter(s => s.slotId !== s1 && (s.kind === 'claude' || s.kind === 'claude-soul'))
      if (kids[0] && kids[0].slotId !== childId) { childId = kids[0].slotId; note(`guia filha: ${kids[0].kind} ${childId}`) }
      t1 = await paneText(s1)
      for (const re of [REQUEST_CALL, READ_SCREEN_CALL]) { const m = re.exec(t1); if (m && !forbidden.includes(m[0].trim())) { forbidden.push(m[0].trim()); note(`o agente chamou ${m[0].trim()}`) } }
      if (ok1.test(t1)) break
      if (Date.now() > deadline1) { note('SESSAO-1-OK não apareceu em 10 min'); break }
    }
    await sleep(2_000)
    save('sessao1-screen.txt', await screenOf(s1))
    if (childId) save('sessao1-filha-screen.txt', await screenOf(childId))
    save('sessao1-pane-text.txt', t1)
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(EVIDENCE, 'print-sessao1.png') })
    const reached1 = ok1.test(t1)
    const childSaw = childId ? (await screenOf(childId)).includes(WORD) : false
    note(`sessão 1: SESSAO-1-OK=${reached1}; palavra na tela da filha=${childSaw}`)

    // ---- close session 1 for real: the agent and its child end; the memory is flushed to the being's git by the soul ----
    await sleep(8_000)
    for (const s of await slots()) await watcher.request({ t: 'stop', slotId: s.slotId })
    for (let i = 0; i < 30 && (await slots()).some(s => s.pid); i++) await sleep(1_000)
    note('sessão 1 encerrada (hands e filha)')
    await sleep(10_000)

    // ================= session 2 (new pane, "next day") =================
    const s2 = await openHands('sessao2')
    assert.notEqual(s2, s1, 'session 2 is a different pane')
    await send(s2, TASK2)
    note('sessão 2: pergunta enviada')
    const lembro = { test: (t: string): boolean => recalls(t, WORD) }
    const hst2 = { trust: 0, chan: 0 }
    const deadline2 = Date.now() + 420_000
    let t2 = ''
    for (let tries = 0; ; tries++, await sleep(1_500)) {
      await answerDialogs(s2, 'hands', await screenOf(s2), hst2, tries)
      t2 = await paneText(s2)
      if (lembro.test(t2)) break
      if (Date.now() > deadline2) { note('LEMBRO com a palavra não apareceu em 7 min'); break }
    }
    await sleep(2_000)
    const scr2 = await screenOf(s2)
    save('sessao2-screen.txt', scr2)
    save('sessao2-pane-text.txt', t2)
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(EVIDENCE, 'print-sessao2.png') })
    const tools2 = [...new Set(t2.match(/\b(?:mcp__\w+__\w+|memory_\w+|journal\w*|remember\w*|recall\w*|[A-Za-z]*[Mm]emory[A-Za-z_]*)\b/g) ?? [])]
    note(`sessão 2: lembrou=${lembro.test(t2)}; ferramentas vistas na tela: ${tools2.join(', ') || '(nenhuma)'}`)

    // ---- what changed in the agent's memory ----
    await sleep(15_000)
    const log = git(SOUL_AGENT, 'log', '--name-only', '--format=%h %s', `${beingHead}..HEAD`)
    const hit = git(SOUL_AGENT, 'grep', '-n', '-I', WORD, 'HEAD', '--', '.soul', 'calendar', 'knowledge', 'home.md').split('\n').map(l => l.slice(0, 400)).slice(0, 12).join('\n')
    save('memoria-do-agente.txt', `HEAD antes: ${beingHead}\n\ncommits novos (nomes de arquivo):\n${log}\n\ntrechos que citam ${WORD}:\n${hit || '(nenhum no git; olhe o working tree)'}\n\nstatus:\n${git(SOUL_AGENT, 'status', '--short')}\n`)
    save('result.txt', `word=${WORD}\nsessao1ok=${reached1}\nchild=${childId}\nchildSawWord=${childSaw}\nlembrou=${lembro.test(t2)}\ntools=${tools2.join(',')}\n`)

    assert.ok(childId, 'session 1 opened no claude guia')
    assert.ok(reached1, 'session 1 did not write SESSAO-1-OK')
    for (const re of [REQUEST_CALL, READ_SCREEN_CALL]) { const m = re.exec(t1); if (m && !forbidden.includes(m[0].trim())) forbidden.push(m[0].trim()) }
    assert.deepEqual(forbidden, [], `the hands agent used a crutch in session 1: ${forbidden.join(', ')}`)
    const answers1 = lastAnswers(t1)
    note(`agents_last_answer visto ${answers1.length}x`)
    assert.ok(answers1.some(a => a.includes(WORD)), `agents_last_answer never returned ${WORD}: ${JSON.stringify(answers1)}`)
    assert.ok(lembro.test(t2), `session 2 did not recall ${WORD}`)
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
