// The emoji picker of the message box: the reaction picker's recents (same storage), a short grid of common emojis and the "other emoji" field.
import { otherEmoji, emojiKeyHint, pushRecent, readRecents } from './reactions.ts'

const RECENTS_KEY = 'tether.channels.recentReactions'
const COMMON = ['😀', '😂', '🙂', '😉', '😍', '🤔', '😅', '😭', '🙏', '👍', '👏', '🎉', '🔥', '❤️', '✅', '👀', '🚀', '💡', '⚠️', '😎']

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag)
  if (className) n.className = className
  if (text !== undefined) n.textContent = text
  return n
}

export interface EmojiPicker { readonly element: HTMLElement; close(): void; readonly isOpen: boolean }

/**
 * Opens the picker inside `host` (a positioned element). `pick(emoji, keep)`: `keep` is true when Shift was held (the picker stays for another one).
 * `closed` runs when it closes by Esc, a pick or a press outside.
 */
export function openEmojiPicker(host: HTMLElement, pick: (emoji: string, keep: boolean) => void, closed: () => void): EmojiPicker {
  let recents: string[] = []
  try { recents = readRecents(localStorage.getItem(RECENTS_KEY)) } catch { /* no recents */ }
  const box = el('div', 'ch-pick ch-emoji-pick')
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', 'Emoji')
  // Open, it freezes the native pages (app/renderer/overlay-freeze.ts FREEZES_ATTR).
  box.dataset.freezes = ''
  box.style.cssText = 'left:14px;right:auto;bottom:48px'
  let open = true
  const close = (): void => {
    if (!open) return
    open = false
    document.removeEventListener('pointerdown', onDown, true)
    box.remove()
    closed()
  }
  const onDown = (ev: Event): void => { if (ev.target instanceof Node && !box.contains(ev.target) && !(ev.target instanceof Element && ev.target.closest('.ch-emoji-btn, [data-action="ch-emoji"]'))) close() }
  const choose = (emoji: string, keep: boolean): void => {
    const next = pushRecent(recents, emoji)
    try { localStorage.setItem(RECENTS_KEY, JSON.stringify(next)) } catch { /* storage unavailable */ }
    recents = next
    pick(emoji, keep)
    if (!keep) close()
  }
  const grid = (list: readonly string[], cls: string): HTMLElement => {
    const g = el('div', cls)
    for (const e of list) {
      const b = el('button', 'ch-pk-b ch-pk-recent', e)
      b.type = 'button'
      b.setAttribute('aria-label', e)
      b.addEventListener('click', ev => choose(e, ev.shiftKey))
      g.append(b)
    }
    return g
  }
  if (recents.length > 0) box.append(el('h4', '', 'Usados há pouco'), grid(recents, 'ch-pk-rec'))
  box.append(el('h4', '', 'Emojis'), grid(COMMON, 'ch-pk-rec'))
  const other = el('div', 'ch-pk-other')
  const input = el('input', 'ch-pk-in')
  input.type = 'text'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.placeholder = emojiKeyHint(navigator.platform ?? '')
  input.setAttribute('aria-label', 'Outro emoji')
  const error = el('div', 'ch-pk-err')
  error.setAttribute('role', 'alert')
  const go = el('button', 'ch-pk-go', 'Inserir')
  go.type = 'button'
  const submit = (keep: boolean): void => {
    const r = otherEmoji(input.value)
    if ('error' in r) { error.textContent = r.error; input.setAttribute('aria-invalid', 'true'); return }
    input.value = ''
    choose(r.emoji, keep)
  }
  go.addEventListener('click', ev => submit(ev.shiftKey))
  input.addEventListener('input', () => { error.textContent = ''; input.removeAttribute('aria-invalid') })
  other.append(input, go)
  const foot = el('div', 'ch-pk-foot')
  foot.append(el('span', '', 'Shift+clique insere vários'), el('span', '', 'Esc fecha'))
  box.append(el('h4', '', 'Outro emoji'), other, error, foot)
  box.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); return }
    if (ev.key === 'Enter' && ev.target === input) { ev.preventDefault(); ev.stopPropagation(); submit(ev.shiftKey) }
  })
  document.addEventListener('pointerdown', onDown, true)
  host.append(box)
  box.querySelector<HTMLElement>('.ch-pk-b')?.focus()
  return { element: box, close, get isOpen() { return open } }
}
