// A popup that already exists (the label editor, a status' popover, the sessions list…) shown in the drawer of the phone
// (phone-drawer.ts) instead of beside its button. The element itself goes into the drawer, with its listeners, and comes back to
// where it lived when it leaves. The popup keeps one way to close: its own close asks the host, and `closed` runs whatever took it
// off the screen. Its own click-outside and Esc stay out while it is hosted: the drawer has them.
import { backUntil, leaveDrawn, onPhone } from './menu-phone.ts'
import { phoneDrawer, type PhoneView } from './phone-drawer.ts'

export interface PopupPlace {
  title: string
  /** The drawer's key while it is the root. */
  key: string
  /** What opened it. From the top bar it takes the drawer's place; from anywhere else, with a drawer open, it goes over it. */
  opener?: Element | null
  tall?: boolean
  /** It left the drawer, whatever the way, and is back in its place: the popup's own closing. */
  closed(): void
}

export interface HostedPopup { close(): void }

/** Moves `popup` into the drawer; undefined when the window is not narrow (it opens in its own place). */
export function hostPopup(popup: HTMLElement, o: PopupPlace): HostedPopup | undefined {
  if (!onPhone()) return undefined
  const mark = popup.parentNode ? document.createComment('in the drawer') : undefined
  if (mark) popup.replaceWith(mark)
  popup.classList.add('phone-pop')
  const over = phoneDrawer.key !== undefined && !o.opener?.closest('#toolbar')
  let off = false
  const view: PhoneView = {
    title: o.title, body: popup, ...(o.tall ? { tall: true } : {}),
    onClose() {
      if (off) return
      off = true
      leaveDrawn(popup)
      popup.classList.remove('phone-pop')
      mark?.replaceWith(popup)
      o.closed()
    },
  }
  if (over) phoneDrawer.push(view)
  else phoneDrawer.open(o.key, view)
  return {
    close() {
      if (off) return
      if (over) backUntil(() => off)
      else phoneDrawer.close()
    },
  }
}
