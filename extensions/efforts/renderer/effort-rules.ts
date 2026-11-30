// The effort pane's pure rules: what the person may edit in place, which decisions stand at the top and in what order, the
// words of the owner's state, the arguments of each request, and what a click on a card means. No DOM here.
import type { Checklist, ChecklistCount } from '../checklist-rules.ts'
import { isOpen, STATUSES, STATUS_LABEL, type Decision, type Effort, type Status } from '../rules.ts'
import type { EffortWork } from './effort-work.ts'
import { OWNER_STATE_LABEL, type OwnerState } from './workbench-rules.ts'
import type { SelectRow } from '../../../app/renderer/select-rules.ts'

/** What the daemon's `read` gives (the part of it the pane uses; the body, attachments and activity are the next step's). */
export interface EffortRead {
  effort: Effort
  body: string
  decisions: Decision[]
  attachments: unknown[]
  activity: unknown[]
  room?: string
  /** The checklist's two trees and their leaf counts; absent from a tetherd older than the checklist. */
  checklist?: Checklist
  checklistCount?: ChecklistCount
}

/** What the sections ask of the pane: one act of the daemon (false after telling the person why it failed). */
export interface EffortActs {
  act(name: string, args: Record<string, unknown>): Promise<boolean>
  /** A request whose answer the section needs; a refusal throws (the section words it). */
  request(name: string, args: Record<string, unknown>): Promise<unknown>
  /** The form host (the pane's root): the veil goes over the whole pane. */
  root: HTMLElement
  /** What this pane would lose: each section adds itself, and runs its operations in it. */
  work: EffortWork
}

/** The pane id of an effort's tab: one per effort (opening again reveals it). */
export const EFFORT_PANE_PREFIX = 'effort:'
export const effortPaneId = (effortId: string): string => `${EFFORT_PANE_PREFIX}${effortId}`
export const effortIdOfPane = (paneId: string): string | undefined => (paneId.startsWith(EFFORT_PANE_PREFIX) ? paneId.slice(EFFORT_PANE_PREFIX.length) : undefined)
/** The effort id a pane was opened for: its params first, else its own id. */
export function effortIdOf(params: unknown, paneId: string): string | undefined {
  const p = (params as { effortId?: unknown } | null | undefined)?.effortId
  return typeof p === 'string' && p !== '' ? p : effortIdOfPane(paneId)
}
export const effortParams = (effortId: string): Record<string, unknown> => ({ effortId })

/**
 * The cut (px) between a wide and a narrow pane: a channel of at least ~300 px plus a document of at least ~420 px.
 * What counts is the pane's own width (a ResizeObserver entry of its element), never the window's. Nothing uses it on screen yet.
 */
export const PANE_CUT = 720
/** True when a pane of this width (px) is narrow; an unmeasured pane (0 or less) is not. */
export const isNarrow = (paneWidth: number, cut: number = PANE_CUT): boolean => paneWidth > 0 && paneWidth < cut

/** The properties edited as plain text in their cell (what a save sends is the verb's own key). */
export const TEXT_PROPS = [
  { key: 'now', label: 'Agora', placeholder: 'o que está acontecendo agora' },
  { key: 'next', label: 'Próximo', placeholder: 'o próximo passo' },
  { key: 'link', label: 'Issue', placeholder: 'colar o endereço (opcional)' },
] as const
export type TextProp = (typeof TEXT_PROPS)[number]['key']

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The field says something other than what it opened with. */
export const textTyped = (draft: string, base: string | undefined): boolean => oneLine(draft) !== oneLine(base ?? '')

/** What a text cell saves: undefined = nothing changed (no request); '' clears. */
export function textChange(draft: string, current: string | undefined): string | undefined {
  const next = oneLine(draft)
  return next === (current ?? '') ? undefined : next
}

/** The title may not be empty; undefined = nothing to save. */
export function titleChange(draft: string, current: string): { save: string } | { revert: true } | undefined {
  const next = oneLine(draft)
  if (next === '') return { revert: true }
  return next === current ? undefined : { save: next }
}

/** An address that deserves to be a link (http or https only: nothing else becomes an anchor). */
export function linkHref(link: string | undefined): string | undefined {
  if (!link) return undefined
  try {
    const u = new URL(link)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined
  } catch { return undefined }
}

