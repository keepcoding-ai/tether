// A Soul conversation as the chat shows it: takes what a SoulChat delivers (chat.ts: `attached`, then the events) and the stored
// messages, and gives lines and a card. No network, no clock, no screen: the same inputs give the same lines.
//
// How it is fed:
//   attached(a)   on every attach. When it leaves `needsHistory` true (the first one, or one that missed events), the caller reads
//                 the newest page of `session/messages` and gives it to `history`; until then the events wait here.
//   history(p)    the newest page: REPLACES what was shown (another `epoch`), followed by what happened while it was being read.
//   older(p)      the page before, read with the `cursor` of the last one: goes before what is shown.
//   event(e)      each event of the session.
//   said(text)    what the person sent, once the server accepted it: the server does not send it back.
//
// A line that comes again under the same `pos` and `id` replaces the one before (text that grew, a call that answered). A line
// carries its WHOLE text each time, and a reply comes in many small deltas: who sends the lines on should group them.
//
// A stored message has as `id` the `uuid` of its live event, which is how what is in both is told once.
import { isRecord, str } from '../../../src/agents/direct-log-parse.ts'
import type { SoulEventEnvelope } from './channel.ts'
import type { SoulAttached } from './chat.ts'
import { soulCardOf, type SoulCard } from './chat-card.ts'
import { answeredOf, callLine, endOf, failureLine, saidLines, settled, storedLines, type Answered, type LooseLine, type SoulLine, type SoulToolState } from './chat-lines.ts'

export interface SoulChange {
  lines: SoulLine[]
  /** Present when it changed. */
  card?: SoulCard
}

export interface SoulPage {
  events: SoulLine[]
  /** For the next older page; null at the start of the conversation. */
  cursor: string | null
  /** The history could not be read. */
  degraded: boolean
  epoch: string
}

/** Room below for the older pages, which are placed before what is already there. */
const FIRST_POS = 2 ** 40
/** The person's words sent this long before a stored message may be that message (both clocks are this machine's). */
const SAME_SAID_MS = 2000

interface Said { text: string; at: string; accepted: string }
/** A block of text being written; `done` once it came whole. */
interface Block { text: string; line?: SoulLine; done: boolean }

export class SoulTranscript {
  private readonly name: string
  private top = FIRST_POS
  private low = FIRST_POS
  private reads = 0
  private session = ''
  private cursorNow: string | null = null
  /** What waits for the history; undefined when nothing has to. */
  private waiting: ({ event: Record<string, unknown>; at?: string } | { said: Said })[] | undefined = []
  private started = false
  private cardNow: SoulCard = { state: 'idle' }
  private out = new Map<number, SoulLine>()
  private stored = new Set<string>()
  private orphans = new Map<string, Answered>()
  private readonly calls = new Map<string, SoulLine>()
  private readonly refused = new Set<string>()
  /** The person's words shown and not yet heard back; an engine that echoes them must not show them twice. */
  private unheard: string[] = []
  private saidCount = 0

  // The turn in course.
  private blocks = new Map<number, Block>()
  /** Lines of an answer cut before its end: the attempt that follows writes over them. */
  private spare: SoulLine[] = []
  private lastSpeech: SoulLine | undefined
  /** The newest speech of the history: what a block already whole in it gives way to. */
  private storedSpeech: SoulLine | undefined
  private failure: { id: string; text: string } | undefined
  /** The end of this turn was already said. */
  private ended = false

  /** `name`: goes into every epoch, for those of two transcripts of one conversation to differ. */
  constructor(name = '') { this.name = name }

  get needsHistory(): boolean { return this.waiting !== undefined }
  get cursor(): string | null { return this.cursorNow }
  get card(): SoulCard { return this.cardNow }
  /** A turn runs (it may be waiting for the person: see `card`). */
  get busy(): boolean { return this.cardNow.state !== 'idle' }

