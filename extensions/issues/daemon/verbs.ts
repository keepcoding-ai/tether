// The verbs of the `issues` namespace: what any agent does with issues. Each is registered with the door (both exits: MCP tool
// `mcp__tether__issues_<name>` and CLI `tether issues <name>`) over the operations of ops.ts, and shares the handling of the other
// namespaces: a refusal with a `code` is the verb's error result, the same on both exits; a caller without the proof of identity
// is refused with `not-proven` before the verb runs, unless the call is a pure read (`IssueVerbDef.needsProof`), which runs and
// leaves marked `proven: false`. The arguments are `ARGS` of schema.ts: the input schema is derived from it
// (src/core/json-schema.ts), and each call is read by `readArgs`, so no argument is defined twice. Each act answers briefly: what changed,
// #N and the ids it touched, never the plan.
import { slotTitle } from '../../../app/shared/agent-info.ts'
import { oneLine } from '../../../app/shared/records/ids.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon, VerbCaller, VerbResult } from '../../../src/daemon/ext-api.ts'
import { fail, failOf, ok } from '../../channels/daemon/verbs/common.ts'
import { actsAsPerson, seenBy, sightOf, unscoped, type SightApi } from '../../channels/daemon/sight.ts'
import { VERB_NS } from '../manifest.ts'
import { OUTLINE_HELP } from '../outline-rules.ts'
import { STAGE_MANY, STAGE_NAME, issueNo } from '../words.ts'
import { cut, issueUrl, openWorkLines, PAUSE_NAME, type Who } from '../rules.ts'
import { everyWords, whenWords } from '../hold-view.ts'
import { ARGS, readArgs, STAGES, type ArgsName, type ArgsOf, type Hold, type Summary } from '../schema.ts'
import { endedWords } from '../used-rules.ts'
import { CLEAN_VERB } from './clean.ts'
import { inputSchemaOf } from '../../../src/core/json-schema.ts'
import * as ops from './ops.ts'
import { ACTIVITY_LINES, activityText, agentText, defaultRead, fullRead, hasPlanLines, itemText, PLAN_LEGEND, sectionText, toText } from './read-view.ts'
import type { ListPage } from './store.ts'

/** The verbs: `activity` of ARGS is the screen's, and `read` covers it for the agents. */
export type VerbName = Exclude<ArgsName, 'activity'>

export interface IssueVerbDef<N extends VerbName = VerbName> {
  name: N
  /** For the agent (English, like the other namespaces' tools). */
  description: string
  /** For `tether help` (Portuguese). */
  help: string
  /** A sentence for the arguments that need one, by name. */
  docs: Readonly<Record<string, string>>
  positional?: readonly string[]
  /** Offered to beings, or only to one with the person's power; and what the act does beyond the caller's panes, with the arguments that name what it is on (VerbContribution). */
  beings: true | 'total'
  houseEffect?: string
  houseTargets?: readonly (keyof ArgsOf<N> & string)[]
  /** The text carries everything the agent needs: the MCP door omits the data block (the CLI `--json` keeps it). Only `list` and `read`. */
  textComplete?: boolean
  /**
   * Whether the call needs the caller's proof of identity: anyone may name another's slot, so only a pure read runs without it
   * (verbs.ts refuses the rest). Required, so a new verb has to say it; a function decides by the raw arguments.
   */
  needsProof: boolean | ((args: Record<string, unknown>) => boolean)
  run(ctx: ops.IssuesCtx, by: Who, args: ArgsOf<N>): Promise<VerbResult>
}

const REF = 'The issue: its number (`12`, `#12`), its id (`i_ab12cd3`) or a `tether://issue/…` link.'
const IDS = 'Ids as `read` shows them: q (question), p (plan), y (the person\'s), d (deliverable) and a number.'
const PAUSE_DOCS = {
  issue: REF, filter: 'Instead of one issue: the same filter as `issues_list` (at least one criterion). All it matches are paused and share one batch.',
  reason: 'One line: why. Required when you are an agent; optional for the person.',
  back: 'When it may come back: `{issue?, date?, phrase?}`: another issue (it may come back when that one closes), a date (`2026-12-20`) or words (shown, never computed).',
}
const TOPICS = 'Deliverable: the topics of the vision it serves, `["v1", "v3"]`; kept with its reason; `[]` unlinks it.'
const PLAN_ORDER ='Plan items are written by agents only; the person talks about them with the agent.'

// ---- what an act answers -----------------------------------------------------------------------

/** Ids named in an answer: all the first ones in the text, up to this many in the data. */
const IDS_IN_TEXT = 8
const IDS_IN_DATA = 50
const ENTRIES_IN_TEXT = 4

/** The last line of an answer that makes the caller the owner: the role comes with the issue. */
const CONDUCTOR_LINE = 'Você é o regente desta issue: carregue a skill conduct-issue e parta da visão de quem a pediu; se ela não está escrita aqui, descubra-a antes dos entregáveis.'

const named = (s: Pick<Summary, 'number' | 'id'>): string => `${issueNo(s.number)} (${s.id})`

/** What an act answers: what changed (the activity's own words), the items it touched, the revision. */
function answer(o: ops.ActOutcome, extra: Record<string, unknown> = {}, tail?: string): VerbResult {
  const { summary: s } = o
  const items = o.items.map((i) => i.id)
  const ended = endedWords(o.ended ?? [])
  const entries = o.entries.slice(0, ENTRIES_IN_TEXT).map((e) => cut(oneLine(e.text), 200))
  const changed = o.acted ? `${entries.join('; ')}${o.entries.length > ENTRIES_IN_TEXT ? `; e mais ${o.entries.length - ENTRIES_IN_TEXT}` : ''}` : 'nada mudou; já estava assim'
  const lines = [
    `${named(s)} · rev ${o.rev}: ${changed}.`,
    ...items.length > 0 ? [`Itens: ${items.slice(0, IDS_IN_TEXT).join(', ')}${items.length > IDS_IN_TEXT ? ` e mais ${items.length - IDS_IN_TEXT}` : ''}.`] : [],
    ...o.removed.length > 0 ? [`Tirados: ${o.removed.join(', ')}.`] : [],
    ...tail ? [tail] : [],
    ...ended ? [`Atenção: ${ended}`] : [],
  ]
  return ok(lines.join('\n'), {
    issue: s.id, number: s.number, stage: s.stage, rev: o.rev, acted: o.acted, items: items.slice(0, IDS_IN_DATA), ...items.length > IDS_IN_DATA ? { itemsMore: items.length - IDS_IN_DATA } : {},
    removed: o.removed, ...o.ended ? { ended: o.ended.map((m) => ({ milestone: m.id, how: m.how, used: m.used.map((u) => u.id) })) } : {}, ...extra,
  })
}

