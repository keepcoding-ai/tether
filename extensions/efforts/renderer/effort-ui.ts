// Two small pieces the effort pane shares: a popover list under a button (with an optional search), and a one-card form over the
// pane ("Abrir decisão…", "Voltar com um pedido"). Both close with Esc and hand the focus back to the opener.
import { el } from './dom.ts'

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

/** A one-card form over `host`; resolves when it closes. */
export function openForm(host: HTMLElement, input: FormInput, opener: HTMLElement | undefined): Promise<void> {
  return new Promise(done => {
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
      if (f.value !== undefined) c.value = f.value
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
    const close = (): void => { veil.remove(); opener?.focus(); done() }
    cancel.addEventListener('click', close)
    veil.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); close() } })
    veil.addEventListener('pointerdown', ev => { if (ev.target === veil) close() })
    let busy = false
    box.addEventListener('submit', ev => {
      ev.preventDefault()
      if (busy) return
      busy = true
      ok.disabled = true
      const values: Record<string, string> = {}
      for (const [k, c] of controls) values[k] = c.value
      input.submit(values).then(refusal => {
        if (refusal === undefined) { close(); return }
        busy = false
        ok.disabled = false
        err.textContent = refusal
        err.hidden = false
      }, (e: unknown) => { busy = false; ok.disabled = false; err.textContent = (e as Error).message; err.hidden = false })
    })
    controls.values().next().value?.focus()
  })
}
