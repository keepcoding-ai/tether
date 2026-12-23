// The desk owners served to the screen of the issues: the request and the event of the daemon over a fake feed, and the client's
// cache over a fake `ui.daemon`. No timer, no app.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createDeskOwnerFeed } from '../../extensions/for-agents/desk-owners.ts'
import { wireDeskOwners, type DeskOwnersEvent } from '../../extensions/issues/daemon/desk-owners.ts'
import { IssuesClient, type IssuesDaemon } from '../../extensions/issues/renderer/client.ts'

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const since = '2026-12-16T00:00:00Z'

function daemonOver(feed: ReturnType<typeof createDeskOwnerFeed>) {
  const events: { name: string; payload: DeskOwnersEvent }[] = []
  const handlers = new Map<string, (args: unknown, ctx: { client?: string }) => Promise<unknown>>()
  const api = {
    events: { emit: (name: string, payload: unknown) => { events.push({ name, payload: payload as DeskOwnersEvent }) } },
    requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return { dispose: () => handlers.delete(name) } } },
  }
  wireDeskOwners(api as never, feed)
  return { events, ask: (client: string | undefined = 'app') => handlers.get('desk-owners')!(undefined, { client }) as Promise<Record<string, string>> }
}

describe('the daemon of the desk owners', () => {
  test('answers the feed\'s facts and leaves out the ended ones', async () => {
    const feed = createDeskOwnerFeed()
    feed.setActive(true)
    feed.publish('d1', { deskId: 'd1', owner: 's1', since })
    feed.publish('d2', { deskId: 'd2', owner: 's2', since, ended: { at: since, name: 'Ana' } })
    const { ask } = daemonOver(feed)
    assert.deepEqual(await ask(), { d1: 's1' })
  })

  test('with the feed inactive the answer is empty', async () => {
    const { ask } = daemonOver(createDeskOwnerFeed())
    assert.deepEqual(await ask(), {})
  })

  test('only the person asks', async () => {
    const { ask } = daemonOver(createDeskOwnerFeed())
    assert.equal(await ask('agent').catch((e: { code?: string }) => e.code), 'not-moderator')
  })

  test('one event per change, and one on activate', async () => {
    const feed = createDeskOwnerFeed()
    const { events } = daemonOver(feed)
    feed.setActive(true)
    feed.publish('d1', { deskId: 'd1', owner: 's1', since })
    feed.publish('d1', { deskId: 'd1', owner: 's1', since })
    feed.publish('d1', { deskId: 'd1', owner: 's1', since, ended: { at: since, name: 'Ana' } })
    feed.publish('d1', undefined)
    assert.deepEqual(events.map((e) => e.payload), [{ deskId: 'd1', owner: 's1' }, { deskId: 'd1' }, { deskId: 'd1' }])
    // The feed fires onDidActivate when its first publication is done (markReady).
    feed.markReady()
    assert.deepEqual(events.map((e) => e.payload).slice(3), [{ all: {} }])
    feed.setActive(false)
    feed.setActive(true)
    feed.publish('d9', { deskId: 'd9', owner: 's9', since })
    feed.markReady()
    assert.deepEqual(events.at(-1)?.payload, { all: { d9: 's9' } })
    assert.ok(events.every((e) => e.name === 'desk-owners'))
  })
})

class Fake implements IssuesDaemon {
  calls: string[] = []
  subscribed: string[] = []
  answer: Record<string, string> = { d1: 's1' }
  private listener: ((e: DeskOwnersEvent) => void) | undefined
  request<T>(name: string): Promise<T> { this.calls.push(name); return Promise.resolve({ ...this.answer } as T) }
  onEvent<T>(name: string, listener: (payload: T) => void): { dispose(): void } {
    this.subscribed.push(name)
    this.listener = listener as unknown as (e: DeskOwnersEvent) => void
    return { dispose: () => { this.listener = undefined } }
  }
  emit(e: DeskOwnersEvent): void { this.listener?.(e) }
}

describe('the client\'s cache of desk owners', () => {
  test('costs nothing until asked: no request, no hearing', () => {
    const d = new Fake()
    new IssuesClient(d)
    assert.deepEqual([d.calls, d.subscribed], [[], []])
  })

  test('the first ask reads once; the event keeps the map and tells the listeners', async () => {
    const d = new Fake()
    const c = new IssuesClient(d)
    let told = 0
    c.onDeskOwners(() => { told++ })
    assert.equal(c.deskOwnerOf('d1'), undefined)
    await tick()
    assert.deepEqual([c.deskOwnerOf('d1'), d.calls, told], ['s1', ['desk-owners'], 1])
    d.emit({ deskId: 'd2', owner: 's2' })
    d.emit({ deskId: 'd1' })
    assert.deepEqual([c.deskOwnerOf('d1'), c.deskOwnerOf('d2'), told, d.calls.length], [undefined, 's2', 3, 1])
    d.emit({ all: { d5: 's5' } })
    assert.deepEqual([c.deskOwnerOf('d2'), c.deskOwnerOf('d5')], [undefined, 's5'])
  })

  test('an event that comes while the reading is out is applied over it', async () => {
    const d = new Fake()
    const c = new IssuesClient(d)
    c.deskOwnerOf('d1')
    d.emit({ deskId: 'd1', owner: 'sNew' })
    await tick()
    assert.equal(c.deskOwnerOf('d1'), 'sNew')
  })
})
