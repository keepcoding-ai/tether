// The rules of the pocket app's items (tether de bolso, M5 5b1), pure: what a body of the house must look like before an
// issue's, a board's or an effort's screen reads it (`issues.*`, `boards.*`, `efforts.*`, the thin notice `items.changed`),
// the words those screens say, the filters of the issues' list, what the person may do on an issue or a card, an edit
// turned into the fields that changed, and a refusal of the house turned into words. No DOM, no wire.
//
// The portal already projects every answer field by field (src/remote/projection.ts); a body is checked again here because
// the device trusts nothing it reads: a field of the wrong shape is dropped, a row without its id is dropped.

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const rec = (v: unknown): Record<string, unknown> => (isRec(v) ? v : {})
const arr = (v: unknown, max = 400): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const opt = (v: unknown, max: number): string | undefined => { const s = str(v, max); return s === '' ? undefined : s }
const ID_RE = /^[\w.:#-]{1,200}$/
const id = (v: unknown): string | undefined => (typeof v === 'string' && ID_RE.test(v) ? v : undefined)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list as readonly unknown[]).includes(v) ? v as T : undefined
const CURSOR_RE = /^[^\u0000-\u001f\u007f]{1,200}$/
const cursor = (v: unknown): string | undefined => (typeof v === 'string' && CURSOR_RE.test(v) ? v : undefined)
const LINE = 400
const TEXT_MAX = 64 * 1024

// ---------------------------------------------------------------- what the screens are

/**
 * The lists the pocket app opens in "Itens": the issues, the boards, the efforts (5b1), the notes, the previews and the
 * processes (5b2). Every other row of "Itens" opens the generic screen.
 */
export const ITEM_KINDS = ['issues', 'boards', 'efforts', 'notes', 'previews', 'procs'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]
export const isItemKind = (v: string): v is ItemKind => (ITEM_KINDS as readonly string[]).includes(v)

/**
 * The row of "Itens" (bolso-rules.ts itemRowsOf: `item:<extension>`, or `item:<extension>.<part>` where an extension's
 * types make rows of their own) that opens each list. The notes and the previews are one extension's, two rows.
 */
export const ROW_OF_KIND: Readonly<Record<ItemKind, string>> = {
  issues: 'item:issues', boards: 'item:boards', efforts: 'item:efforts', notes: 'item:note', previews: 'item:note.previews', procs: 'item:processes',
}
/** The list a row of "Itens" opens; undefined for a row with no screen of its own (the generic one). */
export function kindOfRow(key: string): ItemKind | undefined {
  return ITEM_KINDS.find((k) => ROW_OF_KIND[k] === key)
}

/** One thing open: an issue, a board, an effort, a note, a preview, a process. */
export const THING_KINDS = ['issue', 'board', 'effort', 'note', 'preview', 'proc'] as const
export type ThingKind = (typeof THING_KINDS)[number]
export const THING_OF: Readonly<Record<ItemKind, ThingKind>> = { issues: 'issue', boards: 'board', efforts: 'effort', notes: 'note', previews: 'preview', procs: 'proc' }
export const isThingKind = (v: string): v is ThingKind => (THING_KINDS as readonly string[]).includes(v)
/** The list a thing belongs to (its head draws that row's icon). */
export const kindOfThing = (t: ThingKind): ItemKind => ITEM_KINDS.find((k) => THING_OF[k] === t)!

// ---------------------------------------------------------------- the thin notice

export interface ItemChanged { kind: 'issue' | 'board' | 'effort' | 'note'; id: string }
/** `items.changed`: which kind, which id; undefined when the body is not one. */
export function itemChangedOf(body: Record<string, unknown>): ItemChanged | undefined {
  const kind = oneOf(body.kind, ['issue', 'board', 'effort', 'note'] as const)
  const i = id(body.id)
  return kind && i ? { kind, id: i } : undefined
}

/**
 * Which lists a change makes old: an issue's change, the issues' list; a board's, the boards'; an effort's, the efforts'.
 * A note's change is its file written: the panes open in the app stay the same, so no list is old.
 */
export function listsOfChange(c: ItemChanged): ItemKind[] {
  return c.kind === 'issue' ? ['issues'] : c.kind === 'board' ? ['boards'] : c.kind === 'effort' ? ['efforts'] : []
}

