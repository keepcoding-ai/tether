// Scratch flight of the family `items` (not a test of the suite, not committed).
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Page } from 'playwright-core'
import { DaemonClient } from '../../../src/daemon/client.ts'
import { claim, killOwned, type Owned } from '../../kill.ts'
import { removeHome } from '../../unit/daemon.basics.ts'
import { root, untilTrue } from '../boards-kit.ts'
import { DESKS, desksShown, House, screenshot } from './house.ts'

const out = mkdtempSync(join(tmpdir(), 'tether-afar-web-'))
const owned: Owned[] = []
const said: string[] = []
let house: House | undefined
let app: DaemonClient | undefined
after(async () => {
  app?.close()
  await house?.close()
  for (const p of owned.reverse()) await killOwned(p, { tree: true })
  await removeHome(out)
})

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>(r => s.listen(0, 'localhost', r))
  const { port } = s.address() as { port: number }
  await new Promise<void>(r => s.close(() => r()))
  return port
}

/** A process of the bench, once it said it listens. */
async function serve(args: string[]): Promise<void> {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(TETHER_|CLAUDE|NODE_TEST_CONTEXT)/i.test(k)) env[k] = v
  const child: ChildProcess = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let text = ''
  child.stdout!.on('data', d => { text += d; said.push(String(d)) })
  child.stderr!.on('data', d => { said.push(String(d)) })
  owned.push(await claim(child.pid!, { cmdIncludes: args[0]!, what: args[0]! }))
  await untilTrue(`${args[0]} to listen`, async () => text.includes('.listening"'), 30_000)
}

