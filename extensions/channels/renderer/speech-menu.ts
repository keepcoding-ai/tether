// The menu and the hover bar of a speech, as one surface of the app's menu system (menu manifesto: the bar is the menu's strip
// of pins, the "⋯" opens the same menu without the strip). Pure: no DOM, no daemon. The pane (channel-pane.ts) gives what it
// knows of the speech and what each row does; this says which rows there are, with which stable ids, which are pinned by
// default (the bar as it always was: the five reactions, "Responder", "Copiar link", then the "⋯") and which can never be
// pinned ("Apagar"). The app's host draws the rows (menu-tree.ts) and the bar (action-bar.ts); a host with no surface of its
// own (the remote web client's flat menu) gets the same rows with the reactions laid out in the line.
import type { ContextMenuEntry, ContextMenuRow, ContextMenuSurface } from '../../../app/renderer/ext-api.ts'
import { EXT_ID } from '../manifest.ts'
import { reactionKey } from '../rules.ts'
import { AMEND_TEXT, PIN_TEXT, READ_TEXT } from './texts.ts'
import { FIVE } from './reactions.ts'
import { REF_TEXT } from './speech-refs.ts'

/** The name of the speech's surface inside the extension (the core keeps it as `ext:channels:speech`). */
export const SPEECH_MENU = 'speech'
/** The id of the surface the person's marks (pin, star, hide) of a speech's menu and bar are kept under. */
export const SPEECH_SURFACE_ID = `ext:${EXT_ID}:${SPEECH_MENU}`
/** The plain name the quick-actions screen lists the surface by. */
export const SPEECH_SURFACE_LABEL = 'Canais: fala'

/** The surface of a speech's menu: with its strip of pins (the right button) or without it (the bar's "⋯" and its groups: the bar is the strip). */
export function speechSurface(strip: boolean): ContextMenuSurface {
  return { menu: SPEECH_MENU, preset: true, label: SPEECH_SURFACE_LABEL, ...(strip ? {} : { strip: false }) }
}

/** The stable ids of the speech's actions: what the marks, the shortcuts and the state refer to, never the labels. */
export const SPEECH_ID = {
  /** The group of the reactions (`group:<label>`, menu-tree.ts). */
  reactGroup: 'group:Reagir',
  /** A reaction by the key of its emoji (`channels.react:👍`, the same id the pills' menu uses). */
  react: (key: string): string => `channels.react:${key}`,
  reactOther: 'channels.react-other',
  reply: 'channels.reply',
  copyLink: 'channels.copy-ref',
  /** Fixar / Desafixar are the two faces of one slot: the person's marks live under the slot. */
  pin: 'channels.pin',
  unpin: 'channels.unpin',
  copyText: 'channels.copy-text',
  copyMarkdown: 'channels.copy-markdown',
  /** Editar / Corrigir: two faces of one slot. */
  edit: 'channels.edit',
  fix: 'channels.fix',
  remove: 'channels.remove-speech',
  /** The group "Compartilhar com…" and one row per member (by its id: `dynamic`, no mark takes a member). */
  shareGroup: 'group:Compartilhar com…',
  share: (agent: string): string => `channels.share:${agent}`,
} as const

/** What the pane knows of the speech the menu is about. */
export interface SpeechMenuInput {
  /** Who spoke, as the heading names them ("você" for the person's own). */
  who: string
  /** The keys (`reactionKey`) of the reactions the person already gave: they are checked. */
  mine: ReadonlySet<string>
  /** The label of the key that opens the picker, beside "Outro emoji…". */
  reactKey: string
  /** The speech's address (`canal#12`), the hint of "Copiar link". */
  ref: string
  /** The person may react here (the channel is open and the view does more than read). */
  canReact: boolean
  /** The reactions are part of the conversation (ChatShape.reactions). Absent: yes. */
  reactions?: boolean
  /** The speech has an address to copy (ChatShape.channelRefs). Absent: yes. */
  canLink?: boolean
  /** The view answers a speech (its `say` carries a reply). */
  canReply: boolean
  /** She may pin the speech to the channel's top, and share it (the app's view, a live message); also where she was removed and only commands. */
  canPin: boolean
  pinned: boolean
  /** The speech is her own and live in the app's view: she may edit it (or correct it) and delete it. */
  own: boolean
  /** Somebody spoke after her speech: "Editar" becomes "Corrigir". */
  answered: boolean
  /** The host draws submenus (the app's menu does; the remote web client's does not): reactions go in "Reagir ›", else in the line. */
  nested: boolean
  /** The agent members she may share the speech with (the app's view, a live speech). Absent or empty: no "Compartilhar com…". */
  shareWith?: ReadonlyArray<{ id: string; name: string }>
}

/** What each row does. */
export interface SpeechActs {
  react(emoji: string): void
  reactOther(): void
  reply(): void
  copyLink(): void
  pin(on: boolean): void
  copyText(): void
  copyMarkdown(): void
  edit(): void
  fix(): void
  remove(): void
  /** Share the speech with this member. */
  share(agent: string): void
}

const heading = (who: string): ContextMenuRow => ({ heading: `Reagir à fala de ${who}` })

