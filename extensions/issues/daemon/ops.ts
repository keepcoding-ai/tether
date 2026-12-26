// The operations of the issues, one per act, which the verbs of the agents and the requests of the screen both call: arguments
// already read by `readArgs`, data back, refusals as IssueError. Here the references become ids (an issue by number, id or
// link; an agent by slot id or name) and whoever must know of the act is told. The rules are in the pure files, the disk in
// store.ts.
import { randomBytes } from 'node:crypto'
import { oneLine } from '../../../app/shared/records/ids.ts'
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import type { DoorDelivery } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { DeskMap, SlotState } from '../../../src/daemon/protocol.ts'
import type { Channels } from '../../channels/daemon/fanout.ts'
import type { Channel } from '../../channels/rules.ts'
import { ATTACH_MAX_BYTES, contentRefusal } from '../../efforts/paste-rules.ts'
import { isSecretName, sizeLabel } from '../../channels/attachments.ts'
import { applyItem, approve, askQuestion, BLOCK_MAX, deliver, passCheck, resolveQuestion, returnDeliverable } from '../item-rules.ts'
import { endHolds } from '../hold-rules.ts'
import type { Conflict } from '../conflict-rules.ts'
import { applyOutline } from '../outline-rules.ts'
import { derivePlan } from '../plan-walk.ts'
import { approvalFacts, closeIssue, cut, entryOf, IssueError, issueUrl, isTopicId, openWork, parseIssueRef, pauseIssue, quoted, reopenIssue, resumeIssue, seePause, setChannel, setDesk, setIssue, takeBackToPlanning, touched, USER, wantLine, workflowUrl, type BackIn, type OpenWork, type Who } from '../rules.ts'
import { LISTS, type ActivityEntry, type AppListArgs, type ArgsOf, type ChangedItem, type Issue, type IssueDocument, type ItemsDoc, type ListFilter, type PauseKind, type Summary, type Wf } from '../schema.ts'
import { approvedMany, channelIssues, CHOICE, issueNamed, issueNo, issueThe, lineQuote, PERSON_DID } from '../words.ts'
import { readVision } from '../vision-rules.ts'
import { bornDescription, changeBody, wantTopics } from '../vision-acts.ts'
import { restoreVision, seeVisionChange, visionChangeAfter, withVisionChange } from '../vision-change.ts'
import { stepsByQuestion, whenWords } from '../hold-view.ts'
import type { HoldClock } from './hold-clock.ts'
import type { Notifier } from './notify.ts'
import { asList, deviate, joinWf, modelWords, parseRules, parseWf, setRules, wfText } from '../workflow-rules.ts'
import { ruleChanges } from '../wf-origin.ts'
import { channelAway, channelHere, deskAway, ownerHere } from '../away-rules.ts'
import { applyUsed, closeUsed, endedMilestones, endedWords, type EndedMilestone, type UsedResult } from '../used-rules.ts'
import type { Cleaner } from './clean-run.ts'
import { pauseLine, type ReadExtras } from './read-view.ts'
import { fold, WF_ID_RE, wfRef, type SeenWorkflow, type SharedWorkflow, type Workflows } from './workflows.ts'
import type { Acted, ActivityRead, IssuesStore, ItemsRule, ListPage } from './store.ts'

/** What the issues use of the channels: the names, one lookup in memory, the owner's own join and the tether's line. */
export type ChannelsPort = Pick<Channels, 'nameOf' | 'join' | 'system'> & { store: Pick<Channels['store'], 'get' | 'findOpen'> }

export interface IssuesCtx {
  store: IssuesStore
  slots: Pick<TetherDaemon['slots'], 'get' | 'list'>
  /** The channels once open, which know the person's name and the rooms; undefined while they are off. */
  channels(): Promise<ChannelsPort> | undefined
  notifier: Pick<Notifier, 'tell'>
  /** The way to an agent's pane for the person's own word (talk.ts); absent in a ctx that delivers none. */
  delivery?: Pick<DoorDelivery, 'deliver' | 'hasTools'>
  /** The desk map the app last told the daemon (`api.desks`); absent or without a map, a desk id cannot be checked and is taken as given. */
  desks?: { map(): DeskMap | undefined }
  /** The clock of a read's words ("há 3 dias"); the store keeps its own. Default: the system's. */
  now?: () => number
  /** What removes folders and files (`clean`); absent in a ctx that cleans nothing. */
  cleaner?: Cleaner
  /** The shared workflows' folder; absent where workflows are not wired (a ctx of a test that does not use them). */
  workflows?: Workflows
  /** The clock of the impediments; absent in a ctx that has none. */
  clock?: Pick<HoldClock, 'wake' | 'lastCheck'>
  /** Refuses an act by what its arguments say, before it runs (secret-guard.ts); absent while the issues do not travel. */
  refuse?(act: string, args: unknown): void
}

/** A record already open, or one whose opening somebody else decides (travel.ts): `run` gets it when there is one, or the call is refused. */
export type RecordUse = <T>(run: (ctx: IssuesCtx) => Promise<T>) => Promise<T>
export const useOf = (ready: Promise<IssuesCtx> | RecordUse): RecordUse => (typeof ready === 'function' ? ready : (run) => ready.then(run))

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
  const id = r.id ?? ctx.store.idOfNumber(r.number!)
  if (id === undefined) throw new IssueError('no-issue', `não existe a issue ${issueNo(r.number!)}; veja as que existem com \`list\` (com closed, também as fechadas)`)
  return { id, ...(r.item === undefined ? {} : { item: r.item }) }
}

// ---- reading -----------------------------------------------------------------------------------

export async function listIssues(ctx: IssuesCtx, a: AppListArgs): Promise<ListPage> {
  return ctx.store.list({
    ...a, ...(a.owner === undefined ? {} : { owner: agentFilter(ctx, a.owner) }), ...(a.to === undefined ? {} : { to: agentFilter(ctx, a.to) }),
    ...(a.channel === undefined ? {} : { channel: await channelFilter(ctx, a.channel) }),
  })
}

