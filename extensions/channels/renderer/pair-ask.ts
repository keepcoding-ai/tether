// The agent's questions as data (`PairCard.ask`), all of them in one form inside the card (pair-card.ts): each with its
// options as rows (one choice: radios; several: checkboxes) and a field for an answer of the person's own. One question of one
// choice is answered by the click on an option; anything else by "Responder", once every question has an answer. A single
// choice holds one thing: choosing an option empties the field, writing in the field unchooses the option.
// The form is made once per set of questions and holds its drafts. Its sheet is in pair-card.css.
import type { PairAnswer, PairAsk, PairQuestion } from './pair.ts'
import { PAIR_CARD_TEXT as T } from './texts.ts'

/** The daemon's cap on an answer's own text. */
export const ASK_TEXT_MAX = 2000

export interface AskForm { readonly id: string; readonly element: HTMLElement }

export interface AskFormDeps {
  send(answers: PairAnswer[]): void
  /** Leaves the questions for a talk about them; absent: not offered. */
  talk?(): void
  /** The form just took another question's place: a click now was meant for that one. */
  held(): boolean
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** Names the questions for `aria-labelledby`: unique in the page. */
let serial = 0

const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }

interface Entry { element: HTMLElement; answer(): PairAnswer | undefined; show(): void }

export function createAskForm(ask: PairAsk, deps: AskFormDeps): AskForm {
  const oneClick = ask.questions.length === 1 && !ask.questions[0]!.multiSelect
  const element = el('div', 'ch-pask')
  const list = el('div', 'ch-pask-list')
  const foot = el('div', 'ch-pask-foot')
  const send = el('button', 'ch-btn ch-pask-send', T.reply)
  send.type = 'button'

  const answers = (): PairAnswer[] | undefined => {
    const all = entries.map(e => e.answer())
    return all.includes(undefined) ? undefined : all as PairAnswer[]
  }
  const sync = (): void => { send.disabled = answers() === undefined }
  const submit = (): void => {
    const all = answers()
    if (all && !deps.held()) deps.send(all)
  }

  const entry = (q: PairQuestion): Entry => {
    const box = el('section', 'ch-pask-q')
    const title = el('div', 'ch-pask-question', q.question)
    title.id = `ch-pask-${++serial}`
    if (q.header) box.append(el('span', 'ch-pask-chip', q.header))
    box.append(title)
    if (q.multiSelect) box.append(el('div', 'ch-pask-hint', T.many))
    const group = el('div', 'ch-pask-opts')
    group.setAttribute('role', q.multiSelect ? 'group' : 'radiogroup')
    group.setAttribute('aria-labelledby', title.id)
    const other = el('input', 'ch-pask-other')
    other.type = 'text'
    other.maxLength = ASK_TEXT_MAX
    other.autocomplete = 'off'
    other.placeholder = T.other
    other.setAttribute('aria-label', `${T.other}: ${q.question}`)

    const picked = new Set<number>()
    const options = q.options.map((o, i) => {
      const b = el('button', 'ch-pask-opt')
      b.type = 'button'
      b.setAttribute('role', q.multiSelect ? 'checkbox' : 'radio')
      const mark = el('span', 'ch-pask-mark')
      mark.setAttribute('aria-hidden', 'true')
      const words = el('span', 'ch-pask-words')
      words.append(el('span', 'ch-pask-label', o.label), ...(o.description ? [el('span', 'ch-pask-desc', o.description)] : []))
      b.append(mark, words)
      b.addEventListener('click', () => {
        if (deps.held()) return
        if (q.multiSelect) { if (!picked.delete(i)) picked.add(i) } else {
          picked.clear()
          picked.add(i)
          other.value = ''
        }
        show()
        if (oneClick) deps.send([{ choices: [i] }])
      })
      return b
    })
    /** A radio group is one stop of Tab: its chosen option, or the first. */
    const show = (): void => {
      const stop = picked.values().next().value ?? 0
      options.forEach((b, i) => {
        b.setAttribute('aria-checked', String(picked.has(i)))
        b.tabIndex = q.multiSelect || i === stop ? 0 : -1
      })
      sync()
    }
    // The arrows only move: choosing is Space or Enter, which here may send the answer.
    if (!q.multiSelect) {
      options.forEach((b, i) => b.addEventListener('keydown', ev => {
        const step = STEPS[ev.key]
        if (step === undefined) return
        ev.preventDefault()
        ev.stopPropagation()
        options[(i + step + options.length) % options.length]!.focus()
      }))
    }
    other.addEventListener('input', () => {
      if (!q.multiSelect && other.value.trim() !== '') picked.clear()
      show()
    })
    other.addEventListener('keydown', ev => {
      // The box's own keys stay out of it.
      ev.stopPropagation()
      if (ev.key !== 'Enter' || ev.isComposing) return
      ev.preventDefault()
      submit()
    })
    group.append(...options)
    box.append(group, other)

    return {
      element: box,
      answer: () => {
        // A tab is a control character, which the daemon refuses.
        const text = other.value.replace(/\t/g, ' ').trim()
        if (picked.size === 0 && text === '') return undefined
        return { choices: [...picked].sort((a, b) => a - b), ...(text !== '' ? { text } : {}) }
      },
      show,
    }
  }

  const entries: Entry[] = []
  for (const q of ask.questions) entries.push(entry(q))
  for (const e of entries) e.show()
  send.addEventListener('click', submit)
  list.append(...entries.map(e => e.element))
  if (deps.talk) {
    const talk = el('button', 'ch-btn ch-pask-talk', T.talk)
    talk.type = 'button'
    talk.addEventListener('click', () => { if (!deps.held()) deps.talk!() })
    foot.append(talk)
  }
  foot.append(send)
  element.append(list, foot)
  return { id: ask.id, element }
}
