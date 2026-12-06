// A process' row in the pad "Processos" (the mold's `row`, app/renderer/resource-pad.ts), on the model of the management pads:
// one row per process, two lines of one fixed height (the virtual list places rows by arithmetic):
//   - the state's dot (running, asks for attention or has a problem, down), the name, "visto de longe";
//   - dim below: the ports and the lease with its reason (running), or when and how it went down; a refusal, the wait for
//     uses or why it failed take that line's place;
//   - on the right the memory, or the problem's badge ("porta", "memória");
//   - the actions on hover or focus, in the same row (the core's action bar: Ver saída, Parar/Iniciar, ⋯).
// A bind writes only what changed (each cell's text compared); the time of a stopped one is written by the pad's clock (pad.ts).
import { icon } from '../../app/renderer/icons.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import type { ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { type CardParts, el } from './card-parts.ts'
import { bindRowActions, createRowActions, disposeRowActions, type RowBarHost } from './pad-row-actions.ts'
import type { RowState } from './pad-records.ts'
import { leaseLine, portsLine } from './pad-problems.ts'
import { procAfarBadge } from './proc-afar.ts'
import { isLive, markOf, memoryLabel, waitingText, whenLine } from './proc-rules.ts'

/** The mold's row: 36 px of two lines plus 8 px between rows. */
export const PROC_ROW = 44

export interface ProcRowHost {
  proc(name: string): ProcState | undefined
  row(name: string): RowState | undefined
  parts: CardParts
  retentionDays(): number
  /** An agent's pane name now. */
  agentName(slotId: string): string | undefined
  /** The badge of an open problem on this process ('porta', 'memória'), '' for none. */
  problem(name: string): string
  /** The rows of the row's action bar and its menus. */
  bar: RowBarHost
}

const setText = (e: HTMLElement, text: string): void => { if (e.textContent !== text) e.textContent = text }
const setHidden = (e: HTMLElement, hidden: boolean): void => { if (e.hidden !== hidden) e.hidden = hidden }
const setAttr = (e: HTMLElement, name: string, value: string): void => { if (e.getAttribute(name) !== value) e.setAttribute(name, value) }

export function procRow(host: ProcRowHost): { create(): HTMLElement; bind(content: HTMLElement, r: ResourceRecord): void; dispose(content: HTMLElement): void } {
  return {
    create(): HTMLElement {
      const box = el('div', 'pr-r')
      const mark = el('span', 'pr-mark')
      const main = el('div', 'pr-main')
      const l1 = el('div', 'pr-l1')
      const afar = el('span', 'pr-afar')
      afar.dataset.role = 'afar'
      l1.append(el('span', 'pr-name'), afar)
      const l2 = el('div', 'pr-l2')
      const sub = el('span', 'pr-sub')
      sub.dataset.role = 'facts'
      const when = el('span', 'pr-when')
      when.dataset.role = 'when'
      l2.append(sub, when, el('span', 'pr-status'))
      main.append(l1, l2)
      const right = el('span', 'pr-right')
      const mem = el('span', 'pr-mem')
      mem.dataset.role = 'memory'
      const badge = el('span', 'pr-badge')
      badge.dataset.role = 'problem'
      right.append(badge, mem)
      const hov = el('span', 'pr-hov')
      hov.append(createRowActions(host.bar))
      box.append(mark, main, right, hov)
      return box
    },
    dispose(box: HTMLElement): void {
      const acts = box.querySelector<HTMLElement>('.pr-acts')
      if (acts) disposeRowActions(acts)
    },
    bind(box: HTMLElement, r: ResourceRecord): void {
      const p = host.proc(r.id)
      if (!p) return
      const row = host.row(p.name)
      const now = Date.now()
      const problem = host.problem(p.name)
      if (box.dataset.proc !== p.name) box.dataset.proc = p.name
      if (box.dataset.status !== p.status) box.dataset.status = p.status
      const tip = p.card.description ?? p.card.purpose ?? ''
      if (box.title !== tip) box.title = tip
      const [mark, main, right, hov] = box.children as unknown as HTMLElement[]
      const m = problem ? 'warn' : markOf(p)
      if (mark!.dataset.mark !== m) {
        mark!.dataset.mark = m
        mark!.replaceChildren()
        if (m === 'warn' && !isLive(p)) mark!.append(icon('warning'))
      }
      const [l1, l2] = main!.children as unknown as HTMLElement[]
      const [name, afar] = l1!.children as unknown as HTMLElement[]
      setText(name!, p.name)
      const far = procAfarBadge(p)
      setHidden(afar!, !far)
      if (far) { setText(afar!, far.text); afar!.className = `pr-afar ${far.kind}`; afar!.title = far.tip; setAttr(afar!, 'aria-label', far.tip) }
      const [sub, when, status] = l2!.children as unknown as HTMLElement[]
      const [role, text] = row?.error ? ['error', row.error] : row?.waitingUntil ? ['waiting', waitingText(row.waitingUntil)] : p.status === 'failed' && p.error ? ['failed', p.error] : ['', '']
      if ((status!.dataset.role ?? '') !== role) { if (role) status!.dataset.role = role; else delete status!.dataset.role }
      setText(status!, text)
      if (status!.title !== text) status!.title = text
      const live = isLive(p)
      const facts = [portsLine(p), live ? leaseLine(p) : ''].filter(Boolean).join(' · ')
      setText(sub!, role ? '' : facts)
      setHidden(sub!, !!role || !facts)
      setText(when!, role || live ? '' : whenLine(p, now, host.retentionDays()))
      setHidden(when!, !!role || live)
      const [badge, mem] = right!.children as unknown as HTMLElement[]
      setText(badge!, problem)
      setHidden(badge!, !problem)
      setText(mem!, problem ? '' : memoryLabel(p) ?? '')
      setHidden(mem!, !!problem)
      box.classList.toggle('is-confirm', !!row?.confirmForget)
      bindRowActions(hov!.firstElementChild as HTMLElement, p, row, p.name)
    },
  }
}
