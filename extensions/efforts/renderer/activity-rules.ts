// The Activity's pure rules: the words of each kind of change (in Portuguese, "bia moveu para Andando"), the person as "você",
// the three filters, how a page of older entries joins the list, and the hour of an entry. No DOM here.
import { STATUS_LABEL, USER, isStatus, type ActivityEntry } from '../rules.ts'
import { isDeskEntry } from './desk-rules.ts'

/** An entry as `read` and `activity` give it: `n` is its line in the log (the cursor of `before`). */
export type ActivityItem = ActivityEntry & { n: number }

export type ActivityFilter = 'all' | 'changes' | 'notes'
export const ACTIVITY_FILTERS: readonly { value: ActivityFilter; text: string }[] = [
  { value: 'all', text: 'Tudo' },
  { value: 'changes', text: 'Mudanças' },
  { value: 'notes', text: 'Anotações' },
]

/** How many entries one "Carregar mais" asks for. */
export const ACTIVITY_PAGE = 50
/** The most entries the pane keeps in memory (older ones are loaded on demand and the oldest of a long session are let go). */
export const ACTIVITY_KEEP = 500

/** What the words need to know of the world: the label names, to say which label came or went. */
export interface ActivityWords {
  labelName?(id: string): string | undefined
}

/** The name of the author: the person is "você". */
export const actorName = (e: Pick<ActivityEntry, 'by' | 'byName'>): string => (e.by === USER ? 'você' : e.byName || 'alguém')

const PROP_NAME: Record<string, string> = { now: 'o Agora', next: 'o Próximo', link: 'a Issue', request: 'o pedido' }

const short = (s: string | undefined, max = 60): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const quoted = (s: string | undefined): string => `“${short(s)}”`

const statusText = (s: string | undefined): string => (s !== undefined && isStatus(s) ? STATUS_LABEL[s] : (s ?? ''))

const ids = (s: string | undefined): string[] => (s ?? '').split(',').filter(x => x !== '')

/** The tail of a decision entry is `d1: text`. */
const decisionTail = (s: string | undefined): { id: string; text: string } => {
  const m = /^([^:]+):\s*([\s\S]*)$/.exec(s ?? '')
  return m ? { id: m[1]!, text: m[2]! } : { id: '', text: s ?? '' }
}

/**
 * What the author did, as a phrase that follows the name ("moveu para Andando"); undefined for an entry that says nothing
 * by itself (the owner's id: the name beside it tells the story). A note is not a change: its words are its text.
 */
export function changeWords(e: ActivityEntry, w: ActivityWords = {}, pairedOwner = false): string | undefined {
  if (e.kind === 'note') return e.text ?? ''
  const { field, from, to } = e
  if (field === 'desk-owner' || field === 'checklist') return e.text ?? ''
  switch (field) {
    case 'created': return `criou a frente ${quoted(to)}`
    case 'title': return `renomeou a frente: ${short(from)} → ${short(to)}`
    case 'status': return `moveu para ${statusText(to)}`
    case 'owner': return undefined
    case 'ownerName': return pairedOwner ? `trocou o dono: ${short(from) || '—'} → ${short(to) || '—'}` : `agora o dono se chama ${short(to)}`
    case 'now': case 'next': case 'link': case 'request': {
      const what = PROP_NAME[field]!
      return to === undefined || to === '' ? `limpou ${what}` : from === undefined || from === '' ? `escreveu ${what}: ${short(to)}` : `mudou ${what}: ${short(from)} → ${short(to)}`
    }
    case 'requestFrom': return 'mudou a origem do pedido'
    case 'desk': return to === undefined || to === '' ? 'tirou a frente da mesa' : 'trocou a mesa'
    case 'channel': return to === undefined || to === '' ? 'desligou o canal' : 'ligou o canal'
    case 'body': return 'mudou o corpo'
    case 'code': {
      const hadFrom = from !== undefined && from !== ''
      const hasTo = to !== undefined && to !== ''
      if (!hadFrom && hasTo) return `ligou o repositório ${short(to)}`
      if (hadFrom && !hasTo) return `tirou o repositório ${short(from)}`
      if (hadFrom && hasTo) return `trocou o código de ${short(from)} para ${short(to)}`
      return 'mexeu no código'
    }
    case 'labels': {
      const before = new Set(ids(from))
      const after = new Set(ids(to))
      const name = (id: string): string => w.labelName?.(id) ?? id
      const added = [...after].filter(i => !before.has(i)).map(name)
      const removed = [...before].filter(i => !after.has(i)).map(name)
      const parts = [...(added.length > 0 ? [`pôs ${added.length > 1 ? 'as etiquetas' : 'a etiqueta'} ${added.join(', ')}`] : []), ...(removed.length > 0 ? [`tirou ${removed.length > 1 ? 'as etiquetas' : 'a etiqueta'} ${removed.join(', ')}`] : [])]
      return parts.length > 0 ? parts.join(' e ') : 'mexeu nas etiquetas'
    }
    case 'decision': {
      if (from === undefined) { const d = decisionTail(to); return `abriu a decisão ${d.id}: ${short(d.text)}` }
      const d = decisionTail(to)
      return `respondeu a decisão ${d.id}: ${d.text}`
    }
    case 'decision-reopen': {
      const was = decisionTail(from)
      return `reabriu a decisão ${was.id}; a resposta era ${short(was.text)}`
    }
    case 'decision-edit': {
      const now = decisionTail(to)
      const lines = now.text.split('\n')
      return `editou a decisão ${now.id}: ${short(lines[0])}${lines.length > 1 ? ` (${lines.length - 1} ${lines.length === 2 ? 'opção' : 'opções'})` : ''}`
    }
    case 'attachments':
      if (from === undefined) return `adicionou o anexo ${to ?? ''}`
      if (to === undefined) return `tirou o anexo ${from}`
      return `renomeou o anexo ${from} → ${to}`
    default: return `mudou ${field ?? 'algo'}`
  }
}