  attached(a: SoulAttached): SoulChange {
    if (!this.started || a.missed || a.sessionId !== this.session) this.waiting = []
    this.started = true
    this.session = a.sessionId
    const snapshot = isRecord(a.snapshot) ? a.snapshot : {}
    return this.change(() => this.setStatus(snapshot.status))
  }

  /** The page will be read again (the view was lost): from here until `history`, the events wait. */
  reread(): void { this.waiting ??= [] }

  /** `page`: the result of `session/messages`; undefined when it could not be read (the conversation goes on from here). */
  history(page: unknown): SoulPage {
    const queued = this.waiting ?? []
    this.waiting = undefined
    this.reads++
    this.top = this.low = FIRST_POS
    this.out = new Map()
    this.calls.clear()
    this.orphans.clear()
    this.unheard = []
    this.newTurn()
    const items = itemsOf(page)
    const read = storedLines(items ?? [], new Map(), this.busy ? 'running' : 'over')
    this.orphans = read.orphans
    this.stored = new Set(read.ids)
    for (const l of read.lines) {
      const line = this.add(l)
      if (line.tool?.state === 'running') this.calls.set(line.id, line)
      if (line.kind === 'agent') this.lastSpeech = line
      else if (line.kind === 'me') this.lastSpeech = undefined
    }
    this.storedSpeech = this.lastSpeech
    const isStored = (s: Said): boolean => read.lines.some((l) => l.kind === 'me' && l.text.startsWith(s.text.trim()) && Date.parse(l.at ?? '') >= Date.parse(s.at) - SAME_SAID_MS)
    for (const q of queued) {
      if ('event' in q) this.take(q.event, q.at)
      else if (!isStored(q.said)) this.say(q.said)
    }
    this.dropStoredBlocks(read.lines)
    this.cursorNow = cursorOf(page)
    return { events: this.flush(), cursor: this.cursorNow, degraded: items === undefined, epoch: this.epoch }
  }

  older(page: unknown): SoulPage {
    const items = itemsOf(page)
    if (items === undefined) return { events: [], cursor: this.cursorNow, degraded: true, epoch: this.epoch }
    const read = storedLines(items, this.orphans, 'middle')
    for (const [id, answer] of read.orphans) this.orphans.set(id, answer)
    this.low -= read.lines.length
    this.cursorNow = cursorOf(page)
    return { events: read.lines.map((l, i) => ({ ...l, pos: this.low + i })), cursor: this.cursorNow, degraded: false, epoch: this.epoch }
  }

  /** `receivedAt` (ISO): the time of what comes with none, as the agent's words and its calls. */
  event(e: SoulEventEnvelope, receivedAt?: string): SoulChange {
    const ev = e.event
    if (!isRecord(ev)) return { lines: [] }
    return this.change(() => {
      if (ev.type === 'status_changed') this.setStatus(ev.snapshot) // what is asked now does not wait for the history
      else if (this.waiting) this.waiting.push({ event: ev, ...(receivedAt ? { at: receivedAt } : {}) })
      else this.take(ev, receivedAt)
    })
  }

  /** `accepted`: the receipt's word (`started`, or `steered`/`queued` when it joined the turn in course). `at`: ISO time. */
  said(text: string, accepted: string, at: string): SoulChange {
    return this.change(() => {
      const said = { text, accepted, at }
      if (this.waiting) this.waiting.push({ said })
      else this.say(said)
    })
  }

  /** The person said no to this call: its answer, a failure for the server, is told as her refusal. */
  denied(callId: string): void { this.refused.add(callId) }

  // ---- events ----

  private take(ev: Record<string, unknown>, receivedAt: string | undefined): void {
    const at = str(ev.at) ?? receivedAt
    switch (ev.type) {
      case 'turn_attempt': return this.newTurn()
      case 'turn_end': return this.endTurn(str(ev.turnId) ?? '', str(ev.outcome), ev.failure, at)
      case 'notice': case 'line': {
        const text = str(ev.text)?.trim()
        if (text) this.add({ id: `aviso-${this.top}`, kind: 'activity', text, ...(at ? { at } : {}) })
        return
      }
      case 'message': if (isRecord(ev.message)) this.message(ev.message, at)
    }
  }

