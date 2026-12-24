// E2E of the menus of the issue in groups (extensions/issues, menu-groups.ts) in the REAL app: private home and pipe, hidden window, the
// app's own tetherd, no LLM, only the kit's seeded data. It opens each changed menu and the channel's, in the dark and in the light theme,
// and saves what the person sees to C:/atrium/.tmp/menu-groups-shots/ (`<name>-dark.png`, `<name>-light.png`):
//   issue-more, issue-right (the issue's tab), issue-people, issue-sleep, issue-folder (the ⋯ with that submenu open), issue-pad-row (the
//   menu of the issue's row in the pad), issue-item (a deliverable's menu), issue-closed, issue-channel, workflow-more (the pad's detail).
// What it asserts, by row id (never by a word), and prints to the log:
//   1. the ⋯, the header's right click and the tab's right click start with the heading "Dono: … · para …" and then read the same rows:
//      Renomear…, Emblema…, Etiquetas › (the tab's), Espiar, Mover… | Discutir, Discutir com outro… › | Etiquetas da issue…, Pôr na prancheta ›, Pessoas ›, Canal ›, Levar para ›, Workflow (a group of one row is drawn as that row) |
//      Novo ›, Dormir ›, Pasta e link › | Ações rápidas… | Fechar a issue, Fechar; the close is last, no separator leads, trails or doubles;
//   2. a shared workflow's ⋯ in the pad's detail (a link opens it there, never as a tab): Editar, Aplicar numa issue, Discutir | Pasta e link › | Apagar;
//   3. the pad's row: its own rows on top, then the same groups, and no Mover…; "Ações rápidas…" before "Fechar a issue", the last row; the closed issue has Reabrir and no Fechar a issue.
// The collapsed groups are drawn with the id `group:<label>` (Etiquetas, Discutir com outro…, Pôr na prancheta, Pessoas, Canal, Levar para, Workflow, Novo, Dormir, Pasta e link, Guia); one with a single row is that row.
// Run alone: node --test test/e2e/app.issues-menu-groups.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import type { Locator, Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, writeSettings } from './boards-kit.ts'

declare const window: any
declare const document: any

const SHOTS = 'C:/atrium/.tmp/menu-groups-shots'
const GOD = { id: 'a1', name: 'god' }
const OPEN_TITLE = 'Pintar a parede'
const CLOSED_TITLE = 'Lixar a mesa'
const SEP = '|'

/** What the open menu draws, top to bottom: the rows by their ids ('|' a separator, '# text' a heading), the way the person reads it. */
const drawn = (page: Page): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('#ctx-menu > li')].map((li: any) => (li.classList.contains('sep') || li.getAttribute('role') === 'separator' ? '|' : li.classList.contains('hd') ? `# ${li.textContent}` : (li.dataset.rowId ?? li.className))))

/** The rows inside the submenu of `rowId` (it must be in the DOM; hover it first), '|' for its separators. */
const kidsOf = (page: Page, rowId: string): Promise<string[]> => page.evaluate((id: string) => {
  const li = [...document.querySelectorAll('#ctx-menu > li.sub')].find((l: any) => l.dataset.rowId === id) as any
  return li ? [...li.querySelectorAll(':scope > ul.submenu > li')].map((k: any) => (k.classList.contains('sep') || k.getAttribute('role') === 'separator' ? '|' : k.classList.contains('hd') ? `# ${k.textContent}` : (k.dataset.rowId ?? k.className))) : []
}, rowId)

/** A right click menu starts with its strip of pinned actions ('ctx-strip', '|'): left out, to read it as the ⋯ reads. */
const noStrip = (rows: readonly string[]): string[] => (rows[0] === 'ctx-strip' ? rows.slice(rows[1] === SEP ? 2 : 1) : [...rows])

/** The rows cut in blocks at each separator. */
const blocks = (rows: readonly string[]): string[][] => rows.reduce<string[][]>((out, r) => { if (r === SEP) out.push([]); else out[out.length - 1]!.push(r); return out }, [[]])

/** No separator leads, trails or doubles. */
function tidy(rows: readonly string[], what: string): void {
  assert.notEqual(rows[0], SEP, `${what}: no separator leads`)
  assert.notEqual(rows.at(-1), SEP, `${what}: no separator trails`)
  assert.ok(!rows.some((r, i) => r === SEP && rows[i - 1] === SEP), `${what}: no doubled separator`)
}

