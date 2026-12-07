// The pad "Browser" on the resources mold (extensions/browser/resource-adapter.ts): the adapter keeps the mold's contract over the
// real closed history (closed-history.ts, R1's lifecycle), "Liberar" goes through the person's release, and the records the pad
// pushes (open tabs, closed entries) say what the rows show, pushed so that a record that did not change is not touched.
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rowBar, type ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { ClosedHistory } from '../../extensions/browser/closed-history.ts'
import type { ClosedTab } from '../../extensions/browser/closed-rules.ts'
import { type PadTab, shortAddress } from '../../extensions/browser/pad-rules.ts'
import {
  BROWSER_ROW_ACTIONS, BROWSER_USE, BROWSER_WORDS, browserAdapter, type BrowserResourceService, type BrowserTabOps, closedRecord, leaseDeadline, openRecord, openRecordId,
  RecordSync, tabIdOfRecord,
} from '../../extensions/browser/resource-adapter.ts'
import { checkResourceAdapter } from './resource-pad.contract.ts'

const NOW = 1_800_000_000_000
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const entry = (id: string, closedAt: number, over: Partial<ClosedTab> = {}): ClosedTab =>
  ({ id, ownerSlotId: 'a', ownerName: 'Sonda', title: `Página ${id}`, url: `https://${id}.test/x`, closedAt, by: 'agent', ...over })

/** Main's channels as main.ts answers them, over a real history in a fresh folder. */
async function service(): Promise<{ svc: BrowserResourceService; h: ClosedHistory; calls: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'tether-brpad-'))
  dirs.push(dir)
  let now = NOW
  const h = await ClosedHistory.open({ file: join(dir, 'closed-tabs.json'), retentionMs: () => undefined, now: () => now++ })
  const calls: string[] = []
  const svc: BrowserResourceService = {
    resourceCounts: async () => h.counts(0),
    reservedList: async () => h.reserved(),
    restoreReserved: async id => h.restore(id),
    emptyReserved: async ids => h.emptyReserved(ids),
    releaseClosed: async (slotId, ids) => { calls.push(`release ${slotId} ${ids.join(',')}`); return h.release(ids, slotId) },
  }
  return { svc, h, calls }
}

describe('browser pad adapter: the mold\'s contract', () => {
  test('over the real closed history (one open tab, two closed, two in the reserve)', async () => {
    await checkResourceAdapter(async () => {
      const { svc, h } = await service()
      h.record(entry('c1', NOW - 10)); h.record(entry('c2', NOW - 20)); h.record(entry('d1', NOW - 30)); h.record(entry('d2', NOW - 40))
      h.delete('d2', 'a')
      h.delete('d1', 'a')
      return browserAdapter(svc, () => 1)
    })
  })
})

describe('browser pad adapter: the person\'s side', () => {
  test('"Liberar" sends the closed ids only: an open tab\'s record never reaches main', async () => {
    const { svc, h, calls } = await service()
    h.record(entry('c1', NOW))
    const a = browserAdapter(svc)
    assert.equal(await a.release('a', ['c1', openRecordId('t9')]), 1)
    assert.deepEqual(calls, ['release a c1'])
    assert.deepEqual((await a.reserved()).map(r => [r.id, r.state, r.owner]), [['c1', 'deleted', 'a']])
  })

  test('the header counts the open tabs the pad knows (panes not loaded too), the rest from main', async () => {
    const { svc, h } = await service()
    h.record(entry('c1', NOW))
    assert.deepEqual(await browserAdapter(svc).counts(), { active: 0, closed: 1, reserved: 0 }, 'main\'s live tabs without a count of its own')
    assert.deepEqual(await browserAdapter(svc, () => 7).counts(), { active: 7, closed: 1, reserved: 0 })
  })

  test('the words: "abertas · fechadas · na reserva"', () => {
    assert.deepEqual(BROWSER_WORDS.active, ['aberta', 'abertas'])
    assert.deepEqual(BROWSER_WORDS.reserved, ['na reserva', 'na reserva'])
  })
})

