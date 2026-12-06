// The detail of a process in the pad "Processos" on the model of the management pads: the problem it carries, if any (the
// problem and its state, what each side needs, the options each with its consequence and one recommended, Aplicar and Adiar
// 1 h, what already happened), then the ficha (owner, purpose, lease and renewals, ports, memory, who needs it). Drawn when
// the detail paints (an open detail, a change of its process or of the problems), never per row.
import { rowLetter } from '../../app/renderer/resource-pad-rules.ts'
import type { ProcProblem } from '../../src/daemon/proc-problems.ts'
import { button, el } from './card-parts.ts'
import { stepTime } from './pad-problems.ts'

export interface ProblemViewHost {
  /** The option the person picked per problem (survives a repaint); absent: the recommended one. */
  picked: Map<string, string>
  answer(id: string, act: { option?: string; snooze?: boolean }): Promise<string | undefined>
  /** The agent's pane name now for a side, else what tetherd said. */
  who(slotId: string | undefined, said: string): string
}

const section = (text: string): HTMLElement => el('div', 'pr-sec', text)

export function problemView(p: ProcProblem, host: ProblemViewHost): HTMLElement {
  const box = el('div', 'pr-pbox')
  box.dataset.problem = p.id
  box.dataset.state = p.state
  const head = el('div', 'pr-pt')
  const st = el('span', 'pr-pst', p.stateText)
  st.dataset.role = 'problem-state'
  head.append(el('span', 'pr-pwarn', p.state === 'resolved' ? '✓' : '⚠'), el('b', 'pr-ptitle', p.title), st)
  box.append(head, el('div', 'pr-pd', p.text))
  if (p.resolution && p.state !== 'waiting-you') box.append(el('div', 'pr-pres', `Aplicado: ${p.resolution}`))
  box.append(section('O que cada lado precisa'))
  const sides = el('div', 'pr-sides')
  for (const s of p.sides) {
    const row = el('div', 'pr-side')
    const who = host.who(s.slotId, s.who)
    const main = el('div', 'pr-side-main')
    main.append(el('div', 'pr-t1', `${s.proc} · ${who}`), el('div', 'pr-t2', s.needs))
    row.append(el('span', 'pr-av', rowLetter(who)), main)
    sides.append(row)
  }
  box.append(sides)
  if (p.options.length) {
    box.append(section('Opções'))
    const opts = el('div', 'pr-opts')
    const chosen = host.picked.get(p.id) ?? p.options.find(o => o.recommended)?.id ?? p.options[0]!.id
    for (const o of p.options) {
      const label = el('label', `pr-opt${o.recommended ? ' is-rec' : ''}`)
      label.dataset.option = o.id
      const radio = el('input', '')
      radio.type = 'radio'
      radio.name = `pr-opt-${p.id}`
      radio.value = o.id
      radio.checked = o.id === chosen
      radio.addEventListener('change', () => { if (radio.checked) host.picked.set(p.id, o.id) })
      const text = el('div', 'pr-opt-text')
      const b = el('b', '', o.label)
      text.append(b)
      if (o.recommended) text.append(el('span', 'pr-tag', 'recomendado'))
      text.append(el('small', '', o.consequence))
      label.append(radio, text)
      opts.append(label)
    }
    box.append(opts)
    const err = el('div', 'pr-err')
    err.hidden = true
    const btns = el('div', 'pr-pbtns')
    // Busy is marked, not disabled: a disabled button drops the focus out of the pad (and Esc with it).
    let inFlight = false
    const busy = (on: boolean): void => { inFlight = on; for (const b of btns.querySelectorAll('button')) b.setAttribute('aria-disabled', String(on)) }
    const run = (act: { option?: string; snooze?: boolean }): void => {
      if (inFlight) return
      busy(true)
      err.hidden = true
      void host.answer(p.id, act).then(msg => { busy(false); if (msg) { err.textContent = msg; err.hidden = false } })
    }
    const apply = button('pr-btn pri', 'Aplicar', () => {
      const sel = opts.querySelector<HTMLInputElement>('input:checked')?.value ?? chosen
      run({ option: sel })
    })
    apply.dataset.action = 'problem-apply'
    const later = button('pr-btn', 'Adiar 1 h', () => run({ snooze: true }))
    later.dataset.action = 'problem-snooze'
    btns.append(apply, later)
    box.append(btns, err)
  }
  const wrap = el('div', 'pr-problem')
  wrap.append(box, section('O que já aconteceu'))
  const tl = el('div', 'pr-steps')
  for (const s of p.timeline) {
    const row = el('div', 'pr-step')
    const main = el('div', 'pr-side-main')
    main.append(el('div', 'pr-t1', s.text))
    if (s.sub) main.append(el('div', 'pr-t2', s.sub))
    row.append(el('span', 'pr-tm', stepTime(s.at)), main)
    tl.append(row)
  }
  wrap.append(tl)
  return wrap
}

/** The ficha as a grid of label and value. */
export function fichaGrid(rows: readonly [string, string][]): HTMLElement {
  const kv = el('div', 'pr-kv')
  kv.dataset.role = 'ficha-grid'
  for (const [k, v] of rows) kv.append(el('span', 'pr-k', k), el('span', 'pr-v', v))
  return kv
}
