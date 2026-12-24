// E2E of the "Novo" box (the `+`) with things that already exist (#17): in the REAL app (private home and pipe, hidden window, the
// app's own tetherd, no LLM: a stand-in program plays the agent). In every type:
//   - what creates comes first, under "Novo", highlighted and in sight without scrolling, and Enter creates;
//   - the things that already exist come last, under a title that says so;
//   - Perfis keeps its own groups, and picking a profile opens a new agent.
// Screenshots of each type in NEW_BOX_SHOTS_DIR (default C:/atrium/.tmp/i17-fotos).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.chooser-create-first.test.ts   (BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, launch, OPEN_CUT, Owner, seedIssue, untilTrue } from './boards-kit.ts'

const SHOTS = process.env.NEW_BOX_SHOTS_DIR ?? 'C:/atrium/.tmp/i17-fotos'
const BOX = '#dlg-new'
const CHANNELS = 18

/** The list as shown: `# title` for a heading, the row's id otherwise, ` *` on the highlighted one. */
const listOf = (page: Page): Promise<string[]> => page.locator(`${BOX} .ch-list`).evaluate((list: any) =>
  [...list.querySelectorAll('.ch-sep, .ch-item')].map((e: any) => (e.classList.contains('ch-sep') ? `# ${e.textContent.trim()}` : `${e.dataset.id}${e.classList.contains('hl') ? ' *' : ''}`)))

/** Opens the box by the toolbar's `+` and picks a type by its prefix; waits for `row` to be listed. */
async function openBox(page: Page, prefix: string, row: string): Promise<void> {
  await page.click('#btn-new')
  await page.waitForSelector(`${BOX}[open]`)
  await page.locator(`${BOX} .ch-q`).focus()
  await page.keyboard.type(prefix)
  await page.locator(`${BOX} .ch-item[data-id="${row}"]`).waitFor({ state: 'attached', timeout: 20_000 })
}

async function closeBox(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator(`${BOX}[open]`).count()) > 0; i++) await page.keyboard.press('Escape')
  await page.locator(`${BOX}[open]`).waitFor({ state: 'detached' })
}

/** The list was not scrolled and each of these elements is whole inside its visible part. */
async function inSight(page: Page, selectors: string[]): Promise<void> {
  const list = page.locator(`${BOX} .ch-list`)
  assert.equal(await list.evaluate((e: any) => e.scrollTop), 0, 'the list is not scrolled')
  const frame = (await list.boundingBox())!
  for (const s of selectors) {
    const b = (await page.locator(`${BOX} ${s}`).first().boundingBox())!
    assert.ok(b.y >= frame.y - 1 && b.y + b.height <= frame.y + frame.height + 1, `${s} is in sight without scrolling`)
  }
}

async function shot(page: Page, name: string): Promise<void> {
  await page.mouse.move(2, 2)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

const panels = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__tether.panelIds())
async function newPanel(page: Page, before: string[]): Promise<string> {
  await page.waitForFunction(b => (window as any).__tether.panelIds().some((p: string) => !b.includes(p)), before, { timeout: 30_000 })
  return (await panels(page)).find(p => !before.includes(p))!
}