/**
 * Whether a change touches what is open: the issue itself; a board, its own change or any issue's (a card may be in it); the
 * effort itself; a note or a preview, the change of its own pane (`items.changed` names the pane, never the file). A process
 * has no change notice.
 */
export function touches(open: { kind: ThingKind; id: string }, c: ItemChanged): boolean {
  if (open.kind === 'board') return c.kind === 'issue' || (c.kind === 'board' && c.id === open.id)
  if (open.kind === 'note' || open.kind === 'preview') return c.kind === 'note' && c.id === open.id
  return c.kind === open.kind && c.id === open.id
}

// ---------------------------------------------------------------- issues

/** The issues' stages, in their order (the same list as src/remote/items.ts). */
export const ISSUE_STAGES = ['planning', 'impeded', 'doing', 'presenting', 'closed'] as const
export type Stage = (typeof ISSUE_STAGES)[number]

/** The number as it is read; an issue may have none yet (0). */
export const issueNo = (n: number): string => (n > 0 ? `#${n}` : 'sem número ainda')

export interface IssueRow {
  id: string; number: number; title: string; stage: Stage; tags: string[]
  withYou: number; questions: number; delivered: number; approved: number; deliverables: number
  ownerName?: string; toName?: string; now?: string; question?: string; outcome?: string; updated?: string; paused?: string
  /** What is not on the computer, already in words (awayWords). */
  channelAway?: string; deskAway?: string; usedAway?: string
}

/** What the issue names and the computer does not have, in the words the computer itself uses (extensions/issues/words.ts). */
function awayWords(v: unknown, ownerName: string | undefined, toName: string | undefined): Partial<IssueRow> {
  const a = rec(v)
  const channel = opt(a.channel, 64), desk = opt(a.desk, 64), used = count(a.used)
  return {
    ...(a.owner === true && ownerName ? { ownerName: `${ownerName}, não está nesta máquina` } : {}),
    ...(a.to === true && toName ? { toName: `${toName}, não está nesta máquina` } : {}),
    ...(channel ? { channelAway: `#${channel}, não existe nesta máquina` } : {}),
    ...(desk ? { deskAway: `${desk}, não existe nesta máquina` } : {}),
    ...(used > 0 ? { usedAway: `${used} ${used === 1 ? 'coisa' : 'coisas'} em uso em outra máquina` } : {}),
  }
}

export function issueRowOf(v: unknown): IssueRow | undefined {
  const s = rec(v)
  const i = id(s.id)
  // A stage an older app does not know comes as `moment`, beside the one it does (src/remote/projection.ts).
  const stage = oneOf(s.moment, ISSUE_STAGES) ?? oneOf(s.stage, ISSUE_STAGES)
  const number = typeof s.number === 'number' && Number.isInteger(s.number) && s.number >= 0 ? s.number : undefined
  if (!i || !stage || number === undefined) return undefined
  const out: IssueRow = {
    id: i, number, title: str(s.title, LINE) || issueNo(number), stage, tags: arr(s.tags, 40).map((t) => str(t, 64)).filter(Boolean),
    withYou: count(s.withYou), questions: count(s.questions), delivered: count(s.delivered), approved: count(s.approved), deliverables: count(s.deliverables),
  }
  const more: Partial<IssueRow> = {
    ownerName: opt(s.ownerName, 64), toName: opt(s.toName, 64), now: opt(s.now, LINE), question: opt(s.question, LINE),
    outcome: opt(s.outcome, LINE), updated: opt(s.updated, 40), paused: oneOf(rec(s.pause).kind, ['suspended', 'hibernated'] as const),
  }
  Object.assign(more, awayWords(s.away, more.ownerName, more.toName))
  for (const [k, x] of Object.entries(more)) if (x !== undefined) (out as unknown as Record<string, unknown>)[k] = x
  return out
}
const issueRows = (v: unknown): IssueRow[] => arr(v, 200).map(issueRowOf).filter((x): x is IssueRow => x !== undefined)

export interface Page<R> { rows: R[]; next?: string }
/** `issues.list`: a page; undefined when the body is not one. */
export function issuePageOf(body: Record<string, unknown>): Page<IssueRow> & { total: number } | undefined {
  if (!Array.isArray(body.issues)) return undefined
  const next = cursor(body.next)
  return { rows: issueRows(body.issues), total: count(body.total), ...(next ? { next } : {}) }
}