/** The deadline an impediment was left with, and how it changes. `suggested`: nobody said one. */
const reviewLine = (hold: Hold, suggested: boolean): string =>
  `Prazo para rever: ${whenWords(hold.review)}${suggested ? ` (sugerido: ${everyWords(hold.every)})` : ''}; para mudar, hold {"review":"3h"} no mesmo passo. O tether chama o dono ${hold.wait.date ? 'no prazo' : 'quando a espera acabar, ou no prazo'}: não fique esperando em laço.`

/** What a pause or a resume answers: how many it took, the batch they share, what was left as it was and what was refused. */
function pauseAnswer(o: ops.PauseOutcome, done: string): VerbResult {
  const only = o.outcomes.length === 1 && o.batch === undefined && o.refused.length === 0 ? o.outcomes[0]! : undefined
  if (only) return answer(only, { took: o.took })
  const taken = o.outcomes.filter((x) => x.acted).map((x) => `${issueNo(x.summary.number)}`)
  const lines = [
    `${o.took} ${o.took === 1 ? 'issue' : 'issues'} ${done}${o.batch ? ` no lote ${o.batch}` : ''}${taken.length > 0 ? `: ${taken.slice(0, IDS_IN_TEXT).join(', ')}${taken.length > IDS_IN_TEXT ? ` e mais ${taken.length - IDS_IN_TEXT}` : ''}` : ''}.`,
    ...o.skipped > 0 ? [`${o.skipped} já estavam assim e ficaram como estavam.`] : [],
    ...o.refused.length > 0 ? [`${o.refused.length} recusadas: ${o.refused.slice(0, 3).map((r) => `${issueNo(r.number)}: ${cut(oneLine(r.why), 160)}`).join('; ')}.`] : [],
    ...o.batch ? [`Para desfazer o lote: issues_resume ${JSON.stringify({ batch: o.batch })}.`] : [],
  ]
  return ok(lines.join('\n'), {
    took: o.took, skipped: o.skipped, ...o.batch ? { batch: o.batch } : {}, refused: o.refused,
    issues: o.outcomes.filter((x) => x.acted).slice(0, IDS_IN_DATA).map((x) => ({ issue: x.summary.id, number: x.summary.number, ...x.summary.pause ? { pause: x.summary.pause.kind } : {} })),
  })
}

// ---- reading verbs -----------------------------------------------------------------------------

const rowOf = (s: Summary): Record<string, unknown> => ({
  id: s.id, number: s.number, title: s.title, stage: s.stage, owner: s.owner, ownerName: s.ownerName, to: s.to, toName: s.toName, withYou: s.withYou, tags: s.tags, updated: s.updated,
  ...s.pause ? { pause: s.pause } : {},
})

function listLine(s: Summary): string {
  const bits = [STAGE_NAME[s.stage], `dono ${agentText(s.owner, s.ownerName)}`, `para ${toText(s)}`, ...s.pause ? [`${PAUSE_NAME[s.pause.kind]}${s.pause.canReturn ? ' (pode voltar)' : ''}`] : [], ...s.withYou > 0 ? [`espera a pessoa: ${s.withYou}`] : [], ...s.tags.length > 0 ? [s.tags.join(', ')] : []]
  return `${issueNo(s.number)} (${s.id}) ${JSON.stringify(s.title)} · ${bits.join(' · ')}${s.now ? ` · agora: ${cut(s.now, 80)}` : ''}`
}

function listAnswer(page: ListPage): VerbResult {
  const c = page.counts
  const lines = [
    `${page.total} issues${page.issues.length < page.total ? ` (mostrando ${page.issues.length})` : ''}. Por fase (com os mesmos filtros): ${STAGES.map((k) => `${STAGE_MANY[k]} ${c[k]}`).join(', ')}.`,
    ...page.issues.map(listLine),
    ...page.next ? [`Há mais: repita com cursor "${page.next}".`] : [],
    ...(page.hibernated ?? 0) > 0 ? [`${page.hibernated} hibernada(s) fora desta lista; veja com pause "hibernated" (ou "any" para todas as pausadas).`] : [],
    ...page.broken > 0 ? [`${page.broken} pasta(s) de issue ficaram fora da lista por arquivo inválido; o log do tether diz quais.`] : [],
  ]
  return ok(lines.join('\n'), { total: page.total, counts: c, issues: page.issues.map(rowOf), ...page.next ? { next: page.next } : {}, hibernated: page.hibernated ?? 0, broken: page.broken })
}

/** The line that brings the role back, for the owner of an open issue, at the end of the plain read and of the whole-issue read only. */
const conductorTail = (s: Pick<Summary, 'owner' | 'stage'>, by: Who): string => (s.owner === by.id && s.stage !== 'closed' ? `\n${CONDUCTOR_LINE}` : '')

async function readVerb(ctx: ops.IssuesCtx, by: Who, a: ArgsOf<'read'>): Promise<VerbResult> {
  const doc = await ops.readDocument(ctx, a.issue)
  const item = a.item ?? doc.item
  const extras = await ops.readExtras(ctx, doc.summary, doc)
  const channel = await ops.channelLine(ctx, doc.summary.channel)
  if (a.all) {
    return ok(`${fullRead(doc, channel, extras)}${conductorTail(doc.summary, by)}`, { issue: doc.summary.id, number: doc.summary.number, rev: doc.rev, summary: doc.summary, questions: doc.questions, plan: doc.plan, yours: doc.yours, deliverables: doc.deliverables, workflow: doc.workflow, dev: doc.dev, used: doc.used ?? [], ...doc.wf ? { wf: doc.wf } : {}, ...doc.attachments?.length ? { attachments: doc.attachments } : {} })
  }
  const parts: string[] = []
  const data: Record<string, unknown> = { issue: doc.summary.id, number: doc.summary.number, rev: doc.rev, summary: doc.summary, ...doc.attachments?.length ? { attachments: doc.attachments } : {} }
  if (item !== undefined) {
    parts.push(itemText(doc, item, extras))
    data.item = item
    // The block's text is read only here: the item was asked for by its id.
    const block = await ops.blockOf(ctx, doc, item)
    if (block !== undefined) { parts.push(`Bloco de ${item}:\n${block}`); data.block = block }
  }
  if (a.section !== undefined) {
    parts.push(`${a.section}:\n${sectionText(doc, a.section, false, extras)}`)
    data[a.section] = doc[a.section]
  }
  if (a.activity) {
    const entries = await ops.readActivity(ctx, { issue: doc.summary.id, limit: ACTIVITY_LINES })
    parts.push(`Atividade (a mais nova primeiro):\n${activityText(entries)}`)
    data.activity = entries
  }
  // The plain read is what an owner makes when it comes back (after a compaction): the role comes with it.
  if (parts.length === 0) return ok(`${defaultRead(doc, channel, extras)}${conductorTail(doc.summary, by)}`, data)
  if (hasPlanLines(doc, item, a.section)) parts.push(PLAN_LEGEND)
  return ok(`${issueNo(doc.summary.number)} ${JSON.stringify(doc.summary.title)} (${doc.summary.id}) · rev ${doc.rev}\n${parts.join('\n\n')}`, data)
}

