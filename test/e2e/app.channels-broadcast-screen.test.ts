// E2E: the broadcast's screen (`!`, P8b). A tetherd in this process on a private home and pipe, the real channels daemon side, two
// fake `claude` agents that run (test/fixtures/channels/agent.cjs, no LLM), one suspended and one hibernated that never started, the
// real app on the same pipe, hidden window. Nothing touches the person's tether. What reaches whom is read from the daemon's line
// (`target`), not only from the screen. It proves:
//   1. "Criar broadcast…" asks the name with the `!` and the room's rules, and opens the room: the tab says `!todos`;
//   2. the target opens on "ativos" alone, "N vão receber"; suspended and hibernated come in only when marked, the hibernated with
//      the warning; a desk marked in the box "Quem recebe" crosses with the state; an agent taken out there is "menos 1" until
//      "Devolver"; Esc leaves the target as it was; a second owner message keeps its own header (rounds never join);
//   3. "Falar só com quem falta": the target becomes who has not replied, and the next message reaches exactly them;
//   4. a poll (the type Enquete): the agents vote, marking an option makes the seal of the next target, and the next message
//      goes to the voters of that option (`from`);
//   5. a quick question: the reply is not a speech of the timeline but a row of "RESPONDERAM · 1", its first line as written, and
//      "ver inteira" opens it whole; the owner's row fills the room's width and a long one-line answer wraps whole, wide and
//      narrow (there under the name and seal). BC_SHOTS_DIR=<dir> saves m1-wide.png and m1-narrow.png;
//   6. with "hibernados" alone marked, the message goes to the hibernated agent;
//   7. the chooser's "Criar broadcast…" row (section Novo) carries the "novo" seal.
// Run alone: node --test test/e2e/app.channels-broadcast-screen.test.ts   (one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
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

