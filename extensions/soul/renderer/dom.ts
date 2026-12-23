// The two elements the Soul chat's own parts are made of.
import { icon, type IconName } from '../../../app/renderer/icons.ts'

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
export const button = (className: string, run: () => void, name?: IconName, text?: string): HTMLButtonElement => {
  const b = el('button', className)
  b.type = 'button'
  if (name) b.append(icon(name))
  if (text !== undefined) b.append(text)
  b.addEventListener('click', run)
  return b
}
