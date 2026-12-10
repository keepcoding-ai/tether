// The "+" menu of the channel's box and the pins on its "para" row, as one surface of the app's menu system (menu manifesto: the
// row's pins are the menu's strip, the "+" opens the same menu without the strip). Pure: no DOM. The composer (composer.ts) says
// what the box can do now and what each row does; this says which rows there are, in which sections, with which stable ids and
// which are pinned by default (Emoji as an icon, Enquete as icon and text). The app's host draws the rows (menu-tree.ts) and the
// row of pins (action-bar.ts); the person's marks live under the surface id, so a pin holds for every channel.
import type { ContextMenuRow, ContextMenuSurface } from '../../../app/renderer/ext-api.ts'
import { EXT_ID } from '../manifest.ts'

/** The name of the box's surface inside the extension (the core keeps it as `ext:channels:compose`). */
export const COMPOSE_MENU = 'compose'
export const COMPOSE_SURFACE_ID = `ext:${EXT_ID}:${COMPOSE_MENU}`
/** The plain name the quick-actions screen lists the surface by. */
export const COMPOSE_SURFACE_LABEL = 'Canais: caixa de escrever'

/** The surface of the box's menu: with its strip of pins (a menu of its own) or without it (the "+": the "para" row is the strip). */
export function composeSurface(strip: boolean): ContextMenuSurface {
  return { menu: COMPOSE_MENU, preset: true, label: COMPOSE_SURFACE_LABEL, ...(strip ? {} : { strip: false }) }
}

/** The stable ids of the box's actions: what the marks refer to, never the labels. */
export const COMPOSE_ID = {
  attach: 'channels.compose.attach',
  emoji: 'channels.compose.emoji',
  poll: 'channels.compose.poll',
} as const

/** The `data-action` each pin carries (the hook the box's styles, the emoji picker and the tests know it by). */
export const COMPOSE_ACTION: Readonly<Record<string, string>> = {
  [COMPOSE_ID.attach]: 'ch-attach',
  [COMPOSE_ID.emoji]: 'ch-emoji',
  [COMPOSE_ID.poll]: 'ch-poll',
}

export const COMPOSE_TEXT = {
  plus: 'Anexar, emoji e enquete',
  bar: 'Ações da caixa',
  attachHeading: 'Anexar',
  talkHeading: 'Conversa',
  attach: 'Arquivo ou imagem',
  emoji: 'Emoji',
  poll: 'Enquete',
  pollTip: 'Abrir enquete (/enquete)',
} as const

/** What the box can do now. */
export interface ComposeMenuInput {
  /** The box takes files (the host gave the attach deps): the row's tip (how else a file goes in), or undefined for no row. */
  attach: string | undefined
  /** The box opens polls (the host gave the poll). */
  poll: boolean
  /** Someone hears (the field is on). */
  enabled: boolean
  /** The box edits a speech of her own: files and polls wait, the emoji still writes. */
  editing: boolean
}

/** What each row does. */
export interface ComposeActs {
  attach(): void
  emoji(): void
  poll(): void
}

/** The rows of the "+" menu: "Anexar" (files), then "Conversa" (emoji, poll). Emoji and Enquete are pinned by default. */
export function composeRows(i: ComposeMenuInput, a: ComposeActs): ContextMenuRow[] {
  const rows: ContextMenuRow[] = []
  const off = !i.enabled
  if (i.attach !== undefined) {
    rows.push({ heading: COMPOSE_TEXT.attachHeading })
    rows.push({ id: COMPOSE_ID.attach, icon: 'paperclip', label: COMPOSE_TEXT.attach, tip: i.attach, hint: 'Ctrl+V', ...(off || i.editing ? { disabled: true } : {}), run: () => a.attach() })
  }
  rows.push({ heading: COMPOSE_TEXT.talkHeading })
  rows.push({ id: COMPOSE_ID.emoji, icon: 'smiley', label: COMPOSE_TEXT.emoji, pin: 'icon', pinAt: 1, ...(off ? { disabled: true } : {}), run: () => a.emoji() })
  if (i.poll) rows.push({ id: COMPOSE_ID.poll, icon: 'chart-bar', label: COMPOSE_TEXT.poll, tip: COMPOSE_TEXT.pollTip, pin: 'primary', pinAt: 2, ...(off || i.editing ? { disabled: true } : {}), run: () => a.poll() })
  return rows
}
