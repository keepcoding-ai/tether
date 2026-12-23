// The one place that decides what a clickable link is, for every surface of the app (terminal, note editor, markdown
// preview). Each surface only adapts its own technology (xterm's link provider, Monaco's link provider and opener, the
// preview's <a>) and hands a LinkTarget to the single opener (app/renderer/link-open.ts). A change to links made here —
// a new kind of target, a detection rule, the tip, which schemes go out — reaches every surface at once.
// Pure: no DOM, no disk (unit-tested in test/unit/app.links.test.ts).
import type { LineColumn } from './file-open.ts'
import { isHtmlPath } from './preview.ts'
import { channelUrl, parseTetherUrl } from './tether-url.ts'

/** Where a followed link goes. */
export type LinkTarget =
  | { kind: 'external'; url: string }
  | { kind: 'anchor'; id: string }
  /** `fragment`: what followed `#` in a link to a web page; the preview opens the page on it. */
  | { kind: 'file'; path: string; isDirectory?: boolean; position?: LineColumn; fragment?: string }
  /** A place in the app (app/shared/tether-url.ts): a pane anywhere, or a note. */
  | { kind: 'tether'; url: string }
  /** A channel by its id (tether://channel/<id>, or a `#name` that names an existing channel): its pane opens. */
  | { kind: 'channel'; id: string }
  /**
   * An agent by its slot id: "Abrir em guia" goes to its tab (a live agent with no tab: its own card), "Espiar" / "Visualizar"
   * show it in the quick view. It has no outside. Copied as its tether://tab link.
   */
  | { kind: 'agent'; id: string }
  /**
   * A speech of a channel (`<name>#<seq>`): `channel` is the channel's id, `name` its name as written (what "Copiar referência"
   * copies). It opens the channel at that speech; its quick view is the channel's, at that speech.
   */
  | { kind: 'speech'; channel: string; seq: number; name?: string }
  /**
   * A front of work (an effort, `e_…`): the core does not know efforts. An extension declares how it opens and previews
   * (app/renderer/link-kinds.ts registerLinkKind('effort', …)); with none registered the link is plain text.
   */
  | { kind: 'effort'; id: string }
  /**
   * An issue (`i_…`) and, when the link names it, the item to reveal in it (`q3`, `p12`…): served by the issues extension through the
   * same registry as an effort. A link that came as tether://issue/… keeps its asker, pad and `front` in the URL: the core's
   * followTetherLink reads them; `ui.links.follow` with this target is the person's own gesture.
   */
  | { kind: 'issue'; id: string; item?: string }
  /** A board (`b_…`) of the boards extension: served through the same registry, like an issue (without an item). */
  | { kind: 'board'; id: string }
  /** A shared workflow (`w_…`) of the issues extension: served through the same registry, like a board. */
  | { kind: 'workflow'; id: string }
  | { kind: 'ignore' }

/** The kinds of target an extension serves (link-kinds.ts): the core opens them only through what the extension registered. */
export type RegisteredLinkKind = 'effort' | 'issue' | 'board' | 'workflow'

/** The kind, id and (an issue's) item of a target an extension serves; undefined for the core's own kinds. */
export function registeredKindOf(target: LinkTarget): { kind: RegisteredLinkKind; id: string; item?: string } | undefined {
  if (target.kind === 'effort') return { kind: target.kind, id: target.id }
  if (target.kind === 'board' || target.kind === 'workflow') return { kind: target.kind, id: target.id }
  if (target.kind === 'issue') return { kind: target.kind, id: target.id, ...(target.item !== undefined ? { item: target.item } : {}) }
  return undefined
}

