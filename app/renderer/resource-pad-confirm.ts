// The one confirm of the agent-resources pads (resource-pad.ts): every question before a close or a clean, in every pad and
// every scope, is this box. It sits centered in the pad (not the window: the question is about this list), over a dim layer
// that covers only the pad, and fits any width. It says what happens (with the number), what is not touched, and offers
// "Manter" (Esc, and the focus at the start) and the act in red. The texts come from resource-pad-rules.ts (confirmFor,
// confirmClearClosed); a pad never builds its own (arch.resource-pad-manage).
// Cost: nothing while closed (no element, no listener); one element and one keydown listener on the box while it shows.
import { KEEP, type ConfirmSpec } from './resource-pad-rules.ts'

export interface PadConfirm {
  /** Shows the question; true when the person chose the act. A second ask while one shows answers the first "Manter". */
  ask(spec: ConfirmSpec): Promise<boolean>
  /** True while a question shows. */
  open(): boolean
  /** Closes a question that shows, as "Manter". */
  dismiss(): void
}

export function createPadConfirm(host: HTMLElement): PadConfirm {
  let current: { layer: HTMLElement; done(ok: boolean): void } | undefined

  function dismiss(): void { current?.done(false) }

  function ask(spec: ConfirmSpec): Promise<boolean> {
    dismiss()
    return new Promise(resolve => {
      const back = document.activeElement instanceof HTMLElement && host.contains(document.activeElement) ? document.activeElement : undefined
      const layer = document.createElement('div')
      layer.className = 'rpad-confirm'
      const box = document.createElement('div')
      box.className = 'rpad-confirm-box'
      box.setAttribute('role', 'alertdialog')
      box.setAttribute('aria-modal', 'true')
      const title = document.createElement('h3')
      title.className = 'rpad-confirm-title'
      title.textContent = spec.title
      const text = document.createElement('p')
      text.className = 'rpad-confirm-text'
      text.textContent = spec.text
      box.append(title, text)
      if (spec.keep) {
        const keep = document.createElement('p')
        keep.className = 'rpad-confirm-keep'
        keep.textContent = spec.keep
        box.append(keep)
      }
      const btns = document.createElement('div')
      btns.className = 'rpad-confirm-btns'
      const keepBtn = document.createElement('button')
      keepBtn.type = 'button'
      keepBtn.className = 'rpad-btn rpad-confirm-keep-btn'
      keepBtn.dataset.choice = 'keep'
      const kbd = document.createElement('kbd')
      kbd.textContent = 'Esc'
      kbd.setAttribute('aria-hidden', 'true')
      keepBtn.append(document.createTextNode(`${KEEP} `), kbd)
      const actBtn = document.createElement('button')
      actBtn.type = 'button'
      actBtn.className = 'rpad-btn rpad-confirm-act'
      actBtn.dataset.choice = 'act'
      actBtn.textContent = spec.act
      btns.append(keepBtn, actBtn)
      box.append(btns)
      layer.append(box)

      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); return }
        if (e.key === 'Tab') {
          // The focus stays in the box: two buttons, Tab goes from one to the other.
          e.preventDefault()
          ;(document.activeElement === keepBtn ? actBtn : keepBtn).focus()
        }
        // Keys never leave the box (the list under it does not scroll or go back).
        e.stopPropagation()
      }
      const done = (ok: boolean): void => {
        if (current?.layer !== layer) return
        current = undefined
        layer.removeEventListener('keydown', onKey)
        layer.remove()
        back?.focus({ preventScroll: true })
        resolve(ok)
      }
      layer.addEventListener('keydown', onKey)
      layer.addEventListener('click', e => {
        const choice = (e.target as Element).closest<HTMLElement>('button[data-choice]')?.dataset.choice
        if (choice) done(choice === 'act')
        e.stopPropagation()
      })
      current = { layer, done }
      host.append(layer)
      keepBtn.focus({ preventScroll: true })
    })
  }

  return { ask, open: () => current !== undefined, dismiss }
}
