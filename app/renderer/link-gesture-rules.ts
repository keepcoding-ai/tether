// The gestures of a link, one table for every surface (pure, unit-tested in test/unit/app.link-gesture-rules.test.ts).
// Ctrl (Cmd on macOS) is the link key: without it no link gesture happens and the click belongs to the text (selection,
// caret). The one exception is text rendered to be read (a channel's speeches): there a plain click opens too, as a short
// for Ctrl+click; the surface says so with `plainOpens`. AltGr arrives as Ctrl+Alt and peeks, on purpose.
//
//   Ctrl+click        open      "Abrir em guia"
//   Ctrl+Alt+click    peek      "Espiar"        (the small quick view)
//   Ctrl+Shift+click  view      "Visualizar"    (the large quick view)
//   middle button     external  "Abrir fora do tether"
//   right button      menu
import type { LinkTarget } from '../shared/links.ts'

/** How a followed link opens (link-open.ts LinkOrigin `how`). */
export type LinkHow = 'open' | 'peek' | 'view' | 'external'
/** What a gesture on a link asks for: a way to open it, or its menu. */
export type LinkAct = LinkHow | 'menu'

/** The part of a mouse event the rule reads. */
export interface LinkGestureEvent {
  button: number
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export interface LinkGestureOptions {
  /** macOS: Cmd is the link key (Ctrl+click is the system's right click there). */
  mac: boolean
  /** Text rendered to be read: a plain click opens too, as Ctrl+click does. */
  plainOpens?: boolean
  /** The click ended a drag that selected text over the link: a plain one belongs to the selection. */
  selecting?: boolean
}

/** What a mouse event on a link asks for; undefined when it is no link gesture (the event belongs to the text). */
export function linkGesture(ev: LinkGestureEvent, opts: LinkGestureOptions): LinkAct | undefined {
  if (ev.button === 2) return 'menu'
  if (ev.button === 1) return 'external'
  if (ev.button !== 0) return undefined
  const link = opts.mac ? ev.metaKey : ev.ctrlKey
  // The other platform's key (Win on Windows, Ctrl on macOS) makes it no gesture of ours.
  const foreign = opts.mac ? ev.ctrlKey : ev.metaKey
  if (foreign) return undefined
  if (link) {
    if (ev.altKey && ev.shiftKey) return undefined
    if (ev.altKey) return 'peek'
    if (ev.shiftKey) return 'view'
    return 'open'
  }
  if (opts.plainOpens && !opts.selecting && !ev.altKey && !ev.shiftKey) return 'open'
  return undefined
}

/** The plan of an event on a link: what it asks for and whether the event is taken from the text (preventDefault). */
export interface LinkEventPlan {
  act: LinkAct | undefined
  take: boolean
  /** The click was a plain one on text rendered to be read: an address takes the row the person starred (link-menu-rules.ts plainClickOf). */
  plain?: true
}

export function linkEventPlan(ev: LinkGestureEvent, opts: LinkGestureOptions): LinkEventPlan {
  const act = linkGesture(ev, opts)
  const plain = act === 'open' && ev.button === 0 && !(opts.mac ? ev.metaKey : ev.ctrlKey)
  return { act, take: act !== undefined, ...(plain ? { plain: true as const } : {}) }
}

/** The link key as the person reads it. */
const linkKey = (mac: boolean): string => (mac ? 'Cmd' : 'Ctrl')
const altKey = (mac: boolean): string => (mac ? 'Opção' : 'Alt')

/** The hint of "Abrir em guia". */
export const openHint = (mac: boolean): string => `${linkKey(mac)}+clique`
/** The hint of "Espiar". */
export const peekHint = (mac: boolean): string => `${linkKey(mac)}+${altKey(mac)}+clique`
/** The hint of "Visualizar". */
export const viewHint = (mac: boolean): string => `${linkKey(mac)}+Shift+clique`
/** The hint of "Abrir fora do tether". */
export const EXTERNAL_HINT = 'botão do meio'

/** Whether a target has an "outside": an address (the system's browser) or a path (the system's program or file manager). */
export function hasOutside(target: LinkTarget): boolean {
  return target.kind === 'external' || target.kind === 'file'
}

/** The default tip of a link: its gestures in one short line, for a surface that gives no tip of its own. */
export function linkGestureTip(mac: boolean, opts: { plainOpens?: boolean; outside?: boolean } = {}): string {
  return [
    `${opts.plainOpens ? 'Clique' : openHint(mac)}: abrir`,
    `${peekHint(mac)}: espiar`,
    `${viewHint(mac)}: visualizar`,
    ...(opts.outside ? [`${EXTERNAL_HINT}: abrir fora do tether`] : []),
    'botão direito: menu',
  ].join(' · ')
}
