// The marks of the channels (slice U3): what counts as unread, what is "to you", when it goes, and what the top bar icon says.
// Pure: no DOM, no daemon.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Line } from '../../extensions/channels/rules.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'
import { createMarks, MAX_HELD, MarkBoard, RECONCILE_MAX, classify, nothingUnseen, readOrder } from '../../extensions/channels/renderer/marks.ts'
import { manifest, STATUS_ID } from '../../extensions/channels/manifest.ts'
import { forYouLabel, popGroups, popRows, stateOf, titleOf } from '../../extensions/channels/renderer/view-model.ts'

const ME = 'usuário'
const at = new Date(2026, 10, 23, 14, 0).toISOString()
const say = (seq: number, id: string, to?: string[], role: 'owner' | 'member' | 'moderator' = 'member'): Line =>
  ({ seq, at, kind: 'message', from: { seat: id, id, name: id, role }, body: `fala ${seq}`, ...(to ? { to } : {}) })
const notice = (seq: number): Line => ({ seq, at, kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, body: 'entrou', event: { type: 'join' } })

test('classify: a line for everyone is plain, one addressed to the moderator is toMe; the person, notices and the tether count for nothing', () => {
  assert.equal(classify(say(1, 'a1'), ME), 'plain')
  assert.equal(classify(say(1, 'a1', ['b2']), ME), 'plain', 'addressed to another member: still no orange')
  assert.equal(classify(say(1, 'a1', ['b2', ME]), ME), 'toMe')
  assert.equal(classify(say(1, 'a1', [' Usuário ']), ME), 'toMe', 'case and spaces do not matter')
  assert.equal(classify(say(1, 'a1', [ME]), 'Guga'), 'plain', 'the moderator name is the setting')
  assert.equal(classify(say(1, 'user', undefined, 'moderator'), ME), undefined)
  assert.equal(classify(say(1, 'user', [ME]), ME), undefined, 'her own line is never unread')
  assert.equal(classify(notice(1), ME), undefined)
})

test('an ordinary line counts as unread and is not orange; a line to her counts and lights toMe', () => {
  const b = new MarkBoard()
  assert.equal(b.hear('c1', say(1, 'a1'), ME), true)
  assert.deepEqual(b.of('c1'), { unread: 1, toMe: 0, seen: 0 })
  assert.equal(b.hear('c1', say(2, 'a2', [ME]), ME), true)
  assert.deepEqual(b.of('c1'), { unread: 2, toMe: 1, firstToMe: 2, seen: 0 })
  assert.equal(b.hear('c1', notice(3), ME), false, 'a notice is not news')
  assert.deepEqual(b.of('c2'), { unread: 0, toMe: 0, seen: 0 }, 'another channel is untouched')
})

test('a repeat changes nothing; a line already seen is not counted', () => {
  const b = new MarkBoard()
  b.hear('c1', say(1, 'a1'), ME)
  assert.equal(b.hear('c1', say(1, 'a1'), ME), false)
  assert.equal(b.of('c1').unread, 1)
  b.viewed('c1', 5)
  assert.equal(b.hear('c1', say(4, 'a1', [ME]), ME), false, 'older than what she saw')
  assert.deepEqual(b.of('c1'), { unread: 0, toMe: 0, seen: 5 })
})

test('viewed clears up to the seq and keeps the newer; a lower seq is a no-op', () => {
  const b = new MarkBoard()
  for (const l of [say(1, 'a1'), say(2, 'a1', [ME]), say(3, 'a1'), say(4, 'a1', [ME])]) b.hear('c1', l, ME)
  assert.equal(b.viewed('c1', 2), true)
  assert.deepEqual(b.of('c1'), { unread: 2, toMe: 1, firstToMe: 4, seen: 2 })
  assert.equal(b.viewed('c1', 1), false)
  assert.equal(b.viewed('c1', 4), true)
  assert.deepEqual(b.of('c1'), { unread: 0, toMe: 0, seen: 4 })
})

test('load: the newest page over the daemon seenByUser; what she saw before is dropped, the rest counts once even with the live line', () => {
  const b = new MarkBoard()
  b.hear('c1', say(7, 'a1', [ME]), ME) // heard live before the page came
  const page = [say(5, 'a1'), say(6, 'a2', [ME]), say(7, 'a1', [ME]), notice(8)]
  b.load('c1', page, 5, ME)
  assert.deepEqual(b.of('c1'), { unread: 2, toMe: 2, firstToMe: 6, seen: 5 })
})

