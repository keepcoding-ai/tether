// A member's own small object in a channel (`channels_props`): what it keeps there for itself, a session id for instance. Only that
// member reads it, and it comes in the `props` attribute of what the channel delivers to it. The tether never reads into it.
// Flat on purpose: a typed header turns square brackets into parentheses, so a list would not survive it.
import { z } from 'zod'

/** The ceiling of the object as it goes in the attribute (`propsLine`), in UTF-8 bytes. */
export const PROPS_BYTES_MAX = 512

export const propsSchema = z.record(
  z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, 'nome de campo: começa com letra; letras, números, ponto, hífen e _, até 64'),
  z.union([z.string(), z.number().finite(), z.boolean(), z.null()], { errorMap: () => ({ message: 'valor: texto, número, true, false ou null (sem lista nem objeto dentro)' }) }),
)
export type MemberProps = z.infer<typeof propsSchema>

/** props.json of a channel. `since` is the membership the object belongs to (`Member.since`): one from before is never read. */
export const propsFileSchema = z.object({ version: z.literal(1), members: z.record(z.string(), z.object({ since: z.string(), props: propsSchema })) })
export type PropsFile = z.infer<typeof propsFileSchema>

/**
 * The object on one line, as an attribute or a typed header carries it unchanged: what those would drop, collapse or replace
 * (control characters, runs of spaces, square and angle brackets) goes as a JSON escape, so `JSON.parse` gives back the same object.
 */
export function propsLine(props: MemberProps): string {
  return JSON.stringify(props)
    .replace(/[\u007f-\u009f[\]<>&\u2028\u2029]|(?<= ) /g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

export const propsBytes = (props: MemberProps): number => new TextEncoder().encode(propsLine(props)).length
