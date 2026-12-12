// E2E of the issue AND the channel with a REAL AI agent (Claude Code, haiku) in the REAL app (own home, pipe and tetherd, hidden window,
// extensions `issues` and channels on). The agent is a member of a channel; nobody briefs it: it knows the verbs only from what tether gives
// a real agent (the `tether` MCP door, the skills plugin: the issue skill §5, the channel's entry notice). The "person" speaks IN THE
// CHANNEL, on the screen (the channel's box), with natural phrases; she never types in the agent's terminal.
//   1. "tá ficando confuso esse assunto do relatório de vendas, abre a issue pra isso (com um plano curtinho)" -> the agent opens an issue
//      LINKED to that channel: the issues store has it with `channel` = the channel; the line of the tether is in the channel's record;
//      the channel's strip shows the issue's title.
//   2. The person opens the issue by the strip's title and presses "Discutir" on an item of its plan (the balloon under the pointer; the
//      strip's own "Discutir" when no item can be reached): the channel's box says "citando issue#N · <item>"; she writes "vamos discutir
//      esse assunto" and the line goes out carrying the item's link.
//   3. She changes her mind in the same channel: "pensando melhor, não é no relatório, é no painel de vendas; e tira o item <X>". The agent
//      follows: the issue's title or description says "painel", and the item is gone from the plan (dropped or parked).
// The test waits for FACTS in the issues store and in the channel's record (generous time: minutes per scene; one more wait of a scene when
// the agent is still busy). Evidence (never an environment, key or credential): C:/atrium/.tmp/m6-ai-channel-*.log.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-channel.claude.test.ts   (TETHER_* unset; one E2E at a time)
// Env: ISSUE_CHANNEL_KEEP=1 keeps the home and the work folder; ISSUE_CHANNEL_EVIDENCE_PREFIX moves the logs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { IssueDocument, Summary } from '../../extensions/issues/schema.ts'
import { claim, findProcesses, identify, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): unknown[]; activatePanel(id: string): void; ext?: { channels?: { run(id: string, arg?: unknown): void }; issues?: { issue(id: string): unknown } } }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const LOG = process.env.ISSUE_CHANNEL_EVIDENCE_PREFIX ?? 'C:/atrium/.tmp/m6-ai-channel'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const ROOM = 'conversa-vendas'
const PHRASE_1 = 'tá ficando confuso esse assunto do relatório de vendas, abre a issue pra isso, com um plano curtinho de uns três passos'
const PHRASE_2 = 'vamos discutir esse assunto'
const phrase3 = (item: string): string => `pensando melhor, não é no relatório, é no painel de vendas; e tira o item "${item}"`
/** The permissions a person gives this agent in a normal session (approving the cards): the tether door and its skills. */
const AGENT_ARGS = ['--model', 'haiku', '--allowedTools', 'mcp__tether,Skill,Read,Write,Edit,Bash(node:*)']

/** Evidence never carries a token: anything that looks like one (32+ url-safe chars mixing letters and digits, uuids aside) is cut out. */
function scrub(text: string): string {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
  const keep: string[] = []
  const masked = text.replace(uuid, m => { keep.push(m); return `\u0000${keep.length - 1}\u0000` })
  const cut = masked.replace(/(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, '[redacted]').replace(/TETHER_(SLOT|MCP)_KEY\S*/g, '[redacted]')
  return cut.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => keep[Number(i)]!)
}
const clock = (iso: string | number): string => new Date(iso).toLocaleTimeString('pt-BR', { hour12: false })

interface Turn { at: string; attrs: Record<string, string>; body: string }
interface Call { at: string; name: string; input: string; error?: string }

/** What the agent's transcript says: the notices tether delivered to it and the tools it called, with the errors given back. */
function readTranscript(raw: string): { notices: Turn[]; calls: Call[]; said: string[] } {
  const notices: Turn[] = [], calls: Call[] = [], said: string[] = []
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
      }
    }
  }
  return { notices, calls, said }
}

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

interface Line { seq: number; kind: string; from: { id: string; name: string }; body: string }

