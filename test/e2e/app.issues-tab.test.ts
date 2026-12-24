// E2E of the issue's tab in the REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM). The home holds two issues
// written the way the daemon writes them: a full one with the content of the concept's scene 3 and a small one with the content of
// scene 11 (plus a todo note with the same content). What is proven here is what only the app can show:
//   1. the link tether://issue/<id>?item=<item> through the app's real door (`second-instance`) opens the tab with the item in view,
//      even when the item sits in a folded milestone;
//   2. real clicks and typing: answer a question, approve a delivery, return another with a note; the daemon's files say so;
//   3. a change from outside (a request, not the tab's own act) while a field has half-written text keeps text, focus and scroll;
//   4. the small issue's body is no taller than the todo's content and has at most 12 elements per item;
//   5. no error in the console.
// Captures (never in the repo): ISSUE_TAB_SHOTS_DIR, default C:/atrium/.tmp/issue-real-shots.
// Run alone: node --test test/e2e/app.issues-tab.test.ts   (one E2E at a time: the build is remade; ISSUE_TAB_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { stringifyFrontmatter } from '../../app/shared/records/frontmatter.ts'
import { addDeliverables, approve, askQuestion, deliver, passCheck, resolveQuestion, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { issueFrontMatter, type ItemsDoc } from '../../extensions/issues/schema.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { Scene, PERSON } from '../unit/issues-screen-fixture.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { panelIds(): string[]; openNote(path: string): Promise<void>; connection(): { pid: number } | undefined; ext: { issues: { issue(id: string): { rows: string[]; light: boolean } | undefined } } }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.ISSUE_TAB_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const FULL = 'i_fullaaa'
const SMALL = 'i_smallbb'

// ---- the two issues, as the daemon would hold them (made by the daemon's own rules) -------------------------------------------------

const OUTLINE = [
  'Barra lateral com os tipos',
  '  x Sete tipos com ícone e nome',
  '  x Clicar no tipo escreve o prefixo',
  '  ! Trilho de ícones na guia estreita | espera a sua resposta sobre a guia estreita',
  'Paleta com prefixos',
  '  Digitar > / @ marca o tipo na barra',
  '  Lista única para barra e paleta',
  '  Teclado',
  '    Setas e Enter',
  '    Esc volta ao campo',
  'Sugestões pelo uso',
  '  > Contar o que você mais abre',
  '  Três sugestões no alto',
].join('\n')

interface Seeded { id: string; scene: Scene; ids: Record<string, string> }

const idOf = (doc: ItemsDoc, text: string): string => {
  const all = [...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables]
  const it = all.find(i => i.text === text)
  if (!it) throw new Error(`no item "${text}"`)
  return it.id
}

function fullIssue(): Seeded {
  const sc = new Scene(OUTLINE, { owner: { id: 'a1', name: 'god' } })
  const act = (run: Parameters<Scene['act']>[0], by = undefined as undefined | typeof PERSON): void => { sc.act(run, by) }
  const ask = (q: Parameters<typeof askQuestion>[1]): void => act((d, s) => askQuestion(d, q, s))
  ask({
    question: 'Na guia estreita: barra inteira ou só ícones?', why: 'A barra com nomes come 160 px. Na mesa de três colunas sobra pouco para a lista.',
    detail: 'Medi a guia estreita com 180 px: com a barra inteira sobram uns 200 px para a lista e os nomes de arquivo cortam. Com ícones sobram 320.',
    suggestion: 'Eu iria de ícones, com o prefixo embaixo de cada um.', options: ['Só ícones, com prefixo', 'Barra inteira'],
  })
  ask({ question: 'O “Hoje” continua no alto da lista?', why: 'Com a barra lateral, ele pode virar um tipo entre os outros.', suggestion: 'Deixaria no alto: é o que você mais abre.', options: ['Fica no alto', 'Vira um tipo'] })
  for (const [q, a] of [['Qual letra abre um agente?', '@'], ['Enter abre aqui ou ao lado?', 'aqui; Shift+Enter ao lado'], ['Mostrar os atalhos sempre?', 'só no tipo marcado']] as const) {
    ask({ question: q })
    act((d, s) => resolveQuestion(d, { item: idOf(d, q), answer: a }, s), PERSON)
  }
  const paleta = idOf(sc.items, 'Paleta com prefixos'), sugestoes = idOf(sc.items, 'Sugestões pelo uso')
  act((d, s) => addDeliverables(d, [
    { text: 'Barra lateral com os sete tipos', passlist: ['Ctrl+T numa guia larga. Clique em cada tipo: a lista muda e o prefixo aparece no campo.'] },
    { text: 'Prefixo no campo, ao clicar no tipo', passlist: ['Ctrl+T, clique em “nota” e olhe o campo.'] },
    { text: 'Estudo com as três propostas', passlist: ['O estudo mostra as três lado a lado'] },
    { text: 'Atalhos no tipo marcado', passlist: ['Ctrl+T e marque um tipo: o atalho aparece só nele.'] },
    { text: 'Paleta que abre qualquer coisa pelo prefixo', passlist: ['Ctrl+T, digite > e o começo de um nome. Enter abre.'], milestone: paleta },
    { text: 'Três sugestões no alto, pelo que você mais abre', passlist: ['Ctrl+T sem digitar nada: as três primeiras são suas.'], milestone: sugestoes },
  ], s))
  for (const t of ['Barra lateral com os sete tipos', 'Prefixo no campo, ao clicar no tipo', 'Estudo com as três propostas', 'Atalhos no tipo marcado']) {
    for (const c of sc.items.deliverables.find(d => d.text === t)!.passlist) act((d, s) => passCheck(d, { check: c.id }, s))
    act((d, s) => deliver(d, { item: idOf(d, t) }, s))
  }
  act((d, s) => approve(d, { items: [idOf(d, 'Estudo com as três propostas')] }, s, 'user'), PERSON)
  act((d, s) => returnDeliverable(d, { item: idOf(d, 'Atalhos no tipo marcado'), note: 'O atalho some quando a guia fica estreita.' }, s, 'user'), PERSON)
  // `yours`: through the daemon's own `item add` it is the same shape; written here as the rules leave it.
  const stamp = sc.stamp(PERSON)
  const yours = [
    { id: 'y90', text: 'Reiniciar o tether para pegar a barra nova', done: false },
    { id: 'y91', text: 'Mostrar a paleta para a equipe na quinta', why: 'Leve a barra aberta, para mostrar o trilho.', done: false },
  ].map(y => ({ ...y, at: stamp.at, by: stamp.by, byName: stamp.byName, updated: stamp.at }))
  sc.items = { ...sc.items, yours, next: Math.max(sc.items.next, 92) }
  const ids = {
    q1: idOf(sc.items, 'Na guia estreita: barra inteira ou só ícones?'), q2: idOf(sc.items, 'O “Hoje” continua no alto da lista?'),
    approveMe: idOf(sc.items, 'Barra lateral com os sete tipos'), returnMe: idOf(sc.items, 'Prefixo no campo, ao clicar no tipo'),
    deep: idOf(sc.items, 'Setas e Enter'), y1: 'y90',
  }
  return { id: FULL, scene: sc, ids }
}

function smallIssue(): Seeded {
  const sc = new Scene(['Desenhar os dois', 'Trocar na barra lateral', 'Trocar no menu'].map((t, n) => `${['x', '>', '.'][n]} ${t}`).join('\n'), { owner: { id: 'a2', name: 'knot' } })
  sc.act((d, s) => askQuestion(d, { question: 'Prancheta com linhas ou lisa?', suggestion: 'Com linhas: a lisa parece “colar”.', options: ['Com linhas', 'Lisa'] }, s))
  sc.act((d, s) => addDeliverables(d, [{ text: 'Ícone novo na barra e no menu' }], s))
  return { id: SMALL, scene: sc, ids: { q1: idOf(sc.items, 'Prancheta com linhas ou lisa?') } }
}

function writeIssue(home: string, s: Seeded, number: number, title: string, tags: string[], description: string): void {
  const issue = { ...s.scene.issue, id: s.id, number, title, tags, ...(s.scene.issue.owner ? {} : {}) }
  const dir = join(home, 'issues', s.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'items.json'), `${JSON.stringify(s.scene.items, null, 1)}\n`)
  writeFileSync(join(dir, 'ISSUE.md'), stringifyFrontmatter(issueFrontMatter(issue), description, Object.keys(issue.extra ?? {})))
}

