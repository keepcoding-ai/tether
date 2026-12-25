// `agents open`: a new pane in one of the owner's desks. It is born by `slots.create({ desk, onBehalfOf })`: the pane enters
// inactive (it never takes the front) and, being in a desk of the owner, is commanded by inheritance with no data of its own.
// The launch arguments come from the engine's conductor (`model` and `effort` included). The first-open dialogs are the conductor's
// `boot`, run in the background: the verb does not wait for the agent to come up. While the boot runs, the pane's delivery is
// claimed: a dialog (Claude's folder trust) shows no turn and no card to the door, so a queued message would be typed into the
// dialog, its text lost and its Enter taken as the dialog's answer. `brief` is a `send` queued right after, and goes first once
// the boot ends (the queue keeps its order).
import { suggestFolder, suggestProfile } from '../../../../src/core/desk-habits.ts'
import { slotTitle } from '../../../../app/shared/agent-info.ts'
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import type { DeskMapDesk, SlotKind, SlotState } from '../../../../src/daemon/protocol.ts'
import { conductorRegistry, type ConductorTarget } from '../../conductor-api.ts'
import { EXT_ID as COMPUTER_EXT } from '../../../computer/manifest.ts'
import { PROFILE_OPTION as COMPUTER_OPTION } from '../../../computer/rules.ts'
import { buildContext } from '../context.ts'
import { capabilityOn, OBJECT_KEYS, type Inventory } from '../../rules.ts'
import { ok, optString, outside, refuse, touch, wantString, type VerbDef, type VerbDeps } from './common.ts'
import { desksOfBeing, firstDesk } from './desks.ts'
import { deliverAsOwner } from './send.ts'

/** The conductor's view of a pane that does not exist yet: only the engine's kind is known. */
function futureTarget(kind: string): ConductorTarget {
  return { paneId: '', type: 'terminal', slot: { slotId: '', kind, status: 'queued', cwd: '' } as unknown as SlotState }
}

/**
 * The desk of a being that named none: the one the act came from (`from`), else its only one, else its first, made now. With
 * several it says which it has and opens nothing. A desk is made only when the folder is known: a new desk has no habit to give it.
 */
async function deskForBeing(deps: VerbDeps, caller: VerbCaller, from: string | undefined, cwd: string | undefined): Promise<string> {
  const mine = desksOfBeing(deps, caller.slotId)
  const cameFrom = from === undefined ? undefined : deps.api.desks.deskOf(from)?.id ?? from
  const hit = mine.find((d) => d.id === cameFrom) ?? (mine.length === 1 ? mine[0] : undefined)
  if (hit) return hit.id
  if (cameFrom !== undefined && deps.api.desks.map()?.desks.some((d) => d.id === cameFrom && d.kind === 'queue') && deps.store.commandsDesk(caller.slotId, cameFrom)) return cameFrom
  if (mine.length > 1) refuse('which-desk', `você tem mais de uma mesa; diga em qual abrir (desk): ${mine.map((d) => `${d.id} (${d.name})`).join(', ')}`, { desks: mine })
  if (!cwd) refuse('bad-request', NO_FOLDER)
  return (await firstDesk(deps, caller)).id
}

const NO_FOLDER = 'cwd: sem pasta pedida nem hábito da mesa; informe a pasta'

