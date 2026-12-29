// Who a user is, as the channels show it (the type and the id beside the name), and the rules of its card.
// A card is what somebody else wrote: here it is only sorted, never trusted. Pure: no DOM, no daemon.
import type { Card } from '../../../src/daemon/users/card.ts'
import type { UserType } from '../../../src/daemon/users/identity.ts'

export type { Card }

/** The core's request on cards (`user-card`), which is where the screen learns who the person is. */
export interface UserCards {
  /** The user with this id and its card; the person's own without one. */
  card(user?: string): Promise<{ user: UserRef; card: Card }>
}

/** A user of the tether, as a line or a member says it. */
export interface UserRef { type: UserType; id: string; name: string; /** Whose it is: an agent's alone. */ owner?: string }

export const USER_TYPE_TEXT: Readonly<Record<UserType, string>> = { human: 'humano', soul: 'soul', agent: 'agente' }

const ID_WHOLE_MAX = 20
const ID_CUT = 8

/** An id as it fits beside a name: whole when short, else its first characters and "…". */
export const shortUserId = (id: string): string => (id.length > ID_WHOLE_MAX ? `${id.slice(0, ID_CUT)}…` : id)

/** "agente · 1a2b3c4d" */
export const userTag = (u: Pick<UserRef, 'type' | 'id'>): string => `${USER_TYPE_TEXT[u.type]} · ${shortUserId(u.id)}`

export type AvatarLook = { image: string } | { text: string }

/** The avatar's ceiling as data:, the daemon's (users/card.ts). */
export const AVATAR_IMAGE_MAX = 48 * 1024
export const isEmbedded = (avatar: string): boolean => /^data:/i.test(avatar)

/** How an avatar is drawn: an https address or an embedded image of the four kinds is an image; anything else is text. */
export function avatarLook(avatar: unknown): AvatarLook | undefined {
  if (typeof avatar !== 'string' || avatar === '') return undefined
  if (/^https:\/\//.test(avatar) || /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(avatar)) return { image: avatar }
  return isEmbedded(avatar) ? undefined : { text: avatar }
}

/** A value of a card in words. */
export const valueText = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? '')

/** The free fields: all but the avatar and the bio, in the order written. */
export const freeFields = (card: Card): Array<[string, unknown]> => Object.entries(card).filter(([k]) => k !== 'avatar' && k !== 'bio')

/** One pair of the form. `raw` is the value the card had (absent: a new pair), `shown` what its field showed for it. */
export interface FieldDraft { name: string; value: string; raw?: unknown; shown?: string }
export interface CardDraft { avatar: string; /** The bio now, and the one the card had with what its field showed for it. */ bio: string; bioRaw?: string; bioShown?: string; fields: readonly FieldDraft[] }

export const FIELD_REFUSAL = {
  noName: 'Dê um nome a esta propriedade.',
  taken: 'Já há uma propriedade com esse nome.',
  own: 'O avatar e a bio têm o próprio lugar: use outro nome.',
} as const

/** A number as JSON writes it: "007" and "0x10" are texts. */
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

/** What a changed field says. Only where the card had a number or a boolean may the text be one again; a text stays a text ("123"). */
function edited(text: string, raw: unknown): string | number | boolean {
  if (typeof raw !== 'number' && typeof raw !== 'boolean') return text
  const t = text.trim()
  if (t === 'true' || t === 'false') return t === 'true'
  return NUMBER.test(t) && Number.isFinite(Number(t)) ? Number(t) : text
}

/**
 * The whole card the form says, or which pair cannot be. A value nobody touched goes back as it was (a number stays a number, and a
 * line break the field could not show stays); a pair left empty is dropped.
 */
export function cardOf(d: CardDraft): { card: Card } | { wrong: number; why: string } {
  const entries: Array<[string, unknown]> = []
  if (d.avatar !== '') entries.push(['avatar', d.avatar])
  const bio = d.bioRaw !== undefined && d.bio === d.bioShown ? d.bioRaw : d.bio
  if (bio.trim() !== '') entries.push(['bio', bio])
  const seen = new Set<string>()
  for (const [i, f] of d.fields.entries()) {
    const name = f.name.trim()
    if (name === '' && f.value === '' && f.raw === undefined) continue
    if (name === '') return { wrong: i, why: FIELD_REFUSAL.noName }
    if (name === 'avatar' || name === 'bio') return { wrong: i, why: FIELD_REFUSAL.own }
    if (seen.has(name)) return { wrong: i, why: FIELD_REFUSAL.taken }
    seen.add(name)
    entries.push([name, f.raw !== undefined && f.value === f.shown ? f.raw : edited(f.value, f.raw)])
  }
  return { card: Object.fromEntries(entries) as Card }
}

/** Where a refusal of the daemon belongs: its words start with the field they are about (users/card.ts `readCard`). */
export function refusalPlace(message: string, names: readonly string[]): 'avatar' | 'bio' | number | undefined {
  if (/^avatar\b/.test(message)) return 'avatar'
  if (/^bio\b/.test(message)) return 'bio'
  const at = names.findIndex(n => n.trim() !== '' && message.startsWith(`${n.trim()}: `))
  return at < 0 ? undefined : at
}
