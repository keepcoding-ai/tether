// The verbs of the `agents` namespace (tether for agents, contract 3): what an owner does with its desks and panes. Each verb
// is a file of verbs/; this registers them with the door (`verbs.register`, both exits: MCP tool `mcp__tether__agents_<name>`
// and CLI `tether agents <name>`), wraps each in the shared handling and adds the paragraph of the server's instructions.
//
// The shared handling: an error thrown below a verb (a `ConductError`, an ownership refusal, a door error: anything with a
// `code`) is the verb's error result, the same on both exits; a call whose caller did not prove its identity
// (`caller.proven === false`, B4) is refused with `not-proven` before the verb runs, unless the verb is a pure read
// (`VerbDef.needsProof`): anyone may name another's slot, and the name alone commands nothing. A read runs and leaves marked
// `proven: false` in its data and text.
//
// Wiring in daemon.ts, one line after `wire` builds the pieces:   `disposables.push(...registerVerbs(api, { store, gate }))`
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon, VerbCaller, VerbResult } from '../../../src/daemon/ext-api.ts'
import { LAST_ANSWER_REQUEST } from '../../../src/remote/peek.ts'
import { DESK_VERB_NS, VERB_NS } from '../manifest.ts'
import { readLastAnswer } from './last-answer-read.ts'
import { createScreenReaders } from '../screen/index.ts'
import type { WriteGate } from './guard.ts'
import { markBeing } from './owner.ts'
import type { OwnershipStore } from './ownership.ts'
import type { OpeningClock } from '../opening.ts'
import { Openings } from './opening.ts'
import type { WithYou } from './with-you.ts'
import { requestVerb } from './verbs/request.ts'
import { answerVerb } from './verbs/answer.ts'
import { closeVerb } from './verbs/close.ts'
import { commandVerb, PendingCommands } from './verbs/command.ts'
import { compactVerb } from './verbs/compact.ts'
import { fail, failOf, type VerbApi, type VerbDef, type VerbDeps } from './verbs/common.ts'
import { declareVerb } from './verbs/declare.ts'
import { DESK_VERBS } from './verbs/desks.ts'
import { controlsVerb } from './verbs/controls.ts'
import { giveVerb } from './verbs/give.ts'
import { giveDeskVerb } from './verbs/give-desk.ts'
import { handVerb } from './verbs/hand.ts'
import { inventoryVerb } from './verbs/inventory.ts'
import { hibernateVerb, SleepBridge } from './verbs/hibernate.ts'
import { suspendVerb } from './verbs/suspend.ts'
import { interruptVerb } from './verbs/interrupt.ts'
import { keysVerb } from './verbs/keys.ts'
import { labelsVerb, labelVerb } from './verbs/labels.ts'
import { lastAnswerVerb } from './verbs/last-answer.ts'
import { listVerb } from './verbs/list.ts'
import { moveVerb } from './verbs/move.ts'
import { openVerb } from './verbs/open.ts'
import { readScreenVerb } from './verbs/read-screen.ts'
import { computerVerb } from './verbs/computer.ts'
import { contextVerb } from './verbs/context.ts'
import { restartVerb } from './verbs/restart.ts'
import { revokeVerb } from './verbs/revoke.ts'
import { sendVerb } from './verbs/send.ts'
import { typeVerb } from './verbs/type.ts'
import { wakeVerb } from './verbs/wake.ts'
import { createWorkVerb, workVerb } from './verbs/work.ts'
import { dropPlans, type StepCounts } from './verbs/work-steps.ts'
import type { SilenceFollow } from './work-silence-follow.ts'

/** What the verbs need of the extension's wiring (the `store` and `gate` of `wire`). `counts`: shared with the clock of the steps (work-clock.ts). `silence`: why a background command is quiet. */
export interface VerbsWiring { store: OwnershipStore; gate: WriteGate; withYou?: WithYou; direct?: VerbDeps['direct']; openingClock?: OpeningClock; counts?: StepCounts; silence?: Pick<SilenceFollow, 'state'> }

