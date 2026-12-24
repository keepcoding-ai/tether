// E2E of the short done lists (#54) in the REAL app: the latest five and "Ver todos (N)", the last 7 days and the archive, and
// "Nada nos últimos 7 dias". Private home and pipe, hidden window, no LLM: nothing touches the person's tether.
//   efforts: a tetherd in this process with the real channels and efforts record; the record's clock is moved back while an effort
//            is made and concluded, so its `closedAt` is real. Screens: the Kanban's "Concluído" column, the Regency's "Concluído".
//   boards:  closed issues written into the home before the app starts. Screen: a board's closed column.
// Then "Reabrir" is clicked on an archived one (Kanban and board): it leaves "Concluído" and is back open (Andando on the Kanban).
// Each in two homes: recent and old ones together, and old ones only.
// Captures go to DONE_SHOTS_DIR (default C:/atrium/.tmp/done-shots).
// Run alone: node --test --test-force-exit test/e2e/app.done-short.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { ask, build, follow, launch as launchBoards, Owner, seedIssue, sleep, stageNow, writeSettings } from './boards-kit.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'

declare const window: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.DONE_SHOTS_DIR ?? 'C:/atrium/.tmp/done-shots'
const DESK = 'regency.main'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Ages of the recent done ones (seven: two more than the short view holds) and of the old ones. */
const RECENT = [2 * HOUR, 5 * HOUR, DAY, 2 * DAY, 4 * DAY, 5 * DAY, 6 * DAY]
const OLD = Array.from({ length: 23 }, (_, i) => (9 + i * 2) * DAY)
const TITLES = ['Bateria verde no tether', 'Menu do link', 'Barra de rolagem global', 'Selo no avatar', 'Envio com atraso', 'Preferências da nota', 'Sem conexão falso', 'Botão do meio', 'Arrastar guia para mesa', 'Limites da enquete', 'Gaveta vazia em linha', 'Popup único']
const titleOf = (i: number): string => `${TITLES[i % TITLES.length]} ${i + 1}`

type Kind = 'mixed' | 'old'
const agesOf = (kind: Kind): number[] => (kind === 'mixed' ? [...RECENT, ...OLD] : OLD)

/** What a screen shows differently from the approved mock: every one is listed at the end, after all the captures. */
function screen(defects: string[]): (what: string, got: unknown, want: unknown) => void {
  return (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) defects.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
}

const texts = async (l: Locator): Promise<string[]> => (await l.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())

async function sizeTo(app: ElectronApplication, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]!; win.unmaximize(); win.setContentSize(ww!, hh!) }, [w, h])
  await sleep(600)
}

/** A capture of an element. An open list is taken on a tall window, so it fits whole. */
async function capture(page: Page, el: Locator, name: string): Promise<void> {
  await page.mouse.move(0, 0)
  await el.screenshot({ path: join(SHOTS, `${name}.png`) })
}

