// E2E of the look of the writing box (extensions/channels, the channel's pane and the chat mode of an agent): it has no line, only a
// background that gets lighter with the focus inside. A PRIVATE tetherd in this process (own home and pipe), a fake `claude`
// (test/fixtures/channels/working-claude.cjs, no LLM) and the real app on the same pipe in a hidden window.
//   1. at rest and focused, in both themes: the border is there and transparent, no outline, the size is the same, the background changes;
//   2. the send button that is off still shows on the focused box; the buttons inside keep their own outline by keyboard;
//   3. with a quote, with a file, and off (nobody hears);
//   4. reduced motion has no transition; forced colors draw the border, and the focus is told apart;
//   5. the same in the chat mode.
// Photos: TETHER_STRIP_SHOTS (default C:/atrium/.tmp/issue-87/fotos).
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/app.channels-box-focus.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { channelsReady } from '../../extensions/channels/daemon.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { draftKey } from '../../extensions/channels/renderer/draft-store.ts'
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

test('the writing box: no line, a background that tells the focus', { timeout: 540_000 }, async () => {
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
    const alfa = await agent('alfa')
    const ch = await channelsReady()!
    const made = await ch.create(USER, { name: 'obra', title: 'Obra' })
    const alone = await ch.create(USER, { name: 'vazio', title: 'Vazio' })
    const quoted = await ch.create(USER, { name: 'citado', title: 'Citado' })
    assert.ok(made.ok && alone.ok && quoted.ok)
    assert.ok((await ch.join(USER, quoted.channel.id, alfa)).ok)
    const id = made.channel.id
    assert.ok((await ch.join(USER, id, alfa)).ok)
    assert.ok((await ch.say(alfa, id, { body: 'Última mensagem: a caixa de escrever fica logo abaixo.' })).ok)
    const file = join(work, 'notas.txt')
    writeFileSync(file, 'um arquivo para a caixa\n')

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
    const openChannel = async (channel: string, name: string): Promise<Locator> => {
      await page.evaluate(([i, n]) => window.__tether.ext.channels.open(i!, n), [channel, name] as const)
      const pane = page.locator(`.ch-pane[data-channel="${channel}"]`)
      await pane.locator('.ch-say-in').waitFor()
      return pane
    }
    const shot = async (of: Locator, name: string): Promise<void> => {
      // The background is in transition for a moment after the focus moves.
      await sleep(500)
      for (let i = 0; ; i++) {
        try { await page.screenshot({ path: join(SHOTS, name), clip: (await of.boundingBox())!, timeout: 8000 }); return } catch (e) { if (i >= 2) throw e; await sleep(300) }
      }
    }
    interface Look { w: number; h: number; border: string; width: string; outline: string; bg: string; panel: string; send: string; token: Record<string, string> }
    /** The look once still: a hidden window may paint no frame, and a transition does not advance without frames, so it is finished here. */
    const look = (of: Locator): Promise<Look> => of.locator('.ch-say-in').evaluate(e => {
      for (const a of e.getAnimations()) a.finish()
      const css = getComputedStyle(e)
      const r = e.getBoundingClientRect()
      const probe = e.appendChild(document.createElement('i'))
      const token: Record<string, string> = {}
      for (const t of ['--bg-2', '--bg-3', '--bg-hover']) { probe.style.backgroundColor = `var(${t})`; token[t] = getComputedStyle(probe).backgroundColor }
      probe.remove()
      return { w: r.width, h: r.height, border: css.borderTopColor, width: css.borderTopWidth, outline: css.outlineStyle, bg: css.backgroundColor, token,
        panel: getComputedStyle(e.closest('.ch-say')!).backgroundColor, send: getComputedStyle(e.querySelector('.ch-send')!).backgroundColor }
    })
    const blur = (): Promise<void> => page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur() })
    const theme = async (name: 'light' | 'dark'): Promise<void> => {
      await page.evaluate(n => (globalThis as unknown as { tether: { setTheme(s: string): void } }).tether.setTheme(n), name)
      await page.waitForFunction(n => document.documentElement.dataset.theme === n, name)
    }
    /** At rest and focused: the same size, no line, two backgrounds; a photo of each. */
    const restAndFocus = async (of: Locator, name: string): Promise<void> => {
      await blur()
      const rest = await look(of)
      await shot(of, `caixa-${name}-parada.png`)
      await of.locator('textarea.ch-field').focus()
      const on = await look(of)
      await shot(of, `caixa-${name}-foco.png`)
      for (const l of [rest, on]) {
        assert.equal(l.border, 'rgba(0, 0, 0, 0)', `${name}: no line`)
        assert.equal(l.width, '1px')
        assert.equal(l.outline, 'none')
      }
      assert.deepEqual([on.w, on.h], [rest.w, rest.h], `${name}: the same size`)
      assert.equal(rest.bg, rest.token['--bg-2'])
      assert.equal(on.bg, on.token['--bg-hover'])
      assert.notEqual(rest.bg, rest.panel, `${name}: the box is not the panel`)
      assert.equal(on.send, on.token['--bg-3'], `${name}: the send button that is off`)
      assert.notEqual(on.send, on.bg, `${name}: it shows on the focused box`)
      console.log(`${name}: panel ${rest.panel}, rest ${rest.bg}, focus ${on.bg}, send off ${on.send}`)
    }

    // ---- 1 and 2. the channel, both themes ----
    const pane = await openChannel(id, 'obra')
    await page.waitForFunction(i => window.__tether.ext.channels.view(i)?.composer?.enabled === true, id)
    await size(1300, 800)
    await theme('dark')
    await restAndFocus(pane, 'canal-escuro')
    await theme('light')
    await restAndFocus(pane, 'canal-claro')
    await theme('dark')
    const field = pane.locator('textarea.ch-field')
    await field.focus()
    await page.keyboard.press('Shift+Tab')
    const clip = pane.locator('.ch-say-in .ch-clip')
    const ring = (of: Locator): Promise<string[]> => of.evaluate(e => [String(e === document.activeElement), getComputedStyle(e).outlineStyle, getComputedStyle(e).outlineWidth])
    assert.deepEqual(await ring(clip), ['true', 'solid', '2px'], 'the clip keeps its own outline by keyboard')
    await field.fill('ficou bom, pode juntar')
    const send = pane.locator('.ch-say-in .ch-send')
    assert.equal(await send.isEnabled(), true)
    await page.keyboard.press('Tab')
    assert.deepEqual(await ring(send), ['true', 'solid', '2px'], 'and so does the send button')
    await field.focus()
    await shot(pane, 'caixa-canal-escuro-escrevendo.png')
    await field.fill('')

    // ---- 3. a quote, a file, and nobody hearing ----
    // The card of a quote comes back with the kept draft, as after a restart.
    await page.evaluate(([key, draft]) => { localStorage.setItem(key!, draft!) }, [draftKey(quoted.channel.id), JSON.stringify({
      text: 'sobre isto:', quote: { label: 'Pergunta', link: 'tether://issue/1', text: 'A caixa fica sem a linha?', card: { title: '#1 A caixa de escrever', part: 'Pergunta' } },
    })] as const)
    const withCard = await openChannel(quoted.channel.id, 'citado')
    await withCard.locator('.ch-say-in.cited').waitFor()
    await app.evaluate(({ dialog }, path) => {
      ;(dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, file)
    await withCard.locator('.ch-say-in .ch-clip').evaluate(e => { (e as HTMLButtonElement).click() })
    await withCard.locator('.ch-fchip').waitFor()
    for (const name of ['dark', 'light'] as const) {
      await theme(name)
      await withCard.locator('textarea.ch-field').focus()
      const l = await look(withCard)
      assert.equal(l.bg, l.token['--bg-hover'])
      const card = await withCard.locator('.ch-reply.cite').evaluate(e => getComputedStyle(e).backgroundColor)
      assert.notEqual(card, l.bg, 'the card shows on the focused box')
      await shot(withCard, `caixa-canal-${name === 'dark' ? 'escuro' : 'claro'}-citacao-e-anexo.png`)
    }
    await theme('dark')
    const off = await openChannel(alone.channel.id, 'vazio')
    await off.locator('.ch-say.off').waitFor()
    const offLook = await look(off)
    assert.equal(offLook.bg, offLook.token['--bg-2'])
    assert.equal(await off.locator('.ch-say-in').evaluate(e => getComputedStyle(e).opacity), '0.6')
    await shot(off, 'caixa-canal-desligada.png')

    // ---- 4. what the system asks ----
    await openChannel(id, 'obra')
    const css = (p: 'transitionDuration' | 'borderTopColor' | 'outlineStyle'): Promise<string> => pane.locator('.ch-say-in').evaluate((e, k) => getComputedStyle(e)[k], p)
    assert.equal(await css('transitionDuration'), '0.12s')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(await css('transitionDuration'), '0s')
    await page.emulateMedia({ reducedMotion: null, forcedColors: 'active' })
    await blur()
    const rested = [await css('borderTopColor'), await css('outlineStyle')]
    assert.notEqual(rested[0], 'rgba(0, 0, 0, 0)', 'forced colors draw the border')
    assert.equal(rested[1], 'none')
    await field.focus()
    const focused = [await css('borderTopColor'), await css('outlineStyle')]
    assert.equal(focused[1], 'solid')
    assert.notEqual(focused[0], rested[0], 'the focus has its own colour')
    await shot(pane, 'caixa-canal-cores-forcadas-foco.png')
    await page.emulateMedia({ forcedColors: null })

    // ---- 5. the chat mode ----
    await until(async () => {
      await page.evaluate(x => window.__tether.openSlot(x), alfa)
      await sleep(200)
      return await page.locator(`.tether-tab[data-slot="${alfa}"]`).isVisible()
    }, 20_000, 'the tab of alfa')
    await page.locator('.tab-actions button[data-id^="for-agents.direct"]:visible').first().evaluate(e => { (e as HTMLButtonElement).click() })
    const face = page.locator(`.panel-face .fa-direct[data-slot="${alfa}"]`)
    await face.locator('.ch-msg', { hasText: 'última mensagem' }).waitFor({ timeout: 20_000 })
    await sleep(600)
    await restAndFocus(face, 'chat-mode-escuro')
    await theme('light')
    await restAndFocus(face, 'chat-mode-claro')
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
