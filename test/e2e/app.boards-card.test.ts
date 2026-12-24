// E2E of the board's card (extensions/boards, issue #132) in the REAL app: private home and pipe, hidden offscreen window, the app's
// own tetherd, three stand-in soul agents (a node script that only sleeps), no LLM. It proves what no unit test reaches: the wiring.
//   1. card: the plan's number is the issue's own; ONE strip goes where the pointer or the keyboard is; Copiar link, Discutir; right
//      click, "⋯" and M open the same menu; Alt+click peeks, a click opens; Esc gives the focus back;
//   2. identity: the owner is one button (engine, emblem or letter, name) to the agent's tab; peek, its menu, live rename and emblem;
//   3. compact: flipped in the board's ⋯, followed by a second place, kept in the record and by a reborn pane; measured;
//   4. list: the "plano" column at three widths, the strip, the row's and the batch's menus, Space and T/O/D;
//   5. panel: the plan, the strip, the issue's menu, the words of "Impedidas";
//   6. numbers: elements per card, row, line and strip; no request on hover, focus or a repaint;
//   7. impeded (#138): whose turn it is and why, the link to the awaited issue, one section of the panel, and their photos;
//   photos, dark and light, to C:/atrium/.tmp/board-card-shots/ (app-*.png, and study-*.png of the approved design, to compare).
// Every scene runs even when an earlier one failed; the test fails at the end with the whole list.
// The clipboard is the machine's and is never read or written: right after the launch the app's two clipboard channels (and the
// clipboard and shell methods behind them) are replaced in the test app's main process by ones that keep the text in a global.
// Run alone: node --test test/e2e/app.boards-card.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Locator, Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { OPEN_STAGES } from '../../extensions/boards/filter-rules.ts'
import { dueWords } from '../../extensions/issues/hold-view.ts'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import type { IssueFinder } from '../../extensions/issues/rules.ts'
import { issueFrontMatter, type HoldArgs, type Issue } from '../../extensions/issues/schema.ts'
import { killTestPtyd } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { Scene } from '../unit/issues-screen-fixture.ts'
import { ask, build, follow, freeRamGB, launch, Owner, sleep, snap, writeSettings } from './boards-kit.ts'

declare const window: any
declare const document: any
declare const getComputedStyle: any

const SHOTS = 'C:/atrium/.tmp/board-card-shots'
const STUDY = process.env.BOARDS_CARD_STUDY ?? 'C:/atrium/workspace/guga/tether-issue-concept/card.html'
const GLOBAL = 'frame-pads.global'
/** The board's pane in its tab (the second place of scene 3 is in a pad). */
const TAB = '.bd-pane:not(.pad .bd-pane)'
const PAD = '.pad .bd-pane'
const STEP_MS = 40_000

const id = (n: number): string => `i_${String(n).padStart(7, '0')}`
const T42 = 'Busca que acha conversas antigas pelo assunto'
const T57 = 'Avisar quando um agente termina um trabalho longo, sem tirar a pessoa do que ela está lendo nem repetir o aviso em duas telas'
const T61 = 'Instalador não abre em máquina sem internet'
const T64 = 'Trocar o ícone da bandeja no tema claro'
const T70 = 'Resumo do dia por e-mail'
const T75 = 'Guardar o rascunho quando a janela fecha'
const ALL = [42, 57, 61, 64, 70, 75]

/** One milestone per entry, each with one step whose mark sets the milestone's state (the outline's marks: x > ! .). */
const milestones = (steps: string[]): string => steps.map((s, i) => `Marco ${i + 1}\n  ${s}`).join('\n')

interface Seed { number: number; title: string; tags: string[]; outline: string; owner: { id: string; name: string } | null; days?: number; asks?: string[]; delivery?: string; hold?: SeedHold; asleep?: true }
/** One step impeded: its text, why, what it waits for (none: the last question of the issue) and the deadline. `ago`: minutes since it was written. */
interface SeedHold { text: string; reason: string; wait?: NonNullable<HoldArgs['wait']>; review: string; ago?: number }

/** The impeded issues of the approved drawing, the one whose deadline passed, and the two under way. They sleep until their own scene. */
const TAG = 'cena'
const IMPEDED: Seed[] = ([
  { number: 157, title: T57, tags: [TAG], owner: { id: 'seed-compasso', name: 'Compasso' }, asks: ['O aviso some sozinho ou espera você fechar?'], outline: 'x Saber quando o trabalho acabou\nx Juntar avisos iguais\nx Guardar os avisos perdidos\nAviso que não rouba o foco\nUsar por um dia', hold: { text: 'Aviso que não rouba o foco', reason: 'O aviso some sozinho ou espera você fechar?', review: '4h' } },
  { number: 161, title: T61, tags: [TAG], owner: { id: 'seed-faisca', name: 'Faísca' }, outline: 'x Repetir o erro numa máquina limpa\nLevar os arquivos dentro do instalador\nAssinar o pacote\nTestar em três máquinas', hold: { text: 'Levar os arquivos dentro do instalador', reason: 'Falta o ícone novo da bandeja', wait: { issue: '#164' }, review: '1d' } },
  { number: 162, title: `${T61}, prazo vencido`, tags: [TAG], owner: { id: 'seed-faisca', name: 'Faísca' }, outline: 'x Repetir o erro numa máquina limpa\nLevar os arquivos dentro do instalador\nAssinar o pacote', hold: { text: 'Levar os arquivos dentro do instalador', reason: 'Falta o ícone novo da bandeja', wait: { issue: '#164' }, review: '30m', ago: 60 } },
  { number: 173, title: 'Abrir cem guias sem perder velocidade', tags: [TAG], owner: { id: 'seed-nilo', name: 'Nilo' }, outline: 'x Medir com dez guias\nx Descansar as guias paradas\nMedir com cem guias\nEscrever o que mudou', hold: { text: 'Medir com cem guias', reason: 'Falta memória para abrir as cem guias', wait: { resource: 'memory', free: 9000 }, review: '3h' } },
  { number: 166, title: 'Exportar uma conversa em PDF', tags: [TAG], owner: { id: 'seed-compasso', name: 'Compasso' }, outline: 'x Escolher o formato da página\nMontar as páginas\nGuardar as imagens junto\nConferir impresso' },
  { number: 142, title: T42, tags: [TAG], owner: { id: 'seed-nilo', name: 'Nilo' }, outline: 'x Guardar o assunto de cada conversa\nx Achar por palavra inteira\n> Pôr os achados mais recentes em cima\nAchar palavras parecidas\nFiltrar por agente', hold: { text: 'Achar palavras parecidas', reason: 'Sem internet para baixar o índice', wait: { resource: 'internet' }, review: '2h' } },
  { number: 164, title: T64, tags: [TAG], owner: { id: 'seed-nilo', name: 'Nilo' }, outline: 'x Desenhar o ícone escuro\nx Trocar junto com o tema\n> Conferir em tela de alta definição' },
] satisfies Seed[]).map((s) => ({ ...s, asleep: true as const }))

