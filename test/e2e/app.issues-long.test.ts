// E2E of a LONG issue (55 deliveries that wait) in the REAL app: what the person sees stays where it is. Hidden window, private home and pipe,
// the app's own tetherd, no LLM. The position of the rows in the screen is measured before and after each gesture. Proven here, in the issue's
// tab and in the detail of the pad "Issues", each wide and narrow (one issue for each, so every one starts with 55):
//   1. approve, return, answer a question, mark a task, open and fold a part: what is above stays, the next that waits takes the place of the
//      one that left and the keyboard (the last one gives it to the one before);
//   2. several approvals in a row with the keyboard; an agent that rewrites rows above, below and the neighbour, while the person only reads,
//      with the keyboard in the list, and while an approval is on its way; the keyboard taken elsewhere is not pulled back
//      (while she only reads, what the row right above grows pushes the rows below it);
//   3. the list of the pad: issues above leave while she reads; an inline answer gives the keyboard to the next issue that waits;
//   4. nothing over the button of the next delivery, and no balloon under the mouse that rests there.
// The two orders of an act are FORCED, never waited for by luck: a gate in Electron main holds either the daemon's answer (the event is on the
// screen first) or the daemon's events (the answer is first), and lets it go when the other one was seen.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-long.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
// ISSUE_LONG_ONLY=tab-wide,tab-narrow,pad-wide,pad-narrow,list runs only those. Every case is tried; the failures come together at the end.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { addDeliverables, applyItem, askQuestion, deliver, passCheck } from '../../extensions/issues/item-rules.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: any
declare const document: any
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const N = 55
/** A row may land a fraction of a pixel away (the scroll is rounded to the device's pixels). */
const TOLERANCE = 1.5
type Order = 'event first' | 'answer first'
const ORDERS: readonly Order[] = ['event first', 'answer first']
const ICON = 'button.sb-icon[data-pad="issues.list"]'
const ONLY = (process.env.ISSUE_LONG_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean)
const wanted = (name: string): boolean => ONLY.length === 0 || ONLY.includes(name)

interface Long { id: string; title: string; q: string[]; d: string[]; y: string[] }
interface Rows { tops: Record<string, number>; states: Record<string, string>; width: number; height: number; focus: string | undefined }

/** Four issues of 55 deliveries and 24 of one question, by the store's own write path, before the app starts. */
async function seed(home: string): Promise<{ long: Long[]; waiting: string[] }> {
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const store = openIssuesStore({ io: fsIo, home, flushMs: 60_000 })
  await store.ready
  const person = { id: 'user', name: 'Pessoa' }, ana = { id: 'a1', name: 'ana' }
  try {
    const long: Long[] = []
    for (const title of ['Conferir na guia larga', 'Conferir na guia estreita', 'Conferir na prancheta larga', 'Conferir na prancheta estreita']) {
      const { issue } = await store.create({ title, person, owner: ana }, person)
      for (const question of ['Qual planta usar?', 'Quantos andares tem?', 'A garagem entra?']) {
        await store.actOnItems(issue.id, ana, (doc, s) => askQuestion(doc, { question, why: 'Disso depende a medida do corredor.' }, s))
      }
      const texts = Array.from({ length: N }, (_, i) => ({ text: `Entrega ${i + 1} do levantamento`, description: `abra o app, vá ao ponto ${i + 1} e confira que ele continua onde estava depois de reiniciar; documento: C:/obra/projetos/ponto-${i + 1}.md`, passlist: ['O ponto continua no lugar'] }))
      let items = (await store.actOnItems(issue.id, ana, (doc, s) => addDeliverables(doc, texts, s))).doc
      for (const d of items.deliverables) {
        for (const c of d.passlist) await store.actOnItems(issue.id, ana, (doc, s) => passCheck(doc, { check: c.id }, s))
        items = (await store.actOnItems(issue.id, ana, (doc, s) => deliver(doc, { item: d.id }, s))).doc
      }
      for (const text of ['Reiniciar o app', 'Avisar a obra', 'Guardar a planta']) items = (await store.actOnItems(issue.id, person, (doc, s) => applyItem(doc, { add: { section: 'yours', text } }, s))).doc
      long.push({ id: issue.id, title, q: items.questions.map(x => x.id), d: items.deliverables.map(x => x.id), y: items.yours.map(x => x.id) })
    }
    const waiting: string[] = []
    for (let i = 1; i <= 24; i++) {
      const { issue } = await store.create({ title: `Pergunta pendente ${i}`, person, owner: ana }, person)
      await store.actOnItems(issue.id, ana, (doc, s) => askQuestion(doc, { question: 'Qual planta usar?', suggestion: 'a nova' }, s))
      waiting.push(issue.id)
    }
    return { long, waiting }
  } finally { await store.dispose() }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = uniquePipe(home)
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  // An app that did not come up is nobody's: killed here, or it stays in the machine.
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 90_000 })
    return { app, page, errors }
  } catch (e) {
    await killElectron(app, root).catch(() => {})
    throw e
  }
}

