// The card of one issue on the board, as data and then as DOM. The data (`cardView`) is pure: what waits for the person, the task
// under way, the owner, up to two tags and the day. Two cards with the same signature are the same card, so the reconcile leaves
// the node as it is. No requests: the pane gives the click.
import { identityOf, markOf } from '../../../app/renderer/agent-identity.ts'
import { icon } from '../../../app/renderer/icons.ts'
import type { Summary } from '../../issues/schema.ts'
import { issueNo, issueSpoken, issueTitled, milestoneCount, planStateCount } from '../../issues/words.ts'
import { agentPiece, whoOf, type OwnerLinks, type Who } from './agent-piece.ts'
import { el } from './dom.ts'
import { buildSide, buildTurn, buildWhy, saysWait, sideView, turnView, type SideView, type TurnView } from './turn-view.ts'

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const two = (n: number): string => String(n).padStart(2, '0')
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export const TAGS_SHOWN = 2

/** The day the issue last moved, short: the hour today, "ontem", else the day and month (the year too when it is not this one). */
export function whenWord(iso: string, now: number): { text: string; title: string } {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return { text: '', title: iso }
  const day = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const apart = Math.round((day(new Date(now)) - day(at)) / 864e5)
  const hour = `${two(at.getHours())}:${two(at.getMinutes())}`
  const date = `${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() === new Date(now).getFullYear() ? '' : ` ${at.getFullYear()}`}`
  const title = `mexida ${apart === 0 ? 'hoje' : apart === 1 ? 'ontem' : date}, ${hour}`
  return { text: apart === 0 ? hour : apart === 1 ? 'ontem' : date, title }
}

export type NowKind = 'doing' | 'blocked' | 'check'
/** How much of the plan has gone. `ms`: the numbers count milestones (they get a bar); else they count the leaves. */
export interface CardPlan { done: number; doing: number; blocked: number; all: number; ms: boolean }

/** The same numbers the issue's screen shows: the milestones when the plan has them, else its leaves (parked ones left out). */
export function cardPlan(s: Summary): CardPlan {
  if (s.milestones) return { ...s.milestones, ms: true }
  const c = s.counts
  return { done: c.done, doing: c.doing, blocked: c.blocked, all: c.planned + c.doing + c.blocked + c.done, ms: false }
}

/** The plan in words, for the tip and the reader. */
export function planWords(p: CardPlan): string {
  const of = `${p.done} de`
  if (!p.ms) return `${of} ${p.all} ${p.all === 1 ? 'feito' : 'feitos'}`
  const blocked = p.blocked > 0 ? `, ${planStateCount('blocked', p.blocked)}` : ''
  return `${of} ${milestoneCount(p.all)} ${p.all === 1 ? 'feito' : 'feitos'}${blocked}`
}

export interface CardView extends Who {
  id: string
  number: number
  title: string
  /** What waits for the person ("2 perguntas, 1 entrega"). */
  waits: string | undefined
  now: { kind: NowKind; text: string } | undefined
  /** Whose turn it is and why, in an impeded issue: it takes the place of `now`. */
  turn: TurnView | undefined
  /** Steps impeded while another goes on. */
  side: SideView | undefined
  plan: CardPlan
  /** The board shows compact cards. In the view, so the signature redraws the card on a flip. */
  compact: boolean
  /** Alt+click peeks the issue (the issues' acts are on). */
  peeks: boolean
  tags: string[]
  moreTags: number
  when: string
  whenTitle: string
}

/** What a card says of an issue. The summary's counts decide, the words are the daemon's (`now`, `toName`). */
export function cardView(s: Summary, now: number, links?: Pick<OwnerLinks, 'get' | 'identity' | 'drew'>, peeks = false, compact = false): CardView {
  const turn = turnView(s, now)
  // What the turn already says is not said twice: the one question, the deliveries.
  const q = saysWait(turn) && turn?.from !== 'delivery' && s.questions === 1 ? 0 : s.questions
  const d = s.to === 'user' && turn?.from !== 'delivery' ? s.delivered : 0
  const waits = [q > 0 ? plural(q, 'pergunta', 'perguntas') : '', d > 0 ? plural(d, 'entrega', 'entregas') : ''].filter(Boolean).join(', ')
  const open = s.stage !== 'closed'
  const conf = open && s.to !== 'user' && s.delivered > 0 ? s.delivered : 0
  const plan = cardPlan(s)
  const doing: CardView['now'] = !open || turn ? undefined
    : s.now ? { kind: 'doing', text: s.now }
      // Counts what the plan's number counts.
      : plan.blocked > 0 ? { kind: 'blocked', text: planStateCount('blocked', plan.blocked) }
        : conf > 0 ? { kind: 'check', text: `${s.toName} confere ${plural(conf, 'entrega', 'entregas')}` }
          : undefined
  const w = whenWord(s.updated, now)
  return {
    id: s.id, number: s.number, title: s.title, waits: waits || undefined, now: doing, turn, side: doing?.kind === 'doing' ? sideView(s, plan.blocked) : undefined, plan, peeks, compact,
    ...whoOf(s.owner, s.ownerName || 'sem dono', links),
    tags: s.tags.slice(0, TAGS_SHOWN), moreTags: Math.max(0, s.tags.length - TAGS_SHOWN), when: w.text, whenTitle: w.title,
  }
}