  private message(m: Record<string, unknown>, at: string | undefined): void {
    if (typeof m.parent_tool_use_id === 'string') return // a subagent's own conversation
    const id = str(m.uuid) ?? `m-${this.top}`
    const when = str(m.timestamp) ?? at
    if (m.type === 'stream_event') return this.stream(isRecord(m.event) ? m.event : {}, id, when)
    if (m.type === 'system') {
      if (m.subtype === 'compact_boundary') this.add({ id, kind: 'activity', text: 'Conversa compactada', ...(when ? { at: when } : {}) })
      else if (m.subtype === 'task_notification' && str(m.summary)) this.add({ id, kind: 'activity', text: `Aviso de tarefa: ${str(m.summary)}`, ...(when ? { at: when } : {}) })
      return
    }
    const message = isRecord(m.message) ? m.message : {}
    const blocks = Array.isArray(message.content) ? message.content.filter(isRecord) : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : []
    if (m.type === 'assistant') this.assistant(m, id, when, blocks)
    else if (m.type === 'user') this.user(m, id, when, blocks)
  }

  private assistant(m: Record<string, unknown>, id: string, at: string | undefined, blocks: Record<string, unknown>[]): void {
    const known = this.stored.has(id)
    const failed = str(m.error_kind) ?? str(m.error)
    if (failed !== undefined) {
      // Told at the end of the turn: a turn the person stopped may also close with one, which is not a failure.
      if (known) this.ended = true
      else this.failure = { id, text: blocks.map((b) => str(b.text) ?? '').join('\n').trim() || failed }
      return
    }
    blocks.forEach((b, i) => {
      if (b.type === 'text' && typeof b.text === 'string') {
        const block = [...this.blocks.values()].find((x) => !x.done)
        if (block) block.done = true
        if (known) return this.giveWay(block)
        const text = b.text.trim()
        if (text) this.write(block ?? { text: '', done: true }, text, blocks.length > 1 ? `${id}#${i}` : id, at)
      } else if (b.type === 'tool_use' && typeof b.id === 'string' && !known) {
        this.calls.set(b.id, this.add(callLine(b.id, str(b.name) ?? '?', isRecord(b.input) ? b.input : {}, at)))
      }
    })
  }

  private user(m: Record<string, unknown>, id: string, at: string | undefined, blocks: Record<string, unknown>[]): void {
    for (const b of blocks) {
      if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      const answer = answeredOf(b.content, b.is_error === true, m.tool_use_result)
      this.settle(b.tool_use_id, answer.failed && this.refused.has(b.tool_use_id) ? 'refused' : endOf(answer), answer.text)
      this.refused.delete(b.tool_use_id)
    }
    const text = blocks.flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('\n\n').trim()
    const known = this.stored.has(id)
    if (!text || m.isSynthetic === true) return
    const lines = saidLines(id, at, text, str(m.engine_origin))
    if (lines.some((l) => l.turn === 'end')) this.ended = true
    if (known) return
    const heard = this.unheard.findIndex((t) => text.startsWith(t))
    if (heard >= 0) { this.unheard.splice(heard, 1); return }
    for (const l of lines) this.add(l)
  }

  private stream(e: Record<string, unknown>, id: string, at: string | undefined): void {
    const index = typeof e.index === 'number' ? e.index : -1
    if (e.type === 'message_start') {
      this.spare.push(...[...this.blocks.values()].flatMap((b) => (!b.done && b.line ? [b.line] : [])))
      this.blocks = new Map()
    } else if (e.type === 'content_block_start' && isRecord(e.content_block) && e.content_block.type === 'text') {
      const line = this.spare.shift()
      this.blocks.set(index, { text: str(e.content_block.text) ?? '', done: false, ...(line ? { line } : {}) })
    } else if (e.type === 'content_block_delta' && isRecord(e.delta) && e.delta.type === 'text_delta') {
      const block = this.blocks.get(index)
      if (!block || block.done) return
      block.text += str(e.delta.text) ?? ''
      const text = block.text.trim()
      if (text) this.write(block, text, id, block.line?.at ?? at)
    }
  }

