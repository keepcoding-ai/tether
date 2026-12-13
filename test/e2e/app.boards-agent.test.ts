// E2E of the boards' VERBS the way an AGENT uses them (extensions/boards, slice Q4), in the REAL app: private home and pipe, hidden
// window, the app's own tetherd, a stand-in agent pane (no LLM), issues seeded in the home.
//   1. from the identity of the agent's pane (its slot id and key, as the CLI proves them) `tether boards create` makes a board with a
//      name and a filter (planning + doing); the record holds exactly that filter and the answer carries the link;
//   2. the link goes through `focusLink` with `--pad desk` for that pane (what `tether focus` computes) and reaches the app the way the
//      OS hands a link to it: ONE board pane is born in the DESK pad of the desk of the agent's pane (not the active desk, not the
//      global pad, not a tab) and it shows the issues of the filter (kanban columns and cards of the seeded issues);
//   3. `boards set --view list` changes the open pane to the list; `boards read` carries the link; a filter with a desk condition
//      is an ordinary condition: the answer says it ("desta mesa") and carries no warning (Q5 step c2 made it filter).
// No build here: the app runs what app/dist holds (run `npm run app:build` first when the renderer changed).
// Run alone: node --test test/e2e/app.boards-agent.test.ts   (TETHER_* unset; one E2E at a time)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { focusLink } from '../../src/cli/focus.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { ask, follow, freeRamGB, launch, Owner, root, seedIssue, writeSettings, type Seed } from './boards-kit.ts'

declare const window: any
declare const document: any

type Json = Record<string, any>
const BIN = join(root, 'bin', 'tether.mjs')
const GLOBAL = 'frame-pads.global'

