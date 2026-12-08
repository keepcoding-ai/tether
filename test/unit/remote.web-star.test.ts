// The person's star from the web: the Regency's and the channel's hosts offer it only while the device holds `channels`, the
// act goes by `channels.star` with no proof, the promise settles when the list shows the state (or at a short limit, with the
// app closed), and a refusal is said in words, never the code.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { register } from 'node:module'

import { STAR_KEPT_TEXT, starRefusal } from '../../remote/web/src/channel-afar-rules.ts'
import type { RemoteSource, TreeAnswer } from '../../remote/web/src/host.ts'
import type { ActOutcome, Manager } from '../../remote/web/src/manage.ts'
import { capsOf } from '../../remote/web/src/manage-rules.ts'

// The renderer's icons.ts (reached through sheet.ts -> agent-identity.ts) imports .svg files, which the bundler turns into
// strings and node cannot load; this hook does the same for the test, so the modules below are imported after it.
register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs'
export async function load(url, context, next) {
  if (url.endsWith('.svg')) return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8'))}
  return next(url, context)
}`))
const { fakeHouse } = await import('../../remote/web/bench/page/fake.ts')
const { ChannelAfar } = await import('../../remote/web/src/channel-afar.ts')
const { RemoteHouse, SourceRefused, remoteChannelHost, remoteRegencyHost } = await import('../../remote/web/src/host.ts')

const tick = (ms = 0): Promise<void> => new Promise(done => setTimeout(done, ms))
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await tick() }
const parts = { mount: () => undefined, quick: { open: () => {}, toggle: () => {}, shown: () => undefined, close: () => {} }, visible: () => true }

/** A house whose tree carries the stars the test sets (what the app publishes), and says when it is closed. */
function starSource(o: { live?: boolean } = {}): { source: RemoteSource; starred: Set<string>; publish(): void; trees: () => number } {
  const base = fakeHouse()
  const starred = new Set<string>()
  let trees = 0
  const source: RemoteSource = {
    ...base,
    tree: async (): Promise<TreeAnswer> => {
      trees++
      const t = await base.tree()
      return { ...t, live: o.live !== false, input: { ...t.input, channels: t.input.channels.map(c => (starred.has(c.id) ? { ...c, starred: true as const } : c)) } }
    },
  }
  return { source, starred, publish: () => base.notify({ what: 'regency' }), trees: () => trees }
}

interface Fake { manager: Manager; acts: Array<{ op: string; body: Record<string, unknown>; opts: unknown }>; caps: { channels: boolean }; result: { value: ActOutcome } }
function fakeManager(channels = true): Fake {
  const caps = { ...capsOf(['channels'], true), channels }
  const result: { value: ActOutcome } = { value: { ok: true, body: { starred: true } } }
  const acts: Fake['acts'] = []
  const manager = {
    get caps() { return caps },
    act: async (op: string, body: Record<string, unknown>, opts?: unknown) => { acts.push({ op, body, opts }); return result.value },
  } as unknown as Manager
  return { manager, acts, caps, result }
}

const afarOf = (house: RemoteHouse, f: Fake, said: string[], starWaitMs = 40): ChannelAfar =>
  new ChannelAfar({ house, manager: f.manager, tier: () => 'desktop', say: t => said.push(t), starWaitMs })

describe('the star is offered only to a device that may', () => {
  test('without `channels` neither host has it; with it both do; it follows the scope without a reload', async () => {
    const { source } = starSource()
    const house = new RemoteHouse(source)
    house.start()
    await settle()
    const f = fakeManager(false)
    const afar = afarOf(house, f, [])
    const talk = {} as never
    const channelHost = remoteChannelHost(house, { quick: () => {} }, talk, undefined, afar)
    const regency = remoteRegencyHost(house, { ...parts, manage: { star: { can: () => afar.canStar(), put: (id: string) => afar.starPane(id, true) } } as never })
    assert.equal(channelHost.star, undefined)
    assert.equal(regency.star, undefined)
    f.caps.channels = true
    assert.equal(typeof channelHost.star, 'function')
    assert.equal(typeof regency.star, 'function')
    f.caps.channels = false
    assert.equal(channelHost.star, undefined, 'read at each paint: the scope going away takes the star away')
    const reading = remoteRegencyHost(house, parts)
    assert.equal(reading.star, undefined, 'a device that only reads has none')
  })
})

describe('the star needs the tree', () => {
  const treeless = (): { source: RemoteSource; grant(): void } => {
    const { source } = starSource()
    let granted = false
    return {
      source: { ...source, tree: async () => { if (!granted) throw new SourceRefused('no-scope'); return source.tree() } },
      grant: () => { granted = true },
    }
  }

  test('with `channels` and no tree nothing is offered and no act goes; the tree arriving turns it on', async () => {
    const t = treeless()
    const house = new RemoteHouse(t.source)
    house.start()
    await settle()
    assert.equal(house.hasTree, false)
    const f = fakeManager(true)
    const afar = afarOf(house, f, [])
    const channelHost = remoteChannelHost(house, { quick: () => {} }, {} as never, undefined, afar)
    const regency = remoteRegencyHost(house, { ...parts, manage: { star: { can: () => afar.canStar(), put: (id: string) => afar.starPane(id, true) } } as never })
    assert.equal(afar.canStar(), false)
    assert.equal(channelHost.star, undefined)
    assert.equal(regency.star, undefined)
    const r = await afar.star('obra', true)
    assert.ok('refusal' in r)
    assert.notEqual(r.refusal, 'Este aparelho não tem permissão para isso.', 'the device has `channels`: it is not told it lacks permission')
    await afar.starPane('obra', true).catch(() => undefined)
    assert.deepEqual(f.acts, [])
    t.grant()
    house.touchViews()
    await (house as unknown as { readTree(): Promise<void> }).readTree()
    assert.equal(afar.canStar(), true)
    assert.equal(typeof channelHost.star, 'function')
    assert.equal(typeof regency.star, 'function')
  })

  test('with a kept tree and the app closed the star is still offered', async () => {
    const { source } = starSource({ live: false })
    const house = new RemoteHouse(source)
    house.start()
    await settle()
    assert.equal(house.live, false)
    assert.equal(afarOf(house, fakeManager(true), []).canStar(), true)
  })
})

describe('the act and the wait for the list', () => {
  test('goes by channels.star with channel and on, without proof; settles when the list shows it', async () => {
    const s = starSource()
    const house = new RemoteHouse(s.source)
    house.start()
    await settle()
    const f = fakeManager()
    f.result.value = { ok: true, body: { starred: true } }
    const afar = afarOf(house, f, [], 2000)
    let done = false
    const p = afar.star('obra', true).then(r => { done = true; return r })
    await tick(30)
    assert.deepEqual(f.acts, [{ op: 'channels.star', body: { channel: 'obra', on: true }, opts: {} }])
    assert.equal(done, false, 'nothing settles before the list shows the star')
    assert.equal(house.showsStar('obra', true), false)
    s.starred.add('obra')
    s.publish()
    assert.deepEqual(await p, { ok: true })
    assert.equal(house.showsStar('obra', true), true, 'the list has it when the promise settles')
  })

  test('takes the star off the same way; waits on the state the house ended in, not on the one asked', async () => {
    const s = starSource()
    s.starred.add('obra')
    const house = new RemoteHouse(s.source)
    house.start()
    await settle()
    const f = fakeManager()
    f.result.value = { ok: true, body: { starred: true } }
    const said: string[] = []
    // Asked to take it off, the house says it is still on (another hand put it back): the list already shows that.
    assert.deepEqual(await afarOf(house, f, said).star('obra', false), { ok: true })
    assert.deepEqual(f.acts[0]!.body, { channel: 'obra', on: false })
    assert.deepEqual(said, [])
  })

  test('past the limit it settles anyway (one wait, no loop), and the screen follows the data later', async () => {
    const s = starSource()
    const house = new RemoteHouse(s.source)
    house.start()
    await settle()
    const f = fakeManager()
    const said: string[] = []
    const t0 = Date.now()
    assert.deepEqual(await afarOf(house, f, said, 30).star('obra', true), { ok: true })
    assert.ok(Date.now() - t0 >= 25)
    assert.deepEqual(said, [], 'the app is open: the list is just late, nothing is said')
    s.starred.add('obra')
    s.publish()
    await settle()
    assert.equal(house.showsStar('obra', true), true)
  })

  test('the app closed: the tree does not change; the person is told it is kept and what shows meanwhile is the old state', async () => {
    const s = starSource({ live: false })
    const house = new RemoteHouse(s.source)
    house.start()
    await settle()
    const f = fakeManager()
    const said: string[] = []
    assert.deepEqual(await afarOf(house, f, said, 30).star('extra', true), { ok: true })
    assert.deepEqual(said, [STAR_KEPT_TEXT])
    assert.equal(house.input().channels.find(c => c.id === 'extra')?.starred, undefined, 'no parallel state: the list is the tree\'s')
  })

  test('whenStarred: already shown settles at once; a tree read again that shows it settles before the limit', async () => {
    const s = starSource()
    s.starred.add('obra')
    const house = new RemoteHouse(s.source)
    house.start()
    await settle()
    const before = s.trees()
    assert.equal(await house.whenStarred('obra', true, 5000), true)
    assert.equal(s.trees(), before, 'no reading when the list already has it')
    s.starred.add('extra')
    assert.equal(await house.whenStarred('extra', true, 5000), true, 'asks the tree again and settles on it')
    assert.equal(await house.whenStarred('migra', true, 20), false)
  })
})

describe('the refusals are said in words, without the code', () => {
  test('unknown-op (an old portal) and failed (a new portal over an old tetherd)', () => {
    assert.equal(starRefusal('unknown-op'), 'O tether deste computador ainda não sabe guardar favoritos. Atualize e reinicie o tether.')
    assert.match(starRefusal('failed'), /atualize e reinicie o tether/)
    assert.doesNotMatch(starRefusal('failed'), /failed/)
  })

  test('forbidden, no connection, the pace, a channel gone: the web\'s words; the other gestures\' texts stay as they were', () => {
    assert.equal(starRefusal('no-scope'), 'Este aparelho não tem permissão para isso.')
    assert.equal(starRefusal('cut'), 'A conexão caiu antes da resposta. Pode ter feito: a tela mostra quando a máquina voltar.')
    assert.equal(starRefusal('timeout'), 'A máquina não respondeu a tempo. Pode ter feito: a tela mostra quando ela contar.')
    assert.match(starRefusal('unknown-channel'), /canal/i)
  })

  test('the act\'s refusal comes back as `refusal` (the host says it); cancelled is a notice, not a refusal', async () => {
    const { source } = starSource()
    const house = new RemoteHouse(source)
    house.start()
    await settle()
    const f = fakeManager()
    const said: string[] = []
    const afar = afarOf(house, f, said)
    f.result.value = { ok: false, code: 'unknown-op' }
    assert.deepEqual(await afar.star('obra', true), { refusal: starRefusal('unknown-op') })
    f.result.value = { ok: false, code: 'failed' }
    assert.deepEqual(await afar.star('obra', true), { refusal: starRefusal('failed') })
    f.result.value = { ok: false, code: 'no-scope' }
    assert.deepEqual(await afar.star('obra', true), { refusal: starRefusal('no-scope') })
    f.result.value = { ok: false, code: 'cancelled' }
    assert.deepEqual(await afar.star('obra', true), { ok: true })
    assert.deepEqual(said, ['A biometria foi cancelada. Nada foi feito.'])
    f.caps.channels = false
    assert.deepEqual(await afar.star('obra', true), { refusal: 'Este aparelho não tem permissão para isso.' })
  })
})
