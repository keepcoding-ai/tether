// The core's door to "which channels exist" and "open a channel's pane" for the links of every surface. The channels extension
// registers a source (ext-api `links.provideChannels`); the core never imports it. The list is the extension's own cache,
// kept fresh by the events it already hears: a surface asks it on every scan, never the daemon.
import { type ChannelRef, detectChannelRefs } from '../shared/links.ts'

export interface ChannelSource {
  /** Every channel known now, open or closed. Synchronous: a cache. */
  list(): readonly ChannelRef[]
  /**
   * Opens the channel's pane, or brings the existing one forward. With `deskId` a new pane is born in that desk, behind (the visible
   * desk and the keyboard stay; `front`: as that desk's tab in front); an existing one is brought forward as always, unless `quiet` (an agent's link): then it stays where it is.
   * 'born': a new pane; 'revealed': the existing one; 'none': no such channel, or the desk refused.
   */
  open(channelId: string, opts?: { deskId?: string; front?: boolean; quiet?: boolean }): 'born' | 'revealed' | 'none'
  /** The id of the channel's open pane (to sign it), when it has one. */
  paneOf(channelId: string): string | undefined
  /** Opens the channel at speech `seq` (or brings it forward and shows it there). Absent: a speech link opens the channel. */
  openSpeech?(channelId: string, seq: number): boolean
  /** The next view of the channel to appear shows speech `seq` (a live one shows it now): said before its quick view is built. */
  showSpeech?(channelId: string, seq: number): void
}

let source: ChannelSource | undefined

/** The extension registers its source; returns the way to take it back. */
export function setChannelSource(next: ChannelSource): { dispose(): void } {
  source = next
  return { dispose: () => { if (source === next) source = undefined } }
}

/** The channels links can name now (empty while the extension is off). */
export function channelRefs(): readonly ChannelRef[] {
  return source?.list() ?? []
}

/** Follows a channel link; `undefined` when no extension serves channels, else what the extension did (see `ChannelSource.open`). */
export function openChannelLink(channelId: string, opts?: { deskId?: string; front?: boolean; quiet?: boolean }): 'born' | 'revealed' | 'none' | undefined {
  return source?.open(channelId, opts)
}

/** Follows a speech link: the channel at that speech; the channel alone when the extension cannot go to a speech. */
export function openSpeechLink(channelId: string, seq: number): void {
  if (source?.openSpeech) { source.openSpeech(channelId, seq); return }
  openChannelLink(channelId)
}

/** Asks the channel's next view (or the live one) to show speech `seq`; nothing when the extension cannot. */
export function showSpeechNext(channelId: string, seq: number): void {
  source?.showSpeech?.(channelId, seq)
}

/** The open pane of a channel, when the extension serves channels and the channel has one. */
export function channelPaneOf(channelId: string): string | undefined {
  return source?.paneOf(channelId)
}

const SKIP = new Set(['A', 'CODE', 'PRE', 'SCRIPT', 'STYLE', 'TEXTAREA'])

/**
 * Turns each `#name` of an existing channel in the text of `root` (a rendered markdown) into an `<a href="tether://channel/<id>">`.
 * Links, code and preformatted text are left as they are. Text nodes only: nothing is ever written as HTML.
 */
export function linkifyChannelRefs(root: Element): void {
  const channels = channelRefs()
  if (channels.length === 0) return
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, {
    acceptNode: node => {
      for (let p = node.parentElement; p && p !== root; p = p.parentElement) if (SKIP.has(p.tagName)) return 2 /* FILTER_REJECT */
      return node.nodeValue?.includes('#') ? 1 /* FILTER_ACCEPT */ : 3 /* FILTER_SKIP */
    },
  })
  const nodes: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
  for (const node of nodes) {
    const text = node.nodeValue ?? ''
    const found = detectChannelRefs(text, channels)
    if (found.length === 0) continue
    const frag = doc.createDocumentFragment()
    let at = 0
    for (const l of found) {
      if (l.start > at) frag.append(text.slice(at, l.start))
      const a = doc.createElement('a')
      a.setAttribute('href', l.url)
      a.textContent = text.slice(l.start, l.end)
      frag.append(a)
      at = l.end
    }
    if (at < text.length) frag.append(text.slice(at))
    node.replaceWith(frag)
  }
}
