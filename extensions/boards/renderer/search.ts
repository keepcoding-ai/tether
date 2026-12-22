// The boards in the top bar's search box (TetherUi.search), found by name. The rows come from the client's cache (complete
// once `list` ran; the events keep it so). Nothing here touches the DOM or the app.
import type { SearchSource, TetherUi } from '../../../app/renderer/ext-api.ts'
import { foldChars } from '../../../app/renderer/fuzzy.ts'
import type { BoardsClient } from './client.ts'
import { boardPaneId } from './pane-rules.ts'

export interface SearchHost {
  client: Pick<BoardsClient, 'complete' | 'boards' | 'list'>
  links: Pick<TetherUi['links'], 'follow'>
}

const folded = (text: string): string => foldChars(text).join('')

export function boardSearch(host: SearchHost): SearchSource {
  return {
    label: 'Quadros',
    noun: 'quadro',
    // The first reading asks the daemon, so it waits for the typing to pause too.
    remote: true,
    async items(query) {
      const boards = host.client.complete ? host.client.boards() : await host.client.list()
      const text = folded(query.trim())
      const words = text.split(/\s+/)
      const starts = (name: string): number => (folded(name).startsWith(text) ? 0 : 1)
      return boards
        .filter((b) => { const name = folded(b.name); return words.every((w) => name.includes(w)) })
        .sort((a, b) => starts(a.name) - starts(b.name))
        .map((b) => ({ id: b.id, name: b.name, icon: 'columns', paneId: boardPaneId(b.id) }))
    },
    open: (id) => { host.links.follow({ kind: 'board', id }) },
  }
}