const remote = async (name: string, args?: Record<string, unknown>): Promise<any> => (await app!.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result
const t = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> => page.evaluate(([n, a]) => (window as any).__tether[n as string](...(a as unknown[])), [name, args] as const) as Promise<T>
/** The desks a page shows, without which one is in front (each screen has its own). */
const desks = async (page: Page): Promise<string> => JSON.stringify((await desksShown(page)).map(d => [d.id, d.name, d.panes]))
const mode = (page: Page): Promise<string | undefined> => page.evaluate(() => document.body.dataset.afar)

async function pair(page: Page): Promise<void> {
  await page.waitForSelector('#pair-code')
  const { code, pairId } = await remote('pair.begin')
  await page.fill('#pair-code', String(code))
  await page.click('button[type="submit"]')
  const digits = (await (await page.waitForSelector('.sas')).textContent())!.replace(/\s/g, '')
  await untilTrue('the machine to wait for the digits', async () => (await remote('pair.state', { pairId })).state === 'waiting-sas')
  await remote('pair.sas', { pairId, digits })
}


const X = async (ext: string, name: string, args?: Record<string, unknown>): Promise<any> => (await app!.request({ t: 'ext-request', ext, name, ...(args ? { args } : {}) })).result
test('fly items', { timeout: 900_000 }, async () => {
  const shots = process.env.AFAR_SHOTS ?? 'C:/atrium/.tmp/afar-items/shots'
  const [webPort, relayPort] = [await freePort(), await freePort()]
  const url = `http://localhost:${webPort}/`, relay = `ws://localhost:${relayPort}`
  execFileSync(process.execPath, ['remote/web/build.mjs', '--afar', '--relay', relay, '--out', out], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
  await serve(['remote/web/serve.mjs', '--dir', out, '--port', String(webPort)])
  await serve(['remote/relay/src/main.ts', 'serve', '--port', String(relayPort), '--aud', `localhost:${relayPort}`, '--origins', new URL(url).origin])
  house = await House.start({ remote: true, env: { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(out, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' } })
  app = await DaemonClient.open(house.pipe, 'app', { home: house.home })
  const on = async (): Promise<void> => {
    assert.deepEqual(await remote('remote.on', { relayUrl: `${relay}/v1/house`, webUrl: url }), { on: true })
    await untilTrue('the house at the relay', async () => (await remote('remote.status')).link === 'up', 30_000).catch(e => { throw new Error(`${e}\n${said.join('')}`) })
  }
  await on()
  const made = await X('issues', 'create', { title: 'Trocar o piso da cozinha', vision: '# Por que\n\nO piso de C:\\casa\\cozinha soltou.\n\n- [ ] piso novo', tags: ['casa', 'obra'], deliverables: [{ text: 'Piso assentado', passlist: ['Sem peça solta', 'Rejunte seco'] }] })
  const issue = made.summary.id as string
  await X('issues', 'ask', { issue, question: 'Qual cor de rejunte?', options: ['Cinza', 'Branco'] })
  await X('issues', 'item', { issue, add: { section: 'yours', text: 'Comprar o piso' } })
  const eff = await X('efforts', 'create', { title: 'Reforma da casa', owner: 'user', now: 'Medindo a sala', body: 'O corpo da frente em ~/casa' }).catch((e: Error) => { console.log('effort create:', e.message); return undefined })
  const effort = (eff?.effort?.id ?? eff?.id) as string
  console.log('issue', issue, 'effort', JSON.stringify(eff)?.slice(0, 300))
  if (effort) await X('efforts', 'ask', { effort, question: 'Começar por onde?', options: ['Sala', 'Cozinha'] })
  const boardId = (await X('boards', 'list')).boards[0].id as string
  const pc = await house.open('pc')
  const link = (u: string): Promise<unknown> => pc.waitForFunction(x => (window as any).__afarPush('tether:link', x) > 0, u)
  const newDesk = async (n: string, go: () => Promise<unknown>): Promise<void> => {
    const id = await t<string>(pc, 'createDesk', 'after'); await t(pc, 'renameDesk', id, n); await t(pc, 'switchDesk', id); await go(); await pc.waitForTimeout(1500)
  }
  await newDesk('Piso', () => link(`tether://issue/${issue}`))
  if (effort) await newDesk('Frente', () => pc.evaluate(e => (window as any).__tether.ext.efforts.openEffort(e), effort))
  await newDesk('Bancada', () => pc.evaluate(() => (window as any).__tether.ext.efforts.open()))
  // A phone with a fingerprint reader that answers by itself.
  const afar = await house.blank({ width: 1440, height: 900 })
  const lost: string[] = []
  afar.on('pageerror', e => lost.push(String(e)))
  afar.on('console', m => { if (m.type() === 'error' || m.text().startsWith('afar:')) lost.push(`${m.type()} ${m.text()}`) })
  const cdp = await afar.context().newCDPSession(afar)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  const unlock = async (): Promise<void> => {
    await untilTrue('the cover to ask who it is', async () => await mode(afar) === 'locked', 60_000)
    await afar.click('.afar-act')
    await untilTrue('the screen', async () => await mode(afar) === 'open', 60_000)
  }
  await afar.goto(url)
  await pair(afar)
  await afar.click('#guard-protect')
  // The house may ask for one more proof before the first screen.
  await untilTrue('the present screens', async () => {
    if (await afar.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await afar.click('#unlock', { timeout: 1_500 }).catch(() => undefined)
    return afar.isVisible('.bl[data-link="live"]')
  }, 45_000)

  // From the screens of today, by their menu. The device stays unlocked at the house: nothing is asked again.
  await afar.click('.bl-brand')
  await afar.getByText('Abrir as mesas do computador').click()
  await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 }).catch(async e => { throw new Error(`${e}\n${await mode(afar)} ${await afar.textContent('#afar-cover')}\n${lost.join('\n')}`) })

  console.log('desks', await desks(afar))
  const look = async (tag: string): Promise<void> => {
    for (const width of [1440, 390]) {
      await afar.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      for (const d of (await desksShown(afar)).filter(d => ['Issue', 'Quadro', 'Piso', 'Frente', 'Bancada'].includes(d.name) && (tag === 'read' || d.name === 'Quadro'))) {
        await t(afar, 'switchDesk', d.id); await afar.waitForTimeout(1500)
        await screenshot(afar, shots, `${tag}-${width}-${d.name}`)
      }
    }
  }
  await look('read')
  const step = async (what: string, f: () => Promise<unknown>): Promise<void> => { try { console.log('OK ', what, JSON.stringify(await f())?.slice(0, 400) ?? '') } catch (e) { console.log('BAD', what, String((e as Error).message).slice(0, 500)) } }
  const A = (ext: string, name: string, args?: unknown): Promise<any> => afar.evaluate(async ([x, n, a]) => { const r = await (window as any).tether.request({ t: 'ext-request', ext: x, name: n, args: a }); if (r.t !== 'ok') throw new Error(`${r.code}: ${r.message}`); return r.result }, [ext, name, args] as const)
  const bd = (await desksShown(afar)).find(d => d.name === 'Quadro')!
  await afar.setViewportSize({ width: 1440, height: 900 }); await t(afar, 'switchDesk', bd.id); await afar.waitForTimeout(800)
  await step('a card born on the PC', async () => { await X('issues', 'create', { title: 'Nascida agora no PC' }); await afar.waitForFunction(() => document.body.innerText.includes('Nascida agora no PC'), undefined, { timeout: 8000 }) })
  for (const view of ['list', 'panel', 'kanban']) await step(`view ${view}`, async () => { await X('boards', 'set', { id: boardId, view }); await afar.waitForTimeout(1200); await look(view) })
  await step('an event on an open document', async () => {
    const d = (await desksShown(afar)).find(x => x.name === 'Piso')!; await afar.setViewportSize({ width: 1440, height: 900 }); await t(afar, 'switchDesk', d.id)
    await X('issues', 'item', { issue, add: { section: 'yours', text: 'Medir de novo' } }); await afar.waitForFunction(() => document.body.innerText.includes('Medir de novo'), undefined, { timeout: 8000 })
  })
  await step('no path of the machine', async () => {
    const all = JSON.stringify([await A('issues', 'list', {}), await A('issues', 'read', { issue }), await A('boards', 'list'), await A('boards', 'issues', { id: boardId }), effort ? [await A('efforts', 'list', {}), await A('efforts', 'read', { effort })] : 0])
    assert.ok(!all.includes(JSON.stringify(house!.home).slice(1, -1))); return all.length
  })
  await acts({ A, X, step, issue, effort, boardId, afar, shots })
  console.log('LOST\n' + [...new Set(lost)].join('\n'))
})
interface Kit { A(e: string, n: string, a?: unknown): Promise<any>; X(e: string, n: string, a?: Record<string, unknown>): Promise<any>; step(w: string, f: () => Promise<unknown>): Promise<void>; issue: string; effort: string; boardId: string; afar: Page; shots: string }
async function acts({ A, X, step, issue, effort, boardId, afar, shots }: Kit): Promise<void> {
  const doc = await A('issues', 'read', { issue })
  const q = doc.questions?.[0]?.id, y = doc.yours?.[0]?.id, d = doc.deliverables?.[0]?.id
  const back = async (what: RegExp): Promise<string> => { await afar.waitForTimeout(1500); const t = JSON.stringify(await X('issues', 'read', { issue })); assert.match(t, what); return 'in the house' }
  await step('resolve', async () => { await A('issues', 'resolve', { issue, item: q, answer: 'Cinza, do C:\\\\lote' }); return back(/Cinza/) })
  await step('reopen a question', () => A('issues', 'resolve', { issue, item: q, reopen: true }))
  await step('vision', async () => { await A('issues', 'set', { issue, vision: '# Visao de longe\n\nmudada' }); return back(/Visao de longe/) })
  await step('title+tags', async () => { await A('issues', 'set', { issue, title: 'Piso novo de longe', tags: ['casa'] }); return back(/Piso novo de longe/) })
  await step('my task done', () => A('issues', 'item', { issue, ids: [y], done: true }))
  await step('my task new', () => A('issues', 'item', { issue, add: { section: 'yours', text: 'Nova de longe' } }))
  await step('ask', () => A('issues', 'ask', { issue, question: 'De longe chega?' }))
  await step('desk', () => A('issues', 'desk', { issue, desk: '' }))
  await step('seen', () => A('issues', 'seen', { issue }))
  await step('suspend', () => A('issues', 'suspend', { issue, reason: 'esperando' }))
  await step('resume', () => A('issues', 'resume', { issue }))
  await step('approve (not delivered: refused with words)', () => A('issues', 'approve', { issue, item: d }))
  await step('close', () => A('issues', 'close', { issue }))
  await step('reopen', () => A('issues', 'reopen', { issue }))
  await step('create issue', () => A('issues', 'create', { title: 'Nasceu de longe', vision: 'oi' }))
  await step('create effort (no agent of the name: refused with words)', () => A('efforts', 'create', { title: 'Frente de longe', owner: 'ninguem' }))
  for (const view of ['list', 'panel', 'kanban']) await step(`board view from afar ${view}`, async () => { const r = await A('boards', 'set', { id: boardId, view }); return r.board?.view })
  await step('board filter by folder', async () => { const f = await A('boards', 'folders'); return [f, f.folders[0] && (await A('boards', 'set', { id: boardId, filter: { dir: [f.folders[0]] } })).board.filter] })
  await step('board filter cleared', () => A('boards', 'set', { id: boardId, filter: {} }))
  await step('board act tags', () => A('boards', 'act', { issue, do: 'tags', tags: ['casa', 'longe'] }))
  if (effort) {
    const e = await A('efforts', 'read', { effort }), dec = e.decisions[0].id
    await step('effort answer', () => A('efforts', 'answer', { effort, decision: dec, choice: 1 }))
    await step('effort unanswer', () => A('efforts', 'unanswer', { effort, decision: dec }))
    await step('effort note', () => A('efforts', 'note', { effort, text: 'nota de longe' }))
    await step('effort set', () => A('efforts', 'set', { effort, now: 'Agora de longe', next: null }))
    await step('effort write', () => A('efforts', 'write', { effort, body: '# Corpo de longe' }))
    await step('effort ask', () => A('efforts', 'ask', { effort, question: 'Outra?' }))
    await step('effort close', () => A('efforts', 'close', { effort }))
    await step('effort reopen', () => A('efforts', 'reopen', { effort }))
    await step('effort in the house', async () => { const t = JSON.stringify(await X('efforts', 'read', { effort })); for (const w of ['nota de longe', 'Agora de longe', 'Corpo de longe']) assert.ok(t.includes(w), w) })
  }
  await step('path is refused', async () => { await A('efforts', 'path', { effort }); throw new Error('PATH CROSSED') })
  await afar.waitForTimeout(1500)
  for (const n of ['Piso', 'Frente']) { const x = (await desksShown(afar)).find(k => k.name === n); if (x) { await t(afar, 'switchDesk', x.id); await afar.waitForTimeout(1500); await screenshot(afar, shots, `acts-1440-${n}`) } }
}