test('broadcast: create, the packs and the box, who is missing, poll → marked option → next target, the quick list', { timeout: 420_000 }, async () => {
  if (process.env.BOARDS_NO_BUILD !== '1') {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    assert.equal(build.status, 0, 'app build failed')
  }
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
    /** An agent that sleeps from birth: its slot and pane exist, its process never started. */
    const sleeping = async (name: string, desk: string, want: 'suspended' | 'asleep'): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name, desk, start: false })).slotId
      await doorApi.slots.sleep(id, want)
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
    const suspended = await sleeping('gama', 'desk-2', 'suspended')
    const asleep = await sleeping('delta', 'desk-2', 'asleep')
    for (const id of [suspended, asleep]) await page.waitForFunction(p => window.__tether.deskOf(p) === 'desk-2', id)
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
    /** The total on the target row. */
    const reaches = (text: string): Promise<void> => row.locator('.bc-sum', { hasText: text }).waitFor()
    /** Sends what the box says now and gives the daemon's line. */
    const send = async (text: string) => {
      await pane.locator('.ch-field').fill(text)
      await pane.locator('.ch-field').press('Enter')
      await until(async () => (await ch.store.peek(bc.id, 1, 200)).some(l => l.body === text), 10_000, `"${text}" went`)
      return (await ch.store.peek(bc.id, 1, 200)).find(l => l.body === text)!
    }

    // ---- 2. the packs and the box "Quem recebe" ----
    console.log('step 2')
    const chip = (state: string) => row.locator(`.bc-fchip[data-st="${state}"]`)
    const pressed = () => row.locator('.bc-fchip[data-st]').evaluateAll(all => all.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => (b as HTMLElement).dataset.st))
    await chip('suspended').filter({ hasText: /suspensos\s*1/ }).waitFor()
    await chip('asleep').filter({ hasText: /hibernados\s*1/ }).waitFor()
    await reaches('2 vão receber')
    assert.deepEqual(await pressed(), ['live'], 'the target opens on the live agents alone')
    assert.equal(await row.locator('.bc-fchip[data-st] > .bc-wdot').count(), 3, 'each state has its dot')
    assert.equal(await row.locator('.bc-warn').count(), 0)
    // The suspended one comes in with no warning; the hibernated one with it, and the warning's gesture takes it out.
    await chip('suspended').click()
    await reaches('3 vão receber')
    assert.equal(await row.locator('.bc-warn').count(), 0)
    await chip('suspended').click()
    await reaches('2 vão receber')
    await chip('asleep').click()
    await reaches('3 vão receber')
    const warning = row.locator('.bc-warn[data-w="asleep"]')
    await warning.filter({ hasText: '1 hibernado será acordado' }).waitFor()
    await warning.locator('.bc-warn-b').click()
    await warning.waitFor({ state: 'detached' })
    await reaches('2 vão receber')
    assert.deepEqual(await pressed(), ['live'])

    // "+ mesas" opens the box on the packs; alfa's desk crosses with the state.
    const box = page.locator('dialog.bc-box[open]')
    const listed = (id: string) => box.locator(`.bc-col[data-col="list"] .pk-item[data-key="${id}"]`)
    await row.locator('.bc-add').click()
    await box.waitFor()
    assert.equal(await box.locator('.bc-col.at').getAttribute('data-col'), 'packs')
    await box.locator('.pk-item[data-key="desk:desk-1"]').click()
    await box.locator('.pk-confirm', { hasText: '1 vai receber' }).waitFor()
    assert.equal(await listed(a).count(), 1)
    assert.equal(await listed(b).count(), 0)
    await page.keyboard.press('Enter')
    await box.waitFor({ state: 'detached' })
    await row.locator('.bc-seal[data-pack="desk:desk-1"]').waitFor()
    await reaches('1 vai receber')
    const first = await send('qual o objetivo de vocês?')
    assert.deepEqual(first.target?.ids, [a])
    assert.deepEqual(first.target?.spec, { states: ['live'], desks: ['desk-1'] })
    const firstRow = pane.locator(`.ch-msg[data-seq="${first.seq}"]`)
    await firstRow.locator('.bc-x .bc-big', { hasText: '0' }).waitFor()
    assert.match(await firstRow.locator('.bc-x .bc-big').innerText(), /0\s*\/1/)
    assert.match(await firstRow.locator('.ch-dest').innerText(), /para\s+1 agente/) // "para" and the target button are flex items: innerText breaks between them
    // A second owner message right after: its own round, its own header (never "continued").
    const second = await send('e o prazo?')
    const secondRow = pane.locator(`.ch-msg[data-seq="${second.seq}"]`)
    await secondRow.waitFor()
    assert.equal(await secondRow.evaluate(e => e.classList.contains('continued')), false, 'a broadcast round never joins the one before')
    assert.match(await secondRow.locator('.ch-dest').innerText(), /para\s+1 agente/)
    await row.locator('.bc-seal[data-pack="desk:desk-1"] .bc-seal-x').click()
    await reaches('2 vão receber')

    // The total opens the box on the list. Esc leaves everything as it was; Enter keeps beta out: "menos 1".
    const takeOut = async (): Promise<void> => {
      await row.locator('.bc-sum').click()
      await box.waitFor()
      assert.equal(await box.locator('.bc-col.at').getAttribute('data-col'), 'list')
      await listed(b).click()
      await box.locator('.pk-confirm', { hasText: '1 vai receber' }).waitFor()
    }
    await takeOut()
    await page.keyboard.press('Escape')
    await box.waitFor({ state: 'detached' })
    await reaches('2 vão receber')
    assert.equal(await row.locator('.bc-seal').count(), 0, 'Esc keeps nothing')
    await takeOut()
    await page.keyboard.press('Enter')
    await box.waitFor({ state: 'detached' })
    const minus = row.locator('.bc-seal[data-pack="minus"]')
    await minus.filter({ hasText: 'menos 1' }).waitFor()
    await reaches('1 vai receber')
    const without = await send('só para quem ficou')
    assert.deepEqual(without.target?.ids, [a])
    assert.deepEqual(without.target?.spec, { states: ['live'], except: [b] })
    // "Devolver", in the box: beta is back.
    await row.locator('.bc-sum').click()
    await box.waitFor()
    await box.locator('.pk-item[data-key="giveBack"]').click()
    await box.locator('.pk-confirm', { hasText: '2 vão receber' }).click()
    await box.waitFor({ state: 'detached' })
    await minus.waitFor({ state: 'detached' })
    await reaches('2 vão receber')

    // ---- 3. who has not replied ----
    console.log('step 3')
    const ask = await send('quem pode revisar?')
    assert.deepEqual([...ask.target!.ids].sort(), [a, b].sort(), 'neither the suspended nor the hibernated receives by default')
    const chase = pane.locator(`.bc-x[data-seq="${ask.seq}"] .bc-chase`)
    await chase.filter({ hasText: 'Falar só com os 2 que faltam' }).waitFor()
    assert.ok((await ch.say(a, bc.id, { body: 'eu posso', replyTo: ask.seq })).ok)
    await chase.filter({ hasText: 'Falar só com quem falta' }).waitFor()
    await chase.click()
    await row.locator('.bc-seal.pack', { hasText: `msg ${ask.seq} · faltam` }).waitFor()
    await reaches('1 vai receber')
    const again = await send('ainda falta você')
    assert.deepEqual(again.target?.ids, [b], 'exactly who is missing')
    assert.deepEqual(again.target?.spec, { states: ['live'], from: { seq: ask.seq, notReplied: true } })

    // ---- 4. poll → marked option → next target ----
    console.log('step 4')
    await row.locator('.bc-seal-x').click() // back to the live ones
    await reaches('2 vão receber')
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
    await reaches('1 vai receber')
    await row.locator('.bc-kind[data-kind="question"]').click()
    const next = await send('e quando?')
    assert.deepEqual(next.target?.spec, { states: ['live'], from: { seq: poll.seq, options: [1] } })
    assert.deepEqual(next.target?.ids, [a])

    // ---- 5. the quick list ----
    console.log('step 5')
    await row.locator('.bc-seal-x').click()
    await row.locator('.bc-kind[data-kind="quick"]').click()
    const quick = await send('em que você está trabalhando agora?')
    assert.equal(quick.quick, true)
    assert.ok((await ch.say(a, bc.id, { body: 'refatorando o pane\ncom os detalhes todos', replyTo: quick.seq })).ok)
    const roll = pane.locator(`.bc-roll[data-seq="${quick.seq}"]`)
    await roll.locator('.bc-roll-sec', { hasText: /responderam · 1/i }).waitFor()
    const mine = roll.locator(`.bc-rr[data-id="${a}"]`)
    assert.equal(await mine.locator('.bc-ans-t').innerText(), 'refatorando o pane')
    assert.match(await mine.innerText(), /mesa /)
    assert.match(await mine.locator('.bc-rs').innerText(), /respondeu/)
    const replySeq = (await ch.store.peek(bc.id, 1, 200)).find(l => l.replyTo === quick.seq)!.seq
    assert.equal(await pane.locator(`.ch-msg[data-seq="${replySeq}"]`).count(), 0, 'the quick reply is not a speech of the timeline')

    // The owner's row is as wide as the message area, and a long single line is read whole with nothing to open.
    const long = 'estou revisando a tela do broadcast para que cada resposta curta apareça inteira, sem reticências, '.repeat(2).trim()
    assert.ok((await ch.say(b, bc.id, { body: long, replyTo: quick.seq })).ok)
    await roll.locator('.bc-roll-sec', { hasText: /responderam · 2/i }).waitFor()
    const theirs = roll.locator(`.bc-rr[data-id="${b}"]`)
    const quickRow = pane.locator(`.ch-msg[data-seq="${quick.seq}"]`)
    const shots = process.env.BC_SHOTS_DIR
    const checkRoom = async (shot: string): Promise<void> => {
      const gap = await quickRow.evaluate(e => {
        const area = e.parentElement!
        const s = getComputedStyle(area)
        return area.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - (e as HTMLElement).offsetWidth
      })
      assert.ok(Math.abs(gap) <= 1, `the owner's row fills the message area (${gap}px left)`)
      assert.equal(await theirs.locator('.bc-ans-t').innerText(), long)
      const clip = await theirs.locator('.bc-ans-t').evaluate(e => ({ x: e.scrollWidth - e.clientWidth, y: e.scrollHeight - e.clientHeight, over: e.getBoundingClientRect().right - e.closest('.bc-rr')!.getBoundingClientRect().right }))
      assert.ok(clip.x <= 0 && clip.y <= 0 && clip.over <= 0, `the answer is not clipped: ${JSON.stringify(clip)}`)
      assert.equal(await theirs.locator('.bc-more').count(), 0, 'one line has nothing to open')
      if (shots) {
        mkdirSync(shots, { recursive: true })
        await quickRow.evaluate(e => e.scrollIntoView({ block: 'end' }))
        await page.screenshot({ path: join(shots, shot) })
      }
    }
    await checkRoom('m1-wide.png')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(640, 900) })
    await page.locator(`.ch-pane.narrow[data-channel="${bc.id}"]`).waitFor()
    await checkRoom('m1-narrow.png')
    const under = await theirs.evaluate(e => {
      const box = (q: string) => e.querySelector(q)!.getBoundingClientRect()
      const s = getComputedStyle(e)
      return { below: box('.bc-ans').top - Math.max(box('.bc-idc').bottom, box('.bc-rs').bottom), short: e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - box('.bc-ans').width }
    })
    assert.ok(under.below >= 0 && Math.abs(under.short) <= 1, `the answer sits under the name, at full width: ${JSON.stringify(under)}`)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1700, 900) })
    await page.locator(`.ch-pane:not(.narrow)[data-channel="${bc.id}"]`).waitFor()

    await mine.locator('.bc-more').click()
    await mine.locator('.bc-full', { hasText: 'com os detalhes todos' }).waitFor()

    // ---- 6. the hibernated agent, asked for (the last message: the daemon wakes it) ----
    console.log('step 6')
    await row.locator('.bc-kind[data-kind="question"]').click()
    await chip('asleep').click()
    await warning.waitFor()
    await chip('live').click()
    await reaches('1 vai receber')
    const woken = await send('acorda para ler isto')
    assert.deepEqual(woken.target?.ids, [asleep])
    assert.deepEqual(woken.target?.spec, { states: ['asleep'] })
    const before = (await ch.store.peek(bc.id, 1, 200)).filter(l => l.target && l.seq < woken.seq).flatMap(l => l.target!.ids)
    assert.equal(before.includes(suspended) || before.includes(asleep), false, 'no message before reached a sleeping agent')

    // ---- 7. the chooser's "Criar broadcast…" row carries the "novo" seal ----
    console.log('step 7')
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
