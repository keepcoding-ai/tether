// E2E of the attachments of an issue on the screen, in the REAL app: a tetherd in this process on a private home and pipe with the real
// for-agents, channels and issues daemon sides, a fake `claude` agent (no LLM), the real app on the same pipe, hidden window. Nothing
// touches the person's tether. Proven here (what only the app shows): an agent attaches three kinds (a .md, a .png, a harmless .zip)
//   1. the rows: icon by kind, newest first; the .md has the mark and the block written by the verbs `attach` and `block` (`file:<name>`),
//      shown in the row, and its block opens under it;
//   2. the gestures: a plain click on the .md peeks (the app's peek window); Ctrl+click on the image opens a tab;
//   3. the .zip has no preview: only its tip ("Sem prévia no tether") and its menu are read, it is never clicked (nothing opens outside);
//   4. the ⋯ of the issue opens the window "Pasta da issue" with issue.md and the three files, in the section's order;
//   5. "Discutir" on a row takes the right citation to the issue's channel.
// NEVER opens anything outside the tether: no click on the .zip, no middle button, no "Abrir no Explorador", no "Abrir a pasta".
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-attachments.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import { USER } from '../../extensions/channels/rules.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
import { issueUrl } from '../../extensions/issues/rules.ts'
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
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { panelIds(): string[]; closePanel(id: string): void; activatePanel(id: string): void }
declare const window: { __tether: Hooks & { ext: Record<string, Record<string, any>> }; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}

// A 1x1 PNG, not a secret (an image's bytes).
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' // secret-guard:allow

