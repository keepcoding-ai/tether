// The links of the markdown note editor (app/renderer/md-editor) on the app's link piece: what is a link in a note, and what a
// gesture on it does. The editor stays free of the app; this is its adapter, handed in as the `links` option (MdLinks):
//   finding   a loose link is found by the piece's finders (app/shared/links.ts: URL, tether://, #channel; the VS Code path parser
//             of the terminal) over the text, and a path counts only when it exists, read against the folder of the note (the same
//             resolver as the terminal and Monaco, monaco-links.ts); the markdown's own links ([t](dest), autolinks, [[wikilinks]])
//             are the tree's and the editor does not draw them twice. A line over MAX_LINE is not scanned (a minified file).
//   gestures  link-gesture-rules.ts decides (Ctrl+click opens, with Alt peeks, with Shift views, the middle button opens outside,
//             the right button is the menu; without Ctrl the click is the text's), link-open.ts opens, link-menu.ts shows the menu.
// A path is read against the folder of the note first, then against the root of the repository the note is in (the way the project's
// indexes write them: `mind/effort/…`). A wikilink `[[name]]` names `<folder of the note>/name.md` (or the same from the root) and does nothing when that file is not there.
import { channelRefs } from './channel-links.ts'
import { isAfar } from './afar.ts'
import { paneAreaOf } from './link-element.ts'
import { type LinkAct, type LinkGestureEvent, hasOutside, linkEventPlan, linkGestureTip } from './link-gesture-rules.ts'
import { showLinkMenu } from './link-menu.ts'
import { IS_MAC, isModifierDown, type LinkOrigin, openLink } from './link-open.ts'
import type { MdFoundLink, MdLinks, MdLinkTarget } from './md-editor/editor.ts'
import { type ChannelRef, detectChannelRefs, detectUrlLinks, type LinkTarget, linkTargetOfUrl } from '../shared/links.ts'
import { noteDirOf } from '../shared/notes.ts'
import { splitPageFragment } from '../shared/preview.ts'
import { pathTarget } from '../shared/text-paths.ts'
import { detectLinks, getLinkSuffix, type LinkOs } from '../shared/vscode-terminal-link-parsing.ts'

/** Lines longer than this are not scanned for links; at most this many path candidates per line and per scan of the note. */
export const MAX_LINE = 2000
export const MAX_PER_LINE = 10
export const MAX_PATHS = 300
/** How long the answer "this path exists (or not)" is kept, ms: a note that is being typed asks again at every pause. */
const PATH_TTL = 5000
const PATH_CACHE_MAX = 500

/** A link the scan found in the text, before the disk is asked: a URL as written, or a path candidate. Offsets into the text. */
export type NoteLinkCandidate = { from: number; to: number } & ({ url: string } | { path: string })

const overlaps = (a: { start: number; end: number }[], start: number, end: number): boolean => a.some(t => start < t.end && t.start < end)

/** Every candidate in a note's text: URLs (http(s), tether://) first, then `#channel` of a known channel, then paths; none overlaps another. Pure. */
export function scanNoteLinks(text: string, os: LinkOs, channels: readonly ChannelRef[]): NoteLinkCandidate[] {
  const out: NoteLinkCandidate[] = []
  let paths = 0
  let offset = 0
  for (const line of text.split('\n')) {
    const base = offset
    offset += line.length + 1
    if (line.length === 0 || line.length > MAX_LINE) continue
    const taken: { start: number; end: number }[] = []
    for (const u of detectUrlLinks(line)) {
      out.push({ from: base + u.start, to: base + u.end, url: u.url })
      taken.push(u)
    }
    for (const r of detectChannelRefs(line, channels)) {
      if (overlaps(taken, r.start, r.end)) continue
      out.push({ from: base + r.start, to: base + r.end, url: r.url })
      taken.push(r)
    }
    for (const parsed of detectLinks(line, os).slice(0, MAX_PER_LINE)) {
      if (paths >= MAX_PATHS) break
      const start = parsed.prefix?.index ?? parsed.path.index
      const end = parsed.path.index + parsed.path.text.length + (parsed.suffix?.suffix.text.length ?? 0)
      const written = line.slice(start, end)
      // An address is found above (or is not a link); a path read inside one is not a path.
      if (/^(?:https?|tether):/i.test(written) || overlaps(taken, start, end)) continue
      paths++
      out.push({ from: base + start, to: base + end, path: written })
    }
  }
  return out
}