test('the held lines have a ceiling: the oldest go first', () => {
  const b = new MarkBoard()
  for (let i = 1; i <= MAX_HELD + 10; i++) b.hear('c1', say(i, 'a1'), ME)
  assert.equal(b.of('c1').unread, MAX_HELD)
})

test('forget drops a channel', () => {
  const b = new MarkBoard()
  b.hear('c1', say(1, 'a1'), ME)
  b.forget('c1')
  assert.equal(b.of('c1').unread, 0)
})

const summary = (id: string, name: string, extra: Partial<ChannelSummary> = {}): ChannelSummary =>
  ({ id, name, title: name, owner: { kind: 'user' }, members: 3, seenByUser: 0, createdAt: at, ...extra })

test('the icon: grey with nothing, normal with unread, amber only for a line to her', () => {
  assert.equal(stateOf({ unread: 0, toMe: 0 }), 'idle')
  assert.equal(stateOf({ unread: 4, toMe: 0 }), 'normal')
  assert.equal(stateOf({ unread: 4, toMe: 1 }), 'warn')
  assert.equal(titleOf({ unread: 0, toMe: 0 }), 'Canais')
  assert.equal(titleOf({ unread: 3, toMe: 0 }), 'Canais: 3 falas novas')
  assert.equal(titleOf({ unread: 3, toMe: 2 }), 'Canais: 2 falas para você')
})

test('the popover: open channels in the groups\' order, by name; unread lines do not move a row', () => {
  const b = new MarkBoard()
  b.hear('obra', say(1, 'a1'), ME)
  b.hear('obra', say(2, 'a1'), ME)
  b.hear('zeta', say(1, 'a1', [ME]), ME)
  b.hear('alfa', say(1, 'a1'), ME)
  const rows = popRows(
    [summary('alfa', 'alfa'), summary('obra', 'obra'), summary('zeta', 'zeta'), summary('mudo', 'mudo'), summary('velho', 'velho', { closed: { at, by: 'user' } as ChannelSummary['closed'] })],
    id => b.of(id),
  )
  assert.deepEqual(rows.map(r => r.name), ['alfa', 'mudo', 'obra', 'zeta'], 'closed is not listed; the order is the rule\'s')
  assert.deepEqual(rows.map(r => r.text), ['1 fala nova', '', '2 falas novas', 'para você'])
  assert.equal(rows[3]!.members, '4 membros')
})

test('the popover groups: Conversas, Mesas and Efforts in this order, the sign of what a group hides', () => {
  const b = new MarkBoard()
  b.hear('e1', say(1, 'a1'), ME)
  b.hear('e1', say(2, 'a1'), ME)
  b.hear('m1', say(1, 'a1', [ME]), ME)
  b.hear('m2', say(1, 'a1', [ME]), ME)
  const groups = popGroups(
    [
      summary('t2', 'Zebra'), summary('t1', 'ágata'), summary('t10', 'sala 10'), summary('t3', 'sala 2'),
      summary('m1', 'mesa-b', { desk: 'd1' }), summary('m2', 'mesa-a', { desk: 'd1' }),
      summary('e1', 'effort-x', { linked: true }), summary('x', 'velho', { closed: { at, by: 'user' } as ChannelSummary['closed'] }),
    ],
    id => b.of(id),
  )
  assert.deepEqual(groups.map(g => g.id), ['talk', 'desk', 'effort'], 'closed channels make no group')
  assert.deepEqual(groups.map(g => g.label), ['Conversas', 'Mesas', 'Efforts'])
  assert.deepEqual(groups[0]!.rows.map(r => r.name), ['ágata', 'sala 2', 'sala 10', 'Zebra'], 'accents, case and numbers: the rule\'s')
  assert.deepEqual(groups[1]!.rows.map(r => r.name), ['mesa-a', 'mesa-b'])
  assert.deepEqual(groups.map(g => g.sign), ['', '2 para você', '2 falas novas'], 'for her wins over unread; nothing: no sign')
  assert.deepEqual(groups.map(g => g.rows.length), [4, 2, 1])
  assert.deepEqual(popRows([summary('a', 'a'), summary('m', 'm', { desk: 'd' })], () => ({ unread: 0, toMe: 0 })).map(r => r.id), ['a', 'm'], 'rows are the groups flattened')
  assert.deepEqual(popGroups([], () => ({ unread: 0, toMe: 0 })), [])
})

