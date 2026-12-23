// E2E of the markdown blocks and the attachments of an issue on the screen, in the REAL app: a tetherd in this process on a private home
// and pipe with the real for-agents, channels and issues daemon sides, a fake `claude` agent (no LLM), the real app on the same pipe,
// hidden window. Nothing touches the person's tether. Proven here (what only the app shows):
//   1. an agent writes a block (a table, a link, a #canal, a file path): the row has the sign; opening it shows the text rendered, in
//      the reader's frame; nothing is mounted for a closed block;
//   2. the person presses the text and edits it: the agent's `read` brings the new text;
//   3. a second editor (the ⋯ "Escrever um trecho" of another item, then the description's) closes the first: ONE live editor in the window;
//   4. attachments: a file attached by the picker's road shows in "Anexos" (open by default) with name, who and when (the size is in the name's tip); a `.env`
//      is refused with the daemon's sentence; "Tirar da issue" moves the file to attachments/.removed (it is not deleted);
//   5. an image pasted into the open block editor becomes an attachment and its link is in the text;
//   6. a measure line: time and the app's memory with 1, 5 and 20 blocks OPEN in reading (printed; only the live editor count is asserted).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-md.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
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

type Hooks = { panelIds(): string[] }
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

const BLOCK_MD = [
  '# Desenho da tela',
  '',
  '| Parte | Estado |',
  '|---|---|',
  '| tabela | pronta |',
  '',
  'Veja [a documentação](https://example.com/docs), fale em #geral e leia C:/Windows/win.ini.',
].join('\n')

// A 1x1 PNG, not a secret (an image's bytes).
const PNG_B64 ='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' // secret-guard:allow

