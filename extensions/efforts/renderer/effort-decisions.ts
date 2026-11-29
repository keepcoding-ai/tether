// The effort's open decisions, one orange block each at the top (the question, who asked, the options as buttons or a text
// field with "Responder"), and the "Conferir" block while the status is "Para conferir" ("Aceitar" / "Voltar com um pedido").
// Blocks are reconciled by decision: an event leaves untouched the one the person is answering.
import type { Decision } from '../rules.ts'
import { el, linkedEl, linkText, reconcile } from './dom.ts'
import { answerArgs, answeredDecisions, openDecisions, sendBackText, showReview, type EffortActs, type EffortRead } from './effort-rules.ts'
import { openForm } from './effort-ui.ts'
import { glyph } from './glyphs.ts'

export interface Decisions {
  element: HTMLElement
  update(r: EffortRead): void
}

export function createDecisions(acts: EffortActs): Decisions {
  const element = el('div', 'ef-ep-decs')
  const list = el('div', 'ef-ep-declist')
  const review = el('section', 'ef-ep-review')
  review.hidden = true
  const done = el('div', 'ef-ep-donelist')
  done.hidden = true
  element.append(list, review, done)
  let effortId = ''

  const block = (d: Decision): HTMLElement => {
    const b = el('section', 'ef-ep-dec')
    b.dataset.decision = d.id
    const head = el('div', 'ef-ep-dec-h')
    const mark = el('span', 'ef-qm', '?')
    mark.setAttribute('aria-hidden', 'true')
    head.append(mark, el('span', 'ef-ep-dec-k', 'Decisão sua'), el('span', 'ef-mut', `perguntada por ${d.askedByName || d.askedBy}`))
    b.append(head, linkedEl('p', 'ef-ep-dec-q', d.question))
    const id = effortId
    if (d.options && d.options.length > 0) {
      const opts = el('div', 'ef-ep-opts')
      d.options.forEach((text, i) => {
        const o = el('button', 'ef-btn ef-ep-opt', text)
        o.type = 'button'
        o.dataset.choice = String(i)
        o.addEventListener('click', () => {
          const args = answerArgs(id, d.id, { choice: i })
          if (args) void acts.act('answer', args)
        })
        opts.append(o)
      })
      b.append(opts)
    }
    // "Outra resposta": the free text, always there (the only answer when the decision has no options). Enter sends, Shift+Enter breaks the line.
    const row = el('div', 'ef-ep-ans')
    const input = el('textarea', 'ef-input ef-ep-free')
    input.rows = 1
    input.placeholder = 'Outra resposta'
    input.title = 'Escreva a sua resposta; Enter envia'
    input.setAttribute('aria-label', 'Outra resposta. Escreva a sua resposta; Enter envia')
    const send = el('button', 'ef-btn pri', 'Responder')
    send.type = 'button'
    const go = (): void => {
      const args = answerArgs(id, d.id, { text: input.value })
      if (args) void acts.act('answer', args)
    }
    send.addEventListener('click', go)
    input.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); go() } })
    row.append(input, send)
    b.append(row)
    return b
  }

  // An answered decision: the question and the answer, and "Reabrir" (anyone may; the old answer goes to the Activity).
  const answered = (d: Decision): HTMLElement => {
    const b = el('div', 'ef-ep-done')
    b.dataset.answered = d.id
    const txt = el('div', 'ef-ep-done-tx')
    txt.append(linkedEl('span', 'ef-ep-done-q', d.question), el('span', 'ef-mut'))
    linkText(txt.lastElementChild as HTMLElement, ` → ${d.answer ?? ''}${d.answeredByName ? ` (${d.answeredByName})` : ''}`)
    const re = el('button', 'ef-btn ef-ep-reopen', 'Reabrir')
    re.type = 'button'
    re.setAttribute('aria-label', `Reabrir a decisão: ${d.question}`)
    re.addEventListener('click', () => { void acts.act('unanswer', { effort: effortId, decision: d.id }) })
    b.append(txt, re)
    return b
  }

  // ---- "Conferir": the effort waits for the person to look at the work.
  const reviewNow = el('p', 'ef-ep-dec-q')
  const accept = el('button', 'ef-btn pri', 'Aceitar')
  accept.type = 'button'
  accept.prepend(glyph('check'))
  const back = el('button', 'ef-btn', 'Voltar com um pedido')
  back.type = 'button'
  const buttons = el('div', 'ef-ep-opts')
  buttons.append(accept, back)
  review.append(el('div', 'ef-ep-dec-k', 'Conferir'), reviewNow, buttons)
  accept.addEventListener('click', () => { void acts.act('set', { effort: effortId, status: 'done' }) })
  back.addEventListener('click', () => {
    const id = effortId
    void openForm(acts.root, {
      title: 'Voltar com um pedido', submitText: 'Voltar com o pedido',
      fields: [{ key: 'text', label: 'O que falta', kind: 'area', placeholder: 'O que o dono precisa ajustar' }],
      async submit(v) {
        const text = sendBackText(v.text ?? '')
        if (!text) return 'Escreva o pedido.'
        // The note carries the request into Activity; the status goes back to "Andando".
        if (!(await acts.act('note', { effort: id, text }))) return 'Não foi possível anotar o pedido.'
        return (await acts.act('set', { effort: id, status: 'doing' })) ? undefined : 'O pedido foi anotado, mas o status não mudou.'
      },
    }, back)
  })

  return {
    element,
    update(r) {
      effortId = r.effort.id
      const open = openDecisions(r.decisions)
      reconcile<Decision>(list, open, d => d.id, d => `${d.question}\u0001${(d.options ?? []).join('\u0002')}\u0001${d.askedByName}`, block)
      list.hidden = open.length === 0
      const closed = answeredDecisions(r.decisions)
      reconcile<Decision>(done, closed, d => d.id, d => `${d.question}\u0001${d.answer ?? ''}\u0001${d.answeredAt ?? ''}`, answered)
      done.hidden = closed.length === 0
      review.hidden = !showReview(r.effort.status)
      reviewNow.replaceChildren()
      linkText(reviewNow, r.effort.now ?? 'O dono disse que terminou.')
    },
  }
}
