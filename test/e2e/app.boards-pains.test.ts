// E2E, the final proof of the issue board's LIST (extensions/boards, slice Q5): the pains of the person, in the order he feels them, with
// real mouse and keyboard, in the REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM). ONE run, ONE board, twelve
// issues (several agents, tags, a desk, some waiting for the person, some without tag or owner, two stale, one closed).
//   1. put in order: Alt+arrows, the row menu, the grip drag, one undo; sort by a column to find ("Voltar à minha ordem");
//   2. one by one through what waits for him: answer (follow the suggestion), approve held 5 s, return with a word, skip, R; each undone;
//   3. the same thing for several: tag, who directs, mesa, suspend, close, each with ONE undo;
//   4. compare in columns: sort by who directs and by when it changed; group by agent and by tag;
//   5. tidy up and fix in place (tag, owner), each fix undone.
// The proof the map asks ("no gesture changes the stage of an issue; undoing gives everything back"): the full properties of every issue
// (stage, owner, tags, desk, pause, what it holds: questions and deliveries) are read from the daemon at the start and after EVERY gesture; a
// gesture may change only what the person asked for (the diff is asserted exactly), and after each undo the snapshot equals the one before
// the gesture. At the end everything equals the start except what cannot be undone by design: the approval and the return sent after their 5 s.
// Plus the count: the whole walk makes no timer of the board but the 5 s hold and one deadline one-shot (an impeded issue's), a rest with the pass open makes none, a hidden board redraws nothing.
// Run alone: node --test test/e2e/app.boards-pains.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner,seedIssue, sleep, snap, untilTrue, writeSettings, type StageName } from './boards-kit.ts'
import { COUNTER_SCRIPT, counted, mark } from './boards-perf-kit.ts'

declare const window: any
declare const document: any

const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const GOD = { id: 'a1', name: 'god' }
const KNOT = { id: 'a2', name: 'knot' }
const id = (n: number): string => `i_${String(n).padStart(7, '0')}`
const N = 12
type Owned = { id: string; name: string } | null
// number, title, stage, tags, owner, days since the last change, what waits for the person
const ISSUES: [string, StageName, string[], Owned, number, { asks?: { question: string; suggestion?: string }[]; deliveries?: { text: string; passlist: string[] }[] }][] = [
  ['Escolher a cor da sala', 'planning', ['casa'], GOD, 1, { asks: [{ question: 'Qual cor para a sala?', suggestion: 'verde' }] }],
  ['Tela de entrada', 'planning', ['loja'], GOD, 2, { deliveries: [{ text: 'a tela de entrada', passlist: ['abra a loja'] }] }],
  ['Revisar o contrato', 'planning', ['casa'], KNOT, 3, { asks: [{ question: 'Qual o prazo?' }] }],
  ['Trocar a lâmpada', 'planning', [], KNOT, 4, { deliveries: [{ text: 'a lâmpada nova', passlist: ['ligue o interruptor'] }] }],
  ['Pintar a cerca', 'planning', ['obra'], GOD, 20, {}],
  ['Lixar a mesa', 'doing', ['obra'], GOD, 2, { asks: [{ question: 'Qual lixa?' }] }],
  ['Fechar a conta', 'doing', ['loja'], KNOT, 3, { deliveries: [{ text: 'a conta fechada', passlist: ['confira o extrato'] }] }],
  ['Som do terminal', 'doing', [], null, 1, {}],
  ['Menu lento', 'doing', ['obra'], null, 2, {}],
  ['Conta antiga', 'planning', ['casa'], GOD, 25, {}],
  ['Janela emperrada', 'presenting', ['casa'], GOD, 3, {}],
  ['Muro velho', 'closed', ['obra'], KNOT, 6, {}],
]

