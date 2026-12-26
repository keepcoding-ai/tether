// Talking about an issue: the person's word about it (or about one of its items) straight to an agent's pane, and what the tether
// adds to a speech of a channel that cites an open question. A question is settled by talking, so whoever runs the issue closes it
// with what was agreed, and the person never writes the same answer twice: in the conversation and then in the question's field.
import { slotIsLive } from '../../../app/shared/agent-info.ts'
import type { DeliveryReceipt } from '../../../src/daemon/door/types.ts'
import { linkify } from '../../../app/shared/linkify.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import { IssueError, isTopicId, issueUrl, ITEM_ID_RE, listOf, USER, type Who } from '../rules.ts'
import type { ArgsOf } from '../schema.ts'
import { issueNamed, issueNo } from '../words.ts'
import { ownerHere } from '../away-rules.ts'
import { aboutIssue } from './notify.ts'
import { linkTo, resolveAgent, resolveIssue, type IssuesCtx } from './ops.ts'

/** The questions a line links to, as a citation carries them. */
const questionsIn = (line: string): { id: string; item: string }[] =>
  !line.includes('tether://issue/') ? [] : linkify(line, { os: 'windows', find: ['url'] }).flatMap((p) =>
    (p.kind === 'link' && p.target.kind === 'issue' && p.target.item !== undefined && ITEM_ID_RE.test(p.target.item) && !isTopicId(p.target.item) && listOf(p.target.item) === 'questions' ? [{ id: p.target.id, item: p.target.item }] : []))
/** The most questions of one speech that get their note. */
const MOST_NOTED = 3

/** The line for the owner (`issue`: its number, or its id while it has none or a twin has it too; `named`: how the words name it): which question, and that closing it with what is agreed is its own act. `tools` false: it may have only the CLI. */
export function settleNote(issue: number | string, item: string, tools: boolean, named = typeof issue === 'number' ? issueNo(issue) : issue): string {
  const cli = tools ? '' : ` ou node "$TETHER_CLI" issues resolve ${issue} ${item} "<o combinado>"`
  return `(do tether: é a pergunta aberta ${item} da sua issue ${named}. Quando vocês combinarem, resolva você com issues_resolve (issue ${issue}, item "${item}", answer: o combinado)${cli}; não peça para a pessoa preencher a caixa.)`
}

/** The links of the questions a speech cites (what the channel keeps of it until the aggregate goes out), in the order cited, once each. */
export const citedQuestions = (body: string): string[] => [...new Set(questionsIn(body).map((q) => issueUrl(q.id, q.item)))]

/**
 * The line an aggregate notice ("N falas novas") gets for `agent`: of the questions its speeches cited, those still open now in an issue
 * this agent owns, the first MOST_NOTED named (`#N qM`) and the rest as "+N". Nothing when none is. Only the owner costs a reading.
 */
export async function digestNote(ctx: IssuesCtx, agent: string, cites: readonly string[], tools: boolean): Promise<string | undefined> {
  const cited = new Map(cites.flatMap((url) => questionsIn(url)).map((q) => [issueUrl(q.id, q.item), q]))
  if (cited.size === 0) return undefined
  const mine = new Set((await ctx.store.list({ owner: agent, limit: 200 })).issues.flatMap((s) => (ownerHere(s) === undefined ? [] : [s.id])))
  const open: { id: string; number: number; twin?: true | undefined; item: string }[] = []
  for (const { id, item } of cited.values()) {
    if (!mine.has(id)) continue
    const { issue, doc } = await ctx.store.get(id)
    if (doc.questions.some((q) => q.id === item && q.state === 'open')) open.push({ id, number: issue.number, twin: issue.twin, item })
  }
  if (open.length === 0) return undefined
  const named = open.slice(0, MOST_NOTED).map((q) => `${issueNamed(q)} ${q.item}`).join(', ')
  const more = open.length > MOST_NOTED ? ` e +${open.length - MOST_NOTED}` : ''
  const cli = tools ? '' : ` (ou node "$TETHER_CLI" issues resolve <issue> <item> "<o combinado>")`
  return `Nelas há pergunta aberta da sua issue: ${named}${more}. Quando combinarem, resolva você com issues_resolve${cli}; não peça para a pessoa preencher a caixa.`
}

