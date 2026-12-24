// E2E of the issues and boards in the toolbar's search (extensions/{issues,boards}/renderer/search.ts) in the REAL app: hidden
// window, private home and pipe, the app's own tetherd, no LLM. The home holds 50 open and 400 closed issues and 3 boards,
// written before the launch through each store's own write path. What it proves, by what the person sees:
//   - a title finds an open issue (number, title, state) and not a closed one; a number finds any issue, closed ones with the state;
//   - choosing a row opens the issue's or the board's tab;
//   - the tabs stay above the extensions' groups;
//   - the time from the keystroke to the tab rows and to the issues group, over 10 queries (printed).
// Captures of the window (search-issues-<step>-<theme>.png) in TETHER_E2E_SHOTS or test/e2e/artifacts.
// Run alone: node --test test/e2e/app.session-search-issues.test.ts   (the build is remade unless BOARDS_NO_BUILD=1)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { openBoardsStore } from '../../extensions/boards/daemon/store.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { closeIssue } from '../../extensions/issues/rules.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { build, launch, Owner, root, writeSettings } from './boards-kit.ts'

declare const window: any
declare const document: any
declare const MutationObserver: any
declare const requestAnimationFrame: (cb: () => void) => number

const SHOTS = process.env.TETHER_E2E_SHOTS ?? join(root, 'test', 'e2e', 'artifacts')
const SEED_OPEN = 50
const SEED_CLOSED = 400

const OPEN_CLARABOIA = 'Vedar a claraboia do corredor'
const CLOSED_CLARABOIA = 'Trocar o vidro da claraboia'
const OPEN_GATE = 'Lubrificar o portão da entrada'
const BOARD_KITCHEN = 'Reforma da cozinha'
const BOARDS = [BOARD_KITCHEN, 'Jardim de inverno', 'Obra do sótão']
const QUERIES = ['telhado', 'janela', 'parede', 'varanda', 'banheiro', 'cozinha', 'garagem', 'lavanderia', 'escritório', 'armário']

/** The open titles: the ones the steps name, then every action in every place. */
function openTitles(): string[] {
  const named = [OPEN_CLARABOIA, OPEN_GATE, 'Orçar a reforma da cozinha', 'Trocar a torneira da cozinha', 'Instalar o exaustor da cozinha']
  const actions = ['Pintar a parede', 'Revisar a tomada', 'Consertar a janela', 'Limpar o ralo', 'Medir o armário']
  const places = ['do telhado', 'da varanda', 'do banheiro', 'da garagem', 'da lavanderia', 'do escritório', 'do quintal', 'do porão', 'da sala']
  return [...named, ...actions.flatMap(a => places.map(p => `${a} ${p}`))]
}

/** The closed titles: 20 actions by 20 things, one of them replaced by the closed one the steps name. */
function closedTitles(): string[] {
  const actions = ['Comprar', 'Devolver', 'Orçar', 'Encomendar', 'Buscar', 'Separar', 'Etiquetar', 'Guardar', 'Vender', 'Doar', 'Conferir', 'Testar', 'Montar', 'Desmontar', 'Envernizar', 'Lixar', 'Fotografar', 'Catalogar', 'Embalar', 'Descartar']
  const things = ['as cortinas', 'o tapete', 'a estante', 'o abajur', 'a escada', 'o ventilador', 'as cadeiras', 'o espelho', 'a mangueira', 'o sofá', 'as prateleiras', 'o colchão', 'a bicicleta', 'o cortador de grama', 'as ferramentas', 'o baú', 'a mesa dobrável', 'o filtro de água', 'as lâmpadas', 'o cabideiro']
  const all = actions.flatMap(a => things.map(t => `${a} ${t}`))
  all[0] = CLOSED_CLARABOIA
  return all
}

interface Seeded { id: string; number: number; title: string }

