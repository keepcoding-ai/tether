// The page of app.perf-resource-pad.test.ts: the resources pad mold (app/renderer/resource-pad.ts) alone, with the
// in-memory adapter and 5,000 synthetic records, and the hooks the test drives and counts with (window.__rpad). Bundled by
// the test as an IIFE; the window is the probe's own Electron (main.ts), with the app's stylesheets.
import { createResourcePad, ROW_HEIGHT } from '../../../app/renderer/resource-pad.ts'
import type { PadRequest, ResourceRecord } from '../../../app/renderer/resource-pad-rules.ts'
import { memoryAdapter, syntheticRecords } from '../../fixtures/resource-pad/memory-adapter.ts'

const OWNERS = 25
const PER_OWNER = 200
const all = syntheticRecords(OWNERS, PER_OWNER)
// A few in the reserve already: the mold never shows them (they are out of the list and of the closed view).
for (let i = 0; i < 30; i++) all.push({ id: `gone-${i}`, owner: 'slot-00', state: 'deleted', title: `Apagado ${i}`, at: Date.now() - i * 1000 })
const adapter = memoryAdapter(all)
const owners = [...new Set(all.map(r => r.owner))]
let detailsOpen = 0
let detailsDisposed = 0
/** The trail the mold gave the pad bar, the requests answered and the closed rows' own actions, as the probe heard them. */
let crumb: { item: string; back(): void } | undefined
const answered: string[] = []
const closedActs: string[] = []

const pad = createResourcePad({
  adapter,
  ownerLabel: owner => `Agente ${owner.slice(5)}`,
  words: { active: ['aberta', 'abertas'], closed: ['fechada', 'fechadas'], reserved: ['reservada', 'reservadas'] },
  initial: { expanded: owners },
  setCrumb: c => { crumb = c },
  closedActions: () => [{ id: 'reopen', label: 'Reabrir' }],
  onClosedAction: (r, act) => { closedActs.push(`${act} ${r.id}`) },
  requestKinds: [
    { id: 'login', label: ['login', 'logins'], act: 'Entrar', actMerged: 'Entrar uma vez', batch: 'Abrir todos' },
    { id: 'confirm', label: ['confirmação', 'confirmações'], batch: 'Recusar todas' },
  ],
  onRequest: (ids, kind, batch) => { answered.push(`${batch ? 'batch' : 'one'} ${kind} ${ids.join(',')}`) },
  renderDetail(record, host) {
    detailsOpen++
    const p = document.createElement('p')
    p.className = 'probe-detail'
    p.textContent = `${record.id} · ${record.title}`
    host.append(p)
    return { dispose: () => { detailsDisposed++ } }
  },
})
adapter.onChange = r => pad.upsert(r)
document.getElementById('host')!.append(pad.element)

// Rows touched since the last reset: the distinct rows a mutation landed in (text, attributes, the row added or taken out).
const touched = new Set<Element>()
const spacer = pad.element.querySelector('.rpad-list .rpad-spacer')!
new MutationObserver(list => {
  for (const m of list) {
    if (m.target === spacer) { for (const n of [...m.addedNodes, ...m.removedNodes]) touched.add(n as Element); continue }
    const node = m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement
    const row = node?.closest('.rpad-row')
    if (row) touched.add(row)
  }
}).observe(spacer, { subtree: true, childList: true, characterData: true, attributes: true })

let setMs = 0
const t0 = performance.now()
pad.setRecords(all.filter(r => r.state !== 'deleted'))
setMs = performance.now() - t0

const frame = (): Promise<void> => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))))

declare global { interface Window { __rpad: unknown } }
window.__rpad = {
  rowHeight: ROW_HEIGHT,
  setMs,
  frame,
  view: (reset?: boolean) => pad.testView(reset),
  /** The touched rows since the last call (and resets). */
  touched(): number { const n = touched.size; touched.clear(); return n },
  record: (id: string): ResourceRecord | undefined => adapter.records.get(id),
  upsert(r: ResourceRecord): void { adapter.records.set(r.id, r); pad.upsert(r) },
  /** Many upserts in one task (a burst of events). */
  burst(list: ResourceRecord[]): void { for (const r of list) { adapter.records.set(r.id, r); pad.upsert(r) } },
  /** The real scroll position of the list's scroller. */
  domScroll: (): number => (pad.element.querySelector('.rpad-list .rpad-scroller') as HTMLElement).scrollTop,
  scrollTo(top: number): void { (pad.element.querySelector('.rpad-list .rpad-scroller') as HTMLElement).scrollTop = top },
  details: () => ({ open: detailsOpen, disposed: detailsDisposed, id: pad.detailId() }),
  counts: () => adapter.counts(),
  requests(list: PadRequest[]): void { pad.setRequests(list) },
  crumb: (): string | undefined => crumb?.item,
  /** The pad bar's ‹ (or a click on the pad's name): the trail's back. */
  crumbBack(): void { crumb?.back() },
  answered: () => answered.slice(),
  closedActs: () => closedActs.slice(),
  calls: () => adapter.calls.slice(),
}
