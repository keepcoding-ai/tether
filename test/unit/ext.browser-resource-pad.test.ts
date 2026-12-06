// The pad "Browser" on the resources mold (extensions/browser/resource-adapter.ts): the adapter keeps the mold's contract over the
// real closed history (closed-history.ts, R1's lifecycle), "Liberar" goes through the person's release, and the records the pad
// pushes (open tabs, closed entries) say what the rows show, pushed so that a record that did not change is not touched.
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { ClosedHistory } from '../../extensions/browser/closed-history.ts'
import type { ClosedTab } from '../../extensions/browser/closed-rules.ts'
import type { PadTab } from '../../extensions/browser/pad-rules.ts'
import {
  BROWSER_WORDS, browserAdapter, type BrowserResourceService, closedRecord, openRecord, openRecordId, RecordSync, tabIdOfRecord,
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

  test('the words: "abertas · fechadas · na lixeira"', () => {
    assert.deepEqual(BROWSER_WORDS.active, ['aberta', 'abertas'])
    assert.deepEqual(BROWSER_WORDS.reserved, ['na lixeira', 'na lixeira'])
  })
})

describe('browser pad: the records', () => {
  test('a closed entry: its title (or address), the address and who closed it, at the time it entered its state', () => {
    const r = closedRecord(entry('c1', NOW, { by: 'user', restoredAt: NOW + 5 }))
    assert.deepEqual(r, { id: 'c1', owner: 'a', state: 'closed', title: 'Página c1', sub: 'c1.test/x', closedNote: 'fechada por você', at: NOW + 5 })
    assert.equal(closedRecord(entry('c2', NOW, { title: '' })).title, 'c2.test/x')
    assert.equal(closedRecord(entry('d1', NOW, { deletedAt: NOW + 9 })).state, 'deleted')
  })

  const tab = (over: Partial<PadTab> = {}): PadTab =>
    ({ tabId: 't1', ownerSlotId: 'a', title: 'Docs', url: 'https://docs.test/a', control: 'agent', asking: false, expired: false, ...over })
  const base = { seenAt: NOW, ownerName: 'Sonda', ended: false, now: NOW }

  test('an open tab: its own id space, the address, one state word', () => {
    const r = openRecord(tab(), base)
    assert.deepEqual(r, { id: 'open:t1', owner: 'a', state: 'active', title: 'Docs', sub: 'docs.test/a', at: NOW })
    assert.equal(tabIdOfRecord(r.id), 't1')
    assert.equal(tabIdOfRecord('t1'), undefined, 'a closed entry\'s id is not a tab\'s')
    assert.equal(openRecord(tab(), { ...base, where: 'Mesa 2' }).sub, 'docs.test/a · Em Mesa 2', 'a tab off the Browser desk says where it lives')
    assert.equal(openRecord(tab({ asking: true, control: 'user' }), base).badge, 'pede ajuda')
    assert.equal(openRecord(tab({ control: 'user' }), base).badge, 'com você')
    assert.equal(openRecord(tab({ control: 'paused' }), base).badge, 'pausada')
    assert.equal(openRecord(tab(), { ...base, action: { kind: 'typing', at: NOW - 100 } }).badge, 'digitando em docs.test')
    assert.equal(openRecord(tab(), { ...base, action: { kind: 'typing', at: NOW - 60_000 } }).badge, undefined, 'a stale action says nothing')
    assert.equal(openRecord(tab({ control: 'paused' }), { ...base, ended: true }).badge, undefined, 'an ended owner: the group says it')
    assert.equal(openRecord(tab({ control: 'user' }), { ...base, ended: true }).badge, 'com você', 'but a tab she holds of an ended agent is hers')
    assert.equal(openRecord(tab({ ownerSlotId: 'person', control: 'user' }), base).badge, undefined, 'her own tab has no state word')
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
