// The label editor (create and edit): a card over the pane with the finished label on top (it changes while one chooses), the text
// (required: a label is never only an icon), the icon (the emblem catalog, with a search, or none), and two colours (letter and
// background) each from the palette or a free `#rrggbb`. A poor contrast warns and never stops the saving. Editing adds "Remover
// label", which asks first and says in how many efforts the label is.
import { EMBLEM_ICONS } from '../../../app/renderer/emblem-icons.ts'
import { contrastRatio, contrastWarning, type Label } from '../rules.ts'
import { labelChip } from './card.ts'
import { el } from './dom.ts'
import { labelGlyph } from './glyphs.ts'
import { DEFAULT_BG, DEFAULT_FG, iconChoices, readHex, removeQuestion, TONES, toneName } from './label-rules.ts'

/** What the editor hands back to save. */
export interface LabelValues { text: string; icon: string | undefined; fg: string; bg: string }

export interface LabelEditorInput {
  /** The label being edited; undefined creates one. */
  label: Label | undefined
  /** In how many efforts the label is (the removal says it). */
  uses: number
  /** Answers with the words of a refusal, or undefined when it was saved. */
  submit(values: LabelValues): Promise<string | undefined>
  /** Same, for the removal. */
  remove(): Promise<string | undefined>
}

/**
 * For who answers for what is being written. With it, the editor neither changes nor closes by a gesture while it is being
 * sent, so a refusal finds it as it was.
 */
export interface LabelEditorKeep {
  /** What had been chosen: the editor starts with it, over the same original, and the focus stays where it is. */
  typed: LabelValues | undefined
  /** Called at once with how to read what is chosen, while that is not the original and is not being sent. */
  opened(read: () => LabelValues | undefined): void
}

const MAX_TEXT = 24

