// What every verb of `efforts` shares: the definition (the channels' shape, with the efforts' context), who the caller is as an
// author, the arguments a verb may clear with "", and the lines the results print. The results and the plain readers are the
// channels' (extensions/channels/daemon/verbs/common.ts): an error with a `code` is the verb's error, the same on both exits.
import { slotTitle } from '../../../../app/shared/agent-info.ts'
import type { VerbCaller, VerbResult } from '../../../../src/daemon/ext-api.ts'
import { refuse } from '../../../channels/daemon/verbs/common.ts'
import { STATUS_LABEL, type Author, type Effort, type Summary } from '../../rules.ts'
import type { EffortsCtx } from '../ops.ts'

export { fail, failOf, ok, optFlag, optInt, optString, optStrings, refuse, wantString } from '../../../channels/daemon/verbs/common.ts'

export interface EffortVerbDef {
  name: string
  description: string
  help: string
  input: Record<string, unknown>
  positional?: readonly string[]
  /** Offered to beings, or only to one with the person's power; and what the act does beyond the caller's panes, with the arguments that name what it is on (VerbContribution). */
  beings: true | 'total'
  houseEffect?: string
  houseTargets?: readonly string[]
  /**
   * Whether the call needs the caller's proof of identity: anyone may name another's slot, so only a pure read runs without it
   * (verbs.ts refuses the rest). Required, so a new verb has to say it; a function decides by the raw arguments.
   */
  needsProof: boolean | ((args: Record<string, unknown>) => boolean)
  run(ctx: EffortsCtx, caller: VerbCaller, args: Record<string, unknown>): Promise<VerbResult>
}

export const EFFORT_PROP = { type: 'string', description: "The effort: its id (`e_…`) or its channel's name." }
export const AGENT_PROP = { type: 'string', description: "The agent: its slot id, or its pane's name when it is unique among the live agent panes." }
export const LABELS_PROP = { type: 'array', items: { type: 'string' }, description: 'Labels of the catalog, by id or by text.' }

/** The caller as the author of the act: an agent by its tab's name. */
export const authorOfCaller = (ctx: Pick<EffortsCtx, 'asPerson'>, caller: VerbCaller): Author => ({ id: caller.slotId, name: slotTitle(caller.state), ...(ctx.asPerson ? { asPerson: true as const } : {}) })

/** A text the verb may clear: absent is undefined, "" is null. */
export function clearable(args: Record<string, unknown>, key: string): string | null | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') refuse('bad-request', `${key}: esperava texto`)
  return v === '' ? null : v
}

/** A list the verb may clear: absent is undefined, "" or [] is null; a single text is a list of one. */
export function clearableList(args: Record<string, unknown>, key: string): string[] | null | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  if (v === '') return null
  const list = typeof v === 'string' ? [v] : v
  if (!Array.isArray(list) || list.some((x) => typeof x !== 'string' || x === '')) refuse('bad-request', `${key}: esperava uma lista de textos`)
  return list.length === 0 ? null : (list as string[])
}

/** One effort in one line: id, title, status, owner. The owner's name: the one recorded, else the tether's name of the slot, else the id. */
export function effortLine(ctx: Pick<EffortsCtx, 'nameOf'>, e: Effort | Summary): string {
  const owner = e.ownerName || (e.owner ? ctx.nameOf?.(e.owner) : undefined) || e.owner || 'nenhum'
  return `${e.id} "${e.title}" · ${STATUS_LABEL[e.status]} · dono ${owner}`
}
