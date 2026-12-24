// Who does not prove its identity does not change an issue: the CLI runs an `issues` verb in the name of any slot it is told, so
// everything but a pure read is refused before it runs (`not-proven`). By the door's real registry over the real record.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type * as ops from '../../extensions/issues/daemon/ops.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { openWorkflows } from '../../extensions/issues/daemon/workflows.ts'
import { ISSUE_VERBS, registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { assertRefused, codeOf, data, doorFor, failsClosed, sweep, type Gated } from './not-proven-rig.ts'

const A = 'a1', B = 'b1'
const NAMES: Record<string, string> = { a1: 'ana', b1: 'bia' }
const FREE = ['list', 'read', 'link']
// `workflow` is free only for the ops that look (below); with no `op` it needs proof.
const PROOF = ['create', 'set', 'channel', 'desk', 'plan', 'item', 'ask', 'resolve', 'deliver', 'pass', 'approve', 'return', 'close', 'reopen', 'suspend', 'hibernate', 'resume', 'block', 'workflow', 'resource', 'clean', 'attach', 'detach']

// What each verb needs to get past the reading of its arguments, which comes before its `run`.
const ISSUE = { issue: 1 }
const ARGS: Record<string, Record<string, unknown>> = {
  create: { title: 't' }, read: ISSUE, set: ISSUE, channel: { ...ISSUE, channel: 'c' }, desk: { ...ISSUE, desk: 'd' }, plan: { ...ISSUE, outline: 'o' }, item: ISSUE,
  ask: { ...ISSUE, question: 'q' }, resolve: { ...ISSUE, item: 'q1' }, deliver: { ...ISSUE, item: 'd1' }, pass: { ...ISSUE, check: 'c2' }, approve: { ...ISSUE, items: ['d1'] }, return: { ...ISSUE, item: 'd1' }, close: ISSUE, reopen: ISSUE,
  suspend: ISSUE, hibernate: ISSUE, resume: ISSUE, block: { ...ISSUE, item: 'd1', text: 'x' }, workflow: { op: 'set' }, resource: ISSUE, clean: ISSUE, attach: ISSUE, detach: { ...ISSUE, name: 'n' }, link: ISSUE,
}

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

describe('issues: without the proof of identity only reading runs', () => {
  let door: ReturnType<typeof doorFor>
  let store: ReturnType<typeof openIssuesStore>
  const logs: string[] = []

  beforeEach(async () => {
    logs.length = 0
    const home = await mkdtemp(join(tmpdir(), 'tether-issues-proof-'))
    homes.push(home)
    const slot = (id: string) => (NAMES[id] ? { slotId: id, name: NAMES[id], kind: 'claude', cwd: 'C:/x', status: 'running' } : undefined)
    store = openIssuesStore({ io: fsIo, home, now: () => new Date(), random: (() => { let n = 0; return () => (n++).toString(36).padStart(7, '0') })(), flushMs: 60_000 })
    const notifier = createNotifier({ deliver: async (slotId) => ({ id: 'r', slotId, state: 'queued', at: '' }), pending: () => [], cancel: () => false }, (m) => logs.push(m))
    const ctx = { store, slots: { get: slot, list: () => [slot(A), slot(B)] }, channels: () => Promise.resolve(undefined), notifier, workflows: openWorkflows({ io: fsIo, home }) } as unknown as ops.IssuesCtx
    door = doorFor('issues', slot)
    registerIssueVerbs({ verbs: door.verbs, log: (m: string) => logs.push(m) } as never, Promise.resolve(ctx))
    const made = await door.run(A, 'create', { title: 'de A', deliverables: [{ text: 'x', passlist: ['y'] }] }, `key-${A}`)
    assert.equal(codeOf(made), 'ok', made.text)
  })

  const snapshot = async (): Promise<string> => {
    const summary = (await store.list({ closed: true })).issues[0]!
    return JSON.stringify([(await store.list({ closed: true })).total, await store.get(summary.id), await store.activity(summary.id, {} as never)])
  }

  test('every verb: refused without proof unless it is one of the free reads', async () => {
    await sweep({ ns: 'issues', defs: ISSUE_VERBS as unknown as readonly Gated[], run: door.run, logs, who: A, other: B, free: FREE, proof: PROOF, args: ARGS })
  })

  test('a verb that does not say, or whose rule throws, is refused', async () => {
    await failsClosed({ ns: 'issues', def: ISSUE_VERBS.find((v) => v.name === 'list') as unknown as Gated, run: door.run, logs, who: A })
  })

  test('workflow: only list, read and uses, spelled exactly, run without proof', async () => {
    const saved = await door.run(A, 'workflow', { op: 'save', text: '# Casa\nA regra da casa\n- conferir' }, `key-${A}`)
    assert.equal(codeOf(saved), 'ok', saved.text)
    for (const args of [{ op: 'list' }, { op: 'read', shared: 'Casa' }, { op: 'uses', shared: 'Casa' }]) {
      const r = await door.run(A, 'workflow', args)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false)
    }
    const was = await snapshot()
    const writes = ['set', 'apply', 'deviate', 'save', 'remove', 'bring', 'rename', 'duplicate', 'LIST', 'list ', ['list'], 1, undefined]
    for (const op of writes) assertRefused(await door.run(A, 'workflow', { op, issue: 1, shared: 'Casa', text: 'z', name: 'n', why: 'w' }), 'issues', 'workflow', A, logs)
    assert.equal(await snapshot(), was)
    assert.match((await door.run(A, 'workflow', { op: 'list' })).text, /^Casa /)
  })

  test('the reads run marked and change nothing', async () => {
    const was = await snapshot()
    for (const [name, args] of [['list', {}], ['read', { issue: 1 }], ['read', { issue: 1, all: true }], ['link', { issue: 1 }]] as const) {
      const r = await door.run(B, name, args)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false, name)
    }
    assert.equal(await snapshot(), was)
  })

  test('attack: B names A\'s slot to act on A\'s issue: refused, the issue stays; A with its key does it', async () => {
    const acts: Array<[string, Record<string, unknown>]> = [['set', { issue: 1, owner: 'bia' }], ['item', { issue: 1, ids: ['d1'], remove: true }], ['close', { issue: 1 }], ['create', { title: 'em nome de A' }]]
    const was = await snapshot()
    for (const key of [undefined, 'wrong', `key-${B}`]) {
      for (const [name, args] of acts) assertRefused(await door.run(A, name, args, key), 'issues', name, A, logs)
      assert.equal(await snapshot(), was)
    }
    const r = await door.run(A, 'close', { issue: 1 }, `key-${A}`)
    assert.equal(codeOf(r), 'ok', r.text)
    assert.equal(data(r).proven, undefined)
    assert.notEqual(await snapshot(), was)
  })
})
