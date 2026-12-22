// A small field that asks for a name over the window (styles.css `.name-field`): a label, the input prefilled and fully
// selected, and a hint. Enter answers what is typed; Esc, or the focus leaving the field, answers undefined. The keys stay in
// the field (the window's chords never see them). One at a time: opening another closes the one up, as cancelled.
import { nameFieldKey } from './drawer-convert-rules.ts'
import { MAX_DESK_NAME } from './desks.ts'

/** The id of the field's input, for whoever asks whether something up owns Esc. */
export const NAME_FIELD_INPUT_ID = 'name-field-input'

let closeOpen: (() => void) | undefined

export function askName(opts: { label: string; value: string; hint?: string }): Promise<string | undefined> {
  closeOpen?.()
  return new Promise(resolve => {
    const box = document.createElement('div')
    box.className = 'name-field'
    box.setAttribute('role', 'dialog')
    const label = document.createElement('label')
    label.htmlFor = NAME_FIELD_INPUT_ID
    label.textContent = opts.label
    const input = document.createElement('input')
    input.id = NAME_FIELD_INPUT_ID
    input.type = 'text'
    input.maxLength = MAX_DESK_NAME
    input.autocomplete = 'off'
    input.spellcheck = false
    input.value = opts.value
    const hint = document.createElement('span')
    hint.className = 'hint'
    hint.textContent = opts.hint ?? 'Enter confirma · Esc cancela'
    box.append(label, input, hint)
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    let done = false
    const finish = (answer: string | undefined): void => {
      if (done) return
      done = true
      closeOpen = undefined
      box.remove()
      if (answer === undefined && before?.isConnected) before.focus()
      resolve(answer)
    }
    closeOpen = () => finish(undefined)
    input.addEventListener('keydown', ev => {
      ev.stopPropagation()
      const act = nameFieldKey(ev.key)
      if (!act) return
      ev.preventDefault()
      finish(act === 'confirm' ? input.value : undefined)
    })
    input.addEventListener('blur', () => finish(undefined))
    document.body.append(box)
    input.focus()
    input.select()
  })
}
