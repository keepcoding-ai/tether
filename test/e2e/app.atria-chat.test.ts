// E2E of the extension atria-chat (external/atria-chat, installed in the test home by its registry) against the real tetherd on
// a private home/pipe, hidden window:
//   - default: a fake sould in this test. The command opens the pad; the typed line reaches it with the speaker line and the
//     sessionId of the state file; its answer (two deltas, with HTML) is literal text; an outbox line shows as unprompted;
//     closing and reopening the pad keeps the messages.
//   - ATRIA_CHAT_LIVE=1: the extension's own defaults (the real sould), exactly one line (ATRIA_CHAT_LINE), never sent again.
//     ATRIA_CHAT_SHOT, when set, gets a screenshot of the pad.
// ATRIA_CHAT_SKIP_BUILD=1 skips the app build. Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { installExternal } from '../install-external-ext.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  runCommand(id: string): Promise<string>
  commands(): { id: string }[]
}
declare const window: { __tether: Hooks; __pwned?: number }
declare const document: { querySelector(sel: string): { hasAttribute(name: string): boolean } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-atria-chat-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const source = join(root, 'external', 'atria-chat')
// Off only to keep the test out of the person's machine: a global shortcut (computer), the bridge's fixed port (web-bridge).
const isolated = ['computer', 'web-bridge']
const PAD = '.pad[data-pad="atria-chat.pad"]'
const ITEM = `${PAD} .atria-chat .atria-chat-item`
const REPLY = `${ITEM}[data-from="atria"]:not([data-unprompted="true"])`
const live = process.env.ATRIA_CHAT_LIVE === '1'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

let built = false
function build(): void {
  if (built || process.env.ATRIA_CHAT_SKIP_BUILD === '1') return
  const r = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(r.status, 0, 'app build failed')
  built = true
}

/** A test home with the extension installed and on; `settings` are its own, by their short key. */
function makeHome(settings: Record<string, string>): string {
  const home = mkdtempSync(join(tmpdir(), 'tether-atria-chat-'))
  installExternal(home, source)
  const own = Object.fromEntries(Object.entries(settings).map(([k, v]) => [`extensions.atria-chat.${k}`, v]))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['atria-chat'], disabled: isolated }, ...own }))
  return home
}

async function removeHome(home: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    try { rmSync(home, { recursive: true, force: true }); return } catch { await sleep(300) }
  }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page; errors: string[]; daemon: Owned }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    const name = k.toUpperCase()
    if (v !== undefined && !name.startsWith('ELECTRON_') && !name.startsWith('CLAUDE') && !name.startsWith('TETHER_')) env[k] = v
  }
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
  assert.ok(pid && pidAlive(pid), 'the app spawned a tetherd')
  return { app, page, errors, daemon: await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }) }
}