/** Whether a URL may leave the app for the system browser: http(s) only (javascript:, file:, mailto:… never). */
export function isExternalUrl(url: string): boolean {
  return /^https?:\/\/[^\s/?#]+/i.test(url.trim())
}

/** A link found in a piece of text: [start, end) string indices. */
export interface TextLink { start: number; end: number; url: string }

// The web-link rule of @xterm/addon-web-links: a URL never ends on punctuation that usually closes the sentence around it.
const URL_LINK = /(?:https?|tether):\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/gi

/** The targets a URL may lead to (an agent, a speech or an effort is never written as a URL of its own; an issue is: tether://issue/<id>). */
export type UrlLinkTarget = Extract<LinkTarget, { kind: 'external' | 'file' | 'channel' | 'issue' | 'board' | 'workflow' | 'tether' | 'ignore' }>

/** `file:///…/page.html#x`: a web page of this computer (never a network share); undefined for any other file: address. */
function localPageOfUrl(url: string): Extract<LinkTarget, { kind: 'file' }> | undefined {
  const m = /^file:\/\/(?:localhost)?(\/[^?#]*)(?:\?[^#]*)?(?:#(.*))?$/i.exec(url.trim())
  if (!m) return undefined
  let path: string
  try { path = decodeURIComponent(m[1]!) } catch { return undefined }
  if (/^[\\/]{2}/.test(path) || path.includes('\0') || !isHtmlPath(path)) return undefined
  if (/^\/[a-zA-Z]:/.test(path)) path = path.slice(1).replace(/\//g, '\\')
  return { kind: 'file', path, ...(m[2] ? { fragment: m[2] } : {}) }
}

/** What following a URL means: http(s) to the browser, a valid tether:// link to that place in the app, a file: web page to its preview, anything else nothing. */
export function linkTargetOfUrl(url: string): UrlLinkTarget {
  if (isExternalUrl(url)) return { kind: 'external', url }
  const link = parseTetherUrl(url)
  if (link?.kind === 'channel') return { kind: 'channel', id: link.id }
  if (link?.kind === 'issue') return { kind: 'issue', id: link.id, ...(link.item !== undefined ? { item: link.item } : {}) }
  if (link?.kind === 'board') return { kind: 'board', id: link.id }
  if (link?.kind === 'workflow') return { kind: 'workflow', id: link.id }
  if (link) return { kind: 'tether', url }
  return localPageOfUrl(url) ?? { kind: 'ignore' }
}

/** A channel the app knows, as far as links are concerned. */
export interface ChannelRef { id: string; name: string; closed?: boolean }

// `#name` is a reference only after a space or an opening mark: never inside a word, a URL, a path or a query.
const CHANNEL_REF = /(^|[^\p{L}\p{N}_#@/\\&=?.-])#([\p{L}\p{N}_-]+)/gu
const foldName = (s: string): string => s.toLocaleLowerCase('pt-BR')

/**
 * The `#name` in `text` that name an existing channel (open or closed; case-blind, whole name): each one links to
 * `tether://channel/<id>`. `#123`, `#fff`, a markdown heading or a shell comment are links only if a channel is called that.
 * When an open and a closed channel share a name, the open one wins.
 */
export function detectChannelRefs(text: string, channels: readonly ChannelRef[]): TextLink[] {
  if (channels.length === 0 || !text.includes('#')) return []
  const byName = new Map<string, ChannelRef>()
  for (const c of channels) {
    const key = foldName(c.name)
    const had = byName.get(key)
    if (!had || (had.closed && !c.closed)) byName.set(key, c)
  }
  const out: TextLink[] = []
  for (const m of text.matchAll(CHANNEL_REF)) {
    const ref = byName.get(foldName(m[2]!))
    if (!ref) continue
    const start = m.index + m[1]!.length
    out.push({ start, end: start + 1 + m[2]!.length, url: channelUrl(ref.id) })
  }
  return out
}

/** The URLs written in `text` that lead somewhere: http(s) and tether:// links. */
export function detectUrlLinks(text: string): TextLink[] {
  const out: TextLink[] = []
  for (const m of text.matchAll(URL_LINK)) {
    if (linkTargetOfUrl(m[0]).kind !== 'ignore') out.push({ start: m.index, end: m.index + m[0].length, url: m[0] })
  }
  return out
}

/** The tip over a link, the same on every surface ("Follow link (ctrl + click)" of VS Code). */
export function followLinkTip(mac: boolean): string {
  return `Seguir link (${mac ? 'Cmd' : 'Ctrl'} + clique)`
}

/** Whether the follow modifier is down: Ctrl, or Cmd on macOS. Every surface follows a link only with it. */
export function isFollowModifier(ev: { ctrlKey: boolean; metaKey: boolean }, mac: boolean): boolean {
  return mac ? ev.metaKey : ev.ctrlKey
}

/** `L12` / `L12,5` for a position (the fragment a file link carries through a URI). */
export function positionFragment(position: LineColumn | undefined): string {
  if (!position) return ''
  return position.column !== undefined ? `L${position.line},${position.column}` : `L${position.line}`
}

/** The position back from `L12` / `L12,5` (also `L12C5`); undefined for anything else. */
export function parsePositionFragment(fragment: string): LineColumn | undefined {
  const m = /^L(\d+)(?:[,C](\d+))?$/i.exec(fragment.trim())
  if (!m) return undefined
  const line = Number(m[1])
  if (line < 1) return undefined
  return m[2] !== undefined ? { line, column: Number(m[2]) } : { line }
}
