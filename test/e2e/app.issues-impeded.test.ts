// E2E of the inside of an impeded issue (issue #138) in the REAL app: private home and pipe, hidden offscreen window, the app's own
// tetherd, two stand-in soul agents (a node script that only sleeps), no LLM. It proves what no unit test reaches: the four kinds as
// they are drawn, the real field and focus, the real menu, the daemon taking the person's deadline and answer.
//   1. kinds: a question, another issue, the machine and no reason: the turn on top, the section first, the lines of each block;
//   2. ways: the step's words lead to the block and the block to the step; the number opens the awaited issue;
//   3. deadline passed: the notice, "Falar com" and the date in the past;
//   4. deadline menu: its rows, another choice, the field of a moment and its refusal;
//   5. answer: in the block itself; the issue stays impeded with the turn on the owner, and "Desfazer" gives the question back;
//   6. back to planning by the ⋯ menu;
//   photos, dark and light, at 1366 and 600, to C:/atrium/.tmp/issue-impeded-shots/app/ (the drawing's are in the folder above it).
// Every scene runs even when an earlier one failed; the test fails at the end with the whole list.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-impeded.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import type { IssueFinder } from '../../extensions/issues/rules.ts'
import { issueFrontMatter, type HoldArgs, type Issue } from '../../extensions/issues/schema.ts'
import { killTestPtyd } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { Scene } from '../unit/issues-screen-fixture.ts'
import { ask, build, follow, freeRamGB, launch, Owner, sleep, writeSettings } from './boards-kit.ts'

declare const window: any
declare const document: any

const SHOTS = process.env.SHOTS ?? 'C:/atrium/.tmp/issue-impeded-shots/app'
const STEP_MS = 40_000
const HOUR = 3_600_000
const id = (n: number): string => `i_${String(n).padStart(7, '0')}`

interface Seed { number: number; title: string; outline: string; owner: string; ask?: string; hold?: { text: string; reason: string; plan: string; wait?: NonNullable<HoldArgs['wait']>; review: number; ago: number } }
const QUESTION = 'O aviso some sozinho ou espera você fechar?'
const SEEDS: Seed[] = [
  { number: 57, title: 'Avisar quando um agente termina um trabalho longo', owner: 'Compasso', ask: QUESTION, outline: 'x Saber quando o trabalho acabou\nx Juntar avisos iguais\nAviso que não rouba o foco\nUsar por um dia', hold: { text: 'Aviso que não rouba o foco', reason: QUESTION, plan: 'Com a sua resposta eu termino o aviso.', review: 4 * HOUR, ago: 1.5 * HOUR } },
  { number: 61, title: 'Instalador não abre em máquina sem internet', owner: 'Faísca', outline: 'x Repetir o erro numa máquina limpa\nLevar os arquivos dentro do instalador\nAssinar o pacote', hold: { text: 'Levar os arquivos dentro do instalador', reason: 'Falta o ícone novo da bandeja', plan: 'Quando ele ficar pronto, ponho no pacote e sigo.', wait: { issue: '#64' }, review: 20 * HOUR, ago: HOUR } },
  { number: 62, title: 'Instalador com o prazo vencido', owner: 'Faísca', outline: 'x Repetir o erro numa máquina limpa\nLevar os arquivos dentro do instalador\nAssinar o pacote', hold: { text: 'Levar os arquivos dentro do instalador', reason: 'Falta o ícone novo da bandeja', plan: 'Quando ele ficar pronto, ponho no pacote e sigo.', wait: { issue: '#64' }, review: -0.5 * HOUR, ago: 3 * HOUR } },
  { number: 73, title: 'Abrir cem guias sem perder velocidade', owner: 'Nilo', outline: 'x Medir com dez guias\nMedir com cem guias\nEscrever o que mudou', hold: { text: 'Medir com cem guias', reason: 'Falta memória para abrir as cem guias', plan: 'Fecho as guias que abri e meço de novo.', wait: { resource: 'memory', free: 9000 }, review: 2 * HOUR, ago: HOUR } },
  { number: 66, title: 'Exportar uma conversa em PDF', owner: 'Compasso', outline: 'x Escolher o formato da página\nMontar as páginas\nConferir impresso' },
  { number: 64, title: 'Trocar o ícone da bandeja no tema claro', owner: 'Nilo', outline: 'x Desenhar o ícone escuro\nx Trocar junto com o tema\n> Conferir em tela de alta definição' },
]

