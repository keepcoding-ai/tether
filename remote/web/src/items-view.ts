// The pocket app's three item screens (tether de bolso, M5 5b1), each over the portal's `items` lines:
//   an issue   `issues.read` + `issues.activity`: title, stage, fields, the questions, the deliveries, the plan, the
//              description (markdown, the channels' renderer the Direto uses), the activity; the acts of `items:write`:
//              answer (`issues.resolve`), approve, return, close, reopen, and an edit of title, description and tags (`issues.set`);
//   a board    `boards.read` + `boards.issues` (`boards.more` per stage): the columns by stage and their cards; a card opens
//              its acts (`boards.act`: close, reopen, answer, approve, return, tags) and its issue;
//   an effort  `efforts.read` + `efforts.activity`: its fields, the decisions it waits for (`efforts.answer`), the
//              checklist, its body, the activity.
// Each screen exists only while it is open. It reads when mounted and again when `items.changed` touches it (one reading in
// flight; a change meanwhile asks once more). An act is the person's gesture: it goes with an actId (OP table, gesture
// true), and the house's refusal comes back as words at the top of the screen, never as a crash. Without `items:write` the
// acts are not drawn and the screen says it only reads. A part of a screen is rebuilt only when what it says changed, so
// a change elsewhere does not take the text being typed. Nothing is kept on the device.
import { opByName, randomBytes, RES_STATUS, type Bytes } from '../../../src/remote/index.ts'
import { markdownNodes } from '../../../extensions/channels/renderer/speech-markdown.ts'
import {
  activityOf, boardIssuesOf, boardMoreOf, boardOf, cardActsOf, DELIVERABLE_NAMES, effortDocOf, issueActsOf, issueDocOf, issueEditOf, issueNo,
  ITEMS_TEXT as T, joinPage, refusalOf, shortWhen, STAGE_NAMES, STATUS_NAMES, STEP_NAMES, tagsOf, touches,
  type ActivityLine, type BoardRow, type CardAct, type EffortDoc, type IssueDoc, type IssueRow, type ItemChanged, type StagePage, type ThingKind,
  type Deliverable,
} from './items-rules.ts'
import type { Reply } from './live.ts'
import { el } from './ui-lite.ts'

export interface ItemsSession { request(op: number, body: Record<string, unknown>, o?: { actId?: Bytes }): Promise<Reply> }

export interface ThingDeps {
  session: ItemsSession
  /** The device holds `items:write` (and a presence credential): the acts are drawn. */
  canWrite(): boolean
  /** A request answered "trancado": the session asks for presence. */
  onLocked(): void
  /** A board's card opens its issue. */
  openIssue(id: string): void
  /** The device holds `manage:procs`: a process's acts are drawn (5b2). */
  canManageProcs?(): boolean
  /** A process's act, through the manager (its actId kept until the answer, resent on a fall). */
  procAct?(name: 'procs.start' | 'procs.stop' | 'procs.restart', body: Record<string, unknown>): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; code: string }>
  /** The head's words (title, second line) changed. */
  named(): void
}

export interface ThingScreen {
  readonly kind: ThingKind
  readonly id: string
  /** What the shell's head says of it. */
  title(): string
  sub(): string
  /** A thin notice of the house; it reads again when it touches what is open. */
  changed(c: ItemChanged): void
  /** What the device may do changed (its scopes). */
  caps(): void
  /** What a test reads: how many readings and acts, by line. */
  probe(): { reads: number; acts: Record<string, number> }
  dispose(): void
}

const code = (name: string): number => opByName(name as never)!.code
const ACTIVITY_PAGE = 20
const OK_MS = 4_000

// ---------------------------------------------------------------- the parts every screen shares

