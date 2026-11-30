// "Favoritos" in the Regency's model (extensions/regency/model.ts): the open channels with a star, each once (an effort and its
// channel are one line), in the one order; what that takes from "Frentes" and "Canais"; the channels of the efforts "Frentes"
// holds leave "Canais"; and the invariant: an open channel is always in exactly one of the three.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  channelPlaceOf, EFFORTS_DONE_OPEN, EFFORTS_FOLD, favoritesOf, listedConversations, modelSignature, regencyModelOf, rowFacts,
  type EffortInput, type EffortsInput, type RegencyInput, type RegencyModel,
} from '../../extensions/regency/model.ts'
import { groupRows } from '../../extensions/channels/renderer/channel-groups.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'

const channel = (id: string, extra: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id, name: id, title: id, owner: { kind: 'user' }, members: 2, seenByUser: 0, createdAt: '2026-11-25T10:00:00Z', ...extra,
})
const closed = { at: '2026-11-28T10:00:00Z', by: 'user' } as ChannelSummary['closed']
const TODAY = Date.parse('2026-11-29T00:00:00')
const BEFORE = '2026-11-20T10:00:00'
const effort = (id: string, extra: Partial<EffortInput> = {}): EffortInput => ({
  id, title: `T ${id}`, status: 'doing', owner: 'a1', ownerName: 'conferente', openDecisions: 0, updated: '2026-11-29T10:00:00', ...extra,
})
const withEfforts = (efforts: EffortInput[], folds: string[] = []): EffortsInput => ({ efforts, decisions: [], todayStart: TODAY, folds })
const input = (extra: Partial<RegencyInput> = {}): RegencyInput => ({
  desks: { desks: [] }, owners: { desk: {}, pane: {} }, channels: [], channelMarks: {}, agents: [], since: {}, collapsed: [], ...extra,
})
const unread = (n: number, toMe = 0) => ({ unread: n, toMe, asks: 0, owed: 0 })
/** "Canais" as drawn: the groups, each with its channels. */
const list = (m: RegencyModel): [string, string[]][] => {
  const l = listedConversations(m)
  return groupRows([...l.open, ...l.closed], rowFacts).map(g => [g.id, g.rows.map(r => r.target.id)])
}
const favorites = (m: RegencyModel): string[] => m.favorites.map(f => f.effort ? `effort:${f.effort.target.id}` : `channel:${f.conv.target.id}`)
const group = (m: RegencyModel, status: string) => m.efforts!.groups.find(g => g.status === status)!

