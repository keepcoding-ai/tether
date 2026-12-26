// The read-only door of the issues extension for another daemon extension (`issuesReady`): activate with a fake api over a
// temporary home, no tetherd. Creates go through the registered request `create`, as the screen would; the door itself only reads.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { activate, issuesReady } from '../../extensions/issues/daemon.ts'
import type { IssueEvent } from '../../extensions/issues/schema.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(async () => { await new Promise((r) => setTimeout(r, 300)); await removeAll(homes) })

describe('issuesReady: the read-only door', () => {
  test('undefined before start, resolves after, lists with a filter, hears a create until unsubscribed, undefined after dispose', async () => {
    const home = await mkdtemp(join(tmpdir(), 'tether-issues-door-'))
    homes.push(home)
    const none = { dispose: () => {} }
    const handlers = new Map<string, (args: unknown, ctx: { client: string }) => Promise<unknown>>()
    let started: (() => void) | undefined
    const api = {
      io: fsIo, home, log: () => {}, slots: { get: () => undefined, list: () => [] },
      delivery: { deliver: async () => ({ id: 'r', slotId: 's', state: 'inside' }), onDidDeliver: () => none, pending: () => [], cancel: () => false },
      events: { emit: () => {} },
      verbs: { register: () => none, instructions: () => none },
      requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return none } },
      onStarted: (l: () => void) => { started = l; return none },
    } as unknown as TetherDaemon
    assert.equal(issuesReady(), undefined, 'before activate')
    const disposables = activate(api)
    const door = issuesReady()
    assert.ok(door, 'set at activate')
    started!()
    const d = await door
    const create = (title: string, tags: string[]): Promise<unknown> => handlers.get('create')!({ title, tags }, { client: 'app' })
    const heard: IssueEvent[] = []
    const off = d.onChange((e) => heard.push(e))
    await create('Alpha', ['x'])
    await create('Beta', ['y'])
    assert.ok(heard.length >= 2, `onChange fired on creates (${heard.length})`)
    const page = await d.list({ tag: 'y' })
    assert.equal(page.total, 1)
    assert.equal(page.issues[0]!.title, 'Beta')
    off()
    const n = heard.length
    await create('Gamma', ['x'])
    assert.equal(heard.length, n, 'no event after unsubscribe')
    for (const x of disposables) x.dispose()
    assert.equal(issuesReady(), undefined, 'after dispose')
  })
})
