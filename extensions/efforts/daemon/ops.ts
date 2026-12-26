// The one layer of operations the verbs (verbs/*.ts) and the screen's requests (requests.ts) both call: nothing is done twice.
// Each takes who acts (an Author: the person or an agent's slot) and plain arguments; each error is thrown with a `code` (the
// store's EffortError, or the VerbError of these checks), which the verbs and the requests pass on as they are. No lock: anyone
// may do anything to any effort; the store records who did it in Activity.
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import { isSecretName, sizeLabel } from '../../channels/attachments.ts'
import { ATTACH_MAX_BYTES, contentRefusal } from '../paste-rules.ts'
import { refuse } from '../../channels/daemon/verbs/common.ts'
import type { DeskPort } from '../../for-agents/daemon.ts'
import type { PlaceRef } from '../../../src/core/sync/places-core.ts'
import { CODE_MAX, codeLabel, isBranchName, sameRepo, type CodeRef } from '../code-rules.ts'
import type { Checklist, ChecklistCount } from '../checklist-rules.ts'
import { beingRef, ownFile, type Sight } from '../../channels/daemon/sight.ts'
import { resolvedSources } from '../../channels/daemon/files.ts'
import type { DoorDelivery } from '../../../src/daemon/door/types.ts'
import { toldActivity, toldEffort } from './beings.ts'
import type { CodeKit } from './code.ts'
import type { CodeState } from './git.ts'
import { giveDeskToOwner, refuseSystemDesk, releaseDesk, resolveDesk, withDesk, type DeskInfo } from './desk.ts'
import { channelOfRoom, followOwner, followTitle, openChannel, roomOfChannel, tellAsker, type ChannelTie } from './channel.ts'
import { LIST_MAX, type ActivityRead, type Attachment, type DeskLink, type ListQuery, type Patch } from './store.ts'
import { answeredLine, contrastWarning, editedLine, revOf, isSafeId, reopenedLine, isStatus, USER, type Author, type Decision, type Effort, type Label, type Status, type Summary } from '../rules.ts'

/** How many entries of Activity `read` brings. */
export const READ_ACTIVITY = 20

export interface EffortsCtx extends ChannelTie {
  slots: Pick<TetherDaemon['slots'], 'get' | 'list'>
  /** The desk map. Absent: a desk is taken as it is given and nothing is said of its name. */
  desks?: Pick<TetherDaemon['desks'], 'map'>
  /** The for-agents port of desk ownership; its function answers undefined while for-agents is off. Absent: no ownership. */
  deskPort?: () => DeskPort | undefined
  /** The name to show for an agent slot id (the tether's rule: current name, else last seen, else the id). Absent: the id. */
  nameOf?: (id: string) => string
  /** The code of efforts: places and what git says. Absent: the code verbs refuse with `code-off` and nothing else changes. */
  code?: CodeKit
  /** To find a being by its name; absent where there are none. */
  delivery?: DoorDelivery
  /** What the caller sees (beings.ts): the efforts, panes and desks out of it are not there. `whole` is the ctx without it: what an act sets off (a desk given back, a channel told) works with everything. */
  sight?: Sight
  whole?: EffortsCtx
  /** The caller has the person's power (`Author.asPerson`). */
  asPerson?: true
}

// ---- who ---------------------------------------------------------------------------------------

const isAgentSlot = (s: SlotState): boolean => s.kind !== 'shell'

/** The author of an act: the person (by the moderator's name of the channels) or an agent (by its tab's name). */
export async function authorOf(ctx: EffortsCtx, who: string): Promise<Author> {
  if (who === USER) {
    const channels = await ctx.channels()
    return { id: USER, name: channels?.nameOf(USER) ?? 'usuário' }
  }
  const s = ctx.slots.get(who)
  return { id: who, name: s ? slotTitle(s) : who }
}

