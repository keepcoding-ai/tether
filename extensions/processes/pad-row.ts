// A process' row in the pad "Processos" (the mold's `row`, app/renderer/resource-pad.ts): five fixed lines, one height for
// every row (the virtual list places rows by arithmetic):
//   1. the state's mark, the name, "visto de longe", when (with the expiry of one stopped long ago);
//   2. what it is for (else its command, dim);
//   3. the ports (links while they listen), the memory, "Pode liberar memória", the ficha (cuida, precisam, espere);
//   4. who started it, who stopped it and why, who uses it until when;
//   5. the actions in view (pad-row-actions.ts) and the row's own line: a refusal, the wait for uses, why it failed.
// A bind writes only what changed: each cell's text is compared, and a line made of chips or links (ports, ficha, people) is
// rebuilt only when its own signature changed. A memory sample changes the memory cell's text and nothing else; the time is
// written by the pad's clock (pad.ts), never by a redraw.
import { icon } from '../../app/renderer/icons.ts'
import type { ProcAuthor, ProcState } from '../../src/daemon/procs.ts'
import type { ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { activeWait } from '../../src/daemon/proc-texts.ts'
import { type CardParts, el } from './card-parts.ts'
import { bindRowActions, createRowActions, disposeRowActions, type RowBarHost } from './pad-row-actions.ts'
import type { RowState } from './pad-records.ts'
import { procAfarBadge } from './proc-afar.ts'
import { canFreeMemory, commandLine, FREE_MEMORY_TEXT, FREE_MEMORY_TIP, markOf, memoryLabel, waitingText, whenLine } from './proc-rules.ts'

/** Five lines of 17 px and the row's padding. */
export const PROC_ROW = 96

export interface ProcRowHost {
  proc(name: string): ProcState | undefined
  row(name: string): RowState | undefined
  parts: CardParts
  retentionDays(): number
  /** An agent's pane name now, for the chips' signature (a rename redraws the chip). */
  agentName(slotId: string): string | undefined
  /** The rows of the row's action bar and its menus. */
  bar: RowBarHost
}

type Line = HTMLElement & { _sig?: string }

const setText = (e: HTMLElement, text: string): void => { if (e.textContent !== text) e.textContent = text }
const setHidden = (e: HTMLElement, hidden: boolean): void => { if (e.hidden !== hidden) e.hidden = hidden }
const setAttr = (e: HTMLElement, name: string, value: string): void => { if (e.getAttribute(name) !== value) e.setAttribute(name, value) }
/** Rebuilds a line's children only when what it shows changed. */
function rebuild(line: Line, sig: string, build: () => void): void {
  if (line._sig === sig) return
  line._sig = sig
  line.replaceChildren()
  build()
}

export function procRow(host: ProcRowHost): { create(): HTMLElement; bind(content: HTMLElement, r: ResourceRecord): void; dispose(content: HTMLElement): void } {
  const by = (a: ProcAuthor | undefined): string => (a ? `${a.kind}/${a.slotId ?? ''}/${a.name ?? ''}/${a.label ?? a.user ?? ''}/${a.slotId ? host.agentName(a.slotId) ?? '' : ''}` : '')
  return {
    create(): HTMLElement {
      const box = el('div', 'pr-r')
      const l1 = el('div', 'pr-l1')
      const when = el('span', 'pr-when')
      when.dataset.role = 'when'
      const afar = el('span', 'pr-afar')
      afar.dataset.role = 'afar'
      l1.append(el('span', 'pr-mark'), el('span', 'pr-name'), afar, when)
      const l2 = el('div', 'pr-l2')
      const purpose = el('span', 'pr-purpose')
      purpose.dataset.role = 'purpose'
      l2.append(purpose, el('span', 'pr-cmd'))
      const l3 = el('div', 'pr-l3')
      l3.dataset.role = 'facts'
      const mem = el('span', 'pr-fact pr-mem')
      mem.dataset.role = 'memory'
      const suggest = el('span', 'pr-fact pr-suggest')
      suggest.dataset.role = 'free-memory'
      suggest.title = FREE_MEMORY_TIP
      const ficha = el('span', 'pr-fact pr-ficha')
      ficha.dataset.role = 'ficha'
      l3.append(el('span', 'pr-fact pr-ports'), mem, suggest, ficha)
      const l4 = el('div', 'pr-l4')
      l4.dataset.role = 'people'
      const l5 = el('div', 'pr-l5')
      l5.append(createRowActions(host.bar), el('span', 'pr-status'))
      box.append(l1, l2, l3, l4, l5)
      return box
    },
    dispose(box: HTMLElement): void {
      const acts = box.lastElementChild?.firstElementChild
      if (acts instanceof HTMLElement) disposeRowActions(acts)
    },
    bind(box: HTMLElement, r: ResourceRecord): void {
      const p = host.proc(r.id)
      if (!p) return
      const row = host.row(p.name)
      const now = Date.now()
      if (box.dataset.proc !== p.name) box.dataset.proc = p.name
      if (box.dataset.status !== p.status) box.dataset.status = p.status
      const tip = p.card.description ?? ''
      if (box.title !== tip) box.title = tip
      const [l1, l2, l3, l4, l5] = box.children as unknown as HTMLElement[]
      // 1
      const [mark, name, afar, when] = l1!.children as unknown as HTMLElement[]
      if (mark!.dataset.mark !== markOf(p)) {
        mark!.dataset.mark = markOf(p)
        mark!.replaceChildren()
        if (markOf(p) === 'warn') mark!.append(icon('warning'))
      }
      setText(name!, p.name)
      const far = procAfarBadge(p)
      setHidden(afar!, !far)
      if (far) { setText(afar!, far.text); afar!.className = `pr-afar ${far.kind}`; afar!.title = far.tip; setAttr(afar!, 'aria-label', far.tip) }
      setText(when!, whenLine(p, now, host.retentionDays()))
      // 2
      const [purpose, cmd] = l2!.children as unknown as HTMLElement[]
      const what = p.card.purpose ?? ''
      setText(purpose!, what)
      if (purpose!.title !== what) purpose!.title = what
      setText(cmd!, what ? '' : commandLine(p.card))
      // 3
      const [ports, mem, suggest, ficha] = l3!.children as unknown as Line[]
      rebuild(ports!, (p.ports ?? p.card.ports.map(port => ({ port, listening: false }))).map(x => `${x.port}${x.listening ? '+' : ''}`).join(','), () => host.parts.ports(p, ports!))
      setText(mem!, memoryLabel(p) ?? '')
      setText(suggest!, canFreeMemory(p, now) ? FREE_MEMORY_TEXT : '')
      const wait = activeWait(p.card, now)
      rebuild(ficha!, `${p.card.owner ?? ''}|${(p.card.needs ?? []).map(n => `${n.who}:${n.what}`).join(',')}|${wait ? `${wait.who}:${wait.reason}:${wait.until ?? ''}` : ''}`, () => host.parts.ficha(p, ficha!))
      // 4
      rebuild(l4 as Line, [p.status, by(p.startedBy), by(p.stoppedBy), p.reason ?? '', ...(p.uses ?? []).map(u => `${by(u.by)}:${u.until}:${u.purpose}`)].join('|'), () => host.parts.people(p, l4!))
      // 5
      const [acts, status] = l5!.children as unknown as HTMLElement[]
      bindRowActions(acts!, p, row, p.name)
      const [role, text] = row?.error ? ['error', row.error] : row?.waitingUntil ? ['waiting', waitingText(row.waitingUntil)] : p.status === 'failed' && p.error ? ['failed', p.error] : ['', '']
      if ((status!.dataset.role ?? '') !== role) { if (role) status!.dataset.role = role; else delete status!.dataset.role }
      setText(status!, text)
      if (status!.title !== text) status!.title = text
    },
  }
}
