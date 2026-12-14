// E2E of the pad "Issues" (delivery 6) in the REAL app, hidden window, on a private home: the app starts its own tetherd, nothing touches the
// person's tether. Seeded through the store's own write path before the launch. Proven here (what only the screen shows):
//   1. the pad opens from its icon; the list is grouped by moment and "Esperam você" is cut at 5 with the row "mais 2";
//   2. a search plus a chip ("filtrar por") narrows the list; Limpar brings it back; grouping by dono groups by agent;
//   3. an inline answer under a row of "Esperam você", then Desfazer (the question waits again);
//   4. Ctrl and Shift choose 3 rows; the batch Suspender asks a reason and moves them to Suspensas; Desfazer puts them back;
//   5. the closed view groups by month; Reabrir takes an issue back to the list and the keyboard goes to the next row, so Esc leaves the view;
//   6. an issue opens inside the pad; Esc comes back to the same row, with the keyboard on it;
//   7. the workflows side: a search hits a rule; a workflow opens with "Em uso" showing a changed copy; "Trazer para o modelo" brings it;
//      "e N encerradas" opens the closed view filtered by that workflow; a tether://workflow link opens the pad on the workflow (no tab);
//   8. no error in the page.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-pad.test.ts   (the build is made before: npm run app:build; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type Page } from 'playwright-core'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { closeIssue } from '../../extensions/issues/rules.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: any
declare const document: any
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

