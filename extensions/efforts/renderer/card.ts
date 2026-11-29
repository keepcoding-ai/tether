// The pieces both views draw: the label chip, the owner (initial in a coloured square, name, the state of the tab), the open
// decision's mark, the desk tag, the clip, and the card of the board.
import type { Label, Summary } from '../rules.ts'
import { signalKey, type CodeSignal } from './code-rules.ts'
import { DESK_GONE_TEXT, NO_DESK_TEXT, type DeskView } from './desk-rules.ts'
import { el } from './dom.ts'
import { glyph, labelGlyph } from './glyphs.ts'
import { resolveGesture } from './gestures.ts'
import { cardHowOf, GESTURE } from '../manifest.ts'
import type { OpenHow } from './host.ts'
import { decisionsLabel, hueOf, OWNER_STATE_LABEL, type OwnerState } from './workbench-rules.ts'

/** What a card or a row needs besides the summary. */
export interface DrawCtx {
  labelOf(id: string): Label | undefined
  ownerState(s: Summary): OwnerState
  /** How the effort's desk reads (its name, or "mesa apagada"); undefined for an effort with no desk. */
  deskOf(s: Summary): DeskView | undefined
  /** What the code of the effort says at a glance (undefined: nothing to say, or not read yet). */
  codeSignalOf?(s: Summary): CodeSignal | undefined
}

/** The small sign of the code on a card: an icon with the words in its title and label (the details are the line's own). */
export function codeMark(g: CodeSignal | undefined): HTMLElement | undefined {
  if (!g) return undefined
  const m = el('span', 'ef-code-mark')
  m.dataset.signal = g.kind
  m.title = `${g.text}\n${g.detail}`
  m.setAttribute('aria-label', g.text)
  m.setAttribute('role', 'img')
  m.append(glyph(g.kind === 'ready' ? 'git-branch' : 'cloud-slash'))
  return m
}

/** A label as a chip: its colours, its icon (when it has one) and always its text. */
export function labelChip(l: Label, extra = ''): HTMLElement {
  const chip = el('span', `ef-lb${extra ? ` ${extra}` : ''}`)
  chip.style.setProperty('--lb-bg', l.bg)
  chip.style.setProperty('--lb-fg', l.fg)
  chip.title = `label: ${l.text}`
  const g = l.icon ? labelGlyph(l.icon) : undefined
  if (g) chip.append(g)
  chip.append(el('span', 'ef-lb-t', l.text))
  return chip
}

/** The labels on one line; what does not fit becomes "+N" (`fitLabelRows` measures after the paint). */
export function labelRow(ids: readonly string[], ctx: Pick<DrawCtx, 'labelOf'>): HTMLElement | undefined {
  const labels = ids.map(ctx.labelOf).filter((l): l is Label => l !== undefined)
  if (labels.length === 0) return undefined
  const row = el('div', 'ef-lrow')
  row.dataset.fit = '1'
  for (const l of labels) row.append(labelChip(l))
  const more = el('span', 'ef-lmore')
  more.hidden = true
  row.append(more)
  return row
}

export function fitLabelRows(root: ParentNode): void {
  for (const row of Array.from(root.querySelectorAll<HTMLElement>('.ef-lrow[data-fit]'))) {
    const kids = Array.from(row.querySelectorAll<HTMLElement>('.ef-lb'))
    const more = row.querySelector<HTMLElement>('.ef-lmore')
    if (!more) continue
    for (const k of kids) k.hidden = false
    more.hidden = true
    if (row.clientWidth === 0 || row.scrollWidth <= row.clientWidth) continue
    more.hidden = false
    let hid = 0
    for (let i = kids.length - 1; i > 0 && row.scrollWidth > row.clientWidth; i--) { kids[i]!.hidden = true; hid++; more.textContent = `+${hid}` }
    more.title = kids.filter(k => k.hidden).map(k => k.textContent ?? '').join(', ')
  }
}

export function ownerBlock(s: Summary, ctx: Pick<DrawCtx, 'ownerState'>, withState = true): HTMLElement {
  const who = el('span', 'ef-who')
  const name = s.ownerName || 'sem dono'
  const aid = el('span', 'ef-aid', (name[0] ?? '?').toUpperCase())
  const hue = hueOf(s.owner || name)
  aid.style.background = `var(--x-${hue})`
  aid.style.color = `var(--x-${hue}-foreground)`
  aid.setAttribute('aria-hidden', 'true')
  who.append(aid, el('span', 'ef-who-nm', name))
  if (withState) {
    const st = ctx.ownerState(s)
    const sg = el('span', `ef-sg ${st}`)
    sg.append(el('i'), document.createTextNode(OWNER_STATE_LABEL[st]))
    who.append(sg)
  }
  return who
}