async function stop(app: ElectronApplication | undefined, daemon: Owned | undefined): Promise<void> {
  if (app) await killElectron(app, root).catch(e => console.error(String(e)))
  if (!daemon) return
  if (await killOwned(daemon, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${daemon.pid} is no longer ours; not killed`)
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline && pidAlive(daemon.pid)) await sleep(200)
}

async function openPad(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__tether.commands().some(c => c.id === 'atria-chat.open'))
  await page.evaluate(() => window.__tether.runCommand('atria-chat.open'))
  await page.locator(`${PAD} textarea.atria-chat-input`).waitFor()
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

type Said = { method?: string; url?: string; body: { text?: string; sessionId?: string } }

/** A sould of lies: records what was said and answers in two deltas, with HTML in them. */
async function fakeSould(said: Said[], deltas: string[]): Promise<Server> {
  const server = createServer((req, res) => {
    void (async () => {
      const text = await body(req)
      if (req.method !== 'POST' || req.url !== '/beings/atria/say') { res.writeHead(404).end(); return }
      said.push({ method: req.method, url: req.url, body: JSON.parse(text) as Said['body'] })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      for (const d of deltas) {
        res.write(`event: delta\ndata: ${JSON.stringify({ text: d })}\n\n`)
        await sleep(150)
      }
      res.end(`event: done\ndata: ${JSON.stringify({ sessionId: 'session-from-fake', ms: 1 })}\n\n`)
    })().catch(e => { console.error(String(e)); res.destroy() })
  })
  await new Promise<void>(r => server.listen(0, r))
  return server
}

test('atria-chat: a conversation from end to end with a sould of lies', { timeout: 300_000, skip: live }, async () => {
  build()
  const said: Said[] = []
  const deltas = ['olá, <img src=x onerror="window.__pwned=2">', ' e <b>fim</b>']
  const server = await fakeSould(said, deltas)
  const url = `http://localhost:${(server.address() as AddressInfo).port}`
  const files = mkdtempSync(join(tmpdir(), 'tether-atria-chat-files-'))
  const stateFile = join(files, 'state.json')
  const outbox = join(files, 'outbox.jsonl')
  writeFileSync(stateFile, JSON.stringify({ url, sessionId: 'session-from-file' }))
  writeFileSync(outbox, '')
  const home = makeHome({ url, stateFile, outbox, speaker: 'tester' })
  let app: ElectronApplication | undefined
  let daemon: Owned | undefined
  try {
    let page: Page
    let errors: string[]
    ;({ app, page, errors, daemon } = await launch(home))
    await openPad(page)

    const typed = 'oi <img src=x onerror="window.__pwned=1">'
    await page.locator(`${PAD} textarea.atria-chat-input`).fill(typed)
    await page.locator(`${PAD} textarea.atria-chat-input`).press('Enter')
    await page.locator(`${REPLY}[data-state="done"]`).waitFor()
    assert.equal(said.length, 1, 'one request')
    assert.deepEqual(said[0]!.body, { text: `[soul-d chat] speaker: tester | pane: -\n\n${typed}`, sessionId: 'session-from-file' })
    assert.equal(await page.locator(`${REPLY} .atria-chat-text`).innerText(), deltas.join(''), 'the answer is literal text')
    assert.equal(await page.locator(`${ITEM}[data-from="person"] .atria-chat-text`).innerText(), typed, 'so is what was typed')

    const unprompted = 'lembrei de uma coisa <img src=x onerror="window.__pwned=3">'
    appendFileSync(outbox, `${JSON.stringify({ at: new Date().toISOString(), text: unprompted })}\n`)
    const alone = page.locator(`${ITEM}[data-unprompted="true"] .atria-chat-text`)
    await alone.waitFor()
    assert.equal(await alone.innerText(), unprompted)

    const texts = (): Promise<string[]> => page.locator(`${ITEM} .atria-chat-text`).allInnerTexts()
    const before = await texts()
    assert.equal(before.length, 3)
    // By the core's command: a click on the pad's X never settles in the hidden window.
    await page.evaluate(() => window.__tether.runCommand('pad.toggle.atria-chat.pad'))
    await page.waitForFunction(sel => document.querySelector(sel)?.hasAttribute('inert') !== false, PAD)
    await openPad(page)
    await page.waitForFunction(sel => document.querySelector(sel)?.hasAttribute('inert') === false, PAD)
    assert.deepEqual(await texts(), before, 'reopened with the same messages')

    assert.equal(await page.locator('.atria-chat img').count(), 0, 'no HTML was interpreted')
    assert.equal(await page.evaluate(() => window.__pwned), undefined)
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    await stop(app, daemon)
    server.closeAllConnections()
    server.close()
    await removeHome(home)
    await removeHome(files)
  }
})

test('atria-chat: one line to the real sould', { timeout: 720_000, skip: !live }, async () => {
  const line = process.env.ATRIA_CHAT_LINE
  assert.ok(line, 'ATRIA_CHAT_LINE is empty: nothing to say')
  build()
  const home = makeHome({ speaker: 'builder-test' })
  let app: ElectronApplication | undefined
  let daemon: Owned | undefined
  try {
    let page: Page
    let errors: string[]
    ;({ app, page, errors, daemon } = await launch(home))
    await openPad(page)
    await page.locator(`${PAD} textarea.atria-chat-input`).fill(line)
    await page.locator(`${PAD} textarea.atria-chat-input`).press('Enter')
    // Sent once: whatever happens from here, it is not sent again.
    const reply = page.locator(REPLY)
    await page.locator(`${REPLY}[data-state="done"], ${REPLY}[data-state="error"]`).waitFor({ timeout: 540_000 })
    const text = await reply.locator('.atria-chat-text').innerText()
    console.log(text)
    const state = await reply.getAttribute('data-state')
    if (state === 'error') console.log(await reply.locator('.atria-chat-error').innerText())
    const shot = process.env.ATRIA_CHAT_SHOT
    // A hidden window may give no frame: the screenshot never fails the test.
    if (shot) await page.locator(PAD).screenshot({ path: shot, timeout: 10_000 }).catch(e => console.error(`screenshot: ${String(e)}`))
    assert.equal(state, 'done', text)
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    await stop(app, daemon)
    await removeHome(home)
  }
})
