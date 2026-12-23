// What another extension (the boards) does with one issue without opening it: the menu of the issue's card and the three acts a
// card has by itself. Pure: no DOM at runtime, no import of the renderer host; it knows nothing of its readers. The issues
// extension publishes it in `activate`; with issues off the feed is inactive: `menu` gives no row and the acts answer false, so the
// reader falls back to its own way. The same pattern as channels/renderer/embed.ts.
import type { ContextMenuItem, ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import { gathered } from './menu-groups.ts'

/** What the issues extension gives the feed while it is on. */
export interface IssueActsSource {
  /** The whole menu of the issue's card; it reads the issue once. `at`: the element the menu hangs from. */
  menu(id: string, at?: HTMLElement): Promise<ContextMenuRow[]>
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
  menu(id: string, at?: HTMLElement): Promise<ContextMenuRow[]>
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
    menu: async (id, at) => (source ? source.menu(id, at) : []),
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
 * The rows whose act draws inside the issue's pane (the field of a new task, the activity, the workflow's rules): run in a pane
 * nobody sees they would seem to do nothing, so from a card the pane is shown first. "Anexar" and "Abrir a pasta" are not here:
 * the system's picker and the folder's window stand over the whole app.
 */
const IN_THE_PANE: ReadonlySet<string> = new Set(['issues.mine', 'issues.activity', 'issues.wf-write'])

/** The row `id`, in the rows or in a submenu of theirs. */
function rowById(rows: readonly ContextMenuRow[], id: string): ContextMenuItem | undefined {
  for (const r of rows) {
    if (!isItem(r)) continue
    const found = r.id === id ? r : rowById(r.children ?? [], id)
    if (found) return found
  }
  return undefined
}

/** What running a row in the issue's pane needs of the app. `pane`: the one of the issue now, a tab's or the quick view's. */
export interface PaneRunPorts {
  /** The issue's tab is where the person sees it now. */
  inFront(): boolean
  /** Brings the issue's pane to her sight: the quick view, else a tab. */
  show(): void
  /** Waits for the issue to be read; false when it could not be. */
  read(): Promise<boolean>
  pane(): { menuRows(o: { tab: boolean }): readonly unknown[] } | undefined
  say(text: string): void
}

/**
 * Runs the row `rowId` of the issue's pane, showing the pane first when it is not in front. Once at most; never in a pane that was
 * closed (or replaced) while the issue was being read; a row that cannot run says so.
 */
export async function runInPane(ports: PaneRunPorts, rowId: string): Promise<void> {
  if (!ports.inFront()) ports.show()
  const shown = ports.pane()
  if (!(await ports.read())) { ports.say('Não consegui ler a issue.'); return }
  const pane = ports.pane()
  if (!pane || (shown && pane !== shown)) return
  const row = rowById(pane.menuRows({ tab: false }) as readonly ContextMenuRow[], rowId)
  if (row && !row.disabled) row.run()
  else ports.say('Isso não está disponível nesta issue agora.')
}

export interface CardActs {
  /** The line over the menu, "#42 Título"; none when the title is not known. */
  title?: string
  open(): void
  peek(): void
  copy(): void
  /** "Discutir esse assunto" of the issue, by the card. */
  discuss(): void
  /** A row that draws inside the pane, by its id (`runInPane`). */
  inPane(rowId: string): void
}

/**
 * The menu of a card from the rows of the issue's own ⋯ with no tab (`IssuePane.menuRows({ tab: false })`): the issue's number and
 * title (in place of the ⋯'s line of who runs it); Abrir and Espiar, the only rows a card adds; to discuss and the link; then the
 * rest gathered as the ⋯ gathers it (the link stays in "Pasta e link ›" too). Rows of an issue that could not be read (no
 * "Discutir") leave Abrir, Espiar and Copiar link.
 */
export function cardMenu(rows: readonly ContextMenuRow[], acts: CardActs): ContextMenuRow[] {
  const find = (id: string): ContextMenuItem | undefined => rows.filter(isItem).find((r) => r.id === id)
  const viaPane = (r: ContextMenuRow): ContextMenuRow => {
    if (!isItem(r)) return r
    const id = r.id
    if (id !== undefined && IN_THE_PANE.has(id)) return { ...r, run: () => { acts.inPane(id) } }
    return r.children ? { ...r, children: r.children.map((c) => viaPane(c) as ContextMenuItem) } : r
  }
  const discuss = find('issues.discuss')
  const other = find('issues.discuss-other')
  const own = find('issues.copy-link') ?? { id: 'issues.copy-link', icon: 'link-simple', label: 'Copiar link', run: () => { acts.copy() } }
  // Loose in the card's first blocks: without the group that would take it into a submenu.
  const { group: _group, ...link } = own
  const left = rows.filter((r) => r === 'sep' || (!('heading' in r) && r !== discuss && r !== other && !OF_THE_TAB.has(r.id ?? '')))
  // "Reabrir a issue" (a closed one) takes a block of its own: with it, what is set on the issue would pass six loose rows.
  const rest = discuss ? gathered(left.flatMap((r): ContextMenuRow[] => (isItem(r) && r.id === 'issues.reopen' ? [r, 'sep'] : [viaPane(r)]))) : []
  return [
    ...(acts.title ? [{ heading: acts.title }] : []),
    { id: 'issues.card-open', icon: 'arrow-square-out', label: 'Abrir', hint: 'Clique', run: () => { acts.open() } },
    { id: 'issues.card-peek', icon: 'eye', label: 'Espiar', hint: 'Alt+clique', run: () => { acts.peek() } },
    'sep',
    ...(discuss ? [{ ...discuss, run: () => { acts.discuss() } }] : []),
    ...(other ? [other] : []),
    link,
    ...(rest.length > 0 ? ['sep' as const, ...rest] : []),
  ]
}