test('boards by an agent\'s verbs: create with a filter, open by the link in the desk pad of the agent\'s desk, set the view, read the link, the desk warning', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-boards-agent-work-'))
  writeSettings(home)
  // The stand-in engine of the pane: it stays alive and writes who it is (the slot's id and key); nothing prints it.
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const e = process.env
writeFileSync(join(${JSON.stringify(work)}, String(e.TETHER_SLOT_ID) + '.who.json'), JSON.stringify({ id: e.TETHER_SLOT_ID, key: e.TETHER_SLOT_KEY }))
setInterval(() => {}, 1000)
`)
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  const pipe = uniquePipe(home)
  const seeds: Seed[] = []
  for (const [i, [title, stage]] of ([
    ['Pintar a parede da sala', 'planning'], ['Pintar a cerca do quintal', 'planning'], ['Pintar o portão', 'doing'],
    ['Pintar a janela', 'presenting'], ['Pintar o muro', 'closed'],
  ] as const).entries()) seeds.push(seedIssue(home, i + 1, title, stage, [], { owner: null }))
  const own = new Owner()
  try {
    let page: Page, errors: string[]
    ;({ page, errors, app: own.app } = await launch(home, pipe, { TETHER_SOUL_CMD: `"${process.execPath}" "${stub}"` }))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.boardPlaces === 'function' && window.__tether.profiles().length >= 2)

    // ---- the agent's pane, and the identity its CLI carries ----
    const before = await page.evaluate(() => window.__tether.panelIds() as string[])
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click('#dlg-new .ch-item[data-id="p1"]')
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
    await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
    const slot = (await page.evaluate(() => window.__tether.panelIds() as string[])).find(id => !before.includes(id))!
    const who = join(work, `${slot}.who.json`)
    await waitUntil(() => existsSync(who), 60_000, `the stand-in to write who it is (${who})`)
    const key = (JSON.parse(readFileSync(who, 'utf8')) as { key: string }).key
    assert.ok(key, 'the slot has a key in its env')
    const cliEnv: NodeJS.ProcessEnv = { ...process.env, TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of Object.keys(cliEnv)) if (k.startsWith('TETHER_') && k !== 'TETHER_HOME' && k !== 'TETHER_PIPE') delete cliEnv[k]
    delete cliEnv.NODE_TEST_CONTEXT
    cliEnv.TETHER_SLOT_ID = slot
    cliEnv.TETHER_SLOT_KEY = key
    /** `tether boards <verb> …` as the pane's agent runs it: the verb's text, or with `asJson` its data. */
    const agent = (verb: string, args: Json, asJson = true): Promise<{ text: string; data: Json }> => new Promise((res, rej) => {
      execFile(process.execPath, [BIN, 'boards', verb, '--json', JSON.stringify(args), ...asJson ? ['--json'] : []], { env: cliEnv, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
        if (code !== 0) { rej(new Error(`boards ${verb} as the agent: exit ${code}: ${stderr.trim().slice(0, 400)}`)); return }
        let data: Json = {}
        if (asJson) { try { data = JSON.parse(stdout) as Json } catch { rej(new Error(`boards ${verb}: not JSON: ${stdout.slice(0, 300)}`)); return } }
        res({ text: stdout, data })
      })
    })

    // The agent's desk is not the active one: a second desk is made and left active, so "the desk of that pane" is a fact, not luck.
    const deskOfAgent = await page.evaluate((s: string) => (window.__tether.desks() as { id: string; panes: string[] }[]).find(d => d.panes.includes(s))?.id as string | undefined, slot)
    assert.ok(deskOfAgent, 'the agent pane lives in a desk')
    assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const otherDesk = await page.evaluate((d: string) => (window.__tether.desks() as { id: string }[]).find(x => x.id !== d)!.id, deskOfAgent)
    await page.evaluate(d => window.__tether.switchDesk(d), otherDesk)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, otherDesk)

    // ---- 1. the agent makes a board with a filter ----
    const FILTER = { mom: ['planning', 'doing'] }
    const made = await agent('create', { name: 'Tarefas da mesa', filter: FILTER, view: 'kanban' })
    const bid = made.data.board as string
    assert.match(bid, /^b_/, 'the answer carries the board id')
    assert.equal(made.data.url, `tether://board/${bid}`, 'and the link')
    const rec = (await ask<any>(page, 'boards', 'read', { id: bid })).board
    assert.equal(rec.name, 'Tarefas da mesa')
    assert.deepEqual(rec.filter, FILTER, 'the record holds exactly the filter the agent gave')
    assert.equal((await agent('list', {}, false)).text.includes(bid), true, 'boards list names it')
    assert.ok(!(await page.evaluate(() => window.__tether.panelIds() as string[])).some(p => p.startsWith('board:')), 'the verb opens nothing on the screen')

    // ---- 2. the link, with --pad desk, for that pane: the way `tether focus` builds it, delivered the way the OS delivers it ----
    const link = focusLink({ target: made.data.url, pad: 'desk' }, { TETHER_SLOT_ID: slot }, work)
    assert.match(link, /pad=desk/)
    await follow(app, link)
    const framesOf = (): Promise<{ pad: string; desk?: string; panes: string[]; shown: boolean }[]> => page.evaluate(() => window.__tether.padFrames())
    await page.waitForFunction(b => (window.__tether.padFrames() as { panes: string[] }[]).some(f => f.panes.some(p => p.startsWith(`board:${b}`))), bid, { timeout: 20_000 })
      .catch(async e => { throw new Error(`the link did not open the board in a pad; frames ${JSON.stringify(await framesOf())}: ${(e as Error).message}`) })
    const holders = (await framesOf()).filter(f => f.panes.some(p => p.startsWith(`board:${bid}`)))
    assert.equal(holders.length, 1, `one pad frame holds the board: ${JSON.stringify(holders)}`)
    const holder = holders[0]!
    assert.notEqual(holder.pad, GLOBAL, 'not the global pad')
    assert.equal(holder.desk, deskOfAgent, `the desk pad of the agent's desk (${deskOfAgent}), not the active desk (${otherDesk}); got ${JSON.stringify(holder)}`)
    assert.equal(holder.panes.filter(p => p.startsWith('board:')).length, 1, 'one board pane in it')
    assert.ok(!(await page.evaluate(() => window.__tether.panelIds() as string[])).some(p => p.startsWith('board:')), 'not a tab')

    // a pane of a desk that is not on screen pays when the desk appears: the person goes to the agent's desk, and the board is there
    await page.evaluate(d => window.__tether.switchDesk(d), deskOfAgent)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, deskOfAgent)
    // without --front the link opens in the background: the pad is there and the person opens it (the sign on its strip)
    assert.equal((await framesOf()).find(f => f.pad === holder.pad)!.shown, false, 'a background open does not show the pad')
    await page.evaluate(p => window.__tether.togglePad(p), holder.pad)
    await page.waitForFunction(p => (window.__tether.padFrames() as { pad: string; shown: boolean }[]).some(f => f.pad === p && f.shown), holder.pad)
    // it shows the issues of the filter: kanban, the columns of the filter, the cards of the seeded issues
    const placeNow = async (): Promise<any> => (await page.evaluate(b => window.__tether.ext.boards.boardPlaces(b), bid) as any[]).find(p => String(p.paneId).startsWith('board:'))
    await page.waitForFunction(b => (window.__tether.ext.boards.boardPlaces(b) as any[]).some(p => p.visible && !p.stale && Object.keys(p.stages).length > 0), bid, { timeout: 30_000 })
      .catch(async e => { throw new Error(`the pane did not show; places ${JSON.stringify(await page.evaluate(b => window.__tether.ext.boards.boardPlaces(b), bid))}; frames ${JSON.stringify(await framesOf())}: ${(e as Error).message}`) })
    const shown = await placeNow()
    assert.equal(shown.view, 'kanban')
    assert.deepEqual(Object.keys(shown.stages), ['planning', 'doing'], 'the columns of the filter, nothing else')
    assert.deepEqual([...shown.stages.planning].sort(), [seeds[0]!.id, seeds[1]!.id].sort())
    assert.deepEqual(shown.stages.doing, [seeds[2]!.id])
    assert.equal(await page.locator('.pad .bd-pane [data-id^="i_"], .pad .bd-pane .bd-card').count() >= 3, true, 'the cards are on the screen')

    // ---- 3. set the view: the open pane follows; read: the link; a desk condition: the warning ----
    const set = await agent('set', { board: bid, view: 'list' })
    assert.equal(set.data.acted, true)
    await page.waitForFunction(b => (window.__tether.ext.boards.boardPlaces(b) as any[]).some(p => p.view === 'list' && Object.values(p.listRows).flat().length === 3), bid, { timeout: 20_000 })
    assert.equal((await ask<any>(page, 'boards', 'read', { id: bid })).board.view, 'list')
    const read = await agent('read', { board: bid }, false)
    assert.ok(read.text.includes(`tether://board/${bid}`), `boards read carries the link:\n${read.text}`)
    assert.ok(read.text.includes('planejando 2') && read.text.includes('fazendo 1'), `and the count of each column:\n${read.text}`)
    const deskMade = await agent('create', { name: 'Por mesa', filter: { mom: ['planning'], desk: ['here'] } }, false)
    assert.doesNotMatch(deskMade.text, /ainda não filtra/, `a desk condition filters now: no warning:\n${deskMade.text}`)
    assert.match(deskMade.text, /desta mesa/, `the answer says the condition in a sentence:\n${deskMade.text}`)
    const deskSet = await agent('set', { board: bid, filter: { mom: ['planning', 'doing'], desk: ['here'] } }, false)
    assert.doesNotMatch(deskSet.text, /ainda não filtra/, 'boards set with a desk condition does not warn either')
    assert.match(deskSet.text, /desta mesa/, 'and says it')
    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