export interface Question { id: string; text: string; open: boolean; detail?: string; options: string[]; answer?: string; byName?: string; resolvedByName?: string }
export interface Deliverable { id: string; text: string; state: 'planned' | 'delivered' | 'approved' | 'returned' | 'parked'; description?: string; passlist: Check[]; note?: string; round: number }
export interface Check { id: string; text: string; passed: boolean }
export interface Step { id: string; text: string; state: 'planned' | 'doing' | 'blocked' | 'done' | 'parked' }
export interface IssueDoc {
  summary: IssueRow; description: string; cut: boolean; rev: number
  questions: Question[]; deliverables: Deliverable[]; plan: Step[]; yours: { id: string; text: string; done: boolean }[]
  attachments: { name: string; size: number }[]
}

/** `issues.read`: the document; undefined when the body is not one (the summary is what makes it one). */
export function issueDocOf(body: Record<string, unknown>): IssueDoc | undefined {
  const summary = issueRowOf(body.summary)
  if (!summary) return undefined
  const items = <T>(v: unknown, f: (x: Record<string, unknown>, i: string) => T): T[] =>
    arr(v).flatMap((x) => { const r = rec(x); const i = id(r.id); return i ? [f(r, i)] : [] })
  return {
    summary, description: str(body.description, TEXT_MAX), cut: body.cut === true, rev: count(body.rev),
    questions: items(body.questions, (q, i) => {
      const out: Question = { id: i, text: str(q.text, 4000), open: q.state !== 'resolved', options: arr(q.options, 32).map((o) => str(o, LINE)).filter(Boolean) }
      const detail = opt(q.detail, 4000); if (detail) out.detail = detail
      const answer = opt(q.answer, 4000); if (answer) out.answer = answer
      const by = opt(q.byName, 64); if (by) out.byName = by
      const rb = opt(q.resolvedByName, 64); if (rb) out.resolvedByName = rb
      return out
    }),
    deliverables: items(body.deliverables, (d, i) => {
      const out: Deliverable = { id: i, text: str(d.text, 4000), state: oneOf(d.state, ['planned', 'delivered', 'approved', 'returned', 'parked'] as const) ?? 'planned', round: count(d.round) || 1,
        passlist: items(d.passlist, (c, ci) => ({ id: ci, text: str(c.text, 4000), passed: c.passed === true })) }
      // A server of before the passlist sends `how` instead: shown as the description.
      const description = opt(d.description, 4000) ?? opt(d.how, 4000); if (description) out.description = description
      const note = opt(d.note, 4000); if (note) out.note = note
      return out
    }),
    plan: items(body.plan, (p, i) => ({ id: i, text: str(p.text, 4000), state: oneOf(p.state, ['planned', 'doing', 'blocked', 'done', 'parked'] as const) ?? 'planned' })),
    yours: items(body.yours, (y, i) => ({ id: i, text: str(y.text, 4000), done: y.done === true })),
    attachments: arr(body.attachments).map(rec).map((f) => ({ name: str(f.name, 200), size: count(f.size) })).filter((f) => f.name !== ''),
  }
}

export interface ActivityLine { n: number; at?: string; byName?: string; text: string; act?: string }
/** `issues.activity` and `efforts.activity`: the lines, newest first; an issue's line says its act, an effort's line its change. */
export function activityOf(body: Record<string, unknown>): ActivityLine[] | undefined {
  if (!Array.isArray(body.entries)) return undefined
  return arr(body.entries, 200).map(rec).flatMap((e): ActivityLine[] => {
    const n = typeof e.n === 'number' && Number.isInteger(e.n) && e.n > 0 ? e.n : undefined
    if (n === undefined) return []
    let text = str(e.text, 4000)
    // An effort's change says which field went from what to what.
    if (e.kind === 'change' && typeof e.field === 'string') text = [text, `${FIELD_NAMES[e.field] ?? e.field}: ${str(e.from, LINE) || '—'} → ${str(e.to, LINE) || '—'}`].filter(Boolean).join(' · ')
    const out: ActivityLine = { n, text }
    const at = opt(e.at, 40); if (at) out.at = at
    const by = opt(e.byName, 64); if (by) out.byName = by
    const act = typeof e.act === 'string' && /^[\w.-]{1,40}$/.test(e.act) ? e.act : undefined; if (act) out.act = act
    return [out]
  })
}
const FIELD_NAMES: Readonly<Record<string, string>> = { status: 'situação', title: 'título', now: 'agora', next: 'próximo', owner: 'dono', desk: 'mesa', labels: 'rótulos' }