test('the popover groups with stars: Favoritos first, the three kinds together by name, the star on the row, a closed starred one out', () => {
  const groups = popGroups(
    [
      summary('t', 'talk'), summary('z', 'zeta', { starred: true }), summary('m', 'mesa', { desk: 'd1', starred: true }),
      summary('e', 'alfa-effort', { linked: true, starred: true }), summary('d', 'desk-plain', { desk: 'd1' }),
      summary('x', 'velho', { starred: true, closed: { at, by: 'user' } as ChannelSummary['closed'] }),
    ],
    () => ({ unread: 0, toMe: 0 }),
  )
  assert.deepEqual(groups.map(g => [g.id, g.label]), [['star', 'Favoritos'], ['talk', 'Conversas'], ['desk', 'Mesas']])
  assert.deepEqual(groups[0]!.rows.map(r => r.name), ['alfa-effort', 'mesa', 'zeta'])
  assert.deepEqual(groups.map(g => g.rows.every(r => r.starred)), [true, false, false])
})

test('firstCall: the oldest call she has not answered, in one line (what "Esperam você" shows)', () => {
  const b = new MarkBoard()
  assert.equal(b.firstCall('c'), undefined)
  b.hear('c', say(1, 'bancada'), ME)
  b.hear('c', { ...say(2, 'conferente', [ME]), body: '\n  Posso   seguir com\n a migração?' }, ME)
  assert.deepEqual(b.firstCall('c'), { why: 'to-you', text: 'conferente: Posso seguir com' })
  const poll: Line = { seq: 3, at, kind: 'poll', from: { seat: 'bancada', id: 'bancada', name: 'bancada', role: 'member' }, body: '', to: [ME], poll: { type: 'ok', question: 'Fecho a obra hoje?', options: ['sim', 'não'], to: [], closesAt: at } }
  b.hear('c', poll, ME)
  b.setOwed('c', [{ seq: 3, closesAt: at }])
  b.viewed('c', 2)
  // The speech was seen; the poll still waits for her vote, with its question.
  assert.deepEqual(b.firstCall('c'), { why: 'poll-owed', text: 'Enquete de bancada: Fecho a obra hoje?' })
  b.viewed('c', 3)
  assert.deepEqual(b.firstCall('c'), { why: 'poll-owed', text: 'Enquete de bancada: Fecho a obra hoje?' }, 'seeing a poll does not answer it')
  b.setOwed('c', [])
  b.setAsks('c', [{ seq: 9, on: 1, emoji: '❓', by: 'conferente' }])
  assert.deepEqual(b.firstCall('c'), { why: 'reaction-asks', text: 'conferente reagiu ❓ a uma fala sua' })
})

const channel = (id: string, o: Partial<ChannelSummary> = {}): ChannelSummary =>
  ({ id, name: id, title: id, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: at, ...o })

test('readOrder: who waits for her vote, who has something unseen, the rest; the newest first in each', () => {
  const day = (n: number): string => new Date(2026, 10, n).toISOString()
  const list = [
    channel('cold-old', { lastAt: day(1) }), channel('cold-new', { lastAt: day(9) }), channel('unseen', { lastSeq: 5, seenByUser: 2, lastAt: day(2) }),
    channel('vote', { lastSeq: 2, seenByUser: 2, owed: 1, lastAt: day(1) }), channel('unseen-new', { lastSeq: 5, seenByUser: 2, lastAt: day(3) }),
  ]
  assert.deepEqual(readOrder(list).map(c => c.id), ['vote', 'unseen-new', 'unseen', 'cold-new', 'cold-old'])
  assert.deepEqual([channel('a'), channel('a', { lastSeq: 4, seenByUser: 4 }), channel('a', { lastSeq: 5, seenByUser: 4 }), channel('a', { lastSeq: 4, seenByUser: 4, owed: 1 })].map(nothingUnseen), [false, true, false, false])
})

