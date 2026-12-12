// E2E of "one by one" in the board's LIST (extensions/boards, slice Q5 step b) in the REAL app: private home and pipe, hidden window, the
// app's own tetherd, no LLM. Done, in the person's words: "when something waits for me the line says so; "Uma por uma" opens the first
// on its own row, I answer or follow the suggestion, approve or give back with a note, and the next opens with the keyboard in it. The acts
// are mine and real; nothing else I do here changes an issue."
//   1. the quiet line says "6 esperam você" with "Uma por uma"; it opens the first in the list's order, keyboard in the field, "Faltam 6";
//   2. "Seguir a sugestão" answers with the suggestion (the issue has it, signed by the person), the next opens, "Faltam 5"; only its row was built;
//   3. approving is HELD 5 s with "Desfazer": nothing reached the issue; undone, it never does and the issue is open again; approved again,
//      it reaches the issue after the time and the note says it cannot be undone;
//   4. an issue with two requests shows them one after the other ("pergunta 1 de 2"), and counts once;
//   5. giving back asks for a word first; with it, the return is held and sent (the issue is back in doing, with the note);
//   6. "Pular" leaves one for later (seen, nothing changed in it); Esc stops, "Uma por uma" again goes on from there;
//   7. at the end: how many resolved and skipped, with a way back to the skipped; closing the pane while an approval is held SENDS it;
//   8. `R` answers a single row outside the pass; the foot's "Desfazer" opens the question again (a real act);
//   9. no issue's stage or `updated` moved by a gesture that is not an act (the one never answered, the skipped one before it was answered).
// Run alone: node --test test/e2e/app.boards-onebyone.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, snap, stageNow, writeSettings, type Seed } from './boards-kit.ts'

declare const window: any
declare const document: any

const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const GOD = { id: 'a1', name: 'god' }
const id = (n: number): string => `i_${String(n).padStart(7, '0')}`

