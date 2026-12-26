// The verbs of the `efforts` namespace: what any agent does with efforts. Each one is registered with the door (both exits:
// MCP tool `mcp__tether__efforts_<name>` and CLI `tether efforts <name>`), wrapped in the shared handling of the channels' verbs:
// an error with a `code` (the store's or a check's) is the verb's error result, the same on both exits. No verb refuses anyone for a
// role: there is no lock. But a caller without the proof of identity is refused with `not-proven` before the verb runs, unless the
// verb is a pure read (`EffortVerbDef.needsProof`), which runs and leaves marked `proven: false`.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon, VerbCaller, VerbResult } from '../../../src/daemon/ext-api.ts'
import { actsAsPerson, sightOf, unscoped, type SightApi } from '../../channels/daemon/sight.ts'
import { VERB_NS } from '../manifest.ts'
import { effortsSeenBy } from './beings.ts'
import type { EffortsCtx } from './ops.ts'
import { checkVerb } from './verbs/check.ts'
import { attachVerb, detachVerb, renameAttachmentVerb } from './verbs/attachments.ts'
import { fail, failOf, type EffortVerbDef } from './verbs/common.ts'
import { codeAddVerb, codeManyVerb, codeProbeVerb, codeRemoveVerb, codeSetVerb, codeVerb } from './verbs/code.ts'
import { closeVerb, createVerb, listVerb, ownerVerb, readVerb, reopenVerb, setVerb, tagVerb, writeVerb } from './verbs/effort.ts'
import { pathVerb } from './verbs/path.ts'
import { labelsVerb, labelVerb, unlabelVerb } from './verbs/labels.ts'
import { activityVerb, answerVerb, askVerb, editDecisionVerb, noteVerb, unanswerVerb } from './verbs/talk.ts'

export const EFFORT_VERBS: readonly EffortVerbDef[] = [
  createVerb, listVerb, readVerb, setVerb, writeVerb, ownerVerb, closeVerb, reopenVerb, tagVerb,
  askVerb, answerVerb, unanswerVerb, editDecisionVerb, noteVerb, activityVerb, labelsVerb, labelVerb, unlabelVerb, attachVerb, renameAttachmentVerb, detachVerb, pathVerb,
  codeAddVerb, codeSetVerb, codeRemoveVerb, codeVerb, codeManyVerb, codeProbeVerb, checkVerb,
]

/** The one-line summary of the extension in the door's instructions (kept inside the client's cut). */
export const SUMMARY = 'Efforts (frentes): units of work with owner, status, notes and checklist; open or take over one for lasting work; load skill tether:efforts.'

export const INSTRUCTIONS = 'Efforts are the units of work of this tether: each has an owner agent, a status (queued, doing, stalled, review, done), `now` and `next`, a markdown body, decisions, attachments, an Activity log and a channel of its own (its members are the people on it). There are no locks: any agent may do anything to any effort, and every change is recorded with who made it. The person calls them "frentes" on her screen; the tools are `efforts_*`. USE THEM WITHOUT BEING ASKED whenever the work will last (several steps, or more than a few minutes): when you start it, call `efforts_list` first and take over the effort that already covers it (`efforts_read`; `efforts_owner` if it is another agent\'s) or, only if none does, open one with `efforts_create` (title, `request` as it was asked, `now`, `next`) and set `status` to `doing`; at every step that moves, `efforts_note` what was done or found and update `now`, `next` and `status` with `efforts_set` (an effort left in `doing` with no note looks abandoned); when you need the person to decide, ask it in the effort with `efforts_ask` (one question, `options` when it is a choice) instead of asking in the chat and waiting, and read what she answered with `efforts_read` (if someone asks you a decision, `efforts_answer`); when you finish, `efforts_close` (it goes to review for the person) with a last note saying what is delivered. Skip all this for a quick answer or a one-step task. `efforts_note` is where you write what whoever takes the effort over later needs to know; `efforts_attach` puts a file in it. An effort has a checklist (`efforts_check`): your milestones (`list: agent`) and what is left for the person to do (`list: user`), steps nested in groups when the work is complex; mark each of your milestones as it moves (`op: set`, `state` queued, doing or done), and the person sees the progress; never mark a step of `user` (only the person does; you add, rename, move or remove it), and she never marks `agent`. In Claude Code the tools are `mcp__tether__efforts_list`, `mcp__tether__efforts_create`, `mcp__tether__efforts_set`, `mcp__tether__efforts_note`, `mcp__tether__efforts_ask`, `mcp__tether__efforts_close`. The skill `tether:efforts` has the step by step. The code of an effort is a repository and the branch the work is on (`efforts_code_add`, kept as a place, never a path); what git says about it (commits ahead of the delivery branch, merged, pushed, where the branch is open on this machine) is read when asked with `efforts_code`, never stored, and the tether only shows it. These tools may be deferred: if one is not loaded, load it with your tool search before concluding it does not exist.'