test('every channel is read, a pass at a time and one after the other, but not one whose lines were all seen; a failure is not tried in a loop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const list = [...Array.from({ length: RECONCILE_MAX * 2 + 5 }, (_, i) => channel(`c${i}`)), channel('read', { lastSeq: 3, seenByUser: 3 })]
  const read: string[] = []
  let refreshes = 0, now = 0, most = 0
  const request = async (name: string, args: { channel: string }): Promise<unknown> => {
    if (name === 'asks') return { asks: [], polls: [] }
    read.push(args.channel)
    most = Math.max(most, ++now)
    await Promise.resolve()
    now--
    if (args.channel === 'c1') throw new Error('no answer')
    return { lines: [say(1, 'a1', [ME])] }
  }
  const ui = {
    daemon: { request, onEvent: () => ({ dispose() {} }), retrier: () => ({ failed: () => false, succeeded() {}, dispose() {} }) },
    settings: { get: () => ME }, panes: { find: () => undefined, deskOf: () => undefined }, test: { expose() {} },
  } as unknown as Parameters<typeof createMarks>[0]
  const marks = createMarks(ui, { list: () => list, refresh: async () => { refreshes++; return list } })
  const settle = (): Promise<void> => new Promise(r => setImmediate(r))
  const passes: number[] = []
  for (let i = 0; i < 5; i++) { await settle(); passes.push(read.length); t.mock.timers.tick(1000) }
  assert.deepEqual(passes, [RECONCILE_MAX, RECONCILE_MAX * 2, RECONCILE_MAX * 2 + 5, RECONCILE_MAX * 2 + 5, RECONCILE_MAX * 2 + 5])
  assert.equal(new Set(read).size, read.length, 'none twice')
  assert.equal(read.includes('read'), false)
  assert.deepEqual([most, refreshes], [1, 1])
  assert.equal(marks.totals().toMe, RECONCILE_MAX * 2 + 4)
  for (const d of marks.disposables) d.dispose()
})

test('from afar the house counts every channel in one answer; only a channel on screen is read, and a failure keeps the marks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const g = globalThis as { window?: unknown }
  const was = g.window
  g.window = { tether: { afar: {} } }
  try {
    const list = Array.from({ length: 180 }, (_, i) => channel(`c${i}`))
    const asked: string[] = []
    let connected = (): void => {}, fails = false
    const request = async (name: string, args?: { channel: string }): Promise<unknown> => {
      asked.push(args ? `${name} ${args.channel}` : name)
      if (fails) throw new Error('no answer')
      if (name === 'marks') return { channels: list.map(c => ({ channel: c.id, unread: 3, toMe: 1, asks: 0, owed: 1, seen: 0, firstCall: { why: 'to-you', text: 'a: b' } })) }
      return name === 'asks' ? { asks: [], polls: [] } : { lines: [say(1, 'a1', [ME])] }
    }
    const heard = new Map<string, (e: unknown) => void>()
    const ui = {
      daemon: { request, onEvent: (n: string, l: (e: unknown) => void) => { heard.set(n, l); return { dispose() {} } }, onConnected: (l: () => void) => { connected = l; return { dispose() {} } }, retrier: () => ({ failed: () => false, succeeded() {}, dispose() {} }) },
      settings: { get: () => ME }, panes: { find: () => undefined, deskOf: () => undefined }, test: { expose() {} },
    } as unknown as Parameters<typeof createMarks>[0]
    const marks = createMarks(ui, { list: () => list, refresh: async () => list })
    const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) { await new Promise(r => setImmediate(r)); t.mock.timers.tick(1000) } }
    assert.equal(marks.counted, false, 'nothing came: a zero is not known to be one')
    await settle()
    assert.equal(marks.counted, true)
    assert.deepEqual(asked, ['marks'])
    assert.deepEqual([marks.totals(), marks.firstCall('c9')?.text], [{ unread: 540, toMe: 360 }, 'a: b'])
    heard.get('line')!({ channelId: 'c9', line: say(9, 'a1') })
    assert.equal(marks.sums('c9').unread, 4)
    marks.opened('c9')
    await settle()
    assert.deepEqual(asked.slice(1), ['history c9', 'asks c9'])
    assert.deepEqual(marks.sums('c9'), { unread: 2, toMe: 1, asks: 0, owed: 0 })
    marks.viewed('c8', 9)
    assert.deepEqual(marks.sums('c8'), { unread: 0, toMe: 0, asks: 0, owed: 1 })
    fails = true
    connected()
    await settle()
    assert.equal(marks.sums('c7').unread, 3)
    for (const d of marks.disposables) d.dispose()
  } finally { g.window = was }
})

test('the manifest declares the top bar icon and the bar for her has its words', () => {
  assert.deepEqual(manifest.contributes?.status, [{ id: STATUS_ID, icon: 'chats-circle', order: 60 }])
  assert.equal(forYouLabel(1), '1 nova para você')
  assert.equal(forYouLabel(3), '3 novas para você')
})