test('issue and channel with a real agent: opened linked from the channel, discussed with an item quoted, direction changed in the same channel', { timeout: 2_400_000 }, async () => {
  const startedAt = Date.now()
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-issues-channel-work-')) // outside the house: no CLAUDE.md up the tree
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'claude-haiku', name: 'Claude haiku', agent: 'claude', args: AGENT_ARGS }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  const seenPids = new Set<number>()
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let screenOf: (() => Promise<string>) | undefined
  let slotId = ''
  let channelId = ''
  let agentCmd = ''
  const timeline: { at: number; who: string; what: string }[] = []
  const mark = (who: string, what: string): void => { timeline.push({ at: Date.now(), who, what }); console.log(`# ${clock(Date.now())} ${who}: ${what}`) }
  let errors: string[] = []
  let failure: unknown
  let page!: Page

  const req = async (ext: string, name: string, args: unknown): Promise<any> => {
    const r = await page.evaluate(([e, n, a]) => window.tether.request({ t: 'ext-request', ext: e, name: n, args: a }), [ext, name, args] as const)
    if (r?.result === undefined) throw new Error(`request ${ext}.${name} ${JSON.stringify(args)} answered no result: ${JSON.stringify(r).slice(0, 300)}`)
    return r.result
  }
  const history = async (): Promise<Line[]> => ((await req('channels', 'history', { channel: channelId })).lines ?? []) as Line[]
  const issuesOfChannel = async (): Promise<Summary[]> => (((await req('issues', 'list', { limit: 200 })).issues ?? []) as Summary[]).filter(s => s.channel === channelId)
  const stateOf = async (): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)
  const transcript = async (): Promise<ReturnType<typeof readTranscript>> => {
    const st = await stateOf()
    const file = st?.binding ? findTranscript({ sessionId: st.binding.sessionId, cwd: st.binding.cwd }) : undefined
    return file && existsSync(file) ? readTranscript(readFileSync(file, 'utf8')) : { notices: [], calls: [], said: [] }
  }

  const writeEvidence = async (): Promise<void> => {
    try {
      const tr = await transcript()
      const lines = channelId && page && !page.isClosed() ? await history().catch(() => [] as Line[]) : []
      writeFileSync(`${LOG}-timeline.log`, scrub(timeline.map(t => `${clock(t.at)}  ${t.who.padEnd(8)} ${t.what}`).join('\n') + '\n'))
      writeFileSync(`${LOG}-channel.log`, scrub(lines.map(l => `#${l.seq} ${l.kind} ${l.from.name}: ${l.body}`).join('\n') + '\n'))
      writeFileSync(`${LOG}-tools.log`, scrub([`${tr.calls.length} tool calls, ${tr.calls.filter(c => c.error).length} with an error given back`, ...tr.calls.map(c => `${clock(c.at)}  ${c.name}  ${c.input.slice(0, 900)}${c.error ? `\n    ERROR GIVEN BACK: ${c.error.replace(/\s+/g, ' ').slice(0, 400)}` : ''}`)].join('\n') + '\n'))
      writeFileSync(`${LOG}-notices.log`, scrub(tr.notices.map(n => `--- ${clock(n.at)} ${Object.entries(n.attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}\n${n.body}\n`).join('\n') || '(none)\n'))
      writeFileSync(`${LOG}-agent-said.log`, scrub(tr.said.map(t => `---\n${t}`).join('\n') + '\n'))
      if (screenOf) writeFileSync(`${LOG}-agent-screen.log`, scrub((await screenOf().catch(() => '(screen not readable)')) + '\n'))
      if (failure) {
        if (agentCmd) writeFileSync(`${LOG}-agent-command.log`, scrub(`${agentCmd}\n`))
        const dlog = join(home, 'tetherd.log')
        if (existsSync(dlog)) writeFileSync(`${LOG}-daemon-tail.log`, scrub(readFileSync(dlog, 'utf8').split('\n').slice(-120).join('\n')))
        writeFileSync(`${LOG}-failure.log`, scrub(`${failure instanceof Error ? failure.stack ?? failure.message : String(failure)}\n`))
      }
      console.log(`# evidence: ${LOG}-*.log`)
    } catch (e) { console.error(`evidence not written: ${String(e)}`) }
  }

  try {
    ;({ app, page, errors } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    seenPids.add(pid)
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function' && typeof window.__tether.ext?.channels?.run === 'function')

    // ---- waiting by facts, with the agent's side told on failure ----
    const lastWords = async (): Promise<string> => { const t = await transcript(); return `the agent's last words: ${(t.said.slice(-1)[0] ?? '(none)').slice(0, 600)}; its tools: ${[...new Set(t.calls.map(c => c.name))].join(', ') || '(none)'}` }
    /** Polls `fn` until it answers; on the deadline, one more wait of `extraMs` when the agent is still in a turn. An agent idle for `idleMs` with nothing happening fails early. */
    const eventually = async <T>(what: string, fn: () => Promise<T | undefined | false>, ms: number, extraMs = 180_000, idleMs = 150_000): Promise<T> => {
      let end = Date.now() + ms, extended = false, idleSince = 0
      for (;;) {
        const v = await fn()
        if (v) return v
        const st = await stateOf()
        if (st?.turn) idleSince = 0; else idleSince ||= Date.now()
        if (idleSince && Date.now() - idleSince > idleMs) throw new Error(`AGENT: idle for ${idleMs / 1000} s and ${what} did not happen; ${await lastWords()}`)
        if (Date.now() > end) {
          if (!extended && st?.turn) { extended = true; end = Date.now() + extraMs; mark('teste', `mais ${extraMs / 1000} s para: ${what} (o agente ainda trabalha)`) } else throw new Error(`AGENT: ${what} did not happen in time; ${await lastWords()}`)
        }
        await sleep(2000)
      }
    }
    const idleAgent = async (secs: number): Promise<void> => { for (let quiet = 0; quiet < secs; await sleep(1000)) quiet = (await stateOf())?.turn ? 0 : quiet + 1 }

    // ---- the agent's tab, opened by the app's own dialog ----
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(1500, 1000) })
    await page.waitForFunction(() => Math.abs(document.documentElement.clientWidth - 1500) < 24)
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

    // ---- the channel: made and joined as the person does (the channels' own requests), opened on screen ----
    const made = await req('channels', 'create', { name: ROOM, title: 'Conversa de vendas' })
    channelId = made.channel.id as string
    await req('channels', 'join', { channel: channelId, agent: slotId })
    mark('pessoa', `cria o canal #${ROOM} e põe o agente nele`)
    const openChannel = async (): Promise<void> => { await page.evaluate(id => window.__tether.ext!.channels!.run('channels.open', { channel: id }), channelId) }
    await openChannel()
    const pane = page.locator(`.ch-pane[data-channel="${channelId}"]`)
    await pane.waitFor({ state: 'visible' })
    await eventually('the agent to hear the channel entry', async () => (await transcript()).notices.some(n => n.attrs.origin === 'channels'), 90_000, 0, 120_000)
    await idleAgent(4)
    /** The person writes in the channel's box, on the screen. */
    const say = async (text: string): Promise<void> => {
      await openChannel()
      const field = page.locator(`.ch-pane[data-channel="${channelId}"] .ch-field`)
      await field.fill(text)
      await field.press('Enter')
      await eventually(`the line "${text.slice(0, 40)}" in the channel`, async () => (await history()).some(l => l.body.includes(text)), 20_000, 0, 60_000)
      mark('pessoa', `diz no canal: "${text}"`)
    }
    const agentLinesAfter = async (seq: number): Promise<Line[]> => (await history()).filter(l => l.seq > seq && l.kind === 'message' && l.from.id === slotId)
    const lastSeq = async (): Promise<number> => (await history()).reduce((m, l) => Math.max(m, l.seq), 0)

    // ================= 1. the issue is opened already linked to the channel =================
    const seq1 = await lastSeq()
    await say(PHRASE_1)
    const issue = await eventually('an issue linked to the channel', async () => (await issuesOfChannel())[0], 300_000)
    mark('issue', `nasceu ligada ao canal: issue#${issue.number} "${issue.title}"`)
    assert.equal(issue.channel, channelId, `the issue's channel is the conversation's channel (${channelId}); it is ${issue.channel}`)
    const issueId = issue.id
    const readDoc = async (): Promise<IssueDocument> => req('issues', 'read', { issue: issueId })
    const tieLine = await eventually('the tether line in the channel', async () => (await history()).find(l => l.body.includes(`issue#${issue.number} ligada a este canal`)), 30_000, 0, 60_000)
    mark('canal', `linha do tether: "${tieLine.body}"`)
    // the plan asked for (the agent may take a moment more), then quiet
    await eventually('a plan on the issue', async () => (await readDoc()).plan.length > 0, 240_000)
    await idleAgent(10)
    const doc1 = await readDoc()
    const leaves = doc1.plan.filter(p => !doc1.plan.some(c => c.parent === p.id))
    mark('issue', `estado após a cena 1: título "${doc1.summary.title}", estágio ${doc1.summary.stage}, dono ${doc1.summary.ownerName ?? '-'}, plano: ${doc1.plan.map(p => `${p.id}${p.parent ? `<${p.parent}` : ''}[${p.state}] ${p.text}`).join(' | ')}`)
    assert.ok(leaves.length >= 1, `the agent made a plan with at least one item; plan: ${JSON.stringify(doc1.plan)}`)
    const tr1 = await transcript()
    const creates = tr1.calls.filter(c => /issues_create$/.test(c.name))
    mark('agente', `ferramentas: ${[...new Set(tr1.calls.map(c => c.name))].join(', ')}`)
    assert.ok(creates.length > 0, 'the agent opened the issue with the verb create')
    const linkedOnCreate = creates.some(c => /"channel"/.test(c.input)) || tr1.calls.some(c => /issues_channel$/.test(c.name))
    assert.ok(linkedOnCreate, `the agent tied the issue to the channel through the verbs (create.channel or channel); create calls: ${creates.map(c => c.input.slice(0, 300)).join(' || ')}`)
    const said1 = await agentLinesAfter(seq1)
    mark('canal', `respostas do agente: ${said1.map(l => `"${l.body.slice(0, 200)}"`).join(' ; ') || '(nenhuma fala no canal)'}`)
    // the strip of the channel shows the issue
    await pane.locator('.ch-strip-t').waitFor({ state: 'visible', timeout: 20_000 })
    assert.equal((await pane.locator('.ch-strip-t').innerText()).trim(), doc1.summary.title.trim(), 'the channel strip shows the issue title')
    mark('tela', `a faixa do canal mostra "${doc1.summary.title}"`)

    // ================= 2. Discutir: the item quoted in the channel's box =================
    const seq2 = await lastSeq()
    const target = leaves[leaves.length - 1]!
    await pane.locator('.ch-strip-t').click() // the person opens the issue by the strip's title
    await page.waitForFunction(id => window.__tether.panelIds().includes(`issue:${id}`), issueId)
    await page.evaluate(id => window.__tether.activatePanel(`issue:${id}`), issueId)
    const ip = page.locator('.is-pane').filter({ has: page.locator('.is-t') }).first()
    await ip.waitFor({ state: 'visible' })
    let quoted: 'item' | 'issue' = 'item'
    const row = ip.locator(`.pa [data-key="${target.id}"]`)
    for (let i = 0; i < 6 && (await row.count()) === 0; i++) { await ip.locator('.pa-m:not(.open) .pa-hd').first().click().catch(() => undefined); await sleep(300) }
    if ((await row.count()) > 0) {
      await row.scrollIntoViewIfNeeded()
      const box = (await row.boundingBox())!
      const px = box.x + Math.min(box.width / 2, 60), py = box.y + box.height / 2
      await page.mouse.move(px - 30, py)
      await page.mouse.move(px, py, { steps: 3 })
      const balloon = ip.locator('.is-disc')
      await balloon.waitFor({ state: 'visible' })
      assert.equal((await balloon.innerText()).trim(), 'Discutir')
      await balloon.click()
    } else {
      quoted = 'issue'
      mark('tela', `o item ${target.id} não está à vista na guia; a pessoa usa o "Discutir" da faixa do canal`)
      await openChannel()
      await pane.locator('.ch-strip-discuss').click()
    }
    const bar = page.locator('.ch-reply.quote:visible').first()
    await bar.waitFor({ state: 'visible' })
    const barText = (await bar.locator('.ch-reply-who').innerText()).replace(/\s+/g, ' ')
    const itemText = target.text.replace(/\s+/g, ' ').trim()
    const want = quoted === 'item' ? `citando issue#${issue.number} · ${itemText.slice(0, 18)}` : `citando issue#${issue.number}`
    assert.ok(barText.startsWith(want), `the box says "${want}…"; it says "${barText}"`)
    mark('tela', `o canal mostra a citação: "${barText}"`)
    const link = await bar.getAttribute('data-link')
    assert.ok(link, 'the quote carries the address (data-link)')
    const field = page.locator('.ch-field:visible').first()
    await field.fill(PHRASE_2)
    await field.press('Enter')
    await eventually('the quoted line in the channel', async () => (await history()).find(l => l.seq > seq2 && l.body.includes(PHRASE_2)), 20_000, 0, 60_000)
    const sent = (await history()).find(l => l.seq > seq2 && l.body.includes(PHRASE_2))!
    mark('pessoa', `diz no canal (citando ${quoted === 'item' ? 'o item' : 'a issue'}): "${sent.body}"`)
    assert.ok(sent.body.startsWith(link!), `the line carries the quoted address at the start; body "${sent.body}", link "${link}"`)
    await bar.waitFor({ state: 'hidden' })
    // The agent's answer is read, not asserted: Discutir is the person's act.
    await idleAgent(8)
    mark('canal', `respostas do agente à discussão: ${(await agentLinesAfter(seq2)).map(l => `"${l.body.slice(0, 300)}"`).join(' ; ') || '(nenhuma fala)'}`)
    mark('issue', `estado após a cena 2: ${(await readDoc()).plan.length} item(ns) no plano, título "${(await readDoc()).summary.title}"`)

    // ================= 3. changing one's mind, in the same channel =================
    const seq3 = await lastSeq()
    await say(phrase3(itemText))
    const gone = async (): Promise<boolean> => { const d = await readDoc(); const it = d.plan.find(p => p.id === target.id); return it === undefined || it.state === 'parked' }
    const followed = await eventually('the issue to follow the new direction (painel in the title, description or plan; item gone)', async () => {
      const d = await readDoc()
      const painel = [d.summary.title, d.description, ...d.plan.filter(p => p.state !== 'parked').map(p => p.text)].some(t => /painel/i.test(t))
      return painel && (await gone()) ? d : undefined
    }, 300_000)
    await idleAgent(8)
    const doc3 = await readDoc()
    mark('issue', `estado após a cena 3: título "${doc3.summary.title}"; descrição "${doc3.description.replace(/\s+/g, ' ').slice(0, 300)}"; plano: ${doc3.plan.map(p => `${p.id}[${p.state}] ${p.text}`).join(' | ')}`)
    mark('canal', `respostas do agente à mudança: ${(await agentLinesAfter(seq3)).map(l => `"${l.body.slice(0, 300)}"`).join(' ; ') || '(nenhuma fala)'}`)
    assert.ok(followed, 'the issue followed')
    assert.ok([doc3.summary.title, doc3.description, ...doc3.plan.filter(p => p.state !== 'parked').map(p => p.text)].some(t => /painel/i.test(t)), 'the new direction (painel) is in the title, the description or the plan items')
    const left = doc3.plan.find(p => p.id === target.id)
    assert.ok(left === undefined || left.state === 'parked', `the item "${itemText}" was taken out of the plan; it is ${JSON.stringify(left)}`)
    const inChannel = await issuesOfChannel()
    assert.equal(inChannel.length, 1, `the agent changed the issue, not made another: the channel holds ${inChannel.map(s => `#${s.number} ${s.title}`).join(' | ')}`)
    assert.deepEqual(errors, [], 'no error in the console')
    mark('teste', `cena completa em ${Math.round((Date.now() - startedAt) / 1000)} s`)
  } catch (e) {
    failure = e
    throw e
  } finally {
    await writeEvidence()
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
    const left: string[] = []
    for (const name of ['node.exe', 'claude.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe', 'powershell.exe', 'cmd.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} still alive`)
    console.log(`# processes of the test home left: ${left.length === 0 ? 'none' : left.join(', ')}`)
    if (process.env.ISSUE_CHANNEL_KEEP === '1') console.log(`home kept: ${home}; work kept: ${work}`)
    else {
      if (existsSync(home)) await removeHome(home).catch(() => {})
      if (existsSync(work)) await removeHome(work).catch(() => {})
    }
    if (!failure) assert.deepEqual(left, [], 'no process of the test home was left')
  }
})
