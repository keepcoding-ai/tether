// A big house afar, against the REAL limits of its portal (src/remoted/limits.ts): 180 channels, 120 of them with something
// unread, and 40 desks of channels and agents, over the local relay and the page as published. It opens, a conversation and an
// issue are opened, it is reloaded once, its connection is cut once (a phone that comes back) and it stays. Nothing may be refused for being too
// much (`limit.*` in the house's audit), the session never closes, and what the person opens shows at once.
// AFAR_SHOTS=<folder> keeps the captures. What it counted is printed at the end, also when it fails.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import type { Page } from 'playwright-core'
import { openStore } from '../../../extensions/channels/daemon/store.ts'
import { USER } from '../../../extensions/channels/rules.ts'
import { DaemonClient } from '../../../src/daemon/client.ts'
import { fsIo } from '../../../src/daemon/ext-io.ts'
import { opByCode } from '../../../src/remote/index.ts'
import { LIMITS } from '../../../src/remoted/limits.ts'
import { claim, killOwned, type Owned } from '../../kill.ts'
import { removeHome } from '../../unit/daemon.basics.ts'
import { root, seedIssue, untilTrue } from '../boards-kit.ts'
import { DESKS, desksShown, House, screenshot } from './house.ts'

const CHANNELS = 180, UNREAD = 120, BIG_DESKS = 40, AGENTS = 8, ISSUES = 12
/** The channel whose last line is to the person, in no desk: who needs her. */
const CALLS = 150
const STAY_MS = 80_000
const SHOWS_MS = 5_000

const out = mkdtempSync(join(tmpdir(), 'tether-afar-big-'))
const owned: Owned[] = []
let house: House | undefined, app: DaemonClient | undefined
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

async function serve(args: string[]): Promise<void> {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(TETHER_|CLAUDE|NODE_TEST_CONTEXT)/i.test(k)) env[k] = v
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  let text = ''
  child.stdout!.on('data', d => { text += d })
  owned.push(await claim(child.pid!, { cmdIncludes: args[0]!, what: args[0]! }))
  await untilTrue(`${args[0]} to listen`, async () => text.includes('.listening"'), 30_000)
}

/** A `claude` with no LLM, as in afar.live-desks. */
function standInClaude(): void {
  const agent = resolve(import.meta.dirname, '..', '..', 'fixtures', 'channels', 'agent.cjs')
  const env = { ECHO_LOG: join(out, 'echo.log'), CHAN_LOG: join(out, 'chan.log'), OPEN_STREAM: '1' }
  const win = process.platform === 'win32'
  const lines = win ? ['@echo off', ...Object.entries(env).map(([k, v]) => `set "${k}=${v}"`), `"${process.execPath}" "${agent}" %*`] : ['#!/bin/sh', ...Object.entries(env).map(([k, v]) => `export ${k}='${v}'`), `exec '${process.execPath}' '${agent}' "$@"`]
  writeFileSync(join(out, win ? 'claude.cmd' : 'claude'), lines.join(win ? '\r\n' : '\n') + '\n', { mode: 0o755 })
  process.env.PATH = `${out}${delimiter}${process.env.PATH}`
}

const rooms: string[] = [], issues: string[] = []
async function seedChannels(home: string): Promise<void> {
  const store = await openStore(fsIo, home)
  for (let i = 0; i < CHANNELS; i++) {
    const made = await store.create({ name: `sala-${i}`, owner: { kind: 'user' }, createdBy: USER })
    assert.ok(made.ok)
    const id = made.channel.id
    rooms.push(id)
    assert.ok((await store.join(id, 'a1b2c3d4', 'conferente', 'user')).ok)
    for (let n = 1; n <= 12; n++) await store.append(id, { kind: 'message', from: { seat: 'a1b2c3d4', id: 'a1b2c3d4', name: 'conferente', role: 'member' }, ...(i === CALLS && n === 12 ? { to: [userInfo().username, 'usuário'] } : {}), body: `fala ${n} da sala ${i}: ${'a parede do fundo levou a segunda demão. '.repeat(8)}` })
    if (i >= UNREAD && i !== CALLS) store.markSeen(id, 12)
  }
  await store.flush()
  for (let n = 2; n < 2 + ISSUES; n++) issues.push(seedIssue(home, n, `Assunto ${n}`, 'doing').id)
}