  // ---- the turn ----

  private newTurn(): void {
    this.blocks = new Map()
    this.spare = []
    this.lastSpeech = undefined
    this.failure = undefined
    this.ended = false
  }

  private endTurn(turnId: string, outcome: string | undefined, failure: unknown, at: string | undefined): void {
    for (const id of [...this.calls.keys()]) this.settle(id, 'stopped')
    this.refused.clear()
    if (!this.ended && outcome === 'interrupted') this.add({ id: `${turnId}#fim`, kind: 'activity', text: 'Interrompido pela pessoa', turn: 'end', ...(at ? { at } : {}) })
    else if (!this.ended && (this.failure || outcome === 'failed')) {
      const kind = isRecord(failure) ? str(failure.kind) : undefined
      this.add(failureLine(this.failure?.id ?? `${turnId}#fim`, at, this.failure?.text ?? (kind ? `o turno parou (${kind})` : 'o turno parou')))
    } else if (!this.ended && this.lastSpeech) {
      this.lastSpeech.turn = 'end'
      this.put(this.lastSpeech)
    }
    this.newTurn()
  }

  private setStatus(status: unknown): void {
    this.cardNow = soulCardOf(status)
    if (!this.busy) this.unheard = []
  }

  // ---- lines ----

  private say(s: Said): void {
    const text = s.text.trim()
    if (!text) return
    this.unheard.push(text)
    for (const l of saidLines(`dito-${++this.saidCount}`, s.at, text)) {
      if (s.accepted !== 'started') delete l.turn // it joined the turn in course
      this.add(l)
    }
  }

  /** The text of a block so far, in its line (made at the first words). */
  private write(block: Block, text: string, id: string, at: string | undefined): void {
    if (block.line) { block.line.text = text; if (at) block.line.at = at; this.put(block.line) } else block.line = this.add({ id, kind: 'agent', text, ...(at ? { at } : {}) })
    this.lastSpeech = block.line
  }

  private settle(callId: string, state: Exclude<SoulToolState, 'running'>, text?: string): void {
    const line = this.calls.get(callId)
    if (!line) return
    this.calls.delete(callId)
    this.put(settled(line, state, text))
  }

  /** A block still being written when the history was read, and already whole in it. */
  private dropStoredBlocks(stored: readonly LooseLine[]): void {
    const from = stored.findLastIndex((l) => l.kind === 'me') + 1
    const texts = stored.slice(from).filter((l) => l.kind === 'agent').map((l) => l.text)
    for (const b of this.blocks.values()) {
      if (b.done || !b.line || !texts.some((t) => t.startsWith(b.line!.text))) continue
      this.giveWay(b)
    }
  }

  private giveWay(block: Block | undefined): void {
    if (block) block.done = true
    if (block?.line) this.out.delete(block.line.pos)
    this.lastSpeech = this.storedSpeech
  }

  private add(l: LooseLine): SoulLine {
    const line: SoulLine = { ...l, pos: this.top++ }
    this.put(line)
    return line
  }

  private put(line: SoulLine): void { this.out.set(line.pos, line) }

  private flush(): SoulLine[] {
    const lines = [...this.out.values()].sort((a, b) => a.pos - b.pos).map((l) => ({ ...l }))
    this.out = new Map()
    return lines
  }

  private change(f: () => void): SoulChange {
    const before = JSON.stringify(this.cardNow)
    f()
    return { lines: this.flush(), ...(JSON.stringify(this.cardNow) !== before ? { card: this.cardNow } : {}) }
  }

  /** Changes each time the newest page is read. */
  get epoch(): string { return `${this.name}${this.session}:${this.reads}` }
}

const itemsOf = (page: unknown): unknown[] | undefined => (isRecord(page) && Array.isArray(page.items) ? page.items : undefined)
const cursorOf = (page: unknown): string | null => (isRecord(page) ? str(page.nextCursor) ?? null : null)
