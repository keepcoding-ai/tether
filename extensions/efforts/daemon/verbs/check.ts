// The verb of an effort's checklist: one gesture per call on its two lists of steps (`agent`, the agent's milestones; `user`,
// what is left for the person). The arguments are read here once, for the verb and for the screen's request alike.
import {
  CHECK_LIST_LABEL, CHECK_STATE_LABEL, checklistLines, isCheckOp, type CheckList, type CheckOp, type CheckState,
} from '../../checklist-rules.ts'
import { checkEffort } from '../checklist.ts'
import { authorOfCaller, EFFORT_PROP, ok, optInt, optString, refuse, wantString, type EffortVerbDef } from './common.ts'

const rawText = (args: Record<string, unknown>): string => (typeof args.text === 'string' ? args.text : '')

/** The gesture from the arguments of the verb or of the request. The rules check the values (list, state, text, position). */
export function checkOpOf(args: Record<string, unknown>): CheckOp {
  const op = args.op
  if (!isCheckOp(op)) refuse('bad-op', 'op: add, set, rename, move ou remove')
  const list = optString(args, 'list') as CheckList | undefined
  const position = optInt(args, 'position')
  const at = position !== undefined ? { position } : {}
  switch (op) {
    case 'add': {
      const parent = optString(args, 'parent')
      return { op, text: rawText(args), ...(list !== undefined ? { list } : {}), ...(parent !== undefined ? { parent } : {}), ...(args.state !== undefined && args.state !== null ? { state: args.state } : {}), ...at }
    }
    case 'set': return { op, item: wantString(args, 'item'), state: wantString(args, 'state') as CheckState }
    case 'rename': return { op, item: wantString(args, 'item'), text: rawText(args) }
    case 'move': {
      // `parent` absent keeps the parent; "" (or null) is the top of a list.
      const p = args.parent
      if (p !== undefined && p !== null && typeof p !== 'string') refuse('bad-request', 'parent: esperava texto')
      const parent = p === undefined ? {} : { parent: p === null || p === '' ? null : p }
      return { op, item: wantString(args, 'item'), ...(list !== undefined ? { list } : {}), ...parent, ...at }
    }
    case 'remove': return { op, item: wantString(args, 'item') }
  }
}

const DONE_WORD: Record<CheckOp['op'], string> = { add: 'acrescentado', set: 'marcado', rename: 'renomeado', move: 'movido', remove: 'tirado' }

export const checkVerb: EffortVerbDef = {
  name: 'check',
  beings: true,
  houseEffect: 'The steps of the effort change for everyone, the person\'s own list included.',
  houseTargets: ['effort', 'op', 'item'],
  needsProof: true,
  description: "Change an effort's checklist: `agent` (your milestones) or `user` (left for the person); steps nest. `op`: add (`text`, `list`, `parent`, `position`), set (`item`, `state`: queued|doing|done), rename (`item`, `text`), move (`item`, `list`, `parent` (\"\" = top), `position`), remove (`item`). A step with steps under it is a group: its state comes from them (`set` is refused); progress counts leaves. You never mark `user` (no `set`, no `state` on add): only the person does, and she never marks `agent`. In `user` you add, rename, move and remove. Only a queued step (with all under it queued) changes lists. In `user`, a done step, or a group holding one, is never renamed and only moves among its siblings; a done step takes no steps under it; and no gesture of yours may make a group show as done (like removing its last step to do): add a new queued step instead.",
  help: 'Mexe no checklist da frente: <frente> <op> (add --text --list --parent --position | set --item --state | rename --item --text | move --item --list --parent --position | remove --item). Marcos (agent): só o agente marca. Fica para você (user): só a pessoa marca; o agente acrescenta, renomeia, move e tira. Só troca de lista o passo a fazer. Em user, o agente não renomeia nem muda de pai o que tem algo feito (só reordena), não põe passo dentro de um feito e não deixa um grupo feito ao tirar ou mover o que falta.',
  input: {
    type: 'object',
    properties: {
      effort: EFFORT_PROP,
      op: { type: 'string', enum: ['add', 'set', 'rename', 'move', 'remove'] },
      list: { type: 'string', enum: ['agent', 'user'], description: 'agent: your milestones; user: what is left for the person. add defaults to agent.' },
      item: { type: 'string', description: 'The step: its id (`s1`…).' },
      parent: { type: 'string', description: 'The step to nest under (its id); "" moves to the top of a list.' },
      position: { type: 'integer', description: 'Index among the siblings, 0 first; absent is the end.' },
      text: { type: 'string' },
      state: { type: 'string', enum: ['queued', 'doing', 'done'] },
    },
    required: ['effort', 'op'],
  },
  positional: ['effort', 'op'],
  async run(ctx, caller, args) {
    const op = checkOpOf(args)
    const r = await checkEffort(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), op)
    const what = op.op === 'set' ? `${DONE_WORD.set} como ${CHECK_STATE_LABEL[r.item.state]}` : DONE_WORD[op.op]
    const head = r.changed ? `Passo ${r.item.id} ${what}: ${r.item.text}.` : `Nada mudou no passo ${r.item.id}.`
    const tally = `${CHECK_LIST_LABEL.agent} ${r.checklistCount.agent.done}/${r.checklistCount.agent.total} · ${CHECK_LIST_LABEL.user} ${r.checklistCount.user.done}/${r.checklistCount.user.total}`
    return ok([head, tally, ...checklistLines(r.checklist)].join('\n'), { ...r })
  },
}
