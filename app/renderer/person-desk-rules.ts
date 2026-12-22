// Which desk a pane born from the PERSON's act is born in: the one decision of every path she opens something by, pure. The app builds
// the picture of the desks (`DeskInfo[]`, queue and system); the answer comes from the affinity rule (`core/desk-affinity`).
// What the drawer and a focused pad decide is not here: they are places, not desks, and keep deciding as they did.
import { placeFor, type DeskInfo, type PlacementWhy } from '../../src/core/desk-affinity.ts'

/**
 * What the person did. `pointed`: a desk she chose on purpose (a menu or card row, duplicate); `reference`: the desk of the pane
 * the act is relative to (the clicked terminal of a link, the tab of a menu); `returning`: a pane coming back, `from` the desk it
 * left (undefined when unknown); `here`: the desk on the screen.
 */
export interface PersonAct {
  pointed?: string
  reference?: string
  returning?: { from?: string }
  here: string
  desks: readonly DeskInfo[]
  /** The last ordinary desk that was on the screen (where a system desk's intruders go). */
  lastQueue?: string
}

/** `goThere`: the desk is not the one on the screen and the person asked to see it (a pane coming back, a system desk's redirect). */
export interface PersonBirth { deskId: string; why: PlacementWhy; goThere: boolean }

/**
 * The desk for what the person opens. A reference counts as pointing, except the pane that is merely the active one of a system
 * desk on the screen (the Browser desk's tab is not a choice: it is where she happens to be, and the protection applies).
 */
export function personBirth(act: PersonAct): PersonBirth | undefined {
  const here = act.desks.find(d => d.id === act.here)
  const referenced = act.reference !== undefined && !(act.reference === act.here && here?.kind === 'system') ? act.reference : undefined
  const pointed = act.pointed ?? referenced
  const origin = act.returning
    ? { by: 'return' as const, ...(act.returning.from !== undefined ? { from: act.returning.from } : {}), here: act.here }
    : { by: 'person' as const, ...(pointed !== undefined ? { pointed } : {}), here: act.here }
  const placed = placeFor(origin, act.desks, act.lastQueue)
  if (!placed) return undefined
  const goThere = placed.deskId !== act.here && (act.returning !== undefined || placed.why === 'system-fallback')
  return { ...placed, goThere }
}

/**
 * What a follow says about its place. `side` ("Abrir ao lado"), `thisDesk` (a "nesta mesa" row) and `pad` name one;
 * `navigation`: the app's own UI, not a link in content. `asker`: the agent whose link it is (its own placement applies). `onScreen`: the desk on the
 * screen. `fromPad`: the link is in a pad, or a pad has the focus.
 */
export interface LinkAct { side?: boolean | undefined; thisDesk?: boolean | undefined; navigation?: boolean | undefined; pad?: boolean; asker?: string | undefined; onScreen: string; fromPad?: boolean }

/** The desk marked as the default one (never an agent's). */
export function defaultDesk<D extends { id: string; default?: boolean; agent?: boolean }>(desks: readonly D[]): D | undefined {
  return desks.find(d => d.default && !d.agent)
}

/**
 * The default desk, when what this link opens is to be born there; undefined: placement as always. A default desk that is
 * already on the screen needs no redirect, unless the link comes from a pad (which would otherwise keep the tab).
 */
export function linkDesk(act: LinkAct, desks: readonly { id: string; default?: boolean; agent?: boolean }[]): string | undefined {
  if (act.side || act.thisDesk || act.pad || act.navigation || act.asker !== undefined) return undefined
  const home = defaultDesk(desks)?.id
  return home === act.onScreen && !act.fromPad ? undefined : home
}

/** Where a pane is when it closes, for the way back: only an ordinary desk is worth remembering (a system desk's tabs are not reopened into it). */
export function rememberedDesk(deskId: string | undefined, desks: readonly DeskInfo[]): string | undefined {
  return deskId !== undefined && desks.some(d => d.id === deskId && d.kind === 'queue') ? deskId : undefined
}