test('boards one by one: the line offers it, answer and follow the suggestion, approve and return are held 5 s, skip and resume, R, undo, nothing else changes an issue', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const seeds: Seed[] = [
    seedIssue(home, 1, 'Escolher a cor da sala', 'planning', [], { owner: GOD, updated: ago(1), asks: [{ question: 'Qual cor para a sala?', suggestion: 'verde' }] }),
    seedIssue(home, 2, 'Tela de entrada', 'planning', [], { owner: GOD, updated: ago(2), deliveries: [{ text: 'a tela de entrada', how: 'abra a loja' }] }),
    seedIssue(home, 3, 'Revisar o contrato', 'planning', [], { owner: GOD, updated: ago(3), asks: [{ question: 'Qual o prazo?', options: ['hoje', 'amanhã'] }, { question: 'Quem assina?' }] }),
    seedIssue(home, 4, 'Trocar a lâmpada', 'planning', [], { owner: GOD, updated: ago(4), deliveries: [{ text: 'a lâmpada nova', how: 'ligue o interruptor' }] }),
    seedIssue(home, 5, 'Pintar a cerca', 'planning', [], { owner: GOD, updated: ago(5) }),
    seedIssue(home, 6, 'Lixar a mesa', 'planning', [], { owner: GOD, updated: ago(6), asks: [{ question: 'Qual lixa?' }] }),
    seedIssue(home, 7, 'Fechar a conta', 'planning', [], { owner: GOD, updated: ago(7), deliveries: [{ text: 'a conta fechada', how: 'confira o extrato' }] }),
  ]
  const own = new Owner()
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardStats === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)

    const read = async (n: number): Promise<any> => ask<any>(page, 'issues', 'read', { issue: id(n) })
    const q = async (n: number, item: string): Promise<any> => (await read(n)).questions.find((x: any) => x.id === item)
    const d = async (n: number): Promise<any> => (await read(n)).deliverables[0]
    const before = new Map<number, { stage: string; updated: string }>()
    for (let n = 1; n <= 7; n++) before.set(n, { stage: await stageNow(page, id(n)), updated: (await read(n)).summary.updated })
    const items = async (n: number): Promise<string[]> => [...(await read(n)).questions.map((x: any) => x.id), ...(await read(n)).deliverables.map((x: any) => x.id)]

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {}, view: 'list' })).board.id
    const TAB = `board:${bid}`
    const open = async (): Promise<void> => {
      await follow(app, `tether://board/${bid}`)
      await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'list' && Object.values(s.listRows).flat().length === 7 }, bid, { timeout: 20_000 })
    }
    await open()
    const pane = page.locator('[id^="dv-tabpanel"] .bd-pane').first()
    const one = async (): Promise<any> => (await snap(page, bid)).one
    const until = async (pred: (s: any) => boolean, timeout = 15_000): Promise<void> => {
      const end = Date.now() + timeout
      let last: any
      while (Date.now() < end) { last = await snap(page, bid); if (last && pred(last)) return; await sleep(60) }
      throw new Error(`timed out waiting for ${pred.toString()}; the pane says ${JSON.stringify(last?.one)} | ${last?.listRows ? '' : 'no list'}`)
    }
    const stats = (): Promise<{ peeks: number; acts: number }> => page.evaluate(() => window.__tether.ext.boards.boardStats())
    const built = async (): Promise<number> => (await snap(page, bid)).viewBuilt
    const line = (): Promise<string> => pane.locator('.bd-lq:not([hidden])').innerText()
    const foot = (): Promise<string> => pane.locator('.bd-ln:not([hidden]) .bd-lnt').innerText()
    const inField = (n: number): Promise<boolean> => page.evaluate(k => { const a = document.activeElement as HTMLElement | null; return !!a && a.tagName === 'INPUT' && !!a.closest(`.bd-lr[data-key="${k}"] .bd-ra`) }, id(n))

    // ---- 1. the line offers it; "Uma por uma" opens the first, in the list's order, with the keyboard in the field ----
    assert.match(await line(), /6 esperam você/)
    assert.equal(await pane.locator('.bd-ra').count(), 0, 'at rest nothing is open')
    assert.deepEqual([(await stats()).peeks, (await stats()).acts], [0, 0], 'the list asked no request of any issue')
    assert.deepEqual((await one()).waiting, [1, 2, 3, 4, 6, 7].map(id), 'who waits, in the list\'s order')
    assert.equal((await one()).holding, false, 'no timer at rest')
    await pane.locator('[data-act="oneon"]').click()
    await until((s) => s.one.open === "i_0000001" && s.one.asks > 0)
    assert.equal(await inField(1), true, 'the keyboard is in the field of the first')
    assert.match(await line(), /Faltam 6/)
    assert.equal((await stats()).peeks, 1, 'ONE issue was read: the one that opened')
    assert.match(await pane.locator('.bd-ra').innerText(), /Qual cor para a sala\?/)
    assert.match(await pane.locator('.bd-ra').innerText(), /god sugere:\s*verde/)
    assert.match(await pane.locator('.bd-ra [data-act="atake"]').innerText(), /Seguir a sugestão/)

    // ---- 2. follow the suggestion: a real answer by the person, the next opens ----
    const b2 = await built()
    await page.keyboard.press('Enter')
    await until((s) => s.one.open === "i_0000002" && s.one.asks > 0)
    const q1 = await q(1, 'q3')
    assert.deepEqual([q1.state, q1.answer, q1.resolvedBy], ['resolved', 'verde', 'user'], 'the issue holds the answer, signed by the person')
    assert.equal(await inField(2), true, 'the keyboard is already in the next one')
    assert.match(await line(), /Faltam 5/)
    assert.ok((await built()) - b2 <= 2, `an act touches its row: ${(await built()) - b2} rows built`)
    assert.match(await foot(), /Respondida: “verde”/)
    assert.equal(await pane.locator('.bd-ra').count(), 1, 'one panel at a time')

    // ---- 3. approve: held 5 s; undone it never reaches the issue ----
    const acts2 = (await stats()).acts
    await pane.locator('.bd-ra [data-act="atake"]').click()
    await until((s) => s.one.holding === true && s.one.open === "i_0000003")
    assert.match(await foot(), /Aprovada: “a tela de entrada”\. Vai para a issue em 5 s/)
    assert.equal((await stats()).acts, acts2, 'nothing was sent yet')
    assert.equal((await d(2)).state, 'delivered', 'the issue did not hear of it')
    await pane.locator('[data-act="lundo"]').click()
    await until((s) => s.one.open === "i_0000002" && s.one.asks > 0 && s.one.holding === false)
    assert.match(await line(), /Faltam 5/, 'the count came back with it')
    assert.equal(await inField(2), true)
    await sleep(6500)
    assert.equal((await d(2)).state, 'delivered', 'undone within 5 s: it never reached the issue')
    assert.equal((await stats()).acts, acts2)
    // approved for good: sent after the time, and the note says it cannot be undone
    await pane.locator('.bd-ra [data-act="atake"]').click()
    await until((s) => s.one.holding === true)
    await until((s) => s.one.holding === false && /não dá para desfazer/.test(s.one.note || ""), 12_000)
    assert.equal((await d(2)).state, 'approved')
    assert.equal(await pane.locator('.bd-ln [data-act="lundo"]:not([hidden])').count(), 0, 'no way back is offered for what the issue cannot undo')
    assert.equal((await stats()).acts, acts2 + 1)

    // ---- 4. two requests in one issue: one after the other, one issue in the count ----
    await until((s) => s.one.open === "i_0000003" && s.one.asks === 2)
    assert.match(await pane.locator('.bd-ra').innerText(), /pergunta 1 de 2:\s*Qual o prazo\?/)
    assert.match(await line(), /Faltam 4/, 'the count is of issues')
    await pane.locator('.bd-ra [data-act="aopt"][data-v="hoje"]').click()
    await page.keyboard.press('Enter')
    await until((s) => s.one.open === "i_0000003")
    await pane.locator('.bd-ra', { hasText: 'pergunta 2 de 2' }).waitFor()
    assert.match(await pane.locator('.bd-ra').innerText(), /Quem assina\?/)
    assert.match(await line(), /Faltam 4/, 'still the same issue')
    assert.equal(await inField(3), true)
    await page.keyboard.type('Maria')
    assert.match(await pane.locator('.bd-ra [data-act="atake"]').innerText(), /Responder/)
    await page.keyboard.press('Enter')
    await until((s) => s.one.open === "i_0000004" && s.one.asks > 0)
    assert.deepEqual([(await q(3, 'q3')).answer, (await q(3, 'q4')).answer], ['hoje', 'Maria'])
    assert.match(await line(), /Faltam 3/)

    // ---- 5. give back: a word first; then held and sent; the issue goes back to doing ----
    const acts5 = (await stats()).acts
    await pane.locator('.bd-ra [data-act="aback"]').click()
    assert.equal(await inField(4), true, 'without a word the field takes the keyboard')
    assert.equal((await stats()).acts, acts5, 'nothing was held nor sent')
    assert.equal((await one()).holding, false)
    await page.keyboard.type('falta o rodapé')
    await pane.locator('.bd-ra [data-act="aback"]').click()
    await until((s) => s.one.holding === true && s.one.open === "i_0000006")
    assert.match(await foot(), /Devolvida: “a lâmpada nova”/)

    // ---- 6. skip, Esc, resume ----
    const six = (await read(6)).summary
    await pane.locator('.bd-ra [data-act="askip"]').click()
    await until((s) => s.one.skip.includes("i_0000006") && s.one.open === "i_0000007" && s.one.asks > 0)
    const sixAfter = (await read(6)).summary
    assert.deepEqual([sixAfter.stage, sixAfter.updated], [six.stage, six.updated], 'skipping touched nothing in the issue')
    await page.keyboard.press('Escape')
    await until((s) => s.one.on === false && s.one.open === undefined)
    assert.equal(await pane.locator('.bd-ra').count(), 0, 'Esc closed the panel')
    assert.match(await line(), /esperam você|espera você/)
    await until((s) => s.one.holding === false, 12_000)
    assert.equal((await d(4)).state, 'returned', 'the held return was sent')
    assert.equal((await d(4)).note, 'falta o rodapé')
    assert.equal(await stageNow(page, id(4)), 'doing', 'the return put the issue back to doing: the issue\'s own rule for the person\'s act')
    await pane.locator('[data-act="oneon"]').click()
    await until((s) => s.one.open === "i_0000007" && s.one.asks > 0)
    assert.match(await line(), /Falta 1/, 'goes on from where it stopped: the skipped one is not offered again yet')
    assert.deepEqual((await one()).skip, [id(6)])

    // ---- 7. the end; closing the pane with an approval held sends it ----
    await pane.locator('.bd-ra [data-act="atake"]').click()
    await until((s) => s.one.on === false && s.one.end === true)
    assert.match(await line(), /resolvidas, 1 pulada/)
    assert.match(await line(), /Voltar à pulada/)
    assert.equal(await pane.locator('.bd-ra').count(), 0)
    assert.equal((await one()).holding, true)
    assert.equal((await d(7)).state, 'delivered', 'held, not sent')
    const tab = page.locator(`.tether-tab[data-slot="${TAB}"]`)
    await tab.hover()
    await tab.locator('.close').click()
    await page.waitForFunction(i => !window.__tether.panelIds().includes(i), TAB)
    await page.waitForFunction(async n => (await window.tether.request({ t: 'ext-request', ext: 'issues', name: 'read', args: { issue: n } })).result.deliverables[0].state === 'approved', id(7), { timeout: 8_000 })
    assert.equal((await d(7)).state, 'approved', 'the pane closed with the approval held: it was sent, not lost')
    await open()
    await until((s) => s.one.on === false && s.one.waiting.length === 1)
    assert.match(await line(), /1 espera você/)
    assert.equal((await one()).holding, false)

    // ---- 8. R answers one row outside the pass; Desfazer opens the question again ----
    await pane.locator(`.bd-lr[data-key="${id(6)}"] .bd-lt`).focus()
    await page.keyboard.press('r')
    await until((s) => s.one.open === "i_0000006" && s.one.asks > 0 && s.one.on === false)
    assert.equal(await pane.locator('.bd-ra [data-act="askip"]').count(), 0, 'outside the pass there is no "Pular"')
    assert.equal(await pane.locator('.bd-ra [data-act="aoff"]').count(), 1)
    assert.equal(await inField(6), true)
    await page.keyboard.type('P80')
    await page.keyboard.press('Enter')
    await until((s) => s.one.open === undefined && s.one.waiting.length === 0)
    const lixa = await q(6, 'q3')
    assert.deepEqual([lixa.state, lixa.answer, lixa.resolvedBy], ['resolved', 'P80', 'user'])
    assert.equal(await pane.locator('.bd-ra').count(), 0)
    assert.match(await foot(), /Respondida: “P80”/)
    await pane.locator('[data-act="lundo"]').click()
    await until((s) => s.one.waiting.length === 1 && s.one.open === "i_0000006")
    assert.equal((await q(6, 'q3')).state, 'open', 'undoing an answer is a real act: the question is open again in the issue')
    await page.keyboard.press('Escape')
    await until((s) => s.one.open === undefined)

    // ---- 9. nothing else changed an issue ----
    const o5 = (await read(5)).summary
    assert.deepEqual([o5.stage, o5.updated], [before.get(5)!.stage, before.get(5)!.updated], 'the issue that never waited was never touched')
    assert.equal(await stageNow(page, id(1)), before.get(1)!.stage, 'answering a question does not move the issue')
    assert.equal(await stageNow(page, id(2)), before.get(2)!.stage, 'approving a delivery leaves the issue where its own rule has it')
    assert.deepEqual((await items(5)), [])
    assert.deepEqual(errs, [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
