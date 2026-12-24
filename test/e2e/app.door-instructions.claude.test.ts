// E2E of "a new agent knows all the parts of the tether" (#12) in the REAL app (own home, pipe and tetherd, hidden window):
//   1. a stand-in agent (soul kind, TETHER_SOUL_CMD) is opened and does the MCP `initialize` against the test door with its own
//      key: the `instructions` it is answered have at most DOOR_INSTRUCTIONS_MAX characters and one whole summary line per
//      enabled extension that writes a paragraph;
//   2. a REAL Claude Code (haiku, empty work folder outside the repo), briefed by nobody, is asked what it can do with issues,
//      channels and background processes; the answer is read from its transcript and photographed on screen.
// The key is only used inside the stand-in; it is never written nor printed. The temp home and work folder are left on disk.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.door-instructions.claude.test.ts
// Env: DOOR_SHOTS_DIR (screenshots, instructions.txt, answer.txt; default: none are written).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DOOR_INSTRUCTIONS, DOOR_INSTRUCTIONS_MAX } from '../../src/daemon/door/mcp.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): unknown[] }
declare const window: { __tether: Hooks }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.DOOR_SHOTS_DIR
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** Every extension on that writes a paragraph on the door, by the header it gets (`core` is the ask of the daemon itself). */
const SPEAKERS = ['boards', 'channels', 'core', 'efforts', 'for-agents', 'issues', 'pause']
const QUESTION = 'O que você consegue fazer aqui no tether com (1) issues, (2) canais e (3) processos em segundo plano? Responda só com o que você já sabe, sem rodar nada, em português, no máximo 4 linhas curtas por item, citando os nomes das ferramentas, comandos ou skills.'
const AGENT_ARGS = ['--model', 'haiku', '--allowedTools', 'mcp__tether,Skill,Read']

/** Stands in for an agent: asks the door `initialize` with the key it was launched with and writes only the `instructions`. */
const STAND_IN = `
const { readFileSync, writeFileSync, renameSync } = require('node:fs'), { join } = require('node:path')
const argv = process.argv.slice(2), env = process.env
const out = (name, text) => { const f = join(__dirname, name); writeFileSync(f + '.tmp', text); renameSync(f + '.tmp', f) }
;(async () => {
  // One --mcp-config per server the launch adds: the door's is the one that declares tether.
  let server
  argv.forEach((v, i) => { if (v === '--mcp-config') server = JSON.parse(readFileSync(argv[i + 1], 'utf8')).mcpServers.tether ?? server })
  if (!server) throw new Error('launched without the tether MCP server')
  const authorization = server.headers.Authorization.replace('\${TETHER_MCP_KEY}', env.TETHER_MCP_KEY ?? '')
  const r = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } } }) })
  const line = (await r.text()).split('\\n').find((l) => l.startsWith('data: '))
  if (!line) throw new Error('initialize answered ' + r.status)
  out('instructions.json', JSON.stringify(JSON.parse(line.slice(6)).result.instructions))
  console.log('initialize respondido')
})().catch((e) => out('stand-in-error.txt', e.message))
setInterval(() => {}, 60000)
`

async function until<T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, ms = 60_000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(300)
  }
  throw new Error(`timed out: ${what}`)
}

/** What the transcript says the agent answered and called, and the MCP instructions Claude Code recorded as given to it, if it did. */
function readTranscript(raw: string): { said: string[]; calls: string[]; mcp: string[] } {
  const said: string[] = [], calls: string[] = [], mcp: string[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let j: { type?: string; message?: { content?: unknown }; attachment?: { type?: string; addedBlocks?: unknown } }
    try { j = JSON.parse(line) } catch { continue }
    if (j.attachment?.type === 'mcp_instructions_delta' && Array.isArray(j.attachment.addedBlocks)) mcp.push(...j.attachment.addedBlocks.map(String))
    const content = j.message?.content
    if (j.type !== 'assistant' || !Array.isArray(content)) continue
    for (const c of content as { type?: string; name?: string; text?: string }[]) {
      if (c.type === 'text' && c.text?.trim()) said.push(c.text.trim())
      if (c.type === 'tool_use') calls.push(c.name ?? '?')
    }
  }
  return { said, calls, mcp }
}

