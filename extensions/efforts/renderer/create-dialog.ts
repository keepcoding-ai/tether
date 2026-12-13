// "Novo effort": a card over the pane with Title (required), Owner (a live agent of the tether, by its tab's name; required),
// Desk (optional, the current one by default) and Labels (optional). The creation itself is the caller's: `submit` answers with
// the words of a refusal, or undefined when it was created.
import type { Label } from '../rules.ts'
import { labelChip } from './card.ts'
import { createSelect, type SelectButton, type SelectOption } from '../../../app/renderer/select-button.ts'
import { DESK_GONE_TEXT } from './desk-rules.ts'
import { el, reconcile } from './dom.ts'
import type { AgentRef, DeskRef } from './host.ts'

export interface NewEffort { title: string; owner: string; desk: string | undefined; labels: string[] }

/** What there is to choose from. */
export interface CreateChoices {
  agents: readonly AgentRef[]
  desks: readonly DeskRef[]
  labels: readonly Label[]
}

export interface CreateInput extends CreateChoices {
  /** The desk preselected ('' for none). */
  desk: string
  submit(values: NewEffort): Promise<string | undefined>
}

/** What the form holds. A choice is whole, as it was when chosen: one that is gone by now still says its name. */
export interface EffortDraft {
  title: string
  owner: AgentRef | undefined
  desk: DeskRef | undefined
  labels: readonly Label[]
  /** The desk it opened with ('' for none), which is nobody's choice. */
  openedWith: string
}

export interface CreateForm {
  /** What is written or chosen, while that is not what the form opened with and is not being sent. */
  read(): EffortDraft | undefined
  /** What there is to choose from now. A choice that is gone stays chosen, and says it is gone. */
  update(now: CreateChoices): void
}

/**
 * For who answers for what is being written. With it, the form neither changes nor closes by a gesture while it is being
 * sent, so a refusal finds it as it was.
 */
export interface CreateKeep {
  /** What the form held: it starts with that, over the same it had opened with, and the focus stays where it is. */
  typed: EffortDraft | undefined
  /** Called at once. */
  opened(form: CreateForm): void
}

/** An owner chosen whose tab has closed since. */
const OWNER_GONE_TEXT = 'guia encerrada'

interface Ref { id: string; name: string }

/** A select of agents or desks whose choice outlives its option. */
function refSelect(select: SelectButton, gone: string, chosen: Ref | undefined): { readonly chosen: Ref | undefined; draw(refs: readonly Ref[], none: SelectOption | undefined, hint?: SelectOption): void } {
  const seen = new Map<string, Ref>()
  let redraw = (): void => {}
  select.onChange = id => { chosen = seen.get(id); redraw() }
  return {
    get chosen() { return chosen },
    draw(refs, none, hint) {
      for (const r of refs) seen.set(r.id, r)
      redraw = () => {
        const left = chosen && !refs.some(r => r.id === chosen!.id) ? { value: chosen.id, label: `${chosen.name} (${gone})` } : undefined
        select.setOptions([...(none ? [none] : []), ...refs.map(r => ({ value: r.id, label: r.name }))], left ?? hint)
        select.value = chosen?.id ?? ''
      }
      redraw()
    },
  }
}