async function effortsScenario(kind: Kind): Promise<void> {
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } }))
  turnComputerOff(home)
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '0'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    log: m => logs.push(m),
  })
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: chApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(chApi, Promise.resolve(ch))) own.add(d)
  const doorApi = door.apiFor(EXT_ID, own)
  let past: number | undefined
  const store = openEffortsStore({ io: fsIo, home, now: () => new Date(past ?? Date.now()) })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  const defects: string[] = []
  const same = screen(defects)
  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    delete env.NODE_TEST_CONTEXT
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
    page.on('console', m => { if (m.type() === 'error') console.error(`renderer error: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await confirmComputerOff(home)
    await sizeTo(app, 1500, 900)
    await page.waitForFunction(() => typeof window.__tether.ext?.regency?.model === 'function' && typeof window.__tether.ext?.efforts?.request === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)

    // The done ones, each made and concluded at its own past time; then the open ones of the mock.
    const ages = agesOf(kind)
    for (const [i, age] of ages.entries()) {
      past = Date.now() - age
      const e = await request('create', { title: titleOf(i), owner: ana })
      await request('set', { effort: e.id, status: 'done' })
    }
    past = undefined
    for (const [title, status] of [['Coluna larga no quadro', 'doing'], ['Atalho de busca', 'doing'], ['Ícone da bandeja', 'review']] as const) {
      const e = await request('create', { title, owner: ana })
      await request('set', { effort: e.id, status })
    }
    const total = ages.length
    const recent = kind === 'mixed' ? RECENT.length : 0
    const short = Math.min(recent, 5)

    // ---- the Regency's desk: the Kanban, on its Workbench tab ----
    await page.evaluate(d => window.__tether.runCommand(`desk.system.${d}`), DESK)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, DESK)
    await page.evaluate(() => window.__tether.ext.efforts.open())
    const board = page.locator('.ef-board')
    const col = board.locator('.ef-col[data-status="done"]')
    await col.locator('.ef-done-all').waitFor()
    const kanban = async (): Promise<void> => {
      same(`${kind} kanban closed: header count`, await col.locator('.ef-col-n').innerText(), String(total))
      same(`${kind} kanban closed: cards`, await col.locator('.ef-card:visible').count(), short)
      same(`${kind} kanban closed: link`, (await col.locator('.ef-done-all').innerText()).trim(), `Ver todos (${total})`)
      same(`${kind} kanban closed: "Nada"`, await col.getByText('Nada nos últimos 7 dias').isVisible(), recent === 0)
    }
    await kanban()
    await capture(page, board, `efforts-kanban-${kind}-closed`)
    await col.locator('.ef-done-all').click()
    await col.locator('.ef-done-old .ef-dr').first().waitFor()
    same(`${kind} kanban open: link`, (await col.locator('.ef-done-all').innerText()).trim(), 'Mostrar só 5')
    same(`${kind} kanban open: recent rows`, await col.locator('.ef-done-recent .ef-dr').count(), recent)
    same(`${kind} kanban open: archive rows`, await col.locator('.ef-done-old .ef-dr').count(), 20)
    same(`${kind} kanban open: older`, (await col.locator('.ef-done-older').innerText()).trim(), 'Ver mais antigos (3)')
    same(`${kind} kanban open: cards left beside the rows`, await col.locator('.ef-card:visible').count(), 0)
    await sizeTo(app, 1500, 2200)
    await capture(page, board, `efforts-kanban-${kind}-open`)
    await col.locator('.ef-done-all').click()
    await sizeTo(app, 1500, 900)

    // ---- the Regency ----
    await page.locator('.dv-tab:has(.tether-tab[data-pane-type="regency"])').click()
    const list = page.locator('.rg-efforts')
    await list.waitFor()
    await list.locator('[data-action="efforts-fold:done:open"]').click()
    const doneRows = list.locator('.rg-ef:visible', { hasNotText: /Coluna larga|Atalho de busca|Ícone da bandeja/ })
    await list.locator('[data-action="done-all:efforts"]').waitFor()
    same(`${kind} regency closed: rows`, await doneRows.count(), short)
    same(`${kind} regency closed: link`, (await list.locator('[data-action="done-all:efforts"]').innerText()).trim(), `Ver todos (${total})`)
    same(`${kind} regency closed: "Nada"`, await list.getByText('Nada nos últimos 7 dias').isVisible(), recent === 0)
    await list.locator('[data-action="done-all:efforts"]').scrollIntoViewIfNeeded()
    await capture(page, page.locator('.rg'), `regency-${kind}-closed`)
    await list.locator('[data-action="done-all:efforts"]').click()
    await list.locator('[data-action="done-less:efforts"]').waitFor()
    same(`${kind} regency open: rows`, await doneRows.count(), recent + 20)
    same(`${kind} regency open: separators`, await texts(list.locator('.rg-done-sep')), kind === 'mixed' ? [`Últimos 7 dias ${recent}`, 'Arquivo 23'] : ['Arquivo 23'])
    same(`${kind} regency open: older`, await texts(list.locator('[data-action="done-older:efforts"]')), ['Ver mais antigos (3)'])
    same(`${kind} regency open: "Reabrir"`, await list.locator('.rg-re').count(), recent + 20)
    same(`${kind} regency open: a row says owner and age`, /ana, (há|ontem)/.test((await doneRows.first().locator('xpath=..').innerText()).replace(/\s+/g, ' ')), true)
    await list.locator('[data-action="done-less:efforts"]').scrollIntoViewIfNeeded()
    await capture(page, page.locator('.rg'), `regency-${kind}-open`)
    // The whole side column at once, on a tall window.
    await sizeTo(app, 1500, 2200)
    await capture(page, list, `regency-${kind}-open-full`)

    // ---- "Reabrir" on an archived one, back on the Kanban ----
    await sizeTo(app, 1500, 900)
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await col.locator('.ef-done-all').click()
    const archived = col.locator('.ef-done-old .ef-dr').first()
    await archived.waitFor()
    const reopened = (await archived.getAttribute('data-effort'))!
    await archived.scrollIntoViewIfNeeded()
    await capture(page, board, `efforts-kanban-${kind}-before-reopen`)
    await archived.getByRole('button', { name: /^Reabrir / }).click()
    const doing = board.locator(`.ef-col[data-status="doing"] .ef-card[data-effort="${reopened}"]`)
    await doing.waitFor().catch(() => {})
    await col.locator(`[data-effort="${reopened}"]`).waitFor({ state: 'detached' }).catch(() => {})
    await sizeTo(app, 1500, 2200)
    await capture(page, board, `efforts-kanban-${kind}-reopened`)
    same(`${kind} kanban reopened: in "Andando"`, await doing.isVisible(), true)
    same(`${kind} kanban reopened: left "Concluído"`, await col.locator(`[data-effort="${reopened}"]`).count(), 0)
    same(`${kind} kanban reopened: header count`, await col.locator('.ef-col-n').innerText(), String(total - 1))
    same(`${kind} kanban reopened: archive head`, (await texts(col.locator('.ef-done-sep:visible'))).at(-1)?.toLowerCase(), 'arquivo 22 com mais de 7 dias')
    same(`${kind} kanban reopened: status on the record`, (await store.get(reopened))?.effort.status, 'doing')

    console.log(`efforts ${kind}: ${defects.length} differences`)
    assert.deepEqual(defects, [])
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
}

async function boardScenario(kind: Kind): Promise<void> {
  const home = tempHome()
  writeSettings(home)
  turnComputerOff(home)
  const pipe = uniquePipe(home)
  const ages = agesOf(kind)
  for (const [i, age] of ages.entries()) {
    const at = new Date(Date.now() - age).toISOString()
    const s = seedIssue(home, i + 1, titleOf(i), 'closed', [], { updated: at })
    const file = join(home, 'issues', s.id, 'ISSUE.md')
    const text = readFileSync(file, 'utf8')
    assert.match(text, /^closed: .*$/m, 'the seed has a closing date to move')
    writeFileSync(file, text.replace(/^closed: .*$/m, `closed: ${JSON.stringify(at)}`))
  }
  for (const [i, stage] of (['planning', 'doing', 'doing'] as const).entries()) seedIssue(home, 100 + i, `Aberta ${i + 1}`, stage, [], { updated: new Date().toISOString() })
  const total = ages.length
  const recent = kind === 'mixed' ? RECENT.length : 0
  const short = Math.min(recent, 5)

  const own = new Owner()
  const defects: string[] = []
  const same = screen(defects)
  try {
    let page: Page
    ;({ app: own.app, page } = await launchBoards(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await confirmComputerOff(home)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function')
    await sizeTo(app, 1500, 900)
    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {} })).board.id
    await follow(app, `tether://board/${bid}`)
    const pane = page.locator('.bd-pane').first()
    const col = pane.locator('.bd-kc[data-stage="closed"]')
    const toggle = col.locator('[data-act="done-all"]')
    await toggle.waitFor()
    same(`${kind} board closed: header count`, await col.locator('.bd-done').count() && (await col.getAttribute('aria-label'))?.split(', ').at(-1), String(total))
    same(`${kind} board closed: cards`, await col.locator('[data-open]:visible').count(), short)
    same(`${kind} board closed: link`, (await toggle.innerText()).trim(), `Ver todos (${total})`)
    same(`${kind} board closed: "Nada"`, await col.getByText('Nada nos últimos 7 dias').isVisible(), recent === 0)
    same(`${kind} board closed: "nenhuma agora"`, await col.getByText('nenhuma agora').isVisible(), false)
    await capture(page, pane, `board-${kind}-closed`)
    await toggle.click()
    await col.locator('.bd-dr').first().waitFor()
    same(`${kind} board open: link`, (await toggle.innerText()).trim(), 'Mostrar só 5')
    same(`${kind} board open: rows`, await col.locator('.bd-dr:visible').count(), recent + 20)
    same(`${kind} board open: separators`, await texts(col.locator('.bd-done-sep:visible')), (kind === 'mixed' ? [`Últimos 7 dias ${recent}`] : []).concat('Arquivo 23').map((t, i, all) => t.toUpperCase() + (i === all.length - 1 ? ' com mais de 7 dias' : '')))
    same(`${kind} board open: older`, await texts(col.locator('[data-act="done-older"]')), ['Ver mais antigos (3)'])
    await sizeTo(app, 1500, 2200)
    await capture(page, pane, `board-${kind}-open`)

    // ---- "Reabrir" on an archived one ----
    await sizeTo(app, 1500, 900)
    // The archive's rows come after the recent ones; the newest archived one is the first of them.
    const archived = col.locator('.bd-dr').nth(recent)
    const reopened = (await archived.locator('[data-open]').getAttribute('data-open'))!
    await archived.scrollIntoViewIfNeeded()
    await capture(page, pane, `board-${kind}-before-reopen`)
    await archived.getByRole('button', { name: /^Reabrir / }).click()
    const back = pane.locator(`.bd-kc:not([data-stage="closed"]) [data-open="${reopened}"]`)
    await back.first().waitFor().catch(() => {})
    await col.locator(`[data-open="${reopened}"]`).waitFor({ state: 'detached' }).catch(() => {})
    await sizeTo(app, 1500, 2200)
    await capture(page, pane, `board-${kind}-reopened`)
    const stage = await stageNow(page, reopened)
    console.log(`board ${kind}: reopened ${reopened} is in stage ${stage}`)
    same(`${kind} board reopened: open on the record`, stage !== 'closed', true)
    same(`${kind} board reopened: in its open column`, await pane.locator(`.bd-kc[data-stage="${stage}"] [data-open="${reopened}"]:visible`).count(), 1)
    same(`${kind} board reopened: left "Concluído"`, await col.locator(`[data-open="${reopened}"]`).count(), 0)
    same(`${kind} board reopened: header count`, (await col.getAttribute('aria-label'))?.split(', ').at(-1), String(total - 1))
    console.log(`board ${kind}: ${defects.length} differences`)
    assert.deepEqual(defects, [])
  } finally {
    await own.stop()
    await removeHome(home)
  }
}

test('short done lists: efforts Kanban, Regency and board closed column', { timeout: 900_000 }, async t => {
  build()
  mkdirSync(SHOTS, { recursive: true })
  for (const kind of ['mixed', 'old'] as const) {
    await t.test(`efforts, ${kind}`, () => effortsScenario(kind))
    await t.test(`board, ${kind}`, () => boardScenario(kind))
  }
})
