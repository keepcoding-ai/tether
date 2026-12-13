// Two small pieces the effort pane shares: a popover list under a button (with an optional search), and a one-card form over the
// pane ("Abrir decisão…", "Voltar com um pedido"). Both close with Esc and hand the focus back to the opener.
import { el } from './dom.ts'
import type { Part } from './effort-work.ts'

export interface PopRow { key: string; node: HTMLElement; text: string }

/** Opens a list under `anchor` (its parent must be positioned). A pick closes it. Returns the closer. */
export function openPopover(anchor: HTMLElement, rows: readonly PopRow[], onPick: (key: string) => void, opts: { search?: boolean; empty?: string } = {}): () => void {
  const pop = el('div', 'ef-pop ef-ep-pop')
  pop.setAttribute('role', 'listbox')
  const q = el('input', 'ef-input')
  q.type = 'search'
  q.placeholder = 'Buscar'
  q.setAttribute('aria-label', 'Buscar')
  const list = el('div', 'ef-ep-poplist')
  const paint = (): void => {
    const needle = q.value.trim().toLowerCase()
    const shown = rows.filter(r => needle === '' || r.text.toLowerCase().includes(needle))
    list.replaceChildren(...shown.map(r => {
      const row = el('div', 'ef-pop-row')
      row.tabIndex = 0
      row.setAttribute('role', 'option')
      row.dataset.key = r.key
      row.append(r.node)
      return row
    }))
    if (shown.length === 0) list.append(el('p', 'ef-pop-none', opts.empty ?? 'Nada por aqui.'))
  }
  if (opts.search) pop.append(q)
  pop.append(list)
  paint()
  q.addEventListener('input', paint)
  let closed = false
  const close = (restore = true): void => {
    if (closed) return
    closed = true
    document.removeEventListener('pointerdown', outside, true)
    pop.remove()
    if (restore) anchor.focus()
  }
  const outside = (ev: Event): void => { if (!pop.contains(ev.target as Node) && ev.target !== anchor && !anchor.contains(ev.target as Node)) close(false) }
  const pick = (ev: Event): void => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>('.ef-pop-row')
    if (!row) return
    close()
    onPick(row.dataset.key ?? '')
  }
  list.addEventListener('click', pick)
  pop.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.stopPropagation(); close() }
    else if (ev.key === 'Enter' && (ev.target as HTMLElement).classList.contains('ef-pop-row')) { ev.preventDefault(); pick(ev) }
  })
  anchor.parentElement?.append(pop)
  document.addEventListener('pointerdown', outside, true)
  ;(opts.search ? q : list.querySelector<HTMLElement>('.ef-pop-row'))?.focus()
  return close
}

export interface FormField { key: string; label: string; kind: 'text' | 'area'; placeholder?: string; hint?: string; value?: string; /** A tall field (an area of this many lines); absent: the form's usual height. */ rows?: number }

export interface FormInput {
  title: string
  fields: readonly FormField[]
  submitText: string
  /** The words of a refusal, or undefined when it went through. */
  submit(values: Record<string, string>): Promise<string | undefined>
}

export interface OpenedForm {
  readonly isOpen: boolean
  /** What its fields say, while that is not what it opened with and is not being sent. */
  typed(): Record<string, string> | undefined
}

/**
 * A one-card form over `host`. While it is being sent it neither changes nor closes by a gesture, so a refusal finds it as it
 * was. `typed` is what had been typed in it: the fields start with it, over the same original values, and the focus stays
 * where it is.
 */
