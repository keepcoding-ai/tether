// The Regency's columns drawn from the model: "Esperam você" and "Conversas" on the left, the faces of "Neste canal" and the
// tree "Tether" on the right, with "Fechadas" at its foot ("Sistema" is the pane's own: system-view.ts). Each paint replaces its host's children;
// rows carry `data-target` (`<kind>:<id>`) and the pane handles the clicks and keys in one place (pane.ts).
import { ICON_NAMES, icon, type IconName } from '../../../app/renderer/icons.ts'
import { identityMark, identityOf, identityView, markOf, type IdentityInput } from '../../../app/renderer/agent-identity.ts'
import type { MemberRow } from '../../channels/renderer/view-model.ts'
import { formatAgo } from '../../../app/renderer/sessions-rules.ts'
import { HUE_LABELS } from '../../../app/renderer/emblem-rules.ts'
import { afarBadge, type AfarFact } from '../../../app/renderer/afar-rules.ts'
import { PANE_MARK_TEXT, PANE_STATE_TEXT, stateShown } from '../../../app/shared/pane-state.ts'
import { cardPeekLine } from '../../../app/shared/card-gesture.ts'
import { GROUP_LABELS, groupHeadLabel, groupRows, type ChannelGroup, type GroupId } from '../../channels/renderer/channel-groups.ts'
import { STAR_TEXT } from '../../channels/renderer/texts.ts'
import {
  CLOSED_ID, doneList, doneViewOf, hiddenMarks, listedConversations, rowFacts, type AgentGroupRow, type AgentPaneRow, type ChannelMarksInput, type ClosedRow, type ConvRow, type EffortRow,
  type FavoriteRow, type HiddenMarks, type RegencyModel, type Target, type TreeDeskRow, type TreePaneRow, type WaitingItem,
} from '../model.ts'
import { STATUS_LABEL, type Summary } from '../../efforts/rules.ts'
import { lastOfDesk } from '../../efforts/renderer/desk-rules.ts'
import { effortEmbeds } from '../../efforts/renderer/embed.ts'
import { relativeTime } from '../../efforts/renderer/workbench-rules.ts'
import { waitingSectionOf } from './layout-rules.ts'
import { CLOSED_HEAD_KEY, closedRowKey, deskRowKey, groupRowKey, paneRowKey } from './tree-keys.ts'

export interface ColumnsContext {
  /** The agent behind a pane, as the identity draws it; undefined for a pane that is not an agent's. */
  identity(paneId: string): IdentityInput | undefined
  /** What a pane's seal says (the terminal's line and the extensions' messages). */
  lines(paneId: string): readonly string[] | undefined
  /** The pane's `afar` state (seen or typed into from afar), if any. */
  afar?(paneId: string): AfarFact | undefined
  /** The channel in the centre. */
  selected?: string | undefined
  /** Whether a group of "Canais" is folded (channel-groups.ts keeps the choice). */
  groupClosed(id: GroupId): boolean
  /** "Esperam você" folded to its title and count (absent: it does not fold). */
  waitingFolded?: boolean | undefined
  /** "Canais" folded to its title (wide panes; kept in the layout's efforts folds). */
  channelsFolded?: boolean
  /** The channels' list has not come yet. */
  loading: boolean
  /** On the phone the list sits over the conversation and folds: whether it is open (absent: it does not fold). */
  convsOpen?: boolean | undefined
  /**
   * The phone's list and conversation take the screen in turns (RegencyHost.phoneTurns): open, the list stands alone under a
   * plain title; folded, its head is the way back to the list.
   */
  convsTurns?: boolean
  /** "N guias paradas" open (with efforts on). */
  stalledOpen?: boolean
  /** The host puts the star: each line of a channel has its button (else a line with a star only shows the sign). */
  canStar?: boolean
  /** The effort whose click waits for its channel. */
  clickedEffort?: string | undefined
  /** The host opens an effort's tab: each effort's line has its button. */
  canOpenEffort?: boolean
  /** A done list's view (doneViewOf's `blocks`): 0 the 5 latest, 1 and up "Ver todos". Absent: the 5 latest. */
  doneBlocks?(key: DoneKey): number
  /** Epoch ms the done lists of "Canais" are cut at (absent: now). */
  now?: number
}

/** The done lists that open in place: "Concluído" of "Frentes" and the two done groups of "Canais". */
export type DoneKey = 'efforts' | 'effort-done' | 'closed'

/** What the tree is drawn by: the view, and whether a filter or a search narrows it (for the empty state). */
export interface TreeContext extends ColumnsContext {
  view: 'desk' | 'agent'
  narrowed: boolean
}

export const targetKey = (t: Target): string => `${t.kind}:${t.id}`

