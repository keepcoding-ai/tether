// The desk of an effort. An effort may be linked to a desk; the link alone never changes who owns the desk. Only the desk made
// for the effort ("Nova mesa para esta frente") follows the effort's owner, through for-agents' ownership (`givenBy` =
// `effort:<id>`). Taking the desk off the effort gives the ownership back to who held it before, never leaving it without an
// owner. Nothing here locks anything: what is done, or could not be, goes into Activity.
// The desk map is read from the daemon's `desks`, the ownership through for-agents' port (undefined with it off), the changes
// made from outside through `deskOwnerFeed` (no timer).
import { slotTitle } from '../../../app/shared/agent-info.ts'
import type { DeskMapDesk } from '../../../src/daemon/protocol.ts'
import { refuse } from '../../channels/daemon/verbs/common.ts'
import type { DeskOwnerFeed } from '../../for-agents/desk-owners.ts'
import { deskAcceptsOwner, type Ownership } from '../../for-agents/rules.ts'
import { TETHER_AUTHOR } from './channel.ts'
import type { EffortsCtx } from './ops.ts'
import { LIST_MAX, type DeskLink } from './store.ts'
import { USER, type Author, type Effort, type Summary } from '../rules.ts'

/** What the desk of an effort reads as now: its name, or that it is gone. Absent while the desk map is unknown. */
export interface DeskInfo { deskName?: string; deskGone?: true }

/** The `givenBy` of the ownership an effort gives. */
export const KEEPER_PREFIX = 'effort:'
export const keeperOf = (effortId: string): string => `${KEEPER_PREFIX}${effortId}`

const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/** Desks being written by this module now: the feed's change for them is its own, already told. */
const inflight = new Set<string>()

const mapOf = (ctx: EffortsCtx): DeskMapDesk[] | undefined => ctx.desks?.map()?.desks

/** The desk named by an id or a name; the id is what gets stored. With no map to check against, `ref` is taken as it is. */
export function resolveDesk(ctx: EffortsCtx, ref: string): string {
  const desks = mapOf(ctx)
  if (!desks) return ref
  const byId = desks.find((d) => d.id === ref)
  if (byId) return byId.id
  const named = desks.filter((d) => fold(d.name) === fold(ref))
  const options = desks.map((d) => ({ id: d.id, name: d.name }))
  if (named.length > 1) refuse('ambiguous', `mais de uma mesa se chama ${JSON.stringify(ref)}: use o id`, { options: named.map((d) => ({ id: d.id, name: d.name })) })
  if (named.length === 0) refuse('unknown-desk', `nenhuma mesa tem o id ou o nome ${JSON.stringify(ref)}. Mesas: ${options.map((o) => `${o.name} (${o.id})`).join(', ') || 'nenhuma'}`, { options })
  return named[0]!.id
}

/** `deskName` (the current name) or `deskGone` for a stored desk id; nothing when there is no desk or no map. */
export function deskInfo(ctx: EffortsCtx, deskId: string | undefined): DeskInfo {
  const desks = mapOf(ctx)
  if (!deskId || !desks) return {}
  const d = desks.find((x) => x.id === deskId)
  return d ? { deskName: d.name } : { deskGone: true }
}

export const withDesk = <T extends { desk?: string }>(ctx: EffortsCtx, x: T): T & DeskInfo => ({ ...x, ...deskInfo(ctx, x.desk) })

const nameOfDesk = (ctx: EffortsCtx, deskId: string): string => deskInfo(ctx, deskId).deskName ?? deskId
const nameOfOwner = (ctx: EffortsCtx, o: Ownership): string => {
  const s = ctx.slots.get(o.owner)
  return s ? slotTitle(s) : (o.ended?.name ?? o.owner)
}

/** Tells Activity about a desk's ownership as a change `desk-owner` (`from`/`to` are owner names when the entry is a handover). */
async function say(ctx: EffortsCtx, effortId: string, text: string, names: { from?: string; to?: string } = {}): Promise<void> {
  ctx.log(`effort ${effortId}: ${text}`)
  await ctx.store.deskOwner(effortId, { text, ...names }, TETHER_AUTHOR).catch((e: unknown) => ctx.log(`effort ${effortId}: nota da mesa: ${(e as Error).message}`))
}

async function withInflight<T>(deskId: string, fn: () => Promise<T>): Promise<T> {
  inflight.add(deskId)
  try { return await fn() } finally { inflight.delete(deskId) }
}

/** The system desks take no owner: a link to one is refused with the port's own words. */
export function refuseSystemDesk(ctx: EffortsCtx, deskId: string): void {
  const d = mapOf(ctx)?.find((x) => x.id === deskId)
  if (d && !deskAcceptsOwner(d.kind)) refuse('system-desk', `a mesa ${d.name} é de sistema: não recebe dono`)
}

