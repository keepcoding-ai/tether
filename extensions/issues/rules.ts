// The issue's pure rules: limits, ids, the ways to name an issue, the error class, the acts on the issue itself (open, set,
// close, reopen) and what is computed from its items (stage, what waits for the person, the summary, what stays open, the
// lines of a notice). Nothing here touches disk, clock or screen: who acted and when comes in the stamp. The items have their
// own files: plan-rules.ts, item-rules.ts, outline-rules.ts. The plan's derived states arrive ready (`PlanView`, from
// `derivePlan`), so whoever needs several of these answers walks the plan once.
import { base36, oneLine } from '../../app/shared/records/ids.ts'
import { ISSUE_ID_RE, ITEM_ID_RE, ITEM_MARK, issueUrl } from '../../app/shared/tether-url.ts'
import { firstHold, stepsByQuestion, stepsWords, whenWords } from './hold-view.ts'
import { derivePlan, milestoneCounts, type PlanView } from './plan-walk.ts'
import { ownerHere, toHere } from './away-rules.ts'
import { asList } from './wf-origin.ts'
import { roomWord } from './room-ref.ts'
import { issueNamed, issueNo, issueRef, issueThe, PAUSE_NAME } from './words.ts'
import type { ActivityEntry, Deliverable, DeliverableState, Issue, ItemsDoc, Pause, PauseKind, PlanItem, PlanState, Question, List, Section, Stage, Summary, Used } from './schema.ts'

/** The author id of the person; any other author is an agent's slot id. */
export const USER = 'user'

export const LIMITS = {
  title: 200, text: 500, long: 4000,
  /** Levels of the plan (1 = first level). */
  depth: 6,
  /** Items of the plan; to be confirmed by measuring the screen. */
  plan: 2000,
  /** Items of each of the other three lists. */
  list: 500,
  options: 8,
  /** Checks in one deliverable's passlist. */
  checks: 20,
} as const

export type IssueErrorCode =
  /** The record is being carried to the folder that travels: nothing is read or written meanwhile. */
  | 'moving'
  | 'no-issue' | 'bad-ref' | 'bad-arg' | 'broken-file'
  | 'no-item' | 'bad-state' | 'group-state' | 'into-itself' | 'has-children' | 'settled' | 'too-deep' | 'too-many' | 'bad-line'
  | 'empty-text' | 'long-text' | 'no-note'
  /** Who may do it: the person on the plan and on delivering; an agent that is not `to` and does not say who approved; a client that is not the person's screen. */
  | 'agent-only' | 'not-to' | 'not-moderator' | 'no-agent'
  /** An agent's name that several live agents have, or none. */
  | 'ambiguous' | 'unknown-agent'
  /** The person's word to an agent, where nothing delivers it. */
  | 'no-delivery'
  /** The channel an issue is tied to: none with that name or id, one that is closed, or the channels are off. */
  | 'no-channel' | 'closed-channel' | 'channels-off'
  /** The desk an issue is put in: none with that id in the desk map. */
  | 'no-desk'
  /** Pausing: an agent gave no reason; a filter that would take every issue, or both an issue and a filter; nothing paused to resume. */
  | 'no-reason' | 'bad-filter' | 'not-paused'
  /** The vision changed again after the change the person was looking at. */
  | 'vision-changed-again'
  /** Two versions of one part: the one in the folder changed after it was shown; the choice is made, or never was. */
  | 'conflict-changed' | 'no-conflict'
  /** Attachments and blocks: a secret's name, a name that is no file name, nothing at the path, a file that is not there, content that does not fit. */
  | 'secret-file' | 'secret-text' | 'bad-name' | 'no-source' | 'no-attachment' | 'other-file' | 'bad-content' | 'empty-content' | 'too-large'
  /** Workflows: no shared one with that name or id, a name already taken, a text that does not read as a workflow, workflows off the record, a deviation by who is not the owner. */
  | 'no-workflow' | 'name-taken' | 'bad-workflow' | 'not-owner'
  /** What the issue uses on the machine: a path that is not an absolute one of this machine; an address already linked, by itself or by a folder. */
  | 'bad-path' | 'already-used'
  /** Closing with something still in use on the machine. */
  | 'in-use'
  /** Blocking a step without a reason, a way out or a deadline, or with one that does not fit. */
  | 'bad-hold'

/** A refusal. The message is for whoever asked: the cause, the data it hit and what to do next. */
export class IssueError extends Error {
  readonly code: IssueErrorCode
  constructor(code: IssueErrorCode, message: string) {
    super(message)
    this.name = 'IssueError'
    this.code = code
  }
}

/** Another issue by any of its references, from the record's memory; undefined when there is none. A text that is no reference throws `bad-ref`. */
export type IssueFinder = (ref: string | number) => { id: string; number: number; closed: boolean; twin?: true } | undefined

/** Who acted (the daemon proves it) and when. `find`: how the act's rules look at the other issues, given by the store. `mark`: what the ids this act makes end with (`idMark`); absent, they are plain. */
export interface Stamp { by: string; byName: string; at: string; find?: IssueFinder; mark?: string }

/** The issue's own mark of an act: when it changed and who changed it. Every issue-level write spreads this. */
export const touched = (stamp: Stamp): Pick<Issue, 'updated' | 'updatedBy' | 'updatedByName'> => ({ updated: stamp.at, updatedBy: stamp.by, updatedByName: stamp.byName })

// ---- text ------------------------------------------------------------------------------------

/** A text cut to fit a phrase. */
export const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)
export const quoted = (s: string): string => `"${cut(s, 120)}"`

/** A required one-line text: any run of whitespace is one space. `what` names the field to whoever asked. */
export function wantLine(raw: string, what: string, max: number = LIMITS.text): string {
  const text = oneLine(raw)
  if (text === '') throw new IssueError('empty-text', `${what}: está vazio; escreva uma linha de texto`)
  if (text.length > max) throw new IssueError('long-text', `${what}: tem ${text.length} caracteres e o máximo é ${max}; encurte "${cut(text, 40)}"`)
  return text
}

