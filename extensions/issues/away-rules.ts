// What an issue names and this machine does not have: an issue travels between machines, and its agents, its channel, its desk and
// what it uses stay where they are. `Summary.away` says which of them are elsewhere; here is how every place reads it, in words and
// in acts. Nothing is erased for being elsewhere: only a new choice made here takes its place. Pure.
import { isRoomElsewhere, roomWord } from './room-ref.ts'
import type { Summary } from './schema.ts'
import { AWAY } from './words.ts'

type Owned = { owner?: string | undefined; away?: Summary['away'] | undefined }
type Meant = { to: string; away?: Summary['away'] | undefined }

/** The owner this machine can open, tell and wake. The same id existing here by chance is not it. */
export const ownerHere = (s: Owned): string | undefined => (s.away?.owner ? undefined : s.owner)
/** Whom the issue is for, when it is the person or an agent of this machine. */
export const toHere = (s: Meant): string | undefined => (s.away?.to ? undefined : s.to)
/** The channel of the issue, when it exists here. */
export const channelHere = (s: { channel?: string | undefined; away?: Summary['away'] | undefined }): string | undefined => (s.away?.channel === undefined ? s.channel : undefined)

const named = (name: string | undefined, id: string | undefined, why: string): string => `${name || id || '?'}, ${why}`
/** "Codex, não está nesta máquina"; undefined when it is here. */
export const ownerAway = (s: Owned & { ownerName?: string | undefined }): string | undefined => (s.away?.owner ? named(s.ownerName, s.owner, AWAY.agent) : undefined)
export const toAway = (s: Meant & { toName?: string | undefined }): string | undefined => (s.away?.to ? named(s.toName, s.to, AWAY.agent) : undefined)
/** "#obra, não existe nesta máquina"; "canal da mesa Site, de outra máquina". */
export const channelAway = (s: Pick<Summary, 'channel' | 'away'>): string | undefined =>
  (s.away?.channel === undefined ? undefined : `${roomWord(s.channel ?? '', s.away.channel)}, ${isRoomElsewhere(s.channel ?? '') ? AWAY.room : AWAY.place}`)
/** "Site, não existe nesta máquina". */
export const deskAway = (s: Pick<Summary, 'away'>): string | undefined => (s.away?.desk === undefined ? undefined : `${s.away.desk}, ${AWAY.place}`)

/** The fields without what is absent; nothing when all of it is here. */
export const awayOf = (away: NonNullable<Summary['away']>): Summary['away'] => {
  const kept = Object.entries(away).filter(([, v]) => v !== undefined && v !== 0)
  return kept.length > 0 ? Object.fromEntries(kept) as Summary['away'] : undefined
}
