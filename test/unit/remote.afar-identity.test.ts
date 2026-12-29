// Who is who on the screen afar: the seat and the identity of a room's users cross its family `talk` and `house`.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { houseObject, houseSlot } from '../../src/remote/afar/house.ts'
import { askOf } from '../../src/remote/afar/index.ts'
import { TALK_RESULTS, talkChannel, talkLine } from '../../src/remote/afar/talk.ts'
import { RES_STATUS } from '../../src/remote/index.ts'
import { TALK_REFUSALS } from '../../src/remote/talk.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const AT = '2026-12-28T10:00:00.000Z'

describe('identity on the screen afar', () => {
  test('a line carries the seat and the type, and an id with a space or an accent stays', () => {
    const line = talkLine({ seq: 1, at: AT, kind: 'message', from: { type: 'human', id: 'joão silva', name: 'João', role: 'moderator', seat: 'user' }, body: 'oi' }, undefined)!
    assert.deepEqual(line.from, { id: 'joão silva', name: 'João', role: 'moderator', seat: 'user', type: 'human' })
  })

  test("a channel from a record: the owner's type, the agents alone counted, the person's place apart", () => {
    const record = { id: 'c_1', name: 'obra', owner: { kind: 'agent', id: 'a1', name: 'Ana', type: 'soul' }, members: { a1: {}, user: { muted: { since: AT, by: 'a1' } } } }
    const c = talkChannel(record, undefined)!
    assert.deepEqual([c.members, c.memberIds, c.owner, c.person], [1, ['a1'], { kind: 'agent', id: 'a1', name: 'Ana', type: 'soul' }, { state: 'muted', by: 'a1' }])
    assert.deepEqual(talkChannel({ ...record, members: { a1: {} } }, undefined)!.person, { state: 'out' })
    assert.deepEqual(talkChannel({ ...record, members: { a1: {} }, removed: ['user'], personRemovedBy: 'a1' }, undefined)!.person, { state: 'removed', by: 'a1' })
  })

  test("members say who they are, and the person's path is her screen", () => {
    const user = { id: 'user', type: 'human', userId: 'joão', name: 'João', path: 'screen' }
    const page = TALK_RESULTS['talk.page']({ answer: { members: [user] }, home: undefined }) as { members: unknown[] }
    assert.deepEqual(page.members, [{ id: 'user', name: 'João', type: 'human', userId: 'joão' }])
    const [m] = (TALK_RESULTS['talk.members']({ answer: { members: [user] }, home: undefined }) as { members: Record<string, unknown>[] }).members
    assert.deepEqual([m!.type, m!.userId, m!.path], ['human', 'joão', 'screen'])
  })

  test('a being keeps a valid type, and a limited pane says whose reach holds it', () => {
    const being = (type: unknown) => houseObject({ ext: 'for-agents', kind: 'pane', id: 'b1', key: 'being', value: { name: 'Lia', type } }, undefined)!.value
    assert.deepEqual([being('soul'), being('robot')], [{ name: 'Lia', type: 'soul' }, { name: 'Lia' }])
    const slot = houseSlot({ slotId: 'a1', kind: 'claude', cwd: 'x', status: 'running', limited: { by: 'desk', owner: 'b1', name: 'Lia' } } as unknown as SlotState, undefined)!
    assert.deepEqual(slot.limited, { by: 'desk', owner: 'b1', name: 'Lia' })
  })

  test('a card is read from afar and never written; what only the owner does is refused by its code', () => {
    assert.deepEqual(askOf('req user-card')!.ask, { by: 'op', ops: ['users.card'] })
    assert.equal(askOf('req user-card-set')!.ask.by, 'never')
    assert.equal(TALK_REFUSALS['not-owner'], RES_STATUS.failed)
  })
})