/**
 * Gives the desk made for this effort to its owner (`link.created`); a desk only linked is never given. `strict` (the `set`
 * that names the desk): a refusal of the port is the refusal of the `set`. Otherwise a refusal, or a port that is off, only
 * goes into Activity and the link stays. What it took from another owner is kept in the link, to be given back on release.
 */
export async function giveDeskToOwner(ctx: EffortsCtx, effort: Pick<Effort, 'id' | 'owner' | 'ownerName'>, deskId: string, strict: boolean, link?: DeskLink): Promise<void> {
  if (!effort.owner) return
  const rec = link ?? await ctx.store.deskLink(effort.id)
  if (!rec?.created || rec.desk !== deskId) return
  const port = ctx.deskPort?.()
  const desk = nameOfDesk(ctx, deskId)
  if (!port) { await say(ctx, effort.id, `a posse da mesa ${desk} não foi dada: a extensão de agentes está desligada`); await ctx.store.setDeskLink(effort.id, rec); return }
  const keeper = keeperOf(effort.id)
  const now = port.ownerOf(deskId)
  if (now && now.owner === effort.owner && !now.ended && now.givenBy === keeper) { await ctx.store.setDeskLink(effort.id, rec); return }
  let previous: Ownership | undefined
  try {
    previous = (await withInflight(deskId, () => port.giveDesk(deskId, effort.owner, keeper))).previous
  } catch (e) {
    const code = (e as { code?: unknown }).code
    const msg = (e as Error).message
    if (strict && typeof code === 'string') refuse(code, msg)
    await say(ctx, effort.id, `a posse da mesa ${desk} não foi dada: ${msg}`)
    await ctx.store.setDeskLink(effort.id, rec)
    return
  }
  const prior = previous && !previous.ended && previous.givenBy !== keeper ? { owner: previous.owner, givenBy: previous.givenBy } : undefined
  await ctx.store.setDeskLink(effort.id, { ...rec, gave: true, ...(rec.previous ?? prior ? { previous: (rec.previous ?? prior)! } : {}) })
  if (!previous || (previous.owner === effort.owner && !previous.ended)) return
  const to = effort.ownerName || effort.owner
  await say(ctx, effort.id, `a mesa ${desk} passou de ${nameOfOwner(ctx, previous)} para ${to} (pela frente)`, { from: nameOfOwner(ctx, previous), to })
  if (previous.givenBy.startsWith(KEEPER_PREFIX) && previous.givenBy !== keeper) {
    await say(ctx, previous.givenBy.slice(KEEPER_PREFIX.length), `a mesa ${desk} passou de ${nameOfOwner(ctx, previous)} para ${to}, tomada por outra frente (${effort.id}); este mantém o vínculo`, { from: nameOfOwner(ctx, previous), to })
  }
}

/**
 * The effort changed owner by the hand of `by`: the desk made for it goes along only when `by` commands the desk, being the person
 * or its owner now. Otherwise the ownership is not touched and the record loses `created`, so that no later start
 * (`reconcileDesks`) gives the desk to the new owner either: it stays linked and no longer follows the effort. A desk the new
 * owner has already is not refused.
 */
export async function passDeskToOwner(ctx: EffortsCtx, effort: Pick<Effort, 'id' | 'owner' | 'ownerName'>, deskId: string, by: Author): Promise<void> {
  const link = await ctx.store.deskLink(effort.id)
  if (!link?.created || link.desk !== deskId) return
  const now = ctx.deskPort?.()?.ownerOf(deskId)
  const owns = (who: string): boolean => now !== undefined && !now.ended && now.owner === who
  if (by.id === USER || owns(by.id) || owns(effort.owner)) return giveDeskToOwner(ctx, effort, deskId, false, link)
  const { created: _created, ...rest } = link
  await ctx.store.setDeskLink(effort.id, rest)
  await say(ctx, effort.id, `a mesa ${nameOfDesk(ctx, deskId)} não passou ao novo dono: quem trocou o dono da frente não comanda a mesa; ela segue vinculada, mas deixou de acompanhar a frente`)
}

/** The `givenBy` of an ownership given back: the port refuses `'user'`, so that one comes back under the efforts' own mark. */
const RESTORE_KEEPER = 'efforts:restore'

/**
 * The effort lets go of a desk. Never leaves it without an owner: if this effort wrote the ownership (and it is still its own),
 * whoever held the desk before gets it back; with nobody before (a desk made for the effort) the ownership stays as it is.
 * A desk the effort did not give is not touched.
 */
