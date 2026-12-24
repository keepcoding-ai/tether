// The hands of the Soul chat, at the right of the conversation: the folder lent to the agent, whether the agent has it, and what it
// did there, from the lines of its tools. The server lends the one folder of the launch and nothing changes it afterwards, so the
// panel has a single act: lending it again when a turn began without it.
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import type { SoulChatView } from '../chat-protocol.ts'
import type { HandAct } from './chat-source.ts'
import { button, el } from './dom.ts'
import { CHAT_TEXT } from './texts.ts'

const T = CHAT_TEXT.hands

/** What the panel says of the folder. `warn`: the agent cannot reach it. */
export function handsWords(v: SoulChatView | undefined): { count: number; text: string; warn: boolean } {
  const state = v?.hands.state ?? 'away'
  if (state === 'away') return { count: 0, text: v?.state === 'failed' ? T.gone : T.coming, warn: false }
  if (state === 'missing') return { count: 0, text: T.missing, warn: true }
  return { count: 1, text: state === 'lent' ? T.lent : T.open, warn: false }
}

const clock = (at: string | undefined): string => {
  const d = at === undefined ? undefined : new Date(at)
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''
}

export interface HandsPanel {
  readonly element: HTMLElement
  paint(v: SoulChatView | undefined, acts: readonly HandAct[]): void
  focus(): void
}

/** `again`: lends the folder again (the conversation is reopened). */
export function createHandsPanel(on: { close(): void; again(): void }): HandsPanel {
  const element = el('aside', 'sc-hands')
  element.setAttribute('aria-label', T.title)
  element.hidden = true
  const closeBtn = button('ch-act', on.close, 'x')
  closeBtn.title = T.close
  closeBtn.setAttribute('aria-label', T.close)
  const head = el('div', 'sc-hh')
  const title = el('h3', '')
  title.append(icon('hand'), T.title, closeBtn)
  const count = el('p', '')
  head.append(title, count)
  const row = el('div', 'sc-hrow')
  const acts = el('div', 'sc-hacts')
  const body = el('div', 'sc-hl')
  body.append(row, acts)
  element.append(head, body)
  element.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape') return
    ev.preventDefault()
    ev.stopPropagation()
    on.close()
  })
  let rowKey = ''
  let actsKey = ''

  const paintRow = (v: SoulChatView | undefined): void => {
    const said = handsWords(v)
    const busy = v?.turn !== undefined
    const key = JSON.stringify([v?.hands, v?.folder, said, busy])
    if (key === rowKey) return
    rowKey = key
    count.textContent = T.count(said.count)
    const had = row.contains(document.activeElement)
    const path = el('span', 'sc-hp', v?.hands.path ?? '')
    path.title = v?.hands.path ?? ''
    const kids: HTMLElement[] = [el('span', 'sc-hn', v?.hands.name ?? ''), el('span', 'sc-hm', v === undefined ? '' : v.hands.writes ? T.writes : T.reads), path, el('span', said.warn ? 'sc-hu warn' : 'sc-hu', said.text)]
    if (said.warn) {
      const b = button('ch-btn', on.again, undefined, T.again)
      // Reopening ends the turn in course.
      b.disabled = busy
      if (busy) b.title = T.againLater
      kids.push(b)
    }
    row.replaceChildren(...kids)
    if (had) closeBtn.focus()
  }

  const paintActs = (list: readonly HandAct[]): void => {
    const key = JSON.stringify(list)
    if (key === actsKey) return
    actsKey = key
    const items = list.map(a => {
      const li = el('li', a.state === 'failed' ? 'failed' : '')
      const text = el('span', 't', a.text)
      text.title = a.text
      li.append(icon(a.icon as IconName), text, el('span', 'r', a.state === 'done' ? clock(a.at) : T.state[a.state]))
      return li
    })
    const ul = el('ul', '')
    ul.append(...items)
    acts.replaceChildren(el('h4', '', T.acts), items.length > 0 ? ul : el('p', '', T.noActs))
  }

  return { element, paint: (v, list) => { paintRow(v); paintActs(list) }, focus: () => { closeBtn.focus() } }
}
