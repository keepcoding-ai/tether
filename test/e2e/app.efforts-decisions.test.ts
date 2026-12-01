// E2E of the effort pane's decisions (1366x768): the open question on top, the answered ones behind the closed line "Decisões (N)",
// newest first, each item one line of question and one of answer until opened, "Reabrir" only inside an opened item.
// Real efforts on the door, no agents. Private home and pipe, hidden window.
// Run alone: node --test test/e2e/app.efforts-decisions.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { fileURLToPath } from 'node:url'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { EffortSnapshot } from '../../extensions/efforts/renderer/effort-pane.ts'
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    open(): void
    snapshot(): WorkbenchSnapshot | undefined
    effort(id: string): EffortSnapshot | undefined
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/perguntas-do-effort'

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('efforts effort pane: answered decisions sit behind a closed line', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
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
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door, log: m => logs.push(m) })
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: { emit: () => {} }, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const waitEffort = async (id: string, what: string, fn: (s: EffortSnapshot) => boolean, ms = 15_000): Promise<EffortSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await page.evaluate(i => window.__tether.ext.efforts.effort(i), id)
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const showWorkbench = async (): Promise<void> => {
      await page.evaluate(() => window.__tether.ext.efforts.open())
      await page.waitForFunction(() => window.__tether.ext.efforts.snapshot()?.loaded === true)
    }
    const openPane = async (id: string): Promise<void> => {
      await showWorkbench()
      await page.locator(`.ef-card[data-effort="${id}"]`).click()
      await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), id)
      await waitEffort(id, 'loaded', x => x.loaded)
    }

    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1360 && document.documentElement.clientWidth <= 1370)

    const long = (n: number): string => `Pergunta ${n}: como o aplicativo deve se comportar quando o servidor reinicia no meio de uma viagem e a trajetória guardada já passou de mil pontos?`
    const e1 = (await request('create', { title: 'Onibus JF', owner: ana })).id as string
    for (let i = 1; i <= 15; i++) await request('ask', { effort: e1, question: long(i), options: ['Sim', 'Não'] })
    for (let i = 1; i <= 14; i++) {
      const answer = i === 3 ? 'linha um\nlinha dois' : `Resposta ${i}: guardar tudo no disco e conferir no celular com o túnel ligado e o servidor reiniciado, sem perder nenhum ponto`
      await request('answer', { effort: e1, decision: `d${i}`, answer })
    }
    await openPane(e1)
    await waitEffort(e1, 'one open', x => x.decisions.length === 1)

    const overflowing = (): Promise<string[]> => page.evaluate(() => {
      const pane = document.querySelector('.ef-ep')!.getBoundingClientRect()
      const out: string[] = []
      for (const e of Array.from(document.querySelectorAll<HTMLElement>('.ef-ep *'))) {
        const b = e.getBoundingClientRect()
        if (b.width === 0 || b.height === 0) continue
        if (e.closest('[hidden]') || e.closest('.ef-ep-toast')) continue
        if (b.right > pane.right + 1) out.push(`${e.className || e.tagName} right=${Math.round(b.right)} pane=${Math.round(pane.right)}`)
      }
      return out.slice(0, 8)
    })
    const toggle = page.locator('.ef-ep-donetoggle')

    // ---- a. born closed: the open question and the line, no "Reabrir" ----
    await page.waitForSelector('.ef-ep-dec[data-decision="d15"]')
    assert.equal((await toggle.textContent())?.trim(), 'Decisões (14)')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator('.ef-ep-done').count(), 0, 'no item is mounted while closed')
    assert.equal(await page.getByRole('button', { name: /Reabrir/ }).count(), 0)
    assert.deepEqual(await overflowing(), [])
    await page.locator('.ef-ep-decs').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'fechada.png') })

    // ---- b. open: 14 items newest first, one line each for question and answer ----
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    await page.waitForFunction(() => document.querySelectorAll('.ef-ep-done').length === 14)
    const ids = await page.locator('.ef-ep-done').evaluateAll(n => n.map(x => (x as HTMLElement).dataset.answered))
    assert.deepEqual(ids, Array.from({ length: 14 }, (_, i) => `d${14 - i}`))
    const heights = await page.locator('.ef-ep-done-b').evaluateAll(n => n.map(x => ({
      q: x.querySelector('.ef-ep-done-q')!.getBoundingClientRect().height, a: x.querySelector('.ef-ep-done-a')!.getBoundingClientRect().height,
    })))
    for (const h of heights) assert.ok(h.q > 0 && h.q < 22 && h.a > 0 && h.a < 22, `one line each (${JSON.stringify(h)})`)
    assert.equal(await page.getByRole('button', { name: /Reabrir/ }).count(), 0)
    assert.deepEqual(await overflowing(), [])

    // ---- c. one item opened: the whole text, a single "Reabrir"; it stays open after an event ----
    await page.locator('.ef-ep-done[data-answered="d3"] .ef-ep-done-b').click()
    const d3 = page.locator('.ef-ep-done[data-answered="d3"]')
    await page.waitForSelector('.ef-ep-done[data-answered="d3"] .ef-ep-reopen')
    assert.equal(await page.getByRole('button', { name: /Reabrir/ }).count(), 1)
    assert.match((await d3.textContent()) ?? '', /linha um\s*linha dois/)
    assert.equal(await d3.locator('.ef-ep-done-a').evaluate(e => e.getBoundingClientRect().height > 30), true, 'the line break shows when opened')
    await request('set', { effort: e1, now: 'outra mudança qualquer' })
    await waitEffort(e1, 'event arrived', x => x.loaded)
    await new Promise(r => setTimeout(r, 400))
    assert.equal(await d3.locator('.ef-ep-done-b').getAttribute('aria-expanded'), 'true', 'still open after an event')
    assert.equal(await page.getByRole('button', { name: /Reabrir/ }).count(), 1)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.deepEqual(await overflowing(), [])
    await d3.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'aberta.png') })

    // ---- d. "Reabrir": the question goes up, the line says 13, the focus is on the line, the old answer is in the Activity ----
    await page.getByRole('button', { name: /Reabrir a decisão/ }).click()
    await waitEffort(e1, 'reopened', x => x.decisions.length === 2)
    await page.waitForSelector('.ef-ep-dec[data-decision="d3"]')
    await page.waitForFunction(() => document.querySelector('.ef-ep-donetoggle')?.textContent?.trim() === 'Decisões (13)')
    assert.equal(await page.locator('.ef-ep-done[data-answered="d3"]').count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('ef-ep-donetoggle')), true, 'the focus is on the line')
    await page.waitForFunction(() => /reabriu a decisão d3; a resposta era linha um\s*linha dois/.test(document.querySelector('.ef-ep')?.textContent ?? ''))

    // ---- e. no decisions: the block takes no height; only answered: only the line ----
    const e2 = (await request('create', { title: 'Sem decisões', owner: ana })).id as string
    await openPane(e2)
    assert.equal(await page.locator('.ef-ep-decs').evaluate(e => e.getBoundingClientRect().height), 0)
    await request('ask', { effort: e2, question: 'Uma só?' })
    await request('answer', { effort: e2, decision: 'd1', answer: 'sim' })
    await page.waitForFunction(() => document.querySelector('.ef-ep-donetoggle')?.textContent?.trim() === 'Decisões (1)')
    assert.equal(await page.locator('.ef-ep-dec').count(), 0)
    assert.equal(await page.locator('.ef-ep-done').count(), 0)

    // ---- f. "Editar": the person edits an open decision on the screen; an agent edits it under a draft, which stays ----
    await request('ask', { effort: e2, question: 'Qual cor?', options: ['azul', 'verde'] })
    await page.waitForSelector('.ef-ep-dec[data-decision="d2"]')
    const edit = page.getByRole('button', { name: 'Editar a decisão: Qual cor?' })
    await edit.click()
    const form = page.locator('.ef-ep-form')
    await form.waitFor()
    assert.equal(await form.locator('[data-field="question"]').inputValue(), 'Qual cor?')
    assert.equal(await form.locator('[data-field="options"]').inputValue(), 'azul\nverde')
    await form.locator('[data-field="question"]').fill('Qual cor\npara a porta?')
    await form.locator('[data-field="options"]').fill('azul\nverde\ncinza')
    // The form shows two lines of question and four of options, inside the window.
    const box = await page.evaluate(() => {
      const h = (s: string): number => document.querySelector<HTMLElement>(`.ef-ep-form [data-field="${s}"]`)!.getBoundingClientRect().height
      const f = document.querySelector('.ef-ep-form')!.getBoundingClientRect()
      return { q: h('question'), o: h('options'), bottom: f.bottom, win: document.documentElement.clientHeight }
    })
    assert.ok(box.q >= 36 && box.o >= 72 && box.bottom < box.win, JSON.stringify(box))
    await page.screenshot({ path: join(SHOTS, 'editar.png') })
    await form.locator('button[type="submit"]').click()
    await form.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelectorAll('.ef-ep-dec[data-decision="d2"] .ef-ep-opt').length === 3)
    const savedOf = async (): Promise<{ question: string; options?: string[]; rev?: number }> =>
      ((await request('read', { effort: e2 })).decisions as Array<{ id: string; question: string; options?: string[]; rev?: number }>).find(d => d.id === 'd2')!
    let saved = await savedOf()
    assert.deepEqual([saved.question, saved.options, saved.rev], ['Qual cor\npara a porta?', ['azul', 'verde', 'cinza'], 1], 'the line break survived the save')
    // Changing only the options keeps the two-line question as it is (the form sends no question).
    await page.locator('.ef-ep-dec[data-decision="d2"] .ef-ep-dec-edit').click()
    await form.waitFor()
    assert.equal(await form.locator('[data-field="question"]').inputValue(), 'Qual cor\npara a porta?')
    await form.locator('[data-field="options"]').fill('azul\nverde\ncinza\nbranco')
    await form.locator('button[type="submit"]').click()
    await form.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.querySelectorAll('.ef-ep-dec[data-decision="d2"] .ef-ep-opt').length === 4)
    saved = await savedOf()
    assert.deepEqual([saved.question, saved.options?.length, saved.rev], ['Qual cor\npara a porta?', 4, 2])
    // Opening and saving with nothing changed asks for nothing: the rev stays.
    await page.locator('.ef-ep-dec[data-decision="d2"] .ef-ep-dec-edit').click()
    await form.waitFor()
    await form.locator('button[type="submit"]').click()
    await form.waitFor({ state: 'detached' })
    assert.equal((await savedOf()).rev, 2, 'no change, no request')
    // Back to three options for the rest of the step.
    await request('edit_decision', { effort: e2, decision: 'd2', options: ['azul', 'verde', 'cinza'] })
    await page.waitForFunction(() => document.querySelectorAll('.ef-ep-dec[data-decision="d2"] .ef-ep-opt').length === 3)

    // A draft in "Outra resposta", with a selection; then an agent edits the question through the daemon.
    const free = page.locator('.ef-ep-dec[data-decision="d2"] .ef-ep-free')
    await free.click()
    await free.fill('talvez uma cor quente')
    await free.evaluate((t: HTMLTextAreaElement) => { t.setSelectionRange(6, 11) })
    const entry = door.verbs.find('efforts', 'edit-decision')!
    const by = { slotId: ana, state: doorApi.slots.get(ana)!, via: 'mcp' as const, proven: true }
    const r = await door.verbs.run(entry, by, { effort: e2, decision: 'd2', question: 'Qual cor para a janela?', options: ['branco', 'preto'] })
    assert.equal(r.isError, undefined, r.text)
    await page.waitForFunction(() => /Qual cor para a janela\?/.test(document.querySelector('.ef-ep-dec[data-decision="d2"] .ef-ep-dec-q')?.textContent ?? ''))
    const kept = await page.evaluate(() => {
      const t = document.querySelector<HTMLTextAreaElement>('.ef-ep-dec[data-decision="d2"] .ef-ep-free')!
      return { value: t.value, focused: document.activeElement === t, start: t.selectionStart, end: t.selectionEnd, options: document.querySelectorAll('.ef-ep-dec[data-decision="d2"] .ef-ep-opt').length }
    })
    assert.deepEqual(kept, { value: 'talvez uma cor quente', focused: true, start: 6, end: 11, options: 2 }, 'the draft, the focus and the selection came back to the new block')
    await page.locator('.ef-ep-decs').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'editada.png') })
    // A click on the new block sends its revision: the answer goes through.
    await page.locator('.ef-ep-dec[data-decision="d2"] .ef-ep-opt', { hasText: 'preto' }).click()
    await page.waitForFunction(() => document.querySelector('.ef-ep-dec[data-decision="d2"]') === null)
    const final = ((await request('read', { effort: e2 })).decisions as Array<{ id: string; answer?: string }>).find(d => d.id === 'd2')!
    assert.equal(final.answer, 'preto')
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
})
