// A user's card (`channels.card`): what it says about itself to who shares a channel with it. It is one per user, not per channel,
// and it is only text to be read: nothing in the tether may decide anything by it.
import { z } from 'zod'
import { propsSchema } from './props.ts'

/** The person's own card, which she writes in settings.json. */
export const PERSON_CARD_KEY = 'extensions.channels.card'
/** Key of the card on the pane object of a being or of a pane: it goes when its owner does. */
export const CARD_KEY = 'card'
/** The ceiling of a card, in the UTF-8 bytes `propsBytes` counts. */
export const CARD_BYTES_MAX = 2048

/** Flat as the props, with no null; `bio` and `avatar`, when there, are texts. */
export const cardSchema = propsSchema.superRefine((card, ctx) => {
  for (const [key, value] of Object.entries(card)) if (value === null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'valor: texto, número, true ou false' })
  for (const key of ['bio', 'avatar']) if (Object.hasOwn(card, key) && typeof card[key] !== 'string') ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'esperava texto' })
}).transform((card) => card as Record<string, string | number | boolean>)
export type Card = z.output<typeof cardSchema>
