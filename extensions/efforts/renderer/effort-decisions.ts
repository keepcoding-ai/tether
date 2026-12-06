// The effort's open decisions, one orange block each at the top (the question, who asked, the options as buttons or a text
// field with "Responder"), and the "Conferir" block while the status is "Para conferir" ("Aceitar" / "Voltar com um pedido").
// Blocks are reconciled by decision: an event leaves untouched the one the person is answering.
import { revOf, type Decision } from '../rules.ts'
import { whenText } from './activity-rules.ts'
import { agentMark } from './agent-line.ts'
import { el, reconcile } from './dom.ts'
import { answerArgs, answeredDecisions, DECISION_FIELDS, editChange, openDecisions, optionsFieldText, sendBackText, showReview, type EffortActs, type EffortRead } from './effort-rules.ts'
import { openForm } from './effort-ui.ts'
import { glyph } from './glyphs.ts'

export interface Decisions {
  element: HTMLElement
  update(r: EffortRead): void
}

let seq = 0

/** What the person has in a block's "Outra resposta": the text, whether it has the keyboard, and the selection. */
interface Draft { value: string; focused: boolean; start: number; end: number; dir: 'forward' | 'backward' | 'none' }

function draftsOf(list: HTMLElement): Map<string, Draft> {
  const out = new Map<string, Draft>()
  for (const b of Array.from(list.children) as HTMLElement[]) {
    const input = b.querySelector<HTMLTextAreaElement>('.ef-ep-free')
    const id = b.dataset.decision
    if (!input || !id) continue
    const focused = input === document.activeElement
    if (input.value !== '' || focused) out.set(id, { value: input.value, focused, start: input.selectionStart, end: input.selectionEnd, dir: input.selectionDirection ?? 'none' })
  }
  return out
}

function restoreDraft(block: HTMLElement, d: Draft | undefined): void {
  const input = block.querySelector<HTMLTextAreaElement>('.ef-ep-free')
  if (!d || !input) return
  input.value = d.value
  if (d.focused) input.focus({ preventScroll: true })
  input.setSelectionRange(d.start, d.end, d.dir)
}

