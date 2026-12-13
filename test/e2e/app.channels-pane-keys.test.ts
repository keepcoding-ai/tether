// E2E of G9, the channel's pane read and run by the keyboard alone: a tetherd in this process on a private home and pipe, two fake
// `claude` agents (test/fixtures/channels/agent.cjs, no LLM), the real app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. the attributes of the plan's section 3 (toolbar, log, list and listitem names, the box off and why);
//   2. the gestures with KEYS ONLY, no click: juntar, calar, devolver a voz, tirar (the members' box: filter, Space, Enter), encerrar (and
//      reabrir), with the focus going back to who opened the picker, the menu or the dialog;
//   3. the Tab order (bar, conversation, box) and the count of members in the header, which opens their box by Enter; in the box,
//      Shift+F10 and the menu key on the row under the cursor, and its "⋯", open the member's menu (the old row's), Esc gives the box back;
//   10. a member that does not hear says so beside the count ("não ouve", and the count's name), wide and narrow; a deafened channel
//      leaves it to its own strip ("Canal surdo").
//   The app's pane has no members column (the count's box lists them).
// The only thing done without keys is to put the focus at the start of the pane (the person arrives there by its tab or the palette).
// Run alone: node --test test/e2e/app.channels-pane-keys.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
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
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Aria = {
  toolbar: { role: string; label: string }
  membersBtn: { pressed: string; controls: string; hidden: boolean }
  fold: { expanded: string; label: string; controls: string }
  list: { role: string; label: string; items: Array<{ role: string; label: string }> }
  log: { role: string; live: string; label: string; relevant: string; tabindex: string }
  moreMenu: string
  tabs: string[]
}
type Snap = {
  closed: boolean
  composer?: { enabled: boolean; placeholder: string; label: string; note: string }
  members: Array<{ name: string; muted: boolean }>
  column: { shown: boolean }
  fold: { open: boolean }
  aria: Aria
}
type Hooks = {
  panelIds(): string[]
  ext: { channels: { run(id: string, arg?: unknown): void; view(id: string): Snap | undefined } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-agents/onda-3/gestao'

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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('channel pane: the whole management by keyboard, with the attributes of the plan', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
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
      // "surdo" never opens the stream: the person's pane holds it, so the member is on the `wait` route ("não ouve agora").
      env.OPEN_STREAM = input.slot.name === 'surdo' ? '0' : '1'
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
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const running = async (name: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name, desk: 'desk-1' })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      if (name !== 'surdo') await waitUntil(() => doorApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
      return id
    }
    const a = await running('conferente')
    const b = await running('bancada')
    const nameA = ch.nameOf(a)
    const nameB = ch.nameOf(b)

    const made = await ch.create(USER, { name: 'teclado' })
    assert.ok(made.ok)
    const hz = made.channel.id

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    for (const id of [a, b]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
    const run = (id: string, arg?: unknown): Promise<void> => page.evaluate(([i, x]) => window.__tether.ext.channels.run(i as string, x), [id, arg] as const)
    const pane = (id: string) => page.locator(`.ch-pane[data-channel="${id}"]`)
    const ask = (situation: string) => page.locator(`dialog.ask[data-dialog="${situation}"]`)
    const picker = page.locator('dialog.picker[open]')
    const members = (id: string) => ch.store.get(id)!.members
    const view = async (id: string): Promise<Snap> => (await page.evaluate(i => window.__tether.ext.channels.view(i), id))!
    const resize = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { BrowserWindow.getAllWindows()[0]!.setSize(ww!, hh!) }, [w, h])
    }
    /** Where the focus is: its region, the member's row, the stop and the text, as the plan's attributes say them. */
    const where = () => page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null
      const region = e === null ? '' : e.closest('dialog.ask') ? 'dialog' : e.closest('#ctx-menu') ? 'menu' : e.closest('dialog.picker') ? 'picker'
        : e.closest('.ch-bar') ? 'toolbar' : e.closest('.ch-msgs') ? 'log'
        : e.closest('.ch-say') ? 'composer' : e === document.body ? 'body' : 'other'
      return {
        region, cls: e?.className ?? '', id: e?.dataset?.id ?? '', act: e?.dataset?.act ?? '', choice: e?.dataset?.choice ?? '',
        text: (e?.textContent ?? '').trim(),
        label: e?.getAttribute('aria-label') ?? '', tag: e?.tagName ?? '',
      }
    })
    type Where = Awaited<ReturnType<typeof where>>
    /** Tab (forward or back, as the person knows where it is) until the stop is reached: the person walking to a button. */
    const tabTo = async (what: string, is: (w: Where) => boolean, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> => {
      for (let i = 0; i < 40; i++) {
        if (is(await where())) return
        await page.keyboard.press(key)
      }
      assert.fail(`${what}: the keyboard did not reach it (focus is ${JSON.stringify(await where())})`)
    }
    const menuItem = async (text: string): Promise<void> => {
      for (let i = 0; i < 30; i++) {
        if ((await where()).text === text) return
        await page.keyboard.press('ArrowDown')
      }
      assert.fail(`menu row ${text} not reached`)
    }

    // ---- 1. the empty channel: attributes, the box off and why ----
    console.log('step 1')
    await resize(1900, 760)
    await run('channels.open', { channel: hz })
    await pane(hz).locator('.ch-nobody').waitFor()
    await page.waitForFunction(id => (document.querySelector(`.ch-pane[data-channel="${id}"]`)?.clientWidth ?? 0) >= 560, hz)
    const v0 = await view(hz)
    assert.deepEqual(v0.aria.toolbar, { role: 'toolbar', label: 'Ações do canal' })
    assert.deepEqual(v0.aria.log, { role: 'log', live: 'polite', label: 'Conversa do canal', relevant: 'additions', tabindex: '0' })
    assert.equal(v0.aria.moreMenu, 'menu')
    assert.equal(v0.aria.membersBtn.hidden, false, '"Membros" is a pin of the bar: there with nobody in the channel too (a pin does not come and go)')
    // The box that is off says it: its name carries the reason and a live note announces the switch (a disabled field cannot take the focus to say it).
    assert.equal(v0.composer?.enabled, false)
    assert.equal(v0.composer?.label, 'Mensagem para o canal, desligada: ninguém ouve ainda')
    assert.equal(v0.composer?.note, 'A caixa de fala está desligada: ninguém ouve ainda. Chame um agente para falar.')
    // The slot also holds the poll form's own (hidden) warning region; the box's note is the one that announces the switch.
    assert.equal(await pane(hz).locator('.ch-composer-slot .ch-sr[role="status"]').count(), 1)
    assert.equal(await pane(hz).locator('.ch-composer-slot .ch-send').getAttribute('title'), 'Ninguém ouve ainda')

    // ---- 2. juntar, by keys ----
    console.log('step 2: juntar')
    await pane(hz).locator('.ch-bar [data-id="channels.join"]').evaluate(e => (e as HTMLElement).focus()) // arriving at the pane: the only thing not done by a key
    assert.equal((await where()).id, 'channels.join')
    await page.keyboard.press('Enter')
    await picker.waitFor()
    // The box is a "many": Space marks the row, the filter keeps the marks, Enter joins the marked.
    await page.keyboard.type('conferente')
    await page.keyboard.press('Space')
    await page.keyboard.press('Control+A')
    await page.keyboard.type('bancada')
    await page.keyboard.press('Space')
    await page.keyboard.press('Enter')
    await waitUntil(() => a in members(hz) && b in members(hz), 15_000, 'both joined by keys')
    await picker.waitFor({ state: 'detached' })
    await page.waitForFunction(id => window.__tether.ext.channels.view(id)?.composer?.enabled === true, hz)
    // The focus is back where the picker was opened from.
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-id') === 'channels.join')
    await pane(hz).locator('.ch-sub button.ch-count', { hasText: '2 membros' }).waitFor()
    await pane(hz).locator('.ch-sys', { hasText: /entrou em #teclado/ }).first().waitFor()

    // ---- 3. the attributes with two members, the Tab order and the count's box by keys ----
    console.log('step 3: atributos, ordem do Tab e a caixa dos membros')
    const v1 = await view(hz)
    assert.equal(await pane(hz).locator('.ch-members').count(), 0, 'the app pane has no members column: the count opens their box')
    assert.equal(v1.aria.membersBtn.hidden, false, '"Membros" is a pin of the bar (it opens the members\' box)')
    assert.equal(v1.composer?.label, 'Mensagem para o canal')
    assert.equal(v1.composer?.note, '')
    // The header's count (it opens the members' box) and the owner's name are stops before the bar.
    assert.deepEqual(v1.aria.tabs, ['header', 'toolbar', 'log', 'composer'], 'the DOM order is the Tab order')
    // The same, walked with the real Tab from the accent to the box.
    const walked: string[] = []
    for (let i = 0; i < 40; i++) {
      const w = await where()
      if (walked.at(-1) !== w.region) walked.push(w.region)
      if (w.region === 'composer' && w.tag === 'TEXTAREA') break
      await page.keyboard.press('Tab')
    }
    assert.deepEqual(walked, ['toolbar', 'log', 'composer'])
    // The count in the header is a button: Enter opens "Membros de #teclado" and Esc closes it.
    await pane(hz).locator('.ch-sub button.ch-count').focus()
    await page.keyboard.press('Enter')
    await picker.waitFor()
    assert.equal(await picker.locator('.pk-title').innerText(), 'Membros de #teclado')
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'detached' })

    // ---- 3b. the member's menu on its row in the box: Shift+F10, the menu key and the "⋯"; Esc closes only the menu ----
    console.log('step 3b: menu da linha na caixa')
    await pane(hz).locator('.ch-sub button.ch-count').focus()
    await page.keyboard.press('Enter')
    await picker.waitFor()
    const field = picker.locator('input')
    const rowA = picker.locator('li.pk-item', { hasText: nameA })
    await rowA.waitFor()
    await page.keyboard.type(nameA)
    await page.waitForFunction(n => document.querySelector('dialog.picker[open] li.pk-item.selected')?.textContent?.includes(n) === true, nameA)
    const menuIds = async (): Promise<string[]> => page.locator('#ctx-menu li[data-row-id]').evaluateAll(ls => ls.map(l => (l as HTMLElement).dataset.rowId!))
    const inField = (): Promise<boolean> => page.evaluate(() => document.activeElement === document.querySelector('dialog.picker[open] input'))
    for (const k of ['Shift+F10', 'ContextMenu']) {
      await page.keyboard.press(k)
      await page.waitForSelector('dialog.picker #ctx-menu li')
      assert.match((await page.locator('#ctx-menu > li:not(.ctx-strip):not(.sep)').first().innerText()).trim(), new RegExp(nameA.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      const ids = await menuIds()
      for (const id of ['channels.go-tab', 'channels.peek-tab', 'channels.talk', 'channels.mute', 'channels.deafen', 'channels.remove']) assert.ok(ids.includes(id), `${k}: ${id} in ${ids.join(' ')}`)
      assert.equal(await rowA.locator('.pk-more').getAttribute('aria-expanded'), 'true')
      assert.equal((await where()).region, 'menu', 'the keys are in the menu, which lives inside the box')
      await page.keyboard.press('Escape')
      await page.waitForSelector('#ctx-menu li', { state: 'detached' })
      assert.equal(await picker.count(), 1, `${k}: Esc closes only the menu`)
      await page.waitForFunction(() => document.activeElement === document.querySelector('dialog.picker[open] input'))
      assert.equal(await rowA.locator('.pk-more').getAttribute('aria-expanded'), 'false')
    }
    // The row's "⋯": the same menu; Esc gives the keys back to the field.
    assert.equal(await rowA.locator('.pk-more').getAttribute('aria-haspopup'), 'menu')
    await rowA.locator('.pk-more').click()
    await page.waitForSelector('dialog.picker #ctx-menu li')
    assert.ok((await menuIds()).includes('channels.mute'))
    await page.keyboard.press('Escape')
    await page.waitForSelector('#ctx-menu li', { state: 'detached' })
    assert.equal(await inField(), true, 'focus back in the box\'s field')
    await field.press('Escape')
    await picker.waitFor({ state: 'detached' })

    // The gestures on members are boxes too: the filter, Space marks, Enter confirms; no click.
    const boxKeys = async (cmd: string, title: string, name: string): Promise<void> => {
      await run(cmd, { channel: hz })
      await picker.waitFor()
      assert.equal(await picker.locator('.pk-title').innerText(), title)
      await page.keyboard.type(name)
      await page.keyboard.press('Space')
      await page.keyboard.press('Enter')
    }

    // ---- 4. calar (acts at once, no dialog), by keys in the box ----
    console.log('step 4: calar')
    await boxKeys('channels.mute', 'Calar em #teclado', nameB)
    await waitUntil(() => members(hz)[b]?.muted !== undefined, 10_000, 'b muted')
    await picker.waitFor({ state: 'detached' })
    assert.equal(await ask('channels.mute').count(), 0, 'Calar from the box asks nothing')
    await pane(hz).locator('.ch-sys', { hasText: /foi calado em #teclado/ }).first().waitFor()

    // ---- 5. devolver a voz (no question), by keys in the box ----
    console.log('step 5: devolver a voz')
    await boxKeys('channels.unmute', 'Devolver a voz em #teclado', nameB)
    await waitUntil(() => members(hz)[b]?.muted === undefined, 10_000, 'b has the voice back')
    await picker.waitFor({ state: 'detached' })

    // ---- 6. tirar (one member: the dialog asks first), by keys in the box ----
    console.log('step 6: tirar')
    await boxKeys('channels.remove', 'Tirar de #teclado', nameB)
    await ask('channels.remove').waitFor()
    assert.equal((await where()).choice, 'remove')
    await page.keyboard.press('Enter')
    await waitUntil(() => !(b in members(hz)), 10_000, 'b removed')
    await pane(hz).locator('.ch-sys', { hasText: /foi tirado de #teclado/ }).first().waitFor()
    await page.waitForFunction(() => document.querySelector('.ch-sub button.ch-count')?.textContent === '1 membro')
    // ---- 8. encerrar (from the bar's "⋯"), by keys; the focus returns to the "⋯" ----
    console.log('step 8: encerrar')
    // The box gave the focus back to the count in the header, which comes before the bar: the person walks forward to it.
    await tabTo('⋯ of the bar', x => x.region === 'toolbar' && x.cls.includes('ch-more'))
    await page.keyboard.press('Enter')
    await page.waitForSelector('#ctx-menu li')
    assert.equal(await pane(hz).locator('.ch-bar .ch-more').getAttribute('aria-expanded'), 'true')
    await menuItem('Encerrar canal…')
    await page.keyboard.press('Enter')
    await ask('channels.close').waitFor()
    assert.equal((await where()).choice, 'close')
    await page.keyboard.press('Enter')
    await waitUntil(() => ch.store.get(hz)!.closed !== undefined, 10_000, 'closed')
    await ask('channels.close').waitFor({ state: 'detached' })
    await pane(hz).locator('.ch-closed').waitFor()
    await page.waitForFunction(() => document.activeElement?.classList.contains('ch-more') === true)
    assert.equal(await pane(hz).locator('.ch-bar .ch-more').getAttribute('aria-expanded'), 'false')
    assert.equal((await view(hz)).closed, true)

    // ---- 9. reabrir, by keys: the accent swaps its face and the focus follows it ----
    console.log('step 9: reabrir')
    await tabTo('Reabrir', x => x.region === 'toolbar' && x.id === 'channels.reopen', 'Shift+Tab')
    await page.keyboard.press('Enter')
    await ask('channels.reopen').waitFor()
    assert.equal((await where()).choice, 'reopen')
    await page.keyboard.press('Enter')
    await waitUntil(() => ch.store.get(hz)!.closed === undefined, 10_000, 'reopened')
    await pane(hz).locator('.ch-closed').waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-id') === 'channels.join')

    // ---- 10. a member that does not hear now: the warning beside the count (what the old narrow strip said) ----
    console.log('step 10: não ouve')
    const s = await running('surdo')
    assert.ok((await ch.join(USER, hz, s)).ok)
    const count = pane(hz).locator('.ch-sub button.ch-count')
    await page.waitForFunction(() => /1 não ouve agora\. Mostrar membros$/.test(document.querySelector('.ch-sub button.ch-count')?.getAttribute('aria-label') ?? ''))
    const warn = pane(hz).locator('.ch-sub .ch-count-warn')
    assert.equal(await warn.isVisible(), true)
    assert.equal((await warn.innerText()).trim(), '1 não ouve')
    assert.equal(await warn.getAttribute('aria-hidden'), 'true')
    assert.ok((await warn.getAttribute('title'))!.startsWith(`1 não ouve agora: ${ch.nameOf(s)}.`))
    // Narrow: the header keeps the subtitle as its second line, and the warning on it.
    await resize(1650, 760)
    await page.waitForFunction(id => document.querySelector(`.ch-pane[data-channel="${id}"]`)?.classList.contains('narrow') === true, hz)
    assert.equal(await warn.isVisible(), true)
    assert.match((await count.getAttribute('aria-label'))!, /1 não ouve agora\. Mostrar membros$/)
    await pane(hz).screenshot({ path: join(SHOTS, 'g9-nao-ouve-estreita.png') })
    // A deafened channel (a reserve nobody hears): its strip says "Canal surdo" and the count's warning goes.
    assert.ok((await ch.reserve(USER, hz, [])).ok)
    await pane(hz).locator('.ch-flip-strip .ch-flip-t', { hasText: /Canal surdo/ }).waitFor()
    await warn.waitFor({ state: 'detached' })
    assert.ok((await ch.unreserve(USER, hz)).ok)
    await warn.waitFor()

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
