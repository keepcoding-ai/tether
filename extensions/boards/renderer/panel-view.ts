// The board seen as a panel: numbers (com você, paradas, blocked and suspended only when there are some, then one per column the board
// shows) and five sections (Espera por você, Parou, Impedidas, Andando agora, Quem dirige). Read only: a number opens a menu the pane builds, a line
// opens its issue. A number is rebuilt when its value changes, a line when its words change; the rest stays. Only what the summaries say:
// the first open question, the plan's numbers (the card's), the current task, the owner; nothing is asked of the daemon.
import { icon } from '../../../app/renderer/icons.ts'

import type { Summary } from '../../issues/schema.ts'
import { PAUSE_MANY, PAUSE_NAME, STAGE_MANY, STAGE_NAME, WITH_BLOCKED_STEP, toCheckCount } from '../../issues/words.ts'
import { OPEN_STAGES, type Stage } from '../filter-rules.ts'
import { PANEL_FIRST, MORE_STEP, tokenName, whyStill, type NumberKey, type Panel } from '../view-rules.ts'
import { whoOf, type OwnerLinks, type Who } from './agent-piece.ts'
import { buildPlan, buildWho, cardPlan, openTip, titleButton, whenWord, type CardPlan } from './card.ts'
import { el, reconcile, setHidden } from './dom.ts'
import { buildDue, buildSide, buildTurn, saysWait, sideView, turnView, type SideView, type TurnView } from './turn-view.ts'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export type SectionKey = 's-me' | 's-stop' | 's-imp' | 's-go'
const SECTIONS: readonly { key: SectionKey; title: string; none: string; col: 0 | 1 }[] = [
  { key: 's-me', title: 'Espera por você', none: 'Nada espera por você aqui.', col: 0 },
  { key: 's-stop', title: 'Parou', none: 'Nada parado.', col: 0 },
  { key: 's-imp', title: 'Impedidas', none: 'Nada impedido.', col: 1 },
  { key: 's-go', title: 'Andando agora', none: 'Nada andando.', col: 1 },
]

interface NumView { key: NumberKey; n: number; label: string; cls: string; stage: Stage | undefined }
interface LineView { id: string; number: number; title: string; when: string; whenTitle: string; icon: 'question' | 'check' | 'pause' | 'clock' | 'robot'; text: string; dim: string; turn?: TurnView; side?: SideView; plan: CardPlan; peeks: boolean }

/** The moment's word agreeing with the number written before it. */
const stageWord = (stage: Stage, n: number): string => (n === 1 ? STAGE_NAME : STAGE_MANY)[stage]

/** The numbers, in order: com você, paradas, blocked and suspended when there are some, then the columns the board shows. */
export function numbersOf(p: Panel, stages: readonly Stage[], totals: Partial<Record<Stage, number>>): NumView[] {
  const out: NumView[] = [
    { key: 'me', n: p.me.length, label: 'com você', cls: 'me', stage: undefined },
    { key: 'stop', n: p.stop.length, label: 'paradas', cls: 'st', stage: undefined },
  ]
  if (p.blk.length > 0) out.push({ key: 'blk', n: p.blk.length, label: WITH_BLOCKED_STEP, cls: 'st', stage: undefined })
  if (p.sus.length > 0) out.push({ key: 'sus', n: p.sus.length, label: p.sus.length === 1 ? PAUSE_NAME.suspended : PAUSE_MANY.suspended, cls: 'st', stage: undefined })
  for (const s of stages) {
    const n = Math.max(totals[s] ?? 0, p.by[s].length)
    out.push({ key: s, n, label: stageWord(s, n), cls: '', stage: s })
  }
  return out
}

function lineOf(sec: SectionKey, s: Summary, now: number, peeks: boolean): LineView {
  const w = whenWord(s.updated, now)
  const plan = cardPlan(s)
  const base = { id: s.id, number: s.number, title: s.title, when: w.text, whenTitle: w.title, plan, peeks }
  const turn = turnView(s, now)
  if (sec === 's-me') {
    const q = s.questions > 0
    const text = q ? (s.question ?? plural(s.questions, 'pergunta', 'perguntas')) : toCheckCount(s.delivered)
    // Whatever waits for her and the line does not say.
    const more = turn?.turn === 'you' && !saysWait(turn) ? s.withYou : s.withYou - 1
    return { ...base, icon: q ? 'question' : 'check', text, dim: more > 0 ? `+${more}` : '', ...(turn?.turn === 'you' ? { turn } : {}) }
  }
  if (sec === 's-imp') return { ...base, icon: 'question', text: '', dim: '', ...(turn ? { turn } : {}) }
  if (sec === 's-stop') {
    const y = whyStill(s, now)
    return y.kind === 'suspended' ? { ...base, icon: 'pause', text: PAUSE_NAME.suspended, dim: '' }
      : { ...base, icon: 'clock', text: `ninguém mexe há ${y.days} dias, em ${tokenName(y.token)}`, dim: '' }
  }
  const side = sideView(s, plan.blocked)
  return { ...base, icon: 'robot', text: s.now ?? s.ownerName ?? '', dim: '', ...(side ? { side } : {}) }
}

const buildLine = (v: LineView): HTMLElement => {
  const row = el('div', 'bd-pr')
  row.dataset.open = v.id
  const t = titleButton('bd-lt', v, openTip(v.peeks))
  const time = el('time', '', v.when)
  time.title = v.whenTitle
  const x = el('span', 'bd-pr-x')
  if (v.turn) x.append(buildTurn(v.turn, v.turn.reason))
  else x.append(icon(v.icon), el('span', '', v.text))
  if (v.dim) x.append(el('span', 'bd-dim', v.dim))
  if (v.turn?.due) x.append(buildDue(v.turn))
  if (v.side) x.append(buildSide(v.side))
  const plan = buildPlan(v.plan)
  if (plan) x.append(plan)
  row.append(el('span', 'bd-pr-t', ''), time, x)
  row.firstElementChild!.append(t)
  return row
}