/** An agent by `ref`: a slot id, else a pane's name unique among the live agent panes (the rule of the channels). */
export function resolveAgent(ctx: EffortsCtx, ref: string): { id: string; name: string } {
  const byId = ctx.slots.get(ref)
  if (byId && isAgentSlot(byId)) return { id: byId.slotId, name: slotTitle(byId) }
  const named = ctx.slots.list().filter((s) => isAgentSlot(s) && slotIsLive(s) && slotTitle(s) === ref)
  if (named.length > 1) refuse('ambiguous', `mais de um agente se chama ${JSON.stringify(ref)}`, { options: named.map((s) => ({ id: s.slotId, name: slotTitle(s) })) })
  const being = named.length === 0 && ctx.delivery ? ctx.slots.get(beingRef({ delivery: ctx.delivery })(ref) ?? '') : undefined
  if (being) return { id: being.slotId, name: slotTitle(being) }
  if (named.length === 0) refuse('unknown-agent', `nenhum agente vivo se chama ${JSON.stringify(ref)}`)
  return { id: named[0]!.slotId, name: slotTitle(named[0]!) }
}

/** The owner's tab name now, when its slot is known. */
function ownerNameNow(ctx: EffortsCtx, owner: string): string | undefined {
  const s = owner === '' ? undefined : ctx.slots.get(owner)
  return s ? slotTitle(s) : undefined
}

// ---- efforts and labels by reference -------------------------------------------------------------

/** An effort by its id (`e_…`) or by its channel's room. */
export async function effortIdOf(ctx: EffortsCtx, ref: string): Promise<string> {
  if (isSafeId(ref) && (await ctx.store.get(ref))) return ref
  const channel = await channelOfRoom(ctx, ref)
  if (channel) {
    let cursor: string | undefined
    do {
      const page = await ctx.store.list({ limit: LIST_MAX, ...(cursor ? { cursor } : {}) })
      const hit = page.efforts.find((s) => s.channel === channel)
      if (hit) return hit.id
      cursor = page.next
    } while (cursor)
  }
  refuse('no-effort', `nenhuma frente tem o id ou o canal ${JSON.stringify(ref)}`)
}

const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** Label ids from ids or texts of the catalog (a text compared without case or accents); `no-label` for one that is not there. */
export async function labelIdsOf(ctx: EffortsCtx, refs: readonly string[]): Promise<string[]> {
  // The catalog is the house's: none of it is there for who does not reach the house.
  const all = ctx.sight ? [] : await ctx.store.labels()
  return refs.map((ref) => {
    const hit = all.find((l) => l.id === ref) ?? all.find((l) => fold(l.text) === fold(ref))
    if (!hit) refuse('no-label', `não há etiqueta com o id ou o texto ${JSON.stringify(ref)}`)
    return hit.id
  })
}

// ---- the operations ------------------------------------------------------------------------------

export interface CreateArgs {
  title: string
  owner?: string
  desk?: string
  labels?: string[]
  now?: string
  next?: string
  link?: string
  request?: string
  requestFrom?: string
  body?: string
}

export async function createEffort(ctx: EffortsCtx, by: Author, a: CreateArgs): Promise<Effort> {
  let owner: { id: string; name: string }
  if (a.owner !== undefined) owner = resolveAgent(ctx, a.owner)
  else if (by.id !== USER) owner = { id: by.id, name: by.name }
  else refuse('no-owner', 'toda frente tem um agente dono: diga quem (owner)')
  const labels = a.labels ? await labelIdsOf(ctx, a.labels) : undefined
  const desk = a.desk ? resolveDesk(ctx, a.desk) : a.desk
  const effort = await ctx.store.create({
    title: a.title, owner: owner.id, ownerName: owner.name,
    ...(desk !== undefined ? { desk } : {}), ...(labels ? { labels } : {}), ...(a.now !== undefined ? { now: a.now } : {}),
    ...(a.next !== undefined ? { next: a.next } : {}), ...(a.link !== undefined ? { link: a.link } : {}),
    ...(a.request !== undefined ? { request: a.request } : {}), ...(a.requestFrom !== undefined ? { requestFrom: a.requestFrom } : {}),
    ...(a.body !== undefined ? { body: a.body } : {}),
  }, by, { channelPending: true })
  try {
    if (effort.desk) await ctx.store.setDeskLink(effort.id, { desk: effort.desk })
    return toldEffort(ctx.sight, await openChannel(ctx, effort, by))
  } finally {
    ctx.store.channelSettled(effort.id)
  }
}