export interface Base {
  root: HTMLElement
  /** One request; a refusal shows its words and gives undefined. */
  read(name: string, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined>
  /** An act (with an actId): the body, or undefined with the refusal's words shown. */
  act(name: string, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined>
  /** Reading again, one in flight. */
  reload(): void
  /** Whether an act is going: a second tap waits. */
  busy(): boolean
  note(text: string, kind?: 'err' | 'ok'): void
  /** A part of the screen: rebuilt only when `said` differs from what it said. */
  part(slot: HTMLElement, said: string, build: () => Node[]): void
  disposed(): boolean
  counts: { reads: number; acts: Record<string, number> }
  /** The body of the last refusal (a screen that reacts to a code, as a note's conflict). */
  refused(): Record<string, unknown> | undefined
  dispose(): void
}

export interface BaseOptions {
  /** A refusal in this screen's words (else items-rules.ts refusalOf). */
  words?(status: number, body: Record<string, unknown>): string
  /** The read-only line: its words, and whether it shows now (a preview has none: it only reads). */
  readOnly?: { text: string; shows(): boolean } | false
}

export function base(place: HTMLElement, d: ThingDeps, cls: string, load: () => Promise<void>, o: BaseOptions = {}): Base {
  const root = el('div', `it ${cls}`)
  const status = el('p', 'it-note')
  status.setAttribute('role', 'status')
  status.hidden = true
  const ro = el('p', 'it-ro', o.readOnly ? o.readOnly.text : T.readOnly)
  ro.hidden = o.readOnly === false ? true : o.readOnly ? !o.readOnly.shows() : d.canWrite()
  const words = o.words ?? refusalOf
  let lastRefusal: Record<string, unknown> | undefined
  root.append(status, ro)
  place.replaceChildren(root)
  let gone = false
  let reading = false
  let again = false
  let acting = false
  const counts = { reads: 0, acts: {} as Record<string, number> }

  /** "Feito." leaves after a while; a refusal stays until the next gesture says something else. */
  let okTimer: ReturnType<typeof setTimeout> | undefined
  const note = (text: string, kind: 'err' | 'ok' = 'err'): void => {
    if (okTimer) { clearTimeout(okTimer); okTimer = undefined }
    if (status.textContent !== text) status.textContent = text
    status.dataset.kind = kind
    status.hidden = text === ''
    if (kind === 'ok' && text) okTimer = setTimeout(() => { okTimer = undefined; status.hidden = true }, OK_MS)
  }

  const reload = async (): Promise<void> => {
    if (reading) { again = true; return }
    reading = true
    try { do { again = false; await load() } while (again && !gone) } finally { reading = false }
  }

  return {
    root, note, counts,
    refused: () => lastRefusal,
    disposed: () => gone,
    busy: () => acting,
    read: async (name, body) => {
      counts.reads++
      const r = await d.session.request(code(name), body)
      if (gone) return undefined
      if (r.status === RES_STATUS.ok) { lastRefusal = undefined; return r.body }
      if (r.status === RES_STATUS.locked) d.onLocked()
      lastRefusal = r.body
      note(words(r.status, r.body))
      return undefined
    },
    act: async (name, body) => {
      if (acting) return undefined
      acting = true
      root.setAttribute('aria-busy', 'true')
      counts.acts[name] = (counts.acts[name] ?? 0) + 1
      try {
        const r = await d.session.request(code(name), body, { actId: randomBytes(16) })
        if (gone) return undefined
        if (r.status === RES_STATUS.ok) { lastRefusal = undefined; note(T.saved, 'ok'); return r.body }
        if (r.status === RES_STATUS.locked) d.onLocked()
        lastRefusal = r.body
        note(words(r.status, r.body))
        return undefined
      } finally { acting = false; root.removeAttribute('aria-busy') }
    },
    reload: () => { if (!gone) void reload() },
    part: (slot, said, build) => {
      if (slot.dataset.said === said) return
      slot.dataset.said = said
      slot.replaceChildren(...build())
    },
    dispose: () => { gone = true; if (okTimer) clearTimeout(okTimer); root.remove() },
  }
}

export const slot = (cls: string): HTMLElement => el('section', `it-sec ${cls}`)

export function button(label: string, cls: string, run: () => void): HTMLButtonElement {
  const b = el('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', run)
  return b
}

/** A text box that keeps what was typed in `drafts` under `key` (a rebuilt part gives it back). */
function box(drafts: Map<string, string>, key: string, placeholder: string, rows = 2): HTMLTextAreaElement {
  const t = el('textarea', 'it-box')
  t.rows = rows
  t.placeholder = placeholder
  t.value = drafts.get(key) ?? ''
  t.dataset.key = key
  t.addEventListener('input', () => { if (t.value) drafts.set(key, t.value); else drafts.delete(key) })
  return t
}

/** Markdown as the Direto draws it: the channels' renderer, text nodes only; a link of the web opens in another tab. */
export function markdown(text: string): HTMLElement {
  const m = el('div', 'it-md md')
  m.append(markdownNodes(text, {
    leaf: (t, parent) => { parent.append(t) },
    link: href => {
      if (!/^https?:\/\//i.test(href)) return undefined
      const a = el('a', 'bl-link')
      a.href = href
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      return a
    },
  }))
  return m
}

export const heading = (text: string): HTMLElement => el('h2', 'it-h', text)
export const chip = (text: string, cls = ''): HTMLElement => el('span', `it-chip ${cls}`.trim(), text)

export function fields(rows: readonly [string, string | undefined][]): HTMLElement {
  const dl = el('dl', 'it-fields')
  for (const [k, v] of rows) if (v) dl.append(el('dt', '', k), el('dd', '', v))
  return dl
}

function activityPart(lines: readonly ActivityLine[], more: boolean, onMore: () => void): Node[] {
  const out: Node[] = [heading(T.activity)]
  if (lines.length === 0) { out.push(el('p', 'it-dim', T.noActivity)); return out }
  const ul = el('ul', 'it-act')
  for (const l of lines) {
    const li = el('li', '')
    const meta = [l.byName, shortWhen(l.at)].filter(Boolean).join(' · ')
    if (meta) li.append(el('span', 'it-dim', meta))
    li.append(el('span', '', l.text || l.act || ''))
    ul.append(li)
  }
  out.push(ul)
  if (more) out.push(button(T.older, 'it-btn it-more', onMore))
  return out
}

// ---------------------------------------------------------------- an issue

/** The checks of a deliverable, one per line, only to read: passed, still to pass, or (delivered without a mark: of before them) a dot. */
function passlist(d: Deliverable): HTMLElement {
  const delivered = d.state === 'delivered' || d.state === 'approved'
  const ul = el('ul', 'it-pass')
  for (const c of d.passlist) {
    const li = el('li', c.passed ? 'ok' : delivered ? 'dot' : 'todo')
    const mark = el('span', 'it-mk')
    mark.setAttribute('role', 'img')
    mark.setAttribute('aria-label', c.passed ? 'passada' : delivered ? 'sem marca' : 'por passar')
    li.append(mark, el('span', '', c.text))
    ul.append(li)
  }
  return ul
}

export function mountIssue(place: HTMLElement, issueId: string, d: ThingDeps): ThingScreen {
  let doc: IssueDoc | undefined
  let lines: ActivityLine[] = []
  let olderLeft = false
  let editing = false
  const drafts = new Map<string, string>()

  const load = async (): Promise<void> => {
    const [r, a] = await Promise.all([b.read('issues.read', { issue: issueId }), b.read('issues.activity', { issue: issueId, limit: ACTIVITY_PAGE })])
    if (b.disposed()) return
    const next = r ? issueDocOf(r) : undefined
    if (next) doc = next
    const got = a ? activityOf(a) : undefined
    if (got) { lines = got; olderLeft = got.length >= ACTIVITY_PAGE }
    paint()
    d.named()
  }
  const b = base(place, d, 'it-issue', load)

  const head = slot('it-headp')
  const acts = slot('it-actsp')
  const form = el('form', 'it-form')
  form.hidden = true
  const facts = slot('it-factsp')
  const questions = slot('it-qs')
  const deliveries = slot('it-ds')
  const plan = slot('it-plan')
  const desc = slot('it-desc')
  const activity = slot('it-activity')
  b.root.append(head, acts, form, facts, questions, deliveries, plan, desc, activity)

  // The edit: a form that stays as typed while the issue changes around it.
  const fTitle = el('input', 'it-in')
  fTitle.type = 'text'
  fTitle.maxLength = 400
  fTitle.setAttribute('aria-label', T.title)
  const fDesc = el('textarea', 'it-box it-desc-in')
  fDesc.rows = 8
  fDesc.setAttribute('aria-label', T.description)
  const fTags = el('input', 'it-in')
  fTags.type = 'text'
  fTags.setAttribute('aria-label', T.tags)
  const label = (text: string, field: HTMLElement): HTMLElement => { const l = el('label', 'it-lab'); l.append(el('span', '', text), field); return l }
  const saveBtn = el('button', 'bl-btn it-save', T.save)
  saveBtn.type = 'submit'
  const row = el('div', 'it-row')
  row.append(saveBtn, button(T.cancel, 'it-btn it-cancel', () => { editing = false; form.hidden = true; paint() }))
  form.append(label(T.title, fTitle), label(T.description, fDesc), label(T.tags, fTags), row)
  form.addEventListener('submit', ev => {
    ev.preventDefault()
    if (!doc || b.busy()) return
    const body = issueEditOf(doc, { title: fTitle.value, description: fDesc.value, tags: fTags.value })
    if (body === 'nothing') { b.note(T.nothingChanged, 'ok'); editing = false; form.hidden = true; paint(); return }
    if (body === 'bad-title') { b.note(T.emptyTitle); return }
    if (body === 'bad-tags') { b.note('Etiquetas: até 40, cada uma com até 64 letras.'); return }
    void b.act('issues.set', body).then(r => { if (r) { editing = false; form.hidden = true; b.reload() } })
  })
  const openEdit = (): void => {
    if (!doc) return
    fTitle.value = doc.summary.title
    fDesc.value = doc.description
    fTags.value = doc.summary.tags.join(', ')
    editing = true
    form.hidden = false
    paint()
    fTitle.focus()
  }

  const run = (name: string, body: Record<string, unknown>, clear?: string[]): void => {
    if (b.busy()) return
    void b.act(name, body).then(r => { if (r) { for (const k of clear ?? []) drafts.delete(k); b.reload() } })
  }

  const paint = (): void => {
    if (!doc) return
    const s = doc.summary
    const w = d.canWrite()
    const can = issueActsOf(doc, w)
    b.part(head, JSON.stringify([s.title, s.stage, s.tags, s.number, s.paused]), () => {
      const chips = el('div', 'it-chips')
      chips.append(chip(STAGE_NAMES[s.stage], `st-${s.stage}`), ...s.tags.map(t => chip(t, 'tag')))
      if (s.paused) chips.append(chip(s.paused === 'hibernated' ? 'hibernada' : 'suspensa'))
      return [el('h1', 'it-title', s.title), chips]
    })
    b.part(acts, JSON.stringify([can.edit && !editing, can.close, can.reopen]), () => {
      const out: Node[] = []
      if (can.edit && !editing) out.push(button(T.edit, 'it-btn it-edit', openEdit))
      if (can.close) out.push(button(T.close, 'it-btn it-close', () => run('issues.close', { issue: issueId })))
      if (can.reopen) out.push(button(T.reopen, 'it-btn it-reopen', () => run('issues.reopen', { issue: issueId })))
      if (out.length === 0) return []
      const r = el('div', 'it-row')
      r.append(...out)
      return [r]
    })
    b.part(facts, JSON.stringify([s.ownerName, s.toName, s.channelAway, s.deskAway, s.usedAway, s.now, s.updated, s.outcome, doc.attachments]), () => [fields([
      [T.owner, s.ownerName], [T.to, s.toName], [T.channel, s.channelAway], [T.desk, s.deskAway], [T.used, s.usedAway], [T.now, s.now ?? s.outcome], [T.updated, shortWhen(s.updated)],
      [T.attachments, doc!.attachments.map(a => a.name).join(', ') || undefined],
    ])])
    b.part(questions, JSON.stringify([doc.questions, can.answer]), () => {
      if (doc!.questions.length === 0) return []
      const out: Node[] = [heading(T.questions)]
      for (const q of doc!.questions) {
        const card = el('div', `it-q${q.open ? ' open' : ''}`)
        card.dataset.item = q.id
        card.append(el('p', 'it-qt', q.text))
        if (q.detail) card.append(el('p', 'it-dim', q.detail))
        if (!q.open) card.append(el('p', 'it-ans', `${T.answered(q.resolvedByName)}: ${q.answer ?? ''}`))
        else if (can.answer.includes(q.id)) {
          if (q.options.length > 0) {
            const opts = el('div', 'it-row it-opts')
            for (const o of q.options) opts.append(button(o, 'it-btn it-opt', () => run('issues.resolve', { issue: issueId, item: q.id, answer: o }, [`q:${q.id}`])))
            card.append(opts)
          }
          const t = box(drafts, `q:${q.id}`, T.answerBox)
          card.append(t, button(T.answer, 'bl-btn it-answer', () => {
            if (t.value.trim() === '') { b.note('Escreva a resposta antes.'); return }
            run('issues.resolve', { issue: issueId, item: q.id, answer: t.value }, [`q:${q.id}`])
          }))
        }
        out.push(card)
      }
      return out
    })
    b.part(deliveries, JSON.stringify([doc.deliverables, can.decide]), () => {
      if (doc!.deliverables.length === 0) return []
      const out: Node[] = [heading(T.deliverables)]
      for (const x of doc!.deliverables) {
        const card = el('div', `it-d st-${x.state}`)
        card.dataset.item = x.id
        card.append(el('p', 'it-qt', x.text), el('p', 'it-dim', DELIVERABLE_NAMES[x.state]))
        if (x.description) card.append(el('p', 'it-dim it-desc', x.description))
        if (x.passlist.length > 0) card.append(passlist(x))
        if (x.note) card.append(el('p', 'it-dim', x.note))
        if (can.decide.includes(x.id)) {
          const t = box(drafts, `d:${x.id}`, T.returnNote, 1)
          const r = el('div', 'it-row')
          r.append(
            button(T.approve, 'bl-btn it-approve', () => run('issues.approve', { issue: issueId, items: [x.id] }, [`d:${x.id}`])),
            button(T.return, 'it-btn it-return', () => run('issues.return', { issue: issueId, item: x.id, ...(t.value.trim() ? { note: t.value } : {}) }, [`d:${x.id}`])),
          )
          card.append(t, r)
        }
        out.push(card)
      }
      return out
    })
    b.part(plan, JSON.stringify([doc.plan, doc.yours]), () => {
      const out: Node[] = []
      if (doc!.yours.length > 0) {
        out.push(heading(T.yours))
        const ul = el('ul', 'it-list')
        for (const y of doc!.yours) ul.append(el('li', y.done ? 'done' : '', y.text))
        out.push(ul)
      }
      if (doc!.plan.length > 0) {
        out.push(heading(T.plan))
        const ul = el('ul', 'it-list')
        for (const p of doc!.plan) { const li = el('li', `st-${p.state}`); li.append(el('span', '', p.text), el('span', 'it-dim', ` · ${STEP_NAMES[p.state]}`)); ul.append(li) }
        out.push(ul)
      }
      return out
    })
    b.part(desc, JSON.stringify([doc.description, doc.cut]), () => [
      heading(T.description), doc!.description.trim() ? markdown(doc!.description) : el('p', 'it-dim', T.noDescription),
      ...(doc!.cut ? [el('p', 'it-dim', T.cut)] : []),
    ])
    b.part(activity, JSON.stringify([lines, olderLeft]), () => activityPart(lines, olderLeft, () => void older()))
  }

  const older = async (): Promise<void> => {
    const last = lines[lines.length - 1]
    if (!last) return
    const a = await b.read('issues.activity', { issue: issueId, limit: ACTIVITY_PAGE, before: last.n })
    const got = a ? activityOf(a) : undefined
    if (!got || b.disposed()) return
    lines = [...lines, ...got.filter(l => l.n < last.n)]
    olderLeft = got.length >= ACTIVITY_PAGE
    paint()
  }

  b.root.append(el('p', 'it-dim it-loading', T.loading))
  void load().then(() => b.root.querySelector('.it-loading')?.remove())

  return {
    kind: 'issue', id: issueId,
    title: () => doc?.summary.title ?? '',
    sub: () => (doc ? `${issueNo(doc.summary.number)} · ${STAGE_NAMES[doc.summary.stage]}` : ''),
    changed: c => { if (touches({ kind: 'issue', id: issueId }, c)) b.reload() },
    caps: () => { b.root.querySelector<HTMLElement>('.it-ro')!.hidden = d.canWrite(); paint() },
    probe: () => ({ reads: b.counts.reads, acts: { ...b.counts.acts } }),
    dispose: () => b.dispose(),
  }
}

// ---------------------------------------------------------------- a board

export function mountBoard(place: HTMLElement, boardId: string, d: ThingDeps): ThingScreen {
  let board: BoardRow | undefined
  let stages: StagePage[] = []
  /** The card whose acts are open, and what of its issue the acts need (its open questions and deliveries). */
  let opened: string | undefined
  let openedDoc: IssueDoc | undefined
  const drafts = new Map<string, string>()

  const load = async (): Promise<void> => {
    const [r, s] = await Promise.all([b.read('boards.read', { board: boardId }), b.read('boards.issues', { board: boardId })])
    if (b.disposed()) return
    const next = r ? boardOf(r.board) : undefined
    if (next) board = next
    const got = s ? boardIssuesOf(s) : undefined
    if (got) stages = got
    if (opened) await loadCard(opened)
    paint()
    d.named()
  }
  const b = base(place, d, 'it-board', load)
  const cols = el('div', 'it-cols')
  b.root.append(cols)

  const rowOf = (id: string): IssueRow | undefined => { for (const s of stages) { const r = s.rows.find(x => x.id === id); if (r) return r } return undefined }

  const loadCard = async (id: string): Promise<void> => {
    const row = rowOf(id)
    if (!row || !d.canWrite() || (row.questions === 0 && row.delivered === 0)) { openedDoc = undefined; return }
    const r = await b.read('issues.read', { issue: id })
    if (b.disposed() || opened !== id) return
    openedDoc = r ? issueDocOf(r) : undefined
  }

  const act = (body: Record<string, unknown>, clear?: string): void => {
    if (b.busy()) return
    void b.act('boards.act', body).then(r => { if (r) { if (clear) drafts.delete(clear); b.reload() } })
  }

  const cardActs = (row: IssueRow): HTMLElement => {
    const box2 = el('div', 'it-card-acts')
    box2.dataset.issue = row.id
    const acts = cardActsOf(row, d.canWrite())
    const buttons = el('div', 'it-row')
    const has = (a: CardAct): boolean => acts.includes(a)
    buttons.append(button(T.open, 'it-btn it-open', () => d.openIssue(row.id)))
    if (has('close')) buttons.append(button(T.close, 'it-btn it-close', () => act({ issue: row.id, do: 'close' })))
    if (has('reopen')) buttons.append(button(T.reopen, 'it-btn it-reopen', () => act({ issue: row.id, do: 'reopen' })))
    box2.append(buttons)
    const doc = openedDoc?.summary.id === row.id ? openedDoc : undefined
    if (has('answer') && doc) for (const q of doc.questions.filter(x => x.open)) {
      const key = `q:${row.id}:${q.id}`
      const t = box(drafts, key, T.answerBox)
      box2.append(el('p', 'it-qt', q.text), t, button(T.answer, 'bl-btn it-answer', () => {
        if (t.value.trim() === '') { b.note('Escreva a resposta antes.'); return }
        act({ issue: row.id, do: 'answer', item: q.id, text: t.value }, key)
      }))
    }
    if ((has('approve') || has('return')) && doc) for (const x of doc.deliverables.filter(y => y.state === 'delivered')) {
      const key = `d:${row.id}:${x.id}`
      const t = box(drafts, key, T.returnNote, 1)
      const r = el('div', 'it-row')
      r.append(
        button(T.approve, 'bl-btn it-approve', () => act({ issue: row.id, do: 'approve', item: x.id }, key)),
        button(T.return, 'it-btn it-return', () => act({ issue: row.id, do: 'return', item: x.id, ...(t.value.trim() ? { text: t.value } : {}) }, key)),
      )
      box2.append(el('p', 'it-qt', x.text), t, r)
    }
    if (has('tags')) {
      const key = `t:${row.id}`
      const tags = el('input', 'it-in it-tags')
      tags.type = 'text'
      tags.setAttribute('aria-label', T.tags)
      tags.value = drafts.get(key) ?? row.tags.join(', ')
      tags.addEventListener('input', () => drafts.set(key, tags.value))
      const r = el('div', 'it-row it-tagrow')
      r.append(tags, button(T.tagsAct, 'it-btn it-tags-save', () => {
        const list = tagsOf(tags.value)
        if (!list) { b.note('Etiquetas: até 40, cada uma com até 64 letras.'); return }
        act({ issue: row.id, do: 'tags', tags: list }, key)
      }))
      box2.append(r)
    }
    return box2
  }

  const card = (row: IssueRow): HTMLElement => {
    const c = el('div', 'it-cardw')
    const head = el('button', 'it-card')
    head.type = 'button'
    head.dataset.issue = row.id
    if (row.withYou > 0) head.dataset.calls = ''
    head.setAttribute('aria-expanded', String(opened === row.id))
    head.append(el('span', 'it-card-t', row.title), el('span', 'it-card-s', `${issueNo(row.number)}${row.withYou > 0 ? ` · ${row.withYou} com você` : ''}${row.tags.length ? ` · ${row.tags.join(', ')}` : ''}`))
    head.addEventListener('click', () => {
      opened = opened === row.id ? undefined : row.id
      openedDoc = undefined
      paint()
      if (opened) void loadCard(opened).then(paint)
    })
    c.append(head)
    if (opened === row.id) c.append(cardActs(row))
    return c
  }

  const more = async (s: StagePage): Promise<void> => {
    if (!s.next) return
    const r = await b.read('boards.more', { board: boardId, stage: s.stage, after: s.next })
    const page = r ? boardMoreOf(r) : undefined
    if (!page || b.disposed()) return
    const now = stages.find(x => x.stage === s.stage)
    if (!now) return
    now.rows = joinPage(now.rows, page.rows)
    if (page.next) now.next = page.next; else delete now.next
    paint()
  }

  const paint = (): void => {
    b.part(cols, JSON.stringify([stages, opened, openedDoc?.rev, openedDoc?.summary.id, d.canWrite()]), () => stages.map(s => {
      const col = el('section', 'it-col')
      col.dataset.stage = s.stage
      const h = el('h2', 'it-col-h')
      h.append(el('span', '', STAGE_NAMES[s.stage]), el('span', 'it-dim', String(s.total)))
      col.append(h)
      if (s.rows.length === 0) col.append(el('p', 'it-dim', T.noCards))
      for (const r of s.rows) col.append(card(r))
      if (s.next) col.append(button(T.more, 'it-btn it-more', () => void more(s)))
      return col
    }))
  }

  b.root.append(el('p', 'it-dim it-loading', T.loading))
  void load().then(() => b.root.querySelector('.it-loading')?.remove())

  return {
    kind: 'board', id: boardId,
    title: () => board?.name ?? '',
    sub: () => { if (!stages.length) return ''; const n = stages.reduce((m, s) => m + s.total, 0); return n === 1 ? '1 issue' : `${n} issues` },
    changed: c => { if (touches({ kind: 'board', id: boardId }, c)) b.reload() },
    caps: () => { b.root.querySelector<HTMLElement>('.it-ro')!.hidden = d.canWrite(); paint() },
    probe: () => ({ reads: b.counts.reads, acts: { ...b.counts.acts } }),
    dispose: () => b.dispose(),
  }
}

// ---------------------------------------------------------------- an effort

export function mountEffort(place: HTMLElement, effortId: string, d: ThingDeps): ThingScreen {
  let doc: EffortDoc | undefined
  let lines: ActivityLine[] = []
  let olderLeft = false
  const drafts = new Map<string, string>()

  const load = async (): Promise<void> => {
    const [r, a] = await Promise.all([b.read('efforts.read', { effort: effortId }), b.read('efforts.activity', { effort: effortId, limit: ACTIVITY_PAGE })])
    if (b.disposed()) return
    const next = r ? effortDocOf(r) : undefined
    if (next) doc = next
    const got = a ? activityOf(a) : undefined
    if (got) { lines = got; olderLeft = got.length >= ACTIVITY_PAGE }
    paint()
    d.named()
  }
  const b = base(place, d, 'it-effort', load)
  const head = slot('it-headp')
  const facts = slot('it-factsp')
  const decisions = slot('it-decisions')
  const checklist = slot('it-check')
  const body = slot('it-desc')
  const activity = slot('it-activity')
  b.root.append(head, facts, decisions, checklist, body, activity)

  const answer = (dec: { id: string; rev: number }, pick: { answer: string } | { choice: number }, key: string): void => {
    if (b.busy()) return
    void b.act('efforts.answer', { effort: effortId, decision: dec.id, rev: dec.rev, ...pick }).then(r => { if (r) { drafts.delete(key); b.reload() } })
  }

  const paint = (): void => {
    if (!doc) return
    const e = doc.effort
    const w = d.canWrite()
    b.part(head, JSON.stringify([e.title, e.status, e.labels]), () => {
      const chips = el('div', 'it-chips')
      chips.append(chip(STATUS_NAMES[e.status], `st-${e.status}`), ...e.labels.map(l => chip(l, 'tag')))
      return [el('h1', 'it-title', e.title), chips]
    })
    b.part(facts, JSON.stringify([e.ownerName, e.deskName, e.now, e.next, e.updated, e.request, doc.attachments]), () => [fields([
      [T.owner, e.ownerName], [T.desk, e.deskName], [T.now, e.now], [T.next, e.next], [T.updated, shortWhen(e.updated)],
      [T.request, e.request], [T.attachments, doc!.attachments.join(', ') || undefined],
    ])])
    b.part(decisions, JSON.stringify([doc.decisions, w]), () => {
      if (doc!.decisions.length === 0) return []
      const out: Node[] = [heading(T.decisions)]
      for (const dec of doc!.decisions) {
        const card = el('div', `it-q${dec.open ? ' open' : ''}`)
        card.dataset.item = dec.id
        card.append(el('p', 'it-qt', dec.question))
        if (dec.askedByName) card.append(el('p', 'it-dim', `pergunta de ${dec.askedByName}`))
        if (!dec.open) card.append(el('p', 'it-ans', `${T.answered(dec.answeredByName)}: ${dec.answer ?? ''}`))
        else if (w) {
          const key = `e:${dec.id}`
          if (dec.options.length > 0) {
            const opts = el('div', 'it-row it-opts')
            dec.options.forEach((o, i) => opts.append(button(o, 'it-btn it-opt', () => answer(dec, { choice: i }, key))))
            card.append(opts)
          } else {
            const t = box(drafts, key, T.answerBox)
            card.append(t, button(T.answer, 'bl-btn it-answer', () => {
              if (t.value.trim() === '') { b.note('Escreva a resposta antes.'); return }
              answer(dec, { answer: t.value }, key)
            }))
          }
        }
        out.push(card)
      }
      return out
    })
    b.part(checklist, JSON.stringify(doc.checklist), () => {
      const out: Node[] = []
      for (const [title, list] of [[T.agentList, doc!.checklist.agent], [T.userList, doc!.checklist.user]] as const) {
        if (list.length === 0) continue
        out.push(heading(`${T.checklist} · ${title}`))
        const ul = el('ul', 'it-list')
        for (const c of list) { const li = el('li', `st-${c.state}`, c.text); li.style.paddingInlineStart = `${c.depth}rem`; ul.append(li) }
        out.push(ul)
      }
      return out
    })
    b.part(body, JSON.stringify([doc.body, doc.cut]), () => doc!.body.trim() ? [heading(T.body), markdown(doc!.body), ...(doc!.cut ? [el('p', 'it-dim', T.cut)] : [])] : [])
    b.part(activity, JSON.stringify([lines, olderLeft]), () => activityPart(lines, olderLeft, () => void older()))
  }

  const older = async (): Promise<void> => {
    const last = lines[lines.length - 1]
    if (!last) return
    const a = await b.read('efforts.activity', { effort: effortId, limit: ACTIVITY_PAGE, before: last.n })
    const got = a ? activityOf(a) : undefined
    if (!got || b.disposed()) return
    lines = [...lines, ...got.filter(l => l.n < last.n)]
    olderLeft = got.length >= ACTIVITY_PAGE
    paint()
  }

  b.root.append(el('p', 'it-dim it-loading', T.loading))
  void load().then(() => b.root.querySelector('.it-loading')?.remove())

  return {
    kind: 'effort', id: effortId,
    title: () => doc?.effort.title ?? '',
    sub: () => (doc ? STATUS_NAMES[doc.effort.status] : ''),
    changed: c => { if (touches({ kind: 'effort', id: effortId }, c)) b.reload() },
    caps: () => { b.root.querySelector<HTMLElement>('.it-ro')!.hidden = d.canWrite(); paint() },
    probe: () => ({ reads: b.counts.reads, acts: { ...b.counts.acts } }),
    dispose: () => b.dispose(),
  }
}

export function mountThing(place: HTMLElement, kind: ThingKind, id: string, d: ThingDeps): ThingScreen {
  return kind === 'issue' ? mountIssue(place, id, d) : kind === 'board' ? mountBoard(place, id, d) : mountEffort(place, id, d)
}