/** One row of "Quem dirige": an agent owner is its identity, the same piece as on a card. */
export function ownerRow(o: { slot: string; name: string; away?: true; by: Partial<Record<Stage, number>> }, links?: OwnerLinks, who: Who = whoOf(o.away ? undefined : o.slot, o.name, links)): HTMLElement {
  const row = el('div', 'bd-po')
  const by = [...OPEN_STAGES].reverse().filter((m) => o.by[m]).map((m) => `${o.by[m]} ${stageWord(m, o.by[m]!)}`).join(', ')
  row.append(buildWho(who, links), el('span', 'bd-dim', by))
  return row
}

export class PanelView {
  readonly element = el('div', 'bd-panel bd-scroll')
  built = 0
  private readonly nums = el('div', 'bd-pns')
  private readonly cols = [el('div'), el('div')]
  private readonly secs = new Map<string, { section: HTMLElement; count: HTMLElement; rows: HTMLElement; none: HTMLElement; more: HTMLButtonElement }>()
  private readonly caps = new Map<string, number>()
  private readonly owners = el('section', 'bd-ps')
  private readonly ownerRows = el('div')
  private readonly ownerNone = el('p', 'bd-kz', 'Ninguém, por enquanto.')

  constructor() {
    const grid = el('div', 'bd-pgs')
    grid.append(...this.cols)
    const h = el('h3', '', 'Quem dirige')
    this.owners.append(h, this.ownerRows, this.ownerNone)
    for (const s of SECTIONS) {
      const section = el('section', 'bd-ps')
      section.dataset.sec = s.key
      const count = el('span', 'bd-kn')
      const head = el('h3', '', s.title)
      head.append(count)
      const rows = el('div')
      const none = el('p', 'bd-kz', s.none)
      const more = el('button', 'bd-more')
      more.type = 'button'
      more.dataset.act = 'pmore'
      more.dataset.s = s.key
      more.hidden = true
      section.append(head, rows, none, more)
      this.secs.set(s.key, { section, count, rows, none, more })
      this.cols[s.col]!.append(section)
    }
    this.cols[1]!.append(this.owners)
    this.element.append(this.nums, grid)
  }

  rowsOf(): Record<string, string[]> {
    const out: Record<string, string[]> = {}
    for (const [k, s] of this.secs) out[k] = [...s.rows.children].map((n) => (n as HTMLElement).dataset.key ?? '')
    return out
  }
  numbers(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const b of this.nums.children) out[(b as HTMLElement).dataset.k ?? ''] = Number((b as HTMLElement).dataset.n)
    return out
  }

  more(section: string): void { this.caps.set(section, (this.caps.get(section) ?? PANEL_FIRST) + MORE_STEP) }

  paint(p: Panel, stages: readonly Stage[], totals: Partial<Record<Stage, number>>, now: number, links?: OwnerLinks, peeks = false): void {
    const nums = numbersOf(p, stages, totals)
    this.built += reconcile(this.nums, nums, (n) => n.key, (n) => `${n.n}|${n.label}`, (n) => {
      const b = el('button', `bd-pn ${n.cls}`)
      b.type = 'button'
      b.dataset.act = 'pnum'
      b.dataset.k = n.key
      b.dataset.n = String(n.n)
      b.disabled = n.n === 0
      b.title = n.n === 0 ? 'Nenhuma' : 'Ver quais'
      const t = el('span')
      if (n.key === 'me') t.append(el('span', 'bd-dotm'))
      else if (n.key === 'stop') t.append(icon('clock'))
      else if (n.key === 'blk') t.append(icon('question'))
      else if (n.key === 'sus') t.append(icon('pause'))
      else t.append(el('span', `bd-md ${n.key}`))
      t.append(n.label)
      b.append(el('b', '', String(n.n)), t)
      return b
    }).length
    const lists: Record<SectionKey, Summary[]> = { 's-me': p.me, 's-stop': p.still, 's-imp': p.imp, 's-go': p.go }
    for (const s of SECTIONS) {
      const ui = this.secs.get(s.key)!
      const all = lists[s.key]
      const cap = this.caps.get(s.key) ?? PANEL_FIRST
      const views = all.slice(0, cap).map((x) => lineOf(s.key, x, now, peeks))
      this.built += reconcile(ui.rows, views, (v) => v.id, (v) => JSON.stringify(v), buildLine).length
      const c = all.length > 0 ? String(all.length) : ''
      if (ui.count.textContent !== c) ui.count.textContent = c
      setHidden(ui.none, all.length > 0)
      const left = all.length - views.length
      setHidden(ui.more, left <= 0)
      if (left > 0) ui.more.replaceChildren(icon('caret-down'), el('span', '', left > MORE_STEP ? `mais ${MORE_STEP} de ${left}` : `mais ${left}`))
    }
    setHidden(this.ownerNone, p.owners.length > 0)
    const owners = p.owners.map((o) => ({ o, who: whoOf(o.away ? undefined : o.slot, o.name, links) }))
    reconcile(this.ownerRows, owners, (x) => x.o.slot, (x) => JSON.stringify([x.o, x.who]), (x) => ownerRow(x.o, links, x.who))
  }
}
