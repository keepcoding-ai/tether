// The board's tab (PaneType.tab): data and actions only, the core draws it (pane-tab.ts). The columns icon and the board's name.
import type { PaneTabSpec, PaneTabView } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { boardIdOf, boardTitle } from './pane-rules.ts'

export const CLOSE_LABEL = 'Fechar painel'

/** A board's tab: the icon and the name (the record's when it is known, else the pane's own title). */
export function boardTabView(paneTitle: string | undefined, name: string | undefined): PaneTabView {
  return { icon: 'columns', title: boardTitle(name ?? paneTitle) }
}

/** What the tab asks of the extension. */
export interface BoardTabHost {
  /** The name the client holds of the board (no request). */
  name(board: string): string | undefined
  /** `changed` runs when the board's record moves; the client's ONE listener per event serves every tab. */
  watch(board: string, changed: () => void): IDisposable
  close(paneId: string): void
  rename(board: string, name: string): void
}

export function boardTab(host: BoardTabHost): PaneTabSpec {
  return {
    describe: (pane) => {
      const board = boardIdOf(pane.params, pane.id)
      return boardTabView(pane.title, board ? host.name(board) : undefined)
    },
    onDidChange: (id, changed) => {
      const board = boardIdOf(undefined, id)
      return board ? host.watch(board, changed) : { dispose: () => {} }
    },
    close: { label: CLOSE_LABEL, run: (id) => { host.close(id) } },
    rename: {
      begin: (id) => {
        const board = boardIdOf(undefined, id)
        const name = board ? host.name(board) : undefined
        return name === undefined ? undefined : { value: name, aria: 'Nome do quadro', placeholder: 'Nome do quadro' }
      },
      commit: (id, value) => {
        const board = boardIdOf(undefined, id)
        if (board && value.trim() !== '') host.rename(board, value.trim())
      },
    },
  }
}
