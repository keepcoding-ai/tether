// E2E of a computer restored from the sync repository (#51), by the SCREEN, on two machines side by side. Each machine is the
// REAL app (hidden window) with its own tetherd, tether home, preferences folder, person's home (USERPROFILE), pipes, ptyd and
// Electron profile; the remote is a bare git repository in a temp folder; `claude` is a stand-in (no LLM).
//   1. machine A: a desk with a shell, an agent with a given name, a profile and a conversation, an agent in a folder B does not
//      have and one outside the person's home; she connects the sync and creates its passphrase by the palette and the dialogs;
//   2. machine B, empty: she connects to the same repository and types the passphrase; the desk, the panes and the profile come,
//      with no conflict and in place of B's untouched desk, which never reaches A; they come hibernated; the agent says its conversation stayed on the other machine, asleep and awake;
//   3. both sync again: A lost nothing, no word of the conversation is in any object of the repository (history included), and
//      neither B's window nor its logs carry an error;
//   4. the pane whose folder B does not have says so and offers to choose it: chosen (the native dialog is answered in Electron's
//      main), the pane is born there with the app open, and A loses nothing; closing a waiting pane says, and is, a close on both.
// Screenshots and both machines' logs in SYNC_RESTORE_SHOTS_DIR (default C:/atrium/.tmp/i51-fotos).
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/app.sync-restore.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { removeHome } from '../unit/daemon.helpers.ts'
import { build, daemonMain, electronPath, mainPath, Owner, sleep, untilTrue } from './boards-kit.ts'
import { underTestTmp } from './app-env.ts'
import { stopPtyd } from './ptyd-driver.ts'

const SHOTS = process.env.SYNC_RESTORE_SHOTS_DIR ?? 'C:/atrium/.tmp/i51-fotos'
const TAG = randomBytes(4).toString('hex')
const PASS = `senha-de-teste-${TAG}`
/** What must never leave machine A: the person's words, the agent's answer and the title the session gave itself. */
const ASKED = `pergunta-reservada-${TAG}`
const ANSWERED = `resposta-reservada-${TAG}`
const TITLED = `titulo-reservado-${TAG}`
const NAMED = 'Planta da casa'
const STAYED = 'A conversa desta guia ficou na outra máquina'

/**
 * The stand-in for `claude`: says it is up the way the SessionStart hook does, records how it was started, and answers each line with a turn, a session
 * title (OSC) and a transcript on its own machine.
 */
const STUB = `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const { TETHER_HOME: home, TETHER_SLOT_ID: slot, USERPROFILE: person } = process.env
const conf = join(person, '.claude')
const bench = join(home, 'bench'); mkdirSync(bench, { recursive: true }); mkdirSync(conf, { recursive: true })
const session = randomUUID()
appendFileSync(join(bench, slot + '.starts.jsonl'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n')
appendFileSync(join(home, 'slots', slot + '.jsonl'), JSON.stringify({ v: 1, ts: new Date().toISOString(), slotId: slot, agent: 'claude', kind: 'start', source: 'startup', sessionId: session, cwd: process.cwd(), resume: { cwd: process.cwd(), args: ['--resume', session] } }) + '\\n')
const attention = kind => writeFileSync(join(home, 'slots', slot + '.attention'), JSON.stringify({ ts: new Date().toISOString(), kind }) + '\\n')
if (process.stdin.setRawMode) process.stdin.setRawMode(true)
process.stdout.write('Agente de teste pronto.\\r\\n> ')
let line = ''
process.stdin.on('data', d => {
  for (const c of d.toString().replace(/\\x1b\\[[0-9;?]*[A-Za-z]/g, '')) {
    if (c !== '\\r') { if (c >= ' ') { line += c; process.stdout.write(c) } continue }
    const asked = line; line = ''
    if (!asked.trim()) continue
    attention('start')
    const answer = '${ANSWERED}'
    process.stdout.write('\\r\\n' + answer + '\\r\\n> \\x1b]0;${TITLED}\\x07')
    appendFileSync(join(conf, session + '.jsonl'), JSON.stringify({ asked, answer, title: '${TITLED}' }) + '\\n')
    setTimeout(() => attention('done'), 200)
  }
})
setInterval(() => {}, 60000)
`

