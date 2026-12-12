// The operations of the issues, one per act, which the verbs of the agents and the requests of the screen both call: arguments
// already read by `readArgs`, data back, refusals as IssueError. Here the references become ids (an issue by number, id or
// link; an agent by slot id or name) and whoever must know of the act is told. The rules are in the pure files, the disk in
// store.ts.
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import { applyItem, approve, askQuestion, deliver, resolveQuestion, returnDeliverable } from '../item-rules.ts'
import { applyOutline } from '../outline-rules.ts'
import { derivePlan } from '../plan-walk.ts'
import { approvalFacts, closeIssue, IssueError, issueUrl, openWork, parseIssueRef, reopenIssue, setIssue, USER, type OpenWork, type Who } from '../rules.ts'
import { SECTIONS, type ActivityEntry, type ArgsOf, type ChangedItem, type IssueDocument, type Summary } from '../schema.ts'
import type { Notifier } from './notify.ts'
import type { Acted, ActivityRead, IssuesStore, ItemsRule, ListPage } from './store.ts'

export interface IssuesCtx {
  store: IssuesStore
  slots: Pick<TetherDaemon['slots'], 'get' | 'list'>
  /** The channels once open, which know the person's name; undefined while they are off. */
  channels(): Promise<{ nameOf(id: string): string }> | undefined
  notifier: Pick<Notifier, 'tell'>
}

// ---- who ---------------------------------------------------------------------------------------

const personOf = async (ctx: IssuesCtx): Promise<Who> => ({ id: USER, name: (await ctx.channels())?.nameOf(USER) ?? 'usuário' })

/** The author of an act: the person, or the agent of a slot (by its tab's name). */
export async function authorOf(ctx: IssuesCtx, who: string): Promise<Who> {
  if (who === USER) return personOf(ctx)
  const s = ctx.slots.get(who)
  return { id: who, name: s ? slotTitle(s) : who }
}

const isAgentSlot = (s: SlotState): boolean => s.kind !== 'shell'
const whoOf = (s: SlotState): Who => ({ id: s.slotId, name: slotTitle(s) })

/** An agent by its slot id, else by a name only one live agent has. */
export function resolveAgent(ctx: IssuesCtx, ref: string): Who {
  const byId = ctx.slots.get(ref)
  if (byId && isAgentSlot(byId)) return whoOf(byId)
  const named = ctx.slots.list().filter((s) => isAgentSlot(s) && slotIsLive(s) && slotTitle(s) === ref)
  if (named.length > 1) throw new IssueError('ambiguous', `${named.length} agentes vivos se chamam "${ref}"; diga qual pelo id do painel: ${named.map((s) => s.slotId).join(', ')}`)
  if (named.length === 0) throw new IssueError('unknown-agent', `nenhum agente vivo se chama "${ref}" nem tem esse id de painel; confira o nome na guia dele`)
  return whoOf(named[0]!)
}

/** Who an issue is for: `user`, or an empty one, is the person. */
const resolveTo = async (ctx: IssuesCtx, ref: string): Promise<Who> => (ref === USER || ref === '' ? personOf(ctx) : resolveAgent(ctx, ref))

/** An agent to filter by: one that is gone still has issues, so what names nobody alive is taken as the id it had. */
function agentFilter(ctx: IssuesCtx, ref: string): string {
  if (ref === USER) return USER
  try { return resolveAgent(ctx, ref).id } catch (e) {
    if (e instanceof IssueError && e.code === 'unknown-agent') return ref
    throw e
  }
}

// ---- which issue -------------------------------------------------------------------------------

type Ref = string | number

/** The id of an issue named in any form, and the item its link points to. That an id exists is for whoever reads its files. */
export async function resolveIssue(ctx: IssuesCtx, ref: Ref): Promise<{ id: string; item?: string }> {
  const r = parseIssueRef(ref)
  await ctx.store.ready
  const id = r.id ?? ctx.store.idOfNumber(r.number)
  if (id === undefined) throw new IssueError('no-issue', `não existe issue#${r.number}; veja as que existem com \`list\` (com closed, também as fechadas)`)
  return { id, ...(r.item === undefined ? {} : { item: r.item }) }
}

// ---- reading -----------------------------------------------------------------------------------

export async function listIssues(ctx: IssuesCtx, a: ArgsOf<'list'>): Promise<ListPage> {
  return ctx.store.list({
    ...a, ...(a.owner === undefined ? {} : { owner: agentFilter(ctx, a.owner) }), ...(a.to === undefined ? {} : { to: agentFilter(ctx, a.to) }),
  })
}

