// The rows of the context menu of a link, by kind of link (pure, unit-tested in test/unit/app.link-menu-rules.test.ts).
// One menu for every surface (terminal, markdown preview, channel): right-click on a link opens it. The rows that a gesture
// also does carry that gesture as the hint on their right (link-gesture-rules.ts: Ctrl is the link key).
import type { LinkTarget } from '../shared/links.ts'
import { boardUrl, channelUrl, issueUrl, parseTetherUrl, tabUrl, workflowUrl } from '../shared/tether-url.ts'
import { PLAIN_CLICK_DEFAULT, normalizePlainClick } from '../shared/link-settings.ts'
import { EXTERNAL_HINT, openHint, peekHint, viewHint } from './link-gesture-rules.ts'

/**
 * What a row does. `follow` is what Ctrl+click does ("Abrir em guia"); `follow-side` opens it beside; `peek` / `view` are
 * Ctrl+Alt+click / Ctrl+Shift+click on a link with a quick view (the small / large card); `external` is the middle button.
 */
export type LinkMenuAction = 'follow' | 'follow-side' | 'peek' | 'view' | 'external' | 'copy' | 'reveal' | 'show-in-folder' | 'copy-relative' | 'bridge' | 'browser' | 'browser-side'

/**
 * `star`: the row may be the plain click's default (its star is drawn); `on` says it is the one in force. `long` is the row as the
 * footer names it ("Abrir em guia, nesta mesa").
 */
export interface LinkMenuRow { action: LinkMenuAction; label: string; icon: string; hint?: string; star?: { on: boolean; long: string } }
/** A line naming where the rows under it open ("Nesta mesa"); not a row. */
export interface LinkMenuHeading { heading: string }
/** The footer line: says which row the plain click takes ("Clique simples: …"); not a row. */
export interface LinkMenuNote { note: string }
export type LinkMenuLine = LinkMenuRow | LinkMenuHeading | LinkMenuNote | 'sep'

// The rows a plain click may take, its default and the reader of the saved value live in app/shared/link-settings.ts.
export { PLAIN_CLICK_CHOICES, PLAIN_CLICK_DEFAULT, normalizePlainClick } from '../shared/link-settings.ts'

/** The footer of the menu: what the plain click does, in the words of the starred row. */
export const plainClickNote = (long: string): string => `Clique simples: ${long}`
/** The footer's words while the person starred nothing and the plain click opens in the quick view: no row is that click. */
export const QUICK_VIEW_LONG = 'Abrir na visão rápida'

export interface LinkMenuFacts {
  /** The link has a quick view (link-preview-rules.ts linkPreviewOf): it then gets "Espiar" and "Visualizar". */
  peekable: boolean
  mac: boolean
  /** The folders the explorer shows (agents' and pinned ones); undefined when the explorer is off. Only a file under one can be shown in its tree. */
  explorerRoots?: readonly string[]
  /** The folder of the tab the link came from; a file under it gets "Copiar caminho relativo". */
  baseDir?: string
  /** Paths compare without case (Windows, macOS). */
  caseInsensitive?: boolean
  /**
   * The name of the browser the Bridge has connected ("Chrome", "Edge"…); undefined when the web-bridge extension is off, its
   * daemon is down or no browser is connected. Only then does an http(s) link get "Abrir no <nome> pelo Bridge".
   */
  bridgeBrowser?: string
  /**
   * The browser extension is on and publishes its opener: an http(s) link then opens in a tab of the tether's own browser
   * ("Abrir em guia", Ctrl+click) and beside ("Abrir ao lado").
   */
  tetherBrowser?: boolean
  /**
   * A plain click opens the link where it was clicked (text rendered to be read: a channel's speeches). Only then does an address's
   * menu draw the stars and the footer; in a note or a terminal the plain click belongs to the text and they would say nothing.
   */
  plainOpens?: boolean
  /** The row the person starred for the plain click on an address (the saved value as is; the plan reads it with normalizePlainClick). Absent: she starred none. */
  plainClick?: unknown
  /**
   * Following the link shows it first in the quick view (link-preview-rules.ts opensInQuickViewFirst): Ctrl+click is then not
   * what "Abrir em guia" does, and neither is a plain click she never starred a row for.
   */
  quickFirst?: boolean
  /** An extension serves the target's kind (link-kinds.ts: an effort): without one such a target has no menu. */
  registered?: boolean
}

