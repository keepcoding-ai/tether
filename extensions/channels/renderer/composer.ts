// The speaking box of the channel's pane (slice U1b): "para [todos ▾]", a text field, Enter sends,
// Shift+Enter breaks the line. The recipient is an address, not a lock (P8): everyone hears, `to` only marks who it speaks to.
// The line comes back through the channel's `line` event; this file only asks `say` and keeps the text when the ask fails.
import { bareMark, engineSeal } from '../../../app/renderer/agent-identity.ts'
import type { Identity } from '../../../app/renderer/agent-identity-rules.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import type { PendingItem } from '../../../app/renderer/pane-work.ts'
import { textLeft, WorkLog, type ComposerDraft } from './channel-work.ts'
import { glyph } from './glyphs.ts'
import { openEmojiPicker, type EmojiPicker } from './emoji-picker.ts'
import { createHistoryWalker, type CaretPlace } from './own-history.ts'
import { addresseesOf, applyPick, filterChannelOptions, filterMentionOptions, HASH_TEXT, listTrigger, mentionToken, type ChannelChoice, type ListTrigger, type MentionOption } from './mentions.ts'
import { createPollForm, type PollFormSnapshot } from './poll-form.ts'
import { pollCommand, type PollArgs, type PollMember } from './poll-form-rules.ts'
import { AMEND_TEXT, amendWhy, MENTION_TEXT, RESERVE_TEXT } from './texts.ts'
import type { FileSource } from '../attachments.ts'
import { CLIP_TITLE, createAttachBox, type AttachDeps, type AttachSnapshot } from './attach-box.ts'
import { dropRef, insertRefs } from './file-refs.ts'
import { holdOrSend } from './composer-rules.ts'
import { backslashBreak } from './break-rules.ts'
import { cleanQuote, quotedBody, REF_TEXT, textWithDraft, type OutsideQuote, type QuoteCard, type ReplyDraft } from './speech-refs.ts'
import type { BoxDraft } from './draft-store.ts'
import { joinBack, SEND_DELAY_TEXT, type HeldSpeech } from './send-delay.ts'
import type { ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import type { HostBar, HostBarOptions } from './host.ts'
import { offers } from '../../../app/renderer/afar-offer.ts'
import { COMPOSE_ACTION, COMPOSE_SURFACE_ID, COMPOSE_SURFACE_LABEL, COMPOSE_TEXT, composeRows } from './compose-menu.ts'
import { SLASH_COMMANDS, completeSlash, escLayer, filterCommands, filterSlash, parseSlashLine, SLASH_TEXT, slashArg, slashTrigger, type SlashId } from './composer-rules.ts'

export interface ComposerOptions {
  /** Opening a poll from the box (E4): the members the form may call, and the daemon's `poll`. Absent: no button, `/enquete` is a speech. */
  poll?: { members(): readonly PollMember[]; open(args: PollArgs): Promise<void> }
  /** Asks the daemon's `say` (with the files that went in, and the speech it answers, when any); rejects with the daemon's error. */
  send(text: string, to: string[], files?: FileSource[], reply?: number): Promise<void>
  /** Attaching files (A1): the clip and pasting. Absent: neither. */
  attach?: AttachDeps
  /**
   * The app's menu for the box (compose-menu.ts): the "+" opens it (files, emoji, poll) and its pins stand on the "para" row,
   * Emoji and Enquete by default. `bar` is the host's action bar, `open` its menu on the box's surface without the strip. Absent: the
   * "+" is the clip, the emoji sits in the box and "Enquete" in a bar below.
   */
  menu?: { bar(o: HostBarOptions): HostBar; open(x: number, y: number, rows: ContextMenuRow[], opener: HTMLElement): void }
  /** The name a member goes by here, by the agent's id: whom a quote addresses (QuoteCard.to). Undefined: not a member the box can address. */
  memberName?(id: string): string | undefined
  /** The agent that owns the channel, by the name it goes by here: whom a quote addresses when its own addressee is not a member. Undefined: the person's, or not a member now. */
  ownerName?(): string | undefined
  /** The open channels the "#" list offers, read when the list opens (the current one is marked). */
  channels?(): readonly ChannelChoice[]
  /** The text or the speech answered changed (typing, a pick, a send, giving up): the host keeps the draft. */
  changed?(): void
  /** The box's text (with its answer or quote) survives this box elsewhere (the channel's shared draft): it is nothing to lose here. */
  textKept?(): boolean
  /** The own speeches already sent in this channel (oldest first) for ↑/↓ in the field; read when a walk starts. Absent: no walk. */
  history?(): readonly string[]
  /** A speech went out (its text): the host remembers it for `history`. */
  sent?(text: string): void
  /**
   * Editing the person's own speech (the box's edit mode): `save` asks the daemon's `edit` (rejects with its error); a refusal with
   * the code `answered` (somebody spoke meanwhile) leaves the edit and calls `answered`, which brings the text back as a new speech
   * that answers the old one ("Corrigir"). Absent: no edit mode.
   */
  edit?: { save(seq: number, text: string): Promise<void>; answered(seq: number, text: string): void }
  /** The speech Ctrl+↑ answers: the newest of another member (not hers, not a notice). Absent or undefined: the key does nothing. */
  lastOther?(): ReplyDraft | undefined
  /** The poll form closed (Esc, cancel, or the poll opened). */
  pollClosed?(): void
  /**
   * The "/" commands of the channel (commands.ts) this box can run now, read when the list opens or a line is read, and the runner.
   * `poll` is the box's own form and needs no runner. Absent: only `/enquete` (when the poll is there).
   */
  slash?: { ids(): ReadonlySet<SlashId>; run(id: Exclude<SlashId, 'poll'>, arg: string): void }
  /**
   * The commands of the other one of a conversation of two: the "/" list has these in place of the channel's, and picking one only
   * writes `/name ` in the field (it is a speech: the other one runs it). Read each time the list is drawn.
   */
  commands?(): ReadonlyArray<{ name: string; hint: string }>
  /**
   * The delayed send (send-delay.ts): a speech without files is offered to `hold` first; held (true), it waits in the conversation
   * and the box empties as if it went. Esc (after the open list and an edit) brings back the newest held one above the text; an
   * empty Enter delivers them now. Absent, or `hold` false (the delay is off): the box sends as always.
   */
  pending?: { hold(s: HeldSpeech): boolean; count(): number; popLast(): HeldSpeech | undefined; sendNow(): void }
  /** Where the box says what it has and what it is doing. Absent: a log of its own (a box nobody asks). */
  work?: WorkLog
  /** Esc with the box empty stops the members at work (the general stop of the "pensando" strip) while `can`. Absent: Esc never does. */
  interrupt?: { can(): boolean; run(): void }
}

/** One row of whichever list is open: its text, the discreet mark and what goes after the mark when it is picked. */
interface Row { label: string; mark: string; token: string; all: boolean; /** Who the member is (engine, emblem or letter), when the row is a member. */ ident?: Identity }

/** What a test reads of the box. */
export interface ComposerSnapshot {
  text: string; picked: string; options: string[]; error: string; busy: boolean
  /** False while nobody is in the channel to hear (the field and the send button are off); true once a member is. */
  enabled: boolean
  /** The field's placeholder as drawn. */
  placeholder: string
  /** What a screen reader says of the field (it says why it is off) and the live note that announces the switch. */
  label: string
  note: string
  /** The "@" or "#" list: whether it is open, which mark opened it, its rows (name and discreet mark) and the highlighted one. */
  mention: { open: boolean; mark: '@' | '#' | '/' | ''; rows: Array<{ name: string; mark: string }>; active: number }
  /** The poll form pinned above the box (E4). */
  poll: PollFormSnapshot
  /** The files on the speech (A1): chips, the reasons a file did not go in, the room's warning; whether the clip is there. */
  attach: AttachSnapshot & { clip: boolean }
  /** The speech the box answers ("respondendo a"): its number and the line as drawn; null when it answers none. */
  reply: { seq: number; text: string; snippet: string } | null
  /** The outside quote the box carries ("citando …"): the quote and the line as drawn; null when it carries none. */
  quote: (OutsideQuote & { line: string }) | null
  /** The speech the box edits ("editando #12"): its number and the line as drawn; null when it edits none. */
  edit: { seq: number; text: string } | null
}

/** The field's placeholder while the speech has a file: the text is optional then. */
export const SAY_PLACEHOLDER_FILES = 'Escreva para o canal… (opcional com anexo)'

/** The field's placeholder while the box carries an outside quote: the text is about it, and optional. */
export const SAY_PLACEHOLDER_QUOTE = 'O que você quer dizer sobre isso?'

/** The field's placeholders: the usual one, and the one while nobody is in the channel to hear. */
export const SAY_PLACEHOLDER = { on: 'Escreva para o canal…', off: 'Escreva para o canal… ninguém ouve ainda' } as const
/** The field's accessible name, and what is announced when it goes off (a disabled field cannot take the focus to say it itself). */
export const SAY_LABEL = { on: 'Mensagem para o canal', off: 'Mensagem para o canal, desligada: ninguém ouve ainda' } as const

/** The box's words by whom it speaks to: the channel ("o canal") or, in a conversation of two, the other one by name. */
export function sayWords(to: string | undefined): { placeholder: { on: string; off: string; files: string }; label: { on: string; off: string } } {
  if (to === undefined) return { placeholder: { ...SAY_PLACEHOLDER, files: SAY_PLACEHOLDER_FILES }, label: SAY_LABEL }
  return {
    placeholder: { on: `Escreva para ${to}…`, off: `Escreva para ${to}… ninguém ouve ainda`, files: `Escreva para ${to}… (opcional com anexo)` },
    label: { on: `Mensagem para ${to}`, off: `Mensagem para ${to}, desligada: ninguém ouve ainda` },
  }
}
/** The field's placeholder: one box for every room (a broadcast's too); only a conversation of two has words of its own (sayWords). */
export function placeholderOf(words: ReturnType<typeof sayWords>, s: { enabled: boolean; quoting: boolean; files: boolean }): string {
  return !s.enabled ? words.placeholder.off : s.quoting ? SAY_PLACEHOLDER_QUOTE : s.files ? words.placeholder.files : words.placeholder.on
}
/** The field's height: one line, and the most it grows to before it scrolls inside. */
export const FIELD_MIN = 32
export const FIELD_MAX = 200
export const SAY_OFF_NOTE = 'A caixa de fala está desligada: ninguém ouve ainda. Chame um agente para falar.'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export interface Composer {
  readonly element: HTMLElement
  /** The display names of the members the box may address (the person's own box never lists the person). */
  setMembers(names: readonly string[]): void
  /** A discreet mark per member name for the "@" list ("calado", "não ouve agora"); a name without one has none. */
  setMarks(marks: ReadonlyMap<string, string>): void
  /**
   * Who each member is, in the order of `setMembers` (the same index): the "@" list draws [engine icon] [emblem or letter] before each
   * name, also for members that share a name (the list is by name, so only the pair tells them apart). `kind` is absent when the app
   * does not know the member's agent.
   */
  setIdentities(list: readonly (Identity | undefined)[]): void
  /** How many members hear the channel: with none the box is off (its draft is kept), with one or more it is on. */
  setAudience(n: number): void
  /** The one the box speaks to, by name, in a conversation of two (the placeholder and the label say it). Undefined: the channel. */
  setPartner(name: string | undefined): void
  /** Whether the conversation has recipients to choose ("para [todos]"). Off (a conversation of two): the row leaves, its pins stay. */
  setAddressing(on: boolean): void
  /**
   * A reserved conversation lasts: a band over the box says who hears, with "Encerrar" (`end`). Undefined takes it away. The
   * same text twice touches nothing.
   */
  setReserved(band: { text: string; end: () => void } | undefined): void
  snapshot(): ComposerSnapshot
  /** Lets go of the field's size observer. */
  dispose(): void
  focus(): void
  /** Puts the member as the recipient ("para …") and focuses the field; a name nobody in the box answers to is ignored. */
  address(name: string): void
  /** Opens the poll form above the box (the draft in the field stays); `question` pre-fills it. */
  openPoll(question?: string): void
  /** Whether the poll form is open. */
  pollOpen(): boolean
  /**
   * A broadcast (P8b): the row of the target (packs, type, mode) stands above the field in place of "para [todos]", and the field
   * speaks to the target. Undefined: the common box. `nobody`: the target reaches no agent, so nothing goes (speech or poll).
   */
  setTarget(row: HTMLElement | undefined, nobody?: boolean): void
  /** Files dropped on the pane (A3): chips by the paste's road; 'off' while nobody hears (the box is off), 'no-file' when nothing dropped is a file on disk. */
  drop(dt: DataTransfer): 'added' | 'off' | 'no-file'
  /**
   * The box answers a speech: "respondendo a <autor> · <trecho>" over the field, with an x (and Esc) to give up, and the focus in
   * the field; the next speech sent goes as its reply. False while the box is off (nobody hears). `text`: the field holds it
   * (a correction of the person's own speech); without it the field stays as it is.
   */
  reply(draft: ReplyDraft, text?: string): boolean
  /**
   * The box quotes something from outside the channel (another extension's item): its card (or, without one, "citando <label> ·
   * <text>") on the reply's bar, with the same x and Esc to give up, and the focus in the field; the next speech sent carries the
   * quote's link in its body (speech-refs.ts quotedBody). It takes the place of a speech answered; the text in the field stays as it
   * is. The card's `to`, when a member, becomes the recipient until the quote ends. False while the box is off (nobody hears).
   */
  quote(q: OutsideQuote): boolean
  /**
   * The box edits the person's own speech `seq`: the bar "editando #seq" over the field, the field holds its text, Enter saves
   * (it asks `edit.save`), Esc (or the x) gives up. The text and the answer the box had come back when it ends. False while the
   * box is off (nobody hears) or has no edit mode.
   */
  edit(seq: number, text: string): boolean
  /** Gives up editing (the box gets back what it had). */
  cancelEdit(): void
  /** Gives up answering, or quoting (the draft in the field stays). */
  cancelReply(): void
  /** What the box holds to keep across a restart: the text and the speech answered (files are not part of it). */
  draft(): BoxDraft
  /** Puts a kept draft back: the text with the caret at its end and the reply bar. Does not tell `changed`. */
  restore(d: BoxDraft): void
  /** The held speeches of the channel changed: the box's hint (Esc / empty Enter) shows while any waits. */
  pendingChanged(): void
  /** The other one's settings (agent-controls.ts) in the line under the box, at its left; undefined takes them away. */
  setSettings(strip: HTMLElement | undefined): void
  /** The right end of the line under the box (PairPlaces.facts). */
  setFacts(facts: HTMLElement): void
  /** The commands of the "/" list may have changed; `tell`: the placeholder says the key, when there is one to list (and room for it). */
  commandsChanged(tell: boolean): void
  /** Says something on the box's error line (a setting that did not hold); undefined clears it. */
  alert(text: string | undefined): void
  /** A held speech comes back into the box (Esc, "Cancelar", a failed delivery): its words above the text, its "para" and its reply. */
  takeBack(s: HeldSpeech): void
  /** What would be lost with the box, apart from the operations in progress. */
  pending(): PendingItem[]
  /** What the box holds, without what is on its way to the daemon. */
  capture(): ComposerDraft
  /**
   * Puts a draft in the box, without taking the focus; what is there goes (the caller looks first). The members may not be
   * known yet. False, with nothing changed: this box has no place for a part of it.
   */
  putBack(draft: ComposerDraft): boolean
}

let composerSeq = 0
const SLASH_ID_OF = new Map<string, SlashId>(SLASH_COMMANDS.map(c => [c.name, c.id]))

/**
 * Pairs each option of the "@" list with the identity of its member. The list is by name: members that share a name come as separate
 * options in the order of `names`, so the nth option of a name takes the nth identity of that name.
 */
function withIdentities(opts: readonly MentionOption[], names: readonly string[], list: readonly (Identity | undefined)[]): { o: MentionOption; ident: Identity | undefined }[] {
  const seen = new Map<string, number>()
  return opts.map(o => {
    if (o.all) return { o, ident: undefined }
    const nth = seen.get(o.name) ?? 0
    seen.set(o.name, nth + 1)
    let at = -1
    for (let i = 0, n = 0; i < names.length; i++) if (names[i] === o.name && n++ === nth) { at = i; break }
    return { o, ident: at >= 0 ? list[at] : undefined }
  })
}

/** The fixed column of the "@" list that holds the emblem or the letter; an empty column of the same width for "todos". */
function markCell(ident: Identity | undefined): HTMLElement {
  const cell = el('span', 'ch-mention-av')
  if (!ident) { cell.setAttribute('aria-hidden', 'true'); return cell }
  cell.append(bareMark(ident.mark))
  return cell
}

/** The fixed column of the "@" list that holds an engine's seal (named by title and label); an empty column of the same width when there is none. */
function engineCell(ident: Identity | undefined): HTMLElement {
  const cell = el('span', 'ch-mention-eng')
  if (!ident || ident.kind === '') { cell.setAttribute('aria-hidden', 'true'); return cell }
  const seal = engineSeal(ident)
  for (const a of ['title', 'role', 'aria-label', 'data-engine']) seal.removeAttribute(a)
  cell.append(seal)
  cell.title = ident.engine.label
  cell.setAttribute('role', 'img')
  cell.setAttribute('aria-label', ident.engine.label)
  cell.dataset.engine = ident.kind
  return cell
}

/** Where the caret is, as pixels inside the box's offset parent: a hidden copy of the field's text up to the `@`, measured at a marker. */
function caretSpot(field: HTMLTextAreaElement, index: number): { left: number; top: number } {
  const cs = getComputedStyle(field)
  const mirror = document.createElement('div')
  for (const p of ['boxSizing', 'width', 'padding', 'border', 'font', 'letterSpacing', 'lineHeight', 'whiteSpace', 'overflowWrap', 'wordBreak'] as const) mirror.style[p] = cs[p]
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = 'break-word'
  mirror.style.position = 'absolute'
  mirror.style.visibility = 'hidden'
  mirror.style.top = '0'
  mirror.style.left = '-9999px'
  const marker = document.createElement('span')
  marker.textContent = '@'
  mirror.append(document.createTextNode(field.value.slice(0, index)), marker)
  document.body.append(mirror)
  const spot = { left: field.offsetLeft + marker.offsetLeft - field.scrollLeft, top: field.offsetTop + marker.offsetTop - field.scrollTop }
  mirror.remove()
  return spot
}

/**
 * Where the caret sits among the VISUAL lines of the field: a hidden copy of the text (same font, padding, white-space and the width the text
 * really has, scrollbar out) with a marker at the start, at the caret and at the end; the markers' tops say the line. One layout read, only on ↑/↓.
 */
function caretPlace(field: HTMLTextAreaElement): CaretPlace {
  const { value, selectionStart: s, selectionEnd: e } = field
  const collapsed = s === e
  if (value === '') return { collapsed, first: true, last: true }
  const cs = getComputedStyle(field)
  const mirror = document.createElement('div')
  for (const p of ['padding', 'font', 'letterSpacing', 'lineHeight', 'wordBreak', 'tabSize', 'textTransform'] as const) mirror.style[p] = cs[p]
  mirror.style.boxSizing = 'border-box'
  mirror.style.border = '0'
  mirror.style.width = `${field.clientWidth}px`
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = 'break-word'
  mirror.style.position = 'absolute'
  mirror.style.visibility = 'hidden'
  mirror.style.top = '0'
  mirror.style.left = '-9999px'
  const mark = (): HTMLElement => document.createElement('span')
  const head = mark(), at = mark(), tail = mark()
  mirror.append(head, document.createTextNode(value.slice(0, s)), at, document.createTextNode(value.slice(s)), tail)
  document.body.append(mirror)
  const top = head.offsetTop, here = at.offsetTop, bottom = tail.offsetTop
  mirror.remove()
  // Same line: the markers' tops are equal; a pixel of slack keeps rounding from reading one line as two.
  return { collapsed, first: here - top < 2, last: bottom - here < 2 }
}

export function createComposer(opts: ComposerOptions): Composer {
  const work = opts.work ?? new WorkLog()
  const element = el('div', 'ch-say mn')
  const head = el('div', 'ch-say-to')
  const pick = createSelect({ label: 'Destinatário', className: 'ch-dsel', rows: [], value: '' })
  const field = el('textarea', 'ch-field')
  field.rows = 1
  /** The words of the box: for the channel until the view says whom a conversation of two speaks to (`setPartner`). */
  let partner: string | undefined
  /** The conversation has someone to choose among ("para"); off, only the pieces it has are drawn. */
  let addressing = true
  let words = sayWords(undefined)
  field.placeholder = words.placeholder.on
  field.setAttribute('aria-label', words.label.on)
  // Always there (a live region must exist before its text changes); empty while the box is on. Visually hidden: the placeholder says it to the eyes.
  const note = el('div', 'ch-sr')
  note.setAttribute('role', 'status')
  const error = el('div', 'ch-say-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const kbd = (t: string): HTMLElement => el('kbd', '', t)
  // The line under the box: the other one's settings (when the conversation has them) at its left, what its owner has to say of
  // it at its right (setFacts); empty and hidden otherwise.
  // The one place where the settings stand: setSettings puts them here.
  const foot = el('div', 'ch-say-foot')
  foot.hidden = true
  let settings: HTMLElement | undefined
  let facts: HTMLElement | undefined
  let tellSlash = false
  const paintFootLine = (): void => {
    foot.replaceChildren(...(settings ? [settings] : []), ...(facts ? [facts] : []))
    foot.hidden = !settings && !facts
  }
  // While held speeches wait: what Esc and an empty Enter do with them (hidden otherwise).
  const pendHint = el('div', 'ch-say-hint ch-pend-hint')
  pendHint.append(kbd('Esc'), SEND_DELAY_TEXT.hintEsc, kbd('Enter'), SEND_DELAY_TEXT.hintEnter)
  pendHint.hidden = true
  const sendBtn = el('button', 'ch-send')
  sendBtn.type = 'button'
  sendBtn.classList.add('round')
  sendBtn.setAttribute('aria-label', 'Enviar')
  sendBtn.append(glyph('arrow-up'))
  const paraWord = el('span', 'ch-say-para', 'para ')
  head.append(paraWord, pick.element)
  // The poll: a button next to "Enviar" and the form pinned above the whole box. The box and its draft are not touched by it.
  const pollBtn = el('button', 'ch-pollbtn')
  pollBtn.type = 'button'
  pollBtn.append(glyph('chart-bar'), document.createTextNode('Enquete'))
  pollBtn.title = 'Abrir enquete (/enquete)'
  /** The broadcast's target reaches no agent (the form reads it as it is made). */
  let nobody = false
  const form = createPollForm({
    members: () => opts.poll?.members() ?? [],
    open: args => opts.poll!.open(args),
    closed: () => { opts.pollClosed?.(); if (enabled) field.focus() },
    targeted: () => targetRow !== undefined,
    nobody: () => nobody,
    work,
  })
  /** A broadcast's target row (the packs, the type and the mode), in place of "para [todos]"; undefined in a common channel. */
  let targetRow: HTMLElement | undefined
  // The files (A1): the clip at the left of the row (the menu path of pasting) and the chips above the head.
  const clipBtn = el('button', 'ch-act ch-clip')
  clipBtn.type = 'button'
  clipBtn.title = CLIP_TITLE
  clipBtn.setAttribute('aria-label', 'Anexar arquivo')
  clipBtn.append(glyph('paperclip'))
  // The emoji button: opens the picker and writes the chosen emoji at the caret.
  const emojiBtn = el('button', 'ch-act ch-emoji-btn')
  emojiBtn.type = 'button'
  emojiBtn.title = 'Emoji'
  emojiBtn.setAttribute('aria-label', 'Emoji')
  emojiBtn.append(glyph('smiley'))
  let emojiPicker: EmojiPicker | undefined
  // The chips' references (file-refs.ts): a paste or a click on a chip writes them at the caret; a chip taken out renumbers them.
  const box = opts.attach ? createAttachBox(opts.attach, () => paintFiles(), work, {
    cite(refs) {
      if (!enabled) return
      const next = insertRefs(field.value, field.selectionStart, field.selectionEnd, refs)
      setText(next.text)
      field.focus()
      field.setSelectionRange(next.caret, next.caret)
      error.hidden = true
      opts.changed?.()
    },
    dropped(n) {
      const next = dropRef(field.value, n, field.selectionStart)
      if (next.text === field.value) return
      setText(next.text)
      field.setSelectionRange(next.caret, next.caret)
      opts.changed?.()
    },
  }) : undefined
  // The app's box: "+" (the clip itself: it opens the file picker; with the menu there is none), the field, the emoji and the round send button on one line; "Enquete" in a bar below.
  const inline = el('div', 'ch-say-in')
  const clip = box !== undefined && offers('file.pick')
  const bar = el('div', 'ch-say-bar')
  let sizeRo: ResizeObserver | undefined
  // The app's menu: the "+" opens it, the "para" row carries its pins (the menu's strip). Built after the state it reads (below).
  const menued = opts.menu !== undefined
  let pinBar: HostBar | undefined
  if (menued) {
    // The clip stays in the box (the menu's "Arquivo ou imagem" is the same road): one button at its left, in every conversation that can attach.
    clipBtn.classList.add('ch-clip-in')
    inline.append(...(clip ? [clipBtn] : []), field, sendBtn)
  } else {
    clipBtn.classList.add('ch-plus')
    clipBtn.replaceChildren(glyph('plus'))
    emojiBtn.classList.add('ch-emoji-in')
    inline.append(...(clip ? [clipBtn] : []), field, emojiBtn, sendBtn)
    if (opts.poll) bar.append(pollBtn)
  }
  // The "@" list floats over the box, anchored on the caret; the field keeps the focus and points at the active row.
  const listId = `ch-mention-${++composerSeq}`
  const list = el('ul', 'ch-mention-list')
  list.id = listId
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', MENTION_TEXT.listLabel)
  list.hidden = true
  // Shown, it freezes the native pages (app/renderer/overlay-freeze.ts FREEZES_ATTR): over the docked card it would sit under one.
  list.dataset.freezes = ''
  field.setAttribute('aria-autocomplete', 'list')
  // "respondendo a <autor> · <trecho>": over the head while the box answers a speech; the x (and Esc in the field) gives up.
  const replyBar = el('div', 'ch-reply')
  replyBar.hidden = true
  replyBar.setAttribute('role', 'status')
  const replyWho = el('span', 'ch-reply-who')
  const replySnip = el('span', 'ch-reply-snip')
  const replyX = el('button', 'ch-reply-x')
  replyX.type = 'button'
  replyX.title = REF_TEXT.cancelReply
  replyX.setAttribute('aria-label', REF_TEXT.cancelReply)
  replyX.append(glyph('x'))
  // The quote's card, in place of the line: made with the first one.
  let cite: HTMLElement | undefined
  replyBar.append(glyph('arrow-u-up-left'), replyWho, replySnip, replyX)
  // "editando #12": over the head while the box edits a speech of the person's own; the x (and Esc in the field) gives up.
  const editBar = el('div', 'ch-reply ch-editbar')
  editBar.hidden = true
  editBar.setAttribute('role', 'status')
  const editWho = el('span', 'ch-reply-who')
  const editX = el('button', 'ch-reply-x')
  editX.type = 'button'
  editX.title = AMEND_TEXT.cancelEdit
  editX.setAttribute('aria-label', AMEND_TEXT.cancelEdit)
  editX.append(glyph('x'))
  editBar.append(glyph('pencil-simple'), editWho, editX)
  // The reserved conversation's band: over everything of the box, hidden while none lasts.
  const reservedBand = el('div', 'ch-say-reserved')
  reservedBand.hidden = true
  reservedBand.setAttribute('role', 'status')
  const reservedText = el('span', 'ch-say-reserved-t')
  const reservedEnd = el('button', 'ch-say-reserved-end', RESERVE_TEXT.end)
  reservedEnd.type = 'button'
  reservedEnd.title = RESERVE_TEXT.endTip
  reservedBand.append(glyph('lock-key'), reservedText, reservedEnd)
  let reservedRun: (() => void) | undefined
  reservedEnd.addEventListener('click', () => reservedRun?.())
  element.append(reservedBand, ...(opts.poll ? [form.element] : []), ...(box?.parts ?? []), replyBar, editBar, head, inline, foot, ...(opts.poll && !menued ? [bar] : []), pendHint, note, error, list)

  let names: readonly string[] = []
  let marks: ReadonlyMap<string, string> = new Map()
  let identities: readonly (Identity | undefined)[] = []
  let options: Row[] = []
  let active = 0
  let trigger: (Omit<ListTrigger, 'mark'> & { mark: ListTrigger['mark'] | '/' }) | undefined
  /** The `@` the person dismissed with Esc: the list stays shut for it until the text moves to another `@`. */
  let dismissedAt = -1
  let busy = false
  let enabled = true
  /** The recipient while the box lists no member (not loaded yet, or nobody there): the select takes it once it lists some. */
  let waiting = ''
  const picked = (): string => (waiting !== '' ? waiting : pick.value)
  /** A name nobody has any more falls back to everyone. */
  const setPicked = (name: string): void => {
    pick.value = names.includes(name) ? name : ''
    waiting = names.length === 0 ? name : ''
  }
  /** The speech on its way, as the box had it (its files are the attach box's first ones). */
  let sending: { text: string; picked: string; reply: ReplyDraft | undefined; quote: OutsideQuote | undefined; files: number } | undefined
  /** Enter was pressed with something to send while `sending`: the box sends again as soon as that one is through (never if it failed). */
  let sendAfter = false
  /** What the pins on the "para" row were drawn for (enabled, editing). */
  let pinSig = ''
  /** The speech the box answers, until it is sent or given up. */
  let replying: ReplyDraft | undefined
  /** The outside quote the box carries, until it is sent or given up; never at the same time as `replying` (one bar). */
  let quoting: OutsideQuote | undefined
  /** The speech of her own the box edits, with what the box held before (its text and the answer) and the text it had, until it is saved or given up. */
  let editing: { seq: number; kept: BoxDraft; from: string } | undefined
  /**
   * The recipient the quote set by itself (`set`, once the agent is among the members) and the person's own from before it. It holds
   * while the quote does; once `done` the box does not set it again, so a recipient the person picks meanwhile stays hers.
   */
  let addressed: { link: string; before: string; set: string; done: boolean } | undefined
  const addressQuote = (): void => {
    const to = quoting?.card?.to
    if (!quoting || to === undefined) return
    if (addressed?.link !== quoting.link) addressed = { link: quoting.link, before: picked(), set: '', done: false }
    if (addressed.done || names.length === 0) return
    // Its addressee out of the room: the channel's owner, else everyone.
    const name = [opts.memberName?.(to), opts.ownerName?.()].find((n) => n !== undefined && names.includes(n)) ?? ''
    addressed.done = true
    addressed.set = name
    setPicked(name)
  }
  /** The quote ended: the recipient it set gives its place back; one the person picked since then stays. */
  const unaddress = (): void => {
    const a = addressed
    addressed = undefined
    if (a?.done && picked() === a.set) setPicked(a.before)
  }

  /** The "para" and its list stand while the conversation addresses and no broadcast row takes their place. */
  const toShown = (): boolean => addressing && targetRow === undefined
  const paintTo = (): void => {
    paraWord.hidden = !toShown()
    pick.element.hidden = !toShown()
    paintEdit()
  }
  const paintEdit = (): void => {
    editBar.hidden = editing === undefined
    editWho.textContent = editing ? AMEND_TEXT.editing(editing.seq) : ''
    editBar.title = editing ? AMEND_TEXT.editingAria(editing.seq) : ''
    head.hidden = editing !== undefined || !enabled || !(menued || toShown())
    element.classList.toggle('editing', editing !== undefined)
    pollBtn.disabled = !enabled || editing !== undefined
    clipBtn.disabled = !enabled || editing !== undefined
    emojiBtn.disabled = !enabled
    if (!enabled) emojiPicker?.close()
    // The pins say what the box can do now: drawn again only when that changed.
    const sig = `${enabled}|${editing !== undefined}`
    if (pinBar && sig !== pinSig) { pinSig = sig; pinBar.refresh() }
    // "Enter envia" becomes "Enter salva": the button says what it does while the box edits.
    sendBtn.setAttribute('aria-label', editing ? 'Salvar' : 'Enviar')
  }
  /** Ends the edit: the box gets back its text and the speech it answered. Nothing is told (the caller does). */
  const leaveEdit = (): void => {
    const e = editing
    if (!e) return
    editing = undefined
    setText(e.kept.text)
    field.setSelectionRange(e.kept.text.length, e.kept.text.length)
    replying = e.kept.reply
    quoting = e.kept.quote
    paintReply()
    paintEdit()
    error.hidden = true
    close()
  }

  /** The quote's card: its source (the flag, the record's title and the part of it), the words and the state's word. */
  const paintCite = (card: QuoteCard | undefined, text: string): void => {
    replyBar.classList.toggle('cite', card !== undefined)
    // The card stands in the same box as the words, over them; the one-line answer stays over the head.
    inline.classList.toggle('cited', card !== undefined)
    const place = card ? inline : element
    if (replyBar.parentNode !== place) place.insertBefore(replyBar, card ? inline.firstChild : editBar)
    if (!card) { cite?.remove(); return }
    if (!cite) cite = el('span', 'ch-cite')
    const src = el('span', 'ch-cite-src')
    src.append(glyph('flag'), el('span', 'ch-cite-ti', card.title), ...(card.part !== '' ? [el('span', 'ch-cite-pt', card.part)] : []))
    const state = card.state !== undefined ? [el('span', `ch-cite-st${card.tone ? ` ${card.tone}` : ''}`, card.state)] : []
    // The whole record quoted: its title is the words, so the source's line says it all.
    if (card.part === '') { src.append(...state); cite.replaceChildren(src) } else cite.replaceChildren(src, el('span', 'ch-cite-q', text), ...state)
    if (cite.parentNode !== replyBar) replyBar.insertBefore(cite, replyX)
  }
  const paintPlaceholder = (): void => {
    const said = placeholderOf(words, { enabled, quoting: quoting !== undefined, files: box !== undefined && box.count() > 0 })
    field.placeholder = said === words.placeholder.on && tellSlash && (opts.commands?.().length ?? 0) > 0 ? `${said}  ${SLASH_TEXT.key}` : said
  }

  const paintReply = (): void => {
    replyBar.hidden = (replying === undefined && quoting === undefined) || !enabled
    replyBar.classList.toggle('quote', quoting !== undefined)
    const card = replying ? undefined : quoting?.card
    paintCite(card, quoting?.text ?? '')
    replyWho.textContent = replying ? REF_TEXT.replying(replying.who) : quoting && !card ? REF_TEXT.quoting(quoting.label) : ''
    const snip = card ? '' : replying?.snippet ?? quoting?.text ?? ''
    const drop = quoting ? REF_TEXT.cancelQuote : REF_TEXT.cancelReply
    if (replyX.title !== drop) { replyX.title = drop; replyX.setAttribute('aria-label', drop) }
    paintPlaceholder()
    // A quote alone is something to send: the round button follows it.
    if (!busy) sendBtn.disabled = !enabled || emptySend()
    replySnip.textContent = snip !== '' ? ` · ${snip}` : ''
    replyBar.title = replying ? REF_TEXT.replyingAria(replying) : quoting ? REF_TEXT.quotingAria(quoting) : ''
    if (replying) replyBar.dataset.seq = String(replying.seq)
    else delete replyBar.dataset.seq
    if (quoting) replyBar.dataset.link = quoting.link
    else delete replyBar.dataset.link
  }
  const dropReply = (): boolean => {
    if (!replying && !quoting) return false
    replying = undefined
    quoting = undefined
    unaddress()
    paintReply()
    return true
  }
  /** What the box keeps besides its text: the speech answered or the outside quote. */
  const answerOf = (): Omit<BoxDraft, 'text'> => (replying ? { reply: replying } : quoting ? { quote: quoting } : {})
  const cancelReply = (): void => { if (dropReply()) opts.changed?.() }
  const cancelEdit = (): void => { if (editing) { leaveEdit(); opts.changed?.() } }

  /** The box's send button stays off while there is nothing to send (no text, no file) or nobody to receive it. */
  const emptySend = (): boolean => !editing && (nobody || field.value.trim() === '' && !quoting && !(box && box.count() > 0))
  /** The field's height: one line, then the content's, up to FIELD_MAX, then it scrolls inside. */
  function grow(): void {
    // What there is to send needs no measure: it holds also while the box is hidden.
    if (!busy) sendBtn.disabled = !enabled || emptySend()
    field.style.height = `${FIELD_MIN}px`
    const h = field.scrollHeight
    if (h === 0) return // hidden: the width observer repeats this when the box shows
    field.style.height = `${Math.min(h, FIELD_MAX)}px`
    field.style.overflowY = h > FIELD_MAX ? 'auto' : 'hidden'
  }
  /** Every write of the field's text goes through here: the height follows it. */
  function setText(v: string): void { field.value = v; grow() }
  if (typeof ResizeObserver !== 'undefined') {
    let lastW = -1
    sizeRo = new ResizeObserver(entries => {
      const w = entries[entries.length - 1]!.contentRect.width
      if (w === lastW) return
      lastW = w
      if (w > 0) grow()
    })
    sizeRo.observe(field)
  }

  const paintEnabled = (): void => {
    field.disabled = !enabled
    pick.disabled = !enabled
    sendBtn.disabled = !enabled || busy || emptySend()
    pollBtn.disabled = !enabled
    clipBtn.disabled = !enabled
    form.setEnabled(enabled)
    paintReply()
    paintEdit()
    field.setAttribute('aria-label', enabled ? words.label.on : words.label.off)
    note.textContent = enabled ? '' : SAY_OFF_NOTE
    sendBtn.title = enabled ? '' : 'Ninguém ouve ainda'
    element.classList.toggle('off', !enabled)
  }

  const paintPick = (): void => {
    pick.setOptions([{ value: '', label: 'todos' }, ...names.map(n => ({ value: n, label: n }))])
    setPicked(picked())
  }
  paintPick()
  // The box starts with nothing to send: the round button is off from the first frame, not only after the first size read.
  paintEnabled()

  /** The chips changed: the placeholder says the text is optional while there is a file. */
  function paintFiles(): void { if (enabled) paintEnabled() }

  /** What the box holds; during a send, what it will hold if that goes through. While it edits, the draft it keeps and the edit. */
  const capture = (): ComposerDraft => {
    const files = box?.unsent() ?? []
    const poll = form.capture()
    const before = addressed?.done && picked() === addressed.set ? { pickedBefore: addressed.before } : {}
    if (editing) {
      const { text, reply, quote } = editing.kept
      return { text, picked: picked(), reply, quote, ...before, files, poll, edit: { seq: editing.seq, text: field.value, from: editing.from } }
    }
    return {
      text: sending ? textLeft(sending.text, field.value, sending.files) : field.value,
      picked: sending?.picked === picked() ? '' : picked(),
      reply: sending && sending.reply === replying ? undefined : replying,
      quote: sending && sending.quote === quoting ? undefined : quoting,
      ...before,
      files, poll, edit: undefined,
    }
  }

  /** Enter while editing: the new text is asked of the daemon; `answered` turns the edit into a correction, any other refusal stays in the box. */
  const saveEdit = async (): Promise<void> => {
    const e = editing
    if (!e || !opts.edit || busy || !enabled) return
    const done = work.begin('edit', 'edição sendo salva')
    const text = field.value.trim()
    busy = true
    sendBtn.disabled = true
    error.hidden = true
    try {
      await opts.edit.save(e.seq, text)
      if (editing === e) { leaveEdit(); opts.changed?.() }
    } catch (err) {
      if ((err as { code?: string }).code === 'answered' && editing === e) {
        leaveEdit()
        opts.edit.answered(e.seq, text)
        opts.changed?.()
      } else {
        error.textContent = AMEND_TEXT.failed(amendWhy((err as { code?: string }).code, (err as Error).message))
        error.hidden = false
      }
    } finally { done() }
    busy = false
    paintEnabled()
    if (enabled) field.focus()
  }

  const submit = async (): Promise<void> => {
    if (editing) { await saveEdit(); return }
    let text = field.value.trim()
    const files = box?.sources() ?? []
    // An empty Enter with held speeches delivers them now.
    if (text === '' && files.length === 0 && !quoting && !busy && enabled && (opts.pending?.count() ?? 0) > 0) { opts.pending!.sendNow(); return }
    if ((text === '' && files.length === 0 && !quoting) || !enabled) return
    // The speech before is still on its way (its line may already show): this Enter is kept, not dropped, and goes after it.
    if (busy) { if (sending) sendAfter = true; return }
    // "/" at the very start: a command of the channel runs (with the rest of the line as its argument), `//x` is the speech "/x",
    // any other line that starts with "/" is a speech as it is.
    const line = parseSlashLine(field.value, slashIds())
    if (line.kind === 'literal') text = line.text.trim()
    else if (line.kind === 'command' && files.length === 0) { runSlash(line.id, line.arg); return }
    // `/enquete` is the command of the poll form, not a speech: the command is consumed, a question after it goes into the form.
    const asked = opts.poll && files.length === 0 ? pollCommand(text) : undefined
    if (asked) { setText(''); error.hidden = true; close(); form.show(asked.question); return }
    // The target row says why; the text stays.
    if (nobody) return
    error.hidden = true
    // The speech answered is the one shown when Enter was pressed (a click on another "Responder" meanwhile is the next one's).
    const answering = replying
    // The same for an outside quote: its link goes in the body, before the text.
    const quoted = quoting
    const typed = text
    text = quotedBody(text, quoted)
    // The delayed send: a speech without files waits in the conversation (files go at once: a staged print is deleted when the box lets go of it).
    // Holding never makes the box busy (the next Enter must be accepted); only the send to the daemon does (holdOrSend).
    // What is sent is what the box had when Enter was pressed; what changes meanwhile is the next speech's, and stays.
    const to = pick.value
    sending = { text: field.value, picked: to, reply: answering, quote: quoted, files: files.length }
    const done = work.begin('send', 'envio em andamento')
    box?.sending()
    let outcome: 'held' | 'sent' | undefined
    let failed: Error | undefined
    try {
      outcome = await holdOrSend(
        b => { busy = b; if (b) sendBtn.disabled = true },
        () => files.length === 0 && (opts.pending?.hold({ text, to: addresseesOf(to, text, names), pick: to, ...(answering ? { reply: answering } : {}) }) ?? false),
        async () => { await opts.send(text, addresseesOf(to, text, names), files.length ? files : undefined, answering?.seq) },
      )
    } catch (e) { failed = e as Error }
    const left = capture()
    sending = undefined
    const again = sendAfter && !failed
    sendAfter = false
    done()
    if (failed) {
      box?.unsend()
      // A refusal in the host's own words (a conversation of two: "o agente está ocupado") is shown as it is.
      error.textContent = (failed as { refusal?: unknown }).refusal === true ? failed.message : `Não consegui enviar: ${failed.message}`
      error.hidden = false
    } else {
      if (typed !== '') opts.sent?.(typed)
      walker.reset()
      const caret = Math.max(0, field.selectionStart - (field.value.length - left.text.length))
      setText(left.text)
      field.setSelectionRange(caret, caret)
      // What the sent quote had set goes with it, and the person's own recipient from before it comes back.
      // A quote that came in meanwhile is the next speech's, and keeps the recipient it set.
      const own = addressed?.done ? addressed : undefined
      const next = left.picked !== '' || !own ? left.picked : left.quote !== undefined ? own.set : quoted && to === own.set ? own.before : ''
      if (left.quote === undefined) addressed = undefined
      setPicked(next)
      replying = left.reply
      quoting = left.quote
      paintReply()
      if (outcome === 'sent') box?.sent(); else box?.unsend()
      opts.changed?.()
      if (outcome === 'held') { field.focus(); return }
    }
    paintEnabled()
    if (enabled) field.focus()
    // The Enter kept meanwhile sends what the box holds now (the guards above run again: an emptied box sends nothing).
    if (again && !editing && (field.value.trim() !== '' || quoting || (box?.sources().length ?? 0) > 0)) void submit()
  }

  const isOpen = (): boolean => !list.hidden
  const slashIds = (): ReadonlySet<SlashId> => {
    const ids = new Set<SlashId>(opts.slash?.ids() ?? [])
    if (opts.poll) ids.add('poll'); else ids.delete('poll')
    return ids
  }
  /** Runs a "/" command: the field is emptied (the draft with it), `poll` opens the form with the argument as its question. */
  const runSlash = (id: SlashId, arg: string): void => {
    walker.reset()
    setText('')
    error.hidden = true
    close()
    opts.changed?.()
    if (id === 'poll') form.show(arg)
    else opts.slash?.run(id, arg)
  }
  const walker = createHistoryWalker()

  /** ↑/↓ in the field walk the person's own sent speeches (the mention list, when open, has the arrows before this). */
  const walkHistory = (ev: KeyboardEvent): void => {
    if (!opts.history || ev.isComposing || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey || !enabled || editing) return
    // The arrows are the walker's only when it can use them: nothing measured (no layout read) otherwise.
    if (ev.key === 'ArrowDown' ? !walker.walking : opts.history().length === 0) return
    const place = caretPlace(field)
    const next = ev.key === 'ArrowUp' ? walker.up(opts.history(), field.value, place) : walker.down(field.value, place)
    if (next === undefined) return
    ev.preventDefault()
    setText(next)
    field.setSelectionRange(next.length, next.length)
    error.hidden = true
    opts.changed?.()
  }

  /** Ctrl+↑: the box answers the newest speech of another member (the path of "Responder"). */
  const answerLast = (ev: KeyboardEvent): void => {
    if (ev.isComposing || ev.shiftKey || ev.altKey || ev.metaKey || !enabled || editing) return
    const d = opts.lastOther?.()
    if (!d) return
    ev.preventDefault()
    api.reply(d)
  }

  const close = (): void => {
    list.hidden = true
    list.replaceChildren()
    options = []
    trigger = undefined
    field.removeAttribute('aria-activedescendant')
    field.removeAttribute('aria-controls')
  }

  const paintActive = (): void => {
    list.querySelectorAll('[role="option"]').forEach((o, i) => o.setAttribute('aria-selected', String(i === active)))
    const cur = list.children[active] as HTMLElement | undefined
    if (cur) { field.setAttribute('aria-activedescendant', cur.id); cur.scrollIntoView?.({ block: 'nearest' }) } else field.removeAttribute('aria-activedescendant')
  }

  const place = (): void => {
    if (!trigger) return
    const spot = caretSpot(field, trigger.start)
    const w = list.offsetWidth
    list.style.left = `${Math.max(0, Math.min(spot.left, element.clientWidth - w - 8))}px`
    // Above the caret's line: the box sits at the foot of the pane, so there is no room below it.
    list.style.bottom = `${Math.max(0, element.clientHeight - spot.top + 2)}px`
  }

  const choose = (i: number): void => {
    const o = options[i]
    if (!o || !trigger) return
    if (trigger.mark === '/') {
      const next = completeSlash(field.value, o.token)
      setText(next.text)
      field.setSelectionRange(next.caret, next.caret)
      close()
      dismissedAt = -1
      error.hidden = true
      field.focus()
      opts.changed?.()
      return
    }
    const next = applyPick(field.value, trigger, field.selectionStart, o.token, trigger.mark)
    setText(next.text)
    field.setSelectionRange(next.caret, next.caret)
    close()
    dismissedAt = -1
    error.hidden = true
    field.focus()
    opts.changed?.()
  }

  /** The rows the trigger asks for: the members for `@` ("todos" first), the open channels for `#`. */
  const rowsFor = (t: NonNullable<typeof trigger>): Row[] => t.mark === '/' && opts.commands
    ? filterCommands(t.term, opts.commands()).map(c => ({ label: `/${c.name}`, mark: c.hint, token: c.name, all: false }))
    : t.mark === '/'
    ? filterSlash(t.term, slashIds()).map(c => ({ label: `/${c.name}`, mark: c.hint, token: c.name, all: false }))
    : t.mark === '@'
    ? withIdentities(filterMentionOptions(t.term, names), names, identities).map(({ o, ident }) => ({
      label: o.all ? MENTION_TEXT.everyone : o.name, mark: o.all ? '' : marks.get(o.name) ?? '', token: mentionToken(o.name, names), all: o.all, ...(ident ? { ident } : {}),
    }))
    : filterChannelOptions(t.term, opts.channels?.() ?? []).map(c => ({ label: `#${c.name}`, mark: c.current ? HASH_TEXT.current : '', token: c.name, all: false }))

  /** Opens, refreshes or closes the list for the `@` or `#` the caret is in. */
  const refresh = (): void => {
    const caretOnly = enabled && field.selectionStart === field.selectionEnd
    const sl = caretOnly ? slashTrigger(field.value, field.selectionStart) : undefined
    const t = sl ? { mark: '/' as const, start: 0, term: sl.term } : caretOnly ? listTrigger(field.value, field.selectionStart) : undefined
    if (!t) { dismissedAt = -1; close(); return }
    if (t.start === dismissedAt) { close(); return }
    const found = rowsFor(t)
    if (found.length === 0) { close(); return }
    const same = trigger !== undefined && trigger.start === t.start && trigger.mark === t.mark && isOpen()
    trigger = t
    options = found
    list.classList.toggle('commands', t.mark === '/' && opts.commands !== undefined)
    list.setAttribute('aria-label', t.mark === '/' && opts.commands ? SLASH_TEXT.commandsLabel : t.mark === '/' ? SLASH_TEXT.listLabel : t.mark === '@' ? MENTION_TEXT.listLabel : HASH_TEXT.listLabel)
    if (!same || active >= found.length) active = 0
    list.replaceChildren(...found.map((o, i) => {
      const li = el('li', `ch-mention-opt${o.all ? ' all' : ''}`)
      li.id = `${listId}-${i}`
      li.setAttribute('role', 'option')
      // The "@" list of members: the engine's icon in a fixed column, empty for "todos" and for a member whose engine is unknown.
      if (t.mark === '@') li.append(engineCell(o.ident), markCell(o.ident))
      li.append(el('span', 'ch-mention-name', o.label))
      if (o.mark !== '') li.append(el('span', 'ch-mention-mark', o.mark))
      // mousedown would blur the field; the choice is taken on click.
      li.addEventListener('mousedown', ev => ev.preventDefault())
      li.addEventListener('click', () => (t.mark === '/' && !opts.commands ? runSlashRow(i) : choose(i)))
      return li
    }))
    list.hidden = false
    field.setAttribute('aria-controls', listId)
    paintActive()
    place()
  }

  field.addEventListener('keydown', ev => {
    if (isOpen() && !ev.isComposing) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault()
        active = (active + (ev.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length
        paintActive()
        return
      }
      // In the "/" list Enter runs the command and Tab completes its name; in the others both pick.
      // A command of the other one is only a word of the speech: Enter picks it, and once it is written whole it goes as any speech.
      const whole = trigger?.mark === '/' && opts.commands !== undefined && options[active]?.token === trigger.term
      if (ev.key === 'Enter' && !ev.shiftKey && whole) { ev.preventDefault(); close(); void submit(); return }
      if (ev.key === 'Enter' && !ev.shiftKey && trigger?.mark === '/' && !opts.commands) { ev.preventDefault(); runSlashRow(active); return }
      if ((ev.key === 'Enter' && !ev.shiftKey) || ev.key === 'Tab') { ev.preventDefault(); choose(active); return }
    }
    if (ev.key === 'Escape' && !ev.isComposing) {
      // Layered: the open list, then the reply (the text stays), then the field gives up the focus.
      ev.preventDefault(); ev.stopPropagation()
      const interrupt = field.value.trim() === '' && opts.interrupt?.can() === true
      const layer = escLayer({ listOpen: isOpen(), replying: replying !== undefined || quoting !== undefined, editing: editing !== undefined, pending: (opts.pending?.count() ?? 0) > 0, interrupt })
      if (layer === 'list') { dismissedAt = trigger?.start ?? -1; close() } else if (layer === 'edit') cancelEdit()
      else if (layer === 'pending') { const back = opts.pending!.popLast(); if (back) api.takeBack(back) }
      else if (layer === 'reply') cancelReply(); else if (layer === 'interrupt') opts.interrupt!.run(); else field.blur()
      return
    }
    if (ev.key === 'ArrowUp' && ev.ctrlKey) { answerLast(ev); return }
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { walkHistory(ev); return }
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return
    const caret = field.selectionStart
    if (backslashBreak(field.value, caret, field.selectionEnd)) {
      ev.preventDefault()
      field.setSelectionRange(caret - 1, caret)
      if (!document.execCommand('insertText', false, '\n')) {
        field.setRangeText('\n', caret - 1, caret, 'end')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return
    }
    ev.preventDefault()
    void submit()
  })
  const runSlashRow = (i: number): void => {
    const id = SLASH_ID_OF.get(options[i]?.token ?? '')
    if (id) runSlash(id, slashArg(field.value))
  }
  replyX.addEventListener('click', () => { cancelReply(); if (enabled) field.focus() })
  editX.addEventListener('click', () => { cancelEdit(); if (enabled) field.focus() })
  field.addEventListener('input', () => { grow(); error.hidden = true; walker.edited(field.value); refresh(); opts.changed?.() })
  field.addEventListener('keyup', ev => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) refresh() })
  field.addEventListener('click', refresh)
  field.addEventListener('blur', () => { close() })
  sendBtn.addEventListener('click', () => void submit())
  clipBtn.addEventListener('click', () => { if (enabled && box) void box.pick().finally(() => field.focus()) })
  // Ctrl+V of a print or of copied files: chips, and the focus stays in the field. Plain text pastes as always.
  field.addEventListener('paste', ev => { if (enabled && box?.paste(ev)) ev.preventDefault() })
  pollBtn.addEventListener('click', () => form.show())
  const toggleEmoji = (): void => {
    if (!enabled) return
    if (emojiPicker?.isOpen) { emojiPicker.close(); return }
    emojiPicker = openEmojiPicker(element, emoji => {
      const a = field.selectionStart, b = field.selectionEnd
      field.setRangeText(emoji, a, b, 'end')
      grow()
      error.hidden = true
      walker.edited(field.value)
      opts.changed?.()
    }, () => { emojiPicker = undefined; if (enabled) field.focus() })
  }
  emojiBtn.addEventListener('click', toggleEmoji)
  if (menued) {
    const menuRows = (): ContextMenuRow[] => composeRows({ attach: box ? CLIP_TITLE : undefined, poll: opts.poll !== undefined, enabled, editing: editing !== undefined }, {
      attach: () => { if (enabled && box && !editing) void box.pick().finally(() => field.focus()) },
      emoji: toggleEmoji,
      poll: () => { if (enabled && !editing) form.show() },
    })
    const openMenu = (x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[]): void => opts.menu!.open(x, y, rows ?? menuRows(), opener)
    pinBar = opts.menu!.bar({
      surface: { id: COMPOSE_SURFACE_ID, label: COMPOSE_SURFACE_LABEL },
      label: COMPOSE_TEXT.bar,
      moreLabel: COMPOSE_TEXT.plus,
      entries: () => menuRows() as ReturnType<HostBarOptions['entries']>,
      openMenu,
      actions: COMPOSE_ACTION,
    })
    pinSig = `${enabled}|${editing !== undefined}`
    pinBar.element.classList.add('ch-say-pins')
    head.classList.add('with-pins')
    head.append(pinBar.element)
  }

  const api: Composer = {
    element,
    setMembers(next) {
      form.membersChanged() // by id: it may have something to check even with the same names
      if (next.length === names.length && next.every((n, i) => n === names[i])) return
      names = next
      paintPick()
      addressQuote()
    },
    setMarks(next) { marks = next },
    setIdentities(next) { identities = next },
    setAudience(n) {
      const next = n > 0
      if (next === enabled) return
      enabled = next
      paintEnabled()
    },
    setAddressing(on) {
      if (on === addressing) return
      addressing = on
      paintTo()
    },
    setPartner(name) {
      if (name === partner) return
      partner = name
      words = sayWords(name)
      paintEnabled()
    },
    setReserved(band) {
      reservedRun = band?.end
      const text = band?.text ?? ''
      if (reservedBand.hidden === (band === undefined) && reservedText.textContent === text) return
      reservedBand.hidden = band === undefined
      reservedText.textContent = text
      element.classList.toggle('reserved', band !== undefined)
    },
    dispose() { sizeRo?.disconnect(); pinBar?.dispose() },
    snapshot: () => ({
      text: field.value, picked: pick.value, options: pick.options.map(o => o.value), error: error.hidden ? '' : error.textContent ?? '', busy,
      enabled, placeholder: field.placeholder, label: field.getAttribute('aria-label') ?? '', note: note.textContent ?? '',
      mention: {
        open: isOpen(),
        mark: isOpen() ? trigger?.mark ?? '' : '',
        rows: [...list.children].map(li => ({ name: li.querySelector('.ch-mention-name')?.textContent ?? '', mark: li.querySelector('.ch-mention-mark')?.textContent ?? '' })),
        active,
      },
      poll: form.snapshot(),
      attach: { ...(box?.snapshot() ?? { chips: [], notes: [], room: '' }), clip },
      reply: replying ? { seq: replying.seq, text: replyBar.textContent ?? '', snippet: replying.snippet } : null,
      quote: quoting ? { ...quoting, line: replyBar.textContent ?? '' } : null,
      edit: editing ? { seq: editing.seq, text: editBar.textContent ?? '' } : null,
    }),
    reply(draft, text) {
      if (!enabled) return false
      // A speech answered while one is edited: the edit ends first (the answer is the box's, the edit was a visit).
      if (editing) leaveEdit()
      replying = draft
      quoting = undefined
      unaddress()
      paintReply()
      if (text !== undefined) {
        walker.reset()
        setText(text)
        field.setSelectionRange(text.length, text.length)
      }
      error.hidden = true
      field.focus()
      opts.changed?.()
      return true
    },
    quote(q) {
      if (!enabled) return false
      if (editing) leaveEdit()
      if (quoting?.link !== q.link) unaddress()
      quoting = cleanQuote(q)
      replying = undefined
      addressQuote()
      paintReply()
      const text = textWithDraft(field.value, q)
      if (text !== field.value) {
        walker.reset()
        setText(text)
        field.setSelectionRange(text.length, text.length)
      }
      error.hidden = true
      field.focus()
      opts.changed?.()
      return true
    },
    cancelReply,
    edit(seq, text) {
      if (!enabled || !opts.edit) return false
      // The box keeps what it had (its draft) while it edits: the text and the answer come back with the edit's end, and never
      // go to the draft store as the edit's text.
      const kept: BoxDraft = editing ? editing.kept : { text: field.value, ...answerOf() }
      walker.reset()
      replying = undefined
      quoting = undefined
      paintReply()
      editing = { seq, kept, from: text }
      setText(text)
      field.setSelectionRange(text.length, text.length)
      paintEdit()
      error.hidden = true
      close()
      field.focus()
      return true
    },
    cancelEdit,
    draft: () => (editing ? editing.kept : { text: field.value, ...answerOf() }),
    restore(d) {
      if (editing) { editing = undefined; paintEdit() }
      walker.reset()
      setText(d.text)
      field.setSelectionRange(d.text.length, d.text.length)
      replying = d.reply
      const next = d.reply ? undefined : d.quote
      if (next?.link !== quoting?.link) unaddress()
      quoting = next
      addressQuote()
      paintReply()
    },
    pendingChanged() { pendHint.hidden = (opts.pending?.count() ?? 0) === 0 },
    setSettings(strip) {
      if (settings === strip) return
      settings = strip
      paintFootLine()
    },
    setFacts(next) {
      if (facts === next) return
      facts = next
      paintFootLine()
    },
    commandsChanged(tell) { tellSlash = tell; paintPlaceholder(); if (isOpen() && trigger?.mark === '/') refresh() },
    alert(text) {
      error.textContent = text ?? ''
      error.hidden = text === undefined
    },
    takeBack(s) {
      leaveEdit()
      walker.reset()
      const text = joinBack(s.text, field.value)
      setText(text)
      field.setSelectionRange(text.length, text.length)
      if (s.pick === '' || names.includes(s.pick)) pick.value = s.pick
      if (s.reply) { replying = s.reply; quoting = undefined; unaddress(); paintReply() }
      error.hidden = true
      opts.changed?.()
      if (enabled) field.focus()
    },
    openPoll(question) { if (enabled && opts.poll) form.show(question) },
    pollOpen: () => form.isOpen(),
    setTarget(row, none = false) {
      if (row === targetRow && none === nobody) return
      nobody = none
      targetRow?.remove()
      targetRow = row
      if (row) head.before(row)
      element.classList.toggle('bcast', row !== undefined)
      form.targetChanged()
      paintTo()
      paintEnabled()
    },
    drop(dt) {
      if (!enabled || !box) return 'off'
      return box.drop(dt) ? 'added' : 'no-file'
    },
    focus: () => field.focus(),
    address(name) {
      if (!enabled || !names.includes(name)) return
      pick.value = name
      field.focus()
    },
    pending() {
      const { text, picked: to, reply, quote, files, edit } = capture()
      const said = text.trim() !== ''
      // Whom it is to and what it answers or quotes are part of it, but nothing to lose by themselves.
      const about = [to, reply?.seq, quote?.link]
      return [
        ...work.field('text', JSON.stringify([text, ...about]), said && opts.textKept?.() !== true ? 'mensagem não enviada' : undefined),
        ...work.field('files', JSON.stringify([files.map(f => f.path), ...(said ? [] : about)]),
          files.length === 0 ? undefined : files.length === 1 ? 'anexo não enviado' : 'anexos não enviados'),
        ...work.field('edit', JSON.stringify(edit ? [edit.seq, edit.text] : []),
          edit && edit.text.trim() !== edit.from.trim() ? 'edição não salva' : undefined),
        ...form.pending(),
      ]
    },
    capture,
    putBack(draft) {
      if ((draft.files.length > 0 && !box) || (draft.poll && !opts.poll) || (draft.edit && !opts.edit)) return false
      editing = undefined
      walker.reset()
      setText(draft.text)
      setPicked(draft.picked)
      replying = draft.reply
      quoting = draft.reply ? undefined : draft.quote
      // The recipient came with the draft: the quote does not set it again, and gives back what it had taken the place of.
      addressed = quoting?.card?.to === undefined ? undefined : { link: quoting.link, before: draft.pickedBefore ?? '', set: draft.pickedBefore === undefined ? '' : draft.picked, done: true }
      paintReply()
      box?.restore(draft.files)
      if (draft.poll) form.restore(draft.poll)
      if (draft.edit) {
        editing = { seq: draft.edit.seq, kept: { text: draft.text, ...answerOf() }, from: draft.edit.from }
        replying = undefined
        quoting = undefined
        paintReply()
        setText(draft.edit.text)
      }
      paintEnabled()
      return true
    },
  }
  return api
}
