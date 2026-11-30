// What a tab's pane would lose if it went away (app/renderer/pane-work.ts has the contract), only of the tether's own fields:
// the page is never read here. Each draft names the tab it belongs to and is a class of its own, so nothing else is taken for
// one; it lives in memory only, and giving it back never navigates or sends. Pure: the pane (renderer.ts) uses it.

/** The address being typed and not opened. */
export class AddressDraft {
  readonly tabId: string
  readonly text: string
  constructor(tabId: string, text: string) { this.tabId = tabId; this.text = text }
}

/** The notes to the agent not sent: the one on the card of the request `askId`, and what was left by requests that are over. */
export class NoteDraft {
  readonly tabId: string
  readonly askId: string
  readonly text: string
  readonly left: string
  constructor(tabId: string, askId: string, text: string, left: string) { this.tabId = tabId; this.askId = askId; this.text = text; this.left = left }
}

/** The page's address as the field opens with it. */
export const fieldText = (url: string): string => (url === 'about:blank' ? '' : url)

/**
 * The field says something she typed: neither what it opened with (the page may have moved on since) nor the page's address
 * now. An emptied field says nothing.
 */
export const addressTyped = (text: string, opened: string, url: string): boolean =>
  text.trim() !== '' && text !== opened && text !== fieldText(url)

/** Notes left by requests that are over, the older first; a blank one says nothing. */
export const joinNotes = (...notes: string[]): string => notes.filter(n => n.trim() !== '').join('\n\n')
