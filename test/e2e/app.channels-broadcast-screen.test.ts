// E2E: the broadcast's screen (`!`, P8b). A tetherd in this process on a private home and pipe, the real channels daemon side, two
// fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM), the real app on the same pipe, hidden window. Nothing touches the
// person's tether. It proves:
//   1. "Criar broadcast…" asks the name with the `!` and the room's rules, and opens the room: the tab says `!todos`;
//   2. a message to a seal target (the "+ selo" row inline under the seals: a desk chip, a state chip with its dot): the daemon's
//      line carries that target, the owner's row shows "0/1", and a second owner message keeps its own header (rounds never join);
//   3. a poll (the type Enquete): the agents vote, marking an option makes the seal of the next target, and the next message
//      goes to the voters of that option (`from`);
//   4. a quick question: the reply is not a speech of the timeline but a row of "RESPONDERAM · 1", its first line as written, and
//      "ver inteira" opens it whole;
//   5. the chooser's "Criar broadcast…" row (section Novo) carries the "novo" seal.
// Run alone: node --test test/e2e/app.channels-broadcast-screen.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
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
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]; deskOf(slotId: string): string | undefined; activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string; switchDesk(id: string): void
  ext: { channels: { run(id: string, arg?: unknown): void } } }
declare const window: { __tether: Hooks; innerWidth: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

/** Waits for an async condition (the store reads lines from disk). */
async function until(fn: () => Promise<boolean>, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 100))
  }
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('broadcast: create, a seal target, poll → marked option → next target, the quick list', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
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
      env.OPEN_STREAM = '1'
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
  const doorApi = door.apiFor('channels', own)
  own.add(doorApi.delivery.enable())
  // `desks` as the real extension has it: a desk seal resolves its agents through the daemon's desk map.
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, desks: doorApi.desks, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const running = async (name: string, desk: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name, desk })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      return id
    }
    const a = await running('alfa', 'desk-1')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1700, 900) })
    await page.waitForFunction(() => window.innerWidth >= 1500 && typeof window.__tether.ext?.channels?.run === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), a)
    // beta goes to a second desk, so a desk chip can target alfa alone. A fresh home's map has only desk-1, and a pane asked
    // for a desk the map lacks is dropped: the desk is made in the app first, the daemon learns it, then beta is born there.
    await page.evaluate(() => { window.__tether.createDesk('after'); window.__tether.switchDesk('desk-1') })
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-1')
    await waitUntil(() => doorApi.desks.map()?.desks.some(d => d.id === 'desk-2') ?? false, 20_000, 'desk-2 in the map')
    const b = await running('beta', 'desk-2')
    // panelIds() lists only the visible desk's panes; deskOf() answers for every desk.
    await page.waitForFunction(p => window.__tether.deskOf(p) === 'desk-2', b)
    const picker = page.locator('dialog.picker[open]')

    // ---- 1. create ----
    console.log('step 1')
    await page.evaluate(() => window.__tether.ext.channels.run('channels.create-broadcast'))
    await picker.waitFor()
    assert.match(await picker.innerText(), /Criar broadcast/)
    assert.match(await picker.innerText(), /ninguém fala com ninguém/, 'the room\'s rules under the field')
    await page.keyboard.type('todos')
    await page.locator('dialog.picker li.pk-item', { hasText: 'Criar !todos' }).waitFor()
    await page.keyboard.press('Enter')
    await waitUntil(() => ch.store.channels().some(c => c.name === 'todos'), 10_000, 'the broadcast exists')
    const bc = ch.store.channels().find(c => c.name === 'todos')!
    assert.equal(bc.kind, 'broadcast')
    const pane = page.locator(`.ch-pane[data-channel="${bc.id}"]`)
    await pane.waitFor()
    await page.locator('.tether-tab', { hasText: '!todos' }).first().waitFor()
    const row = pane.locator('.bc-target')
    await row.waitFor()
    assert.equal(await pane.locator('.ch-say .ch-dsel').isVisible(), false, 'no "para [todos]" picker in a broadcast')
    await row.locator('.bc-sum', { hasText: '2 agentes' }).waitFor()

    // ---- 2. a message to a seal target ----
    console.log('step 2')
    const add = row.locator('.bc-add')
    assert.equal(await add.getAttribute('aria-expanded'), 'false')
    await add.click()
    const sealRow = row.locator('.bc-seal-row')
    await sealRow.waitFor()
    assert.equal(await row.locator('.bc-add').getAttribute('aria-expanded'), 'true')
    assert.equal(await picker.count(), 0, 'no picker list: the row is inline')
    assert.deepEqual(await sealRow.locator('.bc-lb').allInnerTexts(), ['mesa', 'estado'])
    assert.deepEqual(await sealRow.locator('.bc-fchip[data-st]').allInnerTexts(), ['vivo', 'suspenso', 'hibernando'])
    assert.equal(await sealRow.locator('.bc-fchip[data-st] > .bc-wdot').count(), 3, 'each state chip has its dot')
    // A state chip on and off: the seal comes and goes.
    await sealRow.locator('.bc-fchip[data-st="live"]').click()
    await row.locator('.bc-seal[data-seal="state:live"]').waitFor()
    assert.equal(await row.locator('.bc-seal-row .bc-fchip[data-st="live"]').getAttribute('aria-pressed'), 'true')
    await row.locator('.bc-seal-row .bc-fchip[data-st="live"]').click()
    await row.locator('.bc-seal[data-seal="state:live"]').waitFor({ state: 'detached' })
    // alfa's desk (the first, in the agents' order): the target is alfa alone.
    await row.locator('.bc-seal-row .bc-fchip[data-seal^="desk:"]').first().click()
    await row.locator('.bc-sum', { hasText: '1 agente' }).waitFor()
    await row.locator('.bc-add').click()
    await row.locator('.bc-seal-row').waitFor({ state: 'detached' })
    assert.equal(await row.locator('.bc-add').getAttribute('aria-expanded'), 'false')
    await pane.locator('.ch-field').fill('qual o objetivo de vocês?')
    await pane.locator('.ch-field').press('Enter')
    await until(async () => (await ch.store.peek(bc.id, 1, 50)).some(l => l.body === 'qual o objetivo de vocês?'), 10_000, 'the message went')
    const first = (await ch.store.peek(bc.id, 1, 50)).find(l => l.body === 'qual o objetivo de vocês?')!
    assert.deepEqual(first.target?.ids, [a])
    const firstRow = pane.locator(`.ch-msg[data-seq="${first.seq}"]`)
    await firstRow.locator('.bc-x .bc-big', { hasText: '0' }).waitFor()
    assert.match(await firstRow.locator('.bc-x .bc-big').innerText(), /0\s*\/1/)
    assert.match(await firstRow.locator('.ch-dest').innerText(), /para\s+1 agente/) // "para" and the target button are flex items: innerText breaks between them
    // A second owner message right after: its own round, its own header (never "continued").
    await pane.locator('.ch-field').fill('e o prazo?')
    await pane.locator('.ch-field').press('Enter')
    await until(async () => (await ch.store.peek(bc.id, 1, 50)).some(l => l.body === 'e o prazo?'), 10_000, 'the second message went')
    const second = (await ch.store.peek(bc.id, 1, 50)).find(l => l.body === 'e o prazo?')!
    const secondRow = pane.locator(`.ch-msg[data-seq="${second.seq}"]`)
    await secondRow.waitFor()
    assert.equal(await secondRow.evaluate(e => e.classList.contains('continued')), false, 'a broadcast round never joins the one before')
    assert.match(await secondRow.locator('.ch-dest').innerText(), /para\s+1 agente/) // "para" and the target button are flex items: innerText breaks between them

    // ---- 3. poll → marked option → next target ----
    console.log('step 3')
    await row.locator('.bc-seal-x').click() // back to everyone
    await row.locator('.bc-sum', { hasText: '2 agentes' }).waitFor()
    await row.locator('.bc-kind[data-kind="poll"]').click()
    await pane.locator('.ch-pf:not([hidden])').waitFor()
    assert.equal(await pane.locator('.ch-pf .ch-pf-chips').isVisible(), false, 'the target votes: no "Quem vota"')
    await pane.locator('.ch-pf-q').fill('quem usa fable?')
    await pane.locator('.ch-pf-go').click()
    await until(async () => (await ch.store.peek(bc.id, 1, 50)).some(l => l.kind === 'poll'), 10_000, 'the poll opened')
    const poll = (await ch.store.peek(bc.id, 1, 50)).find(l => l.kind === 'poll')!
    assert.deepEqual([...poll.target!.ids].sort(), [a, b].sort())
    assert.ok((await ch.vote(a, bc.id, { poll: poll.seq, vote: 1 })).ok)
    assert.ok((await ch.vote(b, bc.id, { poll: poll.seq, vote: 2 })).ok)
    const prow = pane.locator(`.ch-prow[data-seq="${poll.seq}"]`)
    const okBox = prow.locator('.bc-tl[data-what="option"][data-n="1"]')
    await okBox.locator('.bc-tl-n', { hasText: '1' }).waitFor()
    await okBox.locator('.bc-tl-pick').click()
    await row.locator('.bc-seal.pack', { hasText: `msg ${poll.seq}` }).waitFor()
    await row.locator('.bc-sum', { hasText: '1 agente' }).waitFor()
    await row.locator('.bc-kind[data-kind="question"]').click()
    await pane.locator('.ch-field').fill('e quando?')
    await pane.locator('.ch-field').press('Enter')
    await until(async () => (await ch.store.peek(bc.id, 1, 80)).some(l => l.body === 'e quando?'), 10_000, 'the next message went')
    const next = (await ch.store.peek(bc.id, 1, 80)).find(l => l.body === 'e quando?')!
    assert.deepEqual(next.target?.spec, { from: { seq: poll.seq, options: [1] } })
    assert.deepEqual(next.target?.ids, [a])

    // ---- 4. the quick list ----
    console.log('step 4')
    await row.locator('.bc-seal-x').click()
    await row.locator('.bc-kind[data-kind="quick"]').click()
    await pane.locator('.ch-field').fill('em que você está trabalhando agora?')
    await pane.locator('.ch-field').press('Enter')
    await until(async () => (await ch.store.peek(bc.id, 1, 120)).some(l => l.body === 'em que você está trabalhando agora?'), 10_000, 'the quick question went')
    const quick = (await ch.store.peek(bc.id, 1, 120)).find(l => l.body === 'em que você está trabalhando agora?')!
    assert.equal(quick.quick, true)
    assert.ok((await ch.say(a, bc.id, { body: 'refatorando o pane\ncom os detalhes todos', replyTo: quick.seq })).ok)
    const roll = pane.locator(`.bc-roll[data-seq="${quick.seq}"]`)
    await roll.locator('.bc-roll-sec', { hasText: /responderam · 1/i }).waitFor()
    const mine = roll.locator(`.bc-rr[data-id="${a}"]`)
    assert.equal(await mine.locator('.bc-ans-t').innerText(), 'refatorando o pane')
    assert.match(await mine.innerText(), /mesa /)
    assert.match(await mine.locator('.bc-rs').innerText(), /respondeu/)
    const replySeq = (await ch.store.peek(bc.id, 1, 140)).find(l => l.replyTo === quick.seq)!.seq
    assert.equal(await pane.locator(`.ch-msg[data-seq="${replySeq}"]`).count(), 0, 'the quick reply is not a speech of the timeline')
    await mine.locator('.bc-more').click()
    await mine.locator('.bc-full', { hasText: 'com os detalhes todos' }).waitFor()

    // ---- 5. the chooser's "Criar broadcast…" row carries the "novo" seal ----
    console.log('step 5')
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-q', 'broadcast')
    const create = page.locator('#dlg-new .ch-item[data-id="src:channel:new-broadcast"]')
    await create.waitFor()
    assert.equal(await create.locator('.ch-name .selo').innerText(), 'novo')
    await page.keyboard.press('Escape')

    // ---- 6. in Canais creating comes first and highlighted, the existing channels last under their own title ----
    console.log('step 6')
    await page.click('#dlg-new .ch-rt[data-scope="channel"]')
    await page.locator('#dlg-new .ch-item.hl[data-id="src:channel:new"]').waitFor()
    assert.deepEqual(await page.locator('#dlg-new .ch-sep').allTextContents(), ['Novo', 'Canais que já existem'])
    assert.equal(await page.locator('#dlg-new .btn.primary.go .go-l').innerText(), 'Criar')
    if (process.env.NEW_BOX_SHOTS_DIR) {
      mkdirSync(process.env.NEW_BOX_SHOTS_DIR, { recursive: true })
      await page.screenshot({ path: join(process.env.NEW_BOX_SHOTS_DIR, 'new-box-channels.png') })
    }
  } catch (e) {
    console.error(`daemon log:\n${logs.slice(-25).join('\n')}`)
    throw e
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
