// E2E of the issue with a REAL AI agent (Claude Code, haiku) in the REAL app (own home, pipe and tetherd, hidden window, extension
// `issues` on). Nobody briefs the agent: it gets only what tether gives a real agent (the `tether` MCP door, the skills plugin, the
// owner's notice). The "person" acts on the screen with real clicks and typing:
//   1. a Claude tab (haiku, empty work folder outside the repo) is opened by the app's own dialog; the channels dialog is answered by
//      the daemon, the folder-trust dialog by a watcher client; the test waits for the agent to be idle;
//   2. the person creates the issue with the `+` (`!`, the title, Enter), writes the description in the newborn tab and picks the agent
//      as who drives (when the neighbouring agent is already the owner, the screen only needs "Salvar": the test uses what the screen offers);
//   3. the test waits for FACTS, in the order the agent chooses: a plan; a question (answered on screen: first option, else
//      "o que você sugerir"); deliveries (ONE is returned, once, with a note; the agent delivers again; every delivery is approved on
//      screen); the issue closes;
//   4. asserts: the agent used the verbs (activity: author and act; tool calls from its transcript), asked through `ask`, the
//      return and the re-delivery happened, everything approved by the person, closed, convite.md says noon, no console error,
//      no process left.
// Evidence (never an environment, key or credential): C:/atrium/.tmp/issue-agent-run/<n>/ (timeline, notices delivered, tool calls
// with arguments and errors) and captures in C:/atrium/.tmp/issue-real-shots/ (agent-*).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-agent.claude.test.ts   (TETHER_* unset; one E2E at a time)
// Env: ISSUE_AGENT_KEEP=1 keeps the home and the work folder; ISSUE_AGENT_SHOTS_DIR, ISSUE_AGENT_EVIDENCE_ROOT move the outputs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { ActivityEntry, IssueDocument } from '../../extensions/issues/schema.ts'
import { claim, findProcesses, identify, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; empties(): { id: string }[]; empty(id: string): { scope: string; shown: { id: string }[] } | undefined; newTab(): void; profiles(): unknown[] }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.ISSUE_AGENT_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
const EVIDENCE_ROOT = process.env.ISSUE_AGENT_EVIDENCE_ROOT ?? 'C:/atrium/.tmp/issue-agent-run'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const TITLE = 'Convite do almoço de domingo'
const DESCRIPTION = 'Escreva o convite do almoço de domingo em convite.md, na sua pasta, com no máximo dez linhas. O tom sou eu que escolho, entre formal e descontraído: me pergunte antes de escrever. Depois escreva também lista.md, com o que cada convidado pode levar.'
const RETURN_NOTE = 'Faltou dizer o horário: meio-dia.'
const FALLBACK_ANSWER = 'o que você sugerir'
/** The permissions a person gives this agent in a normal session (approving the cards): the tether door, its skills, and the files in its own folder. */
const AGENT_ARGS = ['--model', 'haiku', '--allowedTools', 'mcp__tether,Skill,Read,Write,Edit,Bash(node:*)']

// ---- evidence: nothing of the environment, no key or credential -------------------------------------------------------------------

/** Evidence never carries a token: anything that looks like one (32+ url-safe chars mixing letters and digits, uuids aside) is cut out. */
function scrub(text: string): string {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
  const keep: string[] = []
  const masked = text.replace(uuid, m => { keep.push(m); return `\u0000${keep.length - 1}\u0000` })
  const cut = masked.replace(/(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, '[redacted]').replace(/TETHER_(SLOT|MCP)_KEY\S*/g, '[redacted]')
  return cut.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => keep[Number(i)]!)
}

function nextRunDir(): string {
  mkdirSync(EVIDENCE_ROOT, { recursive: true })
  const n = Math.max(0, ...readdirSync(EVIDENCE_ROOT).map(d => Number(d)).filter(Number.isFinite)) + 1
  const dir = join(EVIDENCE_ROOT, String(n))
  mkdirSync(dir)
  return dir
}

const clock = (iso: string | number): string => new Date(iso).toLocaleTimeString('pt-BR', { hour12: false })

interface Turn { at: string; attrs: Record<string, string>; body: string }
interface Call { at: string; name: string; input: string; error?: string }

