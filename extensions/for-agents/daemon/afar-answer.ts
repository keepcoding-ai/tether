// What an answer from afar may choose on an agent's card. A device that is only unlocked answers what is asked now; it never gives
// the agent more than this once: what holds for the session, for ever, or in a mode that stops asking is the computer's. The option
// is read by its label on the screen (an id says less: "Yes, and bypass permissions" may be the `yes` of a card), and one that is
// not known here is refused. Pure.
import type { Detected } from '../conductor-api.ts'

/** A permission given for the one act on the screen. */
const ONCE = /^(?:Yes|Yes, proceed|(?:Yes, )?allow(?: (?:just |only )?(?:this )?once)?|Yes, (?:just|only) (?:this )?(?:once|this time))$/i
/** The other answers of a dialog that give nothing: turning it down, saying what to change, a plan whose edits are still asked one by one. */
const GIVES_NOTHING = /^(?:No|Cancel|Tell Claude what to change|Yes, manually approve edits)(?:$|[\s,.:])/i
const SWITCH_MODEL = /^Switch model\?$/i
const SWITCH = /^Yes, switch to\b/i
/** The agent's own form of questions (AskUserQuestion): its answers are words for the agent and give nothing, whatever they say. */
const FORM = /^\s*Ask(?: · |\s{2,})/
/** In a list that is not that form, which may be a permission whose card was read as a question. */
const GIVES = /^(?:allow|approve|accept|always|trust)\b|don.t ask again|(?:for|during) (?:this|the) session|accept edits|auto[ -]?(?:mode|accept)|bypass/i

/** The label without the key it may be chosen by (`(y)`) nor the description after it on the same row. */
const bare = (label: string): string => label.trim().split(/\s{2,}/)[0]!.replace(/\s*\((?:[a-z]|esc|enter|tab)\)$/i, '').trim()

/** Whether `choice` may be answered from afar on this card. The option is the first with that id, the one the conductors pick. */
export function answersFromAfar(seen: Detected, choice: string): boolean {
  if (choice === 'no') return true
  if (choice === 'session' || choice === 'always' || !('card' in seen)) return false
  const { card, state } = seen
  const option = card.options.find((o) => o.id === choice)
  if (!option) return false
  const label = bare(option.label)
  if (state === 'permission') return ONCE.test(label) || /^No\b/i.test(label)
  if (state === 'dialog') return GIVES_NOTHING.test(label) || (SWITCH_MODEL.test(card.title.trim()) && SWITCH.test(label))
  return card.ask !== undefined || FORM.test(card.text) || !GIVES.test(label)
}
