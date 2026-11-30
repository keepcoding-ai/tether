// The efforts' pure rules: types, constants, validation and the Portuguese labels. No I/O lives here, so the store, the verbs and
// the screen can share one source of truth. Nothing in the data holds an absolute path (the later sync needs that).
import type { ChecklistCount } from './checklist-rules.ts'
import type { CodeRef } from './code-rules.ts'

export const USER = 'user'
/** Who acted: the person (`'user'`) or an agent's slotId. */
export type Who = string
/** The author every write receives. */
export interface Author { id: Who; name: string }

export const STATUSES = ['queued', 'doing', 'stalled', 'review', 'done'] as const
export type Status = (typeof STATUSES)[number]
/** The column titles, in the board's order. */
export const STATUS_LABEL: Record<Status, string> = {
  queued: 'Na fila',
  doing: 'Andando',
  stalled: 'Parado',
  review: 'Para conferir',
  done: 'Concluído',
}
export const isStatus = (v: unknown): v is Status => typeof v === 'string' && (STATUSES as readonly string[]).includes(v)
/** The position of a status among the columns. */
export const statusOrder = (s: Status): number => STATUSES.indexOf(s)

/** The value types the front matter can carry for a key the model does not know. */
export type Scalar = string | string[]

export interface Effort {
  id: string
  title: string
  status: Status
  /** The owner's slotId; '' when none. */
  owner: string
  /** The last name seen for the owner. */
  ownerName: string
  desk?: string
  labels: string[]
  now?: string
  next?: string
  link?: string
  channel?: string
  request?: string
  requestFrom?: string
  /** The repositories of the work (a branch each); what git says about them is read when asked, never kept. Absent: no code. */
  code?: CodeRef[]
  created: string
  createdBy: Who
  createdByName: string
  updated: string
  updatedBy: Who
  updatedByName: string
  /** Keys somebody wrote by hand that the model does not know; kept as they are. */
  extra?: Record<string, Scalar>
}

export interface Summary {
  id: string
  title: string
  status: Status
  owner: string
  ownerName: string
  desk?: string
  labels: string[]
  now?: string
  next?: string
  link?: string
  channel?: string
  openDecisions: number
  /** The oldest open decision, so a card needs no read to show the question. */
  question?: { id: string; text: string; askedByName: string }
  attachments: number
  /** Leaf counts of the checklist (never the tree); absent when there are no steps. */
  checklist?: ChecklistCount
  updated: string
  updatedBy: Who
}

export interface Decision {
  id: string
  question: string
  options?: string[]
  askedBy: Who
  askedByName: string
  askedAt: string
  answer?: string
  choice?: number
  answeredBy?: Who
  answeredByName?: string
  answeredAt?: string
  /** Edits of the question or its options so far (absent = 0). A screen sends the one it shows, so a stale act is refused. */
  rev?: number
}
export const revOf = (d: Pick<Decision, 'rev'>): number => d.rev ?? 0
export const isOpen = (d: Decision): boolean => d.answeredAt === undefined

export interface Label {
  id: string
  text: string
  icon?: string
  fg: string
  bg: string
  pinned?: boolean
}

export interface ActivityEntry {
  at: string
  by: Who
  byName: string
  kind: 'change' | 'note'
  field?: string
  from?: string
  to?: string
  text?: string
}

/** The fields `update` accepts (a `null` clears one). */
export const PATCH_FIELDS = ['title', 'status', 'owner', 'ownerName', 'desk', 'labels', 'now', 'next', 'link', 'channel', 'request', 'requestFrom', 'code'] as const
export type PatchField = (typeof PATCH_FIELDS)[number]

export type EffortErrorCode =
  | 'bad-status' | 'bad-title' | 'no-effort' | 'bad-patch'
  | 'no-decision' | 'already-answered' | 'not-answered' | 'bad-question' | 'bad-answer' | 'decision-changed'
  | 'no-label' | 'bad-text' | 'bad-color'
  | 'bad-name' | 'name-taken' | 'no-source' | 'no-attachment'

export class EffortError extends Error {
  readonly code: EffortErrorCode
  constructor(code: EffortErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'EffortError'
    this.code = code
  }
}