export interface ResolvedFile { path: string; isDirectory: boolean }
export interface NoteLinkFacts {
  /** The folder of the note: a relative path is read against it. */
  baseDir: string
  os: LinkOs
  channels: readonly ChannelRef[]
  /** The disk's answer for a path as written: where it is, or null when it does not exist. */
  resolve(baseDir: string, written: string): Promise<ResolvedFile | null>
}

/** The loose links of a note's text, ready to follow: each carries the app's LinkTarget as its `ref`. Paths that do not exist are left out. */
export async function findNoteLinks(text: string, facts: NoteLinkFacts, cancelled: () => boolean = () => false): Promise<MdFoundLink[]> {
  const found: MdFoundLink[] = []
  const jobs: Promise<void>[] = []
  for (const c of scanNoteLinks(text, facts.os, facts.channels)) {
    if ('url' in c) {
      const target = linkTargetOfUrl(c.url)
      if (target.kind !== 'ignore') found.push({ from: c.from, to: c.to, ref: target })
      continue
    }
    jobs.push((async () => {
      if (cancelled()) return
      const hit = await facts.resolve(facts.baseDir, c.path).catch(() => null)
      if (!hit || cancelled()) return
      found.push({ from: c.from, to: c.to, ref: pathTarget(c.path, hit) })
    })())
  }
  await Promise.all(jobs)
  return found
}

/** The file link of a markdown destination (its `:line:col` becomes the position) once the disk has confirmed it. */
function fileTarget(hit: ResolvedFile, written: string): LinkTarget {
  const suffix = getLinkSuffix(written)
  const position = suffix?.row !== undefined ? { line: suffix.row, ...(suffix.col !== undefined ? { column: suffix.col } : {}) } : undefined
  return { kind: 'file', path: hit.path, isDirectory: hit.isDirectory, ...(position ? { position } : {}) }
}

/** The disk's answers kept for a few seconds (and bounded), keyed by folder and text. */
export function cachedResolver(ask: (baseDir: string, written: string) => Promise<ResolvedFile | null>, now: () => number = Date.now): NoteLinkFacts['resolve'] {
  const kept = new Map<string, { at: number; hit: Promise<ResolvedFile | null> }>()
  return (baseDir, written) => {
    const key = `${baseDir}\n${written}`
    const t = now()
    const old = kept.get(key)
    if (old && t - old.at < PATH_TTL) return old.hit
    if (kept.size >= PATH_CACHE_MAX) kept.delete(kept.keys().next().value!)
    const hit = ask(baseDir, written)
    kept.set(key, { at: t, hit })
    return hit
  }
}

/** What a mouse event on a link of the note asks for: the one table of every surface (link-gesture-rules.ts), Ctrl the link key, no plain click. */
export function noteLinkAct(ev: LinkGestureEvent & { type?: string }, mac: boolean = IS_MAC): LinkAct | undefined {
  // The context menu comes by whatever brings it (the right button, the menu key), as on every link.
  if (ev.type === 'contextmenu') return 'menu'
  return linkEventPlan(ev, { mac, plainOpens: false }).act
}

/** The tip of a link of the note: its gestures in one line, the outside one only when the target has an outside. */
export function noteLinkTip(link: MdLinkTarget, mac: boolean = IS_MAC): string {
  // A path or wikilink of the markdown tree is a file once the disk says so: it has an outside.
  const outside = link.kind === 'found' ? hasOutside(link.ref as LinkTarget) : link.kind === 'url' ? hasOutside(linkTargetOfUrl(link.value)) : true
  return linkGestureTip(mac, { plainOpens: false, outside })
}