/** Writes issues and boards into the home by the stores' own write paths, before the app starts. */
async function seed(home: string): Promise<{ open: Seeded[]; closed: Seeded[]; boards: Map<string, string> }> {
  const store = openIssuesStore({ io: fsIo, home, flushMs: 60_000 })
  await store.ready
  const person = { id: 'user', name: 'Pessoa' }
  const make = async (title: string): Promise<Seeded> => {
    const { issue } = await store.create({ title, person, description: 'Anotado para resolver na próxima rodada da casa.' }, person)
    return { id: issue.id, number: issue.number, title }
  }
  const closed: Seeded[] = []
  for (const title of closedTitles()) closed.push(await make(title))
  for (const s of closed) await store.actOnIssue(s.id, person, ({ issue }, stamp) => closeIssue(issue, 'feito', stamp))
  const open: Seeded[] = []
  for (const title of openTitles()) open.push(await make(title))
  await store.dispose()
  assert.equal(closed.length, SEED_CLOSED)
  assert.equal(open.length, SEED_OPEN)

  const boardStore = openBoardsStore({ io: fsIo, home })
  await boardStore.ready
  const boards = new Map<string, string>()
  for (const name of BOARDS) boards.set(name, (await boardStore.create({ name })).id)
  return { open, closed, boards }
}

/** A row of the open list: `group` is the head above it (null: a tab's row). */
interface Row { group: string | null; title: string; place: string; selected: boolean }

const listed = (page: Page): Promise<Row[]> => page.evaluate(() => {
  const list = document.querySelector('#session-search .ss-list')
  if (!list || list.hidden) return []
  let group: string | null = null
  const rows: Row[] = []
  for (const el of list.children) {
    if (el.classList.contains('ss-head')) group = el.textContent
    else if (el.classList.contains('ss-item')) rows.push({ group, title: el.querySelector('.ss-title').textContent, place: el.querySelector('.ss-place')?.textContent ?? '', selected: el.classList.contains('selected') })
  }
  return rows
})

