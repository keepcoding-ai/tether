// E2E of the deliverable of an issue (#140) in the REAL app: a tetherd in this process on a private home and pipe with the real
// for-agents, channels and issues daemon sides, one fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM), the real app,
// hidden window. Nothing touches the person's tether.
//   1. through the agents' door: an issue with a vision of 3 topics and deliverables delivered (3 of 3), to do (1 of 3), returned
//      and approved; and one of before the passlist (`how`), written into the TEST home before the app opens, read by the migration;
//   2. the section "Entregáveis", wide (~860 px) and narrow (~340 px): Aprovar, Devolver and Conversar on one line, only Aprovar `pri`;
//   3. a delivery with checks still to pass is refused, naming them; a check passed by the door moves the mark on screen;
//   4. Conversar with no channel makes one channel, ties it and opens it with the deliverable cited, with no menu; with a channel,
//      it opens that one.
// Captures (never in the repo): DP_SHOTS_DIR, default C:/atrium/.tmp/dp-shot (app-wide.png, app-narrow.png).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-deliverable.test.ts   (one E2E at a time; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
import { issueUrl } from '../../extensions/issues/rules.ts'
import type { IssueDocument } from '../../extensions/issues/schema.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  activatePanel(id: string): void
  ext: { channels: { run(id: string, arg?: unknown): void }; issues: { issue(id: string): unknown } }
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.DP_SHOTS_DIR ?? 'C:/atrium/.tmp/dp-shot'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function until(cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  // An app that did not come up is nobody's: killed here, or it holds this process open and starts a tetherd of its own.
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 90_000 })
    return { app, page, errors }
  } catch (e) {
    await killElectron(app, root).catch(() => {})
    throw e
  }
}

/**
 * A deliverable as items.json held it before the passlist, added by hand to the issue's file: a copy of a delivered one, with `how`
 * in place of the passlist and the name and description in one text. The daemon reads the file fresh, so the migration is what shows it.
 */
function writeOldDeliverable(home: string, issue: string, like: string): string {
  const file = join(home, 'issues', issue, 'items.json')
  const items = JSON.parse(readFileSync(file, 'utf8')) as { next: number; deliverables: Record<string, unknown>[] }
  const { passlist: _passlist, description: _description, why: _why, ...base } = items.deliverables.find(d => d.id === like)!
  const id = `d${items.next}`
  items.deliverables.push({ ...base, id, text: 'Mapa das gôndolas: onde fica cada produto', how: '- Ande pelo corredor com o mapa na mão\n- Ache o café sem perguntar' })
  items.next++
  writeFileSync(file, `${JSON.stringify(items, null, 1)}\n`)
  return id
}