export function createDecisions(acts: EffortActs): Decisions {
  const element = el('div', 'ef-ep-decs')
  const list = el('div', 'ef-ep-declist')
  const review = el('section', 'ef-ep-review')
  review.hidden = true
  const done = el('div', 'ef-ep-donewrap')
  done.hidden = true
  element.append(list, review, done)
  let effortId = ''

  const block = (d: Decision): HTMLElement => {
    const b = el('section', 'ef-ep-dec')
    b.dataset.decision = d.id
    const head = el('div', 'ef-ep-dec-h')
    const mark = el('span', 'ef-qm', '?')
    mark.setAttribute('aria-hidden', 'true')
    const id = effortId
    // What this block shows: every click sends it, so an answer or an edit made over an older question is refused by the daemon.
    const rev = revOf(d)
    const edit = el('button', 'ef-btn ef-ep-dec-edit', 'Editar')
    edit.type = 'button'
    edit.setAttribute('aria-label', `Editar a decisão: ${d.question}`)
    edit.addEventListener('click', () => {
      void openForm(acts.root, {
        title: 'Editar decisão', submitText: 'Salvar',
        // The question may have several lines (kept as they are); the field of options is tall enough to show a whole list.
        fields: [
          { ...DECISION_FIELDS[0], kind: 'area', rows: 2, value: d.question },
          { ...DECISION_FIELDS[1], rows: 4, value: optionsFieldText(d.options) },
        ],
        async submit(v) {
          const change = editChange(id, d.id, d, { question: v.question ?? '', optionsText: v.options ?? '' }, rev)
          if (change === 'empty') return 'Escreva a pergunta.'
          if (change === 'same') return undefined
          try { await acts.request('edit_decision', { ...change }) } catch (e) { return (e as Error).message || 'Não foi possível editar a decisão.' }
          return undefined
        },
      }, edit)
    })
    // The agent that asked wears its mark, the name stays as text (the person has none).
    const asked = el('span', 'ef-mut ef-ep-dec-by')
    if (d.askedBy && d.askedBy !== 'user') asked.append(agentMark(d.askedBy, d.askedByName || d.askedBy))
    asked.append(`perguntada por ${d.askedByName || d.askedBy}`)
    head.append(mark, el('span', 'ef-ep-dec-k', 'Decisão sua'), asked, edit)
    b.append(head, el('p', 'ef-ep-dec-q', d.question))
    if (d.options && d.options.length > 0) {
      const opts = el('div', 'ef-ep-opts')
      d.options.forEach((text, i) => {
        const o = el('button', 'ef-btn ef-ep-opt', text)
        o.type = 'button'
        o.dataset.choice = String(i)
        o.addEventListener('click', () => {
          const args = answerArgs(id, d.id, { choice: i }, rev)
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
      const args = answerArgs(id, d.id, { text: input.value }, rev)
      if (args) void acts.act('answer', args)
    }
    send.addEventListener('click', go)
    input.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); go() } })
    row.append(input, send)
    b.append(row)
    return b
  }

  // The answered ones sit behind one closed line "Decisões (N)"; each item is a summary button that opens to the whole text and "Reabrir".
  const toggle = el('button', 'ef-ep-donetoggle')
  toggle.type = 'button'
  toggle.id = `ef-ep-done-t${++seq}`
  const toggleLabel = el('span', 'ef-ep-donetoggle-tx')
  const caret = el('span', 'ef-ep-caret')
  toggle.append(caret, toggleLabel)
  const list2 = el('div', 'ef-ep-donelist')
  list2.id = `ef-ep-done-l${seq}`
  list2.hidden = true
  toggle.setAttribute('aria-controls', list2.id)
  toggle.setAttribute('aria-expanded', 'false')
  done.append(toggle, list2)
  // What the person opened lives here, not in the nodes: an event that rebuilds a node leaves it as it was.
  let listOpen = false
  let last: EffortRead | undefined
  const openItems = new Set<string>()
  let pendingFocus = ''

  /**
   * After "Reabrir" the item is no longer in the answered list. Once the new state has the decision open again, the focus goes to
   * the "Decisões (N)" line if it is still there, else to the reopened block (the line is gone with the last answered one).
   */
  const settleFocus = (): void => {
    if (pendingFocus === '') return
    const b = list.querySelector<HTMLElement>(`[data-decision="${CSS.escape(pendingFocus)}"]`)
    if (!b) return
    pendingFocus = ''
    if (!done.hidden) { toggle.focus({ preventScroll: true }); return }
    b.tabIndex = -1
    b.focus({ preventScroll: true })
  }

  const answered = (d: Decision): HTMLElement => {
    const isOpenItem = openItems.has(d.id)
    const b = el('div', 'ef-ep-done')
    b.dataset.answered = d.id
    const head = el('button', 'ef-ep-done-b')
    head.type = 'button'
    head.setAttribute('aria-expanded', String(isOpenItem))
    const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
    const tx = el('span', 'ef-ep-done-tx')
    tx.append(el('span', 'ef-ep-done-q', isOpenItem ? d.question : flat(d.question)), el('span', 'ef-mut ef-ep-done-a', isOpenItem ? (d.answer ?? '') : flat(d.answer ?? '')))
    head.append(tx)
    head.addEventListener('click', () => {
      if (openItems.has(d.id)) openItems.delete(d.id); else openItems.add(d.id)
      render()
      list2.querySelector<HTMLElement>(`[data-answered="${CSS.escape(d.id)}"] .ef-ep-done-b`)?.focus({ preventScroll: true })
    })
    b.append(head)
    if (isOpenItem) {
      const by = [d.answeredByName || d.answeredBy || '', d.answeredAt ? whenText(d.answeredAt) : ''].filter(s => s !== '').join(' · ')
      const detail = el('div', 'ef-ep-done-d')
      if (by !== '') detail.append(el('span', 'ef-mut ef-ep-done-by', `Respondida por ${by}`))
      const re = el('button', 'ef-btn ef-ep-reopen', 'Reabrir')
      re.type = 'button'
      re.setAttribute('aria-label', `Reabrir a decisão: ${d.question}`)
      re.addEventListener('click', () => {
        const id = effortId
        void acts.act('unanswer', { effort: id, decision: d.id }).then(ok => {
          // A refused act changes nothing: the item stays open and the focus where it is.
          if (!ok) return
          openItems.delete(d.id)
          // The focus waits for the new state (the act's answer and its event may come in either order).
          pendingFocus = d.id
          settleFocus()
        })
      })
      detail.append(re)
      b.append(detail)
    }
    return b
  }

  const render = (): void => {
    const closed = last ? answeredDecisions(last.decisions) : []
    done.hidden = closed.length === 0
    toggleLabel.textContent = `Decisões (${closed.length})`
    toggle.setAttribute('aria-expanded', String(listOpen))
    if (caret.dataset.open !== String(listOpen)) { caret.dataset.open = String(listOpen); caret.replaceChildren(glyph(listOpen ? 'caret-down' : 'caret-right')) }
    list2.hidden = !listOpen
    const shown = listOpen ? closed : []
    reconcile<Decision>(list2, shown, d => d.id, d => `${d.question}\u0001${d.answer ?? ''}\u0001${d.answeredAt ?? ''}\u0001${openItems.has(d.id)}`, answered)
  }
  toggle.addEventListener('click', () => { listOpen = !listOpen; render() })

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
      const changed = r.effort.id !== effortId
      if (changed) { listOpen = false; openItems.clear(); pendingFocus = '' }
      effortId = r.effort.id
      const open = openDecisions(r.decisions)
      // What the person wrote in "Outra resposta" (and where the caret was) goes to the block that replaces its own; another effort's drafts are dropped.
      const drafts = changed ? new Map<string, Draft>() : draftsOf(list)
      const built = reconcile<Decision>(list, open, d => d.id, d => `${effortId}\u0001${revOf(d)}\u0001${d.question}\u0001${(d.options ?? []).join('\u0002')}\u0001${d.askedByName}`, block)
      for (const b of built) restoreDraft(b, drafts.get(b.dataset.decision ?? ''))
      list.hidden = open.length === 0
      last = r
      const stillAnswered = new Set(answeredDecisions(r.decisions).map(d => d.id))
      for (const id of openItems) if (!stillAnswered.has(id)) openItems.delete(id)
      render()
      settleFocus()
      review.hidden = !showReview(r.effort.status)
      reviewNow.textContent = r.effort.now ?? 'O dono disse que terminou.'
    },
  }
}
