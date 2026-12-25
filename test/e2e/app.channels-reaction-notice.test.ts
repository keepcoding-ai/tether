// E2E of the notice of the reactions of a quiet channel, with the REAL Claude Code (haiku): the app on a private home and
// pipe (its own tetherd and pane host), one Claude panel opened by the person's clicks, one channel. The person reacts on
// the agent's speech and then nobody speaks. The waits are the real ones (2 and 10 minutes): the whole run takes ~20 min.
//   1. 👀 alone arms no deadline and nothing reaches the pane;
//   2. ❌ on the agent's speech: nothing at first, one notice after ~2 min, and the agent answers in the channel;
//   3. ❓, then a speech of the person before the deadline: the reaction rides on it and no notice follows;
//   4. 👍: nothing before 10 min, then the notice.
// Run alone: node --test test/e2e/app.channels-reaction-notice.test.ts   (one E2E at a time: the build is remade)
// Env: REACTION_SHOTS (where the screenshots go; default test/e2e/artifacts/).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'
import { aliveProcs, CLAUDE_DIALECT, processTree, type Proc } from './harness.ts'
import { showsDevChannels } from './startup-dialogs.ts'

type Hooks = {
  panelIds(): string[]
  text(id: string): string
  ext: { channels: { open(channelId: string, name?: string): void } }
}
declare const window: { __tether: Hooks }
declare const document: { querySelectorAll(selector: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.REACTION_SHOTS ?? join(root, 'test', 'e2e', 'artifacts')
const pipe = `\\\\.\\pipe\\tether-reactnotice-${process.pid}`
const MIN = 60_000
const NOTICE = 'Reações às suas falas em #obra'
/** Claude Code counts a fullscreen session that dies within 10 s as a boot strike (see harness.ts). */
const MIN_UPTIME_MS = 11_000

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
const clockNow = (): string => new Date().toLocaleTimeString('pt-BR')
const note = (s: string): void => console.log(`# [${clockNow()}] ${s}`)

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeout = 90_000): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timeout (${timeout} ms) waiting for ${what}`)
    await sleep(250)
  }
}

// ---------- reading Claude's TUI off the panel's xterm buffer (as in app.claude.test.ts) ----------

const TRUST = /trust this folder/i
const TRUST_YES = /^\s*❯\s*Yes, I trust/m
const hasPrompt = (text: string): boolean => { const lines = text.split('\n'); return lines.some((_, i) => CLAUDE_DIALECT.isPrompt(lines, i)) }
const busy = (text: string): boolean => CLAUDE_DIALECT.busy(text, '')
function inputText(text: string): string {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) if (CLAUDE_DIALECT.isPrompt(lines, i)) return CLAUDE_DIALECT.inputText(lines, i)
  return ''
}
const paneText = (page: Page, id: string): Promise<string> => page.evaluate(id => window.__tether.text(id), id)

/** Polls the panel text until `cond` holds and the text has not changed for `quietMs`. */
async function waitPanel(page: Page, id: string, cond: (text: string) => boolean, opts: { timeout?: number; quietMs?: number; what: string }): Promise<string> {
  const deadline = Date.now() + (opts.timeout ?? 60_000)
  let last = '', stableSince = Date.now()
  for (;;) {
    const text = await paneText(page, id)
    const now = Date.now()
    if (text !== last) { last = text; stableSince = now }
    if (cond(text) && now - stableSince >= (opts.quietMs ?? 0)) return text
    if (now > deadline) throw new Error(`timeout waiting for ${opts.what} on panel ${id}\n--- panel ---\n${text}`)
    await sleep(150)
  }
}

const focusPanel = (page: Page, id: string): Promise<void> => page.locator(`.panel[data-slot-id="${id}"] .panel-term`).click()

/** Answers the startup dialogs (development channels, trust) with the keyboard and waits for the idle prompt. */
async function awaitClaude(page: Page, id: string): Promise<void> {
  const acceptChannels = async (): Promise<void> => {
    while (showsDevChannels(await paneText(page, id))) {
      await focusPanel(page, id)
      await waitPanel(page, id, () => true, { quietMs: 500, what: 'development channels dialog to settle' })
      if (!showsDevChannels(await paneText(page, id))) break
      await page.keyboard.press('Enter')
      await waitPanel(page, id, t => !showsDevChannels(t), { timeout: 5_000, what: 'development channels dialog gone' }).catch(() => {})
    }
  }
  await waitPanel(page, id, t => TRUST.test(t) || showsDevChannels(t) || hasPrompt(t), { timeout: 90_000, what: 'trust dialog or input prompt' })
  await acceptChannels()
  await waitPanel(page, id, t => TRUST.test(t) || hasPrompt(t), { timeout: 90_000, what: 'trust dialog or input prompt' })
  if (TRUST.test(await paneText(page, id))) {
    await focusPanel(page, id)
    await waitPanel(page, id, () => true, { quietMs: 500, what: 'trust dialog to settle' })
    for (let attempt = 1; ; attempt++) {
      await page.keyboard.press('ArrowDown')
      await waitPanel(page, id, t => TRUST_YES.test(t), { timeout: 5_000, what: 'trust "Yes" highlighted' })
      const t = await waitPanel(page, id, () => true, { quietMs: 400, what: 'trust selection to settle' })
      if (TRUST_YES.test(t)) break
      if (attempt === 3) throw new Error(`trust dialog keeps resetting its selection\n--- panel ---\n${t}`)
    }
    await page.keyboard.press('Enter')
    await waitPanel(page, id, t => !TRUST.test(t) && (showsDevChannels(t) || hasPrompt(t)), { timeout: 90_000, what: 'input prompt after trust' })
    await acceptChannels()
  }
  await waitPanel(page, id, t => !TRUST.test(t) && hasPrompt(t) && !busy(t), { quietMs: 1_500, timeout: 90_000, what: 'idle prompt' })
}

/** Types `prompt` + Enter in the panel like the person. */
async function typePrompt(page: Page, id: string, prompt: string): Promise<void> {
  const head = prompt.slice(0, 30)
  for (let attempt = 1; ; attempt++) {
    await focusPanel(page, id)
    const typed = inputText(await paneText(page, id))
    for (let i = 0; i < typed.length; i++) await page.keyboard.press('Backspace')
    await page.keyboard.type(prompt, { delay: 5 })
    try { await waitPanel(page, id, t => inputText(t).includes(head), { timeout: 5_000, what: 'echo of the prompt' }); break }
    catch (e) { if (attempt === 3) throw e }
  }
  for (let attempt = 1; ; attempt++) {
    await page.keyboard.press('Enter')
    try { await waitPanel(page, id, t => busy(t) || !inputText(t).includes(head), { timeout: 4_000, what: 'the prompt to be accepted' }); break }
    catch (e) { if (attempt === 3) throw e }
  }
}

interface SaidLine { seq: number; kind: string; body: string; from: { id: string }; react?: { seq: number } }

test('app + Claude: in a quiet channel the reactions on the agent\'s speech reach it on their own, at 2 and at 10 minutes', { timeout: 45 * MIN }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-reactnotice-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-reactnotice-work-'))
  // Extensions with side effects of their own (a bridge daemon, a browser) and the desk's stay off.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'for-agents'] } }))
  const daemons: Owned[] = []
  let tree: Proc[] = []
  let app: ElectronApplication | undefined
  let client: DaemonClient | undefined
  let startedAt = 0
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !/^(CLAUDE|TETHER_|ELECTRON_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
    }
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    env.TETHER_CLAUDE_ARGS = '--model haiku --allowedTools mcp__tether__channels_say,mcp__tether__channels_read,mcp__tether__channels_react'
    ptydEnv(env, undefined)
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.waitForSelector('#conn.on', { timeout: 30_000 })

    client = await DaemonClient.open(pipe, 'app', { home })
    daemons.push(await claim(client.hello.pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const ask = async <T = any>(name: string, args: unknown): Promise<T> =>
      (await client!.request({ t: 'ext-request', ext: 'channels', name, args })).result as T

    // ---- the agent's panel, opened as the person opens it ----
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click('#dlg-new .ch-item[data-id="claude"]')
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
    await page.waitForFunction(() => window.__tether.panelIds().length === 1)
    const [agent] = await page.evaluate(() => window.__tether.panelIds())
    assert.ok(agent, 'the agent panel exists')
    await awaitClaude(page, agent)
    startedAt = Date.now()
    const slot = async (): Promise<SlotState> => (await client!.request({ t: 'list' })).slots!.find(s => s.slotId === agent)!
    tree = await processTree((await slot()).pid!)

    const transcript = async (): Promise<string> => {
      const b = (await slot()).binding
      const file = b && findTranscript({ sessionId: b.sessionId, cwd: b.cwd })
      return file && existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    /** The texts of the turns of the transcript that came through the tether's channel, oldest first. */
    const channelTurns = async (): Promise<string[]> => {
      const out: string[] = []
      for (const line of (await transcript()).split('\n')) {
        if (!line.includes('<channel source=')) continue
        let content: unknown
        try { const j = JSON.parse(line) as { type?: string; message?: { content?: unknown } }; if (j.type !== 'user') continue; content = j.message?.content } catch { continue }
        const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? '').join('\n') : ''
        if (text.includes('<channel source="tether"')) out.push(text)
      }
      return out
    }
    const notices = async (): Promise<string[]> => (await channelTurns()).filter(t => t.includes(NOTICE))

    // ---- the channel: the person opens it and joins the agent ----
    const { channel } = await ask('create', { name: 'obra', title: 'Obra' })
    const CH: string = channel.id
    await ask('join', { channel: CH, agent })
    await waitFor('the entry notice in the transcript', async () => (await channelTurns()).some(t => t.includes('obra')))
    const idle = async (): Promise<void> => { await waitPanel(page, agent, t => hasPrompt(t) && !busy(t), { quietMs: 3_000, timeout: 180_000, what: 'idle agent' }) }
    await idle()

    const lines = async (): Promise<SaidLine[]> => (await ask('history', { channel: CH })).lines as SaidLine[]
    const lastSpeech = async (after = 0): Promise<SaidLine | undefined> => (await lines()).filter(l => l.kind === 'message' && l.from.id === agent && l.seq > after).at(-1)
    const due = async (): Promise<string | undefined> => (await openStore(fsIo, home)).get(CH)!.members[agent]!.reactionDue
    const react = async (seq: number, reaction: string): Promise<number> => {
      assert.equal((await ask('react', { channel: CH, seq, reaction })).changed, true)
      note(`the person puts ${reaction} on speech ${seq}`)
      return Date.now()
    }

    const channelTab = page.locator(`.tether-tab[data-slot="channel:${CH}"]`)
    const agentTab = page.locator(`.tether-tab[data-slot="${agent}"]`)
    const shot = async (name: string): Promise<void> => { await page.waitForTimeout(700); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); note(`screenshot ${name}`) }
    const showChannel = async (): Promise<void> => {
      if (await channelTab.count()) await channelTab.click()
      else await page.evaluate(c => window.__tether.ext.channels.open(c, 'obra'), CH)
      await page.locator(`.ch-pane[data-channel="${CH}"]`).waitFor({ state: 'visible' })
    }
    const showAgent = async (): Promise<void> => { await agentTab.click(); await page.locator(`.panel[data-slot-id="${agent}"] .panel-term`).waitFor({ state: 'visible' }) }
    const pill = (seq: number, emoji: string) => page.locator(`.ch-pane[data-channel="${CH}"] .ch-msg[data-seq="${seq}"] .ch-pill[data-emoji="${emoji}"]`)

    // ---- the agent speaks ----
    await typePrompt(page, agent, 'No canal obra, pergunte em uma frase curta se pode publicar a versão nova. Depois pare. Quando chegarem reações a uma fala sua, responda no canal com uma frase curta dizendo qual reação chegou e o que fará.')
    const first = await waitFor('the agent spoke in the channel', () => lastSpeech(), 180_000)
    note(`agent spoke: ${first.seq} "${first.body}"`)
    await idle()

    // ---- 1. 👀 alone: no deadline, nothing arrives ----
    await react(first.seq, '👀')
    assert.equal(await due(), undefined, '👀 arms no deadline')
    await sleep(2.5 * MIN)
    assert.equal((await notices()).length, 0, '👀 alone brought no notice')
    assert.ok(!(await paneText(page, agent)).includes(NOTICE), 'nothing on the pane after 👀')

    // ---- 2. ❌: nothing at first, the notice after ~2 min with nobody speaking, and the agent answers ----
    await showChannel()
    const crossAt = await react(first.seq, '❌')
    await pill(first.seq, '❌').waitFor()
    await shot('01-canal-reacao-x-na-fala-do-agente')
    assert.ok(await due(), '❌ arms the deadline')
    await showAgent()
    assert.ok(!(await paneText(page, agent)).includes(NOTICE), 'nothing on the pane yet')
    await shot('02-painel-do-agente-antes-nada')
    const linesBefore = (await lines()).at(-1)!.seq
    await waitFor('the notice of ❌ in the transcript', async () => (await notices()).length === 1, 3.5 * MIN)
    const crossWait = Date.now() - crossAt
    note(`notice after ${Math.round(crossWait / 1000)} s: ${(await notices())[0]}`)
    assert.ok(crossWait >= 1.9 * MIN && crossWait < 3 * MIN, `the notice of ❌ came at ~2 min (${crossWait} ms)`)
    assert.ok((await notices())[0]!.includes('❌'))
    await waitPanel(page, agent, t => t.includes('Reações às'), { what: 'the notice on the pane' })
    await shot('03-painel-com-o-aviso-do-x')
    const reply = await waitFor('the agent answered in the channel', () => lastSpeech(linesBefore), 180_000)
    note(`agent replied: ${reply.seq} "${reply.body}"`)
    await idle()
    await shot('04-painel-com-a-resposta-do-agente')
    // The TUI folds a channel message into one short line; the transcript view (ctrl+o) shows what the agent did with it (the whole text is asserted from the transcript).
    await focusPanel(page, agent)
    await page.keyboard.press('Control+o')
    await waitPanel(page, agent, t => /ctrl\+o/i.test(t), { quietMs: 1_000, timeout: 10_000, what: 'the transcript view' })
    await shot('05-painel-transcricao-detalhada')
    await page.keyboard.press('Control+o')
    await idle()
    await showChannel()
    await shot('06-canal-com-a-resposta-do-agente')

    // ---- 3. ❓ and a speech of the person before the deadline: the reaction rides, no notice follows ----
    await react(reply.seq, '❓')
    assert.ok(await due(), '❓ arms the deadline')
    const said = 'Segure mais um pouco. Não precisa responder.'
    await ask('say', { channel: CH, text: said })
    const carried = await waitFor('the speech of the person in the transcript', async () => (await channelTurns()).find(t => t.includes(said)))
    note(`speech that carried the reaction: ${carried}`)
    assert.ok(carried.includes('❓'), 'the reaction rode on the speech')
    await waitFor('the deadline dropped', async () => !(await due()), 10_000)
    await sleep(2.5 * MIN)
    assert.equal((await notices()).length, 1, 'what rode is not told again')
    await idle()

    // ---- 4. 👍: nothing before 10 min, then the notice ----
    const target = (await lastSpeech())!
    await showChannel()
    const okAt = await react(target.seq, '👍')
    await pill(target.seq, '👍').waitFor()
    await shot('07-canal-reacao-joinha')
    await showAgent()
    await shot('08-painel-antes-do-aviso-do-joinha')
    await sleep(okAt + 9.5 * MIN - Date.now())
    assert.equal((await notices()).length, 1, 'no notice of 👍 before 10 min')
    await shot('09-painel-aos-9-minutos-nada')
    await waitFor('the notice of 👍 in the transcript', async () => (await notices()).length === 2, 2 * MIN)
    const okWait = Date.now() - okAt
    note(`notice after ${Math.round(okWait / 1000)} s: ${(await notices())[1]}`)
    assert.ok(okWait >= 9.9 * MIN && okWait < 11 * MIN, `the notice of 👍 came at ~10 min (${okWait} ms)`)
    assert.ok((await notices())[1]!.includes('👍'))
    await idle()
    await shot('10-painel-com-o-aviso-do-joinha')
    await focusPanel(page, agent)
    await page.keyboard.press('Control+o')
    await waitPanel(page, agent, t => /ctrl\+o/i.test(t), { quietMs: 1_000, timeout: 10_000, what: 'the transcript view' })
    await shot('11-painel-transcricao-detalhada-do-joinha')
    await page.keyboard.press('Control+o')
    await showChannel()
    await shot('12-canal-no-fim')
  } finally {
    if (startedAt) await sleep(Math.max(0, startedAt + MIN_UPTIME_MS - Date.now()))
    client?.close()
    if (app) await killElectron(app, root).catch(() => {})
    // Graceful shutdown first (the daemon kills its PTY trees); by PID when it does not answer.
    for (const d of daemons) {
      if (!pidAlive(d.pid)) continue
      try {
        const c = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
        await c.request({ t: 'shutdown' }).catch(() => {})
        c.close()
      } catch { /* not answering */ }
      await waitFor('tetherd to exit', () => !pidAlive(d.pid), 10_000).catch(async () => { await killOwned(d, { tree: true }) })
    }
    await stopPtyd(home) // hosted agents outlive the tetherd on purpose
    let left = await aliveProcs(tree)
    for (const end = Date.now() + 15_000; left.length && Date.now() < end; left = await aliveProcs(tree)) await sleep(500)
    for (const p of left) await killOwned(p, { tree: true })
    for (const dir of [home, work]) {
      for (let i = 0; i < 5; i++) { try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) } }
    }
    assert.deepEqual(left.map(p => `${p.pid} ${p.name}`), [], 'orphan processes after the test')
  }
})
