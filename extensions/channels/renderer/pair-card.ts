// What the other one of a conversation of two asks (pair-host.ts, the Direto), drawn between the conversation and the strip of who
// is at work: a question with its closed list as buttons, or the part of its screen as it is, answered with keys.
//   - Every act goes with the id of the question as drawn here: on another one nothing is typed, and the words say so.
//   - The focus is never taken. It stays on its key while a screen is walked with keys; a question that takes the place of
//     another never gets it on an option, and for a moment takes no click either: the click was for the one before.
//   - The parts are kept and only what changed is drawn again, so a text being written in the field is not lost.
// Its sheet is pair-card.css. The agent's questions that came as data (`ask`) are a form instead (pair-ask.ts). A plan to
// approve (`ask.changes`) is the list with a field in the place of the option that asks for changes.
import { createAskForm, type AskForm } from './pair-ask.ts'
import { ASK_TEXT_MAX } from './pair-ask.ts'
import { diffEl } from './pair-tools.ts'
import type { PairAnswer, PairCard, PairKeys } from './pair.ts'
import { PAIR_CARD_TEXT as T } from './texts.ts'

/** A question that took the place of another takes no click for this long. */
export const SWAPPED_MS = 400
/** The daemon's cap on a text of `keys`. */
const TEXT_MAX = 200
const MARK = /^\s*[❯›>✔✓]\s+/
const RULE = /^\s*[─━═╌╍┄┅┈┉]{3,}\s*$/
const NUMBER = /^\d{1,2}[.)]\s+/

export interface PairCardDeps {
  /** The question now; undefined: none. */
  card(): PairCard | undefined
  answer(choice: string, id: string): Promise<string | undefined>
  /** Types a key or a text; undefined: the screen is only shown here. */
  keys(): ((input: PairKeys, id: string) => Promise<string | undefined>) | undefined
  /** Sends every answer of `card.ask`; undefined (or absent): the questions are drawn as the screen has them. */
  reply?(): ((answers: PairAnswer[], askId: string) => Promise<string | undefined>) | undefined
  /** Leaves the questions of `card.ask` for a talk about them; undefined (or absent): the form does not offer it. */
  talk?(): ((askId: string) => Promise<string | undefined>) | undefined
  /** A markdown text as a speech is drawn; absent: a card's markdown shows as it is. */
  markdown?(text: string): HTMLElement
  /** The words of a refusal whose question is gone (the box's error line). */
  alert(text: string): void
  now?(): number
}

export interface PairCardEl {
  readonly element: HTMLElement
  /** Draws what `card()` says now. */
  paint(): void
  dispose(): void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** The text without its rules and the rows the title, the options or the screen below already say. */
export function bodyOf(card: PairCard): string {
  const said = [card.title, ...card.options.map(o => o.label), ...(card.view?.rows ?? [])]
  const rows = (card.text ?? '').split('\n').filter(row => {
    if (RULE.test(row)) return false
    const words = row.replace(MARK, '').trim().replace(NUMBER, '').replace(/\s*[✔✓]$/, '').trim()
    return words === '' || !said.some(s => s.includes(words))
  })
  return rows.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '')
}

/** The keys offered for a screen: the ones always there, the digits of its numbered rows and the characters its footer names. */
export function keysOf(view: NonNullable<PairCard['view']>): Array<{ input: PairKeys; label: string; tip: string }> {
  const does = new Map(view.keys.map(k => [k.key, k.does]))
  const tip = (key: string, name: string): string => { const d = does.get(key); return d ? `${name}: ${d}` : name }
  const digits = new Set<string>()
  for (const row of view.rows) for (const m of row.matchAll(/(?:^|[\s❯›>│])([1-9])[.)]\s+\S/g)) digits.add(m[1]!)
  const out = [...digits].sort().map(d => ({ input: { key: d } as PairKeys, label: d, tip: tip(d, d) }))
  for (const [key, label, name] of T.keys) out.push({ input: { key }, label, tip: tip(key, name) })
  const named = new Set([...T.keys.map(([key]) => key), ...digits])
  for (const k of view.keys) {
    if (named.has(k.key) || [...k.key].length !== 1 || k.key.trim() === '') continue
    named.add(k.key)
    out.push({ input: { text: k.key }, label: k.key, tip: tip(k.key, k.key) })
  }
  return out
}

