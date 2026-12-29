// The seven checks of #162 d1, at 390 px, against the big house (promess.house.ts) by the real road: the house's portal, a
// REAL local relay, the web client as published and Chrome with a virtual authenticator. Each check stands alone and says
// `passou` or `NÃO PASSOU` with what it measured. Run by hand (it is no `*.test.ts`): `node test/e2e/afar/promess.run.ts`.
// PROMESS_STAY_S: the length of the stay (600). AFAR_SHOTS=<folder> keeps the captures.
// PROMESS_ONLY=c7 (or c4,c5): only those checks, on a new house; the stay happens only when c3 is asked. Every run writes its
// lines into one report (PROMESS_REPORT, or tether-promess-relatorio.md in the temp folder): a whole run starts it over, a
// partial one replaces its own lines and keeps the rest.
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CDPSession, Locator, Page } from 'playwright-core'
import { encodeProjectDir } from '../../../src/agents/claude-like.ts'
import { claim, killOwned, type Owned } from '../../kill.ts'
import { removeHome } from '../../unit/daemon.basics.ts'
import { ask, root, sleep, untilTrue } from '../boards-kit.ts'
import { desksShown, screenshot } from './house.ts'
import { AGENTS, ASKING_ROOM, type Big, CHANNELS, CHECKS, DELIVERABLE, DESKS_TOTAL, ISSUE_TITLE, startBig, TARGET_FIND, TARGET_STOP, WAITING } from './promess.house.ts'

const STAY_S = Number(process.env.PROMESS_STAY_S) || 600
const WEB = Number(process.env.PROMESS_PORT) || 47311, RELAY = WEB + 1, RELAY_INNER = WEB + 2
const out = mkdtempSync(join(tmpdir(), 'tether-promess-'))
const shots = process.env.AFAR_SHOTS ?? join(out, 'shots')
/** The built page, kept between runs of one commit so it is written once. */
const webDir = join(tmpdir(), `tether-promess-web-${WEB}`)
const TITLES: Record<string, string> = { c2: 'Abre', c3: 'Fica conectado', c4: 'Age', c5: 'Volta', c6: 'Não trava', c7: 'Acha', c8: 'É o mesmo tether', d: 'Mover para', c: 'Direto depois de nove conversas', b: 'Não sei se foi', a: 'Parado e Desbloquear', e: 'Primeira abertura' }
const ONLY = (process.env.PROMESS_ONLY ?? '').split(',').map(x => x.trim()).filter(Boolean)
if (ONLY.some(id => !TITLES[id])) throw new Error(`PROMESS_ONLY: use ${Object.keys(TITLES).join(', ')}`)
const wanted = (id: string): boolean => ONLY.length === 0 || ONLY.includes(id)
const REPORT = process.env.PROMESS_REPORT || join(tmpdir(), 'tether-promess-relatorio.md')
const owned: Owned[] = []
let big: Big | undefined
const lines = new Map<string, string>()
let machine = ''
/** What an earlier run left, kept only by a partial one. */
function loadReport(): void {
  const old = ONLY.length && existsSync(REPORT) ? readFileSync(REPORT, 'utf8') : ''
  for (const id of Object.keys(TITLES)) lines.set(id, old.split('\n').find(l => l.startsWith(`${id} `)) ?? `${id} ${TITLES[id]}: não rodou`)
  machine = old.split('\n## Máquina\n')[1]?.trim() ?? ''
}
function writeReport(): void {
  writeFileSync(REPORT, `# #162 d1: as sete verificações a 390 px\n\n${[...lines.values()].join('\n')}\n\n## Máquina\n\n${machine}\n`)
}
function record(id: string, said: string): void {
  lines.set(id, `${id} ${TITLES[id]}: ${said} [${new Date().toISOString().slice(0, 16)}Z${id === 'c3' ? `, ${STAY_S} s` : ''}]`)
  writeReport()
}

