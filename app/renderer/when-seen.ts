// What a pane reads of the house waits, from afar, until the pane is on screen, so a house costs what is seen of it and not its
// size. A desk out of sight keeps its size and its tabs in front (styles.css: it is only `visibility: hidden`), so neither the
// size nor the tab says it: `inSight` looks at both. On the PC nothing waits.
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'
import { isAfar } from './afar.ts'

/** The pane is laid out, in a place that shows. */
export const inSight = (element: Element): boolean => element.clientHeight > 0 && getComputedStyle(element).visibility !== 'hidden'

/** What waits, by its element. One pair of observers for all of it, alive only while something waits. */
const waiting = new Map<Element, Set<() => void>>()
let sizes: ResizeObserver | undefined
let places: MutationObserver | undefined

function look(elements: Iterable<Element>): void {
  for (const element of [...elements]) {
    const all = waiting.get(element)
    if (!all || !inSight(element)) continue
    leave(element)
    for (const then of all) try { then() } catch (e) { console.error('whenSeen', e) }
  }
}

function leave(element: Element): void {
  waiting.delete(element)
  sizes?.unobserve(element)
  if (waiting.size > 0) return
  sizes?.disconnect()
  places?.disconnect()
  sizes = places = undefined
}

/** Runs `then` once: now on the PC, or when `element` is in sight; from afar else, when it first is. */
export function whenSeen(element: Element, then: () => void): IDisposable {
  if (!isAfar() || inSight(element)) { then(); return toDisposable(() => {}) }
  sizes ??= new ResizeObserver(rows => look(rows.map(r => r.target)))
  if (!places) {
    // The places that hide what they hold without changing its size (a desk, a drawer) say it by a class of their own.
    places = new MutationObserver(rows => { if (rows.some(r => (r.target as Element).matches('.desk-layer, .pad'))) look(waiting.keys()) })
    places.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] })
  }
  let all = waiting.get(element)
  if (!all) waiting.set(element, all = new Set())
  all.add(then)
  sizes.observe(element)
  return toDisposable(() => {
    const now = waiting.get(element)
    if (now?.delete(then) && now.size === 0) leave(element)
  })
}