/** The id a channel filter means: a room name or an id; what names nobody is taken as the id it had (a closed channel keeps its issues). */
async function channelFilter(ctx: IssuesCtx, ref: string): Promise<string> {
  const name = ref.replace(/^#/, '')
  const channels = await ctx.channels()
  return channels?.store.get(name)?.id ?? channels?.store.findOpen(name)?.id ?? name
}

/** The line `read` shows for the issue's channel, read live (never stored): the room, and "(fechado)" when it is closed. */
export async function channelLine(ctx: IssuesCtx, { channel, away }: Pick<Summary, 'channel' | 'away'>): Promise<string | undefined> {
  if (!channel) return undefined
  const gone = channelAway({ channel, away })
  if (gone) return gone.startsWith('#') ? `canal ${gone}` : gone
  const ch = (await ctx.channels())?.store.get(channel)
  return ch ? `canal #${ch.name}${ch.closed ? ' (fechado)' : ''}` : `canal ${channel} (não encontrado; os canais podem estar desligados)`
}

/** The whole issue; `item` is the one a link pointed to. What of it an agent sees is the verb's to choose. */
type SectionKey = (typeof LISTS)[number]

export async function readDocument(ctx: IssuesCtx, ref: Ref): Promise<IssueDocument & { item?: string }> {
  const { id, item } = await resolveIssue(ctx, ref)
  const { issue, summary, description, doc, usedAway } = await ctx.store.get(id)
  const { visionChange } = issue
  const { rev, questions, plan, yours, deliverables, workflow, dev, used } = doc
  const attachments = await ctx.store.attachments(id)
  const { wf, gone } = await originOf(ctx, doc.wf)
  const waited = new Set(plan.flatMap((i) => i.hold?.wait.resource ?? []))
  const checks = [...waited].flatMap((r) => ctx.clock?.lastCheck(summary, r) ?? [])
  const { ask } = summary
  return { summary, description, ...(visionChange ? { visionChange } : {}), rev, questions, plan, yours, deliverables, workflow, dev, used, ...(usedAway ? { usedAway } : {}), ...(wf === undefined ? {} : { wf }), ...(gone ? { modelGone: true as const } : {}), attachments, ...(checks.length > 0 ? { checks } : {}), ...(ask ? { ask: { rev, at: ask.at, calls: ask.calls ?? 0 } } : {}), ...(item === undefined ? {} : { item }) }
}

export async function readActivity(ctx: IssuesCtx, a: ArgsOf<'activity'>): Promise<ActivityRead[]> {
  return ctx.store.activity((await resolveIssue(ctx, a.issue)).id, a)
}

/** The address of an issue, or of one of its items, checked to exist. */
export async function linkTo(ctx: IssuesCtx, a: ArgsOf<'link'>): Promise<{ id: string; number: number; item?: string; url: string }> {
  const ref = await resolveIssue(ctx, a.issue)
  const item = a.item ?? ref.item
  const { issue, doc, description } = await ctx.store.get(ref.id)
  if (item !== undefined && isTopicId(item)) {
    if (!readVision(description)?.topics.some((t) => t.id === item)) throw new IssueError('no-item', `${item} não existe na visão da issue ${issueNamed(issue)}; veja os tópicos com \`read\``)
  } else if (item !== undefined && !LISTS.some((s) => doc[s].some((i) => i.id === item))) throw new IssueError('no-item', `${item} não existe na issue ${issueNamed(issue)}; veja os ids com \`read\``)
  return { id: issue.id, number: issue.number, ...(item === undefined ? {} : { item }), url: issueUrl(issue.id, item) }
}

// ---- acts --------------------------------------------------------------------------------------

/** What an act did: the issue's summary after it, the items it touched and the lines it wrote in the activity. `acted` false: everything already was so. `ended`: the milestones it ended with something still in use for them. */
export interface ActOutcome { acted: boolean; summary: Summary; rev: number; items: ChangedItem[]; removed: string[]; entries: readonly ActivityEntry[]; ended?: EndedMilestone[] }

/** Among these lines is the answer a step was waiting for: a hibernated owner comes back to it, as for any review of an impediment. */
export function heldAnswer(issue: Issue, doc: ItemsDoc, entries: readonly ActivityEntry[]): boolean {
  const owner = ownerHere(issue)
  return owner !== undefined && owner !== USER && !issue.pause && entries.some((e) => e.act === 'resolve' && e.by !== owner && e.item !== undefined && stepsByQuestion(doc.plan).has(e.item))
}

/** Tells whoever must know of an act, and gives its outcome. */
function finish(ctx: IssuesCtx, r: Acted, ended: EndedMilestone[] = []): ActOutcome {
  const words = endedWords(ended)
  ctx.notifier.tell(r.issue, r.entries, { ...approvalFacts(r.issue, r.doc, derivePlan(r.doc.plan)), ...(words ? { ended: words } : {}) })
  if (heldAnswer(r.issue, r.doc, r.entries)) ctx.clock?.wake(ownerHere(r.issue)!)
  return { acted: r.entries.length > 0, summary: r.summary, rev: r.doc.rev, items: r.changed, removed: r.removed, entries: r.entries, ...(ended.length > 0 ? { ended } : {}) }
}

/** The one door of every act on the items: whatever ends a milestone here asks back what served only it. */
export async function actOnItems(ctx: IssuesCtx, by: Who, ref: Ref, rule: ItemsRule, detail?: Detail, file?: string): Promise<ActOutcome> {
  let ended: EndedMilestone[] = []
  const r = await ctx.store.actOnItems((await resolveIssue(ctx, ref)).id, by, (doc, ...rest) => {
    const done = rule(doc, ...rest)
    ended = endedMilestones(doc, done.doc)
    return done
  }, file)
  await personSays(ctx, by, r, detail)
  return finish(ctx, r, ended)
}

// ---- the desk ----------------------------------------------------------------------------------

/** The name of a desk for the activity: the one the map gives, else the id it had (a removed desk keeps its issues). */
export const deskName = (ctx: IssuesCtx, id: string): string => ctx.desks?.map()?.desks.find((d) => d.id === id)?.name ?? DRAWER_NAMES.get(id) ?? id

/** The four drawers are desks of their own, outside the map's `desks`: the ids the app's `deskOf` answers for them, and their names. */
export const DRAWER_NAMES: ReadonlyMap<string, string> = new Map([['drawer', 'Gaveta'], ['drawer-2', 'Gaveta 2'], ['drawer-3', 'Gaveta 3'], ['drawer-4', 'Gaveta 4']])

/** The desk id `ref` names, checked against the desk map; undefined for "" (no desk). With no map known the id cannot be checked and is kept. */
function deskOfRef(ctx: IssuesCtx, ref: string): string | undefined {
  const id = ref.trim()
  if (id === '') return undefined
  const map = ctx.desks?.map()
  if (map && !map.desks.some((d) => d.id === id) && !DRAWER_NAMES.has(id)) {
    throw new IssueError('no-desk', `nenhuma mesa tem o id ${JSON.stringify(id)}; veja as mesas com agents_list (ou na barra de mesas do app) e repita com o id de uma delas`)
  }
  return id
}

/** The desk an agent's pane is in now (its id as the app uses it), when it is in one; the person has none. */
const deskOfAuthor = (ctx: IssuesCtx, by: Who): string | undefined => {
  if (by.id === USER) return undefined
  const slot = ctx.slots.get(by.id)
  // A pane in a drawer belongs to that drawer's desk; an older app's map names no drawer, and the first one is the only one it knew.
  return slot?.desk?.id ?? (slot?.inDrawer ? slot.drawer ?? 'drawer' : undefined)
}

/** A drawer became the desk `to`: every issue that lived in drawer `from` (open, closed or hibernated) goes to it, one desk act each. Answers how many moved. */
export async function rehomeDesk(ctx: IssuesCtx, by: Who, from: string, to: string): Promise<{ moved: number }> {
  if (!DRAWER_NAMES.has(from)) throw new IssueError('no-desk', `só a gaveta passa suas issues para uma mesa nova; ${JSON.stringify(from)} não é uma gaveta`)
  const ids = new Set<string>()
  for (const pause of [undefined, 'any' as const]) {
    let cursor: string | undefined
    do {
      const page = await ctx.store.list({ desk: from, closed: true, ...(pause ? { pause } : {}), ...(cursor ? { cursor } : {}) })
      for (const s of page.issues) ids.add(s.id)
      cursor = page.next
    } while (cursor)
  }
  for (const id of ids) await linkDesk(ctx, by, { issue: id, desk: to })
  return { moved: ids.size }
}

/** Puts the issue in a desk, moves it, or takes it out (`desk: ""`). The owner is not looked at. */
export async function linkDesk(ctx: IssuesCtx, by: Who, a: ArgsOf<'desk'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  const target = deskOfRef(ctx, a.desk)
  return finish(ctx, await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => setDesk(issue, target, (d) => deskName(ctx, d), stamp)))
}

export async function createIssue(ctx: IssuesCtx, by: Who, { owner, to, channel, desk, workflow, vision, ...rest }: ArgsOf<'create'>): Promise<ActOutcome> {
  const description = bornDescription(rest.description, vision)
  wantTopics(description, rest.deliverables?.flatMap((d) => d.topics ?? []))
  // The shared workflow is read before anything is written: a name that is none refuses the creation, with no issue left behind.
  const shared = workflow === undefined || workflow.trim() === '' ? undefined : await sharedOf(ctx).get(workflow)
  // The channel is checked before anything is written: a refusal leaves no issue behind.
  const tied = channel ? await channelOfRef(ctx, channel) : undefined
  // The desk is taken once, here: the one asked for, else the one the creating agent's pane is in. It is never derived again.
  const deskId = desk === undefined ? deskOfAuthor(ctx, by) : deskOfRef(ctx, desk)
  const r = await ctx.store.create({
    ...rest, description, person: await personOf(ctx), ...(owner ? { owner: resolveAgent(ctx, owner) } : {}), ...(to ? { to: await resolveTo(ctx, to) } : {}),
    ...(tied ? { channel: tied.id } : {}), ...(deskId ? { desk: deskId } : {}), ...(shared ? { workflow: { rules: shared.rules, wf: wfOf(shared, by) } } : {}),
  }, by)
  if (tied) await tieChannel(ctx, by, r.summary, tied.id)
  return finish(ctx, r)
}

// ---- the channel -------------------------------------------------------------------------------

/** Who signs what the tether itself writes in an issue (a failed gesture in the channel, a call to review an impediment). */
export const TETHER_AUTHOR: Who = { id: USER, name: 'tether' }

