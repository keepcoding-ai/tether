// The gesture of a card or row that stands for a target (an effort, a conversation): a plain click opens it, Alt peeks, Ctrl
// (Cmd on a Mac) peeks large. One rule for every surface that draws such a card, so the way to read the keys and the hints of
// the footer live in one place (the link piece's gesture of cards; the gesture of links in text is app/renderer/link-gesture-rules.ts).
// Pure: no DOM (unit-tested in test/unit/app.card-gesture.test.ts).

/** The modifier keys of a mouse event, as the DOM gives them. */
export interface CardKeys { altKey: boolean; ctrlKey: boolean; metaKey: boolean }

/** What a click on a card asks for: both false is the plain click (open). */
export interface CardHow { alt: boolean; ctrl: boolean }

/** The way a click on a card asks to open its target. Cmd counts as Ctrl. */
export const cardHow = (ev: CardKeys): CardHow => ({ alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey })

/** What the gesture does: a plain click opens; Ctrl peeks large (it wins over Alt); Alt peeks. */
export type CardAct = 'open' | 'peek' | 'peek-large'
export const cardAct = (how: CardHow): CardAct => (how.ctrl ? 'peek-large' : how.alt ? 'peek' : 'open')

/** The hints of the peek gestures, in the order they are shown (the footer's strip and a row's tooltip). */
export const CARD_PEEK_HINTS: readonly { keys: readonly string[]; text: string }[] = [
  { keys: ['Alt'], text: 'espia' },
  { keys: ['Ctrl'], text: 'espia ampliado' },
]

/** The peek hints as a line: "Alt espia · Ctrl espia ampliado". */
export const cardPeekLine = (): string => CARD_PEEK_HINTS.map(h => `${h.keys.join('+')} ${h.text}`).join(' · ')