test('issues pad: list by moment, search and chip, by dono, inline answer, batch, closed by month, detail, workflows side and the link', { timeout: 600_000 }, async () => {
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const store = openIssuesStore({ io: fsIo, home, flushMs: 60_000 })
  await store.ready
  const person = { id: 'user', name: 'Pessoa' }
  const ana = { id: 'a1', name: 'ana' }
  const beto = { id: 'a2', name: 'beto' }
  const made = async (title: string, owner: { id: string; name: string }, tags: string[]): Promise<{ id: string; number: number }> => { const r = await store.create({ title, person, owner, tags, description: `Sobre ${title}.` }, person); return { id: r.issue.id, number: r.issue.number } }
  for (let i = 1; i <= 7; i++) {
    const { id } = await made(`Pergunta pendente número ${i}`, ana, i % 2 ? ['menu'] : ['ui'])
    await store.actOnItems(id, ana, (d, s) => askQuestion(d, { question: 'Qual planta usar para o levantamento?', options: ['a nova', 'a de 2024'] }, s))
  }
  await made('Medir o menu de ações', ana, ['menu'])
  await made('Trocar o ícone da barra', beto, [])
  const wfIssues: number[] = []
  for (const t of ['Publicar a versão nova', 'Corrigir o menu', 'Medir o tempo de abertura', 'Antiga já entregue']) wfIssues.push((await made(t, ana, [])).number)
  const closedIds: string[] = []
  for (const t of ['Fechada de outubro', 'Fechada de outubro dois', 'Fechada de novembro', 'Fechada de novembro dois', 'Fechada de novembro três', 'Fechada de novembro quatro', 'Fechada de novembro cinco', 'Fechada de novembro seis']) {
    const { id } = await made(t, beto, ['velha'])
    await store.actOnIssue(id, person, ({ issue }, stamp) => closeIssue(issue, 'resolvida na semeadura', stamp))
    closedIds.push(id)
  }
  await store.dispose()
  // Two months in the closed file: the closed view groups by month of closing.
  const closedFile = join(home, 'issues', 'closed.json')
  const closedDoc = JSON.parse(readFileSync(closedFile, 'utf8')) as { issues: { id: string; closedAt?: string }[] }
  for (const s of closedDoc.issues) { const k = closedIds.indexOf(s.id); if (k >= 0) s.closedAt = k < 2 ? '2026-10-14T12:00:00.000Z' : '2026-11-09T12:00:00.000Z' }
  writeFileSync(closedFile, JSON.stringify(closedDoc))

  const pipe = uniquePipe(home)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [join(root, 'app', 'dist', 'main.cjs')], env })
  const daemons: Owned[] = []
  try {
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))?.pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.setViewportSize({ width: 1300, height: 800 }).catch(() => {})

    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string | (() => string | Promise<string>)): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${typeof what === 'function' ? await what() : what}`); await sleep(100) }
    }
    const view = (): Promise<any> => page.evaluate(() => window.__tether.ext.issues.issuesPad())
    const groups = (scope = '.ip-list'): Promise<string[]> => page.evaluate(s => [...document.querySelectorAll(`${s} .ip-g .ip-gt`)].map((e: any) => e.textContent.trim()), scope)
    const rowTexts = (scope = '.ip-list'): Promise<string[]> => page.evaluate(s => [...document.querySelectorAll(`${s} .ip-row`)].map((r: any) => r.innerText.replace(/\s+/g, ' ').trim()), scope)
    const req = (name: string, args: unknown): Promise<any> => page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }).then((r: any) => r.result), [name, args] as const)
    const wf = (args: Record<string, unknown>): Promise<any> => req('workflow', args)
    const follow = async (url: string): Promise<void> => { await app.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }

    // ---- 1. open the pad: groups by moment, "Esperam você" cut at 5 ------------------------------------------------------------------
    await page.waitForSelector('button.sb-icon[data-pad="issues.list"]', { timeout: 30_000 })
    await page.click('button.sb-icon[data-pad="issues.list"]')
    await page.waitForSelector('.ip-pad .ip-row', { timeout: 20_000 })
    await until(async () => (await groups()).includes('Esperam você'), 15_000, "the group Esperam você")
    const g1 = await groups()
    assert.equal(g1[0], 'Esperam você', `"Esperam você" comes first: ${g1.join(' | ')}`)
    const you = (await rowTexts()).filter(t => t.includes('Pergunta pendente'))
    assert.equal(you.length, 5, `"Esperam você" shows 5 of the 7 questions: ${you.join(' // ')}`)
    assert.match(await page.locator('.ip-list .ip-m').first().innerText(), /mais 2/, 'the row says "mais 2"')
    assert.equal((await view()).open, 13, 'the pad holds the 13 open issues')

    // ---- 2. search + chip, then by dono -----------------------------------------------------------------------------------------------
    await page.fill('.ip-q', 'menu')
    await until(async () => (await rowTexts()).some(t => t.includes('Medir o menu')), 15_000, 'the search "menu" to find "Medir o menu de ações"')
    await until(async () => !(await rowTexts()).some(t => t.includes('Trocar o ícone')), 15_000, async () => `the search to leave out what has no "menu" (rows: ${(await rowTexts()).join(' // ').slice(0, 400)})`)
    const chip = page.locator('.ip-flt [data-a="addf"]').first()
    await chip.waitFor()
    await chip.click()
    await until(async () => (await view()).filters.length === 1, 10_000, 'the chip to become a filter')
    assert.equal((await view()).q, '', 'the word became the filter')
    await until(async () => (await page.locator('.ip-flt .ip-chip.on').count()) >= 1, 10_000, 'the filter chip to show on')
    await until(async () => (await rowTexts()).length >= 1, 10_000, 'the filter to keep rows')
    await page.locator('.ip-flt [data-a="clear"]').first().click()
    await until(async () => (await view()).filters.length === 0 && (await rowTexts()).some(t => t.includes('Trocar o ícone')), 10_000, 'Limpar to bring the whole list back')
    await page.click('.ip-by [data-v="owner"]')
    await until(async () => (await view()).by === 'owner', 10_000, 'the list to group by dono')
    await until(async () => { const g = (await groups()).join('|'); return g.includes('ana') && g.includes('beto') }, 10_000, async () => `groups ana and beto (seen: ${(await groups()).join(' | ')})`)
    // Every group is cut at 5 with "mais N", not only "Esperam você": the group of ana holds 12 open issues.
    await until(async () => (await page.locator('.ip-list .ip-m').count()) >= 1, 10_000, 'the group of ana to be cut with a row "mais N"')
    assert.match(await page.locator('.ip-list .ip-m').first().innerText(), /^\s*mais \d+/, 'the cut group says "mais N"')
    const cutRows = (await rowTexts()).length
    await page.locator('.ip-list .ip-m').first().click()
    await until(async () => (await rowTexts()).length > cutRows, 10_000, 'the row "mais N" to show the rest of the group')
    assert.match(await page.locator('.ip-list .ip-m').first().innerText(), /só as 5 mais antigas/, 'the opened row says it can go back to the 5 oldest')
    await page.click('.ip-by [data-v="moment"]')
    await until(async () => (await view()).by === 'moment' && (await groups()).includes('Esperam você'), 10_000, async () => `the moment grouping back (by ${(await view()).by}; groups: ${(await groups()).join(' | ')})`)

    // ---- 3. inline answer + Desfazer -----------------------------------------------------------------------------------------------
    await page.locator('.ip-list .ip-res').first().click()
    await page.waitForSelector('.ip-list .ip-bx .ip-bx-in:focus')
    await page.keyboard.type('a nova')
    await page.keyboard.press('Enter')
    await page.waitForSelector('.ip-bx[data-mode="done"]')
    await page.locator('.ip-bx [data-a="bxundo"]').click()
    await until(async () => (await page.locator('.ip-list .ip-bx').count()) === 0 || (await page.locator('.ip-list .ip-bx[data-mode="done"]').count()) === 0, 10_000, 'the answer to be undone')
    await until(async () => (await rowTexts()).filter(t => t.includes('Pergunta pendente')).length === 5, 10_000, 'the 5 questions to wait again')

    // ---- 4. batch: Ctrl + Shift choose 3, Suspender with a reason, Desfazer ----------------------------------------------------------
    const titles = page.locator('.ip-list .ip-row .ip-rt')
    await titles.nth(0).click({ modifiers: ['Control'] })
    await titles.nth(1).click({ modifiers: ['Control'] })
    await titles.nth(2).click({ modifiers: ['Shift'] })
    await until(async () => (await view()).picked.length === 3, 10_000, async () => `3 chosen (picked: ${(await view()).picked.length})`)
    await page.locator('.ip-bar [data-a="ba-suspend"]').click()
    await page.locator('.picker').first().waitFor()
    await page.keyboard.type('teste do lote')
    await page.keyboard.press('Enter')
    await sleep(400)
    if ((await page.locator('.picker').count()) > 0) await page.keyboard.press('Enter')
    await until(async () => (await view()).note !== undefined, 15_000, 'the batch note')
    await until(async () => (await groups()).includes('Suspensas'), 15_000, async () => `the group Suspensas (seen: ${(await groups()).join(' | ')})`)
    await page.locator('.ip-bar [data-a="bundo"]').click()
    await until(async () => !(await groups()).includes('Suspensas'), 15_000, async () => `Desfazer to take the 3 out of Suspensas (seen: ${(await groups()).join(' | ')})`)
    assert.equal((await view()).open, 13, 'all 13 are open again')

    // ---- 5. closed view by month, Reabrir, Esc -------------------------------------------------------------------------------------
    await page.click('.ip-foot')
    await page.waitForSelector('.ip-closed .ip-row')
    const months = await groups('.ip-closed')
    assert.ok(new Set(months).size >= 2, `the closed view groups by month: ${months.join(' | ')}`)
    // A closed month with 6 is cut at 5 with "mais 1"; opening it shows the sixth.
    await until(async () => (await page.locator('.ip-closed .ip-m').count()) === 1, 10_000, 'the month of 6 closed to be cut with one row "mais N"')
    assert.match(await page.locator('.ip-closed .ip-m').first().innerText(), /mais 1/, 'the month says "mais 1"')
    const cutClosed = (await rowTexts('.ip-closed')).length
    await page.locator('.ip-closed .ip-m').first().click()
    await until(async () => (await rowTexts('.ip-closed')).length === cutClosed + 1, 10_000, 'the month to show its sixth closed issue')
    const before = (await rowTexts('.ip-closed')).length
    const first = page.locator('.ip-closed .ip-row').first()
    await first.hover()
    await first.locator('[data-a="reopen"]').click()
    await until(async () => (await rowTexts('.ip-closed')).length === before - 1, 15_000, 'the reopened issue to leave the closed view')
    // The keyboard went to the next row when the reopened one left: Esc alone leaves the closed view.
    await until(async () => page.evaluate(() => !!document.activeElement?.closest('.ip-closed [data-key]')), 10_000, 'the keyboard to be on the next closed row after Reabrir')
    await page.keyboard.press('Escape')
    await until(async () => (await view()).mode === 'list', 10_000, 'Esc to leave the closed view after Reabrir')
    await until(async () => (await view()).open === 14, 15_000, async () => `14 open after Reabrir (open: ${(await view()).open})`)

    // ---- 6. an issue inside the pad, Esc back to the same row ----------------------------------------------------------------------
    const rowKey = await page.evaluate(() => (document.querySelectorAll('.ip-list .ip-row')[3] as any).dataset.key as string)
    await page.locator(`.ip-list [data-key="${rowKey}"] .ip-rt`).click()
    await page.waitForSelector('.ip-detail .is-pane .is-t')
    assert.equal((await view()).detail.kind, 'issue')
    await page.keyboard.press('Escape')
    await until(async () => (await view()).mode === 'list', 10_000, 'Esc to leave the issue')
    await until(() => page.evaluate(k => (document.activeElement as any)?.closest?.('[data-key]')?.dataset.key === k, rowKey), 10_000, 'the keyboard to be on the row it left')

    // ---- 6b. a row is dragged onto a panel of a desk: its tab opens there, once, and the row stays in the list ----------------------
    const dragId = await page.evaluate(() => (document.querySelectorAll('.ip-list .ip-row')[3] as any).dataset.id as string)
    const dragTab = `issue:${dragId}`
    const rowsBefore = (await rowTexts()).length
    const content = '.dv-groupview .dv-content-container'
    const at = async (fx: number, fy: number): Promise<{ x: number; y: number }> => {
      const r = await page.evaluate(sel => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined }, content)
      assert.ok(r, 'a panel of the desk is on screen')
      return { x: r.x + r.width * fx, y: r.y + r.height * fy }
    }
    const dragRow = async (to: { x: number; y: number }): Promise<void> => {
      const from = await page.evaluate(k => { const b = (document.querySelector(`.ip-list [data-id="${k}"] .ip-rt`) as any)?.getBoundingClientRect(); return b ? { x: b.x + 20, y: b.y + b.height / 2 } : undefined }, dragId)
      assert.ok(from, 'the row is in the list')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 8, from.y - 4, { steps: 3 })
      await page.mouse.move(to.x, to.y, { steps: 15 })
      await sleep(120)
      await page.mouse.up()
      await sleep(400)
    }
    const places = (): Promise<(string | undefined)[]> => page.evaluate(id => window.__tether.panelIds().filter((x: string) => x === id).map(() => window.__tether.deskOf(id)), dragTab)
    assert.deepEqual(await places(), [], 'the issue has no tab yet')
    await dragRow(await at(0.5, 0.5))
    const firstPlace = await places()
    assert.equal(firstPlace.length, 1, 'one tab of the issue, where it was dropped')
    assert.equal((await rowTexts()).length, rowsBefore, 'the row stays in the list')
    await dragRow(await at(0.94, 0.5))
    const second = await places()
    assert.equal(second.length, 1, 'the same single tab moved, never a second')
    assert.equal(second[0], firstPlace[0], 'it moved within the same desk')
    assert.equal((await rowTexts()).length, rowsBefore, 'the row still stays in the list')

    // ---- 6c. the row of an issue whose tab is open carries the discreet mark; it goes out with the tab -----------------------------
    const marked = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('.ip-list .ip-row')].filter((r: any) => { const m = r.querySelector('.ip-tabon'); return m && !m.hidden }).map((r: any) => r.dataset.id as string))
    await until(async () => (await marked()).includes(dragId), 10_000, 'the mark on the row of the issue with a tab')
    assert.deepEqual(await marked(), [dragId], 'no other row has the mark')
    await page.evaluate(i => window.__tether.closePanel(i), dragTab)
    await until(async () => (await marked()).length === 0, 10_000, 'the mark to go out when the tab closes')

    // ---- 7. workflows side ---------------------------------------------------------------------------------------------------------
    const deploy = (await wf({ op: 'save', text: '# Deploy seguro\nPara publicar sem susto\n- Rodar os testes antes\n- Avisar no canal\n- Conferir o log depois' })).data.workflow.id as string
    const review = (await wf({ op: 'save', text: '# Revisão\n- Pedir revisão de um par' })).data.workflow.id as string
    for (const n of wfIssues) await wf({ op: 'apply', issue: n, shared: deploy })
    await wf({ op: 'set', issue: wfIssues[0], text: 'Rodar os testes antes\nAvisar no canal\nPedir revisão do plano' })
    const closing = await req('close', { issue: wfIssues[3], note: 'entregue' })
    assert.equal(closing?.error, undefined, `closing the issue that followed the workflow: ${JSON.stringify(closing).slice(0, 300)}`)
    await page.click('.ip-flip [data-v="workflows"]')
    await page.waitForSelector('.ip-wi')
    await page.fill('.ip-wside .ip-q', 'revisão')
    await until(async () => (await page.locator('.ip-wi', { hasText: 'Revisão' }).count()) >= 1, 15_000, 'the search to hit the rule "Pedir revisão de um par"')
    await page.fill('.ip-wside .ip-q', '')
    await page.locator(`.ip-wi[data-id="${deploy}"] .ip-wt`).click()
    await page.waitForSelector('.ip-wdet .ip-use')
    await until(async () => (await view()).uses?.open.length === 3, 15_000, async () => `3 open uses (uses: ${JSON.stringify((await view()).uses)})`)
    const uses = (await view()).uses
    assert.equal(uses.closed, 1, 'one closed use')
    assert.equal(uses.changed.length, 1, 'one changed copy')
    await page.locator('.ip-use.changed').hover()
    await page.locator('.ip-use.changed [data-a="ubring"]').click()
    await until(async () => (await view()).uses?.changed.length === 0, 15_000, 'Trazer para o modelo to leave no changed copy')
    await page.click('.ip-ucl')
    await page.waitForSelector('.ip-closed .ip-row')
    const v3 = await view()
    assert.equal(v3.mode, 'closed')
    assert.equal(v3.closedWf, 'Deploy seguro', 'the closed view is filtered by the workflow')
    assert.equal((await rowTexts('.ip-closed')).length, 1, 'only the closed issue that followed it')
    await page.keyboard.press('Escape')
    await until(async () => (await view()).detail?.id === deploy, 10_000, 'Esc to come back to the workflow')
    await follow(`tether://workflow/${review}`)
    await until(async () => (await view()).detail?.id === review, 15_000, 'the link to open the pad on the workflow')
    assert.equal((await view()).detail.kind, 'workflow')
    assert.equal(await page.evaluate(i => window.__tether.panelIds().includes(`workflow:${i}`), review), false, 'no workflow tab opened')

    // ---- 8. no error ---------------------------------------------------------------------------------------------------------------
    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], `no error in the page: ${bad.join('\n')}`)
  } finally {
    await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons.splice(0)) await killOwned(d, { tree: true })
  }
})