describe('browser pad adapter: close and reopen (Fechar, Limpar, Desfazer)', () => {
  /** A fake of the renderer's side: tabs closed and entries reopened, in order. */
  const fakeOps = (): { ops: BrowserTabOps; log: string[] } => {
    const log: string[] = []
    let n = 0
    return {
      log,
      ops: {
        closeTabs: async ids => { log.push(`close ${ids.join(',')}`); return ids.length },
        reopen: async id => { log.push(`reopen ${id}`); return id === 'gone' ? undefined : `new${++n}` },
      },
    }
  }

  test('without the renderer ops the mold offers no close', async () => {
    const { svc } = await service()
    const a = browserAdapter(svc)
    assert.equal(a.close, undefined)
    assert.equal(a.reopen, undefined)
  })

  test('close takes the tab ids of open records; reopen takes the id of a closed entry or the record the close came from (Desfazer)', async () => {
    const { svc } = await service()
    const { ops, log } = fakeOps()
    const a = browserAdapter(svc, undefined, ops)
    assert.equal(await a.close!('a', [openRecordId('t1'), openRecordId('t2'), 'c9']), 2, 'the id of a closed entry is not an open tab')
    assert.equal(await a.close!('a', ['c9']), 0)
    assert.equal(await a.reopen!('a', [openRecordId('t1'), 'c1', 'gone']), 2)
    assert.deepEqual(log, ['close t1,t2', 'reopen t1', 'reopen c1', 'reopen gone'], 'a closed entry keeps the id of its tab')
  })

  test('the undo of a "Reabrir" closes the tab that came back, not the old entry', async () => {
    const { svc } = await service()
    const { ops, log } = fakeOps()
    const a = browserAdapter(svc, undefined, ops)
    await a.reopen!('a', ['c1'])
    assert.equal(await a.close!('a', ['c1']), 1)
    assert.deepEqual(log, ['reopen c1', 'close new1'])
  })
})

