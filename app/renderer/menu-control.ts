// A menu row that carries a control (ContextMenuItem.control): a switch or a segmented choice drawn in the row itself, in
// the menu's base (main.ts showContextMenu). Moving it applies the value at once and leaves the menu open: the row is a
// setting, not an act. The value lives with its owner (`get`/`set`), never in the row, so every place that shows it (the menu,
// a box of the same settings, the pin of the row in a bar) reads the one source.
//
// Keys, on the focused row: Space and Enter flip a switch (on a choice they go to the next option); ←/→ move a choice to
// the option beside, going round at the ends. Up/Down stay the menu's. The same row pinned to a bar runs `stepControl`:
// a switch flips, a choice goes to its next option.
//
// The control is a few buttons the pointer presses; the keyboard stays on the row (the buttons take no focus).

/** A switch: on or off. */
export interface MenuSwitch { kind: 'switch'; get(): boolean; set(value: boolean): void }
/** One choice among a few options side by side. */
export interface MenuChoice { kind: 'choice'; options: readonly { value: string; label: string }[]; get(): string; set(value: string): void }
export type MenuControl = MenuSwitch | MenuChoice

/** The option `by` places from the one in force, going round at the ends (an unknown value starts from the first). */
export function choiceStep(c: MenuChoice, by: 1 | -1): string {
  const n = c.options.length
  if (n === 0) return c.get()
  const at = c.options.findIndex(o => o.value === c.get())
  const next = at < 0 ? 0 : (at + by + n) % n
  return c.options[next]!.value
}

/** The row's own act, as a pin of it in a bar does it: a switch flips, a choice goes to its next option. */
export function stepControl(c: MenuControl): void {
  if (c.kind === 'switch') c.set(!c.get())
  else c.set(choiceStep(c, 1))
}

/** What the value reads as for a person: "ligado"/"desligado", or the option's label. */
export function controlValueText(c: MenuControl): string {
  if (c.kind === 'switch') return c.get() ? 'ligado' : 'desligado'
  const v = c.get()
  return c.options.find(o => o.value === v)?.label ?? v
}

/** The new value a key asks of the control, or undefined when the key is not the control's (the menu keeps it). */
export function controlKeyValue(c: MenuControl, key: string): boolean | string | undefined {
  if (c.kind === 'switch') return key === ' ' || key === 'Enter' ? !c.get() : undefined
  if (key === 'ArrowRight' || key === ' ' || key === 'Enter') return choiceStep(c, 1)
  if (key === 'ArrowLeft') return choiceStep(c, -1)
  return undefined
}

/** What the drawer needs of a keyboard event. */
interface KeyLike { key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; isComposing?: boolean; preventDefault(): void; stopPropagation(): void }

/** A drawn control, bound to its row. */
export interface MenuControlView {
  /** The control, to append to the row after its label. */
  readonly element: HTMLElement
  /** Draws the value in force again (the owner's, read now). */
  sync(): void
  /** A key on the row: true when the control took it (the value moved; the menu must not act on it). */
  handleKey(ev: KeyLike): boolean
}

/**
 * Builds the control of `c` and binds it to `row` (the menu's `li`): a click on the row moves the value as Enter does, a click
 * on an option picks it; neither reaches the menu (it stays open). The row's role and state follow the value: a switch row is a
 * `menuitemcheckbox` with `aria-checked`; a choice row says its value in its accessible name. `label`: the row's text.
 */
export function bindMenuControl(row: HTMLElement, c: MenuControl, label: string, doc: Pick<Document, 'createElement'> = document): MenuControlView {
  const element = doc.createElement('span')
  element.className = `ctx-ctl ctx-ctl-${c.kind}`
  const buttons: Array<{ value: boolean | string; button: HTMLButtonElement }> = []
  const press = (b: HTMLButtonElement, value: () => boolean | string): void => {
    b.type = 'button'
    b.tabIndex = -1
    // The keyboard stays on the row: a press does not move the focus to the button.
    b.addEventListener('mousedown', ev => ev.preventDefault())
    b.addEventListener('click', ev => { ev.stopPropagation(); apply(value()) })
  }
  if (c.kind === 'switch') {
    const b = doc.createElement('button')
    b.className = 'ctx-switch'
    b.setAttribute('role', 'switch')
    b.setAttribute('aria-label', label)
    press(b, () => !c.get())
    buttons.push({ value: true, button: b })
    element.append(b)
    row.setAttribute('role', 'menuitemcheckbox')
  } else {
    element.setAttribute('role', 'radiogroup')
    element.setAttribute('aria-label', label)
    for (const o of c.options) {
      const b = doc.createElement('button')
      b.className = 'ctx-opt'
      b.textContent = o.label
      b.setAttribute('role', 'radio')
      b.dataset.value = o.value
      press(b, () => o.value)
      buttons.push({ value: o.value, button: b })
      element.append(b)
    }
  }
  const sync = (): void => {
    const v = c.get()
    for (const { value, button } of buttons) button.setAttribute('aria-checked', String(c.kind === 'switch' ? v === true : value === v))
    row.dataset.value = String(v)
    if (c.kind === 'switch') row.setAttribute('aria-checked', String(v))
    else row.setAttribute('aria-label', `${label}: ${controlValueText(c)}`)
  }
  function apply(value: boolean | string): void {
    if (c.kind === 'switch') c.set(value as boolean)
    else c.set(value as string)
    sync()
  }
  // A click on the row itself (its icon, its label) moves the value as Enter does; it never runs nor closes anything.
  row.addEventListener('click', ev => {
    ev.stopPropagation()
    if (row.getAttribute('aria-disabled') === 'true') return
    const v = controlKeyValue(c, 'Enter')
    if (v !== undefined) apply(v)
  })
  sync()
  return {
    element,
    sync,
    handleKey(ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.isComposing) return false
      if (row.getAttribute('aria-disabled') === 'true') return false
      const v = controlKeyValue(c, ev.key)
      if (v === undefined) return false
      ev.preventDefault()
      ev.stopPropagation()
      apply(v)
      return true
    },
  }
}
