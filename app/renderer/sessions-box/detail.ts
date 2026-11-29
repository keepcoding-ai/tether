// The sessions box's right column (DOM): the focused session, everything that makes it recognisable. What the query's row
// carries (name, state, why it calls, desk, creator, kind, times, memory) comes from the row; the rest (the folder, the
// subagents, whether it had a conversation) from that one slot's state, which the app already keeps (`slot`). What it asks
// comes from the daemon's summary when it carries it. Read-only in this milestone: go to the session and peek.
import type { SlotState } from '../../../src/daemon/protocol.ts'
import type { CallingItem } from '../../../src/daemon/sessions-index.ts'
import { deskLabel, type SessionRow } from '../../../src/daemon/sessions-query.ts'
import { isLiveState } from '../../../src/daemon/sessions-vocab.ts'
import { titleOf } from '../quick-menu-rules.ts'
import { creatorLabel, durationOf, formatAgo, formatDuration, formatMemory, reasonLabel, stateLabel } from './rules.ts'

export interface DetailHost {
  slot(slotId: string): SlotState | undefined
  calling(slotId: string): CallingItem | undefined
  onAct(act: 'go' | 'peek', row: SessionRow, el: HTMLElement): void
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
function fmtDate(ms: number | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export class SessionsDetail {
  readonly element: HTMLElement
  private row: SessionRow | undefined
  private readonly host: DetailHost

  constructor(host: DetailHost) {
    this.host = host
    this.element = el('aside', 'sb-detail')
    this.element.setAttribute('aria-label', 'Detalhe da sessão')
    this.element.addEventListener('click', ev => {
      const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]')
      if (b && this.row) host.onAct(b.dataset.act as 'go' | 'peek', this.row, b)
    })
    this.show(undefined)
  }

  show(row: SessionRow | undefined): void {
    this.row = row
    if (!row) {
      this.element.replaceChildren(el('p', 'sb-dt-empty', 'Escolha uma sessão na lista para ver tudo o que a torna reconhecível.'))
      return
    }
    const now = Date.now()
    const slot = this.host.slot(row.slotId)
    const live = isLiveState(row.state)
    const t = titleOf(row.name, row.start)
    const head = el('div', `sb-dt-h st-${row.state}`)
    const txt = el('div')
    txt.append(el('div', `sb-dt-name${t.anonymous ? ' anon' : ''}`, t.title))
    const st = el('div', 'sb-dt-st')
    st.append(el('span', 'w', stateLabel(row.state)), ` · ${row.activity ? formatAgo(now - row.activity) : 'sem atividade conhecida'}`)
    txt.append(st)
    head.append(el('span', 'dot'), txt)
    const parts: HTMLElement[] = [head]
    if (row.state === 'calling') {
      const ask = el('div', 'sb-dt-ask')
      ask.append(el('span', 'why', reasonLabel(row.reason)))
      const pede = this.host.calling(row.slotId)?.ask
      if (pede) ask.append(el('span', undefined, pede))
      parts.push(ask)
    }
    const dur = durationOf(row.createdAt, row.endedAt, now)
    const facts: [string, string][] = [
      ['Tipo', row.kind],
      ['Onde', deskLabel(row.deskKey, row.deskName)],
      ['De quem', creatorLabel(row.creator)],
      ['Pasta', slot?.cwd ?? '—'],
      ['Criada em', fmtDate(row.createdAt)],
      ['Última atividade', row.activity ? `${fmtDate(row.activity)} (${formatAgo(now - row.activity)})` : '—'],
      ...(row.endedAt ? [['Encerrada em', fmtDate(row.endedAt)] as [string, string]] : []),
      ['Duração', dur === undefined ? '—' : formatDuration(dur)],
      ['Memória', live ? formatMemory(row.memoryMB) || '—' : 'nenhuma (parada)'],
      ['Subagentes', slot?.background ? `${slot.background} trabalhando` : 'nenhum'],
      ['Teve conversa', slot?.hadConversation || row.start ? 'sim' : 'não'],
    ]
    const dl = el('dl')
    for (const [k, v] of facts) dl.append(el('dt', undefined, k), el('dd', undefined, v))
    parts.push(dl)
    const conv = el('div', 'sb-dt-conv')
    conv.append(el('div', 'sb-dt-k', 'Começo da conversa'), row.start ? el('div', undefined, `“${row.start}…”`) : el('div', 'anon', 'sem conversa'))
    parts.push(conv)
    const acts = el('div', 'sb-dt-acts')
    const go = el('button', 'primary', live ? 'Ir para a guia' : 'Reabrir')
    go.type = 'button'
    go.dataset.act = 'go'
    acts.append(go)
    if (live) {
      const peek = el('button', undefined, 'Espiar')
      peek.type = 'button'
      peek.dataset.act = 'peek'
      acts.append(peek)
    }
    parts.push(acts)
    this.element.replaceChildren(...parts)
  }
}