/** One line of the timeline, ready to draw. */
export interface ActivityRow {
  n: number
  kind: 'change' | 'note'
  /** "você" or the author's name. */
  who: string
  /** The initial of the author (a note's block shows it in a colour). */
  initial: string
  /** The hue key of the author: its id. */
  whoId: string
  at: string
  /** A change: the phrase after the name. A note: its text. */
  text: string
  /** The daemon's word about the ownership of a desk: drawn as a line with the desk's icon, and kept by the filter "Mudanças". */
  desk?: true
}

const initialOf = (name: string): string => (name.trim()[0] ?? '?').toUpperCase()

/** The rows, newest first, for a filter. The owner's id entry is dropped, and the name entry beside it says "trocou o dono". */
export function activityRows(items: readonly ActivityItem[], filter: ActivityFilter, w: ActivityWords = {}): ActivityRow[] {
  const out: ActivityRow[] = []
  const sorted = [...items].sort((a, b) => b.n - a.n)
  for (const e of sorted) {
    const desk = isDeskEntry(e)
    if (filter === 'notes' && (e.kind !== 'note' || desk)) continue
    if (filter === 'changes' && e.kind !== 'change' && !desk) continue
    const paired = e.kind === 'change' && e.field === 'ownerName' && items.some(o => o.kind === 'change' && o.field === 'owner' && o.at === e.at && o.by === e.by)
    const text = changeWords(e, w, paired)
    if (text === undefined) continue
    const who = actorName(e)
    out.push({ n: e.n, kind: desk ? 'change' : e.kind, who, initial: initialOf(who), whoId: e.by, at: e.at, text, ...(desk ? { desk: true as const } : {}) })
  }
  return out
}

/** The entries now known, with the ones that came (an event, a page) joined by `n`, newest kept up to ACTIVITY_KEEP. */
export function mergeActivity(have: readonly ActivityItem[], incoming: readonly ActivityItem[]): ActivityItem[] {
  const byN = new Map<number, ActivityItem>()
  for (const e of have) byN.set(e.n, e)
  for (const e of incoming) byN.set(e.n, e)
  return [...byN.values()].sort((a, b) => b.n - a.n).slice(0, ACTIVITY_KEEP)
}

/** The cursor of "Carregar mais": the oldest `n` held; undefined when it is the first line of the log (nothing older). */
export const olderCursor = (items: readonly ActivityItem[]): number | undefined => {
  if (items.length === 0) return undefined
  const oldest = Math.min(...items.map(i => i.n))
  return oldest > 1 ? oldest : undefined
}

/** The hour of an entry: "14:32" today, "28/11 14:32" before. */
export function whenText(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return hm
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hm}`
}

/** The note the person writes: undefined while empty. */
export const noteText = (draft: string): string | undefined => { const t = draft.trim(); return t === '' ? undefined : t }

/** The count the section shows beside its title: the newest line's number is the number of lines the log has. */
export const activityTotal = (items: readonly ActivityItem[]): number => items.reduce((m, i) => Math.max(m, i.n), 0)