/** The five statuses as a select lists them, any of them reachable by anyone (no lock): each with its dot (tokens.css: --effort-*), and a line before the one that ends the effort. */
export const STATUS_ROWS: readonly SelectRow[] = STATUSES.flatMap((s): SelectRow[] => {
  const option = { value: s, label: STATUS_LABEL[s], dot: `var(--effort-${s})` }
  return s === 'done' ? ['sep', option] : [option]
})

/** The header's last button: "Concluir" until done, then "Reabrir". */
export const closeVerb = (status: Status): 'close' | 'reopen' => (status === 'done' ? 'reopen' : 'close')

/** The open decisions of the effort, the oldest first (the answered ones leave the top: they stay in Activity). */
export function openDecisions(all: readonly Decision[]): Decision[] {
  return all.filter(isOpen).sort((a, b) => (a.askedAt < b.askedAt ? -1 : a.askedAt > b.askedAt ? 1 : a.id < b.id ? -1 : 1))
}

/** The decisions already answered, newest answer first; on a tie the higher id number first (d10 before d9). Each can be reopened. */
export function answeredDecisions(all: readonly Decision[]): Decision[] {
  const num = (id: string): number => Number(/\d+/.exec(id)?.[0] ?? 0)
  return all.filter(d => !isOpen(d)).sort((a, b) => {
    const x = a.answeredAt ?? ''
    const y = b.answeredAt ?? ''
    return x !== y ? (x < y ? 1 : -1) : num(b.id) - num(a.id)
  })
}

/** One option per line, blanks and repeats dropped. */
export function parseOptions(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const o = raw.replace(/\s+/g, ' ').trim()
    if (o !== '' && !seen.has(o)) { seen.add(o); out.push(o) }
  }
  return out
}

/** The arguments of "Abrir decisão": undefined while the question is empty. */
export function askArgs(effort: string, question: string, optionsText: string): { effort: string; question: string; options?: string[] } | undefined {
  const q = question.replace(/\s+/g, ' ').trim()
  if (q === '') return undefined
  const options = parseOptions(optionsText)
  return { effort, question: q, ...(options.length > 0 ? { options } : {}) }
}

/** The two fields of the decision form ("Abrir decisão" and "Editar"): the same words in both. */
export const DECISION_FIELDS = [
  { key: 'question', label: 'Pergunta', kind: 'text', placeholder: 'O que precisa ser decidido' },
  { key: 'options', label: 'Opções (opcional)', kind: 'area', placeholder: 'Uma por linha', hint: 'Sem opções, a resposta é um texto livre.' },
] as const

/** The arguments of an answer: by option (its index) or by free text (undefined while empty). `rev` is the revision the screen shows. */
export function answerArgs(effort: string, decision: string, a: { choice: number } | { text: string }, rev?: number): { effort: string; decision: string; choice?: number; answer?: string; rev?: number } | undefined {
  const r = rev === undefined ? {} : { rev }
  if ('choice' in a) return { effort, decision, choice: a.choice, ...r }
  const t = a.text.trim()
  return t === '' ? undefined : { effort, decision, answer: t, ...r }
}

const lineTrim = (s: string): string[] => s.split(/\r?\n/).map(l => l.trim())

/**
 * The options as the person left them in the one-per-line field of "Editar": each line trimmed, blank lines dropped, nothing else
 * touched (no repeats removed, no inner spaces squeezed). An option of the decision that had line breaks (the field shows each of
 * its lines apart) comes back whole when its lines are still together.
 */
export function editedOptions(text: string, initial: readonly string[]): string[] {
  const lines = lineTrim(text)
  const multi = initial.filter(o => /\n/.test(o)).map(o => ({ o, lines: lineTrim(o) }))
  const out: string[] = []
  for (let i = 0; i < lines.length;) {
    const whole = multi.find(m => m.lines.every((l, k) => lines[i + k] === l))
    if (whole) { out.push(whole.o); i += whole.lines.length; continue }
    if (lines[i] !== '') out.push(lines[i]!)
    i++
  }
  return out
}

/** The text the options field starts with. */
export const optionsFieldText = (options: readonly string[] | undefined): string => (options ?? []).join('\n')

