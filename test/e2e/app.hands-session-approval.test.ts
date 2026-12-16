// E2E (issue #83, p9): in a real `hands` pane in the default mode (careful), the first mcp__tether__* call shows the permission card;
// the test picks "Yes, and don't ask again for tether tools during this session"; the second tether tool call in the session shows no card.
// The hands under test comes from TETHER_HANDS_CMD (a build not installed yet). Run alone: node --test test/e2e/app.hands-session-approval.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, identify, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'
import { showsDevChannels } from './startup-dialogs.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): { id: string }[] }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-83/p9'
const SOUL_STORE = process.env.HANDS_APPROVAL_STORE ?? 'C:/Users/gugac/.soul'
const SOUL_HOST = process.env.HANDS_APPROVAL_HOST ?? 'http://localhost:47781'
const SOUL_AGENT = process.env.HANDS_APPROVAL_AGENT ?? 'C:/atrium/.tmp/issue-81/being'
const PROFILE = 'hands-approval-e2e'
const QUESTION = 'Chame mcp__tether__agents_list. Depois chame mcp__tether__channels_list. Depois escreva FIM-P9 numa linha sozinha.'
const END = 'FIM-P9'
const HANDS_CMD = process.env.HANDS_APPROVAL_CMD ?? 'C:/Users/gugac/.local/node/node.exe C:/atrium/.tmp/issue-83/wt-soul/bin/hands'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
/** Evidence carries no keys: any header/token-looking value is blanked. */
const scrub = (s: string): string => s
  .replace(/(Bearer\s+)[^\s"']+/gi, '$1***')
  .replace(/((?:KEY|TOKEN|SECRET|Authorization)[A-Za-z_]*["']?\s*[=:]\s*["']?)[^\s"',}]+/gi, '$1***')

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k) && !/^HANDS_/i.test(k)) env[k] = v
  delete env.NODE_TEST_CONTEXT
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_HANDS_CMD = HANDS_CMD
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_PANEL_HOST = '0'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('hands: one approval per session covers the tether tools', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-hands-approval-work-'))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
    { id: PROFILE, name: 'Hands (aprovação)', agent: 'hands', args: ['-S', SOUL_STORE, '-H', SOUL_HOST, '-a', SOUL_AGENT] },
  ] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let slotId = ''
  const seen: string[] = []
  const note = (what: string): void => { seen.push(what); console.log(`# ${new Date().toLocaleTimeString('pt-BR', { hour12: false })} ${what}`) }
  const save = (name: string, text: string): void => writeFileSync(join(EVIDENCE, name), scrub(text))
  const stateOf = async (): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)
  const screenOf = async (): Promise<string> => {
    const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
    if (!r) return ''
    const sc = new Screen(r.cols, r.rows)
    sc.write(r.data)
    return sc.text()
  }
  const ext = async (page: Page, name: string, args: unknown): Promise<any> =>
    (await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'for-agents', name: n, args: a }), [name, args] as const))?.result
  // A permission card: the "Tool use" title with its numbered options on the live screen.
  const isCard = (t: string): boolean => /Tool use/.test(t) && /1\.\s*Yes/.test(t) && /\d\.\s*No\b/.test(t)
  const cardText = (t: string): string => {
    const lines = t.split('\n')
    const a = lines.findIndex(l => /Tool use/.test(l))
    let b = lines.length - 1
    for (let i = lines.length - 1; i > a; i--) if (/\d\.\s*No\b/.test(lines[i]!)) { b = i; break }
    return lines.slice(Math.max(0, a), b + 1).join('\n')
  }

  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1280, 860) })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    await page.waitForFunction(id => window.__tether.profiles().some(p => p.id === id), PROFILE)

    const before = await page.evaluate(() => window.__tether.panelIds())
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click(`#dlg-new .ch-item[data-id="${PROFILE}"]`)
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
    await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
    slotId = (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
    for (let i = 0; i < 120 && !(await stateOf())?.pid; i++) await sleep(500)
    const first = await stateOf()
    assert.ok(first?.pid, `the pane did not start: ${JSON.stringify(first)}`)
    assert.equal(first.kind, 'hands')
    const cmd = (await identify(first.pid))?.cmd ?? ''
    assert.ok(!/dangerously-skip-permissions/.test(cmd), 'the profile must not skip permissions')
    note(`guia aberta ${slotId}, pid ${first.pid}`)
    await page.mouse.move(1, 1)

    let trustAnswered = false
    for (let quiet = 0, tries = 0, last = ''; quiet < 6; await sleep(700)) {
      if (++tries > 300) throw new Error(`no prompt in 3.5 min; screen:\n${await screenOf()}`)
      const text = await screenOf()
      if (/trust this folder|trust the files|Yes, I trust/i.test(text)) {
        quiet = 0
        if (/^\s*❯\s*(1\.\s*)?Yes/m.test(text)) { if (!trustAnswered || tries % 4 === 0) { watcher.input(slotId, '\r'); trustAnswered = true } } else watcher.input(slotId, '\x1b[B')
        continue
      }
      if (showsDevChannels(text)) { quiet = 0; if (tries % 3 === 0) watcher.input(slotId, '\r'); continue }
      const st = await stateOf()
      quiet = text === last && st?.turn !== 'busy' && /▪ connected/.test(text) ? quiet + 1 : 0
      last = text
    }
    const idle = await screenOf()
    save('screen-before.txt', idle)
    const mode = /careful/i.test(idle)
    note(`hands estável; modo careful no rodapé: ${mode}`)
    assert.ok(mode, `footer must show the careful mode:\n${idle}`)

    let sent: any
    for (let i = 0; i < 40; i++) {
      sent = await ext(page, 'direct.send', { slot: slotId, text: QUESTION })
      if (sent?.ok || (sent?.reason !== 'with-user' && sent?.reason !== 'busy')) break
      await sleep(1_000)
    }
    assert.equal(sent?.ok, true, `direct.send refused: ${JSON.stringify(sent)}`)
    note('enviado')

    // ---- watch the screen every ~1 s: count cards, answer the first with the session option ----
    const paneText = (): Promise<string> => page.evaluate(id => (window.__tether as any).text(id) as string, slotId)
    const count = (t: string): number => t.split(END).length - 1
    const cards: string[] = []
    let wasCard = false
    let answeredAt = 0
    let firstPng = false
    let all = ''
    const deadline = Date.now() + 300_000
    for (;;) {
      const live = await screenOf()
      const card = isCard(live)
      if (card && !wasCard) {
        const text = cardText(live)
        cards.push(text)
        note(`cartão ${cards.length}: ${text.split('\n')[0]}`)
        if (cards.length === 1) {
          save('card-1.txt', text)
          save('screen-card.txt', live)
          assert.match(text, /agents_list\(\) \(MCP\)/, 'first card is for agents_list')
          assert.match(text, /2\.\s*Yes, and don't ask again for tether tools during this session/, `option 2 in the card:\n${text}`)
          await page.mouse.move(1, 1)
          await page.screenshot({ path: join(EVIDENCE, 'card.png') })
          watcher.input(slotId, '2')
          answeredAt = Date.now()
          firstPng = true
        } else save(`card-${cards.length}.txt`, text)
      } else if (card && cards.length === 1 && Date.now() - answeredAt > 4_000 && Date.now() - answeredAt < 5_200) {
        // key '2' alone was not taken: arrow down + Enter, as a person would
        watcher.input(slotId, '\x1b[B'); await sleep(200); watcher.input(slotId, '\r')
        note('tecla 2 não bastou: seta e Enter')
      }
      wasCard = card
      all = await paneText()
      if (count(all) >= 2) break
      if (Date.now() > deadline) { note('FIM-P9 não apareceu em 5 min'); break }
      await sleep(1_000)
    }
    await sleep(2_000)
    const after = await screenOf()
    if (isCard(after)) cards.push(cardText(after))
    save('screen-after.txt', after)
    save('answer.txt', all)
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(EVIDENCE, 'print.png') })
    const used = (name: string): boolean => new RegExp(name).test(all)
    note(`cartões: ${cards.length}; agents_list na tela: ${used('agents_list')}; channels_list na tela: ${used('channels_list')}`)
    save('result.txt', `cards: ${cards.length}\n\n${cards.map((c, i) => `--- card ${i + 1}\n${c}`).join('\n')}\n`)

    assert.ok(firstPng, 'a card appeared for the first tool')
    assert.ok(count(all) >= 2, 'the agent finished (FIM-P9)')
    assert.ok(used('agents_list'), 'agents_list was called')
    assert.ok(used('channels_list'), 'channels_list was called')
    assert.equal(cards.length, 1, `exactly one card (the second tether tool must not ask); got ${cards.length}`)
  } finally {
    console.log(`# visto:\n${seen.map(s => `  - ${s}`).join('\n')}`)
    try { if (slotId && watcher) await watcher.request({ t: 'stop', slotId }) } catch { /* tetherd gone */ }
    watcher?.close()
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    await removeHome(home)
  }
})