/** The contract's table 3.1, in order; computer after restart; hibernate, suspend, wake and move after it; give-desk after give; hand, inventory and controls after revoke; compact after context; label and labels last. */
export const AGENT_VERBS: readonly VerbDef[] = [
  listVerb, openVerb, sendVerb, interruptVerb, readScreenVerb, workVerb, declareVerb, lastAnswerVerb, answerVerb, commandVerb,
  typeVerb, keysVerb, closeVerb, restartVerb, computerVerb, hibernateVerb, suspendVerb, wakeVerb, moveVerb, giveVerb, giveDeskVerb, revokeVerb, handVerb, inventoryVerb, controlsVerb, contextVerb, compactVerb, requestVerb, labelVerb, labelsVerb,
]

/** The one-line summary of the extension in the door's instructions (kept inside the client's cut). */
export const SUMMARY = 'Desks and panes the person gave you: list, hibernate, suspend, compact, move, read and command them; start with `agents_list`; load skill tether:for-agents.'

export const INSTRUCTIONS = [
  'You can own desks and panes of the tether: the person gives them to you, and over what is in them you have the power she has.',
  '`agents list` shows what is yours and what you may do with each pane; run it to find your way again after compacting.',
  '`agents hibernate` puts one of your panes, or a desk of yours (`desk`), to sleep as the person does (the processes stop and do not start with the tether); `agents wake` brings them back; `agents list` marks what sleeps with `asleep`.',
  '`agents suspend` stops one of your panes to save resources but, unlike hibernate, the pane comes back on its own when anything uses it (a send, a read, the person); hibernate only returns with `agents wake`. `agents list` marks it `suspended`. A pane the person marked "Não suspender" shows `noSuspend` in `agents list` and `agents suspend` refuses it with `no-suspend` (only the person lifts the mark; hibernate is still allowed).',
  '`agents context` tells how full the context window of your own pane (or of a pane of yours) is: `usedPercent` is used over the whole window; when `discrepancy` is set, go by the larger of it and `engineReported`.',
  '`agents compact` compacts the conversation of your own pane (no `guia`; deferred to the end of your turn, and `agents context` shows `pendingCompact: true` until then) or of a pane you command, with the engine\'s own command; `file` names a file the summary must retain and `instructions` what else to keep (codex compacts only bare: `unsupported-instructions`). Measure with `agents context` first.',
  '`agents move` takes one of your panes to another desk of yours; it restarts and wakes nothing.',
  '`agents label` puts labels on (`add`) or takes them off (`remove`) your own pane or a pane you command, by name; `agents labels` lists the catalog; `agents list` shows each pane\'s labels and filters by `label`.',
  '`agents request` asks the person for a pane of yours she is holding: when she leaves it idle the tether nudges you once; ask only if you need it. She answers on the pane (it comes back, or she still needs it); with no answer in the time she set it comes back to you, never while she has unsent text. The outcome reaches you as a notice. `kept` means she took it for herself: wait for her to give it back.',
  'What happens in your panes reaches you as <channel source="tether" origin="for-agents" ...>. The person sees everything and may take any pane back at any time; an act on a pane she holds answers `with-user`.',
].join('\n')

const NOT_PROVEN_CALLER = 'chamador sem prova de identidade'

/** What the refused caller does next: the tools always carry the proof; a pane started again gets a new key. */
const NOT_PROVEN_TEXT = 'este verbo só roda com prova de quem chama; use as ferramentas agents_* do servidor tether, ou reinicie a guia para ela receber a chave de novo. Nada foi feito.'

/** Fails closed: only an explicit `false` lets a call run without proof; a rule that throws counts as needing it. */
const provingNeeded = (needs: boolean | ((args: Record<string, unknown>) => boolean), args: Record<string, unknown>): boolean => {
  try { return (typeof needs === 'function' ? needs(args) : needs) !== false } catch { return true }
}