/** The filter by a desk the caller does not reach: no effort is in it. */
const NOWHERE = '\0'

export interface ListArgs { status?: string; owner?: string; desk?: string; labels?: string[]; limit?: number; cursor?: string }

export async function listEfforts(ctx: EffortsCtx, a: ListArgs): Promise<{ efforts: Array<Summary & DeskInfo>; next?: string }> {
  if (a.status !== undefined && !isStatus(a.status)) refuse('bad-status', `estado: um de queued, doing, stalled, review, done`)
  let owner = a.owner
  if (owner !== undefined) { try { owner = resolveAgent(ctx, owner).id } catch { /* a gone owner: its id as given */ } }
  const q: ListQuery = {
    ...(a.status !== undefined ? { status: a.status as Status } : {}), ...(owner !== undefined ? { owner } : {}),
    ...(a.desk !== undefined ? { desk: ctx.sight && !ctx.sight.sees('desk', a.desk) ? NOWHERE : a.desk } : {}), ...(a.labels ? { labels: await labelIdsOf(ctx, a.labels) } : {}),
    ...(a.limit !== undefined ? { limit: a.limit } : {}), ...(a.cursor !== undefined ? { cursor: a.cursor } : {}),
  }
  const page = await ctx.store.list(q)
  return { ...page, efforts: page.efforts.map((s) => toldEffort(ctx.sight, withDesk(ctx, s))) }
}

export interface EffortView {
  effort: Effort & DeskInfo
  body: string
  decisions: Decision[]
  attachments: Attachment[]
  activity: ActivityRead[]
  /** The two lists of steps and the count of each (only leaves count); the store gives them with the effort. */
  checklist: Checklist
  checklistCount: ChecklistCount
  /** The channel's room, when it has one. */
  room?: string
}

export async function readEffort(ctx: EffortsCtx, ref: string): Promise<EffortView> {
  const id = await effortIdOf(ctx, ref)
  const got = await ctx.store.get(id)
  if (!got) refuse('no-effort', `a frente ${id} não existe`)
  const [attachments, activity, room] = await Promise.all([ctx.store.attachments(id), ctx.store.activity(id, { limit: READ_ACTIVITY }), roomOfChannel(ctx, got.effort.channel)])
  const effort = toldEffort(ctx.sight, withDesk(ctx, got.effort))
  return { ...got, effort, attachments, activity: toldActivity(ctx.sight, activity), ...(room !== undefined && effort.channel !== undefined ? { room } : {}) }
}

/** `null` clears a field (what `""` means in the verbs). */
export interface SetArgs {
  title?: string | null
  status?: string | null
  now?: string | null
  next?: string | null
  link?: string | null
  desk?: string | null
  labels?: string[] | null
  request?: string | null
  requestFrom?: string | null
  /** Set only by the screen's "Nova mesa para esta frente": `desk` was made for this effort, so its ownership follows the effort. */
  deskCreated?: boolean
}

/**
 * Every change of the effort's properties goes through here: the owner's current name rides along when it changed, and the
 * channel follows a new title or a new owner.
 */
