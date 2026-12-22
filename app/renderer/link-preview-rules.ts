// What a link's quick view shows, by kind of target (pure, unit-tested in test/unit/app.link-preview-rules.test.ts). Ctrl+Alt+click
// ("Espiar") shows it in the small docked card, Ctrl+Shift+click ("Visualizar") in the large one; a target with no preview opens
// in a tab instead, and its menu has no "Espiar" / "Visualizar". A link followed with the plain open gesture is seen first in
// the large card too (opensInQuickViewFirst). main.ts followLink only carries out what these decide.
//
//   pane      tether://tab/<id> of a pane the app has live    the pane itself (lent, or the agent's own card)
//   file      a file path, or tether://note?path=…            the pane "Abrir em guia" would open for it (the file openers')
//   channel   tether://channel/<id>, or a #name link          the channel's pane (the channels extension on)
//   url       http(s)                                         a tab of the tether's browser (the browser extension on)
//   pane      an agent (its slot id), while live              its tab, or its own card when it has none
//   channel   a speech (`name#N`)                             the channel's pane, at that speech
//   registered an effort, with its extension's preview        whatever the extension shows (link-kinds.ts)
//   none      a folder, an unknown pane, an address without the browser, a channel without its extension
import type { LineColumn } from '../shared/file-open.ts'
import { type LinkTarget, registeredKindOf } from '../shared/links.ts'
import { askerOf, parseTetherUrl } from '../shared/tether-url.ts'
import type { LinkHow } from './link-gesture-rules.ts'
import type { QuickSize } from './quick-card-rules.ts'

export type LinkPreview =
  | { kind: 'pane'; paneId: string }
  | { kind: 'file'; path: string; position?: LineColumn }
  /** `seq`: the speech the card shows (a speech link); absent, the channel where it was. */
  | { kind: 'channel'; channelId: string; seq?: number }
  | { kind: 'url'; url: string }
  /** A target an extension serves (link-kinds.ts): its own preview. */
  | { kind: 'registered'; linkKind: string; id: string }

export interface LinkPreviewFacts {
  /** Whether the app has a live pane (a tab of any type, or a live agent) with this id. */
  paneLive(id: string): boolean
  /** The channels extension is on (its pane type exists). */
  channels: boolean
  /** The browser extension is on and publishes its opener. */
  tetherBrowser: boolean
  /** Whether an extension serves this kind of target with a preview (link-kinds.ts). Absent: none does. */
  kindPreview?(kind: string): boolean
}

/** The preview of a link; undefined when it has none (the gesture then opens it in a tab). */
export function linkPreviewOf(target: LinkTarget, facts: LinkPreviewFacts): LinkPreview | undefined {
  const registered = registeredKindOf(target)
  if (registered) return facts.kindPreview?.(registered.kind) ? { kind: 'registered', linkKind: registered.kind, id: registered.id } : undefined
  switch (target.kind) {
    case 'agent':
      return facts.paneLive(target.id) ? { kind: 'pane', paneId: target.id } : undefined
    case 'speech':
      return facts.channels ? { kind: 'channel', channelId: target.channel, seq: target.seq } : undefined
    case 'file':
      if (target.isDirectory) return undefined
      return { kind: 'file', path: target.path, ...(target.position ? { position: target.position } : {}) }
    case 'channel':
      return facts.channels ? { kind: 'channel', channelId: target.id } : undefined
    case 'external':
      return facts.tetherBrowser && /^https?:\/\//i.test(target.url.trim()) ? { kind: 'url', url: target.url } : undefined
    case 'tether': {
      const link = parseTetherUrl(target.url)
      if (!link) return undefined
      if (link.kind === 'tab') return facts.paneLive(link.id) ? { kind: 'pane', paneId: link.id } : undefined
      if (link.kind === 'note') return { kind: 'file', path: link.path }
      if (link.kind === 'issue' || link.kind === 'board' || link.kind === 'workflow') return undefined // an issue, a board or a workflow is a registered target (links.ts linkTargetOfUrl), never a plain tether one
      return facts.channels ? { kind: 'channel', channelId: link.id } : undefined
    }
    default:
      return undefined
  }
}

/**
 * What a follow says of itself (link-open.ts LinkOrigin, as main.ts reads it): `asTab`, a menu row that asked for a tab;
 * `starredFollow`, the plain click on an address whose "Abrir em guia" star the person set herself.
 */
export interface PlainFollow {
  how: LinkHow
  navigation?: boolean | undefined
  side?: boolean | undefined
  thisDesk?: boolean | undefined
  asTab?: boolean | undefined
  starredFollow?: boolean | undefined
}

/** How the target stands now: `hasTab`, it already has a tab; `ended`, a pane with neither a tab nor a live agent. */
export interface LinkTargetNow { hasTab: boolean; ended?: boolean }

/**
 * Whether a followed link is seen first in the large quick view, with no desk, rather than born as a tab: only the plain open
 * gesture on a link in content, on a target with a preview and no tab yet. An agent's link (it names who asked, or a pad)
 * keeps its own placement.
 */
export function opensInQuickViewFirst(target: LinkTarget, follow: PlainFollow, preview: LinkPreview | undefined, now: LinkTargetNow): boolean {
  if (!preview || now.hasTab || now.ended) return false
  if (follow.how !== 'open' || follow.navigation || follow.side || follow.thisDesk || follow.asTab || follow.starredFollow) return false
  const link = target.kind === 'tether' ? parseTetherUrl(target.url) : undefined
  return !link || (askerOf(link) === undefined && !('pad' in link && link.pad))
}

/** The card's size for a way of opening: "Espiar" the small docked card, "Visualizar" the large one; undefined for any other. */
export function previewSizeOf(how: LinkHow): QuickSize | undefined {
  return how === 'peek' ? 'docked' : how === 'view' ? 'large' : undefined
}