// ---------------------------------------------------------------- boards

export interface BoardRow { id: string; name: string; rev: number }
/** `boards.list`: the boards; undefined when the body is not a list. */
export function boardsOf(body: Record<string, unknown>): Page<BoardRow> & { broken: number } | undefined {
  if (!Array.isArray(body.boards)) return undefined
  return { rows: arr(body.boards, 200).map(boardOf).filter((b): b is BoardRow => b !== undefined), broken: count(body.broken) }
}
export function boardOf(v: unknown): BoardRow | undefined {
  const b = rec(v)
  const i = id(b.id)
  return i ? { id: i, name: str(b.name, 120) || i, rev: count(b.rev) } : undefined
}

export interface StagePage { stage: Stage; rows: IssueRow[]; total: number; next?: string }
const stagePage = (stage: Stage, rows: IssueRow[], total: number, after: unknown): StagePage => {
  const next = cursor(after)
  return { stage, rows, total, ...(next ? { next } : {}) }
}
/**
 * `boards.issues`: the first page of each stage, in the stages' order; undefined when the body is not one. A doing page with
 * `impeded` holds two: it is split by the rows' stage, each with its total and cursor. The doing one stays even when empty,
 * since the answer does not tell a board that shows only the impeded from one with nothing in doing.
 */
export function boardIssuesOf(body: Record<string, unknown>): StagePage[] | undefined {
  if (!Array.isArray(body.stages)) return undefined
  const pages = arr(body.stages, ISSUE_STAGES.length).map(rec).flatMap((p): StagePage[] => {
    const stage = oneOf(p.stage, ISSUE_STAGES)
    if (!stage) return []
    const rows = issueRows(p.issues)
    if (stage !== 'doing' || !isRec(p.impeded)) return [stagePage(stage, rows, count(p.total), p.next)]
    const held = p.impeded
    return [
      stagePage('impeded', rows.filter((r) => r.stage === 'impeded'), count(held.total), held.next),
      stagePage('doing', rows.filter((r) => r.stage !== 'impeded'), Math.max(0, count(p.total) - count(held.total)), p.next),
    ]
  })
  return pages.sort((a, b) => ISSUE_STAGES.indexOf(a.stage) - ISSUE_STAGES.indexOf(b.stage))
}
/** `boards.more`: the next page of one stage. */
export function boardMoreOf(body: Record<string, unknown>): Page<IssueRow> | undefined {
  if (!Array.isArray(body.issues)) return undefined
  const next = cursor(body.next)
  return { rows: issueRows(body.issues), ...(next ? { next } : {}) }
}

/** A page more of a stage joins the rows held, each issue once (a card that moved meanwhile is not drawn twice). */
export function joinPage(held: readonly IssueRow[], more: readonly IssueRow[]): IssueRow[] {
  const seen = new Set(held.map((r) => r.id))
  return [...held, ...more.filter((r) => !seen.has(r.id))]
}

export type CardAct = 'open' | 'close' | 'reopen' | 'tags' | 'answer' | 'approve' | 'return'
/** What a card offers: open its issue always; the rest only with `items:write`, each where the issue's stage lets it. */
export function cardActsOf(row: IssueRow, canWrite: boolean): CardAct[] {
  if (!canWrite) return ['open']
  if (row.stage === 'closed') return ['open', 'reopen', 'tags']
  const out: CardAct[] = ['open']
  if (row.questions > 0) out.push('answer')
  if (row.delivered > 0) out.push('approve', 'return')
  out.push('close', 'tags')
  return out
}

// ---------------------------------------------------------------- efforts

