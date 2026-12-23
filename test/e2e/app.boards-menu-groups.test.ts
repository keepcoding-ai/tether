// E2E of the menus of the boards in groups (extensions/boards, issue#7) in the REAL app: private home and pipe, hidden window, the app's
// own tetherd, no LLM, only the kit's seeded data. It opens each changed menu and the channel's, in the dark and in the light theme, and
// saves what the person sees to C:/atrium/.tmp/menu-groups-shots/ (board-more, board-right, board-row, channel; -dark and -light):
//   1. the board's ⋯ and its right click read the same: Renomear…, Emblema…, Espiar, Mover…, "Mostrar colunas como ›" | "Pasta e link ›" |
//      Apagar o quadro, the close; and there is one rename and one link of each kind;
//   2. the row of the list: Responder | Pôr em primeiro, Pôr no fim, Escolher | Tags…, Mesa…, Quem dirige… (Suspender when the issue can);
//   3. "Só as issues…" in blocks apart.
// Run alone: node --test test/e2e/app.boards-menu-groups.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, writeSettings, type StageName } from './boards-kit.ts'

declare const window: any
declare const document: any

const SHOTS = 'C:/atrium/.tmp/menu-groups-shots'
const GOD = { id: 'a1', name: 'god' }
const ISSUES: [string, StageName, boolean][] = [
  ['Pintar a parede', 'planning', true],
  ['Lixar a mesa', 'planning', false],
  ['Pintar o portão', 'doing', false],
  ['Trocar a lâmpada', 'doing', false],
]

/** What the open menu draws, top to bottom: the rows by their ids ('|' a separator), the way the person reads it. */
const drawn = (page: Page): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('#ctx-menu > li')].map((li: any) => (li.classList.contains('sep') || li.getAttribute('role') === 'separator' ? '|' : (li.dataset.rowId ?? li.className))))

test('boards menus in groups: the ⋯, the right click and the row read in blocks; shots in both themes', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeSettings(home, { extensions: { enabled: ['issues', 'boards', 'channels'] } })
  const pipe = uniquePipe(home)
  ISSUES.forEach(([title, stage, asks], i) => seedIssue(home, i + 1, title, stage, [], { owner: GOD, ...(asks ? { asks: [{ question: 'Posso seguir?' }] } : {}) }))
  const own = new Owner()
  try {
    let page: Page
    ;({ app: own.app, page } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function')
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(620, 820) })
    await sleep(600)

    const kanban = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {} })).board.id
    await follow(app, `tether://board/${kanban}`)
    await page.waitForFunction((b) => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.draws > 0 }, kanban, { timeout: 20_000 })
    const pane = page.locator('.bd-pane').first()

    const channel = (await ask<any>(page, 'channels', 'create', { name: 'obra', title: 'Obra' }))
    const channelId: string = channel.channel?.id ?? channel.id
    const shoot = async (name: string, theme: 'dark' | 'light'): Promise<void> => { await sleep(250); await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` }) }
    const close = async (): Promise<void> => { await page.keyboard.press('Escape'); await page.locator('#ctx-menu').waitFor({ state: 'hidden' }) }

    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((t) => (globalThis as unknown as { tether: { setTheme(s: string): void } }).tether.setTheme(t), theme)
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme)

      // ---- 1. the board's ⋯ and the tab's right click: one reading ----
      await pane.locator('.bd-h1 .ab-more').click()
      await page.locator('#ctx-menu').waitFor()
      const more = await drawn(page)
      await shoot('board-more', theme)
      await close()
      await page.locator('.tether-tab[data-pane-type="boards-board"]').first().click({ button: 'right' })
      await page.locator('#ctx-menu').waitFor()
      const right = await drawn(page)
      await shoot('board-right', theme)
      await close()
      console.log(`${theme} ⋯: ${more.join(' ')}\n${theme} right: ${right.join(' ')}`)
      for (const [what, rows] of [['⋯', more], ['right click', right]] as const) {
        assert.equal(rows.filter(r => r === 'boards.rename' || r === 'pane.rename').length, 1, `${what}: one rename row`)
        assert.ok(rows.includes('boards.remove'), `${what}: Apagar o quadro`)
        assert.equal(rows.filter(r => r.startsWith('group:Pasta e link')).length, 1, `${what}: "Pasta e link ›"`)
        assert.equal(rows.includes('boards.copy-link'), false, `${what}: the board's link is inside "Pasta e link ›", not loose`)
        assert.ok(rows.indexOf('boards.remove') > rows.findIndex(r => r.startsWith('group:Pasta e link')), `${what}: Apagar after the groups`)
      }

      // ---- 2. the row of the list ----
      const list = (await ask<{ board: { id: string } }>(page, 'boards', 'set', { id: kanban, view: 'list' }))
      void list
      await page.waitForFunction((b) => { const s = window.__tether.ext.boards.board(b); return s?.view === 'list' && Object.values(s.listRows).flat().length >= 4 }, kanban, { timeout: 20_000 })
      const row = pane.locator('.bd-lr', { hasText: 'Pintar a parede' }).first()
      await row.hover()
      await row.locator('.bd-rm').click({ force: true })
      await page.locator('#ctx-menu').waitFor()
      const rowRows = await drawn(page)
      await shoot('board-row', theme)
      await close()
      console.log(`${theme} row: ${rowRows.join(' ')}`)
      assert.ok(rowRows.includes('boards.choose') && rowRows.includes('boards.tags') && rowRows.includes('boards.owner'), 'the row menu has its rows')
      assert.equal(rowRows[0], 'boards.answer', 'the issue that waits for the person leads with Responder')
      assert.ok(rowRows.indexOf('|') > 0, 'the row menu has blocks apart')
      assert.deepEqual(rowRows.slice(rowRows.indexOf('boards.tags'), rowRows.indexOf('boards.tags') + 3), ['boards.tags', 'boards.desk', 'boards.owner'], 'Tags, Mesa, Quem dirige together')
      await ask<any>(page, 'boards', 'set', { id: kanban, view: 'kanban' })

      // ---- the channel's, the mold ----
      await page.evaluate((id) => window.__tether.ext.channels.run('channels.open', { channel: id }), channelId)
      await page.locator(`.ch-pane[data-channel="${channelId}"] .ch-head .ab-more`).click()
      await page.locator('#ctx-menu').waitFor()
      await shoot('channel', theme)
      await close()
      await page.locator('.tether-tab[data-pane-type="boards-board"]').first().click()
    }
  } finally {
    const alive = await own.stop()
    removeHome(home)
    console.log('test processes still alive:', alive)
  }
})
