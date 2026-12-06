// The tether's one way to tell the person about a passing event: a short notice at the bottom-center of the window, with at
// most one action ("Desfazer", "Ver"), a ×, that goes away on its own (held while the pointer or focus is on it). It is fixed (never pushes layout), takes no focus, and
// one at a time: a new notice takes the place of the one on screen. Extensions reach it through `TetherUi.ui.toast`
// (ext-api.ts); styles in toast.css. It costs nothing at rest: no element, no timer until a notice is shown.
let current: { el: HTMLElement; timer: ReturnType<typeof setTimeout> | undefined } | undefined

export interface ToastSpec {
  text: string
  action?: { label: string; run(): void }
  /** How long it stays (ms). */
  ms?: number
}

export interface ToastHandle {
  /** Takes this notice away; a no-op if it already went (or a newer one took its place). */
  dismiss(): void
}

function removeCurrent(): void {
  if (!current) return
  clearTimeout(current.timer)
  current.el.remove()
  current = undefined
}

export function showToast(spec: ToastSpec): ToastHandle {
  removeCurrent()
  const el = document.createElement('div')
  el.className = 'core-toast'
  el.setAttribute('role', 'status')
  el.setAttribute('aria-live', 'polite')
  const text = document.createElement('span')
  text.textContent = spec.text
  el.append(text)
  const dismiss = (): void => { if (current?.el === el) removeCurrent() }
  if (spec.action) {
    const { label, run } = spec.action
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'core-toast-action'
    b.textContent = label
    b.addEventListener('click', () => { dismiss(); run() })
    el.append(b)
  }
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'core-toast-close'
  close.title = 'Dispensar'
  close.setAttribute('aria-label', 'Dispensar')
  close.textContent = '×'
  close.addEventListener('click', dismiss)
  el.append(close)
  // Buttons never take focus from where the person is typing (a click on them leaves the focus alone).
  el.addEventListener('mousedown', e => e.preventDefault())
  document.body.append(el)
  // Held while the pointer is over it or the focus is inside it: the timer stops and starts afresh on leaving.
  const ms = spec.ms ?? 8000
  const entry: { el: HTMLElement; timer: ReturnType<typeof setTimeout> | undefined } = { el, timer: undefined }
  const arm = (): void => { clearTimeout(entry.timer); entry.timer = setTimeout(dismiss, ms) }
  const hold = (): void => { clearTimeout(entry.timer); entry.timer = undefined }
  el.addEventListener('pointerenter', hold)
  el.addEventListener('pointerleave', arm)
  el.addEventListener('focusin', hold)
  el.addEventListener('focusout', ev => { if (!el.contains(ev.relatedTarget as Node | null)) arm() })
  current = entry
  arm()
  return { dismiss }
}

/** What the e2e reads: the notice on screen and its action's label. */
export function toastSnapshot(): { text: string; action?: string } | undefined {
  if (!current) return undefined
  const action = current.el.querySelector<HTMLElement>('.core-toast-action')?.textContent ?? undefined
  return { text: current.el.querySelector('span')?.textContent ?? '', ...(action ? { action } : {}) }
}
