// The notice "Há uma versão nova" and the swap it starts (rules in update-rules.ts). The notice is a bar over the page, outside
// the app's root (a screen's repaint does not wipe it), with the app's own `.notice` and a button of 44 px. Every text goes in
// as a text node.
import { h } from './dom.ts'
import { isTyping, offerUpdate, onControllerChange, SKIP_WAITING, updateCheckDue, type Swap } from './update-rules.ts'

/**
 * Watches a registration: offers the update when a worker waits, asks it to take over on a tap, reloads once after. `place`:
 * where the bar goes, for a page that keeps something over its body.
 */
export function watchUpdates(reg: ServiceWorkerRegistration, place: (bar: HTMLElement) => void = (b) => { document.body.append(b) }): void {
  const sw = navigator.serviceWorker
  const swap: Swap = { wasControlled: sw.controller !== null, asked: false, reloaded: false }
  let bar: HTMLElement | undefined

  const finish = (): void => {
    const verdict = onControllerChange(swap, isTyping(document.activeElement))
    if (verdict === 'reload') { swap.reloaded = true; location.reload() }
    // The person is typing: the page asks again when the keyboard leaves the field, never before.
    else if (verdict === 'wait') document.addEventListener('focusout', () => setTimeout(finish, 0), { once: true })
  }
  sw.addEventListener('controllerchange', finish)

  const offer = (waiting: ServiceWorker): void => {
    if (bar || !offerUpdate({ waiting: true, controlled: sw.controller !== null })) return
    const button = h('button', { type: 'button', class: 'btn btn--quiet update-bar-btn' }, 'Recarregar')
    button.addEventListener('click', () => {
      swap.asked = true
      button.disabled = true
      waiting.postMessage({ type: SKIP_WAITING })
    })
    bar = h('div', { class: 'notice notice--warn update-bar', role: 'status', 'aria-live': 'polite' }, h('span', {}, 'Há uma versão nova.'), button)
    place(bar)
  }

  if (reg.waiting) offer(reg.waiting)
  reg.addEventListener('updatefound', () => {
    const w = reg.installing
    w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w) })
  })

  // A page left open for days (a TV, a tablet) comes back to the screen and asks the browser for a new sw.js.
  let lastCheckMs: number | undefined
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !updateCheckDue(lastCheckMs, Date.now())) return
    lastCheckMs = Date.now()
    reg.update().catch(() => undefined)
  })
}
