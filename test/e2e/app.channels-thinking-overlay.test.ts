// E2E of the strip of who is at work, between the conversation and the box (extensions/channels, the channel's pane and the chat mode
// of an agent). A PRIVATE tetherd in this process (own home and pipe, the extensions on as the app has them), fake `claude`s
// (test/fixtures/channels/working-claude.cjs, no LLM) and the real app on the same pipe in a hidden window.
//   1. the strip is 30px high with and without agents at work: the last speech, the list, its scroll and the foot never move;
//   2. nothing covers the last speech or the strip, and nothing goes away with the mouse over it;
//   3. a click on the stop of an agent reaches the engine of that agent alone (the daemon's own path, down to the Esc in its
//      terminal) and the other goes on working; the general stop reaches everybody;
//   4. a narrow pane keeps one line: the words go first, then "+N" with the names in its tip; the general stop stays;
//   5. the chat mode has the same strip, with one stop.
// Photos: TETHER_STRIP_SHOTS (default C:/atrium/.tmp/issue-87/fotos).
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/app.channels-thinking-overlay.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { hueOf } from '../../app/shared/agent-hue.ts'
import { channelsReady } from '../../extensions/channels/daemon.ts'
import { USER } from '../../extensions/channels/rules.ts'
import type { PaneSnapshot } from '../../extensions/channels/renderer/channel-pane.ts'
import { encodeProjectDir } from '../../src/agents/claude-like.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: {
  __tether: {
    openSlot(id: string): Promise<void>
    runCommand(id: string): unknown
    ext: { channels: { open(channelId: string, name?: string): void; view(channelId: string): PaneSnapshot | undefined } }
  }
  innerWidth: number
  innerHeight: number
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const FAKE = resolve(import.meta.dirname, '../fixtures/channels/working-claude.cjs')
const SHOTS = process.env.TETHER_STRIP_SHOTS ?? 'C:/atrium/.tmp/issue-87/fotos'
const OFF = ['web-bridge', 'browser']
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function until<T>(f: () => T | Promise<T>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await sleep(100)
  }
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ELECTRON_|CLAUDE|TETHER_|WORKFAKE)/i.test(k)) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('the strip of who is at work: its place is always kept, and each stop reaches whom it says', { timeout: 540_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'ignore' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })

  const home = tempHome()
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const shim = join(home, 'shim')
  const cfg = join(home, 'claude-cfg')
  const work = join(home, 'obra')
  const turns = join(home, 'turns')
  const projects = join(cfg, 'projects', encodeProjectDir(work))
  const logs: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let procHost: ProcHost | undefined
  let door: DoorHost | undefined
  let cli: DaemonClient | undefined
  let app: ElectronApplication | undefined
  try {
    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    for (const d of [shim, work, turns, projects, procHome]) mkdirSync(d, { recursive: true })
    if (process.platform === 'win32') writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${FAKE}" %*\r\n`)
    else writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
    const pathKey = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
    saved[pathKey] = process.env[pathKey]
    process.env[pathKey] = `${shim}${process.platform === 'win32' ? ';' : ':'}${process.env[pathKey] ?? ''}`
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: cfg, WORKFAKE_DIR: turns })
    procHost = new ProcHost({ home: procHome, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    door = new DoorHost({ log: m => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: m => logs.push(m), door, disabled: OFF })
    extHost.activate()
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, door, log: m => logs.push(m), panelHost: false,
      transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, connectProcHost: () => HostClient.open(hostPipe, 5_000, { home: procHome }),
    })
    extHost.emitStarted()
    cli = await DaemonClient.open(pipe, 'cli', { home })
    const c = cli
    const slotOf = async (id: string) => ((await c.request({ t: 'list' })).slots ?? []).find(x => x.slotId === id)
    let n = 0
    const agent = async (name: string): Promise<string> => {
      const session = `0d1ec7a0-0000-4000-8000-0000000008${String(++n).padStart(2, '0')}`
      const at = new Date().toISOString()
      const said = (role: 'user' | 'assistant', k: number, text: string): string =>
        JSON.stringify({ type: role, uuid: `${role}-${n}-${k}`, timestamp: at, message: { role, content: role === 'user' ? text : [{ type: 'text', text }] } })
      writeFileSync(join(projects, `${session}.jsonl`), [
        ...Array.from({ length: 8 }, (_, k) => [said('user', k, `roda os testes da área ${k + 1} e me diz o que falhou`), said('assistant', k, `Os 12 unitários da área ${k + 1} passaram.`)]).flat(),
        said('user', 8, 'agora os de ponta a ponta'),
        said('assistant', 8, 'Vou rodar um por vez e conto o que cada um disse. Esta é a última mensagem, junto da faixa.'),
      ].join('\n') + '\n')
      process.env.WORKFAKE_SESSION = session
      const id = (await c.request({ t: 'create', kind: 'claude', cwd: work, name, start: true })).slot!.slotId
      await until(async () => { const s = await slotOf(id); return s?.status === 'running' && s.binding?.sessionId === session }, 45_000, `${name} running\n${logs.slice(-30).join('\n')}`)
      return id
    }
    const god = await agent('tether-god')
    const alfa = await agent('alfa')
    const beta = await agent('beta')
    const solo = await agent('gama')

    const ch = await channelsReady()!
    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    assert.ok((await ch.join(USER, id, god)).ok)
    for (let i = 1; i <= 24; i++) assert.ok((await ch.say(god, id, { body: `Mensagem ${i}: texto para a lista passar da altura do painel.` })).ok)
    for (const m of [alfa, beta]) assert.ok((await ch.join(USER, id, m)).ok)
    assert.ok((await ch.say(god, id, { body: 'Última mensagem: fica inteira à vista, junto da faixa.' })).ok)

    const busy = async (slot: string): Promise<boolean> => (await slotOf(slot))?.turn === 'busy'
    const start = async (...ids: string[]): Promise<void> => {
      for (const s of ids) writeFileSync(join(turns, `${s}.work`), '')
      for (const s of ids) await until(() => busy(s), 15_000, `the turn of ${s}`)
    }
    const escs = (slot: string): number => existsSync(join(turns, `${slot}.esc`)) ? readFileSync(join(turns, `${slot}.esc`), 'utf8').trim().split('\n').length : 0

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const size = async (w: number, h: number): Promise<void> => {
      // The window may still be taking the app's own size, and the page hears of a new one later: asked until the page has it,
      // twice in a row (what is measured before that would be the old window's).
      let seen: number[] = []
      for (let held = 0, i = 0; held < 2; i++) {
        assert.ok(i < 60, `the page is ${seen.join('x')}, the window was asked to be ${w}x${h}`)
        await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { const b = BrowserWindow.getAllWindows()[0]!; b.unmaximize(); b.setMinimumSize(1, 1); b.setSize(ww!, hh!) }, [w, h])
        await sleep(250)
        seen = await page.evaluate(() => [window.innerWidth, window.innerHeight])
        held = Math.abs(seen[0]! - w) <= 20 && seen[1]! <= h + 4 && seen[1]! > h - 60 ? held + 1 : 0
      }
    }
    await size(1300, 800)
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.open === 'function')
    // Who is at work is read from the desks' tree: every agent has its pane on the desk.
    for (const s of [god, alfa, beta, solo]) {
      // openSlot does nothing while the app does not know the slot yet (it is still starting): asked again until the tab is there.
      await until(async () => {
        await page.evaluate(x => window.__tether.openSlot(x), s)
        await sleep(200)
        return await page.locator(`.tether-tab[data-slot="${s}"]`).isVisible()
      }, 20_000, `the tab of ${s}`)
    }
    await page.evaluate(([i, name]) => window.__tether.ext.channels.open(i!, name), [id, 'obra'] as const)
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.enabled === true, id)
    // The hidden window paints in bursts, and a shot of it hangs while something animates for ever.
    await page.addStyleTag({ content: '.ch-thinking-dots { animation: none !important; }' })

    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    const strip = pane.locator('.ch-thinking')
    const chip = (slot: string): Locator => strip.locator(`.ch-work[data-agent="${slot}"]`)
    const shot = async (of: Locator, name: string): Promise<void> => {
      await sleep(400)
      for (let i = 0; ; i++) {
        try { await page.screenshot({ path: join(SHOTS, name), clip: (await of.boundingBox())!, timeout: 8000 }); return } catch (e) { if (i >= 2) throw e; await sleep(300) }
      }
    }
    // A real click of the mouse on what is on top there. Locator.click waits for painted frames, which a hidden window may not give.
    const press = async (of: Locator): Promise<void> => {
      await of.waitFor()
      const b = (await of.boundingBox())!
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
      assert.equal(await of.evaluate((e, [px, py]) => e.contains(document.elementFromPoint(px!, py!)), [x, y]), true, 'nothing covers what is clicked')
      await page.mouse.click(x, y)
    }
    interface Place { winH: number; lastTop: number; lastBottom: number; scrollTop: number; scrollHeight: number; msgsH: number; footH: number; stripTop: number; stripH: number; boxTop: number }
    const measure = (of: Locator): Promise<Place> => of.evaluate(p => {
      const box = (s: string): DOMRect => p.querySelector(s)!.getBoundingClientRect()
      const m = p.querySelector('.ch-msgs') as HTMLElement
      const last = [...m.querySelectorAll('.ch-msg')].pop()!.getBoundingClientRect()
      return { winH: window.innerHeight, lastTop: last.top, lastBottom: last.bottom, scrollTop: m.scrollTop, scrollHeight: m.scrollHeight, msgsH: m.getBoundingClientRect().height, footH: box('.ch-foot').height, stripTop: box('.ch-thinking').top, stripH: box('.ch-thinking').height, boxTop: box('.ch-say').top }
    })
    const apart = (p: Place, why: string): void => {
      assert.equal(p.stripH, 30, `${why}: 30px`)
      assert.ok(p.lastBottom <= p.stripTop + 0.5, `${why}: the last speech ends (${p.lastBottom}) before the strip (${p.stripTop})`)
      assert.ok(p.stripTop + p.stripH <= p.boxTop + 0.5, `${why}: the strip ends before the box`)
    }

    // ---- 1. nobody, one, two, three: nothing moves ----
    await pane.locator('.ch-msg', { hasText: 'Última mensagem' }).waitFor()
    await sleep(600)
    // The app may still give the window its own size after the first ask: the baseline is taken in the size asked.
    await size(1300, 800)
    await sleep(600)
    const empty = await measure(pane)
    apart(empty, 'empty')
    assert.ok(empty.scrollHeight > empty.msgsH, 'the list scrolls')
    assert.ok(empty.scrollTop + empty.msgsH >= empty.scrollHeight - 1, 'at the end')
    assert.equal(await strip.evaluate(e => e.childElementCount), 0)
    await shot(pane, '3-canal-sem-ninguem.png')

    await start(god)
    await chip(god).waitFor()
    assert.deepEqual(await measure(pane), empty, 'nothing moved when one started')
    assert.equal(await chip(god).innerText(), 'tether-god está pensando…')
    assert.equal(await chip(god).locator('.ch-stop').getAttribute('title'), 'Interromper tether-god')
    assert.equal(await strip.locator('.ch-stop.all').count(), 0, 'one at work: no general stop')
    await shot(pane, '1-canal-um-agente.png')

    await start(alfa)
    await chip(alfa).waitFor()
    assert.deepEqual(await measure(pane), empty, 'nor when the second did')
    assert.equal(await strip.locator('.ch-stop.all').getAttribute('title'), 'Interromper todos')
    assert.equal(await chip(god).evaluate(e => e.getBoundingClientRect().height), 24)
    // The ids are random and two may fall on the same hue: each name is held to its own agent's.
    for (const s of [god, alfa]) assert.equal(await chip(s).locator('.ch-oname').evaluate(e => e.style.getPropertyValue('--oh')), String(hueOf(s)))
    await shot(pane, '2-canal-dois-agentes.png')

    // ---- 2. the mouse over the strip, and over the last speech: nothing goes away, nothing moves ----
    for (const at of [strip, pane.locator('.ch-msg').last()]) {
      const b = (await at.boundingBox())!
      await page.mouse.move(b.x + b.width / 2, b.y + b.height - 4)
      await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height - 5)
      await sleep(450)
      assert.equal(await strip.locator('.ch-work:visible').count(), 2)
      assert.deepEqual(await strip.evaluate(e => [getComputedStyle(e).opacity, ...[...e.querySelectorAll('.ch-work-label')].map(x => getComputedStyle(x).opacity)]), ['1', '1', '1'])
      assert.deepEqual(await measure(pane), empty, 'nothing moved under the mouse')
    }
    // Reading above: the "go to the end" arrow floats over the conversation, never over the strip.
    await pane.locator('.ch-msgs').evaluate(e => { e.scrollTop = 0 })
    const bar = pane.locator('.ch-newbar')
    await bar.waitFor({ state: 'visible' })
    const bb = (await bar.boundingBox())!
    assert.ok(bb.y + bb.height <= empty.stripTop, 'the arrow ends before the strip')
    await pane.locator('.ch-msgs').evaluate(e => { e.scrollTop = e.scrollHeight })
    await bar.waitFor({ state: 'hidden' })

    // ---- light theme, two agents ----
    await page.evaluate(() => (globalThis as unknown as { tether: { setTheme(s: string): void } }).tether.setTheme('light'))
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
    await shot(pane, '7-tema-claro-dois-agentes.png')
    await page.evaluate(() => (globalThis as unknown as { tether: { setTheme(s: string): void } }).tether.setTheme('dark'))
    await page.waitForFunction(() => document.documentElement.dataset.theme !== 'light')

    // ---- 3. the stop of one: the real click, down to the Esc in that terminal only ----
    await press(chip(alfa).locator('.ch-stop'))
    await page.waitForFunction(([p, a, g]) => {
      const stop = (s: string): HTMLButtonElement | null => document.querySelector(`.ch-pane[data-channel="${p}"] .ch-work[data-agent="${s}"] .ch-stop`)
      return stop(a!)?.disabled === true && stop(g!)?.disabled === false
    }, [id, alfa, god] as const)
    await chip(alfa).waitFor({ state: 'detached' })
    assert.equal(escs(alfa), 1, 'one Esc in its terminal')
    assert.equal(await busy(alfa), false)
    await sleep(1500)
    assert.equal(escs(god), 0, 'not a key in the other one')
    assert.equal(await busy(god), true, 'the other goes on working')
    assert.equal(await chip(god).isVisible(), true)
    assert.equal(await chip(god).locator('.ch-stop').isEnabled(), true)
    await pane.locator('.ch-sys', { hasText: 'interrompeu alfa' }).waitFor()

    // ---- 4. narrow pane, three at work: one line ----
    await start(alfa, beta)
    await chip(beta).waitFor()
    const wide = async (want: number): Promise<void> => {
      for (let i = 0; i < 4; i++) {
        const w = (await pane.boundingBox())!.width
        if (Math.abs(w - want) <= 2) return
        const now = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())
        await size(Math.round(now[0]! + want - w), 800)
        await sleep(700)
      }
      const got = (await pane.boundingBox())!.width
      assert.ok(Math.abs(got - want) <= 12, `the pane is ${got}px wide, wanted ${want}`)
    }
    const oneLine = async (): Promise<void> => {
      const r = await strip.evaluate(e => {
        const s = e.getBoundingClientRect()
        const kids = [...e.children].filter(k => !(k as HTMLElement).hidden).map(k => k.getBoundingClientRect())
        return { h: s.height, inside: kids.every(k => k.left >= s.left && k.right <= s.right + 0.5 && k.top >= s.top && k.bottom <= s.bottom), apart: kids.every((k, i) => i === 0 || k.left >= kids[i - 1]!.right) }
      })
      assert.deepEqual(r, { h: 30, inside: true, apart: true })
      assert.equal(await strip.locator('.ch-stop.all').isVisible(), true, 'the general stop always shows')
    }
    await wide(400)
    await oneLine()
    assert.equal(await strip.locator('.ch-work-words:visible').count(), 0, 'the words went first')
    await shot(pane, '6-painel-400-tres-agentes.png')
    await wide(260)
    await oneLine()
    const more = strip.locator('.ch-work-more')
    const seen = await strip.locator('.ch-work:visible').count()
    assert.ok(seen < 3, `${seen} chips at 260px`)
    assert.equal(await more.innerText(), `+${3 - seen}`)
    assert.equal(await more.getAttribute('title'), ['tether-god', 'alfa', 'beta'].slice(seen).join(', '))
    await shot(pane, '8-painel-260-mais-n.png')
    await size(1300, 800)
    await until(async () => await strip.locator('.ch-work-words:visible').count() === 3, 10_000, 'the words back in a wide pane')

    // ---- the general stop ----
    const before = { god: escs(god), alfa: escs(alfa), beta: escs(beta) }
    await press(strip.locator('.ch-stop.all'))
    await until(async () => await strip.evaluate(e => e.childElementCount) === 0, 15_000, 'everybody stopped')
    assert.deepEqual({ god: escs(god), alfa: escs(alfa), beta: escs(beta) }, { god: before.god + 1, alfa: before.alfa + 1, beta: before.beta + 1 })
    for (const s of [god, alfa, beta]) assert.equal(await busy(s), false)
    assert.equal((await measure(pane)).stripH, 30, 'empty again, the same height')

    // ---- Esc with the box empty does as the general stop ----
    await start(god, beta)
    await chip(beta).waitFor()
    await pane.locator('textarea.ch-field').focus()
    await page.keyboard.press('Escape')
    await until(async () => await strip.evaluate(e => e.childElementCount) === 0, 15_000, 'Esc stopped everybody')
    assert.deepEqual({ god: escs(god), beta: escs(beta) }, { god: before.god + 2, beta: before.beta + 2 })

    // ---- 5. the chat mode of an agent ----
    await page.evaluate(s => window.__tether.openSlot(s), solo)
    const tab = page.locator(`.tether-tab[data-slot="${solo}"]`)
    await tab.waitFor()
    const pin = page.locator('.tab-actions button[data-id^="for-agents.direct"]:visible').first()
    await press(pin)
    const face = page.locator(`.panel-face .fa-direct[data-slot="${solo}"]`)
    await face.locator('.ch-msg', { hasText: 'última mensagem' }).waitFor({ timeout: 20_000 })
    await sleep(600)
    const still = await measure(face)
    apart(still, 'chat mode')
    assert.ok(still.scrollHeight > still.msgsH && still.stripTop - still.lastBottom < 20, 'a full conversation: the last speech stands by the strip')
    await shot(face, '5-chat-mode-parado.png')
    await start(solo)
    const mine = face.locator('.ch-thinking .ch-work')
    await mine.waitFor()
    assert.deepEqual(await measure(face), still, 'nothing moved in the chat mode')
    assert.equal(await mine.locator('.ch-stop').getAttribute('title'), 'Interromper')
    assert.equal(await face.locator('.ch-stop.all').count(), 0)
    await shot(face, '4-chat-mode-trabalhando.png')
    await press(mine.locator('.ch-stop'))
    await mine.waitFor({ state: 'detached' })
    assert.equal(escs(solo), 1)
    assert.equal(await busy(solo), false)
  } catch (e) {
    console.error(logs.slice(-40).join('\n'))
    throw e
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    try {
      const c = cli
      if (c) {
        const slots = (await c.request({ t: 'list' })).slots ?? []
        await Promise.all(slots.filter(x => x.pid).map(x => c.request({ t: 'stop', slotId: x.slotId }).catch(() => undefined)))
        for (const end = Date.now() + 20_000; Date.now() < end; await sleep(250))
          if (((await c.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every(x => !x.pid)) break
      }
    } catch { /* tetherd gone */ }
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    await procHost?.close()
    for (const k of ['CLAUDE_CONFIG_DIR', 'WORKFAKE_DIR', 'WORKFAKE_SESSION']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  }
})