/** The file a wikilink names, relative to the note's folder: `name` → `name.md` (a name that already ends in .md is kept). */
export function wikilinkFile(name: string): string | undefined {
  const bare = name.split('|')[0]!.split('#')[0]!.trim()
  if (bare === '') return undefined
  return /\.md$/i.test(bare) ? bare : `${bare}.md`
}

/** A markdown destination as a path candidate: no `#fragment`, percent escapes decoded; undefined for an anchor alone. */
export function pathCandidate(value: string): string | undefined {
  const raw = value.trim().replace(/^<|>$/g, '').replace(/#.*$/, '')
  if (raw === '') return undefined
  try { return decodeURI(raw) } catch { return raw }
}

/** What a link of the note is for the app; undefined for what leads nowhere (no such file, an address of no kind). */
export async function resolveMarkdownLink(target: MdLinkTarget, notePath: string): Promise<LinkTarget | undefined> {
  if (target.kind === 'found') return target.ref as LinkTarget
  if (target.kind === 'url') {
    const link = linkTargetOfUrl(target.value)
    return link.kind === 'ignore' ? undefined : link
  }
  if (isAfar()) return undefined // a file is the PC's: its links wait there
  const baseDir = noteDirOf(notePath)
  const candidate = target.kind === 'wikilink' ? wikilinkFile(target.value) : pathCandidate(target.value)
  if (candidate === undefined) return undefined
  const hit = await window.tether.resolveTerminalLink(baseDir, [candidate], { gitRoot: true }).catch(() => null)
  if (!hit || (target.kind === 'wikilink' && hit.isDirectory)) return undefined
  if (target.kind !== 'path') return { kind: 'file', path: hit.path, isDirectory: hit.isDirectory }
  // `candidate` has no `#` any more: a web page's fragment is read from the destination as written.
  const { fragment } = splitPageFragment(target.value.trim().replace(/^<|>$/g, ''))
  return fragment !== undefined && !hit.isDirectory ? { kind: 'file', path: hit.path, isDirectory: false, fragment } : fileTarget(hit, candidate)
}

/** Where a gesture happened: the pointer (for the menu) and the pane area the note is in (for a quick view). */
export interface NoteLinkAt { x: number; y: number; over?: HTMLElement; /** The note's own pane: the file a link opens is born in its group. */ slotId?: string }

/** Does what `act` asks of a link of the note: opens it (the way `act` says) or shows its menu. */
export async function openMarkdownLink(target: MdLinkTarget, notePath: string, act: LinkAct = 'open', at: NoteLinkAt = { x: 0, y: 0 }): Promise<void> {
  const link = await resolveMarkdownLink(target, notePath)
  if (!link) return
  const origin: LinkOrigin = { baseDir: noteDirOf(notePath), fromNote: true, ...(at.slotId ? { slotId: at.slotId } : {}), ...(at.over ? { over: at.over } : {}) }
  if (act === 'menu') { showLinkMenu(at.x, at.y, link, origin); return }
  openLink(link, { ...origin, how: act })
}

/** The app's links for one note's editor: the `links` option of createMarkdownEditor. `path` and `host` are read at each use (the note may be renamed or moved). */
export function noteMdLinks(note: { path(): string; host(): Element | undefined; id?(): string | undefined }): MdLinks {
  const os: LinkOs = /Windows/.test(navigator.userAgent) ? 'windows' : 'posix'
  const resolve = cachedResolver(async (baseDir, written) => isAfar() ? null : window.tether.resolveTerminalLink(baseDir, [written], { gitRoot: true }).catch(() => null))
  return {
    find: (text, cancelled) => findNoteLinks(text, { baseDir: noteDirOf(note.path()), os, channels: channelRefs(), resolve }, cancelled),
    gesture(link, ev) {
      const act = noteLinkAct(ev)
      if (!act) return false
      const host = note.host()
      const over = host ? paneAreaOf(host) : undefined
      const slotId = note.id?.()
      void openMarkdownLink(link, note.path(), act, { x: ev.clientX, y: ev.clientY, ...(over ? { over } : {}), ...(slotId ? { slotId } : {}) })
      return true
    },
    tip: link => noteLinkTip(link),
    isLinkKey: ev => isModifierDown(ev as MouseEvent),
  }
}