/** An optional longer text, its lines kept; absent or blank is none. */
export function longText(raw: string | undefined, what: string): string | undefined {
  const text = raw?.replace(/\r\n/g, '\n').trim()
  if (!text) return undefined
  if (text.length > LIMITS.long) throw new IssueError('long-text', `${what}: tem ${text.length} caracteres e o máximo é ${LIMITS.long}; encurte "${cut(oneLine(text), 40)}"`)
  return text
}

// ---- ids and references ----------------------------------------------------------------------

// The id shapes and the link's text live in app/shared/tether-url.ts (the core parses the link too); one source, re-exported here.
export { ISSUE_ID_RE, ITEM_ID_RE, ITEM_MARK, issueUrl }
const ID_CHARS = 7
/** A check of a passlist: an id of the extension alone, from the same counter as the items. */
export const CHECK_ID_RE = new RegExp(`^c[1-9]\\d*${ITEM_MARK}$`)

/** `i_` + 7 base36 characters from `random()` chunks. */
export const newIssueId = (random: () => string): string => `i_${base36(random, ID_CHARS)}`

export const ID_LETTER: Record<List, string> = { questions: 'q', plan: 'p', yours: 'y', deliverables: 'd', workflow: 'r', dev: 'dev' }
const LIST_OF: Record<string, List> = { q: 'questions', p: 'plan', y: 'yours', d: 'deliverables', r: 'workflow', dev: 'dev' }
export const SECTION_NAME: Record<List, string> = { questions: 'perguntas', plan: 'plano', yours: 'seus itens', deliverables: 'entregáveis', workflow: 'regras do workflow', dev: 'desvios do workflow' }

/** The id that takes the number `next`: `p43`, or `p43-k3x` with a machine's mark. */
export const itemId = (letters: string, next: number, mark?: string): string => `${letters}${next}${mark ? `-${mark}` : ''}`

/** The number an id carries: what comes after its letters, whatever mark follows. 0 when it has none. */
export const numberOfId = (id: string): number => Number(/^[a-z]+(\d+)/.exec(id)?.[1] ?? 0)
/** The order of ids: by number, then as text. */
export const byId = (a: string, b: string): number => numberOfId(a) - numberOfId(b) || (a < b ? -1 : a > b ? 1 : 0)

/** The mark the ids made on the machine `here` carry, in an issue born on `born`: none at home, `mark` (its own) anywhere else. */
export const idMark = (born: string | undefined, here: string, mark: string): string | undefined => (born === here ? undefined : mark)

const MARKS = 36 ** 3
/** The mark of a machine for one issue: 3 characters that come from its id, and others while they are in `taken`, the marks other machines have there. */
export function machineMark(machine: string, taken: ReadonlySet<string> = new Set()): string {
  for (let round = 0; ; round++) {
    // FNV-1a, 32 bits.
    let hash = 0x811c9dc5
    for (const c of `${round}:${machine}`) hash = Math.imul(hash ^ c.codePointAt(0)!, 0x01000193) >>> 0
    const mark = (hash % MARKS).toString(36).padStart(3, '0')
    if (!taken.has(mark)) return mark
  }
}

/** A topic of the vision (v1, v2…): it has an address like an item, but it lives in the description and is in no list. */
export const isTopicId = (id: string): boolean => /^v[1-9]\d*$/.test(id)

/** The list (a section, or the workflow's rules or deviations) an item id belongs to: its letters say it. */
export function listOf(id: string): List {
  const m = ITEM_ID_RE.exec(id)
  if (!m) throw new IssueError('no-item', `item "${id}" não é um id de item; use q3 (pergunta), p3 (plano), y3 (seu), d3 (entregável), r3 (regra do workflow) ou dev3 (desvio), como \`read\` mostra`)
  if (isTopicId(id)) throw new IssueError('bad-arg', `${id} é um tópico da visão, não um item das listas; ele muda pela visão: use \`set\` com \`vision\``)
  return LIST_OF[m[1]!]!
}

/** The section an item id belongs to; a rule or a deviation of the workflow is not one: it is changed with the verb `workflow`. */
export function sectionOf(id: string): Section {
  const list = listOf(id)
  if (list === 'workflow' || list === 'dev') throw new IssueError('bad-arg', `${id} é ${list === 'dev' ? 'um desvio' : 'uma regra'} do workflow, não um item das seções; mude com o verbo \`workflow\` (set, apply ou deviate)`)
  return list
}

/** The address of a shared workflow, which the person opens on her screen and an agent reads with `workflow` (op read). */
export const workflowUrl = (id: string): string => `tether://workflow/${id}`

export type IssueRef = ({ id: string; number?: undefined } | { number: number; id?: undefined }) & { item?: string }

const REF_FORMS = 'use o número (12, #12, issue#12), o id (i_ab12cd3) ou o link (tether://issue/i_ab12cd3)'