export const openVerb: VerbDef = {
  name: 'open',
  needsProof: true,
  description: 'Open a new pane (an agent of an engine, or a shell) in one of your desks. It is born commanded by you, and never takes the front from the person. `brief` is sent to the agent as its first message when it is ready. Returns the pane id at once; the agent may still be starting.',
  help: 'Abre uma guia nova (agente ou shell) numa mesa sua.',
  input: {
    type: 'object',
    properties: {
      kind: { type: 'string', description: "The engine ('claude', 'soul', 'codex'...) or 'shell'." },
      cwd: { type: 'string', description: 'The working folder. Absent: the one the desk is used to (the folder of your own pane first).' },
      desk: { type: 'string', description: 'The desk (id or name). Absent: the one that fits you (a desk of yours, else the one of your own pane, else the one on the screen). An agent outside the tether with several desks must say it (`which-desk` lists them); with none, its first is created.' },
      from: { type: 'string', description: 'For an agent outside the tether, with no `desk`: the pane (its id) whose event led to this call; the new pane goes to the desk of that one.' },
      name: { type: 'string' },
      profile: { type: 'string', description: 'Launch profile id.' },
      model: { type: 'string' },
      effort: { type: 'string' },
      args: { type: 'array', items: { type: 'string' }, description: 'Extra launch arguments.' },
      brief: { type: 'string', description: 'The first message for the agent.' },
      computer: { type: 'boolean', description: "Computer use for this agent (the screen, the mouse and the keyboard of the person's computer): true or false overrides the profile's choice. Absent: what the profile says." },
    },
    required: ['kind'],
  },
  positional: ['kind', 'cwd'],
  async run(deps: VerbDeps, caller, args) {
    const owner = caller.slotId
    const kind = wantString(args, 'kind')
    const askedCwd = optString(args, 'cwd')
    const name = optString(args, 'name')
    const asked = optString(args, 'profile')
    const model = optString(args, 'model')
    const effort = optString(args, 'effort')
    const brief = optString(args, 'brief')
    const extra = args.args
    const computer = args.computer
    if (computer !== undefined && typeof computer !== 'boolean') refuse('bad-request', 'computer: esperava verdadeiro ou falso')
    if (extra !== undefined && !(Array.isArray(extra) && extra.every((x) => typeof x === 'string'))) refuse('bad-request', 'args: esperava uma lista de textos')
    if (kind !== 'shell' && !deps.api.agents.get(kind)) refuse('agent-unavailable', `o motor ${kind} não está disponível`)
    if (kind === 'shell' && (model || effort || brief)) refuse('bad-request', 'um shell não leva model, effort nem brief')
    if (asked && !deps.api.profiles.get(asked)) refuse('bad-request', `não existe o perfil ${asked}`)

    // The desk: the one pointed at (it must exist; no lock), else the one the placement rule gives this agent.
    const wanted = optString(args, 'desk')
    let deskId: string
    if (wanted) {
      let desk: DeskMapDesk
      try { desk = deps.api.desks.pointed(wanted) } catch (e) { refuse('unknown-desk', (e as Error).message) }
      if (desk.kind === 'system') refuse('bad-request', `a mesa "${desk.name}" é de sistema`)
      deskId = desk.id
    } else if (caller.being) {
      deskId = await deskForBeing(deps, caller, optString(args, 'from'), askedCwd)
    } else {
      const placed = deps.api.desks.placeForAgent(owner)
      if (!placed) refuse('no-desk', 'não há mesa comum onde abrir a guia')
      deskId = placed.deskId
    }
    // What the person did not say comes from the habits of the desk where the pane is born (core/desk-habits): the folder (the
    // agent's own pane counts as pointed), the profile (the engine's default, then its first, when there is no habit).
    const habits = await deps.api.desks.habitsOf(deskId)
    const pointed = askedCwd ?? deps.api.slots.get(owner)?.cwd
    // A being gets a folder only from its own desk: the overall habit is what others opened.
    const cwd = suggestFolder({ habits: caller.being ? { ...habits, global: { ...habits.global, folders: [] } } : habits, ...(pointed ? { pointed } : {}) })
    if (!cwd) refuse('bad-request', NO_FOLDER)
    const profile = asked ?? suggestProfile({ habits, profiles: deps.api.profiles.list(), engine: kind })
    const inv = deps.api.objects.get<Inventory>('desk', deskId, OBJECT_KEYS.inventory)
    if (!capabilityOn('open-close', inv)) refuse('off', 'abrir e fechar guias está desligado nesta mesa')

    let launch: string[] = []
    let proven = true
    // The engine's conductor always speaks for the launch, with what there is (model, effort, cwd): it carries what the engine
    // needs to come up quietly (Codex: no update dialog, the folder trusted), not only the translation of model and effort.
    const c = conductorRegistry.pick(futureTarget(kind), 'launchArgs')
    if (c) {
      const r = c.launchArgs!({ ...(model ? { model } : {}), ...(effort ? { effort } : {}), cwd })
      launch = r.value
      proven = r.proven
    } else if (model || effort) {
      refuse('bad-request', `o motor ${kind} não sabe traduzir model nem effort`)
    }
    const all = [...launch, ...((extra as string[] | undefined) ?? [])]
    const slot = await deps.api.slots.create({
      kind: kind as SlotKind, cwd, desk: deskId, onBehalfOf: owner,
      ...(name ? { name } : {}), ...(profile ? { profileId: profile } : {}), ...(all.length ? { args: all } : {}),
      ...(computer !== undefined ? { ext: { [COMPUTER_EXT]: { [COMPUTER_OPTION]: computer } } } : {}),
    })
    const paneId = slot.slotId
    if (caller.being) await deps.store.bornPane(paneId, deskId, owner)
    deps.api.desks.agentOpened(owner, deskId)
    deps.api.desks.noteHabit(deskId, { folder: cwd, ...(profile ? { profileId: profile } : {}) })
    touch(deps, paneId, owner, 'open')

    // First-open dialogs: the conductor's, in the background (the agent is not up yet).
    const target: ConductorTarget = { paneId, type: 'terminal', slot }
    const booter = conductorRegistry.pick(target, 'boot')
    if (booter) {
      // The boot outlives the call, so it does not run in a being's scope.
      outside(deps, () => {
        const claim = deps.api.delivery.claim(paneId, 'abertura da guia (diálogos da primeira vez)')
        booter.boot!(buildContext(deps, owner, target))
          .catch((e: unknown) => deps.api.log(`boot de ${paneId} falhou: ${(e as Error).message}`))
          // `true`: the boot may have answered a dialog, so the pane settles before the first delivery is typed.
          .finally(() => claim.release(true))
      })
    }
    if (brief) await deliverAsOwner(deps, caller, paneId, brief)
    return ok(`Guia ${slotTitle(slot)} aberta (${paneId}).`, { pane: paneId, state: slot.status, proven }, proven)
  },
}