// ---- the verbs ---------------------------------------------------------------------------------

/** Keeps each verb's `run` typed by its own arguments while the list holds them all. */
const verb = <N extends VerbName>(def: IssueVerbDef<N>): IssueVerbDef => def as unknown as IssueVerbDef

export const ISSUE_VERBS: readonly IssueVerbDef[] = [
  verb({
    name: 'create',
    beings: true,
    houseEffect: 'It is a new issue on the person\'s screen; the owner and the room named are told.',
    houseTargets: ['title', 'owner', 'to', 'channel', 'desk'],
    needsProof: true,
    description: `Open an issue: a subject the person and agents settle together, with an owner agent (you, by default), questions, your plan, what is left for the person and the deliverables, which she approves or gives back. Open one only when the person asks; check \`issues_list\` first for one that already covers it. \`vision\` is the vision of whom the issue is for (\`to\`), in that person's own words: whoever receives the issue knows only what is written, and the deliverables are the pieces that make it material. \`plan\` is the way to build them, an outline: ${OUTLINE_HELP}. Answers its number and id.`,
    help: 'Abre uma issue: <título> (--vision, --description, --owner, --to, --tags, --channel, --desk, --plan, --deliverables em JSON).',
    docs: {
      title: 'One line, what the issue is about.', vision: 'One sentence that says the whole, as a fact in the present (the thing, or who it serves, as the subject; never "eu quero"), then the topics in lines `- v1: <Label>. <a fact of that future>`, each understood alone, in the PO\'s words, without the solution. Kept at the start of the description, under `## Visão`.',
      description: 'Markdown: the rest of what is wanted and why.',
      owner: 'The agent that carries it: slot id or the unique name of a live agent. Default: you.', to: 'Who it is for and approves or gives back the deliverables: `user` (the person, the default) or an agent.',
      tags: 'Short labels.', channel: 'A channel to tie it to: the room name (`obra`, `#obra`) or its id. When the request came in a channel, pass that room; the owner joins it.', workflow: 'A shared workflow (name or id): the issue starts with its rules (`issues_workflow` op list shows them).', desk: 'The desk (its id) the issue lives in. Default: the desk your own pane is in, taken once, now; the person\'s own issues have none. See the ids with `agents_list`.', plan: `The first plan, as an outline: ${OUTLINE_HELP}.`, deliverables: 'The pieces that make the vision material: `[{text, description, passlist, why?, milestone?, topics?}]`; `text` is the name, which says which piece it is; `description` says what it is; `passlist` is the set of checks, defined together with the deliverable, that the agent runs on the finished piece to confirm that it matches what was planned (`["…", "…"]`); `topics` says which topics of the vision it serves (`["v2"]`).',
    },
    positional: ['title'],
    async run(ctx, by, a) {
      const o = await ops.createIssue(ctx, by, a)
      return answer(o, { url: issueUrl(o.summary.id) }, o.summary.owner === by.id ? CONDUCTOR_LINE : undefined)
    },
  }),
  verb({
    name: 'list',
    beings: true,
    needsProof: false,
    description: 'List issues, newest change first: the open ones by default (`closed: true` adds the closed ones, `stage` picks stages). `text` searches title, tags, owner and number. Answers the total, the count by stage (with the same filters) and a page; `cursor` is the `next` of the previous answer.',
    help: 'Lista issues: [texto] (--stage, --owner, --to, --tag, --with-you, --channel, --desk, --workflow, --pause, --batch, --can-return, --closed, --limit, --cursor).',
    docs: {
      pause: 'Only paused ones: `suspended`, `hibernated` or `any` (both). Hibernated issues are left out of the default list and counts; this asks for them.', batch: 'Only the ones a single call with a filter paused: the batch id it answered.',
      canReturn: 'true: only paused ones that may come back now (the issue they wait for closed, or their date passed); false: paused ones that may not.',
      text: 'Words that all appear in the title, tags, owner or number (`#12`); accents and case do not matter.', stage: 'Only these stages: planning (never started), impeded (started and nobody is working on it: an impeded step, an open question, suspended, or stopped), doing (a step is doing, or a delivery came back), presenting, closed.',
      owner: 'An agent: slot id or unique name.', to: 'An agent or `user`: who the issue is for.', tag: 'One tag.', with_you: 'Only those with something waiting for the person.', channel: 'Only those tied to this channel: room name or id.', desk: 'Only those that live in this desk: its id.', workflow: 'Only those that follow this shared workflow: its id (open and closed ones).',
      closed: 'Include the closed ones (default: only open).', limit: 'Page size, 1 to 200 (default 50).', cursor: 'The `next` of the previous page.',
    },
    positional: ['text'],
    textComplete: true,
    async run(ctx, _by, a) { return listAnswer(await ops.listIssues(ctx, a)) },
  }),
  verb({
    name: 'read',
    beings: true,
    needsProof: false,
    description: 'Read an issue. The default is short and does not grow with the plan: properties, what waits for the person, what was returned, the milestones in progress with the lines still to do, and the rest counted. For more: `item` (one item; a plan item brings its branch), `section` (one whole list), `activity` (the last entries) or `all` (everything). A blocked step says why, the way out and what makes the tether call the owner to review it.',
    help: 'Lê uma issue: <issue> [item] (--section, --activity, --all).',
    docs: {
      issue: REF, item: `One item with all its fields. ${IDS} A deliverable (\`item: "d1"\`) brings its passlist with the ids of the checks. A topic of the vision (v1) brings the deliverables that serve it, and \`file:<name>\` an attachment with its block.`, section: 'One whole list: questions, plan, yours, deliverables, workflow, dev, or used (what the issue has raised on the machine).', activity: `The last ${ACTIVITY_LINES} entries of the activity, who did what.`,
      all: 'The whole issue, no cuts (can be long).',
    },
    positional: ['issue', 'item'],
    textComplete: true,
    run: (ctx, by, a) => readVerb(ctx, by, a),
  }),
  verb({
    name: 'set',
    beings: true,
    houseEffect: 'Everyone in the issue sees the change, and a new owner is told.',
    houseTargets: ['issue', 'owner', 'to'],
    needsProof: true,
    description: 'Change the issue itself: title, vision, description, owner, who it is for, tags. What you leave out stays. A new owner is told. The vision belongs to whom the issue is for, written in that person\'s own words; if the issue has none, find it with whoever asked and write it before the deliverables. Changing a vision that is not yours needs `why`: its owner sees who changed it and may put it back. An issue that started stays started; only `started: false` takes it back to planning.',
    help: 'Muda a issue: <issue> (--title, --vision, --description, --why, --owner, --to, --tags; voltar a planejar: --json \'{"started":false}\').',
    docs: {
      issue: REF, title: 'The new title.', vision: 'The whole vision: the phrase and the topics in lines `- …`. A phrase left out stays; a topic left out goes away; keep its `v1:` to reword it; one without a label gets a new id. "" takes the vision away.',
      description: 'The new description, in place of the old one. The vision stays unless this text brings its own `## Visão`.', why: 'Why the vision changed; only with a change of it. Required when the issue is not for you and already had a vision.', owner: 'The agent that carries it (slot id or unique name); "" leaves it with nobody.',
      to: 'Who it is for: `user` (or "") or an agent.', tags: 'The new tags: they replace the old ones.',
      started: 'Only false: take a started issue back to planning (refused while a step is doing); the owner is told. Its impediments end: each blocked step goes back to planned and the activity says what held it; open questions stay open. An issue starts by its work. On the command line: --json \'{"started":false}\'.',
    },
    positional: ['issue'],
    async run(ctx, by, a) {
      const o = await ops.setProperties(ctx, by, a)
      return answer(o, {}, [...o.notes, ...o.summary.owner === by.id && o.entries.some((e) => e.act === 'owner') ? [CONDUCTOR_LINE] : []].join('\n'))
    },
  }),
  verb({
    name: 'channel',
    beings: true,
    houseEffect: 'The room is told, and the owner joins it.',
    houseTargets: ['issue', 'channel'],
    needsProof: true,
    description: 'Tie the issue to a channel (the room where it is talked about), move it to another, or untie it with "". One issue is in one channel at a time; a channel may hold many. The issue\'s owner joins the channel, and one line of the tether in it names the issue.',
    help: 'Liga a issue a um canal: <issue> <canal> (o nome da sala ou o id; "" desliga).',
    docs: { issue: REF, channel: 'The room name ("obra", "#obra") or the channel id; "" unties the issue from its channel.' },
    positional: ['issue', 'channel'],
    async run(ctx, by, a) {
      const o = await ops.linkChannel(ctx, by, a)
      return answer(o, { channel: o.summary.channel ?? '' })
    },
  }),
  verb({
    name: 'desk',
    beings: true,
    houseEffect: 'The issue moves to another desk on the person\'s screen.',
    houseTargets: ['issue', 'desk'],
    needsProof: true,
    description: 'Put the issue in a desk (the one the person looks at it from), move it to another, or take it out of every desk with "". An issue is in one desk at a time. Changing the owner never changes the desk.',
    help: 'Leva a issue para uma mesa: <issue> <mesa> (o id da mesa; "" tira de todas).',
    docs: { issue: REF, desk: 'The desk id (see `agents_list`); "" takes the issue out of the desks.' },
    positional: ['issue', 'desk'],
    async run(ctx, by, a) {
      const o = await ops.linkDesk(ctx, by, a)
      return answer(o, { desk: o.summary.desk ?? '' })
    },
  }),
  verb({
    name: 'plan',
    beings: true,
    houseEffect: 'The plan of the issue changes for everyone in it.',
    houseTargets: ['issue'],
    needsProof: true,
    description: `Add items to the plan in one write: your work, as milestones (first level) with steps inside. ${PLAN_ORDER} Outline: ${OUTLINE_HELP}. The lines go to the end of the plan, or inside \`under\`. One bad line refuses all, naming it. Answers the new ids.`,
    help: 'Acrescenta ao plano: <issue> <esboço com recuo de 2 espaços> (--under <id>).',
    docs: { issue: REF, outline: `The lines: ${OUTLINE_HELP}.`, under: 'Id of the plan item to add inside of; default: the end of the first level.' },
    positional: ['issue', 'outline'],
    async run(ctx, by, a) { return answer(await ops.addPlan(ctx, by, a)) },
  }),
  verb({
    name: 'item',
    beings: true,
    houseEffect: 'The issue changes for everyone in it, and who it concerns is told.',
    houseTargets: ['issue', 'ids'],
    needsProof: true,
    description: `Change items, or add or remove one, in one write. \`ids\` plus what to change: plan item \`state\` (planned|doing|blocked|done|parked; a group's own state comes from its children, so only planned or parked is written on it), \`hold\` (required with \`state: "blocked"\`, one step at a time: why, the way out and when to review it), \`text\`, \`why\`; deliverable \`description\`, \`milestone\`, \`topics\`, \`state\` (planned or parked); the person's item \`done\`; \`move\` {under, before, after} for plan items. A check of a passlist changes by \`ids: ["c7"]\` with \`text\`, or goes with \`remove: true\`; \`add\` {section: "passlist", under: "d1", text} adds one, and the checks a new deliverable is born with come in \`passlist\`. \`add\` {section, text, ...} makes a new one (section: questions|plan|yours|deliverables; plan also takes state, under, before, after; question also detail, suggestion, options; deliverable also description, passlist, milestone, topics), alone. \`remove: true\` takes ids out (refused for a group with children, and for what is resolved or approved). ${PLAN_ORDER} Ask with \`issues_ask\`, answer with \`issues_resolve\`, deliver with \`issues_deliver\`.`,
    help: 'Muda itens: <issue> <ids...> (--state, --hold JSON, --text, --why, --description, --milestone, --topics, --done, --move JSON, --add JSON, --remove).',
    docs: {
      issue: REF, ids: `The items to change, one change for all. ${IDS} A check of a passlist is c and a number (c7).`, state: 'planned, doing, blocked, done or parked. `blocked` takes one step and needs `hold`; leaving it takes the impediment away (the activity keeps what it was).',
      hold: 'Plan step: its impediment, `{reason, plan?, wait, review?}`. `reason`: one line. `wait`, exactly one: `{issue: "#64"}` (it closes), `{question: "q3"}` (an open question of this issue is answered), `{resource: "memory"|"disk", free: 20}` (GB free), `{resource: "internet"}` or `{date: true}` (only the deadline). `plan`: how you will solve it; leave it out only when whom the issue is for solves it by answering the question. `review`: when to review it, `"30m"`, `"2h"`, `"1d"`, a day or a moment, 1 minute to 30 days ahead; left out, 1 day (issue, question) or 2 h (resource); required with `date`. On a step already blocked, send only what changes: `{review: "3h"}`; the deadline changes, it is never taken away. The tether wakes the owner to review it: when the awaited issue closes, the question is answered or the resource fits (it checks memory, disk and internet by itself every 2 minutes), at the deadline, and again after the same interval if nothing changed; so never wait in a loop. When the step starts to wait for a question, whom the issue is for is told, if it is an agent; to ask and block in one call, use `issues_ask` with `holds`.', text: 'New one-line text (one item at a time).', why: 'The reason, in a line or more.',
      description: 'Deliverable: what the piece is, in a line or more; "" takes it out.', milestone: 'Deliverable: the plan item it belongs to; "" frees it.', topics: TOPICS, done: 'The person\'s item: true or false.',
      move: 'Plan items: `{under?, before?, after?}`; `under: ""` is the first level; without before/after, the end of the parent.',
      add: 'A new item: `{section, text, why?, ...}`; alone, without ids.', remove: 'true: take the ids out of the issue.',
    },
    positional: ['issue', 'ids'],
    async run(ctx, by, a) {
      const o = await ops.changeItems(ctx, by, a)
      const hold = a.hold === undefined ? undefined : o.items.flatMap((i) => ('hold' in i && i.hold ? [i.hold] : []))[0]
      return hold ? answer(o, { hold }, reviewLine(hold, a.state === 'blocked' && a.hold!.review === undefined)) : answer(o)
    },
  }),
  verb({
    name: 'ask',
    beings: true,
    houseEffect: 'The question waits for the person or for whom the issue is for.',
    houseTargets: ['issue'],
    needsProof: true,
    description: 'Ask a question in the issue, for the person (or whoever knows): one question, short, that can be answered without reading the conversation. Give your `suggestion` and `options` when it is a choice. Whoever answers does it with `issues_resolve`; you are told when the person does. When a step of your plan cannot go on without the answer, name it in `holds`: the same write blocks it, waiting for this question, and whom the issue is for is told when it is an agent. Once answered, or at the deadline, the tether wakes the owner, and putting the step to go is the owner\'s.',
    help: 'Pergunta na issue: <issue> <pergunta> (--detail, --suggestion, --options A --options B; --holds p3 impede o passo até a resposta, com --reason e --review).',
    docs: {
      issue: REF, question: 'The question, one line.', detail: 'What is needed to answer it.', suggestion: 'What you would do, and why.', options: 'The choices, up to 8.',
      holds: 'The plan step (one leaf, p…, not done) that waits for the answer: it is blocked with this question as the way out. One already blocked changes to wait for this question.',
      reason: 'Only with `holds`: why the step cannot go on, one line. Default: the question\'s own text.',
      review: 'Only with `holds`: when to review the impediment, as in `issues_item` hold: `"30m"`, `"2h"`, `"1d"`, a day or a moment. Left out: 1 day, or the deadline the step already had.',
    },
    positional: ['issue', 'question'],
    async run(ctx, by, a) {
      const o = await ops.ask(ctx, by, a)
      const hold = a.holds === undefined ? undefined : o.items.flatMap((i) => (i.id === a.holds && 'hold' in i && i.hold ? [i.hold] : []))[0]
      // A step that was already blocked keeps the deadline it had: only a new impediment gets the suggested one.
      return hold ? answer(o, { hold }, reviewLine(hold, a.review === undefined && o.entries.some((e) => e.item === a.holds && e.act === 'state'))) : answer(o)
    },
  }),
  verb({
    name: 'resolve',
    beings: true,
    houseEffect: 'The question ends for everyone, and the owner is told.',
    houseTargets: ['issue', 'item'],
    needsProof: true,
    description: 'Resolve a question (`item`: q…), with its `answer`; or open it again with `reopen: true` (the old answer stays in the activity). The owner is told when someone else resolves it. A step the question holds stays blocked: the owner puts it to go.',
    help: 'Resolve uma pergunta: <issue> <q> [resposta] (--reopen).',
    docs: { issue: REF, item: 'The question: q1, q2…', answer: 'The answer; may be left out.', reopen: 'true: open a resolved question again (no answer).' },
    positional: ['issue', 'item', 'answer'],
    async run(ctx, by, a) { return answer(await ops.resolve(ctx, by, a)) },
  }),
  verb({
    name: 'deliver',
    beings: true,
    houseEffect: 'Whom the issue is for is asked to check the piece.',
    houseTargets: ['issue', 'item'],
    needsProof: true,
    description: 'Deliver a finished piece: a deliverable of the issue (`item`: d…, planned or returned) whose passlist has every check passed (`issues_pass`); while one is missing it is refused, naming each. Whom the issue is for then approves it or gives it back. When what you deliver is a file, attach it first (`issues_attach`) and name it in `file`: the person looks at it from the list before approving. When a returned one is delivered again, its rework in the plan is done.',
    help: 'Entrega: <issue> --item d3 (--file relatorio.pdf, um anexo da issue; --milestone, --topics).',
    docs: {
      issue: REF, item: 'A deliverable already in the issue: d1, d2…',
      file: 'The attachment of this issue to look at before approving, by its name as `issues_read` lists it. Left out, what it had stays; "" takes it out.',
      milestone: 'The plan item it belongs to.', topics: TOPICS,
    },
    positional: ['issue'],
    async run(ctx, by, a) { return answer(await ops.deliverItem(ctx, by, a)) },
  }),
  verb({
    name: 'pass',
    beings: true,
    houseEffect: 'The check counts for everyone in the issue.',
    houseTargets: ['issue', 'check'],
    needsProof: true,
    description: 'Record that the finished piece passed one check of a deliverable\'s passlist (`check`: c…), one call per check, right after running it on the piece. `passed: false` takes the mark off. `issues_deliver` accepts a deliverable once every check has passed.',
    help: 'Passa uma verificação da passlist: <issue> --check c7 (--json \'{"passed":false}\' tira a marca).',
    docs: { issue: REF, check: 'The check: c1, c2…, as `issues_read` shows it.', passed: 'false: take the mark off. Left out: passed.' },
    positional: ['issue'],
    async run(ctx, by, a) { return answer(await ops.passItem(ctx, by, a)) },
  }),
  verb({
    name: 'approve',
    beings: true,
    houseEffect: 'The deliverable counts as accepted, and the owner is told.',
    houseTargets: ['issue', 'items'],
    needsProof: true,
    description: 'Approve delivered deliverables. Whom the issue is for decides (the person, by default): any other agent must say in `said` who approved and where, which goes to the activity.',
    help: 'Aprova entregáveis: <issue> <d...> (--said "quem aprovou e onde").',
    docs: { issue: REF, items: 'The deliverables: d1, d2…', said: 'Who approved and where (e.g. "a pessoa, no chat, 14h"). Needed when you are not whom the issue is for.' },
    positional: ['issue', 'items'],
    async run(ctx, by, a) { return answer(await ops.approveItems(ctx, by, a)) },
  }),
  verb({
    name: 'return',
    beings: true,
    houseEffect: 'The owner is told to redo the piece, and its plan grows.',
    houseTargets: ['issue', 'item'],
    needsProof: true,
    description: 'Give back a delivered (or approved) deliverable: `note` says what must change. A plan item "Refazer: …" is added, in progress, under its milestone, and the owner is told. Whom the issue is for decides; any other agent says in `said` who decided and where.',
    help: 'Devolve um entregável: <issue> <d> <nota> (--said).',
    docs: { issue: REF, item: 'The deliverable: d1, d2…', note: 'What must change. Required from an agent.', said: 'Who decided and where, when you are not whom the issue is for.' },
    positional: ['issue', 'item', 'note'],
    async run(ctx, by, a) { return answer(await ops.returnItem(ctx, by, a)) },
  }),
  verb({
    name: 'close',
    beings: true,
    houseEffect: 'The issue leaves the open ones for everyone.',
    houseTargets: ['issue'],
    needsProof: true,
    description: 'Close the issue. It is never refused for what is still open: the answer says what stays open (questions, plan items, deliverables not approved) and what was left on the machine. It is refused (`in-use`) while the issue uses something on the machine: its owner cleans first, or says with `issues_resource` how each one ended. `issues_reopen` brings it back.',
    help: 'Fecha a issue: <issue> [nota].',
    docs: { issue: REF, note: 'Why it closes, what was left.' },
    positional: ['issue', 'note'],
    async run(ctx, by, a) {
      const o = await ops.close(ctx, by, a)
      const lines = openWorkLines(o.open)
      const r = answer(o)
      return { ...r, text: lines.length > 0 ? `${r.text}\nFica em aberto: ${lines.join('; ')}.` : r.text, data: { ...r.data as object, open: { questions: o.open.questions.length, plan: o.open.plan.length, deliverables: o.open.deliverables.length, left: o.open.left.length } } }
    },
  }),
  verb({
    name: 'reopen',
    beings: true,
    houseEffect: 'The issue is open again for everyone.',
    houseTargets: ['issue'],
    needsProof: true,
    description: 'Open a closed issue again.',
    help: 'Reabre a issue: <issue> [nota].',
    docs: { issue: REF, note: 'Why it comes back.' },
    positional: ['issue', 'note'],
    async run(ctx, by, a) { return answer(await ops.reopen(ctx, by, a)) },
  }),
  verb({
    name: 'suspend',
    beings: true,
    houseEffect: 'The issue stops for everyone in it; with a filter, every one it matches.',
    houseTargets: ['issue', 'filter'],
    needsProof: true,
    description: 'Suspend an issue: it waits, stays in sight (marked, counted as open) and nothing is asked of the person about it. Use it for an impediment, an urgency that came first, or when there is nothing to do now. Give `reason` (required from an agent; the person is told you did it) and, when you know it, `back`: the issue it waits for, a date, or words. Takes one `issue` or a `filter` (the same as `issues_list`); a filter pauses all it matches under one new `batch`, which `issues_resume` takes back. The owner is told, never stopped; nothing resumes by itself.',
    help: 'Suspende a issue: <issue> (--reason, --back JSON {issue,date,phrase}) ou --filter JSON; devolve o lote.',
    docs: PAUSE_DOCS,
    positional: ['issue'],
    async run(ctx, by, a) { return pauseAnswer(await ops.pauseIssues(ctx, by, 'suspended', a), 'suspensas') },
  }),
  verb({
    name: 'hibernate',
    beings: true,
    houseEffect: 'The issue leaves everyone\'s sight; with a filter, every one it matches.',
    houseTargets: ['issue', 'filter'],
    needsProof: true,
    description: 'Hibernate an issue: it leaves sight (out of the default list and counts; `issues_list` with `pause: "hibernated"` shows it). Use it when there is no real demand now, or a part was delivered and the rest is not wanted yet. Replaces a suspension. Same arguments as `issues_suspend`: `reason` (required from an agent; the person is told), `back`, one `issue` or a `filter` with its `batch`. The owner is told; nothing resumes by itself.',
    help: 'Hiberna a issue: <issue> (--reason, --back JSON {issue,date,phrase}) ou --filter JSON; devolve o lote.',
    docs: PAUSE_DOCS,
    positional: ['issue'],
    async run(ctx, by, a) { return pauseAnswer(await ops.pauseIssues(ctx, by, 'hibernated', a), 'hibernadas') },
  }),
  verb({
    name: 'resume',
    beings: true,
    houseEffect: 'The issue is on again for everyone in it, and the owner is told; with a filter or a batch, every one it matches.',
    houseTargets: ['issue', 'batch', 'filter'],
    needsProof: true,
    description: 'Take the pause off (suspended or hibernated): one `issue`, a `filter` (the same as `issues_list`) or a `batch` id. A batch brings back only what is still paused in it: an issue paused again later for another reason keeps that pause. The owner is told. A closed or not paused issue is refused, saying what to do.',
    help: 'Retoma a issue pausada: <issue> [nota] ou --filter JSON ou --batch <lote>.',
    docs: { issue: REF, filter: 'The same filter as `issues_list` (at least one criterion); every paused issue it matches comes back.', batch: 'The batch id a pause with a filter answered.', note: 'Why it comes back.' },
    positional: ['issue', 'note'],
    async run(ctx, by, a) { return pauseAnswer(await ops.resumeIssues(ctx, by, a), 'retomadas') },
  }),
  verb({
    name: 'block',
    beings: true,
    houseEffect: 'The text of the issue changes for everyone in it.',
    houseTargets: ['issue', 'item'],
    needsProof: true,
    description: 'Give an item, or an attachment (`item: "file:<name>"`), a markdown block: the details that are too long for its one-line text (a design, a table, steps, a long report). It is written once and read only when someone asks: `issues_read` marks the item or the attachment `[bloco]`, and `read` with that `item` brings the text. Writing again replaces it; `text: ""` takes it out (the file is kept apart, never deleted). Never put a secret in it.',
    help: 'Dá um bloco de markdown a um item ou a um anexo (file:<nome>): <issue> <item> <texto> ("" tira o bloco).',
    docs: { issue: REF, item: `What gets the block. ${IDS} An attachment is \`file:\` and its name, as in \`file:relatorio.pdf\`.`, text: 'The markdown. "" takes the block out.', fileId: 'Optional, attachments only: write only if the file still has this id.' },
    positional: ['issue', 'item', 'text'],
    async run(ctx, by, a) { return answer(await ops.setBlock(ctx, by, a)) },
  }),
  verb({
    name: 'workflow',
    beings: 'total',
    houseEffect: 'The rules of an issue, or a workflow the whole house copies from, change.',
    houseTargets: ['op', 'issue', 'shared'],
    // Looking at the shared workflows changes nothing; every other op writes.
    needsProof: (args) => args.op !== 'list' && args.op !== 'read' && args.op !== 'uses',
    description: 'The workflow of an issue: the rules the owner follows (r1, r2…), and the shared workflows they are copied from. `op`: `set` (rules of an `issue`, from `text`, one per line), `apply` (copy the shared `shared` into an `issue`, replacing its rules; the answer says it replaced; with `merge: true` it only adds the missing rules of the model and keeps the ones the issue has, and says how many it added), `deviate` (the owner records having done differently: `text`, always with `why`, optionally the `rule`), `save` (a shared workflow from `text` "# name / what it is for / - rule", or from the rules of an `issue` with `name`: the issue then follows it), `list`, `read` (the text of `shared`), `remove` (`shared`: the file is kept in workflows/.removed), `uses` (`shared`: the open issues that copied it, with what each copy added and took against the model, and how many closed ones did), `bring` (`issue`: the issue follows exactly one model and its copy differs from it; what the copy added and took is done to the model, which is saved, and the copy then counts as equal), `rename` (`shared`, `name`: same id), `duplicate` (`shared`, optional `name`; default "<name> (cópia)"). A shared workflow is a model: changing it never changes an issue that copied it. Say the link of a shared one in the channel as `tether://workflow/<id>`. The owner is told when someone else changes the rules.',
    help: 'Workflow: <op> (set|apply|deviate|save|list|read|remove|uses|bring|rename|duplicate) com --issue, --shared, --text, --name, --line, --rule, --why, --merge (apply: juntar em vez de trocar).',
    docs: {
      op: 'set, apply, deviate, save, list, read, remove, uses, bring, rename or duplicate.', issue: REF, shared: 'A shared workflow: its name (case and accents do not matter) or id `w_…`.',
      text: 'set: the rules, one per line. deviate: what you did differently. save: the workflow as text ("# name", a line that says what it is for, "- rule" lines).',
      name: 'save from an issue: the name of the shared workflow (an existing name updates that one). rename: the new name (a name in use is refused). duplicate: the name of the copy.', line: 'save from an issue: what the workflow is for, one line.',
      merge: 'apply: true adds the model\'s missing rules to the issue\'s own ("Juntar"), keeping the old ones; absent or false replaces them ("Trocar").',
      rule: 'deviate: the rule it departs from (r3).', why: 'deviate: why you did differently. Required.',
    },
    positional: ['op', 'issue'],
    async run(ctx, by, a) {
      const o = await ops.workflowOp(ctx, by, a)
      if (o.act === undefined) return ok(o.text ?? '', o.data)
      const r = answer(o.act, o.data)
      const added = typeof o.data.added === 'number' ? `\nJuntou ${o.data.added} ${o.data.added === 1 ? 'regra' : 'regras'} às que a issue já tinha.` : ''
      const replaced = typeof o.data.replaced === 'number' && o.data.replaced > 0 ? `\nSubstituiu as ${o.data.replaced} regras que a issue tinha.` : ''
      return { ...r, text: `${r.text}${replaced}${added}` }
    },
  }),
  verb({
    name: 'resource',
    beings: 'total',
    houseEffect: 'The list of what the issue uses on the machine changes for everyone in it.',
    houseTargets: ['issue', 'ids'],
    needsProof: true,
    description: 'Link to the issue what you raised on this machine for it, of any kind: a folder, a file, a process, a container, a port, a database, a browser tab. Only the issue\'s owner does it, and what is linked is what you will have to give back: the machine goes back clean to your peers. Link it when you raise it, not at the end. Prefer one folder of your own with everything inside, and link only the folder: it covers all that is in it, so a file enters by itself only when it is outside the linked folders. `add` {what, kind, where, until, undo?, why?} links one, or a list of them in one write (one bad one refuses all, naming it); linking a folder takes in the entries already linked inside it, and the answer says which. `ids` plus `what`, `where`, `undo` or `until` changes; `ids` with `remove: true` unlinks what was linked by mistake, and removes nothing from the machine. At the end of each milestone, and before closing, say how each one ended: `issues_clean` removes folders and files; anything else you undo yourself and then say `ids` with `state: "clean"`; what cannot be removed gets `state: "left"` with the reason in `left`, and never blocks the rest. `issues_read` with `section: "used"` shows the list.',
    help: 'O que a issue usa na máquina: <issue> --add JSON {what,kind,where,until,undo,why} (pode repetir), ou <issue> <ids...> (--what, --where, --undo, --until, --remove, --state clean|left|in-use, --left "por quê").',
    docs: {
      issue: REF, add: 'What to link, alone, without ids: `{what, kind, where, until, undo?, why?}` or a list of them. `what`: what it is, one line. `kind`: a word; `folder` and `file` are the ones tether knows how to undo. `where`: its address; for a folder or a file, the absolute path on this machine (`C:/work/test`). `undo`: how it is undone, required for any other kind. `until`: until when you need it, an id of the plan not done yet (`p3`) or words. Never put a secret in it.',
      ids: 'The entries to change or unlink, as `read` shows them: u1, u2…', what: 'What it is, one line (one entry at a time).', where: 'Its new address (one entry at a time).',
      undo: 'How it is undone; "" takes it out of a folder or a file.', until: 'Until when it serves: an id of the plan or words.', remove: 'true: take the ids off the list; nothing is removed from the machine.',
      state: 'How they ended, alone with `ids`: `clean` (you undid it; not for a folder or a file, which `issues_clean` removes), `left` (it stays on the machine; needs `left`), or `in-use` (brings back one that was left).',
      left: 'With `state: "left"`: why it stays.',
    },
    positional: ['issue', 'ids'],
    async run(ctx, by, a) {
      const o = await ops.useOnMachine(ctx, by, a)
      const took = o.tookIn.map((t) => `${t.id} ${JSON.stringify(cut(t.text, 60))} em ${t.into}`)
      const tail = [
        ...took.length > 0 ? [`A pasta já cobre, e saíram da lista: ${took.join('; ')}.`] : [],
        ...a.remove ? ['Nada foi removido da máquina: só saiu da lista. Se ainda existe, quem levantou é quem desfaz.'] : [],
      ].join('\n')
      return answer(o, { tookIn: o.tookIn }, tail)
    },
  }),
  verb(CLEAN_VERB),
  verb({
    name: 'attach',
    beings: true,
    houseEffect: 'The file is copied into the issue, for everyone in it.',
    houseTargets: ['issue', 'name'],
    needsProof: true,
    description: 'Attach a file to the issue: a `path` of a file on this machine (copied in, the original stays) or `content` in base64 with its `name`. A repeated name is numbered, never overwritten. A file with a secret\'s name (.env, keys, certificates, credentials) is refused. `mark` is a short mark shown beside the name ("pronto", "6 decisões"); with `name` and no `path` or `content` it marks an attachment that is already there. `issues_read` lists the attachments; `issues_detach` takes one out.',
    help: 'Anexa um arquivo à issue: <issue> <caminho> (--name; ou --content em base64 com --name; --mark "pronto" marca, e com --name sozinho marca um que já existe).',
    docs: { issue: REF, path: 'A file of this machine, absolute.', content: 'The file as base64 (instead of `path`); needs `name`.', name: 'The name it gets in the issue. Default: the file\'s own. With only `mark`: the attachment to mark, as `issues_read` lists it.', mark: 'One or two words beside the name, one line, at most 24 characters. "" takes it out.' },
    positional: ['issue', 'path'],
    async run(ctx, by, a) {
      const o = await ops.attachAny(ctx, by, a)
      return answer(o, { name: o.name })
    },
  }),
  verb({
    name: 'detach',
    beings: true,
    houseEffect: 'The file leaves the issue for everyone in it.',
    houseTargets: ['issue', 'name'],
    needsProof: true,
    description: 'Take an attachment out of the issue (`name`, as `issues_read` lists it). The file is moved to attachments/.removed/, with its block and its mark kept apart too, never deleted.',
    help: 'Tira um anexo da issue: <issue> <nome>.',
    docs: { issue: REF, name: 'The attachment\'s name.' },
    positional: ['issue', 'name'],
    async run(ctx, by, a) { return answer(await ops.detachFile(ctx, by, a)) },
  }),
  verb({
    name: 'link',
    beings: true,
    needsProof: false,
    description: 'The address of an issue, or of one of its items (checked to exist): `tether://issue/<id>?item=<item>`, which any agent reads with `issues_read` and the person opens on her screen.',
    help: 'Dá o endereço de uma issue ou item: <issue> [item].',
    docs: { issue: REF, item: `${IDS} Or a topic of the vision: v1.` },
    positional: ['issue', 'item'],
    async run(ctx, _by, a) {
      const l = await ops.linkTo(ctx, a)
      return ok(`${l.url} (${issueNo(l.number)}${l.item ? ` ${l.item}` : ''})`, l)
    },
  }),
]

