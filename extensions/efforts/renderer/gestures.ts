// Where the efforts' views ask what a click means. The core's table (TetherUi.gestures: the defaults the manifest declares
// with the person's changes over them) is bound on activation; until then, and in unit tests with no core, the manifest's
// defaults answer, so a view never has to know whether it is bound.
import { GestureTable, type GestureEvent } from '../../../app/renderer/mouse-gestures.ts'
import { GESTURES } from '../manifest.ts'

export type GestureResolver = (surface: string, ev: GestureEvent) => string | undefined

const defaults = new GestureTable()
defaults.declare(GESTURES)

let resolver: GestureResolver = (surface, ev) => defaults.resolve(surface, ev)

/** The command a click on `surface` asks for (undefined: the click means nothing there). */
export const resolveGesture: GestureResolver = (surface, ev) => resolver(surface, ev)

/** Binds the core's table; the returned function goes back to the defaults. */
export function bindGestures(r: GestureResolver): () => void {
  resolver = r
  return () => { if (resolver === r) resolver = (surface, ev) => defaults.resolve(surface, ev) }
}
