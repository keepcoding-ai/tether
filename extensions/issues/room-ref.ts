// The channel of an issue, as the issue carries it between machines. The id of an ordinary channel is random and travels as it is. The
// one of a desk's channel is made of the desk's id, which is a number of this machine only: elsewhere the same id is the channel of
// another desk. So it travels with the machine it is of, `desk_desk-2@<machine>`, and opens a room only there. This is the only place
// that knows the difference: once the channels give their own `travelId` and `localId`, they take the place of these two. Pure.
import { DESK_CHANNEL_PREFIX } from '../channels/rules.ts'

/** The channel of a desk, of this machine or of another. */
export const isDeskRoom = (id: string): boolean => id.startsWith(DESK_CHANNEL_PREFIX)
/** The desk it is of, as its machine calls it. */
export const deskOfRoom = (id: string): string | undefined => (isDeskRoom(id) ? id.slice(DESK_CHANNEL_PREFIX.length).split('@')[0] : undefined)
/** The channel of a desk of another machine: whatever this one has, it is not it. */
export const isRoomElsewhere = (id: string): boolean => isDeskRoom(id) && id.includes('@')

/** The id that travels, of a channel of this machine. One already of another machine stays as it is. */
export const roomOut = (id: string, machine: string): string => (isDeskRoom(id) && !id.includes('@') ? `${id}@${machine}` : id)
/** The id here, of one that travelled. A desk's channel that does not say its machine is of nobody here. */
export function roomIn(id: string, machine: string): string {
  if (!isDeskRoom(id)) return id
  const own = `@${machine}`
  return id.endsWith(own) ? id.slice(0, -own.length) : id.includes('@') ? id : `${id}@`
}

/** "#obra", or "canal da mesa Site": the name of a desk's channel here says nothing to whoever does not have the desk. */
export const roomWord = (id: string, name: string | undefined): string =>
  (isDeskRoom(id) ? (name === undefined || name === '' || name === id ? 'canal de uma mesa' : `canal da mesa ${name}`) : `#${name || id}`)