/** The whole issue; `item` is the one a link pointed to. What of it an agent sees is the verb's to choose. */
export async function readDocument(ctx: IssuesCtx, ref: Ref): Promise<IssueDocument & { item?: string }> {
  const { id, item } = await resolveIssue(ctx, ref)
  const { summary, description, doc: { rev, questions, plan, yours, deliverables } } = await ctx.store.get(id)
  return { summary, description, rev, questions, plan, yours, deliverables, ...(item === undefined ? {} : { item }) }
}

export async function readActivity(ctx: IssuesCtx, a: ArgsOf<'activity'>): Promise<ActivityRead[]> {
  return ctx.store.activity((await resolveIssue(ctx, a.issue)).id, a)
}

/** The address of an issue, or of one of its items, checked to exist. */
export async function linkTo(ctx: IssuesCtx, a: ArgsOf<'link'>): Promise<{ id: string; number: number; item?: string; url: string }> {
  const ref = await resolveIssue(ctx, a.issue)
  const item = a.item ?? ref.item
  const { issue, doc } = await ctx.store.get(ref.id)
  if (item !== undefined && !SECTIONS.some((s) => doc[s].some((i) => i.id === item))) throw new IssueError('no-item', `${item} não existe na issue#${issue.number}; veja os ids com \`read\``)
  return { id: issue.id, number: issue.number, ...(item === undefined ? {} : { item }), url: issueUrl(issue.id, item) }
}

// ---- acts --------------------------------------------------------------------------------------

/** What an act did: the issue's summary after it, the items it touched and the lines it wrote in the activity. `acted` false: everything already was so. */
export interface ActOutcome { acted: boolean; summary: Summary; rev: number; items: ChangedItem[]; removed: string[]; entries: readonly ActivityEntry[] }

/** Tells whoever must know of an act, and gives its outcome. */
function finish(ctx: IssuesCtx, r: Acted): ActOutcome {
  ctx.notifier.tell(r.issue, r.entries, approvalFacts(r.issue, r.doc, derivePlan(r.doc.plan)))
  return { acted: r.entries.length > 0, summary: r.summary, rev: r.doc.rev, items: r.changed, removed: r.removed, entries: r.entries }
}

async function actOnItems(ctx: IssuesCtx, by: Who, ref: Ref, rule: ItemsRule): Promise<ActOutcome> {
  return finish(ctx, await ctx.store.actOnItems((await resolveIssue(ctx, ref)).id, by, rule))
}

export async function createIssue(ctx: IssuesCtx, by: Who, { owner, to, ...rest }: ArgsOf<'create'>): Promise<ActOutcome> {
  return finish(ctx, await ctx.store.create({
    ...rest, person: await personOf(ctx), ...(owner ? { owner: resolveAgent(ctx, owner) } : {}), ...(to ? { to: await resolveTo(ctx, to) } : {}),
  }, by))
}

/** The issue's own properties. `owner: ""` leaves it with nobody; `to: ""` makes it for the person. */
export async function setProperties(ctx: IssuesCtx, by: Who, a: ArgsOf<'set'>): Promise<ActOutcome> {
  const { issue: ref, title, description, tags } = a
  if ([title, description, tags, a.owner, a.to].every((v) => v === undefined)) throw new IssueError('bad-arg', 'set: não diz o que mudar; use title, description, owner, to ou tags')
  const { id } = await resolveIssue(ctx, ref)
  const owner = a.owner === undefined ? undefined : a.owner === '' ? null : resolveAgent(ctx, a.owner)
  const to = a.to === undefined ? undefined : await resolveTo(ctx, a.to)
  return finish(ctx, await ctx.store.actOnIssue(id, by, (cur, stamp) => ({
    ...setIssue(cur.issue, { title, owner, to, tags, description: description !== undefined && description !== cur.description }, stamp), description,
  })))
}

export const addPlan = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'plan'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => applyOutline(doc, a, stamp))

export const changeItems = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'item'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => applyItem(doc, a, stamp))

export const ask = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'ask'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => askQuestion(doc, a, stamp))

/** Resolves a question, or opens it again (`reopen`). */
export const resolve = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'resolve'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => resolveQuestion(doc, a, stamp))

export const deliverItem = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'deliver'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => deliver(doc, a, stamp))

export const approveItems = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'approve'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, { to }) => approve(doc, a, stamp, to))

export const returnItem = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'return'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, { to }) => returnDeliverable(doc, a, stamp, to))

/** Closes the issue and says what stays open in it. */
export async function close(ctx: IssuesCtx, by: Who, a: ArgsOf<'close'>): Promise<ActOutcome & { open: OpenWork }> {
  const { id } = await resolveIssue(ctx, a.issue)
  const r = await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => closeIssue(issue, a.note, stamp))
  return { ...finish(ctx, r), open: openWork(r.doc, derivePlan(r.doc.plan)) }
}

export async function reopen(ctx: IssuesCtx, by: Who, a: ArgsOf<'reopen'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  return finish(ctx, await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => reopenIssue(issue, a.note, stamp)))
}
