// The efforts' record on disk and in memory. All text goes through `io` (asynchronous, no node:fs here: the sync ratchet counts
// it); only the copy (or the write of pasted bytes) of an attachment uses node's own exclusive calls, so a repeated name never overwrites.
//
//   <home>/efforts/index.json            { version: 1, efforts: Summary[] }   rebuilt from the folders when missing or corrupt
//   <home>/efforts/labels.json           { version: 1, labels: Label[] }
//   <home>/efforts/<id>/EFFORT.md        front matter + markdown body; the truth of the effort (a hand edit counts)
//   <home>/efforts/<id>/decisions.json   { version: 1, decisions: Decision[] }
//   <home>/efforts/<id>/checklist.json   { version: 1, seq, agent: CheckItem[], user: CheckItem[] }   (checklist-rules.ts)
//   <home>/efforts/<id>/activity.jsonl   one JSON line per entry; only grows
//   <home>/efforts/<id>/attachments/     the files; a removed one goes to attachments/.removed/ (nothing is deleted)
//
// Memory is bounded by the number of efforts (one summary each). No timer lives here: writes of one effort run one after
// another through a per-id promise chain that forgets the id when it drains. No lock: whoever acts is only recorded.
import { constants } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { join, resolve as resolvePath } from 'node:path'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import { applyCheck, checklistOf, countChecklist, normalizeChecklist, type CheckItem, type Checklist, type ChecklistCount, type ChecklistDoc, type CheckOp } from '../checklist-rules.ts'
import { codeLabel, normalizeCodeRef, repoKey, CODE_MAX, type CodeRef } from '../code-rules.ts'
import { readEffort, writeEffort } from '../frontmatter.ts'
import {
  DECISION_CHANGED_ANSWER, DECISION_CHANGED_EDIT, decisionActivityText, revOf,
  defaultRandom, EffortError, isColor, isOpen, isSafeId, isStatus, newEffortId, newLabelId, numberedName, oneLine, REMOVED_DIR,
  safeAttachmentName, summaryOf, type ActivityEntry, type Author, type Decision, type Effort, type Label, type PatchField, type Status, type Summary,
} from '../rules.ts'

export const STORE_VERSION = 1
export const LIST_DEFAULT = 200
export const LIST_MAX = 500
export const ACTIVITY_DEFAULT = 100
export const ACTIVITY_MAX = 500
/** Names tried before an attachment gives up (`x (2).png` … `x (999).png`). */
export const NAME_TRIES = 999

export interface StoreOptions {
  io: DaemonIo
  home: string
  now?: () => Date
  /** A base36 chunk; ids are cut from it. Tests make it predictable. */
  random?: () => string
}

export interface ListQuery { status?: Status; owner?: string; desk?: string; labels?: string[]; limit?: number; cursor?: string }
export interface CreateInput {
  title: string
  owner: string
  ownerName: string
  desk?: string
  labels?: string[]
  now?: string
  next?: string
  link?: string
  request?: string
  requestFrom?: string
  body?: string
}
export type Patch = Partial<Record<Exclude<PatchField, 'labels' | 'code'>, string | null>> & { labels?: string[] | null; code?: CodeRef[] | null }
export interface LabelInput { id?: string; text: string; icon?: string; fg: string; bg: string; pinned?: boolean }
export interface Attachment { name: string; size: number; modified: string }
/** What a gesture on the checklist gives back: the step it touched (as it is now; as it was, for `remove`) and the lists after it. */
export interface CheckOutcome { item: CheckItem; changed: boolean; checklist: Checklist; checklistCount: ChecklistCount }
export type ChangeEvent = { kind: 'effort'; id: string; summary?: Summary } | { kind: 'labels' }
/** An entry as read back: `n` is its line number in activity.jsonl (1-based), the cursor of `before`. */
export type ActivityRead = ActivityEntry & { n: number }

/**
 * What an effort keeps about the ownership of its desk (`desk.json` in its folder). Linking a desk never changes who owns it:
 * `created` marks the desk made for this effort (its ownership follows the effort's owner); `gave` says the effort wrote the
 * ownership; `previous` is who held the desk before that, to be given back when the desk is taken off the effort.
 */
export interface DeskLink { desk: string; created?: true; gave?: true; previous?: { owner: string; givenBy: string } }

