// The startup readers when tetherd comes up late (chat-reconecta). While main has no connection to tetherd, its `request`
// answers at once with `sem conexão com o tetherd` (app/main/main.ts); a reader that asked at mount (the channel's view in the
// side bar, the efforts board, the channel directory) kept that one failure and never asked again. Here the extensions'
// requests go through the real ExtRequests over a fake ask that answers "no connection" a number of times and then answers:
// each reader must end loaded with no click, by a growing pause or at once when tetherd is connected again.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test, mock } from 'node:test'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { RequestBody } from '../../app/shared/api.ts'
import { ExtRequests } from '../../app/renderer/door/ext-requests.ts'
import { EffortsClient } from '../../extensions/efforts/renderer/client.ts'
import { createDirectory } from '../../extensions/channels/renderer/commands.ts'
import type { TetherUi } from '../../app/renderer/ext-api.ts'

const OFFLINE: Reply = { t: 'error', id: -1, code: 'bad-request', message: 'sem conexão com o tetherd' } as Reply

/** An ask that answers "no connection" `down` times, then answers each request by its name. */
function lateDaemon(down: number, answers: Record<string, unknown>): { ask: (b: RequestBody) => Promise<Reply>; asked: () => number; up: () => void } {
  let left = down
  let asked = 0
  return {
    ask: async body => {
      asked++
      if (left > 0) { left--; return OFFLINE }
      const name = (body as { name?: string }).name ?? ''
      return { t: 'ok', id: 1, result: answers[name] } as unknown as Reply
    },
    asked: () => asked,
    up: () => { left = 0 },
  }
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)) }
/** Lets `ms` of fake time go by in small steps, the promises settling between them. */
async function elapse(ms: number, step = 100): Promise<void> {
  for (let t = 0; t < ms; t += step) { mock.timers.tick(step); await flush() }
}

beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }) })
afterEach(() => { mock.timers.reset() })

test('the efforts board read at start recovers on its own when tetherd comes up late', async () => {
  const late = lateDaemon(6, { labels: [], list: { efforts: [{ id: 'e1' }] } })
  const client = new EffortsClient(new ExtRequests(late.ask).apiFor('efforts'))
  client.start()
  await flush()
  assert.equal(client.loaded, false)
  assert.ok(client.error, 'the first read fails for lack of a connection')
  await elapse(60_000)
  assert.equal(client.loaded, true, 'loaded with no click')
  assert.equal(client.error, undefined, 'the error is gone')
  assert.deepEqual(client.list().map(s => s.id), ['e1'])
  client.dispose()
})

test('the pause between tries grows and is capped (no busy loop while tetherd is away)', async () => {
  const late = lateDaemon(1_000_000, {})
  const client = new EffortsClient(new ExtRequests(late.ask).apiFor('efforts'))
  client.start()
  await flush()
  await elapse(1_000)
  assert.ok(late.asked() <= 3, `few tries in the first second (${late.asked()})`)
  const before = late.asked()
  await elapse(60_000)
  const tries = late.asked() - before
  assert.ok(tries >= 4 && tries <= 12, `a capped pause keeps trying, slowly (${tries} tries in 60 s)`)
  client.dispose()
  const atDispose = late.asked()
  await elapse(30_000)
  assert.equal(late.asked(), atDispose, 'nothing more after dispose')
})

test('a connection to tetherd retries at once, without waiting for the pause', async () => {
  const late = lateDaemon(1_000_000, { labels: [], list: { efforts: [] } })
  const requests = new ExtRequests(late.ask)
  const client = new EffortsClient(requests.apiFor('efforts'))
  client.start()
  await flush()
  await elapse(8_000) // the pause has grown past a few seconds
  late.up()
  requests.connected()
  await flush()
  assert.equal(client.loaded, true, 'read again as tetherd connected')
  assert.equal(client.error, undefined)
  client.dispose()
})

test('another refusal is not retried: the reader keeps the error and its button', async () => {
  let asked = 0
  const ask = async (): Promise<Reply> => { asked++; return { t: 'error', id: 1, code: 'unknown-request', message: 'no handler' } as Reply }
  const client = new EffortsClient(new ExtRequests(ask).apiFor('efforts'))
  client.start()
  await flush()
  await elapse(30_000)
  assert.equal(asked, 1)
  assert.equal(client.error, 'no handler')
  client.dispose()
})

test('the channel directory read at start recovers on its own however late tetherd comes', async () => {
  const late = lateDaemon(15, { list: { channels: [{ id: 'c1', name: 'central', members: 0 }] } })
  const ui = { daemon: new ExtRequests(late.ask).apiFor('channels') } as unknown as TetherUi
  const dir = createDirectory(ui)
  await elapse(120_000)
  assert.deepEqual(dir.list().map(c => c.id), ['c1'], 'the list arrived with no event and no click')
  for (const d of dir.disposables) d.dispose()
})
