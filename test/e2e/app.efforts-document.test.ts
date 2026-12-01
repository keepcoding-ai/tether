// E2E of the effort pane's document (M3 T7): a tetherd in this process on a private home and pipe, with the real channels and the real
// efforts record on its door and one fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM); the real app on the same pipe,
// hidden window. Nothing touches the person's tether.
//   1. the body is drawn as markdown (task boxes included); "Editar" opens Monaco, Ctrl+S saves (the file in the home has the text);
//      a change from outside while editing is told ("mudou por fora") and the person keeps hers;
//   2. attachments: by the request, by the button (the picker's answer is the test's), a thumbnail for an image, rename in place, take
//      out (the list loses it and the file is in the hidden folder); a drop with no file on disk behind it is told;
//   3. Activity: a note goes to the top; an agent moving the status adds "ana moveu para Andando" without repainting the other lines;
//      the filter Anotações hides the changes; "Carregar mais" brings the older lines.
// Run alone: node --test test/e2e/app.efforts-document.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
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
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import { noteEffort, setEffort, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { EffortSnapshot } from '../../extensions/efforts/renderer/effort-pane.ts'
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    open(): void
    snapshot(): WorkbenchSnapshot | undefined
    effort(id: string): EffortSnapshot | undefined
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m3'
/** A 1x1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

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

test('efforts document: body (markdown, Monaco, conflict), attachments, Activity', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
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
      env.OPEN_STREAM = '0'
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
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: { emit: () => {} }, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const waitEffort = async (id: string, what: string, fn: (s: EffortSnapshot) => boolean, ms = 15_000): Promise<EffortSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await page.evaluate(i => window.__tether.ext.efforts.effort(i), id)
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const wb = async (what: string, fn: (s: WorkbenchSnapshot) => boolean): Promise<WorkbenchSnapshot> => {
      const end = Date.now() + 15_000
      for (;;) {
        const s = await page.evaluate(() => window.__tether.ext.efforts.snapshot())
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }

    const body = '## Plano\n\n- [x] ligar para o mestre\n- [ ] medir a laje\n\nTexto com **negrito**.\n'
    const id = (await request('create', { title: 'Reforma da laje', owner: ana, body })).id as string
    const file = join(home, 'efforts', id, 'EFFORT.md')
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await wb('loaded', s => s.loaded)
    await page.locator(`.ef-card[data-effort="${id}"]`).click()
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), id)
    await waitEffort(id, 'loaded', x => x.loaded && x.title !== '')

    // ---- 1. the body: drawn, edited, saved; a change from outside while editing is told ----
    console.log('step 1')
    let s = await waitEffort(id, 'body drawn', x => x.body.checkboxes === 2 && x.body.text.includes('Plano'))
    assert.ok(s.body.text.includes('negrito') && !s.body.text.includes('**'), s.body.text)
    assert.equal(s.body.editing, false)
    await page.locator('.ef-bd-edit').click()
    await waitEffort(id, 'editor open', x => x.body.editing)
    await page.locator('.ef-bd-editor .monaco-editor').click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('## Novo plano de obra')
    s = await waitEffort(id, 'draft typed', x => x.body.draft === '## Novo plano de obra')
    await page.screenshot({ path: join(SHOTS, 'efforts-corpo-editando.png') })
    // From outside, while editing: told, and nothing is overwritten.
    await request('write', { effort: id, body: 'texto por fora' })
    s = await waitEffort(id, 'conflict told', x => x.body.conflict)
    assert.equal(s.body.draft, '## Novo plano de obra', 'the draft is untouched')
    assert.equal(readFileSync(file, 'utf8').includes('texto por fora'), true)
    await page.getByRole('button', { name: 'Manter a minha' }).click()
    await waitEffort(id, 'conflict answered', x => !x.body.conflict)
    await page.keyboard.press('Control+S')
    s = await waitEffort(id, 'saved and drawn', x => !x.body.editing && x.body.text.includes('Novo plano de obra'))
    assert.equal(readFileSync(file, 'utf8').includes('## Novo plano de obra'), true, 'the file has the text')
    assert.equal(readFileSync(file, 'utf8').includes('texto por fora'), false)
    // Cancel throws the draft away.
    await page.locator('.ef-bd-edit').click()
    await waitEffort(id, 'editor open again', x => x.body.editing)
    await page.keyboard.type('lixo')
    await page.locator('.ef-bd-cancel').click()
    s = await waitEffort(id, 'cancelled', x => !x.body.editing)
    assert.equal(s.body.text.includes('lixo'), false)
    assert.equal(readFileSync(file, 'utf8').includes('lixo'), false)

    // ---- 2. attachments ----
    console.log('step 2')
    const planta = join(home, 'planta.txt')
    const print = join(home, 'print.png')
    const extra = join(home, 'orcamento.txt')
    await writeFile(planta, 'planta baixa')
    await writeFile(print, PNG)
    await writeFile(extra, 'orçamento')
    await request('attach', { effort: id, path: planta })
    await request('attach', { effort: id, path: print })
    s = await waitEffort(id, 'two attachments', x => x.attachments.count === 2)
    assert.deepEqual(s.attachments.names, ['planta.txt', 'print.png'])
    assert.deepEqual(s.attachments.kinds, ['texto', 'imagem'])
    s = await waitEffort(id, 'thumbnail of the image', x => x.attachments.thumbs.includes('print.png'))
    // The button: the system's picker answers with a file of the test.
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as unknown as typeof dialog.showOpenDialog }, extra)
    await page.getByRole('button', { name: 'Adicionar anexo' }).click()
    s = await waitEffort(id, 'attached by the button', x => x.attachments.names.includes('orcamento.txt'))
    assert.ok(existsSync(join(home, 'efforts', id, 'attachments', 'orcamento.txt')))
    // A secret's name is refused in plain words.
    await writeFile(join(home, '.env'), 'X=1')
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as unknown as typeof dialog.showOpenDialog }, join(home, '.env'))
    await page.getByRole('button', { name: 'Adicionar anexo' }).click()
    s = await waitEffort(id, 'secret refused', x => x.attachments.note.includes('segredo'))
    assert.equal(s.attachments.names.includes('.env'), false)
    // A drop with no file on disk behind it (a synthetic File) is told.
    await page.evaluate(() => {
      const dt = new DataTransfer()
      dt.items.add(new File(['x'], 'solto.txt'))
      document.querySelector('.ef-place-attachments')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    })
    s = await waitEffort(id, 'drop told', x => x.attachments.note.includes('lugar no disco'))
    // Rename in place.
    await page.getByRole('button', { name: 'Renomear orcamento.txt' }).click()
    await page.locator('.ef-at-input').fill('orcamento-v1.txt')
    await page.locator('.ef-at-input').press('Enter')
    s = await waitEffort(id, 'renamed', x => x.attachments.names.includes('orcamento-v1.txt') && !x.attachments.names.includes('orcamento.txt'))
    await page.screenshot({ path: join(SHOTS, 'efforts-anexos.png') })
    // Take out: the list loses it, the file goes to the hidden folder.
    await page.getByRole('button', { name: 'Tirar planta.txt' }).click()
    s = await waitEffort(id, 'taken out', x => !x.attachments.names.includes('planta.txt'))
    assert.equal(existsSync(join(home, 'efforts', id, 'attachments', 'planta.txt')), false)
    assert.equal(existsSync(join(home, 'efforts', id, 'attachments', '.removed', 'planta.txt')), true, 'kept in the hidden folder')
    assert.equal(s.attachments.count, 2)
    // "ver como arquivo" is on (not clicked: it would open the person's program).
    assert.equal(await page.locator('.ef-ep-asfile').isDisabled(), false)
    const where = await request('path', { effort: id, attachment: 'print.png' })
    assert.ok(where.path.endsWith('print.png'))

    // ---- 3. Activity ----
    console.log('step 3')
    s = await waitEffort(id, 'activity read', x => x.activity.rows.length > 0)
    await page.locator('.ef-ac-input').fill('Cuidado com a viga do fundo')
    await page.getByRole('button', { name: 'Anotar', exact: true }).click()
    s = await waitEffort(id, 'note on top', x => x.activity.rows[0]?.kind === 'note' && x.activity.rows[0].text === 'Cuidado com a viga do fundo')
    assert.equal(s.activity.rows[0]!.who, 'você')
    assert.equal(s.activity.draft, '', 'the field is cleared')
    // The agent moves the status: the line comes, and the lines already there are not repainted.
    await page.evaluate(() => { for (const n of document.querySelectorAll('.ef-ac-item')) (n as any).__seen = true })
    await setEffort(ctx, { id: ana, name: 'ana' }, id, { status: 'doing' })
    s = await waitEffort(id, 'ana moved it', x => x.activity.rows[0]?.text === 'moveu para Andando')
    assert.equal(s.activity.rows[0]!.who, 'ana')
    const kept = await page.evaluate(() => Array.from(document.querySelectorAll('.ef-ac-item')).filter(n => (n as any).__seen === true).length)
    assert.ok(kept >= 3, `the older lines kept their nodes (${kept})`)
    assert.ok(s.activity.rows.some(r => r.text === 'adicionou o anexo print.png' && r.who === 'você'))
    assert.ok(s.activity.rows.some(r => r.text === 'tirou o anexo planta.txt'))
    assert.ok(s.activity.rows.some(r => r.text === 'mudou o corpo'))
    // The filter.
    await page.getByRole('tab', { name: 'Anotações' }).click()
    s = await waitEffort(id, 'only notes', x => x.activity.filter === 'notes' && x.activity.rows.length === 1)
    assert.equal(s.activity.rows[0]!.kind, 'note')
    await page.getByRole('tab', { name: 'Mudanças' }).click()
    s = await waitEffort(id, 'only changes', x => x.activity.filter === 'changes' && x.activity.rows.every(r => r.kind === 'change'))
    await page.getByRole('tab', { name: 'Tudo' }).click()
    await page.locator('.ef-place-activity').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SHOTS, 'efforts-atividades.png') })

    // ---- 4. an effort with a long log: the pane reads the newest lines and "Carregar mais" brings the older ones by the cursor ----
    console.log('step 4')
    const long = (await request('create', { title: 'Obra antiga', owner: ana })).id as string
    for (let i = 0; i < 70; i++) await noteEffort(ctx, { id: ana, name: 'ana' }, long, `anotação ${i}`)
    await page.evaluate(i => (window.__tether.ext.efforts as any).openEffort(i), long)
    s = await waitEffort(long, 'newest lines', x => x.loaded && x.activity.rows[0]?.text === 'anotação 69')
    assert.equal(s.activity.more, true)
    assert.equal(s.activity.total, 72)
    const before = s.activity.rows.length
    await page.getByRole('button', { name: 'Carregar mais' }).last().click()
    s = await waitEffort(long, 'older lines loaded', x => x.activity.rows.length > before)
    assert.equal(s.activity.more, true, 'a page is 50 lines: the first two are still older')
    await page.getByRole('button', { name: 'Carregar mais' }).last().click()
    s = await waitEffort(long, 'the first lines loaded', x => x.activity.rows.some(r => r.text === 'criou a frente “Obra antiga”'))
    assert.equal(s.activity.rows.length, 72)
    assert.equal(s.activity.more, false)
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