/**
 * `body` as `agent` gets it: under the line of each link to an open question of an issue this agent owns, the note. Any other body, and
 * one whose issue cannot be read, comes back as it was. Only the owner costs a reading from disk: who owns is in memory.
 */
export async function withQuestionNotes(ctx: IssuesCtx, agent: string, body: string, tools: boolean): Promise<string> {
  const lines = body.split('\n').map((line) => ({ line, cited: questionsIn(line) }))
  const cited = new Map(lines.flatMap((l) => l.cited).map((q) => [issueUrl(q.id, q.item), q]))
  if (cited.size === 0) return body
  const mine = new Set((await ctx.store.list({ owner: agent, limit: 200 })).issues.flatMap((s) => (ownerHere(s) === undefined ? [] : [s.id])))
  const notes = new Map<string, string>()
  for (const [url, { id, item }] of [...cited].slice(0, MOST_NOTED)) {
    if (!mine.has(id)) continue
    const { issue, doc } = await ctx.store.get(id)
    if (doc.questions.some((q) => q.id === item && q.state === 'open')) notes.set(url, settleNote(issue.twin ? id : issue.number || id, item, tools, issueNamed(issue)))
  }
  if (notes.size === 0) return body
  return lines.flatMap(({ line, cited: here }) => [line, ...here.flatMap((q) => {
    const url = issueUrl(q.id, q.item), note = notes.get(url)
    notes.delete(url)
    return note === undefined ? [] : [note]
  })]).join('\n')
}

/** What became of the person's word: `unsent`, it is written in the agent's box and was not sent. */
export interface Told { agent: string; name: string; state: DeliveryReceipt['state']; unsent?: true }

/** The person's word about the issue, or an item of it, to one agent: what she wrote and the address, in its pane, signed by her. */
export async function tellAgent(ctx: IssuesCtx, by: Who, a: ArgsOf<'discuss'>): Promise<Told> {
  if (!ctx.delivery) throw new IssueError('no-delivery', 'este tether não entrega mensagens aos agentes agora; fale pelo canal da issue')
  const { id } = await resolveIssue(ctx, a.issue)
  const agent = resolveAgent(ctx, a.agent)
  const slot = ctx.slots.get(agent.id)
  if (!slot || !slotIsLive(slot)) throw new IssueError('unknown-agent', `${agent.name} não está rodando; abra a guia dele e tente de novo`)
  const file = a.item === undefined ? undefined : attachmentName(a.item)
  if (file !== undefined && !(await ctx.store.attachments(id)).some((x) => x.name === file)) throw new IssueError('no-item', `a issue não tem o anexo ${JSON.stringify(file)}`)
  const url = file !== undefined ? issueUrl(id, a.item) : (await linkTo(ctx, { issue: id, ...(a.item === undefined ? {} : { item: a.item }) })).url
  const words = a.text?.trim() || (a.item === undefined ? 'Olha essa issue' : 'Olha esse item')
  const body = await withQuestionNotes(ctx, agent.id, `${words}\n${url}`, ctx.delivery.hasTools(agent.id))
  const r = await ctx.delivery.deliver(agent.id, { kind: 'message', from: { name: by.name, id: USER, role: 'user' }, body, about: aboutIssue(id, a.item) })
  if (r.state === 'dropped') throw new IssueError('unknown-agent', `o painel de ${agent.name} não existe mais`)
  return { agent: agent.id, name: agent.name, state: r.state, ...(r.unsent ? { unsent: true as const } : {}) }
}
