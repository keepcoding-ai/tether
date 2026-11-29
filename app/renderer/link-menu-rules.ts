// The rows of the context menu of a link, by kind of link (pure, unit-tested in test/unit/app.link-menu-rules.test.ts).
// One menu for every surface (terminal, markdown preview, channel): right-click on a link opens it. The rows that a gesture
// also does carry that gesture as the hint on their right (link-gesture-rules.ts: Ctrl is the link key).
import type { LinkTarget } from '../shared/links.ts'
import { channelUrl, parseTetherUrl, tabUrl } from '../shared/tether-url.ts'
import { EXTERNAL_HINT, openHint, peekHint, viewHint } from './link-gesture-rules.ts'

/**
 * What a row does. `follow` is what Ctrl+click does ("Abrir em guia"); `follow-side` opens it beside; `peek` / `view` are
 * Ctrl+Alt+click / Ctrl+Shift+click on a link with a quick view (the small / large card); `external` is the middle button.
 */
export type LinkMenuAction = 'follow' | 'follow-side' | 'peek' | 'view' | 'external' | 'copy' | 'reveal' | 'show-in-folder' | 'copy-relative' | 'bridge' | 'browser' | 'browser-side'

export interface LinkMenuRow { action: LinkMenuAction; label: string; icon: string; hint?: string }
export type LinkMenuLine = LinkMenuRow | 'sep'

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

/** The rows of a link's menu; empty for what is not followed (an anchor, an ignored link). */
export function linkMenuPlan(target: LinkTarget, facts: LinkMenuFacts): LinkMenuLine[] {
  const open: LinkMenuRow = { action: 'follow', label: 'Abrir em guia', icon: 'arrow-square-out', hint: openHint(facts.mac) }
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
      return facts.registered ? [open, ...peeks, 'sep', { action: 'copy', label: 'Copiar link', icon: 'copy' }] : []
    case 'external':
      // With the tether's browser an address opens in a tab of it (Ctrl+click) and outside with the middle button; without it,
      // it opens outside even on Ctrl+click (the system's browser): one row, the outside one.
      return [
        ...(facts.tetherBrowser ? [
          { ...open, icon: 'globe-simple' } satisfies LinkMenuRow,
          ...peeks,
          { action: 'browser-side', label: 'Abrir ao lado', icon: 'columns' } satisfies LinkMenuRow,
        ] : []),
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