/** What only beings with the person's power are offered, as functions: a pane gets none of these, neither as a tool nor on the command line. */
export const BEING_ISSUE_VERBS: readonly IssueVerbDef[] = [
  verb({
    name: 'path',
    beings: 'total',
    needsProof: true,
    description: 'Where the attachments of an issue are on this machine: the absolute path of the folder, or of the file `name`, to open or to read it. It does not say whether the file is there: `issues.read` lists the attachments.',
    help: 'Diz onde estão os anexos de uma issue nesta máquina.',
    docs: { issue: REF, name: 'The attachment, as `issues.read` lists it. Left out: the folder.' },
    async run(ctx, _by, a) {
      const { path } = await ops.attachmentPath(ctx, a)
      return ok(path, { path })
    },
  }),
  verb({
    name: 'vision-restore',
    beings: 'total',
    houseEffect: 'The vision of the issue goes back to the text it had, for everyone, and its owner is told.',
    houseTargets: ['issue', 'at'],
    needsProof: true,
    description: 'Put the vision of an issue back as it was before an agent changed it, while the change was not yet seen by whom the issue is for. `at` names the change you read: one made since then is refused (`vision-changed-again`). The rest of the description stays.',
    help: 'Volta a visão de uma issue como era antes da mudança.',
    docs: { issue: REF, at: 'The exact moment of the change (ISO), as `issues.read` with `all: true` says it.' },
    async run(ctx, by, a) { return answer(await ops.restoreVisionOf(ctx, by, a)) },
  }),
]

