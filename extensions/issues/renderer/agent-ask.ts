// "Discutir" with one agent: a box at the foot of the agent's own tab, under its terminal (`ui.panes.setFoot`), with the citation,
// the field and the send button. One per window. The core mounts the view only while the pane is on screen, so what must last (the
// text, the caret, the citation) lives here, per agent, in memory only. An entry with no box and no text is dropped.
import type { PaneFoot, PaneFootView } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import type { Told } from './client.ts'
import type { CardView } from './quote-rules.ts'
import { citeButton, pageEnv } from './speech-quote.ts'

export interface AgentAskPorts {
  /** False: the pane takes no foot of ours (no terminal, or another extension's foot). The pane id of an agent is its slot id. */
  setFoot(agent: string, foot: PaneFoot | undefined): boolean
  /** The agent has a tab of its own, awake: there is where the box goes. */
  hasTab(agent: string): boolean
  showAgent(agent: string): void
  send(issue: string, agent: string, item: string | undefined, text: string): Promise<Told>
  /** The citation's issue, at the item. */
  open(issue: string, item: string | undefined): void
  /** The agent's whole identity, which leads to its tab. */
  identity(agent: string, name: string): HTMLElement
  say(text: string): void
}

export interface AskCitation { issue: string; item: string | undefined; card: CardView }

/** The toast of words that went to an agent. */
export const toldWords = (told: Told): string =>
  told.unsent ? `Ficou escrito na caixa de ${told.name}, sem enviar: aperte Enter lá` : told.state === 'queued' ? `${told.name} recebe assim que puder ouvir` : `${told.name} recebeu`

export const ASK_TEXT = {
  to: 'para',
  placeholder: 'O que você quer dizer sobre isso?',
  field: (name: string): string => `Escreva para ${name}`,
  drop: 'Tirar a citação',
  send: 'Enviar',
} as const

interface Entry {
  agent: string
  name: string
  cite: AskCitation
  draft: string
  caret?: [number, number]
  /** The box is placed (it may be out of screen, or gone with its pane). */
  box: boolean
  sending: boolean
  /** Why the last send failed. */
  note?: string
  /** Draws the mounted view again; undefined while there is none. */
  paint?: () => void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, label: string, glyph: 'x' | 'arrow-up'): HTMLButtonElement => {
  const b = make('button', className)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  b.append(icon(glyph))
  return b
}

export class AgentAsk {
  private readonly ports: AgentAskPorts
  private readonly entries = new Map<string, Entry>()
  private disposed = false

  constructor(ports: AgentAskPorts) { this.ports = ports }

  /** Places the box on the agent's tab and brings the tab to the front. False: it cannot be, and nothing changed. */
  ask(agent: { id: string; name: string }, cite: AskCitation): boolean {
    if (this.disposed || !this.ports.hasTab(agent.id)) return false
    const had = this.entries.get(agent.id)
    const e: Entry = had ?? { agent: agent.id, name: agent.name, cite, draft: '', box: false, sending: false }
    const before = { name: e.name, cite: e.cite, box: e.box, note: e.note }
    Object.assign(e, { name: agent.name, cite, box: true, note: undefined })
    this.entries.set(agent.id, e)
    // A new foot each time: the core draws it again and gives it the keyboard.
    if (!this.ports.setFoot(agent.id, this.foot(e))) {
      Object.assign(e, before)
      this.prune(e)
      return false
    }
    this.ports.showAgent(agent.id)
    return true
  }

  /** The agent is no more. */
  forget(agent: string): void {
    const e = this.entries.get(agent)
    if (!e) return
    this.entries.delete(agent)
    if (e.box) this.ports.setFoot(agent, undefined)
  }

  /** How many agents have something kept (tests). */
  get size(): number { return this.entries.size }

  dispose(): void {
    this.disposed = true
    for (const agent of [...this.entries.keys()]) this.forget(agent)
  }