const env = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TETHER_|CLAUDE|NODE_TEST_CONTEXT)/i.test(k)))
async function serve(args: string[]): Promise<void> {
  const child = spawn(process.execPath, args, { cwd: root, env: env(), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  let text = ''
  child.stdout!.on('data', d => { if (text.length < 4_000) text += d })
  owned.push(await claim(child.pid!, { cmdIncludes: args[0]!, what: args[0]! }))
  await untilTrue(`${args[0]} to listen`, async () => text.includes('.listening"'), 30_000)
}

// The road to the relay, which the run can cut for the device alone: the house keeps its own connection (/v1/house).
const devices = new Set<Socket>()
let down = false
const wire = { up: 0, down: 0 }
const proxy = createServer(client => {
  client.once('data', first => {
    const device = !first.toString('latin1', 0, 64).includes('/v1/house')
    if (device && down) { client.destroy(); return }
    const relay = connect(RELAY_INNER, 'localhost')
    const end = (): void => { devices.delete(client); client.destroy(); relay.destroy() }
    for (const s of [client, relay]) { s.on('error', end); s.on('close', end) }
    if (device) {
      devices.add(client)
      wire.up += first.length
      client.on('data', d => { wire.up += d.length })
      relay.on('data', d => { wire.down += d.length })
    }
    relay.write(first)
    client.pipe(relay).pipe(client)
  })
  client.on('error', () => client.destroy())
})

const remote = async (name: string, args?: Record<string, unknown>): Promise<any> => (await big!.app.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result
const slotsNow = async (): Promise<any[]> => (await big!.house.client.request({ t: 'list' }) as any).slots
const front = (page: Page): Locator => page.locator('.desk-layer:not(.inactive)')
const bar = (page: Page, name: string): Locator => page.locator(`.nw-bar button[aria-label="${name}"], .nw-bar button[aria-label^="${name}, "]`)
const mode = (page: Page): Promise<string | undefined> => page.evaluate(() => document.body.dataset.afar)
const connected = async (page: Page): Promise<boolean> => (await page.locator('#conn.on').count()) > 0 && await mode(page) === 'open'
// Esc only with something open: on an agent's conversation it interrupts the agent.
const closeDrawer = async (page: Page): Promise<void> => {
  if (await page.locator('#phone-drawer, #app-menu, dialog[open]').filter({ visible: true }).count() === 0) return
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
}
/** What the person can tap now, for the report of a control that is not there. */
const controls = (page: Page): Promise<string> => page.evaluate(() => [...new Set([...document.querySelectorAll('button, [role="menuitem"]')].filter(e => (e as HTMLElement).offsetParent !== null).map(e => (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30)).filter(Boolean))].slice(0, 40).join(' | '))

/** Set once the device is in: brings house and screen back to a known state, whatever the check before left. */
let reset: () => Promise<void> = async () => undefined

async function check(id: string, page: Page, run: () => Promise<{ ok: boolean; said: string }>): Promise<void> {
  if (!wanted(id)) return
  console.log(`… ${id} ${TITLES[id]}`)
  record(id, 'não terminou')
  let r: { ok: boolean; said: string }
  try {
    // c2 measures the opening itself: nothing comes before it.
    if (id !== 'c2') await reset()
    r = await run()
  } catch (e) {
    r = { ok: false, said: (e as Error).message.split('\n').slice(0, 2).join(' ').slice(0, 260) }
  }
  await screenshot(page, shots, `${id}${r.ok ? '' : '-falhou'}`).catch(() => undefined)
  record(id, `${r.ok ? 'passou' : 'NÃO PASSOU'} (${r.said})`)
  console.log(lines.get(id))
}

// One touch session per page, never detached: detaching any session of a page drops the virtual authenticator another session added.
const touches = new WeakMap<Page, CDPSession>()

/** A finger held on an element, as the phone asks for a menu. */
async function hold(page: Page, at: Locator): Promise<void> {
  const box = await at.boundingBox()
  if (!box) throw new Error('nothing to hold')
  let cdp = touches.get(page)
  if (!cdp) { cdp = await page.context().newCDPSession(page); touches.set(page, cdp) }
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await page.waitForTimeout(800)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** The menu of the pane in front, as a finger asks for it: held on its tab (or its board's chip), else its "⋯". */
async function openPaneMenu(page: Page, item: Locator): Promise<void> {
  for (const at of [front(page).locator('.dv-tab.dv-active-tab').first(), page.locator('.nw-chip.on').first()]) {
    if (await item.isVisible()) return
    if (await at.isVisible()) await hold(page, at)
    await page.waitForTimeout(500)
  }
  const more = front(page).locator('button[aria-label*="Mais"], button[aria-label*="opções"], button[aria-label*="Ações"]').first()
  if (!await item.isVisible() && await more.isVisible()) await more.tap()
  if (!await item.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)) throw new Error(`o menu da guia não tem o que se procura; há: ${await controls(page)}`)
}

/** "Conversas", a name, the row: how the run gets to a conversation when the check is not about finding it. */
async function openByName(page: Page, name: string): Promise<void> {
  await closeDrawer(page)
  await bar(page, 'Conversas').tap()
  await page.locator('.fun-field').fill(name)
  await page.locator('.fun-row', { has: page.locator('.fun-name', { hasText: new RegExp(`^${name}$`) }) }).first().tap()
  await page.waitForTimeout(1_000)
}

/** Sends a line in the asking channel and says how long the house took to have it. */
async function sayInRoom(page: Page, text: string): Promise<number> {
  await openByName(page, `#${ASKING_ROOM}`)
  await front(page).locator('.ch-composer-slot textarea').first().fill(text)
  const at = Date.now()
  await front(page).locator('.ch-composer-slot textarea').first().press('Enter')
  await untilTrue('the line in the house', async () => JSON.stringify(await ask(big!.pc, 'channels', 'history', { channel: big!.rooms.get(ASKING_ROOM)!, limit: 5 })).includes(text), 20_000)
  return Date.now() - at
}

async function openIssue(page: Page, how: 'tap' | 'click' = 'tap'): Promise<void> {
  const d = (await desksShown(big!.pc)).find(x => x.panes.some(p => p.includes(big!.issue)))
  if (!d) throw new Error('the issue has no pane on the PC')
  await closeDrawer(page)
  await page.evaluate(desk => (window as any).__tether.switchDesk(desk), d.id)
  const shown = front(page).getByText(DELIVERABLE).first()
  if (await shown.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) return
  // The desk has a note besides the issue: its tab, or its board's chip.
  const tab = front(page).locator('.dv-tab', { hasText: new RegExp(`${ISSUE_TITLE}|#2`) }).first()
  await (await tab.isVisible() ? tab : page.locator('.nw-chip', { hasText: new RegExp(`${ISSUE_TITLE}|#2`) }).first())[how]()
  await shown.waitFor({ state: 'visible', timeout: 10_000 })
}

// ---------- the report of the machine ----------

function footprint(): string {
  if (process.platform !== 'win32') return 'memória: só medida no Windows'
  const rows = execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.WorkingSetSize)`t$($_.WriteTransferCount)`t$($_.Name)`t$($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 1 << 24 })
    .split('\n').map(l => l.trim().split('\t')).filter(r => r.length >= 5).map(([pid, parent, ws, wrote, name, ...cmd]) => ({ pid: Number(pid), parent: Number(parent), ws: Number(ws), wrote: Number(wrote), name: name!, cmd: cmd.join(' ') }))
  const mine = new Set([process.pid])
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (mine.has(r.parent) && !mine.has(r.pid)) { mine.add(r.pid); grew = true } }
  const kind = (r: typeof rows[number]): string => r.name === 'chrome.exe' ? 'chrome' : /daemon[\\/]main\.ts/.test(r.cmd) ? 'tetherd' : /remoted[\\/]main/.test(r.cmd) ? 'portal' : /relay[\\/]src[\\/]main/.test(r.cmd) ? 'relay' : /host\.ts/.test(r.cmd) ? 'host do PC' : r.pid === process.pid ? 'roteiro' : 'outros'
  const by = new Map<string, { n: number; ws: number; wrote: number }>()
  for (const r of rows.filter(r => mine.has(r.pid) && r.name !== 'powershell.exe')) {
    const t = by.get(kind(r)) ?? { n: 0, ws: 0, wrote: 0 }
    by.set(kind(r), { n: t.n + 1, ws: t.ws + r.ws, wrote: t.wrote + r.wrote })
  }
  const mb = (n: number): string => `${Math.round(n / 1048576)} MB`
  return [...by].map(([k, t]) => `${k}${t.n > 1 ? ` (${t.n})` : ''}: memória ${mb(t.ws)}, E/S escrita ${mb(t.wrote)}`).join('\n')
}
const sizeOf = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((n, e) => { try { return n + (e.isDirectory() ? sizeOf(join(dir, e.name)) : statSync(join(dir, e.name)).size) } catch { return n } }, 0)

// ---------- the run ----------

async function main(): Promise<void> {
  const url = `http://localhost:${WEB}/`, relay = `ws://localhost:${RELAY}`
  const head = execFileSync('git', ['log', '-1', '--format=%H', '--', 'app', 'remote', 'extensions', 'src'], { cwd: root, encoding: 'utf8' }).trim()
  const stamp = join(webDir, 'promess-head')
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== head) {
    mkdirSync(webDir, { recursive: true })
    execFileSync(process.execPath, ['remote/web/build.mjs', '--afar', '--relay', relay, '--out', webDir], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    writeFileSync(stamp, head)
  }
  await serve(['remote/web/serve.mjs', '--dir', webDir, '--port', String(WEB)])
  await serve(['remote/relay/src/main.ts', 'serve', '--port', String(RELAY_INNER), '--aud', `localhost:${RELAY}`, '--origins', new URL(url).origin])
  await new Promise<void>(r => proxy.listen(RELAY, 'localhost', r))
  /** The agents' transcripts, which check `c` writes. */
  const claudeDir = join(out, 'claude-cfg')
  big = await startBig({ tmp: out, env: { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(out, 'notices.txt'), CLAUDE_CONFIG_DIR: claudeDir } })
  const { house, pc } = big

  const audit = (): any[] => { const f = join(house.home, 'remote', 'audit.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [] }
  assertOn(await remote('remote.on', { relayUrl: `${relay}/v1/house`, webUrl: url }))
  await untilTrue('the house at the relay', async () => (await remote('remote.status')).link === 'up', 30_000)

  const context = await (await house.blank({ width: 390, height: 844 })).context().browser()!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const afar = await context.newPage()
  afar.setDefaultTimeout(15_000)
  const errors: string[] = []
  afar.on('pageerror', e => errors.push(String(e).slice(0, 200)))
  const cdp = await context.newCDPSession(afar)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  let pageBytes = 0
  const net = await context.newCDPSession(afar)
  await net.send('Network.enable')
  net.on('Network.loadingFinished', ev => { pageBytes += ev.encodedDataLength })
  await afar.goto(url)
  await afar.waitForSelector('#pair-code')
  const { code, pairId } = await remote('pair.begin')
  await afar.fill('#pair-code', String(code))
  await afar.click('button[type="submit"]')
  const digits = (await (await afar.waitForSelector('.sas')).textContent())!.replace(/\s/g, '')
  await untilTrue('the machine to wait for the digits', async () => (await remote('pair.state', { pairId })).state === 'waiting-sas')
  await remote('pair.sas', { pairId, digits })
  const from = Date.now(), before = { ...wire }
  await afar.click('#guard-protect')

  reset = async () => {
    const hold = join(house.home, 'promess-hold')
    if (existsSync(hold)) renameSync(hold, `${hold}.${Date.now()}`)
    down = false
    await context.setOffline(false)
    for (let i = 0; i < 3; i++) await closeDrawer(afar)
    const cancel = afar.getByRole('button', { name: 'Cancelar' }).first()
    if (await cancel.isVisible()) await cancel.tap()
    const paused = (await house.client.request({ t: 'pause-get' }) as any).pause
    // Refused while the resume of an earlier reset is still under way: nothing to do then.
    if (paused && paused.state !== 'closed') await house.client.request({ t: 'pause-resume' }).catch(() => undefined)
    if (!await untilTrue('the connection', () => connected(afar), 20_000).then(() => true, () => false)) {
      await afar.reload()
      await untilTrue('the page', async () => await connected(afar) || await mode(afar) === 'locked', 60_000)
      if (await mode(afar) === 'locked') await afar.click('#afar-cover [data-uv="lock"]')
      await untilTrue('the screen', () => connected(afar), 60_000)
    }
    await afar.evaluate(id => (window as any).__tether.switchDesk(id), (await desksShown(afar))[0]!.id)
  }
  if (!wanted('c2')) await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
  writeFileSync(join(house.home, 'promess-target'), big.slots[0]!.id)
  /** What the test tetherd holds of the agents (promess.fake-hook.mjs). */
  const atPc = (): { target?: { turn: string; esc: number }; entries: { state: string; interrupted: boolean; note: boolean; esc: number; turn?: string }[] } => {
    try { return JSON.parse(readFileSync(join(house.home, 'promess-agents.json'), 'utf8')) } catch { return { entries: [] } }
  }
  if (wanted('e') && !wanted('c2')) {
    await afar.waitForTimeout(Math.max(0, from + 15_000 - Date.now()))
    record('e', `medido (só bytes: arquivos da página, desde o endereço, ${Math.round(pageBytes / 1024)} KB na rede; nos primeiros 15 s depois de parear, do relay para o aparelho ${Math.round((wire.down - before.down) / 1024)} KB, do aparelho ${Math.round((wire.up - before.up) / 1024)} KB)`)
  }

  await check('c2', afar, async () => {
    await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
    const on = Date.now() - from
    const badge = bar(afar, 'Conversas').locator('.cnt')
    const needs = await badge.waitFor({ state: 'visible', timeout: 30_000 }).then(() => Date.now() - from, () => Infinity)
    const shownCount = needs === Infinity ? '-' : await badge.textContent()
    const names = async (p: Page): Promise<string> => JSON.stringify((await desksShown(p)).map(d => d.name).sort())
    const same = await untilTrue('the desks', async () => await names(afar) === await names(pc), 30_000).then(() => true, () => false)
    const [a, p] = [(await desksShown(afar)).length, (await desksShown(pc)).length]
    await afar.waitForTimeout(Math.max(0, from + 10_000 - Date.now()))
    const kb = (n: number): string => `${Math.round(n / 1024)} KB`
    if (wanted('e')) record('e', `medido (${AGENTS} agentes: conectado em ${on} ms, quem precisa em ${needs} ms; nos primeiros 10 s, do relay para o aparelho ${kb(wire.down - before.down)}, do aparelho ${kb(wire.up - before.up)}; arquivos da página, desde o endereço, ${kb(pageBytes)} na rede)`)
    return { ok: same && needs <= 5_000, said: `conectado em ${on} ms; quem precisa de atenção em ${needs} ms, número ${shownCount} com ${WAITING} agentes esperando; mesas no app ${a}, no PC ${p}, ${same ? 'as mesmas' : 'diferentes'}` }
  })

  await check('c3', afar, async () => {
    const before = audit().length, since = Date.now()
    let drops = 0, on = true, turn = 0
    // Who closes a session: the page's sockets, its reloads and the pages of this browser, against the house's audit.
    const seen: string[] = []
    const note = (what: string): void => { seen.push(`${((Date.now() - since) / 1000).toFixed(1)} s ${what}`) }
    afar.on('websocket', ws => { note('a página abriu um websocket'); ws.on('close', () => note('um websocket da página fechou')) })
    afar.on('load', () => note('a página recarregou'))
    afar.on('close', () => note('o roteiro ou o navegador fechou a página'))
    context.on('page', () => note('abriu outra página no aparelho'))
    while (Date.now() - since < STAY_S * 1_000) {
      const now = await connected(afar).catch(() => false)
      if (on && !now) drops++
      on = now
      // Ten seconds of looking, then another thing: the desks, the conversations, one conversation.
      if (now && turn % 10 === 0) {
        const what = (turn / 10) % 3
        await closeDrawer(afar)
        if (what === 0) await bar(afar, 'Mesas').tap().catch(() => undefined)
        else if (what === 1) await bar(afar, 'Conversas').tap().catch(() => undefined)
        else { const d = await desksShown(afar); await afar.evaluate(id => (window as any).__tether.switchDesk(id), d[(turn / 10) % d.length]!.id) }
      }
      turn++
      await afar.waitForTimeout(1_000)
    }
    const lines = audit().slice(before)
    // A line with `n` counts the equal ones of the window of up to 60 s before it, written as the window closes
    // (extensions/remote/daemon/audit.ts): a `session.end` count of the first 60 s may be of ends from before this check, and
    // one that began inside it has its own first line here.
    const earlier = (l: any): boolean => l.act === 'session.end' && l.n !== undefined && Date.parse(l.ts) - since < 60_000
    const bad = lines.filter(l => !earlier(l) && /limit|strike|deny|denied|refus|close/i.test(`${l.act} ${l.result}`))
    const by = new Map<string, number>()
    for (const l of bad) by.set(`${l.act}/${l.result}`, (by.get(`${l.act}/${l.result}`) ?? 0) + 1)
    for (const l of bad) console.log(`  c3 auditoria: ${JSON.stringify({ ...l, sinceStart: (Date.parse(l.ts ?? l.at) - since) / 1000 })}`)
    console.log(`  c3 na página: ${seen.join('; ') || 'nenhum websocket aberto ou fechado, nenhuma recarga'}`)
    const log = join(house.home, 'tether-remoted.log')
    const logged = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(l => Date.parse(l.slice(0, 24)) >= since && /refus|closed|limit|too-many|busy/i.test(l)) : []
    return { ok: drops === 0 && bad.length === 0 && logged.length === 0, said: `${STAY_S} s; ${drops} quedas; ${bad.length} recusas na auditoria${bad.length ? ` [${[...by].map(([k, n]) => `${k} ${n}`).join(', ')}]` : ''}; ${logged.length} linhas de recusa no registro do portal${logged[0] ? ` (ex.: ${logged[0].slice(25, 140)})` : ''}; ${lines.length} linhas de auditoria no período` }
  })

  await check('c4', afar, async () => {
    const parts: string[] = []
    let ok = true
    const act = async (what: string, run: () => Promise<string>): Promise<void> => {
      try { await closeDrawer(afar); parts.push(`${what}: ${await run()}`) } catch (e) { ok = false; parts.push(`${what}: FALHOU, ${(e as Error).message.split('\n')[0]!.slice(0, 150)}`); await screenshot(afar, shots, `c4-${what.replaceAll(' ', '-')}`).catch(() => undefined) }
    }
    await act('responder', async () => `no PC em ${await sayInRoom(afar, 'pode fechar, sim')} ms`)
    await act('aprovar', async () => {
      await openIssue(afar)
      const state = async (): Promise<string> => JSON.stringify((await ask<any>(pc, 'issues', 'read', { issue: big!.issue })).deliverables)
      const was = await state()
      const button = front(afar).getByRole('button', { name: 'Aprovar' }).first()
      await button.scrollIntoViewIfNeeded()
      const at = Date.now()
      await button.tap()
      // A box for a comment may stand between the tap and the act.
      const confirm = afar.getByRole('button', { name: 'Aprovar' }).last()
      await afar.waitForTimeout(1_000)
      if (await state() === was && await confirm.isVisible()) await confirm.tap()
      await untilTrue('the approval on the PC', async () => await state() !== was, 15_000)
      return `no PC em ${Date.now() - at} ms`
    })
    await act('parar um', async () => {
      const id = big!.slots[0]!.id
      await openByName(afar, TARGET_STOP)
      const item = afar.locator('[data-row-id="phone.stop-agent"]').first()
      await openPaneMenu(afar, item)
      const at = Date.now()
      await item.tap()
      // Stopped on the PC: its terminal got the Esc and the daemon holds no turn of it.
      await untilTrue('the agent stopped on the PC', async () => { const t = atPc().target; return t !== undefined && t.esc > 0 && t.turn !== 'busy' }, 15_000).catch(async () => {
        // Which half failed: the order not arriving, no Esc sent (the screen read as idle), or the turn left open.
        const log = join(house.home, 'promess-hook.log')
        const arrived = existsSync(log) && readFileSync(log, 'utf8').includes(`interrupt ${id}`)
        throw new Error(`não parou no PC: pedido ${arrived ? 'chegou' : 'não chegou'}; Esc ${atPc().target?.esc ?? '?'}x; turno ${atPc().target?.turn ?? '?'}; na tela: ${await controls(afar)}`)
      })
      const ms = Date.now() - at
      await afar.waitForTimeout(2_000)
      const toast = await afar.getByText('Você interrompeu', { exact: false }).first().textContent({ timeout: 2_000 }).catch(() => null)
      await screenshot(afar, shots, 'c4-parar-um')
      return `parado no PC em ${ms} ms (Esc no terminal ${atPc().target!.esc}x, turno ${atPc().target!.turn}); na tela: ${toast ? `"${toast.trim()}"` : 'nenhuma confirmação vista'}`
    })
    // The path of p28 (app/renderer/phone-stop.ts): Menu, "Parar agentes…", "Parar todos os N", "Parar agora".
    await act('parar todos', async () => {
      await closeDrawer(afar)
      await bar(afar, 'Menu').tap()
      const entry = afar.locator('#app-menu li[data-row-id="phone.stop-agents"]').first()
      if (!await entry.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) throw new Error(`sem "Parar agentes…" no Menu; há: ${await controls(afar)}`)
      const at = Date.now()
      await entry.tap()
      const all = afar.locator('#phone-drawer button[data-key="all"]').first()
      await all.waitFor({ state: 'visible', timeout: 10_000 })
      const label = (await all.textContent())?.trim()
      await all.tap()
      await afar.locator('dialog[data-dialog="phone-stop-all"] [data-choice="now"]').tap()
      const batch = async (): Promise<{ state: string }[]> => ((await house.client.request({ t: 'pause-get' }) as any).pause?.entries ?? [])
      const done = await untilTrue('every agent of the stop stopped on the PC', async () => { const e = await batch(); return e.length > 0 && e.every(x => x.state.startsWith('stopped')) }, 60_000).then(() => true, () => false)
      const entries = await batch()
      const ms = Date.now() - at
      await afar.waitForTimeout(2_000)
      const held = atPc().entries
      const count = (f: (x: (typeof held)[number]) => boolean): number => held.filter(f).length
      const states = [...new Set(held.map(x => x.state))].map(s => `${s} ${count(x => x.state === s)}`).join(', ')
      const said = `"${label}": ${entries.filter(x => x.state.startsWith('stopped')).length} de ${entries.length} parados no PC em ${ms} ms; no tetherd de teste: ${states}; receberam Esc ${count(x => x.esc > 0)}; marcados pelo daemon como interrompidos ${count(x => x.interrupted)}; com resposta do agente (stopped) ${count(x => x.state === 'stopped')}; ainda em turno ${count(x => x.turn === 'busy')}`
      if (!done) throw new Error(entries.length ? said : `"${label}": o PC não recebeu o pedido de parar`)
      return said
    })
    return { ok, said: parts.join('; ') }
  })

  await check('c5', afar, async () => {
    await openByName(afar, `#${ASKING_ROOM}`)
    await afar.evaluate(() => { (window as any).samePage = true })
    const where = async (): Promise<string> => JSON.stringify([(await desksShown(afar)).find(d => d.active)?.id, await front(afar).locator('.ch-composer-slot textarea').count() > 0])
    const before = await where()
    down = true
    for (const s of devices) s.destroy()
    await context.setOffline(true)
    const missed = await untilTrue('the loss to show', async () => await afar.locator('#conn.off').count() > 0, 20_000).then(() => true, () => false)
    await afar.waitForTimeout(8_000)
    await context.setOffline(false)
    down = false
    const at = Date.now()
    const back = await untilTrue('the way back', () => connected(afar), 90_000).then(() => Date.now() - at, () => Infinity)
    await afar.waitForTimeout(1_000)
    const same = await where() === before && await afar.evaluate(() => (window as any).samePage) === true
    return { ok: back !== Infinity && same, said: `queda ${missed ? 'avisada na tela' : 'não avisada'}; reconectou sozinho em ${back} ms; ${same ? 'mesma tela' : 'a tela mudou'}; estado ${await mode(afar)}` }
  })

  await check('c6', afar, async () => {
    const seen = async (): Promise<{ badge: string; blocks: string }> => {
      await closeDrawer(afar)
      const badge = (await bar(afar, 'Conversas').locator('.cnt').textContent().catch(() => '')) ?? ''
      await bar(afar, 'Conversas').tap()
      await afar.waitForTimeout(500)
      const blocks = (await afar.locator('.fun-block span').allTextContents()).join('|')
      await closeDrawer(afar)
      return { badge, blocks }
    }
    const before = await seen()
    writeFileSync(join(house.home, 'promess-hold'), 'on')
    try {
      await afar.waitForTimeout(15_000)
      const after = await seen()
      const act = await sayInRoom(afar, 'segure as pontas')
      const log = join(house.home, 'promess-hook.log')
      const held = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(l => l.includes(' held ')).map(l => l.split(' held ')[1]!) : []
      const kept = after.badge !== '' && after.blocks === before.blocks
      return { ok: held.length > 0 && kept && act < 5_000 && await connected(afar), said: `${held.length} pedidos secundários segurados por 60 s (${[...new Set(held)].slice(0, 6).join(', ')}); número de Conversas ${before.badge}→${after.badge}; blocos ${kept ? 'mantidos' : 'mudaram ou sumiram'}; ação no PC em ${act} ms; conexão ${await connected(afar) ? 'de pé' : 'caída'}` }
    } finally {
      // Renamed out of the way, nothing is deleted: the hold is over.
      renameSync(join(house.home, 'promess-hold'), join(house.home, `promess-hold.${Date.now()}`))
    }
  })

  await check('c7', afar, async () => {
    let taps = 0
    const tap = async (at: Locator): Promise<void> => { await at.tap(); taps++; await afar.waitForTimeout(500) }
    const block = (name: string): Locator => afar.locator(`.fun-block[aria-label^="${name}:"]`).first()
    const rows = (): Promise<string[]> => afar.locator('.fun-name').allTextContents()
    const blocks = async (): Promise<string> => (await afar.locator('.fun-block').evaluateAll(es => es.map(e => e.getAttribute('aria-label')))).join(', ')
    // A cut kept from before would hide the first screen.
    const clear = async (): Promise<void> => { if (await afar.locator('.fun-clear').isVisible()) await afar.locator('.fun-clear').tap() }
    let at = Date.now()
    await tap(bar(afar, 'Conversas'))
    await clear()
    const first = await rows()
    const target = big!.waiting.find(w => !first.includes(w.name))
    if (!target) throw new Error(`todos os que esperam estão na primeira tela: ${first.join(', ')}`)
    const row = afar.locator('.fun-row', { has: afar.locator('.fun-name', { hasText: new RegExp(`^${target.name}$`) }) }).first()
    const total = (await afar.locator('#phone-drawer h2').first().textContent())?.trim()
    at = Date.now()
    const front0 = await blocks()
    await screenshot(afar, shots, 'c7-primeira-tela')
    let afterState = ''
    for (const cut of ['Esperam você', target.label]) {
      if (await row.isVisible()) break
      if (await block(cut).count() === 0) throw new Error(`sem o bloco "${cut}" depois de ${taps} toques; blocos agora: ${await blocks() || 'nenhum'}; na primeira tela: ${front0 || 'nenhum'}`)
      await tap(block(cut))
      if (cut === 'Esperam você') { afterState = await blocks(); await screenshot(afar, shots, 'c7-depois-do-estado') }
    }
    if (!await row.isVisible()) throw new Error(`"${target.name}" (${target.label}) não aparece depois de ${taps} toques; linhas: ${(await rows()).join(', ')}`)
    await tap(row)
    const opened = await front(afar).getByText(target.name).first().isVisible().catch(() => false)
    await bar(afar, 'Conversas').tap()
    await clear()
    return { ok: taps <= 3 && opened, said: `"${target.name}" (${target.label}), fora da primeira tela: ${taps} toques, ${Date.now() - at} ms, ${opened ? 'aberta' : 'a tela do agente não apareceu'}; ${total}; blocos depois de "Esperam você": ${afterState || 'nenhum'}` }
  })

  await check('c8', afar, async () => {
    await openIssue(afar)
    await openIssue(pc, 'click')
    await afar.waitForTimeout(2_000)
    const wanted = [ISSUE_TITLE, DELIVERABLE, ...CHECKS, 'Telha de barro ou de concreto?', 'Passo 1', 'Marco']
    const text = async (p: Page): Promise<string> => ((await p.locator('.desk-layer:not(.inactive)').first().textContent()) ?? '').replace(/\s+/g, ' ')
    const [there, here] = [await text(pc), await text(afar)]
    const missing = wanted.filter(w => there.includes(w) && !here.includes(w))
    const onPc = wanted.filter(w => there.includes(w)).length
    return { ok: onPc >= 4 && missing.length === 0, said: `${onPc - missing.length} de ${onPc} trechos da issue do PC aparecem no app${missing.length ? `; faltam: ${missing.join(', ')}` : ''}` }
  })

  const agent = (i: number): string => `Agente ${String(i).padStart(3, '0')}`

  await check('d', afar, async () => {
    const id = big!.slots[108]!.id
    await openByName(afar, agent(108))
    const move = afar.locator('[data-row-id="pane.move"]').first()
    await openPaneMenu(afar, move)
    await move.tap()
    await afar.locator('#phone-drawer .fun-field').fill('Obra 20')
    await screenshot(afar, shots, 'd-mover-para')
    const at = Date.now()
    await afar.locator('#phone-drawer .fun-row', { has: afar.locator('.fun-name', { hasText: /^Obra 20$/ }) }).first().tap()
    await untilTrue('the pane in the desk chosen, on the PC', async () => (await desksShown(pc)).find(d => d.name === 'Obra 20')!.panes.includes(id), 20_000)
    return { ok: true, said: `${agent(108)} passou para Obra 20 no PC em ${Date.now() - at} ms` }
  })

  // Nine conversations of agents opened in turn, one more than a device holds open (DIRECT_OPEN_PER_DEVICE). At 390 px one
  // face is on screen at a time and leaving it closes it at the house, so the house lets none go: the first one, opened
  // again, follows by itself. The bar of a conversation let go ("Voltar a acompanhar") needs more than eight faces on screen
  // at once, a wide window: test/unit/ext.for-agents-direct-afar.test.ts covers it.
  await check('c', afar, async () => {
    const indexOf = new Map(big!.slots.map((s, i) => [s.id, i]))
    const desk = (await desksShown(pc)).map(d => d.panes.map(p => indexOf.get(p)).filter((i): i is number => i !== undefined && i > 1))
      .find(list => list.length >= 9)
    if (!desk) throw new Error('nenhuma mesa com nove agentes')
    const names = desk.slice(0, 9).map(agent)
    // A conversation for the first one: its transcript, and the session the test tetherd binds it to (promess.fake-hook.mjs).
    const slotId = big!.slots[desk[0]!]!.id, sessionId = '0d1ec7a0-0000-4000-8000-000000000162'
    const project = join(claudeDir, 'projects', encodeProjectDir(house.home))
    const says = (uuid: string, text: string): void => appendFileSync(join(project, `${sessionId}.jsonl`), `${JSON.stringify({ parentUuid: null, isSidechain: false, type: 'assistant', uuid, timestamp: new Date().toISOString(), cwd: house.home, sessionId, message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`)
    mkdirSync(project, { recursive: true })
    const run = Date.now(), first = `antes das nove ${run}`, later = `dito na volta ${run}`
    says(`a-${run}`, first)
    writeFileSync(join(house.home, 'promess-direct'), JSON.stringify({ slotId, sessionId }))
    await untilTrue('the session of the first agent', async () => ((await house.client.request({ t: 'list' })) as any).slots.some((s: any) => s.slotId === slotId && s.binding?.sessionId === sessionId), 15_000)
    const seen = (text: string): Promise<boolean> => front(afar).getByText(text).first().waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)
    await openByName(afar, names[0]!)
    if (!await seen(first)) throw new Error('a conversa do primeiro agente não abriu')
    for (const name of names.slice(1)) await openByName(afar, name)
    await openByName(afar, names[0]!)
    says(`b-${run}`, later)
    const live = await seen(later)
    const barred = await front(afar).getByRole('button', { name: 'Voltar a acompanhar' }).count()
    const failed = await front(afar).getByText('Não foi possível abrir o Direto').count()
    await screenshot(afar, shots, 'c-de-volta-ao-primeiro')
    return { ok: live && barred === 0 && failed === 0, said: `de volta ao primeiro de ${names.length} Diretos: ${live ? 'a fala nova apareceu' : 'a fala nova NÃO apareceu'}; ${barred} avisos de parada; ${failed} erros` }
  })

  const unlockIfAsked = async (): Promise<boolean> => {
    const key = afar.locator('#afar-cover [data-uv="lock"]')
    if (!await key.isVisible()) return false
    await key.tap()
    return true
  }

  await check('b', afar, async () => {
    const flag = join(house.home, 'promess-slow-act')
    await openByName(afar, `#${ASKING_ROOM}`)
    const field = front(afar).locator('.ch-composer-slot textarea').first()
    await field.fill('fecha a sala agora')
    writeFileSync(flag, 'on')
    try {
      await field.press('Enter')
      // The composer holds the line for a few seconds, with "Cancelar": it has not left the device before this.
      await afar.getByRole('button', { name: 'Enviar já' }).first().tap({ timeout: 5_000 }).catch(() => undefined)
      await afar.waitForTimeout(1_500)
      const pid = Number(readFileSync(join(house.home, 'promess-portal.pid'), 'utf8'))
      const portal = await claim(pid, { cmdIncludes: 'remoted', what: 'portal of the test house' })
      const at = Date.now()
      await killOwned(portal)
      let asked = 0
      const notice = afar.locator('.afar-unsure')
      const shown = await untilTrue('the notice', async () => { if (await unlockIfAsked()) asked++; return await notice.isVisible() }, 120_000).then(() => true, () => false)
      await screenshot(afar, shots, 'b-nao-sei-se-foi')
      const count = JSON.stringify(await ask(pc, 'channels', 'history', { channel: big!.rooms.get(ASKING_ROOM)!, limit: 20 })).split('fecha a sala agora').length - 1
      if (!shown) throw new Error(`o aviso não apareceu em 120 s; a fala está ${count} vez(es) na casa; desbloqueios pedidos: ${asked}; na tela: ${await controls(afar)}`)
      const text = (await notice.textContent())?.trim()
      await notice.getByRole('button', { name: 'Fechar' }).tap()
      return { ok: true, said: `"${text?.slice(0, 80)}" em ${Date.now() - at} ms depois de derrubar o portal; a fala está ${count} vez(es) na casa; desbloqueios pedidos: ${asked}` }
    } finally {
      renameSync(flag, `${flag}.${Date.now()}`)
    }
  })

  // Last: it moves the portal's clock past the 8 h without a gesture that the lock by fingerprint allows.
  await check('a', afar, async () => {
    writeFileSync(join(house.home, 'promess-clock'), String(8 * 3_600_000 + 60_000))
    await afar.waitForTimeout(1_500)
    const said = afar.getByText('Parado por falta de uso', { exact: false }).first()
    let how = 'sozinho'
    if (!await said.waitFor({ state: 'visible', timeout: 45_000 }).then(() => true, () => false)) {
      // Nothing asked the house by itself: the screen asks when it comes back to the front, with no gesture.
      how = 'quando a página voltou para a frente'
      await afar.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')) })
      if (!await said.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)) {
        how = 'só depois de um toque em Mesas'
        await bar(afar, 'Mesas').tap()
        await said.or(afar.locator('#afar-cover[open]')).first().waitFor({ state: 'visible', timeout: 15_000 })
      }
    }
    await screenshot(afar, shots, 'a-parado')
    const covered = await mode(afar) !== 'open'
    const kept = (await desksShown(afar)).length
    if (await said.isVisible()) await afar.getByRole('button', { name: 'Desbloquear' }).first().tap()
    await untilTrue('the screen unlocked', async () => { await unlockIfAsked(); return await connected(afar) && !await said.isVisible() }, 40_000)
    await screenshot(afar, shots, 'a-destrancado')
    return { ok: !covered && kept >= DESKS_TOTAL, said: `aviso apareceu ${how}; tela ${covered ? 'coberta' : 'à vista'} com ${kept} mesas; destrancou e voltou; prazo adiantado no relógio do portal de teste` }
  })

  machine = [
    `casa: ${AGENTS} agentes, ${CHANNELS} canais, ${DESKS_TOTAL} mesas, no ar em ${big.seconds.toFixed(1)} s (${big.steps.join('; ')})`,
    footprint(),
    `em disco: pasta da casa ${(sizeOf(house.home) / 1048576).toFixed(1)} MB, página construída ${(sizeOf(webDir) / 1048576).toFixed(1)} MB (E/S escrita inclui canais e rede, não só disco)`,
    `erros na página: ${errors.length}${errors.length ? ` (${[...new Set(errors)].slice(0, 3).join(' | ')})` : ''}`,
    `capturas: ${shots}`,
  ].join('\n')
  writeReport()
  console.log(`\n===== resultado =====\n${readFileSync(REPORT, 'utf8')}`)
}

function assertOn(r: unknown): void { if (!(r as { on?: boolean })?.on) throw new Error(`remote.on: ${JSON.stringify(r)}`) }

loadReport()
writeReport()
try {
  await main()
} catch (e) {
  console.error((e as Error).stack)
  for (const id of Object.keys(TITLES).filter(wanted)) if (/: não (rodou|terminou)/.test(lines.get(id)!)) record(id, `não rodou: ${(e as Error).message.split('\n')[0]!.slice(0, 200)}`)
  process.exitCode = 1
} finally {
  big?.stopActivity()
  big?.app.close()
  for (const s of devices) s.destroy()
  proxy.close()
  console.log(`relatório: ${REPORT}`)
  await big?.house.close()
  for (const p of owned.reverse()) await killOwned(p, { tree: true })
  if (!process.env.AFAR_SHOTS) console.log(`as capturas ficam em ${out}`)
  else await removeHome(out)
  process.exit()
}
