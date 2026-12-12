// "One by one" in the list: what happens between the gestures of the person and the issue. The rules are one-rules.ts (pure); this holds
// the state of one pane (the pass, the issue open, the note at the foot) and does the three things that touch the outside:
//   - READS one issue (`peek`) when the person opens it, never the whole list: the summaries carry no request;
//   - ACTS for her through the daemon's `act` (the issues' own operation under her name): an answer goes at once (and has a real way back,
//     the question opened again); an approval or a return is HELD for 5 s with "Desfazer" before it is sent, because the issue cannot take
//     those back, and one timer at most exists, only while an act waits (cleared when sent, undone or disposed; a pane closed sends it);
//   - tells the pane to repaint, which draws only while the pane is in sight.
// It decides nothing about the issue's stage: only acts the person asked for, one by one. No polling, no timer of its own but the hold.
import type { IssueDocument } from '../../issues/schema.ts'
import {
  Hold, answerOf, askCount, asksOf, begin, endPass, nextOf, resolvedOne, skipOne, stopPass, undoneOne,
  type HoldTimers, type OneState, IDLE,
} from '../one-rules.ts'
import type { ActArgs } from './client.ts'
import type { AnswerView } from './answer-view.ts'

export interface FlowHost {
  client: { peek(issue: string): Promise<IssueDocument>; act(a: ActArgs): Promise<unknown> }
  /** The ids that wait for the person, in the list's order, each once. */
  waiting(): string[]
  /** Who directs an issue, by name. */
  ownerOf(id: string): string
  /** The row of this issue is made reachable (its group open, its row built). */
  reach(id: string): void
  /** The issue was seen (it is no longer "nova no fim"). */
  seen(id: string): void
  say(text: string): void
  /** The keyboard goes back into the panel's field (a request needs a word first). */
  focusAsk(): void
  /** Something the screen draws changed: the pane draws it if it is in sight. */
  changed(): void
  timers: HoldTimers
}

interface Open {
  issue: string
  doc: IssueDocument | undefined
  /** Requests already done here (answered, or held): not shown again. */
  handled: Set<string>
  /** How many requests the issue had when it opened. */
  total: number
  draft: string
  busy: boolean
  /** Opened by `R` on one row, outside the pass. */
  single: boolean
}

/** The note at the foot: what was done, and the way back while there is one. */
export interface FootNote { text: string; undo: (() => void) | undefined }

interface Held extends ActArgs { label: string; single: boolean }

const wordOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const quote = (t: string): string => `“${t.length > 60 ? `${t.slice(0, 59)}…` : t}”`

export class OneFlow {
  pass: OneState = IDLE
  cur: Open | undefined
  note: FootNote | undefined
  readonly #host: FlowHost
  readonly #hold: Hold<Held>
  /** The act held now, by its item (the note that offers "Desfazer" is this one's). */
  #heldNote: FootNote | undefined
  #gen = 0
  #disposed = false

  constructor(host: FlowHost) {
    this.#host = host
    this.#hold = new Hold<Held>((h) => { this.#send(h) }, host.timers)
  }

