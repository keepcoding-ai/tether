// The four families of the screen afar at the portal, and the digest, as one: a request goes to the family its line is of, the news and the
// tick go to all. A family grows in its own file; this one does not change.
import { DIGEST_CODES } from '../../remote/afar/digest.ts'
import { HOUSE_CODES } from '../../remote/afar/house.ts'
import type { AfarOp } from '../../remote/afar/index.ts'
import { ITEMS_CODES } from '../../remote/afar/items.ts'
import { NOTES_CODES } from '../../remote/afar/notes.ts'
import { TALK_CODES } from '../../remote/afar/talk.ts'
import { digestFamily } from './digest.ts'
import { houseFamily } from './house.ts'
import { itemsFamily } from './items.ts'
import { notImplemented, refusal, type AfarFamily, type AfarHouse } from './kinds.ts'
import { notesFamily } from './notes.ts'
import { talkFamily } from './talk.ts'

export type { AfarAnswer, AfarDue, AfarEvtName, AfarFamily, AfarNews } from './kinds.ts'

export function afarFamilies(h: AfarHouse): AfarFamily {
  const all: { codes: object; family: AfarFamily }[] = [
    { codes: HOUSE_CODES, family: houseFamily(h) }, { codes: TALK_CODES, family: talkFamily(h) },
    { codes: ITEMS_CODES, family: itemsFamily(h) }, { codes: NOTES_CODES, family: notesFamily(h) },
    { codes: DIGEST_CODES, family: digestFamily(h) },
  ]
  return {
    async serve(op: AfarOp, body, barred, scopes, device) {
      const of = all.find((f) => Object.hasOwn(f.codes, op))
      if (!of) return notImplemented()
      try { return await of.family.serve(op, body, barred, scopes, device) } catch (e) { return refusal(e) }
    },
    news(n) { for (const f of all) f.family.news(n) },
    take(nowMs, followed) { return all.flatMap((f) => f.family.take(nowMs, followed)) },
  }
}
