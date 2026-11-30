// The channel of a new effort while it is being made (`channelPending`): on the screen's view from the effort's first event
// until the making ends, however it ends; in memory only, so nothing on disk and nothing after a restart. The real store and
// operations over a temporary home; the channels are faked (their answer comes when the test says).
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { ExtRequestContext } from '../../src/daemon/door/types.ts'
import { emitChanges, type EffortEvent } from '../../extensions/efforts/daemon.ts'
import { createEffort, listEfforts, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore, type EffortsStore } from '../../extensions/efforts/daemon/store.ts'
import type { Author, Effort, ScreenSummary } from '../../extensions/efforts/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })
const ANA: Author = { id: 'a1', name: 'Ana' }
const slot = { slotId: 'a1', kind: 'claude', name: 'Ana', cwd: '/x' } as unknown as SlotState

type Opened = { ok: true; channel: { id: string } } | { ok: false; error: string }
interface Setup {
  home: string
  store: EffortsStore
  ctx: EffortsCtx
  /** What the screen hears, in order: the effort's channel and whether it is pending. */
  heard: { channel?: string; pending: boolean }[]
  opened: PromiseWithResolvers<Opened>
  /** The channels were asked to open one. */
  asked: PromiseWithResolvers<void>
  screenList(): Promise<ScreenSummary[]>
}

async function setup(over: { channels?: EffortsCtx['channels']; io?: typeof fsIo } = {}): Promise<Setup> {
  const home = await mkdtemp(join(tmpdir(), 'tether-efforts-pending-'))
  homes.push(home)
  const store = openEffortsStore({ io: over.io ?? fsIo, home })
  await store.ready
  const opened = Promise.withResolvers<Opened>()
  const asked = Promise.withResolvers<void>()
  const channels = { linked: { open: () => { asked.resolve(); return opened.promise } }, nameOf: () => 'Guga' }
  const ctx: EffortsCtx = {
    store, slots: { get: (id: string) => (id === 'a1' ? slot : undefined), list: () => [slot] } as never,
    channels: over.channels ?? (() => Promise.resolve(channels as never)), log: () => {},
  }
  const heard: Setup['heard'] = []
  emitChanges({ events: { emit: (name: string, payload: unknown) => {
    const s = (payload as EffortEvent).summary
    if (name === 'effort' && s) heard.push({ ...(s.channel ? { channel: s.channel } : {}), pending: s.channelPending === true })
  } }, log: () => {} } as never, ctx)
  const handlers = new Map<string, (args: unknown, ctx: ExtRequestContext) => Promise<unknown>>()
  registerEffortRequests({ requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return { dispose: () => {} } } } } as never, Promise.resolve(ctx))
  const screenList = async (): Promise<ScreenSummary[]> =>
    ((await handlers.get('list')!({}, { client: 'app' } as ExtRequestContext)) as { efforts: ScreenSummary[] }).efforts
  return { home, store, ctx, heard, opened, asked, screenList }
}

/** Everything written under the home. */
async function written(dir: string): Promise<string> {
  const out: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) out.push(await readFile(join(e.parentPath, e.name), 'utf8'))
  return out.join('\n')
}

describe('the channel of a new effort, while it is being made', () => {
  test('made: pending from the first event, over once the channel is written; only on the screen\'s view, never on disk', async () => {
    const s = await setup()
    const creating = createEffort(s.ctx, ANA, { title: 'Obra' })
    await s.asked.promise
    assert.deepEqual(s.heard, [{ pending: true }], 'the effort was announced already pending')
    assert.equal((await s.screenList())[0]!.channelPending, true, 'a screen that loads now knows too')
    const verb = (await listEfforts(s.ctx, {})).efforts[0]!
    assert.equal('channelPending' in verb, false, 'the agents\' list does not carry it')
    assert.doesNotMatch(await written(s.home), /pending/i, 'nothing on disk while pending')
    s.opened.resolve({ ok: true, channel: { id: 'c_1' } })
    assert.equal((await creating).channel, 'c_1')
    assert.deepEqual(s.heard.at(-1), { channel: 'c_1', pending: false })
    assert.equal('channelPending' in (await s.screenList())[0]!, false)
    assert.doesNotMatch(await written(s.home), /pending/i)
  })

  test('not made (refused, thrown, or channels off): the wait ends, announced, with the effort and no channel', async () => {
    const ways: Record<string, (s: Setup) => void> = {
      refused: s => { s.opened.resolve({ ok: false, error: 'unknown-agent' }) },
      thrown: s => { s.opened.reject(new Error('disk full')) },
      off: () => {},
    }
    for (const [how, end] of Object.entries(ways)) {
      const s = await setup(how === 'off' ? { channels: () => undefined } : {})
      const creating = createEffort(s.ctx, ANA, { title: how })
      if (how !== 'off') await s.asked.promise
      end(s)
      const e: Effort = await creating
      assert.equal(e.channel, undefined, how)
      assert.equal(s.heard[0]!.pending, true, `${how}: announced pending`)
      assert.deepEqual(s.heard.at(-1), { pending: false }, `${how}: the end is announced`)
      assert.equal(s.store.channelPending(e.id), false, how)
      assert.ok((await s.store.activity(e.id)).some(a => a.kind === 'note' && /o canal da frente não foi criado/.test(a.text ?? '')), `${how}: the Activity still says why`)
      assert.doesNotMatch(await written(s.home), /pending/i, how)
    }
  })

  test('a step before the channel that fails ends the wait as well', async () => {
    const s = await setup()
    s.store.setDeskLink = () => Promise.reject(new Error('disk full'))
    await assert.rejects(createEffort(s.ctx, ANA, { title: 'Mesa', desk: 'desk-1' }), /disk full/)
    assert.deepEqual(s.heard, [{ pending: true }, { pending: false }])
  })

  test('an effort that could not be written leaves nothing pending', async () => {
    const ids: string[] = []
    const s = await setup({ io: { ...fsIo, writeTextAtomic: (path: string, text: string) => {
      const id = /(e_[a-z0-9]+)[\\/]EFFORT\.md$/.exec(path)?.[1]
      if (!id) return fsIo.writeTextAtomic(path, text)
      ids.push(id)
      assert.equal(s.store.channelPending(id), true, 'pending before anything is written')
      return Promise.reject(new Error('disk full'))
    } } })
    await assert.rejects(createEffort(s.ctx, ANA, { title: 'Nada' }), /disk full/)
    assert.equal(ids.length, 1)
    assert.equal(s.store.channelPending(ids[0]!), false)
    assert.deepEqual(s.heard, [])
  })

  test('a restart in the middle, and an effort from before: not pending', async () => {
    const s = await setup()
    const creating = createEffort(s.ctx, ANA, { title: 'No meio' })
    await s.asked.promise
    const again = openEffortsStore({ io: fsIo, home: s.home })
    await again.ready
    const [old] = (await again.list()).efforts
    assert.equal(old!.title, 'No meio')
    assert.equal(old!.channel, undefined)
    assert.equal(again.channelPending(old!.id), false)
    s.opened.resolve({ ok: false, error: 'closed' })
    await creating
    const plain = await s.store.create({ title: 'Sem canal', owner: 'a1', ownerName: 'Ana' }, ANA)
    assert.equal(s.store.channelPending(plain.id), false, 'a create that makes no channel waits for none')
  })
})
