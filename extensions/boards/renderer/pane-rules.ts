// The tab's pure rules: which board a pane holds, what is saved in its params, and the words of the states in which the tab has no
// board to show. No DOM, no clock, no requests; the pane draws what these say. Nothing here imports zod (the screen must not load it).
import { BOARD_PREFIX } from '../manifest.ts'

/** A board's first pane is `board:<id>`; another place of the same board (a pad beside a tab) is `board:<id>@<place>`. */
export const boardPaneId = (board: string, place?: string): string => `${BOARD_PREFIX}${board}${place ? `@${place}` : ''}`

/** The board of a pane: from its saved params, else from its id (`board:<id>` or `board:<id>@<place>`). */
export function boardIdOf(params: unknown, paneId: string): string | undefined {
  const saved = (params as { boardId?: unknown } | null | undefined)?.boardId
  if (typeof saved === 'string' && saved !== '') return saved
  if (!paneId.startsWith(BOARD_PREFIX)) return undefined
  const id = paneId.slice(BOARD_PREFIX.length).split('@', 1)[0]
  return id ? id : undefined
}

/** What a tab saves of itself: the board, nothing else (the board is read again). */
export const boardParams = (board: string): Record<string, unknown> => ({ boardId: board })

/**
 * The feed reads big pages and goes on to the end: a list and a panel always, and a kanban whose cut holds a desk condition (the
 * daemon pages for every desk and the screen filters after, so the first small page may hold none of this desk's cards).
 * Any other kanban asks one small page per stage.
 */
export const seenWide = (view: string, filter: { desk?: readonly string[] | undefined }): boolean => view !== 'kanban' || (filter.desk?.length ?? 0) > 0

/** The tab's title while the board has not been read (or has no name). */
export const boardTitle = (name: string | undefined): string => name?.trim() || 'Quadro'

export type NoticeKind = 'loading' | 'gone' | 'failed' | 'offline'

/** The state of the reading as the feed knows it. */
export interface ReadState {
  status: 'loading' | 'ready' | 'gone' | 'failed'
  /** The cause (and the next step) of a failure, in the words the client wrote. */
  error?: string
  /** The connection to tetherd is away: the core's retry reads again by itself. */
  offline: boolean
  /** The pane has something to show already (a reading came). */
  has: boolean
}

export interface Notice { kind: NoticeKind; text: string; next: string; retry: boolean; blocks: boolean }

/** What the tab says about the state of its reading, or nothing when the board reads fine. */
export function noticeOf(board: string, s: ReadState): Notice | undefined {
  if (s.status === 'gone') {
    return { kind: 'gone', text: 'Este quadro foi apagado. As issues continuam onde estavam.', next: 'Feche esta guia, ou abra outro quadro pelo +.', retry: false, blocks: true }
  }
  if (s.offline) {
    return {
      kind: 'offline', blocks: !s.has, retry: true,
      text: `Sem conexão com o tetherd${s.has ? '; o que está na tela pode estar velho' : ''}.`,
      next: 'A leitura volta sozinha quando ele voltar; se quiser, tente de novo agora.',
    }
  }
  if (s.status === 'failed') {
    return { kind: 'failed', blocks: !s.has, retry: true, text: s.error || `Não consegui ler o quadro (${board}).`, next: 'Tente de novo; se persistir, olhe o log do tetherd.' }
  }
  if (s.status === 'loading' && !s.has) return { kind: 'loading', text: 'Lendo o quadro…', next: '', retry: false, blocks: true }
  return undefined
}