export function openForm(host: HTMLElement, input: FormInput, opener: HTMLElement | undefined, typed?: Readonly<Record<string, string>>): OpenedForm {
  const veil = el('div', 'ef-veil')
  const box = el('form', 'ef-dialog ef-ep-form')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-modal', 'true')
  box.setAttribute('aria-label', input.title)
  box.noValidate = true
  const controls = new Map<string, HTMLInputElement | HTMLTextAreaElement>()
  const parts: HTMLElement[] = [el('h2', 'ef-dialog-t', input.title)]
  for (const f of input.fields) {
    const c = f.kind === 'area' ? el('textarea', 'ef-input ef-ep-area') : el('input', 'ef-input')
    if (c instanceof HTMLInputElement) c.type = 'text'
    c.placeholder = f.placeholder ?? ''
    const value = typed?.[f.key] ?? f.value
    if (value !== undefined) c.value = value
    if (f.rows !== undefined && c instanceof HTMLTextAreaElement) { c.rows = f.rows; c.classList.add('ef-ep-tall') }
    c.dataset.field = f.key
    controls.set(f.key, c)
    const w = el('label', 'ef-field')
    w.append(el('span', 'ef-field-k', f.label), c)
    if (f.hint) w.append(el('span', 'ef-mut', f.hint))
    parts.push(w)
  }
  const err = el('p', 'ef-err')
  err.setAttribute('role', 'alert')
  err.hidden = true
  const cancel = el('button', 'ef-btn', 'Cancelar')
  cancel.type = 'button'
  const ok = el('button', 'ef-btn solid', input.submitText)
  ok.type = 'submit'
  const actions = el('div', 'ef-actions')
  actions.append(cancel, ok)
  box.append(...parts, err, actions)
  veil.append(box)
  host.append(veil)
  let open = true
  let busy = false
  const setBusy = (on: boolean): void => {
    busy = on
    ok.disabled = cancel.disabled = on
    for (const c of controls.values()) c.readOnly = on
  }
  const close = (): void => { open = false; veil.remove(); opener?.focus() }
  const dismiss = (): void => { if (!busy) close() }
  const refuse = (words: string): void => { setBusy(false); err.textContent = words; err.hidden = false }
  cancel.addEventListener('click', dismiss)
  veil.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); dismiss() } })
  veil.addEventListener('pointerdown', ev => { if (ev.target === veil) dismiss() })
  const values = (): Record<string, string> => Object.fromEntries([...controls].map(([k, c]) => [k, c.value]))
  box.addEventListener('submit', ev => {
    ev.preventDefault()
    if (busy) return
    setBusy(true)
    input.submit(values()).then(refusal => { if (refusal === undefined) close(); else refuse(refusal) }, (e: unknown) => { refuse((e as Error).message) })
  })
  if (!typed) controls.values().next().value?.focus()
  return {
    get isOpen() { return open },
    typed() {
      if (!open || busy) return undefined
      const now = values()
      // A field gives its line breaks back as "\n", whatever they were.
      const said = (s: string): string => s.replace(/\r\n?/g, '\n').trim()
      return input.fields.some(f => said(now[f.key]!) !== said(f.value ?? '')) ? now : undefined
    },
  }
}

/** What a form's part holds: what was typed, and what the form was opened over (its section's own). */
export interface FormValue<O> { typed: Record<string, string>; over: O }

/** The forms of one section, each a part of what is not saved (effort-work.ts). At most one of each field. */
export class FormParts<O> {
  private readonly forms = new Map<string, { label: string; over: O; input: FormInput; form: OpenedForm }>()
  private readonly host: HTMLElement

  constructor(host: HTMLElement) { this.host = host }

  /** False: that one is open already. */
  open(field: string, label: string, over: O, input: FormInput, opener: HTMLElement | undefined, typed?: Readonly<Record<string, string>>): boolean {
    if (this.forms.get(field)?.form.isOpen) return false
    this.forms.set(field, { label, over, input, form: openForm(this.host, input, opener, typed) })
    return true
  }

  parts(): Part[] {
    return [...this.forms].flatMap(([field, { label, over, input, form }]): Part[] => {
      if (!form.isOpen) { this.forms.delete(field); return [] }
      const typed = form.typed()
      if (!typed) return []
      const text = input.fields.filter(f => typed[f.key] !== '').map(f => `${f.label}: ${typed[f.key]}`).join('\n')
      return [{ field, label, text, value: { typed, over } satisfies FormValue<O> }]
    })
  }
}
