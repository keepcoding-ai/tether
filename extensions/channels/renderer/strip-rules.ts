// The strip another extension puts in a channel's header (embed.ts `ChannelStrip`), as pure rules: what the view draws of it
// and the key that says whether a new strip draws anything different (the acts are functions and never count).
import type { ChannelStrip } from './embed.ts'

export const STRIP_TEXT = {
  open: (title: string): string => `Abrir ${title}`,
  others: (n: number): string => (n === 1 ? 'Mais 1 neste canal' : `Mais ${n} neste canal`),
  othersHot: 'outro deste canal tem algo para você',
  discuss: 'Discutir',
  discussTitle: 'Discutir neste canal',
} as const

/** What the strip shows: the same key, the same drawing. `''` is no strip. */
export function stripKey(s: ChannelStrip | undefined): string {
  if (!s) return ''
  return JSON.stringify([s.flag, s.title, s.now ?? '', (s.others ?? []).map(o => [o.id, o.title, o.hot === true]), s.switchTo !== undefined, s.discuss !== undefined])
}

/** The "+N": how many others, and whether one of them has something for the person; `undefined` when there is none to switch to. */
export function stripMore(s: ChannelStrip): { count: number; hot: boolean } | undefined {
  const others = s.others ?? []
  if (others.length === 0 || !s.switchTo) return undefined
  return { count: others.length, hot: others.some(o => o.hot === true) }
}