export async function releaseDesk(ctx: EffortsCtx, effortId: string, deskId: string, link?: DeskLink): Promise<void> {
  const rec = link ?? await ctx.store.deskLink(effortId)
  if (!rec || rec.desk !== deskId || !rec.gave || !rec.previous) return
  const port = ctx.deskPort?.()
  if (!port) return
  const cur = port.ownerOf(deskId)
  if (!cur || cur.givenBy !== keeperOf(effortId)) return
  const back = rec.previous
  const desk = nameOfDesk(ctx, deskId)
  if (!ctx.slots.get(back.owner)) { await say(ctx, effortId, `a mesa ${desk} fica com ${nameOfOwner(ctx, cur)}: quem a tinha antes não existe mais`); return }
  try {
    await withInflight(deskId, () => port.giveDesk(deskId, back.owner, back.givenBy === 'user' ? RESTORE_KEEPER : back.givenBy))
    const to = nameOfOwner(ctx, { owner: back.owner, since: '', givenBy: back.givenBy })
    await say(ctx, effortId, `a mesa ${desk} voltou para ${to}`, { from: nameOfOwner(ctx, cur), to })
  } catch (e) { await say(ctx, effortId, `a posse da mesa ${desk} não foi devolvida: ${(e as Error).message}`) }
}

// ---- what happens outside the efforts ------------------------------------------------------------

/** Every effort that is not done and has a desk (`deskId`, when given), through the store's pages. */
async function openWithDesk(ctx: EffortsCtx, deskId?: string): Promise<Summary[]> {
  const out: Summary[] = []
  let cursor: string | undefined
  do {
    const page = await ctx.store.list({ limit: LIST_MAX, ...(deskId !== undefined ? { desk: deskId } : {}), ...(cursor ? { cursor } : {}) })
    for (const s of page.efforts) if (s.desk && s.status !== 'done') out.push(s)
    cursor = page.next
  } while (cursor)
  return out
}

/**
 * Once at start: for each effort not done with a desk, the ownership goes to its owner when it is missing or is a stale one
 * this effort gave. A desk the person (or another effort) holds is left alone: what changed from outside stays told in Activity.
 */
export async function reconcileDesks(ctx: EffortsCtx): Promise<void> {
  const port = ctx.deskPort?.()
  const desks = mapOf(ctx)
  if (!port || !desks) return
  for (const s of await openWithDesk(ctx)) {
    const desk = s.desk!
    if (!desks.some((d) => d.id === desk)) continue
    const cur = port.ownerOf(desk)
    const link = await ctx.store.deskLink(s.id)
    if (!link?.created || link.desk !== desk) continue
    const right = cur !== undefined && cur.owner === s.owner && !cur.ended
    const mine = cur === undefined || cur.givenBy === keeperOf(s.id)
    if (!right && mine) await giveDeskToOwner(ctx, s, desk, false, link)
  }
}

/** A change of the desk's owner that this module did not make: each open effort of the desk keeps the link and tells it. */
async function changedFromOutside(ctx: EffortsCtx, deskId: string, ownerNow: string | undefined, name: string | undefined): Promise<void> {
  const desk = nameOfDesk(ctx, deskId)
  for (const s of await openWithDesk(ctx, deskId)) {
    // Only a desk made for the effort follows its owner; for the others a change of owner is not the effort's business.
    const link = await ctx.store.deskLink(s.id)
    if (!link?.created || link.desk !== deskId) continue
    if (ownerNow === s.owner) continue
    const text = ownerNow === undefined
      ? `a mesa ${desk} ficou sem dono, por fora da frente; ele mantém o vínculo`
      : `o dono da mesa ${desk} mudou por fora da frente (de ${s.ownerName || s.owner} para ${name ?? ownerNow}); ele mantém o vínculo e a posse volta a seguir o dono da frente na próxima troca`
    await say(ctx, s.id, text, { from: s.ownerName || s.owner, ...(ownerNow !== undefined ? { to: name ?? ownerNow } : {}) })
  }
}

/** Listens to the owners of the desks: no timer, one event per change. The disposer stops it. */
export function watchDeskOwners(ctx: EffortsCtx, feed: DeskOwnerFeed): () => void {
  const sub = feed.onDidChange((deskId, fact) => {
    if (inflight.has(deskId)) return
    const s = fact ? ctx.slots.get(fact.owner) : undefined
    changedFromOutside(ctx, deskId, fact?.owner, fact ? (fact.ended?.name ?? (s ? slotTitle(s) : undefined)) : undefined)
      .catch((e: unknown) => ctx.log(`efforts: mudança de dono da mesa ${deskId}: ${(e as Error).message}`))
  })
  return () => sub.dispose()
}