export interface EffortsStore {
  ready: Promise<void>
  /** The desk link record of an effort; undefined when it has none (every effort before this record existed). */
  deskLink(id: string): Promise<DeskLink | undefined>
  /** Replaces the record; undefined clears it. */
  setDeskLink(id: string, link: DeskLink | undefined): Promise<void>
  list(q?: ListQuery): Promise<{ efforts: Summary[]; next?: string }>
  get(id: string): Promise<{ effort: Effort; body: string; decisions: Decision[]; checklist: Checklist; checklistCount: ChecklistCount } | undefined>
  /** `channelPending`: the caller makes its channel next and says when it ended (`channelSettled`), however it did. */
  create(input: CreateInput, who: Author, opts?: { channelPending?: boolean }): Promise<Effort>
  /** The effort's channel is being made now. In memory only: after a restart no effort is. */
  channelPending(id: string): boolean
  /** The making of the channel ended, with one or not: announced, so a screen that waits for it knows. */
  channelSettled(id: string): void
  update(id: string, patch: Patch, who: Author): Promise<{ effort: Effort; changes: ActivityEntry[] }>
  writeBody(id: string, body: string, who: Author): Promise<Effort>
  ask(id: string, q: { question: string; options?: string[] }, who: Author): Promise<Decision>
  /** Edits an OPEN decision's question and/or options (`options` replaces the list, `[]` removes it). `rev`, when sent, must be the current one (else `decision-changed`). */
  editDecision(id: string, decisionId: string, e: { question?: string; options?: string[]; rev?: number }, who: Author): Promise<Decision>
  /** `rev`, when sent, must be the decision's current one (else `decision-changed`, nothing written). */
  answer(id: string, decisionId: string, a: { answer?: string; choice?: number; rev?: number }, who: Author): Promise<Decision>
  /** Takes an answer back: the decision is open again and the old answer goes to the Activity (`decision-reopen`, `from` = `d1: <answer>`). */
  unanswer(id: string, decisionId: string, who: Author): Promise<Decision>
  note(id: string, text: string, who: Author): Promise<ActivityEntry>
  /** One gesture on the checklist (checklist-rules.ts `applyCheck`); a gesture that changes something goes to the Activity (`field: 'checklist'`). */
  check(id: string, op: CheckOp, who: Author): Promise<CheckOutcome>
  /** The daemon's word about the ownership of a desk: a change entry `field: 'desk-owner'` (`from`/`to` are owner names), with the readable `text`. */
  deskOwner(id: string, e: { text: string; from?: string; to?: string }, who: Author): Promise<ActivityEntry>
  activity(id: string, q?: { limit?: number; before?: number }): Promise<ActivityRead[]>
  labels(): Promise<Label[]>
  saveLabel(input: LabelInput, who: Author): Promise<Label>
  removeLabel(id: string, who: Author): Promise<void>
  /** Attaches a file of this machine (copied in) or, with `opts.bytes`, content held in memory (written under `opts.name`; `sourcePath` unused). */
  attach(id: string, sourcePath: string, opts: { name?: string; bytes?: Uint8Array } | undefined, who: Author): Promise<{ name: string }>
  renameAttachment(id: string, from: string, to: string, who: Author): Promise<{ name: string }>
  detach(id: string, name: string, who: Author): Promise<void>
  attachments(id: string): Promise<Attachment[]>
  /** The absolute path on this machine of an effort's EFFORT.md, or of one of its attachments; computed now, never stored. */
  pathOf(id: string, attachment?: string): Promise<string>
  onChange(listener: (e: ChangeEvent) => void): () => void
  /** Rebuilds the index from the folders (what `ready` does when the index is missing). */
  reindex(): Promise<void>
}

const missing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const sortKey = (s: Summary): [string, string] => [s.updated, s.id]
/** Newest first; the id breaks ties so a cursor is exact. */
function before(a: Summary, b: Summary): number {
  const [ua, ia] = sortKey(a)
  const [ub, ib] = sortKey(b)
  return ua === ub ? (ia < ib ? -1 : ia > ib ? 1 : 0) : ua < ub ? 1 : -1
}

