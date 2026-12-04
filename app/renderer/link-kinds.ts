// The kinds of link target an extension serves (app/shared/links.ts RegisteredLinkKind, e.g. an effort `e_…`): the core does
// not import the extension; the extension declares here how such a target opens, previews and reads, and the core's opener,
// menu and element ask this registry. With nothing registered for a kind, its links are plain text and open nothing.
// Exposed to the extensions as `ui.links.registerKind`. No DOM (unit-tested in test/unit/app.link-kinds.test.ts).
import type { LinkOrigin } from './link-open.ts'
import type { QuickSize } from './quick-card-rules.ts'

/** Where a registered target's quick view goes: the card's size and the pane area it docks over (absent: the modal card). */
export interface LinkKindPreviewAt { size: QuickSize; over?: HTMLElement }

/** What an extension declares for a kind of target it serves. */
export interface LinkKindHandler {
  /** "Abrir em guia" (Ctrl+click, a plain click on text rendered to be read). */
  open(id: string, origin: LinkOrigin): void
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
