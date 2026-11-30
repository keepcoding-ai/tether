// "Novo effort": a card over the pane with Title (required), Owner (a live agent of the tether, by its tab's name; required),
// Desk (optional, the current one by default) and Labels (optional). The creation itself is the caller's: `submit` answers with
// the words of a refusal, or undefined when it was created.
import type { Label } from '../rules.ts'
import { labelChip } from './card.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import { el } from './dom.ts'
import type { AgentRef, DeskRef } from './host.ts'

export interface NewEffort { title: string; owner: string; desk: string | undefined; labels: string[] }

export interface CreateInput {
  agents: readonly AgentRef[]
  desks: readonly DeskRef[]
  /** The desk preselected ('' for none). */
  desk: string
  labels: readonly Label[]
  submit(values: NewEffort): Promise<string | undefined>
}

/** Opens the dialog in `host`; resolves when it closes. Esc and "Cancelar" close it; the focus goes back to `opener`. */
export function openCreateDialog(host: HTMLElement, input: CreateInput, opener: HTMLElement | undefined): Promise<void> {
  return new Promise(done => {
    const veil = el('div', 'ef-veil')
    const box = el('form', 'ef-dialog')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    box.setAttribute('aria-label', 'Nova frente')
    box.noValidate = true
    const field = (label: string, control: HTMLElement): HTMLElement => {
      const f = el('label', 'ef-field')
      f.append(el('span', 'ef-field-k', label), control)
      return f
    }

    const title = el('input', 'ef-input')
    title.type = 'text'
    title.placeholder = 'O que precisa ser feito'
    title.maxLength = 200
    title.setAttribute('aria-required', 'true')
    const owner = createSelect({
      label: 'Dono', className: 'ef-input',
      rows: input.agents.map(a => ({ value: a.id, label: a.name })),
      value: '', placeholder: input.agents.length === 0 ? 'Nenhum agente vivo' : 'Escolha o dono',
      disabled: input.agents.length === 0,
    })
    owner.element.setAttribute('aria-required', 'true')
    const desk = createSelect({
      label: 'Mesa', className: 'ef-input',
      rows: [{ value: '', label: 'Sem mesa' }, ...input.desks.map(d => ({ value: d.id, label: d.name }))],
      value: input.desks.some(d => d.id === input.desk) ? input.desk : '',
    })
    const picked = new Set<string>()
    const labels = el('div', 'ef-pick')
    for (const l of input.labels) {
      const b = el('button', 'ef-pickbtn')
      b.type = 'button'
      b.setAttribute('aria-pressed', 'false')
      b.append(labelChip(l))
      b.addEventListener('click', () => {
        if (picked.has(l.id)) picked.delete(l.id)
        else picked.add(l.id)
        b.setAttribute('aria-pressed', String(picked.has(l.id)))
      })
      labels.append(b)
    }
    if (input.labels.length === 0) labels.append(el('span', 'ef-mut', 'Ainda não há etiquetas.'))

    const err = el('p', 'ef-err')
    err.setAttribute('role', 'alert')
    err.hidden = true
    const cancel = el('button', 'ef-btn', 'Cancelar')
    cancel.type = 'button'
    const create = el('button', 'ef-btn solid', 'Criar frente')
    create.type = 'submit'
    const actions = el('div', 'ef-actions')
    actions.append(cancel, create)
    box.append(el('h2', 'ef-dialog-t', 'Nova frente'), field('Título', title), field('Dono', owner.element), field('Mesa', desk.element), field('Etiquetas', labels), err, actions)
    veil.append(box)
    host.append(veil)

    const close = (): void => {
      veil.remove()
      opener?.focus()
      done()
    }
    const say = (words: string): void => { err.textContent = words; err.hidden = false }
    cancel.addEventListener('click', close)
    veil.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); close() } })
    veil.addEventListener('pointerdown', ev => { if (ev.target === veil) close() })
    let busy = false
    box.addEventListener('submit', ev => {
      ev.preventDefault()
      if (busy) return
      const t = title.value.trim()
      if (t === '') { say('Dê um título à frente.'); title.focus(); return }
      if (owner.value === '') { say('Escolha o agente dono da frente.'); owner.focus(); return }
      busy = true
      create.disabled = true
      input.submit({ title: t, owner: owner.value, desk: desk.value === '' ? undefined : desk.value, labels: [...picked] }).then(refusal => {
        if (refusal === undefined) { close(); return }
        busy = false
        create.disabled = false
        say(refusal)
      }, (e: unknown) => { busy = false; create.disabled = false; say((e as Error).message) })
    })
    title.focus()
  })
}