  /** An act waits for its 5 s (the tests read it: it is the only timer, and it is alive only now). */
  get holding(): boolean { return this.#hold.armed }

  // ---- what the pane draws --------------------------------------------------------------

  /** The panel to show under a row, if one is open. */
  view(): { issue: string; view: AnswerView } | undefined {
    const c = this.cur
    if (!c) return undefined
    const asks = c.doc ? asksOf(c.doc, c.handled) : []
    const { at, of } = askCount(c.total, asks.length)
    return { issue: c.issue, view: { issue: c.issue, ask: asks[0], at, of, owner: this.#host.ownerOf(c.issue), pass: !c.single && this.pass.on, draft: c.draft, busy: c.busy } }
  }

  setDraft(text: string): void { if (this.cur) this.cur.draft = text }

  // ---- opening --------------------------------------------------------------------------

  /** "Uma por uma" / "Voltar às puladas": the pass begins (or goes on from where it stopped) and the first one opens. */
  start(): void {
    this.pass = begin(this.pass, this.#host.waiting())
    this.#openNext()
  }

  /** `R` on one row: answers that issue alone, outside the pass. */
  openSingle(id: string): void { this.pass = stopPass(this.pass); this.#open(id, true) }

  #openNext(): void {
    const next = nextOf(this.pass, this.#host.waiting())
    if (next === undefined) { this.#gen++; this.cur = undefined; this.pass = endPass(this.pass); this.#host.changed(); return }
    this.#open(next, false)
  }

  #open(id: string, single: boolean): void {
    const gen = ++this.#gen
    const held = this.#hold.pending
    this.cur = { issue: id, doc: undefined, handled: new Set(held?.issue === id ? [held.item] : []), total: 0, draft: '', busy: false, single }
    this.#host.seen(id)
    this.#host.reach(id)
    this.#host.changed()
    this.#host.client.peek(id).then((doc) => {
      const c = this.cur
      if (gen !== this.#gen || !c || this.#disposed) return
      c.doc = doc
      c.total = asksOf(doc, c.handled).length
      if (c.total > 0) { this.#host.changed(); return }
      // Nothing waits in it any more (it was resolved elsewhere): the pass moves on, and says it was already so.
      if (single) { this.cur = undefined; this.#host.changed(); return }
      this.pass = resolvedOne(this.pass, id, 'já resolvida')
      this.#after()
    }, (e: unknown) => {
      if (gen !== this.#gen || this.#disposed) return
      this.#host.say(wordOf(e))
      this.cur = undefined
      this.pass = stopPass(this.pass)
      this.#host.changed()
    })
  }

  /** The issue in front is done with: the next opens by itself while the pass is on. */
  #after(): void {
    if (this.pass.on) { this.#openNext(); return }
    this.cur = undefined
    this.#host.changed()
  }

  // ---- the person's acts ----------------------------------------------------------------

  /** "Responder", "Seguir a sugestão", "Aprovar": what is typed in the field is passed in. */
  take(typed: string): void {
    const c = this.cur
    if (!c || !c.doc || c.busy) return
    const a = asksOf(c.doc, c.handled)[0]
    if (!a) return
    if (a.kind === 'q') {
      const say = answerOf(typed, a.suggestion)
      if (say === undefined) { this.#host.focusAsk(); return }
      void this.#answer(c, a.id, a.text, say)
    } else this.#holdAct(c, { issue: c.issue, do: 'approve', item: a.id, label: `Aprovada: ${quote(a.text)}`, single: c.single }, `Aprovada: ${quote(a.text)}`)
  }

  /** "Devolver": it needs a word of what is missing; without it the field takes the focus. */
  giveBack(typed: string): void {
    const c = this.cur
    if (!c || !c.doc || c.busy) return
    const a = asksOf(c.doc, c.handled)[0]
    if (!a || a.kind !== 'd') return
    const note = typed.trim()
    if (note === '') { this.#host.focusAsk(); return }
    this.#holdAct(c, { issue: c.issue, do: 'return', item: a.id, text: note, label: `Devolvida: ${quote(a.text)}`, single: c.single }, `Devolvida: ${quote(a.text)}`)
  }

  async #answer(c: Open, item: string, question: string, say: string): Promise<void> {
    c.busy = true
    this.#host.changed()
    try {
      await this.#host.client.act({ issue: c.issue, do: 'answer', item, text: say })
    } catch (e) {
      c.busy = false
      this.#host.say(wordOf(e))
      if (this.cur === c) this.#open(c.issue, c.single)
      return
    }
    if (this.#disposed) return
    c.busy = false
    c.handled.add(item)
    c.draft = ''
    this.note = { text: `Respondida: ${quote(say)}`, undo: () => { void this.#unanswer(c.issue, item, c.single, question) } }
    this.#heldNote = undefined
    this.#went(c, 'respondida')
  }

  #holdAct(c: Open, h: Held, text: string): void {
    c.handled.add(h.item)
    c.draft = ''
    const note: FootNote = { text: `${text}. Vai para a issue em 5 s.`, undo: () => { this.#undoHeld(h) } }
    this.#hold.start(h)
    this.note = note
    this.#heldNote = note
    this.#went(c, h.do === 'approve' ? 'aprovada' : 'devolvida')
  }

  /** One request is done: more requests of the same issue show next; else the issue counts as resolved and the pass goes on. */
  #went(c: Open, how: string): void {
    if (this.cur === c && c.doc && asksOf(c.doc, c.handled).length > 0) { this.#host.changed(); return }
    if (c.single) { if (this.cur === c) this.cur = undefined; this.#host.changed(); return }
    this.pass = resolvedOne(this.pass, c.issue, how)
    if (this.cur === c) this.#after(); else this.#host.changed()
  }

  /** The held act is sent (the 5 s passed, a new one took its place, or the pane closed): from now on the note says it cannot be undone. */
  #send(h: Held): void {
    if (this.#heldNote && this.note === this.#heldNote) {
      this.note = { text: `${h.label}. Já foi para a issue; não dá para desfazer.`, undo: undefined }
      if (!this.#disposed) this.#host.changed()
    }
    this.#heldNote = undefined
    this.#host.client.act({ issue: h.issue, do: h.do, item: h.item, ...(h.text ? { text: h.text } : {}) }).catch((e: unknown) => {
      this.#host.say(`Não consegui: ${wordOf(e)}`)
      if (this.#disposed) return
      this.pass = { ...this.pass, done: this.pass.done.filter((x) => x !== h.issue) }
      this.#host.changed()
    })
  }

  #undoHeld(h: Held): void {
    if (!this.#hold.undo()) return
    this.note = undefined
    this.#heldNote = undefined
    this.#back(h.issue, h.item, h.single)
  }

  async #unanswer(issue: string, item: string, single: boolean, question: string): Promise<void> {
    try {
      await this.#host.client.act({ issue, do: 'unanswer', item })
    } catch (e) {
      this.#host.say(`Não consegui desfazer: ${wordOf(e)}`)
      return
    }
    if (this.#disposed) return
    this.note = undefined
    this.#host.say(`A pergunta ${quote(question)} voltou a ficar aberta`)
    this.#back(issue, item, single)
  }

  /** The way back of the last one: it opens again, with the count. */
  #back(issue: string, item: string, single: boolean): void {
    const c = this.cur
    if (c?.issue === issue && c.doc) { c.handled.delete(item); c.busy = false; this.#host.changed(); return }
    if (!single) this.pass = undoneOne(this.pass, issue)
    this.#open(issue, single)
  }

  /** The note's "Desfazer" (or Ctrl+Z): true when there was a way back. */
  undo(): boolean {
    const u = this.note?.undo
    if (!u) return false
    u()
    return true
  }

  dismissNote(): void { this.note = undefined; this.#heldNote = undefined }

  // ---- leaving ---------------------------------------------------------------------------

  /** "Pular": left for later, marked as seen; the next opens. */
  skip(): void {
    const c = this.cur
    if (!c || c.single) return
    this.pass = skipOne(this.pass, c.issue)
    this.#host.seen(c.issue)
    this.#openNext()
  }

  /** Esc, "Parar", "Fechar": stops where it is; starting again goes on from there. Whatever is held keeps its time. */
  stop(): void {
    this.#gen++
    this.cur = undefined
    this.pass = stopPass(this.pass)
    this.#host.changed()
  }

  /** The line's "Dispensar" at the end: the pass is forgotten. */
  forget(): void { this.pass = IDLE; this.#host.changed() }

  /** The pane closed: what is held is SENT (not lost), and nothing stays alive. */
  dispose(): void {
    this.#disposed = true
    this.#gen++
    this.cur = undefined
    this.#hold.dispose()
  }
}