export const EFFORT_STATUSES = ['queued', 'doing', 'stalled', 'review', 'done'] as const
export type EffortStatus = (typeof EFFORT_STATUSES)[number]
export interface EffortRow {
  id: string; title: string; status: EffortStatus; labels: string[]; openDecisions: number
  ownerName?: string; deskName?: string; now?: string; next?: string; question?: string; updated?: string
}
export function effortRowOf(v: unknown): EffortRow | undefined {
  const e = rec(v)
  const i = id(e.id)
  const status = oneOf(e.status, EFFORT_STATUSES)
  if (!i || !status) return undefined
  const out: EffortRow = { id: i, title: str(e.title, LINE) || i, status, labels: arr(e.labels, 40).map((l) => str(l, 64)).filter(Boolean), openDecisions: count(e.openDecisions) }
  const more: Partial<EffortRow> = { ownerName: opt(e.ownerName, 64), deskName: opt(e.deskName, 64), now: opt(e.now, LINE), next: opt(e.next, LINE), question: opt(rec(e.question).text, LINE), updated: opt(e.updated, 40) }
  for (const [k, x] of Object.entries(more)) if (x !== undefined) (out as unknown as Record<string, unknown>)[k] = x
  return out
}
/** `efforts.list`: a page; undefined when the body is not one. */
export function effortPageOf(body: Record<string, unknown>): Page<EffortRow> | undefined {
  if (!Array.isArray(body.efforts)) return undefined
  const next = cursor(body.next)
  return { rows: arr(body.efforts, 200).map(effortRowOf).filter((e): e is EffortRow => e !== undefined), ...(next ? { next } : {}) }
}

export interface Decision { id: string; question: string; options: string[]; rev: number; open: boolean; askedByName?: string; answer?: string; answeredByName?: string }
export function decisionOf(v: unknown): Decision | undefined {
  const d = rec(v)
  const i = id(d.id)
  if (!i) return undefined
  const options = arr(d.options, 32).map((o) => str(o, LINE))
  const choice = typeof d.choice === 'number' && Number.isInteger(d.choice) ? options[d.choice] : undefined
  const answer = opt(d.answer, 4000) ?? choice
  const out: Decision = { id: i, question: str(d.question, 4000), options, rev: count(d.rev), open: typeof d.answeredAt !== 'string' && answer === undefined }
  const asked = opt(d.askedByName, 64); if (asked) out.askedByName = asked
  if (answer) out.answer = answer
  const by = opt(d.answeredByName, 64); if (by) out.answeredByName = by
  return out
}
export interface CheckItem { id: string; text: string; state: 'queued' | 'doing' | 'done'; depth: number }
export interface EffortDoc { effort: EffortRow & { request?: string }; body: string; cut: boolean; decisions: Decision[]; checklist: { agent: CheckItem[]; user: CheckItem[] }; attachments: string[] }
/** `efforts.read`: the effort, flattened for the screen (the checklist with its depth); undefined when the body is not one. */
export function effortDocOf(body: Record<string, unknown>): EffortDoc | undefined {
  const e = effortRowOf(body.effort)
  if (!e) return undefined
  const flat = (v: unknown, depth: number, out: CheckItem[]): CheckItem[] => {
    for (const c of arr(v).map(rec)) {
      const i = id(c.id)
      if (!i) continue
      out.push({ id: i, text: str(c.text, LINE), state: oneOf(c.state, ['queued', 'doing', 'done'] as const) ?? 'queued', depth })
      if (depth < 4) flat(c.items, depth + 1, out)
    }
    return out
  }
  const cl = rec(body.checklist)
  const request = opt(rec(body.effort).request, 4000)
  return {
    effort: request ? { ...e, request } : e, body: str(body.body, TEXT_MAX), cut: body.cut === true,
    decisions: arr(body.decisions).map(decisionOf).filter((d): d is Decision => d !== undefined),
    checklist: { agent: flat(cl.agent, 0, []), user: flat(cl.user, 0, []) },
    attachments: arr(body.attachments).map((f) => str(rec(f).name, 200)).filter(Boolean),
  }
}

// ---------------------------------------------------------------- the issues' list: its filters

export type IssueFilter = 'open' | 'with-you' | 'closed'
export const ISSUE_FILTERS: readonly { id: IssueFilter; label: string }[] = [
  { id: 'open', label: 'Abertas' }, { id: 'with-you', label: 'Com você' }, { id: 'closed', label: 'Fechadas' },
]
/** The body of `issues.list` for a filter (open: what the extension lists by default, every stage but closed). */
export function issueListBody(f: IssueFilter, limit: number, after?: string): Record<string, unknown> {
  const base: Record<string, unknown> = f === 'with-you' ? { withYou: true } : f === 'closed' ? { stage: ['closed'] } : {}
  return { ...base, limit, ...(after ? { cursor: after } : {}) }
}

