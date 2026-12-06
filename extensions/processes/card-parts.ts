// The pieces a process' card is made of, as DOM: the author chips (a click goes to the agent's pane), the ports (links while
// they listen), the memory, "Pode liberar memória", who started and stopped it and why, who uses it, and the ficha (cuida,
// precisam, espere). The pad's rows (pad-row.ts) rebuild one line from these only when that line changed; the card of the
// detail and of the `process` pane (process-view.ts) builds them whole. Texts and rules in proc-rules.ts.
import { icon } from '../../app/renderer/icons.ts'
import { identityMark, identityOf } from '../../app/renderer/agent-identity.ts'
import type { PaneEmblem } from '../../app/renderer/ext-api.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import { canFreeMemory, chipOf, fichaView, FREE_MEMORY_TEXT, FREE_MEMORY_TIP, memoryLabel, portViews, untilText } from './proc-rules.ts'

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
/** A button that runs on its own (its click stays here: a row's click that opens the detail never sees it). */
export const button = (className: string, text: string, run: () => void): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  b.addEventListener('click', ev => { ev.stopPropagation(); run() })
  return b
}
const sep = (): HTMLElement => el('span', 'pr-sep', '·')

export interface CardPartsHost {
  /** The agent's pane by slot id, if it is still in the tether. */
  agent(slotId: string): { name: string; kind?: string } | undefined
  /** The emblem the agent's tab wears (`panes.personEmblem`), when it has one: its mark then is the emblem, else its letter. */
  emblem?(slotId: string): PaneEmblem | undefined
  focusAgent(slotId: string): void
  openUrl(url: string): void
}

export interface CardParts {
  chip(by: ProcState['startedBy']): HTMLElement
  /** The ports, a link each while it listens. */
  ports(p: ProcState, into: HTMLElement): void
  /** Ports, memory and "Pode liberar memória", separated by "·" (the card's line; a row keeps them in cells of their own). */
  facts(p: ProcState, into: HTMLElement): void
  /** Who started it, who stopped it and why, who uses it until when. */
  people(p: ProcState, into: HTMLElement): void
  /** Who looks after it, who still needs it, who asked to wait: "cuida: kai · precisam: ana (e2e do checkout) +1 · espere: …". */
  ficha(p: ProcState, into: HTMLElement): void
}

export function cardParts(host: CardPartsHost): CardParts {
  function chip(by: ProcState['startedBy']): HTMLElement {
    const c = chipOf(by, by?.slotId ? host.agent(by.slotId) : undefined)
    const e = c.focusable ? button('pr-chip link', '', () => { if (c.slotId) host.focusAgent(c.slotId) }) : el('span', 'pr-chip')
    // An agent author is drawn as everywhere else: its engine, its emblem or letter (agent-identity.ts), then its name.
    const mark = c.icon === 'agent' && c.kind !== undefined ? identityMark(identityOf({ kind: c.kind, name: c.text, seed: c.slotId ?? c.text, emblem: c.slotId ? host.emblem?.(c.slotId) : undefined })) : undefined
    e.append(mark ?? icon(c.icon === 'agent' ? 'terminal-window' : c.icon === 'shell' ? 'terminal-window' : c.icon === 'person' ? 'eye' : 'globe-simple'), document.createTextNode(c.text))
    if (c.focusable) e.title = `Ir para o painel ${c.text}`
    return e
  }
  function ports(p: ProcState, into: HTMLElement): void {
    portViews(p).forEach((v, i) => {
      if (i) into.append(sep())
      if (v.url) {
        const a = button('pr-port live', v.text, () => host.openUrl(v.url!))
        a.title = `Abrir ${v.url}`
        into.append(a)
      } else into.append(el('span', 'pr-port', v.text))
    })
  }
  function facts(p: ProcState, into: HTMLElement): void {
    const parts: HTMLElement[] = []
    if (p.card.ports.length || p.ports?.length) { const box = el('span', 'pr-ports'); ports(p, box); parts.push(box) }
    const mem = memoryLabel(p)
    if (mem) { const m = el('span', 'pr-mem', mem); m.dataset.role = 'memory'; parts.push(m) }
    if (canFreeMemory(p)) {
      const s = el('span', 'pr-suggest', FREE_MEMORY_TEXT)
      s.dataset.role = 'free-memory'
      s.title = FREE_MEMORY_TIP
      parts.push(s)
    }
    parts.forEach((part, i) => { if (i) into.append(sep()); into.append(part) })
  }
  function people(p: ProcState, into: HTMLElement): void {
    if (p.startedBy) into.append(el('span', 'pr-dim', 'iniciado por '), chip(p.startedBy))
    // Who stopped it and why: a stop on purpose is told apart from one that was abandoned.
    if (p.status === 'stopped' && (p.stoppedBy || p.reason)) {
      if (into.childNodes.length) into.append(sep())
      if (p.stoppedBy) into.append(el('span', 'pr-dim', 'parado por '), chip(p.stoppedBy))
      if (p.reason) {
        const why = el('span', 'pr-dim', `${p.stoppedBy ? ' · ' : ''}motivo: ${p.reason}`)
        why.dataset.role = 'stop-reason'
        into.append(why)
      }
    }
    for (const u of p.uses ?? []) {
      if (into.childNodes.length) into.append(sep())
      into.append(el('span', 'pr-dim', 'em uso por '), chip(u.by), el('span', 'pr-dim', ` ${untilText(u)}`))
      into.lastElementChild!.setAttribute('title', u.purpose)
    }
  }
  function ficha(p: ProcState, into: HTMLElement): void {
    const { owner, needs, needsTip, wait, waitTip } = fichaView(p)
    if (owner) { const o = el('span', 'pr-dim', owner); o.dataset.role = 'owner'; into.append(o) }
    if (needs) {
      if (into.childNodes.length) into.append(sep())
      const n = el('span', 'pr-needs', needs); n.dataset.role = 'needs'; n.title = needsTip ?? ''; into.append(n)
    }
    if (wait) {
      if (into.childNodes.length) into.append(sep())
      const w = el('span', 'pr-espere', wait); w.dataset.role = 'espere'; w.title = waitTip ?? ''; into.append(w)
    }
  }
  return { chip, ports, facts, people, ficha }
}
