// The app's own screen afar, by the real road: a throwaway house with the `remote` extension and its portal, a REAL local
// relay (remote/relay, its own process), the web client as published (remote/web/build.mjs --afar, served by serve.mjs) and
// plain Chrome with a virtual authenticator. The device pairs, protects itself, is unlocked and opens the desks; the changes
// are made on the PC's own page. Then: a desk born, renamed and closed on the PC shows afar; muted or removed in a channel,
// the person comes back from the screen afar; what the page holds names no path; the house goes away and comes back (locked
// again: the cover over the same screen); unpaired, nothing is left here.
// AFAR_SHOTS=<folder> keeps the captures.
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

test('the app\'s own screen over the real relay: the desks of the house, live, locked and unpaired', { timeout: 420_000 }, async () => {
  const shots = process.env.AFAR_SHOTS ?? join(out, 'shots')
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
  const pc = await house.open('pc')

  // A phone with a fingerprint reader that answers by itself.
  const afar = await house.blank({ width: 1440, height: 900 })
  const lost: string[] = []
  afar.on('pageerror', e => lost.push(String(e)))
  afar.on('console', m => { if (m.type() === 'error') lost.push(m.text()) })
  const cdp = await afar.context().newCDPSession(afar)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  const unlock = async (): Promise<void> => {
    await untilTrue('the cover to ask who it is', async () => await mode(afar) === 'locked', 60_000)
    await afar.click('#afar-cover [data-uv="lock"]')
    await untilTrue('the screen', async () => await mode(afar) === 'open', 60_000)
  }
  await afar.goto(url)
  await pair(afar)
  await afar.click('#guard-protect')
  // Protected and unlocked on the page that pairs, it goes to `/`. The device stays unlocked at the house: nothing is asked again.
  await afar.waitForSelector('#conn.on', { state: 'attached', timeout: 60_000 }).catch(async e => { throw new Error(`${e}\n${await mode(afar)} ${await afar.textContent('#afar-cover')}\n${lost.join('\n')}`) })
  assert.equal(new URL(afar.url()).pathname, '/')
  const same = async (what: string): Promise<void> => {
    await untilTrue(what, async () => await desks(afar) === await desks(pc)).catch(async e => { throw new Error(`${e}\nPC:   ${await desks(pc)}\nafar: ${await desks(afar)}\n${lost.join('\n')}`) })
  }
  await same('the desks of the PC')
  assert.ok((await desksShown(afar)).some(d => d.name === DESKS.channel && d.panes.length === 1))
  for (const width of [390, 1024, 1440]) {
    await afar.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    for (const d of await desksShown(afar)) {
      await t(afar, 'switchDesk', d.id)
      await afar.waitForTimeout(400)
      await screenshot(afar, shots, `relay-${width}-${d.name.replaceAll(' ', '-')}`)
    }
  }

  // Live: born, renamed, a pane that moves, closed.
  const born = await t<string>(pc, 'createDesk', 'after')
  await t(pc, 'renameDesk', born, 'Reforma')
  await untilTrue('the desk born on the PC', async () => (await desksShown(afar)).some(d => d.name === 'Reforma'))
  const split = (await desksShown(pc)).find(d => d.name === DESKS.split)!
  await t(pc, 'movePaneToDesk', split.panes[0], born)
  await same('the pane that moved')
  await screenshot(afar, shots, 'relay-2-moved')

  // What an extension keeps on a desk, of the closed list: written on the PC, heard afar as tetherd says it; any other, never.
  await afar.evaluate(() => { const w = window as any; w.heard = []; w.tether.onEvent((e: any) => { if (e.t === 'object') w.heard.push([e.ext, e.kind, e.objectId, e.key, e.value?.owner]) }) })
  const keep = (ext: string, key: string, value?: unknown): Promise<unknown> => app!.request({ t: 'object-set', ext, kind: 'desk', objectId: born, key, ...(value ? { value } : {}) })
  await keep('for-agents', 'secret', { owner: 'x' })
  await keep('for-agents', 'owner', { owner: split.panes[1], since: new Date().toISOString(), givenBy: 'user' })
  const heard = (): Promise<unknown[]> => afar.evaluate(() => (window as any).heard)
  await untilTrue('the owner of the desk', async () => (await heard()).length > 0)
  assert.deepEqual(await heard(), [['for-agents', 'desk', born, 'owner', split.panes[1]]])
  await keep('for-agents', 'owner')
  await untilTrue('the desk with no owner', async () => (await heard()).length === 2)

  // Muted or removed in a channel, the person comes back by herself, on the phone; who owns it does not move. The seeded
  // panes are shells, and a shell owns no channel: the owner stays the person.
  const ask = async (name: string, args: Record<string, unknown> = {}): Promise<any> => (await app!.request({ t: 'ext-request', ext: 'channels', name, args })).result
  const seeded = async (): Promise<any> => (await ask('list')).channels.find((c: { name: string }) => c.name === 'obra')
  const { id: channel, owner } = await seeded()
  await afar.setViewportSize({ width: 390, height: 844 })
  await t(afar, 'switchDesk', (await desksShown(afar)).find(d => d.name === DESKS.channel)!.id)
  for (const [out, button] of [['mute', 'Devolver minha voz'], ['remove', 'Voltar ao canal']] as const) {
    await ask(out, { channel, agent: 'user' })
    const back = afar.locator('.ch-composer-slot .ch-barred-back', { hasText: button })
    await back.waitFor()
    await screenshot(afar, shots, `relay-390-channel-${out}`)
    await back.click()
    await afar.waitForSelector('.ch-composer-slot textarea')
    await afar.waitForSelector('.ch-composer-slot .ch-barred', { state: 'detached' })
    const now = await seeded()
    assert.equal(now.person, undefined, out)
    assert.deepEqual(now.owner, owner, out)
  }
  await afar.setViewportSize({ width: 1440, height: 900 })

  // What the page can ask of the house names no folder of it, nor gives a thing with no line.
  const held = await afar.evaluate(async () => {
    const ask = (b: unknown): Promise<unknown> => (window as any).tether.request(b)
    return JSON.stringify([await ask({ t: 'list' }), await ask({ t: 'desks-get' }), await ask({ t: 'object-get', ext: 'for-agents' }), await ask({ t: 'agent-names' }), await ask({ t: 'habits' })])
  })
  for (const no of [house.home, tmpdir()]) assert.ok(!held.toLowerCase().includes(JSON.stringify(no).slice(1, -1).toLowerCase()), 'a folder of the machine crossed')
  assert.doesNotMatch(held, /[a-z]:\\\\/i)
  assert.equal((await afar.evaluate(() => (window as any).tether.request({ t: 'create', kind: 'shell', cwd: 'C:\\' }))).code, 'afar')

  // The house goes and comes back: its memory of the unlock went with it. Under the cover it is the same page.
  await afar.evaluate(() => { (window as any).samePage = true })
  await remote('remote.off')
  await afar.waitForSelector('#conn.off', { state: 'attached', timeout: 30_000 })
  await t(pc, 'renameDesk', born, 'Reforma da sala')
  await on()
  await unlock()
  await same('what changed while the house was away')
  assert.equal(await afar.evaluate(() => (window as any).samePage), true)
  await screenshot(afar, shots, 'relay-3-back')

  // Unpaired at the machine: back to pairing, with nothing of this screen kept here.
  await afar.evaluate(() => (window as any).tether.setTheme('light'))
  const kept = (): Promise<number> => afar.evaluate(() => new Promise<number>((done, fail) => {
    const r = indexedDB.open('tether-afar')
    r.onerror = () => fail(r.error)
    r.onsuccess = () => {
      const [name] = r.result.objectStoreNames
      if (!name) { r.result.close(); done(0); return }
      const q = r.result.transaction(name).objectStore(name).count()
      q.onsuccess = () => { r.result.close(); done(q.result) }
    }
  }))
  await untilTrue('the theme kept on the device', async () => await kept() === 1)
  const device = (await remote('device.list')).devices.find((d: { state: string }) => d.state !== 'revoked')
  await remote('device.revoke', { device: device.id })
  await afar.waitForSelector('#pair-code', { timeout: 30_000 })
  assert.equal(await kept(), 0)
  // What is still pending in the classification (src/remote/afar/) is refused in these words, and a screen may log it.
  assert.deepEqual(lost.filter(l => !/WebSocket|ERR_CONNECTION|Isto ainda não funciona de longe/.test(l)), [])
})
