// The panel that opens under a row to answer, follow the suggestion, approve or return: the words and gestures of the pad of issues.
// Pure DOM from a small view: `ask` is the request being shown, `at`/`of` say "pergunta 2 de 3" (one issue, one panel, its requests one
// after the other). The panel lives INSIDE its row (one node more in one row: an act touches only its row) and is rebuilt only when what
// it says changes (`answerSig`); what was typed is kept by the flow, so a rebuild never loses it.
import { icon } from '../../../app/renderer/icons.ts'
import type { Ask, AskCheck } from '../one-rules.ts'
import { el } from './dom.ts'

export interface AnswerView {
  issue: string
  /** The request in front; undefined while the issue is being read. */
  ask: Ask | undefined
  at: number
  of: number
  /** Who directs the issue ("Ana sugere: ..."). */
  owner: string
  /** The pass is on: "Pular" takes the place of "Fechar". */
  pass: boolean
  /** What was typed, kept by the flow across rebuilds. */
  draft: string
  /** An act is out: the buttons wait. */
  busy: boolean
}

/** What the panel says, without what is typed: two views with the same signature are the same panel. */
export const answerSig = (v: AnswerView): string => JSON.stringify({ ...v, draft: undefined })

/** The label of the take button: with the suggestion and nothing typed, "Seguir a sugestão". */
export const takeLabel = (a: Ask, typed: string): string => (a.kind === 'd' ? 'Aprovar' : a.suggestion && typed.trim() === '' ? 'Seguir a sugestão' : 'Responder')

function button(act: string, label: string, cls: string, ic?: Parameters<typeof icon>[0], title?: string): HTMLButtonElement {
  const b = el('button', cls)
  b.type = 'button'
  b.dataset.act = act
  if (ic) b.append(icon(ic))
  b.append(el('span', '', label))
  if (title) b.title = title
  return b
}

/** The checks of a delivery, one per line, only to read. Without a mark in a delivered one (a delivery of before the marks): a dot. */
function passlist(checks: readonly AskCheck[]): HTMLElement {
  const ul = el('ul', 'bd-pass')
  for (const c of checks) {
    const li = el('li')
    const mark = el('span', c.passed ? 'bd-mk ok' : 'bd-mk')
    mark.setAttribute('role', 'img')
    mark.setAttribute('aria-label', c.passed ? 'passada' : 'sem marca')
    if (c.passed) mark.append(icon('check'))
    li.append(mark, el('span', '', c.text))
    ul.append(li)
  }
  return ul
}

export function buildAnswer(v: AnswerView): HTMLElement {
  const p = el('div', 'bd-ra')
  p.dataset.ra = v.issue
  p.setAttribute('role', 'group')
  const a = v.ask
  if (!a) {
    p.setAttribute('aria-label', 'Lendo o pedido')
    p.append(el('p', 'bd-dim', 'Lendo o pedido…'))
    return p
  }
  const q = a.kind === 'q'
  p.setAttribute('aria-label', `${q ? 'Responder' : 'Conferir'}: ${a.text}`)
  const t = el('p', 'bd-ra-t')
  t.append(el('b', 'bd-al', `${q ? 'pergunta' : 'entrega'}${v.of > 1 ? ` ${v.at} de ${v.of}` : ''}:`), document.createTextNode(` ${a.text}`))
  p.append(t)
  if (q) {
    if (a.detail) p.append(el('p', 'bd-dim', a.detail))
    if (a.suggestion) {
      const s = el('p', 'bd-dim')
      s.append(document.createTextNode(`${v.owner} sugere: `), el('span', '', a.suggestion))
      p.append(s)
    } else if (a.options.length > 0) {
      const o = el('div', 'bd-opts')
      for (const x of a.options) { const b = button('aopt', x, `bd-btn${v.draft === x ? ' on' : ''}`); b.dataset.v = x; o.append(b) }
      p.append(o)
    }
  } else {
    if (a.description) p.append(el('p', 'bd-ra-d', a.description))
    if (a.passlist) p.append(passlist(a.passlist))
  }
  const f = el('input', 'bd-field')
  f.type = 'text'
  f.dataset.ans = q ? 'q' : 'd'
  f.value = v.draft
  f.placeholder = q ? 'Sua resposta' : 'Se for devolver, o que falta?'
  f.setAttribute('aria-label', q ? 'Resposta' : 'O que falta')
  f.autocomplete = 'off'
  p.append(f)
  const row = el('div', 'bd-qa')
  const take = button('atake', takeLabel(a, v.draft), 'bd-btn', 'check')
  take.disabled = v.busy
  row.append(take)
  if (!q) { const back = button('aback', 'Devolver', 'bd-btn quiet'); back.disabled = v.busy; row.append(back) }
  row.append(el('span', 'bd-sp'))
  row.append(v.pass ? button('askip', 'Pular', 'bd-btn quiet', undefined, 'Deixar para depois') : button('aoff', 'Fechar', 'bd-btn quiet', undefined, 'Fechar (Esc)'))
  p.append(row)
  return p
}

/** Typing turns "follow the suggestion" into "answer", in place (no rebuild: the field keeps the caret). */
export function syncTake(panel: HTMLElement, a: Ask, typed: string): void {
  const s = panel.querySelector<HTMLElement>('[data-act="atake"] span')
  const text = takeLabel(a, typed)
  if (s && s.textContent !== text) s.textContent = text
}
