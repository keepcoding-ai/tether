// E2E of "agents move": a tetherd in this process on a private home and pipe (for-agents and channels daemon sides, one fake
// agent, plain shells, no LLM) and the real app, hidden window. The owner of desks A, B and S moves panes to B while the person
// types in a shell of B:
//   a. a note with text just typed and a running shell (same pid); b. a hibernated shell and one asleep with its desk S;
//   c. the note in the shell's own pad goes along (by its own id it is refused); d. a note of A's desk pad goes to B's;
//   e. the person's desk, active pane and keyboard never change. Then: waking B (awake), and hibernating and waking B, wake
//   neither sleeper (the live shell is the control: it sleeps and wakes); and the app opened again keeps it all.
// Run alone (the build is remade). TETHER_E2E_KEEP_HOME=1 keeps the temp home.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { noteUrl } from '../../app/shared/tether-url.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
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
import { removeHome, sleep, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  activeId(): string | undefined
  activate(id: string): void
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  renameDesk(id: string, name: string): void
  deskOf(id: string): string | undefined
  openNote(path: string): Promise<void>
  notes(): { id: string; path: string; text: string }[]
  padFrames(): { pad: string; desk?: string; panes: string[] }[]
  layout(): { asleepPanes?: string[]; deskSleptPanes?: string[]; desks: { id: string; asleep?: boolean }[]; sidebars: { pads: Record<string, unknown> } }
}
declare const window: { __tether: Hooks }
declare const document: { activeElement: { closest(s: string): { getAttribute(n: string): string | null } | null } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const PANEL_PAD = 'frame-pads.panel'
const DESK_PAD = 'frame-pads.desk'

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' })
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('agents move: panes change desks, what sleeps keeps sleeping and the person sees nothing move', { timeout: 420_000 }, async () => {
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
  ]
  const host = new DaemonExtensionHost({ home, log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, panelHost: false, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const A = await page.evaluate(() => window.__tether.activeDesk())
    const B = await page.evaluate(a => window.__tether.createDesk('after', a), A)
    const S = await page.evaluate(b => window.__tether.createDesk('after', b), B)
    for (const [d, n] of [[A, 'MA'], [B, 'MB'], [S, 'MS']] as const) await page.evaluate(([d, n]) => window.__tether.renameDesk(d, n), [d, n] as const)
    const show = async (desk: string): Promise<void> => {
      await page.evaluate(d => window.__tether.switchDesk(d), desk)
      await page.waitForFunction(d => window.__tether.activeDesk() === d, desk)
    }
    await show(A)
    await waitUntil(() => api.desks.map()?.desks.some(d => d.id === S && d.name === 'MS') === true, 20_000, 'the desks in the map')
    const create = async (kind: 'claude' | 'shell', name: string, desk: string): Promise<string> => {
      const id = (await api.slots.create({ kind, cwd: home, name, desk })).slotId
      await waitUntil(() => api.slots.get(id)?.status === 'running', 30_000, `${name} running`)
      await page.waitForFunction(([id, d]) => window.__tether.deskOf(id) === d, [id, desk] as const)
      return id
    }
    const owner = await create('claude', 'dona', A)
    const live = await create('shell', 'viva', A)
    const alone = await create('shell', 'sozinha', A)
    const withDesk = await create('shell', 'com-mesa', S)
    const person = await create('shell', 'pessoa', B)
    for (const d of [A, B, S]) await api.objects.set('desk', d, 'owner', { owner, since: new Date().toISOString(), givenBy: 'user' })
    const inMap = (id: string, desk: string): Promise<void> =>
      waitUntil(() => api.desks.deskOf(id)?.id === desk, 20_000, `${id} in ${desk} in the map`)
    const verb = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const r = await door.verbs.run(door.verbs.find('agents', name)!, { slotId: owner, state: api.slots.get(owner)!, via: 'mcp', proven: true }, args)
      console.log(`${name} ${JSON.stringify(args)}: ${r.text}`)
      return r.data as Record<string, unknown>
    }

    // ---- the scene: a note in A, one in the live shell's pad, one in A's desk pad ----
    const files = ['nota', 'da-guia', 'da-mesa'].map(n => { const f = join(home, `${n}.md`); writeFileSync(f, `${n}\n`); return f }) as [string, string, string]
    const noteOf = async (file: string): Promise<string> => {
      const name = file.split(/[\\/]/).at(-1)!
      await page.waitForFunction(n => window.__tether.notes().some(x => x.path.endsWith(n) && x.text !== ''), name)
      return page.evaluate(n => window.__tether.notes().find(x => x.path.endsWith(n))!.id, name)
    }
    const follow = (url: string) => app!.evaluate(({ app }, url) => { app.emit('second-instance', {}, [process.execPath, url], process.cwd()) }, url)
    const padOf = (id: string) => page.evaluate(id => window.__tether.padFrames().find(p => p.panes.includes(id)), id)
    await page.evaluate(p => window.__tether.openNote(p), files[0])
    const note = await noteOf(files[0])
    await follow(noteUrl(files[1], { scope: 'panel', slot: live }))
    const guideNote = await noteOf(files[1])
    assert.equal((await padOf(guideNote))?.pad, PANEL_PAD)
    await follow(noteUrl(files[2], { scope: 'desk', slot: live }))
    const deskNote = await noteOf(files[2])
    assert.deepEqual([(await padOf(deskNote))?.pad, (await padOf(deskNote))?.desk], [DESK_PAD, A])
    for (const id of [note, guideNote, deskNote, live, alone]) await inMap(id, A)
    await inMap(withDesk, S)

    // ---- the sleepers ----
    const stopped = (id: string): boolean => { const s = api.slots.get(id); return s?.want === 'asleep' && s.pid === undefined && !['running', 'starting', 'queued'].includes(s.status) }
    assert.equal((await verb('hibernate', { guia: alone })).state, 'asleep')
    assert.equal((await verb('hibernate', { desk: S })).state, 'asleep')
    await waitUntil(() => stopped(alone) && stopped(withDesk), 20_000, 'both asleep')
    const layout = () => page.evaluate(() => window.__tether.layout())
    assert.ok((await layout()).deskSleptPanes?.includes(withDesk), 'it slept with its desk')
    const from = logs.length
    const stillAsleep = async (when: string): Promise<void> => {
      await sleep(1500) // room for a late start
      assert.ok(stopped(alone) && stopped(withDesk), `${when}: no process`)
      const l = await layout()
      for (const id of [alone, withDesk]) assert.ok(l.asleepPanes?.includes(id) && !l.deskSleptPanes?.includes(id), `${when}: hibernated on its own`)
      assert.deepEqual(logs.slice(from).filter(m => [alone, withDesk].some(id => m.includes(`slot ${id}: `) || m.includes(`guia suspensa ${id}`)) && /spawned pid|relaunching|retomada/.test(m)), [], when)
    }

    // ---- the person types in B; the owner moves everything there ----
    await page.locator(`[data-note-id="${note}"] .monaco-editor`).first().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('texto novo')
    await show(B)
    await page.locator(`.panel[data-slot-id="${person}"] .panel-term`).click()
    const view = () => page.evaluate(() => [window.__tether.activeDesk(), window.__tether.activeId(), document.activeElement?.closest('.panel')?.getAttribute('data-slot-id')])
    const seen = await view()
    assert.deepEqual(seen, [B, person, person])
    const move = async (guia: string, desk = 'MB'): Promise<Record<string, unknown>> => {
      const data = await verb('move', { guia, desk })
      await page.waitForTimeout(200)
      assert.deepEqual(await view(), seen, `moving ${guia}: the desk, the pane and the keyboard stay`)
      assert.equal(await page.locator('dialog[open]').count(), 0, 'no dialog')
      return data
    }
    const pid = api.slots.get(live)!.pid
    assert.ok(pid)
    assert.equal((await move(guideNote)).error, 'in-pad')
    assert.equal((await move(live, 'MS')).error, 'desk-asleep')
    assert.deepEqual(await move(note), { desk: B, already: false })
    assert.equal(readFileSync(files[0], 'utf8').replaceAll('\r\n', '\n').trimEnd(), 'nota\ntexto novo', 'on disk when the verb answers')
    for (const id of [live, alone, withDesk]) assert.deepEqual(await move(id, B), { desk: B, already: false })
    assert.deepEqual(await move(deskNote), { desk: B, already: false })
    const placed = async (): Promise<void> => {
      await page.waitForFunction(([ids, b]) => ids.every(id => window.__tether.deskOf(id) === b), [[note, live, alone, withDesk], B] as const)
      assert.deepEqual([(await padOf(deskNote))?.pad, (await padOf(deskNote))?.desk], [DESK_PAD, B], "the desk pad's note is in B's desk pad")
      assert.equal((await padOf(guideNote))?.pad, PANEL_PAD)
      assert.ok(JSON.stringify((await layout()).sidebars.pads[`${PANEL_PAD}@${live}`] ?? null).includes(guideNote), "the guide's note is still in its pad")
    }
    await placed()
    assert.equal(api.slots.get(live)!.pid, pid, 'the running shell kept its process')
    for (const id of [note, guideNote, deskNote, live, alone, withDesk]) await inMap(id, B) // the pad of the live shell is B's now
    assert.equal((await layout()).desks.find(d => d.id === S)?.asleep, true, 'the desk left behind still sleeps')
    assert.deepEqual(await move(live), { desk: B, already: true })
    await stillAsleep('after the moves')

    // ---- waking the destination, awake; then hibernated and woken ----
    assert.deepEqual((await verb('wake', { desk: B })).woke, [])
    await stillAsleep('after waking the awake desk')
    await show(A)
    assert.equal((await verb('hibernate', { desk: B })).state, 'asleep')
    await waitUntil(() => stopped(live), 20_000, 'the live shell sleeps with B')
    await waitUntil(() => api.desks.map()?.desks.find(d => d.id === B)?.asleep === true, 20_000, 'B asleep in the map')
    const woke = (await verb('wake', { desk: B })).woke as string[]
    assert.ok(woke.includes(live) && !woke.includes(alone) && !woke.includes(withDesk), JSON.stringify(woke))
    await waitUntil(() => api.slots.get(live)?.status === 'running', 30_000, 'the live shell woke (the control)')
    await stillAsleep('after hibernating and waking the desk')

    // ---- the app opened again ----
    await sleep(1000) // the debounced save
    await killElectron(app, root)
    app = undefined
    ;({ app, page } = await launch(home, pipe))
    await placed()
    assert.match((await page.evaluate(id => window.__tether.notes().find(n => n.id === id)?.text, note)) ?? '', /texto novo/)
    await stillAsleep('after the app opened again')
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    if (process.env.TETHER_E2E_KEEP_HOME) console.log(`kept: ${home}`)
    else await removeHome(home)
  }
})