test('issue menus in groups: the ⋯, the right clicks, the pad row and the workflow tab read in blocks; shots in both themes', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeSettings(home, { extensions: { enabled: ['issues', 'channels'] } })
  const pipe = uniquePipe(home)
  // The open one: owner, a plan item, an open question and a delivered deliverable. The closed one: closed.
  const open = seedIssue(home, 1, OPEN_TITLE, 'doing', [], { owner: GOD, asks: [{ question: 'Posso seguir?' }], deliveries: [{ text: 'A parede pintada', passlist: ['Veja a sala'] }] })
  const closed = seedIssue(home, 2, CLOSED_TITLE, 'closed', [], { owner: GOD })
  const own = new Owner()
  try {
    let page: Page
    ;({ app: own.app, page } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function' && typeof window.__tether.ext?.channels?.run === 'function')
    // Large enough for the whole menu and its submenu.
    await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(1700, 1000) })
    await sleep(600)

    // ---- the seed that needs the running daemon: for the person, a channel, a desk, a workflow and a shared one ----
    await ask(page, 'issues', 'set', { issue: open.id, to: 'user' })
    const channel = await ask<any>(page, 'channels', 'create', { name: 'obra', title: 'Obra' })
    const channelId: string = channel.channel?.id ?? channel.id
    await ask(page, 'issues', 'channel', { issue: open.id, channel: channelId })
    const desk: string = await page.evaluate(() => window.__tether.activeDesk())
    await ask(page, 'issues', 'desk', { issue: open.id, desk })
    const saved = await ask<any>(page, 'issues', 'workflow', { op: 'save', text: '# Revisão\nComo revisamos\n- Ler o diff\n- Rodar os testes' })
    const sharedId = /\bw_[0-9a-z]+/.exec(JSON.stringify(saved))?.[0]
    assert.ok(sharedId, `the shared workflow's id is in the answer of save: ${JSON.stringify(saved).slice(0, 300)}`)
    await ask(page, 'issues', 'workflow', { op: 'apply', issue: open.id, shared: sharedId })

    const shoot = async (name: string, theme: 'dark' | 'light'): Promise<void> => { await sleep(250); await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` }) }
    const close = async (): Promise<void> => { await page.keyboard.press('Escape'); await page.locator('#ctx-menu').waitFor({ state: 'hidden' }) }
    const menu = async (): Promise<string[]> => { await page.locator('#ctx-menu').waitFor(); await page.locator('#ctx-menu > li').first().waitFor(); return drawn(page) }
    const issuePane = (title: string): Locator => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const tabOf = (paneId: string): Locator => page.locator(`.tether-tab[data-slot="${paneId}"]`)
    const activate = (paneId: string): Promise<void> => page.evaluate(id => window.__tether.activatePanel(id), paneId)
    const openIssue = async (id: string): Promise<void> => { await follow(app, `tether://issue/${id}`); await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id) }
    /** The submenu of `rowId` open under the pointer: hovered, and waited for. */
    const hoverSub = async (rowId: string): Promise<void> => {
      const li = page.locator(`#ctx-menu > li.sub[data-row-id="${rowId}"]`)
      await li.hover()
      await li.locator(':scope > ul.submenu').waitFor({ state: 'visible' })
    }

    // The block the design says an issue's menu has; the description and the flip are optional rows of the "set" block.
    const ISSUE_BLOCKS = [
      ['issues.rename', 'tab.emblem', 'group:Etiquetas', 'tab.peek', 'issues.move'],
      ['issues.discuss', 'group:Discutir com outro canal ou agente'],
      ['issues.tags', 'group:Pôr na prancheta', 'group:Pessoas', 'group:Canal', 'group:Levar para', 'issues.wf-apply'],
      ['group:Novo', 'group:Dormir', 'group:Pasta e link'],
      ['menu.quick-actions'],
      ['issues.close', 'tab.close'],
    ]
    const withoutOptional = (rows: readonly string[]): string[] => rows.filter(r => r !== 'issues.description' && r !== 'issues.flip')
    const checkOpenIssue = (rows: string[], what: string): void => {
      tidy(rows, what)
      assert.match(rows[0]!, /^# Dono: god · para .+/, `${what}: starts with the heading "Dono: … · para …"`)
      // The heading stands over the first block (no separator between it and Renomear…).
      assert.deepEqual(blocks(withoutOptional(rows.slice(1))), ISSUE_BLOCKS, `${what}: the blocks`)
      assert.equal(rows.at(-1), 'tab.close', `${what}: the close is last`)
      assert.equal(rows.at(-2), 'issues.close', `${what}: Fechar a issue right before it`)
    }

    // ---- the issues as tabs, while the pad does not exist yet (the workflow's link opens the pad's own detail, last) ----
    await openIssue(open.id)
    await openIssue(closed.id)

    // One step does not cost the others: a failure (an assertion or a missing element) is written down, the menu is closed, and the
    // run goes on to the next shot; the test fails at the end with the whole list.
    const failures: string[] = []
    let theme: 'dark' | 'light' = 'dark'
    const step = async (what: string, fn: () => Promise<void>): Promise<void> => {
      try { await fn() } catch (e) { failures.push(`[${theme}] ${what}: ${(e as Error).message.split('\n').slice(0, 6).join(' / ')}`); console.log(`FAILED [${theme}] ${what}`) }
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForFunction(() => !document.getElementById('ctx-menu'), undefined, { timeout: 3000 }).catch(() => {})
    }
    const soft = (what: string, fn: () => void): void => { try { fn() } catch (e) { failures.push(`[${theme}] ${what}: ${(e as Error).message.split('\n').slice(0, 6).join(' / ')}`) } }
    // In the pad the workflow's menu has no tab rows (no emblem, peek or close of a tab).
    // (the group of one, Pasta e link, is its row: Copiar link.)
    const WF_BLOCKS = [['issues.swf-edit', 'issues.swf-apply', 'issues.swf-discuss'], ['issues.swf-copy'], ['issues.swf-remove']]

    for (const t of ['dark', 'light'] as const) {
      theme = t
      await page.evaluate((x) => (globalThis as unknown as { tether: { setTheme(s: string): void } }).tether.setTheme(x), theme)
      await page.waitForFunction((x) => document.documentElement.dataset.theme === x, theme)

      // ---- 1. the open issue: the ⋯, then its submenus ----
      await activate(`issue:${open.id}`)
      const pane = issuePane(OPEN_TITLE)
      await pane.locator('.is-t').waitFor()
      let more: string[] = []
      await step('⋯ and its submenus', async () => {
        await pane.locator('.ab-more').first().click({ timeout: 10_000 })
        more = await menu()
        await shoot('issue-more', theme)
        console.log(`${theme} ⋯: ${more.join(' ')}`)
        soft('⋯', () => checkOpenIssue(more, '⋯'))
        for (const [sub, shot, kids] of [
          ['group:Pessoas', 'issue-people', ['issues.owner', 'issues.to']],
          ['group:Dormir', 'issue-sleep', ['issues.suspend', 'issues.hibernate']],
          ['group:Pasta e link', 'issue-folder', ['issues.copy-link', 'issues.activity']],
          ['group:Novo', undefined, ['issues.mine', 'issues.attach']],
          ['group:Canal', undefined, ['issues.channel-swap', 'issues.channel-unlink']],
        ] as const) {
          await hoverSub(sub)
          const inside = await kidsOf(page, sub)
          if (shot) await shoot(shot, theme)
          console.log(`${theme} ${sub}: ${inside.join(' ')}`)
          soft(sub, () => { for (const k of kids) assert.ok(inside.includes(k), `${sub} has ${k}`) })
        }
      })

      // ---- the header's right click and the tab's right click: the same rows ----
      let head: string[] = []
      await step('header right click', async () => {
        await pane.locator('.is-head .is-t').first().click({ button: 'right', timeout: 10_000 })
        head = noStrip(await menu())
        console.log(`${theme} header right: ${head.join(' ')}`)
        soft('header right click', () => checkOpenIssue(head, 'header right click'))
        soft('header right click = ⋯', () => assert.deepEqual(head, more))
      })
      await step('tab right click', async () => {
        await tabOf(`issue:${open.id}`).click({ button: 'right', timeout: 10_000 })
        const right = noStrip(await menu())
        await shoot('issue-right', theme)
        console.log(`${theme} tab right: ${right.join(' ')}`)
        soft('tab right click', () => checkOpenIssue(right, 'tab right click'))
        soft('tab right click = ⋯', () => assert.deepEqual(right, more))
      })

      // ---- 2. a menu of an item: the deliverable the person confers ----
      await step('item menu', async () => {
        const item = pane.locator('.is-it[data-id^="d"]').first()
        await item.waitFor({ timeout: 10_000 })
        await item.scrollIntoViewIfNeeded()
        await item.click({ button: 'right', position: { x: 8, y: 8 }, timeout: 10_000 })
        const itemRows = noStrip(await menu())
        await shoot('issue-item', theme)
        console.log(`${theme} item (deliverable): ${itemRows.join(' ')}`)
        soft('item menu', () => {
          tidy(itemRows, 'item menu')
          assert.ok(itemRows.includes('issues.approve') && itemRows.includes('issues.return'), 'the delivered deliverable can be approved or returned')
          assert.ok(itemRows[0]!.startsWith('# '), 'the item menu starts with its words')
        })
      })

      // ---- 3. the closed issue ----
      await step('closed issue ⋯', async () => {
        await activate(`issue:${closed.id}`)
        const done = issuePane(CLOSED_TITLE)
        await done.locator('.is-t').waitFor({ timeout: 10_000 })
        await done.locator('.ab-more').first().click({ timeout: 10_000 })
        const closedRows = await menu()
        await shoot('issue-closed', theme)
        console.log(`${theme} closed ⋯: ${closedRows.join(' ')}`)
        soft('closed ⋯', () => {
          tidy(closedRows, 'closed ⋯')
          assert.ok(closedRows.includes('issues.reopen'), 'the closed issue offers Reabrir a issue')
          assert.equal(closedRows.includes('issues.close'), false, 'the closed issue has no Fechar a issue')
          assert.equal(closedRows.at(-1), 'tab.close', 'the close of the tab is last')
        })
      })

      // ---- 5. the issue's row in the pad ----
      await step('pad row', async () => {
        if ((await page.locator('.ip-pad').count()) === 0) await page.click('button.sb-icon[data-pad="issues.list"]', { timeout: 10_000 })
        // Leaving the workflow's detail (the light round) goes back to the "workflows" view: the issues' rows are hidden until "issues" is chosen.
        await page.locator('.ip-pad .ip-flip [data-a="side"][data-v="issues"]').click({ timeout: 10_000 })
        await page.locator('.ip-pad .ip-row').first().waitFor({ timeout: 10_000 })
        const row = page.locator('.ip-list .ip-row').filter({ hasText: OPEN_TITLE }).first()
        await row.hover()
        await row.locator('[data-a="menu"]').first().click({ force: true, timeout: 10_000 })
        const padRows = await menu()
        await shoot('issue-pad-row', theme)
        console.log(`${theme} pad row: ${padRows.join(' ')}`)
        soft('pad row', () => {
          tidy(padRows, 'pad row')
          assert.ok(padRows.includes('issues.pad-open-tab'), 'the pad row has its own Abrir em guia')
          assert.ok(padRows.indexOf('issues.pad-open-tab') < padRows.indexOf('issues.rename'), 'its own rows are on top, the issue\'s after')
          assert.equal(padRows.includes('issues.move'), false, 'no Mover… in the pad\'s row')
          for (const id of ['issues.tags', 'group:Pessoas', 'group:Canal', 'issues.wf-apply', 'group:Novo', 'group:Dormir', 'group:Pasta e link', 'group:Guia', 'issues.close']) assert.ok(padRows.includes(id), `pad row: ${id}`)
          assert.ok(padRows.indexOf('group:Guia') === padRows.indexOf('issues.pad-open-tab') + 1, 'pad row: Guia › right below Abrir em guia')
          assert.equal(padRows.at(-1), 'issues.close', 'pad row: Fechar a issue is last')
          assert.ok(padRows.indexOf('menu.quick-actions') < padRows.indexOf('issues.close'), 'pad row: Ações rápidas… before Fechar a issue')
        })
      })

      // ---- the channel's, to compare ----
      await step('channel ⋯', async () => {
        await page.evaluate((id) => window.__tether.ext.channels.run('channels.open', { channel: id }), channelId)
        await page.locator(`.ch-pane[data-channel="${channelId}"] .ch-head .ab-more`).click({ timeout: 10_000 })
        await page.locator('#ctx-menu').waitFor()
        await shoot('issue-channel', theme)
        console.log(`${theme} channel ⋯: ${(await drawn(page)).join(' ')}`)
      })

      // ---- the shared workflow, LAST: a link opens it as the pad's detail (never a tab); its ⋯ is the bar of that detail ----
      await step('workflow ⋯ (pad detail)', async () => {
        await follow(app, `tether://workflow/${sharedId}`)
        await page.waitForFunction((i) => window.__tether.ext.issues.issuesPad()?.detail?.id === i, sharedId, { timeout: 10_000 })
        const wfPane = page.locator(`.sw-pane[data-workflow="${sharedId}"]`)
        await wfPane.locator('.ab-more').first().click({ timeout: 10_000 })
        const rows = await menu()
        await shoot('workflow-more', theme)
        console.log(`${theme} workflow ⋯: ${rows.join(' ')}`)
        soft('workflow ⋯', () => {
          tidy(rows, 'workflow ⋯')
          assert.deepEqual(blocks(rows.filter(r => !r.startsWith('# ') && r !== 'menu.quick-actions')).filter(b => b.length > 0), WF_BLOCKS, 'workflow ⋯: the blocks')
          assert.equal(rows.at(-1), 'issues.swf-remove', 'workflow ⋯: Apagar is last')
          assert.ok(rows.indexOf('menu.quick-actions') < rows.indexOf('issues.swf-remove'), 'workflow ⋯: Ações rápidas… before Apagar')
        })
        await close()
        await page.locator('.pad-crumb-back').first().click({ timeout: 10_000 })
        await page.waitForFunction(() => window.__tether.ext.issues.issuesPad()?.mode !== 'detail', undefined, { timeout: 10_000 })
      })
    }
    assert.deepEqual(failures, [], `${failures.length} expectation(s) failed (every shot was still taken):\n${failures.join('\n')}`)
  } finally {
    const alive = await own.stop()
    removeHome(home)
    console.log('test processes still alive:', alive)
  }
})