test('the search finds issues and boards: by title, by number, by name; tabs first; time to paint', { timeout: 600_000 }, async () => {
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const own = new Owner()
  try {
    writeSettings(home)
    const { open, closed, boards } = await seed(home)
    const claraboia = open.find(s => s.title === OPEN_CLARABOIA)!
    const gate = open.find(s => s.title === OPEN_GATE)!
    const old = closed.find(s => s.title === CLOSED_CLARABOIA)!
    const kitchen = boards.get(BOARD_KITCHEN)!

    let page: Page, errors: string[]
    ;({ app: own.app, page, errors } = await launch(home, uniquePipe(home)))
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')
    await own.app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1500)

    const input = page.locator('#session-search input')
    const item = (title: string) => page.locator('#session-search .ss-item').filter({ has: page.getByText(title, { exact: true }) })
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
    }
    const shot = async (step: number, theme: 'light' | 'dark'): Promise<void> => {
      await setTheme(theme)
      // A hidden window paints late: two frames before the capture.
      await page.evaluate(() => new Promise<void>(r => { requestAnimationFrame(() => { requestAnimationFrame(() => r()) }) }))
      await page.screenshot({ path: join(SHOTS, `search-issues-${step}-${theme}.png`) })
    }
    const search = async (text: string): Promise<void> => {
      if (!await input.isVisible()) await page.click('#ss-open')
      await input.fill('')
      await input.fill(text)
    }
    const dismiss = async (): Promise<void> => {
      await input.press('Escape')
      await input.waitFor({ state: 'hidden' })
    }
    await setTheme('dark')
    await page.click('#ss-open')
    const placeholder = await input.getAttribute('placeholder')
    assert.ok(placeholder?.includes('issue') && placeholder.includes('quadro'), `both sources are in the box: ${placeholder}`)

    // 2. Part of an open title: number, title and state; the closed one with the same word does not come.
    await search('clarab')
    await item(`#${claraboia.number} ${claraboia.title}`).waitFor()
    let rows = await listed(page)
    assert.deepEqual(rows.map(r => [r.group, r.title, r.place]), [['Issues', `#${claraboia.number} ${claraboia.title}`, 'planejando']])
    await shot(2, 'dark')
    await shot(2, 'light')
    await setTheme('dark')
    await dismiss()

    // 3. The number of an open issue: its row, and Enter opens its tab.
    await search(`#${gate.number}`)
    await item(`#${gate.number} ${gate.title}`).waitFor()
    rows = await listed(page)
    const gateRow = rows.find(r => r.title === `#${gate.number} ${gate.title}`)!
    assert.deepEqual([gateRow.group, gateRow.place, gateRow.selected], ['Issues', 'planejando', true])
    await shot(3, 'dark')
    await input.press('Enter')
    await page.waitForFunction(id => window.__tether.activeId() === id, `issue:${gate.id}`)
    await page.locator(`.tether-tab[data-slot="issue:${gate.id}"]`).filter({ hasText: gate.title }).waitFor()

    // 4. The number of a closed issue: its row, with the closed state.
    await search(`#${old.number}`)
    await item(`#${old.number} ${old.title}`).waitFor()
    rows = await listed(page)
    const oldRow = rows.find(r => r.title === `#${old.number} ${old.title}`)!
    assert.deepEqual([oldRow.group, oldRow.place], ['Issues', 'encerrada'])
    await shot(4, 'dark')
    await dismiss()

    // 5. Part of a board's name: its row, and choosing it opens the board's tab.
    await search('da cozi')
    await item(BOARD_KITCHEN).waitFor()
    rows = await listed(page)
    assert.deepEqual(rows.filter(r => r.group === 'Quadros').map(r => r.title), [BOARD_KITCHEN])
    await shot(5, 'dark')
    await shot(5, 'light')
    await setTheme('dark')
    await item(BOARD_KITCHEN).click()
    await page.waitForFunction(id => window.__tether.activeId() === id, `board:${kitchen}`)
    await page.locator('.bd-pane .bd-name:visible', { hasText: BOARD_KITCHEN }).waitFor()

    // 6. The name of an open tab: its row comes first, above the extensions' groups.
    await search('cozinha')
    await page.locator('#session-search .ss-head', { hasText: 'Issues' }).waitFor()
    rows = await listed(page)
    assert.deepEqual([rows[0]!.group, rows[0]!.title, rows[0]!.selected], [null, BOARD_KITCHEN, true])
    assert.equal(rows.filter(r => r.title === BOARD_KITCHEN).length, 1, 'the open board is not repeated in a group')
    assert.ok(rows.some(r => r.group === 'Issues'), 'the issues group is under the tab')
    await dismiss()

    // 7. Speed, measured in the page from the input event: the list redrawn with the tab rows, and the issues group painted.
    await page.click('#ss-open')
    await page.evaluate(() => {
      const box = document.querySelector('#session-search input')
      const list = document.querySelector('#session-search .ss-list')
      let now: { t0: number; seen: boolean } | undefined
      window.addEventListener('input', (e: any) => {
        if (e.target !== box) return
        window.__searchTime = {}
        now = box.value === '' ? undefined : { t0: performance.now(), seen: false }
      }, true)
      new MutationObserver(() => {
        const mine = now
        if (!mine) return
        const time = window.__searchTime
        time.tabs ??= performance.now() - mine.t0
        if (mine.seen || ![...list.querySelectorAll('.ss-head')].some((h: any) => h.textContent === 'Issues')) return
        mine.seen = true
        requestAnimationFrame(() => { setTimeout(() => { time.issues = performance.now() - mine.t0 }, 0) })
      }).observe(list, { childList: true })
    })
    const times: { tabs: number; issues: number }[] = []
    for (const query of QUERIES) {
      await search(query)
      await page.waitForFunction(() => window.__searchTime?.issues !== undefined)
      times.push(await page.evaluate(() => window.__searchTime))
    }
    const stats = (xs: number[]): { median: number; max: number } => {
      const s = [...xs].sort((a, b) => a - b)
      return { median: (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2, max: s.at(-1)! }
    }
    const tabs = stats(times.map(t => t.tabs)), issues = stats(times.map(t => t.issues))
    console.log(`SEARCH TIME over ${times.length} queries, ${SEED_OPEN} open + ${SEED_CLOSED} closed issues`)
    console.log(`  (a) tab rows updated:    median ${tabs.median.toFixed(1)} ms, max ${tabs.max.toFixed(1)} ms`)
    console.log(`  (b) issues group painted: median ${issues.median.toFixed(1)} ms, max ${issues.max.toFixed(1)} ms`)
    assert.ok(issues.max < 1500, `the issues group painted in ${issues.max.toFixed(1)} ms at worst`)
    if (errors.length > 0) console.log(`app errors:\n${errors.join('\n')}`)
  } finally {
    await own.stop()
    await removeHome(home)
  }
  assert.deepEqual(own.alive(), [], 'no process of the test is left')
})