// ---------------------------------------------------------------- the words

export const STAGE_NAMES: Readonly<Record<Stage, string>> = { planning: 'Planejando', impeded: 'Impedida', doing: 'Fazendo', presenting: 'Apresentando', closed: 'Fechada' }
export const STATUS_NAMES: Readonly<Record<EffortStatus, string>> = { queued: 'Na fila', doing: 'Em andamento', stalled: 'Parada', review: 'Em revisão', done: 'Concluída' }
export const DELIVERABLE_NAMES: Readonly<Record<Deliverable['state'], string>> = { planned: 'prevista', delivered: 'entregue, espera você', approved: 'aprovada', returned: 'devolvida', parked: 'deixada de lado' }
export const STEP_NAMES: Readonly<Record<Step['state'], string>> = { planned: 'a fazer', doing: 'fazendo', blocked: 'impedido', done: 'feito', parked: 'deixado de lado' }

export const ITEMS_TEXT = {
  back: 'Itens',
  loading: 'lendo…',
  more: 'Carregar mais',
  noIssues: 'Nenhuma issue aqui.',
  noBoards: 'Nenhum quadro ainda. Os quadros se fazem no tether do computador.',
  noEfforts: 'Nenhuma frente aqui.',
  readOnly: 'Só leitura: este aparelho não tem permissão para mudar itens. Libere em Aparelhos, no tether do computador.',
  description: 'Descrição',
  questions: 'Perguntas',
  deliverables: 'Entregas',
  plan: 'Plano',
  yours: 'Com você',
  activity: 'Atividade',
  older: 'Ver mais antigas',
  noActivity: 'Nada registrado ainda.',
  noDescription: 'Sem descrição.',
  cut: 'O texto continua no tether do computador.',
  answer: 'Responder',
  answerBox: 'Sua resposta',
  answered: (by: string | undefined) => (by ? `Respondida por ${by}` : 'Respondida'),
  approve: 'Aprovar',
  return: 'Devolver',
  returnNote: 'O que falta (opcional)',
  close: 'Fechar',
  reopen: 'Reabrir',
  edit: 'Editar',
  save: 'Salvar',
  cancel: 'Cancelar',
  title: 'Título',
  tags: 'Etiquetas (separadas por vírgula)',
  tagsAct: 'Etiquetas',
  open: 'Abrir issue',
  saved: 'Feito.',
  nothingChanged: 'Nada mudou.',
  emptyTitle: 'O título não pode ficar vazio nem ter mais de uma linha.',
  decisions: 'Decisões',
  checklist: 'Checklist',
  agentList: 'Do agente',
  userList: 'Suas',
  body: 'Frente',
  request: 'Pedido',
  owner: 'Dono',
  to: 'Para',
  desk: 'Mesa',
  channel: 'Canal',
  used: 'Em uso',
  now: 'Agora',
  next: 'Próximo',
  updated: 'Atualizada',
  stage: 'Estágio',
  status: 'Situação',
  attachments: 'Anexos',
  noCards: 'vazio',
  gone: 'Não existe mais no tether.',
} as const

const two = (n: number): string => String(n).padStart(2, '0')
/** "14/12 às 09:30" in this device's clock; empty for an odd date. */
export function shortWhen(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} às ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The second line of an issue's row: its number, its stage, what waits for the person. */
export function issueSub(r: IssueRow): string {
  const parts = [issueNo(r.number), STAGE_NAMES[r.stage]]
  if (r.withYou > 0) parts.push(r.withYou === 1 ? '1 com você' : `${r.withYou} com você`)
  else if (r.now) parts.push(r.now)
  return parts.join(' · ')
}
/** The second line of an effort's row. */
export function effortSub(e: EffortRow): string {
  const parts: string[] = [STATUS_NAMES[e.status]]
  if (e.openDecisions > 0) parts.push(e.openDecisions === 1 ? '1 decisão espera você' : `${e.openDecisions} decisões esperam você`)
  else if (e.now) parts.push(e.now)
  return parts.join(' · ')
}

// ---------------------------------------------------------------- an edit