/** The published page also says each request it puts on the wire, for the count: nothing of the product changes. */
function countRequests(dir: string): void {
  let put = 0
  for (const f of readdirSync(join(dir, 'afar')).filter(f => f.endsWith('.js'))) {
    const path = join(dir, 'afar', f), js = readFileSync(path, 'utf8')
    const next = js.replace(/\(([\w$]+),[\w$]+(?:=\{\})?,[\w$]+(?:=\{\})?\)\{(?=(?:let|const|var) [\w$]+=this\.#[\w$]+\+\+)/g, (m, op) => { put++; return `${m}(globalThis.__asked??=[]).push([Date.now(),${op}]);` })
    if (next !== js) writeFileSync(path, next)
  }
  assert.equal(put, 1, 'the one place where a request leaves')
}

const remote = async (name: string, args?: Record<string, unknown>): Promise<any> => (await app!.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result
const t = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> => page.evaluate(([n, a]) => (window as any).__tether[n as string](...(a as unknown[])), [name, args] as const) as Promise<T>
const mode = (page: Page): Promise<string | undefined> => page.evaluate(() => document.body.dataset.afar)
const FREE = new Set(['channels.file', 'channels.upload', 'peek.browser.part', 'peek.terminal.input'])
const counted = async (page: Page): Promise<{ at: number; op: string }[]> => (await page.evaluate(() => (window as any).__asked as [number, number][] ?? [])).map(([at, op]) => ({ at, op: opByCode(op)?.name ?? String(op) })).filter(r => !FREE.has(r.op))
const byOp = (rows: { op: string }[]): string => { const n = new Map<string, number>(); for (const r of rows) n.set(r.op, (n.get(r.op) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(([op, c]) => `${op} ${c}`).join(', ') }

test('a house of 180 channels and 40 desks opens afar and stays, within the limits of its portal', { timeout: 900_000 }, async () => {
  const shots = process.env.AFAR_SHOTS ?? join(out, 'shots')
  const [webPort, relayPort] = [await freePort(), await freePort()]
  const url = `http://localhost:${webPort}/`, relay = `ws://localhost:${relayPort}`
  execFileSync(process.execPath, ['remote/web/build.mjs', '--afar', '--relay', relay, '--out', out], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
  countRequests(out)
  await serve(['remote/web/serve.mjs', '--dir', out, '--port', String(webPort)])
  await serve(['remote/relay/src/main.ts', 'serve', '--port', String(relayPort), '--aud', `localhost:${relayPort}`, '--origins', new URL(url).origin])
  standInClaude()
  house = await House.start({ remote: true, env: { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(out, 'notices.txt') }, prepare: seedChannels })
  app = await DaemonClient.open(house.pipe, 'app', { home: house.home })
  const audit = (): any[] => { const f = join(house!.home, 'remote', 'audit.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [] }

  // The desks, on the PC's own page: three channels each, and an agent in some.
  const pc = await house.open('pc')
  await pc.waitForFunction(id => (window as any).__tether.ext.channels?.status?.().rows.some((r: { id: string }) => r.id === id), rooms.at(-1)!)
  const big: string[] = []
  for (let d = 0; d < BIG_DESKS; d++) {
    const desk = await t<string>(pc, 'createDesk', 'after')
    big.push(desk)
    await t(pc, 'renameDesk', desk, `Obra ${d}`)
    await t(pc, 'switchDesk', desk)
    if (d < AGENTS) await pc.evaluate(([id, cwd]) => (window as any).__tether.createSlotOn({ deskId: id, kind: 'claude', cwd }), [desk, house.home] as const)
    const issue = issues[d - AGENTS]
    if (issue) await pc.evaluate(u => (window as any).__afarPush('tether:link', u), `tether://issue/${issue}`)
    for (const room of rooms.slice(d * 3, d * 3 + 3)) await pc.evaluate(u => (window as any).__afarPush('tether:link', u), `tether://channel/${room}`)
    await untilTrue(`the panes of desk ${d}`, async () => (await desksShown(pc)).find(x => x.id === desk)!.panes.length >= 3 + (d < AGENTS || issue ? 1 : 0), 30_000)
  }
  await t(pc, 'switchDesk', big[0])
  // The last channel opened in each desk was seen there: what still waits is the PC's own count.
  const unread = await pc.evaluate(ids => ids.filter(id => (window as any).__tether.ext.channels.marks(id).unread > 0), rooms)
  assert.ok(unread.length > 60, `${unread.length} unread`)
  assert.equal(await pc.evaluate(id => (window as any).__tether.ext.channels.marks(id).toMe, rooms[CALLS]!), 1, 'the call, on the PC')

  assert.deepEqual(await remote('remote.on', { relayUrl: `${relay}/v1/house`, webUrl: url }), { on: true })
  await untilTrue('the house at the relay', async () => (await remote('remote.status')).link === 'up', 30_000)
  const afar = await house.blank({ width: 1440, height: 900 })
  const cdp = await afar.context().newCDPSession(afar)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await afar.addInitScript(() => { const W = WebSocket; (window as any).socks = []; (window as any).WebSocket = class extends W { constructor(...a: [string]) { super(...a); (window as any).socks.push(this) } }
    const watch = setInterval(() => { if ((window as any).__tether?.ext?.channels?.status?.().toMe > 0) { (window as any).needsAt = Date.now(); clearInterval(watch) } }, 50) })
  await afar.goto(url)
  await afar.waitForSelector('#pair-code')
  const { code, pairId } = await remote('pair.begin')
  await afar.fill('#pair-code', String(code))
  await afar.click('button[type="submit"]')
  const digits = (await (await afar.waitForSelector('.sas')).textContent())!.replace(/\s/g, '')
  await untilTrue('the machine to wait for the digits', async () => (await remote('pair.state', { pairId })).state === 'waiting-sas')
  await remote('pair.sas', { pairId, digits })
  const from = Date.now()
  await afar.click('#guard-protect')

  const said: string[] = []
  let drops = 0, marked: number | undefined
  const all: { at: number; op: string }[] = []
  /** Looks at the page every quarter of a second until `ms` passed since `start`. */
  const stay = async (start: number, ms: number): Promise<void> => {
    let on = true
    while (Date.now() - start < ms) {
      const now = await afar.evaluate(ids => ({ on: document.querySelector('#conn.on') !== null && document.body.dataset.afar === 'open', marks: ids.filter(id => (window as any).__tether?.ext.channels?.marks?.(id).unread > 0).length }), unread).catch(() => ({ on, marks: 0 }))
      if (on && !now.on) { drops++; said.push(`dropped ${Math.round((Date.now() - start) / 1000)} s after opening`) }
      on = now.on
      // The channels on screen are read by being seen.
      if (marked === undefined && now.marks >= unread.length - 6) marked = Date.now() - start
      await afar.waitForTimeout(250)
    }
  }
  /** Goes to a desk and says how long its text took to show. */
  const shows = async (what: string, desk: string, text: string): Promise<number> => {
    const at = Date.now()
    await t(afar, 'switchDesk', desk)
    const ok = await afar.locator('.desk-layer:not(.inactive)').getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)
    const took = ok ? Date.now() - at : Infinity
    said.push(`${what}: ${took} ms`)
    return took
  }
  const times: number[] = []
  try {
    await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
    const opened = Date.now()
    said.push(`opened in ${opened - from} ms`)
    const needs = async (since: number): Promise<number> => Number(await (await afar.waitForFunction(() => (window as any).needsAt, undefined, { timeout: 20_000 })).jsonValue()) - since
    times.push(await needs(from))
    said.push(`who needs the person, first opening: ${times.at(-1)} ms`)
    await stay(opened, 10_000)
    await screenshot(afar, shots, 'big-1-open')
    const issue = (await desksShown(afar)).find(d => d.name === DESKS.issue)!
    times.push(await shows('a conversation', big[20]!, 'da sala 60'))
    times.push(await shows('an issue', issue.id, 'Pintar a sala'))
    await screenshot(afar, shots, 'big-2-issue')
    await stay(opened, STAY_MS)
    said.push(`marks of the ${unread.length} unread channels: ${marked ?? '-'} ms after opening`)
    all.push(...await counted(afar))

    marked = undefined
    const again = Date.now()
    await afar.reload()
    await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
    said.push(`opened again in ${Date.now() - again} ms`)
    times.push(await needs(again))
    said.push(`who needs the person, after the reload: ${times.at(-1)} ms`)
    times.push(await shows('a conversation after the reload', big[21]!, 'da sala 63'))
    await stay(again, STAY_MS)
    said.push(`marks after the reload: ${marked ?? '-'} ms`)
    // An act with the background's share spent and more of it waiting: a line said in the channel on screen.
    await afar.evaluate(ids => { (window as any).late = 0; for (const channel of ids) { (window as any).late++; const less = (): void => { (window as any).late-- }; void (window as any).tether.request({ t: 'ext-request', ext: 'channels', name: 'asks', args: { channel } }).then(less, less) } }, rooms.slice(100, 160))
    await afar.waitForTimeout(3_000)
    const late = await afar.evaluate(() => (window as any).late as number)
    assert.ok(late > 20, `${late} background reads wait`)
    await afar.locator('.desk-layer:not(.inactive) .ch-composer-slot textarea').first().fill('pare a obra agora')
    const act = Date.now()
    await afar.keyboard.press('Enter')
    await untilTrue('the line in the house', async () => JSON.stringify((await app!.request({ t: 'ext-request', ext: 'channels', name: 'history', args: { channel: rooms[63], limit: 3 } }) as any).result).includes('pare a obra agora'), 20_000)
    times.push(Date.now() - act)
    said.push(`an act with ${late} background reads waiting: ${times.at(-1)} ms`)
    const before = (await counted(afar)).length, left = Date.now()
    await afar.evaluate(() => { (window as any).samePage = true; for (const s of (window as any).socks) s.close() })
    assert.equal(await mode(afar), 'open', 'nothing covers the screen')
    await untilTrue('the connection to be missed', async () => await afar.locator('#conn.off').count() > 0, 10_000)
    await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 })
    said.push(`back after a cut in ${Date.now() - left} ms`)
    await afar.waitForTimeout(8_000)
    assert.equal(await afar.evaluate(() => (window as any).samePage), true)
    const back = (await counted(afar)).slice(before)
    said.push(`a return: ${back.length} requests: ${byOp(back)}`)
    assert.ok(back.length < 40, 'a return does not read the house again')
    await screenshot(afar, shots, 'big-3-again')
  } finally {
    all.push(...await counted(afar).catch(() => []))
    const first = all[0]?.at ?? 0
    const minute = all.filter(r => r.at - first < 60_000)
    let most = 0
    for (let i = 0, j = 0; j < all.length; j++) { while (all[j]!.at - all[i]!.at >= 60_000) i++; most = Math.max(most, j - i + 1) }
    const limits = audit().filter(l => String(l.op ?? l.act ?? '').startsWith('limit.') || JSON.stringify(l).includes('"limit.'))
    console.log([...said, `first 10 s: ${all.filter(r => r.at - first < 10_000).length} requests`, `first minute: ${minute.length} requests: ${byOp(minute)}`, `most in any minute: ${most}`, `drops: ${drops}`, `refused for the limit: ${limits.length}`, ...limits.slice(0, 5).map(l => JSON.stringify(l))].join('\n'))
    assert.deepEqual(limits, [])
    assert.ok(most <= LIMITS.reqPerDevicePerMin)
  }
  assert.equal(drops, 0, 'the session never closed')
  assert.equal(await mode(afar), 'open')
  assert.ok(marked !== undefined, 'the marks came')
  for (const ms of times) assert.ok(ms < SHOWS_MS, said.join('\n'))
})