const SEEDS: Seed[] = [
  { number: 42, title: T42, tags: ['busca', 'produto'], owner: { id: 'seed-nilo', name: 'Nilo' }, outline: milestones(['x Guardar o assunto de cada conversa', 'x Achar por palavra inteira', 'x Mostrar o trecho achado', '> Pôr os achados mais recentes em cima', '! Achar palavras parecidas | falta o índice', 'Filtrar por agente', 'Medir com mil conversas']) },
  { number: 57, title: T57, tags: ['avisos', 'produto', 'telas'], owner: { id: 'seed-compasso', name: 'Compasso' }, asks: ['O aviso some sozinho ou espera você fechar?', 'O som fica ligado de fábrica?'], outline: milestones(['x Saber quando o trabalho acabou', 'x Juntar avisos iguais', 'x Escolher a tela certa', 'x Som opcional', 'x Guardar os avisos perdidos', '> Desenhar o aviso que não rouba o foco', 'Pausar os avisos', 'Usar por um dia']) },
  { number: 61, title: T61, tags: ['instalador'], owner: { id: 'seed-faisca', name: 'Faísca' }, outline: milestones(['x Repetir o erro numa máquina limpa', '! Levar os arquivos dentro do instalador | o pacote passa do limite', 'Assinar o pacote', 'Testar em três máquinas']) },
  { number: 64, title: T64, tags: ['visual'], owner: { id: 'seed-nilo', name: 'Nilo' }, delivery: 'Ícone novo na bandeja', outline: 'x Desenhar o ícone escuro\nx Trocar junto com o tema\nConferir em tela de alta definição' },
  { number: 70, title: T70, tags: [], owner: null, outline: '' },
  { number: 75, title: T75, tags: [], owner: { id: 'gone-vento', name: 'Vento' }, days: 9, outline: 'x Guardar ao digitar\nDevolver ao abrir' },
]

/** The kit's `seedIssue` has one fixed plan; these need their own, so the same fixture and the same two files, written here. */
function seed(home: string, s: Seed): void {
  const sc = new Scene(s.outline, { owner: s.owner })
  for (const question of s.asks ?? []) sc.ask(question)
  if (s.delivery) { sc.deliverables({ text: s.delivery, passlist: ['O ícone aparece na bandeja'] }); sc.deliver(sc.items.deliverables.at(-1)!.id) }
  if (s.hold) {
    const { text, reason, review, wait = { question: sc.items.questions.at(-1)!.id }, ago = 0 } = s.hold
    const step = sc.items.plan.find((p) => p.text === text)!
    // Written at the machine's own hour (the fixture's clock is a fixed day), so the deadline is ahead or passed when the app reads it.
    const at = new Date(Date.now() - ago * 60_000).toISOString()
    const find: IssueFinder = (ref) => { const n = Number(String(ref).replace('#', '')); return { id: id(n), number: n, closed: false } }
    sc.act((d, stamp) => applyItem(d, { ids: [step.id], state: 'blocked', hold: { reason, plan: 'Sigo quando isso chegar', wait, review } }, { ...stamp, at, find }))
  }
  const updated = new Date(Date.now() - (s.days ? s.days * 86_400_000 : (s.number - 40) * 60_000)).toISOString()
  const issue: Issue = { ...sc.issue, id: id(s.number), number: s.number, title: s.title, tags: s.tags, updated, ...(s.asleep ? { pause: { kind: 'hibernated', by: 'user', byName: 'Você', at: updated } } : {}) }
  const dir = join(home, 'issues', issue.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify({ ...sc.items, updated }, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), sc.description, Object.keys(issue.extra ?? {})))
}