describe('browser pad: the records', () => {
  test('a closed entry: its title (or address), the address and who closed it, at the time it entered its state', () => {
    const r = closedRecord(entry('c1', NOW, { by: 'user', restoredAt: NOW + 5 }))
    assert.deepEqual(r, { id: 'c1', owner: 'a', state: 'closed', title: 'Página c1', sub: 'c1.test/x', closedNote: 'você fechou', at: NOW + 5 })
    assert.equal(closedRecord(entry('c2', NOW, { title: '' })).title, 'c2.test/x')
    assert.equal(closedRecord(entry('d1', NOW, { deletedAt: NOW + 9 })).state, 'deleted')
  })

  const tab = (over: Partial<PadTab> = {}): PadTab =>
    ({ tabId: 't1', ownerSlotId: 'a', title: 'Docs', url: 'https://docs.test/a', control: 'agent', asking: false, expired: false, ...over })
  const base = { seenAt: NOW, ownerName: 'Sonda', ended: false, now: NOW }

  test('an open tab: its own id space; the detail is domain · what it does · lease · where; the value only a request', () => {
    const r = openRecord(tab(), base)
    assert.deepEqual(r, { id: 'open:t1', owner: 'a', state: 'active', title: 'Docs', sub: 'docs.test', at: NOW })
    assert.equal(tabIdOfRecord(r.id), 't1')
    assert.equal(tabIdOfRecord('t1'), undefined, 'a closed entry\'s id is not a tab\'s')
    assert.equal(openRecord(tab(), { ...base, where: 'Mesa 2' }).sub, 'docs.test · Em Mesa 2', 'a tab off the Browser desk says where it lives')
    assert.equal(openRecord(tab(), { ...base, lease: 'até 15:40', where: 'Mesa 2' }).sub, 'docs.test · até 15:40 · Em Mesa 2')
    const sub = (t: PadTab, over: object = {}): string | undefined => openRecord(t, { ...base, ...over }).sub
    assert.equal(sub(tab(), { action: { kind: 'typing', at: NOW - 100 }, lease: 'até 15:40' }), 'docs.test · digitando em docs.test · até 15:40')
    assert.equal(sub(tab(), { action: { kind: 'typing', at: NOW - 60_000 } }), 'docs.test', 'a stale action says nothing')
    assert.equal(sub(tab({ control: 'user' })), 'docs.test · com você')
    assert.equal(sub(tab({ control: 'paused' })), 'docs.test · pausada')
    assert.equal(sub(tab({ control: 'paused' }), { ended: true }), 'docs.test', 'an ended owner: the group says it')
    assert.equal(sub(tab({ control: 'user' }), { ended: true }), 'docs.test · com você', 'but a tab she holds of an ended agent is hers')
    assert.equal(sub(tab({ ownerSlotId: 'person', control: 'user' })), 'docs.test', 'her own tab has no state word')
    assert.equal(openRecord(tab({ asking: true, control: 'user' }), base).badge, 'pede ajuda', 'the value is the request')
    assert.equal(sub(tab({ asking: true, control: 'user' })), 'docs.test', 'and the detail does not repeat it')
    for (const t of [tab(), tab({ control: 'paused' }), tab({ control: 'user' })]) assert.equal(openRecord(t, { ...base, action: { kind: 'typing', at: NOW } }).badge, undefined, 'no state word in the value')
    assert.equal(openRecord(tab(), { ...base, seenAt: NOW - 5_000, action: { kind: 'typing', at: NOW - 100 } }).at, NOW - 100, 'the time is the last action\'s')
    assert.equal(openRecord(tab(), { ...base, seenAt: NOW, action: { kind: 'typing', at: NOW - 100 } }).at, NOW, 'never before the pad knew the tab')
    assert.equal(openRecord(tab({ url: 'file:///C:/docs/a.html' }), base).sub, shortAddress('file:///C:/docs/a.html'), 'a page with no host shows its address')
  })

  test('use: the agent acts on the tab now (holds it, loaded, fresh action); abandoned: owner ended or lease ran out; hers and the person\'s hold are neither', () => {
    const sig = (t: PadTab, over: object = {}): string | undefined => openRecord(t, { ...base, ...over }).sig
    const acting = { action: { kind: 'clicking' as const, at: NOW - 1_000 } }
    assert.equal(sig(tab(), acting), 'use')
    assert.equal(sig(tab()), undefined, 'idle: free')
    assert.equal(sig(tab(), { action: { kind: 'clicking', at: NOW - 60_000 } }), undefined, 'a stale action is not use')
    assert.equal(sig(tab(), { ...acting, loaded: false }), undefined, 'a pane not loaded cannot be in use')
    assert.equal(sig(tab({ control: 'paused' }), acting), undefined)
    assert.equal(sig(tab({ control: 'user' }), acting), undefined, 'the person holds it')
    assert.equal(sig(tab({ ownerSlotId: 'person' }), acting), undefined, 'her own tab is never in use')
    assert.equal(sig(tab(), { ended: true }), 'abandoned')
    assert.equal(sig(tab(), { leaseExpired: true }), 'abandoned')
    assert.equal(sig(tab({ control: 'paused' }), { ended: true }), 'abandoned')
    assert.equal(sig(tab({ control: 'user' }), { ended: true }), undefined, 'a tab she holds of an ended agent stays hers')
    assert.equal(sig(tab({ ownerSlotId: 'person' }), { ended: true, leaseExpired: true }), undefined, 'her own tab has no lease and no owner to lose')
    assert.equal(sig(tab(), { ...acting, ended: true }), 'abandoned', 'the agent is gone: not in use')
    const used = openRecord(tab(), { ...base, ...acting }), gone = openRecord(tab(), { ...base, ended: true }), idle = openRecord(tab(), base)
    assert.deepEqual([BROWSER_USE.inUse(used), BROWSER_USE.abandoned(used)], [true, false])
    assert.deepEqual([BROWSER_USE.inUse(gone), BROWSER_USE.abandoned(gone)], [false, true])
    assert.deepEqual([BROWSER_USE.inUse(idle), BROWSER_USE.abandoned(idle)], [false, false])
  })

  test('the lease\'s deadline as the row says it: the sliding window moved by the last use, or the fixed end, whichever comes first', () => {
    assert.equal(leaseDeadline({ lastUseAt: 100, idleMs: 50, renewals: 0 }), 150)
    assert.equal(leaseDeadline({ lastUseAt: 100, idleMs: 50, renewals: 0 }, 120), 170, 'a use the interface saw moves it')
    assert.equal(leaseDeadline({ lastUseAt: 100, idleMs: 50, until: 130, renewals: 1 }), 130)
    assert.equal(leaseDeadline({ lastUseAt: 100, until: 500, renewals: 0 }), 500)
    assert.equal(leaseDeadline({ lastUseAt: 100, renewals: 0 }), undefined, 'no deadline')
  })

  test('the row\'s bar: red Fechar, then 👁 Espiar, one icon each; the ⋯ holds the rest (the tab\'s menu)', () => {
    const plan = rowBar(BROWSER_ROW_ACTIONS)
    assert.deepEqual(plan.icons.map(a => [a.id, a.slot, a.icon]), [['resource.close', 'red', 'x'], ['browser.peek', 'own', 'eye']])
    assert.deepEqual(plan.more, [])
    assert.deepEqual(rowBar(BROWSER_ROW_ACTIONS, { narrow: true }).icons.map(a => a.id), ['resource.close'], 'narrow: the red one alone')
    assert.deepEqual(rowBar(BROWSER_ROW_ACTIONS, { narrow: true }).more.map(a => a.tip), ['Espiar'])
  })

  test('the sync pushes every record once and removes only what left; the mold leaves the same ones alone', () => {
    const seen: string[] = []
    const shown = new Map<string, ResourceRecord>()
    const target = {
      upsert(r: ResourceRecord) { const old = shown.get(r.id); if (!old || JSON.stringify(old) !== JSON.stringify(r)) seen.push(`upsert ${r.id}`); shown.set(r.id, r) },
      remove(id: string) { seen.push(`remove ${id}`); shown.delete(id) },
    }
    const s = new RecordSync(target)
    const c1 = closedRecord(entry('c1', NOW)), c2 = closedRecord(entry('c2', NOW))
    s.sync([c1, c2])
    s.sync([c1, { ...c2, title: 'Outra' }])
    s.sync([c1])
    assert.deepEqual(seen, ['upsert c1', 'upsert c2', 'upsert c2', 'remove c2'])
  })
})
