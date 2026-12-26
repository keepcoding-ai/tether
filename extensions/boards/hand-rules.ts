// Handing the list to an agent (slice Q6, step 2), as pure functions (no zod, no DOM, no clock): the screen and the daemon's store
// run the very same code. A delivery is kept in the board's record (`hands`): the agent, the issues in the order of the list, what
// the cut held then (so "new" is what entered later), when, and which owners changed and from what. Nothing here touches an issue:
// the owner changes are the person's acts through the board's `act` request, and the notice to the agent is the daemon's.
import type { Summary } from '../issues/schema.ts'
import { ownerAway, ownerHere } from '../issues/away-rules.ts'
import { issueThe } from '../issues/words.ts'
import { agentRef } from './away-refs.ts'
import type { ActPlan, Step } from './many-rules.ts'

/** The most deliveries one board keeps of one machine (one per agent, in practice). */
export const HAND_MAX = 20
/** The most a record holds: those of the other machines come with the board. */
export const HAND_ALL_MAX = 200
/** The most issues one delivery keeps. */
export const HAND_IDS_MAX = 2000

/** An owner the delivery changed: the issue, and who directed it before (absent: nobody). */
export interface HandMove { id: string; from?: string }

/** One delivery. `ids` are the issues handed over, in the order of the list; `had` the ids of the cut at that time. */
export interface Hand { id: string; agent: string; name: string; ids: string[]; had: string[]; at: string; moved: HandMove[] }

/** An issue as the notice to the agent says it: one line, the number and the title. */
export interface HandItem { id: string; number: number; title: string; /** Another issue has the same number. */ twin?: true | undefined }

/** Made on another machine, to an agent of that one: it is only shown here, and only there it changes and warns. */
export const handAway = (h: Pick<Hand, 'agent'>): boolean => agentRef(h.agent) !== undefined
export const ownHands = (hands: readonly Hand[]): Hand[] => hands.filter((h) => !handAway(h))
/** `next` as the deliveries of this machine; the ones of the others stay as the record has them, whatever `next` says. */
export const keepAway = (now: readonly Hand[] | undefined, next: readonly Hand[]): Hand[] => [...ownHands(next).slice(-HAND_MAX), ...(now ?? []).filter(handAway)]

const isOpen = (s: Pick<Summary, 'stage'>): boolean => s.stage !== 'closed'
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** What the screen knows of a delivered issue now: in the cut, or as the daemon told it (`handstate`) when it left. */
export interface HandLook { number: number; title: string; stage: Summary['stage']; owner?: string; withYou: number; paused: boolean }

export const lookOf = (s: Pick<Summary, 'number' | 'title' | 'stage' | 'owner' | 'away' | 'withYou' | 'pause'>): HandLook =>
  ({ number: s.number, title: s.title, stage: s.stage, ...(ownerHere(s) ? { owner: s.owner! } : {}), withYou: s.withYou, paused: s.pause !== undefined })

// ---- what handing over does to each issue ---------------------------------------------------------

export interface HandSplit {
  /** Their owner becomes the agent: no owner, or still planning (or all of them, when the person asked for that). */
  pass: Summary[]
  /** Under way, impeded or presenting with another agent: they stay with him, in the delivery all the same. */
  stay: Summary[]
  /** Already the agent's. */
  mine: Summary[]
}

/** The open issues of `xs` (the order is kept) sorted by what handing over does to each. Closed ones are not handed. */
export function splitHand(xs: readonly Summary[], agent: string, all: boolean): HandSplit {
  const out: HandSplit = { pass: [], stay: [], mine: [] }
  for (const s of xs) {
    if (!isOpen(s)) continue
    if (ownerHere(s) === agent) out.mine.push(s)
    else if (all || !s.owner || s.stage === 'planning') out.pass.push(s)
    else out.stay.push(s)
  }
  return out
}

/** "o rivet", "o rivet e o cast", "o rivet, o cast e o knot". */
function listWords(xs: readonly string[]): string {
  if (xs.length <= 1) return xs[0] ?? ''
  return `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`
}

/** The confirmation in words: "5 passam para o knot; 2 estão andando com o rivet e ficam com ele; 1 já é dele". */
export function handSay(s: HandSplit, agentName: string, nameOf: (slot: string) => string): string {
  const p = s.pass.length, n = s.stay.length, m = s.mine.length
  const owners = [...new Set(s.stay.map((x) => ownerAway(x) ?? nameOf(x.owner ?? '')))]
  return [
    p > 0 && `${p} ${p === 1 ? 'passa' : 'passam'} para o ${agentName}`,
    n > 0 && `${n} ${n === 1 ? 'está andando' : 'estão andando'} com ${listWords(owners.map((o) => `o ${o}`))} e ${n === 1 ? 'fica' : 'ficam'} com ${owners.length === 1 ? 'ele' : 'eles'}`,
    m > 0 && `${m} já ${m === 1 ? 'é dele' : 'são dele'}`,
  ].filter((x): x is string => x !== false).join('; ')
}