/** An issue written into the home before the app starts, by the issues' own rules, at the machine's own hour. */
function seed(home: string, s: Seed): void {
  const sc = new Scene(s.outline, { owner: { id: `seed-${s.owner}`, name: s.owner } })
  if (s.ask) sc.ask(s.ask)
  if (s.hold) {
    const { text, reason, plan, review, ago, wait = { question: sc.items.questions.at(-1)!.id } } = s.hold
    const step = sc.items.plan.find((p) => p.text === text)!
    const find: IssueFinder = (ref) => { const n = Number(String(ref).replace('#', '')); return { id: id(n), number: n, closed: false } }
    // The deadline is given as the agent gives it, ahead of its own writing; one that passed was written before it.
    sc.act((d, stamp) => applyItem(d, { ids: [step.id], state: 'blocked', hold: { reason, plan, wait, review: new Date(Date.now() + review).toISOString() } }, { ...stamp, at: new Date(Date.now() - ago).toISOString(), find }))
  }
  const updated = new Date(Date.now() - HOUR).toISOString()
  const issue: Issue = { ...sc.issue, id: id(s.number), number: s.number, title: s.title, updated }
  const dir = join(home, 'issues', issue.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify({ ...sc.items, updated }, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), sc.description, Object.keys(issue.extra ?? {})))
}