describe('regency: "Favoritos"', () => {
  test('one line per channel, a known effort\'s as the effort; a desk\'s and a talk as channels; out of their sections', () => {
    const m = regencyModelOf(input({
      channels: [
        channel('cx', { starred: true }), channel('desk', { starred: true, desk: 'd1' }), channel('room', { starred: true, linked: true }),
        channel('lost', { starred: true, linked: true }), channel('plain'),
      ],
      channelMarks: { room: unread(3, 1) },
      efforts: withEfforts([effort('e1', { channel: 'room', openDecisions: 2, status: 'stalled' })]),
    }))
    assert.deepEqual(favorites(m), ['channel:cx', 'channel:desk', 'channel:lost', 'effort:e1'])
    assert.deepEqual(m.favorites[3]!.effort, {
      target: { kind: 'effort', id: 'e1' }, title: 'T e1', status: 'stalled', owner: 'a1', ownerName: 'conferente', decisions: 2,
      channel: 'room', starred: true, marks: unread(3, 1),
    })
    assert.equal(m.favorites[0]!.conv!.starred, true)
    assert.deepEqual(list(m), [['talk', ['plain']]])
    assert.equal(m.efforts!.open, 0)
    assert.equal(group(m, 'stalled').count, 0)
  })

  test('the order is by the name each line shows, kinds mixed: accents and case aside, numbers in their order', () => {
    const m = regencyModelOf(input({
      channels: [
        channel('c1', { name: 'obra 10', starred: true }), channel('c2', { name: 'Zeta', starred: true }), channel('c3', { name: 'acao', starred: true, desk: 'd' }),
        channel('c4', { name: 'zz-sala', starred: true, linked: true }), channel('c5', { name: 'aa-sala', starred: true, linked: true }),
      ],
      efforts: withEfforts([effort('e4', { title: 'Obra 2', channel: 'c4' }), effort('e5', { title: 'Água', channel: 'c5' })]),
    }))
    assert.deepEqual(favorites(m), ['channel:c3', 'effort:e5', 'effort:e4', 'channel:c1', 'channel:c2'])
  })

  test('equal names keep a stable order (the channel\'s id), and "acao" and "Ação" are the same name', () => {
    const rows = (channels: ChannelSummary[]) => favoritesOf(input({ channels })).map(f => f.conv!.target.id)
    const a = channel('c2', { name: 'acao', starred: true }), b = channel('c1', { name: 'Ação', starred: true })
    assert.deepEqual(rows([a, b]), ['c1', 'c2'])
    assert.deepEqual(rows([b, a]), ['c1', 'c2'])
  })

  test('closed beats the star: the channel goes to Encerrados with its star kept, and its effort back to "Frentes"', () => {
    const m = regencyModelOf(input({
      channels: [channel('talk', { starred: true, closed }), channel('room', { starred: true, linked: true, closed })],
      channelMarks: { room: unread(4) },
      efforts: withEfforts([effort('e1', { channel: 'room' })]),
    }))
    assert.deepEqual(m.favorites, [])
    assert.deepEqual(list(m), [['closed', ['room', 'talk']]])
    assert.ok(m.conversations.closed.every(c => c.starred === true))
    const row = group(m, 'doing').rows[0]!
    assert.deepEqual([row.channel, row.starred, row.marks], ['room', true, undefined], 'the marks are told once, by the closed channel\'s own line')
  })

  test('a done effort with a star and an open channel stays, today\'s or an older one\'s, and leaves "Concluído"', () => {
    const m = regencyModelOf(input({
      channels: [channel('c1', { starred: true }), channel('c2', { starred: true })],
      efforts: withEfforts([effort('now', { status: 'done', channel: 'c1' }), effort('old', { status: 'done', channel: 'c2', updated: BEFORE })], [EFFORTS_DONE_OPEN]),
    }))
    assert.deepEqual(m.favorites.map(f => [f.effort!.target.id, f.effort!.status]), [['now', 'done'], ['old', 'done']])
    assert.equal(group(m, 'done').count, 0)
    assert.deepEqual(list(m), [])
  })

  test('an effort with no channel, or with one the list does not have, has no star and stays in "Frentes"', () => {
    const m = regencyModelOf(input({ efforts: withEfforts([effort('e1'), effort('e2', { channel: 'gone' })]) }))
    assert.deepEqual(m.favorites, [])
    for (const r of group(m, 'doing').rows) assert.equal('channel' in r || 'starred' in r || 'marks' in r, false)
  })

  test('"Esperam você" does not change with a star', () => {
    const of = (extra: Partial<ChannelSummary>) => regencyModelOf(input({
      channels: [channel('c1', extra)], channelMarks: { c1: unread(1, 1) }, efforts: withEfforts([effort('e1', { channel: 'c1', status: 'review' })]),
    })).waiting
    assert.deepEqual(of({ starred: true }), of({}))
  })

  test('a star changes the signature: the screen paints again', () => {
    const sig = (extra: Partial<ChannelSummary>): string => modelSignature(regencyModelOf(input({ channels: [channel('c1', extra)] })))
    assert.notEqual(sig({ starred: true }), sig({}))
    assert.notEqual(sig({ starred: true, closed }), sig({ closed }))
  })
})