test('the deliverable of an issue: its states wide and narrow, the passlist live, the refusal, Conversar', { timeout: 600_000 }, async () => {
  mkdirSync(SHOTS, { recursive: true })
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')

  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  // The stand-in writes who it is (its slot's id and key) to a private file of the home, then runs the fake agent: the test calls the
  // issues verbs as that agent through the CLI. Nothing prints the key.
  const WRAP = join(home, 'wrap-agent.cjs')
  writeFileSync(WRAP, `const fs = require('node:fs'), path = require('node:path')\nfs.writeFileSync(path.join(${JSON.stringify(home)}, 'who-' + process.env.TETHER_SLOT_ID + '.json'), JSON.stringify({ id: process.env.TETHER_SLOT_ID, key: process.env.TETHER_SLOT_KEY }))\nrequire(${JSON.stringify(AGENT)})\n`)
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '1'
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      return { command: process.execPath, args: [WRAP], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []

  const profiles: Profile[] = [{ id: 'claude', name: 'claude', agent: 'claude', args: [], default: true }]
  writeProfiles(home, profiles)
  const entries: ExtensionEntry<TetherDaemon>[] = [
    { manifest: forAgents, activate: api => wire(api).disposables },
    { manifest: channels.manifest, activate: api => channels.activate(api) },
    { manifest: issuesDaemon.manifest, activate: api => issuesDaemon.activate(api) },
  ]
  const host = new DaemonExtensionHost({ home, enabled: ['issues'], log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  try {
    const god = (await api.slots.create({ kind: 'claude', cwd: home, name: 'tether-god', desk: 'desk-1' })).slotId
    await waitUntil(() => api.slots.get(god)?.status === 'running' && api.slots.readScreen(god).data.includes('READY'), 30_000, 'tether-god running')
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')

    /**
     * `tether issues <verb>` as the owner's pane runs it: the exit code and what it answered. `plain` leaves out the second `--json`:
     * a refusal read as JSON is only `{"error":"bad-state"}`, and the text that names the missing checks is what the agent reads.
     */
    const run = async (name: string, args: Record<string, unknown>, plain = false): Promise<{ code: number; text: string }> => {
      const file = join(home, `who-${god}.json`)
      await until(() => existsSync(file), 20_000, 'the stand-in to write who it is')
      const me = JSON.parse(readFileSync(file, 'utf8')) as { id: string; key: string }
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
      delete env.NODE_TEST_CONTEXT
      Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SLOT_ID: me.id, TETHER_SLOT_KEY: me.key })
      return new Promise(res => {
        const argv = plain ? [BIN, 'issues', name, '--json', JSON.stringify(args)] : [BIN, 'issues', name, '--json', JSON.stringify(args), '--json']
        execFile(process.execPath, argv, { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
          res({ code, text: (code === 0 ? stdout : stderr).trim() })
        })
      })
    }
    const verb = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const r = await run(name, args)
      assert.equal(r.code, 0, `issues ${name} should work: ${r.text.slice(0, 400)}`)
      return JSON.parse(r.text)
    }

    // ---- the issue, by the agents' door -------------------------------------------------------------------------------------------
    const made = await verb('create', {
      title: 'Loja pronta para abrir',
      vision: 'A loja abre pronta para vender.\n- v1: Preço. Cada produto mostra o preço certo.\n- v2: Abertura. Quem chega primeiro sabe o que fazer.\n- v3: Caixa. O caixa começa o dia com troco.',
      deliverables: [
        { text: 'Etiquetas de preço da vitrine', description: 'Uma etiqueta por produto exposto.', topics: ['v1'], passlist: ['Preço igual ao do caixa', 'Lê-se da calçada', 'Nenhum produto sem etiqueta'] },
        { text: 'Roteiro de abertura da loja', description: 'O que fazer antes de virar a placa.', topics: ['v2'], passlist: ['Cabe em uma folha', 'Diz onde fica a chave', 'Termina na placa virada'] },
        { text: 'Cartaz da promoção da semana', topics: ['v1'], passlist: ['Data de fim visível'] },
        { text: 'Troco separado no caixa', topics: ['v3'], passlist: ['Moedas de todos os valores'] },
      ],
    })
    const issue = made.issue as string
    const file = join(home, 'issues', issue, 'items.json')
    const stored = (): IssueDocument['deliverables'] => (JSON.parse(readFileSync(file, 'utf8')) as { deliverables: IssueDocument['deliverables'] }).deliverables
    const [tags, script, poster, change] = stored()
    // A nested plan keeps the issue out of the light form, so the deliverables are drawn as cards.
    await verb('plan', { issue, outline: 'Loja pronta para abrir\n  Preparar a vitrine\n  Conferir o caixa' })
    const passAll = async (d: IssueDocument['deliverables'][number]): Promise<void> => { for (const c of d.passlist) await verb('pass', { issue, check: c.id }) }
    for (const d of [tags!, poster!, change!]) { await passAll(d); await verb('deliver', { issue, item: d.id }) }
    await verb('pass', { issue, check: script!.passlist[0]!.id })
    const old = writeOldDeliverable(home, issue, tags!.id)

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function', undefined, { timeout: 60_000 })
    const req = async <T = any>(name: string, args: unknown): Promise<T> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined) throw new Error(`request issues.${name} answered no result: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result as T
    }
    const doc = (): Promise<IssueDocument> => req('read', { issue })
    // Returning and approving are hers.
    await req('return', { issue, item: poster!.id, note: 'A data de fim está pequena demais.' })
    await req('approve', { issue, items: [change!.id] })

    // ---- the issue alone on a desk ------------------------------------------------------------------------------------------------
    const desk = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(id => window.__tether.switchDesk(id), desk)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk)
    await app.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, `tether://issue/${issue}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), issue)
    await page.evaluate(i => window.__tether.activatePanel(`issue:${i}`), issue)
    const pane = page.locator('.is-pane').first()
    const section = pane.locator('.is-sec.deliv')
    await section.waitFor({ state: 'visible' })
    const row = (id: string) => section.locator(`.is-it[data-id="${id}"]`)

    const sectionWidth = async (): Promise<number> => (await section.boundingBox())!.width
    /** Resizes the window until the section of the deliverables is about `want` px wide. */
    const widen = async (want: number): Promise<void> => {
      for (let i = 0; i < 6 && Math.abs((await sectionWidth()) - want) > 20; i++) {
        const w = await page.evaluate(() => document.documentElement.clientWidth as number)
        const next = Math.max(360, Math.round(w + want - (await sectionWidth())))
        await app!.evaluate(({ BrowserWindow }, ww) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww, 1300) }, next)
        await sleep(600)
      }
      assert.ok(Math.abs((await sectionWidth()) - want) <= 40, `the section is ${await sectionWidth()} px wide, want about ${want}`)
    }
    /** The three acts of a waiting card: their words, one line, only Aprovar primary. */
    const acts = async (id: string, where: string): Promise<void> => {
      const found = await row(id).locator(':scope > .is-ac').evaluateAll(all => all.map((e: any) => ({ act: e.dataset.act as string, text: e.textContent.trim() as string, pri: e.classList.contains('pri') as boolean, top: e.getBoundingClientRect().top as number })))
      assert.deepEqual(found.map(a => a.text), ['Aprovar', 'Devolver', 'Conversar'], `${where}: the acts of ${id}`)
      assert.deepEqual(found.map(a => a.act), ['approve', 'return', 'talk'], `${where}: what each act does`)
      assert.deepEqual(found.map(a => a.pri), [true, false, false], `${where}: only Aprovar is primary`)
      assert.ok(found.every(a => Math.abs(a.top - found[0]!.top) < 2), `${where}: the three on one line, tops ${found.map(a => a.top)}`)
    }
    const shoot = async (name: string): Promise<void> => {
      await section.evaluate((e: any) => e.scrollIntoView({ block: 'start' }))
      await page.mouse.move(5, 5)
      await sleep(300)
      await page.screenshot({ path: join(SHOTS, `${name}.png`) })
    }

    // ---- what each state shows ----------------------------------------------------------------------------------------------------
    assert.equal((await section.locator('.is-sh-t').textContent())?.trim(), 'Entregáveis')
    assert.equal(await row(tags!.id).getAttribute('data-st'), 'delivered')
    assert.equal((await row(tags!.id).locator('.is-dc').textContent())?.trim(), '3 de 3')
    assert.equal((await row(script!.id).locator('.is-dc').textContent())?.trim(), '1 de 3')
    assert.equal(await row(script!.id).locator('.is-ck.pass').count(), 1)
    assert.equal(await row(script!.id).locator(':scope > .is-ac').count(), 0, 'nothing to decide on what is still to do')
    assert.equal(await row(poster!.id).getAttribute('data-st'), 'returned')
    assert.match((await row(poster!.id).locator('.is-dnote').textContent())!, /A data de fim está pequena demais/)
    await section.locator('[data-fold="g:deliv.approved"]').click()
    assert.equal(await row(change!.id).getAttribute('data-st'), 'approved')
    await section.locator('[data-fold="g:deliv.approved"]').click()
    // The old one: the name and the description part, each line of `how` is a check, with no mark.
    assert.equal(await row(old).getAttribute('data-st'), 'delivered')
    assert.equal((await row(old).locator('.is-ti').textContent())?.trim(), 'Mapa das gôndolas')
    assert.equal((await row(old).locator('.is-ds').textContent())?.trim(), 'onde fica cada produto')
    assert.equal(await row(old).locator('.is-ck.none').count(), 2)
    assert.match((await row(old).locator('.is-dhint').textContent())!, /antes de a passlist existir/)

    // ---- wide and narrow ----------------------------------------------------------------------------------------------------------
    for (const [name, width] of [['app-wide', 860], ['app-narrow', 340]] as const) {
      await widen(width)
      await acts(tags!.id, name)
      await acts(old, name)
      await shoot(name)
    }
    await widen(860)

    // ---- the passlist, by the door ------------------------------------------------------------------------------------------------
    const [first, second, third] = script!.passlist
    const refused = await run('deliver', { issue, item: script!.id }, true)
    assert.notEqual(refused.code, 0, 'a delivery with checks still to pass is refused')
    assert.ok(refused.text.includes(second!.text) && refused.text.includes(third!.text), `the refusal names what is missing: ${refused.text}`)
    assert.ok(!refused.text.includes(first!.text), `and only that: ${refused.text}`)
    await row(script!.id).scrollIntoViewIfNeeded()
    await verb('pass', { issue, check: second!.id })
    await until(async () => (await row(script!.id).locator('.is-ck.pass').count()) === 2, 15_000, 'the mark to move on screen')
    assert.equal((await row(script!.id).locator('.is-dc').textContent())?.trim(), '2 de 3')
    const still = await run('deliver', { issue, item: script!.id }, true)
    assert.notEqual(still.code, 0, 'one check missing still refuses')
    assert.ok(still.text.includes(third!.text) && !still.text.includes(second!.text), `it names the one left: ${still.text}`)
    assert.equal((await doc()).deliverables.find(d => d.id === script!.id)?.state, 'planned')

    // ---- Conversar --------------------------------------------------------------------------------------------------------------
    const cited = async (id: string): Promise<void> => {
      const quote = pane.locator('.ch-pane .ch-reply.quote')
      await quote.waitFor({ state: 'visible' })
      await until(async () => (await quote.getAttribute('data-link')) === issueUrl(issue, id), 15_000, `the citation of ${id}`)
    }
    assert.equal((await doc()).summary.channel, undefined, 'the issue has no channel yet')
    const before = ch.store.channels().length
    await row(tags!.id).scrollIntoViewIfNeeded()
    // Two clicks in a row: still one channel.
    await row(tags!.id).locator('[data-act="talk"]').evaluate((b: any) => { b.click(); b.click() })
    assert.equal(await page.locator('#ctx-menu').count(), 0, 'no menu asks where to talk')
    await cited(tags!.id)
    assert.equal((await pane.locator('.ch-reply.quote .ch-cite-q').innerText()).trim(), 'Etiquetas de preço da vitrine')
    assert.equal(await page.locator('#ctx-menu').count(), 0, 'no menu')
    const tied = (await doc()).summary.channel
    assert.ok(tied, 'the issue is tied to the new channel')
    assert.equal(ch.store.channels().length, before + 1, 'one channel was made')

    await pane.locator('[data-flip="issue"]').click()
    await row(old).waitFor({ state: 'visible' })
    await row(old).scrollIntoViewIfNeeded()
    await row(old).locator('[data-act="talk"]').click()
    await cited(old)
    assert.equal((await doc()).summary.channel, tied, 'with a channel, Conversar opens that one')
    assert.equal(ch.store.channels().length, before + 1, 'and makes no other')

    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], `no error in the page: ${bad.join('\n')}`)
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