/** One computer: everything it has is in folders and pipes of its own. */
class Machine {
  readonly label: string
  /** TETHER_HOME (also Electron's userData, `<home>/electron`). */
  readonly home = mkdtempSync(join(tmpdir(), 'tether-i51-'))
  /** The person's things: her home (USERPROFILE), her preferences (TETHER_USER_DIR), the shim on PATH. */
  readonly base = mkdtempSync(join(tmpdir(), 'tether-i51-base-'))
  readonly person = join(this.base, 'person')
  readonly user = join(this.base, 'user')
  readonly owner = new Owner()
  /** Console errors and exceptions of the window. */
  readonly errors: string[] = []
  app!: ElectronApplication
  page!: Page

  constructor(label: string) {
    this.label = label
    for (const d of ['person', 'user', 'shim', 'person/AppData/Local', 'person/AppData/Roaming']) mkdirSync(join(this.base, d), { recursive: true })
    writeFileSync(join(this.base, 'shim', 'agent.mjs'), STUB)
    writeFileSync(join(this.base, 'shim', 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${join(this.base, 'shim', 'agent.mjs')}" %*\r\n`)
    // Off: what reaches outside the home (a system-wide shortcut, a browser bridge, the network).
    writeFileSync(join(this.user, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'remote', 'computer'] } }))
  }

  /** Nothing of the shell this test runs from: no CLAUDE*, no TETHER_* (slot id and key included); all paths are this machine's. */
  private env(): Record<string, string> {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|ANTHROPIC|TETHER_|ELECTRON_|GIT_|HOME$|XDG_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
    const path = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
    env[path] = `${join(this.base, 'shim')};${env[path] ?? ''}`
    const pipe = (part: string): string => `\\\\.\\pipe\\tether-i51-${this.label}-${part}-${TAG}`
    return {
      ...env, TETHER_HOME: this.home, TETHER_USER_DIR: this.user, TETHER_PIPE: pipe('d'), TETHER_PTYD_PIPE: pipe('p'), TETHER_E2E_HIDDEN: '1',
      USERPROFILE: this.person, LOCALAPPDATA: join(this.person, 'AppData', 'Local'), APPDATA: join(this.person, 'AppData', 'Roaming'), GIT_CONFIG_GLOBAL: join(this.base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    }
  }

  async open(): Promise<void> {
    const env = this.env()
    for (const k of ['TETHER_HOME', 'TETHER_USER_DIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) assert.ok(underTestTmp(env[k]!), `${k} is a test folder`)
    writeFileSync(env.GIT_CONFIG_GLOBAL!, '')
    this.app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    this.owner.app = this.app
    this.page = await this.app.firstWindow()
    this.page.setDefaultTimeout(30_000)
    this.page.on('pageerror', e => { this.errors.push(`pageerror: ${e.stack}`) })
    this.page.on('console', m => { if (m.type() === 'error') this.errors.push(`console: ${m.text()}`) })
    await this.page.waitForSelector('#conn.on', { timeout: 120_000 })
    await this.owner.claimDaemon(this.page)
    // Isolation, asked of the running app itself: its Electron profile and its tetherd are this machine's.
    assert.equal(await this.app.evaluate(({ app }) => app.getPath('userData')), join(this.home, 'electron'))
    assert.ok(this.owner.daemons[0]!.cmd!.includes(daemonMain))
    await this.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800))
  }

  /** The window as she sees it (capturePage: the window is hidden). */
  async shot(name: string, settleMs = 500): Promise<void> {
    await this.page.mouse.move(640, 798)
    await sleep(settleMs)
    const b64 = await this.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'))
  }

  slots(): Promise<SlotState[]> { return this.page.evaluate(() => (window as any).__tether.slots()) }
  async slot(id: string): Promise<SlotState | undefined> { return (await this.slots()).find(s => s.slotId === id) }
  async panes(): Promise<string[]> { return ((await this.page.evaluate(() => (window as any).__tether.panelIds())) as string[]).sort() }
  activate(id: string): Promise<void> { return this.page.evaluate(i => (window as any).__tether.activate(i), id) }

  /** A command, by the palette: its name typed, its row clicked. */
  async command(id: string, typed: string): Promise<void> {
    await this.page.keyboard.press('Control+Shift+P')
    await this.page.waitForFunction(() => (window as any).__tether.palette().open)
    await this.page.keyboard.type(typed)
    await this.page.click(`li[data-command="${id}"]`)
  }

  /** The sync's popover on the top bar, opened if it is not; its text. */
  async popover(): Promise<string> {
    const pop = this.page.locator('.sync-pop')
    if (!(await pop.isVisible())) await this.page.click('.status-wrap[data-status="sync.status"] .status-btn')
    await pop.locator('.sync-pop-head').waitFor()
    return await pop.innerText()
  }

  async closePopover(): Promise<void> {
    await this.page.keyboard.press('Escape')
    await this.page.locator('.sync-pop').waitFor({ state: 'hidden' })
  }

  /** The palette's "Conectar a um repositório…", the address typed, Enter; ends when the first cycle did (the window may reload). */
  async connect(url: string, photo: string): Promise<any> {
    await this.command('sync.connect', 'Conectar a um repo')
    await this.page.waitForSelector('dialog.picker[open]')
    await this.page.keyboard.type(url)
    await this.shot(photo)
    await this.page.keyboard.press('Enter')
    await untilTrue(`${this.label}: connected`, async () => { const v = await this.view().catch(() => ({})); return v.connected && !v.running && !!v.last }, 120_000)
    await this.page.waitForSelector('#conn.on')
    const v = await this.view()
    assert.equal(v.last.ok, true, JSON.stringify(v.last.error))
    return v.last.report
  }

  /** The passphrase step's button, then the dialog that says it went through. */
  async submitPassphrase(title: string): Promise<void> {
    await this.page.click('dialog.sync-pass [data-choice="submit"]')
    const done = this.page.locator('dialog.ask[open]:not(.sync-pass)')
    await done.waitFor({ timeout: 90_000 })
    assert.match(await done.innerText(), new RegExp(title))
    await done.locator('[data-choice="ok"]').click()
    await done.waitFor({ state: 'detached' })
  }

  /** "Sincronizar agora" in the popover; the popover's text when the cycle ended well. */
  async syncNow(): Promise<string> {
    const at = (await this.view()).last?.at
    await this.popover()
    await this.page.click('.sync-pop [data-action="now"]')
    await untilTrue(`${this.label}: the cycle ended`, async () => { const v = await this.view().catch(() => ({})); return v.running === false && !!v.last && v.last.at !== at }, 90_000)
    await this.page.waitForSelector('#conn.on')
    const v = await this.view()
    assert.equal(v.last.ok, true, JSON.stringify(v.last.error))
    return await this.popover()
  }

  view(): Promise<any> { return this.page.evaluate(() => (window as any).__tether.ext?.sync?.sync?.view() ?? {}) }

  paneText(id: string): Promise<string> { return this.page.locator(`.panel[data-slot-id="${id}"]`).innerText() }

  /** The next native "Escolher pasta" answers `path` (the dialog itself never opens). */
  answerFolder(path: string): Promise<void> {
    return this.app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as unknown as typeof dialog.showOpenDialog }, path)
  }

  /** A choice of the card inside a pane. */
  onCard(id: string, action: string): Promise<void> { return this.page.click(`.panel[data-slot-id="${id}"] .panel-overlay [data-action="${action}"]`) }

  /** How the stand-in was started on this machine, once per start. */
  starts(id: string): { args: string[]; cwd: string }[] {
    const f = join(this.home, 'bench', `${id}.starts.jsonl`)
    return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []
  }

  /** Log lines that tell of an error ("falharam —" is the list of failed extensions, empty). */
  logErrors(): string[] {
    return this.logFiles().flatMap(f => readFileSync(join(this.home, f), 'utf8').split('\n').filter(l => /\b(error|erro|exception|failed|falhou|falharam|fatal|unhandled)\b/i.test(l.replace('falharam —', ''))).map(l => `${f}: ${l}`))
  }

  logFiles(): string[] { return readdirSync(this.home).filter(f => /\.(log|jsonl)$/.test(f)) }

  keepLogs(): void {
    const dir = join(SHOTS, `logs-${this.label}`)
    mkdirSync(dir, { recursive: true })
    for (const f of [...this.logFiles(), 'sync-last.json']) if (existsSync(join(this.home, f))) copyFileSync(join(this.home, f), join(dir, f))
    writeFileSync(join(dir, 'window-errors.txt'), this.errors.join('\n'))
  }

  async close(): Promise<void> {
    await this.owner.stop()
    await stopPtyd(this.home)
    await sleep(500)
    await removeHome(this.home)
    await removeHome(this.base)
  }
}