export function openEffortsStore(opts: StoreOptions): EffortsStore {
  const { io } = opts
  const root = join(opts.home, 'efforts')
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? defaultRandom
  const stamp = (): string => now().toISOString()
  const dir = (id: string): string => join(root, id)
  const file = (id: string, name: string): string => join(root, id, name)

  const index = new Map<string, Summary>()
  const listeners = new Set<(e: ChangeEvent) => void>()
  const chains = new Map<string, Promise<unknown>>()
  /** The efforts whose channel is being made (`channelPending`); never in a summary, so never in index.json. */
  const makingChannel = new Set<string>()
  let labelsCache: Label[] | undefined

  const emit = (e: ChangeEvent): void => {
    for (const l of listeners) { try { l(e) } catch { /* a listener never breaks a write */ } }
  }

  /** One writer at a time per key; the key leaves the map when its chain drains. */
  function queue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => undefined)
    chains.set(key, tail)
    void tail.then(() => { if (chains.get(key) === tail) chains.delete(key) })
    return run
  }

  const writeIndex = (): Promise<void> => queue('\0index', async () => {
    const efforts = [...index.values()].sort(before)
    await io.writeTextAtomic(join(root, 'index.json'), JSON.stringify({ version: STORE_VERSION, efforts }, null, 1) + '\n')
  })

  async function readJson<T>(path: string): Promise<T | undefined> {
    const text = await io.tryReadText(path)
    if (text === undefined) return undefined
    try { return JSON.parse(text) as T } catch { return undefined }
  }

  async function readDecisions(id: string): Promise<Decision[]> {
    const j = await readJson<{ decisions?: Decision[] }>(file(id, 'decisions.json'))
    return Array.isArray(j?.decisions) ? j.decisions : []
  }
  const writeDecisions = (id: string, decisions: Decision[]): Promise<void> =>
    io.writeTextAtomic(file(id, 'decisions.json'), JSON.stringify({ version: STORE_VERSION, decisions }, null, 1) + '\n')

  const readChecklist = async (id: string): Promise<ChecklistDoc> => normalizeChecklist(await readJson<unknown>(file(id, 'checklist.json')))
  const writeChecklist = (id: string, doc: ChecklistDoc): Promise<void> =>
    io.writeTextAtomic(file(id, 'checklist.json'), JSON.stringify({ version: STORE_VERSION, ...doc }, null, 1) + '\n')

  async function listAttachments(id: string): Promise<Attachment[]> {
    let entries: Array<{ name: string; isFile: boolean }>
    try { entries = await io.readdir(file(id, 'attachments')) } catch (e) { if (missing(e)) return []; throw e }
    const out: Attachment[] = []
    for (const e of entries.filter((x) => x.isFile).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      try {
        const s = await io.stat(file(id, `attachments/${e.name}`))
        out.push({ name: e.name, size: s.size, modified: new Date(s.mtimeMs).toISOString() })
      } catch { /* gone meanwhile */ }
    }
    return out
  }

  async function loadDisk(id: string): Promise<{ effort: Effort; body: string } | undefined> {
    const text = await io.tryReadText(file(id, 'EFFORT.md'))
    if (text === undefined) return undefined
    const r = readEffort(text, { id, now: stamp() })
    r.effort.id = id
    return r
  }

  async function summarize(effort: Effort): Promise<Summary> {
    const [decisions, attachments, checklist] = await Promise.all([readDecisions(effort.id), listAttachments(effort.id), readChecklist(effort.id)])
    const open = decisions.filter(isOpen).sort((a, b) => (a.askedAt < b.askedAt ? -1 : a.askedAt > b.askedAt ? 1 : 0))
    const count = countChecklist(checklist)
    const s: Summary = summaryOf(effort, open.length, attachments.length, open[0])
    if (count.agent.total + count.user.total > 0) s.checklist = count
    return s
  }

  async function rebuild(): Promise<void> {
    index.clear()
    let entries: Array<{ name: string; isDirectory: boolean }> = []
    try { entries = await io.readdir(root) } catch (e) { if (!missing(e)) throw e }
    for (const e of entries) {
      if (!e.isDirectory || !isSafeId(e.name)) continue
      const d = await loadDisk(e.name).catch(() => undefined)
      if (d) index.set(e.name, await summarize(d.effort))
    }
    await writeIndex()
  }

  const ready = (async (): Promise<void> => {
    const j = await readJson<{ efforts?: Summary[] }>(join(root, 'index.json'))
    if (!j || !Array.isArray(j.efforts) || !j.efforts.every((s) => s && isSafeId(s.id))) return rebuild()
    for (const s of j.efforts) index.set(s.id, s)
  })()

  /** Keeps the index in step with an effort just read or written; announces it when the summary changed. */
  async function sync(effort: Effort, announce: boolean): Promise<Summary> {
    const s = await summarize(effort)
    const old = index.get(effort.id)
    index.set(effort.id, s)
    if (!old || !same(old, s)) {
      await writeIndex()
      if (announce) emit({ kind: 'effort', id: effort.id, summary: s })
    }
    return s
  }

  async function activityAppend(id: string, who: Author, entries: Array<Omit<ActivityEntry, 'at' | 'by' | 'byName'>>): Promise<ActivityEntry[]> {
    if (entries.length === 0) return []
    const at = stamp()
    const full = entries.map((e): ActivityEntry => ({ at, by: who.id, byName: who.name, ...e }))
    await io.mkdirp(dir(id))
    await io.appendText(file(id, 'activity.jsonl'), full.map((e) => JSON.stringify(e)).join('\n') + '\n')
    return full
  }

  /** Reads the effort fresh from disk (a hand edit counts), lets `fn` change it, writes it back and keeps the index. */
  function mutate<T>(id: string, who: Author, fn: (cur: { effort: Effort; body: string }) => Promise<{ result: T; entries: Array<Omit<ActivityEntry, 'at' | 'by' | 'byName'>>; effort?: Effort; body?: string }>): Promise<T> {
    if (!isSafeId(id)) return Promise.reject(new EffortError('no-effort'))
    return queue(id, async () => {
      await ready
      const cur = await loadDisk(id)
      if (!cur) { if (index.delete(id)) await writeIndex(); throw new EffortError('no-effort') }
      const r = await fn(cur)
      if (r.entries.length > 0 || r.effort || r.body !== undefined) {
        const effort = r.effort ?? cur.effort
        effort.updated = stamp()
        effort.updatedBy = who.id
        effort.updatedByName = who.name
        await io.writeTextAtomic(file(id, 'EFFORT.md'), writeEffort(effort, r.body ?? cur.body))
        await activityAppend(id, who, r.entries)
        await sync(effort, true)
      }
      return r.result
    })
  }

  // -------------------------------------------------------------------------------------------------------------------

  const api: EffortsStore = {
    ready,

    async list(q = {}) {
      await ready
      const limit = Math.min(Math.max(1, Math.floor(q.limit ?? LIST_DEFAULT)), LIST_MAX)
      let all = [...index.values()]
      if (q.status) all = all.filter((s) => s.status === q.status)
      if (q.owner !== undefined) all = all.filter((s) => s.owner === q.owner)
      if (q.desk !== undefined) all = all.filter((s) => s.desk === q.desk)
      if (q.labels && q.labels.length > 0) { const want = new Set(q.labels); all = all.filter((s) => s.labels.some((l) => want.has(l))) }
      all.sort(before)
      if (q.cursor) {
        const bar = q.cursor.indexOf('|')
        const cut = { updated: q.cursor.slice(0, bar), id: q.cursor.slice(bar + 1) } as Summary
        all = all.filter((s) => before(cut, s) < 0)
      }
      const page = all.slice(0, limit)
      const last = page[page.length - 1]
      return { efforts: page, ...(all.length > limit && last ? { next: `${last.updated}|${last.id}` } : {}) }
    },

    async get(id) {
      await ready
      if (!isSafeId(id)) return undefined
      const cur = await loadDisk(id)
      if (!cur) {
        if (index.delete(id)) { await writeIndex(); emit({ kind: 'effort', id }) }
        return undefined
      }
      await sync(cur.effort, true)
      const [decisions, checklist] = await Promise.all([readDecisions(id), readChecklist(id)])
      return { effort: cur.effort, body: cur.body, decisions, checklist: checklistOf(checklist), checklistCount: countChecklist(checklist) }
    },

    async create(input, who, o) {
      await ready
      const title = oneLine(input.title ?? '')
      if (title === '') throw new EffortError('bad-title')
      let id = ''
      for (let i = 0; i < 50 && id === ''; i++) {
        const c = newEffortId(random)
        if (!index.has(c) && !(await io.exists(dir(c)))) id = c
      }
      if (id === '') throw new Error('no free effort id')
      return queue(id, async () => {
        const at = stamp()
        const line = (v: string | undefined): string | undefined => { const t = oneLine(v ?? ''); return t === '' ? undefined : t }
        const effort: Effort = {
          id, title, status: 'queued', owner: input.owner ?? '', ownerName: input.ownerName ?? '',
          labels: [...new Set(input.labels ?? [])],
          created: at, createdBy: who.id, createdByName: who.name, updated: at, updatedBy: who.id, updatedByName: who.name,
        }
        const put = (k: 'desk' | 'now' | 'next' | 'link' | 'request' | 'requestFrom', v: string | undefined): void => { if (v !== undefined) effort[k] = v }
        put('desk', line(input.desk)); put('now', line(input.now)); put('next', line(input.next)); put('link', line(input.link))
        put('requestFrom', line(input.requestFrom))
        if ((input.request ?? '').trim() !== '') effort.request = input.request
        // Before the effort is announced: its first summary already says the channel is on its way.
        if (o?.channelPending) makingChannel.add(id)
        try {
          await io.mkdirp(dir(id))
          await io.writeTextAtomic(file(id, 'EFFORT.md'), writeEffort(effort, input.body ?? ''))
          await activityAppend(id, who, [{ kind: 'change', field: 'created', to: title }])
          await sync(effort, true)
        } catch (e) {
          makingChannel.delete(id) // the caller never gets the effort, so it cannot say that its channel ended
          throw e
        }
        return effort
      })
    },

    channelPending: (id) => makingChannel.has(id),

    channelSettled(id) {
      if (!makingChannel.delete(id)) return
      const summary = index.get(id)
      if (summary) emit({ kind: 'effort', id, summary })
    },

    update(id, patch, who) {
      return mutate(id, who, async ({ effort }) => {
        const next: Effort = { ...effort, labels: [...effort.labels] }
        const entries: Array<Omit<ActivityEntry, 'at' | 'by' | 'byName'>> = []
        const record = (field: string, from: string, to: string): void => { entries.push({ kind: 'change', field, ...(from !== '' ? { from } : {}), ...(to !== '' ? { to } : {}) }) }
        const text = (field: 'owner' | 'ownerName' | 'desk' | 'now' | 'next' | 'link' | 'channel' | 'requestFrom', raw: string | null, multi = false): void => {
          const v = raw === null ? '' : multi ? raw : oneLine(raw)
          const old = (next[field] as string | undefined) ?? ''
          if (v === old) return
          if (v === '' && field !== 'owner' && field !== 'ownerName') delete next[field]
          else next[field] = v
          record(field, old, v)
        }
        for (const k of Object.keys(patch)) {
          if (!(['title', 'status', 'owner', 'ownerName', 'desk', 'labels', 'now', 'next', 'link', 'channel', 'request', 'requestFrom', 'code'] as string[]).includes(k)) throw new EffortError('bad-patch', `unknown field ${k}`)
        }
        if (patch.title !== undefined) {
          const t = patch.title === null ? '' : oneLine(patch.title)
          if (t === '') throw new EffortError('bad-title')
          if (t !== next.title) { record('title', next.title, t); next.title = t }
        }
        if (patch.status !== undefined) {
          if (!isStatus(patch.status)) throw new EffortError('bad-status')
          if (patch.status !== next.status) { record('status', next.status, patch.status); next.status = patch.status }
        }
        for (const f of ['owner', 'ownerName', 'desk', 'now', 'next', 'link', 'channel', 'requestFrom'] as const) if (patch[f] !== undefined) text(f, patch[f]!)
        if (patch.request !== undefined) {
          const v = patch.request === null || patch.request.trim() === '' ? '' : patch.request
          const old = next.request ?? ''
          if (v !== old) { if (v === '') delete next.request; else next.request = v; record('request', old, v) }
        }
        if (patch.labels !== undefined) {
          const v = patch.labels === null ? [] : [...new Set(patch.labels)]
          if (!same(v, next.labels)) { record('labels', next.labels.join(','), v.join(',')); next.labels = v }
        }
        if (patch.code !== undefined) {
          const want: CodeRef[] = []
          for (const raw of patch.code ?? []) {
            const c = normalizeCodeRef(raw)
            if (!c) throw new EffortError('bad-patch', 'code: repositório ou ramo inválido')
            if (want.some((w) => repoKey(w.repo) === repoKey(c.repo))) throw new EffortError('bad-patch', `code: o repositório ${repoKey(c.repo)} aparece duas vezes`)
            want.push(c)
          }
          if (want.length > CODE_MAX) throw new EffortError('bad-patch', `code: no máximo ${CODE_MAX} repositórios`)
          const old = next.code ?? []
          // One entry of Activity per repository that came, went or changed.
          for (const w of want) {
            const was = old.find((o) => repoKey(o.repo) === repoKey(w.repo))
            if (!was) record('code', '', codeLabel(w))
            else if (codeLabel(was) !== codeLabel(w)) record('code', codeLabel(was), codeLabel(w))
          }
          for (const o of old) if (!want.some((w) => repoKey(w.repo) === repoKey(o.repo))) record('code', codeLabel(o), '')
          if (want.length === 0) delete next.code; else next.code = want
        }
        const changes = entries.map((e): ActivityEntry => ({ at: '', by: who.id, byName: who.name, ...e }))
        return { result: { effort: next, changes }, entries, ...(entries.length > 0 ? { effort: next } : {}) }
      }).then((r) => {
        const at = r.effort.updated
        for (const c of r.changes) c.at = at
        return r
      })
    },

    writeBody(id, body, who) {
      return mutate(id, who, async (cur) => {
        if (body === cur.body) return { result: cur.effort, entries: [] }
        return { result: cur.effort, entries: [{ kind: 'change', field: 'body' }], body }
      })
    },

    ask(id, q, who) {
      return mutate(id, who, async (cur) => {
        const question = q.question?.trim() ?? ''
        if (question === '') throw new EffortError('bad-question')
        const decisions = await readDecisions(id)
        const n = decisions.reduce((m, d) => Math.max(m, Number(/^d(\d+)$/.exec(d.id)?.[1] ?? 0)), 0) + 1
        const options = (q.options ?? []).map((o) => o.trim()).filter((o) => o !== '')
        const d: Decision = { id: `d${n}`, question, ...(options.length > 0 ? { options } : {}), askedBy: who.id, askedByName: who.name, askedAt: stamp() }
        decisions.push(d)
        await writeDecisions(id, decisions)
        return { result: d, entries: [{ kind: 'change', field: 'decision', to: `${d.id}: ${question}` }], effort: cur.effort }
      })
    },

    editDecision(id, decisionId, e, who) {
      return mutate(id, who, async (cur) => {
        const decisions = await readDecisions(id)
        const d = decisions.find((x) => x.id === decisionId)
        if (!d) throw new EffortError('no-decision')
        if (!isOpen(d)) throw new EffortError('already-answered')
        if (e.rev !== undefined && e.rev !== revOf(d)) throw new EffortError('decision-changed', DECISION_CHANGED_EDIT)
        const question = e.question === undefined ? d.question : e.question.trim()
        if (question === '') throw new EffortError('bad-question')
        const options = e.options === undefined ? (d.options ?? []) : e.options.map((o) => o.trim()).filter((o) => o !== '')
        const was = decisionActivityText(d)
        const same = question === d.question && options.length === (d.options ?? []).length && options.every((o, i) => o === d.options![i])
        if (same) return { result: d, entries: [] }
        d.question = question
        if (options.length > 0) d.options = options; else delete d.options
        d.rev = revOf(d) + 1
        await writeDecisions(id, decisions)
        return { result: d, entries: [{ kind: 'change', field: 'decision-edit', from: was, to: decisionActivityText(d) }], effort: cur.effort }
      })
    },

    answer(id, decisionId, a, who) {
      return mutate(id, who, async (cur) => {
        const decisions = await readDecisions(id)
        const d = decisions.find((x) => x.id === decisionId)
        if (!d) throw new EffortError('no-decision')
        if (!isOpen(d)) throw new EffortError('already-answered')
        if (a.rev !== undefined && a.rev !== revOf(d)) throw new EffortError('decision-changed', DECISION_CHANGED_ANSWER)
        let text = a.answer?.trim() ?? ''
        if (a.choice !== undefined) {
          if (!Number.isInteger(a.choice) || a.choice < 0 || a.choice >= (d.options?.length ?? 0)) throw new EffortError('bad-answer', 'choice out of range')
          d.choice = a.choice
          if (text === '') text = d.options![a.choice]!
        }
        if (text === '') throw new EffortError('bad-answer')
        d.answer = text
        d.answeredBy = who.id
        d.answeredByName = who.name
        d.answeredAt = stamp()
        await writeDecisions(id, decisions)
        return { result: d, entries: [{ kind: 'change', field: 'decision', from: `${d.id}: ${d.question}`, to: `${d.id}: ${text}` }], effort: cur.effort }
      })
    },

    unanswer(id, decisionId, who) {
      return mutate(id, who, async (cur) => {
        const decisions = await readDecisions(id)
        const d = decisions.find((x) => x.id === decisionId)
        if (!d) throw new EffortError('no-decision')
        if (isOpen(d)) throw new EffortError('not-answered')
        const was = d.answer ?? ''
        delete d.answer
        delete d.choice
        delete d.answeredBy
        delete d.answeredByName
        delete d.answeredAt
        await writeDecisions(id, decisions)
        return { result: d, entries: [{ kind: 'change', field: 'decision-reopen', from: `${d.id}: ${was}`, to: `${d.id}: ${d.question}` }], effort: cur.effort }
      })
    },

    note(id, text, who) {
      return mutate(id, who, async (cur) => {
        const t = text?.trim() ?? ''
        if (t === '') throw new EffortError('bad-text')
        return { result: { at: '', by: who.id, byName: who.name, kind: 'note', text: t } as ActivityEntry, entries: [{ kind: 'note', text: t }], effort: cur.effort }
      }).then((e) => ({ ...e, at: (index.get(id)?.updated ?? e.at) }))
    },

    check(id, op, who) {
      return mutate(id, who, async (cur) => {
        const r = applyCheck(await readChecklist(id), op, { by: who.id, byName: who.name, at: stamp() })
        const result: CheckOutcome = { item: r.item, changed: r.entry !== undefined, checklist: checklistOf(r.doc), checklistCount: countChecklist(r.doc) }
        if (!r.entry) return { result, entries: [] }
        await writeChecklist(id, r.doc)
        return { result, entries: [r.entry], effort: cur.effort }
      })
    },

    deskLink(id) {
      if (!isSafeId(id)) return Promise.resolve(undefined)
      return readJson<{ link?: DeskLink }>(file(id, 'desk.json')).then((j) => (j?.link && typeof j.link.desk === 'string' ? j.link : undefined))
    },

    setDeskLink(id, link) {
      if (!isSafeId(id)) return Promise.reject(new EffortError('no-effort'))
      return queue(`${id}\0desk`, () => io.writeTextAtomic(file(id, 'desk.json'), JSON.stringify({ version: STORE_VERSION, ...(link ? { link } : {}) }, null, 1) + '\n'))
    },

    deskOwner(id, e, who) {
      return mutate(id, who, async (cur) => {
        const t = e.text.trim()
        if (t === '') throw new EffortError('bad-text')
        const entry = { kind: 'change' as const, field: 'desk-owner', ...(e.from !== undefined ? { from: e.from } : {}), ...(e.to !== undefined ? { to: e.to } : {}), text: t }
        return { result: { at: '', by: who.id, byName: who.name, ...entry } as ActivityEntry, entries: [entry], effort: cur.effort }
      }).then((x) => ({ ...x, at: (index.get(id)?.updated ?? x.at) }))
    },

    async activity(id, q = {}) {
      await ready
      if (!isSafeId(id)) return []
      const text = await io.tryReadText(file(id, 'activity.jsonl'))
      if (text === undefined) return []
      const limit = Math.min(Math.max(1, Math.floor(q.limit ?? ACTIVITY_DEFAULT)), ACTIVITY_MAX)
      const out: ActivityRead[] = []
      const lines = text.split('\n')
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        const n = i + 1
        if (!lines[i] || (q.before !== undefined && n >= q.before)) continue
        try { out.push({ ...(JSON.parse(lines[i]!) as ActivityEntry), n }) } catch { /* a torn line is skipped */ }
      }
      return out
    },

    async labels() {
      await ready
      if (!labelsCache) {
        const j = await readJson<{ labels?: Label[] }>(join(root, 'labels.json'))
        labelsCache = Array.isArray(j?.labels) ? j.labels : []
      }
      return labelsCache.map((l) => ({ ...l }))
    },

    saveLabel(input) {
      return queue('\0labels', async () => {
        const all = await api.labels()
        const text = oneLine(input.text ?? '')
        if (text === '') throw new EffortError('bad-text')
        if (!isColor(input.fg) || !isColor(input.bg)) throw new EffortError('bad-color')
        const label: Label = {
          id: input.id ?? '', text, ...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
          fg: input.fg.toLowerCase(), bg: input.bg.toLowerCase(), ...(input.pinned ? { pinned: true } : {}),
        }
        if (input.id) {
          const at = all.findIndex((l) => l.id === input.id)
          if (at === -1) throw new EffortError('no-label')
          all[at] = label
        } else {
          let id = ''
          for (let i = 0; i < 50 && id === ''; i++) { const c = newLabelId(random); if (!all.some((l) => l.id === c)) id = c }
          if (id === '') throw new Error('no free label id')
          label.id = id
          all.push(label)
        }
        await io.writeTextAtomic(join(root, 'labels.json'), JSON.stringify({ version: STORE_VERSION, labels: all }, null, 1) + '\n')
        labelsCache = all
        emit({ kind: 'labels' })
        return { ...label }
      })
    },

    async removeLabel(id, who) {
      await queue('\0labels', async () => {
        const all = await api.labels()
        if (!all.some((l) => l.id === id)) throw new EffortError('no-label')
        const rest = all.filter((l) => l.id !== id)
        await io.writeTextAtomic(join(root, 'labels.json'), JSON.stringify({ version: STORE_VERSION, labels: rest }, null, 1) + '\n')
        labelsCache = rest
      })
      emit({ kind: 'labels' })
      const holders = [...index.values()].filter((s) => s.labels.includes(id)).map((s) => s.id)
      for (const eid of holders) {
        await mutate(eid, who, async ({ effort }) => {
          if (!effort.labels.includes(id)) return { result: undefined, entries: [] }
          const next = { ...effort, labels: effort.labels.filter((l) => l !== id) }
          return { result: undefined, entries: [{ kind: 'change', field: 'labels', from: effort.labels.join(','), ...(next.labels.length > 0 ? { to: next.labels.join(',') } : {}) }], effort: next }
        }).catch((e) => { if (!(e instanceof EffortError && e.code === 'no-effort')) throw e })
      }
    },

    attach(id, sourcePath, o, who) {
      return mutate(id, who, async (cur) => {
        const bytes = o?.bytes
        const wanted = safeAttachmentName(o?.name ?? sourcePath)
        if (!wanted) throw new EffortError('bad-name')
        if (bytes === undefined) {
          const src = await io.stat(sourcePath).catch(() => undefined)
          if (!src || !src.isFile) throw new EffortError('no-source')
        }
        await io.mkdirp(file(id, 'attachments'))
        let name: string | undefined
        for (let n = 1; n <= NAME_TRIES && name === undefined; n++) {
          const cand = numberedName(wanted, n)
          try {
            if (bytes !== undefined) await writeFile(file(id, `attachments/${cand}`), bytes, { flag: 'wx' })
            else await copyFile(sourcePath, file(id, `attachments/${cand}`), constants.COPYFILE_EXCL)
            name = cand
          } catch (e) {
            if ((e as { code?: string }).code !== 'EEXIST') throw e
          }
        }
        if (name === undefined) throw new Error('no free name')
        return { result: { name }, entries: [{ kind: 'change', field: 'attachments', to: name }], effort: cur.effort }
      })
    },

    renameAttachment(id, from, to, who) {
      return mutate(id, who, async (cur) => {
        const target = safeAttachmentName(to)
        const source = safeAttachmentName(from)
        if (!target || !source || source !== from) throw new EffortError('bad-name')
        if (!(await io.exists(file(id, `attachments/${source}`)))) throw new EffortError('no-attachment')
        if (target === source) return { result: { name: target }, entries: [] }
        if (await io.exists(file(id, `attachments/${target}`))) throw new EffortError('name-taken')
        await io.rename(file(id, `attachments/${source}`), file(id, `attachments/${target}`))
        return { result: { name: target }, entries: [{ kind: 'change', field: 'attachments', from: source, to: target }], effort: cur.effort }
      })
    },

    detach(id, name, who) {
      return mutate(id, who, async (cur) => {
        const source = safeAttachmentName(name)
        if (!source || source !== name) throw new EffortError('bad-name')
        if (!(await io.exists(file(id, `attachments/${source}`)))) throw new EffortError('no-attachment')
        await io.mkdirp(file(id, `attachments/${REMOVED_DIR}`))
        let target: string | undefined
        for (let n = 1; n <= NAME_TRIES && target === undefined; n++) {
          const cand = numberedName(source, n)
          if (!(await io.exists(file(id, `attachments/${REMOVED_DIR}/${cand}`)))) target = cand
        }
        if (target === undefined) throw new Error('no free name')
        await io.rename(file(id, `attachments/${source}`), file(id, `attachments/${REMOVED_DIR}/${target}`))
        return { result: undefined, entries: [{ kind: 'change', field: 'attachments', from: source }], effort: cur.effort }
      })
    },

    async attachments(id) {
      await ready
      return isSafeId(id) ? listAttachments(id) : []
    },

    async pathOf(id, attachment) {
      await ready
      if (!isSafeId(id) || !index.has(id)) throw new EffortError('no-effort')
      if (attachment === undefined) return resolvePath(file(id, 'EFFORT.md'))
      const name = safeAttachmentName(attachment)
      if (!name || name !== attachment || !(await io.exists(file(id, `attachments/${name}`)))) throw new EffortError('no-attachment')
      return resolvePath(file(id, `attachments/${name}`))
    },

    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    async reindex() {
      await ready
      await queue('\0reindex', rebuild)
    },
  }
  return api
}
