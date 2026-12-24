// E2E of the section "Recursos" of an issue (#139) in the REAL app, showing the six scenes of the approved drawing and taking their
// pictures: a tetherd in this process on a private home and pipe with the real for-agents, channels and issues daemon sides, a fake
// `claude` agent called Nilo (no LLM) that owns the issues, the real app on the same pipe, hidden window. Each scene is one issue,
// made by Nilo's own verbs; what no verb can give (an entry of a folder already `clean`, "hoje, 16:42", "ontem, 17:05") is written
// into items.json of the PRIVATE home, in the shape of the schema (`Used`), before the tab reads it.
// Pictures: scene × (larga, estreita) × (dark, light), and `c4b-…` after "Pedir a Nilo que limpe". The pane takes the width of the
// drawing's frame: 1100 (main's 1132 less its padding) and 348 (a 380 window less its padding).
// The folders of the scenes do not exist on this machine (checked before anything), no place of a folder is ever clicked, and the
// app's clipboard and shell are stubbed. No verb that removes anything is run.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-used.test.ts   (TETHER_* unset; one E2E at a time;
// BOARDS_NO_BUILD=1 skips the build; SHOTS=<folder> changes where the pictures go)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ElectronApplication, Locator, Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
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
import { build, follow, launch, root, sleep } from './boards-kit.ts'
import { killElectron } from './electron.ts'

declare const window: any
declare const document: any

const SHOTS = process.env.SHOTS ?? 'C:/atrium/.tmp/recursos/app'
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' // secret-guard:allow

const TITLE = 'Busca que acha conversas antigas pelo assunto'
const M1 = 'Conferir em conversas reais'
const M2 = 'Conferir no celular'
const M3 = 'Pousar no develop'
const CSV = 'tempos-da-busca.csv'
const WIDTHS = [['larga', 1100], ['estreita', 348]] as const
const THEMES = ['dark', 'light'] as const
const HEIGHT = 1400

// ---- the data of the drawing (recursos.html: R, C, LEFT) -----------------------------------------------------------------------------

/** What is in use, as `resource` takes it. `until`: a milestone by its text, or words. */
interface Use { kind: string; what: string; where: string; undo: string; until: { milestone: string } | { words: string } }
const R = {
  folder: { kind: 'folder', what: 'Cópia de trabalho da busca', where: 'C:/trabalho/busca-antigas', until: { milestone: M3 }, undo: 'apagar a pasta, depois de guardar o que mudou no ramo da issue.' },
  process: { kind: 'process', what: 'Servidor de teste da busca', where: 'localhost:5173', until: { milestone: M1 }, undo: 'parar o processo que Nilo abriu nessa porta.' },
  docker: { kind: 'docker', what: 'Banco de teste com conversas inventadas', where: 'contêiner busca-banco', until: { words: 'até fechar a issue' }, undo: 'parar e remover o contêiner e os dados dele.' },
  tunnel: { kind: 'other', what: 'Túnel para testar a busca no celular', where: 'busca.exemplo.test', until: { milestone: M2 }, undo: 'fechar o túnel e conferir que o endereço parou de responder.' },
} satisfies Record<string, Use>
const LEFT: Use = { kind: 'folder', what: 'Capturas da busca', where: 'C:/trabalho/busca-capturas', until: { words: 'até fechar a issue' }, undo: 'quando tether-performance soltar o arquivo, Nilo apaga a pasta.' }
const LEFT_WHY = 'tether-performance está com um arquivo dela aberto'

/** What ended well, written by hand: `days` ago at `time`, of this machine's clock. */
interface Done { kind: string; what: string; where: string; days: number; time: string; file?: string }
const C = {
  card: { kind: 'folder', what: 'Cópia de trabalho do cartão', where: 'C:/trabalho/cartao', days: 0, time: '11:20' },
  log: { kind: 'file', what: 'Registro dos erros do primeiro teste', where: 'C:/trabalho/busca-erros.log', days: 1, time: '17:05' },
  server: { kind: 'process', what: 'Servidor de teste da busca', where: 'localhost:5173', days: 0, time: '16:42' },
  bank: { kind: 'docker', what: 'Banco de teste com conversas inventadas', where: 'contêiner busca-banco', days: 0, time: '16:43' },
  folder: { kind: 'folder', what: 'Cópia de trabalho da busca', where: 'C:/trabalho/busca-antigas', days: 0, time: '16:44' },
  // The drawing says 16:45 and still names the folder of 16:44 as the last one; the line of this scene is shut, so the hour gives way.
  shots: { kind: 'folder', what: 'Capturas da busca', where: 'C:/trabalho/busca-capturas', days: 0, time: '16:43' },
  times: { kind: 'file', what: 'Medições de tempo da busca', where: 'C:/trabalho/tempos-da-busca.csv', days: 0, time: '16:43', file: CSV },
} satisfies Record<string, Done>