/** The one-line summary of the extension in the door's instructions (kept inside the client's cut): the owner's role comes first. */
export const SUMMARY = 'A living work you and the person share. If you own one, you are its conductor: load skill tether:conduct-issue first; tether:issue is the tool manual.'

/** The door's instructions for the whole namespace, after the summaries and only while they fit: short, and never pushy. */
export const INSTRUCTIONS = [
  'Issues are subjects the person and agents settle together: questions for her, your plan, what is hers to do and the deliverables, which she approves or gives back.',
  'Open one only when the person asks; when one is already open for the work, keep it: `issues_list` first, then `issues_read`.',
  'On an open issue, write each step where it happens (plan, `issues_ask` instead of waiting in the chat, `issues_pass` for each check, then `issues_deliver`).',
  'The owner answers for the issue from start to end: it writes what the person wants, the deliverables that make it material, each with a short passlist, and the plan,',
  'hands out the work (to the panes of its desk, or to its own subagents), checks it itself, keeps the issue true at every step and closes it once approved.',
  'Say `#16` to the person. Never put a secret in an issue.',
].join('\n')

// ---- registration ------------------------------------------------------------------------------

const NOT_PROVEN_CALLER = 'chamador sem prova de identidade'

/** The caller as the author of an act: an agent by its tab's name. */
export const authorOfCaller = (caller: VerbCaller): Who => ({ id: caller.slotId, name: slotTitle(caller.state) })