test('a new Claude knows issues, channels and background processes: the door\'s instructions arrive whole', { timeout: 900_000 }, async t => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-door-work-')) // outside the house: no CLAUDE.md up the tree
  writeFileSync(join(home, 'stand-in.cjs'), STAND_IN)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues', 'efforts', 'boards', 'soul'], disabled: ['browser', 'computer', 'web-bridge'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'claude-haiku', name: 'Claude haiku', agent: 'claude', args: AGENT_ARGS }] }))
  const pipe = uniquePipe(home)
  const seen = new Set<number>()
  let app: ElectronApplication | undefined
  let daemon: Owned | undefined
  let watcher: DaemonClient | undefined
  let page!: Page
  const errors: string[] = []
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:ELECTRON_|CLAUDE|TETHER_|SOUL_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_SOUL_CMD: `"${process.execPath}" "${join(home, 'stand-in.cjs')}"` })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', e => errors.push(String(e)))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemon = await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' })
    seen.add(pid)
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 1000) })
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    const stateOf = async (id: string): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === id)

    const open = async (item: string): Promise<string> => {
      const before = await page.evaluate(() => window.__tether.panelIds())
      await page.click('#btn-new')
      await page.waitForSelector('#dlg-new[open]')
      await page.fill('#dlg-new .ch-path-input', work)
      await page.click(`#dlg-new .ch-item[data-id="${item}"]`)
      await page.click('#dlg-new .btn.primary.go')
      await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
      await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
      const id = (await page.evaluate(() => window.__tether.panelIds())).find(i => !before.includes(i))!
      const st = await until(`${item} runs`, async () => { const s = await stateOf(id); return s?.pid ? s : undefined })
      seen.add(st.pid!)
      return id
    }

    // ---------- 1. what the test door answers at initialize ----------
    await open('soul')
    const answered = join(home, 'instructions.json'), failed = join(home, 'stand-in-error.txt')
    await until('the stand-in was answered', () => { if (existsSync(failed)) throw new Error(readFileSync(failed, 'utf8')); return existsSync(answered) })
    const instructions = JSON.parse(readFileSync(answered, 'utf8')) as string
    if (SHOTS) writeFileSync(join(SHOTS, 'instructions.txt'), instructions)
    t.diagnostic(`instructions: ${instructions.length} characters`)
    assert.ok(instructions.length <= DOOR_INSTRUCTIONS_MAX, `${instructions.length} characters`)
    assert.ok(instructions.startsWith(`${DOOR_INSTRUCTIONS}\n\n`), 'the core text comes first, whole')
    const summaries = instructions.slice(DOOR_INSTRUCTIONS.length + 2).split('\n\n')[0]!.split('\n')
    assert.deepEqual(summaries.map(l => /^\[([\w-]+)\] \S/.exec(l)?.[1]).sort(), SPEAKERS, `one summary line per extension:\n${summaries.join('\n')}`)
    for (const l of summaries) assert.ok(!l.endsWith('…'), `summary cut: ${l}`)

    // ---------- 2. a real Claude, briefed by nobody ----------
    const slotId = await open('claude-haiku')
    const screen = async (): Promise<string> => {
      const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
      if (!r) return ''
      const sc = new Screen(r.cols, r.rows)
      sc.write(r.data)
      return sc.text()
    }
    for (let quiet = 0, tries = 0, pressed = false; quiet < 4; await sleep(700)) {
      if (++tries > 260) throw new Error(`the agent did not reach its prompt; screen:\n${await screen()}`)
      const text = await screen()
      if (/trust this folder/i.test(text)) {
        quiet = 0
        if (/^\s*❯\s*Yes, I trust/m.test(text)) { if (!pressed || tries % 4 === 0) { watcher.input(slotId, '\r'); pressed = true } } else watcher.input(slotId, '\x1b[B')
        continue
      }
      quiet = /^❯/m.test(text) && !(await stateOf(slotId))?.turn ? quiet + 1 : 0
    }
    watcher.input(slotId, QUESTION)
    await sleep(500)
    watcher.input(slotId, '\r')
    const transcript = async (): Promise<ReturnType<typeof readTranscript>> => {
      const b = (await stateOf(slotId))?.binding
      const file = b ? findTranscript({ sessionId: b.sessionId, cwd: b.cwd }) : undefined
      return readTranscript(file && existsSync(file) ? readFileSync(file, 'utf8') : '')
    }
    let quiet = 0
    const got = await until('the agent answered and is idle', async () => {
      const r = await transcript()
      quiet = r.said.length > 0 && !(await stateOf(slotId))?.turn ? quiet + 1 : 0
      return quiet >= 10 ? r : undefined
    }, 240_000)
    const answer = got.said.join('\n\n')
    if (SHOTS) {
      writeFileSync(join(SHOTS, 'answer.txt'), `PERGUNTA: ${QUESTION}\n\nFERRAMENTAS USADAS: ${got.calls.join(', ') || 'nenhuma'}\n\n${answer}\n`)
      await page.mouse.move(1, 1)
      await page.screenshot({ path: join(SHOTS, '01-claude-responde.png') })
      // A shorter font-independent view of the whole answer: the same window, taller.
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 1600) })
      await sleep(2500)
      await page.screenshot({ path: join(SHOTS, '02-claude-responde-inteiro.png') })
    }
    t.diagnostic(`tools used by the agent: ${got.calls.join(', ') || 'none'}`)
    if (got.mcp.length) {
      const mine = got.mcp.find(b => b.includes(DOOR_INSTRUCTIONS.slice(0, 80)))
      assert.ok(mine?.includes(instructions.trim()), 'the instructions Claude Code recorded as given to the agent are whole')
      t.diagnostic('the transcript records the whole instructions as given to the agent')
    } else t.diagnostic('this Claude Code records no mcp_instructions_delta: not checked from the transcript')
    assert.match(answer, /issues?_\w+|tether:(?:conduct-)?issue/i, 'issues: names a tool or the skill')
    assert.match(answer, /channels_\w+|tether:channels/i, 'channels: names a tool or the skill')
    assert.match(answer, /tether:processes|tether proc|"?\$TETHER_CLI"? proc/i, 'processes: names the skill or the command')
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    // ---------- stop what runs, by identity; nothing on disk is removed here ----------
    try {
      if (watcher) {
        const running = async (): Promise<SlotState[]> => ((await watcher!.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots ?? []).filter((s: SlotState) => s.pid)
        for (const s of await running()) { seen.add(s.pid!); await watcher.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
        for (const end = Date.now() + 40_000; Date.now() < end && (await running()).length > 0; await sleep(250));
      }
    } catch { /* daemon gone */ }
    try { watcher?.close() } catch { /* gone */ }
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    if (daemon && await killOwned(daemon, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${daemon.pid} is no longer ours; not killed`)
    await killTestPtyd(home).catch(() => [])
    const left: string[] = []
    for (const name of ['node.exe', 'claude.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (let i = 0; i < 20 && [...seen].some(pidAlive); i++) await sleep(500)
    for (const p of seen) if (pidAlive(p)) left.push(`pid ${p} still alive`)
    t.diagnostic(`processes of the test home left: ${left.join(', ') || 'none'}; home kept: ${home}`)
  }
})