test('boards card (#132): plan, acts, agent identity, compact view; list and panel the same; photos', { timeout: 480_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = join(home, 'work')
  mkdirSync(work, { recursive: true })
  // `soul` is off by default: without it there is no agent of kind soul for the stand-ins.
  writeSettings(home, { extensions: { enabled: ['issues', 'boards', 'channels', 'soul'] } })
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, 'setInterval(() => {}, 1000)\n')
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  for (const s of [...SEEDS, ...IMPEDED]) seed(home, s)
  const pipe = uniquePipe(home)
  const own = new Owner()
  const failures: string[] = []
  const counts: Record<string, string | number>[] = []
  try {
    // TETHER_NO_TRAY: no icon in the person's tray, even when the shell that runs the test asks for one.
    const launched = await launch(home, pipe, { TETHER_SOUL_CMD: `"${process.execPath}" "${stub}"`, TETHER_NO_TRAY: '1' })
    own.app = launched.app
    const app = launched.app
    // Before anything else: nothing of this run reaches the machine's clipboard, browser or file manager. The page writes by IPC
    // (preload.ts `writeClipboard`/`readClipboard`), so those two channels of main.ts are taken over; the methods are replaced too.
    await app.evaluate(({ ipcMain, clipboard, shell }) => {
      const g = globalThis as any
      g.__clip = ''
      const keep = (t: unknown): void => { g.__clip = String(t) }
      ipcMain.removeAllListeners('clipboard:write')
      ipcMain.on('clipboard:write', (_e, t: unknown) => { keep(t) })
      ipcMain.removeHandler('clipboard:read')
      ipcMain.handle('clipboard:read', () => g.__clip as string)
      Object.assign(clipboard, { writeText: keep, readText: () => g.__clip as string, write: () => {}, writeHTML: () => {}, writeRTF: () => {}, writeImage: () => {}, writeBookmark: () => {}, writeBuffer: () => {}, clear: () => {} })
      Object.assign(shell, { openExternal: async () => {}, openPath: async () => '', showItemInFolder: () => {}, beep: () => {} })
    })
    const page = launched.page
    const errors = launched.errors
    await own.claimDaemon(page)
    page.setDefaultTimeout(6_000)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardPlaces === 'function', undefined, { timeout: 20_000 })

    // ---- the tools of the scenes ----
    const check = (ok: boolean, what: string): void => { if (!ok) { failures.push(what); console.log(`FAIL ${what}`) } }
    const same = (got: string | number | boolean | undefined, want: string | number | boolean, what: string): void => check(got === want, `${what}: got ${String(got)}, want ${String(want)}`)
    const until = async (fn: () => Promise<boolean>, what: string, ms = 6_000): Promise<void> => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await fn().catch(() => false)) return
      throw new Error(`timed out (${ms} ms) waiting for ${what}`)
    }
    const size = async (w: number, h: number): Promise<void> => {
      // The app's window, not the study's (both are open while the photos are taken).
      await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows().find(x => x !== (globalThis as any).__study); win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await sleep(500)
    }
    const pane = page.locator(TAB).first()
    const card = (n: number): Locator => pane.locator(`.bd-card[data-open="${id(n)}"]`)
    const row = (n: number): Locator => pane.locator(`.bd-lr[data-open="${id(n)}"]`)
    const line = (n: number): Locator => pane.locator(`.bd-pr[data-open="${id(n)}"]`).first()
    const panelIds = (): Promise<string[]> => page.evaluate(() => window.__tether.panelIds() as string[])
    /** What the app asked to put on the clipboard (the stand-in's text, never the machine's). */
    const clipRead = (): Promise<string> => app.evaluate(() => (globalThis as any).__clip as string)
    const clipWrite = (t: string): Promise<void> => app.evaluate((_e, x) => { (globalThis as any).__clip = x }, t)
    const away = (): Promise<void> => page.mouse.move(2, 2)
    /** The issues whose node holds a strip: one entry per strip on the board. */
    const strips = (): Promise<string> => page.evaluate(sel => [...(document.querySelector(sel)?.querySelectorAll('.bd-qa.float') ?? [])].map((s: any) => s.parentElement.dataset.open).join(), TAB)
    const focusedIssue = (): Promise<string> => page.evaluate(() => document.activeElement?.closest('[data-open]')?.dataset.open ?? '')
    /** Focus as the keyboard gives it (:focus-visible), which is what brings the strip. */
    const kbFocus = async (loc: Locator): Promise<void> => {
      await page.keyboard.press('Shift')
      await loc.focus()
      if (!(await loc.evaluate((e: any) => e.matches(':focus-visible') as boolean))) { await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab') }
    }
    const menu = page.locator('#ctx-menu')
    /** What the open menu draws: 'hd:<words>' the heading, '|' a separator, else the row's id. */
    const rows = async (): Promise<string[]> => {
      await menu.waitFor()
      return page.evaluate(() => [...document.querySelectorAll('#ctx-menu > li')].map((li: any) => (li.classList.contains('hd') ? `hd:${li.textContent}` : li.classList.contains('sep') || li.getAttribute('role') === 'separator' ? '|' : (li.dataset.rowId ?? li.className) as string)))
    }
    const rowText = (rowId: string): Promise<string> => page.locator(`#ctx-menu li[data-row-id="${rowId}"]`).first().innerText()
    const closeMenu = async (): Promise<void> => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' }) }
    const peekState = (): Promise<string> => page.evaluate(() => { const s = window.__tether.peekState(); return s.open ? JSON.stringify(s) : '' })
    const closePeek = async (): Promise<void> => { await page.evaluate(() => window.__tether.runCommand('peek.close')); await until(async () => (await peekState()) === '', 'the peek to close') }
    const setTheme = async (t: 'dark' | 'light'): Promise<void> => {
      await page.evaluate(x => window.tether.setTheme(x), t)
      await page.waitForFunction(x => document.documentElement.dataset.theme === x, t, { timeout: 6_000 })
      await sleep(300)
    }

    await size(1366, 900)
    const desk = await page.evaluate(() => window.__tether.activeDesk() as string)
    const mk = async (name: string, emblem?: string): Promise<string> => {
      const made = await page.evaluate(([d, n, cwd]) => window.__tether.createSlotOn({ deskId: d, kind: 'soul', cwd, profileId: 'p1', name: n, front: true }), [desk, name, work] as const) as { paneId?: string; error?: string }
      if (!made.paneId) throw new Error(`the stand-in ${name} was not created: ${made.error}`)
      await page.waitForFunction(s => window.__tether.panelIds().includes(s), made.paneId, { timeout: 30_000 })
      if (emblem) await page.evaluate(([s, e]) => window.tether.request({ t: 'set-slot-identity', slotId: s, emblem: e }), [made.paneId, emblem] as const)
      return made.paneId
    }
    const nilo = await mk('Nilo', 'b-deploy')
    const compasso = await mk('Compasso')
    const faisca = await mk('Faísca', 'b-bug')
    for (const [n, slot] of [[42, nilo], [57, compasso], [61, faisca], [64, nilo]] as const) await ask(page, 'issues', 'set', { issue: id(n), owner: slot })

    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as any
      g.__seen = [] as string[]
      const m = (ipcMain as any)._invokeHandlers as Map<string, (...a: unknown[]) => unknown>
      const orig = m.get('tether:request')!
      m.set('tether:request', (e: unknown, body: any, ...rest: unknown[]) => { if (body?.t === 'ext-request') g.__seen.push(`${body.ext}.${body.name}`); return orig(e, body, ...rest) })
    })
    /** The extension requests of the window since the last call. */
    const requests = (): Promise<string[]> => app.evaluate(() => (globalThis as any).__seen.splice(0) as string[])

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Produto', filter: { mom: [...OPEN_STAGES] } })).board.id
    const boardPane = `board:${bid}`
    await follow(app, `tether://board/${bid}`)
    const cardsIn = (): Promise<number> => snap(page, bid).then(s => Object.values(s.stages as Record<string, string[]>).flat().length)
    const viewIs = (v: string): Promise<unknown> => page.waitForFunction(([b, x]) => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === x && s.draws > 0 }, [bid, v] as const, { timeout: 20_000 })
    const show = async (view: 'kanban' | 'list' | 'panel', look: 'expanded' | 'compact' = 'expanded'): Promise<void> => {
      await page.evaluate(p => window.__tether.activatePanel(p), boardPane)
      await ask(page, 'boards', 'set', { id: bid, view, look })
      await viewIs(view)
      const sel = view === 'kanban' ? '.bd-card' : view === 'list' ? '.bd-lr' : '.bd-pr'
      await pane.locator(sel).first().waitFor()
      if (view === 'kanban') await until(async () => (await pane.evaluate((e: any) => e.classList.contains('v-compact') as boolean)) === (look === 'compact'), `the ${look} look`)
    }
    await viewIs('kanban')
    await until(async () => (await cardsIn()) === ALL.length, 'the six cards', 20_000)
    await until(async () => (await card(42).locator('.bd-who.ag .ch-agent').innerText()) === 'Nilo', 'the owners on the cards', 15_000)

    /** Puts the app back where a scene starts, so one failure does not take the next scenes with it. */
    const reset = async (): Promise<void> => {
      if (await menu.isVisible()) await page.keyboard.press('Escape')
      if (await peekState()) await page.evaluate(() => window.__tether.runCommand('peek.close'))
      for (const p of await panelIds()) if (p.startsWith('issue:') || p.includes('@')) await page.evaluate(x => window.__tether.closePanel(x), p)
      await away()
      await page.evaluate(() => document.activeElement?.blur())
    }
    const scene = async (name: string, run: () => Promise<void>): Promise<void> => {
      const t0 = Date.now()
      const limit = name.startsWith('photos') ? STEP_MS * 2 : STEP_MS
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([run(), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`scene over ${limit} ms`)), limit) })])
      } catch (e) {
        check(false, `${name}: stopped: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 3).join(' / ')}`)
        // Where the board's panes are when a scene stops.
        console.log(await page.evaluate(() => JSON.stringify({ active: window.__tether.activeId(), desk: window.__tether.activeDesk(), panels: window.__tether.panelIds(), panes: [...document.querySelectorAll('.bd-pane')].map((p: any) => ({ cls: p.className, in: p.closest('[id]')?.id, w: p.clientWidth, h: p.clientHeight, cards: p.querySelectorAll('.bd-card').length })) })).catch(x => `no state: ${String(x)}`))
      } finally {
        clearTimeout(timer)
        await reset().catch(e => console.log(`reset after ${name}: ${String(e).split('\n')[0]}`))
        console.log(`${name}: ${Date.now() - t0} ms`)
      }
    }
    /** Elements of each node (itself and what is inside), the strip left out. */
    const elements = (sel: string): Promise<number[]> => page.evaluate(([p, s]) => [...document.querySelector(p).querySelectorAll(s)].map((n: any) => { const q = n.querySelector(':scope > .bd-qa.float'); return 1 + n.querySelectorAll('*').length - (q ? 1 + q.querySelectorAll('*').length : 0) }), [TAB, sel] as const)
    const count = async (what: string, sel: string): Promise<void> => {
      const n = await elements(sel)
      counts.push({ what, nodes: n.length, min: Math.min(...n), max: Math.max(...n), mean: Math.round(n.reduce((a, b) => a + b, 0) / n.length * 10) / 10 })
    }

    // ================= 6a. requests: none on hover, focus or a repaint; a menu reads =================
    await scene('6 requests', async () => {
      await show('kanban')
      await sleep(1500)
      await requests()
      const before = JSON.stringify(await page.evaluate(() => window.__tether.ext.boards.boardStats()))
      for (const n of ALL) await card(n).hover()
      await kbFocus(card(42).locator('.bd-t'))
      for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
      const word = pane.locator('.bd-q input')
      await word.fill('Busca')
      await until(async () => (await pane.locator('.bd-card').count()) === 1, 'the word to narrow the board')
      await word.fill('')
      await until(async () => (await pane.locator('.bd-card').count()) === ALL.length, 'the cards back')
      await sleep(600)
      // The remote extension asks its own status on its own clock: not a request of the board's.
      const quiet = (await requests()).filter(r => r !== 'remote.remote.status')
      same(quiet.join(' '), '', 'requests on hover, focus and repaint')
      same(JSON.stringify(await page.evaluate(() => window.__tether.ext.boards.boardStats())), before, 'boardStats on hover, focus and repaint')
      await card(61).locator('.bd-t').click({ button: 'right' })
      await menu.waitFor()
      const asked = await requests()
      console.log(`requests of one menu: ${asked.join(' ')}`)
      check(asked.some(r => r.startsWith('issues.')), 'opening a menu reads the issue')
      await closeMenu()
    })

    // ================= 1. the card =================
    await scene('1 card: the strip and its acts', async () => {
      await show('kanban')
      await card(42).hover()
      same(await strips(), id(42), 'hover puts the one strip in that card')
      await card(61).hover()
      same(await strips(), id(61), 'another card\'s hover moves it')
      await away()
      await kbFocus(card(57).locator('.bd-t'))
      same(await strips(), id(57), 'the keyboard\'s focus brings it')
      await page.evaluate(() => document.activeElement?.blur())
      await clipWrite('')
      await card(42).hover()
      await card(42).locator('.bd-qa.float [data-qa="copy"]').click()
      await until(async () => (await clipRead()) === `tether://issue/${id(42)}`, '"Copiar link" on the clipboard')
      await card(42).locator('.bd-qa.float [data-qa="talk"]').click()
      const asks = await rows()
      check(asks.includes('issues.talk-create'), `"Discutir" with no channel asks where: ${asks.join(' ')}`)
      await closeMenu()
    })

    await scene('1 card: one menu, three ways', async () => {
      await show('kanban')
      const title = card(42).locator('.bd-t')
      await title.click({ button: 'right', position: { x: 8, y: 8 } })
      const right = await rows()
      console.log(`card menu: ${right.join(' ')}`)
      same(right[0], `hd:#42 ${T42}`, 'the heading of the card\'s menu')
      for (const r of ['issues.card-open', 'issues.card-peek', 'issues.discuss']) check(right.includes(r), `the card's menu has ${r}`)
      await closeMenu()
      same(await focusedIssue(), id(42), 'Esc on the menu: the focus is back on the card')
      await card(42).hover()
      await card(42).locator('.bd-qa.float [data-qa="more"]').click()
      same((await rows()).join(' '), right.join(' '), '"⋯" opens the same rows')
      await closeMenu()
      await away()
      await kbFocus(title)
      await page.keyboard.press('m')
      same((await rows()).join(' '), right.join(' '), 'M opens the same rows')
      await closeMenu()
      same(await focusedIssue(), id(42), 'Esc after M: the focus is back on the card')
    })

    await scene('1 card: peek, open, the plan number', async () => {
      await show('kanban')
      const numbers: Record<number, string> = {}
      for (const n of [42, 57, 61, 64]) numbers[n] = await card(n).locator('.bd-pl .pa-n').innerText()
      same(numbers[42], '3/7', 'milestones of #42')
      same(numbers[57], '5/8', 'milestones of #57')
      same(numbers[61], '1/4', 'milestones of #61')
      same(numbers[64], '2/3', 'tasks of #64 (no milestones)')
      same(await card(64).locator('.pa-bar').count(), 0, 'no bar without milestones')
      same(await card(70).locator('.bd-pl').count(), 0, 'no plan, nothing')
      await card(42).locator('.bd-t').click({ modifiers: ['Alt'], position: { x: 8, y: 8 } })
      await until(async () => (await peekState()).includes(id(42)), 'the peek of the issue')
      check(!(await panelIds()).includes(`issue:${id(42)}`), 'Alt+click opens no tab')
      // The app's one rule for every peek: an Esc in the card's content is the content's; on the card's header it closes.
      await sleep(400)
      console.log(`focus in the issue's peek: ${await page.evaluate(() => { const a = document.activeElement; return `${a?.tagName} ${a?.className}` })}`)
      await page.locator('.peek-close:visible').first().focus()
      await page.keyboard.press('Escape')
      await until(async () => (await peekState()) === '', 'Esc to close the peek')
      same(await focusedIssue(), id(42), 'the focus is back on the card after the peek')
      for (const n of [42, 57]) {
        await page.evaluate(p => window.__tether.activatePanel(p), boardPane)
        await card(n).locator('.bd-t').click({ position: { x: 8, y: 8 } })
        await until(async () => (await panelIds()).includes(`issue:${id(n)}`), `a click to open #${n}`)
        const sum = page.locator('.is-sh[data-sec="plan"] .is-sum:visible').first()
        await sum.waitFor()
        const said = await sum.innerText()
        const m = /(\d+) de (\d+)/.exec(said)
        same(m ? `${m[1]}/${m[2]}` : said, numbers[n]!, `the card's number of #${n} is the issue's`)
        await page.evaluate(x => window.__tether.closePanel(x), `issue:${id(n)}`)
      }
    })

    // ================= 2. the identity =================
    await scene('2 identity: one button to the agent', async () => {
      await show('kanban')
      const piece = card(42).locator('.bd-who.ag')
      same(await piece.count(), 1, 'one piece')
      same(await piece.evaluate((e: any) => `${e.tagName} ${e.querySelectorAll('button').length}`), 'BUTTON 0', 'the piece is one button')
      same(await card(57).locator('.bd-who.ag > .aid-letter').count(), 1, 'the letter alone for an agent with no emblem')
      same(await card(57).locator('.bd-who.ag > .emb-chip').count(), 0, 'no emblem chip for it')
      for (const part of ['.ch-em', '.emb-chip', '.ch-agent']) {
        await page.evaluate(p => window.__tether.activatePanel(p), boardPane)
        await piece.locator(`:scope > ${part}`).click()
        await until(async () => (await page.evaluate(() => window.__tether.activeId() as string)) === nilo, `a click on ${part} to lead to the agent's tab`)
        check(!(await panelIds()).includes(`issue:${id(42)}`), `a click on ${part} does not open the issue`)
      }
      await page.evaluate(p => window.__tether.activatePanel(p), boardPane)
      await piece.click({ modifiers: ['Alt'] })
      await until(async () => (await peekState()).includes(nilo), 'Alt+click to peek the agent')
      check(!(await panelIds()).includes(`issue:${id(42)}`), 'Alt+click on the piece opens no issue')
      await closePeek()
    })

    await scene('2 identity: the agent\'s menu', async () => {
      await show('kanban')
      const piece = card(42).locator('.bd-who.ag')
      await piece.click({ button: 'right' })
      const all = await rows()
      console.log(`agent menu: ${all.join(' ')}`)
      await away()
      // The app puts its own strip above and "Ações rápidas…" below every menu of a pane: not rows of the agent's menu.
      const got = all.filter(r => r !== 'ctx-strip' && r !== 'menu.quick-actions')
      while (got.at(-1) === '|') got.pop()
      while (got[0] === '|') got.shift()
      same(got[0], 'hd:Nilo', 'the heading is the name')
      same(got.slice(1, 3).join(' '), 'boards.agent-go boards.agent-peek', 'go and peek lead')
      same(got.at(-1), 'boards.agent-copy', 'Copiar link closes')
      check(!got.some(r => r.startsWith('issues.')), 'not the issue\'s menu')
      const words = await page.evaluate(() => [...document.querySelectorAll('#ctx-menu > li[data-row-id]')].map((li: any) => (li.textContent as string).trim()))
      const at = ['Ir para a guia', 'Espiar', 'Renomear…', 'Emblema…', 'Cor…', 'Copiar link'].map(w => words.findIndex(t => t.startsWith(w)))
      check(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1]!)), `the study's rows in order: ${words.join(' | ')}`)
      same(await piece.getAttribute('aria-expanded') ?? '', 'true', 'the piece says its menu is up')
      const bg = (n: number): Promise<string> => card(n).evaluate((e: any) => getComputedStyle(e).backgroundColor as string)
      check((await bg(42)) !== (await bg(61)), 'the card stays lit while the menu is up')
      await closeMenu()
    })

    await scene('2 identity: live rename and emblem, gone and no owner', async () => {
      await show('kanban')
      await page.evaluate(() => { window.__noReload = 1 })
      await card(61).evaluate((e: any) => { e.__kept = 1 })
      const name = card(42).locator('.bd-who.ag .ch-agent')
      await page.evaluate(s => window.tether.request({ t: 'rename-slot', slotId: s, name: 'Nilo Dois' }), nilo)
      try {
        await until(async () => (await name.innerText()) === 'Nilo Dois', 'the rename to redraw the piece')
        await page.evaluate(s => window.tether.request({ t: 'set-slot-identity', slotId: s, emblem: 'b-estudo' }), nilo)
        await until(async () => (await card(42).locator('.bd-who.ag > .emb-chip').getAttribute('title')) === 'Estudo', 'the new emblem to redraw the piece')
        same(await page.evaluate(() => window.__noReload as number), 1, 'no reload')
        same(await card(61).evaluate((e: any) => e.__kept ?? 0), 1, 'another agent\'s card is the same node')
      } finally {
        await page.evaluate(s => window.tether.request({ t: 'rename-slot', slotId: s, name: 'Nilo' }), nilo)
        await page.evaluate(s => window.tether.request({ t: 'set-slot-identity', slotId: s, emblem: 'b-deploy' }), nilo)
      }
      same(await card(75).locator('.bd-who.ag.gone').evaluate((e: any) => `${e.tagName} ${e.querySelectorAll('button').length}`), 'SPAN 0', 'a gone agent is not a button')
      const none = card(70).locator('.bd-who')
      same(await none.evaluate((e: any) => `${e.tagName} ${e.classList.contains('ag')} ${e.textContent}`), 'SPAN false sem dono', '"sem dono" is plain words')
    })

    // ================= 3. compact =================
    await scene('3 compact', async () => {
      await show('kanban')
      await count('card, expanded', '.bd-card')
      await follow(app, `tether://board/${bid}?pad=global`)
      await page.waitForFunction(([b, p]) => (window.__tether.ext.boards.boardPlaces(b) as any[]).some(x => x.paneId === p && x.visible && Object.values(x.stages).flat().length > 0), [bid, `${boardPane}@${GLOBAL}`] as const, { timeout: 20_000 })
      const flip = async (word: string): Promise<void> => {
        await page.evaluate(p => window.__tether.activatePanel(p), boardPane)
        // The second place is a floating pad and may stand over the button: then the click is handed to the button itself.
        const more = pane.locator('.bd-h1 .ab-more')
        await more.click({ timeout: 2_000 }).catch(() => more.dispatchEvent('click'))
        await menu.waitFor()
        same((await rowText('boards.look')).trim(), word, 'the word of the look row')
        await page.locator('#ctx-menu li[data-row-id="boards.look"]').click()
      }
      const compactIn = (sel: string): Promise<boolean> => page.locator(sel).first().evaluate((e: any) => e.classList.contains('v-compact') as boolean)
      await flip('Visão compacta')
      await until(() => compactIn(TAB), 'the tab to be compact')
      await until(() => compactIn(PAD), 'the second place to follow')
      await until(async () => (await ask<any>(page, 'boards', 'read', { id: bid })).board.look === 'compact', 'the record to keep the look')
      await page.evaluate(x => window.__tether.closePanel(x), `${boardPane}@${GLOBAL}`)
      await page.evaluate(x => window.__tether.closePanel(x), boardPane)
      await until(async () => !(await panelIds()).includes(boardPane), 'the board\'s pane to close')
      // A link opens where the keyboard is: a tab of the desk takes it first, or the board is reborn in the pad beside.
      await page.evaluate(p => window.__tether.activatePanel(p), nilo)
      await page.locator('.xterm').filter({ visible: true }).first().click({ position: { x: 40, y: 40 } })
      await follow(app, `tether://board/${bid}`)
      await viewIs('kanban')
      await until(() => compactIn(TAB), 'the reborn pane to be compact')
      await until(async () => (await pane.locator('.bd-card').count()) === ALL.length, 'the cards of the reborn pane')
      await away()
      const m = await card(57).evaluate((c: any) => {
        const t = c.querySelector('.bd-t'), s = getComputedStyle(t), bar = c.querySelector('.pa-bar').getBoundingClientRect(), box = c.getBoundingClientRect()
        return { lines: t.getBoundingClientRect().height / parseFloat(s.lineHeight), cut: t.scrollWidth - t.clientWidth, over: s.textOverflow as string, h: bar.height, bottom: box.bottom - bar.bottom, left: bar.left - box.left, right: box.right - bar.right }
      })
      console.log(`compact #57: ${JSON.stringify(m)}`)
      check(m.lines > 0.7 && m.lines < 1.3, `the title is one line (${m.lines})`)
      check(m.cut > 0 && m.over === 'ellipsis', `the long title ends in an ellipsis (${m.cut}px over, ${m.over})`)
      check(Math.abs(m.h - 2) < 0.6, `the bar is 2px (${m.h})`)
      for (const [side, v] of [['bottom', m.bottom], ['left', m.left], ['right', m.right]] as const) check(v >= -0.5 && v <= 1.6, `the bar reaches the card's ${side} edge (${v}px short)`)
      same(await pane.locator('.bd-ctg').count(), 0, 'no tags when compact')
      await count('card, compact', '.bd-card')
      for (const v of ['list', 'panel'] as const) {
        await pane.locator(`[data-act="view"][data-v="${v}"]`).click()
        await viewIs(v)
        await pane.locator('.bd-h1 .ab-more').click()
        check(!(await rows()).includes('boards.look'), `the ${v} has no look row`)
        await closeMenu()
      }
      await pane.locator('[data-act="view"][data-v="kanban"]').click()
      await viewIs('kanban')
      await flip('Visão expandida')
      await until(async () => !(await compactIn(TAB)), 'the tab to be expanded again')
      // The next scene sets the view from outside: the record must have what this one chose before it ends.
      await until(async () => { const b = (await ask<any>(page, 'boards', 'read', { id: bid })).board; return b.view === 'kanban' && b.look === undefined }, 'the record to keep the kanban, expanded')
    })

    // ================= 4. the list =================
    await scene('4 list: the plan column at three widths', async () => {
      await show('list')
      const width = (): Promise<number> => pane.evaluate((e: any) => e.clientWidth as number)
      // More than one step: a narrow window folds the pad beside the pane, which gives the pane its width back.
      const paneAt = async (target: number): Promise<number> => {
        for (let i = 0; i < 4 && Math.abs((await width()) - target) > 4; i++) {
          const win = await page.evaluate(() => window.innerWidth as number)
          await size(target + win - (await width()), 900)
        }
        return width()
      }
      for (const [name, target, lo, hi] of [['wide', 1250, 1101, 9999], ['<=1100', 960, 721, 1100], ['<=720', 620, 0, 720]] as const) {
        const w = await paneAt(target)
        check(w >= lo && w <= hi, `${name}: the pane is ${w}px, outside the band`)
        const m = await pane.evaluate((p: any) => {
          const head = p.querySelector('.bd-lh > .bd-l-p'), cell = p.querySelector('.bd-lr > .bd-l-p')
          const shown = getComputedStyle(p.querySelector('.bd-lh')).display !== 'none'
          const cut = [...p.querySelectorAll('.bd-lr .pa-n')].filter((n: any) => { const a = n.getBoundingClientRect(), b = n.closest('.bd-l-p').getBoundingClientRect(), r = n.closest('.bd-lr').getBoundingClientRect(); return a.width === 0 || a.right > b.right + 0.5 || a.left < b.left - 0.5 || a.right > r.right + 0.5 }).length
          return { shown, gap: shown ? Math.abs(head.getBoundingClientRect().left - cell.getBoundingClientRect().left) : -1, cut, numbers: p.querySelectorAll('.bd-lr .pa-n').length }
        })
        console.log(`list ${name} (${w}px): ${JSON.stringify(m)}`)
        if (w > 720) check(m.shown && m.gap <= 1, `${name}: "plano" is off its header by ${m.gap}px`)
        same(m.cut, 0, `${name}: plan numbers cut`)
        same(m.numbers, 5, `${name}: rows with a plan number`)
      }
      await size(1366, 900)
    })

    await scene('4 list: strip, menus, keys', async () => {
      await size(1366, 900)
      await show('list')
      await count('row', '.bd-lr')
      await row(42).hover()
      same(await strips(), id(42), 'the strip goes to the row')
      const end = await row(42).evaluate((r: any) => r.getBoundingClientRect().right - r.querySelector('.bd-qa.float').getBoundingClientRect().right)
      check(end >= 0 && end <= 8, `the strip is at the row's end (${end}px from it)`)
      await row(57).locator('.bd-lt').click({ button: 'right' })
      const one = await rows()
      console.log(`row menu: ${one.join(' ')}`)
      same(one[0], `hd:#57 ${T57}`, 'the row\'s menu has the heading')
      same(one[1], 'boards.answer', 'the row\'s own acts come next')
      check(one.indexOf('boards.choose') > 0 && one.indexOf('boards.choose') < one.indexOf('|'), 'own acts before the separator')
      check(one.indexOf('issues.card-open') > one.indexOf('|'), 'then the issue\'s own menu')
      await closeMenu()
      for (const n of [42, 61]) { await row(n).hover(); await row(n).locator('.bd-ck').click() }
      await until(async () => (await snap(page, bid)).many.chosen.length === 2, 'two rows chosen')
      await row(42).locator('.bd-lt').click({ button: 'right' })
      const batch = await rows()
      console.log(`batch menu: ${batch.join(' ')}`)
      check(batch.includes('boards.tags') && /das 2/.test(await rowText('boards.tags')), 'the batch menu names the two')
      check(!batch.some(r => r.startsWith('issues.')), 'the batch menu reads no issue')
      await closeMenu()
      await pane.locator('[data-act="boff"]').click()
      await until(async () => (await snap(page, bid)).many.chosen.length === 0, 'the choice to be let go')

      await away()
      await clipWrite('')
      await kbFocus(row(42).locator('.bd-lt'))
      let on = ''
      for (let i = 0; i < 12 && on !== 'copy'; i++) { await page.keyboard.press('Tab'); on = await page.evaluate(() => document.activeElement?.dataset.qa ?? '') }
      same(on, 'copy', 'Tab reaches the strip\'s "Copiar link"')
      if (on === 'copy') {
        await page.keyboard.press(' ')
        await until(async () => (await clipRead()) === `tether://issue/${id(42)}`, 'Space to press the strip\'s button')
        same((await snap(page, bid)).many.chosen.length, 0, 'Space on the button does not choose the row')
      }
      for (const [key, kind] of [['t', 'tag'], ['o', 'owner'], ['d', 'desk']] as const) {
        await kbFocus(row(42).locator('.bd-lt'))
        await page.keyboard.press(key)
        await until(async () => (await snap(page, bid)).many.pick?.kind === kind, `${key.toUpperCase()} to open the ${kind} chooser`)
        await page.keyboard.press('Escape')
        await until(async () => (await snap(page, bid)).many.pick === undefined, 'the chooser to close')
      }
      await away()
      await row(57).locator('.bd-lt').click({ button: 'right' })
      await page.locator('#ctx-menu li[data-row-id="boards.answer"]').click()
      const field = pane.locator('.bd-ra input').first()
      await field.waitFor()
      await field.click({ button: 'right' })
      await sleep(500)
      same(await page.locator('#ctx-menu li[data-row-id^="boards."], #ctx-menu li[data-row-id^="issues."]').count(), 0, 'right click in the answer\'s field opens no menu of the board')
      if (await menu.isVisible()) await closeMenu()
      await field.focus()
      await page.keyboard.press('Escape')
    })

    // ================= 5. the panel =================
    await scene('5 panel', async () => {
      await show('panel')
      await count('panel line', '.bd-pr')
      const tail = await line(61).evaluate((l: any) => { const x = l.querySelector('.bd-pr-x'), p = x.lastElementChild; return { plan: p.classList.contains('bd-pl') as boolean, gap: x.getBoundingClientRect().right - p.getBoundingClientRect().right } })
      check(tail.plan && Math.abs(tail.gap) <= 1, `the plan closes the second line (${tail.plan}, ${tail.gap}px)`)
      const impeded = pane.locator('.bd-ps[data-sec="s-imp"]')
      const blocked = await impeded.locator(`.bd-pr[data-open="${id(61)}"] .bd-pr-x`).innerText()
      check(blocked.includes('espera Faísca'), `"Impedidas" says whose turn it is: ${blocked}`)
      const alone = await impeded.locator(`.bd-pr[data-open="${id(75)}"] .bd-pr-x`).innerText()
      check(alone.includes('Sem motivo'), `"Impedidas" says there is no reason: ${alone}`)
      same(await pane.locator('.bd-ps[data-sec="s-stop"] .bd-pr').count(), 0, 'an impeded issue is not under "Parou"')
      await line(61).hover()
      same(await strips(), id(61), 'the strip goes to the line')
      check(await line(61).evaluate((l: any) => { const a = l.querySelector('.bd-qa.float').getBoundingClientRect(), b = l.querySelector('time').getBoundingClientRect(); return (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) as boolean }), 'the strip is over the hour')
      await line(61).locator('.bd-lt').click({ button: 'right' })
      const got = await rows()
      same(got.slice(0, 3).join(' '), `hd:#61 ${T61} issues.card-open issues.card-peek`, 'the right click opens the issue\'s menu')
      check(!got.some(r => r.startsWith('boards.')), 'no row of the board\'s in it')
      await closeMenu()
    })

    // ================= 6. numbers =================
    await scene('6 numbers', async () => {
      await show('kanban')
      await card(42).hover()
      same(await pane.locator('.bd-qa.float').count(), 1, 'one strip per board')
      await count('the strip (once per board)', '.bd-qa.float')
      console.table(counts)
    })

    // ================= photos =================
    // Each scene twice: the approved design (left of a pair) and the app (right), cropped to the same thing, at the same width.
    const PAIRS = ['card-expanded', 'card-compact', 'card-strip', 'card-menu', 'identity-hover', 'identity-focus', 'agent-menu', 'list-wide', 'list-narrow', 'panel'] as const
    type Shot = typeof PAIRS[number]
    const numberOf: Record<Shot, string> = { 'card-expanded': '1', 'card-compact': '2', 'card-strip': '3', 'card-menu': '4', 'identity-hover': '5', 'identity-focus': '5b', 'agent-menu': '6', 'list-wide': '7', 'list-narrow': '8', panel: '9' }
    const fileOf = (side: 'study' | 'app', shot: Shot, theme: string): string => `${SHOTS}/${side}-${shot}-${theme}.png`
    /** One picture of the box that holds all of these. */
    const crop = async (pg: Page, path: string, parts: Locator[]): Promise<void> => {
      await sleep(250)
      const boxes = (await Promise.all(parts.map(async l => ((await l.count()) && (await l.first().isVisible())) ? l.first().boundingBox() : null))).filter(b => b !== null)
      const x = Math.floor(Math.min(...boxes.map(b => b.x))), y = Math.floor(Math.min(...boxes.map(b => b.y)))
      const width = Math.ceil(Math.max(...boxes.map(b => b.x + b.width))) - x, height = Math.ceil(Math.max(...boxes.map(b => b.y + b.height))) - y
      const take = (): Promise<unknown> => pg.screenshot({ path, clip: { x, y, width, height }, timeout: 6_000 })
      // A hidden offscreen window may owe no frame to the capture: ask it to paint again and take it once more.
      await take().catch(async () => {
        console.log(`no frame for ${path.slice(SHOTS.length + 1)}: painting again`)
        await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.invalidate() })
        await take()
      })
    }
    /** The widths of the study's boxes, for the app to take the same. */
    const wide: Record<string, number> = {}
    let study: Page | undefined
    const widthOf = async (l: Locator): Promise<number> => (await l.first().boundingBox())!.width

    if (existsSync(STUDY)) {
      await scene('photos of the study', async () => {
        const opened = app.waitForEvent('window', { timeout: 10_000 })
        await app.evaluate(async ({ BrowserWindow }, url) => {
          const win = new BrowserWindow({ width: 1366, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, backgroundThrottling: false, partition: 'study' } })
          ;(globalThis as any).__study = win
          win.webContents.setFrameRate(30)
          await win.loadURL(url)
        }, pathToFileURL(STUDY).href)
        const doc = await opened
        study = doc
        doc.setDefaultTimeout(6_000)
        // The study page copies by the web's own doors: both are shut in it (no scene clicks "Copiar link" there).
        await doc.evaluate(() => { const n = (globalThis as any).navigator; Object.defineProperty(n, 'clipboard', { configurable: true, value: { writeText: async () => {}, readText: async () => '' } }); document.execCommand = () => false })
        const resize = async (w: number): Promise<void> => { await app.evaluate((_e, ww) => { (globalThis as any).__study.setContentSize(ww, 900) }, w); await sleep(400) }
        /** Under the study's own sticky header. */
        const bring = (l: Locator): Promise<void> => l.first().evaluate((e: any) => (globalThis as any).scrollTo(0, e.getBoundingClientRect().top + (globalThis as any).scrollY - 70))
        for (const theme of ['dark', 'light'] as const) {
          await resize(1366)
          await doc.locator(`#themes [data-th="${theme}"]`).click()
          const full = doc.locator('#s-vars [data-col="full"] .bd-kc'), compact = doc.locator('#s-vars [data-col="compact"] .bd-kc')
          const first = full.locator('.bd-card').first(), who = first.locator('.bd-who.ag'), list = doc.locator('[data-list="new"]'), panel = doc.locator('[data-panel="new"]')
          const part = async (shot: Shot, l: Locator): Promise<void> => { await bring(l); await doc.mouse.move(2, 2); await crop(doc, fileOf('study', shot, theme), [l]) }
          wide.column = await widthOf(full)
          await part('card-expanded', full)
          await part('card-compact', compact)
          await bring(full)
          await first.hover()
          await crop(doc, fileOf('study', 'card-strip', theme), [full])
          await first.click({ button: 'right', position: { x: 12, y: 10 } })
          await crop(doc, fileOf('study', 'card-menu', theme), [full, doc.locator('#ctx-menu')])
          await doc.keyboard.press('Escape')
          await doc.evaluate(() => (document as any).activeElement?.blur())
          await who.hover()
          await crop(doc, fileOf('study', 'identity-hover', theme), [first])
          await doc.mouse.move(2, 2)
          await doc.keyboard.press('Shift')
          await who.focus()
          await crop(doc, fileOf('study', 'identity-focus', theme), [first])
          await who.click({ button: 'right' })
          await crop(doc, fileOf('study', 'agent-menu', theme), [full, doc.locator('#ctx-menu')])
          await doc.keyboard.press('Escape')
          await doc.evaluate(() => (document as any).activeElement?.blur())
          wide.panel = await widthOf(panel)
          await part('panel', panel)
          wide.list = await widthOf(list)
          await part('list-wide', list)
          await resize(640)
          wide.narrow = await widthOf(list)
          await part('list-narrow', list)
        }
        console.log(`study widths: ${JSON.stringify(wide)}`)
      })
    } else console.log(`no study file at ${STUDY}: study-*.png and the pairs left out`)

    /** Widens or narrows the window until `l` is as wide as the study's box; `share`: how much of the window's change it takes. */
    const fit = async (l: Locator, target: number, share = 1): Promise<void> => {
      for (let i = 0; i < 6 && Math.abs((await widthOf(l)) - target) > 3; i++) {
        const win = await page.evaluate(() => window.innerWidth as number)
        await size(Math.round(win + (target - (await widthOf(l))) / share), 900)
      }
      console.log(`app width ${Math.round(await widthOf(l))} for the study's ${Math.round(target)}`)
    }

    for (const theme of ['dark', 'light'] as const) {
      await scene(`photos ${theme}`, async () => {
        const out = (shot: Shot): string => fileOf('app', shot, theme)
        // The study draws the five issues in one column; here they are in three, so the three columns are in the picture.
        const doing = pane.locator('.bd-kc[data-stage="doing"]')
        const columns = [pane.locator('.bd-kc[data-stage="planning"]'), pane.locator('.bd-kc[data-stage="impeded"]'), doing]
        const who = card(42).locator('.bd-who.ag')
        await setTheme(theme)
        await size(1500, 900)
        // The pad beside the desk floats over the pane in a narrow window: every open one is closed for the photos.
        const open = await page.evaluate(() => (window.__tether.padFrames() as { pad: string; shown: boolean }[]).filter(p => p.shown).map(p => p.pad))
        console.log(`pads open at the photos: ${open.join(' ') || 'none'}`)
        for (const p of open) await page.evaluate(x => window.__tether.togglePad(x), p)
        await show('kanban', 'compact')
        await fit(doing, wide.column ?? 300, 1 / 4)
        await away()
        await crop(page, out('card-compact'), columns)
        await show('kanban')
        await away()
        await crop(page, out('card-expanded'), columns)
        await card(42).hover()
        await crop(page, out('card-strip'), [doing])
        await card(42).locator('.bd-t').click({ button: 'right', position: { x: 12, y: 10 } })
        await menu.waitFor()
        await crop(page, out('card-menu'), [doing, menu])
        await closeMenu()
        await away()
        await page.evaluate(() => (document.activeElement as any)?.blur())
        await who.hover()
        await sleep(250)
        const lit = await who.evaluate((e: any) => {
          const b = e.getBoundingClientRect()
          return { bg: getComputedStyle(e).backgroundColor as string, parts: e.children.length as number, outside: [...e.children].filter((c: any) => { const r = c.getBoundingClientRect(); return r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 1.5 || r.bottom > b.bottom + 1.5 }).length }
        })
        check(lit.bg !== 'rgba(0, 0, 0, 0)' && lit.parts === 3 && lit.outside === 0, `${theme}: the hover covers engine, emblem and name: ${JSON.stringify(lit)}`)
        await crop(page, out('identity-hover'), [card(42)])
        await away()
        await kbFocus(who)
        const ring = await who.evaluate((e: any) => { const s = getComputedStyle(e); return `${s.outlineStyle} ${s.outlineWidth}` })
        same(ring, 'solid 2px', `${theme}: the keyboard's ring around the whole piece`)
        await crop(page, out('identity-focus'), [card(42)])
        await page.evaluate(() => (document.activeElement as any)?.blur())
        await who.click({ button: 'right' })
        await menu.waitFor()
        await crop(page, out('agent-menu'), [doing, menu])
        await closeMenu()
        await away()
        await page.evaluate(() => (document.activeElement as any)?.blur())
        await show('panel')
        await fit(pane, wide.panel ?? 600)
        await away()
        await crop(page, out('panel'), [pane.locator('.bd-panel')])
        await show('list')
        const list = [pane.locator('.bd-lh'), pane.locator('.bd-lrows')]
        await fit(pane, wide.list ?? 1232)
        await away()
        await crop(page, out('list-wide'), list)
        await fit(pane, wide.narrow ?? 616)
        await away()
        await crop(page, out('list-narrow'), list)
        await size(1366, 900)
      })
    }

    if (study) {
      const doc = study
      await scene('pairs', async () => {
        mkdirSync(`${SHOTS}/pairs`, { recursive: true })
        await doc.goto('about:blank')
        for (const theme of ['dark', 'light'] as const) {
          for (const shot of PAIRS) {
            const sides = [fileOf('study', shot, theme), fileOf('app', shot, theme)]
            if (!sides.every(f => existsSync(f))) { check(false, `no pair for ${shot} ${theme}: a side is missing`); continue }
            const png = await doc.evaluate(async ([l, r, name]) => {
              const load = (b64: string) => new Promise<any>((res, rej) => { const i = new (window as any).Image(); i.onload = () => res(i); i.onerror = rej; i.src = `data:image/png;base64,${b64}` })
              const a = await load(l!), b = await load(r!), gap = 24, head = 44
              const c = document.createElement('canvas')
              c.width = a.width + gap + b.width; c.height = head + Math.max(a.height, b.height)
              const g = c.getContext('2d')
              g.fillStyle = '#111'; g.fillRect(0, 0, c.width, c.height)
              g.fillStyle = '#000'; g.fillRect(0, 0, c.width, head)
              g.fillStyle = '#fff'; g.font = '14px sans-serif'
              g.fillText(name!, 6, 17); g.fillText('desenho', 6, 37); g.fillText('app', a.width + gap + 6, 37)
              g.drawImage(a, 0, head); g.drawImage(b, a.width + gap, head)
              return c.toDataURL('image/png').split(',')[1] as string
            }, [readFileSync(sides[0]!).toString('base64'), readFileSync(sides[1]!).toString('base64'), `${numberOf[shot]} ${shot} (${theme})`] as const)
            writeFileSync(`${SHOTS}/pairs/${numberOf[shot]}-${shot}-${theme}.png`, Buffer.from(png, 'base64'))
          }
        }
      })
      await app.evaluate(() => { (globalThis as any).__study?.destroy() })
    }

    // ================= 7. the impeded issues, in a board of their own =================
    // Last, and slept until here, so that the other scenes keep their six issues.
    for (const s of IMPEDED) await ask(page, 'issues', 'resume', { issue: id(s.number) })
    // The tether only asks an owner that has a pane: the one with no reason gets the stand-in.
    await ask(page, 'issues', 'set', { issue: id(166), owner: compasso })
    const cut = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Impedidas', filter: { mom: [...OPEN_STAGES], tags: { how: 'any', v: [TAG] } } })).board.id
    await follow(app, `tether://board/${cut}`)
    const board2 = page.locator(`${TAB}:visible`).first()
    const at = (sel: string, n: number): Locator => board2.locator(`${sel}[data-open="${id(n)}"]`).first()
    const look = async (view: 'kanban' | 'list' | 'panel', how: 'expanded' | 'compact' = 'expanded'): Promise<void> => {
      await page.evaluate(p => window.__tether.activatePanel(p), `board:${cut}`)
      await ask(page, 'boards', 'set', { id: cut, view, look: how })
      await page.waitForFunction(([b, x]) => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === x && s.draws > 0 }, [cut, view] as const, { timeout: 20_000 })
      if (view === 'kanban') {
        // In a narrow pane the column may be a rail.
        await board2.locator('.bd-kb').waitFor()
        const rail = board2.locator('[data-act="rail"][data-stage="impeded"]:visible').first()
        if (!(await at('.bd-card', 157).isVisible()) && (await rail.count())) await rail.click()
      }
      await at(view === 'kanban' ? '.bd-card' : view === 'list' ? '.bd-lr' : '.bd-pr', 157).waitFor()
      if (view === 'kanban') await until(async () => (await board2.evaluate((e: any) => e.classList.contains('v-compact') as boolean)) === (how === 'compact'), `the ${how} look`)
    }

    await scene('7 impeded: whose turn it is, and the number opens the other issue', async () => {
      await look('kanban')
      for (const [n, turn, why] of [[157, 'espera você', 'O aviso some sozinho ou espera você fechar?'], [161, 'espera a #164', 'Falta o ícone novo da bandeja'], [173, 'espera a máquina', 'Sem memória: confere a cada 2 min'], [166, 'espera Compasso', 'Sem motivo: o tether vai perguntar']] as const) {
        same(await at('.bd-card', n).locator('.bd-tu .tu').innerText(), turn, `#${n}: the turn`)
        same(await at('.bd-card', n).locator('.bd-why').innerText(), why, `#${n}: the reason`)
      }
      same(await at('.bd-card', 162).locator('.bd-tu .tu').innerText(), 'espera Faísca', 'the deadline passed: the owner\'s turn')
      same((await at('.bd-card', 142).locator('.bd-mk').innerText()).trim(), '1 impedido', 'the step impeded while another goes on')
      await look('list')
      const { ask: asks } = await ask<{ ask?: { at: string; calls: number } }>(page, 'issues', 'read', { issue: id(166) })
      check(asks?.calls === 0, 'the issue says when its owner will be asked')
      // The words before the hour are drawn only where no header says them.
      const hour = (await at('.bd-lr', 166).locator('.bd-l-v').innerText()).replace('rever até', '').trim()
      same(hour, asks ? dueWords(asks.at, Date.now()).text : 'an hour', '#166: the list says the hour the issue says')
      await look('panel')
      same(await board2.locator(`.bd-pr[data-open="${id(157)}"]`).evaluateAll((l: any[]) => l.map(x => x.closest('.bd-ps').dataset.sec).filter(x => x === 's-me' || x === 's-imp').join()), 's-me', 'what waits for the person is in one section')
      await look('kanban')
      await at('.bd-card', 161).locator('.bd-go').click()
      await until(async () => (await panelIds()).includes(`issue:${id(164)}`), 'the awaited issue to open')
      check(!(await panelIds()).includes(`issue:${id(161)}`), 'the card\'s own issue stays closed')
    })

    for (const theme of ['dark', 'light'] as const) {
      await scene(`photos impeded ${theme}`, async () => {
        const out = (what: string): string => `${SHOTS}/app-impeded-${what}-${theme}.png`
        await setTheme(theme)
        for (const width of [1366, 600]) {
          await size(width, 900)
          await look('kanban', 'compact')
          await away()
          await crop(page, out(`compact-${width}`), [board2.locator('.bd-kb')])
          await look('kanban')
          await crop(page, out(`expanded-${width}`), [board2.locator('.bd-kb')])
          await look('list')
          await crop(page, out(`list-${width}`), [board2.locator('.bd-list')])
          await look('panel')
          await crop(page, out(`panel-${width}`), [board2.locator('.bd-panel')])
        }
        await size(1366, 900)
      })
    }

    console.log(`photos in ${SHOTS}`)
    check(errors.length === 0, `the window logged errors: ${errors.slice(0, 5).map(e => e.split('\n')[0]).join(' / ')}`)
  } finally {
    await own.stop()
    await killTestPtyd(home).catch(() => [])
    await removeHome(home)
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
  assert.equal(failures.length, 0, `${failures.length} failed:\n${failures.join('\n')}`)
})