/** What the refused caller does next: the tools always carry the proof; a pane started again gets a new key. */
const NOT_PROVEN_TEXT = 'este verbo só roda com prova de quem chama; use as ferramentas issues_* do servidor tether, ou reinicie a guia para ela receber a chave de novo. Nada foi feito.'

/** Fails closed: only an explicit `false` lets a call run without proof; a rule that throws counts as needing it. */
const provingNeeded = (needs: boolean | ((args: Record<string, unknown>) => boolean), args: Record<string, unknown>): boolean => {
  try { return (typeof needs === 'function' ? needs(args) : needs) !== false } catch { return true }
}

/** A call that came without the proof of identity leaves marked, in the data, the text and the log. */
function mark(r: VerbResult, caller: VerbCaller, name: string, log: (m: string) => void): VerbResult {
  if (caller.proven) return r
  log(`issues ${name} chamado por ${caller.slotId} sem prova de identidade (${caller.via})`)
  const data = typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data) ? r.data : {}
  return { ...r, text: `${r.text} (${NOT_PROVEN_CALLER})`, data: { ...data, proven: false } }
}

/** The input schema of a verb, derived from its `ARGS`. */
export const inputOf = (def: IssueVerbDef): Record<string, unknown> => inputSchemaOf(ARGS[def.name], def.docs)

