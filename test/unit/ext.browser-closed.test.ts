// The closed history (extensions/browser/closed-history.ts): what enters (never an address with a credential), the lifecycle
// (closed, deleted into the person's reserve, restored, emptied, expired by the shared retention), the ceiling, the file read
// back, the person's "Liberar" (closed to the reserve, one write), and which tabs close when their agent ends.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLOSED_HISTORY_MAX, type ClosedTab, closedEntryOf, entryClock, parseClosed, pruneClosed, tabsToCloseOnEnd,
} from '../../extensions/browser/closed-rules.ts'
import { ClosedHistory } from '../../extensions/browser/closed-history.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
const entry = (id: string, closedAt: number, over: Partial<ClosedTab> = {}): ClosedTab =>
  ({ id, ownerSlotId: 'a', ownerName: 'Sonda', title: id, url: `https://${id}.test/`, closedAt, by: 'agent', ...over })

describe('browser closed history: what enters', () => {
  test('a web address enters with owner, title, when and who', () => {
    const e = closedEntryOf({ tabId: 't1', ownerSlotId: 's1', ownerName: 'Sonda', title: 'Docs', url: 'https://docs.test/a?q=1', closedAt: NOW, by: 'user' })
    assert.deepEqual(e, { id: 't1', ownerSlotId: 's1', ownerName: 'Sonda', title: 'Docs', url: 'https://docs.test/a?q=1', closedAt: NOW, by: 'user' })
  })

  test('the person\'s own tab enters with "Você" as its owner, whatever name came with it', () => {
    const e = closedEntryOf({ tabId: 'm1', ownerSlotId: 'person', ownerName: '', title: 'Docs', url: 'https://docs.test/', closedAt: NOW, by: 'user' })
    assert.equal(e?.ownerName, 'Você')
    assert.equal(closedEntryOf({ tabId: 'm2', ownerSlotId: 'person', ownerName: 'agente', url: 'https://docs.test/', closedAt: NOW, by: 'user' })?.ownerName, 'Você')
  })

  test('an address that carried a credential never enters (the layout.json rule)', () => {
    for (const url of ['https://x.test/cb?token=abc', 'https://x.test/#access_token=abc', 'https://user:pw@x.test/', 'https://x.test/?api-key=1', 'https://x.test/?code=9']) {
      assert.equal(closedEntryOf({ tabId: 't1', ownerSlotId: 's1', url, closedAt: NOW, by: 'agent' }), undefined, url)
    }
  })

  test('the blank page, other schemes and bad ids do not enter', () => {
    // A file page enters by its path (ext.browser-file-tabs); a file: address that names no file does not.
    for (const url of ['about:blank', 'file:///c:/', 'javascript:alert(1)', '']) assert.equal(closedEntryOf({ tabId: 't1', ownerSlotId: 's1', url, closedAt: NOW, by: 'agent' }), undefined, url)
    assert.equal(closedEntryOf({ tabId: 'a b', ownerSlotId: 's1', url: 'https://x.test/', closedAt: NOW, by: 'agent' }), undefined)
    assert.equal(closedEntryOf({ tabId: 't1', ownerSlotId: '', url: 'https://x.test/', closedAt: NOW, by: 'agent' }), undefined)
  })
})

describe('browser closed history: expiry and ceiling', () => {
  test('older than the retention goes, counted from the entry\'s state; newest first', () => {
    const items = [entry('old', NOW - 31 * DAY), entry('new', NOW - 1000), entry('mid', NOW - 2 * DAY), entry('del', NOW - 40 * DAY, { deletedAt: NOW - DAY })]
    assert.deepEqual(pruneClosed(items, NOW, 30 * DAY).map(e => e.id), ['new', 'mid', 'del'], 'a deletion restarts the clock')
    assert.deepEqual(pruneClosed(items, NOW, DAY).map(e => e.id), ['new'])
    assert.equal(entryClock(entry('r', 1, { restoredAt: 5 })), 5)
  })

  test('the ceiling drops the oldest, with no retention too', () => {
    const items = Array.from({ length: CLOSED_HISTORY_MAX + 20 }, (_, i) => entry(`t${i}`, NOW - i * 365 * DAY))
    const kept = pruneClosed(items, NOW, undefined)
    assert.equal(kept.length, CLOSED_HISTORY_MAX)
    assert.equal(kept[0]!.id, 't0')
    assert.equal(kept.at(-1)!.id, `t${CLOSED_HISTORY_MAX - 1}`)
    assert.equal(pruneClosed(items.slice(0, 5), NOW, undefined, 3).length, 3)
  })

  test('an entry is kept once', () => {
    assert.deepEqual(pruneClosed([entry('a', NOW), entry('a', NOW - 1)], NOW, 30 * DAY).map(e => e.closedAt), [NOW])
  })
})