type PlanStates = readonly ['done' | 'doing' | 'planned', 'done' | 'doing' | 'planned', 'done' | 'doing' | 'planned']
interface Spec { plan: PlanStates; use?: Use[]; left?: Use[]; clean?: Done[]; csv?: boolean }

const whenIso = (days: number, time: string): string => {
  const [h, m] = time.split(':').map(Number)
  const d = new Date()
  d.setDate(d.getDate() - days)
  d.setHours(h!, m!, 0, 0)
  return d.toISOString()
}
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()

test('Recursos: the six scenes of the drawing in the real app, with their pictures', { timeout: 900_000 }, async () => {
  for (const p of [...Object.values(R), LEFT, ...Object.values(C)]) {
    if (p.where.startsWith('C:/')) assert.equal(existsSync(p.where), false, `the scenes name no real place, and ${p.where} exists`)
  }
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: (m: string) => logs.push(m) })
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
    assert.ok(await channels.channelsReady()!, 'the channels of this process are open')
    const nilo = (await api.slots.create({ kind: 'claude', cwd: home, name: 'Nilo', desk: 'desk-1' })).slotId
    await waitUntil(() => api.slots.get(nilo)?.status === 'running' && api.slots.readScreen(nilo).data.includes('READY'), 30_000, 'Nilo running')

    const launched = await launch(home, pipe, { TETHER_NO_TRAY: '1' })
    app = launched.app
    const { page, errors } = launched
    // Nothing of this run reaches the machine's clipboard, browser or file manager.
    await app.evaluate(({ ipcMain, clipboard, shell }) => {
      ipcMain.removeAllListeners('clipboard:write')
      ipcMain.on('clipboard:write', () => {})
      ipcMain.removeHandler('clipboard:read')
      ipcMain.handle('clipboard:read', () => '')
      Object.assign(clipboard, { writeText: () => {}, readText: () => '', write: () => {}, writeHTML: () => {}, writeRTF: () => {}, writeImage: () => {}, writeBookmark: () => {}, writeBuffer: () => {}, clear: () => {} })
      Object.assign(shell, { openExternal: async () => {}, openPath: async () => '', showItemInFolder: () => {}, beep: () => {} })
    })
    // A hidden window can owe no frame for seconds, so input and screenshots wait; invalidate forces a repaint.
    await app.evaluate(({ BrowserWindow }) => {
      const timer = setInterval(() => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.invalidate() }, 250)
      timer.unref()
    })
    page.setDefaultTimeout(15_000)
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function')

    // ---- helpers ----------------------------------------------------------------------------------------------------------------------
    const failures: string[] = []
    const check = (ok: boolean, what: string): void => { if (!ok) { failures.push(what); console.log(`FAIL ${what}`) } }
    const same = (got: unknown, want: unknown, what: string): void => check(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
    }
    const req = async (name: string, args: unknown): Promise<any> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined || r.result?.error !== undefined) throw new Error(`issues ${name} (person): ${JSON.stringify(r).slice(0, 400)}`)
      return r.result
    }
    const asNilo = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const file = join(home, `who-${nilo}.json`)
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
          try { data = JSON.parse(text) } catch { rej(new Error(`issues ${name} as Nilo: exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
          if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${name} as Nilo refused; exit ${code}: ${JSON.stringify(data).slice(0, 400)}`))
          else res(data)
        })
      })
    }

    /** Changes items.json of an issue of the private home by hand; the next reading takes it. */
    const hand = (id: string, change: (items: any) => void): void => {
      const file = join(home, 'issues', id, 'items.json')
      const items = JSON.parse(readFileSync(file, 'utf8'))
      change(items)
      items.rev += 1
      items.updated = new Date().toISOString()
      writeFileSync(file, `${JSON.stringify(items, null, 1)}\n`)
    }

    const files = join(home, 'arquivos')
    mkdirSync(files, { recursive: true })
    writeFileSync(join(files, 'como-a-busca-acha.md'), '# Como a busca acha\n\nPelo assunto da conversa.\n')
    writeFileSync(join(files, 'resultado-da-busca.png'), Buffer.from(PNG_B64, 'base64'))
    writeFileSync(join(files, CSV), 'busca,ms\nassunto,120\n')

    /** One issue of the drawing: made, planned, attached and linked by Nilo; what ended well is written by hand. */
    const seed = async (spec: Spec): Promise<string> => {
      const made = await asNilo('create', { title: TITLE, owner: nilo, plan: [M1, M2, M3].join('\n') })
      const id: string = made.issue
      const planIds = new Map<string, string>((await req('read', { issue: id })).plan.map((p: any) => [p.text, p.id]))
      // The newest comes first on the screen, so the drawing's order is attached backwards.
      for (const name of [...(spec.csv ? [CSV] : []), 'resultado-da-busca.png', 'como-a-busca-acha.md']) {
        await asNilo('attach', { issue: id, path: join(files, name) })
        await sleep(1100)
      }
      const add = [...(spec.use ?? []), ...(spec.left ?? [])].map(u => ({ what: u.what, kind: u.kind, where: u.where, undo: u.undo, until: 'milestone' in u.until ? planIds.get(u.until.milestone)! : u.until.words }))
      if (add.length > 0) await asNilo('resource', { issue: id, add })
      for (const l of spec.left ?? []) {
        const entry = (await req('read', { issue: id })).used.find((u: any) => u.text === l.what)
        await asNilo('resource', { issue: id, ids: [entry.id], state: 'left', left: LEFT_WHY })
      }
      // After the links: nothing is linked until a milestone that is already done.
      for (const [i, text] of [M1, M2, M3].entries()) if (spec.plan[i] !== 'planned') await asNilo('item', { issue: id, ids: [planIds.get(text)!], state: spec.plan[i] })
      if (spec.clean) {
        hand(id, (items) => {
          items.used ??= []
          for (const c of spec.clean as Done[]) {
            const at = whenIso(c.days, c.time)
            items.used.push({
              id: `u${items.next++}`, text: c.what, at, by: nilo, byName: 'Nilo', updated: at, kind: c.kind, where: c.where,
              ...(c.kind === 'folder' || c.kind === 'file' ? {} : { undo: 'desfazer.' }), until: { words: 'até fechar a issue' },
              state: c.file ? 'kept' : 'clean', endedAt: at, endedBy: nilo, endedByName: 'Nilo', ...(c.file ? { file: c.file } : {}),
            })
          }
        })
      }
      return id
    }

    const paneOf = (id: string): Locator => page.locator(`.pane-shell[data-pane="issue:${id}"] .is-pane`)
    const open = async (id: string, url = `tether://issue/${id}`): Promise<Locator> => {
      await follow(app!, url)
      await page.waitForFunction(p => window.__tether.panelIds().includes(p), `issue:${id}`, { timeout: 20_000 })
      await page.evaluate(p => window.__tether.activatePanel(p), `issue:${id}`)
      const pane = paneOf(id)
      await pane.locator('.is-t', { hasText: TITLE }).waitFor({ timeout: 20_000 })
      await pane.locator('.is-fs.files .is-at').first().waitFor({ timeout: 20_000 })
      return pane
    }
    const close = async (id: string): Promise<void> => {
      await page.evaluate(p => window.__tether.closePanel(p), `issue:${id}`)
      await page.mouse.move(2, 2)
    }

    const setTheme = async (t: (typeof THEMES)[number]): Promise<void> => {
      await page.evaluate(x => window.tether.setTheme(x), t)
      await page.waitForFunction(x => document.documentElement.dataset.theme === x, t)
      await sleep(300)
    }
    /** Makes the tab `target` px wide: the window is what is set, so what is around the tab is measured and added. */
    const size = async (pane: Locator, target: number): Promise<void> => {
      let width = target + 60
      let got = 0
      for (let i = 0; i < 5; i++) {
        await app!.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(w!, h!) }, [width, HEIGHT])
        await sleep(600)
        got = Math.round(await pane.evaluate((e: any) => e.getBoundingClientRect().width))
        if (got === target) return
        width += target - got
      }
      check(Math.abs(got - target) <= 2, `the tab is ${got}px wide, not the drawing's ${target}px`)
    }
    const shoot = async (path: string, part?: Locator): Promise<void> => {
      await page.mouse.move(2, 2)
      await sleep(300)
      const b = part ? (await part.boundingBox({ timeout: 40_000 }))! : undefined
      const take = (): Promise<unknown> => page.screenshot({ path, timeout: 40_000, ...(b ? { clip: { x: Math.floor(b.x), y: Math.floor(b.y), width: Math.ceil(b.width), height: Math.ceil(b.height) } } : {}) })
      // A hidden window may owe its frame to the capture: ask it to paint again and take it once more.
      await take().catch(async () => {
        await app!.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.invalidate() })
        await take()
      })
    }
    /**
     * The scene in both widths and both themes. `window`: the whole page (the window of scene 4 is over the app, not inside the tab),
     * else the tab, with the section "Recursos" whole in it.
     */
    const photos = async (name: string, pane: Locator, o: { window?: boolean; section?: boolean } = {}): Promise<void> => {
      for (const [word, width] of WIDTHS) {
        await size(pane, width)
        if (o.section !== false) {
          const sec = pane.locator('section.is-fs.used')
          const inside = (): Promise<boolean> => sec.evaluate((s: any) => { const a = s.getBoundingClientRect(), b = s.closest('.is-pane').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 })
          await pane.evaluate((e: any) => { e.scrollTop = 0 })
          if (!(await inside())) await sec.evaluate((s: any) => s.scrollIntoView({ block: 'end' }))
          if (!o.window) check(await inside(), `${name} ${word}: the section Recursos is not whole in the tab`)
          if (word === 'estreita') {
            const [sw, cw] = await sec.evaluate((s: any) => [s.scrollWidth, s.clientWidth])
            check(sw! <= cw!, `${name}: the section overflows sideways in the narrow width (${sw} > ${cw})`)
          }
        }
        for (const theme of THEMES) {
          await setTheme(theme)
          await shoot(join(SHOTS, `${name}-${word}-${theme}.png`), o.window ? undefined : pane)
        }
      }
      await size(pane, WIDTHS[0][1])
      await setTheme('dark')
    }

    /** What the section says, part by part. */
    const said = async (pane: Locator): Promise<{ head: string; names: string[]; places: string[]; notes: string[]; how: string[]; line: string; cleanNames: string[]; cleanLines: string[] }> => {
      const sec = pane.locator('section.is-fs.used')
      const all = async (sel: string): Promise<string[]> => (await sec.locator(sel).allTextContents()).map(flat)
      return {
        head: (await all('.is-fh-n'))[0] ?? '', names: await all('.is-rs-n'), places: await all('.is-rs:not(.clean) .is-rs-s'), notes: await all('.is-rs-o'), how: await all('.is-rs-h'),
        line: (await all('.is-rs-e'))[0] ?? '', cleanNames: await all('.is-rs.clean .is-rs-c'), cleanLines: await all('.is-rs.clean .is-rs-s'),
      }
    }
    const scene = async (name: string, run: () => Promise<void>): Promise<void> => {
      const t0 = Date.now()
      try { await run() } catch (e) {
        check(false, `${name}: stopped: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 4).join(' / ')}`)
        await page.keyboard.press('Escape').catch(() => {})
      }
      console.log(`${name}: ${Date.now() - t0} ms`)
    }

    const PLACE = {
      folder: `C:\\trabalho\\busca-antigas · até o fim de “${M3}”`,
      process: `localhost:5173 · até o fim de “${M1}”`,
      docker: 'contêiner busca-banco · até fechar a issue',
      tunnel: `busca.exemplo.test · até o fim de “${M2}”`,
    }

    // ---- 1. in progress ----------------------------------------------------------------------------------------------------------------
    await scene('c1', async () => {
      const id = await seed({ plan: ['doing', 'planned', 'planned'], use: [R.folder, R.process, R.docker, R.tunnel], clean: [C.log, C.card] })
      let pane = await open(id)
      const rows = pane.locator('section.is-fs.used .is-rs:not(.clean)')
      await rows.nth(3).waitFor()
      await rows.first().locator('.is-rs-n').click()
      const s = await said(pane)
      same(s.head, '4 em uso', 'c1 head')
      same(s.names, [R.folder.what, R.process.what, R.docker.what, R.tunnel.what], 'c1 names')
      same(s.places, [PLACE.folder, PLACE.process, PLACE.docker, PLACE.tunnel], 'c1 places')
      same(s.how, [`Como se desfaz: ${R.folder.undo}`], 'c1 how it is undone')
      same(s.line, '2 limpos, o último: cópia de trabalho do cartão', 'c1 line of the clean ones')
      await photos('c1', pane)

      // "Discutir" of a row: this issue has no channel, so the menu that gives it one opens (or the citation goes to the channel).
      const row = rows.first()
      await row.hover()
      await row.locator('.is-ia > [data-do="issues.discuss"]').click()
      const menu = page.locator('#ctx-menu', { hasText: 'Onde vocês conversam?' })
      const quote = page.locator('.ch-reply.quote')
      await until(async () => (await menu.isVisible()) || (await quote.first().isVisible()), 8_000, 'the menu of the channel or the citation')
      await page.keyboard.press('Escape')
      await close(id)

      // The link of an entry opens the issue with its row in view. The ids share the issue's counter, so the first one is read.
      const first: string = (await req('read', { issue: id })).used[0].id
      await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1160, 500) })
      pane = await open(id, issueUrl(id, first))
      const linked = pane.locator(`.is-rs[data-res="${first}"]`)
      await linked.waitFor()
      await until(() => linked.evaluate((e: any) => { const a = e.getBoundingClientRect(), b = e.closest('.is-pane').getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom }), 8_000, `the row of ${first} in view`)
      await close(id)
    })

    // ---- 2. a milestone ended --------------------------------------------------------------------------------------------------------------
    await scene('c2', async () => {
      const id = await seed({ plan: ['done', 'doing', 'planned'], use: [R.folder, R.process, R.docker, R.tunnel], clean: [C.log, C.card] })
      const pane = await open(id)
      await pane.locator('section.is-fs.used .is-rs-o').waitFor()
      const s = await said(pane)
      same(s.head, '4 em uso', 'c2 head')
      same(s.names, [R.process.what, R.folder.what, R.docker.what, R.tunnel.what], 'c2 names: what is owed first')
      same(s.places, [`localhost:5173 · servia até o fim de “${M1}”`, PLACE.folder, PLACE.docker, PLACE.tunnel], 'c2 places')
      same(s.notes, ['O marco terminou. Nilo foi avisado para desfazer.'], 'c2 asked back')
      same(s.line, '2 limpos, o último: cópia de trabalho do cartão', 'c2 line of the clean ones')
      await photos('c2', pane)
      await close(id)
    })

    // ---- 3. the cleaning happened ----------------------------------------------------------------------------------------------------------
    await scene('c3', async () => {
      const id = await seed({ plan: ['done', 'done', 'done'], left: [LEFT], clean: [C.server, C.bank, C.times, C.folder], csv: true })
      const pane = await open(id)
      await pane.locator('section.is-fs.used .is-rs-more').click()
      await pane.locator('section.is-fs.used .is-rs.clean').nth(3).waitFor()
      const s = await said(pane)
      same(s.head, '1 deixado para trás', 'c3 head')
      same(s.names, [LEFT.what], 'c3 names')
      same(s.notes, [`Deixada para trás: ${LEFT_WHY}.`], 'c3 why it stayed')
      same(s.line, '4 limpos', 'c3 line open')
      same(s.cleanNames, [C.server.what, C.bank.what, C.times.what, C.folder.what], 'c3 clean names')
      same(s.cleanLines, ['parado hoje, 16:42', 'removido hoje, 16:43', `guardado como anexo: ${CSV}`, 'apagada hoje, 16:44'], 'c3 clean lines')
      await photos('c3', pane)
      await close(id)
    })

    // ---- 4. closing with something in use ----------------------------------------------------------------------------------------------------
    await scene('c4', async () => {
      // The drawing names the card's folder as the last clean one, so the server ended before it.
      const id = await seed({ plan: ['done', 'doing', 'planned'], use: [R.folder, R.docker, R.tunnel], clean: [{ ...C.server, time: '11:00' }, C.card] })
      const pane = await open(id)
      await pane.locator('section.is-fs.used .is-rs').nth(2).waitFor()
      const s = await said(pane)
      same(s.head, '3 em uso', 'c4 head')
      same(s.names, [R.folder.what, R.docker.what, R.tunnel.what], 'c4 names')
      same(s.line, '2 limpos, o último: cópia de trabalho do cartão', 'c4 line of the clean ones')

      const askToClose = async (): Promise<void> => {
        await pane.locator('.ab-more').first().click()
        const row = page.locator('#ctx-menu li[data-row-id="issues.close"]')
        await page.locator('#ctx-menu').waitFor()
        if (!(await row.isVisible())) { const subs = page.locator('#ctx-menu li.sub'); for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); if (await row.isVisible()) break } }
        await row.click()
      }
      const stageNow = async (): Promise<string> => (await req('read', { issue: id })).summary.stage

      await size(pane, WIDTHS[0][1])
      await askToClose()
      const win = page.getByRole('dialog').filter({ hasText: 'Ainda não dá para fechar: 3 em uso' })
      await win.waitFor()
      await win.getByRole('button', { name: 'Conversar sobre isso' }).waitFor()
      const ask = win.getByRole('button', { name: 'Pedir a Nilo que limpe' })
      await ask.waitFor()
      check((await stageNow()) !== 'closed', 'c4: the issue stays open')
      await photos('c4', pane, { window: true, section: false })

      const heard = (): string => ['echo', 'chan'].map(k => { const f = join(home, `${k}-${nilo}.log`); return existsSync(f) ? readFileSync(f, 'utf8') : '' }).join('\n')
      const before = heard().length
      await ask.click()
      await until(() => heard().slice(before).includes(id), 30_000, 'the request to clean to reach Nilo')
      await win.locator('.is-ur-n').waitFor()
      await photos('c4b', pane, { window: true, section: false })
      check((await stageNow()) !== 'closed', 'c4: the issue stays open after the request')
      await win.getByRole('button', { name: 'Voltar para a issue' }).click()
      await win.waitFor({ state: 'hidden' })

      // Nilo gives everything back. The folder never existed, so its end is written; the others Nilo says by its own verb.
      const used: any[] = (await req('read', { issue: id })).used.filter((u: any) => u.state === 'in-use')
      hand(id, (items) => {
        const at = new Date().toISOString()
        items.used = items.used.map((u: any) => (u.state === 'in-use' && u.kind === 'folder' ? { ...u, state: 'clean', updated: at, endedAt: at, endedBy: nilo, endedByName: 'Nilo' } : u))
      })
      await asNilo('resource', { issue: id, ids: used.filter(u => u.kind !== 'folder').map(u => u.id), state: 'clean' })
      await askToClose()
      await until(async () => (await stageNow()) === 'closed', 15_000, 'the issue to close with everything clean')
      await close(id)
    })

    // ---- 5. the closed issue -------------------------------------------------------------------------------------------------------------------
    await scene('c5', async () => {
      const id = await seed({ plan: ['done', 'done', 'done'], clean: [C.server, C.bank, C.times, C.shots, C.folder], csv: true })
      await req('close', { issue: id })
      const pane = await open(id)
      await pane.locator('section.is-fs.used .is-rs-more').waitFor()
      const s = await said(pane)
      same(s.head, 'tudo limpo', 'c5 head')
      same(s.names, [], 'c5 nothing in use')
      same(s.line, '5 limpos, o último: cópia de trabalho da busca', 'c5 line of the clean ones')
      await photos('c5', pane)
      await close(id)
    })

    // ---- 6. an issue that never used anything ------------------------------------------------------------------------------------------------------
    await scene('c6', async () => {
      const id = await seed({ plan: ['doing', 'planned', 'planned'] })
      const pane = await open(id)
      same(await pane.locator('section.is-fs.used:visible').count(), 0, 'c6: no section Recursos')
      await photos('c6', pane, { section: false })
      await close(id)
    })

    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    check(bad.length === 0, `errors in the page: ${bad.join('\n')}`)
    console.log(`pictures in ${SHOTS}`)
    assert.deepEqual(failures, [], failures.join('\n'))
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