/** The open channel `ref` names (a room name, `#name` or an id), or the refusal that says why not and what to do. */
async function channelOfRef(ctx: IssuesCtx, ref: string): Promise<Channel> {
  const channels = await ctx.channels()
  if (!channels) throw new IssueError('channels-off', `os canais estão desligados neste tether; a issue só se liga a um canal com eles ligados. Ligue a extensão de canais ou deixe o canal de fora (${JSON.stringify(ref)})`)
  const name = ref.trim().replace(/^#/, '')
  const ch = channels.store.get(name) ?? channels.store.findOpen(name)
  if (!ch) throw new IssueError('no-channel', `nenhum canal aberto tem o nome ou o id ${JSON.stringify(ref)}; veja os canais com channels_list e repita com um deles`)
  if (ch.closed) throw new IssueError('closed-channel', `o canal #${ch.name} está encerrado e não recebe issue; reabra-o (channels_reopen) ou escolha outro canal`)
  return ch
}

const reasonOf = (e: unknown): string => (e as { code?: string } | null)?.code ?? (e as Error | null)?.message ?? String(e)

/** A note of the tether in the issue's activity: what the channel did not do. Never throws; the act it follows stays. */
async function noteFailure(ctx: IssuesCtx, id: string, text: string): Promise<void> {
  await ctx.store.actOnIssue(id, TETHER_AUTHOR, ({ issue }, stamp) => ({ issue: { ...issue, ...touched(stamp) }, entries: [entryOf(stamp, 'channel', text)] })).catch(() => undefined)
}

/** The agent of this machine that carries the issue, when there is one (the person is no member of a channel by joining). */
const agentOwnerOf = (s: Pick<Summary, 'owner' | 'away'>): string | undefined => { const owner = ownerHere(s); return owner && owner !== USER ? owner : undefined }

/** The owner joins the channel by its own join (the channel's owner never changes); a refusal goes to the activity. */
async function ownerJoins(ctx: IssuesCtx, channels: ChannelsPort, s: Summary, channelId: string): Promise<boolean> {
  const owner = agentOwnerOf(s)
  if (owner === undefined) return false
  const room = channels.store.get(channelId)?.name ?? channelId
  try {
    const j = await channels.join(owner, channelId)
    if (j.ok) return true
    await noteFailure(ctx, s.id, `o dono ${s.ownerName ?? owner} não entrou no canal #${room}: ${j.error}`)
  } catch (e) {
    await noteFailure(ctx, s.id, `o dono ${s.ownerName ?? owner} não entrou no canal #${room}: ${reasonOf(e)}`)
  }
  return false
}

/**
 * The issue was tied to `channelId`: its owner joins, and one line of the tether in the channel names the issue and who tied it,
 * delivered only to the owner when it is an agent other than who acted. Never undoes the act: a failure goes to the activity.
 */
async function tieChannel(ctx: IssuesCtx, by: Who, s: Summary, channelId: string): Promise<void> {
  try {
    const channels = await ctx.channels()
    if (!channels) return
    const joined = await ownerJoins(ctx, channels, s, channelId)
    const owner = agentOwnerOf(s)
    const to = joined && owner !== undefined && owner !== by.id ? owner : undefined
    const body = `${issueThe(s)} ligada a este canal por ${by.name}.`
    const said = await channels.system.say(channelId, { body, ...(to === undefined ? {} : { to, forAgent: 'Leia com issues_read.' }), by: by.id })
    // An owner that cannot hear now (muted, deaf): the line stays in the record.
    if (!said.ok && to !== undefined) await channels.system.say(channelId, { body, by: by.id })
  } catch (e) {
    await noteFailure(ctx, s.id, `a linha do tether não foi dita no canal: ${reasonOf(e)}`)
  }
}

/** The issue left `channelId`: one line there, delivered to nobody. A channel that is gone or closed has nobody to tell. */
async function leaveChannel(ctx: IssuesCtx, by: Who, s: Summary, channelId: string): Promise<void> {
  try {
    await (await ctx.channels())?.system.say(channelId, { body: `${issueThe(s)} saiu deste canal.`, by: by.id })
  } catch (e) {
    await noteFailure(ctx, s.id, `a linha da saída não foi dita no canal: ${reasonOf(e)}`)
  }
}

// ---- what the person did, said in the issue's channel ---------------------------------------------

/** What the line says besides the act: what the entries of the act do not carry. */
interface Detail { note?: string; model?: string; attached?: string; rules?: true }
type VerbAct = 'close' | 'reopen' | 'suspend' | 'hibernate' | 'resume'

/** A text for a line: one line, cut. */
const lineText = (s: string): string => cut(oneLine(s), 120)
const tail = (note?: string): string => (note !== undefined && oneLine(note) !== '' ? `: ${lineText(note)}` : '')

/** "Guga fechou a #12", "Guga suspendeu #12, #14 e #15", "Guga suspendeu 8 issues deste canal": one verb over the issues of one channel. */
function verbLine(name: string, act: VerbAct, issues: readonly Pick<Summary, 'id' | 'number' | 'twin'>[], note?: string): string {
  const nos = [...issues].sort((a, b) => a.number - b.number).map(issueThe)
  const what = nos.length === 1 ? `a ${nos[0]}` : nos.length <= 5 ? `${nos.slice(0, -1).join(', ')} e ${nos.at(-1)}` : channelIssues(nos.length)
  return `${name} ${PERSON_DID[act]} ${what}${tail(note)}`
}

/** The line of what the person did in `r`, from its entries; nothing for an agent's act, an act that changed nothing or one with no line. */
function personLine(by: Who, r: Acted, d: Detail = {}): string | undefined {
  const first = r.entries[0]
  if (by.id !== USER || first === undefined) return undefined
  const no = issueThe(r.summary)
  switch (first.act) {
    case 'close': case 'reopen': case 'suspend': case 'hibernate': case 'resume': return verbLine(by.name, first.act, [r.summary], d.note)
    case 'approve': {
      const n = r.entries.filter((e) => e.act === 'approve').length
      const text = r.doc.deliverables.find((i) => i.id === first.item)?.text
      if (n === 1 && text === undefined) return undefined
      return `${by.name} ${PERSON_DID.approve} ${n === 1 ? lineQuote(lineText(text!)) : approvedMany(n)} na ${no}`
    }
    case 'return': {
      const item = r.doc.deliverables.find((i) => i.id === first.item)
      return item && `${by.name} ${PERSON_DID.return} ${lineQuote(lineText(item.text))} na ${no}${tail(item.note)}`
    }
    case 'resolve': {
      const q = r.doc.questions.find((i) => i.id === first.item)
      return q && `${by.name} ${PERSON_DID.resolve} ${lineQuote(lineText(q.text))} na ${no}${tail(q.answer)}`
    }
    case 'workflow':
      if (d.model !== undefined) return `${by.name} ${PERSON_DID.apply} ${lineQuote(lineText(d.model))} na ${no}`
      return d.rules ? `${by.name} ${PERSON_DID.workflow} da ${no}` : undefined
    case 'attach': return d.attached === undefined ? undefined : `${by.name} ${PERSON_DID.attach} ${lineQuote(lineText(d.attached))} na ${no}`
    default: return undefined
  }
}

/**
 * The one door of those lines: says `body` in the channel the issue is tied to, delivered to nobody (`say` with no `to` appends and
 * wakes no one: channels/daemon/fanout.ts, system.say). A closed channel or no channels: silence. Never undoes the act: a thrown
 * failure goes to the activity.
 */
async function tellChannel(ctx: IssuesCtx, by: Who, s: Pick<Summary, 'id' | 'channel' | 'away'>, body: string | undefined): Promise<void> {
  if (body === undefined || s.channel === undefined || channelHere(s) === undefined) return
  try {
    const channels = await ctx.channels()
    if (!channels || channels.store.get(s.channel)?.closed) return
    await channels.system.say(s.channel, { body, by: by.id })
  } catch (e) {
    await noteFailure(ctx, s.id, `a linha do tether não foi dita no canal: ${reasonOf(e)}`)
  }
}

/** What the person did in `r`, said in the issue's channel. */
const personSays = (ctx: IssuesCtx, by: Who, r: Acted, d?: Detail): Promise<void> => tellChannel(ctx, by, r.summary, personLine(by, r, d))

/** A pause or a resume over many issues: one line per channel, naming the issues it took there. */
async function personSaysPause(ctx: IssuesCtx, by: Who, act: VerbAct, taken: readonly Acted[], note?: string): Promise<void> {
  if (by.id !== USER) return
  const byChannel = new Map<string, Acted[]>()
  for (const r of taken) if (r.summary.channel !== undefined) byChannel.set(r.summary.channel, [...byChannel.get(r.summary.channel) ?? [], r])
  for (const group of byChannel.values()) await tellChannel(ctx, by, group[0]!.summary, verbLine(by.name, act, group.map((r) => r.summary), note))
}

/** Ties the issue to a channel, moves it to another, or unties it (`channel: ""`). One issue is in one channel at a time. */
export async function linkChannel(ctx: IssuesCtx, by: Who, a: ArgsOf<'channel'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  const target = a.channel.trim() === '' ? undefined : await channelOfRef(ctx, a.channel)
  const channels = await ctx.channels()
  const names = (cid: string): string => channels?.store.get(cid)?.name ?? cid
  let was: string | undefined
  // One of another machine has nobody here to tell.
  const away = (await ctx.store.get(id)).summary.away?.channel !== undefined
  const r = await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => { was = issue.channel; return setChannel(issue, target?.id, names, stamp) })
  if (r.entries.length > 0) {
    if (was !== undefined && !away) await leaveChannel(ctx, by, r.summary, was)
    if (target) await tieChannel(ctx, by, r.summary, target.id)
  }
  return finish(ctx, r)
}