/** Every way to name an issue: `i_xxx`, `12`, `#12`, `issue#12`, `tether://issue/<id>?item=<item>`. */
export function parseIssueRef(raw: string | number): IssueRef {
  const text = String(raw).trim()
  const bad = (why: string): IssueError => new IssueError('bad-ref', `issue "${text}": ${why}; ${REF_FORMS}`)
  const link = /^tether:\/\/issue\/([^/?#]+)\/?(?:\?([^#]*))?$/i.exec(text)
  if (link) {
    const id = link[1]!
    if (!ISSUE_ID_RE.test(id)) throw bad(`o link não traz um id de issue ("${id}")`)
    const item = new URLSearchParams(link[2] ?? '').get('item')
    if (item === null) return { id }
    if (!ITEM_ID_RE.test(item)) throw bad(`o item do link ("${item}") não é um id de item, como p3`)
    return { id, item }
  }
  if (ISSUE_ID_RE.test(text)) return { id: text }
  const n = /^(?:issue)?#?(\d+)$/i.exec(text)
  const number = n && !/^issue\d/i.test(text) ? Number(n[1]) : 0
  if (Number.isSafeInteger(number) && number > 0) return { number }
  throw bad('não é uma referência de issue')
}


// ---- acts on the issue itself ----------------------------------------------------------------

/** Every act the activity records. */
export type Act =
  | 'create' | 'owner' | 'set' | 'describe' | 'close' | 'reopen' | 'channel' | 'desk' | 'suspend' | 'hibernate' | 'resume' | 'seen'
  | 'add' | 'edit' | 'state' | 'move' | 'remove'
  | 'resolve' | 'reopen-question' | 'pass' | 'deliver' | 'approve' | 'return' | 'block' | 'attach' | 'detach' | 'workflow' | 'deviate' | 'use' | 'edit-used' | 'unuse' | 'end-used' | 'reuse'
  /** The tether called the owner to review an impediment (hold-watch.ts). */
  | 'call'
  /** The person chose between two versions of a part, changed on two machines (conflict-rules.ts). */
  | 'choose'

export const entryOf = (stamp: Stamp, act: Act, text: string, item?: string): ActivityEntry =>
  ({ at: stamp.at, by: stamp.by, byName: stamp.byName, act, ...(item ? { item } : {}), text })

/** The same, marked for the person: the screen shows her what an agent did that she must know of. */
const forPersonEntry = (stamp: Stamp, act: Act, text: string): ActivityEntry => ({ ...entryOf(stamp, act, text), forPerson: true })

export interface Who { id: string; name: string }
export interface IssueResult { issue: Issue; entries: ActivityEntry[] }

const tagsOf = (tags: readonly string[]): string[] => [...new Set(tags.map((t) => wantLine(t, 'tags', LIMITS.title)))]

/**
 * A new issue. Without `owner` it belongs to the agent that opens it (to nobody when the person does); without `to` it is for
 * the person. `person` is who the person is (her name is the daemon's to know).
 */
export function openIssue(
  o: { id: string; number: number; title: string; person: Who; owner?: Who; to?: Who; tags?: readonly string[]; channel?: string; desk?: string }, stamp: Stamp,
): IssueResult {
  const owner = o.owner ?? (stamp.by === USER ? undefined : { id: stamp.by, name: stamp.byName })
  const to = o.to ?? o.person
  const issue: Issue = {
    id: o.id, number: o.number, title: wantLine(o.title, 'title', LIMITS.title),
    ...(owner ? { owner: owner.id, ownerName: owner.name } : {}),
    to: to.id, toName: to.name, openedBy: stamp.by, openedByName: stamp.byName, tags: tagsOf(o.tags ?? []),
    ...(o.channel ? { channel: o.channel, channelAt: stamp.at } : {}),
    ...(o.desk ? { desk: o.desk } : {}),
    created: stamp.at, ...touched(stamp),
  }
  const entries = [entryOf(stamp, 'create', `abriu a issue ${quoted(issue.title)}`)]
  if (owner && owner.id !== stamp.by) entries.push(entryOf(stamp, 'owner', `deu a issue para ${owner.name}`))
  return { issue, entries }
}

/** The fields `set` changes. `owner: null` leaves it with nobody; `description: true` says the body (kept by the store) changed; a text, how the activity says it. */
export interface IssuePatch { title?: string; owner?: Who | null; to?: Who; tags?: readonly string[]; description?: boolean | string }

/** Changes what the patch says; what is already so counts as nothing, and with nothing left the same issue comes back, no entries. */
export function setIssue(issue: Issue, patch: IssuePatch, stamp: Stamp): IssueResult {
  const next: Issue = { ...issue, ...touched(stamp) }
  const entries: ActivityEntry[] = []
  if (patch.title !== undefined) {
    const title = wantLine(patch.title, 'title', LIMITS.title)
    if (title !== issue.title) { next.title = title; entries.push(entryOf(stamp, 'set', `mudou o título de ${quoted(issue.title)} para ${quoted(title)}`)) }
  }
  /** The agent named now is of this machine. */
  const isHere = (who: 'owner' | 'to'): void => { if (next.away?.[who]) { const { [who]: _, ...away } = next.away; next.away = away } }
  // The same id again, when the owner is of another machine, is another pane: it is taken here.
  if (patch.owner !== undefined && (patch.owner?.id !== issue.owner || issue.away?.owner)) {
    isHere('owner')
    if (patch.owner) { next.owner = patch.owner.id; next.ownerName = patch.owner.name } else { delete next.owner; delete next.ownerName }
    entries.push(entryOf(stamp, 'owner', patch.owner ? `deu a issue para ${patch.owner.name}` : 'deixou a issue sem dono'))
  }
  if (patch.to !== undefined && (patch.to.id !== issue.to || issue.away?.to)) {
    isHere('to')
    next.to = patch.to.id; next.toName = patch.to.name
    entries.push(entryOf(stamp, 'set', `mudou para quem é a issue: de ${issue.toName} para ${patch.to.name}`))
  }
  if (patch.tags !== undefined) {
    const tags = tagsOf(patch.tags)
    if (tags.join('\n') !== issue.tags.join('\n')) { next.tags = tags; entries.push(entryOf(stamp, 'set', tags.length > 0 ? `mudou as etiquetas para ${tags.join(', ')}` : 'tirou as etiquetas')) }
  }
  if (patch.description) entries.push(entryOf(stamp, 'describe', typeof patch.description === 'string' ? patch.description : 'mudou a descrição'))
  return entries.length > 0 ? { issue: next, entries } : { issue, entries }
}

/**
 * Ties the issue to the channel `channel` (an id), moves it, or unties it (`undefined`). `names` says the room of a channel in the
 * words of the activity. What is already so counts as nothing: the same issue comes back, no entries. A tie or a move dates
 * `channelAt`; untying takes it out.
 */
export function setChannel(issue: Issue, channel: string | undefined, names: (id: string) => string, stamp: Stamp): IssueResult {
  if (channel === issue.channel) return { issue, entries: [] }
  const { channel: _was, channelAt: _tied, ...rest } = issue
  const next: Issue = { ...rest, ...(channel ? { channel, channelAt: stamp.at } : {}), ...touched(stamp) }
  const to = channel ? `#${names(channel)}` : ''
  const was = (id: string): string => { const name = names(id); return name === id && issue.away?.channel !== undefined ? roomWord(id, issue.away.channel) : `#${name}` }
  // "canal da mesa Site" says the word already.
  const from = issue.channel ? was(issue.channel).replace(/^(?=#)/, 'canal ') : ''
  const text = !issue.channel ? `ligou a issue ao canal ${to}` : !channel ? `desligou a issue do ${from}` : `trocou a issue do ${from} para ${to}`
  return { issue: next, entries: [entryOf(stamp, 'channel', text)] }
}

/**
 * Puts the issue in the desk `desk` (an id), moves it, or takes it out of every desk (`undefined`). `names` says a desk in the words of
 * the activity. What is already so counts as nothing. The owner is never looked at: changing the owner does not change the desk.
 */
export function setDesk(issue: Issue, desk: string | undefined, names: (id: string) => string, stamp: Stamp): IssueResult {
  // One of another machine has only a name here: it can be taken out, or changed for one of this machine.
  const away = issue.desk ? undefined : issue.deskName
  if (desk === issue.desk && away === undefined) return { issue, entries: [] }
  const { desk: _was, deskName: _name, ...rest } = issue
  const next: Issue = { ...rest, ...(desk ? { desk } : {}), ...touched(stamp) }
  const text = !issue.desk && desk ? (away === undefined ? `levou a issue para a mesa ${names(desk)}` : `trocou a issue da mesa ${away} para ${names(desk)}`) : !desk ? `tirou a issue da mesa ${away ?? names(issue.desk!)}` : `trocou a issue da mesa ${names(issue.desk!)} para ${names(desk)}`
  return { issue: next, entries: [entryOf(stamp, 'desk', text)] }
}

/** Closes the issue, whatever is still open in it (`openWork` tells what). What it still uses on the machine is `closeUsed`'s to say (used-rules.ts). */
export function closeIssue(issue: Issue, note: string | undefined, stamp: Stamp): IssueResult {
  if (issue.closedAt !== undefined) throw new IssueError('bad-state', `${issueThe(issue)} já está fechada, por ${issue.closedByName ?? issue.closedBy ?? 'alguém'} em ${issue.closedAt}; para voltar a ela use \`reopen\``)
  const words = longText(note, 'note')
  // A closed issue is not paused: closing settles it.
  const { pause: _paused, ...kept } = issue
  const outcome = words?.split('\n')[0]?.trim()
  return {
    issue: { ...kept, closedAt: stamp.at, closedBy: stamp.by, closedByName: stamp.byName, ...(outcome ? { closedNote: cut(outcome, LIMITS.title) } : {}), ...touched(stamp) },
    entries: [entryOf(stamp, 'close', `fechou a issue${words ? `: ${words}` : ''}`)],
  }
}

export function reopenIssue(issue: Issue, note: string | undefined, stamp: Stamp): IssueResult {
  if (issue.closedAt === undefined) throw new IssueError('bad-state', `${issueThe(issue)} já está aberta; para encerrá-la use \`close\``)
  const words = longText(note, 'note')
  const { closedAt: _at, closedBy: _by, closedByName: _name, closedNote: _note, ...open } = issue
  return { issue: { ...open, ...touched(stamp) }, entries: [entryOf(stamp, 'reopen', `reabriu a issue${words ? `: ${words}` : ''}`)] }
}

// ---- pauses ----------------------------------------------------------------------------------

export { PAUSE_NAME }
const PAUSE_VERB: Record<PauseKind, 'suspend' | 'hibernate'> = { suspended: 'suspend', hibernated: 'hibernate' }
const PAUSE_DONE: Record<PauseKind, string> = { suspended: 'suspendeu', hibernated: 'hibernou' }

/** When the pause says the issue may come back; `issue` is the number of the issue it waits for, when it waits for one. */
export interface BackIn { issue?: { id: string; number: number }; date?: string; phrase?: string }

/** A date as the person or the agent wrote it: a day or a moment, read by Date. */
export function wantBackDate(raw: string): string {
  const text = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}(T.+)?$/.test(text) || Number.isNaN(Date.parse(text))) {
    throw new IssueError('bad-arg', `back.date: veio ${JSON.stringify(cut(raw, 40))}; escreva um dia como 2026-12-20 ou um momento como 2026-12-20T09:00:00Z, ou ponha o texto em back.phrase`)
  }
  return text
}

/** "volta quando #5 fechar; a partir de 2026-12-20; <frase>": the words of the conditions that were given. */
export function backWords(back: { issue?: string | number; date?: string; phrase?: string } | undefined): string {
  if (!back) return ''
  const parts = [
    ...(back.issue === undefined ? [] : [`quando ${typeof back.issue === 'number' || /^\d+$/.test(back.issue) ? issueNo(Number(back.issue)) : back.issue} fechar`]), ...(back.date === undefined ? [] : [`a partir de ${back.date.slice(0, 10)}`]),
    ...(back.phrase === undefined ? [] : [back.phrase]),
  ]
  return parts.length === 0 ? '' : `volta ${parts.join('; ')}`
}

/** May a paused issue come back now? Another issue closed, or the date passed; the phrase never computes. `closed` says whether an issue id is closed. */
export function canReturn(pause: Pick<Pause, 'back'>, closed: (id: string) => boolean, now: number): boolean {
  const back = pause.back
  if (!back) return false
  if (back.issue !== undefined && closed(back.issue)) return true
  return back.date !== undefined && Date.parse(back.date) <= now
}

/**
 * Suspends or hibernates the issue, replacing a pause it has. A person may say nothing of why; an agent must, and the person is told
 * of what it did (the entry is marked for her). What is already so (same kind, reason, return and batch) counts as nothing.
 */
export function pauseIssue(issue: Issue, kind: PauseKind, o: { reason?: string; back?: BackIn; batch?: string }, stamp: Stamp): IssueResult {
  const verb = PAUSE_VERB[kind]
  if (issue.closedAt !== undefined) throw new IssueError('bad-state', `${issueThe(issue)} está fechada e não se pausa; abra-a de novo com \`reopen\` se ainda há o que fazer`)
  const reason = o.reason === undefined || o.reason.trim() === '' ? undefined : wantLine(o.reason, 'reason')
  const byAgent = stamp.by !== USER
  if (byAgent && reason === undefined) throw new IssueError('no-reason', `${verb}: um agente diz por que pausa; repita com reason (uma linha: o impedimento, a urgência ou o que falta) para ${issueNamed(issue)}`)
  const phrase = o.back?.phrase === undefined || o.back.phrase.trim() === '' ? undefined : wantLine(o.back.phrase, 'back.phrase')
  const date = o.back?.date === undefined || o.back.date.trim() === '' ? undefined : wantBackDate(o.back.date)
  if (o.back?.issue !== undefined && o.back.issue.id === issue.id) throw new IssueError('bad-arg', `back.issue: ${issueThe(issue)} não pode esperar por ela mesma; diga outra issue, uma data ou uma frase`)
  const back = { ...(o.back?.issue ? { issue: o.back.issue.id } : {}), ...(date ? { date } : {}), ...(phrase ? { phrase } : {}) }
  const pause: Pause = {
    kind, ...(reason ? { reason } : {}), ...(Object.keys(back).length > 0 ? { back } : {}),
    by: stamp.by, byName: stamp.byName, at: stamp.at, ...(o.batch ? { batch: o.batch } : {}),
  }
  const was = issue.pause
  if (was && was.kind === kind && was.reason === pause.reason && was.batch === pause.batch && JSON.stringify(was.back ?? {}) === JSON.stringify(pause.back ?? {})) return { issue, entries: [] }
  const words = backWords({ ...(o.back?.issue ? { issue: issueThe(o.back.issue) } : {}), ...(date ? { date } : {}), ...(phrase ? { phrase } : {}) })
  const text = `${PAUSE_DONE[kind]} a issue${reason ? `: ${reason}` : ''}${words ? `${reason ? '; ' : ': '}${words}` : ''}${was && was.kind !== kind ? ` (estava ${PAUSE_NAME[was.kind]})` : ''}`
  return { issue: { ...issue, pause, ...touched(stamp) }, entries: [byAgent ? forPersonEntry(stamp, verb, text) : entryOf(stamp, verb, text)] }
}

/** Takes the pause off. Closed or not paused: a refusal that says what to do. */
export function resumeIssue(issue: Issue, note: string | undefined, stamp: Stamp): IssueResult {
  if (issue.closedAt !== undefined) throw new IssueError('bad-state', `${issueThe(issue)} está fechada, não pausada; para voltar a ela use \`reopen\``)
  if (!issue.pause) throw new IssueError('not-paused', `${issueThe(issue)} não está pausada; veja as pausadas com \`list\` e \`pause: "any"\``)
  const words = longText(note, 'note')
  const { pause: _was, ...rest } = issue
  return { issue: { ...rest, ...touched(stamp) }, entries: [entryOf(stamp, 'resume', `retomou a issue (estava ${PAUSE_NAME[issue.pause.kind]})${words ? `: ${words}` : ''}`)] }
}

/** The person opened an issue an agent paused: the pause stops waiting for her. Nothing to see (a pause of hers, one already seen, none): nothing happens. */
export function seePause(issue: Issue, stamp: Stamp): IssueResult {
  if (issue.closedAt !== undefined || !pauseWaits(issue.pause)) return { issue, entries: [] }
  return { issue: { ...issue, pause: { ...issue.pause!, seen: true }, ...touched(stamp) }, entries: [entryOf(stamp, 'seen', `viu a ${PAUSE_NAME[issue.pause!.kind]}`)] }
}

// ---- what is computed ------------------------------------------------------------------------

type Open = Pick<Issue, 'closedAt' | 'pause' | 'to'>

/**
 * Where the issue is, from what its items say; never stored, so it cannot lie when somebody forgets to change it. In this order:
 * 1. `closed`: it has `closedAt`;
 * 2. `presenting`: there is a deliverable, every one is `delivered` or `approved`, and no live plan leaf is planned, doing or blocked:
 *    all is ready and nothing is pending, only the owner's closing is missing (an open question does not take it out);
 * 3. `doing`: somebody is working: a live leaf is `doing` or a live deliverable is `returned`; never when the issue is paused
 *    (suspended or hibernated);
 * 4. `impeded`: it started (`startedOf`) and nobody is working on it, whatever the reason: only blocked steps, an open question, a pause,
 *    or steps left with nothing registered. Who has the turn, and why, is `impededBy` (hold-view.ts);
 * 5. `planning`: it never started, or was taken back to planning. An open question leaves it here (it waits for the person all the same).
 * Parked things count for nothing. So an issue that started never goes back to `planning` by itself, only by `takeBackToPlanning`.
 */
export function stageOf(issue: Pick<Issue, 'closedAt' | 'pause' | 'started'>, doc: ItemsDoc, view: PlanView): Stage {
  if (issue.closedAt !== undefined) return 'closed'
  const live = doc.deliverables.filter((d) => d.state !== 'parked')
  const { planned, doing, blocked } = view.counts
  if (live.length > 0 && live.every((d) => d.state === 'delivered' || d.state === 'approved') && planned + doing + blocked === 0) return 'presenting'
  if (issue.pause === undefined && (doing > 0 || live.some((d) => d.state === 'returned'))) return 'doing'
  return startedOf(issue, doc, view) === false ? 'planning' : 'impeded'
}

// ---- the start -------------------------------------------------------------------------------

/** The states of a plan leaf, and of a deliverable, that only work leads to. */
const STARTED_STEP: ReadonlySet<PlanState> = new Set(['doing', 'done', 'blocked'])
const STARTED_DELIVERY: ReadonlySet<DeliverableState> = new Set(['delivered', 'returned', 'approved'])

/** When the issue started, or `false` while it has not (or was taken back to planning). The record says so; an old record has nothing and its items tell. */
export function startedOf(issue: Pick<Issue, 'started'>, doc: ItemsDoc, view: PlanView): string | false {
  if (issue.started !== undefined) return issue.started
  const times = [
    ...view.nodes.filter((n) => n.kids === 0 && STARTED_STEP.has(n.item.state)).map((n) => n.item.updated),
    ...doc.deliverables.filter((d) => d.deliveredAt !== undefined || STARTED_DELIVERY.has(d.state)).map((d) => d.deliveredAt ?? d.decidedAt ?? d.updated),
  ]
  return times.reduce<string | false>((min, t) => (min === false || t < min ? t : min), false)
}

/** A leaf became (or was born) doing, done or blocked, or a deliverable was delivered, returned or approved. Bringing a parked deliverable back is no work. */
function startsWork(before: ItemsDoc, after: ItemsDoc): boolean {
  const was = new Map<string, string>([...before.plan, ...before.deliverables].map((i) => [i.id, i.state]))
  return derivePlan(after.plan).nodes.some((n) => n.kids === 0 && STARTED_STEP.has(n.item.state) && was.get(n.item.id) !== n.item.state)
    || after.deliverables.some((d) => STARTED_DELIVERY.has(d.state) && was.get(d.id) !== d.state && was.get(d.id) !== 'parked')
}

/**
 * The issue after an act on its items. The start is set once, by the first act that starts it, and no later act moves it. An old
 * record gets what its items said BEFORE the act, so that an act taking that evidence away does not take the start with it.
 */
export function markStarted(issue: Issue, before: ItemsDoc, after: ItemsDoc, at: string): Issue {
  if (typeof issue.started === 'string') return issue
  const old = issue.started === undefined ? startedOf(issue, before, derivePlan(before.plan)) : false
  const started = old || (startsWork(before, after) ? at : false)
  return started ? { ...issue, started } : issue
}

/** What the activity says of the gesture below; `set` covers every property, so the notice to the owner knows this one by its text. */
const BACK_TO_PLANNING = 'voltou a issue a planejar'

/** The explicit gesture that takes a started issue back to planning, refused while a step is being done. Not started: nothing to take back. The impediments end with it, in the same act (`endHolds`). */
export function takeBackToPlanning(issue: Issue, doc: ItemsDoc, stamp: Stamp): IssueResult {
  const view = derivePlan(doc.plan)
  const doing = view.nodes.filter((n) => n.kids === 0 && n.state === 'doing')
  if (doing.length > 0) {
    const named = doing.slice(0, OPEN_LISTED).map((n) => `${n.item.id} ${quoted(n.item.text)}`).join(', ')
    throw new IssueError('bad-state', `há passo fazendo: ${named}${doing.length > OPEN_LISTED ? ` e mais ${doing.length - OPEN_LISTED}` : ''}; marque como done, blocked ou planned antes de voltar a issue a planejar`)
  }
  if (startedOf(issue, doc, view) === false) return { issue, entries: [] }
  return { issue: { ...issue, started: false, ...touched(stamp) }, entries: [entryOf(stamp, 'set', BACK_TO_PLANNING)] }
}

/** An agent paused the issue and the person has not opened it since: the pause itself waits for her. */
export const pauseWaits = (pause: Pick<Pause, 'by' | 'seen'> | undefined): boolean => pause !== undefined && pause.by !== USER && pause.seen !== true

/** How many things wait for the person: open questions, and what was delivered when the issue is for her. Closed: none. Paused: only the pause an agent made and she has not seen (one). */
export function withYouOf(issue: Open, doc: ItemsDoc): number {
  if (issue.closedAt !== undefined) return 0
  if (issue.pause !== undefined) return pauseWaits(issue.pause) ? 1 : 0
  const questions = doc.questions.filter((q) => q.state === 'open').length
  return questions + (issue.to === USER ? doc.deliverables.filter((d) => d.state === 'delivered').length : 0)
}

/** The state the screen shows: a deliverable not delivered yet goes as its milestone goes (a finished milestone is still `doing`: the delivery is missing). */
export function shownDeliverable(d: Deliverable, view: PlanView): DeliverableState | PlanState {
  const at = d.state === 'planned' && d.milestone !== undefined ? view.at.get(d.milestone) : undefined
  if (at === undefined) return d.state
  const state = view.nodes[at]!.state
  return state === 'done' ? 'doing' : state
}

/** The oldest moment something waits for the person, by the same rule as `withYouOf`; undefined when nothing does. */
export function askSinceOf(issue: Open, doc: ItemsDoc): string | undefined {
  if (withYouOf(issue, doc) === 0) return undefined
  if (issue.pause !== undefined) return issue.pause.at
  const times = [
    ...doc.questions.filter((q) => q.state === 'open').map((q) => q.at),
    ...(issue.to === USER ? doc.deliverables.filter((d) => d.state === 'delivered').map((d) => d.deliveredAt ?? d.updated) : []),
  ]
  return times.reduce<string | undefined>((min, t) => (min === undefined || t < min ? t : min), undefined)
}

/** The delivery that has waited for the person the longest, as the summary carries it; a closed issue, or one for an agent, has none. */
function oldestDelivery(issue: Open, doc: ItemsDoc): Summary['delivery'] {
  if (issue.closedAt !== undefined || issue.to !== USER) return undefined
  const since = (d: Deliverable): string => d.deliveredAt ?? d.updated
  let first: Deliverable | undefined
  for (const d of doc.deliverables) if (d.state === 'delivered' && (first === undefined || since(d) < since(first))) first = d
  return first && { id: first.id, text: first.text, ...(first.file ? { file: first.file } : {}) }
}

/** The issue as the list, the index and the event carry it: constant size, whatever the plan holds. */
export function summaryOf(issue: Issue, doc: ItemsDoc, view: PlanView): Summary {
  // Who made the last change: the items file's own stamp when it is the newer of the two files.
  const fromDoc = doc.updated >= issue.updated
  const lastId = fromDoc ? doc.updatedBy : issue.updatedBy
  const last = lastId ? { id: lastId, name: fromDoc ? doc.updatedByName : issue.updatedByName } : undefined
  const open = doc.questions.filter((q) => q.state === 'open')
  const since = issue.closedAt === undefined ? askSinceOf(issue, doc) : undefined
  const from = asList(doc.wf?.from)
  const delivery = oldestDelivery(issue, doc)
  const milestones = milestoneCounts(view)
  const used = doc.used.filter((u) => u.state === 'in-use').length
  const asked = doc.stopped?.nobody ? 0 : doc.stopped?.n
  const hold = issue.closedAt === undefined ? firstHold(view, doc.questions, issue.to === USER, asked) : undefined
  const count = (s: DeliverableState): number => doc.deliverables.filter((d) => d.state === s).length
  return {
    id: issue.id, number: issue.number, title: issue.title, stage: stageOf(issue, doc, view),
    ...(issue.pause ? { rest: issue.pause.kind, pause: issue.pause } : {}),
    ...(issue.owner ? { owner: issue.owner, ownerName: issue.ownerName ?? '' } : {}),
    to: issue.to, toName: issue.toName, openedBy: issue.openedBy, openedByName: issue.openedByName, tags: [...issue.tags],
    ...(issue.channel ? { channel: issue.channel, ...(issue.channelAt ? { channelAt: issue.channelAt } : {}) } : {}),
    ...(issue.desk ? { desk: issue.desk } : {}),
    created: issue.created, updated: issue.updated > doc.updated ? issue.updated : doc.updated,
    ...(last ? { updatedBy: last.id, ...(last.name ? { updatedByName: last.name } : {}) } : {}),
    ...(issue.closedAt ? { closedAt: issue.closedAt } : {}),
    withYou: withYouOf(issue, doc), questions: open.length,
    delivered: count('delivered'), approved: count('approved'), deliverables: doc.deliverables.length - count('parked'),
    counts: { ...view.counts },
    ...(milestones ? { milestones } : {}),
    ...(view.now ? { now: view.now.text } : {}),
    ...(open[0] ? { question: open[0].text } : {}),
    ...(delivery ? { delivery } : {}),
    ...(since ? { askSince: since } : {}),
    ...(issue.closedAt && issue.closedNote ? { outcome: issue.closedNote } : {}),
    ...(from.length > 0 ? { wfFrom: from } : {}),
    ...(used > 0 ? { used } : {}),
    started: startedOf(issue, doc, view) !== false,
    ...(hold ? { hold } : {}),
    ...(asked !== undefined && issue.closedAt === undefined ? { stopped: { calls: asked } } : {}),
    ...(issue.away ? { away: issue.away } : {}),
  }
}

/** What is not finished: open questions, live plan leaves not done, deliverables neither approved nor parked; and what was `left` on the machine. */
export interface OpenWork { questions: Question[]; plan: PlanItem[]; deliverables: Deliverable[]; left: Used[] }

export function openWork(doc: ItemsDoc, view: PlanView): OpenWork {
  return {
    questions: doc.questions.filter((q) => q.state === 'open'),
    plan: view.nodes.filter((n) => n.kids === 0 && n.state !== 'done' && n.state !== 'parked').map((n) => n.item),
    deliverables: doc.deliverables.filter((d) => d.state !== 'approved' && d.state !== 'parked'),
    left: doc.used.filter((u) => u.state === 'left'),
  }
}

const OPEN_LISTED = 5

/** The answer of `close`: what stays open, a line per kind, the first ones named. Empty when nothing does. */
export function openWorkLines(work: OpenWork): string[] {
  const line = (items: readonly { id: string; text: string }[], one: string, many: string): string[] => {
    if (items.length === 0) return []
    const rest = items.length - OPEN_LISTED
    const named = items.slice(0, OPEN_LISTED).map((i) => `${i.id} ${quoted(i.text)}`).join(', ')
    return [`${items.length} ${items.length === 1 ? one : many}: ${named}${rest > 0 ? ` e mais ${rest}` : ''}`]
  }
  return [
    ...line(work.questions, 'pergunta em aberto', 'perguntas em aberto'),
    ...line(work.plan, 'item do plano por terminar', 'itens do plano por terminar'),
    ...line(work.deliverables, 'entregável sem aprovação', 'entregáveis sem aprovação'),
    ...line(work.left, 'coisa deixada na máquina', 'coisas deixadas na máquina'),
  ]
}

// ---- notices ---------------------------------------------------------------------------------

export const NOTICE_WORDS_MAX = 600
/** The acts that wake the owner, and the one that wakes an agent the issue is for; so does an entry that says a step now waits for a question (`waits`). */
const OWNER_ACTS: ReadonlySet<string> = new Set<Act>(['resolve', 'approve', 'return', 'owner', 'describe', 'close', 'reopen', 'suspend', 'hibernate', 'resume', 'workflow', 'choose'])
const TO_ACTS: ReadonlySet<string> = new Set<Act>(['deliver'])

/** The person edits one thing of the plan, the deadline of an impediment (`movesDeadline` of item-rules.ts), and the owner works by it. */
const movedDeadline = (e: ActivityEntry): boolean => e.by === USER && e.act === 'edit' && e.item !== undefined && sectionOf(e.item) === 'plan'

/** The issue went back to planning, which ends its impediments: the owner stops waiting for them. */
const backToPlanning = (e: ActivityEntry): boolean => e.act === 'set' && e.text === BACK_TO_PLANNING

/** One fact for one agent. Lines of several facts, even of several issues, join as they are: each one names its issue and how to read it. */
export interface Notice { slot: string; line: string }

/** What the document says after an act that a line must carry. `doc`: the questions and the plan, for what ties one to the other. */
export interface NoticeFacts { allApproved: boolean; planLeft: number; /** What the milestones this act ended ask back of the owner (`endedWords`). */ ended?: string; doc?: Pick<ItemsDoc, 'questions' | 'plan'> }

/** `allApproved`: the open issue has nothing alive to check (a deliverable not parked, all approved, no open question); `planLeft`: the plan's leaves still to do, doing or blocked. */
export function approvalFacts(issue: Pick<Issue, 'closedAt'>, doc: ItemsDoc, view: PlanView): NoticeFacts {
  const alive = doc.deliverables.filter((d) => d.state !== 'parked')
  const allApproved = issue.closedAt === undefined && !doc.questions.some((q) => q.state === 'open') && alive.length > 0 && alive.every((d) => d.state === 'approved')
  return { allApproved, planLeft: openWork(doc, view).plan.length, doc }
}

/** What whom the issue is for reads when a step of the plan starts to wait for a question: the question, the step, why, the deadline and how to answer. */
function askedWords(no: string, e: ActivityEntry, doc: NoticeFacts['doc']): string | undefined {
  const q = doc?.questions.find((x) => x.id === e.waits)
  const step = doc?.plan.find((x) => x.id === e.item)
  if (!q || !step?.hold) return undefined
  const { reason, review } = step.hold
  const more = q.detail || q.suggestion || q.options || q.why || q.block ? `; o resto da pergunta está em issues_read ${JSON.stringify({ issue: no, item: q.id })}` : ''
  return `${e.byName} precisa da sua resposta: "${q.text}". A pergunta segura ${stepsWords([step])}, por este motivo: ${reason === q.text ? 'a própria pergunta' : reason.replace(/[.;\s]+$/, '')}. O prazo para rever é ${whenWords(review)}. → issues_resolve ${JSON.stringify({ issue: no, item: q.id, answer: 'a sua resposta' })}${more}`
}

/** What the owner reads after the answer to a question that holds steps: they stay blocked until the owner moves them. */
function answeredWords(no: string, question: string | undefined, doc: NoticeFacts['doc']): string {
  const steps = question === undefined || !doc ? undefined : stepsByQuestion(doc.plan).get(question)
  if (!steps) return ''
  const one = steps.length === 1
  return `. A pergunta segura ${stepsWords(steps)}, que ${one ? 'continua impedido' : 'continuam impedidos'}: agora é a sua vez de ${one ? 'pô-lo' : 'pô-los'} para andar, com issues_item ${JSON.stringify({ issue: no, ids: steps.map((s) => s.id), state: 'doing' })}`
}

/** Who must know of what an act recorded, and the line each gets. `issue` is as the act left it. Never the one who acted, never the person. */
export function noticesOf(issue: Pick<Issue, 'number' | 'title' | 'owner' | 'to' | 'away' | 'twin'> & { id?: string }, entries: readonly ActivityEntry[], facts?: NoticeFacts): Notice[] {
  const out: Notice[] = []
  // One of another machine hears of it there.
  const [owner, to] = [ownerHere(issue), toHere(issue)]
  // The act that hands the issue over already sends the new owner to read it, description included: one line only.
  let lastApprove = -1
  const handed = entries.some((e) => e.act === 'owner')
  for (const e of entries) {
    if (e.act === 'describe' && handed) continue
    const slot = OWNER_ACTS.has(e.act) || movedDeadline(e) || backToPlanning(e) ? owner : TO_ACTS.has(e.act) || e.waits !== undefined ? to : undefined
    if (slot === undefined || slot === USER || slot === e.by) continue
    if (e.waits !== undefined) {
      const asked = askedWords(issueRef(issue), e, facts?.doc)
      if (asked) out.push({ slot, line: `${issueThe(issue)} ${quoted(issue.title)} ${e.waits}: ${asked}` })
      continue
    }
    const read = `issues_read ${JSON.stringify({ issue: issueRef(issue), ...(e.item ? { item: e.item } : {}) })}${e.act === 'owner' ? '; você é o regente dela: carregue a skill conduct-issue; sem visão escrita, descubra qual é antes de escrever entregáveis' : ''}`
    const held = e.act === 'resolve' ? answeredWords(issueRef(issue), e.item, facts?.doc) : ''
    const said = cut(oneLine(e.text), NOTICE_WORDS_MAX)
    const fact = e.act === 'owner' ? 'passou a issue para você' : e.act === 'workflow' ? 'mudou o workflow; releia o workflow' : backToPlanning(e) ? `${said}: os impedimentos acabaram, e os passos que estavam impedidos voltaram para "a fazer"` : held ? `${said.replace(/\.$/, '')}${held}` : said
    out.push({ slot, line: `${issueThe(issue)} ${quoted(issue.title)}${e.item ? ` ${e.item}` : ''}: ${e.byName} ${fact} → ${read}` })
    if (e.act === 'approve') lastApprove = out.length - 1
  }
  if (facts?.allApproved && lastApprove >= 0) {
    const n = out[lastApprove]!
    out[lastApprove] = { ...n, line: `${n.line}${facts.planLeft === 0 ? `; tudo aprovado: feche com issues_close ${JSON.stringify({ issue: issueRef(issue) })}` : `; entregas aprovadas; o plano ainda ${facts.planLeft === 1 ? 'tem 1 item' : `tem ${facts.planLeft} itens`}: siga, ou marque o que já fez`}` }
  }
  const first = entries[0]
  if (facts?.ended && first && owner !== undefined && owner !== USER && owner !== first.by) {
    out.push({ slot: owner, line: `${issueThe(issue)} ${quoted(issue.title)}: ${first.byName} mexeu no plano; ${facts.ended} → issues_read ${JSON.stringify({ issue: issueRef(issue), section: 'used' })}` })
  }
  return out
}
