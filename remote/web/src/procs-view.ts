// The pocket app's process screen (tether de bolso, M5 5b2), over `procs.info`: the state, the ports, the memory, who started
// it, the uses declared on it and its recent history. Start, stop and restart are drawn only while the device holds
// `manage:procs`, and go through the manager (manage.ts: the op table's gesture and presence, one actId kept until the
// answer, resent on a fall); a refusal comes back in the words of "Sistema" (manage-rules.ts refusalWords). There is no
// event of processes: the screen reads when it opens, after each act and when the person asks ("Ler de novo"). The log of
// a process does not go from afar.
import type { ItemChanged } from './items-rules.ts'
import { base, button, chip, fields, heading, slot, type ThingDeps, type ThingScreen } from './items-view.ts'
import { refusalWords } from './manage-rules.ts'
import {
  authorText, clock, PROC_ACT_OP, procActsOf, procEventText, procInfoOf, procsRefusal, procStatusText, portsText, PROCS_TEXT as T, useText,
  type ProcAct, type ProcEvent, type ProcRow,
} from './procs-rules.ts'
import { el } from './ui-lite.ts'

export function mountProc(place: HTMLElement, name: string, d: ThingDeps): ThingScreen {
  let proc: ProcRow | undefined
  let events: ProcEvent[] = []
  let acting = false
  const can = (): boolean => d.canManageProcs?.() === true && d.procAct !== undefined

  const load = async (): Promise<void> => {
    const r = await b.read('procs.info', { name })
    if (b.disposed()) return
    const got = r ? procInfoOf(r) : undefined
    if (got) { proc = got.proc; events = got.events }
    paint()
    d.named()
  }
  const b = base(place, d, 'it-proc', load, { words: procsRefusal, readOnly: { text: T.readOnly, shows: () => !can() } })
  const head = slot('it-headp')
  const acts = slot('it-actsp')
  const facts = slot('it-factsp')
  const uses = slot('it-uses')
  const history = slot('it-activity')
  b.root.append(head, acts, facts, uses, history)

  const act = async (a: ProcAct): Promise<void> => {
    if (acting || !d.procAct) return
    acting = true
    b.root.setAttribute('aria-busy', 'true')
    b.counts.acts[PROC_ACT_OP[a]] = (b.counts.acts[PROC_ACT_OP[a]] ?? 0) + 1
    try {
      const r = await d.procAct(PROC_ACT_OP[a], { name })
      if (b.disposed()) return
      if (r.ok) b.note(T.done[a], 'ok')
      else b.note(r.code === 'locked' ? 'o aparelho está trancado' : refusalWords(r.code))
    } finally {
      acting = false
      b.root.removeAttribute('aria-busy')
    }
    b.reload()
  }

  const paint = (): void => {
    if (!proc) return
    const p = proc
    b.part(head, JSON.stringify([p.name, p.status, p.external, p.exitCode, p.attention]), () => {
      const chips = el('div', 'it-chips')
      chips.append(chip(procStatusText(p), `st-${p.status}`))
      if (p.attention) chips.append(chip('pede atenção', 'warn'))
      return [el('h1', 'it-title', p.name), chips]
    })
    const list = procActsOf(p, can())
    b.part(acts, JSON.stringify(list), () => {
      const r = el('div', 'it-row')
      for (const a of list) r.append(button(T.acts[a], `it-btn it-proc-${a}`, () => void act(a)))
      r.append(button(T.refresh, 'it-btn it-refresh', () => { b.note(''); b.reload() }))
      return [r]
    })
    b.part(facts, JSON.stringify([p.status, p.ports, p.memoryMB, p.startedAt, p.startedBy, p.command, p.description, p.exitAt]), () => [fields([
      [T.status, procStatusText(p)],
      [T.ports, portsText(p.ports) || undefined],
      [T.memory, p.memoryMB !== undefined ? `${Math.round(p.memoryMB)} MB` : undefined],
      [T.started, p.startedAt ? `${clock(p.startedAt)}${p.startedBy ? ` · ${authorText(p.startedBy)}` : ''}` : undefined],
      [T.description, p.description],
      [T.command, p.command],
    ]), el('p', 'it-dim', T.noLog)])
    b.part(uses, JSON.stringify(p.uses), () => {
      if (p.uses.length === 0) return []
      const ul = el('ul', 'it-list')
      for (const u of p.uses) ul.append(el('li', '', useText(u)))
      return [heading(T.uses), ul]
    })
    b.part(history, JSON.stringify(events), () => {
      const out: Node[] = [heading(T.history)]
      if (events.length === 0) { out.push(el('p', 'it-dim', T.noHistory)); return out }
      const ul = el('ul', 'it-act')
      for (const e of events) {
        const li = el('li', '')
        li.append(el('span', 'it-dim', [authorText(e.by), clock(e.ts)].filter(Boolean).join(' · ')), el('span', '', procEventText(e) + (e.reason ? ` (motivo: ${e.reason})` : '')))
        ul.append(li)
      }
      out.push(ul)
      return out
    })
  }

  b.root.append(el('p', 'it-dim it-loading', 'lendo…'))
  void load().then(() => b.root.querySelector('.it-loading')?.remove())

  return {
    kind: 'proc', id: name,
    title: () => proc?.name ?? name,
    sub: () => (proc ? procStatusText(proc) : ''),
    changed: (_c: ItemChanged) => {},
    caps: () => { b.root.querySelector<HTMLElement>('.it-ro')!.hidden = can(); paint() },
    probe: () => ({ reads: b.counts.reads, acts: { ...b.counts.acts } }),
    dispose: () => b.dispose(),
  }
}
