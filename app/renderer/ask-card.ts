// The card in the corner where an agent (or the tether itself) tells or asks the person something: one card, never a
// stack; several open make a carousel ‹ n/m › (app/shared/ask-rules.ts has the order, the clock and the outcomes). A notice
// carries its time as a ring and goes away on its own; a question waits, with its options, its buttons and "Recusar".
// "Ampliar" opens the same item in a box with its details and the advanced options that exist only there; "Reduzir"
// brings the card back. Only that box also takes the person's own text: a quiet line under the options that turns into a
// textarea on a click (`replied`). Styles in ask-card.css. It costs nothing at rest: no element and no timer while nothing is open,
// and one timer only while a card is in view and has a number that changes.
import { identityView, type IdentityInput } from './agent-identity.ts'
import { hueOf } from './agent-hue.ts'
import { icon } from './icons.ts'
import { isBeingId } from '../../src/being-id.ts'
import { deadlineText } from './pane-request-rules.ts'
import { createSelect } from './select-button.ts'
import {
  addItem, ASK_REPLY_MAX, canExpand, carouselLabel, emptyAskState, initialOption, isRunning, optionAnswers, outcomeOf, removeItem, replyTextOf, spentFraction,
  stepCarousel, tick, visibleEntry, visibleIndex,
  type AskAnswer, type AskEntry, type AskField, type AskItem, type AskOutcomeKind, type AskState, type AskValues,
} from '../shared/ask-rules.ts'

export interface AskHandle {
  /** Takes the item away without an outcome; a no-op once it is gone. */
  dismiss(): void
}

export interface AskCarousel {
  /** `front`: into view at once, over the card there, which comes back after; it waits its turn while the person writes in that one. */
  add(item: AskItem, o?: { front?: boolean }): AskHandle
  remove(id: string): void
  /** Every outcome the person (or the clock) gives an item. */
  onOutcome(listener: (answer: AskAnswer) => void): { dispose(): void }
  /** A click on the agent's identity opens its pane: the caller says how. Without it the identity is not a button. */
  setOpenAgent(open: ((slotId: string) => void) | undefined): void
  /**
   * How the title, the text and the details are read: the app's `ui.links.linkify` (links, and the extensions' bits such as the
   * quote of `issue#12`), so a card says a link the way a channel does and a click opens it. Without it the text stays plain.
   */
  setLinkify(linkify: ((text: string) => Node) | undefined): void
  /** What a test reads: the item in view, its position and the open ids. */
  snapshot(): { visible: AskItem | undefined; label: string | undefined; ids: string[] }
}

/** What the person picked on an item still open (its option, its advanced values) and wrote to its agent (`writing`: the box is open). */
interface Pick { optionId: string | undefined; values: AskValues; writing: boolean; text: string }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const button = (className: string, text: string, title?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  if (title) { b.title = title; b.setAttribute('aria-label', title) }
  return b
}