/** What the agent's transcript says: the notices tether delivered to it (channel turns) and the tools it called, with the errors given back. */
function readTranscript(raw: string): { notices: Turn[]; calls: Call[]; prompts: string[]; said: string[] } {
  const notices: Turn[] = [], calls: Call[] = [], prompts: string[] = [], said: string[] = []
  const byId = new Map<string, Call>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let j: { type?: string; timestamp?: string; message?: { content?: unknown } }
    try { j = JSON.parse(line) } catch { continue }
    const content = j.message?.content
    const at = j.timestamp ?? ''
    if (j.type === 'assistant' && Array.isArray(content)) {
      for (const c of content as { type?: string; id?: string; name?: string; input?: unknown; text?: string }[]) {
        if (c.type === 'text' && c.text?.trim()) said.push(c.text.trim())
        if (c.type !== 'tool_use') continue
        const call: Call = { at, name: c.name ?? '?', input: JSON.stringify(c.input ?? {}) }
        calls.push(call)
        if (c.id) byId.set(c.id, call)
      }
    } else if (j.type === 'user') {
      if (Array.isArray(content)) {
        for (const c of content as { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[]) {
          if (c.type !== 'tool_result' || !c.is_error) continue
          const call = c.tool_use_id ? byId.get(c.tool_use_id) : undefined
          const text = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? (c.content as { text?: string }[]).map(x => x.text ?? '').join('\n') : JSON.stringify(c.content)
          if (call) call.error = text
        }
      }
      const text = typeof content === 'string' ? content : Array.isArray(content) ? (content as { text?: string }[]).map(c => c.text ?? '').join('\n') : ''
      const m = /<channel source="tether"([^>]*)>([\s\S]*?)<\/channel>/.exec(text)
      if (m) {
        const attrs: Record<string, string> = {}
        for (const a of m[1]!.matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!
        notices.push({ at, attrs, body: m[2]!.trim() })
      } else if (text.trim()) prompts.push(text.trim().slice(0, 200))
    }
  }
  return { notices, calls, prompts, said }
}

// ---- the app ----------------------------------------------------------------------------------------------------------------------

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k)) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}

