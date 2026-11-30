// What one Regency pane would lose if it went away (app/renderer/pane-work.ts has the contract), but for what "Sistema" has
// (system-view.ts): the answers written in the decision cards, the draft of each channel that was in the centre, and what is
// given to the pane that takes its place. All of it is this instance's, in memory only: nothing here goes to the layout, to
// disk or to a log. The parts themselves, and what waits for its place, are the efforts' (effort-work.ts). Pure.
import { pendingOf, type PaneWork, type WorkPart } from '../../../app/renderer/pane-work.ts'
import { textLeft } from '../../channels/renderer/channel-work.ts'
import { ChannelSeat, type EffortWork, type Part, type WaitingRow, type WorkSection } from '../../efforts/renderer/effort-work.ts'

/** All that one pane gives to the one that takes its place: the sum's draft, and the channels it has drafts of. */
export class RegencyDraft {
  readonly channels: readonly string[]
  readonly sum: unknown

  constructor(channels: readonly string[], sum: unknown) {
    this.channels = channels
    this.sum = sum
  }
}

/** A part that waits for a place that is not there, as the pane shows it: it goes back by itself once the place is there. */
export const awayRow = (part: Part, discard: () => void): WaitingRow => ({ id: `away:${part.field}`, label: part.label, text: part.text, putBack: () => false, discard })

// ---------------------------------------------------------------- the decision cards

/** A decision (d1 exists in every effort) and the revision of its question. */
export interface AnswerPlace { effort: string; decision: string; rev: number | undefined }

/** A card's "Outra resposta", as drawn now. */
export interface AnswerField extends AnswerPlace { input: { value: string } }

interface Answer extends AnswerPlace { text: string }

const ANSWER = 'answer:'
const fieldOf = (p: AnswerPlace): string => `${ANSWER}${p.effort}:${p.decision}`
const written = ({ effort, decision, rev, input }: AnswerField): Answer => ({ effort, decision, rev, text: input.value })
const partsOf = (a: Answer): Part[] => (a.text.trim() === '' ? [] : [{ field: fieldOf(a), label: 'resposta não enviada', text: a.text, value: a }])

/**
 * "Outra resposta" of each decision card. What is typed lives in the card's field while there is one, and here while there is
 * none: "Esperam você" is folded, the decision has not come yet, or it is gone (then the pane shows it).
 */
export class AnswerDrafts implements WorkSection {
  private readonly away = new Map<string, Answer>()
  /** The answers on their way: what the field had then, and whether that is the answer (an option leaves the text out). */
  private readonly sending = new Map<string, { text: string; sent: boolean }>()
  /** The open decisions at the last painting, drawn or folded. */
  private open: ReadonlySet<string> = new Set()
  private readonly work: EffortWork
  private readonly fields: () => readonly AnswerField[]
  private readonly changed: () => void

  /** `fields`: the cards drawn now. `changed`: what `rows` says may be other now. */
  constructor(work: EffortWork, fields: () => readonly AnswerField[], changed: () => void) {
    this.work = work
    this.fields = fields
    this.changed = changed
  }

  /** The cards are drawn again by `paint`, with these decisions open: what is written in each stays with its decision. */
  repaint(open: readonly AnswerPlace[], paint: () => void): void {
    const here = new Set<string>()
    for (const f of this.fields()) {
      const key = fieldOf(f)
      here.add(key)
      if (f.input.value !== '') this.away.set(key, written(f))
    }
    paint()
    this.open = new Set(open.map(fieldOf))
    for (const f of this.fields()) {
      const key = fieldOf(f)
      const a = this.away.get(key)
      if (!a) continue
      this.away.delete(key)
      // A question edited while its card was on screen keeps the text, as always; one edited out of sight does not take it.
      if (here.has(key) || a.rev === f.rev) f.input.value = a.text
      else for (const p of partsOf(a)) this.work.keep(p)
    }
  }

  /** Sends an answer, one at a time for each decision; `sent`: it is the text of the field (else one of the options). */
  async send(place: AnswerPlace, sent: boolean, answer: () => Promise<boolean>): Promise<void> {
    const key = fieldOf(place)
    const field = (): AnswerField | undefined => this.fields().find(f => fieldOf(f) === key)
    if (this.sending.has(key)) return
    const text = field()?.input.value ?? ''
    this.sending.set(key, { text, sent })
    await this.work.run('answer', 'resposta sendo enviada', async () => {
      let ok = false
      try { ok = await answer() } catch { /* refused */ }
      this.sending.delete(key)
      if (this.work.ended) return
      // Taken: only what was written after it is left. Refused: all of it is, where it was.
      const now = field()
      const a = this.away.get(key)
      if (ok && now) now.input.value = textLeft(text, now.input.value, 0)
      if (ok && a) {
        const left = textLeft(text, a.text, 0)
        if (left === '') this.away.delete(key)
        else this.away.set(key, { ...a, text: left })
      }
      this.changed()
    })
  }