/** The tags as typed: split by commas, trimmed, each once; undefined when one is too long or the count passes the ceiling. */
export function tagsOf(text: string): string[] | undefined {
  const out: string[] = []
  for (const raw of text.split(',')) {
    const t = raw.trim()
    if (t === '' || out.includes(t)) continue
    if (t.length > 64 || /[\u0000-\u001f\u007f]/.test(t)) return undefined
    out.push(t)
  }
  return out.length <= 40 ? out : undefined
}

/** The body of `issues.set` from what the form holds: only what changed; `nothing` when nothing did; `bad` for a title or tags the house refuses. */
export function issueEditOf(doc: { summary: { id: string; title: string; tags: readonly string[] }; description: string }, form: { title: string; description: string; tags: string }): Record<string, unknown> | 'nothing' | 'bad-title' | 'bad-tags' {
  const out: Record<string, unknown> = {}
  const title = form.title.trim()
  if (title !== doc.summary.title) {
    if (title === '' || title.length > 400 || /[\u0000-\u001f\u007f]/.test(title)) return 'bad-title'
    out.title = title
  }
  if (form.description !== doc.description) out.description = form.description
  const tags = tagsOf(form.tags)
  if (!tags) return 'bad-tags'
  if (tags.join('\u0000') !== doc.summary.tags.join('\u0000')) out.tags = tags
  return Object.keys(out).length === 0 ? 'nothing' : { issue: doc.summary.id, ...out }
}

/** What the person may do on an issue now. Nothing without `items:write`. */
export function issueActsOf(doc: IssueDoc, canWrite: boolean): { edit: boolean; close: boolean; reopen: boolean; answer: string[]; decide: string[] } {
  if (!canWrite) return { edit: false, close: false, reopen: false, answer: [], decide: [] }
  const closed = doc.summary.stage === 'closed'
  return {
    edit: true, close: !closed, reopen: closed,
    answer: closed ? [] : doc.questions.filter((q) => q.open).map((q) => q.id),
    decide: closed ? [] : doc.deliverables.filter((d) => d.state === 'delivered').map((d) => d.id),
  }
}

// ---------------------------------------------------------------- the house's refusals

/** The statuses of the wire (src/remote/content.ts RES_STATUS), repeated here so the rules stay without imports. */
const S = { ok: 0, badRequest: 1, unknownOp: 2, noScope: 3, locked: 4, presenceRequired: 5, notFound: 6, limit: 7, noApp: 8, failed: 9 } as const

const CODE_WORDS: Readonly<Record<string, string>> = {
  conflict: 'mudou no tether enquanto você mexia; leia de novo e refaça',
  'too-large': 'grande demais para ir de longe; faça isso no tether do computador',
  'decision-changed': 'a pergunta mudou no tether; leia de novo antes de responder',
  'already-answered': 'já foi respondida',
  settled: 'já foi decidida',
  moving: 'as issues estão sendo levadas para a pasta que viaja entre as máquinas; volte daqui a pouco',
  'secret-text': 'parece haver um segredo no texto e nada foi gravado; tire o segredo do texto e repita',
  'not-answered': 'ainda não foi respondida',
  'bad-state': 'não dá para fazer isso no estado em que ela está agora',
  'bad-answer': 'essa resposta não serve para a pergunta',
  'empty-text': 'escreva algo antes',
  'long-text': 'o texto é longo demais',
  'not-to': 'isso não é com você',
  'extension-off': 'a extensão está desligada no tether do computador',
  timeout: 'o tether demorou demais para responder',
  busy: 'o tether está ocupado; tente de novo em instantes',
  'read-only': 'só leitura',
}

/** A refusal (or a failure) of a read or an act, in words; `-1` is the session gone. */
export function refusalOf(status: number, body: Record<string, unknown>): string {
  const code = typeof body.error === 'string' ? body.error : ''
  switch (status) {
    case -1: return 'sem conexão com a máquina agora'
    case S.noScope: return 'este aparelho não tem permissão para isso'
    case S.locked: return 'o aparelho está trancado'
    case S.presenceRequired: return 'proteja este aparelho com a biometria para mudar itens'
    case S.notFound: return 'não existe mais no tether'
    case S.limit: return code === 'busy' ? CODE_WORDS.busy! : 'muitos pedidos seguidos; espere um instante'
    case S.badRequest: return 'o tether recusou o pedido'
    default: return CODE_WORDS[code] ?? (code === 'refused' ? 'o tether recusou' : 'o tether não respondeu')
  }
}