/** The gate in Electron main, between the daemon and the window: it can hold the answers of the person's acts, or the issues' events. */
async function installGate(app: ElectronApplication): Promise<void> {
  const ok = await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, (e: unknown, body: any) => unknown> | undefined
    const own = handlers?.get('tether:request')
    const wc = BrowserWindow.getAllWindows()[0]?.webContents as any
    if (!handlers || !own || !wc) return false
    const gate = { hold: 'none', answers: [] as (() => void)[], events: [] as (() => void)[], answered: 0 }
    ;(globalThis as any).__gate = gate
    handlers.set('tether:request', async (e, body) => {
      const r = await own(e, body)
      // Only the person's acts: what the test asks in an agent's place carries `description`.
      const hers = body?.t === 'ext-request' && body.ext === 'issues' && ['approve', 'return', 'resolve', 'item'].includes(body.name) && body.args?.description === undefined
      if (!hers) return r
      gate.answered++
      if (gate.hold === 'answers') await new Promise<void>(go => { gate.answers.push(go) })
      return r
    })
    const send = wc.send.bind(wc)
    wc.send = (channel: string, ...args: any[]) => {
      const issues = channel === 'tether:event' && args[0]?.t === 'ext-event' && args[0].ext === 'issues'
      if (issues && gate.hold === 'events') gate.events.push(() => { send(channel, ...args) })
      else send(channel, ...args)
    }
    return true
  })
  assert.ok(ok, 'the gate is in place (Electron main still keeps its handlers in ipcMain._invokeHandlers)')
}

