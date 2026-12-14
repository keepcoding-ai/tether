// What one channel's view would lose if it went away (app/renderer/pane-work.ts has the contract): the speech in the box, the
// poll form, the reasons of the votes, and what is in progress. Every view has its own (a tab, a copy, an embedded one): none
// of it goes to the place kept of each channel. Pure: channel-pane.ts, composer.ts, attach-box.ts and poll-form.ts use it.
import type { PendingItem } from '../../../app/renderer/pane-work.ts'
import type { AttachInfo } from '../ipc.ts'
import type { Seal } from './broadcast-rules.ts'
import type { BroadcastKind, BroadcastMode } from './broadcast-view.ts'
import { dropRef } from './file-refs.ts'
import type { PollDraft } from './poll-form-rules.ts'
import type { OutsideQuote, ReplyDraft } from './speech-refs.ts'

/** The operations in progress of one view, and the revision of each of its fields. */
export class WorkLog {
  private count = 0
  private readonly running = new Map<string, string>()
  private readonly fields = new Map<string, { value: string; rev: number }>()

  /** An operation starts (it cannot be given back); the returned function ends it. */
  begin(kind: string, label: string): () => void {
    const id = `${kind}:${++this.count}`
    this.running.set(id, label)
    return () => { this.running.delete(id) }
  }

  operations(): PendingItem[] { return [...this.running].map(([id, label]) => ({ id, label, movable: false })) }

  /**
   * The item of a field with what it holds now; none when that is nothing to lose (`label` absent). The revision goes up when
   * the value differs from the one last read (so also when it was emptied in between); the value itself stays in here.
   */
  field(name: string, value: string, label: string | undefined): PendingItem[] {
    const held = this.fields.get(name)
    const rev = held === undefined ? 1 : held.value === value ? held.rev : held.rev + 1
    this.fields.set(name, { value, rev })
    return label === undefined ? [] : [{ id: `${name}:${rev}`, label, movable: true }]
  }
}

/** What the poll form holds, and what it was before the person changed it (the voters, by id, are the members of then). */
export interface PollFormDraft { draft: PollDraft; base: PollDraft }

/** What the speaking box holds. The files are main's records (a staged one's file is only deleted once sent or taken out). */
export interface ComposerDraft {
  text: string
  /** The recipient's name; '' for everyone. */
  picked: string
  reply: ReplyDraft | undefined
  /** The outside quote it carries; never with `reply`. */
  quote: OutsideQuote | undefined
  /** The recipient `picked` took the place of, when the quote addressed the speech by itself: it comes back with the quote's end. */
  pickedBefore?: string
  files: readonly AttachInfo[]
  poll: PollFormDraft | undefined
  /** The person's own speech being edited: its new text and the text it had. Text, reply and quote are then what the box keeps. */
  edit: { seq: number; text: string; from: string } | undefined
}

/** A reason being written on a poll's card: for the option voted (0: still to pick), and the text it opened with. */
export interface ReasonDraft { reasonFor: number; text: string; base: string }

/**
 * A broadcast's next-message target as the person set it in the view. Part of what the next message is, but nothing to lose by
 * itself (as whom a speech is to): it travels with the draft and raises no warning alone.
 */
export interface TargetDraft { seals: readonly Seal[]; kind: BroadcastKind; mode: BroadcastMode }

/** All that one view gives to the one that takes its place. Its own class, so nothing else is taken for a draft. */
export class ChannelDraft {
  readonly channelId: string
  readonly composer: ComposerDraft
  readonly reasons: ReadonlyArray<readonly [seq: number, reason: ReasonDraft]>
  readonly target: TargetDraft | undefined

  constructor(channelId: string, composer: ComposerDraft, reasons: ChannelDraft['reasons'], target?: TargetDraft) {
    this.channelId = channelId
    this.composer = composer
    this.reasons = reasons
    this.target = target
  }

  get empty(): boolean {
    const { text, picked, reply, quote, files, poll, edit } = this.composer
    return text === '' && picked === '' && !reply && !quote && files.length === 0 && !poll && !edit && this.reasons.length === 0 && !this.target
  }
}

/** The reason says something other than what it opened with. */
export const reasonChanged = (r: Pick<ReasonDraft, 'text' | 'base'>): boolean => r.text.trim() !== r.base.trim()

/**
 * The text that stays once a speech (its text as it was, and its first `files` files) is sent: what was written after it. A
 * text changed in the middle stays whole: what is new in it cannot be told apart. The references follow the files left.
 */
export function textLeft(sent: string, now: string, files: number): string {
  let left = now.startsWith(sent) ? now.slice(sent.length) : now
  for (let n = files; n >= 1; n--) left = dropRef(left, n, 0).text
  return left
}

/** The poll form says something other than `base`; an empty option says nothing, and the order of the voters neither. */
export function pollChanged(draft: PollDraft, base: PollDraft): boolean {
  const said = (d: PollDraft): string => JSON.stringify([
    d.question.trim(), d.kind, d.options.map(o => o.trim()).filter(o => o !== ''), [...d.called].sort(), d.includeYou, d.deadline, d.other.trim(),
  ])
  return said(draft) !== said(base)
}