  private prune(e: Entry): void {
    if (!e.box && !e.sending && e.draft.trim() === '' && this.entries.get(e.agent) === e) this.entries.delete(e.agent)
  }

  private close(e: Entry): void {
    e.box = false
    this.ports.setFoot(e.agent, undefined)
    this.prune(e)
  }

  private async send(e: Entry): Promise<void> {
    if (e.sending || this.disposed) return
    const cite = e.cite
    e.sending = true
    e.note = undefined
    e.paint?.()
    let told: Told
    try {
      told = await this.ports.send(cite.issue, e.agent, cite.item, e.draft.trim())
    } catch (err) {
      e.sending = false
      if (this.disposed) return
      const why = err instanceof Error ? err.message : String(err)
      // With no box to say it in, it is said as a notice.
      if (e.box && this.entries.get(e.agent) === e) { e.note = why; e.paint?.() }
      else { this.ports.say(why); this.prune(e) }
      return
    }
    e.sending = false
    if (this.disposed) return
    e.draft = ''
    e.caret = undefined
    this.ports.say(toldWords(told))
    if (this.entries.get(e.agent) !== e) return
    // Another citation came while this one was on its way: its box stays.
    if (e.box && e.cite !== cite) e.paint?.()
    else if (e.box) this.close(e)
    else this.prune(e)
  }

  private foot(e: Entry): PaneFoot {
    return { mount: (host) => this.mount(host, e) }
  }

  private mount(host: HTMLElement, e: Entry): PaneFootView {
    const env = pageEnv()
    const root = make('div', 'is-ask')
    const to = make('div', 'is-ask-to')
    to.append(make('span', 'is-ask-w', ASK_TEXT.to), this.ports.identity(e.agent, e.name))

    const box = make('div', 'is-ask-box')
    const citeRow = make('div', 'is-ask-cite')
    const { issue, item, card } = e.cite
    const x = button('is-ask-x', ASK_TEXT.drop, 'x')
    citeRow.append(citeButton(env, card, issue, item, () => { this.ports.open(issue, item) }), x)

    const field = make('textarea', 'is-ask-in')
    field.rows = 1
    field.placeholder = ASK_TEXT.placeholder
    field.setAttribute('aria-label', ASK_TEXT.field(e.name))
    const go = button('is-ask-go', ASK_TEXT.send, 'arrow-up')
    box.append(citeRow, field, go)

    const note = make('p', 'is-ask-ne')
    note.setAttribute('role', 'status')
    root.append(to, box, note)
    host.append(root)

    /** As tall as its text; the CSS holds the limit, past which it scrolls. */
    const grow = (): void => {
      field.style.height = ''
      if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight}px`
    }
    const paint = (): void => {
      if (field.value !== e.draft) { field.value = e.draft; grow() }
      field.readOnly = e.sending
      go.disabled = e.sending
      note.textContent = e.note ?? ''
      note.hidden = e.note === undefined
    }
    const keep = (): void => {
      if (typeof field.selectionStart === 'number') e.caret = [field.selectionStart, field.selectionEnd]
    }
    field.addEventListener('input', () => { e.draft = field.value; grow() })
    field.addEventListener('keydown', (ev) => {
      // A key of a composition (IME) belongs to it: Enter takes the word, Escape drops it.
      if (ev.isComposing || ev.keyCode === 229) return
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.close(e) }
      else if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); ev.stopPropagation(); void this.send(e) }
    })
    x.addEventListener('click', () => { this.close(e) })
    go.addEventListener('click', () => { void this.send(e) })

    e.paint = paint
    paint()
    grow()
    if (e.caret && typeof field.setSelectionRange === 'function') field.setSelectionRange(...e.caret)

    return {
      focus: () => { field.focus() },
      dispose: () => {
        keep()
        if (e.paint === paint) e.paint = undefined
        root.remove()
      },
    }
  }
}
