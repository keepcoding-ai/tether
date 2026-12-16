// E2E of the scroll of an issue's channel across a drawer: the issue's tab turned to its channel, read at the end or in the middle,
// keeps where it was when a drawer opens over it (F3, `drawer.toggle.3`) and closes again. At the end it stays at the end; in the
// middle the same speech is back at the same place. The channel's own tab is measured by the same path as the reference.
//
// A tetherd in this process on a private home and pipe, with the real for-agents, channels and issues daemon sides, a fake `claude`
// agent (no LLM), hidden window. Nothing touches the person's tether. The temporary home is left where it is (named at the end).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-channel-scroll.test.ts   (the build is made here)
// SHOTS=<dir> + SHOT=<name> saves a capture of the issue's tab after the drawer opened and closed over its end.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
import { USER } from '../../extensions/channels/rules.ts'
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
import { tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: { __tether: any; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const SPEECHES = 80
type Scroll = { top: number; client: number; height: number; stick: boolean }

test('an issue\'s channel keeps its scroll when a drawer opens and closes over it', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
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
    const made = await ch.create(USER, { name: 'rolagem' })
    assert.ok(made.ok)
    const room = made.channel.id
    assert.ok((await ch.join(USER, room, god)).ok)
    for (let i = 1; i <= SPEECHES; i++) assert.ok((await ch.say(USER, room, { body: `fala ${i}: uma linha para encher o canal e ter o que rolar` })).ok)

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    delete env.NODE_TEST_CONTEXT
    const errors: string[] = []
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 90_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), god)

    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(100) }
    }
    const req = async (name: string, args: unknown): Promise<any> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined || r.result?.error !== undefined) throw new Error(`issues ${name}: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result
    }
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const frame = (): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const drawerOpen = (): Promise<boolean> => page.evaluate(() => /^drawer/.test(window.__tether.activeDesk()))
    const f3 = async (open: boolean): Promise<void> => {
      await page.evaluate(() => window.__tether.runCommand('drawer.toggle.3'))
      await until(async () => (await drawerOpen()) === open, 5_000, `the drawer to be ${open ? 'open' : 'closed'}`)
      await sleep(300)
    }

    /** The scroll of the channel inside `scope` (`msgs` is its scroller) and the speech at its top, with its distance under it. */
    type At = Scroll & { seq?: string; off?: number }
    const measure = async (msgs: Locator, snap: () => Promise<Scroll>): Promise<At> => {
      const s = await snap()
      const a = await msgs.evaluate((m: any) => {
        const top = m.getBoundingClientRect().top
        for (const k of m.children) { const r = k.getBoundingClientRect(); if (k.dataset.seq !== undefined && r.bottom > top) return { seq: k.dataset.seq as string, off: Math.round(r.top - top) } }
        return {}
      })
      return { ...s, ...a }
    }
    const fmt = (a: At): string => `top=${a.top} client=${a.client} height=${a.height} stick=${a.stick} fala=${a.seq ?? '-'}@${a.off ?? '-'}`
    /** Before, with the drawer open, after it closes, a frame later. */
    const across = async (label: string, msgs: Locator, snap: () => Promise<Scroll>): Promise<At[]> => {
      const out: At[] = [await measure(msgs, snap)]
      await f3(true)
      out.push(await measure(msgs, snap))
      await f3(false)
      out.push(await measure(msgs, snap))
      await frame(); await sleep(200)
      out.push(await measure(msgs, snap))
      console.log(`[${label}]\n  antes:   ${fmt(out[0]!)}\n  aberta:  ${fmt(out[1]!)}\n  fechada: ${fmt(out[2]!)}\n  quadro:  ${fmt(out[3]!)}`)
      return out
    }
    const toEnd = (msgs: Locator): Promise<void> => msgs.evaluate((m: any) => { m.scrollTop = m.scrollHeight })
    /** Puts the speech `seq` at the top of the view, a little under it. */
    const toSpeech = (msgs: Locator, seq: string): Promise<void> => msgs.evaluate((m: any, s: string) => {
      const k = m.querySelector(`[data-seq="${s}"]`)
      m.scrollTop += k.getBoundingClientRect().top - m.getBoundingClientRect().top - 12
    }, seq)
    const midSeq = (msgs: Locator): Promise<string> => msgs.evaluate((m: any) => {
      const rows = [...m.children].filter((k: any) => k.dataset.seq !== undefined)
      return rows[Math.floor(rows.length / 2)].dataset.seq as string
    })
    const check = (label: string, r: At[], end: boolean): void => {
      const [before, , , after] = r as [At, At, At, At]
      if (end) {
        assert.ok(after.height - after.top - after.client <= 2, `${label}: back at the end (${fmt(after)})`)
        assert.equal(after.stick, true, `${label}: still following the end`)
      } else {
        assert.equal(after.seq, before.seq, `${label}: the same speech at the top`)
        assert.ok(Math.abs((after.off ?? 0) - (before.off ?? 0)) <= 2, `${label}: at the same place (${before.off} → ${after.off})`)
        assert.equal(after.stick, false, `${label}: not taken to the end`)
      }
    }

    // ---- the issue's tab, turned to its channel ---------------------------------------------------------------------------------------
    const created = await req('create', { title: 'Rolagem do canal', owner: god, channel: room })
    const SEL = created?.issue ?? created?.summary?.id ?? created?.data?.issue ?? created?.data?.summary?.id ?? created?.id
    assert.ok(SEL, `the issue was created: ${JSON.stringify(created).slice(0, 300)}`)
    await follow(`tether://issue/${SEL}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), SEL)
    const pane = page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: 'Rolagem do canal' }) }).first()
    await pane.locator('.is-head').waitFor()
    await pane.locator('.is-flip-b[data-flip="channel"]').click()
    await until(async () => (await page.evaluate(i => window.__tether.ext.issues.issue(i), SEL))?.flip?.view === 'channel', 10_000, 'the channel\'s view')
    const imsgs = pane.locator('.is-chost .ch-msgs')
    await until(async () => (await imsgs.evaluate((m: any) => m.querySelectorAll('[data-seq]').length)) >= 20, 10_000, 'the speeches in the issue')
    const isnap = (): Promise<Scroll> => page.evaluate(c => window.__tether.ext.channels.embedView(c).scroll, room)
    await imsgs.click({ position: { x: 40, y: 40 } }) // the person's hand in the conversation, as when she scrolls it
    await toEnd(imsgs); await sleep(400)
    const iEnd = await across('issue, no fim', imsgs, isnap)
    if (process.env.SHOTS && process.env.SHOT) { mkdirSync(process.env.SHOTS, { recursive: true }); await page.screenshot({ path: join(process.env.SHOTS, `${process.env.SHOT}.png`) }) }
    await toEnd(imsgs); await sleep(300)
    await toSpeech(imsgs, await midSeq(imsgs)); await sleep(400)
    const iMid = await across('issue, no meio', imsgs, isnap)

    // ---- the channel's own tab, the same path ---------------------------------------------------------------------------------------
    await page.evaluate(c => window.__tether.ext.channels.open(c), room)
    await until(async () => (await page.evaluate(c => window.__tether.ext.channels.view(c)?.scroll?.client ?? 0, room)) > 0, 10_000, 'the channel\'s tab')
    const tmsgs = page.locator('.dv-content-container .ch-msgs:visible').filter({ hasNot: page.locator('xpath=ancestor::*[contains(@class,"is-chost")]') }).first()
    const tsnap = (): Promise<Scroll> => page.evaluate(c => window.__tether.ext.channels.view(c).scroll, room)
    await toEnd(tmsgs); await sleep(400)
    const tEnd = await across('guia do canal, no fim', tmsgs, tsnap)
    await toSpeech(tmsgs, await midSeq(tmsgs)); await sleep(400)
    const tMid = await across('guia do canal, no meio', tmsgs, tsnap)

    check('guia do canal, no fim', tEnd, true)
    check('guia do canal, no meio', tMid, false)
    check('issue, no fim', iEnd, true)
    check('issue, no meio', iMid, false)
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
    console.log(`casa de teste deixada em ${home} (o agente não apaga arquivos)`)
  }
})
