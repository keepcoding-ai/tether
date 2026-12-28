import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeTarget, normalizeToastRequest, restartsPage, TargetMailbox, type ToastTarget } from '../../app/shared/toast-target.ts'
import { createNotifier } from '../../extensions/channels/renderer/notify.ts'
import type { TetherUi } from '../../app/renderer/ext-api.ts'

const target = (seq: number): ToastTarget => ({ kind: 'channel', id: 'c1', seq })

test('normalizeToastRequest: a well-formed request passes (cut to size); anything else is refused', () => {
  const ok = normalizeToastRequest({ title: 't', body: 'b', target: { kind: 'channel', id: 'c1', seq: 7 }, extra: 1 })
  assert.deepEqual(ok, { title: 't', body: 'b', target: { kind: 'channel', id: 'c1', seq: 7 } })
  assert.equal(normalizeToastRequest({ title: 'x'.repeat(999), body: 'y'.repeat(999), target: target(1) })!.title.length, 120)
  for (const bad of [null, 'x', {}, { title: 't', body: 'b' }, { title: 't', body: 'b', target: { kind: 'slot', id: 'c1', seq: 1 } },
    { title: 't', body: 'b', target: { kind: 'channel', id: '', seq: 1 } }, { title: 't', body: 'b', target: { kind: 'channel', id: 'c', seq: 1.5 } },
    { title: 1, body: 'b', target: target(1) }]) assert.equal(normalizeToastRequest(bad), undefined)
})

test('TargetMailbox: a target waits until the renderer is ready, then goes out once; the newest wins', () => {
  const got: ToastTarget[] = []
  const box = new TargetMailbox(t => got.push(t))
  box.post(target(1))
  box.post(target(2))
  assert.deepEqual(got, [], 'renderer not listening: nothing sent')
  assert.deepEqual(box.waiting, target(2))
  box.ready()
  assert.deepEqual(got, [target(2)])
  box.ready()
  assert.equal(got.length, 1, 'delivered once')
})

test('TargetMailbox: ready delivers at once; a reload (reset) makes the next one wait again and keeps nothing sent twice', () => {
  const got: ToastTarget[] = []
  const box = new TargetMailbox(t => got.push(t))
  box.ready()
  box.post(target(3))
  assert.deepEqual(got, [target(3)])
  box.reset()
  box.post(target(4))
  assert.equal(got.length, 1, 'the page is loading: waits')
  box.ready()
  assert.deepEqual(got, [target(3), target(4)])
})

test('createNotifier: the toast goes to the main with the channel target and a click handler opens the speech (the tab when the channel has one, else the quick view); no Notification is made', () => {
  const g = globalThis as Record<string, unknown>
  const had = { document: g.document, Notification: g.Notification }
  let constructed = 0
  g.document = { hasFocus: () => false, visibilityState: 'hidden' }
  g.Notification = class { constructor() { constructed++ } }
  try {
    const shown: unknown[] = []
    const reports: string[] = []
    const opened: [string, number][] = []
    const peeked: [string, number][] = []
    let tabs: string[] = []
    let onOpen: ((t: ToastTarget) => boolean | void) | undefined
    let lineListener: ((ev: never) => void) | undefined
    const ui = {
      settings: { get: () => 'Guga' },
      panes: { activeId: () => undefined, find: (id: string) => (tabs.includes(id) ? {} : undefined) },
      daemon: { onEvent: (name: string, l: (ev: never) => void) => { if (name === 'line') lineListener = l; return { dispose() {} } } },
      osToast: { show: (r: unknown) => { shown.push(r) }, report: (l: string) => { reports.push(l) }, onOpen: (_k: string, h: (t: ToastTarget) => boolean | void) => { onOpen = h; return { dispose() {} } } },
    } as unknown as TetherUi
    const marks = { onNewAsks: () => ({ dispose() {} }) } as never
    const parts = createNotifier(ui, marks, { nameOf: id => `#${id}`, openSpeech: (id, seq) => { opened.push([id, seq]); return true }, peekSpeech: (id, seq) => { peeked.push([id, seq]); return true } })
    lineListener!({ channelId: 'c1', line: { seq: 9, at: 'x', kind: 'message', from: { seat: 'a1', id: 'a1', name: 'Knot', role: 'member' }, body: 'oi', to: ['Guga'] } } as never)
    assert.equal(shown.length, 1)
    assert.deepEqual((shown[0] as { target: unknown }).target, { kind: 'channel', id: 'c1', seq: 9 })
    assert.equal(constructed, 0, 'the renderer no longer builds a web Notification')
    assert.equal(onOpen!({ kind: 'channel', id: 'c1', seq: 9 }), true)
    assert.deepEqual(peeked, [['c1', 9]], 'no tab: the quick view')
    assert.deepEqual(opened, [])
    tabs = ['channel:c1']
    assert.equal(onOpen!({ kind: 'channel', id: 'c1', seq: 10 }), true)
    assert.deepEqual(opened, [['c1', 10]], 'a tab: the tab')
    assert.equal(peeked.length, 1)
    assert.ok(reports.some(l => l.includes('notify: toast of') && l.includes('seq 9')), 'the toast sent is in the log')
    assert.ok(reports.some(l => l.includes('no tab') && l.includes('opened')), 'the click without a tab is in the log')
    assert.ok(reports.some(l => l.includes('tab found')), 'the click with a tab is in the log')
    lineListener!({ channelId: 'c1', line: { seq: 11, at: 'x', kind: 'message', from: { seat: 'a1', id: 'a1', name: 'Knot', role: 'member' }, body: 'oi', to: ['Rivet'] } } as never)
    assert.ok(reports.some(l => l.includes('seq 11') && l.includes('not notified') && l.includes('not addressed')), 'a refused speech with a name in `to` says why')
    for (const p of parts) p.dispose()
  } finally { g.document = had.document; g.Notification = had.Notification }
})

test('restartsPage: only a new document of the main frame; an iframe loading or an in-page navigation leaves what the page announced alone', () => {
  assert.equal(restartsPage({ isMainFrame: true, isSameDocument: false }), true, 'reload or navigation of the page')
  assert.equal(restartsPage({ isMainFrame: false, isSameDocument: false }), false, 'a preview iframe loading (did-start-loading fires for it)')
  assert.equal(restartsPage({ isMainFrame: true, isSameDocument: true }), false, 'hash or history change')
})

test('TargetMailbox: the log says what happened to a target (waits, ready, delivered, reset only when it was ready)', () => {
  const lines: string[] = []
  const box = new TargetMailbox(() => {}, m => lines.push(m))
  box.reset('before ready')
  assert.deepEqual(lines, [], 'a reset of a mailbox that was never ready says nothing')
  box.post(target(1))
  box.ready()
  box.post(target(2))
  box.reset('page navigation')
  assert.deepEqual(lines, [
    `mailbox: ${describeTarget(target(1))} waits (renderer not ready)`,
    `mailbox: renderer ready, delivering ${describeTarget(target(1))}`,
    `mailbox: ${describeTarget(target(2))} delivered to the renderer`,
    'mailbox: reset (page navigation)',
  ])
})
