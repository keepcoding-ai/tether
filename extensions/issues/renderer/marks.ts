// The marks of the tab: the state icons of the plan (also the ones of a deliverable still to be made) and the two the app's table
// does not have (a package for a delivery, the question mark is the app's own). One place, so the plan and the rows draw alike.
import alarm from '@phosphor-icons/core/assets/regular/alarm.svg'
import caretDown from '@phosphor-icons/core/assets/regular/caret-down.svg'
import chatCircleDots from '@phosphor-icons/core/assets/regular/chat-circle-dots.svg'
import check from '@phosphor-icons/core/assets/regular/check.svg'
import linkSimple from '@phosphor-icons/core/assets/regular/link-simple.svg'
import checkCircle from '@phosphor-icons/core/assets/regular/check-circle.svg'
import circleDashed from '@phosphor-icons/core/assets/regular/circle-dashed.svg'
import circleHalf from '@phosphor-icons/core/assets/regular/circle-half.svg'
import memory from '@phosphor-icons/core/assets/regular/memory.svg'
import packageIcon from '@phosphor-icons/core/assets/regular/package.svg'
import pauseCircle from '@phosphor-icons/core/assets/regular/pause-circle.svg'
import questionIcon from '@phosphor-icons/core/assets/regular/question.svg'
import warningCircle from '@phosphor-icons/core/assets/regular/warning-circle.svg'
import { icon } from '../../../app/renderer/icons.ts'
import { svgNode } from '../../../app/renderer/svg-node.ts'
import type { PlanState } from '../schema.ts'
import type { TurnView } from './view-rules.ts'

const templates = new Map<string, SVGSVGElement>()
/** An icon the core's table does not have. */
export function own(source: string): SVGSVGElement {
  let el = templates.get(source)
  if (!el) {
    el = svgNode(source)
    el.classList.add('ph')
    el.setAttribute('aria-hidden', 'true')
    el.setAttribute('focusable', 'false')
    templates.set(source, el)
  }
  return el.cloneNode(true) as SVGSVGElement
}

export const STATE_ICON: Record<PlanState, () => SVGSVGElement> = {
  planned: () => own(circleDashed), doing: () => icon('circle-half'), blocked: () => own(warningCircle), done: () => own(checkCircle), parked: () => own(pauseCircle),
}

/**
 * The ring of something new (hollow and neutral; the filled dot is only for what waits for the person or speaks to her). It goes inline
 * before the text of its row and is named, so the row's accessible name says it too.
 */
export function newsRing(title = 'novidade'): HTMLElement {
  const ring = document.createElement('span')
  ring.className = 'is-ring'
  ring.title = title
  ring.setAttribute('role', 'img')
  ring.setAttribute('aria-label', title)
  return ring
}

/** A folded section's news, in its head: the ring and "N novidades" (the words say it, so the ring is mute). */
export function newsBadge(words: string): HTMLElement {
  const ring = document.createElement('span')
  ring.className = 'is-ring'
  ring.setAttribute('aria-hidden', 'true')
  const badge = document.createElement('span')
  badge.className = 'is-news'
  badge.append(ring, words)
  return badge
}

/** A deadline that passed. */
export const ALARM = (): SVGSVGElement => own(alarm)
/** To talk to an agent. */
export const talkMark = (): SVGSVGElement => own(chatCircleDots)
/** Whose turn it is in an impeded issue; the person's has the orange dot instead (`you`: none). */
export const TURN_MARK: Record<Exclude<TurnView['icon'], 'you'>, () => SVGSVGElement> = {
  question: () => icon('question'), flag: () => icon('flag'), pause: () => icon('pause'), check: () => icon('check'), memory: () => own(memory), alarm: ALARM,
}

/** A delivery (the light form's mark). */
export const packageMark = (): SVGSVGElement => own(packageIcon)

/**
 * The marks of the rows, as CSS masks: one variable each on the tab's root, drawn by `::before`, so a row pays no node for its mark
 * (a light item is at most a dozen). The icon's own colours do not matter: a mask keeps only its shape.
 */
export const MARKS: Record<string, string> = {
  question: questionIcon, package: packageIcon, planned: circleDashed, doing: circleHalf, blocked: warningCircle, done: checkCircle, parked: pauseCircle,
}
/** The signs of an item's strip (item-strip.ts), masks like the marks. */
const SIGNS: Record<string, string> = { talk: chatCircleDots, caret: caretDown, link: linkSimple, check }
const vars = (of: Record<string, string>): [string, string][] => Object.entries(of).map(([k, src]) => [`--is-mk-${k}`, `url("data:image/svg+xml,${encodeURIComponent(src)}")`])
export const markVars = (): [string, string][] => vars(MARKS)
export const signVars = (): [string, string][] => vars(SIGNS)