/** Opens the editor in `host`; resolves when it closes. Esc and "Cancelar" close it; the focus goes back to `opener`. */
export function openLabelEditor(host: HTMLElement, input: LabelEditorInput, opener: HTMLElement | undefined, keep?: LabelEditorKeep): Promise<void> {
  return new Promise(done => {
    const editing = input.label !== undefined
    const original: LabelValues = {
      text: input.label?.text ?? '', icon: input.label?.icon, fg: input.label?.fg ?? DEFAULT_FG, bg: input.label?.bg ?? DEFAULT_BG,
    }
    const draft: LabelValues = { ...(keep?.typed ?? original) }
    const veil = el('div', 'ef-veil')
    const box = el('form', 'ef-dialog ef-led')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    box.setAttribute('aria-label', editing ? 'Editar etiqueta' : 'Nova etiqueta')
    box.noValidate = true

    // ---- the preview and the warning
    const preview = el('div', 'ef-led-pv')
    preview.setAttribute('aria-live', 'polite')
    const warn = el('p', 'ef-led-warn')
    warn.setAttribute('role', 'status')
    warn.hidden = true

    // ---- the text
    const text = el('input', 'ef-input')
    text.type = 'text'
    text.maxLength = MAX_TEXT
    text.placeholder = 'Obrigatório: a etiqueta sempre tem texto'
    text.value = draft.text
    text.setAttribute('aria-required', 'true')
    text.setAttribute('autocomplete', 'off')

    // ---- the icon: "sem ícone" and the catalog's grid, narrowed by a search
    const iconSearch = el('input', 'ef-input')
    iconSearch.type = 'search'
    iconSearch.placeholder = 'Buscar ícone'
    iconSearch.setAttribute('aria-label', 'Buscar ícone')
    const iconGrid = el('div', 'ef-led-icons')
    iconGrid.setAttribute('role', 'radiogroup')
    iconGrid.setAttribute('aria-label', 'Ícone (opcional)')
    const noIcon = el('button', 'ef-led-ic no', 'Sem ícone')
    noIcon.type = 'button'
    noIcon.setAttribute('role', 'radio')
    noIcon.dataset.icon = ''
    const drawIcons = (): void => {
      iconGrid.replaceChildren(noIcon)
      const names = iconChoices(EMBLEM_ICONS, iconSearch.value)
      // The one in use stays in view even when the search leaves it out.
      if (draft.icon && !names.includes(draft.icon)) names.unshift(draft.icon)
      for (const n of names) {
        const g = labelGlyph(n)
        if (!g) continue
        const b = el('button', 'ef-led-ic')
        b.type = 'button'
        b.setAttribute('role', 'radio')
        b.dataset.icon = n
        b.title = EMBLEM_ICONS.find(i => i.n === n)?.pt ?? n
        b.setAttribute('aria-label', b.title)
        b.append(g)
        iconGrid.append(b)
      }
      if (names.length === 0) iconGrid.append(el('span', 'ef-mut', 'Nenhum ícone com esse nome.'))
      syncIcons()
    }
    const syncIcons = (): void => {
      for (const b of Array.from(iconGrid.querySelectorAll<HTMLElement>('.ef-led-ic'))) b.setAttribute('aria-checked', String((b.dataset.icon || undefined) === draft.icon))
    }
    iconGrid.addEventListener('click', ev => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('.ef-led-ic')
      if (!b) return
      draft.icon = b.dataset.icon || undefined
      syncIcons()
      paint()
    })
    iconSearch.addEventListener('input', drawIcons)
    // Enter in the search narrows, it does not save.
    iconSearch.addEventListener('keydown', ev => { if (ev.key === 'Enter') ev.preventDefault() })

    // ---- the colours: the palette's swatches and a free `#rrggbb`
    type Side = 'fg' | 'bg'
    const hexInputs = {} as Record<Side, HTMLInputElement>
    const swatchRows = {} as Record<Side, HTMLElement>
    const colorField = (side: Side, title: string): HTMLElement => {
      const f = el('div', 'ef-field')
      const row = el('div', 'ef-led-sws')
      row.setAttribute('role', 'radiogroup')
      row.setAttribute('aria-label', title)
      for (const t of TONES) {
        const b = el('button', 'ef-led-sw')
        b.type = 'button'
        b.setAttribute('role', 'radio')
        b.dataset.hex = t.hex
        b.style.setProperty('--c', t.hex)
        b.title = t.name
        b.setAttribute('aria-label', `${title}: ${t.name}`)
        row.append(b)
      }
      const hex = el('input', 'ef-input ef-led-hex')
      hex.type = 'text'
      hex.maxLength = 7
      hex.spellcheck = false
      hex.placeholder = '#rrggbb'
      hex.setAttribute('aria-label', `${title}, em #rrggbb`)
      hex.value = draft[side]
      row.addEventListener('click', ev => {
        const b = (ev.target as HTMLElement).closest<HTMLElement>('.ef-led-sw')
        if (!b?.dataset.hex) return
        draft[side] = b.dataset.hex
        hex.value = draft[side]
        hex.classList.remove('bad')
        paint()
      })
      hex.addEventListener('input', () => {
        const v = readHex(hex.value)
        hex.classList.toggle('bad', v === undefined && hex.value.trim() !== '')
        if (v !== undefined) { draft[side] = v; paint() }
      })
      hex.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); hex.dispatchEvent(new Event('change')) } })
      hex.addEventListener('change', () => { hex.value = draft[side]; hex.classList.remove('bad') })
      hexInputs[side] = hex
      swatchRows[side] = row
      const line = el('div', 'ef-led-colorline')
      line.append(row, hex)
      f.append(el('span', 'ef-field-k', title), line)
      return f
    }
    const bgField = colorField('bg', 'Fundo')
    const fgField = colorField('fg', 'Letra')

    // ---- the footer
    const err = el('p', 'ef-err')
    err.setAttribute('role', 'alert')
    err.hidden = true
    const foot = el('div', 'ef-actions')
    const cancel = el('button', 'ef-btn', 'Cancelar')
    cancel.type = 'button'
    const save = el('button', 'ef-btn solid', editing ? 'Salvar' : 'Criar etiqueta')
    save.type = 'submit'
    const del = el('button', 'ef-btn dng', 'Remover etiqueta')
    del.type = 'button'
    const ask = el('span', 'ef-led-ask')
    const no = el('button', 'ef-btn', 'Não')
    no.type = 'button'
    const yes = el('button', 'ef-btn dng solid', 'Remover')
    yes.type = 'button'
    const say = (words: string): void => { err.textContent = words; err.hidden = false }
    let busy = false
    const footer = (asking: boolean): void => {
      foot.replaceChildren()
      if (asking) {
        ask.textContent = removeQuestion(input.label!.text, input.uses, input.label!.pinned === true)
        foot.append(ask, no, yes)
      } else {
        if (editing) foot.append(del)
        foot.append(cancel, save)
      }
    }
    footer(false)

    const fieldText = el('label', 'ef-field')
    fieldText.append(el('span', 'ef-field-k', 'Texto'), text)
    const fieldIcon = el('div', 'ef-field')
    fieldIcon.append(el('span', 'ef-field-k', 'Ícone'), iconSearch, iconGrid)
    box.append(el('h2', 'ef-dialog-t', editing ? 'Editar etiqueta' : 'Nova etiqueta'), preview, fieldText, fieldIcon, bgField, fgField, warn, err, foot)
    veil.append(box)
    host.append(veil)

    // ---- painting
    const current = (): Label => ({ id: input.label?.id ?? 'preview', text: draft.text.trim() || 'texto', ...(draft.icon ? { icon: draft.icon } : {}), fg: draft.fg, bg: draft.bg })
    const paint = (): void => {
      const l = current()
      const ratio = contrastRatio(draft.fg, draft.bg)
      const shown = el('span', 'ef-led-pvbig')
      shown.classList.toggle('dim', draft.text.trim() === '')
      shown.append(labelChip(l))
      const ctxt = el('span', 'ef-led-ctx')
      ctxt.append(document.createTextNode('no cartão '), labelChip(l))
      const r = el('span', 'ef-led-ratio', `${ratio.toFixed(1).replace('.', ',')}:1`)
      r.title = 'contraste entre a letra e o fundo'
      preview.replaceChildren(shown, ctxt, r)
      for (const side of ['fg', 'bg'] as const) {
        for (const b of Array.from(swatchRows[side].querySelectorAll<HTMLElement>('.ef-led-sw'))) b.setAttribute('aria-checked', String(b.dataset.hex === draft[side]))
      }
      const w = contrastWarning(draft.fg, draft.bg)
      warn.hidden = w === undefined
      warn.textContent = w === undefined ? '' : `${toneName(draft.fg)} sobre ${toneName(draft.bg)}: pode ficar difícil de ler (${ratio.toFixed(1).replace('.', ',')}:1; bom a partir de 4,5:1). Dá para salvar assim mesmo.`
      if (draft.text.trim() !== '') err.hidden = true
    }
    text.addEventListener('input', () => { draft.text = text.value; paint() })
    drawIcons()
    paint()

    // ---- closing and saving
    let closed = false
    const close = (): void => {
      closed = true
      veil.remove()
      opener?.focus()
      done()
    }
    const dismiss = (): void => { if (!keep || !busy) close() }
    cancel.addEventListener('click', dismiss)
    veil.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.stopPropagation(); dismiss() } })
    veil.addEventListener('pointerdown', ev => { if (ev.target === veil) dismiss() })
    const setBusy = (on: boolean): void => {
      busy = on
      for (const b of [save, del, yes, no]) b.disabled = on
      if (!keep) return
      text.readOnly = hexInputs.fg.readOnly = hexInputs.bg.readOnly = cancel.disabled = on
      for (const choices of [iconGrid, swatchRows.fg, swatchRows.bg]) choices.inert = on
    }
    const run = (act: () => Promise<string | undefined>): void => {
      if (busy) return
      setBusy(true)
      act().then(refusal => {
        if (refusal === undefined) { close(); return }
        setBusy(false)
        footer(false)
        say(refusal)
      }, (e: unknown) => {
        setBusy(false)
        footer(false)
        say((e as Error).message)
      })
    }
    keep?.opened(() => {
      const same = draft.text.trim() === original.text.trim() && draft.icon === original.icon && draft.fg === original.fg && draft.bg === original.bg
      return closed || busy || same ? undefined : { ...draft }
    })
    box.addEventListener('submit', ev => {
      ev.preventDefault()
      const t = draft.text.trim()
      if (t === '') { say(draft.icon ? 'Só o ícone não basta: a etiqueta precisa de texto.' : 'A etiqueta precisa de texto.'); text.focus(); return }
      run(() => input.submit({ text: t, icon: draft.icon, fg: draft.fg, bg: draft.bg }))
    })
    del.addEventListener('click', () => { footer(true); yes.focus() })
    no.addEventListener('click', () => { footer(false); del.focus() })
    yes.addEventListener('click', () => { run(() => input.remove()) })
    if (!keep?.typed) text.focus()
    text.setSelectionRange(text.value.length, text.value.length)
  })
}
