// The verbs of the `efforts` namespace: what any agent does with efforts. Each one is registered with the door (both exits:
// MCP tool `mcp__tether__efforts_<name>` and CLI `tether efforts <name>`), wrapped in the shared handling of the channels' verbs:
// an error with a `code` (the store's or a check's) is the verb's error result, the same on both exits; a caller without the
// proof of identity runs the same and leaves marked `proven: false`. No verb refuses anyone for a role: there is no lock.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon, VerbCaller, VerbResult } from '../../../src/daemon/ext-api.ts'
import { VERB_NS } from '../manifest.ts'
import type { EffortsCtx } from './ops.ts'
import { attachVerb, detachVerb, renameAttachmentVerb } from './verbs/attachments.ts'
import { failOf, type EffortVerbDef } from './verbs/common.ts'
import { codeAddVerb, codeManyVerb, codeProbeVerb, codeRemoveVerb, codeSetVerb, codeVerb } from './verbs/code.ts'
import { closeVerb, createVerb, listVerb, ownerVerb, readVerb, reopenVerb, setVerb, tagVerb, writeVerb } from './verbs/effort.ts'
import { pathVerb } from './verbs/path.ts'
import { labelsVerb, labelVerb, unlabelVerb } from './verbs/labels.ts'
import { activityVerb, answerVerb, askVerb, noteVerb, unanswerVerb } from './verbs/talk.ts'

export const EFFORT_VERBS: readonly EffortVerbDef[] = [
  createVerb, listVerb, readVerb, setVerb, writeVerb, ownerVerb, closeVerb, reopenVerb, tagVerb,
  askVerb, answerVerb, unanswerVerb, noteVerb, activityVerb, labelsVerb, labelVerb, unlabelVerb, attachVerb, renameAttachmentVerb, detachVerb, pathVerb,
  codeAddVerb, codeSetVerb, codeRemoveVerb, codeVerb, codeManyVerb, codeProbeVerb,
]

export const INSTRUCTIONS = 'Efforts are the units of work of this tether: each has an owner agent, a status (queued, doing, stalled, review, done), `now` and `next`, a markdown body, decisions, attachments, an Activity log and a channel of its own (its members are the people on it). There are no locks: any agent may do anything to any effort, and every change is recorded with who made it. The owner keeps `now`, `next` and `status` up to date (`efforts_set`); a decision for the person is opened with `efforts_ask`; `efforts_note` is where you write what whoever takes the effort over later needs to know. Closing as an agent sends it to review for the person. The code of an effort is a repository and the branch the work is on (`efforts_code_add`, kept as a place, never a path); what git says about it (commits ahead of the delivery branch, merged, pushed, where the branch is open on this machine) is read when asked with `efforts_code`, never stored, and the tether only shows it. These tools may be deferred: if one is not loaded, load it with your tool search before concluding it does not exist.'

const NOT_PROVEN_CALLER = 'chamador sem prova de identidade'

function mark(r: VerbResult, caller: VerbCaller, name: string, log: (m: string) => void): VerbResult {
  if (caller.proven) return r
  log(`efforts ${name} chamado por ${caller.slotId} sem prova de identidade (${caller.via})`)
  const data = typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data) ? r.data : {}
  return { ...r, text: `${r.text} (${NOT_PROVEN_CALLER})`, data: { ...data, proven: false } }
}

/** Registers at once (the tools exist from the first `initialize`); a call waits for the record, which `ready` says. */
export function registerEffortVerbs(api: Pick<TetherDaemon, 'verbs' | 'log'>, ready: Promise<EffortsCtx>): IDisposable[] {
  const out: IDisposable[] = []
  for (const def of EFFORT_VERBS) {
    out.push(api.verbs.register({
      ns: VERB_NS, name: def.name, description: def.description, help: def.help, input: def.input,
      ...(def.positional ? { positional: def.positional } : {}),
      run: async (caller, args) => {
        let r: VerbResult
        try {
          r = await def.run(await ready, caller, args)
        } catch (e) { r = failOf(e); if ((r.data as { error?: string }).error === 'internal') api.log(`efforts ${def.name}: ${(e as Error).stack ?? (e as Error).message}`) }
        return mark(r, caller, def.name, (m) => api.log(m))
      },
    }))
  }
  out.push(api.verbs.instructions(INSTRUCTIONS))
  return out
}
