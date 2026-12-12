// `tether focus <file> --pad` (app/shared/tether-url.ts `&pad=`): which pad, and whose view of it, a note link opens in.
// Pure (unit-tested in test/unit/app.pad-link-rules.test.ts); app/renderer/main.ts brings the owner forward and opens the file.
import type { NotePad, PadScopeName } from '../shared/tether-url.ts'

/** The ids of the frame pads (extensions/frame-pads/manifest.ts): written in people's layout.json, they never change. */
export const PAD_OF_SCOPE: Record<PadScopeName, string> = {
  panel: 'frame-pads.panel',
  desk: 'frame-pads.desk',
  global: 'frame-pads.global',
}

/** What the plan needs to know about the window. */
export interface PadLinkWorld {
  /** The desk a pane sits in: a queue desk, a system desk or the drawer (a desk like the others); undefined in a pad or unknown. */
  deskOf(paneId: string): string | undefined
  activeDeskId: string
  /** The pane the per-panel pads follow now (the Foco de Mesa's). */
  focusablePanelId: string | undefined
}

export type PadLinkPlan =
  | { ok: true; padId: string; deskId?: string; panelId?: string }
  | { ok: false; message: string }

/** What a link to a pane an extension serves does (see `planPaneLink`). */
export type PaneLinkStep = 'move-into-pad' | 'only-sign' | 'reveal' | 'born-in-pad' | 'born-copy-in-pad' | 'born-behind' | 'born-here'

/**
 * The single decision of how a link places the pane of a registered kind (an issue), the same one a note's link makes:
 * the pane already open in another place than the pad asked MOVES there; already open and asked quietly it only signs;
 * open it is revealed; not open it is born in the pad, behind in the asking agent's desk, or where the person is.
 * `many` (a kind that may have a pane in each place, opt-in: the boards): the pane open in another place than the pad asked is NOT
 * moved, a second one is born in the pad (`born-copy-in-pad`, under `copyPaneId`); already in that pad it is only revealed, and
 * with no pad asked nothing changes.
 */
export function planPaneLink(f: { open: boolean; inWantedPad: boolean; pad: boolean; quiet: boolean; behindDesk: boolean; many?: boolean }): PaneLinkStep {
  if (f.open && f.pad && !f.inWantedPad) return f.many ? 'born-copy-in-pad' : 'move-into-pad'
  if (f.open) return f.quiet ? 'only-sign' : 'reveal'
  if (f.pad) return 'born-in-pad'
  return f.behindDesk ? 'born-behind' : 'born-here'
}

/** The id of the second pane of a `many` target in a pad: `<id>@<pad>` (a desk or panel pad adds its owner), one per pad, so a repeated link finds it. */
export function copyPaneId(paneId: string, pad: { padId: string; deskId?: string | undefined; panelId?: string | undefined }): string {
  const owner = pad.deskId ?? pad.panelId
  return `${paneId}@${pad.padId}${owner ? `:${owner}` : ''}`
}

/**
 * The desk a pane of a frames pad belongs to, the same answer the daemon's desk map gives (door/desk-map.ts padPanesOf): a desk
 * pad's panes to that desk; a panel pad's to the desk of its panel (`deskOf`); the global pad has no owner (undefined).
 */
export function padOwnerDesk(pad: { deskId?: string; panelId?: string }, deskOf: (paneId: string) => string | undefined): string | undefined {
  return pad.deskId ?? (pad.panelId !== undefined ? deskOf(pad.panelId) : undefined)
}

/** Whether the quiet sign (the tab's pulse and seal) is raised: an agent's quiet link left something it did not bring forward. */
export function signsQuietLink(step: PaneLinkStep, quiet: boolean): boolean {
  return quiet && step !== 'born-here'
}

/**
 * The pad a note link opens in and its owner: the global pad has none; the desk pad belongs to the desk of the named pane
 * (the active desk without one); the panel pad to the named pane — which must sit in a desk — or, without one, to the pane
 * in the Foco de Mesa.
 */
export function planPadLink(pad: NotePad, world: PadLinkWorld): PadLinkPlan {
  const padId = PAD_OF_SCOPE[pad.scope]
  if (pad.scope === 'global') return { ok: true, padId }
  if (pad.scope === 'desk') return { ok: true, padId, deskId: (pad.slot ? world.deskOf(pad.slot) : undefined) ?? world.activeDeskId }
  const panelId = pad.slot ?? world.focusablePanelId
  if (!panelId) return { ok: false, message: 'Não há painel em foco para abrir a prancheta do painel.' }
  if (!world.deskOf(panelId)) return { ok: false, message: 'A prancheta do painel só existe para painéis que estão numa mesa (não em outra prancheta).' }
  return { ok: true, padId, panelId }
}