export interface EditArgs { effort: string; decision: string; rev: number; question?: string; options?: string[] }

/**
 * What "Editar" asks of the daemon: only the field the person really changed (the question keeps its line breaks, trimmed; no
 * options left sends `[]`). 'empty' while the question is blank; 'same' when nothing changed (no request).
 */
export function editChange(
  effort: string, decision: string, initial: { question: string; options?: readonly string[] }, draft: { question: string; optionsText: string }, rev: number,
): EditArgs | 'empty' | 'same' {
  const question = draft.question.trim()
  if (question === '') return 'empty'
  const was = initial.options ?? []
  const options = editedOptions(draft.optionsText, was)
  const sameOptions = options.length === was.length && options.every((o, i) => o === was[i])
  if (question === initial.question && sameOptions) return 'same'
  return { effort, decision, rev, ...(question !== initial.question ? { question } : {}), ...(sameOptions ? {} : { options }) }
}

/** "Voltar com um pedido": the person's words (undefined while empty). */
export const sendBackText = (draft: string): string | undefined => { const t = draft.trim(); return t === '' ? undefined : t }
/** The block that waits for the person to look at the work: only while the status is review. */
export const showReview = (status: Status): boolean => status === 'review'

/** The owner's line in the header: "guia viva", "trabalhando"... */
export const ownerStateText = (state: OwnerState): string => OWNER_STATE_LABEL[state]

/** The tab's title: the effort's own. */
export const paneTitle = (title: string | undefined): string => (title && title !== '' ? title : 'Frente')

/** The class of the places of the pane's document, in order (the checklist opens it, code sits between the attachments and the activity). */
export const PLACES = { checklist: 'ef-place-checklist', body: 'ef-place-body', attachments: 'ef-place-attachments', code: 'ef-place-code', activity: 'ef-place-activity' } as const

// ---- the Workbench's gestures ------------------------------------------------------------------------

/** What a click, or the space bar, on a card asks for. */
export type Gesture = 'open' | 'peek' | 'peek-large' | 'peek-last'
export type PeekSize = 'docked' | 'large'

export interface HowKeys { alt: boolean; ctrl: boolean; space?: boolean }

/** Plain click opens the tab; Alt peeks small; Ctrl peeks large; Space peeks at the last size used. */
export function gestureOf(how: HowKeys | undefined): Gesture {
  if (!how) return 'open'
  if (how.space) return 'peek-last'
  if (how.ctrl) return 'peek-large'
  if (how.alt) return 'peek'
  return 'open'
}

/** The size a peek gesture shows, and so the size remembered after it ('peek-last' reuses the remembered one). */
export function peekSize(g: Gesture, last: PeekSize): PeekSize {
  return g === 'peek-large' ? 'large' : g === 'peek' ? 'docked' : last
}

/** The footer's hints of the Workbench, in the order of the print. */
export const WORKBENCH_HINTS: readonly { keys: readonly string[]; text: string }[] = [
  { keys: ['Clique'], text: 'abre como guia' },
  { keys: ['Alt', 'clique'], text: 'espia' },
  { keys: ['Ctrl', 'clique'], text: 'espia ampliado' },
  { keys: ['Espaço'], text: 'espia no último tamanho' },
  { keys: ['Esc'], text: 'fecha' },
]

/** The card to focus next from the focused one, by the arrow keys within a column (undefined: stay). */
export function neighbourCard(ids: readonly string[], current: string | undefined, key: string): string | undefined {
  if (ids.length === 0) return undefined
  const i = current === undefined ? -1 : ids.indexOf(current)
  if (key === 'ArrowDown') return ids[Math.min(ids.length - 1, i + 1)]
  if (key === 'ArrowUp') return i <= 0 ? ids[0] : ids[i - 1]
  return undefined
}

/** `<channel>#<number>` (a channel's id `c_…` or its name, then a speech's number): where a request came from. Anything else is not an address. */
export function speechOrigin(requestFrom: string | undefined): { channel: string; seq: number } | undefined {
  const m = /^([\p{L}\p{N}_](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?)#([1-9][0-9]{0,8})$/u.exec((requestFrom ?? '').trim())
  return m ? { channel: m[1]!, seq: Number(m[2]) } : undefined
}