async function change(seen: EffortsCtx, by: Author, id: string, patch: Patch, deskCreated = false): Promise<Effort> {
  const cur = await seen.store.get(id)
  if (!cur) refuse('no-effort', `a frente ${id} não existe`)
  // From here on the references are ids the caller reaches, and what follows (the desk, the channel) works with everything.
  const ctx = seen.whole ?? seen
  const { sight } = seen
  // The desk made for an effort goes to its owner: who does not reach it does not decide who gets it.
  if (sight && cur.effort.desk && !sight.sees('desk', cur.effort.desk) && (patch.owner !== undefined || patch.desk !== undefined) && (await ctx.store.deskLink(id))?.created) {
    refuse('desk-follows', 'esta frente tem uma mesa feita para ela, fora do seu alcance, que passa a quem for o dono: trocar o dono ou a mesa fica com a pessoa')
  }
  const name = ownerNameNow(ctx, patch.owner ?? cur.effort.owner)
  const full: Patch = name !== undefined && patch.ownerName === undefined && name !== cur.effort.ownerName ? { ...patch, ownerName: name } : patch
  // Linking a desk never changes its owner; only a desk made for this effort follows it. A refusal (a system desk) is the `set`'s.
  const deskWas = cur.effort.desk
  const deskIs = full.desk === undefined ? deskWas : (full.desk ?? undefined) || undefined
  const oldLink = deskWas ? await ctx.store.deskLink(id) : undefined
  if (deskIs && deskIs !== deskWas) {
    refuseSystemDesk(ctx, deskIs)
    const link: DeskLink = { desk: deskIs, ...(deskCreated ? { created: true as const } : {}) }
    if (deskCreated) await giveDeskToOwner(ctx, cur.effort, deskIs, true, link)
    else await ctx.store.setDeskLink(id, link)
  }
  const { effort } = await ctx.store.update(id, full, by)
  if (effort.title !== cur.effort.title) await followTitle(ctx, effort, by)
  if (effort.owner !== cur.effort.owner) await followOwner(ctx, effort, by)
  if (deskWas && deskWas !== deskIs) {
    await releaseDesk(ctx, id, deskWas, oldLink)
    if (!deskIs) await ctx.store.setDeskLink(id, undefined)
  }
  if (effort.desk && effort.desk === deskWas && effort.owner !== cur.effort.owner) await giveDeskToOwner(ctx, effort, effort.desk, false)
  return toldEffort(sight, effort)
}

export async function setEffort(ctx: EffortsCtx, by: Author, ref: string, a: SetArgs): Promise<Effort> {
  const id = await effortIdOf(ctx, ref)
  const patch: Patch = {}
  for (const k of ['title', 'status', 'now', 'next', 'link', 'desk', 'request', 'requestFrom'] as const) if (a[k] !== undefined) patch[k] = a[k]
  if (a.labels !== undefined) patch.labels = a.labels === null ? null : await labelIdsOf(ctx, a.labels)
  if (patch.desk) patch.desk = resolveDesk(ctx, patch.desk)
  return change(ctx, by, id, patch, a.deskCreated === true && !!patch.desk)
}

export async function writeBody(ctx: EffortsCtx, by: Author, ref: string, body: string): Promise<Effort> {
  return toldEffort(ctx.sight, await ctx.store.writeBody(await effortIdOf(ctx, ref), body, by))
}

export async function setOwner(ctx: EffortsCtx, by: Author, ref: string, agent: string): Promise<Effort> {
  const id = await effortIdOf(ctx, ref)
  const owner = resolveAgent(ctx, agent)
  return change(ctx, by, id, { owner: owner.id, ownerName: owner.name })
}

/** The person closing (or who has her power) takes it to `done`; an agent, to `review` (the owner says it is finished; the person still looks). */
export async function closeEffort(ctx: EffortsCtx, by: Author, ref: string): Promise<Effort> {
  return change(ctx, by, await effortIdOf(ctx, ref), { status: by.id === USER || by.asPerson ? 'done' : 'review' })
}

export async function reopenEffort(ctx: EffortsCtx, by: Author, ref: string): Promise<Effort> {
  return change(ctx, by, await effortIdOf(ctx, ref), { status: 'doing' })
}

export async function tagEffort(ctx: EffortsCtx, by: Author, ref: string, add: readonly string[], remove: readonly string[]): Promise<Effort> {
  const id = await effortIdOf(ctx, ref)
  const cur = await ctx.store.get(id)
  if (!cur) refuse('no-effort', `a frente ${id} não existe`)
  const plus = await labelIdsOf(ctx, add)
  const minus = new Set(await labelIdsOf(ctx, remove))
  const labels = [...new Set([...cur.effort.labels, ...plus])].filter((l) => !minus.has(l))
  return change(ctx, by, id, { labels })
}

export async function askDecision(ctx: EffortsCtx, by: Author, ref: string, question: string, options?: string[]): Promise<Decision> {
  return ctx.store.ask(await effortIdOf(ctx, ref), { question, ...(options ? { options } : {}) }, by)
}

