// What a member says it is doing right now (`channels.doing`): one passing line per member and channel, the one a chat shows
// where its next message will be born. It is no line of the channel (no seq, no unread, nothing delivered) and lives only in
// memory, bounded by members x channels. It goes when it is set to null, when the member speaks or leaves, when its
// connection closes, or after `DOING_TTL_MS` without being said again.
import type { AgentId, ChannelId } from '../rules.ts'

export const DOING_MAX = 120
export const DOING_TTL_MS = 60_000

/** Event `doing`: the line of a member in a channel now; `text` null: it has none any more. */
export interface DoingEvent { channelId: ChannelId; member: AgentId; name: string; text: string | null }
export interface DoingLine { member: AgentId; name: string; text: string }

export interface DoingClock { set(fn: () => void, ms: number): unknown; clear(timer: unknown): void }
const realClock: DoingClock = {
  set: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return timer },
  clear: (timer) => clearTimeout(timer as NodeJS.Timeout),
}

/** One line of text within the ceiling; empty is no line. */
export function doingText(text: string | null): string | null {
  const chars = [...(text ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim()]
  if (chars.length === 0) return null
  return chars.length > DOING_MAX ? `${chars.slice(0, DOING_MAX - 1).join('').trimEnd()}…` : chars.join('')
}

export interface DoingBoard {
  set(channelId: ChannelId, member: AgentId, name: string, text: string | null): void
  of(channelId: ChannelId): DoingLine[]
  /** Drops the lines of who `stays` refuses in a channel. */
  keepOnly(channelId: ChannelId, stays: (member: AgentId) => boolean): void
  /** Drops every line of a member, in every channel. */
  gone(member: AgentId): void
  dispose(): void
}

export function createDoingBoard(emit: (event: DoingEvent) => void, clock: DoingClock = realClock): DoingBoard {
  const channels = new Map<ChannelId, Map<AgentId, { name: string; text: string; timer: unknown }>>()

  function drop(channelId: ChannelId, member: AgentId): void {
    const lines = channels.get(channelId)
    const had = lines?.get(member)
    if (!lines || !had) return
    clock.clear(had.timer)
    lines.delete(member)
    if (lines.size === 0) channels.delete(channelId)
    emit({ channelId, member, name: had.name, text: null })
  }

  return {
    set(channelId, member, name, text) {
      const line = doingText(text)
      if (line === null) return drop(channelId, member)
      let lines = channels.get(channelId)
      if (!lines) channels.set(channelId, (lines = new Map()))
      const had = lines.get(member)
      if (had) clock.clear(had.timer)
      lines.set(member, { name, text: line, timer: clock.set(() => drop(channelId, member), DOING_TTL_MS) })
      // Said again with the same words only renews it: no view has anything to change.
      if (had?.text !== line || had.name !== name) emit({ channelId, member, name, text: line })
    },
    of: (channelId) => [...(channels.get(channelId) ?? [])].map(([member, { name, text }]) => ({ member, name, text })),
    keepOnly(channelId, stays) {
      for (const member of [...(channels.get(channelId)?.keys() ?? [])]) if (!stays(member)) drop(channelId, member)
    },
    gone(member) {
      for (const channelId of [...channels.keys()]) drop(channelId, member)
    },
    dispose() {
      for (const lines of channels.values()) for (const { timer } of lines.values()) clock.clear(timer)
      channels.clear()
    },
  }
}
