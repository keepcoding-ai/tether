// The Browser desk's empty state: a "Nova guia" button and one box where the person types an address or path. Enter does what a
// new tab and the address bar do together: open her blank tab, then send it the text as typed (the same `go` the bar uses, which
// owns reading http(s), localhost and file paths). No reading of the text happens here.
import type { GoOutcome } from './ipc.ts'

export const EMPTY_DESK_NEW_TAB = 'Nova guia'
export const EMPTY_DESK_TITLE = 'Navegador'
export const EMPTY_DESK_SUBTITLE = 'Abra um site, um endereço local ou uma página HTML do seu computador'
export const EMPTY_DESK_SUBMIT = 'Abrir'
export const EMPTY_DESK_ADDRESS_HINT = 'Digite uma URL ou caminho de arquivo…'
export const EMPTY_DESK_ADDRESS_LABEL = 'Endereço ou caminho da nova guia'

export interface EmptyDeskDeps {
  /** Opens her blank tab (the one the "+" opens); its id, or undefined when it did not open. */
  openBlank(): Promise<string | undefined>
  /** The bar's own submit on that tab. */
  go(tabId: string, raw: string): Promise<GoOutcome>
}

export type EmptyDeskResult =
  | { kind: 'blank'; tabId: string | undefined }
  /** Text was typed but the blank tab did not open: nothing was sent anywhere. */
  | { kind: 'not-opened' }
  | { kind: 'went'; tabId: string; outcome: GoOutcome }

export const EMPTY_DESK_NOT_OPENED = 'Não consegui abrir uma guia. Tente de novo.'
export const EMPTY_DESK_LOST = 'A guia fechou antes de abrir o endereço. Tente de novo.'
export const EMPTY_DESK_NOT_HELD = 'Esta guia não aceita endereço agora. Tente de novo.'

/**
 * What the box says when the text did not open: undefined when it did, or when the new tab itself shows the refusal (a refused
 * address stays in that tab's field, marked). Nothing is dropped without a word: the box keeps what was typed.
 */
export function emptyDeskNote(r: EmptyDeskResult): string | undefined {
  if (r.kind === 'not-opened') return EMPTY_DESK_NOT_OPENED
  if (r.kind !== 'went') return undefined
  if (r.outcome === 'ok' || r.outcome === 'bad-url') return undefined
  return r.outcome === 'not-held' ? EMPTY_DESK_NOT_HELD : EMPTY_DESK_LOST
}

/** Empty box (or only blanks): a blank tab. Otherwise the text, untouched, goes to the new tab as the bar would send it. */
export async function submitFromEmptyDesk(text: string, deps: EmptyDeskDeps): Promise<EmptyDeskResult> {
  const tabId = await deps.openBlank()
  if (text.trim() === '') return { kind: 'blank', tabId }
  if (!tabId) return { kind: 'not-opened' }
  return { kind: 'went', tabId, outcome: await deps.go(tabId, text) }
}
