// E2E of "hand the list over" and of the order notice (extensions/boards, slice Q6 step 4) in the REAL app: private home and pipe, hidden
// window, the app's own tetherd, two FAKE agents (stand-in panes, no LLM). A fake agent is a soul pane that is never `held`, so what the
// delivery sends it waits in its queue file (<home>/slots/<slot>.inbox.jsonl): the test reads that file, and a watcher notes every
// notice id that ever appears in it (an order notice takes back the previous one, so the ids seen count the notices SENT).
//   1. the ⋯ "Entregar a…" to ana: the confirmation says in words how many pass and how many stay with bia (one issue under way);
//      confirming: the ones with no owner (or planning) are ana's, the one under way stays bia's, no issue changed stage;
//   2. ana got exactly ONE hand-over notice, with the list in the order of the list;
//   3. the quiet line says "Com ana: 0 de N já foram"; one closed through the door: "1 de N"; it still counts after leaving the cut;
//   4. the order moved several times quickly: after 2 s ONE order notice with the new order; moved back to the same order: none;
//   5. the verbs: boards_order changes the order (and ana is told once), boards_read shows the count line, boards_hand with the batch
//      bar's chosen set hands those to bia;
//   6. "Tirar do …" ends a delivery with the owners unchanged; the undo of a hand-over restores the owners, takes the line away and takes
//      the notice back while it waits;
//   7. at rest after all that: the board makes no timer and no request (the core's timers are named, not counted).
// Run alone: node --test test/e2e/app.boards-hand.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, root, seedIssue, sleep, snap, stageNow, writeSettings } from './boards-kit.ts'
import { COUNTER_SCRIPT, counted, mark } from './boards-perf-kit.ts'

declare const window: any
declare const document: any

type Json = Record<string, any>
const BIN = join(root, 'bin', 'tether.mjs')
const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const id = (n: number): string => `i_${String(n).padStart(7, '0')}`
const numOf = (i: string): number => Number(i.slice(2))
const ISSUES: [string, 'planning' | 'doing' | 'presenting', number][] = [
  ['Pintar a parede da sala', 'planning', 1],
  ['Pintar a cerca do quintal', 'planning', 2],
  ['Lixar a mesa da varanda', 'planning', 3], // bia has it, still planning: it passes
  ['Pintar o portão', 'doing', 4], // bia is working on it: it stays
  ['Trocar a lâmpada da copa', 'doing', 5],
  ['Pintar a janela', 'presenting', 6],
  ['Consertar a goteira', 'planning', 7],
]