const OPEN_TIP = 'Clique: abrir a issue'
/** The card peeks too (card-acts.ts), while the issues' acts are on. */
const PEEK_TIP = `${OPEN_TIP}\nAlt+clique: espiar`
export const openTip = (peeks: boolean): string => (peeks ? PEEK_TIP : OPEN_TIP)

/**
 * The button that opens an issue: the number first (grey, never cut), a space, the title. One inline run, so the clamp and the
 * ellipsis cut the end of the title; the label says the issue once to a reader; the tip names it with its number.
 */
export function titleButton(cls: string, v: { number: number; title: string }, tip = OPEN_TIP): HTMLButtonElement {
  const b = el('button', cls)
  b.type = 'button'
  b.append(el('span', 'bd-no', issueNo(v.number)), document.createTextNode(` ${v.title}`))
  b.setAttribute('aria-label', issueSpoken(v))
  b.title = `${issueTitled(v)}\n${tip}`
  return b
}

export const cardSig = (v: CardView): string => JSON.stringify(v)

/** Bar and "3/7" with milestones, only the number without them, nothing with no plan. A card, a row and a line draw this one. */
export function buildPlan(p: CardPlan): HTMLElement | undefined {
  if (p.all === 0) return undefined
  const box = el('span', 'bd-pl')
  box.setAttribute('role', 'img')
  box.title = planWords(p)
  box.setAttribute('aria-label', box.title)
  if (p.ms) {
    const bar = el('span', 'pa-bar')
    for (const state of ['done', 'doing', 'blocked'] as const) {
      if (p[state] === 0) continue
      const part = el('i', state)
      part.style.width = `${(p[state] / p.all) * 100}%`
      bar.append(part)
    }
    box.append(bar)
  }
  box.append(el('span', 'pa-n', `${p.done}/${p.all}`))
  return box
}

/** An owner is its identity, one piece (an agent's stops the click, so the card does not open); with nobody, plain words. */
export function buildWho(v: Who, links: OwnerLinks | undefined): HTMLElement {
  if (links && v.ownerId && v.face && v.ownerLink && v.ownerLink !== 'person') return agentPiece(v.ownerId, v.face, v.ownerLink, links)
  const who = el('span', 'bd-who')
  if (v.ownerLink === 'person') who.append(markOf(identityOf({ kind: '', name: v.owner, seed: 'user' })))
  who.append(el('span', '', v.owner))
  return who
}

/** "2 perguntas, 1 entrega": what waits for the person. A card and a row draw this one. */
export function buildWaits(text: string): HTMLElement {
  const w = el('span', 'bd-cm')
  w.append(el('span', 'bd-dotm'), el('span', '', text))
  return w
}

/** What is going on, and at its end the steps impeded meanwhile. A card and a row draw this one. */
export function buildNow(now: NonNullable<CardView['now']>, side: SideView | undefined): HTMLElement {
  const n = el('span', `bd-cn ${now.kind === 'blocked' ? 'bk' : ''} ${side ? 'sd' : ''}`)
  n.append(icon(now.kind === 'blocked' ? 'question' : now.kind === 'check' ? 'check' : 'circle-half'), el('span', '', now.text))
  n.title = now.text
  if (side) n.append(buildSide(side))
  return n
}

/** The card's DOM. The title is the button (Enter opens it); the whole card is the click (data-open on the card, one listener on the pane). */
export function buildCard(v: CardView, links?: OwnerLinks): HTMLElement {
  const card = el('article', 'bd-card')
  card.dataset.open = v.id
  const h = el('h4')
  const t = titleButton('bd-t', v, openTip(v.peeks))
  h.append(t)
  card.append(h)
  if (v.turn) {
    card.append(buildTurn(v.turn, v.compact ? v.turn.short : undefined))
    if (!v.compact) card.append(buildWhy(v.turn))
  }
  if (v.waits) card.append(buildWaits(v.waits))
  // Compact: one line says why to look, and what waits for the person wins.
  if (v.now && !(v.compact && v.waits)) card.append(buildNow(v.now, v.side))
  const f = el('div', 'bd-cf')
  f.append(buildWho(v, links))
  const plan = buildPlan(v.plan)
  if (plan) f.append(plan)
  if (!v.compact && v.tags.length > 0) {
    const g = el('span', 'bd-ctg')
    for (const tag of v.tags) g.append(el('span', 'bd-tag', tag))
    if (v.moreTags > 0) g.append(el('span', 'bd-dim', `+${v.moreTags}`))
    f.append(g)
  }
  const time = el('time', '', v.when)
  time.title = v.whenTitle
  f.append(time)
  card.append(f)
  return card
}