/** The label of the one gesture beside the confirmation (off by default) that passes those under way too. */
export const handAllLabel = (n: number): string => (n === 1 ? 'Passar também a que está andando' : `Passar também as ${n} que estão andando`)

/** What the foot's note says once it is done. */
export const handedText = (n: number, agentName: string): string => `${plural(n, 'issue entregue', 'issues entregues')} ao ${agentName}`

/**
 * The act: one owner change for each issue that passes (the way back of each is its own previous owner), and the issues of the
 * delivery in the order given. `plan` is undefined when nothing is open.
 */
export function planHand(xs: readonly Summary[], agent: string, name: string, all: boolean): { plan: ActPlan; items: HandItem[]; split: HandSplit } | undefined {
  const split = splitHand(xs, agent, all)
  const items = xs.filter(isOpen).map((s) => ({ id: s.id, number: s.number, title: s.title }))
  if (items.length === 0) return undefined
  const steps: Step[] = split.pass.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'owner', owner: agent }, back: { issue: s.id, do: 'owner', owner: s.owner ?? '' } }))
  const text = handedText(items.length, name)
  return { plan: { text, who: plural(items.length, 'issue', 'issues'), steps, of: xs.length }, items, split }
}

// ---- the record --------------------------------------------------------------------------------------

/**
 * `next` joins the deliveries: an issue is in one delivery only (it leaves any other that held it, and a delivery left empty goes),
 * and a second delivery to the same agent joins his first (the new ones first, then the ones he had). One of another machine is left as it is.
 */
export function mergeHands(prev: readonly Hand[], next: Hand): Hand[] {
  const set = new Set(next.ids)
  const same = prev.find((h) => h.agent === next.agent)
  const kept = prev.filter((h) => h.agent !== next.agent).map((h) => (handAway(h) ? h : { ...h, ids: h.ids.filter((x) => !set.has(x)) })).filter((h) => h.ids.length > 0)
  if (!same) return [...kept, next]
  const ids = [...next.ids, ...same.ids.filter((x) => !set.has(x))]
  const have = new Set(same.moved.map((m) => m.id))
  const moved = [...same.moved, ...next.moved.filter((m) => !have.has(m.id))].filter((m) => ids.includes(m.id))
  const had = [...new Set([...same.had, ...next.had])].slice(-HAND_IDS_MAX)
  return [...kept, { ...next, ids: ids.slice(0, HAND_IDS_MAX), had, moved }]
}

/** The notice the agent gets, once, at hand-over: short, one line for each issue (number and title), in the order of the list. */
export const NOTICE_LINES = 40
export function noticeOf(board: string, items: readonly HandItem[]): string {
  const clip = (t: string): string => (t.length > 100 ? `${t.slice(0, 99)}…` : t)
  const shown = items.slice(0, NOTICE_LINES).map((x, i) => `${i + 1}. ${issueThe(x)} ${clip(x.title.replace(/\s+/g, ' ').trim())}`)
  const more = items.length - shown.length
  return [`Lista “${clip(board)}” entregue a você: ${plural(items.length, 'issue', 'issues')}, nesta ordem.`, ...shown, ...(more > 0 ? [`e mais ${more}`] : [])].join('\n')
}

/** The notice the agent gets when the order of his delivered list changed: the new order only, and what he has in hand stays. */
export function orderNoticeOf(board: string, items: readonly HandItem[]): string {
  const clip = (t: string): string => (t.length > 100 ? `${t.slice(0, 99)}…` : t)
  const shown = items.slice(0, NOTICE_LINES).map((x, i) => `${i + 1}. ${issueThe(x)} ${clip(x.title.replace(/\s+/g, ' ').trim())}`)
  const more = items.length - shown.length
  return [`Lista “${clip(board)}”: a ordem mudou. Nova ordem, sem interromper o que você já tem em mãos:`, ...shown, ...(more > 0 ? [`e mais ${more}`] : [])].join('\n')
}

/** The two debounce seconds: the agent is told this long after the last move of the order. */
export const ORDER_NOTICE_MS = 2000

// ---- what the quiet line says of it ----------------------------------------------------------------------

/** The open issues of the cut that no delivery knows: they came after the hand-over. In the order of the cut. None when no delivery of this machine could take them. */
export function lateOf(hands: readonly Hand[], cut: readonly Summary[]): Summary[] {
  if (ownHands(hands).length === 0) return []
  const known = new Set<string>()
  for (const h of hands) { for (const x of h.had) known.add(x); for (const x of h.ids) known.add(x) }
  return cut.filter((s) => isOpen(s) && !known.has(s.id))
}