test('new box: every type creates first and lists what exists last; a profile opens a new agent', { timeout: 900_000 }, async () => {
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-new-box-work-'))
  const stub = join(work, 'agent-stub.mjs')
  writeFileSync(stub, 'setInterval(() => {}, 1000)\n')
  writeFileSync(join(work, 'planta.md'), '# Planta\n')
  writeFileSync(join(work, 'medidas.txt'), '3 x 4\n')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues', 'boards', 'soul'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'p1', name: 'Kai', agent: 'soul', args: [] }] }))
  const issues = [seedIssue(home, 1, 'Trocar o telhado', 'doing'), seedIssue(home, 2, 'Pintar a sala', 'planning'), seedIssue(home, 3, 'Consertar o portão', 'doing')]
  const owner = new Owner()
  try {
    const { app, page, errors } = await launch(home, uniquePipe(home), { TETHER_SOUL_CMD: `"${process.execPath}" "${stub}"` })
    owner.app = app
    await owner.claimDaemon(page)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800))
    await page.waitForFunction(() => (window as any).__tether.profiles().length >= 1)

    // ---- Canais: 18 of them, creating stays in sight ----
    for (let i = 1; i <= CHANNELS; i++) await ask(page, 'channels', 'create', { name: `obra-${String(i).padStart(2, '0')}` })
    await openBox(page, '#', 'src:channel:new')
    await untilTrue('every channel listed', async () => (await listOf(page)).filter(l => /^src:channel:(?!new)/.test(l)).length === CHANNELS)
    let list = await listOf(page)
    assert.deepEqual(list.slice(0, 4), ['# Novo', 'src:channel:new *', 'src:channel:new-broadcast', '# Canais que já existem'])
    assert.equal(list.length, 4 + CHANNELS, 'nothing after the existing channels')
    assert.ok(await page.locator(`${BOX} .ch-list`).evaluate((e: any) => e.scrollHeight > e.clientHeight), 'there are more channels than fit')
    await inSight(page, ['.ch-item[data-id="src:channel:new"]', '.ch-item[data-id="src:channel:new-broadcast"]', '.ch-sep >> nth=1'])
    assert.equal(await page.locator(`${BOX} .btn.primary.go .go-l`).innerText(), 'Criar')
    await shot(page, '01-canais-criar-a-vista')
    await page.keyboard.press('Enter')
    const dialog = page.locator('dialog.picker[open]')
    await dialog.waitFor()
    assert.match(await dialog.innerText(), /Criar canal/)
    await shot(page, '02-canais-depois-do-enter')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await closeBox(page)

    // ---- Issues (an extension's type) ----
    await openBox(page, '!', `src:issue:${issues[2]!.id}`)
    list = await listOf(page)
    assert.deepEqual(list.slice(0, 3), ['# Novo', 'src:issue:new *', '# Issues que já existem'])
    assert.deepEqual(list.slice(3).sort(), issues.map(i => `src:issue:${i.id}`).sort())
    await inSight(page, ['.ch-item[data-id="src:issue:new"]'])
    await shot(page, '03-issues')
    await closeBox(page)

    // ---- Quadros (an extension's type) ----
    const boards: string[] = []
    for (const name of ['Obra da casa', 'Pendências', 'Jardim']) boards.push((await ask<{ board: { id: string } }>(page, 'boards', 'create', { name, filter: { mom: [...OPEN_CUT] } })).board.id)
    await openBox(page, '*', `src:board:${boards[2]}`)
    list = await listOf(page)
    assert.deepEqual(list.slice(0, 3), ['# Novo', 'src:board:new *', '# Quadros que já existem'])
    assert.deepEqual(list.slice(3).sort(), boards.map(b => `src:board:${b}`).sort())
    await inSight(page, ['.ch-item[data-id="src:board:new"]'])
    await shot(page, '04-quadros')
    await closeBox(page)

    // ---- Notas: the core lists no existing notes; "Nova nota" first, "Abrir nota…" after it ----
    await openBox(page, '~', 'kind:note-new')
    assert.deepEqual(await listOf(page), ['# Novo', 'kind:note-new *', '# Abrir', 'kind:note-open'])
    await inSight(page, ['.ch-item[data-id="kind:note-new"]'])
    await shot(page, '05-notas')
    await closeBox(page)

    // ---- Navegador: two tabs of hers, born by Enter in the box itself ----
    for (let i = 0; i < 2; i++) {
      const before = await panels(page)
      await openBox(page, '@', 'src:web:blank')
      assert.equal((await listOf(page))[1], 'src:web:blank *')
      await page.keyboard.press('Enter')
      await newPanel(page, before)
      await page.locator(`${BOX}[open]`).waitFor({ state: 'detached' })
    }
    await openBox(page, '@', 'src:web:blank')
    await untilTrue('both tabs listed', async () => (await listOf(page)).filter(l => l.startsWith('src:web:tab:')).length === 2)
    list = await listOf(page)
    assert.deepEqual(list.slice(0, 3), ['# Novo', 'src:web:blank *', '# Guias que já existem'])
    assert.ok(list.slice(3).length === 2 && list.slice(3).every(l => l.startsWith('src:web:tab:')), list.join(', '))
    await inSight(page, ['.ch-item[data-id="src:web:blank"]'])
    await shot(page, '06-navegador')
    await closeBox(page)

    // ---- Arquivos: nothing to create; the picker under "Abrir", the recent files last ----
    for (const f of ['planta.md', 'medidas.txt']) {
      const before = await panels(page)
      await page.evaluate(p => (window as any).__tether.openFile(p), join(work, f))
      await newPanel(page, before)
    }
    await openBox(page, '/', 'src:file:pick')
    await untilTrue('the recent files listed', async () => (await listOf(page)).length >= 5)
    list = await listOf(page)
    assert.deepEqual(list.slice(0, 3), ['# Abrir', 'src:file:pick *', '# Arquivos que já existem'])
    assert.equal(list.length, 5, list.join(', '))
    await shot(page, '07-arquivos')
    await closeBox(page)

    // ---- Telas: nothing to create; the screens under their title ----
    await openBox(page, ':', 'src:screen:settings')
    list = await listOf(page)
    assert.equal(list[0], '# Telas que já existem')
    assert.equal(list[1], 'src:screen:settings *')
    assert.ok(list.slice(1).every(l => l.startsWith('src:screen:')), list.join(', '))
    await shot(page, '08-telas')
    await closeBox(page)

    // ---- Perfis (unchanged): its own groups; picking a profile opens a new agent ----
    await openBox(page, '>', 'p1')
    list = await listOf(page)
    assert.ok(!list.some(l => l === '# Novo' || l.endsWith('que já existem')), list.join(', '))
    await page.click(`${BOX} .ch-item[data-id="p1"]`)
    await page.fill(`${BOX} .ch-path-input`, work)
    await page.click(`${BOX} .ch-q`)
    assert.ok((await listOf(page)).includes('p1 *'))
    await shot(page, '09-perfis')
    const before = await panels(page)
    const slots = (): Promise<{ slotId: string; kind: string }[]> => page.evaluate(() => (window as any).__tether.slots())
    const agents = (await slots()).filter(s => s.kind === 'soul').length
    await page.keyboard.press('Enter')
    const born = await newPanel(page, before)
    await untilTrue('a new agent slot', async () => (await slots()).some(s => s.slotId === born && s.kind === 'soul'))
    assert.equal((await slots()).filter(s => s.kind === 'soul').length, agents + 1, 'one new agent')

    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    await owner.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
  }
  assert.deepEqual(owner.alive(), [], 'no process of ours left')
})
