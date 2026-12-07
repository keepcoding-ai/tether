// An in-memory ResourceAdapter with R1's lifecycle (app/shared/resource-life.ts): active → closed → deleted (reserved) →
// gone. It plays the part an adopting pad plays over its own API: the reference the adapter contract runs against
// (test/unit/resource-pad.contract.ts) and the data source of the mold's bench (test/e2e/app.perf-resource-pad.test.ts).
// `onChange` is the pad's own event stream: what the mold would hear (`upsert` a record, `remove` an id).
import type { PadCounts, ResourceAdapter, ResourceRecord } from '../../../app/renderer/resource-pad-rules.ts'

export interface MemoryAdapter extends ResourceAdapter {
  readonly records: Map<string, ResourceRecord>
  /** Calls the adapter received, in order ('restore t1'...). */
  readonly calls: string[]
  onChange?: (record: ResourceRecord) => void
}

export function memoryAdapter(list: readonly ResourceRecord[], now: () => number = Date.now): MemoryAdapter {
  const records = new Map(list.map(r => [r.id, { ...r }]))
  const calls: string[] = []
  const move = (owner: string, ids: readonly string[], from: ResourceRecord['state'], to: ResourceRecord['state']): number => {
    let n = 0
    for (const id of ids) {
      const r = records.get(id)
      if (!r || r.owner !== owner || r.state !== from) continue
      const next: ResourceRecord = { ...r, state: to, at: now() }
      records.set(id, next)
      a.onChange?.(next)
      n++
    }
    return n
  }
  const a: MemoryAdapter = {
    records,
    calls,
    async counts(): Promise<PadCounts> {
      calls.push('counts')
      let active = 0, closed = 0, reserved = 0, bytes = 0
      for (const r of records.values()) {
        if (r.state === 'active') active++
        else if (r.state === 'closed') closed++
        else reserved++
        bytes += r.bytes ?? 0
      }
      return { active, closed, reserved, bytes }
    },
    async reserved() {
      calls.push('reserved')
      return [...records.values()].filter(r => r.state === 'deleted').sort((x, y) => y.at - x.at).map(r => ({ ...r }))
    },
    async restore(id) {
      calls.push(`restore ${id}`)
      const r = records.get(id)
      if (!r || r.state !== 'deleted') return false
      const back: ResourceRecord = { ...r, state: 'closed', at: now() }
      records.set(id, back)
      a.onChange?.(back)
      return true
    },
    async emptyReserved(ids) {
      calls.push(`empty${ids ? ` ${ids.join(',')}` : ''}`)
      const only = ids ? new Set(ids) : undefined
      let n = 0
      for (const r of [...records.values()]) {
        if (r.state !== 'deleted' || (only && !only.has(r.id))) continue
        records.delete(r.id)
        n++
      }
      return n
    },
    async close(owner, ids) {
      calls.push(`close ${owner} ${ids.length}`)
      return move(owner, ids, 'active', 'closed')
    },
    async reopen(owner, ids) {
      calls.push(`reopen ${owner} ${ids.length}`)
      return move(owner, ids, 'closed', 'active')
    },
    async release(owner, ids) {
      calls.push(`release ${owner} ${ids.length}`)
      let n = 0
      for (const id of ids) {
        const r = records.get(id)
        if (!r || r.owner !== owner || r.state !== 'closed') continue
        const gone: ResourceRecord = { ...r, state: 'deleted', at: now() }
        records.set(id, gone)
        a.onChange?.(gone)
        n++
      }
      return n
    },
  }
  return a
}

/** `perOwner` records for each of `owners` agents; every fifth is active, the rest closed; ids `o<k>-r<n>`. */
export function syntheticRecords(owners: number, perOwner: number, base = Date.now()): ResourceRecord[] {
  const out: ResourceRecord[] = []
  for (let o = 0; o < owners; o++) {
    for (let n = 0; n < perOwner; n++) {
      out.push({
        id: `o${o}-r${n}`,
        owner: `slot-${String(o).padStart(2, '0')}`,
        state: n % 5 === 0 ? 'active' : 'closed',
        title: `Recurso ${n} do agente ${o}`,
        sub: `https://example.test/${o}/${n}`,
        at: base - (o * perOwner + n) * 1000,
        bytes: 1024 * ((n % 7) + 1),
      })
    }
  }
  return out
}