test('boards hand: Entregar a… says how many pass and stay, one hand-over notice, the quiet line counts, the order notice is told once, verbs, Tirar do, undo, rest', { timeout: 900_000 }, async () => {
  const gb = freeRamGB()
  console.log(`free RAM before the run: ${gb} GB`)
  build()
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-boards-hand-work-'))
  writeSettings(home)
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const e = process.env
writeFileSync(join(${JSON.stringify(work)}, String(e.TETHER_SLOT_ID) + '.who.json'), JSON.stringify({ id: e.TETHER_SLOT_ID, key: e.TETHER_SLOT_KEY }))
setInterval(() => {}, 1000)
`)
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  const pipe = uniquePipe(home)
  ISSUES.forEach(([title, stage, days], i) => seedIssue(home, i + 1, title, stage, [], { owner: null, updated: ago(days) }))
  const own = new Owner()
  let watching = true
  const sentIds = new Map<string, Set<string>>() // slot -> the order notice ids ever seen in its queue
  const handIds = new Map<string, Set<string>>()
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe, { TETHER_SOUL_CMD: `"${process.execPath}" "${stub}"` }))
    const app = own.app!
    await own.claimDaemon(page)
    await page.addInitScript(COUNTER_SCRIPT)
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardStats === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)

    // ---- the two fake agents: soul panes of the stand-in, each writing who it is ----
    const mk = async (name: string): Promise<{ slot: string; key: string }> => {
      const slot = await page.evaluate(async ([n, cwd]) => (await window.tether.request({ t: 'create', kind: 'soul', cwd, name: n, profileId: 'p1', start: true })).slot.slotId as string, [name, work] as const)
      const who = join(work, `${slot}.who.json`)
      await waitUntil(() => existsSync(who), 30_000, `the stand-in ${name} to write who it is`).catch(async e => { throw new Error(`${(e as Error).message}; slot ${JSON.stringify((await page.evaluate(async () => (await window.tether.request({ t: 'list' })).slots)))}`) })
      return { slot, key: (JSON.parse(readFileSync(who, 'utf8')) as { key: string }).key }
    }
    const A = await mk('ana'), B = await mk('bia')
    const inbox = (slot: string): { id: string; body: string }[] => {
      try { return readFileSync(join(home, 'slots', `${slot}.inbox.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => { const j = JSON.parse(l) as { id: string; msg: { body: string } }; return { id: j.id, body: j.msg.body } }) } catch { return [] }
    }
    const orderNotices = (slot: string) => inbox(slot).filter(i => i.body.includes('a ordem mudou'))
    const handNotices = (slot: string) => inbox(slot).filter(i => i.body.includes('entregue a você'))
    const watcher = (async () => {
      while (watching) {
        for (const s of [A.slot, B.slot]) {
          for (const i of orderNotices(s)) { if (!sentIds.has(s)) sentIds.set(s, new Set()); sentIds.get(s)!.add(i.id) }
          for (const i of handNotices(s)) { if (!handIds.has(s)) handIds.set(s, new Set()); handIds.get(s)!.add(i.id) }
        }
        await sleep(40)
      }
    })()
    const poll = async (fn: () => Promise<boolean>, timeout: number, what: string): Promise<void> => {
      for (const end = Date.now() + timeout; Date.now() < end; await sleep(150)) if (await fn()) return
      throw new Error(`timed out waiting for ${what}`)
    }
    const nums = (body: string): number[] => [...body.matchAll(/^\d+\. #(\d+)/gm)].map(m => Number(m[1]))
    const sent = (slot: string): number => sentIds.get(slot)?.size ?? 0

    // ---- the agent's CLI identity (ana's), for the verbs ----
    const cliEnv: NodeJS.ProcessEnv = { ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of Object.keys(cliEnv)) if (k.startsWith('TETHER_') && k !== 'TETHER_HOME' && k !== 'TETHER_PIPE') delete cliEnv[k]
    delete cliEnv.NODE_TEST_CONTEXT
    cliEnv.TETHER_SLOT_ID = A.slot
    cliEnv.TETHER_SLOT_KEY = A.key
    const agent = (verb: string, args: Json): Promise<string> => new Promise((res, rej) => {
      execFile(process.execPath, [BIN, 'boards', verb, '--json', JSON.stringify(args)], { env: cliEnv, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        if (err) { rej(new Error(`boards ${verb} as the agent: ${stderr.trim().slice(0, 400)} ${stdout.slice(0, 300)}`)); return }
        res(stdout)
      })
    })

    // ---- the owners the person's issues have: bia directs the third and the fourth ----
    await ask(page, 'issues', 'set', { issue: id(3), owner: B.slot })
    await ask(page, 'issues', 'set', { issue: id(4), owner: B.slot })
    const ownerOf = async (n: number): Promise<string | null> => (await ask<any>(page, 'issues', 'read', { issue: id(n) })).summary.owner ?? null
    const owners = async (): Promise<(string | null)[]> => { const o: (string | null)[] = []; for (let n = 1; n <= 7; n++) o.push(await ownerOf(n)); return o }
    const stages = async (): Promise<string[]> => { const o: string[] = []; for (let n = 1; n <= 7; n++) o.push(await stageNow(page, id(n))); return o }
    const stages0 = await stages()
    const owners0 = await owners()
    assert.deepEqual(owners0, [null, null, B.slot, B.slot, null, null, null])

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: { mom: ['planning', 'doing', 'presenting'] }, view: 'list' })).board.id
    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'list' && Object.values(s.listRows).flat().length === 7 }, bid, { timeout: 20_000 })
    const pane = page.locator('[id^="dv-tabpanel"] .bd-pane').first()
    const until = async (pred: (s: any) => boolean, timeout = 15_000): Promise<void> => {
      const end = Date.now() + timeout
      let last: any
      while (Date.now() < end) { last = await snap(page, bid); if (last && pred(last)) return; await sleep(60) }
      throw new Error(`timed out waiting for ${pred.toString()}; the pane says many=${JSON.stringify(last?.many)}`)
    }
    const rec = async (): Promise<any> => (await ask<any>(page, 'boards', 'read', { id: bid })).board
    const order = async (): Promise<string[]> => Object.values((await snap(page, bid)).listRows).flat() as string[]
    const waitOrder = (want: string[], timeout = 15_000) => page.waitForFunction(([b, w]) => Object.values(window.__tether.ext.boards.board(b).listRows).flat().join() === (w as string[]).join(), [bid, want] as const, { timeout })
    const row = (n: number) => pane.locator(`.bd-lr[data-key="${id(n)}"]`)
    const focusRow = (key: string) => pane.locator(`.bd-lr[data-key="${key}"] .bd-lt`).first().focus()
    const line = async (): Promise<string> => (await pane.locator('.bd-lq:not([hidden])').count()) > 0 ? pane.locator('.bd-lq:not([hidden])').innerText() : ''
    const lineHas = (re: RegExp, timeout = 15_000) => poll(async () => re.test(await line()), timeout, `the quiet line to say ${re}`)
    const lineGone = () => poll(async () => !/Com /.test(await line()), 15_000, 'the delivery line to go')
    const settled = (): Promise<void> => until((s) => !s.many.busy)
    const stats = (): Promise<{ peeks: number; acts: number }> => page.evaluate(() => window.__tether.ext.boards.boardStats())
    void stats

    /** The ⋯ of the board, "Entregar a…", the agent typed in the chooser: the confirmation is up. */
    const openHand = async (who: string): Promise<void> => {
      await pane.locator('.ab-more').first().click()
      await page.locator('#ctx-menu li[data-row-id="boards.hand"]').click()
      await until((s) => s.many.pick?.kind === 'owner')
      await page.keyboard.type(who)
      await until((s) => s.many.pick.rows.length === 1 && s.many.pick.rows[0].startsWith(`${who}:`))
      await page.keyboard.press('Enter')
      await until((s) => /^Entregar \d+ issue/.test(s.many.ask || ''))
    }
    const confirm = async (): Promise<void> => {
      await pane.locator('.bd-lsure [data-act="sureyes"]').click()
      await until((s) => /entregue/.test(s.many.note || '') && !s.many.busy)
    }

    // ================= 1. the ⋯ "Entregar a…" to ana =================
    const list0 = await order()
    assert.equal(list0.length, 7)
    assert.doesNotMatch(await line(), /Com /, 'nothing handed: no delivery line')
    await openHand('ana')
    const ask1 = await snap(page, bid)
    assert.equal(ask1.many.ask, 'Entregar 7 issues ao ana?')
    const words = await pane.locator('.bd-lsure').innerText()
    assert.match(words, /6 passam para o ana; 1 está andando com o bia e fica com ele/, `the confirmation says it in words:\n${words}`)
    assert.equal(await pane.locator('.bd-lsure [data-act="suretoggle"]').count(), 1, 'one gesture, off, to pass the one under way too')
    assert.equal(sent(A.slot) + (handIds.get(A.slot)?.size ?? 0), 0, 'nothing was told before the confirmation')
    await confirm()
    const owners1 = await owners()
    assert.deepEqual(owners1, [A.slot, A.slot, A.slot, B.slot, A.slot, A.slot, A.slot], 'no owner or planning: ana\'s; the one under way stays bia\'s')
    assert.deepEqual(await stages(), stages0, 'no issue changed stage')
    assert.equal((await rec()).hands.length, 1)
    assert.deepEqual((await rec()).hands[0].ids.length, 7, 'the one that stays is in the delivery all the same')

    // ================= 2. one hand-over notice, with the list in order =================
    await waitUntil(() => handNotices(A.slot).length === 1, 15_000, 'ana\'s hand-over notice')
    await sleep(600)
    assert.equal(handNotices(A.slot).length, 1, 'exactly ONE hand-over notice')
    assert.equal(handIds.get(A.slot)!.size, 1)
    assert.deepEqual(nums(handNotices(A.slot)[0]!.body), list0.map(numOf), 'the list in the order of the list')
    assert.equal(handNotices(B.slot).length + orderNotices(B.slot).length, 0, 'bia was told nothing of the list')

    // ================= 3. the quiet line =================
    await lineHas(/Com ana: 0 de 7 já foram/)
    await ask(page, 'issues', 'close', { issue: id(7) })
    await lineHas(/Com ana: 1 de 7 já foi/)
    await page.waitForFunction(b => !Object.values(window.__tether.ext.boards.board(b).listRows).flat().includes('i_0000007'), bid, { timeout: 15_000 })
    assert.match(await line(), /Com ana: 1 de 7/, 'it still counts after leaving the cut')
    assert.equal(await ownerOf(7), A.slot, 'closing changes no owner')

    // ================= 4. the order notice: once, 2 s after the last move; the same order: none =================
    const before4 = await order()
    assert.equal(sent(A.slot), 0)
    await focusRow(before4[0]!)
    for (let k = 0; k < 3; k++) await page.keyboard.press('Alt+ArrowDown')
    const moved = [...before4.slice(1, 4), before4[0]!, ...before4.slice(4)]
    await waitOrder(moved)
    const t0 = Date.now()
    await sleep(1000)
    assert.equal(sent(A.slot), 0, 'not told while it is still within the 2 s')
    await waitUntil(() => sent(A.slot) === 1, 10_000, 'the order notice')
    console.log(`order notice came ${Date.now() - t0} ms after the last move`)
    await sleep(3000)
    assert.equal(sent(A.slot), 1, 'ONE order notice for three moves')
    assert.equal(orderNotices(A.slot).length, 1)
    assert.deepEqual(nums(orderNotices(A.slot)[0]!.body), moved.map(numOf), 'with the new order')
    const firstNoticeId = orderNotices(A.slot)[0]!.id
    // back to the same order, quickly: nothing is told
    await focusRow(moved[0]!)
    await page.keyboard.press('Alt+ArrowDown')
    await page.keyboard.press('Alt+ArrowUp')
    await waitOrder(moved)
    await sleep(3500)
    assert.equal(sent(A.slot), 1, 'a move and its way back to the same order tell nothing')
    assert.equal(orderNotices(A.slot)[0]!.id, firstNoticeId)
    assert.equal(sent(B.slot), 0, 'bia has no delivery: not told')

    // ================= 5. the verbs =================
    const want = (await order()).slice().reverse().slice(0, 2) // the last two go first
    const said = await agent('order', { board: bid, ids: want.map(i => `#${numOf(i)}`) })
    assert.match(said, /em primeiro/, said)
    assert.match(said, /avisado/, 'the answer says who holds the list is told')
    const after5 = [...want, ...moved.filter(i => !want.includes(i))].filter(i => moved.includes(i))
    await waitOrder(after5)
    await waitUntil(() => sent(A.slot) === 2, 10_000, 'the order notice of the verb')
    await sleep(3000)
    assert.equal(sent(A.slot), 2, 'the verb told once')
    assert.equal(orderNotices(A.slot).length, 1, 'the one before was taken back: ana holds one order notice')
    assert.deepEqual(nums(orderNotices(A.slot)[0]!.body), after5.map(numOf))
    const read = await agent('read', { board: bid })
    assert.match(read, /Entrega: Com ana: 1 de 7 já foi/, `boards read shows the count line:\n${read}`)

    // "Tirar do ana": the delivery ends, the owners stay
    const ownersBefore6 = await owners()
    await pane.locator('.bd-lq [data-act="handstop"]').click()
    await lineGone()
    assert.deepEqual(await owners(), ownersBefore6, 'who directs stays as it is')
    assert.equal(((await rec()).hands ?? []).length, 0, 'the record has no delivery')
    // chosen rows handed by the verb, to bia
    for (const n of [1, 2]) await row(n).locator('[data-act="ck"]').click()
    await until((s) => s.many.chosen.length === 2)
    await poll(async () => /Escolhidas/.test(await agent('read', { board: bid })), 15_000, 'the tetherd to know the chosen')
    const handed = await agent('hand', { board: bid, agent: 'bia' })
    assert.match(handed, /2 issues entregues ao bia/, handed)
    await lineHas(/Com bia: 0 de 2 já foram/)
    await waitUntil(() => handNotices(B.slot).length === 1, 15_000, 'bia\'s hand-over notice')
    assert.deepEqual(nums(handNotices(B.slot)[0]!.body).sort(), [1, 2], 'the two chosen, no others')
    assert.deepEqual([await ownerOf(1), await ownerOf(2)], [B.slot, B.slot], 'planning ones passed to bia')
    await pane.locator('.bd-lq [data-act="handstop"]').click()
    await lineGone()
    assert.deepEqual([await ownerOf(1), await ownerOf(2)], [B.slot, B.slot])
    if (await pane.locator('[data-act="boff"]').count() > 0) await pane.locator('[data-act="boff"]').click()

    // ================= 6. the undo of a hand-over =================
    const owners6 = await owners()
    const hands6 = handNotices(A.slot).length
    await openHand('ana')
    await confirm()
    await lineHas(/Com ana: 0 de 6 já foram/)
    await waitUntil(() => handNotices(A.slot).length === hands6 + 1, 15_000, 'the second hand-over notice')
    assert.notDeepEqual(await owners(), owners6, 'the hand-over moved owners')
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy)
    await lineGone()
    assert.deepEqual(await owners(), owners6, 'the undo gave each issue its previous owner back')
    assert.equal(((await rec()).hands ?? []).length, 0, 'and took the delivery away')
    await waitUntil(() => handNotices(A.slot).length === hands6, 15_000, 'the notice taken back while it waits')
    assert.deepEqual((await stages()).filter((_, i) => i !== 6), stages0.filter((_, i) => i !== 6), 'no stage moved by any of it')

    // ================= 7. rest =================
    await sleep(1500)
    await mark(page, app, true)
    await sleep(5000)
    const idle = await counted(page, app)
    const firedAt: string[] = await page.evaluate(() => (window as any).__cnt.fired.map((m: any) => `${m[0]} ${m[1]}`))
    await mark(page, app, false)
    console.log(`rest 5 s after handing: board timers ${idle.boardMade}+${idle.boardFired}, board requests ${idle.boardRequests}; fired (the core's): ${JSON.stringify([...new Set(firedAt.map(m => m.split(' | ')[0]!.replace(/ \(.*/, '')))])}`)
    const ownTimers = firedAt.filter(m => /\bat (?:new )?(?:Board\w*|OneFlow|ManyFlow|Hold|ListView|PanelView|ViewWatcher)[. ]/.test(m) && !/onBlur/.test(m))
    assert.deepEqual(ownTimers, [], 'no timer of the board at rest')
    assert.equal(idle.boardMade, 0, 'no timer made by the board at rest')
    assert.equal(idle.boardRequests, 0, 'no request at rest')
    assert.equal(sent(A.slot), 2, 'nothing was told at rest')
    assert.deepEqual(errs, [], 'no error in the console')
    console.log(`boards hand: ${gb} GB free at the start`)
  } catch (e) {
    // The home is removed in the finally, with its log: persist failures (EPERM on rename) are only logged, so print the proof first.
    try {
      const lines = readFileSync(join(home, 'tetherd.log'), 'utf8').split('\n').filter(l => l.includes('door: entrega'))
      console.log(`tetherd.log, last 'door: entrega' lines:\n${lines.slice(-20).map(l => l.slice(0, 300)).join('\n')}`)
      for (const f of readdirSync(join(home, 'slots'))) {
        if (f.endsWith('.inbox.jsonl')) console.log(`${f} ids: ${JSON.stringify(readFileSync(join(home, 'slots', f), 'utf8').split('\n').filter(Boolean).map(l => { try { return (JSON.parse(l) as { id: string }).id } catch { return '?' } }))}`)
        else if (/\.inbox\.jsonl\..*\.tmp$/.test(f)) console.log(`leftover tmp: ${f}`)
      }
    } catch (diag) { console.log(`delivery diagnostics unavailable: ${(diag as Error).message}`) }
    throw e
  } finally {
    watching = false
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
