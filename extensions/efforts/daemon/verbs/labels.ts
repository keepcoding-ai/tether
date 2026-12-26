// The verbs of the labels' catalog: list it, create or edit a label, take one out (of the catalog and of every effort).
import { labelsOf, removeLabel, saveLabel } from '../ops.ts'
import { authorOfCaller, ok, optFlag, optString, wantString, type EffortVerbDef } from './common.ts'

export const labelsVerb: EffortVerbDef = {
  name: 'labels',
  beings: 'total',
  needsProof: false,
  description: 'List the catalog of labels (id, text, icon, colors).',
  help: 'Lista o catálogo de labels.',
  input: { type: 'object', properties: {} },
  async run(ctx) {
    const labels = await labelsOf(ctx)
    return ok(labels.length ? labels.map((l) => `${l.id} ${l.text}${l.icon ? ` (${l.icon})` : ''} ${l.fg}/${l.bg}${l.pinned ? ' · fixada' : ''}`).join('\n') : 'Nenhuma label.', { labels })
  },
}

export const labelVerb: EffortVerbDef = {
  name: 'label',
  beings: 'total',
  houseEffect: 'A label is of the whole house: every effort that has it changes.',
  houseTargets: ['id'],
  needsProof: true,
  description: 'Create a label (no `id`) or edit one (`id`): `text`, `fg` and `bg` (#rrggbb), `icon`, `pinned`. A poor contrast is reported in `warning`, never refused.',
  help: 'Cria ou edita uma label (--fg #rrggbb --bg #rrggbb, --id para editar).',
  input: {
    type: 'object',
    properties: { id: { type: 'string' }, text: { type: 'string' }, icon: { type: 'string' }, fg: { type: 'string' }, bg: { type: 'string' }, pinned: { type: 'boolean' } },
    required: ['text', 'fg', 'bg'],
  },
  positional: ['text'],
  async run(ctx, caller, args) {
    const id = optString(args, 'id')
    const icon = optString(args, 'icon')
    const r = await saveLabel(ctx, authorOfCaller(ctx, caller), {
      text: wantString(args, 'text'), fg: wantString(args, 'fg'), bg: wantString(args, 'bg'),
      ...(id !== undefined ? { id } : {}), ...(icon !== undefined ? { icon } : {}), ...(optFlag(args, 'pinned') ? { pinned: true } : {}),
    })
    return ok(`Label ${r.label.id} "${r.label.text}" ${id ? 'editada' : 'criada'}.${r.warning ? ` Aviso: ${r.warning}` : ''}`, { ...r })
  },
}

export const unlabelVerb: EffortVerbDef = {
  name: 'unlabel',
  beings: 'total',
  houseEffect: 'A label is of the whole house: every effort that has it changes.',
  houseTargets: ['id'],
  needsProof: true,
  description: 'Take a label out of the catalog and of every effort that has it (`id`, or its text).',
  help: 'Tira uma label do catálogo e de todos os efforts.',
  input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  positional: ['id'],
  async run(ctx, caller, args) {
    const label = await removeLabel(ctx, authorOfCaller(ctx, caller), wantString(args, 'id'))
    return ok(`Label ${label.id} "${label.text}" removida.`, { label })
  },
}
