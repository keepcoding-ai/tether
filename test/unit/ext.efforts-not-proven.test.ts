// Who does not prove its identity does not change an effort: the CLI runs an `efforts` verb in the name of any slot it is told, so
// everything but a pure read is refused before it runs (`not-proven`). By the door's real registry over the real store.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { gitOps } from '../../src/exec/ops-git.ts'
import { createCodeKit } from '../../extensions/efforts/daemon/code.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { EFFORT_VERBS, registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { assertRefused, codeOf, data, doorFor, failsClosed, sweep, type Gated } from './not-proven-rig.ts'

const A = 'a1', B = 'b1'
const NAMES: Record<string, string> = { a1: 'ana', b1: 'bia' }
const FREE = ['list', 'read', 'activity', 'labels', 'path', 'code', 'code-many', 'code-probe']
const PROOF = ['create', 'set', 'write', 'owner', 'close', 'reopen', 'tag', 'ask', 'answer', 'unanswer', 'edit-decision', 'note', 'label', 'unlabel', 'attach', 'rename-attachment', 'detach', 'code-add', 'code-set', 'code-remove', 'check']

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

describe('efforts: without the proof of identity only reading runs', () => {
  let door: ReturnType<typeof doorFor>
  let store: ReturnType<typeof openEffortsStore>
  let id: string
  const logs: string[] = []

  beforeEach(async () => {
    logs.length = 0
    const home = await mkdtemp(join(tmpdir(), 'tether-efforts-proof-'))
    homes.push(home)
    const slot = (s: string) => (NAMES[s] ? { slotId: s, name: NAMES[s], kind: 'claude', cwd: 'C:/x', status: 'running' } : undefined)
    store = openEffortsStore({ io: fsIo, home })
    await store.ready
    const ctx = { store, slots: { get: slot, list: () => [slot(A), slot(B)] }, channels: () => Promise.resolve(undefined), log: (m: string) => logs.push(m), code: createCodeKit({ run: (cwd, args) => gitOps.gitRun(cwd, args), io: fsIo, home }) } as unknown as EffortsCtx
    door = doorFor('efforts', slot)
    registerEffortVerbs({ verbs: door.verbs, log: (m: string) => logs.push(m) } as never, Promise.resolve(ctx))
    const made = await door.run(A, 'create', { title: 'de A' }, `key-${A}`)
    assert.equal(codeOf(made), 'ok', made.text)
    id = data(made).effort.id
  })

  const snapshot = async (): Promise<string> => JSON.stringify([(await store.list()).efforts, await store.get(id), await store.activity(id), await store.labels()])

  test('every verb: refused without proof unless it is one of the free reads', async () => {
    await sweep({ ns: 'efforts', defs: EFFORT_VERBS as readonly Gated[], run: door.run, logs, who: A, other: B, free: FREE, proof: PROOF })
  })

  test('a verb that does not say, or whose rule throws, is refused', async () => {
    await failsClosed({ ns: 'efforts', def: EFFORT_VERBS.find((v) => v.name === 'list') as Gated, run: door.run, logs, who: A })
  })

  test('the reads run marked and change nothing', async () => {
    const was = await snapshot()
    for (const [name, args] of [['list', {}], ['read', { effort: id }], ['activity', { effort: id }], ['labels', {}], ['path', { effort: id }], ['code-probe', { path: homes.at(-1) }]] as const) {
      const r = await door.run(B, name, args)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false, name)
    }
    assert.equal(await snapshot(), was)
  })

  test('attack: B names A\'s slot to act on A\'s effort: refused, the effort stays; A with its key does it', async () => {
    const acts: Array<[string, Record<string, unknown>]> = [['owner', { effort: id, agent: B }], ['write', { effort: id, body: 'tomado' }], ['close', { effort: id }], ['label', { text: 'x', fg: '#000000', bg: '#ffffff' }], ['create', { title: 'em nome de A' }]]
    const was = await snapshot()
    for (const key of [undefined, 'wrong', `key-${B}`]) {
      for (const [name, args] of acts) assertRefused(await door.run(A, name, args, key), 'efforts', name, A, logs)
      assert.equal(await snapshot(), was)
    }
    const r = await door.run(A, 'owner', { effort: id, agent: B }, `key-${A}`)
    assert.equal(codeOf(r), 'ok', r.text)
    assert.equal(data(r).effort.owner, B)
  })
})