/** The issue's own properties. `owner: ""` leaves it with nobody; `to: ""` makes it for the person. `notes`: what became of the vision. */
export async function setProperties(ctx: IssuesCtx, by: Who, a: ArgsOf<'set'>): Promise<ActOutcome & { notes: string[] }> {
  const { issue: ref, title, tags } = a
  if ([title, a.vision, a.description, a.why, tags, a.owner, a.to, a.started].every((v) => v === undefined)) throw new IssueError('bad-arg', 'set: não diz o que mudar; use title, vision, description, owner, to, tags ou started')
  const { id } = await resolveIssue(ctx, ref)
  const owner = a.owner === undefined ? undefined : a.owner === '' ? null : resolveAgent(ctx, a.owner)
  const to = a.to === undefined ? undefined : await resolveTo(ctx, a.to)
  let notes: string[] = []
  const r = await ctx.store.actOnIssue(id, by, (cur, stamp) => {
    const body = changeBody(cur.description, a, cur.doc.deliverables, by.id === USER)
    notes = body.notes
    const change = visionChangeAfter(cur.issue, cur.description, body.description, a.why, stamp)
    const r = setIssue(cur.issue, { title, owner, to, tags, description: body.words }, stamp)
    const back = a.started === false ? takeBackToPlanning(r.issue, cur.doc, stamp) : { issue: r.issue, entries: [] }
    return {
      issue: withVisionChange(back.issue, change), entries: [...r.entries, ...back.entries], description: body.description,
      // What is back to planning has nothing impeded: the impediments end in the same act.
      ...(back.entries.length > 0 ? { items: endHolds(cur.doc, stamp) } : {}),
    }
  })
  // A new owner of an issue tied to a channel joins it (the old one stays).
  if (r.summary.channel && r.entries.some((e) => e.act === 'owner')) {
    const channels = await ctx.channels()
    if (channels) await ownerJoins(ctx, channels, r.summary, r.summary.channel)
  }
  return { ...finish(ctx, r), notes }
}

export const addPlan = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'plan'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => applyOutline(doc, a, stamp))

/** The act, once the topics it names are in the vision: nothing is written before. */
function checked<T>(act: T, description: string, topics: readonly string[] | undefined): T {
  wantTopics(description, topics)
  return act
}

export const changeItems = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'item'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, { id }, description) => checked(applyItem(doc, a, stamp, id), description, a.topics ?? a.add?.topics))

export const ask = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'ask'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, { id }) => askQuestion(doc, a, stamp, id))

/** Resolves a question, or opens it again (`reopen`); both at once is the person answering again. */
export const resolve = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'resolve'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => resolveQuestion(doc, a, stamp))

export const deliverItem = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'deliver'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, _issue, description, file) => checked(deliver(doc, { ...a, file }, stamp), description, a.topics), undefined, a.file)

/** One check of a passlist, passed (or unmarked) by the agent. */
export const passItem = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'pass'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp) => passCheck(doc, a, stamp))

export const approveItems = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'approve'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, { to }) => approve(doc, a, stamp, to))

export const returnItem = (ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'return'>): Promise<ActOutcome> =>
  actOnItems(ctx, by, issue, (doc, stamp, { to }) => returnDeliverable(doc, a, stamp, to))

/** Links, changes, ends or unlinks what the issue uses on the machine (its owner only); `tookIn`: the entries a linked folder covers, which left the list. */
export async function useOnMachine(ctx: IssuesCtx, by: Who, { issue: ref, ...a }: ArgsOf<'resource'>): Promise<ActOutcome & Pick<UsedResult, 'tookIn'>> {
  let tookIn: UsedResult['tookIn'] = []
  const o = await actOnItems(ctx, by, ref, (doc, stamp, issue) => { const r = applyUsed(doc, a, stamp, issue); tookIn = r.tookIn; return r })
  return { ...o, tookIn }
}

/** Closes the issue and says what stays open in it. Refused with something in use on the machine, looked at in the same act that closes (`closeUsed`). */
export async function close(ctx: IssuesCtx, by: Who, a: ArgsOf<'close'>): Promise<ActOutcome & { open: OpenWork }> {
  const { id } = await resolveIssue(ctx, a.issue)
  const r = await ctx.store.actOnIssue(id, by, ({ issue, doc }, stamp) => {
    const closed = closeIssue(issue, a.note, stamp)
    // A pane asleep or suspended still has its slot: its agent can be woken to clean.
    const items = closeUsed(doc, issue, stamp, ownerHere(issue) !== undefined && ctx.slots.get(ownerHere(issue)!) !== undefined)
    return { ...closed, ...(items ? { items } : {}) }
  })
  await personSays(ctx, by, r, { ...(a.note === undefined ? {} : { note: a.note }) })
  return { ...finish(ctx, r), open: openWork(r.doc, derivePlan(r.doc.plan)) }
}

export async function reopen(ctx: IssuesCtx, by: Who, a: ArgsOf<'reopen'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  const r = await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => reopenIssue(issue, a.note, stamp))
  await personSays(ctx, by, r, { ...(a.note === undefined ? {} : { note: a.note }) })
  return finish(ctx, r)
}

// ---- pauses ------------------------------------------------------------------------------------

/** Most issues one call with a filter takes: a filter that matches more is refused, not cut, so nobody is left with half of what they asked. */
export const PAUSE_BATCH_MAX = 500

/** What a pause or a resume did: how many issues it took, the batch they share (a filter's pause) and what each act did. */
export interface PauseOutcome { took: number; batch?: string; skipped: number; refused: { number: number; /** Of one its number does not name: it has none yet, or a twin has it too. */ id?: string; twin?: true; why: string }[]; outcomes: ActOutcome[] }

/** The issues an act means: one issue, or every one a filter matches (all of them, paged; refused when too many). */
async function pauseTargets(ctx: IssuesCtx, verb: string, a: { issue?: Ref; filter?: ListFilter; batch?: string }, resuming: boolean): Promise<{ ids: string[]; viaFilter: boolean }> {
  const given = [a.issue !== undefined, a.filter !== undefined, a.batch !== undefined].filter(Boolean).length
  if (given !== 1) {
    throw new IssueError('bad-filter', `${verb}: diga uma issue (issue), um filtro (filter, o mesmo de list)${resuming ? ' ou um lote (batch)' : ''}, só um deles${given === 0 ? '' : `; vieram ${given}`}`)
  }
  if (a.issue !== undefined) return { ids: [(await resolveIssue(ctx, a.issue)).id], viaFilter: false }
  const filter: ListFilter = a.batch !== undefined ? { batch: a.batch } : a.filter!
  if (Object.values(filter).every((v) => v === undefined)) {
    throw new IssueError('bad-filter', `${verb}: o filtro está vazio e tomaria todas as issues; diga ao menos um critério (text, stage, owner, to, tag, with_you, channel, desk, pause, batch ou canReturn)`)
  }
  const query: ArgsOf<'list'> = { ...filter, ...(resuming && filter.pause === undefined ? { pause: 'any' as const } : {}), limit: 200 }
  const ids: string[] = []
  for (let cursor: string | undefined; ;) {
    const page = await listIssues(ctx, { ...query, ...(cursor === undefined ? {} : { cursor }) })
    if (page.total > PAUSE_BATCH_MAX) throw new IssueError('bad-filter', `${verb}: o filtro pega ${page.total} issues e um pedido toma até ${PAUSE_BATCH_MAX}; estreite o filtro (tag, owner, desk, stage…) e repita`)
    ids.push(...page.issues.map((i) => i.id))
    if (page.next === undefined) break
    cursor = page.next
  }
  return { ids, viaFilter: true }
}