export function createPairCard(deps: PairCardDeps): PairCardEl {
  const now = deps.now ?? (() => Date.now())
  const element = el('div', 'ch-pcard')
  element.hidden = true
  element.setAttribute('role', 'group')
  element.tabIndex = -1
  // Said by a screen reader when it comes; the rows of a screen, drawn again at each key, are not.
  const head = el('div', 'ch-pcard-head')
  head.setAttribute('role', 'alert')
  const body = el('div', 'ch-pcard-body')
  const text = el('div', 'ch-pcard-text')
  const rows = el('pre', 'ch-pcard-rows')
  rows.setAttribute('aria-label', T.rows)
  /** The change a permission asks to make. */
  const change = el('div', 'ch-pcard-diff')
  change.hidden = true
  body.append(text, change, rows)
  const opts = el('div', 'ch-pcard-opts')
  const type = el('div', 'ch-pcard-type')
  const field = el('input', 'ch-pcard-field')
  field.type = 'text'
  field.maxLength = TEXT_MAX
  field.autocomplete = 'off'
  field.placeholder = T.field
  field.setAttribute('aria-label', T.field)
  const write = el('button', 'ch-btn ch-pcard-write', T.write)
  write.type = 'button'
  type.append(field, write)
  const note = el('div', 'ch-pcard-note')
  note.setAttribute('role', 'status')
  element.append(head, body, opts, type, note)

  let drawn: PairCard | undefined
  let sig = ''
  let rowsSig: string | undefined
  let optsSig = ''
  let buttons = new Map<string, HTMLElement>()
  /** The field of the last plan, with its draft: kept while off screen, for the same plan coming back. */
  let changes: { id: string; element: HTMLElement; field: HTMLInputElement } | undefined
  /** The markdown drawn now. */
  let marked: string | undefined
  /** The card whose change is drawn now. */
  let changeOf: string | undefined
  let sending = false
  let swappedAt = Number.NEGATIVE_INFINITY
  /** What is drawn now: the screen's question by its id, or the form by the id of its questions. */
  let drawnKey: string | undefined
  /** The last form made, with its drafts: kept while off screen, for the same questions coming back. */
  let form: AskForm | undefined
  /** The refusal's words and the question that was there then: they go with it. */
  let refusal: { words: string; id: string } | undefined
  let disposed = false

  /** The questions drawn as a form. */
  const askOf = (card: PairCard): PairCard['ask'] => (card.ask && card.ask.questions.length > 0 && deps.reply?.() ? card.ask : undefined)
  /** The request of a plan, or of a permission, that takes the person's words here. */
  const planOf = (card: PairCard): PairCard['ask'] => ((card.ask?.changes !== undefined || card.ask?.refuse) && deps.reply?.() ? card.ask : undefined)
  const keyOf = (card: PairCard): string => {
    const ask = askOf(card)
    const plan = planOf(card)
    return ask ? `ask:${ask.id}` : plan ? `plan:${plan.id}` : card.id
  }

  const act = async (send: (id: string) => Promise<string | undefined>, done?: () => void): Promise<void> => {
    const card = drawn
    if (!card || sending || disposed) return
    sending = true
    element.setAttribute('aria-busy', 'true')
    element.classList.add('busy')
    let words: string | undefined
    try { words = await send(card.id) } catch (e) { words = (e as Error).message }
    sending = false
    element.setAttribute('aria-busy', 'false')
    element.classList.remove('busy')
    if (disposed) return
    const there = deps.card()
    refusal = words && there ? { words, id: keyOf(there) } : undefined
    if (words && !there) deps.alert(words)
    if (!words) done?.()
    paint()
  }
  const choose = (id: string): void => {
    if (now() - swappedAt < SWAPPED_MS) return
    void act(q => deps.answer(id, q))
  }
  const press = (input: PairKeys, done?: () => void): void => {
    const keys = deps.keys()
    if (keys) void act(q => keys(input, q), done)
  }
  const reply = (answers: PairAnswer[], done?: () => void): void => {
    const ask = drawn && (askOf(drawn) ?? planOf(drawn))
    const send = deps.reply?.()
    if (ask && send) void act(() => send(answers, ask.id), done)
  }
  const talkOf = (askId: string): (() => void) | undefined => {
    const talk = deps.talk?.()
    return talk ? () => { void act(() => talk(askId)) } : undefined
  }
  const changesRow = (id: string, words: string): NonNullable<typeof changes> => {
    if (changes?.id === id) return changes
    const row = el('div', 'ch-pcard-changes')
    const input = el('input', 'ch-pcard-changes-field')
    input.type = 'text'
    input.maxLength = ASK_TEXT_MAX
    input.autocomplete = 'off'
    input.placeholder = words
    input.setAttribute('aria-label', words)
    const submit = (): void => {
      const value = input.value
      // A tab is a control character, which the daemon refuses.
      const said = value.replace(/\t/g, ' ').trim()
      if (said !== '') reply([{ choices: [], text: said }], () => { if (input.value === value) input.value = '' })
    }
    input.addEventListener('keydown', ev => {
      // The box's own keys stay out of it.
      ev.stopPropagation()
      if (ev.key !== 'Enter' || ev.isComposing) return
      ev.preventDefault()
      submit()
    })
    const go = el('button', 'ch-btn ch-pcard-changes-send', T.changesSend)
    go.type = 'button'
    go.addEventListener('click', submit)
    row.append(input, go)
    changes = { id, element: row, field: input }
    return changes
  }
  const writeField = (): void => {
    const value = field.value
    if (value !== '') press({ text: value }, () => { if (field.value === value) field.value = '' })
  }
  write.addEventListener('click', writeField)
  field.addEventListener('keydown', ev => {
    // The box's own keys stay out of it; Enter writes the text, and only that (the agent's Enter is a button).
    ev.stopPropagation()
    if (ev.key !== 'Enter' || ev.isComposing) return
    ev.preventDefault()
    writeField()
  })

  const button = (className: string, label: string, tip: string | undefined, run: () => void): HTMLButtonElement => {
    const b = el('button', `ch-btn ${className}`, label)
    b.type = 'button'
    if (tip) { b.title = tip; b.setAttribute('aria-label', tip) }
    b.addEventListener('click', run)
    return b
  }

  const paintHead = (kind: string, title: string): void => {
    const headSig = `${kind}\n${title}`
    if (head.dataset.sig === headSig) return
    head.dataset.sig = headSig
    head.replaceChildren(...(title === kind ? [] : [el('div', 'ch-pcard-kind', kind)]), el('div', 'ch-pcard-title', title))
    element.setAttribute('aria-label', kind)
  }
  /** Takes the form off screen; a focus that was in it goes to the card, never to another answer. */
  const dropForm = (): void => {
    if (!form?.element.parentElement) return
    const had = form.element.contains(document.activeElement)
    form.element.remove()
    if (had) element.focus({ preventScroll: true })
  }
  const paintAsk = (ask: NonNullable<PairCard['ask']>): void => {
    const active = document.activeElement
    const had = element.contains(active)
    paintHead(T.asks, T.asks)
    body.hidden = opts.hidden = type.hidden = true
    element.classList.remove('screen')
    opts.replaceChildren()
    buttons = new Map()
    sig = optsSig = ''
    rowsSig = marked = undefined
    if (form?.id !== ask.id) {
      dropForm()
      const talk = talkOf(ask.id)
      form = createAskForm(ask, { send: reply, held: () => now() - swappedAt < SWAPPED_MS, ...(talk ? { talk } : {}) })
    }
    element.insertBefore(form.element, note)
    if (had && !form.element.contains(active)) element.focus({ preventScroll: true })
  }

  const paint = (): void => {
    if (disposed) return
    const card = deps.card()
    const before = drawn
    drawn = card
    element.hidden = card === undefined
    if (!card) { refusal = undefined; drawnKey = undefined; sig = optsSig = ''; rowsSig = marked = undefined; buttons = new Map(); opts.replaceChildren(); dropForm(); return }
    const key = keyOf(card)
    if (refusal && refusal.id !== key) refusal = undefined
    note.textContent = refusal?.words ?? ''
    note.hidden = !refusal
    const ask = askOf(card)
    // The same questions under another screen id: nothing is drawn again, and no click is held back.
    if (ask && key === drawnKey) return
    const plan = planOf(card)
    const next = ask ? '' : JSON.stringify([card, deps.keys() !== undefined, plan !== undefined])
    if (!ask && next === sig) return
    // Keys walking one screen are the same question; anything else in another's place is not.
    const walked = !ask && drawnKey === before?.id && before?.view !== undefined && card.view !== undefined
    if (before && drawnKey !== key && !walked) swappedAt = now()
    drawnKey = key
    if (ask) return paintAsk(ask)
    sig = next
    dropForm()

    paintHead(card.kind, card.title || card.kind)
    const keys = card.view && deps.keys() ? keysOf(card.view) : undefined
    change.hidden = card.diff === undefined
    if (card.diff && changeOf !== card.id) change.replaceChildren(diffEl(card.diff))
    changeOf = card.diff ? card.id : undefined
    const words = card.options.length === 0 && !keys ? [bodyOf(card), T.there].filter(Boolean).join('\n\n') : bodyOf(card)
    // A plan is drawn whole, as markdown: its rows are its own, whatever the buttons say.
    const md = card.markdown && deps.markdown ? card.text ?? '' : undefined
    element.classList.toggle('plan', md !== undefined)
    text.classList.toggle('md', md !== undefined)
    let fresh = false
    if (md === undefined) text.textContent = words
    else if (md !== marked) { text.replaceChildren(deps.markdown!(md)); fresh = true }
    marked = md
    text.hidden = (md ?? words) === ''
    const shownRows = card.view?.rows.join('\n')
    rows.textContent = shownRows ?? ''
    rows.hidden = !card.view
    body.hidden = text.hidden && rows.hidden && change.hidden
    // The body opens at its top, so a tall screen would cut its last row (the one that names the keys): when the rows are new or
    // changed, the net goes to its end and a known panel to the row marked with ❯ (the end if none). Equal rows leave a hand-scrolled body alone.
    // Decided here, done as the last step: the keys, the field and the class change the height left for the body.
    let scrollTo: (() => void) | undefined
    if (fresh) scrollTo = () => { body.scrollTop = 0 }
    if (shownRows === undefined) rowsSig = undefined
    else if (shownRows !== rowsSig) {
      rowsSig = shownRows
      const at = card.net ? -1 : card.view!.rows.findIndex(r => MARK.test(r))
      const total = card.view!.rows.length
      scrollTo = () => { body.scrollTop = at < 0 ? body.scrollHeight : Math.max(0, (at / total) * body.scrollHeight - body.clientHeight / 2) }
    }
    type.hidden = !keys
    element.classList.toggle('screen', card.view !== undefined)

    // A list is drawn again for every question; the keys of a screen only when they change, so the one in focus keeps it.
    const listSig = JSON.stringify(keys ? ['keys', keys] : [card.id, card.options, plan?.id, plan?.changes, plan?.refuse])
    if (listSig !== optsSig) {
      optsSig = listSig
      const active = document.activeElement
      const had = [...buttons].find(([, b]) => b === active)?.[0]
      const writing = changes !== undefined && active === changes.field
      const made: Array<readonly [string, HTMLElement]> = keys
        ? keys.map(k => [JSON.stringify(k.input), button('ch-pcard-key', k.label, k.tip, () => press(k.input))] as const)
        : card.options.map(o => {
          if (plan && o.id === plan.changes) return [o.id, changesRow(plan.id, T.changes).element] as const
          const b = button('ch-pcard-opt', o.label, undefined, () => choose(o.id))
          b.dataset.choice = o.id
          return [o.id, b] as const
        })
      if (!keys && plan?.refuse) made.push(['', changesRow(plan.id, T.refuse).element])
      buttons = new Map(made)
      opts.classList.toggle('keys', keys !== undefined)
      opts.hidden = made.length === 0
      opts.replaceChildren(...buttons.values())
      if (had !== undefined) (((keys && buttons.get(had)) || element) as HTMLElement).focus({ preventScroll: true })
      // The same plan's field, drawn again, keeps who was writing in it; another's never gets her.
      if (writing) (plan && changes!.id === plan.id ? changes!.field : element).focus({ preventScroll: true })
    }
    scrollTo?.()
  }

  return { element, paint, dispose: () => { disposed = true } }
}