test('a long issue: approving, returning, answering, marking and folding keep the page where it is, in the tab and in the pad', { timeout: 1_500_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const { long, waiting } = await seed(home)
    const up = await launch(home)
    app = up.app
    const { page, errors } = up
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))?.pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => typeof window.__tether.ext?.issues?.issue === 'function')
    await installGate(app)

    // ---- tools ------------------------------------------------------------------------------------
    const until = async (cond: () => Promise<boolean>, what: string, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(40) }
    }
    /** What was asked is painted, and what a paint asks for after it. */
    const frames = (): Promise<void> => page.evaluate(() => new Promise<void>(ok => {
      let n = 4
      const next = (): void => { if (--n === 0) ok(); else window.requestAnimationFrame(next) }
      window.requestAnimationFrame(next)
    }))
    const settled = async (): Promise<void> => { await sleep(120); await frames() }
    const hold = (what: 'none' | 'answers' | 'events'): Promise<void> => app!.evaluate((_, w) => { (globalThis as any).__gate.hold = w }, what)
    const held = (): Promise<{ answers: number; events: number; answered: number }> => app!.evaluate(() => { const g = (globalThis as any).__gate; return { answers: g.answers.length, events: g.events.length, answered: g.answered } })
    const release = (): Promise<void> => app!.evaluate(() => { const g = (globalThis as any).__gate; g.hold = 'none'; for (const go of [...g.events.splice(0), ...g.answers.splice(0)]) go() })
    const ask = async (name: string, args: unknown): Promise<void> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      assert.notEqual(r?.t, 'error', `${name}: ${String(r?.message)}`)
    }
    const size = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction((ww: number) => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(400)
    }
    /** A gesture with its answer and its event in the order asked; `drawn` says the event is on the screen. */
    const inOrder = async (order: Order, gesture: () => Promise<void>, drawn: () => Promise<boolean>, meanwhile?: () => Promise<void>): Promise<void> => {
      const n = (await held()).answered
      await hold(order === 'event first' ? 'answers' : 'events')
      try {
        await gesture()
        await until(async () => (await held()).answered > n, 'the daemon to answer the act')
        if (order === 'event first') await until(drawn, 'the event on the screen, its answer held')
        else await until(async () => (await held()).events > 0, 'the event to be held')
        await frames()
        if (meanwhile) { await meanwhile(); await frames() }
      } finally { await release() }
      await until(drawn, 'the event on the screen')
      await settled()
    }
    const failures: string[] = []
    let ran = 0
    /** One case: its failure is kept and the next one runs, so one run says everything that is wrong. */
    const check = async (name: string, run: () => Promise<void>): Promise<void> => {
      ran++
      try { await run(); console.log(`ok    ${name}`) }
      catch (e) { const m = (e as Error).message.split('\n')[0]!; failures.push(`${name}: ${m}`); console.log(`FAIL  ${name}: ${m}`) }
      finally { await release() }
    }
    const near = (got: number | undefined, want: number | undefined, what: string): void => {
      assert.ok(got !== undefined && want !== undefined, `${what}: it is on the page (${got} / ${want})`)
      assert.ok(Math.abs(got - want) <= TOLERANCE, `${what}: moved ${Math.round(got - want)} px (from ${Math.round(want)} to ${Math.round(got)})`)
    }
    let rewrites = 0

    // ---- the issue's own page, in whatever holds it --------------------------------------------------
    const issuePage = async (label: string, scope: string, it: Long): Promise<void> => {
      // Several tabs may be kept; only the one in sight has a width. Its page is marked once, so every reading finds it by one selector.
      const PAGE = '[data-long="1"]'
      await page.evaluate((s: string) => {
        for (const p of document.querySelectorAll('[data-long]')) delete p.dataset.long
        const pane = [...document.querySelectorAll(`${s} .is-pane`)].find((p: any) => p.clientWidth > 0) as any
        pane.dataset.long = '1'
      }, scope)
      const rows = (): Promise<Rows> => page.evaluate((s: string) => {
        const pane = document.querySelector(s), at = pane.getBoundingClientRect().top
        const tops: Record<string, number> = {}, states: Record<string, string> = {}
        for (const r of pane.querySelectorAll('.is-it')) { tops[r.dataset.id] = r.getBoundingClientRect().top - at; states[r.dataset.id] = r.dataset.st }
        return { tops, states, width: pane.clientWidth, height: pane.clientHeight, focus: pane.contains(document.activeElement) ? document.activeElement.closest('[data-id]')?.dataset.id : undefined }
      }, PAGE)
      const topOf = async (id: string): Promise<number | undefined> => (await rows()).tops[id]
      const heightOf = (id: string): Promise<number> => page.evaluate(([p, i]: [string, string]) => document.querySelector(p).querySelector(`.is-it[data-id="${i}"]`).getBoundingClientRect().height, [PAGE, id] as [string, string])
      /** The selector's top inside the page. */
      const topAt = (selector: string): Promise<number> => page.evaluate(([p, s]: [string, string]) => { const pane = document.querySelector(p); return pane.querySelector(s).getBoundingClientRect().top - pane.getBoundingClientRect().top }, [PAGE, selector] as [string, string])
      const place = async (selector: string, at: number): Promise<void> => {
        const top = await topAt(selector)
        await page.evaluate(([p, by]: [string, number]) => { document.querySelector(p).scrollTop += by }, [PAGE, top - at] as [string, number])
        await frames()
      }
      const placeRow = (id: string, at = 220): Promise<void> => place(`.is-it[data-id="${id}"]`, at)
      /** The mouse goes to the middle of it by itself: a locator's click would scroll the page first. */
      const click = async (selector: string): Promise<void> => {
        const r = await page.evaluate(([p, s]: [string, string]) => {
          const pane = document.querySelector(p), b = pane.querySelector(s)?.getBoundingClientRect(), box = pane.getBoundingClientRect()
          return b ? { x: b.left + b.width / 2, y: b.top + b.height / 2, inside: b.top >= box.top && b.bottom <= box.bottom } : undefined
        }, [PAGE, selector] as [string, string])
        assert.ok(r?.inside, `${selector} is in sight`)
        await page.mouse.click(r.x, r.y)
      }
      const button = (id: string, act: string): string => `.is-it[data-id="${id}"] [data-act="${act}"]`
      /** The event is drawn: the row is out of the page, or says another state. */
      const left = (id: string, was = 'delivered') => async (): Promise<boolean> => { const s = (await rows()).states[id]; return s === undefined || s !== was }
      /** The keyboard on a row, or on nothing. */
      const keyboardOn = (id: string | undefined): Promise<void> => page.evaluate(([p, i]: [string, string]) => {
        document.activeElement?.blur?.()
        if (i) document.querySelector(p).querySelector(`.is-it[data-id="${i}"]`).focus({ preventScroll: true })
      }, [PAGE, id ?? ''] as [string, string])
      /** From a row with the keyboard, as she does: Tab up to the button, Enter. */
      const pressWithKeys = async (id: string, act: string): Promise<void> => {
        for (let i = 0; i < 8; i++) {
          const there = await page.evaluate(([x, a]: [string, string]) => { const e = document.activeElement; return e?.dataset?.act === a && e.closest('[data-id]')?.dataset.id === x }, [id, act] as [string, string])
          if (there) { await page.keyboard.press('Enter'); return }
          await page.keyboard.press('Tab')
        }
        throw new Error(`Tab does not reach ${act} of ${id}`)
      }
      const waits = async (): Promise<string[]> => { const s = (await rows()).states; return it.d.filter(id => s[id] === 'delivered') }
      /** A delivery in the middle of what still waits, with its neighbours. */
      const middle = async (): Promise<{ before: string; id: string; next: string }> => { const w = await waits(), i = Math.floor(w.length / 2); return { before: w[i - 1]!, id: w[i]!, next: w[i + 1]! } }
      const rewrite = (id: string, lines: number): Promise<void> => ask('item', { issue: it.id, ids: [id], description: `reescrito pelo agente (${++rewrites}): ${'um caminho de conferência mais comprido do que o de antes, que ocupa outras linhas da página. '.repeat(lines)}` })
      /** What an act must leave: what is above where it was, the next in the place of the one that left, the keyboard on it. */
      const stayed = async (was: Rows, m: { before: string; id: string; next: string }): Promise<void> => {
        const now = await rows()
        near(now.tops[m.before], was.tops[m.before], 'the row above')
        near(now.tops[m.next], was.tops[m.id], 'the next one, in the place of the one that left')
        assert.equal(now.focus, m.next, `the keyboard is on ${now.focus ?? 'nothing'}, not on the next one, ${m.next}`)
      }

      await until(async () => (await waits()).length === N, `${label}: the ${N} deliveries`)
      const first = await rows()
      console.log(`---- ${label}: page ${first.width}x${first.height}`)

      for (const order of ORDERS) {
        await check(`${label}: approve with the mouse, ${order}`, async () => {
          const m = await middle()
          await placeRow(m.id)
          const was = await rows()
          await inOrder(order, () => click(button(m.id, 'approve')), left(m.id))
          await stayed(was, m)
          const over = await page.evaluate(([p, s]: [string, string]) => {
            const b = document.querySelector(p).querySelector(s), r = b.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            return `${b.contains(top) ? 'clear' : 'covered'}|${top?.closest('[title]:not([title=""])')?.getAttribute('title') ?? ''}`
          }, [PAGE, button(m.next, 'approve')] as [string, string])
          assert.equal(over, 'clear|', 'nothing over the button of the next delivery, and no balloon of it')
        })

        await check(`${label}: return, ${order}`, async () => {
          const m = await middle()
          await placeRow(m.id)
          await click(button(m.id, 'return'))
          await page.keyboard.type('falta a foto')
          await frames()
          const was = await rows()
          await inOrder(order, () => page.keyboard.press('Enter'), left(m.id))
          await stayed(was, m)
        })

        await check(`${label}: three approvals in a row with the keyboard, ${order}`, async () => {
          const m = await middle()
          await placeRow(m.id)
          await keyboardOn(m.id)
          const above = await topOf(m.before)
          let id = m.id
          for (let i = 1; i <= 3; i++) {
            const w = await waits(), next = w[w.indexOf(id) + 1]!
            await inOrder(order, () => pressWithKeys(id, 'approve'), left(id))
            const now = await rows()
            near(now.tops[m.before], above, `approval ${i}, the row above`)
            assert.equal(now.focus, next, `approval ${i}: the keyboard is on ${now.focus ?? 'nothing'}, not on ${next}`)
            id = next
          }
        })

        await check(`${label}: an agent rewrites nine above while the approval is on its way, ${order}`, async () => {
          const m = await middle()
          await placeRow(m.id)
          const was = await rows(), nine = (await waits()).slice(0, 9)
          await inOrder(order, () => click(button(m.id, 'approve')), left(m.id), async () => { for (const id of nine) await rewrite(id, order === 'event first' ? 3 : 1); await settled() })
          await stayed(was, m)
        })

        await check(`${label}: the keyboard taken to another box while the request ran stays there, ${order}`, async () => {
          const m = await middle()
          await placeRow(m.id, 120)
          await click(button(m.next, 'return'))
          await page.keyboard.type('meu texto')
          await frames()
          const was = await rows()
          await inOrder(order, () => click(button(m.id, 'approve')), left(m.id), () => click(`.is-it[data-id="${m.next}"] textarea`))
          const typing = await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.closest('[data-id]')?.dataset.id}`)
          const top = await topOf(m.before)
          // The box is closed before anything is judged: the next cases need that delivery as it was.
          await page.evaluate(([p, i]: [string, string]) => { document.querySelector(p).querySelector(`.is-it[data-id="${i}"] [data-fa="cancel"]`)?.click() }, [PAGE, m.next] as [string, string])
          await frames()
          assert.equal(typing, `TEXTAREA ${m.next}`, 'she is still in the box she went to')
          near(top, was.tops[m.before], 'the row above')
        })

        await check(`${label}: the keyboard taken to another panel while the request ran stays there, ${order}`, async () => {
          const m = await middle()
          await placeRow(m.id)
          const was = await rows()
          await inOrder(order, () => click(button(m.id, 'approve')), left(m.id), () => page.evaluate(() => {
            const t = document.createElement('textarea')
            t.id = 'elsewhere'
            t.style.cssText = 'position:fixed;left:0;bottom:0;width:20px;height:20px'
            document.body.append(t)
            t.focus()
          }))
          const there = await page.evaluate(() => { const id = document.activeElement?.id; document.getElementById('elsewhere')?.remove(); return id })
          assert.equal(there, 'elsewhere', 'she is still in the other panel')
          near(await topOf(m.before), was.tops[m.before], 'the row above')
        })
      }

      for (const withKeyboard of [false, true]) {
        await check(`${label}: an agent changes the issue, ${withKeyboard ? 'the keyboard in the list' : 'the person only reads'}`, async () => {
          const m = await middle()
          await placeRow(m.id)
          await keyboardOn(withKeyboard ? m.id : undefined)
          const at = await topOf(m.id), w = await waits()
          let ref = at
          // Every frame painted meanwhile: two corrections of one move (ours and the browser's) would show as a jump that comes back.
          await page.evaluate(([p, i]: [string, string]) => {
            const seen: number[] = window.__seen = []
            const pane = document.querySelector(p)
            const look = (): void => {
              if (window.__seen !== seen) return
              seen.push(pane.querySelector(`.is-it[data-id="${i}"]`).getBoundingClientRect().top - pane.getBoundingClientRect().top)
              window.requestAnimationFrame(look)
            }
            window.requestAnimationFrame(look)
          }, [PAGE, m.id] as [string, string])
          for (const [what, id] of [['the first', w[0]!], ['the ninth', w[8]!], ['the one right above', m.before], ['the next', m.next], ['the last', w[w.length - 1]!]] as const) {
            // Decided: only reading, the page is held by the first row in sight that did not change, so what the row right above grows pushes this one down.
            const pushes = !withKeyboard && id === m.before, height = pushes ? await heightOf(id) : 0
            await rewrite(id, withKeyboard ? 4 : 2)
            await settled()
            if (pushes) {
              const grew = await heightOf(id) - height
              assert.ok(grew > 0, `${what} rewritten: it grew (${Math.round(grew)} px)`)
              const now = await topOf(m.id)
              near(now, ref! + grew, `${what} rewritten`)
              ref = now
            } else near(await topOf(m.id), ref, `${what} rewritten`)
          }
          await ask('approve', { issue: it.id, items: w.slice(1, 5) })
          await settled()
          near(await topOf(m.id), ref, 'four above approved somewhere else')
          const seen: number[] = await page.evaluate(() => { const s = window.__seen; window.__seen = undefined; return s })
          assert.ok(seen.length > 0, 'the frames were looked at')
          // The row only ever goes down, from where it was to where the growth above left it: no frame outside of that.
          near(Math.min(...seen), at, 'the highest it was in any frame')
          near(Math.max(...seen), ref, 'the lowest it was in any frame')
          assert.equal((await rows()).focus, withKeyboard ? m.id : undefined, 'the keyboard is where it was')
        })
      }

      await check(`${label}: the last one gives the keyboard to the one before it`, async () => {
        const w = await waits(), last = w[w.length - 1]!
        await placeRow(last, 260)
        await inOrder('event first', () => click(button(last, 'approve')), left(last))
        assert.equal((await rows()).focus, w[w.length - 2], 'the keyboard is on the one before')
      })

      await check(`${label}: opening and folding the approved keeps their line where it is`, async () => {
        const line = '[data-fold="g:deliv.approved"]'
        await place(line, 240)
        const at = await topAt(line)
        for (const what of ['opened', 'folded']) {
          await click(line)
          await frames()
          near(await topAt(line), at, what)
        }
      })

      for (const [i, order] of ORDERS.entries()) {
        await check(`${label}: a task marked, ${order}`, async () => {
          const id = it.y[i]!
          await placeRow(id, 240)
          const at = await topOf(id)
          await inOrder(order, () => click(button(id, 'mark')), left(id, 'todo'))
          const now = await rows()
          near(now.tops[id], at, 'the task')
          assert.equal(now.focus, id, 'the keyboard is on it')
        })
      }

      // The questions, from the middle one: the next, and from the last one the delivery that follows.
      for (const [i, order] of ORDERS.entries()) {
        await check(`${label}: a question answered, ${order}`, async () => {
          const id = it.q[i + 1]!, next = it.q[i + 2] ?? (await waits())[0]!
          await placeRow(id, 120)
          await click(button(id, 'resolve'))
          await page.keyboard.type('a nova')
          await frames()
          const above = await topOf(it.q[0]!)
          // While her own request runs the question stays as it is, field and all (acts.ts settle: the answer that came may be hers):
          // with the answer held, what says the event came is that it is held; the row changes when the answer does.
          const gone = left(id, 'open')
          await inOrder(order, () => page.keyboard.press('Enter'), async () => (order === 'event first' && (await held()).answers > 0) || (await gone()), order !== 'event first' ? undefined : async () => {
            await settled()
            assert.equal((await rows()).states[id], 'open', 'the question stays while her request runs')
            near(await topOf(it.q[0]!), above, 'the question above, the answer held')
          })
          const now = await rows()
          near(now.tops[it.q[0]!], above, 'the question above')
          assert.equal(now.focus, next, 'the keyboard is on the next that waits')
        })
      }
    }

    // ---- the tab ------------------------------------------------------------------------------------
    const tab = async (it: Long): Promise<void> => {
      await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, `tether://issue/${it.id}`)
      await page.waitForFunction((i: string) => window.__tether.panelIds().includes(`issue:${i}`) && (window.__tether.ext.issues.issue(i)?.rows.length ?? 0) > 0, it.id)
      await settled()
    }
    if (wanted('tab-wide')) { await size(1300, 800); await tab(long[0]!); await issuePage('tab, wide', '.dv-groupview', long[0]!) }
    if (wanted('tab-narrow')) { await size(480, 800); await tab(long[1]!); await issuePage('tab, narrow', '.dv-groupview', long[1]!) }

    // ---- the pad: the issue as its detail, then its list ------------------------------------------------
    const view = (): Promise<any> => page.evaluate(() => window.__tether.ext.issues.issuesPad())
    const padWidth = (): Promise<number> => page.evaluate(() => document.querySelector('.ip-pad').getBoundingClientRect().width)
    /** The pad's own edge, dragged up to about `want` px. */
    const widen = async (want: number): Promise<void> => {
      for (let i = 0; i < 4 && Math.abs((await padWidth()) - want) > 12; i++) {
        const s = await page.evaluate(() => {
          // The pad lives in the pads' layer, not inside its side bar: the edge to drag is the side's (a fixed pad) or the floating one's.
          const pad = document.querySelector('.ip-pad').closest('.pad'), side = pad.dataset.side
          const sash = document.querySelector(pad.classList.contains('floating') ? `.pad-float-sash[data-side="${side}"]` : `#sidebar-${side} .sb-sash`)
          const r = sash.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: side === 'left' }
        })
        const dx = want - (await padWidth())
        await page.mouse.move(s.x, s.y)
        await page.mouse.down()
        await page.mouse.move(s.x + (s.left ? dx : -dx), s.y, { steps: 8 })
        await page.mouse.up()
        await sleep(300)
      }
      console.log(`pad ${Math.round(await padWidth())} px (asked ${want})`)
    }
    if (wanted('pad-wide') || wanted('pad-narrow') || wanted('list')) {
      await size(1500, 800)
      await page.waitForSelector(ICON, { timeout: 30_000 })
      await page.click(ICON)
      await page.waitForSelector('.ip-pad .ip-row')
      await until(async () => ((await view())?.open ?? 0) === long.length + waiting.length, 'the pad to hold every open issue')
    }
    const detail = async (label: string, width: number, it: Long): Promise<void> => {
      await widen(width)
      await page.fill('.ip-q', it.title)
      await page.locator('.ip-list .ip-row .ip-rt', { hasText: it.title }).first().click()
      await page.waitForSelector('.ip-detail .is-pane .is-it')
      await settled()
      await issuePage(label, '.ip-detail', it)
      await page.locator('.pad-crumb-back').first().click()
      await until(async () => (await view()).mode === 'list', 'the list')
      await page.locator('.ip-pad .ip-qx').first().click()
      await settled()
    }
    if (wanted('pad-wide')) await detail('pad, wide', 760, long[2]!)
    if (wanted('pad-narrow')) await detail('pad, narrow', 320, long[3]!)

    if (wanted('list')) {
      /** The issues on the screen, where each is in the list's page, and the one with the keyboard. */
      const list = (): Promise<{ tops: Record<string, number>; focus: string | undefined }> => page.evaluate(() => {
        const box = document.querySelector('.ip-list .ip-scroll'), at = box.getBoundingClientRect()
        const tops: Record<string, number> = {}
        for (const r of box.querySelectorAll('.ip-row')) { const t = r.getBoundingClientRect(); if (t.bottom > at.top && t.top < at.bottom) tops[r.dataset.id] = t.top - at.top }
        return { tops, focus: document.activeElement?.closest('.ip-list .ip-row')?.dataset.id }
      })
      const scrollBy = async (by: number): Promise<void> => { await page.evaluate((n: number) => { document.querySelector('.ip-list .ip-scroll').scrollTop += n }, by); await frames() }
      /** The rows out of the window are not in the page: the list is walked until this one is, and it goes to `at`. */
      const toRow = async (id: string, at: number): Promise<void> => {
        await scrollBy(-100_000)
        for (let i = 0; i < 60 && (await list()).tops[id] === undefined; i++) await scrollBy(200)
        const top = (await list()).tops[id]
        assert.ok(top !== undefined, `the issue ${id} is in the list`)
        await scrollBy(top - at)
      }
      await page.locator('.ip-list .ip-m').first().click()
      await until(async () => (await view()).items.length > waiting.length, 'the whole group "Esperam você"')
      for (const [k, width] of [560, 320].entries()) {
        await widen(width)
        const label = `list of the pad, ${k === 0 ? 'wide' : 'narrow'}`
        await check(`${label}: issues above leave while she reads`, async () => {
          const id = waiting[14]!
          await toRow(id, 200)
          const at = (await list()).tops[id]
          for (const gone of waiting.slice(k * 3, k * 3 + 3)) {
            await ask('resolve', { issue: gone, item: 'q1' })
            await settled()
            near((await list()).tops[id], at, 'the row she reads')
          }
        })
        for (const [j, order] of ORDERS.entries()) {
          await check(`${label}: an inline answer, ${order}`, async () => {
            const i = 8 + k * 6 + j * 2, id = waiting[i]!, next = waiting[i + 1]!
            await toRow(id, 200)
            await page.evaluate((x: string) => { document.querySelector(`.ip-list .ip-row[data-id="${x}"] .ip-res`).click() }, id)
            await page.waitForSelector('.ip-list .ip-bx .ip-bx-in:focus')
            await page.keyboard.type('a nova')
            const was = (await list()).tops[id]
            const done = async (): Promise<boolean> => (await page.locator(`.ip-bx[data-id="${id}"][data-mode="done"]`).count()) > 0
            // With its answer held the box still says it is busy: the event is there when the daemon's answer is.
            await inOrder(order, () => page.keyboard.press('Enter'), async () => (await held()).answers > 0 || (await done()))
            await until(done, 'the note of the answer')
            await settled()
            const now = await list()
            near(now.tops[id], was, 'the row answered')
            assert.equal(now.focus, next, 'the keyboard is on the next issue that waits')
          })
        }
      }
    }

    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    if (bad.length > 0) failures.push(`errors in the page: ${bad.join(' | ').slice(0, 600)}`)
    console.log(`${ran - failures.length} of ${ran} cases passed`)
    assert.ok(failures.length === 0, `${failures.length} failed:\n  ${failures.join('\n  ')}`)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons.splice(0)) await killOwned(d, { tree: true }).catch(e => console.error(String(e)))
    await Promise.resolve(removeHome(home)).catch(e => console.error(String(e)))
  }
})