/** A call that came without the proof of identity leaves marked, in the data, the text and the log. */
function mark(r: VerbResult, caller: VerbCaller, verb: string, log: (m: string) => void): VerbResult {
  if (caller.proven) return r
  log(`${verb} chamado por ${caller.slotId} sem prova de identidade (${caller.via})`)
  const data = typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data) ? r.data : {}
  return { ...r, text: `${r.text} (${NOT_PROVEN_CALLER})`, data: { ...data, proven: false } }
}

export function registerVerbs(api: VerbApi & Pick<TetherDaemon, 'verbs' | 'onSlot'>, wiring: VerbsWiring): IDisposable[] {
  const readers = createScreenReaders({ joinWrapped: false })
  const pending = new PendingCommands()
  const sleep = new SleepBridge(api)
  const openings = new Openings(wiring.openingClock)
  const deps: VerbDeps = { api, store: wiring.store, gate: wiring.gate, readers, pending, sleep, openings, ...(wiring.withYou ? { withYou: wiring.withYou } : {}), ...(wiring.direct ? { direct: wiring.direct } : {}) }
  pending.bind(deps)
  const out: IDisposable[] = [
    sleep.listen(),
    toDisposable(() => sleep.dispose()),
    api.onSlot((ev) => {
      if (ev.kind !== 'removed') return
      readers.drop(ev.slot.slotId)
      dropPlans(api, ev.slot.slotId).catch((e: unknown) => api.log(`apagar os passos declarados de ${ev.slot.slotId} falhou: ${(e as Error).message}`))
    }),
    api.slots.onState((s) => { if (s.turn !== 'busy' && pending.count(s.slotId) > 0) void pending.flush() }),
    pending.dispose(),
    openings.dispose(),
    toDisposable(() => readers.dispose()),
  ]
  const { counts, silence } = wiring
  const work = counts || silence ? createWorkVerb({ ...(counts ? { counts } : {}), ...(silence ? { silence: (slotId, id) => silence.state(slotId, id) } : {}) }) : workVerb
  const all = [...AGENT_VERBS.map((def) => ({ ns: VERB_NS, def: def === workVerb ? work : def })), ...DESK_VERBS.map((def) => ({ ns: DESK_VERB_NS, def }))]
  for (const { ns, def } of all) {
    out.push(api.verbs.register({
      // Every verb is offered to beings: what one may touch is the reach's (door/reach.ts) and the ownership's to say.
      beings: true,
      ns, name: def.name, description: def.description, help: def.help, input: def.input,
      ...(def.positional ? { positional: def.positional } : {}),
      run: async (caller, args) => {
        if (!caller.proven && provingNeeded(def.needsProof, args)) {
          api.log(`${ns} ${def.name} recusado a ${caller.slotId}: sem prova de identidade (${caller.via})`)
          return fail('not-proven', NOT_PROVEN_TEXT, { proven: false })
        }
        let r: VerbResult
        try {
          if (caller.being) await markBeing(api, caller.being.id, caller.being.name)
          r = await def.run(caller.proven ? deps : { ...deps, store: deps.store.unproven() }, caller, args)
        } catch (e) { r = failOf(e); if (r.data && (r.data as { error?: string }).error === 'internal') api.log(`${ns} ${def.name}: ${(e as Error).stack ?? (e as Error).message}`) }
        return mark(r, caller, `${ns} ${def.name}`, (m) => api.log(m))
      },
    }))
  }
  // The last answer as a read of the portal (RR6 6.4): one request beside the verbs, reached only through EXT_READS.
  out.push(api.requests.handle(LAST_ANSWER_REQUEST, (args) => readLastAnswer(deps, args)))
  out.push(api.verbs.instructions(INSTRUCTIONS, SUMMARY))
  return out
}