/** The follow gesture of a link as the person reads it (link-gesture-rules.ts openHint). */
export const followKey = openHint
/** The peek gesture of a TAB's header (Alt+click on the tab, isPeekClick), as the person reads it. Links peek with peekHint. */
export const peekKey = (mac: boolean): string => (mac ? 'Opção+clique' : 'Alt+clique')

/**
 * Alt (Option on macOS) alone with the main button: Ctrl, Cmd or Shift with it are other gestures (Ctrl+click follows, dockview's
 * Shift+drag on a tab floats a group). Used by a tab's header for "Espiar".
 */
export function isPeekClick(ev: { button: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): boolean {
  return ev.button === 0 && ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey
}

/** The id of the pane a tether://tab link names; undefined for any other target. */
export function paneOfLink(target: LinkTarget): string | undefined {
  if (target.kind !== 'tether') return undefined
  const link = parseTetherUrl(target.url)
  return link?.kind === 'tab' ? link.id : undefined
}

/**
 * What "copy" puts in the clipboard: the link, the path of a file, an agent's tether://tab link, a speech's reference
 * (`name#N`; the channel's link when its name is not known), an effort's id (its extension may copy something else, link-kinds.ts).
 */
export function linkCopyText(target: LinkTarget): string | undefined {
  if (target.kind === 'external' || target.kind === 'tether') return target.url
  if (target.kind === 'channel') return channelUrl(target.id)
  if (target.kind === 'file') return target.path
  if (target.kind === 'agent') return tabUrl(target.id)
  if (target.kind === 'speech') return target.name ? `${target.name}#${target.seq}` : channelUrl(target.channel)
  if (target.kind === 'effort') return target.id
  if (target.kind === 'issue') return issueUrl(target.id, target.item)
  if (target.kind === 'board') return boardUrl(target.id)
  if (target.kind === 'workflow') return workflowUrl(target.id)
  return undefined
}

/**
 * A path relative to a folder, with `/` separators; undefined when the path is the folder itself or lies outside it (the
 * relative form would then be the absolute one again, or climb out with `..`).
 */
export function relativeToFolder(folder: string, path: string, caseInsensitive: boolean): string | undefined {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const base = norm(folder)
  const full = norm(path)
  if (base === '' || full === '') return undefined
  const key = (p: string): string => (caseInsensitive ? p.toLowerCase() : p)
  if (!key(full).startsWith(`${key(base)}/`)) return undefined
  return full.slice(base.length + 1)
}

/** What "copy relative" puts in the clipboard: the file's path under the folder the link came from; undefined when there is none. */
export function relativeCopyText(target: LinkTarget, facts: Pick<LinkMenuFacts, 'baseDir' | 'caseInsensitive'>): string | undefined {
  if (target.kind !== 'file' || !facts.baseDir) return undefined
  return relativeToFolder(facts.baseDir, target.path, facts.caseInsensitive === true)
}

/** Whether the explorer can reveal the file: it lies under one of the folders the explorer shows (the folder itself does not count). */
export function explorerCanReveal(target: LinkTarget, facts: Pick<LinkMenuFacts, 'explorerRoots' | 'caseInsensitive'>): boolean {
  if (target.kind !== 'file' || !facts.explorerRoots) return false
  const ci = facts.caseInsensitive === true
  return facts.explorerRoots.some(root => relativeToFolder(root, target.path, ci) !== undefined)
}

/**
 * Where the tether's browser puts the tab an address opens in: "Abrir em guia" (Ctrl+click) in this desk, as a tab of the
 * group the link is in (`here`); "Abrir ao lado" beside it (`side`); "Abrir na mesa Browser" in the Browser desk, brought to the front.
 */
export function browserPlacement(action: LinkMenuAction): { side: boolean; here: boolean } {
  return { side: action === 'browser-side', here: action === 'follow' }
}

/** The plain click's row among `rows`: the starred one when the menu offers it, else "Abrir em guia". */
export function plainClickAction(rows: readonly LinkMenuLine[], saved: unknown): LinkMenuAction {
  const wanted = normalizePlainClick(saved)
  const offered = rows.some(l => typeof l === 'object' && 'action' in l && l.star !== undefined && l.action === wanted)
  return offered ? wanted : PLAIN_CLICK_DEFAULT
}

const starOf = (long: string): { star: { on: boolean; long: string } } => ({ star: { on: false, long } })

/** The rows of an http(s) address (the tether's browser is on) with their stars off, in the order the menu shows them. */
function addressRows(facts: LinkMenuFacts): LinkMenuRow[] {
  return [
    { action: 'follow', label: 'Abrir em guia', icon: 'globe-simple', hint: openHint(facts.mac), ...starOf('Abrir em guia, nesta mesa') },
    { action: 'browser-side', label: 'Abrir ao lado', icon: 'columns', ...starOf('Abrir ao lado, nesta mesa') },
    ...(facts.peekable ? [
      { action: 'peek', label: 'Espiar', icon: 'eye', hint: peekHint(facts.mac), ...starOf('Espiar, nesta mesa') } satisfies LinkMenuRow,
      { action: 'view', label: 'Visualizar', icon: 'arrows-out', hint: viewHint(facts.mac), ...starOf('Visualizar, nesta mesa') } satisfies LinkMenuRow,
    ] : []),
    { action: 'browser', label: 'Abrir na mesa Browser', icon: 'globe-simple', ...starOf('Abrir na mesa Browser') },
    { action: 'external', label: 'Navegador do sistema', icon: 'arrow-square-out', hint: EXTERNAL_HINT, ...starOf('Navegador do sistema, fora do tether') },
    ...(facts.bridgeBrowser ? [{ action: 'bridge', label: `${facts.bridgeBrowser}, pelo Bridge`, icon: 'globe-simple', ...starOf(`${facts.bridgeBrowser} pelo Bridge, fora do tether`) } satisfies LinkMenuRow] : []),
  ]
}

const withoutHint = ({ hint: _hint, ...row }: LinkMenuRow): LinkMenuRow => row

/** The menu of an http(s) address with the tether's browser on: three groups by destination, a star on each row, the footer. */
function addressPlan(facts: LinkMenuFacts): LinkMenuLine[] {
  const rows = addressRows(facts).map(r => (facts.quickFirst && r.action === 'follow' ? withoutHint(r) : r))
  const wanted = plainClickAction(rows, facts.plainClick)
  // With no star of hers on "Abrir em guia", the click that would take it shows the quick view: no row is starred.
  const quick = facts.quickFirst === true && wanted === 'follow' && facts.plainClick !== 'follow'
  const marked = facts.plainOpens === true ? rows.map(r => ({ ...r, star: { ...r.star!, on: !quick && r.action === wanted } })) : rows.map(({ star: _star, ...r }): LinkMenuRow => r)
  const of = (...actions: LinkMenuAction[]): LinkMenuRow[] => marked.filter(r => actions.includes(r.action))
  const note = facts.plainOpens === true ? [{ note: plainClickNote(quick ? QUICK_VIEW_LONG : rows.find(r => r.action === wanted)!.star!.long) }] : []
  return [
    { heading: 'Nesta mesa' }, ...of('follow', 'browser-side', 'peek', 'view'),
    'sep', { heading: 'Na mesa Browser' }, ...of('browser'),
    'sep', { heading: 'Fora do tether' }, ...of('external', 'bridge'),
    'sep', { action: 'copy', label: 'Copiar link', icon: 'copy' },
    ...note,
  ]
}

/** The action the plain click takes on a link: an address with the tether's browser, the starred row; anything else, "open". */
export function plainClickOf(target: LinkTarget, facts: LinkMenuFacts): LinkMenuAction {
  return target.kind === 'external' && facts.tetherBrowser && facts.plainOpens === true ? plainClickAction(addressRows(facts), facts.plainClick) : 'follow'
}

/** The rows of a link's menu; empty for what is not followed (an anchor, an ignored link). */
export function linkMenuPlan(target: LinkTarget, facts: LinkMenuFacts): LinkMenuLine[] {
  const open: LinkMenuRow = { action: 'follow', label: 'Abrir em guia', icon: 'arrow-square-out', ...(facts.quickFirst ? {} : { hint: openHint(facts.mac) }) }
  // Only a link with a quick view (link-preview-rules.ts) gets "Espiar" and "Visualizar", right after "Abrir em guia".
  const peeks: LinkMenuRow[] = facts.peekable ? [
    { action: 'peek', label: 'Espiar', icon: 'eye', hint: peekHint(facts.mac) },
    { action: 'view', label: 'Visualizar', icon: 'arrows-out', hint: viewHint(facts.mac) },
  ] : []
  const outside: LinkMenuRow = { action: 'external', label: 'Abrir fora do tether', icon: 'arrow-square-out', hint: EXTERNAL_HINT }
  switch (target.kind) {
    case 'tether': {
      const link = parseTetherUrl(target.url)
      if (!link) return []
      if (link.kind === 'tab') return [open, ...peeks, 'sep', { action: 'copy', label: 'Copiar link', icon: 'copy' }]
      return [
        open,
        ...peeks,
        { action: 'follow-side', label: 'Abrir ao lado', icon: 'columns' },
        'sep',
        { action: 'copy', label: 'Copiar link', icon: 'copy' },
      ]
    }
    case 'channel':
    case 'agent':
      return [open, ...peeks, 'sep', { action: 'copy', label: 'Copiar link', icon: 'copy' }]
    case 'speech':
      return [open, ...peeks, 'sep', { action: 'copy', label: 'Copiar referência', icon: 'copy' }]
    case 'effort':
    case 'issue':
    case 'board':
    case 'workflow':
      return facts.registered ? [open, ...peeks, 'sep', { action: 'copy', label: 'Copiar link', icon: 'copy' }] : []
    case 'external':
      // With the tether's browser the menu is grouped by where the address opens: in this desk (Ctrl+click), in the Browser
      // desk, outside the tether (the middle button). Without it, it opens outside even on Ctrl+click (the system's browser): one row.
      if (facts.tetherBrowser) return addressPlan(facts)
      return [
        outside,
        ...(facts.bridgeBrowser ? [{ action: 'bridge', label: `Abrir no ${facts.bridgeBrowser} pelo Bridge`, icon: 'globe-simple' } satisfies LinkMenuRow] : []),
        'sep',
        { action: 'copy', label: 'Copiar link', icon: 'copy' },
      ]
    case 'file':
      if (target.isDirectory) {
        // A folder opens in the system's file manager even on Ctrl+click: one row, the outside one.
        return [{ ...outside, icon: 'folder-open' }, 'sep', { action: 'copy', label: 'Copiar caminho', icon: 'copy' }]
      }
      return [
        { ...open, icon: 'file' },
        ...peeks,
        { action: 'follow-side', label: 'Abrir ao lado', icon: 'columns' },
        outside,
        'sep',
        ...(explorerCanReveal(target, facts) ? [{ action: 'reveal', label: 'Mostrar no explorador do tether', icon: 'target' } satisfies LinkMenuRow] : []),
        { action: 'show-in-folder', label: 'Mostrar na pasta do sistema', icon: 'arrow-square-out' },
        'sep',
        { action: 'copy', label: 'Copiar caminho', icon: 'copy' },
        ...(relativeCopyText(target, facts) !== undefined ? [{ action: 'copy-relative', label: 'Copiar caminho relativo', icon: 'copy' } satisfies LinkMenuRow] : []),
      ]
    default:
      return []
  }
}