export interface HandLineSay {
  /** "Com knot: 2 de 7 já foram"; with several agents, one text for all. */
  text: string
  /** What else, apart: "1 espera você", and what the agent has in hand now (one delivery only). */
  dim: string
  /** Every delivered issue is closed: the line is a farewell, and the way out is "Dispensar". */
  over: boolean
  late: number
  /** More than one agent holds a part of the list. */
  many: boolean
}

const short = (t: string): string => (t.length > 48 ? `${t.slice(0, 47)}…` : t)

/**
 * The delivery's words. Gone means closed, and a closed one still counts after it left the cut (`look` is what the screen knows of
 * it, the cut's own or what the daemon said). One that is not known yet is not gone. Undefined when nothing was handed over.
 */
export function handLine(given: readonly Hand[], look: (id: string) => HandLook | undefined, late: number, nameOf: (slot: string) => string): HandLineSay | undefined {
  const gone = (h: Hand): number => h.ids.reduce((n, id) => n + (look(id)?.stage === 'closed' ? 1 : 0), 0)
  // The farewell of a delivery of another machine is dismissed there; here it just goes.
  const hands = given.filter((h) => !handAway(h) || gone(h) < h.ids.length)
  if (hands.length === 0) return undefined
  const withWhom = (h: Hand, first: boolean): string => (handAway(h) ? `${first ? 'Entregue' : 'entregue'} a ${handName(h, nameOf)}` : `${first ? 'Com' : 'com'} ${handName(h, nameOf)}`)
  const all = hands.flatMap((h) => h.ids)
  const total = all.length
  const done = all.every((id) => look(id)?.stage === 'closed')
  const one = hands.length === 1 ? hands[0]! : undefined
  let text: string
  if (one) {
    const g = gone(one)
    text = done ? `${withWhom(one, true)}: ${total === 1 ? 'já foi' : `as ${total} já foram`}` : `${withWhom(one, true)}: ${g} de ${total} já ${g === 1 ? 'foi' : 'foram'}`
  } else text = hands.map((h, i) => `${withWhom(h, i === 0)}: ${gone(h)} de ${h.ids.length}`).join('; ')
  const waits = all.reduce((n, id) => { const l = look(id); return n + (l && l.stage !== 'closed' && l.withYou > 0 ? 1 : 0) }, 0)
  const parts: string[] = []
  if (waits > 0) parts.push(waits === 1 ? '1 espera você' : `${waits} esperam você`)
  if (one && !done) {
    const mine = one.ids.flatMap((id) => { const l = look(id); return l && l.stage !== 'closed' && l.owner === one.agent && !l.paused ? [l] : [] })
    const doing = mine.find((l) => l.stage === 'doing')
    const next = mine.find((l) => l.stage === 'planning')
    if (doing) parts.push(`agora: ${short(doing.title)}`)
    else if (next) parts.push(`a seguir: ${short(next.title)}`)
  }
  return { text, dim: parts.join(' · '), over: done, late, many: hands.length > 1 }
}

/** Whom a delivery is with: "knot", or "knot, em outra máquina". */
export const handName = (h: Pick<Hand, 'agent' | 'name'>, nameOf: (slot: string) => string): string =>
  (handAway(h) ? `${h.name || agentRef(h.agent)!.id}, em outra máquina` : nameOf(h.agent) || h.name)

/** "1 nova: incluir", "3 novas: incluir". */
export const lateText = (n: number): string => `${n} ${n === 1 ? 'nova' : 'novas'}: incluir`

/** The deliveries without `agent`'s: "Tirar do knot" ends his part; who directs each issue stays as it is. */
export const without = (hands: readonly Hand[], agent: string): Hand[] => hands.filter((h) => h.agent !== agent)

/** The last delivery of this machine takes the late ones (in the order of the cut): they are in it from now on, and what the cut held now is known. */
export function withLate(hands: readonly Hand[], late: readonly Summary[], moved: readonly HandMove[]): Hand[] {
  const last = ownHands(hands).at(-1)
  if (!last || late.length === 0) return [...hands]
  const add = late.map((s) => s.id)
  const have = new Set(last.moved.map((m) => m.id))
  return hands.map((h) => (h !== last ? h : {
    ...last, ids: [...last.ids, ...add].slice(0, HAND_IDS_MAX), had: [...new Set([...last.had, ...add])].slice(-HAND_IDS_MAX),
    moved: [...last.moved, ...moved.filter((m) => !have.has(m.id))],
  }))
}

/** The same deliveries? (the screen repaints the line only when they change). */
export const sameHands = (a: readonly Hand[] | undefined, b: readonly Hand[] | undefined): boolean => a === b || JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
