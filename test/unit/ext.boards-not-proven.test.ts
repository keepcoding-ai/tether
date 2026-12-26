// Who does not prove its identity does not change a board nor hand its issues: the CLI runs a `boards` verb in the name of any
// slot it is told, so everything but a pure read is refused before it runs (`not-proven`). By the door's real registry over the
// real records of boards and issues.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { BoardsCtx } from '../../extensions/boards/daemon/ops.ts'
import { openBoardsStore } from '../../extensions/boards/daemon/store.ts'
import { BOARD_VERBS, registerBoardVerbs } from '../../extensions/boards/daemon/verbs.ts'
import { doorOver } from '../../extensions/issues/daemon.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import type * as issueOps from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { openWorkflows } from '../../extensions/issues/daemon/workflows.ts'
import { assertRefused, codeOf, data, doorFor, failsClosed, sweep, type Gated } from './not-proven-rig.ts'
import { removeAll } from './temp-homes.ts'

const A = 'a1', B = 'b1'
const NAMES: Record<string, string> = { a1: 'ana', b1: 'bia' }
const FREE = ['list', 'read']
const PROOF = ['create', 'set', 'order', 'hand']

// What each verb needs to get past the reading of its arguments, which comes before its `run`.
const ARGS: Record<string, Record<string, unknown>> = { create: { name: 'x' }, order: { ids: ['#1'] }, hand: { agent: 'bia' } }

const homes: string[] = []
after(() => removeAll(homes))

describe('boards: without the proof of identity only reading runs', () => {
  let door: ReturnType<typeof doorFor>
  let issuesDoor: ReturnType<typeof doorFor>
  let issues: ReturnType<typeof openIssuesStore>
  let boards: ReturnType<typeof openBoardsStore>
  let board: string
  let issue: string
  const logs: string[] = []
  /** What the delivery of the hand told, by slot. */
  const told: string[] = []

  beforeEach(async () => {
    logs.length = 0
    told.length = 0
    const home = await mkdtemp(join(tmpdir(), 'tether-boards-proof-'))
    homes.push(home)
    const slot = (id: string) => (NAMES[id] ? { slotId: id, name: NAMES[id], kind: 'claude', cwd: 'C:/x', status: 'running' } : undefined)
    let n = 0
    const random = () => (n++).toString(36).padStart(7, '0')
    issues = openIssuesStore({ io: fsIo, home, random, flushMs: 60_000 })
    const notifier = createNotifier({ deliver: async (slotId) => ({ id: 'r', slotId, state: 'queued', at: '' }), pending: () => [], cancel: () => false }, (m) => logs.push(m))
    const issuesCtx = { store: issues, slots: { get: slot, list: () => [slot(A), slot(B)] }, channels: () => Promise.resolve(undefined), notifier, workflows: openWorkflows({ io: fsIo, home }) } as unknown as issueOps.IssuesCtx
    issuesDoor = doorFor('issues', slot)
    registerIssueVerbs({ verbs: issuesDoor.verbs, log: (m: string) => logs.push(m) } as never, Promise.resolve(issuesCtx))

    boards = openBoardsStore({ io: fsIo, home, random })
    await boards.ready
    const boardsCtx = {
      store: boards, door: doorOver(issuesCtx), watches: {}, now: () => Date.now(), names: (s: string) => NAMES[s] ?? s,
      agents: (ref: string) => { const id = Object.keys(NAMES).find((k) => k === ref || NAMES[k] === ref); return id ? { id, name: NAMES[id] } : undefined },
      delivery: { deliver: async (slotId: string) => { told.push(slotId); return { id: 'r', slotId, state: 'queued', at: '' } }, pending: () => [], cancel: () => false },
    } as unknown as BoardsCtx
    door = doorFor('boards', slot)
    registerBoardVerbs({ verbs: door.verbs, log: (m: string) => logs.push(m) } as never, Promise.resolve(boardsCtx))

    const made = await issuesDoor.run(A, 'create', { title: 'de A' }, `key-${A}`)
    assert.equal(codeOf(made), 'ok', made.text)
    issue = data(made).issue
    const cut = await door.run(A, 'create', { name: 'de A', filter: {} }, `key-${A}`)
    assert.equal(codeOf(cut), 'ok', cut.text)
    board = data(cut).board
  })

  const snapshot = async (): Promise<string> => JSON.stringify([boards.list(), await issues.get(issue), await issues.activity(issue, {} as never), told])

  test('every verb: refused without proof unless it is one of the free reads', async () => {
    await sweep({ ns: 'boards', defs: BOARD_VERBS as unknown as readonly Gated[], run: door.run, logs, who: A, other: B, free: FREE, proof: PROOF, args: ARGS })
  })

  test('a verb that does not say, or whose rule throws, is refused', async () => {
    await failsClosed({ ns: 'boards', def: BOARD_VERBS.find((v) => v.name === 'list') as unknown as Gated, run: door.run, logs, who: A })
  })

  test('the reads run marked and change nothing', async () => {
    const was = await snapshot()
    for (const [name, args] of [['list', {}], ['read', { board }]] as const) {
      const r = await door.run(B, name, args)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false, name)
    }
    assert.equal(await snapshot(), was)
  })

  test('attack: B names A\'s slot to hand A\'s planning issue to itself: refused, the owner stays and nobody is told; A with its key does it', async () => {
    const hand = { agent: 'bia', board, all: true }
    const acts: Array<[string, Record<string, unknown>]> = [['hand', hand], ['create', { name: 'x', filter: {} }], ['set', { board, name: 'tomado' }], ['order', { board, ids: ['#1'] }]]
    const was = await snapshot()
    for (const key of [undefined, 'wrong', `key-${B}`]) {
      for (const [name, args] of acts) assertRefused(await door.run(A, name, args, key), 'boards', name, A, logs)
      assert.equal(await snapshot(), was)
    }
    assert.equal((await issues.get(issue))!.summary.owner, A)
    assert.deepEqual(told, [])
    const r = await door.run(A, 'hand', hand, `key-${A}`)
    assert.equal(codeOf(r), 'ok', r.text)
    assert.equal(data(r).proven, undefined)
    assert.equal((await issues.get(issue))!.summary.owner, B)
    assert.deepEqual(told, [B])
  })
})