test('issue blocks and attachments: the block under an item, one live editor, the Anexos section, a measure of 1, 5 and 20 open', { timeout: 900_000 }, async () => {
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
    const snap = (id: string): Promise<any> => page.evaluate(i => window.__tether.ext!.issues!.issue(i), id)
    const editors = (): Promise<{ slot: number; dom: number; holder?: string }> => page.evaluate(() => window.__tether.ext!.issues!.issueEditors())
    const pane = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const metrics = (): Promise<{ mb: number; renderer: number }> => app!.evaluate(({ app }) => {
      const ms = app.getAppMetrics()
      return { mb: Math.round(ms.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024), renderer: Math.round(ms.filter(p => p.type === 'Tab').reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024) }
    })

    // ---- 1. the agent writes a block; the person opens it ------------------------------------------------------------------------
    const made = await asDona('create', { title: 'Trechos da tela', plan: 'desenhar a tela\nescrever os testes', description: 'Texto da descrição da issue.' })
    const id: string = made.issue
    await asDona('block', { issue: made.number, item: 'p1', text: BLOCK_MD })
    await follow(`tether://issue/${id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id)
    const p = pane('Trechos da tela')
    await p.locator('[data-key="p1"] .is-bs').waitFor()
    assert.equal(await p.locator('[data-key="p2"] .is-bs').count(), 0, 'an item with no block has no sign')
    assert.equal(await p.locator('.is-blk').count(), 0, 'closed: nothing mounted')
    assert.deepEqual((await snap(id)).blocks, { open: [], editing: undefined, frames: 0, editors: 0 })
    assert.equal(await p.locator('[data-key="p1"] .is-bs').getAttribute('title'), 'Abrir o trecho')
    await p.locator('[data-key="p1"] .is-bs').click()
    await p.locator('.is-blk[data-block="p1"] iframe.is-md').waitFor()
    assert.equal(await p.locator('[data-key="p1"] .is-bs').getAttribute('title'), 'Recolher o trecho')
    const frameEl = await p.locator('.is-blk[data-block="p1"] iframe.is-md').elementHandle()
    const frame = (await frameEl!.contentFrame())!
    await frame.locator('#root table').waitFor()
    assert.equal(await frame.locator('#root table td', { hasText: 'pronta' }).count(), 1, 'the table is rendered')
    assert.equal(await frame.locator('#root a[href="https://example.com/docs"]').count(), 1, 'the link is rendered')
    const said = await frame.locator('#root').innerText()
    assert.ok(said.includes('#geral') && said.includes('C:/Windows/win.ini'), `the channel and the file path are in the text: ${said}`)

    // ---- 2. the person presses the text and edits it; the agent reads the new text -----------------------------------------------
    await frame.locator('#root td').first().click()
    await p.locator('.is-blk[data-block="p1"] .md-editor').waitFor()
    assert.equal((await editors()).dom, 1)
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' E mais uma linha do Guga.')
    await p.locator('.is-t').click()
    await until(async () => String((await asDona('read', { issue: made.number, item: 'p1' })).block ?? '').includes('mais uma linha do Guga'), 20_000, 'the agent\'s read to bring the edited block')
    const tableKept = String((await asDona('read', { issue: made.number, item: 'p1' })).block ?? '')
    assert.ok(tableKept.includes('| tabela | pronta |'), 'the rest of the block is as it was')

    // ---- 3. a second editor closes the first --------------------------------------------------------------------------------------
    await p.locator('[data-key="p2"]').click({ button: 'right' })
    await page.locator('#ctx-menu li', { hasText: 'Escrever um trecho' }).click()
    await p.locator('.is-blk[data-block="p2"] .md-editor').waitFor()
    await until(async () => (await editors()).dom === 1, 10_000, 'the first editor to be closed')
    assert.deepEqual(await editors(), { slot: 1, dom: 1, holder: `${id}|p2` })
    assert.equal((await snap(id)).blocks.editing, 'p2')
    assert.equal(await p.locator('.is-blk[data-block="p1"] .md-editor').count(), 0, 'p1 is back to reading')
    await page.keyboard.type('Passos do segundo item.')
    // The description takes the editor from it: p2 is saved first.
    await p.locator('.is-dsc').click()
    const descEl = await p.locator('.is-desc iframe.is-md').elementHandle()
    const descFrame = (await descEl!.contentFrame())!
    await descFrame.locator('#root p', { hasText: 'Texto da descrição' }).click()
    await p.locator('.is-desc .md-editor').waitFor()
    await until(async () => (await editors()).dom === 1 && (await editors()).holder === `${id}|#descricao`, 10_000, 'the description to hold the one editor')
    assert.equal((await snap(id)).descriptionEditing, true)
    assert.equal(String((await asDona('read', { issue: made.number, item: 'p2' })).block ?? ''), 'Passos do segundo item.', 'p2 was saved when the editor was taken')
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' Mais do Guga.')
    await p.locator('.is-t').click()
    await until(async () => String((await req('read', { issue: id })).description).includes('Mais do Guga'), 20_000, 'the description to be saved')
    // Back to reading everywhere: no editor is left live.
    await page.evaluate(i => window.__tether.ext!.issues!.issueBlock(i, 'p1', 'write'), id)
    await p.locator('.is-blk[data-block="p1"] .md-editor').waitFor()
    await until(async () => (await editors()).dom === 1 && !(await snap(id)).descriptionEditing, 10_000, 'one editor again')

    // ---- 5. a pasted image in the open editor becomes an attachment, its link in the text ----------------------------------------
    await page.evaluate(b64 => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      const file = new File([bytes], 'image.png', { type: 'image/png' })
      const dt = new DataTransfer()
      dt.items.add(file)
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      document.querySelector('.is-blk[data-block="p1"] .is-blk-ed')!.dispatchEvent(ev)
    }, PNG_B64)
    await until(async () => /Captura de tela .*\.png/.test(((await req('read', { issue: id })).attachments ?? []).map((a: any) => a.name).join('|')), 20_000, 'the image to be attached')
    await until(async () => /\[Captura de tela [^\]]*\.png\]\(<.*attachments\/Captura de tela [^>]*\.png>\)/.test(String((await asDona('read', { issue: made.number, item: 'p1' })).block ?? '')), 20_000, 'the link to be in the saved text')

    // ---- 4. attachments ------------------------------------------------------------------------------------------------------------
    const dir = join(home, 'arquivos')
    mkdirSync(join(dir, 'sub'), { recursive: true })
    writeFileSync(join(dir, 'relatorio.txt'), 'conteúdo inofensivo do relatório')
    writeFileSync(join(dir, 'sub', '.env'), 'NADA=1')
    await page.evaluate(([i, f]) => window.__tether.ext!.issues!.issueAttach(i, [f]), [id, join(dir, 'relatorio.txt')] as const)
    const files = p.locator('.is-fs.files')
    await files.waitFor()
    assert.equal(await files.locator('[data-files="head"]').getAttribute('aria-expanded'), 'true', 'open by default: the rows are drawn')
    const row = files.locator('.is-at', { hasText: 'relatorio.txt' })
    await row.waitFor()
    // The row: the size is in the name's tip, who and when are their own spans, and a file with no mark has no `.is-at-m`.
    const tip = (await row.locator('.is-at-n').getAttribute('title')) ?? ''
    assert.match(tip, /bytes|KB/, `size in the name's tip: ${tip}`)
    assert.equal(await row.locator('.is-at-m').count(), 0, 'no mark: no mark span')
    assert.equal(await row.locator('.is-at-by').count(), 1, 'who (and when) are in their span')
    assert.ok(((await row.locator('.is-at-t').getAttribute('title')) ?? '').startsWith('hoje'), 'when: today, in the time tip')
    // The head folds the section (the rows go) and opens it again.
    await files.locator('[data-files="head"]').click()
    await until(async () => (await files.locator('.is-at').count()) === 0, 10_000, 'the folded section to draw no row')
    await files.locator('[data-files="head"]').click()
    await row.waitFor()
    await page.evaluate(([i, f]) => window.__tether.ext!.issues!.issueAttach(i, [f]), [id, join(dir, 'sub', '.env')] as const)
    await p.locator('.is-anote').waitFor()
    const refusal = await p.locator('.is-anote .is-ne-t').innerText()
    assert.match(refusal, /nome de segredo/, `the daemon's sentence: ${refusal}`)
    assert.ok(!(await req('read', { issue: id })).attachments.some((a: any) => a.name === '.env'), 'the .env was not attached')
    // Detach by the row's menu (right click): the file is moved to attachments/.removed, not deleted.
    await row.click({ button: 'right' })
    await page.locator('#ctx-menu li', { hasText: 'Tirar da issue' }).click()
    await row.waitFor({ state: 'detached' })
    const folder = (await req<{ path: string }>('path', { issue: id })).path
    assert.ok(existsSync(join(folder, '.removed', 'relatorio.txt')), 'moved to .removed')
    assert.ok(!readdirSync(folder).includes('relatorio.txt'), 'no longer in the folder')

    // ---- 6. the measure: 1, 5 and 20 blocks open in reading ----------------------------------------------------------------------
    const bigMade = await asDona('create', { title: 'Vinte trechos', plan: Array.from({ length: 20 }, (_, i) => `item ${i + 1}`).join('\n') })
    const big = { summary: { id: bigMade.issue as string, number: bigMade.number as number } }
    for (let n = 1; n <= 20; n++) await req('block', { issue: big.summary.number, item: `p${n}`, text: `${BLOCK_MD}\n\nItem ${n}.` })
    await follow(`tether://issue/${big.summary.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), big.summary.id)
    const bp = pane('Vinte trechos')
    await bp.locator('[data-key="p20"] .is-bs').waitFor()
    const table: string[] = ['blocos abertos | tempo p/ abrir | memória do app (MB) | memória da janela (MB)']
    const base = await metrics()
    table.push(`0 (linhas com sinal, fechados) | - | ${base.mb} | ${base.renderer}`)
    let open = 0
    for (const n of [1, 5, 20]) {
      const t0 = Date.now()
      for (; open < n; open++) await page.evaluate(([i, item]) => window.__tether.ext!.issues!.issueBlock(i, item, 'toggle'), [big.summary.id, `p${open + 1}`] as const)
      await until(async () => (await snap(big.summary.id)).blocks.frames === n, 60_000, `${n} readers`)
      for (let k = 1; k <= n; k++) {
        const f = (await (await bp.locator(`.is-blk[data-block="p${k}"] iframe.is-md`).elementHandle())!.contentFrame())!
        await f.locator('#root table').waitFor()
      }
      const ms = Date.now() - t0
      await sleep(1000)
      const m = await metrics()
      table.push(`${n} | ${ms} ms | ${m.mb} | ${m.renderer}`)
    }
    assert.equal((await editors()).dom, 0, 'reading only: no live editor')
    // Close all 20 again (the same gesture): the readers go, and the window comes back near where it was with them closed.
    const tc = Date.now()
    for (let n = 1; n <= 20; n++) await page.evaluate(([i, item]) => window.__tether.ext!.issues!.issueBlock(i, item, 'toggle'), [big.summary.id, `p${n}`] as const)
    await until(async () => (await snap(big.summary.id)).blocks.frames === 0, 60_000, 'the 20 readers to go')
    assert.equal(await bp.locator('.is-blk').count(), 0, 'closed: nothing mounted again')
    await sleep(1000)
    const closed = await metrics()
    table.push(`20 fechados de novo | ${Date.now() - tc} ms | ${closed.mb} | ${closed.renderer}`)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('HeapProfiler.collectGarbage')
    await sleep(1000)
    const closedGc = await metrics()
    table.push(`20 fechados de novo, depois do GC | - | ${closedGc.mb} | ${closedGc.renderer}`)
    console.log(`\nMEDIDA (o app escondido):\n${table.join('\n')}\n`)
    // Tolerance: the window with the 20 closed again (after a GC) is within 25 MB of the closed baseline read before any block was opened
    // (the baseline was read with no GC; what stays after closing is the warmed-up markdown engine and caches, 13 MB in the measured run).
    assert.ok(closedGc.renderer <= base.renderer + 25, `the window comes back near the closed baseline: ${closedGc.renderer} MB vs ${base.renderer} MB (+25 allowed)`)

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
