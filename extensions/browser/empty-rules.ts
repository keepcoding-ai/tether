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
  | { kind: 'went'; tabId: string; outcome: GoOutcome }

/** Empty box (or only blanks): a blank tab. Otherwise the text, untouched, goes to the new tab as the bar would send it. */
export async function submitFromEmptyDesk(text: string, deps: EmptyDeskDeps): Promise<EmptyDeskResult> {
  const tabId = await deps.openBlank()
  if (text.trim() === '' || !tabId) return { kind: 'blank', tabId }
  return { kind: 'went', tabId, outcome: await deps.go(tabId, text) }
}