const NOT_PROVEN_CALLER = 'chamador sem prova de identidade'

/** What the refused caller does next: the tools always carry the proof; a pane started again gets a new key. */
const NOT_PROVEN_TEXT = 'este verbo só roda com prova de quem chama; use as ferramentas efforts_* do servidor tether, ou reinicie a guia para ela receber a chave de novo. Nada foi feito.'

/** Fails closed: only an explicit `false` lets a call run without proof; a rule that throws counts as needing it. */
const provingNeeded = (needs: boolean | ((args: Record<string, unknown>) => boolean), args: Record<string, unknown>): boolean => {
  try { return (typeof needs === 'function' ? needs(args) : needs) !== false } catch { return true }
}

/** A call that came without the proof of identity leaves marked, in the data, the text and the log. */
function mark(r: VerbResult, caller: VerbCaller, name: string, log: (m: string) => void): VerbResult {
  if (caller.proven) return r
  log(`efforts ${name} chamado por ${caller.slotId} sem prova de identidade (${caller.via})`)
  const data = typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data) ? r.data : {}
  return { ...r, text: `${r.text} (${NOT_PROVEN_CALLER})`, data: { ...data, proven: false } }
}

/** Registers at once (the tools exist from the first `initialize`); a call waits for the record, which `ready` says. */
export function registerEffortVerbs(api: Pick<TetherDaemon, 'verbs' | 'log'> & SightApi, ready: Promise<EffortsCtx>): IDisposable[] {
  const out: IDisposable[] = []
  for (const def of EFFORT_VERBS) {
    out.push(api.verbs.register({
      ns: VERB_NS, name: def.name, description: def.description, help: def.help, input: def.input, beings: def.beings,
      ...(def.houseEffect ? { houseEffect: def.houseEffect, houseTargets: def.houseTargets ?? [] } : {}),
      ...(def.positional ? { positional: def.positional } : {}),
      run: async (caller, args) => {
        if (!caller.proven && provingNeeded(def.needsProof, args)) {
          api.log(`efforts ${def.name} recusado a ${caller.slotId}: sem prova de identidade (${caller.via})`)
          return fail('not-proven', NOT_PROVEN_TEXT, { proven: false })
        }
        let r: VerbResult
        try {
          const whole = await ready
          const sight = sightOf(api, caller)
          const ctx: EffortsCtx = { ...(sight ? effortsSeenBy(whole, sight) : whole), ...(actsAsPerson(api, caller) ? { asPerson: true as const } : {}) }
          r = await unscoped(api, () => def.run(ctx, caller, args))
        } catch (e) { r = failOf(e); if ((r.data as { error?: string }).error === 'internal') api.log(`efforts ${def.name}: ${(e as Error).stack ?? (e as Error).message}`) }
        return mark(r, caller, def.name, (m) => api.log(m))
      },
    }))
  }
  out.push(api.verbs.instructions(INSTRUCTIONS, SUMMARY))
  return out
}