/** The issue a pause waits for: resolved to its id, and checked to exist. */
async function backOf(ctx: IssuesCtx, back: ArgsOf<'suspend'>['back']): Promise<BackIn | undefined> {
  if (back === undefined) return undefined
  const { issue, ...rest } = back
  if (issue === undefined) return rest
  const { id } = await resolveIssue(ctx, issue)
  const number = ctx.store.numberOf(id)
  if (number === undefined) throw new IssueError('no-issue', `back.issue: a issue ${JSON.stringify(String(issue))} não existe; veja as que existem com \`list\` (com closed, também as fechadas)`)
  return { ...rest, issue: { id, number } }
}

/** Runs one act over the targets. One issue: its refusal is the answer. A filter: a refusal on one issue (it closed meanwhile) is counted and the others go on. */
async function pausing(ctx: IssuesCtx, by: Who, verb: { act: VerbAct; note?: string }, targets: { ids: string[]; viaFilter: boolean }, act: (id: string) => Promise<Acted>): Promise<PauseOutcome> {
  const outcomes: ActOutcome[] = []
  const refused: PauseOutcome['refused'] = []
  const taken: Acted[] = []
  for (const id of targets.ids) {
    try {
      const r = await act(id)
      if (r.entries.length > 0) taken.push(r)
      outcomes.push(finish(ctx, r))
    } catch (e) {
      if (!targets.viaFilter || !(e instanceof IssueError)) throw e
      const number = ctx.store.numberOf(id) ?? 0
      const twin = isTwin(ctx, id)
      refused.push({ number, ...(number > 0 && !twin ? {} : { id }), ...(twin ? { twin: true as const } : {}), why: e.message })
    }
  }
  await personSaysPause(ctx, by, verb.act, taken, verb.note)
  const took = outcomes.filter((o) => o.acted).length
  return { took, skipped: outcomes.length - took, refused, outcomes }
}

/** Suspends (stays in sight, marked) or hibernates (leaves the default list) one issue or all a filter matches; those of a filter share a new batch. */
export async function pauseIssues(ctx: IssuesCtx, by: Who, kind: PauseKind, a: ArgsOf<'suspend'>): Promise<PauseOutcome> {
  const verb = kind === 'suspended' ? 'suspend' : 'hibernate'
  // The agent's reason is checked before the first issue: a refusal for it leaves nothing half done.
  if (by.id !== USER && (a.reason === undefined || a.reason.trim() === '')) throw new IssueError('no-reason', `${verb}: um agente diz por que pausa; repita com reason (uma linha: o impedimento, a urgência ou o que falta)`)
  const targets = await pauseTargets(ctx, verb, a, false)
  const back = await backOf(ctx, a.back)
  const batch = targets.viaFilter ? `b_${randomBytes(4).toString('hex')}` : undefined
  const r = await pausing(ctx, by, { act: kind === 'suspended' ? 'suspend' : 'hibernate', ...(a.reason === undefined ? {} : { note: a.reason }) }, targets, (id) => ctx.store.actOnIssue(id, by, ({ issue }, stamp) =>
    // Of a filter, what already is in this kind of pause is left as it is: it keeps its own reason and batch.
    (targets.viaFilter && issue.pause?.kind === kind ? { issue, entries: [] } : pauseIssue(issue, kind, { ...(a.reason === undefined ? {} : { reason: a.reason }), ...(back ? { back } : {}), ...(batch ? { batch } : {}) }, stamp))))
  return { ...r, ...(batch && r.took > 0 ? { batch } : {}) }
}

/** Takes the pause off one issue, all a filter matches, or all still paused in a batch. */
export async function resumeIssues(ctx: IssuesCtx, by: Who, a: ArgsOf<'resume'>): Promise<PauseOutcome> {
  const targets = await pauseTargets(ctx, 'resume', a, true)
  return pausing(ctx, by, { act: 'resume', ...(a.note === undefined ? {} : { note: a.note }) }, targets, (id) => ctx.store.actOnIssue(id, by, ({ issue }, stamp) => (targets.viaFilter && issue.pause === undefined ? { issue, entries: [] } : resumeIssue(issue, a.note, stamp))))
}

/** Whether the number of the issue is of another one too, so that only the id names it. */
function isTwin(ctx: IssuesCtx, id: string): boolean {
  const number = ctx.store.numberOf(id)
  if (!number) return false
  try { return ctx.store.idOfNumber(number) !== id } catch (e) {
    if (e instanceof IssueError && e.code === 'ambiguous') return true
    throw e
  }
}

/** The number of the issue a pause waits for, for the words of a read; the id when it has none yet, or is not known any more; both when another issue has the number. */
export const backIssueNumber = (ctx: IssuesCtx, id: string): string => {
  const number = ctx.store.numberOf(id)
  return !number ? id : isTwin(ctx, id) ? issueNamed({ number, id, twin: true }) : String(number)
}

/**
 * Where an issue's rules came from, for a read. The models are looked at (one file each) only when it follows some: `gone` when one was
 * removed ("já apagado"). One this machine never had says so in its name, the words every screen and read shows.
 */
async function originOf(ctx: IssuesCtx, wf: Wf | undefined): Promise<{ wf: Wf | undefined; gone: boolean }> {
  const { workflows } = ctx
  const origins = asList(wf?.from)
  if (!wf || !workflows || origins.length === 0) return { wf, gone: false }
  const fates = await Promise.all(origins.map(async (o) => (workflows.fate ? workflows.fate(o) : await workflows.exists(o) ? 'here' : 'removed')))
  const names = asList(wf.fromName).map((n, i) => (fates[i] === 'away' ? `${n} (${NOT_HERE})` : n))
  return { wf: fates.includes('away') && names.length > 0 ? { ...wf, fromName: names } : wf, gone: fates.includes('removed') }
}
const NOT_HERE = 'ainda não chegou nesta máquina'

/** What a read says besides the document, from the daemon's side: the desk by its name (from the desk map; the id when the map does not know it) and the pause in words. */
export async function readExtras(ctx: IssuesCtx, s: Summary, flow?: { wf?: Wf; workflow?: { text: string }[] }): Promise<ReadExtras> {
  const { wf, gone } = await originOf(ctx, flow?.wf)
  const model = wf?.fromName === undefined ? undefined : modelWords(wf, (flow?.workflow ?? []).map((r) => r.text), gone)
  return {
    numberOf: (id) => ctx.store.numberOf(id),
    ...(model ? { model } : {}),
    ...(s.desk ? { desk: deskName(ctx, s.desk) } : deskAway(s) ? { desk: deskAway(s)! } : {}),
    ...(s.pause ? { pause: pauseLine(s.pause, s.pause.back?.issue === undefined ? undefined : backIssueNumber(ctx, s.pause.back.issue), (ctx.now ?? Date.now)()) } : {}),
  }
}

/** The person opened an issue an agent paused: the pause stops waiting for her (request only; the agents have no verb for it). */
export async function seePauseOf(ctx: IssuesCtx, by: Who, a: ArgsOf<'seen'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  return finish(ctx, await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => seePause(issue, stamp)))
}

/** The owner of the vision has seen the change an agent made (request only). */
export async function seeVisionOf(ctx: IssuesCtx, by: Who, a: ArgsOf<'vision-seen'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  return finish(ctx, await ctx.store.actOnIssue(id, by, ({ issue }, stamp) => seeVisionChange(issue, a.at, stamp)))
}

/** The owner of the vision puts it back as it was before the change (request only); the issue's owner is told. */
export async function restoreVisionOf(ctx: IssuesCtx, by: Who, a: ArgsOf<'vision-restore'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  return finish(ctx, await ctx.store.actOnIssue(id, by, ({ issue, description }, stamp) => restoreVision(issue, description, a.at, stamp)))
}