const TODO = [
  '# Todo: trocar o ícone da prancheta', '', '## Preciso de você', '', '1. Prancheta com linhas ou lisa? Com linhas: a lisa parece “colar”.', '',
  '## Entrega', '', '- Ícone novo na barra e no menu. Olhe a barra lateral e o menu ⋯.', '', '## Plano', '',
  '- [x] Desenhar os dois', '- [ ] Trocar na barra lateral', '- [ ] Trocar no menu', '',
].join('\n')

const DESCRIPTION = [
  'A nova guia abre com uma **barra lateral** de tipos e uma paleta que lê o mesmo conjunto.', '', '- A barra e a paleta leem a mesma lista.', '- Nada de janela separada: abre dentro da guia.', '',
].join('\n')

// ---- the app --------------------------------------------------------------------------------------------------------------------

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}

test('issues tab in the real app: link, acts, a change from outside, the small issue, captures', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const full = fullIssue(), small = smallIssue()
  writeIssue(home, full, 1, 'Seletor de nova guia', ['tether', 'guias'], DESCRIPTION)
  writeIssue(home, small, 2, 'Trocar o ícone da prancheta', [], '')
  const notes = join(home, 'notas')
  mkdirSync(notes)
  const todoPath = join(notes, 'todo-icone.md')
  writeFileSync(todoPath, TODO)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function')

    const F = full.ids as Record<'q1' | 'q2' | 'approveMe' | 'returnMe' | 'deep' | 'y1', string>
    const itemsOf = (id: string): ItemsDoc => JSON.parse(readFileSync(join(home, 'issues', id, 'items.json'), 'utf8'))
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const size = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(350)
    }
    const paneW = (): Promise<number> => page.evaluate(() => (document.querySelector('.is-pane') as { clientWidth: number } | null)?.clientWidth ?? 0)
    /** The window width that gives the tab about `want` px (the chrome around it is measured, not guessed). */
    const sizeTo = async (want: number, h = 1000): Promise<number> => {
      await size(want + 60, h)
      const got = await paneW()
      if (Math.abs(got - want) > 12) await size(want + 60 + (want - got), h)
      return paneW()
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => (window as any).tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    const shot = async (name: string): Promise<void> => { await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }
    const shots = async (name: string, size?: string): Promise<void> => {
      for (const scheme of ['dark', 'light'] as const) { await setTheme(scheme); await shot(size ? `${name}-${scheme}-${size}` : `${name}-${scheme}`) }
    }
    /**
     * What says an act was taken is the tab (the daemon answers before the row changes), not the file: polling items.json while the daemon
     * renames its temp file over it makes Windows refuse that rename (EPERM) and the act comes back as a refusal. So the wait is on the
     * row, with the refusal's words if one came, and the file is read once, after.
     */
    const taken = async (what: string, id: string, st: string | undefined): Promise<void> => {
      try {
        await page.waitForFunction(([i, s]) => {
          const r = document.querySelector(`.is-pane .is-it[data-id="${i}"]`)
          return s === undefined ? r === null : r?.getAttribute('data-st') === s
        }, [id, st] as const)
      } catch (e) {
        const said = await page.evaluate(i => document.querySelector(`.is-pane .is-it[data-id="${i}"] .is-ne-t`)?.textContent ?? '', id)
        throw new Error(`${what}: the row did not change${said ? ` (it says: ${said})` : ''}`, { cause: e })
      }
    }
    const row = (id: string): ReturnType<Page['locator']> => page.locator(`.is-pane .is-it[data-id="${id}"]`)
    const openIssue = async (id: string, item?: string): Promise<void> => {
      await follow(`tether://issue/${id}${item ? `?item=${item}` : ''}`)
      await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id)
      await page.waitForFunction(i => (window.__tether.ext.issues.issue(i)?.rows.length ?? 0) > 0, id)
    }

    // ---- 1. the link: the item arrives in view, folded milestone or not ----
    await size(1366, 1000)
    await openIssue(FULL, F.deep)
    const inView = (): Promise<string> => page.evaluate(id => {
      const el = document.querySelector(`.is-pane [data-id="${id}"], .is-pane [data-key="${id}"]`)
      const r = el?.getBoundingClientRect(), p = document.querySelector('.is-pane')?.getBoundingClientRect()
      return JSON.stringify({ found: !!el, r: r && [r.top, r.bottom, r.height], p: p && [p.top, p.bottom], ok: !!r && !!p && r.height > 0 && r.top >= p.top - 1 && r.bottom <= p.bottom + 1 })
    }, F.deep)
    for (let i = 0; i < 60 && !(await inView()).includes('"ok":true'); i++) await sleep(250)
    assert.ok((await inView()).includes('"ok":true'), `the item arrived in view ${await inView()}`)
    assert.ok((await row(F.q1).innerText()).includes('A barra com nomes come 160 px'), 'a question shows its why')
    // ---- captures of the full issue, wide and narrow ----
    await page.evaluate(() => { document.querySelector('.is-pane')!.scrollTop = 0 })
    const wide = await sizeTo(1200)
    console.log('wide pane', wide)
    await shots('full', 'wide')
    const narrow = await sizeTo(380)
    console.log('narrow pane', narrow)
    await shots('full', 'narrow')

    // The link of an item that does not exist opens the issue and nothing else (no error).
    await follow(`tether://issue/${FULL}?item=p999`)
    await sleep(300)
    assert.equal(await page.locator('.is-pane').count(), 1, 'one tab for the issue, however many links')
    assert.equal(await page.locator('.is-miss:visible').count(), 1, 'the link of an item that is not here says so')

    // ---- 2. the acts, by real clicks and typing ----
    await sizeTo(1200, 900)
    await setTheme('dark')
    // The waiting items come first in the page.
    const first = await page.evaluate(([q, p]) => {
      const a = document.querySelector(`.is-pane [data-id="${q}"]`)!, b = document.querySelector(`.is-pane [data-id="${p}"], .is-pane [data-key="${p}"]`)
      return !b || !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    }, [F.q1, F.deep])
    assert.ok(first, 'what waits for the person is before the plan')
    await row(F.q1).getByRole('button', { name: 'Resolver' }).click()
    const field = row(F.q1).locator('.is-in')
    await field.waitFor()
    await page.evaluate(id => document.querySelector(`.is-pane .is-it[data-id="${id}"]`)?.scrollIntoView({ block: 'center' }), F.q1)
    assert.equal(await page.locator('.is-miss:visible').count(), 0, 'the line that says an item is not here leaves with the person\'s next act')
    await field.fill('Só ícones, com prefixo, e o nome no tooltip')
    assert.deepEqual(await row(F.q1).locator('.is-chip').evaluateAll(cs => cs.map(c => c.getAttribute('aria-pressed'))), ['false', 'false'], 'typed another answer: no chip is selected')
    await page.mouse.move(1, 1)
    await shot('answering-dark-wide')
    await row(F.q1).getByRole('button', { name: 'Marcar como resolvida' }).click()
    await taken('question resolved', F.q1, undefined)
    assert.equal(itemsOf(FULL).questions.find(q => q.id === F.q1)?.state, 'resolved', 'question resolved in the daemon')
    const q1 = itemsOf(FULL).questions.find(q => q.id === F.q1)!
    assert.equal(q1.answer, 'Só ícones, com prefixo, e o nome no tooltip')
    assert.equal(q1.resolvedBy, 'user')

    await row(F.approveMe).getByRole('button', { name: 'Aprovar' }).click()
    // An approved deliverable goes to a group that is always folded, so its row leaves the page (data-st="approved" lasts a few ms, often in no
    // frame). What stays is the row gone and the folded line counting it (one was approved already in the fixture).
    await taken('deliverable approved', F.approveMe, undefined)
    await page.waitForFunction(() => document.querySelector('.is-pane [data-fold="g:deliv.approved"] .is-fl-l')?.textContent === '2 aprovadas')
    assert.equal(itemsOf(FULL).deliverables.find(d => d.id === F.approveMe)?.state, 'approved', 'deliverable approved in the daemon')

    await row(F.returnMe).getByRole('button', { name: 'Devolver' }).click()
    const note = row(F.returnMe).locator('.is-in')
    await note.waitFor()
    await note.fill('Falta o prefixo aparecer também ao usar o teclado.')
    await row(F.returnMe).getByRole('button', { name: 'Devolver' }).last().click()
    await taken('deliverable returned', F.returnMe, 'returned')
    assert.equal(itemsOf(FULL).deliverables.find(d => d.id === F.returnMe)?.state, 'returned', 'deliverable returned in the daemon')
    const ret = itemsOf(FULL).deliverables.find(d => d.id === F.returnMe)!
    assert.equal(ret.note, 'Falta o prefixo aparecer também ao usar o teclado.')
    assert.ok(itemsOf(FULL).plan.some(p => p.redo === F.returnMe), 'the return put a "Refazer" item in the plan')

    // ---- 3. a change from outside while a field has half-written text ----
    await sizeTo(700, 640)
    await row(F.q2).getByRole('button', { name: 'Resolver' }).click()
    const half = row(F.q2).locator('.is-in')
    await half.waitFor()
    await half.fill('Deixo no alto, mas')
    await half.focus()
    await page.evaluate(() => { const p = document.querySelector('.is-pane')!; p.scrollTop = Math.min(160, p.scrollHeight - p.clientHeight) })
    const before = await page.evaluate(() => ({ top: document.querySelector('.is-pane')!.scrollTop, max: document.querySelector('.is-pane')!.scrollHeight - document.querySelector('.is-pane')!.clientHeight }))
    assert.ok(before.top > 0, `the tab scrolls (${JSON.stringify(before)})`)
    const answer = await page.evaluate(([i, y]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: 'item', args: { issue: i, ids: [y], done: true } }), [FULL, F.y1] as const)
    assert.ok(answer?.t === 'ok' || answer?.result, `the outside change was taken: ${JSON.stringify(answer).slice(0, 300)}`)
    await page.waitForFunction(id => (document.querySelector(`.is-pane .is-it[data-id="${id}"] input[type="checkbox"]`) as { checked?: boolean } | null)?.checked === true, F.y1)
    assert.equal(itemsOf(FULL).yours.find(y => y.id === F.y1)?.done, true, 'the outside change reached the daemon')
    const after = await page.evaluate(id => {
      const f = document.querySelector(`.is-pane .is-it[data-id="${id}"] .is-in`) as { value: string } | null
      return { value: f?.value, focused: document.activeElement === f, top: document.querySelector('.is-pane')!.scrollTop }
    }, F.q2)
    assert.equal(after.value, 'Deixo no alto, mas', 'the half-written text stays')
    assert.equal(after.focused, true, 'the focus stays in the field')
    assert.ok(Math.abs(after.top - before.top) <= 1, `the scroll stays (${before.top} -> ${after.top})`)
    await page.keyboard.press('Escape')

    // ---- 4. the small issue beside the todo ----
    await sizeTo(1200, 900)
    await openIssue(SMALL)
    assert.equal(await page.evaluate(() => window.__tether.ext.issues.issue('i_smallbb')?.light), true, 'the small issue takes the light form')
    assert.equal(await page.locator('.is-pane .is-sh').count(), 0, 'no section heads in the light form')
    await shots('small', 'wide')
    const nodes = await page.evaluate(() => [...document.querySelectorAll('.is-pane .is-it, .is-pane .pa-r')].map(e => e.querySelectorAll('*').length + 1))
    console.log('elements per item (small)', nodes.join(','))
    assert.ok(nodes.length >= 4 && nodes.every(n => n <= 12), `at most 12 elements per item (${nodes.join(',')})`)
    const issueH = await page.evaluate(() => {
      const head = document.querySelector('.is-pane .is-head')!.getBoundingClientRect(), secs = document.querySelector('.is-pane .is-secs')!.getBoundingClientRect()
      return Math.round(secs.bottom - head.top)
    })
    await page.evaluate(p => window.__tether.openNote(p), todoPath)
    await page.waitForSelector('.cm-content')
    await sleep(600)
    const todoH = await page.evaluate(() => Math.round(document.querySelector('.cm-content')!.getBoundingClientRect().height))
    console.log(`small issue body ${issueH}px, todo content ${todoH}px`)
    assert.ok(issueH <= todoH, `the small issue's body (${issueH}px) is no taller than the todo's content (${todoH}px)`)
    // Side by side: the note's tab is dragged to the right edge of the group (dockview splits it there).
    const tab = page.locator('.dv-tab', { hasText: 'todo-icone.md' }).first()
    const tb = (await tab.boundingBox())!
    const gb = (await page.locator('.dv-groupview').first().boundingBox())!
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
    await page.mouse.down()
    await page.mouse.move(tb.x + tb.width / 2 + 20, tb.y + 60, { steps: 6 })
    await page.mouse.move(gb.x + gb.width - 40, gb.y + gb.height / 2, { steps: 12 })
    await sleep(300)
    await page.mouse.up()
    await sleep(500)
    assert.equal(await page.locator('.dv-groupview').count() >= 2, true, 'issue and todo are side by side')
    await page.evaluate(() => document.querySelector('.is-pane')?.scrollTo(0, 0))
    await shots('small-beside-todo')
    await sizeTo(380)
    await page.evaluate(() => (window as any).__tether.activate?.(`issue:i_smallbb`))
    await shots('small', 'narrow')

    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    if (process.env.ISSUE_TAB_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
  }
})
