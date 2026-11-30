// The effort's channel, one to one: born with the effort (named by the title's slug, titled by the title, owned by the
// effort's owner), renamed when the title changes, handed over when the owner changes. Channels does not know what an effort
// is: these call its linked gestures (extensions/channels/daemon/fanout.ts, `channels.linked`) and the effort keeps the
// channel's id (`channel`). A gesture that fails never undoes the effort: the failure goes into Activity as a note of the tether.
import type { Channels } from '../../channels/daemon/fanout.ts'
import { slugBase } from '../../channels/rules.ts'
import type { EffortsStore } from './store.ts'
import { USER, type Author, type ChannelInfo, type Effort } from '../rules.ts'

/** The longest room name an effort's title gives (before a collision's `-2`). */
export const ROOM_MAX = 32

/** Who signs what the tether itself records in an effort (a failed channel gesture). */
export const TETHER_AUTHOR: Author = { id: USER, name: 'tether' }

/** The room of an effort's title: lower case, no accents, hyphens, up to ROOM_MAX characters. */
export function roomOf(title: string): string {
  return slugBase(title).slice(0, ROOM_MAX).replace(/-+$/, '') || 'effort'
}

export interface ChannelTie {
  store: EffortsStore
  /** The channels once open; undefined when channels did not activate. */
  channels(): Promise<Channels> | undefined
  log(msg: string): void
}

const reasonOf = (e: unknown): string => (e as { code?: string } | null)?.code ?? (e as Error | null)?.message ?? String(e)

async function noteFailure(tie: ChannelTie, effort: Effort, what: string, why: string): Promise<void> {
  tie.log(`effort ${effort.id}: ${what}: ${why}`)
  await tie.store.note(effort.id, `${what} (${why})`, TETHER_AUTHOR).catch((e: unknown) => tie.log(`effort ${effort.id}: nota da falha: ${reasonOf(e)}`))
}

/** An effort's summary as the screen gets it: with `channelPending` while its channel is being made. */
export function withChannelInfo<T extends { id: string }>(store: EffortsStore, x: T): T & ChannelInfo {
  return store.channelPending(x.id) ? { ...x, channelPending: true } : x
}

/** Opens the channel of a new effort and writes its id into the effort; the effort as it is after. */
export async function openChannel(tie: ChannelTie, effort: Effort, by: Author): Promise<Effort> {
  try {
    const channels = await tie.channels()
    if (!channels) { await noteFailure(tie, effort, 'o canal da frente não foi criado', 'os canais estão desligados'); return effort }
    const r = await channels.linked.open(effort.owner, { name: roomOf(effort.title), title: effort.title, by: by.id })
    if (!r.ok) { await noteFailure(tie, effort, 'o canal da frente não foi criado', r.error); return effort }
    return (await tie.store.update(effort.id, { channel: r.channel.id }, by)).effort
  } catch (e) {
    await noteFailure(tie, effort, 'o canal da frente não foi criado', reasonOf(e))
    return effort
  }
}

/** The title changed: the channel takes the new title and the room of it. */
export async function followTitle(tie: ChannelTie, effort: Effort, by: Author): Promise<void> {
  if (!effort.channel) return
  try {
    const channels = await tie.channels()
    if (!channels) return
    const r = await channels.linked.retitle(effort.channel, effort.title, roomOf(effort.title), by.id)
    if (!r.ok) await noteFailure(tie, effort, 'o canal não seguiu o novo título', r.error)
  } catch (e) {
    await noteFailure(tie, effort, 'o canal não seguiu o novo título', reasonOf(e))
  }
}

/** The owner changed: the new owner owns the channel (the old one stays a member). */
export async function followOwner(tie: ChannelTie, effort: Effort, by: Author): Promise<void> {
  if (!effort.channel || effort.owner === '') return
  try {
    const channels = await tie.channels()
    if (!channels) return
    const r = await channels.linked.setOwner(effort.channel, effort.owner, by.id)
    if (!r.ok) await noteFailure(tie, effort, 'o canal não passou ao novo dono', r.error)
  } catch (e) {
    await noteFailure(tie, effort, 'o canal não passou ao novo dono', reasonOf(e))
  }
}

/** The channel's room now (undefined when there is none or channels is off). */
export async function roomOfChannel(tie: ChannelTie, channelId: string | undefined): Promise<string | undefined> {
  if (!channelId) return undefined
  const channels = await tie.channels()
  return channels?.store.get(channelId)?.name
}

/** The channel id an open room has (or a closed one, when only one has it). */
export async function channelOfRoom(tie: ChannelTie, room: string): Promise<string | undefined> {
  const channels = await tie.channels()
  if (!channels) return undefined
  const open = channels.store.findOpen(room)
  if (open) return open.id
  const shut = channels.store.channels().filter((c) => c.closed && c.name === room)
  return shut.length === 1 ? shut[0]!.id : undefined
}

/**
 * One line of the tether in the effort's channel, to whoever asked a decision (`asker`); when that agent is no longer a member,
 * to the effort's owner. A failure never undoes the answer: it goes into Activity as a note of the tether.
 */
export async function tellAsker(tie: ChannelTie, effort: Effort, asker: string, body: string): Promise<void> {
  if (!effort.channel) return
  try {
    const channels = await tie.channels()
    if (!channels) return
    const ch = channels.store.get(effort.channel)
    if (!ch) return
    const to = asker !== USER && Object.hasOwn(ch.members, asker) ? asker : effort.owner
    // Nobody to tell: the person asked (or the effort has no owner); the screen already shows the answer.
    if (to === '' || to === USER) return
    const r = await channels.linked.say(effort.channel, { body, to, by: TETHER_AUTHOR.id })
    if (!r.ok) await noteFailure(tie, effort, 'o aviso da resposta não chegou à agente', r.error)
  } catch (e) {
    await noteFailure(tie, effort, 'o aviso da resposta não chegou à agente', reasonOf(e))
  }
}