const ageText = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`
}

export function createAskCarousel(): AskCarousel {
  let state: AskState = emptyAskState()
  const picks = new Map<string, Pick>()
  const arrived = new Map<string, number>()
  /** The items added with `front`: their card stands over an open drawer of the phone (narrow.css), which hides the others. */
  const fronts = new Set<string>()
  const listeners = new Set<(answer: AskAnswer) => void>()
  let openAgent: ((slotId: string) => void) | undefined
  let linkify: ((text: string) => Node) | undefined
  /** An element of the card whose text may carry links. */
  const prose = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] => {
    const e = el(tag, className)
    if (linkify) e.append(linkify(text))
    else e.textContent = text
    return e
  }
  let expanded = false
  let hover = false
  let focus = false
  /** When the time of the card in view started running (performance.now); undefined while it does not run. */
  let runningSince: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let host: HTMLElement | undefined
  /** The parts of the card in view that the clock repaints without redrawing the card. */
  let clock: { ring?: HTMLElement; left?: HTMLElement; age?: HTMLElement; until?: HTMLElement } = {}

  const held = (): boolean => expanded || hover || focus

  const emit = (answer: AskAnswer): void => { for (const l of [...listeners]) l(answer) }

  const forget = (id: string): void => { picks.delete(id); arrived.delete(id); fronts.delete(id) }

  /** The box closes when what came into view has nothing to expand. */
  const keepExpanded = (): void => { const v = visibleEntry(state); if (!v || !canExpand(v.item)) expanded = false }

  /** Banks the time that ran since the last mark; a notice that ran out leaves with `expired`. */
  const advance = (): void => {
    if (runningSince === undefined) return
    const now = performance.now()
    const r = tick(state, now - runningSince, held())
    runningSince = undefined
    state = r.state
    for (const id of r.expired) { forget(id); emit({ id, outcome: 'expired' }) }
    if (r.expired.length) keepExpanded()
  }

  /** Starts the clock again for what is in view now, and the one timer that repaints and expires it. */
  const arm = (): void => {
    clearTimeout(timer)
    timer = undefined
    const v = visibleEntry(state)
    if (!v) return
    if (isRunning(state, held())) {
      runningSince = performance.now()
      timer = setTimeout(onTimer, Math.max(16, Math.min(1000, v.leftMs ?? 1000)))
    } else if (v.item.until !== undefined) {
      timer = setTimeout(onTimer, 1000)
    } else if (v.item.kind === 'question') {
      const age = performance.now() - (arrived.get(v.item.id) ?? performance.now())
      timer = setTimeout(onTimer, age < 60_000 ? 1000 - (age % 1000) : 60_000 - (age % 60_000))
    }
  }

  const onTimer = (): void => {
    const before = state.visibleId
    advance()
    if (state.visibleId !== before) render()
    else paintClock()
    arm()
  }

  /** Every change goes through here: bank the time, change, draw, start the clock again. */
  const change = (fn: () => void): void => {
    advance()
    fn()
    keepExpanded()
    render()
    arm()
  }

  const pickOf = (item: AskItem): Pick => {
    let p = picks.get(item.id)
    if (!p) {
      p = { optionId: initialOption(item), values: {}, writing: false, text: '' }
      for (const f of item.advanced?.options ?? []) p.values[f.id] = f.value
      picks.set(item.id, p)
    }
    return p
  }

  /** The person is writing in the card in view: a field has the focus, or holds something not sent. */
  const writing = (): boolean => {
    const v = visibleEntry(state)
    if (!v) return false
    const at = document.activeElement
    if (host && at && host.contains(at) && at.matches('input, textarea')) return true
    const p = picks.get(v.item.id)
    return !!p && (p.text !== '' || (v.item.advanced?.options ?? []).some(f => p.values[f.id] !== f.value))
  }

  const finish = (item: AskItem, outcome: AskOutcomeKind, actionId?: string, optionId?: string): void => {
    const p = pickOf(item)
    const answer = outcomeOf(item, outcome, { actionId, optionId: optionId ?? p.optionId, values: p.values, text: p.text })
    if (!answer) return
    if (item.mirror) { emit(answer); return }
    change(() => { state = removeItem(state, item.id); forget(item.id) })
    emit(answer)
  }

  // ------------------------------------------------------------ drawing

  const ensureHost = (): HTMLElement => {
    if (host) return host
    const h = el('div', 'ask-host')
    // Buttons never take focus from where the person is typing; the fields of the expanded box do.
    h.addEventListener('mousedown', e => { if (!(e.target as Element).closest('input, textarea')) e.preventDefault() })
    h.addEventListener('pointerover', e => setHover(!!(e.target as Element).closest('.ask-card, .ask-dlg')))
    h.addEventListener('pointerleave', () => setHover(false))
    h.addEventListener('focusin', () => setFocus(true))
    h.addEventListener('focusout', e => { if (!h.contains(e.relatedTarget as Node | null)) setFocus(false) })
    h.addEventListener('keydown', e => { if (e.key === 'Escape' && expanded) { e.stopPropagation(); change(() => { expanded = false }) } })
    host = h
    return h
  }

  const setHover = (on: boolean): void => { if (on !== hover) { advance(); hover = on; arm() } }
  const setFocus = (on: boolean): void => { if (on !== focus) { advance(); focus = on; arm() } }

  const who = (item: AskItem): HTMLElement => {
    const agent = item.agent
    if (!agent) {
      const s = el('span', 'ask-who ask-tether')
      s.append(icon('link', 'ask-seal'), el('span', 'ask-who-name', 'tether'))
      return s
    }
    // The wire names the emblem's hue as a string; an unknown one only draws without its colour.
    const view = identityView(agent.identity as IdentityInput)
    // A being has no pane to open.
    if (!openAgent || isBeingId(agent.slotId)) { const s = el('span', 'ask-who'); s.append(view); return s }
    const b = button('ask-who', '', `Abrir o painel de ${agent.identity.name}`)
    b.append(view)
    b.addEventListener('click', () => openAgent?.(agent.slotId))
    return b
  }

  const timerView = (entry: AskEntry): HTMLElement => {
    if (entry.item.until !== undefined) {
      clock.until = el('span', 'ask-tm', deadlineText(entry.item.until, Date.now()))
      return clock.until
    }
    if (entry.item.kind === 'question') {
      const t = el('span', 'ask-tm ask-tm-wait', 'sem prazo · ')
      t.title = 'Pergunta não expira'
      clock.age = el('span', '', ageText(performance.now() - (arrived.get(entry.item.id) ?? performance.now())))
      t.append(clock.age)
      return t
    }
    if (entry.ttlMs === null) {
      const t = el('span', 'ask-tm ask-tm-never', 'não expira')
      t.title = 'Este aviso não expira'
      return t
    }
    const t = el('span', 'ask-tm')
    t.title = `Some em ${Math.round(entry.ttlMs / 1000)} s; o tempo para com o ponteiro em cima`
    clock.ring = el('span', 'ask-ring')
    clock.left = el('span', '')
    t.append(clock.ring, clock.left, document.createTextNode(' s'))
    return t
  }

  const paintClock = (): void => {
    const v = visibleEntry(state)
    if (!v) return
    if (clock.ring && v.leftMs !== null) {
      const left = v.leftMs - (runningSince === undefined ? 0 : performance.now() - runningSince)
      clock.ring.style.setProperty('--p', String(spentFraction({ ...v, leftMs: Math.max(0, left) })))
      if (clock.left) clock.left.textContent = String(Math.max(0, Math.ceil(left / 1000)))
    }
    if (clock.until && v.item.until !== undefined) clock.until.textContent = deadlineText(v.item.until, Date.now())
    if (clock.age) clock.age.textContent = ageText(performance.now() - (arrived.get(v.item.id) ?? performance.now()))
  }

  const head = (entry: AskEntry, big: boolean): HTMLElement => {
    const h = el('div', 'ask-h')
    h.append(who(entry.item), el('span', 'ask-sp'), timerView(entry))
    const label = carouselLabel(state)
    if (label) {
      const i = visibleIndex(state)
      const nav = el('span', 'ask-nav')
      const prev = button('ask-ib ask-prev', '‹', 'Anterior')
      const next = button('ask-ib ask-next', '›', 'Próximo')
      prev.disabled = i <= 0
      next.disabled = i >= state.entries.length - 1
      prev.addEventListener('click', () => change(() => { state = stepCarousel(state, -1) }))
      next.addEventListener('click', () => change(() => { state = stepCarousel(state, 1) }))
      nav.append(prev, el('span', 'ask-count', label), next)
      h.append(nav)
    }
    if (big) {
      const reduce = button('ask-ib ask-reduce', '', 'Reduzir')
      reduce.append(icon('arrows-in-simple'))
      reduce.addEventListener('click', () => change(() => { expanded = false }))
      h.append(reduce)
    }
    if (entry.item.kind === 'notice') {
      const close = button('ask-ib ask-close', '×', 'Dispensar')
      close.addEventListener('click', () => finish(entry.item, 'dismissed'))
      h.append(close)
    }
    return h
  }

  const optionsView = (item: AskItem): HTMLElement | undefined => {
    if (!item.options?.length) return undefined
    const p = pickOf(item)
    const direct = optionAnswers(item)
    const box = el('div', 'ask-opts')
    box.setAttribute('role', direct ? 'group' : 'radiogroup')
    for (const o of item.options) {
      const b = button('ask-opt', o.label)
      b.dataset['option'] = o.id
      if (!direct) { b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(p.optionId === o.id)) }
      b.addEventListener('click', () => {
        if (direct) finish(item, 'answered', undefined, o.id)
        else change(() => { p.optionId = o.id })
      })
      box.append(b)
    }
    return box
  }

  const fieldView = (item: AskItem, f: AskField): HTMLElement => {
    const p = pickOf(item)
    const row = el('label', 'ask-f')
    if (f.type === 'check') {
      const input = el('input', '')
      input.type = 'checkbox'
      input.checked = p.values[f.id] === true
      input.addEventListener('change', () => { p.values[f.id] = input.checked })
      row.append(input, document.createTextNode(` ${f.label}`))
      return row
    }
    row.append(document.createTextNode(`${f.label} `))
    if (f.type === 'select') {
      const sel = createSelect({
        label: f.label,
        value: String(p.values[f.id] ?? ''),
        rows: f.choices.map(c => ({ value: c.id, label: c.label })),
        onChange: v => { p.values[f.id] = v },
      })
      row.append(sel.element)
    } else {
      const input = el('input', '')
      input.type = 'text'
      input.value = String(p.values[f.id] ?? '')
      input.placeholder = f.placeholder ?? 'vai junto com a resposta ou a recusa'
      input.addEventListener('input', () => { p.values[f.id] = input.value })
      row.append(input)
    }
    return row
  }

  /** The person's own words to the agent: a line until she clicks it, then the box. Leaving by Esc keeps the draft; "Cancelar" drops it. */
  const replyView = (item: AskItem): HTMLElement => {
    const p = pickOf(item)
    if (!p.writing) {
      const line = button('ask-say', '✎ Responder com outra coisa…')
      line.addEventListener('click', () => {
        change(() => { p.writing = true })
        host?.querySelector<HTMLTextAreaElement>('.ask-reply textarea')?.focus()
      })
      return line
    }
    const box = el('div', 'ask-reply')
    const input = el('textarea', '')
    input.placeholder = 'Escreva ao agente…'
    input.setAttribute('aria-label', 'Escreva ao agente')
    input.maxLength = ASK_REPLY_MAX
    input.value = p.text
    const cancel = button('ask-action ask-reply-cancel', 'Cancelar')
    const send = button('ask-action ask-pri ask-reply-send', 'Enviar ao agente')
    const paint = (): void => { send.disabled = replyTextOf(p.text) === undefined }
    const back = (): void => {
      change(() => { p.writing = false })
      host?.querySelector<HTMLElement>('.ask-say')?.focus()
    }
    input.addEventListener('input', () => { p.text = input.value; paint() })
    input.addEventListener('keydown', e => {
      if (e.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back() }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); finish(item, 'replied') }
    })
    cancel.addEventListener('click', () => { p.text = ''; back() })
    send.addEventListener('click', () => finish(item, 'replied'))
    paint()
    const bar = el('div', 'ask-reply-bar')
    bar.append(el('span', 'ask-reply-hint', 'Enter envia · Esc volta à linha'), cancel, send)
    box.append(input, bar)
    return box
  }

  const card = (entry: AskEntry): HTMLElement => {
    const { item } = entry
    const c = el('div', `ask-card ask-${item.kind}`)
    c.dataset['id'] = item.id
    if (item.kind === 'notice') { c.setAttribute('role', 'status'); c.setAttribute('aria-live', 'polite') }
    else { c.setAttribute('role', 'alertdialog'); c.setAttribute('aria-label', item.title) }
    c.append(head(entry, false))
    const t = el('div', 'ask-title')
    if (item.kind === 'notice' && item.agent) t.append(el('span', 'ask-kind', 'aviso · '))
    t.append(prose('span', 'ask-text', item.title))
    c.append(t)
    if (item.body) c.append(prose('div', 'ask-body', item.body))
    const opts = optionsView(item)
    if (opts) c.append(opts)
    const bar = el('div', 'ask-b')
    for (const a of item.actions ?? []) {
      const b = button(`ask-action${a.primary ? ' ask-pri' : ''}`, a.label)
      b.dataset['action'] = a.id
      b.addEventListener('click', () => finish(item, 'answered', a.id))
      bar.append(b)
    }
    if (item.kind === 'question' && !item.mirror) {
      const no = button('ask-action ask-decline', 'Recusar')
      no.addEventListener('click', () => finish(item, 'declined'))
      bar.append(no)
    }
    if (canExpand(item)) {
      const more = button('ask-more', 'Ampliar')
      more.addEventListener('click', () => change(() => { expanded = true; pickOf(item).writing = false }))
      bar.append(more)
    }
    if (bar.childElementCount) c.append(bar)
    return c
  }

  const dialog = (entry: AskEntry): HTMLElement => {
    const { item } = entry
    const scrim = el('div', 'ask-scrim')
    const d = el('div', 'ask-dlg')
    d.dataset['id'] = item.id
    d.setAttribute('role', 'dialog')
    d.setAttribute('aria-label', item.title)
    d.append(head(entry, true), prose('h4', 'ask-dlg-title', item.title))
    if (item.body) d.append(prose('div', 'ask-body', item.body))
    if (item.advanced?.details) d.append(prose('div', 'ask-det', item.advanced.details))
    const opts = optionsView(item)
    if (opts) d.append(el('div', 'ask-sec', 'Opções'), opts)
    if (item.advanced?.options?.length) {
      const adv = el('div', 'ask-adv')
      for (const f of item.advanced.options) adv.append(fieldView(item, f))
      d.append(el('div', 'ask-sec', 'Opções avançadas (só aqui)'), adv)
    }
    for (const a of item.actions ?? []) {
      const b = button(`ask-ch${a.primary ? ' ask-pri' : ''}`, '')
      b.dataset['action'] = a.id
      b.append(el('b', '', a.label))
      if (a.hint) b.append(el('span', '', a.hint))
      b.addEventListener('click', () => finish(item, 'answered', a.id))
      d.append(b)
    }
    if (item.kind === 'question') {
      const no = button('ask-ch ask-decline', '')
      no.append(el('b', '', 'Recusar'), el('span', '', 'Nada acontece; o agente recebe a recusa.'))
      no.addEventListener('click', () => finish(item, 'declined'))
      d.append(no, replyView(item))
    }
    scrim.append(d)
    return scrim
  }

  const render = (): void => {
    clock = {}
    const v = visibleEntry(state)
    if (!v) { host?.remove(); hover = false; focus = false; return }
    const h = ensureHost()
    const hadFocus = h.contains(document.activeElement)
    // Another item arriving redraws the card: who is writing to the agent keeps the focus and the caret.
    const typing = document.activeElement?.matches('.ask-reply textarea') ? document.activeElement as HTMLTextAreaElement : undefined
    const typingIn = typing?.closest<HTMLElement>('.ask-dlg')?.dataset['id']
    const caret = typing ? [typing.selectionStart, typing.selectionEnd] as const : undefined
    const box = expanded ? dialog(v) : card(v)
    const agent = v.item.agent
    box.style.setProperty('--ask-hue', agent ? String(agent.identity.hue ?? hueOf(agent.identity.seed)) : '')
    if (!agent) box.classList.add('ask-own')
    if (fronts.has(v.item.id)) box.classList.add('ask-front')
    h.replaceChildren(box)
    if (!h.isConnected) document.body.append(h)
    paintClock()
    if (caret && typingIn === v.item.id) {
      const again = box.querySelector<HTMLTextAreaElement>('.ask-reply textarea')
      again?.focus()
      again?.setSelectionRange(caret[0], caret[1])
    }
    if (hadFocus && !h.contains(document.activeElement)) setFocus(false)
  }

  const api: AskCarousel = {
    add(item, o) {
      change(() => {
        if (!arrived.has(item.id)) arrived.set(item.id, performance.now())
        picks.delete(item.id)
        if (o?.front) fronts.add(item.id)
        state = addItem(state, item, { front: o?.front === true && !writing() })
      })
      return { dismiss: () => api.remove(item.id) }
    },
    remove(id) {
      if (!state.entries.some(e => e.item.id === id)) return
      change(() => { state = removeItem(state, id); forget(id) })
    },
    onOutcome(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    setOpenAgent(open) {
      openAgent = open
      if (visibleEntry(state)?.item.agent) change(() => {})
    },
    setLinkify(next) {
      linkify = next
      if (visibleEntry(state)) change(() => {})
    },
    snapshot() {
      return { visible: visibleEntry(state)?.item, label: carouselLabel(state), ids: state.entries.map(e => e.item.id) }
    },
  }
  return api
}

let shared: AskCarousel | undefined

/** The window's one carousel (the toast and, later, the agents' notices and questions all go to it). */
export function askCarousel(): AskCarousel {
  return (shared ??= createAskCarousel())
}