/** The choices between two versions of a part that wait for the person on this machine (request only). */
export async function conflictsOf(ctx: IssuesCtx, a: ArgsOf<'conflicts'>): Promise<{ conflicts: Conflict[] }> {
  const { id } = await resolveIssue(ctx, a.issue)
  return { conflicts: await ctx.store.conflicts?.(id) ?? [] }
}

/** The person chose one of the two, or wrote a text from both (request only). The owner is told when the issue changed by it. */
export async function chooseVersion(ctx: IssuesCtx, by: Who, { issue, ...a }: ArgsOf<'choose'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, issue)
  if (!ctx.store.choose) throw new IssueError('no-conflict', 'as issues deste tether não viajam entre máquinas, então não há duas versões para escolher. Nada foi gravado.')
  const r = await ctx.store.choose(id, by, a)
  return a.choice === 'keep' ? { ...finish(ctx, { ...r, entries: [] }), acted: true, entries: r.entries } : finish(ctx, r)
}

/** The shared workflow a request names where an issue would be. */
export function workflowRef(ref: Ref): string | undefined {
  const id = typeof ref === 'string' ? wfRef(ref) : ''
  return WF_ID_RE.test(id) ? id : undefined
}

/** The two versions of a shared workflow that wait for the person on this machine (request only). */
export const workflowConflicts = async (ctx: IssuesCtx, id: string): Promise<{ conflicts: Conflict[] }> => ({ conflicts: await sharedOf(ctx).conflicts?.(id) ?? [] })

/** The person chose one of the two (request only). The issues that copied it do not change. */
export async function chooseWorkflow(ctx: IssuesCtx, by: Who, id: string, a: Omit<ArgsOf<'choose'>, 'issue'>): Promise<{ acted: true }> {
  const { choose } = sharedOf(ctx)
  if (!choose) throw new IssueError('no-conflict', 'os workflows deste tether não viajam entre máquinas, então não há duas versões para escolher. Nada foi gravado.')
  await choose(id, by, a)
  return { acted: true }
}

// ---- blocks and attachments ----------------------------------------------------------------------

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p
const SECRET_NAME = 'arquivo com nome de segredo (.env, chaves, certificados, credenciais) não é anexado; guarde-o fora da issue e diga onde ele está, sem o conteúdo'

/** The most a mark has: a word or two beside the attachment's name. */
const MARK_MAX = 24

/** The mark as it is kept ("" for none), or the refusal of one that is not a word or two. */
function markText(raw: string): string {
  const mark = raw.trim()
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f\u0085\u2028\u2029]/.test(mark)) throw new IssueError('bad-line', 'mark: a marca é uma linha só; o que não cabe nela vai no bloco do anexo, com `block` e o item file:<nome>')
  if (mark.length > MARK_MAX) throw new IssueError('long-text', `mark: tem ${mark.length} caracteres e o máximo é ${MARK_MAX}; use uma ou duas palavras ("pronto", "6 decisões") e ponha o resto no bloco do anexo, com \`block\` e o item file:<nome>`)
  return mark
}

/** Writes the markdown block of an item or of an attachment (`file:<name>`), replaces it, or takes it out (`text: ""`: the file is kept apart in a .removed/ folder). */
export async function setBlock(ctx: IssuesCtx, by: Who, a: ArgsOf<'block'>): Promise<ActOutcome> {
  if (a.text.length > BLOCK_MAX) throw new IssueError('long-text', `block: tem ${a.text.length} caracteres e o máximo é ${BLOCK_MAX}; divida o texto em arquivos e anexe-os com \`attach\``)
  if (a.fileId !== undefined && attachmentName(a.item) === undefined) throw new IssueError('bad-arg', 'block: fileId só vale com um anexo em item (file:<nome>); tire o fileId')
  const { id } = await resolveIssue(ctx, a.issue)
  return finish(ctx, await ctx.store.setBlock(id, by, a.item, a.text, a.fileId))
}


/** The one door of `attach` (verb and request): a `path` is copied in, a `content` (base64, with its `name`) is written in. A secret's name is refused. A `mark` with only the `name` marks an attachment that is there, and says nothing in the channel. */
export async function attachAny(ctx: IssuesCtx, by: Who, a: ArgsOf<'attach'>): Promise<ActOutcome & { name: string }> {
  if (a.content !== undefined && a.path !== undefined) throw new IssueError('bad-arg', 'attach: passe path ou content, não os dois')
  const mark = a.mark === undefined ? undefined : markText(a.mark)
  if (a.content === undefined && a.path === undefined) {
    if (mark === undefined || a.name === undefined) throw new IssueError('bad-arg', 'attach: passe path (um arquivo desta máquina) ou content (base64) com name; para marcar um anexo que já existe, passe name e mark')
    const r = await ctx.store.markAttachment((await resolveIssue(ctx, a.issue)).id, by, a.name, mark)
    return { ...finish(ctx, r), name: r.name }
  }
  if ((a.path !== undefined && isSecretName(baseName(a.path))) || (a.name !== undefined && isSecretName(a.name))) throw new IssueError('secret-file', SECRET_NAME)
  let bytes: Buffer | undefined
  if (a.content !== undefined) {
    if (a.name === undefined) throw new IssueError('bad-arg', 'attach: content pede name (o nome do arquivo)')
    const why = contentRefusal(a.content)
    if (why === 'bad-content') throw new IssueError('bad-content', 'content: base64 inválido; mande o arquivo em base64 ou use path')
    if (why === 'empty') throw new IssueError('empty-content', 'content: nada para anexar')
    if (why === 'too-large') throw new IssueError('too-large', `content: passa do limite de ${sizeLabel(ATTACH_MAX_BYTES)} por arquivo; anexe um trecho menor`)
    bytes = Buffer.from(a.content, 'base64')
  }
  const { id } = await resolveIssue(ctx, a.issue)
  const r = await ctx.store.attach(id, by, { ...a.name !== undefined ? { name: a.name } : {}, ...a.path !== undefined ? { sourcePath: a.path } : {}, ...bytes ? { bytes } : {}, ...mark ? { mark } : {} })
  await personSays(ctx, by, r, { attached: r.name })
  return { ...finish(ctx, r), name: r.name }
}

/** Moves an attachment to attachments/.removed/, with its block and its mark (never deletes). */
export async function detachFile(ctx: IssuesCtx, by: Who, a: ArgsOf<'detach'>): Promise<ActOutcome> {
  const { id } = await resolveIssue(ctx, a.issue)
  return finish(ctx, await ctx.store.detach(id, by, a.name))
}

/** Where the attachments are on disk (the folder, or the file `name`): the screen opens a file by this path. */
export async function attachmentPath(ctx: IssuesCtx, a: ArgsOf<'path'>): Promise<{ path: string }> {
  const { id } = await resolveIssue(ctx, a.issue)
  return { path: await ctx.store.attachmentPath(id, a.name) }
}

/** The text of the block of `item`, read now and only because it was asked for (`read` with an item); undefined when the item has none. */
export async function blockOf(ctx: IssuesCtx, doc: Pick<IssueDocument, 'summary' | 'attachments' | SectionKey>, item: string | undefined): Promise<string | undefined> {
  if (item === undefined) return undefined
  const file = attachmentName(item)
  if (file !== undefined) return doc.attachments?.find((x) => x.name === file)?.block ? ctx.store.readBlock(doc.summary.id, item) : undefined
  const found = LISTS.flatMap((s) => (doc[s] ?? []) as ReadonlyArray<{ id: string; block?: true }>).find((i) => i.id === item)
  return found?.block ? ctx.store.readBlock(doc.summary.id, item) : undefined
}

// ---- workflows -----------------------------------------------------------------------------------

const sharedOf = (ctx: IssuesCtx): Workflows => {
  if (!ctx.workflows) throw new IssueError('no-workflow', 'os workflows compartilhados não estão abertos neste tether; o registro das issues ainda não subiu, repita em instantes')
  return ctx.workflows
}

/** Where an issue's rules come from, as the act that copies them says. */
const wfOf = (w: SharedWorkflow, by: Who, at: string = new Date().toISOString()): Wf => ({ from: [w.id], fromName: [w.name], base: [...w.rules], by: by.id, at })

/** The shared workflow in a line: name, id, what it is for, how many rules. */
export const sharedLine = (w: SharedWorkflow): string => `${w.name} (${w.id})${w.line ? ` · ${cut(w.line, 120)}` : ''} · ${w.rules.length} ${w.rules.length === 1 ? 'regra' : 'regras'}`

