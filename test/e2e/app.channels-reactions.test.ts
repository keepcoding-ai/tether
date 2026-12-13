// E2E of the reactions on the channel's pane (slice R2): a tetherd in this process on a private home and pipe, with the channels
// extension's record and requests on its door and two fake `claude` agents (no LLM); the real app on the same pipe, hidden window.
//   1. an agent reacts (the verb's own path): the pill appears live, with who and the count, no blank line, no "new line", the
//      tab's marks and the end of the conversation untouched;
//   2. a click on a pill puts the person's reaction on (marked, counted) and a click on it again takes it back;
//   3. the hover bar reacts (and marks what is given); the right-click menu reacts (and marks what is given);
//   3b. the bar's "Copiar referência" copies `obra#<seq>` and says so; "Responder" puts the box in "respondendo a" (Esc and the x
//      give up), the speech goes with `reply_to` and is drawn with its quote (a click goes to the speech, an agent's reply too);
//      `obra#<seq>` in a text is a button to that speech, here or in another channel's pane;
//   4. the person's reaction is in `channels read` of an agent;
//   5. a refusal (the 4th emoji of the person on one message) undoes the pill and shows the short notice;
//   6. a closed channel: the pills stay, as plain text, with no bar and no menu of reactions.
// Run alone: node --test test/e2e/app.channels-reactions.test.ts   (one E2E at a time: the build is remade)
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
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
import { readVerb } from '../../extensions/channels/daemon/verbs/read.ts'
import type { VerbDeps } from '../../extensions/channels/daemon/verbs/common.ts'
import type { VerbCaller } from '../../src/daemon/ext-api.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { sumReactions, USER } from '../../extensions/channels/rules.ts'
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  uiToast(): { text: string } | undefined
  panelIds(): string[]
  ext: { channels: {
    open(channelId: string, name?: string): void
    view(channelId: string): PaneSnapshot | undefined
    marks(channelId: string): { unread: number; toMe: number; seen: number; seal: boolean }
  } }
}
type UiDoc = Record<string, unknown> & { menus?: unknown }
declare const window: { __tether: Hooks; tether: { getUi(): Promise<UiDoc>; setUi(ui: UiDoc): void } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-agents/onda-3/reacoes/r2'
const SHOTS_NARROW = 'C:/atrium/.tmp/tether-efforts/m21'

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

test('channel pane: reactions (pills, click, bar, menu, refusal, closed)', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true }); mkdirSync(SHOTS_NARROW, { recursive: true })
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
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const running = async (name: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      await waitUntil(() => doorApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
      return id
    }
    const a = await running('conferente')
    const b = await running('bancada')
    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.ok((await ch.join(USER, id, a)).ok)
    assert.ok((await ch.join(USER, id, b)).ok)
    const nameA = ch.nameOf(a)
    const nameB = ch.nameOf(b)
    const m1 = await ch.say(a, id, { body: 'Terminei a revisão. Posso subir?' })
    const m2 = await ch.say(b, id, { body: 'Os testes passam: 42 de 42.' })
    const m3 = await ch.say(USER, id, { body: 'Sobe depois do almoço.' })
    assert.ok(m1.ok && m2.ok && m3.ok)
    const [s1, s2, s3] = [m1.line.seq, m2.line.seq, m3.line.seq]
    // A second channel, for an address that leads out of this one (step 3b).
    const other = await ch.create(USER, { name: 'vizinho', title: 'Vizinho' })
    assert.ok(other.ok)
    assert.ok((await ch.join(USER, other.channel.id, a)).ok)
    const there = await ch.say(a, other.channel.id, { body: 'Fala no canal vizinho.' })
    assert.ok(there.ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    const view = (): Promise<PaneSnapshot | undefined> => page.evaluate(i => window.__tether.ext.channels.view(i), id)
    const marks = (): Promise<{ unread: number; toMe: number; seen: number; seal: boolean }> => page.evaluate(i => window.__tether.ext.channels.marks(i), id)
    const waitView = async (what: string, fn: (v: PaneSnapshot) => boolean, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await view()
        if (s !== undefined && fn(s)) return
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s ? { loaded: s.loaded, last: s.last, unread: s.unread } : s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const msg = (seq: number) => pane.locator(`.ch-msg[data-seq="${seq}"]`)
    const pill = (seq: number, emoji: string) => msg(seq).locator(`.ch-pill[data-emoji="${emoji}"]`)
    /** Waits for the pill's count (0 = no pill) and, when given, its mark. */
    const pillIs = async (seq: number, emoji: string, count: number, mine?: boolean): Promise<void> => {
      await page.waitForFunction(([i, s, e, c, m]) => {
        const p = document.querySelector(`.ch-pane[data-channel="${i}"] .ch-msg[data-seq="${s}"] .ch-pill[data-emoji="${e}"]`)
        if (c === 0) return p === null
        return p !== null && p.getAttribute('data-count') === String(c) && !p.classList.contains('pend') && (m === undefined || p.classList.contains('mine') === m)
      }, [id, seq, emoji, count, mine] as const).catch(async (e: unknown) => {
        throw new Error(`pill ${emoji} on ${seq} never became ${count}/${mine}: ${(e as Error).message}\n${await msg(seq).innerHTML()}`)
      })
    }
    const personReactions = async (seq: number): Promise<string[]> =>
      (sumReactions(await ch.store.since(id, 0, 1000)).get(seq) ?? []).filter(t => t.by.some(x => x.id === USER)).map(t => t.emoji)

    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await waitView('pane loaded', v => v.loaded && v.rows.filter(r => r.kind === 'say').length === 3)
    assert.equal(await pane.locator('.ch-rx').count(), 0, 'a speech with no reaction takes no room')
    assert.equal(await pane.locator('.ch-hb').count(), 0, 'the bar is not there until the mouse is')
    const base = (await view())!
    const baseMarks = await marks()

    // ---- 1. an agent reacts: the pill comes live, nothing else moves ----
    console.log('step 1')
    assert.ok((await ch.react(b, id, { seq: s1, reaction: 'agree' })).ok)
    await pillIs(s1, '👍', 1, false)
    assert.ok((await ch.react(a, id, { seq: s3, reaction: 'question' })).ok)
    await pillIs(s3, '❓', 1, false)
    assert.match((await pill(s1, '👍').getAttribute('title'))!, new RegExp(`^${nameB}: concordo$`))
    const after = (await view())!
    assert.equal(after.rows.length, base.rows.length, 'no blank speech and no new row for a reaction')
    assert.deepEqual([after.unread, after.bar, after.last], [base.unread, base.bar, base.last], 'the "novas" count, bar and last line did not move')
    // (R5: the ❓ of an agent on her speech, seen in place, takes the "seen" mark to the reaction; nothing is lit or counted.)
    const nowMarks = await marks()
    assert.deepEqual([nowMarks.unread, nowMarks.toMe, nowMarks.seal], [baseMarks.unread, baseMarks.toMe, baseMarks.seal], 'the tab\'s marks did not move')
    assert.equal(await pane.locator('.ch-unseen').count(), 0, 'no "novas para você" separator')
    // A line right after: not a hole (no catch-up), so it is just a new line.
    assert.ok((await ch.say(a, id, { body: 'depois da reação' })).ok)
    await waitView('line after a reaction', v => v.rows.some(r => r.text === 'depois da reação'))
    assert.equal((await view())!.unread, 0)
    await page.screenshot({ path: join(SHOTS, 'guia-larga-pilulas.png') })

    // ---- 2. a click on a pill puts and takes the person's reaction ----
    console.log('step 2')
    await pill(s1, '👍').click()
    await pillIs(s1, '👍', 2, true)
    assert.deepEqual(await personReactions(s1), ['👍'])
    assert.match((await pill(s1, '👍').getAttribute('title'))!, /^Você e /)
    await pill(s1, '👍').click()
    await pillIs(s1, '👍', 1, false)
    assert.deepEqual(await personReactions(s1), [])

    // ---- 3. the hover bar and the right-click menu ----
    console.log('step 3')
    await msg(s2).hover()
    const bar = msg(s2).locator('.ch-hb')
    await bar.waitFor({ state: 'visible' })
    // The bar is the core's action bar on the speech surface: its pins are the person's, the preset gives the five reactions, Responder and Copiar link.
    const reactPin = (e: string) => bar.locator(`.ab-act[data-id="channels.react:${e}"]`)
    assert.equal(await bar.locator('.ab-act[data-id^="channels.react:"]').count(), 5, 'the five agreed reactions')
    assert.deepEqual(await bar.locator('.ab-act').evaluateAll(bs => bs.map(b => (b as HTMLElement).dataset.id)), ['channels.react:👀', 'channels.react:👍', 'channels.react:✅', 'channels.react:❌', 'channels.react:❓', 'channels.reply', 'channels.copy-ref', undefined], 'the pins of the preset, then the "⋯"')
    // What a hover shows, not what a click can reach: the bar has a real width and every pin (and the "⋯") is on screen, inside the bar.
    const geometry = async (at: Locator = bar) => at.evaluate(hb => {
      const ab = hb.querySelector<HTMLElement>('.action-bar')!
      const box = ab.getBoundingClientRect()
      const buttons = [...ab.querySelectorAll<HTMLElement>('button')].map(b => { const r = b.getBoundingClientRect(); return { id: b.dataset.id ?? 'more', hidden: b.hidden, w: r.width, h: r.height, inside: r.left >= box.left - 0.5 && r.right <= box.right + 0.5 } })
      return { hbW: hb.getBoundingClientRect().width, barW: box.width, barH: box.height, buttons, tight: ab.classList.contains('ab-tight'), spent: ab.classList.contains('ab-spent') }
    })
    const shown = await geometry()
    assert.ok(shown.hbW > 40 && shown.barW > 40 && shown.barH > 10, `the hover bar has a width: ${JSON.stringify(shown)}`)
    assert.equal(shown.buttons.length, 8, `five reactions, reply, copy link and "⋯": ${JSON.stringify(shown)}`)
    assert.ok(shown.buttons.every(b => !b.hidden && b.w > 10 && b.h > 10 && b.inside), `every pin is on screen: ${JSON.stringify(shown)}`)
    assert.equal(shown.spent, false)
    // A hand does not jump: it leaves the conversation, comes back over another speech in many small moves, then crosses to the next.
    const center = async (seq: number): Promise<{ x: number; y: number }> => { const r = (await msg(seq).boundingBox())!; return { x: r.x + r.width * 0.4, y: r.y + Math.min(r.height / 2, 30) } }
    for (const seq of [s1, s2, s3, s1]) {
      const head = (await pane.locator('.ch-head').first().boundingBox())!
      await page.mouse.move(head.x + 20, head.y + head.height / 2)
      await pane.locator('.ch-hb').waitFor({ state: 'detached' })
      const at = await center(seq)
      await page.mouse.move(at.x, at.y, { steps: 12 })
      await msg(seq).locator('.ch-hb').waitFor({ state: 'visible' })
      await page.waitForTimeout(300)
      const again = await geometry(msg(seq).locator('.ch-hb'))
      assert.ok(again.hbW > 40 && again.barW > 40 && again.buttons.length === 8 && again.buttons.every(b => !b.hidden && b.w > 10 && b.h > 10 && b.inside), `the bar after the hand came back to ${seq}: ${JSON.stringify(again)}`)
      assert.equal(await msg(seq).locator('.ch-hb').count(), 1, `the bar is on speech ${seq}`)
    }
    // The pins the person wrote on the surface (what the app keeps in settings.json) draw the same bar as the preset does.
    const written = ['channels.react:👀', 'channels.react:👍', 'channels.react:✅', 'channels.react:❌', 'channels.react:❓', 'channels.reply', 'channels.copy-ref', 'channels.pin']
    await page.evaluate(async pins => { const ui = await window.tether.getUi(); window.tether.setUi({ ...ui, menus: { version: 1, menus: { 'ext:channels:speech': { pins: pins.map(id => ({ id })) } } } }) }, written)
    for (const seq of [s2, s3]) {
      await msg(seq).hover()
      await msg(seq).locator('.ch-hb').waitFor({ state: 'visible' })
      await page.waitForTimeout(500)
      const mine = await geometry(msg(seq).locator('.ch-hb'))
      assert.ok(mine.barW > 40 && mine.buttons.length >= 8 && mine.buttons.every(b => !b.hidden && b.w > 10 && b.h > 10 && b.inside), `the bar with the pins the person wrote, on ${seq}: ${JSON.stringify(mine)}`)
    }
    await page.evaluate(async () => { const ui = await window.tether.getUi(); window.tether.setUi({ ...ui, menus: { version: 1, menus: {} } }) })
    await msg(s2).hover()
    await page.screenshot({ path: join(SHOTS, 'guia-larga-barra.png') })
    await reactPin('✅').click()
    await pillIs(s2, '✅', 1, true)
    assert.deepEqual(await personReactions(s2), ['✅'])
    await bar.locator('.ab-act[data-id="channels.react:✅"][aria-pressed="true"]').waitFor()
    await reactPin('✅').click() // again: takes it back
    await pillIs(s2, '✅', 0)
    assert.deepEqual(await personReactions(s2), [])
    assert.equal(await msg(s2).locator('.ch-rx').count(), 0, 'no reaction left: no room taken')

    await msg(s2).locator('p').click({ button: 'right' })
    const menu = page.locator('#ctx-menu')
    await menu.waitFor({ state: 'visible' })
    // The menu is the surface's: the strip of pins on top, then "Reagir ›" (the five and "Outro emoji…"), the rest in rows.
    const rootRows = (await menu.locator(':scope > li[role^="menuitem"]').allTextContents()).map(t => t.replace(/\s+/g, ' ').trim())
    assert.ok(rootRows[0]!.startsWith('Reagir'), JSON.stringify(rootRows))
    assert.ok(rootRows.includes('Responder') && rootRows.some(t => t.startsWith('Copiar link')) && rootRows.some(t => t.includes('Copiar texto')) && rootRows.some(t => t.includes('Copiar como markdown')), JSON.stringify(rootRows))
    assert.equal(await menu.locator('.ctx-strip .pin[data-id^="channels.react:"]').count(), 5, 'the five reactions are pinned in the menu\'s strip too')
    await menu.locator(':scope > li.sub', { hasText: 'Reagir' }).click()
    const reactRows = await menu.locator(':scope > li.sub > ul.submenu > li[role^="menuitem"]').allTextContents()
    assert.deepEqual(reactRows.slice(0, 5).map(t => t.replace(/\s+/g, ' ').trim()), ['👀Vi', '👍Concordo', '✅Feito', '❌Discordo', '❓Dúvida'])
    await page.screenshot({ path: join(SHOTS, 'guia-larga-menu.png') })
    await menu.locator('li[data-row-id="channels.react:❓"]').click()
    await pillIs(s2, '❓', 1, true)
    assert.deepEqual(await personReactions(s2), ['❓'])
    await msg(s2).locator('p').click({ button: 'right' })
    await menu.waitFor({ state: 'visible' })
    await menu.locator(':scope > li.sub', { hasText: 'Reagir' }).click()
    assert.equal(await menu.locator('li[aria-checked="true"]').count(), 1, 'the menu marks what is given')
    assert.match((await menu.locator('li[aria-checked="true"]').textContent())!, /Dúvida/)
    await menu.locator('li[data-row-id="channels.react:❓"]').click() // takes it back
    await pillIs(s2, '❓', 0)
    // The menu of a pill.
    await pill(s1, '👍').click({ button: 'right' })
    await menu.waitFor({ state: 'visible' })
    const pillMenu = (await menu.locator('li').allTextContents()).map(t => t.trim())
    assert.ok(pillMenu.includes('Reagir com 👍 também') && pillMenu.includes('Quem reagiu') && pillMenu.includes(nameB), JSON.stringify(pillMenu))
    await page.keyboard.press('Escape')

    // ---- 3b. the bar's "Copiar link" and "Responder"; a speech's address in a text is a link to it ----
    console.log('step 3b')
    const savedClip = await app!.evaluate(({ clipboard }) => clipboard.readText())
    try {
      await msg(s2).hover()
      const refBtn = msg(s2).locator('.ch-hb .ab-act[data-id="channels.copy-ref"]')
      await refBtn.waitFor({ state: 'visible' })
      assert.deepEqual([await refBtn.getAttribute('aria-label'), await refBtn.getAttribute('title')], ['Copiar link', `Copiar link (obra#${s2})`])
      await refBtn.click()
      await page.waitForFunction(t => window.__tether.uiToast()?.text === t, `Referência copiada: obra#${s2}`, { timeout: 5_000 })
      assert.equal(await app!.evaluate(({ clipboard }) => clipboard.readText()), `obra#${s2}`, 'the address is on the clipboard')
    } finally {
      await app!.evaluate(({ clipboard }, t) => clipboard.writeText(t), savedClip)
    }
    const replyBar = pane.locator('.ch-say .ch-reply:not(.ch-editbar)')
    const startReply = async (seq: number): Promise<void> => {
      await msg(seq).hover()
      const b = msg(seq).locator('.ch-hb .ab-act[data-id="channels.reply"]')
      await b.waitFor({ state: 'visible' })
      assert.deepEqual([await b.getAttribute('aria-label'), await b.getAttribute('title')], ['Responder', 'Responder'])
      await b.click()
      await replyBar.waitFor({ state: 'visible' })
    }
    await startReply(s1)
    assert.equal((await view())!.composer!.reply!.seq, s1)
    const replyText = await replyBar.innerText()
    assert.ok(replyText.includes(`respondendo a ${nameA}`) && replyText.includes('Terminei a revisão. Posso subir?'), replyText)
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('ch-field')), true, 'the focus goes to the box')
    await page.keyboard.press('Escape')
    await replyBar.waitFor({ state: 'hidden' })
    assert.equal((await view())!.composer!.reply, null, 'Esc gives up')
    await startReply(s1)
    await replyBar.locator('.ch-reply-x').click()
    await replyBar.waitFor({ state: 'hidden' })
    assert.equal((await view())!.composer!.reply, null, 'the x gives up')
    await startReply(s1)
    await page.keyboard.type('Pode subir.')
    await page.keyboard.press('Enter')
    await replyBar.waitFor({ state: 'hidden' })
    let answered = 0
    for (const end = Date.now() + 15_000; answered === 0; await new Promise(r => setTimeout(r, 100))) {
      const l = (await ch.store.since(id, 0, 1000)).find(x => x.kind === 'message' && x.body === 'Pode subir.')
      if (l) { assert.equal(l.replyTo, s1, 'the reply went with reply_to'); answered = l.seq }
      else assert.ok(Date.now() < end, 'timeout: the reply never reached the record')
    }
    const quote = msg(answered).locator('.ch-quote')
    await quote.waitFor({ state: 'visible' })
    const quoteText = await quote.innerText()
    assert.ok(quoteText.includes(nameA) && quoteText.includes('Terminei a revisão'), quoteText)
    await quote.click()
    await page.waitForFunction(([i, s]) => document.activeElement === document.querySelector(`.ch-pane[data-channel="${i}"] .ch-msg[data-seq="${s}"]`), [id, s1] as const)
    // An agent's reply is drawn the same way.
    const agentReply = await ch.say(a, id, { body: 'Subindo.', replyTo: answered })
    assert.ok(agentReply.ok)
    await msg(agentReply.line.seq).locator('.ch-quote').waitFor({ state: 'visible' })
    assert.ok((await msg(agentReply.line.seq).locator('.ch-quote').innerText()).includes('Pode subir.'))
    // `obra#<seq>` in a text is a button to that speech; a number past the last line, a colour and a bare "#N" stay text.
    const cited = await ch.say(b, id, { body: `Como em obra#${s2}; não obra#9999, nem a cor #123.` })
    assert.ok(cited.ok)
    const refs = msg(cited.line.seq).locator('.ch-speechref')
    await refs.first().waitFor()
    assert.equal(await refs.count(), 1)
    assert.equal(await refs.first().innerText(), `obra#${s2}`)
    await refs.first().click()
    await page.waitForFunction(([i, s]) => document.activeElement === document.querySelector(`.ch-pane[data-channel="${i}"] .ch-msg[data-seq="${s}"]`), [id, s2] as const)
    // Another channel's speech (the channel the app knew from the start): its pane comes forward on that speech.
    const far = await ch.say(b, id, { body: `Lá em vizinho#${there.line.seq}.` })
    assert.ok(far.ok)
    const farRef = msg(far.line.seq).locator('.ch-speechref')
    await farRef.waitFor()
    await farRef.click()
    const otherPane = page.locator(`.ch-pane[data-channel="${other.channel.id}"]`)
    await otherPane.waitFor({ state: 'visible' })
    await page.waitForFunction(([i, s]) => document.activeElement === document.querySelector(`.ch-pane[data-channel="${i}"] .ch-msg[data-seq="${s}"]`), [other.channel.id, there.line.seq] as const)
    await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [id, 'obra'] as const)
    await pane.waitFor({ state: 'visible' })

    // ---- 4. the person's reaction is what an agent reads ----
    console.log('step 4')
    await pill(s1, '👍').click()
    await pillIs(s1, '👍', 2, true)
    const deps = { api: undefined, channels: ch } as unknown as VerbDeps
    const read = await readVerb.run(deps, { slotId: b } as unknown as VerbCaller, { canal: 'obra', limit: 20 })
    assert.match(read.text, new RegExp(`${s1} ${nameA}: Terminei a revisão\\. Posso subir\\?  \\[👍 ${nameB}, ${ch.nameOf(USER)}\\]`), read.text)

    // ---- 5. a refusal: a 4th emoji of hers on one message ----
    console.log('step 5')
    for (const e of ['✅', '🎉']) assert.ok((await ch.react(USER, id, { seq: s1, reaction: e })).ok)
    await pillIs(s1, '🎉', 1, true)
    await msg(s1).hover()
    await msg(s1).locator('.ch-hb .ab-act[data-id="channels.react:❌"]').click()
    await page.waitForFunction(() => window.__tether.uiToast()?.text !== undefined, undefined, { timeout: 5_000 })
    assert.equal((await page.evaluate(() => window.__tether.uiToast()))?.text, 'Você já tem 3 reações nesta fala: tire uma para pôr outra.')
    await pillIs(s1, '❌', 0)
    assert.deepEqual((await personReactions(s1)).sort(), ['✅', '👍', '🎉'].sort(), 'nothing of the refused one was written')
    await page.screenshot({ path: join(SHOTS, 'guia-larga-recusa.png') })

    // ---- the narrow composition ----
    await pane.evaluate(e => { e.style.width = '340px'; e.style.maxWidth = '340px' })
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('narrow'), id)
    await pane.screenshot({ path: join(SHOTS, 'guia-estreita.png') })
    // The narrow composition changes the layout, never the information or the actions (the pane is one piece, wide or narrow).
    await pane.evaluate(e => { e.style.width = '380px'; e.style.maxWidth = '380px' })
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('narrow'), id)
    assert.match((await pane.locator('.ch-sub').innerText()).trim(), /\d+ membros? · dono/, 'the count and the owner stay in the header')
    assert.equal(await pane.locator('.ch-sub').isVisible(), true)
    assert.equal(await pane.locator('.ch-bar [data-id="channels.to-end"]').isVisible(), true, '"Ir para o fim" stays, as an icon')
    assert.ok(((await pane.locator('.ch-bar [data-id="channels.to-end"]').getAttribute('title')) ?? '') !== '', 'with a hint')
    await page.mouse.move(0, 0)
    assert.equal(await msg(s2).locator('.ch-msg-more').isVisible(), true, 'the "⋯" is there without the mouse')
    await msg(s2).locator('.ch-msg-more').click()
    await menu.waitFor({ state: 'visible' })
    const narrowRows = (await menu.locator('li[role^="menuitem"]').allTextContents()).map(t => t.trim())
    assert.ok(narrowRows.some(t => t.startsWith('Responder')), `Responder in the "⋯": ${narrowRows.join(' | ')}`)
    assert.ok(narrowRows.some(t => t.startsWith('Copiar link')), 'Copiar link in the "⋯"')
    await pane.screenshot({ path: join(SHOTS_NARROW, 'canal-380.png') })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    // With a mouse the compact bar still comes on hover.
    await msg(s2).hover()
    await msg(s2).locator('.ch-hb').waitFor({ state: 'visible' })
    await page.waitForTimeout(300)
    const compact = await geometry(msg(s2).locator('.ch-hb'))
    assert.ok(compact.barW > 40 && compact.buttons.filter(b => b.id !== 'more').length === 7 && compact.buttons.filter(b => b.id !== 'more').every(b => !b.hidden && b.w > 10 && b.h > 10), `the compact bar on hover has its pins: ${JSON.stringify(compact)}`)
    const moreOk = async (at: Locator, label: string) => {
      const m = at.locator('.ab-more').first()
      const box = await m.boundingBox()
      assert.ok(box && box.width > 10 && box.height > 10, `the bar's "⋯" has size ${label}: ${JSON.stringify(box)}`)
      await m.click()
      await menu.waitFor({ state: 'visible' })
      const rows = (await menu.locator('li[role^="menuitem"]').allTextContents()).map(t => t.trim())
      assert.ok(rows.some(t => t.startsWith('Reagir')), `Reagir in the bar's "⋯" ${label}: ${rows.join(' | ')}`)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
    }
    await moreOk(msg(s2).locator('.ch-hb'), 'compact')
    await pane.evaluate(e => { e.style.width = '900px'; e.style.maxWidth = '900px' })
    await page.waitForFunction(i => !document.querySelector(`.ch-pane[data-channel="${i}"]`)?.classList.contains('narrow'), id)
    await msg(s2).hover()
    await moreOk(msg(s2).locator('.ch-hb'), 'wide')
    await pane.screenshot({ path: join(SHOTS_NARROW, 'canal-900.png') })
    await pane.evaluate(e => { e.style.width = ''; e.style.maxWidth = '' })

    // ---- 6. closed: the pills stay, read only ----
    console.log('step 6')
    assert.ok((await ch.close(USER, id)).ok)
    await waitView('closed', v => v.closed)
    await page.waitForFunction(i => document.querySelector(`.ch-pane[data-channel="${i}"] .ch-pill.ro`) !== null, id)
    assert.equal(await pane.locator('button.ch-pill').count(), 0, 'no button on a pill of a closed channel')
    assert.ok(await pane.locator('.ch-pill.ro').count() >= 3)
    assert.equal(await pane.locator('.ch-pill.ro[data-emoji="👍"]').first().getAttribute('data-count'), '2')
    await msg(s1).hover()
    assert.equal(await msg(s1).locator('.ch-hb').isVisible().catch(() => false), false, 'no bar')
    await msg(s1).locator('p').click({ button: 'right' })
    await menu.waitFor({ state: 'visible' })
    const closedLabels = (await menu.locator('li[role^="menuitem"]').allTextContents()).map(t => t.trim())
    assert.deepEqual(closedLabels.map(t => t.replace(/\s.*$/, '')).filter(t => t !== 'Ações'), ['Copiar', 'Copiar', 'Copiar'], 'only copy is left (the menu\'s own "Ações rápidas…" aside)')
    await page.keyboard.press('Escape')
    const before = (await ch.store.lastSeq(id))
    const refused = await ch.react(USER, id, { seq: s1, reaction: 'seen' })
    assert.deepEqual([refused.ok, !refused.ok && refused.error], [false, 'closed'])
    assert.equal(await ch.store.lastSeq(id), before, 'nothing written')
    await page.screenshot({ path: join(SHOTS, 'guia-encerrada.png') })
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