/** Opens the dialog in `host`; resolves when it closes. Esc and "Cancelar" close it; the focus goes back to `opener`. */
export function openCreateDialog(host: HTMLElement, input: CreateInput, opener: HTMLElement | undefined, keep?: CreateKeep): Promise<void> {
  return new Promise(done => {
    const typed = keep?.typed
    let now: CreateChoices = input
    let busy = false
    let closed = false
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
    if (typed) title.value = typed.title

    const ownerHint = (): string => (now.agents.length === 0 ? 'Nenhum agente vivo' : 'Escolha o dono')
    const placeholder = ownerHint()
    const owner = createSelect({ label: 'Dono', className: 'ef-input', rows: [], value: '', placeholder })
    owner.element.setAttribute('aria-required', 'true')
    const ownerRef = refSelect(owner, OWNER_GONE_TEXT, typed?.owner)
    const desk = createSelect({ label: 'Mesa', className: 'ef-input', rows: [], value: '' })
    const deskRef = refSelect(desk, DESK_GONE_TEXT, typed ? typed.desk : input.desks.find(d => d.id === input.desk))
    const openedWith = typed ? typed.openedWith : deskRef.chosen?.id ?? ''

    const picked = new Map<string, Label>((typed?.labels ?? []).map(l => [l.id, l]))
    const labels = el('div', 'ef-pick')
    const noLabels = el('span', 'ef-mut', 'Ainda não há etiquetas.')
    const labelButton = (l: Label, gone: boolean): HTMLElement => {
      const b = el('button', 'ef-pickbtn')
      b.type = 'button'
      b.setAttribute('aria-pressed', String(picked.has(l.id)))
      b.append(labelChip(l))
      if (gone) b.append(el('span', 'ef-mut', ' etiqueta apagada'))
      b.addEventListener('click', () => {
        if (picked.has(l.id)) picked.delete(l.id)
        else picked.set(l.id, l)
        b.setAttribute('aria-pressed', String(picked.has(l.id)))
      })
      return b
    }

    const draw = (): void => {
      const hint = ownerHint()
      ownerRef.draw(now.agents, undefined, hint === placeholder ? undefined : { value: '', label: hint })
      owner.disabled = now.agents.length === 0 || (keep !== undefined && busy)
      deskRef.draw(now.desks, { value: '', label: 'Sem mesa' })
      const gone = [...picked.values()].filter(l => !now.labels.some(x => x.id === l.id))
      const shown = [...now.labels, ...gone]
      if (shown.length === 0) labels.append(noLabels)
      else noLabels.remove()
      reconcile(labels, shown, l => l.id, l => JSON.stringify([l.text, l.icon, l.fg, l.bg, gone.includes(l)]), l => labelButton(l, gone.includes(l)))
    }
    draw()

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
      closed = true
      veil.remove()
      opener?.focus()
      done()
    }
    const dismiss = (): void => { if (!keep || !busy) close() }
    const say = (words: string): void => { err.textContent = words; err.hidden = false }
    cancel.addEventListener('click', dismiss)
    veil.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); dismiss() } })
    veil.addEventListener('pointerdown', ev => { if (ev.target === veil) dismiss() })
    const setBusy = (on: boolean): void => {
      busy = on
      create.disabled = on
      if (!keep) return
      title.readOnly = cancel.disabled = desk.disabled = labels.inert = on
      owner.disabled = on || now.agents.length === 0
    }
    const refuse = (words: string): void => { setBusy(false); say(words) }
    box.addEventListener('submit', ev => {
      ev.preventDefault()
      if (busy) return
      const t = title.value.trim()
      if (t === '') { say('Dê um título à frente.'); title.focus(); return }
      if (owner.value === '') { say('Escolha o agente dono da frente.'); owner.focus(); return }
      setBusy(true)
      input.submit({ title: t, owner: owner.value, desk: desk.value === '' ? undefined : desk.value, labels: [...picked.keys()] }).then(refusal => {
        if (refusal === undefined) close()
        else refuse(refusal)
      }, (e: unknown) => { refuse((e as Error).message) })
    })
    keep?.opened({
      read() {
        const same = title.value.trim() === '' && !ownerRef.chosen && (deskRef.chosen?.id ?? '') === openedWith && picked.size === 0
        if (closed || busy || same) return undefined
        return { title: title.value, owner: ownerRef.chosen, desk: deskRef.chosen, labels: [...picked.values()], openedWith }
      },
      update(next) {
        now = next
        draw()
      },
    })
    if (!typed) title.focus()
  })
}
