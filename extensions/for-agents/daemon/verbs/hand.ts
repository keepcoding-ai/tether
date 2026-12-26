// `agents hand`: the person's gestures on the hand (take, give back, take for good, pause, resume), on a pane, a desk, or an agent in
// everything it commands. The gesture is `makeGesture` (give-by-command.ts), the one the app's commands ask for; who may make it, and
// what it may undo, is the store's `handRefusal`.
import { makeGesture } from '../give-by-command.ts'
import { GESTURES, type HandGesture } from '../../sleep-names.ts'
import { ok, optFlag, refuse, touch, wantString, type VerbDef } from './common.ts'
import { allowed, namedTarget, TARGET_PROPS, targetName } from './target.ts'

const HAND_GESTURES = GESTURES.filter((g): g is HandGesture => g !== 'revoke')
const DONE: Readonly<Record<HandGesture, string>> = { take: 'tomada', return: 'devolvida', keep: 'tomada até ser devolvida', pause: 'pausada', resume: 'retomada' }

export const handVerb: VerbDef = {
  name: 'hand',
  needsProof: true,
  description: "Take a pane or a desk from the agent that commands it, give it back (`return`), take it for good (`keep`), pause it or resume it. `all`: pause or resume the agent of `guia` in everything it commands. For an agent outside the tether, or a pane it opened: with total reach, anything; without, only what is its own, and it undoes only what it did.",
  help: 'Toma, devolve, pausa ou retoma uma guia, uma mesa ou um agente em tudo.',
  input: { type: 'object', properties: { do: { type: 'string', enum: [...HAND_GESTURES] }, ...TARGET_PROPS, all: { type: 'boolean' } }, required: ['do'] },
  positional: ['do', 'guia'],
  async run(deps, caller, args) {
    const gesture = wantString(args, 'do') as HandGesture
    if (!HAND_GESTURES.includes(gesture)) refuse('bad-request', `do: um de ${HAND_GESTURES.join(', ')}`)
    const all = optFlag(args, 'all')
    const named = namedTarget(deps, caller.slotId, args, all)
    const asked = { kind: named.kind, id: named.id ?? named.ref, all }
    const t = { ...allowed(named, deps.store.handRefusal(caller.slotId, gesture, asked)), all }
    const changed = await makeGesture(deps.api, deps.store, caller.slotId, gesture, t, 'verbo')
    if (changed && t.kind === 'pane') touch(deps, t.id, caller.slotId, 'hand')
    const name = targetName(deps, t)
    const what = all ? `${name} em tudo` : `${t.kind === 'desk' ? 'Mesa' : 'Guia'} ${name}`
    return ok(changed ? `${what}: ${DONE[gesture]}.` : `${what}: não havia o que desfazer; nada mudou.`, { [t.kind]: { id: t.id, name }, do: gesture, changed, hand: deps.store.handOf(t) })
  },
}
