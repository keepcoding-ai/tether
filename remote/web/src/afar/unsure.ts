// "Não sei se foi": the house does not know whether an act of the person's happened (`unsure`), and nobody but her repeats it.
// One notice at a time, over the screen: the way to where the act shows, the button that does it again, and the one that leaves it.
import { h } from '../dom.ts'
import { UNSURE } from '../manage-rules.ts'
import type { Unsure } from './api.ts'

const SAID_MAX = 60
/** How often the notice looks whether a dialog opened or closed over it. */
const PLACE_MS = 300

/** Behind a modal dialog of the app nothing takes a tap: the notice goes inside it. The cover's own dialog keeps it out. */
const host = (): Element => [...document.querySelectorAll('dialog:modal:not(#afar-cover)')].at(-1) ?? document.body

let turn: Promise<unknown> = Promise.resolve()

/** Whether she wants it done again. */
export function askUnsure(u: Unsure): Promise<boolean> {
  const mine = turn.then(() => show(u))
  turn = mine
  return mine
}

function show(u: Unsure): Promise<boolean> {
  return new Promise((resolve) => {
    const button = (label: string, run: () => void): HTMLButtonElement => {
      const b = h('button', { type: 'button' }, label)
      b.addEventListener('click', run)
      return b
    }
    const said = u.said && (u.said.length > SAID_MAX ? `${u.said.slice(0, SAID_MAX)}…` : u.said)
    const box = h('div', { class: 'afar-note afar-unsure', role: 'alert' }, h('span', {}, said ? `${UNSURE} “${said}”` : UNSURE))
    const place = (): void => { const to = host(); if (box.parentElement !== to) to.append(box) }
    const timer = setInterval(place, PLACE_MS)
    const done = (again: boolean): void => { clearInterval(timer); box.remove(); resolve(again) }
    if (u.check) box.append(button('Conferir', u.check))
    box.append(button('Repetir', () => done(true)), button('Fechar', () => done(false)))
    place()
  })
}