test('issue with a real agent: the person drives on screen, the agent plans, asks, delivers, is returned, delivers again, closes', { timeout: 2_700_000 }, async () => {
  const startedAt = Date.now()
  mkdirSync(SHOTS, { recursive: true })
  const evidenceDir = nextRunDir()
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-issues-agent-work-')) // outside the house: no CLAUDE.md up the tree
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'claude-haiku', name: 'Claude haiku', agent: 'claude', args: AGENT_ARGS }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  const seenPids = new Set<number>()
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let screenOf: (() => Promise<string>) | undefined
  let slotId = ''
  let agentCmd = ''
  let issueId = ''
  const timeline: { at: number; who: string; what: string }[] = []
  const mark = (who: string, what: string): void => { timeline.push({ at: Date.now(), who, what }); console.log(`# ${clock(Date.now())} ${who}: ${what}`) }
  let errors: string[] = []
  let failure: unknown
  let page!: Page

  const writeEvidence = async (): Promise<void> => {
    try {
      const out: string[] = []
      let transcript = { notices: [] as Turn[], calls: [] as Call[], prompts: [] as string[], said: [] as string[] }
      let activity: ActivityEntry[] = []
      if (slotId && watcher) {
        const st = (await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots?.find((s: SlotState) => s.slotId === slotId)
        if (st?.binding) {
          const file = findTranscript({ sessionId: st.binding.sessionId, cwd: st.binding.cwd })
          if (file && existsSync(file)) transcript = readTranscript(readFileSync(file, 'utf8'))
        }
      }
      if (issueId && page && !page.isClosed()) {
        const r = await page.evaluate(i => window.tether.request({ t: 'ext-request', ext: 'issues', name: 'activity', args: { issue: i, limit: 200 } }), issueId).catch(() => undefined)
        activity = ((r?.result ?? []) as ActivityEntry[]).slice().reverse()
      }
      // The timeline: what the person did on screen and what the issue's Activity says, by hour.
      const rows = [
        ...timeline.map(t => ({ at: t.at, text: `${clock(t.at)}  ${t.who.padEnd(10)} ${t.what}` })),
        ...activity.map(a => ({ at: Date.parse(a.at), text: `${clock(a.at)}  [activity] ${a.byName.padEnd(10)} ${a.act}${a.item ? ` ${a.item}` : ''}: ${a.text.replace(/\s+/g, ' ').slice(0, 200)}` })),
      ].sort((a, b) => a.at - b.at)
      writeFileSync(join(evidenceDir, 'timeline.txt'), scrub(rows.map(r => r.text).join('\n') + '\n'))
      writeFileSync(join(evidenceDir, 'notices.txt'), scrub(transcript.notices.map(n => `--- ${clock(n.at)} ${Object.entries(n.attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}\n${n.body}\n`).join('\n') || '(none)\n'))
      const lines = transcript.calls.map(c => `${clock(c.at)}  ${c.name}  ${c.input.slice(0, 700)}${c.error ? `\n    ERROR GIVEN BACK: ${c.error.replace(/\s+/g, ' ').slice(0, 400)}` : ''}`)
      out.push(`${transcript.calls.length} tool calls, ${transcript.calls.filter(c => c.error).length} with an error given back\n`, ...lines)
      writeFileSync(join(evidenceDir, 'tool-calls.txt'), scrub(out.join('\n') + '\n'))
      writeFileSync(join(evidenceDir, 'agent-said.txt'), scrub(transcript.said.map(t => `---\n${t}`).join('\n') + '\n'))
      if (screenOf) writeFileSync(join(evidenceDir, 'agent-screen.txt'), scrub((await screenOf().catch(() => '(screen not readable)')) + '\n'))
      if (failure) {
        if (agentCmd) writeFileSync(join(evidenceDir, 'agent-command.txt'), scrub(`${agentCmd}\n`))
        const dlog = join(home, 'tetherd.log')
        if (existsSync(dlog)) writeFileSync(join(evidenceDir, 'daemon-log-tail.txt'), scrub(readFileSync(dlog, 'utf8').split('\n').slice(-120).join('\n')))
      }
      if (failure) writeFileSync(join(evidenceDir, 'failure.txt'), scrub(`${failure instanceof Error ? failure.stack ?? failure.message : String(failure)}\n`))
      console.log(`# evidence: ${evidenceDir}`)
    } catch (e) { console.error(`evidence not written: ${String(e)}`) }
  }

  try {
    ;({ app, page, errors } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    seenPids.add(pid)
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    await page.waitForFunction(() => typeof (window.__tether as any).ext?.issues?.issue === 'function')

    // ---- helpers of the person's hands ----
    const ext = async (name: string, args: unknown): Promise<any> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined) throw new Error(`issues request "${name}" answered no result: ${JSON.stringify(r).slice(0, 300)}`)
      return r.result
    }
    const readDoc = async (): Promise<IssueDocument> => ext('read', { issue: issueId })
    const size = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(350)
    }
    const paneW = (): Promise<number> => page.evaluate(() => (document.querySelector('.is-pane') as { clientWidth: number } | null)?.clientWidth ?? 0)
    const sizeTo = async (want: number, h = 1000): Promise<number> => {
      await size(want + 60, h)
      const got = await paneW()
      if (Math.abs(got - want) > 12) await size(want + 60 + (want - got), h)
      return paneW()
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    const shot = async (name: string): Promise<void> => { await page.mouse.move(1, 1); await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }
    const row = (id: string): ReturnType<Page['locator']> => page.locator(`.is-pane .is-it[data-id="${id}"]`)
    const taken = async (what: string, id: string, st: string | undefined): Promise<void> => {
      try {
        await page.waitForFunction(([i, s]) => {
          const r = document.querySelector(`.is-pane .is-it[data-id="${i}"]`)
          return s === undefined ? r === null : r?.getAttribute('data-st') === s
        }, [id, st] as const)
      } catch (e) {
        const said = await page.evaluate(i => document.querySelector(`.is-pane .is-it[data-id="${i}"] .is-ne-t`)?.textContent ?? '', id)
        throw new Error(`${what}: the row ${id} did not change${said ? ` (the screen says: ${said})` : ''}; look at the tab and the daemon log`, { cause: e })
      }
    }
    const stateOf = async (): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)

    // ---- 1. the agent's tab, opened by the app's own dialog ----
    await size(1366, 1000)
    await setTheme('dark')
    const before = await page.evaluate(() => window.__tether.panelIds())
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click('#dlg-new .ch-item[data-id="claude-haiku"]')
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
    await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
    slotId = (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
    mark('pessoa', `abre a guia do agente (claude haiku) ${slotId}`)
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    for (let i = 0; i < 120 && !(await stateOf())?.pid; i++) await sleep(500)
    const first = await stateOf()
    assert.ok(first?.pid, `the agent did not start: slot ${slotId} state ${JSON.stringify(first)}; see the daemon log in ${home}`)
    seenPids.add(first.pid)
    agentCmd = (await identify(first.pid).catch(() => undefined))?.cmd ?? ''
    // The app owns the pane's size, so the screen is rendered from the daemon's own read at the pane's size (a late attach of mine
    // would replay a ring written for another size). The folder-trust dialog is answered the way the person would: Down, then Enter.
    screenOf = async (): Promise<string> => {
      const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
      if (!r) return ''
      const sc = new Screen(r.cols, r.rows)
      sc.write(r.data)
      return sc.text()
    }
    let trustAnswered = false
    for (let quiet = 0, tries = 0; quiet < 4; await sleep(700)) {
      if (++tries > 260) throw new Error(`the agent did not reach its prompt in 3 min; screen:\n${await screenOf()}`)
      const text = await screenOf()
      if (/trust this folder/i.test(text)) {
        quiet = 0
        if (/^\s*❯\s*Yes, I trust/m.test(text)) { if (!trustAnswered || tries % 4 === 0) { watcher.input(slotId, '\r'); trustAnswered = true } } else watcher.input(slotId, '\x1b[B')
        continue
      }
      quiet = /^❯/m.test(text) && !(await stateOf())?.turn ? quiet + 1 : 0
    }
    mark('agente', 'ocioso, pronto para receber')

    // ---- 2. the person creates the issue by the `+` and fills the newborn tab ----
    const beforeEmpties = await page.evaluate(() => window.__tether.empties().map(e => e.id))
    await page.evaluate(() => window.__tether.newTab())
    await page.waitForFunction(b => window.__tether.empties().length === b.length + 1, beforeEmpties)
    const eid = (await page.evaluate(() => window.__tether.empties().map(e => e.id))).find(i => !beforeEmpties.includes(i))!
    const sel = `.empty-panel[data-empty-id="${eid}"]`
    await page.waitForSelector(`${sel} .ch-q`)
    await page.locator(`${sel} .ch-q`).focus()
    await page.keyboard.type('!')
    await page.waitForFunction(i => window.__tether.empty(i)?.scope === 'issue', eid)
    await page.keyboard.type(TITLE)
    await page.waitForFunction(([i, id]) => window.__tether.empty(i!)?.shown[0]?.id === id, [eid, `src:issue:new:${TITLE}`] as const, { timeout: 20_000 })
    await page.keyboard.press('Enter')
    await page.locator('dialog.is-nw[open]').waitFor()
    await page.keyboard.press('Enter')
    mark('pessoa', `cria a issue pelo + com o título "${TITLE}"`)
    await page.waitForFunction(() => window.__tether.panelIds().some(id => id.startsWith('issue:')))
    issueId = (await page.evaluate(() => window.__tether.panelIds())).find(id => id.startsWith('issue:'))!.slice('issue:'.length)
    const born = page.locator('.is-pane:has(.is-v0)').first()
    await born.locator('.is-v0 [data-vision="edit"]').click()
    await page.locator('.is-pane .is-ve-f').fill(DESCRIPTION)
    await page.locator('.is-pane [data-ve="save"]').click()
    await page.locator('.is-pane .is-vf:visible').waitFor()
    mark('pessoa', 'escreve a visão na guia nascida')
    const choose = page.locator('.is-pane .is-bn [data-fa="choose"]')
    const ownerAlready = (await choose.count()) === 0 || !(await choose.isVisible())
    if (ownerAlready) {
      mark('tela', 'o agente vizinho já veio como dono')
    } else {
      await choose.click()
      const picker = page.locator('dialog.picker[open]')
      await picker.waitFor()
      const names = await page.locator('dialog.picker li.pk-item').allInnerTexts()
      await page.locator('dialog.picker li.pk-item').first().click()
      await page.keyboard.press('Enter')
      mark('pessoa', `escolhe quem dirige (lista: ${names.map(n => n.replace(/\s+/g, ' ')).join(' | ')})`)
    }
    await page.waitForFunction(() => document.querySelector('.is-bn') === null, undefined, { timeout: 30_000 })
    const born1 = await readDoc()
    assert.equal(born1.summary.owner, slotId, `the owner must be the Claude tab ${slotId}; it is ${born1.summary.owner} (${born1.summary.ownerName})`)
    assert.equal(born1.description.trim(), `## Visão\n\n${DESCRIPTION}`, 'the vision was saved as typed')
    await sizeTo(1200)

    // ---- 3. the person's side of the conversation, by facts ----
    const answered = new Set<string>()
    const approved = new Set<string>()
    let returned: string | undefined
    let planShot = false, questionShot = false, returnedShot = false
    let lastEntry = -1, agentIdleSince = 0
    let lastRev = -1, lastChange = Date.now(), permissionSince = 0
    const STALL_MS = 8 * 60_000
    const doneBy = Date.now() + 35 * 60_000
    for (;;) {
      const doc = await readDoc()
      if (doc.summary.stage === 'closed') { mark('issue', 'fechada'); break }
      if (doc.rev !== lastRev) { lastRev = doc.rev; lastChange = Date.now() }
      const st = await stateOf()
      if (st?.turn) lastChange = Math.max(lastChange, Date.now() - STALL_MS + 3 * 60_000) // a busy agent gets more time before it counts as stalled
      if (Date.now() > doneBy) throw new Error(`the scene took more than 35 min; stage ${doc.summary.stage}, ${doc.questions.filter(q => q.state === 'open').length} open question(s), deliverables ${doc.deliverables.map(d => `${d.id}:${d.state}`).join(',')}`)
      if (Date.now() - lastChange > STALL_MS) throw new Error(`the issue did not change for ${STALL_MS / 60_000} min; stage ${doc.summary.stage}, deliverables ${doc.deliverables.map(d => `${d.id}:${d.state}`).join(',')}, agent turn ${st?.turn ?? 'idle'}; the agent's screen is in agent-screen.txt`)
      // A permission card on the agent's terminal would wait for a person who is not there: say it.
      const screenNow = screenOf ? await screenOf().catch(() => '') : ''
      if (/Do you want to/.test(screenNow)) {
        permissionSince ||= Date.now()
        if (Date.now() - permissionSince > 45_000) throw new Error(`the agent waits at a permission card for more than 45 s (the profile's allowed tools do not cover it): ${screenNow.split('\n').filter(l => l.trim()).slice(-12).join(' / ')}`)
      } else permissionSince = 0

      // Nothing waits for the person and the agent is idle with nothing new in the Activity: the scene waits for an act of his that is not coming.
      const waitsForPerson = doc.questions.some(q => q.state === 'open' && !answered.has(q.id)) || doc.deliverables.some(d => d.state === 'delivered')
      const entries = (await ext('activity', { issue: issueId, limit: 1 })) as { n: number }[]
      const seenEntry = entries[0]?.n ?? 0
      if (st?.turn || waitsForPerson || seenEntry !== lastEntry) { lastEntry = seenEntry; agentIdleSince = 0 } else {
        agentIdleSince ||= Date.now()
        if (Date.now() - agentIdleSince > 60_000) {
          const tf = st?.binding ? findTranscript({ sessionId: st.binding.sessionId, cwd: st.binding.cwd }) : undefined
          const said = tf && existsSync(tf) ? readTranscript(readFileSync(tf, 'utf8')).said.slice(-1)[0] ?? '(he said nothing)' : '(no transcript)'
          throw new Error(`the agent has been idle for 60 s with nothing new in the Activity while the scene waits for an act of his (stage ${doc.summary.stage}, ${doc.plan.length} plan item(s), ${doc.deliverables.length} deliverable(s)). His last words: ${said.slice(0, 800)}`)
        }
      }

      if (!planShot && doc.plan.length > 0) {
        await page.evaluate(() => { document.querySelector('.is-pane')!.scrollTop = 0 })
        await row(doc.plan[0]!.id).waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined)
        await sleep(400)
        await shot('agent-plan-dark-wide')
        planShot = true
        mark('tela', `há plano: ${doc.plan.filter(p => !p.parent).length} item(ns) no alto`)
      }

      for (const q of doc.questions.filter(x => x.state === 'open' && !answered.has(x.id))) {
        mark('agente', `pergunta ${q.id}: ${q.text.slice(0, 160)}${q.options?.length ? ` [${q.options.join(' / ')}]` : ''}`)
        await row(q.id).waitFor({ state: 'attached', timeout: 20_000 })
        await page.evaluate(id => document.querySelector(`.is-pane .is-it[data-id="${id}"]`)?.scrollIntoView({ block: 'center' }), q.id)
        if (!questionShot) { await sleep(400); await shot('agent-question-dark-wide'); questionShot = true }
        await row(q.id).getByRole('button', { name: 'Resolver' }).click()
        const field = row(q.id).locator('.is-in')
        await field.waitFor()
        let said: string
        const chips = row(q.id).locator('.is-chip')
        if ((q.options?.length ?? 0) > 0 && (await chips.count()) > 0) { said = q.options![0]!; await chips.first().click() } else { said = FALLBACK_ANSWER; await field.fill(said) }
        await row(q.id).getByRole('button', { name: 'Marcar como resolvida' }).click()
        await taken(`answer ${q.id}`, q.id, undefined)
        answered.add(q.id)
        mark('pessoa', `responde ${q.id} na tela: "${said}"`)
      }

      const delivered = doc.deliverables.filter(d => d.state === 'delivered')
      if (delivered.length > 0 && returned === undefined) {
        // Let the agent finish what it is delivering, then return ONE (the invitation when it is there), once.
        for (let quiet = 0; quiet < 4; await sleep(1000)) quiet = (await stateOf())?.turn ? 0 : quiet + 1
        const now = (await readDoc()).deliverables.filter(d => d.state === 'delivered')
        const pick = now.find(d => /convite/i.test(d.text)) ?? now[0]
        if (pick) {
          mark('agente', `entregas: ${now.map(d => `${d.id} "${d.text.slice(0, 60)}"`).join('; ')}`)
          await row(pick.id).waitFor({ state: 'attached', timeout: 20_000 })
          await page.evaluate(id => document.querySelector(`.is-pane .is-it[data-id="${id}"]`)?.scrollIntoView({ block: 'center' }), pick.id)
          await row(pick.id).getByRole('button', { name: 'Devolver' }).click()
          const note = row(pick.id).locator('.is-in')
          await note.waitFor()
          await note.fill(RETURN_NOTE)
          await row(pick.id).getByRole('button', { name: 'Devolver' }).last().click()
          await taken(`return ${pick.id}`, pick.id, 'returned')
          returned = pick.id
          mark('pessoa', `devolve ${pick.id} na tela: "${RETURN_NOTE}"`)
          if (!returnedShot) { await sleep(400); await shot('agent-returned-dark-wide'); returnedShot = true }
        }
      } else if (returned !== undefined) {
        for (const d of delivered) {
          if (approved.has(`${d.id}:${d.round}`)) continue
          await row(d.id).waitFor({ state: 'attached', timeout: 20_000 })
          await page.evaluate(id => document.querySelector(`.is-pane .is-it[data-id="${id}"]`)?.scrollIntoView({ block: 'center' }), d.id)
          await row(d.id).getByRole('button', { name: 'Aprovar' }).click()
          await taken(`approve ${d.id}`, d.id, undefined) // the approved group is folded: the row leaves the page
          approved.add(`${d.id}:${d.round}`)
          mark('pessoa', `aprova ${d.id} (rodada ${d.round}) na tela`)
        }
      }
      await sleep(2000)
    }

    // ---- 4. the closed issue, captured; the facts ----
    await page.evaluate(() => { document.querySelector('.is-pane')!.scrollTop = 0 })
    await shot('agent-closed-dark-wide')
    const finalDoc = await readDoc()
    const wide = await sizeTo(1200)
    const narrowW = 380
    for (const [label, w] of [['wide', 1200], ['narrow', narrowW]] as const) {
      const got = await sizeTo(w)
      console.log(`${label} pane ${got}`)
      for (const scheme of ['dark', 'light'] as const) { await setTheme(scheme); await page.evaluate(() => { document.querySelector('.is-pane')!.scrollTop = 0 }); await shot(`agent-full-${scheme}-${label}`) }
    }
    assert.ok(wide > 0)
    const activity = ((await ext('activity', { issue: issueId, limit: 200 })) as ActivityEntry[]).slice().reverse()
    await sleep(1500)
    const st = await stateOf()
    assert.ok(st?.binding, 'the agent has a session binding')
    const file = findTranscript({ sessionId: st.binding.sessionId, cwd: st.binding.cwd })
    assert.ok(file && existsSync(file), 'the agent transcript was found')
    const tr = readTranscript(readFileSync(file, 'utf8'))
    const toolNames = tr.calls.map(c => c.name)
    console.log(`# agent tools: ${[...new Set(toolNames)].join(', ')}`)
    const byAgent = activity.filter(a => a.by === slotId)
    assert.ok(byAgent.length > 0, `the Activity shows the agent as author (by ${slotId}); entries: ${activity.map(a => `${a.byName}:${a.act}`).join(', ')}`)
    assert.ok(byAgent.some(a => a.act === 'deliver'), 'the agent delivered through the verb (Activity: deliver by the agent)')
    assert.ok(toolNames.some(n => /issues_ask$/.test(n)), `the question left through \`ask\` (tools: ${[...new Set(toolNames)].join(', ')})`)
    assert.ok(toolNames.some(n => /issues_(plan|item)$/.test(n)), 'the plan was made through the verbs')
    assert.ok(tr.notices.length > 0, 'tether delivered notices to the agent')
    assert.ok(activity.some(a => a.by === 'user' && a.act === 'return' && a.item === returned), 'the person returned one delivery')
    const back = finalDoc.deliverables.find(d => d.id === returned)!
    assert.ok(back.round >= 2, `the returned delivery was delivered again (round ${back.round})`)
    assert.ok(finalDoc.deliverables.length > 0 && finalDoc.deliverables.every(d => d.state === 'approved' || d.state === 'parked'), `everything approved: ${finalDoc.deliverables.map(d => `${d.id}:${d.state}`).join(',')}`)
    assert.ok(activity.filter(a => a.by === 'user' && a.act === 'approve').length >= 1, 'the person approved on screen')
    assert.equal(finalDoc.summary.stage, 'closed', 'the issue is closed')
    const invite = join(work, 'convite.md')
    assert.ok(existsSync(invite), `convite.md exists in ${work}: ${readdirSync(work).join(', ')}`)
    const inviteText = readFileSync(invite, 'utf8')
    writeFileSync(join(evidenceDir, 'convite.md'), inviteText)
    if (existsSync(join(work, 'lista.md'))) writeFileSync(join(evidenceDir, 'lista.md'), readFileSync(join(work, 'lista.md'), 'utf8'))
    assert.match(inviteText, /meio-dia|meio dia|12h|12:00|12 h/i, 'the invitation carries the noon the person said in the return')
    assert.ok(existsSync(join(work, 'lista.md')), 'lista.md exists')
    assert.deepEqual(errors, [], 'no error in the console')
    mark('teste', `cena completa em ${Math.round((Date.now() - startedAt) / 1000)} s`)
  } catch (e) {
    failure = e
    throw e
  } finally {
    await writeEvidence()
    // ---- stop what runs, by identity: the agent stops by the daemon first, then the app, the daemon and the pane host ----
    try {
      if (watcher) {
        for (const s of (await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots ?? []) {
          if (s.pid) { seenPids.add(s.pid); await watcher.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
        }
        for (const end = Date.now() + 40_000; Date.now() < end; await sleep(250)) {
          if ((await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots?.every((s: SlotState) => !s.pid)) break
        }
      }
    } catch { /* daemon gone */ }
    try { watcher?.close() } catch { /* gone */ }
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    await killTestPtyd(home).catch(() => [])
    // Proof that nothing of the test home is left: every process whose command line names the home, and every pid seen.
    const left: string[] = []
    for (const name of ['node.exe', 'claude.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe', 'powershell.exe', 'cmd.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} still alive`)
    console.log(`# processes of the test home left: ${left.length === 0 ? 'none' : left.join(', ')}`)
    if (process.env.ISSUE_AGENT_KEEP === '1') console.log(`home kept: ${home}; work kept: ${work}`)
    else {
      if (existsSync(home)) await removeHome(home).catch(() => {})
      if (existsSync(work)) await removeHome(work).catch(() => {})
    }
    if (!failure) assert.deepEqual(left, [], 'no process of the test home was left')
  }
})
