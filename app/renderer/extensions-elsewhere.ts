// The part of the "Extensões" screen that names what she has on another machine and not here (extensions-list.ts missingOf). It is built
// node by node and every text is a text node, because it comes from a file others may write to: no markup, no link, nothing to
// open but her own pick of a folder. "Escolher a pasta…" is the only act, and it starts today's installation from its first step.
import type { MissingList, MissingRow } from './extensions-list.ts'
import { icon } from './icons.ts'

const NOTE = 'A lista veio pela sincronização, sem o código. Para ter uma delas aqui, escolha a pasta dela e confira o cartão.'

/** Shows `list` in `box`, or hides it with nothing to say. */
export function showElsewhere(box: HTMLElement, list: MissingList | undefined, pick: (row: MissingRow) => void): void {
  box.hidden = list === undefined
  box.replaceChildren()
  if (!list) return
  const el = (tag: string, className: string, text = ''): HTMLElement => {
    const e = document.createElement(tag)
    e.className = className
    if (text) e.textContent = text
    return e
  }
  const items = el('ul', 'ext-there-list')
  items.setAttribute('aria-label', list.title.replace(/:$/, ''))
  for (const row of list.rows) {
    const item = el('li', 'ext-there')
    item.dataset.there = row.id
    const text = el('div', 'ext-there-text')
    text.append(el('span', 'ext-name', row.name), ' ', el('code', 'ext-id', row.id), ' ', el('span', 'ext-there-says dim', row.says))
    const button = el('button', 'ext-pick') as HTMLButtonElement
    button.type = 'button'
    button.setAttribute('aria-label', `Escolher a pasta de ${row.name}…`)
    button.append(icon('folder-open'), 'Escolher a pasta…')
    button.addEventListener('click', () => { pick(row) })
    item.append(text, button)
    items.append(item)
  }
  box.append(el('h3', 'ext-there-title', list.title), items)
  if (list.more) box.append(el('p', 'ext-there-more dim', `E mais ${list.more} que não ${list.more === 1 ? 'cabe' : 'cabem'} aqui.`))
  box.append(el('p', 'ext-there-note dim', NOTE))
}