/** `<kind>:<id>` back to a target (the id may hold colons: `channel:x`, `web:y`). */
export function targetOf(key: string | undefined): Target | undefined {
  if (!key) return undefined
  const at = key.indexOf(':')
  if (at <= 0) return undefined
  const kind = key.slice(0, at)
  if (kind !== 'desk' && kind !== 'pane' && kind !== 'channel' && kind !== 'agent' && kind !== 'session' && kind !== 'effort') return undefined
  return { kind, id: key.slice(at + 1) }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** An icon with its tooltip (every icon of the Regency says what it is). */
export function glyph(name: string, tip: string, fallback: IconName = 'circle'): HTMLElement {
  const cell = el('span', 'rg-ic')
  cell.append(icon((ICON_NAMES as readonly string[]).includes(name) ? name as IconName : fallback))
  cell.title = tip
  cell.setAttribute('role', 'img')
  cell.setAttribute('aria-label', tip)
  return cell
}

function hash(): HTMLElement {
  const h = el('span', 'rg-hash', '#')
  h.title = 'Canal'
  h.setAttribute('aria-hidden', 'true')
  return h
}

function heading(text: string, count?: number): HTMLElement {
  const hd = el('div', 'rg-hd')
  hd.append(el('span', 'rg-hd-t', text))
  if (count !== undefined && count > 0) {
    const c = el('span', 'cnt', String(count))
    c.title = count === 1 ? '1 espera você' : `${count} esperam você`
    hd.append(c)
  }
  return hd
}

function row(cls: string, target: Target, label: string): HTMLElement {
  const r = el('div', cls)
  r.tabIndex = 0
  r.dataset.target = targetKey(target)
  r.setAttribute('role', 'button')
  r.setAttribute('aria-label', label)
  return r
}

/**
 * A row of the tree: a treeitem with its focus key (`data-key`, unique even where a group and its agent's pane share a
 * target), its kind (`data-row`) and, when it folds, its fold id. Out of the tab order: the pane gives the one roving stop.
 */
function treeRow(cls: string, target: Target, label: string, key: string, kind: 'desk' | 'group' | 'agent' | 'pane' | 'closed-head' | 'closed', level: 1 | 2): HTMLElement {
  const r = row(cls, target, label)
  r.tabIndex = -1
  r.dataset.key = key
  r.dataset.row = kind
  r.setAttribute('role', 'treeitem')
  r.setAttribute('aria-level', String(level))
  return r
}

/** A button of a row's `.rg-acts` (the pane reads `data-action`; a click on it never folds nor goes to the row's target). */
export interface RowAct { action: 'row-menu' | 'row-talk' | 'row-sleep' | 'row-wake' | 'row-new'; icon: string; tip: string }

const MENU_ACT: RowAct = { action: 'row-menu', icon: 'dots-three', tip: 'Mais ações (menu da linha)' }

/**
 * The row's buttons, at its right end: shown on hover and while the row has the keyboard (always on the phone, as 44 px
 * targets). Out of the tab order: the tree keeps its one roving stop, and the keyboard has the Menu key and Shift+F10.
 */
function acts(list: readonly RowAct[] = []): HTMLElement {
  const a = el('span', 'rg-acts')
  for (const act of list) {
    const b = el('button', 'rg-act')
    b.type = 'button'
    b.tabIndex = -1
    b.dataset.action = act.action
    b.title = act.tip
    b.setAttribute('aria-label', act.tip)
    if (act.action === 'row-menu') b.setAttribute('aria-haspopup', 'menu')
    const g = glyph(act.icon, act.tip)
    g.removeAttribute('title')
    g.setAttribute('aria-hidden', 'true')
    g.removeAttribute('role')
    g.removeAttribute('aria-label')
    b.append(g)
    a.append(b)
  }
  return a
}

/**
 * A channel's or an effort's line: the row (a button by itself: its click, its keys, its target) and, beside it, never in
 * it, its own buttons, which come right after it by Tab. `data-channel` is the channel the line is of: the pane finds the
 * line again by it, in whatever section it went to.
 */
function line(r: HTMLElement, channelId: string | undefined, buttons: readonly (HTMLElement | undefined)[]): HTMLElement {
  const l = el('div', 'rg-line')
  if (channelId !== undefined) l.dataset.channel = channelId
  l.append(r, ...buttons.filter(b => b !== undefined))
  return l
}

/** A button of a line. `data-part` names it, for the keyboard to come back to it after a repaint. */
function lineButton(part: 'star' | 'tab', action: string, name: IconName, tip: string): HTMLButtonElement {
  const b = el('button', `rg-lb rg-lb-${part}`)
  b.type = 'button'
  b.dataset.part = part
  b.dataset.action = action
  b.title = tip
  b.setAttribute('aria-label', tip)
  const g = icon(name)
  g.setAttribute('aria-hidden', 'true')
  b.append(g)
  return b
}

/** The star of a line: its button, or only the sign of a set one when the host does not put it. */
function starOf(on: boolean, tips: { put: string; take: string }, ctx: ColumnsContext): HTMLElement | undefined {
  if (ctx.canStar) {
    const b = lineButton('star', 'star', on ? 'star-fill' : 'star', on ? tips.take : tips.put)
    b.setAttribute('aria-pressed', String(on))
    return b
  }
  if (!on) return undefined
  const sign = glyph('star-fill', 'Com estrela')
  sign.classList.add('rg-star-sign')
  return sign
}

/** The marks of a line: "para você" and the unread, each with its tooltip. */
function marksOf(marks: ChannelMarksInput): HTMLElement[] {
  const out: HTMLElement[] = []
  const why = reasonsOf(marks)
  if (why !== '') {
    const t = el('span', 'rg-tome', 'para você')
    t.title = why
    out.push(t)
  }
  if (marks.unread > 0) out.push(unreadMark(marks.unread))
  return out
}

function unreadMark(unread: number): HTMLElement {
  const n = el('span', 'cnt dim', String(unread))
  n.title = unread === 1 ? '1 fala não lida' : `${unread} falas não lidas`
  return n
}

/** The seal's own word for the terminal's wait (seal-rules.ts attentionLines): the Regency says its state "espera você" instead. */
const CORE_WAITING_LINE = 'Esperando você'

function reasonText(item: WaitingItem, ctx: ColumnsContext): string {
  const n = item.count ?? 1
  const said = (): string | undefined => ctx.lines(item.target.id)?.find(l => l !== CORE_WAITING_LINE)
  switch (item.reason) {
    case 'agent-waiting': return said() ?? PANE_STATE_TEXT.waiting
    case 'seal': return said() ?? PANE_STATE_TEXT.waiting
    case 'to-you': return n === 1 ? '1 fala para você' : `${n} falas para você`
    case 'reaction-asks': return n === 1 ? 'reação pede você' : `${n} reações pedem você`
    case 'poll-owed': return n === 1 ? 'enquete espera seu voto' : `${n} enquetes esperam seu voto`
    case 'decision': return item.decision?.question ?? 'decisão sua'
    case 'review': return 'Conferir'
  }
}

function waitingMark(item: WaitingItem, ctx: ColumnsContext, paneIcon: (id: string) => string | undefined): HTMLElement {
  if (item.target.kind === 'channel') return hash()
  const who = ctx.identity(item.target.id)
  if (who) return identityMark(identityOf(who), { compact: true })
  return glyph(paneIcon(item.target.id) ?? 'circle', 'Guia')
}

export function paintWaiting(host: HTMLElement, model: RegencyModel, ctx: ColumnsContext): void {
  const paneIcon = (id: string): string | undefined => {
    for (const d of model.tree) for (const p of d.panes) if (p.target.id === id) return p.icon
    return undefined
  }
  const items = model.waiting
  const section = waitingSectionOf(items.length, ctx.waitingFolded === true, ctx.waitingFolded !== undefined)
  const out: HTMLElement[] = []
  if (section === 'folded' || section === 'open') {
    const on = section === 'open'
    const tg = el('button', 'rg-tg rg-wait-tg')
    tg.type = 'button'
    tg.dataset.action = 'waiting-fold'
    tg.setAttribute('aria-expanded', String(on))
    tg.append(glyph(on ? 'caret-down' : 'caret-right', on ? 'Recolher' : 'Mostrar'), el('span', 'rg-hd-t', 'Esperam você'))
    if (items.length > 0) {
      const c = el('span', 'cnt', String(items.length))
      c.title = items.length === 1 ? '1 espera você' : `${items.length} esperam você`
      tg.append(c)
    }
    out.push(tg)
  } else out.push(heading('Esperam você', items.length))
  if (items.length === 0) out.push(el('p', 'rg-empty', 'Ninguém espera você'))
  if (section === 'folded') { host.replaceChildren(...out); return }
  let reviews = 0
  for (const item of items) {
    if (item.reason === 'decision') { out.push(decisionCard(item)); continue }
    if (item.reason === 'review') {
      if (reviews++ === 0) out.push(el('div', 'rg-wgrp', 'Conferir'))
      out.push(reviewCard(item))
      continue
    }
    out.push(waitRow(item, ctx, paneIcon))
  }
  const stalled = model.stalled ?? []
  if (stalled.length > 0) {
    const open = ctx.stalledOpen === true
    const tg = el('button', 'rg-tg rg-stalled-tg')
    tg.type = 'button'
    tg.dataset.action = 'stalled-fold'
    tg.setAttribute('aria-expanded', String(open))
    tg.title = 'Guias de agente que pararam sem pergunta escrita para você'
    tg.append(glyph(open ? 'caret-down' : 'caret-right', open ? 'Recolher' : 'Mostrar'), el('span', '', `${stalled.length} guia${stalled.length === 1 ? '' : 's'} parada${stalled.length === 1 ? '' : 's'}`))
    out.push(tg)
    if (open) for (const item of stalled) out.push(waitRow(item, ctx, paneIcon))
  }
  host.replaceChildren(...out)
}

/** A decision asked of the person: the question, the effort and who asked; the options as buttons, or a short answer. */
function decisionCard(item: WaitingItem): HTMLElement {
  const d = item.decision!
  const r = row('rg-wait rg-dec', item.target, `Decisão sua: ${d.question} · ${item.label}`)
  r.dataset.reason = 'decision'
  r.dataset.decision = d.id
  if (d.rev !== undefined) r.dataset.rev = String(d.rev)
  const qm = el('span', 'rg-qm', '?')
  qm.setAttribute('aria-hidden', 'true')
  const q = el('span', 'rg-w1', d.question)
  q.title = d.question
  const who = el('span', 'rg-w2')
  // The agent that asked wears its mark (a letter in its hue, or its emblem), the person her circle; the name stays as text.
  if (d.askedBy) who.append(markOf(identityOf({ kind: '', name: d.askedByName || '?', seed: d.askedBy, type: d.askedByType })))
  who.append(`${d.askedByName} · ${item.label}`)
  who.title = `${d.askedByName} perguntou · ${item.label}`
  const ans = el('div', 'rg-dec-ans')
  if (d.options) {
    d.options.forEach((text, i) => {
      const b = el('button', 'rg-dec-opt', text)
      b.type = 'button'
      b.dataset.action = 'ef-choice'
      b.dataset.choice = String(i)
      ans.append(b)
    })
  }
  // "Outra resposta": free text on every card (the only answer when there are no options). Enter sends, Shift+Enter breaks the line.
  const free = el('div', 'rg-dec-free')
  const input = el('textarea', 'rg-dec-in')
  input.rows = 1
  input.placeholder = 'Outra resposta'
  input.title = 'Escreva a sua resposta; Enter envia'
  input.setAttribute('aria-label', `Outra resposta: ${d.question}`)
  input.maxLength = 2000
  const send = el('button', 'rg-dec-opt', 'Responder')
  send.type = 'button'
  send.dataset.action = 'ef-answer'
  free.append(input, send)
  ans.append(free)
  r.append(qm, q, who, ans)
  return r
}

/** An effort the owner says is done: "Conferir", calmer; "Aceitar" takes it to Concluído, the body opens it. */
function reviewCard(item: WaitingItem): HTMLElement {
  const r = row('rg-wait rg-rev', item.target, `Conferir: ${item.label}`)
  r.dataset.reason = 'review'
  const mark = glyph('check', 'Para conferir')
  const name = el('span', 'rg-w1', item.label)
  name.title = item.label
  const who = el('span', 'rg-w2')
  if (item.ownerId && item.ownerName) who.append(markOf(identityOf({ kind: '', name: item.ownerName, seed: item.ownerId, type: item.ownerType })))
  who.append(item.ownerName ? `${item.ownerName} · conferir` : 'Conferir')
  const ok = el('button', 'rg-dec-opt rg-accept', 'Aceitar')
  ok.type = 'button'
  ok.dataset.action = 'ef-accept'
  ok.title = 'Aceitar: a frente vai para Concluído'
  r.append(mark, name, who, ok)
  return r
}

function waitRow(item: WaitingItem, ctx: ColumnsContext, paneIcon: (id: string) => string | undefined): HTMLElement {
  {
    const reason = reasonText(item, ctx)
    // What is asked comes first (the speech's first line, the poll's question); the count of the kind goes to the tooltip.
    const line = item.said ?? reason
    const whole = item.said ? `${item.said} · ${reason}` : reason
    const r = row('rg-wait', item.target, `${item.label}: ${whole}`)
    r.dataset.reason = item.reason
    const name = el('span', 'rg-w1', item.label)
    name.title = item.label
    const why = el('span', 'rg-w2', line)
    why.title = whole
    r.append(waitingMark(item, ctx, paneIcon), name, why)
    return r
  }
}

/**
 * An effort's line, the same in "Frentes" and in "Favoritos" (which adds the status, `status`): the row carries
 * `data-target="effort:<id>"` (pane.ts has its gestures); the buttons open the effort's tab and put the star on its channel.
 */
function effortLine(e: EffortRow, ctx: ColumnsContext, status = false, reopen = false): HTMLElement {
  const marks = e.marks ? marksOf(e.marks) : []
  const label = STATUS_LABEL[e.status]
  const r = row('rg-ef', e.target, [
    e.title, label, `de ${e.ownerName || 'ninguém'}`, ...(e.decisions > 0 ? ['decisão sua'] : []), ...marks.map(m => m.title),
  ].join(', '))
  const click = e.target.id === ctx.clickedEffort ? 'O canal vai abrir assim que chegar'
    : e.channelSoon ? 'Clique abre o canal assim que ele chegar'
      : e.channel !== undefined ? 'Clique abre o canal' : 'Clique abre a guia'
  const tab = ctx.canOpenEffort ? lineButton('tab', 'effort-tab', 'clipboard-text', `Abrir a guia da frente ${e.title}`) : undefined
  r.title = [
    `${e.title} · ${e.ownerName || 'sem dono'}${status ? ` · ${label}` : ''}`,
    `${click} · ${cardPeekLine()}`,
    'Enter faz o mesmo que o clique · Espaço espia',
    ...(tab ? ['O botão ao lado abre a guia'] : []),
  ].join('\n')
  // The owner is drawn by the shared identity (its letter in the hue the person chose, or its emblem), no engine: an effort only knows its slot.
  const own = markOf(identityOf({ kind: '', name: e.ownerName || '?', seed: e.owner, type: e.ownerType }))
  own.title = e.ownerName ? `dono: ${e.ownerName}` : 'sem dono'
  // In the opened done list the title carries "owner, age" under it, as the efforts' own done rows do.
  r.append(own, reopen && e.doneAt !== undefined ? titleWithAge(e.title, e.ownerName, e.doneAt, ctx) : el('span', 'rg-t', e.title))
  if (e.decisions > 0) {
    const q = el('span', 'rg-qm', '?')
    q.title = e.decisions === 1 ? '1 decisão sua' : `${e.decisions} decisões suas`
    r.append(q)
  }
  const mk = el('span', 'rg-mk')
  if (status) {
    const st = el('span', `rg-efst st-${e.status}`, label)
    st.title = `Frente: ${label}`
    mk.append(st)
  }
  mk.append(...marks)
  if (mk.childElementCount > 0) r.append(mk)
  const star = e.channel === undefined
    ? undefined
    : starOf(e.starred === true, { put: `Pôr ${e.title} nos favoritos`, take: `Tirar ${e.title} dos favoritos` }, ctx)
  return line(r, e.channel, [reopen && ctx.canOpenEffort ? reopenButton(e.target.id, e.title) : undefined, tab, star])
}

const favoriteMarks = (f: FavoriteRow): { marks?: ChannelMarksInput } => f.effort ?? f.conv

/**
 * "Favoritos", over "Frentes" (on the phone, over "Canais", folding with it): its fold (the guard's group `star`), the count
 * and, folded, the marks it hides; then its lines, efforts and channels together. Empty, it is not drawn.
 */
export function paintFavorites(host: HTMLElement, model: RegencyModel, ctx: ColumnsContext): void {
  const rows = model.favorites
  host.hidden = rows.length === 0 || ctx.convsOpen === false
  if (host.hidden) { host.replaceChildren(); return }
  const folded = ctx.groupClosed('star')
  const tg = el('button', 'rg-tg rg-fav-tg')
  tg.type = 'button'
  tg.dataset.action = 'conv-group:star'
  tg.setAttribute('aria-expanded', String(!folded))
  const count = rows.length === 1 ? '1 favorito' : `${rows.length} favoritos`
  const n = el('span', 'cnt dim', String(rows.length))
  n.title = count
  const marks = folded ? hiddenMarksOf(hiddenMarks(rows.map(favoriteMarks))) : []
  tg.append(glyph(folded ? 'caret-right' : 'caret-down', folded ? 'Mostrar' : 'Recolher'), el('span', 'rg-hd-t', GROUP_LABELS.star), n, ...hiddenBox(marks))
  tg.setAttribute('aria-label', [GROUP_LABELS.star, count, ...marks.map(m => m.title)].join(', '))
  host.replaceChildren(tg, ...(folded ? [] : rows.map(f => f.effort ? effortLine(f.effort, ctx, true) : convLine(f.conv, 'star', ctx))))
}

/**
 * The "Efforts" section: its fold, the count of the open ones and the "+" of "Novo effort"; then the five status groups, each
 * folding. Folded, the section's head or a group's tells the marks of the lines it hides.
 */
export function paintEfforts(host: HTMLElement, model: RegencyModel, ctx: ColumnsContext): void {
  const s = model.efforts
  host.hidden = s === undefined
  if (!s) { host.replaceChildren(); return }
  const head = el('div', 'rg-ef-hd')
  const tg = el('button', 'rg-tg rg-ef-tg')
  tg.type = 'button'
  tg.dataset.action = 'efforts-fold:efforts'
  tg.setAttribute('aria-expanded', String(!s.collapsed))
  tg.append(glyph(s.collapsed ? 'caret-right' : 'caret-down', s.collapsed ? 'Mostrar' : 'Recolher'), el('span', 'rg-hd-t', 'Frentes'))
  if (s.open > 0) {
    const c = el('span', 'cnt dim', String(s.open))
    c.title = s.open === 1 ? '1 frente aberta' : `${s.open} frentes abertas`
    tg.append(c)
  }
  if (s.collapsed) tg.append(...hiddenBox(hiddenMarksOf(s.marks)))
  const add = el('button', 'rg-hd-b rg-ef-new')
  add.type = 'button'
  add.dataset.action = 'efforts-new'
  add.title = 'Nova frente'
  add.setAttribute('aria-label', 'Nova frente')
  add.setAttribute('aria-haspopup', 'dialog')
  const plus = glyph('plus', 'Nova frente')
  plus.setAttribute('aria-hidden', 'true')
  add.append(plus)
  head.append(tg, add)
  const out: HTMLElement[] = [head]
  if (!s.collapsed) {
    for (const g of s.groups) {
      const gt = el('button', `rg-tg rg-efg st-${g.status}`)
      gt.type = 'button'
      gt.dataset.action = `efforts-fold:${g.status === 'done' ? 'done:open' : g.status}`
      gt.dataset.status = g.status
      gt.setAttribute('aria-expanded', String(!g.collapsed))
      const dot = el('span', 'rg-ef-dot')
      dot.setAttribute('aria-hidden', 'true')
      gt.append(glyph(g.collapsed ? 'caret-right' : 'caret-down', g.collapsed ? 'Mostrar' : 'Recolher'), dot, el('span', '', g.label), el('span', 'rg-ef-n', String(g.count)))
      if (g.collapsed) gt.append(...hiddenBox(hiddenMarksOf(g.marks)))
      out.push(gt)
      if (g.status === 'done' && !g.collapsed) out.push(...doneLines('efforts', g.rows, g.recent ?? g.rows.length, ctx, (e, open) => effortLine(e, ctx, false, open)))
      else for (const e of g.rows) out.push(effortLine(e, ctx))
    }
  }
  host.replaceChildren(...out)
}

/** A done row's title with "owner, age" under it. */
function titleWithAge(title: string, owner: string, doneAt: string, ctx: ColumnsContext): HTMLElement {
  const box = el('span', 'rg-t rg-t2')
  box.append(el('span', 'rg-t', title), el('small', 'rg-t', `${owner || 'sem dono'}, ${relativeTime(doneAt, new Date(ctx.now ?? Date.now()))}`))
  return box
}

function doneButton(action: string, text: string, caret: 'caret-down' | 'caret-up' = 'caret-down'): HTMLButtonElement {
  const b = el('button', 'rg-tg rg-done-more', text)
  b.append(icon(caret))
  b.type = 'button'
  b.dataset.action = action
  return b
}

function doneSep(text: string, n: number): HTMLElement {
  const s = el('div', 'rg-done-sep')
  s.append(el('span', '', text), el('span', 'rg-cg-n', String(n)))
  return s
}

/** "Reabrir" on the line of a done effort, beside its row. */
function reopenButton(effortId: string, title: string): HTMLButtonElement {
  const b = el('button', 'rg-re', 'Reabrir')
  b.type = 'button'
  b.dataset.part = 'reopen'
  b.dataset.action = `done-reopen:${effortId}`
  b.setAttribute('aria-label', `Reabrir ${title}`)
  return b
}

/**
 * A done list, its rows newest first: the 5 latest and "Ver todos (N)"; opened in place, "Mostrar só 5", the last 7 days and
 * the archive in blocks. `draw` makes a row's line; `open` says the list is opened (the lines then offer "Reabrir").
 */
function doneLines<T>(key: DoneKey, rows: readonly T[], recent: number, ctx: ColumnsContext, draw: (row: T, open: boolean) => HTMLElement): HTMLElement[] {
  const blocks = ctx.doneBlocks?.(key) ?? 0
  const v = doneViewOf(rows.length, recent, blocks)
  const open = blocks > 0
  const out: HTMLElement[] = []
  if (open) out.push(doneButton(`done-less:${key}`, 'Mostrar só 5', 'caret-up'))
  if (recent === 0 && rows.length > 0) out.push(el('p', 'rg-empty', 'Nada nos últimos 7 dias'))
  else if (open) out.push(doneSep('Últimos 7 dias', recent))
  out.push(...rows.slice(0, v.recent).map(r => draw(r, open)))
  if (v.archive > 0) out.push(doneSep('Arquivo', rows.length - recent), ...rows.slice(recent, recent + v.archive).map(r => draw(r, open)))
  if (v.older > 0) out.push(doneButton(`done-older:${key}`, `Ver mais antigos (${v.older})`))
  if (v.all) out.push(doneButton(`done-all:${key}`, `Ver todos (${rows.length})`))
  return out
}

/** A channel's line in `group` (one of "Canais", or "Favoritos"). */
function convLine(c: ConvRow, group: GroupId, ctx: ColumnsContext, reopen = false): HTMLElement {
  const r = convRow(c, ctx)
  r.dataset.group = group
  if (reopen && c.doneAt !== undefined) r.querySelector(':scope > .rg-t')?.replaceWith(titleWithAge(c.name, c.owner, c.doneAt, ctx))
  const re = reopen && ctx.canOpenEffort && c.effort?.status === 'done' ? reopenButton(c.effort.id, c.name) : undefined
  return line(r, c.target.id, [re, starOf(c.starred === true, { put: STAR_TEXT.putNamed(c.name), take: STAR_TEXT.takeNamed(c.name) }, ctx)])
}

function convRow(c: ConvRow, ctx: ColumnsContext): HTMLElement {
  const r = row('rg-conv', c.target, `#${c.name}`)
  if (c.target.id === ctx.selected) r.setAttribute('aria-current', 'true')
  if (c.closed) r.classList.add('closed')
  const name = el('span', 'rg-t', c.name)
  name.title = c.title && c.title !== c.name ? `#${c.name} · ${c.title}` : `#${c.name}`
  const mk = el('span', 'rg-mk')
  mk.append(...marksOf(c.marks))
  r.append(hash(), name)
  if (c.effort) {
    const st = el('span', `rg-efst st-${c.effort.status}`, c.effort.label)
    st.title = `Canal de uma frente: ${c.effort.label}`
    r.append(st)
  }
  r.append(mk)
  return r
}

function reasonsOf(marks: ChannelMarksInput): string {
  const parts: string[] = []
  if (marks.toMe) parts.push(marks.toMe === 1 ? '1 fala para você' : `${marks.toMe} falas para você`)
  if (marks.asks) parts.push('reação pede você')
  if (marks.owed) parts.push('enquete espera seu voto')
  return parts.join(' · ')
}

/** "Canais": the channels with no line in "Favoritos" or "Frentes" (listedConversations), in their groups. */
export function paintConversations(host: HTMLElement, model: RegencyModel, ctx: ColumnsContext): void {
  const { open, closed } = listedConversations(model)
  if (ctx.convsOpen !== undefined && !ctx.convsOpen) { host.replaceChildren(convsToggle(model, ctx)); return }
  const out: HTMLElement[] = [ctx.convsOpen !== undefined ? convsToggle(model, ctx) : channelsToggle(model, ctx)]
  if (ctx.convsOpen === undefined && ctx.channelsFolded === true) { host.replaceChildren(...out); return }
  const none = model.conversations.open.length === 0
  if (ctx.loading && none && closed.length === 0) out.push(el('p', 'rg-empty', 'Carregando…'))
  else if (none) out.push(el('p', 'rg-empty', 'Nenhum canal aberto'))
  // The open ones have their lines above ("Favoritos", "Frentes"): the sentence of no channel at all would be false.
  else if (open.length === 0) out.push(el('p', 'rg-empty', 'Nenhum outro canal aberto'))
  for (const g of groupRows([...open, ...closed], rowFacts)) {
    const folded = ctx.groupClosed(g.id)
    out.push(groupHead(g, folded))
    if (folded) continue
    if (g.id === 'effort-done' || g.id === 'closed') {
      const done = doneList(g.rows, c => c.doneAt, ctx.now ?? Date.now())
      out.push(...doneLines(g.id, done.rows, done.recent, ctx, (c, open) => convLine(c, g.id, ctx, open)))
    } else for (const c of g.rows) out.push(convLine(c, g.id, ctx))
  }
  host.replaceChildren(...out)
}

/** The head of a group of "Canais"; folded, it shows what it hides. */
function groupHead(g: ChannelGroup<ConvRow>, folded: boolean): HTMLElement {
  const tg = el('button', 'rg-tg rg-cg')
  tg.type = 'button'
  tg.dataset.action = `conv-group:${g.id}`
  tg.dataset.group = g.id
  tg.setAttribute('aria-expanded', String(!folded))
  tg.append(glyph(folded ? 'caret-right' : 'caret-down', folded ? 'Mostrar' : 'Recolher'), el('span', '', g.label), el('span', 'rg-cg-n', String(g.rows.length)))
  const notes: string[] = []
  if (folded) {
    const marks = hiddenMarksOf(hiddenMarks(g.rows))
    tg.append(...hiddenBox(marks))
    notes.push(...marks.map(m => m.title))
  }
  tg.setAttribute('aria-label', groupHeadLabel(g, notes))
  return tg
}

/** The marks at the end of a folded head, in their box; nothing to tell, no box. */
function hiddenBox(marks: readonly HTMLElement[]): HTMLElement[] {
  if (marks.length === 0) return []
  const mk = el('span', 'rg-mk')
  mk.append(...marks)
  return [mk]
}

/** The marks of a folded list: "para você" and the unread, each with its tooltip. */
function hiddenMarksOf({ unread, toMe }: HiddenMarks): HTMLElement[] {
  const out: HTMLElement[] = []
  if (toMe) {
    const t = el('span', 'rg-tome', 'para você')
    t.title = 'Há canal com algo para você'
    out.push(t)
  }
  if (unread > 0) out.push(unreadMark(unread))
  return out
}

/** The head of "Canais" on a wide pane: it folds the list (the section's fold is kept with the efforts' ones); folded, it sums the unread. */
function channelsToggle(model: RegencyModel, ctx: ColumnsContext): HTMLElement {
  const folded = ctx.channelsFolded === true
  const tg = el('button', 'rg-tg rg-chan-tg')
  tg.type = 'button'
  tg.dataset.action = 'efforts-fold:channels'
  tg.setAttribute('aria-expanded', String(!folded))
  tg.append(glyph(folded ? 'caret-right' : 'caret-down', folded ? 'Mostrar' : 'Recolher'), el('span', 'rg-hd-t', 'Canais'))
  if (folded) tg.append(...hiddenMarksOf(hiddenMarks(listedConversations(model).open)))
  return tg
}

/**
 * The phone's head of "Conversas": it folds the list over the conversation, "Favoritos" with it; folded, it counts both,
 * names the conversation shown (wherever its line is) and tells the marks of what it hides.
 */
function convsToggle(model: RegencyModel, ctx: ColumnsContext): HTMLElement {
  const { open, closed } = model.conversations
  const listed = listedConversations(model).open
  const on = ctx.convsOpen === true
  const count = listed.length + (on ? 0 : model.favorites.length)
  if (ctx.convsTurns && on) {
    const title = el('div', 'rg-tg rg-convs-tg rg-convs-title')
    title.append(el('span', '', `Canais ·${count}`))
    return title
  }
  const tg = el('button', 'rg-tg rg-convs-tg')
  tg.type = 'button'
  tg.dataset.action = 'convs'
  if (ctx.convsTurns) {
    tg.classList.add('rg-convs-back')
    tg.setAttribute('aria-label', 'Voltar aos canais')
    tg.append(glyph('arrow-left', 'Voltar aos canais'), el('span', '', 'Canais'))
  } else {
    tg.setAttribute('aria-expanded', String(on))
    tg.append(glyph(on ? 'caret-down' : 'caret-right', on ? 'Recolher os canais' : 'Mostrar os canais'), el('span', '', `Canais ·${count}`))
  }
  const chosen = [...open, ...closed].find(c => c.target.id === ctx.selected)
  if (chosen && !on) tg.append(el('span', 'rg-convs-now', `#${chosen.name}`))
  if (!on) tg.append(...hiddenBox(hiddenMarksOf(hiddenMarks([...listed, ...model.favorites.map(favoriteMarks)]))))
  return tg
}

/** The faces of "Neste canal" (folded): the agents' marks, each with its name as tooltip. */
export function paintFaces(host: HTMLElement, members: readonly MemberRow[], ctx: ColumnsContext): void {
  host.replaceChildren(...members.map(m => {
    const who = ctx.identity(m.id) ?? { kind: '', name: m.name, seed: m.id, emblem: m.emblem, type: m.type }
    const face = el('span', 'rg-face')
    face.dataset.member = m.id
    face.title = m.name
    face.append(identityMark(identityOf({ ...who, emblem: m.emblem ?? who.emblem }), { compact: true }))
    return face
  }))
}

interface StateText { text: string; cls: string }

const STATE_CLASS: Record<TreePaneRow['state'], string> = { waiting: 'wait', busy: 'work', idle: 'idle', suspended: 'susp', asleep: 'zz' }

/**
 * The words of the pane's one state (the model's `state` and `mark`, app/shared/pane-state.ts): the same the filter reads and
 * the quick view's card says. A free pane that is not an agent's says nothing (a note is not "livre"), unless its process ended.
 */
export function paneStateOf(p: TreePaneRow): StateText | undefined {
  if (!stateShown(p, p.identity !== undefined)) return undefined
  const text = p.mark ? PANE_MARK_TEXT[p.mark] : PANE_STATE_TEXT[p.state]
  return { text, cls: p.mark === 'ended' ? 'off' : STATE_CLASS[p.state] }
}

const DESK_KIND: Record<TreeDeskRow['kind'], { icon: string; tip: string }> = {
  queue: { icon: 'cards', tip: 'Mesa' },
  system: { icon: 'app-window', tip: 'Mesa de sistema' },
  drawer: { icon: 'tray', tip: 'Gaveta' },
}

function ownerSeal(name: string, what: string, slotId?: string, type?: IdentityInput['type']): HTMLElement {
  const s = el('span', 'rg-own')
  // The crown alone says "owner": the tooltip and the screen reader say whose ("de conferente").
  s.title = `de ${name} · dono ${what}`
  s.setAttribute('aria-label', s.title)
  // The owner is drawn by the shared identity, ringed (the crown); without its slot id the crown glyph stays.
  s.append(slotId ? markOf(identityOf({ kind: '', name, seed: slotId, type }), { crown: true }) : icon('crown-simple'), el('span', '', name))
  return s
}

/** The seal of an effort on its desk's line: the effort's status (the colours of the channel's seal), its title on hover; a click opens it. */
function effortDeskSeal(e: Pick<Summary, 'id' | 'title' | 'status'>): HTMLElement {
  const s = el('span', `rg-efst rg-desk-ef st-${e.status}`, STATUS_LABEL[e.status])
  s.dataset.target = `effort:${e.id}`
  s.title = `Frente desta mesa: ${e.title}`
  s.setAttribute('role', 'button')
  s.setAttribute('aria-label', `Abrir a frente ${e.title}, ${STATUS_LABEL[e.status]}`)
  return s
}

function deskRow(d: TreeDeskRow, effort?: Pick<Summary, 'id' | 'title' | 'status'>): HTMLElement {
  const r = treeRow('rg-desk', d.target, `${d.name}, ${d.paneCount} guias`, deskRowKey(d.target.id), 'desk', 1)
  r.dataset.fold = d.target.id
  if (d.paneCount > 0) r.setAttribute('aria-expanded', String(!d.collapsed))
  else r.classList.add('rg-nofold')
  if (d.asleep) r.classList.add('zz')
  r.style.setProperty('--rg-desk', `var(--x-${d.color}, var(--accent))`)
  const kind = DESK_KIND[d.kind]
  r.append(
    glyph(d.collapsed ? 'caret-right' : 'caret-down', d.collapsed ? 'Mostrar as guias' : 'Recolher as guias'),
    swatch(d.color),
    glyph(d.icon ?? kind.icon, kind.tip),
    el('span', 'rg-dn', d.name),
  )
  if (effort) r.append(effortDeskSeal(effort))
  if (d.owner) r.append(ownerSeal(d.owner, 'da mesa', d.ownerId, d.ownerType))
  const n = el('span', 'rg-n2', `${d.paneCount} guia${d.paneCount === 1 ? '' : 's'}${d.asleep ? ` · ${PANE_STATE_TEXT.asleep}` : ''}`)
  // Only a desk of the queue sleeps; Browser and the drawer have the menu alone ("Ir até a mesa").
  const sleep: RowAct[] = d.kind !== 'queue' ? [] : d.asleep
    ? [{ action: 'row-wake', icon: 'sun', tip: `Despertar a mesa ${d.name}` }]
    : [{ action: 'row-sleep', icon: 'moon', tip: `Hibernar a mesa ${d.name}` }]
  // "+": a new pane in this desk (the "+ Novo" card with the desk fixed); only an awake desk of the queue takes one.
  const add: RowAct[] = d.kind === 'queue' && !d.asleep ? [{ action: 'row-new', icon: 'plus', tip: `Nova guia na mesa ${d.name}` }] : []
  r.append(n, el('span', 'rg-sp'), acts([...add, ...sleep, MENU_ACT]))
  return r
}

/**
 * A desk's colour: a small square (the round dot is only ever a state). It reads the `--rg-desk` of the element it sits in.
 */
function swatch(color: string): HTMLElement {
  const s = el('span', 'rg-swatch')
  // The colour's name in Portuguese (one of the 12), for the tooltip and the screen reader.
  const name = HUE_LABELS[color as keyof typeof HUE_LABELS] ?? color
  s.title = `Cor da mesa: ${name}`
  s.setAttribute('role', 'img')
  s.setAttribute('aria-label', s.title)
  return s
}

/** The desk's badge on a pane of the by-agent view: its colour and its name. */
function deskBadge(name: string, color: string): HTMLElement {
  const b = el('span', 'rg-dsk')
  b.title = `Na mesa ${name}`
  b.style.setProperty('--rg-desk', `var(--x-${color}, var(--accent))`)
  const s = swatch(color)
  s.removeAttribute('title')
  b.append(s, el('span', '', name))
  return b
}

/**
 * A pane's line. With `group` it is an agent's group head: the same line (identity, desk badge, state) at level 1, with the
 * fold caret first and what the agent has counted at the end; its click goes to the pane, the caret folds.
 */
function paneRow(p: TreePaneRow | AgentPaneRow, ctx: ColumnsContext, group?: AgentGroupRow): HTMLElement {
  const r = group
    ? treeRow('rg-pane rg-agent', p.target, `${p.title}, ${group.paneCount} guias`, paneRowKey(p.target), 'agent', 1)
    : treeRow('rg-pane', p.target, p.title, paneRowKey(p.target), 'pane', 2)
  if (group) {
    r.dataset.fold = group.target.id
    if (group.paneCount > 0) r.setAttribute('aria-expanded', String(!group.collapsed))
    else r.classList.add('rg-nofold')
    const caret = glyph(group.collapsed ? 'caret-right' : 'caret-down', group.collapsed ? 'Mostrar as guias' : 'Recolher as guias')
    caret.classList.add('rg-caret')
    r.append(caret)
  }
  const state = paneStateOf(p)
  if (state) r.dataset.state = state.cls
  // The pane type's id ('terminal', 'channel', 'note', 'web'...): a host's sheet may tell what lives only in the app by it.
  r.dataset.type = p.type
  if (p.state === 'asleep' || p.mark === 'ended') r.classList.add('zz')
  if (p.identity) {
    const who = ctx.identity(p.target.id) ?? { kind: p.identity.kind, name: p.identity.name, seed: p.target.id, emblem: p.identity.emblem as IdentityInput['emblem'] }
    r.append(identityView(who))
    if (p.title && p.title !== p.identity.name) r.append(el('span', 'rg-sub', p.title))
  } else {
    r.append(glyph(p.icon, p.type), el('span', 'rg-gn', p.title))
  }
  if ('deskName' in p) r.append(deskBadge(p.deskName, p.deskColor))
  else if (p.ownerBadge) r.append(ownerSeal(p.ownerBadge, 'da guia', p.ownerBadgeId, p.ownerBadgeType))
  if (group?.inDeskOf) {
    // Short on the line, as the desk row draws its owner (the crown says "owner"), whole in the tooltip.
    const seal = ownerSeal(group.inDeskOf, 'da mesa', group.inDeskOfId)
    seal.title = `Esta guia está numa mesa de ${group.inDeskOf}`
    seal.setAttribute('aria-label', seal.title)
    r.append(seal)
  }
  if (group && group.paneCount > 0) r.append(el('span', 'rg-n2', `${group.paneCount} guia${group.paneCount === 1 ? '' : 's'}`))
  const far = afarBadge(ctx.afar?.(p.target.id), Date.now())
  if (far) {
    const b = el('span', `rg-afar ${far.kind}`, far.text)
    b.title = far.tip
    b.setAttribute('aria-label', far.tip)
    r.append(b)
  }
  r.append(el('span', 'rg-sp'))
  if (state) {
    const st = el('span', `rg-st ${state.cls}`, state.text)
    st.title = state.text
    r.append(st)
  }
  // "Falar com" only reaches a live agent: a sleeping or ended one would be brought forward instead of peeked.
  const name = p.identity?.name ?? p.title
  const talk: RowAct[] = p.target.kind === 'agent' && p.state !== 'asleep' && p.mark !== 'ended' ?[{ action: 'row-talk', icon: 'chats-circle', tip: `Falar com ${name}` }] : []
  r.append(acts([...talk, MENU_ACT]))
  return r
}

/** The head of "Você" in the by-agent view (an agent's group head is its own pane line: `paneRow` with `group`). */
function groupRow(g: AgentGroupRow, ctx: ColumnsContext): HTMLElement {
  const r = treeRow('rg-agent', g.target, `${g.name}, ${g.paneCount} guias`, groupRowKey(g.target.id), 'group', 1)
  r.dataset.fold = g.target.id
  if (g.paneCount > 0) r.setAttribute('aria-expanded', String(!g.collapsed))
  else r.classList.add('rg-nofold')
  r.append(glyph(g.collapsed ? 'caret-right' : 'caret-down', g.collapsed ? 'Mostrar as guias' : 'Recolher as guias'))
  if (g.you) {
    const me = markOf(identityOf({ kind: '', name: g.name, seed: 'user' }))
    me.title = 'Você: o que não é de nenhum agente'
    r.append(me, el('span', 'rg-dn', g.name))
  } else {
    r.append(identityView(ctx.identity(g.target.id) ?? { kind: '', name: g.name, seed: g.target.id }))
  }
  r.append(el('span', 'rg-n2', `${g.paneCount} guia${g.paneCount === 1 ? '' : 's'}`), el('span', 'rg-sp'), acts())
  return r
}

/**
 * Under a desk with no pane: the quiet "mesa vazia" (not a line that looks like a pane) and, on an awake desk, "+ nova guia"
 * at its right (the "+ Novo" card with the desk fixed).
 */
function emptyDesk(d: TreeDeskRow): HTMLElement {
  const line = el('div', 'rg-vazia')
  line.setAttribute('role', 'none')
  line.append(el('span', 'rg-vazia-t', 'mesa vazia'))
  if (!d.asleep) {
    const add = el('button', 'rg-vazia-b')
    add.type = 'button'
    add.tabIndex = -1
    add.dataset.action = `new-in:${d.target.id}`
    add.title = `Nova guia na mesa ${d.name}`
    const plus = glyph('plus', 'Nova guia')
    plus.setAttribute('aria-hidden', 'true')
    add.append(plus, el('span', '', 'nova guia'))
    line.append(add)
  }
  return line
}

/** The empty Browser and drawer, folded into one quiet line at the tree's foot; each opens its desk's menu. */
function shelf(model: RegencyModel): HTMLElement {
  const box = el('div', 'rg-shelf')
  box.setAttribute('role', 'none')
  box.append(el('span', 'rg-shelf-t', 'Vazias:'))
  for (const s of model.shelf) {
    const b = el('button', 'rg-shelf-b')
    b.type = 'button'
    b.dataset.action = `shelf:${s.target.id}`
    b.dataset.target = targetKey(s.target)
    b.title = `${s.name}: vazia (menu da mesa)`
    b.style.setProperty('--rg-desk', `var(--x-${s.color}, var(--accent))`)
    const kind = DESK_KIND[s.kind]
    const g = glyph(s.icon ?? kind.icon, kind.tip)
    g.setAttribute('aria-hidden', 'true')
    b.append(g, el('span', '', s.name))
    box.append(b)
  }
  return box
}

/** "Nada com esse filtro": the sentence and the way out. */
function nothingShown(): HTMLElement {
  const box = el('div', 'rg-none')
  const clear = el('button', 'rg-btn')
  clear.type = 'button'
  clear.dataset.action = 'clear-narrow'
  clear.title = 'Limpar o filtro e a busca'
  clear.textContent = 'Limpar filtro e busca'
  box.append(el('p', 'rg-empty', 'Nada com esse filtro'), clear)
  return box
}

export function paintTree(host: HTMLElement, model: RegencyModel, ctx: TreeContext): void {
  const out: HTMLElement[] = []
  if (ctx.view === 'desk') {
    // With efforts off the feed is empty and the desks are as they were.
    const efforts = effortEmbeds.available() ? effortEmbeds.list() : []
    for (const d of model.tree) {
      const group = el('div', 'rg-group')
      group.setAttribute('role', 'none')
      group.dataset.desk = d.target.id
      group.dataset.kind = d.kind
      group.append(deskRow(d, lastOfDesk(efforts, d.target.id)))
      // Folded or not, the desk says when someone in it waits for the person.
      if (model.waiting.some(w => w.desk?.id === d.target.id)) group.querySelector('.rg-sp')?.after(attnDot())
      for (const p of d.panes) group.append(paneRow(p, ctx))
      if (d.paneCount === 0 && d.kind === 'queue' && !ctx.narrowed) group.append(emptyDesk(d))
      out.push(group)
    }
    if (model.shelf.length > 0) out.push(shelf(model))
  } else {
    for (const g of model.byAgent) {
      const group = el('div', 'rg-group')
      group.setAttribute('role', 'none')
      group.dataset.agent = g.target.id
      group.append(g.self ? paneRow(g.self, ctx, g) : groupRow(g, ctx))
      // A dot on the head when a pane under it waits (the agent's own wait is its state text).
      const ids = new Set(g.panes.map(p => p.target.id))
      if (g.panes.some(p => p.attention === 'waiting') || (g.collapsed && model.waiting.some(w => w.target.id !== g.target.id && ids.has(w.target.id)))) group.querySelector('.rg-sp')?.after(attnDot())
      for (const p of g.panes) group.append(paneRow(p, ctx))
      out.push(group)
    }
  }
  if (ctx.narrowed && out.length === 0 && model.closed.count === 0) out.push(nothingShown())
  out.push(closedSection(model, ctx))
  host.replaceChildren(...out)
}

/** "Fechadas" at the tree's foot: the head (folds; its count is the sessions that pass the search) and, open, one line each. */
function closedSection(model: RegencyModel, ctx: TreeContext): HTMLElement {
  const { count, collapsed, rows } = model.closed
  const group = el('div', 'rg-group')
  group.setAttribute('role', 'none')
  group.dataset.closed = 'true'
  const label = `Fechadas, ${count} ${count === 1 ? 'sessão' : 'sessões'}`
  if (count === 0) {
    // Nothing to fold: a plain head (out of the keyboard's walk), and the sentence when nothing narrows the tree.
    const head = el('div', 'rg-cl-head rg-cl-off')
    head.setAttribute('aria-label', label)
    head.append(glyph('clock-counter-clockwise', 'Fechadas'), el('span', 'rg-dn', 'Fechadas'), el('span', 'rg-n2', '0'))
    group.append(head)
    if (!ctx.narrowed) group.append(el('p', 'rg-empty rg-cl-empty', 'Nenhuma sessão fechada'))
    return group
  }
  const head = treeRow('rg-cl-head', { kind: 'session', id: CLOSED_ID }, label, CLOSED_HEAD_KEY, 'closed-head', 1)
  head.dataset.fold = CLOSED_ID
  head.setAttribute('aria-expanded', String(!collapsed))
  head.append(
    glyph(collapsed ? 'caret-right' : 'caret-down', collapsed ? 'Mostrar as sessões fechadas' : 'Recolher as sessões fechadas'),
    glyph('clock-counter-clockwise', 'Fechadas'),
    el('span', 'rg-dn', 'Fechadas'),
    el('span', 'rg-n2', String(count)),
  )
  group.append(head)
  for (const c of rows) group.append(closedRow(c, ctx))
  return group
}

/** An ended session: the agent's identity (engine icon, letter, name), its title when it has one, and how long ago it ended. */
function closedRow(c: ClosedRow, ctx: TreeContext): HTMLElement {
  const r = treeRow('rg-cl', c.target, `${c.name}, encerrada`, closedRowKey(c.target.id), 'closed', 2)
  r.dataset.session = c.target.id
  r.append(identityView(ctx.identity(c.target.id) ?? { kind: c.kind, name: c.name, seed: c.target.id }))
  if (c.title && c.title !== c.name) r.append(el('span', 'rg-sub', c.title))
  r.append(el('span', 'rg-sp'))
  const at = c.endedAt ? Date.parse(c.endedAt) : NaN
  if (Number.isFinite(at)) {
    const ago = el('span', 'rg-ago', formatAgo(Date.now() - at))
    ago.title = `Encerrada em ${new Date(at).toLocaleString('pt-BR')}`
    r.append(ago)
  }
  r.append(acts([MENU_ACT]))
  return r
}

function attnDot(): HTMLElement {
  const d = el('span', 'rg-attn')
  d.title = 'Alguém nesta mesa espera você'
  return d
}