  /** What was written for a decision that is not there. */
  rows(): WaitingRow[] {
    return [...this.away].flatMap(([key, a]) => (this.open.has(key) || this.sending.has(key) ? [] : partsOf(a)))
      .map(part => awayRow(part, () => { this.away.delete(part.field); this.changed() }))
  }

  parts(): Part[] {
    return [...this.fields().map(written), ...this.away.values()].flatMap(a => {
      const s = this.sending.get(fieldOf(a))
      return partsOf(s?.sent ? { ...a, text: textLeft(s.text, a.text, 0) } : a)
    })
  }

  put(part: Part, byHand: boolean): boolean {
    if (!part.field.startsWith(ANSWER)) return false
    const a = part.value as Answer
    const key = fieldOf(a)
    if (this.sending.has(key)) return false
    const f = this.fields().find(x => fieldOf(x) === key)
    if (f) {
      if (f.input.value.trim() !== '' || (f.rev !== a.rev && !byHand)) return false
      f.input.value = a.text
      return true
    }
    if (byHand || (this.away.get(key)?.text.trim() ?? '') !== '') return false
    this.away.set(key, a)
    return true
  }
}

// ---------------------------------------------------------------- the centre

/** What a seat needs of a channel's view (extensions/channels/renderer/embed.ts). */
export interface CenterView {
  readonly channelId: string
  readonly work: PaneWork
  dispose(): void
}

/** `n` changes with the view, whose ids start over: no id ever says two different things. */
interface Seat { seat: ChannelSeat; n: number; view?: CenterView }

/**
 * The channels of the centre. One that leaves it with something written keeps it here, in memory, until it is back; one that
 * leaves it with an operation in progress keeps its very view, out of the page, until the operation ends (it may fail, and
 * the text is the view's). A channel with nothing of its own has no seat: what this holds is what the person wrote, with no
 * limit that would take any of it away.
 */
export class CenterSeats {
  private readonly seats = new Map<string, Seat>()
  private count = 0
  private readonly changed: () => void

  constructor(changed: () => void) { this.changed = changed }

  private seat(channelId: string): Seat {
    let s = this.seats.get(channelId)
    if (!s) this.seats.set(channelId, s = { seat: new ChannelSeat(channelId, () => { this.changed() }), n: ++this.count })
    return s
  }

  /** Seats for the drafts about to be given to them. */
  expect(channelIds: readonly string[]): void { for (const id of channelIds) this.seat(id) }

  /** The view came to the centre: it takes what waits for it. */
  attach(view: CenterView): void {
    const s = this.seat(view.channelId)
    s.n = ++this.count
    s.view = view
    s.seat.attach(view.work)
  }

  /** The view may go: nothing of it is in progress. True: what it has is here now, and it was disposed. */
  release(view: CenterView): boolean {
    const pending = pendingOf(view.work)
    if (pending === 'unknown' || pending.some(i => !i.movable)) return false
    const s = this.seat(view.channelId)
    delete s.view
    s.seat.detach()
    view.dispose()
    this.prune()
    return true
  }

  /** Drops the seats that hold nothing. */
  prune(): void {
    for (const [id, s] of this.seats) if (!s.view && s.seat.pending().length === 0) this.seats.delete(id)
  }

  /** The drafts with no place: their channel is not there (`exists`), or its view is and does not take them. */
  rows(exists: (channelId: string) => boolean): WaitingRow[] {
    return [...this.seats].flatMap(([id, s]) => (s.view || !exists(id) ? s.seat.rows() : []))
      .map(row => ({ ...row, discard: () => { row.discard(); this.prune() } }))
  }

  /** The channels with a seat. */
  ids(): string[] { return [...this.seats.keys()] }

  parts(): WorkPart[] {
    return [...this.seats].map(([id, s]) => ({
      key: `channel:${id}`,
      work: {
        pending: () => {
          const pending = s.seat.pending()
          return pending === 'unknown' ? pending : pending.map(i => ({ ...i, id: `${s.n}:${i.id}` }))
        },
        settle: () => s.seat.settle(),
        capture: () => s.seat.capture(),
        restore: draft => s.seat.restore(draft),
        leaving: () => s.seat.leaving(),
      },
    }))
  }
}