/** Every object of a git repository, history and unreachable ones included, uncompressed. */
const everyObject = (dir: string): string => execFileSync('git', ['-C', dir, 'cat-file', '--batch-all-objects', '--batch'], { maxBuffer: 1 << 28 }).toString('utf8')

test('a computer restored from the sync repository, by the screen: desk, panes and profile come back, the conversation stays, the origin loses nothing', { timeout: 900_000 }, async t => {
  build()
  mkdirSync(SHOTS, { recursive: true })
  const repo = mkdtempSync(join(tmpdir(), 'tether-i51-remote-'))
  const remote = join(repo, 'sync.git')
  execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'ignore' })
  const url = pathToFileURL(remote).href
  const a = new Machine('a')
  const b = new Machine('b')
  try {
    for (const d of ['casa', 'obra', 'so-em-a']) mkdirSync(join(a.person, d))
    for (const d of ['casa', 'obra']) mkdirSync(join(b.person, d))
    mkdirSync(join(b.base, 'meu-terreno')) // the same place on B, under another name
    mkdirSync(join(a.base, 'galpao'))
    mkdirSync(join(a.base, 'terreno')) // outside the person's home: it travels under a place name, unknown to B
    writeFileSync(join(a.home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'arquiteta', name: 'Arquiteta', agent: 'claude', args: [] }] }))

    // ---- 1. machine A: the desk, a conversation, the link and the passphrase ----
    await a.open()
    const create = async (kind: string, cwd: string, extra: Record<string, unknown> = {}): Promise<string> => {
      const r = await a.page.evaluate(q => (window as any).tether.request(q), { t: 'create', kind, cwd, start: true, ...extra }) as any
      assert.equal(r.t, 'ok', JSON.stringify(r))
      const id = r.slot.slotId as string
      await a.page.evaluate(i => (window as any).__tether.openSlot(i), id)
      await untilTrue(`${id} running`, async () => (await a.slot(id))?.status === 'running' && (await a.panes()).includes(id) && (kind === 'shell' || a.starts(id).length === 1), 60_000)
      return id
    }
    const shell = await create('shell', join(a.person, 'obra'))
    const agent = await create('claude', join(a.person, 'casa'), { name: NAMED, profileId: 'arquiteta' })
    const gone = await create('claude', join(a.person, 'so-em-a'), { name: 'Pasta só em A' })
    const outside = await create('claude', join(a.base, 'terreno'), { name: 'Fora da casa' })
    const all = [shell, agent, gone, outside].sort()
    assert.deepEqual(await a.panes(), all)
    await a.activate(agent)
    await a.page.locator(`.panel[data-slot-id="${agent}"] .xterm`).click()
    await a.page.keyboard.type(ASKED)
    await a.page.keyboard.press('Enter')
    await untilTrue('the agent answered', async () => (await a.slot(agent))?.hadConversation === true && (await a.page.evaluate(i => (window as any).__tether.text(i), agent) as string).includes(ANSWERED))
    await a.shot('01-A-mesa-de-origem')
    const pidsOfA = (await a.slots()).map(s => [s.slotId, s.pid]).sort()

    const first = await a.connect(url, '02-A-conectar-ao-repositorio')
    assert.equal(first.connect.remoteEmpty, true)
    await a.page.waitForSelector('dialog.sync-pass[data-dialog="sync.passphrase.set"]')
    await a.page.fill('dialog.sync-pass [data-field="next"]', PASS)
    await a.page.fill('dialog.sync-pass [data-field="again"]', PASS)
    await a.shot('03-A-criar-a-senha')
    await a.submitPassphrase('Senha criada')
    assert.match(await a.popover(), /Trocar a senha/)
    await a.shot('04-A-sincronizacao-ligada')
    await a.closePopover()

    // ---- 2. machine B, empty: link, passphrase, and what comes ----
    await b.open()
    assert.deepEqual([await b.panes(), await b.slots()], [[], []], 'B starts with nothing')
    await b.shot('05-B-antes-vazia')
    const got = await b.connect(url, '06-B-conectar-ao-repositorio')
    assert.equal(got.connect.remoteEmpty, false)
    assert.equal(got.keyring.state, 'needs-passphrase')
    // The window reloaded with the desks that arrived: the step opens by itself on the new page.
    const step = b.page.locator('dialog.sync-pass[data-dialog="sync.passphrase.unlock"]')
    await t.test('B asks for the passphrase right after connecting', async () => {
      await step.waitFor({ timeout: 30_000 })
      await b.shot('31-B-pede-a-senha-ao-conectar')
      // Cancelled, it does not come back with another reload.
      await step.locator('[data-choice="cancel"]').click()
      await step.waitFor({ state: 'detached' })
      await b.page.reload()
      await b.page.waitForSelector('#conn.on')
      await untilTrue('b: the view is back', async () => !!(await b.view().catch(() => ({}))).last)
      await sleep(1500)
      assert.equal(await step.count(), 0, 'cancelled: the reload does not ask again')
    })
    const onArrival = await b.popover()
    // A new machine with only what the app makes by itself takes the repository: no conflict, no desk of its own, nothing sent.
    assert.doesNotMatch(onArrival, /Conflito em|Subi/)
    assert.deepEqual([got.conflicts, got.written, got.removed, got.pushed], [[], [], [], false])
    const deskNames = (m: Machine): Promise<string[]> => m.page.evaluate(() => (window as any).__tether.layout().desks.map((d: any) => d.name))
    assert.deepEqual(await deskNames(b), ['Mesa 1'], "A's desk only")
    await b.shot('07-B-sync-ao-chegar')
    await b.page.click('.sync-pop [data-action="passphrase"]')
    await step.waitFor()
    await b.page.fill('dialog.sync-pass [data-field="passphrase"]', PASS)
    await b.shot('08-B-digitar-a-senha')
    await b.submitPassphrase('Senha certa')
    assert.match(await b.popover(), /A pasta terreno não está mapeada nesta máquina \(1 painel espera\)/)
    await b.shot('09-B-sync-com-senha')
    await b.closePopover()

    assert.deepEqual(await b.panes(), all, 'every pane of A is on B')
    const arrived = new Map((await b.slots()).map(s => [s.slotId, s]))
    assert.deepEqual([...arrived.keys()].sort(), [shell, agent, gone].sort(), 'the one with no place here waits')
    for (const s of arrived.values()) assert.deepEqual([s.status, s.want, s.pid], ['exited', 'asleep', undefined], `${s.slotId} came hibernated`)
    assert.equal(arrived.get(agent)!.name, NAMED)
    assert.equal(arrived.get(agent)!.profileName, 'Arquiteta')
    assert.equal(arrived.get(agent)!.cwd.toLowerCase(), join(b.person, 'casa').toLowerCase(), 'the folder is the one of this machine')
    assert.equal(arrived.get(agent)!.conversationElsewhere, true)
    assert.ok((await b.page.evaluate(() => (window as any).__tether.profiles()) as { name: string }[]).some(p => p.name === 'Arquiteta'), 'the profile came')

    // The hibernated guide seen without waking it: "Espiar guia…".
    await b.command('peek.pick', 'Espiar guia')
    await b.page.waitForSelector('dialog.picker[open]')
    await b.page.keyboard.type(NAMED)
    await b.page.keyboard.press('Enter')
    const card = b.page.getByText(`${STAYED} e não veio para cá.`)
    await card.waitFor()
    assert.equal((await b.slot(agent))!.status, 'exited', 'looking does not wake it')
    await b.shot('10-B-guia-hibernada-com-o-aviso')
    await b.page.locator('.peek-close:visible').click() // Esc in the content is the terminal's, by rule
    await card.waitFor({ state: 'hidden' })

    // The desk that came is the one in front, hibernated; its own menu wakes it, and that starts its panes.
    await b.page.click('#desk-switch .seg[data-desk]', { button: 'right' })
    await b.page.getByText('Despertar mesa', { exact: true }).waitFor()
    await b.shot('11-B-despertar-a-mesa')
    await b.page.getByText('Despertar mesa', { exact: true }).click()
    await untilTrue('the shell and the agent run on B', async () => (await b.slot(shell))?.status === 'running' && (await b.slot(agent))?.status === 'running' && b.starts(agent).length === 1, 60_000)
    await untilTrue('the pane without folder says so', async () => (await b.slot(gone))?.error?.code === 'cwd-missing')
    await b.activate(shell)
    await b.shot('12-B-mesa-restaurada')
    await b.activate(agent)
    await untilTrue('the strip', async () => (await b.paneText(agent)).includes(`${STAYED}. Aqui é uma conversa nova.`))
    await b.shot('13-B-faixa-depois-de-despertar')
    assert.ok(!b.starts(agent)[0]!.args.some(x => /^(--resume|--continue|-r|-c)$/.test(x)), 'a new conversation, nothing resumed')
    assert.ok(!(await b.page.evaluate(i => (window as any).__tether.text(i), agent) as string).includes(TAG), 'nothing of the conversation on B')
    await b.activate(gone)
    await untilTrue('the card of the missing folder', async () => /A pasta não existe mais/.test(await b.paneText(gone)))
    assert.match(await b.paneText(gone), /Escolher outra pasta/)
    await b.shot('14-B-guia-cuja-pasta-nao-existe')
    await b.activate(outside)
    await untilTrue('the card of the waiting guide', async () => /A pasta desta guia ficou na outra máquina/.test(await b.paneText(outside)))
    const waiting = await b.paneText(outside)
    assert.match(waiting, /"terreno"/, 'it says which folder it was')
    assert.match(waiting, /Escolher a pasta/)
    assert.match(waiting, /sai desta mesa e, na próxima sincronização, também da outra máquina/)
    assert.doesNotMatch(waiting, /Slot desconhecido|Só remove o painel/)
    await b.shot('21-B-guia-espera-a-pasta')

    // ---- 3. both sync again ----
    const again = await b.syncNow()
    assert.match(again, /painel espera/, 'the popover keeps saying a pane waits')
    await b.shot('16-B-sincronizada-de-novo')
    await b.closePopover()
    await a.syncNow()
    await a.shot('17-A-sincronizada-de-novo')
    await a.closePopover()
    await b.syncNow()
    await b.closePopover()
    assert.deepEqual((await a.panes()).filter(p => all.includes(p)), all, 'A lost no pane')
    assert.deepEqual((await a.slots()).map(s => [s.slotId, s.pid]).sort(), pidsOfA, 'the processes of A are the same, untouched')
    assert.ok((await a.page.evaluate(i => (window as any).__tether.text(i), agent) as string).includes(ANSWERED), 'the conversation goes on in A')
    await a.activate(agent)
    await a.shot('18-A-nao-perdeu-guia')
    for (const m of [a, b]) assert.deepEqual(await deskNames(m), ['Mesa 1'], `no empty desk of the new machine on ${m.label}`)

    // The conversation is on A's disk and in no object of the repository, nor of either machine's sync folder.
    assert.ok(readdirSync(join(a.person, '.claude')).some(f => f.endsWith('.jsonl') && readFileSync(join(a.person, '.claude', f), 'utf8').includes(ASKED)), 'control: A has the conversation on disk')
    for (const dir of [remote, join(a.user, 'sync'), join(b.user, 'sync')]) {
      const text = everyObject(dir)
      assert.ok(text.includes(NAMED), `control: the search sees what did travel (${dir})`)
      for (const w of [ASKED, ANSWERED, TITLED, PASS]) assert.ok(!text.includes(w), `${w} is in ${dir}`)
    }
    // ---- 4. the guide that waits for a folder ----
    // Closing it is asked, in words that say it goes from A too; left open, it stays.
    await b.activate(outside)
    await b.onCard(outside, 'close')
    const ask = b.page.locator('dialog.ask[open]')
    await ask.waitFor()
    assert.match(await ask.innerText(), /Fechar esta guia também na outra máquina\?/)
    await b.shot('22-B-fechar-avisa')
    await ask.getByText('Deixar aberta').click()
    await ask.waitFor({ state: 'detached' })
    assert.ok((await b.panes()).includes(outside))

    // A folder that cannot be it is refused on the card, and she may choose again.
    await b.answerFolder(b.person)
    await b.onCard(outside, 'give-folder')
    await untilTrue('the refusal on the card', async () => /Não deu para usar essa pasta: essa é a sua pasta pessoal inteira/.test(await b.paneText(outside)), 60_000)
    await b.shot('23-B-pasta-recusada')

    const there = join(b.base, 'meu-terreno')
    const electronPid = b.app.process().pid
    await b.answerFolder(there)
    await b.onCard(outside, 'give-folder')
    await untilTrue('the card says it is on its way', async () => /Abrindo a guia na pasta escolhida/.test(await b.paneText(outside)))
    await b.shot('24-B-abrindo-na-pasta-escolhida', 0)
    await untilTrue('the guide is born and runs', async () => (await b.slot(outside).catch(() => undefined))?.status === 'running' && b.starts(outside).length === 1, 60_000)
    await b.page.waitForSelector('#conn.on')
    assert.equal(b.starts(outside)[0]!.cwd.toLowerCase(), there.toLowerCase(), 'in the folder she chose')
    assert.equal(b.app.process().pid, electronPid, 'the app was not reopened')
    assert.deepEqual((await b.panes()).filter(p => all.includes(p)), all, 'in its own place, with the others')
    await untilTrue('its screen', async () => (await b.page.evaluate(i => (window as any).__tether.text(i), outside) as string).includes('Agente de teste pronto.'))
    assert.equal((await b.slot(shell))!.status, 'running', 'the ones that ran still run')
    await b.shot('25-B-guia-nascida')

    const settled = await b.syncNow()
    assert.doesNotMatch(settled, /espera/)
    await b.closePopover()
    await a.syncNow()
    await a.closePopover()
    assert.deepEqual((await a.panes()).filter(p => all.includes(p)), all, 'A lost no pane')
    assert.deepEqual((await a.slots()).map(s => [s.slotId, s.pid]).sort(), pidsOfA, 'nor a process')
    assert.equal((await a.slot(outside))!.cwd.toLowerCase(), join(a.base, 'terreno').toLowerCase(), "A's folder is A's")
    await a.activate(outside)
    await a.shot('26-A-nao-perdeu-guia')

    // Closing one that waits does what its words say: it goes from both, and only it.
    const shed = await create('claude', join(a.base, 'galpao'), { name: 'Galpão' })
    await sleep(1500) // the debounced layout save
    await a.syncNow()
    await a.closePopover()
    await b.syncNow()
    await b.closePopover()
    assert.ok((await b.panes()).includes(shed))
    await b.activate(shed)
    await untilTrue('it waits too', async () => /"galpao"/.test(await b.paneText(shed)))
    await b.onCard(shed, 'close')
    await ask.locator('[data-choice="close-everywhere"]').click()
    await untilTrue('closed on B', async () => !(await b.panes()).includes(shed))
    await sleep(1500)
    await b.syncNow()
    await b.closePopover()
    await a.syncNow()
    await a.closePopover()
    assert.deepEqual((await a.panes()).filter(p => [...all, shed].includes(p)), all, 'it left A, as the question said, and nothing else did')

    for (const m of [a, b]) {
      assert.deepEqual(m.errors, [], `no error in the window of ${m.label}`)
      // The folder refused above is told in B's log, once; nothing else is.
      const [told, others] = [m.logErrors().filter(l => l.includes('sync: pasta: falhou') && l.includes('home: ')), m.logErrors().filter(l => !(l.includes('sync: pasta: falhou') && l.includes('home: ')))]
      assert.deepEqual([told.length, others], [m === b ? 1 : 0, []], `no error in the logs of ${m.label}`)
    }
  } catch (e) {
    for (const m of [a, b]) if (m.page) await m.shot(`falha-${m.label}`).catch(() => {})
    throw e
  } finally {
    for (const m of [a, b]) { try { m.keepLogs() } catch (e) { console.error(String(e)) } }
    for (const m of [b, a]) await m.close()
    await removeHome(repo)
  }
  assert.deepEqual([...a.owner.alive(), ...b.owner.alive()], [], 'no process of ours left')
})
