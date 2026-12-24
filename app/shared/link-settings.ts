// The setting of what a plain click does on an address in text rendered to be read (a channel's speeches): the row the person
// starred in the link menu. Key, choices, default and the reader, shared by the core's settings node (core-settings.ts) and the
// renderer (link-menu-rules.ts, link-click-pref.ts), so the page, the menu and the click cannot drift. Pure.

/** settings.json key (core setting, section "Links"). */
export const PLAIN_CLICK_KEY = 'links.plainClick'

/**
 * `quick` (no star: the link is seen first in the quick view), then the link-menu actions a plain click may take on an
 * address, in the order the menu shows them.
 */
export const PLAIN_CLICK_CHOICES = ['quick', 'follow', 'browser-side', 'peek', 'view', 'browser', 'external', 'bridge'] as const
export type PlainClickChoice = (typeof PLAIN_CLICK_CHOICES)[number]
export const PLAIN_CLICK_LABELS: readonly string[] = ['Abrir na visão rápida', 'Abrir em guia, nesta mesa', 'Abrir ao lado, nesta mesa', 'Espiar, nesta mesa', 'Visualizar, nesta mesa', 'Abrir na mesa Browser', 'Navegador do sistema', 'Navegador conectado ao Bridge']

/** What the plain click does until the person stars another row. */
export const PLAIN_CLICK_DEFAULT: PlainClickChoice = 'quick'

/** The setting's value as a choice; anything missing or unknown is the default. */
export function normalizePlainClick(value: unknown): PlainClickChoice {
  return (PLAIN_CLICK_CHOICES as readonly unknown[]).includes(value) ? value as PlainClickChoice : PLAIN_CLICK_DEFAULT
}