/** Edits an open decision; whoever asked is told when someone else edited it (and only when something changed). */
export async function editDecision(ctx: EffortsCtx, by: Author, ref: string, decision: string, e: { question?: string; options?: string[]; rev?: number }): Promise<Decision> {
  const id = await effortIdOf(ctx, ref)
  const before = (await ctx.store.get(id).catch(() => undefined))?.decisions.find((x) => x.id === decision)
  const d = await ctx.store.editDecision(id, decision, e, by)
  if (by.id !== d.askedBy && revOf(d) !== (before ? revOf(before) : revOf(d))) await tellAskerOf(ctx, id, d, editedLine(by.name, d.question))
  return d
}

export async function answerDecision(ctx: EffortsCtx, by: Author, ref: string, decision: string, a: { answer?: string; choice?: number; rev?: number }): Promise<Decision> {
  const id = await effortIdOf(ctx, ref)
  const d = await ctx.store.answer(id, decision, a, by)
  await tellAskerOf(ctx, id, d, answeredLine(by.name, d.question, d.answer ?? ''))
  return d
}

/** The tether tells whoever asked the decision, in the effort's channel (never fails the act). */
async function tellAskerOf(ctx: EffortsCtx, id: string, d: Decision, body: string): Promise<void> {
  const cur = await ctx.store.get(id).catch(() => undefined)
  if (cur) await tellAsker(ctx, cur.effort, d.askedBy, body)
}

export async function unanswerDecision(ctx: EffortsCtx, by: Author, ref: string, decision: string): Promise<Decision> {
  const id = await effortIdOf(ctx, ref)
  const d = await ctx.store.unanswer(id, decision, by)
  await tellAskerOf(ctx, id, d, reopenedLine(by.name, d.question))
  return d
}

export async function noteEffort(ctx: EffortsCtx, by: Author, ref: string, text: string) {
  return ctx.store.note(await effortIdOf(ctx, ref), text, by)
}

export async function activityOf(ctx: EffortsCtx, ref: string, q: { limit?: number; before?: number }): Promise<ActivityRead[]> {
  return toldActivity(ctx.sight, await ctx.store.activity(await effortIdOf(ctx, ref), q))
}

export async function labelsOf(ctx: EffortsCtx): Promise<Label[]> {
  return ctx.store.labels()
}

export interface LabelArgs { id?: string; text: string; icon?: string; fg: string; bg: string; pinned?: boolean }

/** Creates (no `id`) or edits a label; a poor contrast is told, never refused. */
export async function saveLabel(ctx: EffortsCtx, by: Author, a: LabelArgs): Promise<{ label: Label; warning?: string }> {
  const label = await ctx.store.saveLabel(a, by)
  const warning = contrastWarning(label.fg, label.bg)
  return { label, ...(warning ? { warning } : {}) }
}