/**
 * A workflow as the lists say it: what she must know of it goes before what it is for, in the line every list shows. `twin`: another one
 * has its name, one from each machine, and this tells them apart.
 */
function listed(w: SeenWorkflow, twin: boolean): SeenWorkflow {
  const said = [
    ...w.choices ? [`${w.choices} ${CHOICE.count[w.choices === 1 ? 0 : 1]}`] : [], ...w.removedAway ? ['apagado em outra máquina'] : [], ...w.problem ? [w.problem.why] : [],
    ...twin && w.machine ? [`feito ${w.machine === 'other' ? 'em outra máquina' : 'nesta máquina'}, mudado por ${w.by} em ${whenWords(w.at)}`] : [],
  ]
  return said.length === 0 ? w : { ...w, line: [...said, ...w.line ? [w.line] : []].join(' · ') }
}

/** What the verb `workflow` did: an act on an issue (with the words of what it did), or a reading or a write of the shared ones. */
export interface WorkflowOutcome { act?: ActOutcome; text?: string; data: Record<string, unknown> }

const need = (op: string, what: string, value: unknown): void => {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) throw new IssueError('bad-arg', `workflow ${op}: falta ${what}`)
}

/** Every act of the verb `workflow`; the screen's request is the same, with the person as the author. */
export async function workflowOp(ctx: IssuesCtx, by: Who, a: ArgsOf<'workflow'>): Promise<WorkflowOutcome> {
  const forbid = (op: string, ...names: (keyof ArgsOf<'workflow'>)[]): void => {
    const given = names.filter((n) => a[n] !== undefined)
    if (given.length > 0) throw new IssueError('bad-arg', `workflow ${op}: não usa ${given.join(', ')}; tire-os e repita`)
  }
  if (a.merge !== undefined && a.op !== 'apply') throw new IssueError('bad-arg', `workflow ${a.op}: merge só vale em apply (juntar as regras do modelo às da issue); tire merge e repita`)
  switch (a.op) {
    case 'list': {
      forbid('list', 'issue', 'shared', 'text', 'name', 'line', 'rule', 'why')
      const all = await sharedOf(ctx).list()
      const names = new Map<string, number>()
      for (const w of all) names.set(fold(w.name), (names.get(fold(w.name)) ?? 0) + 1)
      const list = all.map((w) => listed(w, names.get(fold(w.name))! > 1))
      // Open uses are counted now, in one pass over memory; no closed issue is read for a list.
      const uses = await ctx.store.useCounts()
      return { text: list.length === 0 ? '(nenhum workflow compartilhado)' : list.map((w) => `${sharedLine(w)}${uses.get(w.id) ? ` · ${uses.get(w.id)} em uso` : ''}`).join('\n'), data: { workflows: list.map((w) => ({ id: w.id, name: w.name, line: w.line, rules: w.rules.length, uses: uses.get(w.id) ?? 0 })) } }
    }
    case 'uses': {
      need('uses', 'shared (o nome ou o id)', a.shared)
      forbid('uses', 'issue', 'text', 'name', 'line', 'rule', 'why')
      const w = await sharedOf(ctx).get(a.shared!)
      const found = await ctx.store.usesOf(w.id)
      const open = await Promise.all(found.open.map(async (s) => {
        const doc = (await ctx.store.get(s.id)).doc
        const { add, cut: cuts } = ruleChanges(doc.wf?.base ?? [], doc.workflow.map((r) => r.text))
        // `by` is who made the copy as it stands now (the one who applied it) and `froms` how many models it follows: what the screen needs to say who changed it and whether "Trazer" can act (bring takes exactly one model).
        return { id: s.id, number: s.number, ...(s.twin ? { twin: s.twin } : {}), title: s.title, ...(s.owner === undefined ? {} : { owner: s.owner, ownerName: s.ownerName ?? '' }), stage: s.stage, add, cut: cuts, froms: asList(doc.wf?.from).length, ...(doc.wf?.by === undefined ? {} : { by: doc.wf.by }) }
      }))
      const closed = found.closed ?? 0
      const lines = open.map((u) => `${issueThe(u)} ${quoted(u.title)}${u.ownerName ? ` (${u.ownerName})` : ''}: ${u.add.length} a mais, ${u.cut.length} a menos`)
      return { text: `${w.name} (${w.id}): ${open.length} ${open.length === 1 ? 'issue aberta usa' : 'issues abertas usam'}, ${closed} ${closed === 1 ? 'fechada usou' : 'fechadas usaram'}${lines.length > 0 ? `\n${lines.join('\n')}` : ''}`, data: { workflow: w.id, open, closed } }
    }
    case 'rename': {
      need('rename', 'shared (o nome ou o id)', a.shared); need('rename', 'name (o nome novo)', a.name)
      forbid('rename', 'issue', 'text', 'line', 'rule', 'why')
      const w = await sharedOf(ctx).get(a.shared!)
      const name = wantLine(a.name!, 'name', 200)
      const saved = await sharedOf(ctx).save({ id: w.id, name, line: w.line, rules: w.rules }, by)
      return { text: `workflow ${JSON.stringify(w.name)} passou a se chamar ${JSON.stringify(name)} (${w.id}). As issues que o copiaram não mudam.`, data: { workflow: saved.workflow, renamed: true } }
    }
    case 'duplicate': {
      need('duplicate', 'shared (o nome ou o id)', a.shared)
      forbid('duplicate', 'issue', 'text', 'line', 'rule', 'why')
      const w = await sharedOf(ctx).get(a.shared!)
      let name = a.name === undefined ? `${w.name} (cópia)` : wantLine(a.name, 'name', 200)
      // A save under a name in use would update that workflow; a duplicate never does. With no name given a copy of a copy is numbered;
      // a name the person gave that is taken is refused.
      const taken = new Map((await sharedOf(ctx).list()).map((x) => [fold(x.name), x.id]))
      if (a.name === undefined) { for (let n = 2; taken.has(fold(name)); n++) name = `${w.name} (cópia ${n})` }
      else if (taken.has(fold(name))) throw new IssueError('name-taken', `já existe um workflow compartilhado chamado ${JSON.stringify(name)} (${taken.get(fold(name))}); escolha outro nome para a cópia`)
      const saved = await sharedOf(ctx).save({ name, line: w.line, rules: w.rules }, by)
      return { text: `workflow ${JSON.stringify(w.name)} duplicado como ${JSON.stringify(name)} (${saved.workflow.id}). Link: ${workflowUrl(saved.workflow.id)}`, data: { workflow: saved.workflow, from: w.id, created: true, url: workflowUrl(saved.workflow.id) } }
    }
    case 'bring': return bringToModel(ctx, by, a)
    case 'read': {
      need('read', 'shared (o nome ou o id)', a.shared)
      const w = await sharedOf(ctx).get(a.shared!)
      // The versions that gave way are the person's to look through; an agent is only told how many wait for her.
      const { before, ...rest } = w
      const waits = w.choices ? `\n${w.choices} ${CHOICE.count[w.choices === 1 ? 0 : 1]}: a pessoa escolhe na guia do workflow` : ''
      return { text: `${wfText(w)}\n(${w.id}, por ${w.by}; ${workflowUrl(w.id)})${waits}${w.problem ? `\n${w.problem.why}` : ''}`, data: { workflow: by.id === USER && before ? { ...rest, before } : rest, url: workflowUrl(w.id) } }
    }
    case 'remove': {
      need('remove', 'shared (o nome ou o id)', a.shared)
      const w = await sharedOf(ctx).remove(a.shared!, by)
      return { text: `workflow ${JSON.stringify(w.name)} (${w.id}) tirado; ${sharedOf(ctx).removedWords ?? 'o arquivo ficou em workflows/.removed'}. As issues que o copiaram continuam com as regras delas.`, data: { removed: w.id } }
    }
    case 'save': {
      if (a.issue !== undefined) return saveFromIssue(ctx, by, a)
      need('save', 'text (# nome, uma linha do que é, e as regras em linhas "- ") ou issue com name', a.text)
      forbid('save', 'rule', 'why')
      const w = parseWf(a.text!)
      const saved = await sharedOf(ctx).save({ ...(a.shared === undefined ? {} : { id: a.shared }), name: a.name ?? w.name, line: w.line, rules: w.rules }, by)
      return { text: `workflow ${JSON.stringify(saved.workflow.name)} (${saved.workflow.id}) ${saved.created ? 'criado' : 'atualizado'}, ${saved.workflow.rules.length} regras. As issues que o copiaram não mudam. Link: ${workflowUrl(saved.workflow.id)}`, data: { workflow: saved.workflow, created: saved.created, url: workflowUrl(saved.workflow.id) } }
    }
    case 'set': {
      need('set', 'issue', a.issue); need('set', 'text (as regras, uma por linha)', a.text)
      forbid('set', 'shared', 'name', 'line', 'rule', 'why')
      const texts = parseRules(a.text!)
      const { id } = await resolveIssue(ctx, a.issue!)
      return { act: await actOnItems(ctx, by, id, (doc, stamp) => setRules(doc, texts, stamp, { said: 'mudou o workflow' }), { rules: true }), data: {} }
    }
    case 'apply': {
      need('apply', 'issue', a.issue); need('apply', 'shared (o nome ou o id do modelo)', a.shared)
      forbid('apply', 'text', 'name', 'line', 'rule', 'why')
      const w = await sharedOf(ctx).get(a.shared!)
      const { id } = await resolveIssue(ctx, a.issue!)
      const merge = a.merge === true
      const have = (await ctx.store.get(id)).doc.workflow.map((r) => r.text)
      const missing = w.rules.filter((r, i) => !have.includes(r) && w.rules.indexOf(r) === i)
      // Nothing to change: the issue has all of the model's rules (Juntar) or exactly its rules, in order (Trocar).
      if (merge ? missing.length === 0 : (have.length === w.rules.length && have.every((r, i) => r === w.rules[i]))) {
        return { text: `a issue já tem essas regras (modelo ${JSON.stringify(w.name)}); nada mudou`, data: { workflow: w.id, replaced: 0, added: 0, unchanged: true } }
      }
      let replaced = 0
      const act = await actOnItems(ctx, by, id, (doc, stamp) => {
        if (merge) {
          const add = w.rules.filter((r, i) => !doc.workflow.some((x) => x.text === r) && w.rules.indexOf(r) === i)
          const said = `juntou ${add.length} ${add.length === 1 ? 'regra' : 'regras'} do workflow ${JSON.stringify(w.name)} às que a issue já tinha`
          return setRules(doc, [...doc.workflow.map((r) => r.text), ...add], stamp, { wf: joinWf(doc.wf, w, by.id, stamp.at), said })
        }
        replaced = doc.workflow.length
        const said = replaced > 0 ? `aplicou o workflow ${JSON.stringify(w.name)} no lugar das ${replaced} regras que a issue tinha` : `aplicou o workflow ${JSON.stringify(w.name)}`
        return setRules(doc, w.rules, stamp, { wf: wfOf(w, by, stamp.at), said })
      }, { model: w.name })
      return { act, data: { workflow: w.id, replaced, ...merge ? { added: missing.length } : {} } }
    }
    case 'deviate': {
      need('deviate', 'issue', a.issue); need('deviate', 'text (o que fez diferente)', a.text); need('deviate', 'why (o porquê)', a.why)
      forbid('deviate', 'shared', 'name', 'line')
      const { id } = await resolveIssue(ctx, a.issue!)
      const act = await actOnItems(ctx, by, id, (doc, stamp, issue) => deviate(doc, { ...(a.rule === undefined ? {} : { rule: a.rule }), text: a.text!, why: a.why! }, stamp, { ...(issue.owner === undefined ? {} : { id: issue.owner }), ...(issue.ownerName === undefined ? {} : { name: issue.ownerName }) }))
      return { act, data: {} }
    }
  }
}