test('issue attachments: icon and order, mark and block from the verbs, peek, tab, Discutir, the folder window', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  const WRAP = join(home, 'wrap-agent.cjs')
  writeFileSync(WRAP, `const fs = require('node:fs'), path = require('node:path')\nfs.writeFileSync(path.join(${JSON.stringify(home)}, 'who-' + process.env.TETHER_SLOT_ID + '.json'), JSON.stringify({ id: process.env.TETHER_SLOT_ID, key: process.env.TETHER_SLOT_KEY }))\nrequire(${JSON.stringify(AGENT)})\n`)
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      return { command: process.execPath, args: [WRAP], cwd: input.slot.cwd, env }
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
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')
    const dona = (await api.slots.create({ kind: 'claude', cwd: home, name: 'dona', desk: 'desk-1' })).slotId
    await waitUntil(() => api.slots.get(dona)?.status === 'running' && api.slots.readScreen(dona).data.includes('READY'), 30_000, 'dona running')

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), dona)

    const req = async <T = any>(name: string, args: unknown): Promise<T> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined) throw new Error(`request issues.${name} ${JSON.stringify(args)} answered no result: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result as T
    }
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
    }
    const asDona = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const file = join(home, `who-${dona}.json`)
      await until(() => existsSync(file), 20_000, 'the stand-in to write who it is')
      const me = JSON.parse(readFileSync(file, 'utf8')) as { id: string; key: string }
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
      delete env.NODE_TEST_CONTEXT
      Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SLOT_ID: me.id, TETHER_SLOT_KEY: me.key })
      return new Promise((res, rej) => {
        execFile(process.execPath, [BIN, 'issues', name, '--json', JSON.stringify(args), '--json'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
          const text = (code === 0 ? stdout : stderr).trim()
          let data: any
          try { data = JSON.parse(text) } catch { rej(new Error(`issues ${name} as dona: exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
          if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${name} as dona refused; exit ${code}, answer ${JSON.stringify(data).slice(0, 400)}`))
          else res(data)
        })
      })
    }
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const pane = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()

    // ---- the home: a channel with dona in it, the issue in that channel, three files attached by the agent, a second apart ---------------
    const room = await ch.create(USER, { name: 'anexos' })
    assert.ok(room.ok)
    const hz = room.channel.id
    assert.ok((await ch.join(USER, hz, dona)).ok)
    const made = await asDona('create', { title: 'Anexos da tela', plan: 'olhar os anexos', channel: hz })
    const id: string = made.issue
    const dir = join(home, 'arquivos')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'relatorio.md'), '# Relatório\n\nTexto inofensivo.\n')
    writeFileSync(join(dir, 'imagem.png'), Buffer.from(PNG_B64, 'base64'))
    writeFileSync(join(dir, 'pacote.zip'), Buffer.from('504b0506' + '00'.repeat(18), 'hex')) // an empty archive: harmless, never opened
    await asDona('attach', { issue: made.number, path: join(dir, 'relatorio.md'), mark: 'ata' })
    await sleep(1100)
    await asDona('attach', { issue: made.number, path: join(dir, 'imagem.png') })
    await sleep(1100)
    await asDona('attach', { issue: made.number, path: join(dir, 'pacote.zip') })
    await asDona('block', { issue: made.number, item: 'file:relatorio.md', text: '# Trecho do relatório\n\n| Parte | Estado |\n|---|---|\n| anexo | visível |' })

    await follow(`tether://issue/${id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id)
    const p = pane('Anexos da tela')
    const files = p.locator('.is-fs.files')
    await files.locator('.is-at').nth(2).waitFor()
    const rowOf = (name: string) => files.locator(`.is-at[data-name="${name}"]`)

    // ---- 1. order, icons, the verbs' mark and block --------------------------------------------------------------------------------
    assert.deepEqual(await files.locator('.is-at .is-at-n').allInnerTexts(), ['pacote.zip', 'imagem.png', 'relatorio.md'], 'the newest first')
    const icons = await files.locator('.is-at > .is-atc svg.is-at-i').evaluateAll(es => es.map(e => e.innerHTML))
    assert.equal(icons.length, 3)
    assert.equal(new Set(icons).size, 3, 'an icon of its own kind for each: zip, image, markdown')
    assert.equal(await rowOf('relatorio.md').locator('.is-at-m').innerText(), 'ata', 'the mark `attach` wrote')
    assert.equal(await rowOf('imagem.png').locator('.is-at-m').count(), 0, 'no mark, no mark span')
    assert.equal(await rowOf('relatorio.md').locator('.is-bs').count(), 1, 'the block `block` wrote has its sign in the row')
    assert.equal(await rowOf('imagem.png').locator('.is-bs').count(), 0, 'a file with no block has no sign')
    await rowOf('relatorio.md').locator('.is-bs').click()
    await p.locator('.is-blk iframe.is-md').waitFor()
    const frame = (await (await p.locator('.is-blk iframe.is-md').elementHandle())!.contentFrame())!
    await frame.locator('#root table td', { hasText: 'visível' }).waitFor()
    await rowOf('relatorio.md').locator('.is-bs').click()
    await p.locator('.is-blk').waitFor({ state: 'detached' })

    // ---- 3. the .zip: only its tip and its menu are read; it is never clicked ---------------------------------------------------------
    const zipTip = (await rowOf('pacote.zip').locator('.is-at-n').getAttribute('title')) ?? ''
    assert.ok(zipTip.includes('Sem prévia no tether'), `the zip's tip: ${zipTip}`)
    await rowOf('pacote.zip').click({ button: 'right', position: { x: 4, y: 4 } })
    await page.locator('#ctx-menu').waitFor()
    assert.equal(await page.locator('#ctx-menu li[data-row-id="issues.attach-external"]').count(), 1, 'the zip has the one way out')
    assert.equal(await page.locator('#ctx-menu li[data-row-id="issues.attach-peek"]').count(), 0, 'and no "Espiar"')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))

    // ---- 2. the gestures: Ctrl+click on the image opens a tab; a plain click on the .md peeks -----------------------------------------
    const before = await page.evaluate(() => window.__tether.panelIds())
    await rowOf('imagem.png').locator('.is-at-n').click({ modifiers: ['Control'] })
    await page.waitForFunction(n => window.__tether.panelIds().length > n, before.length)
    const opened = (await page.evaluate(() => window.__tether.panelIds())).filter(x => !before.includes(x))
    assert.equal(opened.length, 1, `Ctrl+click opened one tab: ${opened.join(', ')}`)
    await page.evaluate(x => window.__tether.closePanel(x), opened[0]!)
    await page.waitForFunction(x => !window.__tether.panelIds().includes(x), opened[0]!)
    await page.evaluate(x => window.__tether.activatePanel(x), `issue:${id}`)
    await rowOf('relatorio.md').locator('.is-at-n').click()
    await page.waitForSelector('#peek[data-open="true"]')
    await page.click('#peek .peek-close')
    await page.waitForSelector('#peek', { state: 'hidden' })
    assert.deepEqual(await page.evaluate(() => window.__tether.panelIds()), before, 'the peek opened no tab')

    // ---- 4. the ⋯ of the issue opens the window "Pasta da issue" ---------------------------------------------------------------------------
    await p.locator('.ab-more').first().click()
    const folderRow = page.locator('#ctx-menu li[data-row-id="issues.folder"]')
    await page.locator('#ctx-menu').waitFor()
    if (!(await folderRow.isVisible())) { const subs = page.locator('#ctx-menu li.sub'); for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); if (await folderRow.isVisible()) break } }
    await folderRow.click()
    const win = page.locator('dialog.is-fo')
    await win.waitFor()
    assert.deepEqual(await win.locator('.is-fo-r .is-fo-e').allInnerTexts(), ['issue.md', 'pacote.zip', 'imagem.png', 'relatorio.md'], 'issue.md, then the files in the section\'s order')
    assert.deepEqual(await win.locator('.is-fo-r .is-fo-i').evaluateAll(es => es.slice(1).map(e => e.innerHTML)), icons, 'the same icons as the section\'s rows')
    await win.locator('button[data-fo="close"]').click()
    await win.waitFor({ state: 'detached' })

    // ---- 5. "Discutir" on a row takes the citation to the issue's channel --------------------------------------------------------------------
    await rowOf('relatorio.md').hover()
    await rowOf('relatorio.md').locator('.is-ia > [data-do="issues.discuss"]').click()
    const bar = page.locator(`.ch-pane[data-channel="${hz}"] .ch-reply.quote`)
    await bar.waitFor({ state: 'visible' })
    assert.equal(await bar.getAttribute('data-link'), issueUrl(id, 'file:relatorio.md'), 'the citation carries the file\'s address')
    assert.ok((await bar.locator('.ch-cite').innerText()).includes('relatorio.md'), `the citation names the file: ${await bar.innerText()}`)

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
    await removeHome(home)
  }
})