test('boards pains: order, one by one, many at once, columns and tidy up, walked as the person does; no gesture moves a stage; every undo gives back everything', { timeout: 1_200_000 }, async () => {
  const gb = freeRamGB()
  console.log(`free RAM before the run: ${gb} GB`)
  const t0 = Date.now()
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  ISSUES.forEach(([title, stage, tags, owner, days, extra], i) => seedIssue(home, i + 1, title, stage, tags, { owner, updated: ago(days), ...extra }))
  const own = new Owner()
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.addInitScript(COUNTER_SCRIPT)
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardStats === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)

    // ---- the set-up the person already has: two agents, a second desk, an issue on a desk ----
    const mk = (name: string): Promise<string> => page.evaluate(async ([n, cwd]) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name: n, start: false })).slot.slotId as string, [name, home] as const)
    const real: Record<string, string> = { god: await mk('god'), knot: await mk('knot') }
    await mk('ana')
    const kai = await mk('kai')
    const deskA = await page.evaluate(() => window.__tether.activeDesk() as string)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const deskB = (await page.evaluate(() => window.__tether.desks() as { id: string; name: string }[])).find(d => d.id !== deskA)!
    await page.evaluate(d => window.__tether.switchDesk(d), deskA)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, deskA)
    for (let t = 0; ; t++) { // the daemon learns a new desk a moment after the app makes it
      try { await ask(page, 'issues', 'desk', { issue: id(11), desk: deskA }); break } catch (e) { if (t > 40 || !String(e).includes('no-desk')) throw e; await sleep(250) }
    }

    // the owners are real agents (the seeds only name them): an undo puts a real owner back
    for (let n = 1; n <= N; n++) { const o = ISSUES[n - 1]![3]; if (o && n !== 5 && n !== 10) await ask(page, 'issues', 'set', { issue: id(n), owner: real[o.name] }) } // the two stale ones are left alone: a set would bump their date
    await ask(page, 'issues', 'set', { issue: id(11), owner: kai }) // the chooser lists the agents of the window and the owners the issues have: kai is not started, so one issue has it

    // ---- the snapshot: the full properties of every issue, from the daemon ----
    const take = async (): Promise<Record<string, any>> => {
      const out: Record<string, any> = {}
      for (let n = 1; n <= N; n++) {
        const r = await ask<any>(page, 'issues', 'read', { issue: id(n) })
        const s = r.summary
        out[n] = {
          title: s.title, stage: s.stage, owner: s.owner ?? null, tags: [...s.tags].sort(), desk: s.desk ?? null,
          pause: s.pause ? [s.pause.kind, s.pause.reason ?? null] : null,
          items: [...r.questions.map((q: any) => [q.id, q.state, q.answer ?? null]), ...r.deliverables.map((d: any) => [d.id, d.state, d.note ?? null])],
        }
      }
      return out
    }
    const diff = (a: Record<string, any>, b: Record<string, any>): string[] => {
      const out: string[] = []
      for (const n of Object.keys(a)) for (const f of Object.keys(a[n])) if (JSON.stringify(a[n][f]) !== JSON.stringify(b[n][f])) out.push(`${n}.${f}`)
      return out.sort()
    }
    const start = await take()
    let cur = start
    /** After a gesture: exactly these fields changed, nothing else (so no stage moved unless it is listed). */
    const changed = async (label: string, expected: string[]): Promise<Record<string, any>> => {
      const now = await take()
      assert.deepEqual(diff(cur, now), [...expected].sort(), `${label}: what the gesture changed`)
      const before = cur
      cur = now
      return before
    }
    /** After an undo: the snapshot equals the one before the gesture. */
    const restored = async (label: string, before: Record<string, any>): Promise<void> => {
      const now = await take()
      assert.deepEqual(diff(before, now), [], `${label}: the undo gave everything back`)
      cur = now
    }
    const stagesAt = (s: Record<string, any>): string => Object.keys(s).map(n => s[n].stage).join()

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {}, view: 'list' })).board.id
    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'list' && Object.values(s.listRows).flat().length === 12 }, bid, { timeout: 20_000 })
    const pane = page.locator('[id^="dv-tabpanel"] .bd-pane').first()
    const until = async (pred: (s: any) => boolean, timeout = 15_000): Promise<void> => {
      const end = Date.now() + timeout
      let last: any
      while (Date.now() < end) { last = await snap(page, bid); if (last && pred(last)) return; await sleep(60) }
      throw new Error(`timed out waiting for ${pred.toString()}; the pane says one=${JSON.stringify(last?.one)} many=${JSON.stringify(last?.many)}`)
    }
    const rec = async (): Promise<any> => (await ask<any>(page, 'boards', 'read', { id: bid })).board
    const flat = (rows: Record<string, string[]>): string[] => Object.values(rows).flat()
    const order = async (): Promise<string[]> => flat((await snap(page, bid)).listRows)
    const waitOrder = (want: string[], timeout = 15_000) => page.waitForFunction(([b, w]) => Object.values(window.__tether.ext.boards.board(b).listRows).flat().join() === (w as string[]).join(), [bid, want] as const, { timeout })
    const move = (xs: string[], from: number, to: number): string[] => { const o = [...xs]; const [x] = o.splice(from, 1); o.splice(to, 0, x!); return o }
    const row = (n: number) => pane.locator(`.bd-lr[data-key="${id(n)}"]`)
    const title = (n: number) => row(n).locator('.bd-lt')
    const focusRow = (key: string) => pane.locator(`.bd-lr[data-key="${key}"] .bd-lt`).first().focus()
    const foot = (): Promise<string> => pane.locator('.bd-ln:not([hidden]) .bd-lnt').innerText()
    const lundo = (): Promise<void> => pane.locator('.bd-ln [data-act="lundo"]').click()
    const stats = (): Promise<{ peeks: number; acts: number }> => page.evaluate(() => window.__tether.ext.boards.boardStats())
    const settled = (): Promise<void> => until((s) => !s.many.busy)
    const choose = async (ns: number[]): Promise<void> => {
      if (await pane.locator('[data-act="boff"]').count() > 0) await pane.locator('[data-act="boff"]').click()
      await until((s) => s.many.chosen.length === 0)
      for (const n of ns) await row(n).locator('[data-act="ck"]').click()
      await until((s) => s.many.chosen.length === ns.length)
    }
    const inField = (n: number): Promise<boolean> => page.evaluate(k => { const a = document.activeElement as HTMLElement | null; return !!a && a.tagName === 'INPUT' && !!a.closest(`.bd-lr[data-key="${k}"] .bd-ra`) }, id(n))
    await mark(page, app, true) // from here to the end of the walk every timer and request is counted

    // ================= 1. put in order, and sort to find =================
    const own0 = await order()
    assert.equal(own0.length, 12)
    assert.equal((await rec()).order, undefined, 'nobody placed a row: the rows go newest first')
    const rev0 = (await rec()).rev
    await focusRow(own0[0]!)
    await page.keyboard.press('Alt+ArrowDown')
    await waitOrder(move(own0, 0, 1))
    await page.keyboard.press('Alt+ArrowDown')
    await waitOrder(move(own0, 0, 2))
    await page.keyboard.press('Control+z')
    await waitOrder(own0)
    await untilTrue('the record to hold no order', async () => { const o = (await ask<any>(page, 'boards', 'read', { id: bid })).board.order; return !o || o.length === 0 })
    await changed('Alt+arrows and their undo', [])
    // the row menu: put first, put last
    await pane.locator(`.bd-lr[data-key="${own0[6]}"]`).hover()
    await pane.locator(`.bd-lr[data-key="${own0[6]}"] .bd-qa [data-qa="more"]`).click()
    await page.locator('#ctx-menu li[data-row-id="boards.put-last"]').click()
    await waitOrder(move(own0, 6, 11))
    await pane.locator(`.bd-lr[data-key="${own0[8]}"]`).hover()
    await pane.locator(`.bd-lr[data-key="${own0[8]}"] .bd-qa [data-qa="more"]`).click()
    await page.locator('#ctx-menu li[data-row-id="boards.put-first"]').click()
    const afterLast = move(own0, 6, 11)
    await waitOrder(move(afterLast, afterLast.indexOf(own0[8]!), 0))
    // the grip drags a row up; the line shows where it lands
    const o1 = await order()
    await pane.locator(`.bd-lr[data-key="${o1[5]}"]`).hover()
    const grip = (await pane.locator(`.bd-lr[data-key="${o1[5]}"] .bd-gr`).boundingBox())!
    const target = (await pane.locator(`.bd-lr[data-key="${o1[1]}"]`).boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 40, grip.y - 10, { steps: 4 })
    await page.mouse.move(grip.x + 40, target.y + 4, { steps: 8 })
    assert.equal(await pane.locator('.bd-dl:not([hidden])').count(), 1, 'a line shows where the row lands')
    await page.mouse.up()
    await waitOrder(move(o1, 5, 1))
    await pane.locator('.bd-dl').first().waitFor({ state: 'detached' })
    await untilTrue('the record to hold the dragged order', async () => (await ask<any>(page, 'boards', 'read', { id: bid })).board.order?.join() === move(o1, 5, 1).join())
    await lundo() // the drag is undone; the row menu moves were written before it (their own undo was replaced by the next note)
    await waitOrder(o1)
    await changed('the row menu, the grip and the undo of the drag', [])
    // the person's final order: put the ones that wait for him first, in his order (what he does before going one by one)
    const mine = [1, 2, 3, 4, 6, 7, 5, 8, 9, 10, 11, 12].map(id)
    await ask(page, 'boards', 'set', { id: bid, order: mine })
    await waitOrder(mine)
    // sort by a column to find: "Lixar a mesa" by name, passing; no grip, no write, and back to my order
    const recS = await rec()
    await pane.locator('[data-act="sort"][data-k="title"]').click()
    const byTitle = [...mine].sort((a, b) => (fold(ISSUES[Number(a.slice(2)) - 1]![0]) < fold(ISSUES[Number(b.slice(2)) - 1]![0]) ? -1 : 1))
    await waitOrder(byTitle)
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /Por nome/)
    assert.equal(byTitle.indexOf(id(6)), 4, 'Lixar a mesa is where the alphabet puts it')
    assert.equal((await rec()).rev, recS.rev, 'sorting writes nothing')
    await pane.locator('[data-act="lback"]').click()
    await waitOrder(mine)
    assert.equal(await pane.locator('.bd-lq:not([hidden]) [data-act="lback"]').count(), 0, 'back to my order: no sort line')
    await changed('ordering and sorting', [])
    assert.equal(stagesAt(cur), stagesAt(start), 'pain 1: no stage moved')

    // ================= 2. one by one through what waits =================
    // R answers one row outside the pass, and its undo opens the question again
    await title(6).focus()
    await page.keyboard.press('r')
    await until((s) => s.one.open === id(6) && s.one.asks > 0 && s.one.on === false)
    assert.equal(await inField(6), true)
    await page.keyboard.type('P80')
    await page.keyboard.press('Enter')
    await until((s) => s.one.open === undefined && !s.one.waiting.includes(id(6)))
    const bR = await changed('R answers one row', ['6.items'])
    await pane.locator('[data-act="lundo"]').click()
    await until((s) => s.one.waiting.includes(id(6)) && s.one.open === id(6))
    await restored('the undo of R', bR)
    await page.keyboard.press('Escape')
    await until((s) => s.one.open === undefined)
    // the pass
    assert.deepEqual((await snap(page, bid)).one.waiting, [1, 2, 3, 4, 6, 7].map(id), 'who waits, in my order')
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /6 esperam você/)
    await pane.locator('[data-act="oneon"]').click()
    const approvedLater: number[] = []
    const returnedLater: number[] = []
    const openAt = (n: number) => until((s) => s.one.open === id(n) && s.one.asks > 0)
    const skip = async (n: number): Promise<void> => {
      await pane.locator('.bd-ra [data-act="askip"]').click()
      await until((s) => s.one.skip.includes(id(n)))
    }
    // 1: follow the suggestion, undo (it opens again), then leave it for later
    await openAt(1)
    assert.equal(await inField(1), true, 'the keyboard is in the field')
    await page.keyboard.press('Enter')
    await until((s) => s.one.open === id(2))
    // It never started: an open question leaves it in "planning", before and after the answer (rules.ts `stageOf`).
    const b1 = await changed('follow the suggestion of 1', ['1.items'])
    assert.deepEqual([b1[1].stage, cur[1].stage], ['planning', 'planning'])
    assert.match(await foot(), /Respondida: “verde”/)
    await lundo()
    await until((s) => s.one.open === id(1) && s.one.asks > 0)
    await restored('undo of the answer to 1', b1)
    await skip(1)
    // 2: approve is held 5 s; undone it never reaches the issue; approved again it is sent and cannot be undone
    await until((s) => s.one.open === id(2))
    const a2 = (await stats()).acts
    const b2 = cur
    await pane.locator('.bd-ra [data-act="atake"]').click()
    await until((s) => s.one.holding === true && s.one.open === id(3))
    assert.equal((await stats()).acts, a2, 'held: nothing sent')
    await changed('approve of 2 is held', [])
    await lundo()
    await until((s) => s.one.open === id(2) && s.one.holding === false)
    await restored('undo of the approval of 2 inside the 5 s', b2)
    await sleep(5500)
    await changed('nothing arrives after the undone hold', [])
    await pane.locator('.bd-ra [data-act="atake"]').click()
    await until((s) => s.one.holding === false && /não dá para desfazer/.test(s.one.note || ''), 14_000)
    await changed('approve of 2 sent', ['2.items'])
    approvedLater.push(2)
    // 3: left for later
    await until((s) => s.one.open === id(3))
    await skip(3)
    // 4: giving back asks for a word first; held and sent: the issue goes back to doing, by its own rule for the person's act
    await until((s) => s.one.open === id(4))
    await pane.locator('.bd-ra [data-act="aback"]').click()
    assert.equal(await inField(4), true, 'without a word the field takes the keyboard')
    await changed('return without a word sends nothing', [])
    await page.keyboard.type('falta o rodapé')
    await pane.locator('.bd-ra [data-act="aback"]').click()
    await until((s) => s.one.holding === true && s.one.open === id(6))
    await until((s) => s.one.holding === false, 14_000)
    await changed('return of 4 sent: the person\'s act moves its issue to doing', ['4.items', '4.stage'])
    assert.equal(cur[4].stage, 'doing')
    returnedLater.push(4)
    // 6: left for later (it was answered and undone above); 7: approved and undone, then left for later
    await until((s) => s.one.open === id(6))
    await skip(6)
    await until((s) => s.one.open === id(7))
    const b7 = cur
    await pane.locator('.bd-ra [data-act="atake"]').click()
    await until((s) => s.one.holding === true)
    await lundo()
    await until((s) => s.one.holding === false && s.one.open === id(7))
    await restored('undo of the approval of 7', b7)
    await skip(7)
    await until((s) => s.one.end === true && s.one.on === false)
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /4 puladas/)
    // rest with the pass at the end: the board makes no timer
    // the stage of every issue is where it was, but 4 (the return the person sent)
    assert.deepEqual(Object.keys(cur).filter(n => cur[n].stage !== start[n].stage), ['4'], 'pain 2: only the stage of the returned issue moved')

    // ================= 3. the same, for several =================
    await pane.locator('.bd-lq [data-act="oneend"]').click() // dismiss the end of the pass
    await until((s) => !s.one.end)
    // tag on three: ONE undo
    const a3 = (await stats()).acts
    await choose([1, 2, 3])
    await pane.locator('.bd-lbat [data-k="tag"]').click()
    await until((s) => s.many.pick?.kind === 'tag')
    await page.keyboard.type('teclado')
    await until((s) => s.many.pick.rows.some((r: string) => r === 'teclado:0:new'))
    await page.keyboard.press('Enter')
    await until((s) => /Etiqueta “teclado” posta em 3 issues/.test(s.many.note || '') && !s.many.busy)
    const bT = await changed('tag on 1, 2, 3', ['1.tags', '2.tags', '3.tags'])
    assert.equal((await stats()).acts - a3, 3, 'one request per issue')
    await page.keyboard.press('Escape')
    await until((s) => s.many.pick === undefined)
    await lundo()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 3)
    await restored('undo of the tag', bT)
    // who directs on two: one undoes each to its own previous owner
    await choose([4, 8])
    await pane.locator('.bd-lbat [data-k="owner"]').click()
    await until((s) => s.many.pick?.kind === 'owner')
    await page.keyboard.type('kai')
    await until((s) => s.many.pick.rows.length === 1 && s.many.pick.rows[0].startsWith('kai:'))
    await page.keyboard.press('Enter')
    await until((s) => /com kai/.test(s.many.note || '') && !s.many.busy)
    const bO = await changed('who directs on 4 and 8', ['4.owner', '8.owner'])
    assert.equal(cur[4].owner, kai)
    await lundo()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 2)
    await restored('undo of who directs', bO)
    // the mesa on three (the second desk): each issue goes back to its own, none stays none
    await choose([1, 11, 3])
    await pane.locator('.bd-lbat [data-k="desk"]').click()
    await until((s) => s.many.pick?.kind === 'desk')
    await page.keyboard.type(deskB.name)
    await until((s) => s.many.pick.rows.length === 1 && s.many.pick.rows[0].startsWith(`${deskB.name}:`))
    await page.keyboard.press('Enter')
    await until((s) => /na mesa/.test(s.many.note || '') && !s.many.busy)
    const bD = await changed('mesa on 1, 3, 11', ['1.desk', '3.desk', '11.desk'])
    await lundo()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 3)
    await restored('undo of the mesa', bD)
    // suspend on three, with a reason: they stay in sight; the "doing" one (7) reads "impeded" while paused, the ones that never started
    // (1 and 3) stay in "planning"; one undo resumes exactly those
    await choose([1, 3, 7])
    await pane.locator('.bd-lbat [data-k="suspend"]').click()
    await until((s) => /^Suspender 3/.test(s.many.ask || ''))
    await page.keyboard.type('espera o cliente')
    await page.keyboard.press('Enter')
    await until((s) => /suspensas/.test(s.many.note || '') && !s.many.busy)
    const bS = await changed('suspend 1, 3, 7', ['1.pause', '3.pause', '7.pause', '7.stage'])
    assert.deepEqual([1, 3, 7].map(n => [bS[n].stage, cur[n].stage]), [['planning', 'planning'], ['planning', 'planning'], ['doing', 'impeded']])
    for (const n of [1, 3, 7]) assert.equal(await row(n).count(), 1, `issue ${n} stays in sight`)
    await lundo()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 3)
    await restored('undo of the suspend', bS)
    // close on two: the one act of the person that moves a moment; the undo reopens each where it was
    await choose([8, 11])
    await pane.locator('.bd-lbat [data-k="close"]').click()
    await until((s) => /fechadas/.test(s.many.note || '') && !s.many.busy)
    const bC = await changed('close 8 and 11', ['8.stage', '11.stage'])
    assert.deepEqual([cur[8].stage, cur[11].stage], ['closed', 'closed'])
    await lundo()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 2)
    await restored('undo of the close', bC)
    await choose([])

    // ================= 4. compare in columns: sort and group =================
    const recC = await rec()
    const names = async (ids: string[]): Promise<(string | null)[]> => ids.map(k => cur[Number(k.slice(2))].owner)
    await pane.locator('[data-act="sort"][data-k="owner"]').click()
    await until((s) => flat(s.listRows).join() !== mine.join())
    const byOwner = await order()
    assert.equal(byOwner.length, 12)
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /Voltar à minha ordem/)
    const seq = (await names(byOwner)).filter((x) => x !== null).map(x => JSON.stringify(x))
    const ownerGroups = new Map<string, number>()
    for (const s of seq) ownerGroups.set(s, (ownerGroups.get(s) ?? 0) + 1)
    // equal owners are together: a column puts the same value side by side
    let runs = 0
    for (let i = 0; i < seq.length; i++) if (i === 0 || seq[i] !== seq[i - 1]) runs++
    assert.equal(runs, ownerGroups.size, 'sorted by who directs: each owner is one run of rows')
    await pane.locator('[data-act="sort"][data-k="changed"]').click()
    await until((s) => flat(s.listRows).join() !== byOwner.join())
    const byChanged = await order()
    // the changed days are the seeds' (changes the walk made are of today: 0 days); compare through the daemon's own dates
    const dates = await Promise.all(byChanged.map(async k => (await ask<any>(page, 'issues', 'read', { issue: k })).summary.updated as string))
    assert.ok(dates.every((d, i) => i === 0 || d >= dates[i - 1]!) || dates.every((d, i) => i === 0 || d <= dates[i - 1]!), 'sorted by when it changed: the dates run one way')
    assert.equal((await rec()).rev, recC.rev, 'sorting writes nothing')
    await pane.locator('[data-act="lback"]').click()
    await waitOrder(mine)
    // group by agent and by tag
    await pane.locator('[data-act="group"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.group.agent"]').click()
    await until((s) => Object.keys(s.listRows).length >= 3)
    const gA = (await snap(page, bid)).listRows as Record<string, string[]>
    for (const [k, rows] of Object.entries(gA)) for (const r of rows) assert.equal((cur[Number(r.slice(2))].owner ?? '(none)') === k || k === '' || k === 'none' || k === 'nobody' || cur[Number(r.slice(2))].owner === null, true, `${r} sits in the group of its owner (${k})`)
    assert.equal(flat(gA).length, 12)
    await pane.locator('[data-act="group"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.group.tag"]').click()
    await until((s) => Object.keys(s.listRows).includes('casa') && Object.keys(s.listRows).length >= 3)
    const gT = (await snap(page, bid)).listRows as Record<string, string[]>
    for (const r of gT.casa!) assert.ok(cur[Number(r.slice(2))].tags.includes('casa'), 'the group "casa" holds only what carries the tag')
    await pane.locator('[data-act="group"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.group.none"]').click()
    await until((s) => Object.keys(s.listRows).length === 1)
    assert.deepEqual(await order(), mine, 'back to my order, as I had it')
    await changed('columns and groups', [])

    // ================= 5. tidy up and fix in place =================
    await until((s) => s.many.tidyCount.issues === 5)
    const revT = (await rec()).rev
    if (await pane.locator('.bd-lq [data-act="tidyon"]').count() > 0) await pane.locator('.bd-lq [data-act="tidyon"]').click()
    else { await pane.locator('.bd-lq [data-act="lqmore"]').click(); await page.locator('#ctx-menu li', { hasText: /5 a arrumar/ }).click() }
    await until((s) => s.many.tidy && Object.keys(s.listRows).sort().join() === 'owner,stale,tag')
    const gz = (await snap(page, bid)).listRows as Record<string, string[]>
    console.log(`tidy groups: ${JSON.stringify(gz)}`)
    assert.deepEqual(gz.stale!.slice().sort(), [id(5), id(10)], 'the two stale ones')
    for (const r of gz.tag!) assert.deepEqual(cur[Number(r.slice(2))].tags, [], 'sem tag holds only what has no tag')
    for (const r of gz.owner!) assert.equal(cur[Number(r.slice(2))].owner, null, 'sem dono holds only what has no owner')
    assert.equal(new Set([...gz.tag!, ...gz.owner!, ...gz.stale!]).size, 5, "five issues to tidy (one is in two groups)")
    assert.equal((await rec()).rev, revT, 'a passing view writes nothing in the board')
    // fix a tag in the row: the row leaves; the undo brings it back
    const fixT = Number(gz.tag![0]!.slice(2))
    await row(fixT).locator('[data-act="pickat"][data-fd="tag"]').click()
    await until((s) => s.many.pick?.kind === 'tag')
    await page.keyboard.type('casa')
    await page.keyboard.press('Enter')
    await until((s) => !s.many.busy && !s.listRows.tag?.includes(id(fixT)), 20_000)
    const bF = await changed(`fix the tag of ${fixT}`, [`${fixT}.tags`])
    await until((s) => s.many.tidyCount.issues === 4)
    await lundo()
    await until((s) => !s.many.busy && s.listRows.tag?.includes(id(fixT)), 20_000)
    await restored('undo of the tag fix', bF)
    await until((s) => s.many.tidyCount.issues === 5)
    // fix an owner in the row
    const fixO = Number(gz.owner![0]!.slice(2))
    await row(fixO).locator('.bd-gap').click()
    await until((s) => s.many.pick?.kind === 'owner')
    await page.keyboard.type('kai')
    await page.keyboard.press('Enter')
    await until((s) => !s.many.busy && !s.listRows.owner?.includes(id(fixO)), 20_000)
    const bFO = await changed(`fix the owner of ${fixO}`, [`${fixO}.owner`])
    await lundo()
    await until((s) => !s.many.busy && s.listRows.owner?.includes(id(fixO)), 20_000)
    await restored('undo of the owner fix', bFO)
    await pane.locator('.bd-lq [data-act="tidyoff"]').click()
    await until((s) => !s.many.tidy && Object.keys(s.listRows).join() === '')
    assert.deepEqual(await order(), mine, 'back to the same list')
    assert.equal((await rec()).rev, revT, 'the record was never written by the tidy-up')

    // ================= the count of the whole walk, and a rest =================
    const whole = await counted(page, app)
    const walkTimers = await page.evaluate(() => (window.__cnt.made as [string, string][]).map(([k, s]) => [k, s] as const))
    const boardMade = walkTimers.filter(([, s]) => /\bat (?:new )?(?:Board\w*|OneFlow|ManyFlow|ViewWatcher|ListView|PanelView|Hold)[. ]/.test(s) && !/Hold\.start/.test(s) && !/onBlur/.test(s))
    // A board in sight holds one one-shot aimed at the nearest deadline of its impeded issues (issues/renderer/deadline.ts). Exactly one
    // is made here: once the approval of 2 is sent, that issue has started, nothing of it is being done and nothing waits, so its summary
    // says when its owner is asked. Repaints with the same moment keep the timer, so a second one would be churn.
    const deadlines = boardMade.filter(([, s]) => /\bat DeadlineTimer\.aim\b/.test(s))
    const others = boardMade.filter((m) => !deadlines.includes(m))
    console.log(`walk: timers made ${whole.made} (board's own besides the hold: ${others.length}, deadline: ${deadlines.length}), requests ${whole.requests} (boards ${whole.boardRequests})`)
    assert.deepEqual(others.map(([k]) => k), [], 'the whole walk makes no timer of the board but the hold of an approval or return and the deadline one')
    assert.equal(deadlines.length, 1, 'one deadline timer for the whole walk')
    await mark(page, app, false)
    // a rest with the pass open on a row: no timer, no frame, no request of the board
    await title(7).focus()
    await page.keyboard.press('r')
    await until((s) => s.one.open === id(7) && s.one.holding === false)
    await sleep(1500) // the core's one-shot blur handlers made by the focus that just moved drain before the rest is counted
    await mark(page, app, true)
    await sleep(5000)
    const idle = await counted(page, app)
    const firedAt: string[] = await page.evaluate(() => (window as any).__cnt.fired.map((m: any) => `${m[0]} ${m[1]}`))
    await mark(page, app, false)
    console.log(`rest 5 s with a panel open: board timers ${idle.boardMade}+${idle.boardFired}, board requests ${idle.boardRequests}; fired (the core's): ${JSON.stringify([...new Set(firedAt.map(m => m.split(' | ')[0]!.replace(/ \(.*/, '')))])}`)
    // the board's own timer would be the hold (none is pending) or anything of the board's that is not the core's blur one-shot
    const ownTimers = firedAt.filter(m => /\bat (?:new )?(?:Board\w*|OneFlow|ManyFlow|Hold|ListView|PanelView|ViewWatcher)[. ]/.test(m) && !/onBlur/.test(m))
    assert.deepEqual(ownTimers, [], 'no timer of the board at rest (the core\'s blur one-shots are not the board\'s)')
    assert.equal(idle.boardMade, 0, 'no timer made by the board at rest')
    assert.equal(idle.boardRequests, 0, 'no request at rest')
    await page.keyboard.press('Escape')
    await until((s) => s.one.open === undefined)

    // ================= a hidden board redraws nothing =================
    const other = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Outro quadro', filter: {}, view: 'list' })).board.id
    await page.evaluate(() => {
      const w = window as any
      w.__mut = { n: 0 }
      const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => x.clientWidth > 0)
      w.__mo?.disconnect()
      w.__mo = new MutationObserver(rs => { w.__mut.n += rs.length })
      w.__mo.observe(p, { subtree: true, childList: true, attributes: true, characterData: true })
    })
    await follow(app, `tether://board/${other}`)
    await page.waitForFunction(([b, o]) => window.__tether.ext.boards.board(o)?.visible && window.__tether.ext.boards.board(b)?.visible === false && window.__tether.ext.boards.board(b)?.watching === false, [bid, other] as const, { timeout: 20_000 })
    await sleep(600)
    await page.evaluate(() => { (window as any).__mut.n = 0 })
    const h0 = await snap(page, bid)
    await sleep(1500) // the one-shots of the focus that moved drain first
    await mark(page, app, true)
    await ask(page, 'issues', 'set', { issue: id(9), title: 'Menu lento da barra' })
    await ask(page, 'issues', 'create', { title: 'Nova com o quadro escondido' })
    await sleep(2000)
    const hc = await counted(page, app)
    const hFired: string[] = await page.evaluate(() => (window as any).__cnt.fired.map((m: any) => `${m[0]} ${m[1]}`))
    await mark(page, app, false)
    const h1 = await snap(page, bid)
    const mut = await page.evaluate(() => (window as any).__mut.n as number)
    console.log(`hidden board through two changes: DOM mutations ${mut}, rows built ${h1.viewBuilt - h0.viewBuilt}, draws ${h1.draws - h0.draws}, board requests ${hc.boardRequests}, timers ${hc.boardMade + hc.boardFired}`)
    assert.equal(mut, 0, 'not one DOM node of the hidden board changed')
    assert.equal(h1.viewBuilt, h0.viewBuilt, 'no row built')
    assert.equal(h1.draws, h0.draws, 'no draw')
    assert.equal(hc.boardRequests, 0)
    assert.equal(hc.boardMade, 0)
    assert.deepEqual(hFired.filter(m => /\bat (?:new )?(?:Board\w*|OneFlow|ManyFlow|Hold|ListView|PanelView|ViewWatcher)[. ]/.test(m) && !/onBlur/.test(m)), [], 'no timer of the board fires while it is hidden')
    await page.evaluate(b => window.__tether.activatePanel(`board:${b}`), bid)
    await page.waitForFunction(([b]) => window.__tether.ext.boards.board(b)?.visible && Object.values(window.__tether.ext.boards.board(b).listRows).flat().length === 13, [bid] as const, { timeout: 15_000 })

    // ================= the end: everything is as it started, but what cannot be undone by design =================
    const end = await take()
    const left = diff(start, { ...end, ...Object.fromEntries(Object.keys(start).map(n => [n, { ...end[n], title: start[n].title }])) })
      .filter(k => !k.startsWith('13.'))
    console.log(`what stays changed: ${JSON.stringify(left)} (approved: ${approvedLater}, returned: ${returnedLater})`)
    assert.deepEqual(left, ['2.items', '4.items', '4.stage'], 'only the approval of 2 and the return of 4 (sent after their 5 s, which the issue cannot undo) remain')
    assert.deepEqual(Object.keys(end).filter(n => end[n].stage !== start[n].stage), ['4'], 'the one stage that moved is the issue the person gave back')
    assert.deepEqual(errs, [], 'no error in the console')
    console.log(`boards pains: ${Math.round((Date.now() - t0) / 1000)} s, ${gb} GB free at the start`)
  } catch (e) {
    console.error(`FAILED: ${(e as Error).stack}`)
    throw e
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