describe('regency: "Frentes" tells its channels\' marks', () => {
  const base = (folds: string[] = []): RegencyModel => regencyModelOf(input({
    channels: [channel('c1'), channel('c2'), channel('c3', { starred: true }), channel('c4')],
    channelMarks: { c1: unread(2), c2: unread(3, 1), c3: unread(50, 1), c4: unread(7) },
    efforts: withEfforts([
      effort('e1', { channel: 'c1' }), effort('e2', { channel: 'c2', status: 'review' }), effort('e3', { channel: 'c3' }),
      effort('e4', { channel: 'c4', status: 'done' }),
    ], folds),
  }))

  test('each line carries its channel\'s marks; a group and the section sum theirs, the favourites left out', () => {
    const m = base()
    assert.deepEqual(group(m, 'doing').rows.map(r => [r.target.id, r.marks]), [['e1', unread(2)]])
    assert.deepEqual(group(m, 'doing').marks, { unread: 2, toMe: false })
    assert.deepEqual(group(m, 'review').marks, { unread: 3, toMe: true })
    assert.deepEqual(group(m, 'done').marks, { unread: 7, toMe: false }, '"Concluído" starts folded and still tells')
    assert.deepEqual(m.efforts!.marks, { unread: 12, toMe: true })
  })

  test('the counts and the marks are the same folded or not', () => {
    const told = (m: RegencyModel) => [m.efforts!.open, m.efforts!.marks, m.efforts!.groups.map(g => [g.status, g.count, g.marks])]
    assert.deepEqual(told(base([EFFORTS_FOLD])), told(base()))
    assert.deepEqual(told(base(['doing', EFFORTS_DONE_OPEN])), told(base()))
    assert.ok(base([EFFORTS_FOLD]).efforts!.groups.every(g => g.rows.length === 0))
  })
})

describe('regency: "Canais" without the efforts "Frentes" holds', () => {
  test('in the app: today\'s done effort counts as held; older ones and a link with no effort go to "Efforts concluídos"', () => {
    const channels = [
      channel('doing', { linked: true }), channel('today', { linked: true }), channel('old', { linked: true }),
      channel('orphan', { linked: true }), channel('mesa', { desk: 'd1' }), channel('talk'), channel('shut', { linked: true, closed }),
    ]
    const efforts = [
      effort('a', { channel: 'doing' }), effort('b', { channel: 'today', status: 'done' }), effort('c', { channel: 'old', status: 'done', updated: BEFORE }),
    ]
    const open: [string, string[]][] = [['talk', ['talk']], ['desk', ['mesa']], ['effort-done', ['old', 'orphan']], ['closed', ['shut']]]
    assert.deepEqual(list(regencyModelOf(input({ channels, efforts: withEfforts(efforts) }))), open)
    for (const folds of [[EFFORTS_FOLD], ['doing'], [EFFORTS_DONE_OPEN]]) {
      assert.deepEqual(list(regencyModelOf(input({ channels, efforts: withEfforts(efforts, folds) }))), open, `folds ${folds.join()} move no channel`)
    }
  })

  test('a desk\'s channel stays in Mesas even when an effort names it, and its marks are told there only', () => {
    const m = regencyModelOf(input({
      channels: [channel('c1', { desk: 'd1' })], channelMarks: { c1: unread(2) }, efforts: withEfforts([effort('e1', { channel: 'c1' })]),
    }))
    assert.deepEqual(list(m), [['desk', ['c1']]])
    assert.equal(group(m, 'doing').rows[0]!.marks, undefined)
  })

  test('the web, or efforts off or still coming: Efforts stays, "Efforts concluídos" does not exist, the star still works', () => {
    const m = regencyModelOf(input({ channels: [channel('c1', { linked: true }), channel('c2', { linked: true, starred: true }), channel('c3')] }))
    assert.deepEqual(list(m), [['talk', ['c3']], ['effort', ['c1']]])
    assert.deepEqual(favorites(m), ['channel:c2'])
    assert.ok(m.conversations.open.every(c => !('effortDone' in c)))
  })

  test('the whole list stays in `conversations`, wherever each line is (the centre, the phone\'s name of the channel)', () => {
    const m = regencyModelOf(input({ channels: [channel('c1', { starred: true }), channel('c2')], efforts: withEfforts([effort('e', { channel: 'c2' })]) }))
    assert.deepEqual(m.conversations.open.map(c => [c.target.id, c.elsewhere]), [['c1', 'star'], ['c2', 'effort']])
  })
})