export async function removeLabel(ctx: EffortsCtx, by: Author, ref: string): Promise<Label> {
  const [id] = await labelIdsOf(ctx, [ref])
  const label = (await ctx.store.labels()).find((l) => l.id === id)!
  await ctx.store.removeLabel(id!, by)
  return label
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

export async function attachFile(ctx: EffortsCtx, by: Author, ref: string, path: string, name?: string): Promise<{ name: string }> {
  // A secret never goes into an effort: neither by the file's own name nor by the one it would take.
  if (isSecretName(baseName(path)) || (name !== undefined && isSecretName(name))) refuse('secret-file', 'arquivo com nome de segredo (.env, chaves, certificados, credenciais) não é anexado')
  const id = await effortIdOf(ctx, ref)
  // A being's path has its links resolved; without the person's power, only a file in a folder of its panes is there.
  const real = ctx.sight ? await ownFile(ctx.sight, path) : by.asPerson ? (await resolvedSources([{ path }]))[0]!.path : path
  if (real === undefined) refuse('no-source', 'no-source')
  if (isSecretName(baseName(real))) refuse('secret-file', 'arquivo com nome de segredo (.env, chaves, certificados, credenciais) não é anexado')
  return ctx.store.attach(id, real, name !== undefined ? { name } : real !== path ? { name: baseName(path) } : undefined, by)
}

/** Attaches content held in memory (base64, as a pasted print or an agent's picture is) under `name`; same ceiling as the channels' files. */
export async function attachContent(ctx: EffortsCtx, by: Author, ref: string, name: string, content: string): Promise<{ name: string }> {
  if (isSecretName(name)) refuse('secret-file', 'arquivo com nome de segredo (.env, chaves, certificados, credenciais) não é anexado')
  const why = contentRefusal(content)
  if (why === 'bad-content') refuse('bad-content', 'content: base64 inválido')
  if (why === 'empty') refuse('empty-content', 'content: nada para anexar')
  if (why === 'too-large') refuse('too-large', `content: passa do limite de ${sizeLabel(ATTACH_MAX_BYTES)} por arquivo`)
  return ctx.store.attach(await effortIdOf(ctx, ref), '', { name, bytes: Buffer.from(content, 'base64') }, by)
}

/** The one door of `attach` (verb and request): a `path` is copied in, a `content` (base64, with its `name`) is written in. */
export function attachAny(ctx: EffortsCtx, by: Author, ref: string, a: { path?: string; name?: string; content?: string }): Promise<{ name: string }> {
  if (a.content !== undefined) {
    if (a.path !== undefined) refuse('bad-request', 'attach: passe path ou content, não os dois')
    if (a.name === undefined) refuse('bad-request', 'attach: content pede name (o nome do arquivo)')
    return attachContent(ctx, by, ref, a.name, a.content)
  }
  if (a.path === undefined) refuse('bad-request', 'attach: passe path (um arquivo desta máquina) ou content (base64) com name')
  return attachFile(ctx, by, ref, a.path, a.name)
}

export async function renameAttachment(ctx: EffortsCtx, by: Author, ref: string, from: string, to: string): Promise<{ name: string }> {
  if (isSecretName(to)) refuse('secret-file', 'arquivo com nome de segredo não é anexado')
  return ctx.store.renameAttachment(await effortIdOf(ctx, ref), from, to, by)
}

/** Where the effort's EFFORT.md (or one of its attachments) is on this machine, worked out now and never stored. */
export async function pathOfEffort(ctx: EffortsCtx, ref: string, attachment?: string): Promise<{ path: string }> {
  return { path: await ctx.store.pathOf(await effortIdOf(ctx, ref), attachment) }
}

// ---- the code of an effort ----------------------------------------------------------------------

/** How many efforts one `code-many` answers. */
export const CODE_MANY_MAX = 50

const kitOf = (ctx: EffortsCtx): CodeKit => ctx.code ?? refuse('code-off', 'a leitura de código não está disponível neste tether')

function wantBranch(v: string, what: string): string {
  if (!isBranchName(v)) refuse('bad-branch', `${what}: nome de ramo inválido (${JSON.stringify(v)})`)
  return v
}

async function codeOfStored(ctx: EffortsCtx, id: string): Promise<CodeRef[]> {
  const got = await ctx.store.get(id)
  if (!got) refuse('no-effort', `a frente ${id} não existe`)
  return got.effort.code ?? []
}

/** The repository of the effort that `repo` names (a folder of it, or its place); `no-code` when the effort does not have it. */
async function repoOfEffort(kit: CodeKit, cur: readonly CodeRef[], repo: string | PlaceRef): Promise<CodeRef> {
  const ref = await kit.refOf(repo, false)
  const hit = ref ? cur.find((c) => sameRepo(c.repo, ref)) : undefined
  if (!hit) refuse('no-code', `esse repositório não está na frente. Repositórios: ${cur.map((c) => codeLabel(c)).join(' | ') || 'nenhum'}`)
  return hit
}

export interface CodeAddArgs { repo: string | PlaceRef; branch: string; delivery?: string; pr?: string }

/** The effort takes a repository, as the place it is kept as (a folder outside every place gets one of its own). */
export async function addCode(ctx: EffortsCtx, by: Author, ref: string, a: CodeAddArgs): Promise<Effort> {
  const kit = kitOf(ctx)
  const id = await effortIdOf(ctx, ref)
  wantBranch(a.branch, 'branch')
  if (a.delivery) wantBranch(a.delivery, 'delivery')
  const repo = (await kit.refOf(a.repo, true))!
  const cur = await codeOfStored(ctx, id)
  if (cur.some((c) => sameRepo(c.repo, repo))) refuse('code-exists', 'a frente já tem esse repositório: use code-set para mudar o ramo, a entrega ou o pedido de mesclagem')
  if (cur.length >= CODE_MAX) refuse('too-many', `uma frente guarda no máximo ${CODE_MAX} repositórios`)
  const added: CodeRef = { repo, branch: a.branch, ...(a.delivery ? { delivery: a.delivery } : {}), ...(a.pr ? { pr: a.pr } : {}) }
  return change(ctx, by, id, { code: [...cur, added] })
}

/** `null` clears `delivery` (back to the repository's default) or `pr`. */
export interface CodeSetArgs { repo: string | PlaceRef; branch?: string; delivery?: string | null; pr?: string | null }

export async function setCode(ctx: EffortsCtx, by: Author, ref: string, a: CodeSetArgs): Promise<Effort> {
  const kit = kitOf(ctx)
  const id = await effortIdOf(ctx, ref)
  if (a.branch === undefined && a.delivery === undefined && a.pr === undefined) refuse('bad-request', 'nada a mudar: diga branch, delivery ou pr')
  if (a.branch !== undefined) wantBranch(a.branch, 'branch')
  if (a.delivery) wantBranch(a.delivery, 'delivery')
  const cur = await codeOfStored(ctx, id)
  const old = await repoOfEffort(kit, cur, a.repo)
  const next: CodeRef = { repo: old.repo, branch: a.branch ?? old.branch }
  const delivery = a.delivery === undefined ? old.delivery : a.delivery ?? undefined
  const pr = a.pr === undefined ? old.pr : a.pr ?? undefined
  if (delivery) next.delivery = delivery
  if (pr) next.pr = pr
  return change(ctx, by, id, { code: cur.map((c) => (c === old ? next : c)) })
}

export async function removeCode(ctx: EffortsCtx, by: Author, ref: string, repo: string | PlaceRef): Promise<Effort> {
  const kit = kitOf(ctx)
  const id = await effortIdOf(ctx, ref)
  const cur = await codeOfStored(ctx, id)
  const old = await repoOfEffort(kit, cur, repo)
  return change(ctx, by, id, { code: cur.filter((c) => c !== old) })
}

/** The code of one effort as git says it now (cached a short while; `fresh` asks again). */
export async function codeOf(ctx: EffortsCtx, ref: string, fresh = false): Promise<{ effort: string; code: CodeState[] }> {
  const kit = kitOf(ctx)
  const id = await effortIdOf(ctx, ref)
  return { effort: id, code: await kit.states(await codeOfStored(ctx, id), fresh) }
}

/** What a folder is to git (a repository? on which branch?), for the screen to suggest the branch. Reads only. */
export async function codeProbe(ctx: EffortsCtx, path: string): Promise<{ repo: boolean; branch?: string }> {
  return kitOf(ctx).probe(path)
}

/** The code of several efforts at once (the cards in view), by id; an id that is not an effort is told in `unknown`. */
export async function codeMany(ctx: EffortsCtx, ids: readonly string[], fresh = false): Promise<{ efforts: Array<{ id: string; code: CodeState[] }>; unknown?: string[] }> {
  const kit = kitOf(ctx)
  const want = [...new Set(ids)]
  if (want.length > CODE_MANY_MAX) refuse('too-many', `code-many responde por no máximo ${CODE_MANY_MAX} frentes de uma vez`)
  const found = await Promise.all(want.map(async (id) => {
    const got = isSafeId(id) ? await ctx.store.get(id) : undefined
    return { id, ...(got ? { code: await kit.states(got.effort.code ?? [], fresh) } : {}) }
  }))
  const efforts = found.filter((e): e is { id: string; code: CodeState[] } => e.code !== undefined)
  const unknown = found.filter((e) => e.code === undefined).map((e) => e.id)
  return { efforts, ...(unknown.length ? { unknown } : {}) }
}

export async function detachFile(ctx: EffortsCtx, by: Author, ref: string, name: string): Promise<void> {
  await ctx.store.detach(await effortIdOf(ctx, ref), name, by)
}