/** A folder name the store accepts as an effort id (no separators, no dots: it is joined into a path). */
export const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const isSafeId = (v: unknown): v is string => typeof v === 'string' && SAFE_ID_RE.test(v)

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz'
/** `len` base36 characters from `random()` chunks (any base36 text; asked again until long enough). */
export function base36(random: () => string, len: number): string {
  let out = ''
  for (let i = 0; out.length < len && i < 64; i++) out += random().toLowerCase().replace(/[^0-9a-z]/g, '')
  if (out.length < len) throw new Error('random source gave no base36 text')
  return out.slice(0, len)
}
export const newEffortId = (random: () => string): string => `e_${base36(random, 7)}`
export const newLabelId = (random: () => string): string => `l_${base36(random, 6)}`
/** A fresh base36 chunk from Math.random: ids are names, never secrets. */
export const defaultRandom = (): string => Array.from({ length: 8 }, () => BASE36[Math.floor(Math.random() * 36)]).join('')

/** A one-line field: any run of whitespace (newlines included) becomes one space. */
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

export const HEX_RE = /^#[0-9a-fA-F]{6}$/
export const isColor = (v: unknown): v is string => typeof v === 'string' && HEX_RE.test(v)

function channel(v: number): number {
  const c = v / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}
/** WCAG contrast ratio, 1 to 21; NaN when a color is not `#rrggbb`. */
export function contrastRatio(fg: string, bg: string): number {
  if (!isColor(fg) || !isColor(bg)) return NaN
  const a = luminance(fg)
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
export const CONTRAST_MIN = 4.5
/** A warning (never a refusal) when the text would be hard to read; undefined when fine or when a color is invalid. */
export function contrastWarning(fg: string, bg: string): string | undefined {
  const r = contrastRatio(fg, bg)
  if (Number.isNaN(r) || r >= CONTRAST_MIN) return undefined
  return `Contraste ${r.toFixed(1).replace('.', ',')}:1, abaixo de 4,5:1: o texto da etiqueta pode ficar difícil de ler.`
}

export const REMOVED_DIR = '.removed'
/** A file name safe to put inside the attachments folder: no separators, no control characters, not hidden, not empty. */
export function safeAttachmentName(name: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const base = name.replace(/\\/g, '/').split('/').pop()!.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim().replace(/[. ]+$/, '')
  if (base === '' || base.startsWith('.')) return undefined
  return base.slice(0, 200)
}
/** `x.png` -> `x (2).png` for n >= 2; n = 1 is the name itself. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`
}

/**
 * What only the screen's view of a summary adds: the effort's channel is being made right now (known only to this run of the
 * daemon, never written). With no `channel` and without it, the effort has none; an older daemon never sends it.
 */
export interface ChannelInfo { channelPending?: true }
export type ScreenSummary = Summary & ChannelInfo

/** Summary from the effort and the two counts that live in other files. */
export function summaryOf(e: Effort, openDecisions: number, attachments: number, question?: Decision): Summary {
  return {
    id: e.id, title: e.title, status: e.status, owner: e.owner, ownerName: e.ownerName,
    ...(e.desk ? { desk: e.desk } : {}),
    labels: [...e.labels],
    ...(e.now ? { now: e.now } : {}),
    ...(e.next ? { next: e.next } : {}),
    ...(e.link ? { link: e.link } : {}),
    ...(e.channel ? { channel: e.channel } : {}),
    openDecisions,
    ...(question ? { question: { id: question.id, text: question.question, askedByName: question.askedByName } } : {}),
    attachments, updated: e.updated, updatedBy: e.updatedBy,
  }
}

/** The words of a refused act when the decision changed under the person's eyes (the code's text for the screen). */
export const DECISION_CHANGED_ANSWER = 'A pergunta mudou. Confira e responda de novo.'
export const DECISION_CHANGED_EDIT = 'A pergunta mudou enquanto você editava.'

/** A decision as the Activity keeps it: `d1: question`, then one `• option` line each (so an edit loses no old text). */
export function decisionActivityText(d: Pick<Decision, 'id' | 'question' | 'options'>): string {
  return `${d.id}: ${d.question}${(d.options ?? []).map((o) => `\n• ${o}`).join('')}`
}

/** The line the tether speaks to whoever asked, when someone else edits the decision. */
export function editedLine(by: string, question: string): string {
  return `${by} editou a decisão «${question}»`
}

/** The longest answer a channel line carries; a longer one is cut (the whole answer stays in the effort). */
export const ANSWER_LINE_MAX = 600

/** The line the tether speaks to whoever asked, when a decision is answered. */
export function answeredLine(by: string, question: string, answer: string): string {
  const full = answer.length <= ANSWER_LINE_MAX
  const text = full ? answer : `${answer.slice(0, ANSWER_LINE_MAX).trimEnd()}… (a resposta inteira está na frente)`
  return `${by} respondeu a decisão «${question}»: ${text}`
}

/** The line the tether speaks to whoever asked, when a decision is opened again. */
export function reopenedLine(by: string, question: string): string {
  return `${by} reabriu a decisão «${question}»`
}
