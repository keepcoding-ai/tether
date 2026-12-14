// Talking about an issue: the person's word about it (or about one of its items) straight to an agent's pane, and what the tether
// adds to a speech of a channel that cites an open question. A question is settled by talking, so whoever runs the issue closes it
// with what was agreed, and the person never writes the same answer twice: in the conversation and then in the question's field.
import { slotIsLive } from '../../../app/shared/agent-info.ts'
import type { DeliveryReceipt } from '../../../src/daemon/door/types.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import { IssueError, issueUrl, parseIssueRef, USER, type Who } from '../rules.ts'
import type { ArgsOf } from '../schema.ts'
import { linkTo, resolveAgent, resolveIssue, type IssuesCtx } from './ops.ts'

/** A link to a question, as a citation carries it. */
const QUESTION_LINK = /tether:\/\/issue\/[A-Za-z0-9_-]+\?item=q\d+/g
/** The most questions of one speech that get their note. */
const MOST_NOTED = 3

/** The line for the owner: which question, and that closing it with what is agreed is its own act. `tools` false: it may have only the CLI. */
export function settleNote(number: number, item: string, tools: boolean): string {
  const cli = tools ? '' : ` ou node "$TETHER_CLI" issues resolve ${number} ${item} "<o combinado>"`
  return `(do tether: é a pergunta aberta ${item} da sua issue#${number}. Quando vocês combinarem, resolva você com issues_resolve (issue ${number}, item "${item}", answer: o combinado)${cli}; não peça para a pessoa preencher a caixa.)`
}

/**
 * `body` as `agent` gets it: under the line of each link to an open question of an issue this agent owns, the note. Any other body, and
 * one whose issue cannot be read, comes back as it was. Only the owner costs a reading from disk: who owns is in memory.
 */
export async function withQuestionNotes(ctx: IssuesCtx, agent: string, body: string, tools: boolean): Promise<string> {
  const links = [...new Set(body.match(QUESTION_LINK) ?? [])].slice(0, MOST_NOTED)
  if (links.length === 0) return body
  const mine = new Set((await ctx.store.list({ owner: agent, limit: 200 })).issues.map((s) => s.id))
  const notes = new Map<string, string>()
  for (const link of links) {
    const ref = parseIssueRef(link)
    if (ref.id === undefined || ref.item === undefined || !mine.has(ref.id)) continue
    const { issue, doc } = await ctx.store.get(ref.id)
    if (doc.questions.some((q) => q.id === ref.item && q.state === 'open')) notes.set(link, settleNote(issue.number, ref.item, tools))
  }
  if (notes.size === 0) return body
  return body.split('\n').flatMap((line) => {
    const told = (line.match(QUESTION_LINK) ?? []).flatMap((l) => { const n = notes.get(l); notes.delete(l); return n === undefined ? [] : [n] })
    return [line, ...told]
  }).join('\n')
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
  const r = await ctx.delivery.deliver(agent.id, { kind: 'message', from: { name: by.name, id: USER, role: 'user' }, body })
  if (r.state === 'dropped') throw new IssueError('unknown-agent', `o painel de ${agent.name} não existe mais`)
  return { agent: agent.id, name: agent.name, state: r.state, ...(r.unsent ? { unsent: true as const } : {}) }
}