/** The open decision as an orange mark with "?" and the question in one line; "+N" when there are more. */
export function decisionMark(s: Summary): HTMLElement | undefined {
  if (s.openDecisions === 0) return undefined
  const q = s.question?.text
  const dm = el('div', 'ef-dm')
  dm.title = `Decisão sua: ${q ?? `${s.openDecisions} ${decisionsLabel(s.openDecisions)}`}`
  const mark = el('span', 'ef-qm', '?')
  mark.setAttribute('aria-hidden', 'true')
  dm.append(mark, el('span', 'ef-dm-tx', q ?? 'Decisão aberta'))
  if (s.openDecisions > 1) dm.append(el('span', 'ef-plusn', `+${s.openDecisions - 1}`))
  return dm
}

export function deskTag(s: Summary, ctx: Pick<DrawCtx, 'deskOf'>): HTMLElement {
  const v = ctx.deskOf(s)
  const tag = el('span', `ef-desk${v === undefined ? ' none' : v.gone ? ' gone' : ''}`)
  tag.title = v === undefined ? NO_DESK_TEXT : v.gone ? `${DESK_GONE_TEXT} (${v.id})` : `mesa ${v.text}`
  tag.append(glyph('desktop'), el('span', 'ef-desk-nm', v === undefined ? NO_DESK_TEXT : v.text))
  return tag
}

export function clip(s: Summary): HTMLElement | undefined {
  if (s.attachments === 0) return undefined
  const c = el('span', 'ef-clip')
  c.title = `${s.attachments} anexo${s.attachments === 1 ? '' : 's'}`
  c.append(glyph('paperclip'), document.createTextNode(String(s.attachments)))
  return c
}

/** What a card or row looks like, as one string: a node is rebuilt only when this changes. */
export function drawSig(s: Summary, ctx: DrawCtx): string {
  const labels = s.labels.map(id => { const l = ctx.labelOf(id); return l ? `${l.text}|${l.icon ?? ''}|${l.fg}|${l.bg}` : id }).join(',')
  return [s.title, s.status, s.owner, s.ownerName, s.now ?? '', s.openDecisions, s.attachments, ctx.deskOf(s)?.text ?? '', ctx.ownerState(s), s.question?.text ?? '', labels, signalKey(ctx.codeSignalOf?.(s))].join('\u0001')
}

// The quick view docks on the board's area, not on the small card: a card-sized anchor leaves the docked card with no room.
const overOf = (ev: { target: EventTarget | null }): HTMLElement | undefined => (ev.target as HTMLElement | null)?.closest?.<HTMLElement>('.ef-main') ?? undefined

/** What a CLICK on a card or row asks for, by the gesture table (the person may have moved "espiar" to Shift+click); undefined: nothing. */
export function clickHowOf(ev: { button: number; altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; target: EventTarget | null }): OpenHow | undefined {
  const how = cardHowOf(resolveGesture(GESTURE.cardSurface, ev))
  if (!how) return undefined
  const over = overOf(ev)
  return { ...how, ...(over ? { over } : {}) }
}

/** What the KEYS on a card ask for (Enter, Alt+Enter, Ctrl+Enter, Space): the keyboard has no gesture table. */
export function howOf(ev: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; target: EventTarget | null }, space = false): OpenHow {
  const over = overOf(ev)
  return { alt: ev.altKey, ctrl: ev.ctrlKey || ev.metaKey, ...(space ? { space: true } : {}), ...(over ? { over } : {}) }
}

export function card(s: Summary, ctx: DrawCtx): HTMLElement {
  const c = el('div', 'ef-card')
  c.tabIndex = 0
  c.setAttribute('role', 'button')
  c.dataset.effort = s.id
  c.dataset.status = s.status
  c.setAttribute('aria-label', `${s.title}${s.openDecisions > 0 ? ', decisão sua' : ''}`)
  c.append(el('div', 'ef-card-t', s.title), ownerBlock(s, ctx))
  const dm = decisionMark(s)
  if (dm) c.append(dm)
  else if (s.now) c.append(el('div', 'ef-ln', s.now))
  const lr = labelRow(s.labels, ctx)
  if (lr) c.append(lr)
  const ev = el('div', 'ef-ev')
  const cl = clip(s)
  if (cl) ev.append(cl)
  const cm = codeMark(ctx.codeSignalOf?.(s))
  if (cm) ev.append(cm)
  ev.append(deskTag(s, ctx))
  c.append(ev)
  return c
}
