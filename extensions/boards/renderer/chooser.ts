// The `+` (the chooser's type "Quadros", prefix `*`): rows, order and the way a board is created or opened from it. The rows come
// from the client's cache (complete once `list` ran; the events keep it so), so typing asks nobody. Nothing here touches the DOM or
// the app: `ChooserHost` is what it needs.
import type { ChoiceResolution, ChooserPlace, ChooserSource } from '../../../app/renderer/ext-api.ts'
import type { ChooserSourceItem } from '../../../app/renderer/chooser-types.ts'
import { BOARD_COMPONENT, BOARD_TAB } from '../manifest.ts'
import { lineOf, newBoardFilter, type Filter } from '../filter-rules.ts'
import type { BoardView } from './client.ts'
import { manyOf } from '../away-refs.ts'
import { boardPaneId, boardParams, boardTitle } from './pane-rules.ts'

const SECTION = { label: 'Quadros', icon: 'columns' } as const
export const NEW_ID = 'new'
export const FAILED_ID = 'unavailable'

export interface ChooserHost {
  /** The boards, newest first; reads the daemon only when the list is not complete yet. */
  boards(): Promise<BoardView[]>
  create(args: { name: string; filter: Filter }): Promise<BoardView>
  /** The board is born in a desk with issues (not a drawer, not a system desk): its first filter is "desta mesa". */
  inDesk(place: ChooserPlace): boolean
  /** The app's picker asking for a name: the text, or undefined when the person cancelled. */
  ask(): Promise<string | undefined>
  /** The board has a tab open: it is brought forward. */
  reveal(board: string): boolean
  names(slot: string): string
  /** The desks of this machine: a board's filter may name one, or a desk of another machine. */
  desks(): readonly { id: string; name: string }[]
}

export const typedOf = (query: string | undefined): string => (query ?? '').trim().replace(/\s+/g, ' ')
const words = (text: string): string[] => text.split(' ').filter((w) => w !== '')

/** "Criar quadro: <typed>" (primary) with text, "Novo quadro…" without. The typed text rides in the id: the chooser opens a row by id. */
export function createRow(typed: string): ChooserSourceItem {
  const base = { icon: 'plus', section: SECTION, keywords: ['quadro', 'criar', 'novo', 'nova', ...words(typed)] }
  // `items` is not told the place, and the popup's place can differ from the active pane: the sentence holds in both cases.
  if (typed === '') return { ...base, id: NEW_ID, name: 'Novo quadro…', hint: 'você dá o nome; começa com as issues desta mesa; fora de uma mesa, com as em aberto', button: { verb: 'create', name: 'quadro…' } }
  return { ...base, id: `${NEW_ID}:${typed}`, name: `Criar quadro: ${typed}`, hint: 'começa com as issues desta mesa; fora de uma mesa, com as em aberto', primary: true, button: { verb: 'create', name: `quadro: ${typed}` } }
}

/** One board: its name, and what it shows said as one sentence. */
export function boardRow(b: BoardView, names: (slot: string) => string, desks: readonly { id: string; name: string }[] = []): ChooserSourceItem {
  const deskName = (id: string): string => desks.find((d) => d.id === id)?.name ?? id
  return {
    id: b.id, name: b.name, icon: 'columns', section: SECTION, hint: lineOf(b.filter, names, deskName, manyOf(desks)),
    keywords: ['quadro', ...words(b.name.toLowerCase())], button: { verb: 'open', name: b.name },
  }
}

/** The tab to open for a board (the same the link opens). */
export function paneOptionsOf(board: string, name: string | undefined): { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> } {
  return { id: boardPaneId(board), component: BOARD_COMPONENT, tabComponent: BOARD_TAB, title: boardTitle(name), params: boardParams(board) }
}

export const refusalWords = (e: unknown): string => {
  const cause = (e instanceof Error ? e.message : String(e)).trimEnd()
  return `${cause}${/[.!?…]$/.test(cause) ? '' : '.'} Nada foi criado; o que você digitou continua no campo.`
}

export function boardChooser(host: ChooserHost, nameOf: (board: string) => string | undefined): ChooserSource {
  let failure = ''
  const rows = async (query: string | undefined): Promise<readonly ChooserSourceItem[]> => {
    const typed = typedOf(query)
    try {
      const boards = await host.boards()
      const desks = host.desks()
      failure = ''
      return [createRow(typed), ...boards.map((b) => boardRow(b, host.names, desks))]
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e)
      return [createRow(typed), {
        id: FAILED_ID, name: 'Não consegui listar os quadros', icon: 'warning', section: SECTION, keywords: words(typed),
        hint: failure.length > 90 ? `${failure.slice(0, 89)}…` : failure, button: { verb: 'open', name: 'o motivo' },
      }]
    }
  }

  const make = async (name: string, place: ChooserPlace): Promise<ChoiceResolution> => {
    try {
      const b = await host.create({ name, filter: newBoardFilter(host.inDesk(place)) })
      return { options: paneOptionsOf(b.id, b.name) } as ChoiceResolution
    } catch (e) {
      return { error: refusalWords(e) }
    }
  }

  return {
    remote: true,
    items: (query) => rows(query),
    open: async (id, place) => {
      if (id === FAILED_ID) return { error: `${failure || 'Não consegui ler os quadros.'} Confira o tetherd e abra o + de novo.` }
      if (id === NEW_ID) {
        const named = await host.ask()
        return named === undefined ? undefined : make(named, place)
      }
      if (id.startsWith(`${NEW_ID}:`)) return make(id.slice(NEW_ID.length + 1), place)
      if (host.reveal(id)) return { done: true }
      return { options: paneOptionsOf(id, nameOf(id)) } as ChoiceResolution
    },
  }
}
