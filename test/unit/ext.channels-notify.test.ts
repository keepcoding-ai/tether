import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COALESCE_MS, DEFAULT_NOTIFY_LEVEL, createCoalescer, isForPerson, noticeOpening, notifyKey, openNotice, parseNotifyLevel, readNotifyLevel, notifyRefusal, shouldNotify, writeNotifyLevel,
  type NotifyContext, type NotifyStorage,
} from '../../extensions/channels/renderer/notify-rules.ts'
import { channelMenu } from '../../extensions/channels/renderer/texts.ts'
import type { Line } from '../../extensions/channels/rules.ts'

const line = (over: Partial<Line> = {}): Line => ({ seq: 5, at: '2026-12-06T10:00:00Z', kind: 'message', from: { seat: 'a1' as never, id: 'a1' as never, name: 'Knot', role: 'member' }, body: 'oi', ...over })
const ctx = (over: Partial<NotifyContext> = {}): NotifyContext => ({ level: 'mine', forPerson: true, fromOthers: true, windowFocused: false, paneShown: false, ...over })

test('isForPerson: a speech to her name, a poll that calls her; never her own, a notice or a speech to someone else', () => {
  assert.equal(isForPerson(line({ to: ['Guga'] }), 'guga'), true)
  assert.equal(isForPerson(line({ to: ['Rivet'] }), 'Guga'), false)
  assert.equal(isForPerson(line(), 'Guga'), false)
  const poll = line({ kind: 'poll', poll: { type: 'ok', question: 'q', options: ['a'], to: [{ id: 'user' as never, name: 'Guga' }], closesAt: 'x' } })
  assert.equal(isForPerson(poll, 'Guga'), true)
  assert.equal(isForPerson(line({ to: ['Guga'], from: { seat: 'user', id: 'user', name: 'Guga', role: 'moderator' } }), 'Guga'), false)
  assert.equal(isForPerson(line({ to: ['Guga'], kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' } }), 'Guga'), false)
})

test('notifyRefusal: names the reason a speech does not pop up, and is silent when it does', () => {
  assert.equal(notifyRefusal(ctx()), undefined)
  assert.match(notifyRefusal(ctx({ windowFocused: true, paneShown: true }))!, /in front/)
  assert.match(notifyRefusal(ctx({ level: 'off' }))!, /off/)
  assert.match(notifyRefusal(ctx({ forPerson: false }))!, /not addressed/)
  assert.match(notifyRefusal(ctx({ fromOthers: false }))!, /someone else/)
})

test('shouldNotify: out of focus or pane not shown; never when she looks at it; never own speeches; level decides what passes', () => {
  assert.equal(shouldNotify(ctx()), true)
  assert.equal(shouldNotify(ctx({ windowFocused: true, paneShown: false })), true, 'another pane in front')
  assert.equal(shouldNotify(ctx({ windowFocused: false, paneShown: true })), true, 'window away')
  assert.equal(shouldNotify(ctx({ windowFocused: true, paneShown: true })), false, 'looking at it')
  assert.equal(shouldNotify(ctx({ fromOthers: false })), false)
  assert.equal(shouldNotify(ctx({ forPerson: false })), false, 'default level: only what is for her')
  assert.equal(shouldNotify(ctx({ level: 'all', forPerson: false })), true)
  assert.equal(shouldNotify(ctx({ level: 'off' })), false)
  assert.equal(shouldNotify(ctx({ level: 'all', fromOthers: false })), false)
})

test('the level: parse falls back to the default, storage is per channel and the default is not stored', () => {
  assert.equal(DEFAULT_NOTIFY_LEVEL, 'mine')
  for (const l of ['all', 'mine', 'off']) assert.equal(parseNotifyLevel(l), l)
  for (const bad of [null, undefined, '', 'ALL', 3, {}, 'nada']) assert.equal(parseNotifyLevel(bad), 'mine')
  const store = new Map<string, string>()
  const st: NotifyStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: k => void store.delete(k) }
  assert.equal(readNotifyLevel(st, 'c1'), 'mine')
  writeNotifyLevel(st, 'c1', 'off')
  writeNotifyLevel(st, 'c2', 'all')
  assert.equal(store.get(notifyKey('c1')), 'off')
  assert.equal(readNotifyLevel(st, 'c1'), 'off')
  assert.equal(readNotifyLevel(st, 'c2'), 'all')
  writeNotifyLevel(st, 'c1', 'mine')
  assert.equal(store.has(notifyKey('c1')), false)
  assert.equal(readNotifyLevel(undefined, 'c1'), 'mine')
  const broken: NotifyStorage = { getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('x') }, removeItem: () => { throw new Error('x') } }
  assert.equal(readNotifyLevel(broken, 'c1'), 'mine')
  writeNotifyLevel(broken, 'c1', 'all')
})

test('coalescing: the first shows at once; the rest of the window rides on one later notification with "e mais N"', () => {
  const c = createCoalescer(() => 'obra')
  const hit = (who: string, seq: number, channelId = 'c1') => ({ channelId, who, seq, snippet: `fala ${seq}` })
  const first = c.offer(hit('Knot', 1), 1000)!
  assert.equal(first.title, 'Knot em #obra')
  assert.equal(first.seq, 1)
  assert.equal(c.nextIn(1000), undefined, 'nothing waits: no timer')
  assert.equal(c.offer(hit('Rivet', 2), 2000), undefined)
  assert.equal(c.offer(hit('Cast', 3), 3000), undefined)
  assert.equal(c.nextIn(3000), COALESCE_MS - 2000)
  assert.deepEqual(c.due(5000), [], 'not before the window ends')
  const [t, ...none] = c.due(1000 + COALESCE_MS)
  assert.equal(none.length, 0)
  assert.equal(t!.title, 'Rivet e mais 1 em #obra')
  assert.equal(t!.count, 2)
  assert.equal(t!.seq, 2, 'the click goes to the first waiting speech')
  assert.equal(t!.body, 'fala 3')
  assert.equal(c.nextIn(1000 + COALESCE_MS), undefined)
  // The window restarted at the second notification.
  assert.equal(c.offer(hit('Knot', 4), 1000 + COALESCE_MS + 1), undefined)
  assert.equal(c.due(1000 + 2 * COALESCE_MS)[0]!.title, 'Knot em #obra')
})

test('coalescing is per channel and a quiet channel shows again at once and leaves no memory', () => {
  const c = createCoalescer(id => id)
  assert.ok(c.offer({ channelId: 'a', who: 'X', seq: 1, snippet: 's' }, 0))
  assert.ok(c.offer({ channelId: 'b', who: 'Y', seq: 1, snippet: 's' }, 1), 'another channel is not held')
  assert.equal(c.offer({ channelId: 'a', who: 'X', seq: 2, snippet: 's' }, 2), undefined)
  c.forget('a')
  assert.equal(c.nextIn(3), undefined)
  assert.ok(c.offer({ channelId: 'b', who: 'Y', seq: 9, snippet: 's' }, COALESCE_MS + 5), 'quiet for a window: at once')
})

test('channelMenu: the notification rows only where the host can notify, the current level checked', () => {
  const CONF = { id: 'c1', name: 'conf', members: 2, owner: { kind: 'user' } } as never
  const rows = (notify?: 'all' | 'mine' | 'off') => channelMenu(CONF, { channel: CONF, members: [], removed: [] }, { membersOpen: false, ...(notify ? { notify } : {}) })
    .filter((e): e is Extract<typeof e, { id: string }> => e !== 'sep' && 'id' in e && e.id.startsWith('notify'))
  assert.equal(rows().length, 0)
  assert.deepEqual(rows('mine').map(r => [r.id, r.checked]), [['notifyAll', false], ['notifyMine', true], ['notifyOff', false]])
  assert.equal(rows('off').find(r => r.checked)!.id, 'notifyOff')
  assert.equal(rows('all')[1]!.label, 'Notificar: só o que é para mim')
})

test('notification click: a channel with a tab goes to the tab, one without opens in the quick view and makes no tab', () => {
  assert.equal(noticeOpening(true), 'tab')
  assert.equal(noticeOpening(false), 'peek')
  const calls: string[] = []
  const opener = (tabs: string[], peekOk = true) => ({
    hasTab: (id: string) => tabs.includes(id),
    peekSpeech: (id: string, seq: number) => { calls.push(`peek:${id}:${seq}`); return peekOk },
    openSpeech: (id: string, seq: number) => { calls.push(`tab:${id}:${seq}`); return true },
  })
  assert.equal(openNotice(opener(['a']), 'a', 4), true)
  assert.deepEqual(calls.splice(0), ['tab:a:4'])
  assert.equal(openNotice(opener(['a']), 'b', 7), true)
  assert.deepEqual(calls.splice(0), ['peek:b:7'])
  // No card to show it in: the tab (as before) rather than nothing.
  assert.equal(openNotice(opener([], false), 'b', 7), true)
  assert.deepEqual(calls.splice(0), ['peek:b:7', 'tab:b:7'])
})