/** The five reactions and "Outro emoji…": the rows of "Reagir ›", or of the line when the host has no submenus. */
function reactRows(i: SpeechMenuInput, a: SpeechActs): ContextMenuEntry[] {
  const rows: ContextMenuEntry[] = FIVE.map(f => ({
    id: SPEECH_ID.react(reactionKey(f.emoji)),
    icon: '',
    // A submenu row wears the emoji as its glyph (the pin of the bar draws it alone); the line has no glyph, so the label carries it.
    ...(i.nested ? { glyph: f.emoji, label: f.label } : { label: `${f.emoji}  ${f.label}` }),
    tip: `${f.label} (${f.sense})`,
    checked: i.mine.has(reactionKey(f.emoji)),
    pin: 'icon' as const,
    run: () => a.react(f.emoji),
  }))
  // The key of the picker is written beside "Outro emoji…"; the digits 1-5 react from the speech itself (the picker lists them too).
  rows.push({ id: SPEECH_ID.reactOther, icon: i.nested ? 'smiley' : '', label: i.nested ? 'Outro emoji…' : '🙂  Outro emoji…', hint: i.reactKey, run: () => a.reactOther() })
  return rows
}

/**
 * The rows of a speech's menu, in order: "Reagir ›" (the five reactions and "Outro emoji…"), "Responder", then "Copiar link",
 * "Fixar mensagem" or "Desafixar", "Copiar texto", "Copiar como markdown", and her own speech's "Editar" (or "Corrigir") and
 * "Apagar". One who takes no part (`canReact` off) keeps the three copies, and the pin and the share where she commands. The rows' `pin` are the app's preset for the
 * surface: the bar looks as it always did until the person changes it.
 */
export function speechRows(i: SpeechMenuInput, a: SpeechActs): ContextMenuRow[] {
  // Blocks between separators: the reactions and "Responder", the copies and the pin, her own speech's two rows.
  const first: ContextMenuRow[] = []
  const answer: ContextMenuRow[] = []
  if (i.canReact) {
    if (i.reactions === false) first.push(heading(i.who))
    else if (i.nested) first.push({ id: SPEECH_ID.reactGroup, icon: 'smiley', label: 'Reagir', run: () => {}, children: [heading(i.who), ...reactRows(i, a)] })
    else first.push(heading(i.who), ...reactRows(i, a))
    if (i.canReply) (i.nested || i.reactions === false ? first : answer).push({ id: SPEECH_ID.reply, icon: 'arrow-u-up-left', label: REF_TEXT.reply, pin: 'icon', run: () => a.reply() })
  }
  // A speech with no address of its own (a conversation of two) has no link to copy.
  const second: ContextMenuRow[] = i.canLink === false ? [] : [{ id: SPEECH_ID.copyLink, icon: 'link', label: READ_TEXT.copyLink, hint: i.ref, pin: 'icon', run: () => a.copyLink() }]
  // Pin it to the top of the channel (her gesture of the app, any live speech): the strip and this speech change, nothing else.
  // Its two faces are one slot, so a mark of "Fixar mensagem" holds for "Desafixar".
  if (i.canPin) {
    second.push(i.pinned
      ? { id: SPEECH_ID.unpin, slot: SPEECH_ID.pin, icon: 'push-pin', label: PIN_TEXT.unpin, run: () => a.pin(false) }
      : { id: SPEECH_ID.pin, slot: SPEECH_ID.pin, icon: 'push-pin', label: PIN_TEXT.pin, run: () => a.pin(true) })
  }
  // Share it with a member that did not see it (her gesture of the app): a submenu of the members; the app's menu only.
  if (i.canPin && i.nested && i.shareWith?.length) {
    second.push({
      id: SPEECH_ID.shareGroup, icon: 'tray-arrow-up', label: 'Compartilhar com…', run: () => {},
      children: [{ heading: 'Compartilhar a fala com' }, ...i.shareWith.map((m): ContextMenuRow => ({ id: SPEECH_ID.share(m.id), icon: '', label: m.name, dynamic: true, run: () => a.share(m.id) }))],
    })
  }
  second.push({ id: SPEECH_ID.copyText, icon: 'clipboard-text', label: 'Copiar texto', run: () => a.copyText() })
  second.push({ id: SPEECH_ID.copyMarkdown, icon: 'clipboard-text', label: READ_TEXT.copyMarkdown, run: () => a.copyMarkdown() })
  // Her own speech: edit it while nobody answered, else "Corrigir" (the text comes back as a new speech that answers it); delete it
  // (asked first). "Apagar" is a danger that is never pinned: it is a row of the menu only (`dynamic`: no mark takes it).
  const own: ContextMenuRow[] = []
  if (i.canReact && i.own) {
    own.push(i.answered
      ? { id: SPEECH_ID.fix, slot: SPEECH_ID.edit, icon: 'pencil-simple', label: AMEND_TEXT.fix, run: () => a.fix() }
      : { id: SPEECH_ID.edit, slot: SPEECH_ID.edit, icon: 'pencil-simple', label: AMEND_TEXT.edit, run: () => a.edit() })
    own.push({ id: SPEECH_ID.remove, icon: 'trash', label: AMEND_TEXT.remove, danger: true, dynamic: true, run: () => a.remove() })
  }
  return [first, answer, second, own].filter(b => b.length > 0).flatMap((b, n): ContextMenuRow[] => (n === 0 ? b : ['sep', ...b]))
}