/** Registers at once (the tools exist from the first `initialize`); a call waits for the record, which `ready` says. */
export function registerIssueVerbs(api: Pick<TetherDaemon, 'verbs' | 'log'> & SightApi, ready: Promise<ops.IssuesCtx>): IDisposable[] {
  const out: IDisposable[] = []
  for (const def of [...ISSUE_VERBS, ...BEING_ISSUE_VERBS]) {
    out.push(api.verbs.register({
      ns: VERB_NS, name: def.name, description: def.description, help: def.help, input: inputOf(def), beings: def.beings, ...BEING_ISSUE_VERBS.includes(def) ? { exits: [] } : {},
      ...def.houseEffect ? { houseEffect: def.houseEffect, houseTargets: def.houseTargets ?? [] } : {}, ...def.textComplete ? { textComplete: true } : {}, ...def.positional ? { positional: def.positional } : {},
      run: async (caller, raw) => {
        if (!caller.proven && provingNeeded(def.needsProof, raw)) {
          api.log(`issues ${def.name} recusado a ${caller.slotId}: sem prova de identidade (${caller.via})`)
          return fail('not-proven', NOT_PROVEN_TEXT, { proven: false })
        }
        let r: VerbResult
        try {
          const ctx = await ready
          const sight = sightOf(api, caller)
          const by: Who = { ...authorOfCaller(caller), ...(actsAsPerson(api, caller) ? { asPerson: true as const } : {}), ...(sight ? { hides: (id: string) => !sight.sees('issue', id) } : {}) }
          r = await unscoped(api, () => (def as IssueVerbDef).run({ ...seenBy(ctx, sight), everySlot: ctx.slots }, by, readArgs(def.name, raw)))
        } catch (e) {
          r = failOf(e)
          if ((r.data as { error?: string }).error === 'internal') api.log(`issues ${def.name}: ${(e as Error).stack ?? (e as Error).message}`)
        }
        return mark(r, caller, def.name, (m) => api.log(m))
      },
    }))
  }
  out.push(api.verbs.instructions(INSTRUCTIONS, SUMMARY))
  return out
}

