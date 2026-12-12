// The kinds of link target an extension serves (app/shared/links.ts RegisteredLinkKind, e.g. an effort `e_…`): the core does
// not import the extension; the extension declares here how such a target opens, previews and reads, and the core's opener,
// menu and element ask this registry. With nothing registered for a kind, its links are plain text and open nothing.
// Exposed to the extensions as `ui.links.registerKind`. No DOM (unit-tested in test/unit/app.link-kinds.test.ts).
import type { LinkOrigin } from './link-open.ts'
import type { QuickSize } from './quick-card-rules.ts'

/** Where a registered target's quick view goes: the card's size and the pane area it docks over (absent: the modal card). */
export interface LinkKindPreviewAt { size: QuickSize; over?: HTMLElement }

/** The pane a target lives in: what the core needs to place it (a pane type of the extension, the pane's id, its title and params). */
export interface LinkKindPane {
  type: string; id: string; title?: string; params?: Record<string, unknown>
  /** Opt-in: the target may be open in several places. A link that asks for a pad where it is open elsewhere births a second pane there (`<id>@<pad>`) instead of moving the first. */
  many?: true
}

/** What an extension declares for a kind of target it serves. */
export interface LinkKindHandler {
  /**
   * "Abrir em guia" (Ctrl+click, a plain click on text rendered to be read). `item`: the part of the target the link names (an
   * issue's `p3`). A handler that offers `pane` is not asked to open: the core places the pane (see `pane`) and `open` is
   * only the fallback when `pane` gives none.
   */
  open(id: string, origin: LinkOrigin, item?: string): void
  /**
   * The pane this target lives in, so that the CORE places it (a pad when the link asks for one, the asking agent's desk, the
   * quiet sign, the desk in view) with the same pieces a note's and a channel's links use. Undefined (the target is unknown):
   * the core falls back to `open`, which says so. Absent: `open` does it all, as for an effort.
   */
  pane?(id: string): LinkKindPane | undefined
  /**
   * The link names a part of the target: bring it into view in the pane (`paneId`, the one `pane` named) — open the folded path
   * to it, scroll, flash. Called once the pane exists, for a new pane and for one already open, which may be hidden: then
   * it only marks what is to be shown and pays when the pane appears. Never an act: a link only opens or focuses.
   */
  reveal?(paneId: string, item?: string): void
  /** "Espiar" / "Visualizar": the target in the quick view. Absent: the kind has no preview (those gestures open it in a tab). */
  preview?(id: string, at: LinkKindPreviewAt): void
  /** What a link shows when its surface gives no text (the effort's title). */
  label?(id: string): string | undefined
  /** What "Copiar link" copies; the id when absent. */
  copy?(id: string): string
}

const kinds = new Map<string, LinkKindHandler>()

/** Registers how a kind of target opens; disposing withdraws it (its links go back to plain text). The last registration wins. */
export function registerLinkKind(kind: string, handler: LinkKindHandler): { dispose(): void } {
  kinds.set(kind, handler)
  return { dispose: () => { if (kinds.get(kind) === handler) kinds.delete(kind) } }
}

/** The handler of a kind, while an extension serves it. */
export function linkKindHandler(kind: string): LinkKindHandler | undefined {
  return kinds.get(kind)
}