test('the inside of an impeded issue (#138): four kinds, the passed deadline, its menu, the answer; photos', { timeout: 540_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = join(home, 'work')
  mkdirSync(work, { recursive: true })
  writeSettings(home, { extensions: { enabled: ['issues', 'channels', 'soul'] } })
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, 'setInterval(() => {}, 1000)\n')
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Alfa', agent: 'soul', args: [] }] }))
  for (const s of SEEDS) seed(home, s)
  const pipe = uniquePipe(home)
  const own = new Owner()
  const failures: string[] = []
  try {
    // TETHER_NO_TRAY: no icon in the person's tray, even when the shell that runs the test asks for one.
    const launched = await launch(home, pipe, { TETHER_SOUL_CMD: `"${process.execPath}" "${stub}"`, TETHER_NO_TRAY: '1' })
    own.app = launched.app
    const { app, page, errors } = launched
    // Nothing of this run reaches the machine's clipboard, browser or file manager.
    await app.evaluate(({ ipcMain, clipboard, shell }) => {
      ipcMain.removeAllListeners('clipboard:write')
      ipcMain.on('clipboard:write', () => {})
      ipcMain.removeHandler('clipboard:read')
      ipcMain.handle('clipboard:read', () => '')
      Object.assign(clipboard, { writeText: () => {}, readText: () => '', write: () => {}, writeHTML: () => {}, writeRTF: () => {}, writeImage: () => {}, writeBookmark: () => {}, writeBuffer: () => {}, clear: () => {} })
      Object.assign(shell, { openExternal: async () => {}, openPath: async () => '', showItemInFolder: () => {}, beep: () => {} })
    })
    await app.evaluate(({ BrowserWindow }) => {
      // A hidden window can owe no frame for seconds, so input and screenshots wait; invalidate forces a repaint.
      const timer = setInterval(() => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.invalidate() }, 250)
      timer.unref()
    })
    await own.claimDaemon(page)
    page.setDefaultTimeout(6_000)
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function', undefined, { timeout: 20_000 })

    // ---- the tools of the scenes ----
    const check = (ok: boolean, what: string): void => { if (!ok) { failures.push(what); console.log(`FAIL ${what}`) } }
    const same = (got: string | number | boolean | undefined, want: string | number | boolean, what: string): void => check(got === want, `${what}: got ${String(got)}, want ${String(want)}`)
    const until = async (fn: () => Promise<boolean>, what: string, ms = 6_000): Promise<void> => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await fn().catch(() => false)) return
      throw new Error(`timed out (${ms} ms) waiting for ${what}`)
    }
    const size = async (w: number): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, ww) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww, 900) }, w)
      await sleep(500)
    }
    const setTheme = async (t: 'dark' | 'light'): Promise<void> => {
      await page.evaluate(x => window.tether.setTheme(x), t)
      await page.waitForFunction(x => document.documentElement.dataset.theme === x, t)
      await sleep(300)
    }
    const panelIds = (): Promise<string[]> => page.evaluate(() => window.__tether.panelIds() as string[])
    const titleOf = (n: number): string => SEEDS.find(s => s.number === n)!.title
    const paneOf = (n: number): Locator => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: titleOf(n) }) }).first()
    /** Opens over 6 s of the scene being run: they fail it once it is over, so its photos are still taken. */
    const late: string[] = []
    /** What the screen holds of an issue while its block is not drawn yet. */
    const shown = (n: number): Promise<string> => page.evaluate(([p, title]) => {
      const titled = [...document.querySelectorAll('.is-pane')].filter((e: any) => e.querySelector('.is-t')?.textContent.includes(title))
      const own = document.querySelector(`.pane-shell[data-pane="${p}"] .is-pane`)
      const e: any = titled[0] ?? own
      return JSON.stringify({
        panel: window.__tether.panelIds().includes(p), active: window.__tether.currentPane() === p,
        titled: titled.length, own: own !== null, firstIsOwn: e === own, class: e?.className,
        visible: e ? e.checkVisibility({ visibilityProperty: true }) : false, text: e?.textContent.replace(/\s+/g, ' ').slice(0, 120),
      })
    }, [`issue:${id(n)}`, titleOf(n)] as const)
    const open = async (n: number): Promise<Locator> => {
      const t0 = Date.now()
      await follow(app, `tether://issue/${id(n)}`)
      await until(async () => (await panelIds()).includes(`issue:${id(n)}`), `#${n} to open`, 20_000)
      await page.evaluate(p => window.__tether.activatePanel(p), `issue:${id(n)}`)
      const pane = paneOf(n)
      let over = false, ms = 0
      const drawn = pane.locator('.is-hb').first().waitFor({ timeout: 20_000 }).finally(() => { over = true; ms = Date.now() - t0 })
      drawn.catch(() => {})
      while (!over && Date.now() - t0 < 1_500) await sleep(50)
      for (let last = ''; !over; await sleep(500)) {
        const now = await shown(n)
        if (now === last || over) continue
        last = now
        const at = Date.now()
        const answer = await ask(page, 'issues', 'read', { issue: id(n) }).then(() => 'answered', e => `refused (${String(e).split('\n')[0]})`)
        console.log(`  open #${n} at ${at - t0} ms: ${now}; daemon read ${answer} in ${Date.now() - at} ms`)
      }
      await drawn.catch((e: unknown) => { console.log(`open #${n}: not drawn after ${ms} ms`); throw e })
      console.log(`open #${n}: ${ms} ms`)
      if (ms > 6_000) late.push(`#${n} took ${ms} ms to draw`)
      return pane
    }
    /** The block's lines, by name. */
    const lines = async (pane: Locator): Promise<Record<string, string>> => {
      const dt = await pane.locator('.is-hb dt').allInnerTexts(), dd = await pane.locator('.is-hb dd').allInnerTexts()
      return Object.fromEntries(dt.map((t, i) => [t, (dd[i] ?? '').replace(/\s+/g, ' ').trim()]))
    }
    const summary = async (n: number): Promise<any> => (await ask<any>(page, 'issues', 'read', { issue: id(n) })).summary
    const heldStep = async (n: number): Promise<any> => (await ask<any>(page, 'issues', 'read', { issue: id(n) })).plan.find((p: any) => p.hold)
    const menu = page.locator('#ctx-menu')
    const rowIds = async (): Promise<string[]> => { await menu.waitFor(); return page.locator('#ctx-menu li[data-row-id]').evaluateAll((l: any[]) => l.map(e => e.dataset.rowId as string)) }
    const press = (row: string): Promise<void> => page.locator(`#ctx-menu li[data-row-id="${row}"]`).first().click()
    const reset = async (): Promise<void> => {
      if (await menu.isVisible()) await page.keyboard.press('Escape')
      for (const p of await panelIds()) if (p.startsWith('issue:')) await page.evaluate(x => window.__tether.closePanel(x), p)
      await page.mouse.move(2, 2)
    }
    const scene = async (name: string, run: () => Promise<void>, limit = STEP_MS): Promise<void> => {
      const t0 = Date.now()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([run(), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`scene over ${limit} ms`)), limit) })])
      } catch (e) {
        check(false, `${name}: stopped: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 3).join(' / ')}`)
      } finally {
        clearTimeout(timer)
        for (const slow of late.splice(0)) check(false, `${name}: ${slow}`)
        await reset().catch(e => console.log(`reset after ${name}: ${String(e).split('\n')[0]}`))
        console.log(`${name}: ${Date.now() - t0} ms`)
      }
    }
    const crop = async (pg: Page, path: string, part: Locator): Promise<void> => {
      await page.mouse.move(2, 2)
      await sleep(250)
      // The capture's limits are its own: a hidden window may owe its frame for 25 s; the opening of the issue has its own limit.
      const b = (await part.boundingBox({ timeout: 40_000 }))!
      const take = (): Promise<unknown> => pg.screenshot({ path, clip: { x: Math.floor(b.x), y: Math.floor(b.y), width: Math.ceil(b.width), height: Math.ceil(b.height) }, timeout: 40_000 })
      // A hidden offscreen window may owe no frame to the capture: ask it to paint again and take it once more.
      await take().catch(async () => {
        await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.invalidate() })
        await take()
      })
    }

    await size(1366)
    // Two of the owners are here, so their name is a way to their tab; the others are known by name only.
    const desk = await page.evaluate(() => window.__tether.activeDesk() as string)
    for (const [name, numbers] of [['Compasso', [57, 66]], ['Faísca', [61, 62]]] as const) {
      const made = await page.evaluate(([d, n, cwd]) => window.__tether.createSlotOn({ deskId: d, kind: 'soul', cwd, profileId: 'p1', name: n, front: true }), [desk, name, work] as const) as { paneId?: string; error?: string }
      if (!made.paneId) throw new Error(`the stand-in ${name} was not created: ${made.error}`)
      await page.waitForFunction(s => window.__tether.panelIds().includes(s), made.paneId, { timeout: 30_000 })
      for (const n of numbers) await ask(page, 'issues', 'set', { issue: id(n), owner: made.paneId })
    }

    // ================= photos first: the scenes after them change the issues =================
    for (const theme of ['dark', 'light'] as const) {
      await scene(`photos ${theme}`, async () => {
        await setTheme(theme)
        for (const width of [1366, 600]) {
          await size(width)
          for (const [n, what] of [[57, 'question'], [61, 'issue'], [73, 'machine'], [66, 'no-reason'], [62, 'late']] as const) await crop(page, `${SHOTS}/${width}-${theme}-${what}.png`, await open(n))
        }
        await size(1366)
        const pane = await open(61)
        await pane.locator('.is-hb [data-hb="due"]').click()
        await menu.waitFor()
        await sleep(250)
        await page.screenshot({ path: `${SHOTS}/1366-${theme}-deadline-menu.png` })
      }, 240_000)
      await size(1366)
    }

    // ================= 1. the four kinds =================
    await scene('1 kinds', async () => {
      for (const [n, turn, until, mark] of [
        [57, 'espera você', 'você responder', 'espera a sua resposta'], [61, 'espera a #64', 'a #64 fechar', 'espera a #64'],
        [73, 'espera a máquina', 'houver 9000 GB livres', 'espera a máquina'], [66, 'espera Compasso', 'Compasso responder ao tether', 'sem motivo escrito'],
      ] as const) {
        const pane = await open(n)
        same(await pane.locator('.is-imp').innerText(), 'impedida', `#${n}: the state`)
        same((await pane.locator('.is-turn').innerText()).trim(), turn, `#${n}: the turn`)
        same(await pane.locator('.is-sec').first().getAttribute('data-sec') ?? '', 'hold', `#${n}: the section is the first`)
        const l = await lines(pane)
        check((l['Destrava quando'] ?? l['Resolve-se quando'] ?? '').startsWith(until), `#${n}: until: ${JSON.stringify(l)}`)
        same('Rever até' in l, true, `#${n}: the deadline's line`)
        if (n === 66) check(l['Rever até']!.endsWith('Nessa hora o tether pergunta a Compasso o que houve.'), `#${n}: the hour to ask: ${JSON.stringify(l)}`)
        same((await pane.locator('.pa-see').innerText()).trim(), mark, `#${n}: the step's words`)
      }
      const pane = await open(57)
      same(await pane.locator('.is-it[data-k="question"]').count(), 1, 'the question is on the screen once')
      same(await pane.locator('.is-hb .is-it[data-k="question"]').count(), 1, 'and it is in the block')
      const wide = await pane.evaluate((e: any) => e.scrollWidth - e.clientWidth)
      check(wide <= 0, `nothing runs past the side: ${wide} px`)
    })

    // ================= 2. the ways =================
    await scene('2 ways', async () => {
      const pane = await open(61)
      await pane.locator('.pa-see').click()
      await until(async () => pane.locator('.is-hb').evaluate((e: any) => e === document.activeElement), 'the keyboard on the block')
      await pane.locator('.is-hb [data-go]').click()
      await until(async () => pane.locator('.pa-see').evaluate((e: any) => e.closest('[data-key]').contains(document.activeElement)), 'the keyboard on the step')
      await pane.locator('.is-hb [data-hb="issue"]').click()
      await until(async () => (await panelIds()).includes(`issue:${id(64)}`), 'the awaited issue to open')
    })

    // ================= 3. the deadline passed =================
    await scene('3 deadline passed', async () => {
      const pane = await open(62)
      const said = (await pane.locator('.is-late').innerText()).replace(/\s+/g, ' ')
      // Before the call goes out, the neutral words; after it, what the tether did.
      check(/^O prazo venceu (hoje|ontem) às \d\d:\d\d(, e o impedimento ainda não foi revisto\.|\. O tether acordou Faísca para rever, e ainda não houve resposta\.) Falar com Faísca$/.test(said.trim()), `the notice: ${said}`)
      check(/^venceu (hoje|ontem), \d\d:\d\d/.test((await lines(pane))['Rever até'] ?? ''), 'the line says it passed')
      same(await pane.locator('.is-turn').getAttribute('data-turn') ?? '', 'alarm', 'the turn has the clock')
      same(await (await open(61)).locator('.is-late').count(), 0, 'the one on time has no notice')
    })

    // ================= 4. the menu of the deadline =================
    await scene('4 deadline menu', async () => {
      const pane = await open(61)
      const due = pane.locator('.is-hb [data-hb="due"]')
      await due.click()
      const rows = (await rowIds()).filter(r => r.startsWith('issues.due-'))
      check(rows.includes('issues.due-tomorrow') && rows.at(-1) === 'issues.due-pick', `the rows: ${rows.join(' ')}`)
      const before = (await heldStep(61)).hold
      await press('issues.due-hour')
      await until(async () => (await heldStep(61)).hold.review !== before.review, 'the daemon to take her deadline')
      const after = (await heldStep(61)).hold
      same(after.reason === before.reason && after.at === before.at && after.plan === before.plan, true, 'only the deadline changed')
      await due.click()
      await press('issues.due-pick')
      const field = pane.locator('.is-hb input')
      await until(async () => field.evaluate((e: any) => e === document.activeElement), 'the keyboard in the field')
      await field.fill('2020-01-01T10:00')
      await page.keyboard.press('Enter')
      same(await pane.locator('.is-hb .is-ne').innerText(), 'Escolha um dia e uma hora que ainda não passaram', 'a past moment is refused in words')
      await page.keyboard.press('Escape')
      await until(async () => (await field.count()) === 0, 'Esc to give it up')
      same(await due.evaluate((e: any) => e === document.activeElement), true, 'and the keyboard is back on the button')
    })

    // ================= 5. the answer =================
    await scene('5 answer', async () => {
      const pane = await open(57)
      const q = pane.locator('.is-hb .is-it[data-k="question"]')
      await q.hover()
      await q.locator('[data-act="resolve"]').first().click()
      await pane.locator('.is-hb .is-in').waitFor()
      await page.keyboard.type('Espera eu fechar')
      await page.keyboard.press('Enter')
      await until(async () => (await pane.locator('.is-turn').innerText()).trim() === 'espera Compasso', 'the turn to be the owner\'s')
      same(await pane.locator('.is-imp').innerText(), 'impedida', 'still impeded')
      check((await q.innerText()).includes('Espera eu fechar'), 'her answer is in the block')
      same((await summary(57)).stage, 'impeded', 'the record too')
      for (const theme of ['dark', 'light'] as const) { await setTheme(theme); await crop(page, `${SHOTS}/1366-${theme}-answered.png`, pane) }
      await q.locator('[data-act="undo"]').click()
      await until(async () => (await pane.locator('.is-turn').innerText()).trim() === 'espera você', '"Desfazer" to give the question back')
    })

    // ================= 6. back to planning =================
    await scene('6 back to planning', async () => {
      const pane = await open(73)
      await pane.locator('.ab-more').first().click()
      check((await rowIds()).includes('issues.replan'), 'the ⋯ menu has it')
      await press('issues.replan')
      await until(async () => (await summary(73)).stage === 'planning', 'the issue to be planning')
      await until(async () => (await pane.locator('.is-hb').count()) === 0, 'the section to go')
    })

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