describe('regency: every open channel has exactly one line', () => {
  // Every mix of star, closed, desk, link, and the effort (none, open, done today, done before).
  const channels: ChannelSummary[] = []
  const efforts: EffortInput[] = []
  for (const starred of [false, true]) for (const shut of [false, true]) for (const desk of [false, true]) for (const linked of [false, true]) {
    for (const kind of ['none', 'doing', 'review', 'today', 'before'] as const) {
      const id = `c${channels.length}`
      channels.push(channel(id, { ...(starred ? { starred: true as const } : {}), ...(shut ? { closed } : {}), ...(desk ? { desk: `d-${id}` } : {}), ...(linked ? { linked: true as const } : {}) }))
      if (kind === 'none') continue
      efforts.push(effort(`e-${id}`, {
        channel: id, status: kind === 'today' || kind === 'before' ? 'done' : kind, ...(kind === 'before' ? { updated: BEFORE } : {}),
      }))
    }
  }
  // Two efforts naming one channel: still one line for it.
  efforts.push(effort('twin', { channel: 'c1' }), effort('late', { channel: 'c2', status: 'done', updated: BEFORE }))
  const OPEN = [EFFORTS_DONE_OPEN]

  for (const [name, ef] of [['with efforts', withEfforts(efforts, OPEN)], ['with no effort in the list', withEfforts([])], ['with no efforts (the web)', undefined]] as const) {
    test(name, () => {
      const m = regencyModelOf(input({ channels, channelMarks: Object.fromEntries(channels.map(c => [c.id, unread(1)])), ...(ef ? { efforts: ef } : {}) }))
      const seen = new Map<string, string[]>()
      const add = (id: string, where: string): void => { seen.set(id, [...(seen.get(id) ?? []), where]) }
      for (const f of m.favorites) add(f.effort ? f.effort.channel! : f.conv.target.id, 'star')
      // A line of "Frentes" is its channel's one line when it tells its marks.
      for (const g of m.efforts?.groups ?? []) for (const r of g.rows) if (r.marks) add(r.channel!, 'effort')
      for (const c of listedConversations(m).open) add(c.target.id, 'list')
      for (const c of channels) {
        if (c.closed) { assert.equal(seen.has(c.id), false, `${c.id} is closed`); continue }
        const where = seen.get(c.id)
        assert.equal(where?.length, 1, `${c.id} is in ${where?.join() ?? 'no place'}`)
        assert.equal(channelPlaceOf(m, c.id)?.at, where![0], `channelPlaceOf says where ${c.id} is`)
      }
      assert.equal(m.conversations.open.length + m.conversations.closed.length, channels.length)
    })
  }

  test('channelPlaceOf names the group that may hide the line, with everything folded too', () => {
    const m = regencyModelOf(input({
      channels: [channel('fav', { starred: true }), channel('room'), channel('old', { linked: true }), channel('shut', { closed, starred: true })],
      efforts: withEfforts([effort('e', { channel: 'room', status: 'review' })], [EFFORTS_FOLD, 'review']),
    }))
    assert.deepEqual(channelPlaceOf(m, 'fav'), { at: 'star' })
    assert.deepEqual(channelPlaceOf(m, 'room'), { at: 'effort', status: 'review' })
    assert.deepEqual(channelPlaceOf(m, 'old'), { at: 'list', group: 'effort-done' })
    assert.deepEqual(channelPlaceOf(m, 'shut'), { at: 'list', group: 'closed' })
    assert.equal(channelPlaceOf(m, 'nobody'), undefined)
  })
})
