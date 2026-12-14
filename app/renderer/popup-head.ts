// The one close button of every popup that shows a view over the screen (the drawer, the peek card, the docked quick view,
// the channel's image viewer): <kbd>key</kbd> + ✕ inside a single button, at the right end of the header. With no key it
// is only the ✕. The frame and the header it sits in are `.pop-frame` / `.pop-head` (popup.css), the only CSS they have.
// The key shown is the one the card really closes with; pressing it and clicking the button are the same close (`onClose`).

export interface PopupClose {
  /** The button: append it last in the header. */
  readonly button: HTMLButtonElement
  /** The key inside the button ('' hides it: the button is then only the ✕); also sets the tooltip (`title`, or "Fechar (key)") and the aria label. */
  setKey(key: string, title?: string): void
}

/** `x`: the app's ✕ icon (each renderer builds its own: `icon('x')`, `glyph('x')`). */
export function popupClose(x: Node, onClose: () => void, extraClass = ''): PopupClose {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = extraClass ? `pop-close ${extraClass}` : 'pop-close'
  const kbd = document.createElement('kbd')
  kbd.className = 'pop-key'
  kbd.hidden = true
  const mark = document.createElement('span')
  mark.className = 'pop-x'
  mark.append(x)
  button.append(kbd, mark)
  button.addEventListener('click', onClose)
  const set = (key: string, tip?: string): void => {
    if (kbd.textContent !== key) kbd.textContent = key
    kbd.hidden = key === ''
    button.classList.toggle('solo', key === '')
    const title = tip ?? (key ? `Fechar (${key})` : 'Fechar')
    if (button.title !== title) button.title = title
    button.setAttribute('aria-label', 'Fechar')
  }
  set('')
  return { button, setKey: set }
}

/** The title of a popup's header: the name, and a grey detail beside it. */
export function popupTitle(): { element: HTMLElement; name: HTMLElement; detail: HTMLElement } {
  const element = document.createElement('span')
  element.className = 'pop-title'
  const name = document.createElement('span')
  name.className = 'pop-name'
  const detail = document.createElement('small')
  detail.className = 'pop-detail'
  element.append(name, detail)
  return { element, name, detail }
}