describe('browser closed history: the file', () => {
  test('read back: only well-formed entries; a credential written by hand is dropped again; the reserve mark survives', () => {
    const raw = { v: 1, items: [entry('ok', NOW), { ...entry('cred', NOW), url: 'https://x.test/?token=1' }, { id: 'x' }, null, { ...entry('by', NOW), by: 'hacker' }, entry('d', NOW, { deletedAt: NOW + 1 })] }
    const out = parseClosed(raw)
    assert.deepEqual(out.map(e => e.id), ['ok', 'by', 'd'])
    assert.equal(out[1]!.by, 'user')
    assert.equal(out[2]!.deletedAt, NOW + 1)
    assert.deepEqual(parseClosed({ v: 2, items: [entry('a', NOW)] }), [])
    assert.deepEqual(parseClosed('junk'), [])
  })

  test('the store: records, reopens and clears; reads never expire anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      const file = join(dir, 'browser', 'closed-tabs.json')
      let now = NOW
      const h = await ClosedHistory.open({ file, retentionMs: () => 30 * DAY, now: () => now })
      assert.equal(h.record(entry('a', NOW - 2 * DAY)), true)
      assert.equal(h.record(entry('b', NOW)), true)
      assert.equal(h.record(entry('b', NOW)), false, 'twice: once')
      assert.equal(h.record(undefined), false)
      assert.deepEqual(h.list().map(e => e.id), ['b', 'a'])
      await h.flush()
      if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
      now = NOW + 40 * DAY
      assert.deepEqual(h.list().map(e => e.id), ['b', 'a'], 'a read does not expire: the purge does')
      now = NOW + 2 * DAY
      const again = await ClosedHistory.open({ file, retentionMs: () => 30 * DAY, now: () => now })
      assert.deepEqual(again.list().map(e => e.id), ['b', 'a'], 'a new opening reads the file')
      again.remove('b')
      assert.deepEqual(again.list().map(e => e.id), ['a'])
      again.record(entry('c', now))
      again.remove('a')
      await again.flush()
      assert.deepEqual((await ClosedHistory.open({ file, retentionMs: () => 30 * DAY, now: () => now })).list().map(e => e.id), ['c'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('expired at start: the file is rewritten without them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      const file = join(dir, 'closed-tabs.json')
      const first = await ClosedHistory.open({ file, retentionMs: () => undefined, now: () => NOW })
      first.record(entry('old', NOW - 31 * DAY))
      first.record(entry('young', NOW - 29 * DAY))
      await first.flush()
      await (await ClosedHistory.open({ file, retentionMs: () => 30 * DAY, now: () => NOW })).flush()
      assert.deepEqual(parseClosed(JSON.parse(readFileSync(file, 'utf8'))).map(e => e.id), ['young'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('browser closed history: the lifecycle (close, delete, restore, empty, expire)', () => {
  const open = async (dir: string, now: () => number) => ClosedHistory.open({ file: join(dir, 'closed-tabs.json'), retentionMs: () => 30 * DAY, now })

  test('close keeps the tab where its agent sees it; delete moves it to the reserve, out of the agent\'s sight', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      const h = await open(dir, () => NOW)
      h.record(entry('a1', NOW))
      h.record(entry('a2', NOW - 1))
      h.record(entry('b1', NOW, { ownerSlotId: 'b' }))
      assert.deepEqual(h.closedOf('a').map(e => e.id), ['a1', 'a2'])
      assert.deepEqual(h.counts(4), { active: 4, closed: 3, reserved: 0 })
      assert.equal(h.delete('b1', 'a'), false, 'another agent\'s tab is not this agent\'s to delete')
      assert.equal(h.delete('a1', 'a'), true)
      assert.equal(h.delete('a1', 'a'), false, 'already in the reserve')
      assert.deepEqual(h.closedOf('a').map(e => e.id), ['a2'])
      assert.deepEqual(h.closed().map(e => e.id), ['b1', 'a2'])
      assert.deepEqual(h.reserved().map(e => e.id), ['a1'])
      assert.deepEqual(h.counts(), { active: 0, closed: 2, reserved: 1 })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('restore brings a reserved tab back to closed (its agent sees it again); empty-now removes the reserve for good', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      let now = NOW
      const h = await open(dir, () => now)
      h.record(entry('a1', NOW)); h.record(entry('a2', NOW)); h.record(entry('a3', NOW))
      for (const id of ['a1', 'a2', 'a3']) h.delete(id, 'a')
      now = NOW + 5
      assert.equal(h.restore('a1'), true)
      assert.equal(h.restore('a1'), false, 'not in the reserve any more')
      assert.equal(h.get('a1')!.restoredAt, NOW + 5)
      assert.deepEqual(h.closedOf('a').map(e => e.id), ['a1'])
      assert.equal(h.emptyReserved(['a2']), 1)
      assert.deepEqual(h.reserved().map(e => e.id), ['a3'])
      assert.equal(h.emptyReserved(), 1)
      assert.deepEqual(h.counts(), { active: 0, closed: 1, reserved: 0 })
      await h.flush()
      assert.deepEqual((await open(dir, () => now)).list().map(e => e.id), ['a1'], 'on disk too')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('release (the person\'s "Liberar"): that owner\'s closed entries go to the reserve in one write; the rest stay', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      let now = NOW
      const h = await open(dir, () => now)
      h.record(entry('a1', NOW)); h.record(entry('a2', NOW - 1)); h.record(entry('a3', NOW - 2)); h.record(entry('b1', NOW, { ownerSlotId: 'b' }))
      h.delete('a3', 'a')
      now = NOW + 7
      h.restore('a3')
      now = NOW + 9
      assert.equal(h.release(['a1', 'a3', 'b1', 'nope'], 'a'), 2, 'the ids of another owner or unknown are left alone')
      assert.deepEqual(h.reserved().map(e => e.id).sort(), ['a1', 'a3'])
      assert.equal(h.get('a1')!.deletedAt, NOW + 9)
      assert.equal(h.get('a3')!.restoredAt, undefined, 'a restored entry released again starts its reserve clock')
      assert.deepEqual(h.closedOf('a').map(e => e.id), ['a2'], 'out of the agent\'s sight, as its own delete would')
      assert.deepEqual(h.closed().map(e => e.id).sort(), ['a2', 'b1'])
      assert.equal(h.release(['a1'], 'a'), 0, 'already in the reserve')
      assert.equal(h.release([], 'a'), 0)
      await h.flush()
      assert.deepEqual((await open(dir, () => now)).reserved().map(e => e.id).sort(), ['a1', 'a3'], 'on disk too')
      now = NOW + 30 * DAY + 5
      assert.equal(h.purge(), 2)
      assert.deepEqual(h.list().map(e => e.id).sort(), ['a1', 'a3'], 'released entries expire from the release, not from the close')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('releaseAll (the pad\'s "Mandar as guias fechadas para a lixeira"): every closed entry of every owner, one write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      let now = NOW
      const h = await open(dir, () => now)
      h.record(entry('a1', NOW)); h.record(entry('a2', NOW - 1)); h.record(entry('b1', NOW, { ownerSlotId: 'b' }))
      h.delete('a2', 'a')
      now = NOW + 5
      assert.equal(h.releaseAll(), 2, 'the one already in the reserve is not counted')
      assert.deepEqual(h.closed(), [])
      assert.equal(h.get('b1')!.deletedAt, NOW + 5)
      assert.equal(h.releaseAll(), 0)
      assert.equal(h.restore('b1'), true, 'reversible: each comes back from the Lixeira')
      await h.flush()
      assert.deepEqual((await open(dir, () => now)).reserved().map(e => e.id).sort(), ['a1', 'a2'], 'on disk too')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('expiry at 30 days (injected clock): closed and reserved alike, each from when it entered its state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tether-closed-'))
    try {
      let now = NOW
      const h = await open(dir, () => now)
      h.record(entry('closed', NOW))
      h.record(entry('deleted', NOW))
      h.record(entry('late', NOW))
      now = NOW + 10 * DAY
      h.delete('late', 'a')
      now = NOW
      h.delete('deleted', 'a')
      now = NOW + 30 * DAY - 1
      assert.equal(h.purge(), 0, 'a day short of nothing: nothing goes')
      now = NOW + 30 * DAY
      assert.equal(h.purge(), 2)
      assert.deepEqual(h.list().map(e => e.id), ['late'], 'deleted 10 days later: 10 days more')
      now = NOW + 40 * DAY
      assert.equal(h.purge(), 1)
      assert.deepEqual(h.list(), [])
      await h.flush()
      assert.deepEqual((await open(dir, () => now)).list(), [])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('browser closed history: an agent that ended', () => {
  const tabs = [{ tabId: 't1', ownerSlotId: 'a' }, { tabId: 't2', ownerSlotId: 'a' }, { tabId: 't3', ownerSlotId: 'a' }, { tabId: 't4', ownerSlotId: 'b' }, { tabId: 't5', ownerSlotId: 'a' }]
  const controls: Record<string, { holder: 'agent' | 'user'; asking: boolean }> = {
    t1: { holder: 'agent', asking: false }, t2: { holder: 'user', asking: false }, t3: { holder: 'user', asking: true },
  }
  test('its tabs close, except the ones with the person (taken, or a request open); other agents\' stay', () => {
    assert.deepEqual(tabsToCloseOnEnd(tabs, 'a', id => controls[id]).map(t => t.tabId), ['t1', 't5'])
  })
  test('a request flagged on a tab still marked as the agent\'s keeps it open', () => {
    assert.deepEqual(tabsToCloseOnEnd([{ tabId: 'x', ownerSlotId: 'a' }], 'a', () => ({ holder: 'agent', asking: true })), [])
  })
})