/**
 * "Trazer para o modelo": what the issue's copy added to and took from the model's rules (against `wf.base`) is done to the model, which
 * is saved (the event `workflow`), and the copy then counts as equal to what it is now. Only what the model lacks (adds) or still has
 * (cuts) is touched, so what entered the model meanwhile stays.
 */
async function bringToModel(ctx: IssuesCtx, by: Who, a: ArgsOf<'workflow'>): Promise<WorkflowOutcome> {
  need('bring', 'issue', a.issue)
  if (a.shared !== undefined || a.text !== undefined || a.name !== undefined || a.line !== undefined || a.rule !== undefined || a.why !== undefined) {
    throw new IssueError('bad-arg', 'workflow bring: só usa issue (o modelo é o que ela copiou); tire os outros campos e repita')
  }
  const { id } = await resolveIssue(ctx, a.issue!)
  const { issue, doc } = await ctx.store.get(id)
  const refuse = (cause: string, next: string): IssueError => new IssueError('bad-workflow', `workflow bring: ${issueThe(issue)} ${cause}; ${next}`)
  if (issue.closedAt !== undefined) throw refuse('está fechada', 'só uma issue aberta traz mudanças ao modelo; reabra-a com `reopen` ou salve as regras dela com workflow op save')
  const from = asList(doc.wf?.from)
  if (from.length !== 1) throw refuse(from.length === 0 ? 'não segue nenhum modelo compartilhado' : `segue ${from.length} modelos (${from.join(', ')}) e não há um só para receber a mudança`, 'salve as regras dela como modelo com workflow op save (issue e name)')
  const rules = doc.workflow.map((r) => r.text)
  const { add, cut: cuts } = ruleChanges(doc.wf?.base ?? [], rules)
  if (add.length + cuts.length === 0) throw refuse('não mudou nada em relação ao modelo', 'não há o que trazer; mude as regras dela com workflow op set antes')
  const model = await sharedOf(ctx).get(from[0]!).catch((e: unknown) => {
    if (e instanceof IssueError && e.code === 'no-workflow') throw refuse(`copiou o modelo ${from[0]}, que não existe mais`, 'salve as regras dela como um modelo novo com workflow op save (issue e name)')
    throw e
  })
  const next = model.rules.filter((r) => !cuts.includes(r))
  const put: string[] = []
  for (const r of add) {
    if (next.includes(r)) continue
    // After the rule that came before it in the copy, when the model has it; at the end otherwise.
    const before = rules[rules.indexOf(r) - 1]
    const at = before === undefined ? -1 : next.lastIndexOf(before)
    if (before !== undefined && at >= 0) next.splice(at + 1, 0, r); else next.push(r)
    put.push(r)
  }
  const removed = cuts.filter((r) => model.rules.includes(r))
  const saved = await sharedOf(ctx).save({ id: model.id, name: model.name, line: model.line, rules: next }, by)
  const words = [put.length > 0 && `pôs ${put.length} ${put.length === 1 ? 'regra' : 'regras'}`, removed.length > 0 && `tirou ${removed.length} ${removed.length === 1 ? 'regra' : 'regras'}`].filter(Boolean).join(' e ') || 'já tinha o mesmo'
  const act = await actOnItems(ctx, by, id, (cur, stamp) => setRules(cur, rules, stamp, { wf: { from: [model.id], fromName: [model.name], base: [...rules], by: by.id, at: stamp.at }, said: `trouxe a mudança para o modelo ${JSON.stringify(model.name)}: ${words}` }))
  return { act, data: { workflow: saved.workflow.id, added: put.length, removed: removed.length } }
}

/** "Salvar como compartilhado": the issue's rules become a shared workflow (created, or the one of that name updated) and the issue then follows it. */
async function saveFromIssue(ctx: IssuesCtx, by: Who, a: ArgsOf<'workflow'>): Promise<WorkflowOutcome> {
  need('save', 'name (o nome do workflow compartilhado)', a.name)
  const { id } = await resolveIssue(ctx, a.issue!)
  const { doc } = await ctx.store.get(id)
  const rules = doc.workflow.map((r) => r.text)
  if (rules.length === 0) throw new IssueError('bad-workflow', 'a issue não tem regras de workflow para salvar; escreva-as antes com workflow op set')
  const saved = await sharedOf(ctx).save({ ...(a.shared === undefined ? {} : { id: a.shared }), name: wantLine(a.name!, 'name', 200), line: a.line?.trim() ?? '', rules }, by)
  const w = saved.workflow
  const act = await actOnItems(ctx, by, id, (cur, stamp) => setRules(cur, rules, stamp, { wf: wfOf(w, by, stamp.at), said: `salvou o workflow como compartilhado ${JSON.stringify(w.name)} e passou a segui-lo` }))
  return { act, data: { workflow: w.id, created: saved.created, url: workflowUrl(w.id) } }
}
