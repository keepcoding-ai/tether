// What another extension (the boards) does with one issue without opening it: the menu of the issue's card and the three acts a
// card has by itself. Pure: no DOM at runtime, no import of the renderer host; it knows nothing of its readers. The issues
// extension publishes it in `activate`; with issues off the feed is inactive: `menu` gives no row and the acts answer false, so the
// reader falls back to its own way. The same pattern as channels/renderer/embed.ts.
import type { ContextMenuItem, ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import { gathered } from './menu-groups.ts'

/** What the issues extension gives the feed while it is on. */
export interface IssueActsSource {
  /** The whole menu of the issue's card; it reads the issue once. */
  menu(id: string): Promise<ContextMenuRow[]>
  /** "Discutir esse assunto"; `at`: where the menu that gives the issue a channel hangs, when it has none. */
  discuss(id: string, at?: HTMLElement): void
  /** The quick view of the issue. */
  peek(id: string): void
  /** The issue's "Copiar link", the toast included. */
  copyLink(id: string): void
}

export interface IssueActsFeed {
  /** issues is on and publishing in this process. */
  readonly active: boolean
  /** `[]` while the feed is inactive. */
  menu(id: string): Promise<ContextMenuRow[]>
  /** The three acts: false while the feed is inactive (nothing was done). */
  discuss(id: string, at?: HTMLElement): boolean
  peek(id: string): boolean
  copyLink(id: string): boolean
}

export interface IssueActsPublisher extends IssueActsFeed {
  /** Turns the feed on with `source`, replacing any earlier one; the returned handle turns it off (if it is still the current one). */
  publish(source: IssueActsSource): { dispose(): void }
}

export function createIssueActs(): IssueActsPublisher {
  let source: IssueActsSource | undefined
  const act = (run: (s: IssueActsSource) => void): boolean => {
    if (!source) return false
    run(source)
    return true
  }
  return {
    get active() { return source !== undefined },
    menu: async (id) => (source ? source.menu(id) : []),
    discuss: (id, at) => act((s) => { s.discuss(id, at) }),
    peek: (id) => act((s) => { s.peek(id) }),
    copyLink: (id) => act((s) => { s.copyLink(id) }),
    publish(next) {
      source = next
      return { dispose: () => { if (source === next) source = undefined } }
    },
  }
}

/** The one of the process: issues feeds it, the boards read it. */
export const issueActs: IssueActsPublisher = createIssueActs()

const isItem = (r: ContextMenuRow): r is ContextMenuItem => r !== 'sep' && !('heading' in r)
/** The rows that change what an open tab shows: a card has no tab in front of it. */
const OF_THE_TAB: ReadonlySet<string> = new Set(['issues.description', 'issues.flip'])

/**
 * The menu of a card from the rows of the issue's own ⋯ with no tab (`IssuePane.menuRows({ tab: false })`): the line of who runs
 * it; Abrir and Espiar, the only rows a card adds; to discuss and the link; then the rest gathered as the ⋯ gathers it (the link
 * stays in "Pasta e link ›" too). Rows of an issue that could not be read (no "Discutir") leave Abrir, Espiar and Copiar link.
 */
export function cardMenu(rows: readonly ContextMenuRow[], acts: { open(): void; peek(): void; copy(): void }): ContextMenuRow[] {
  const find = (id: string): ContextMenuItem | undefined => rows.filter(isItem).find((r) => r.id === id)
  const discuss = find('issues.discuss')
  const other = find('issues.discuss-other')
  const own = find('issues.copy-link') ?? { id: 'issues.copy-link', icon: 'link-simple', label: 'Copiar link', run: () => { acts.copy() } }
  // Loose in the card's first blocks: without the group that would take it into a submenu.
  const { group: _group, ...link } = own
  const left = rows.filter((r) => r === 'sep' || (!('heading' in r) && r !== discuss && r !== other && !OF_THE_TAB.has(r.id ?? '')))
  // "Reabrir a issue" (a closed one) takes a block of its own: with it, what is set on the issue would pass six loose rows.
  const rest = discuss ? gathered(left.flatMap((r): ContextMenuRow[] => (r !== 'sep' && !('heading' in r) && r.id === 'issues.reopen' ? [r, 'sep'] : [r]))) : []
  return [
    ...rows.filter((r) => r !== 'sep' && 'heading' in r),
    { id: 'issues.card-open', icon: 'arrow-square-out', label: 'Abrir', hint: 'Clique', run: () => { acts.open() } },
    { id: 'issues.card-peek', icon: 'eye', label: 'Espiar', hint: 'Alt+clique', run: () => { acts.peek() } },
    'sep',
    ...(discuss ? [discuss] : []),
    ...(other ? [other] : []),
    link,
    ...(rest.length > 0 ? ['sep' as const, ...rest] : []),
  ]
}
