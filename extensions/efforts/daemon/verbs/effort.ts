// The verbs on an effort itself: create, list, read, set, write, owner, close, reopen, tag. Thin shells over ops.ts.
import { checklistLines } from '../../checklist-rules.ts'
import {
  closeEffort, createEffort, listEfforts, readEffort, reopenEffort, setEffort, setOwner, tagEffort, writeBody,
} from '../ops.ts'
import { STATUS_LABEL } from '../../rules.ts'
import {
  AGENT_PROP, authorOfCaller, clearable, clearableList, EFFORT_PROP, effortLine, LABELS_PROP, ok, optInt, optString, optStrings,
  refuse, wantString, type EffortVerbDef,
} from './common.ts'

const STATUS_PROP = { type: 'string', enum: ['queued', 'doing', 'stalled', 'review', 'done'] }

export const createVerb: EffortVerbDef = {
  name: 'create',
  beings: true,
  houseEffect: 'It is a new effort on the person\'s screen, with a channel; its owner is told.',
  houseTargets: ['title', 'owner', 'desk'],
  needsProof: true,
  description: 'Create an effort (a unit of work) and its channel. `owner`: the agent that owns it (slot id or pane name); without it you own it. The owner owns the channel too. `labels`: ids or texts of the catalog.',
  help: 'Cria um effort e o canal dele (--owner, --now, --next, --labels...).',
  input: {
    type: 'object',
    properties: {
      title: { type: 'string' }, owner: AGENT_PROP, desk: { type: 'string' }, labels: LABELS_PROP, now: { type: 'string' }, next: { type: 'string' },
      link: { type: 'string' }, request: { type: 'string', description: 'What was asked, as it was asked.' }, request_from: { type: 'string', description: 'Who asked it.' },
      body: { type: 'string', description: 'The markdown body.' },
    },
    required: ['title'],
  },
  positional: ['title'],
  async run(ctx, caller, args) {
    const s = (k: string): string | undefined => optString(args, k)
    const e = await createEffort(ctx, authorOfCaller(ctx, caller), {
      title: wantString(args, 'title'), ...pick({ owner: s('owner'), desk: s('desk'), now: s('now'), next: s('next'), link: s('link'), request: s('request'), requestFrom: s('request_from'), body: s('body') }),
      ...(optStrings(args, 'labels') ? { labels: optStrings(args, 'labels')! } : {}),
    })
    return ok(`Effort criado: ${effortLine(ctx, e)}.${e.channel ? '' : ' (sem canal: veja a atividade)'}`, { effort: e })
  },
}

function pick<T extends Record<string, string | undefined>>(o: T): { [K in keyof T]?: string } {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v
  return out as { [K in keyof T]?: string }
}

export const listVerb: EffortVerbDef = {
  name: 'list',
  beings: true,
  needsProof: false,
  description: 'List efforts, newest change first. Filters: `status`, `owner` (agent), `desk`, `labels` (any of). Paged: pass `next` back as `cursor`.',
  help: 'Lista os efforts (--status, --owner, --desk, --labels, --limit, --cursor).',
  input: {
    type: 'object',
    properties: { status: STATUS_PROP, owner: AGENT_PROP, desk: { type: 'string' }, labels: LABELS_PROP, limit: { type: 'integer' }, cursor: { type: 'string' } },
  },
  async run(ctx, _caller, args) {
    const limit = optInt(args, 'limit')
    const labels = optStrings(args, 'labels')
    const r = await listEfforts(ctx, {
      ...pick({ status: optString(args, 'status'), owner: optString(args, 'owner'), desk: optString(args, 'desk'), cursor: optString(args, 'cursor') }),
      ...(labels ? { labels } : {}), ...(limit !== undefined ? { limit } : {}),
    })
    const text = r.efforts.length ? r.efforts.map((s) => effortLine(ctx, s)).join('\n') + (r.next ? `\n(mais: --cursor ${r.next})` : '') : 'Nenhum effort.'
    return ok(text, { efforts: r.efforts, ...(r.next ? { next: r.next } : {}) })
  },
}

export const readVerb: EffortVerbDef = {
  name: 'read',
  beings: true,
  needsProof: false,
  description: "Read an effort: its properties, body, decisions, attachments, the latest 20 entries of its Activity (who did what) and its channel's name.",
  help: 'Lê um effort inteiro (propriedades, corpo, decisões, anexos, atividade, canal).',
  input: { type: 'object', properties: { effort: EFFORT_PROP }, required: ['effort'] },
  positional: ['effort'],
  async run(ctx, _caller, args) {
    const v = await readEffort(ctx, wantString(args, 'effort'))
    const e = v.effort
    const open = v.decisions.filter((d) => d.answeredAt === undefined)
    const text = [
      effortLine(ctx, e),
      ...(v.room ? [`canal: #${v.room}`] : []),
      ...(e.now ? [`agora: ${e.now}`] : []), ...(e.next ? [`próximo: ${e.next}`] : []),
      ...(open.length ? [`decisões abertas: ${open.map((d) => `${d.id} ${d.question}`).join(' | ')}`] : []),
      ...(v.attachments.length ? [`anexos: ${v.attachments.map((a) => a.name).join(', ')}`] : []),
      ...checklistLines(v.checklist),
      ...(v.body.trim() ? ['', v.body.trim()] : []),
      '', 'atividade:', ...v.activity.map((a) => `  ${a.at} ${a.byName}: ${a.kind === 'note' ? a.text : `${a.field}${a.to !== undefined ? ` → ${a.to}` : ''}`}`),
    ].join('\n')
    return ok(text, { ...v, ...(v.room ? { channel: { id: e.channel, name: v.room } } : {}) })
  },
}

export const setVerb: EffortVerbDef = {
  name: 'set',
  beings: true,
  houseEffect: 'Everyone who follows the effort sees the change, and its channel follows the title.',
  houseTargets: ['effort', 'desk'],
  needsProof: true,
  description: 'Change properties of an effort: any of `title`, `status` (queued, doing, stalled, review, done), `now`, `next`, `link`, `desk`, `labels` (ids or texts; replaces the list), `request`, `request_from`. "" clears one. A new title renames the channel.',
  help: 'Muda propriedades de um effort (--status, --now, --next...); "" limpa.',
  input: {
    type: 'object',
    properties: {
      effort: EFFORT_PROP, title: { type: 'string' }, status: STATUS_PROP, now: { type: 'string' }, next: { type: 'string' }, link: { type: 'string' },
      desk: { type: 'string' }, labels: LABELS_PROP, request: { type: 'string' }, request_from: { type: 'string' },
    },
    required: ['effort'],
  },
  positional: ['effort'],
  async run(ctx, caller, args) {
    const set: Record<string, string | null | string[] | undefined> = {}
    for (const k of ['title', 'status', 'now', 'next', 'link', 'desk', 'request'] as const) set[k] = clearable(args, k)
    set.requestFrom = clearable(args, 'request_from')
    set.labels = clearableList(args, 'labels')
    const clean = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined))
    const e = await setEffort(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), clean)
    return ok(`Effort atualizado: ${effortLine(ctx, e)}.`, { effort: e })
  },
}

export const writeVerb: EffortVerbDef = {
  name: 'write',
  beings: true,
  houseEffect: 'The text of the effort is replaced for everyone.',
  houseTargets: ['effort'],
  needsProof: true,
  description: "Replace an effort's whole markdown body.",
  help: 'Troca o corpo inteiro de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, body: { type: 'string' } }, required: ['effort', 'body'] },
  positional: ['effort', 'body'],
  async run(ctx, caller, args) {
    const body = args.body
    if (typeof body !== 'string') refuse('bad-request', 'body: texto obrigatório (pode ser vazio)')
    const e = await writeBody(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), body)
    return ok(`Corpo de ${e.id} escrito.`, { effort: e })
  },
}

export const ownerVerb: EffortVerbDef = {
  name: 'owner',
  beings: true,
  houseEffect: 'Another agent answers for the effort from then on, and takes its channel and the desk made for it.',
  houseTargets: ['effort', 'agent'],
  needsProof: true,
  description: 'Give an effort to another owner agent; the channel goes with it (the old owner stays a member).',
  help: 'Troca o dono de um effort (e do canal dele).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, agent: AGENT_PROP }, required: ['effort', 'agent'] },
  positional: ['effort', 'agent'],
  async run(ctx, caller, args) {
    const e = await setOwner(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'agent'))
    return ok(`Effort ${e.id} agora é de ${e.ownerName || e.owner}.`, { effort: e })
  },
}

export const closeVerb: EffortVerbDef = {
  name: 'close',
  beings: true,
  houseEffect: 'The effort leaves the ones in progress for everyone.',
  houseTargets: ['effort'],
  needsProof: true,
  description: 'Say an effort is finished. From an agent it goes to `review` (the person still looks); from the person, to `done`.',
  help: 'Fecha um effort (de agente vai a "Para conferir").',
  input: { type: 'object', properties: { effort: EFFORT_PROP }, required: ['effort'] },
  positional: ['effort'],
  async run(ctx, caller, args) {
    const e = await closeEffort(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'))
    return ok(`Effort ${e.id}: ${STATUS_LABEL[e.status]}.`, { effort: e })
  },
}

export const reopenVerb: EffortVerbDef = {
  name: 'reopen',
  beings: true,
  houseEffect: 'The effort is in progress again for everyone.',
  houseTargets: ['effort'],
  needsProof: true,
  description: 'Reopen an effort: it goes back to `doing`.',
  help: 'Reabre um effort (volta a "Andando").',
  input: { type: 'object', properties: { effort: EFFORT_PROP }, required: ['effort'] },
  positional: ['effort'],
  async run(ctx, caller, args) {
    const e = await reopenEffort(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'))
    return ok(`Effort ${e.id}: ${STATUS_LABEL[e.status]}.`, { effort: e })
  },
}

export const tagVerb: EffortVerbDef = {
  name: 'tag',
  beings: 'total',
  houseEffect: 'The labels of the effort change for everyone.',
  houseTargets: ['effort', 'add', 'remove'],
  needsProof: true,
  description: 'Add and/or remove labels of an effort (`add`, `remove`: ids or texts of labels in the catalog).',
  help: 'Põe e tira labels de um effort (--add, --remove).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, add: LABELS_PROP, remove: LABELS_PROP }, required: ['effort'] },
  positional: ['effort'],
  async run(ctx, caller, args) {
    const e = await tagEffort(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), optStrings(args, 'add') ?? [], optStrings(args, 'remove') ?? [])
    return ok(`Labels de ${e.id}: ${e.labels.join(', ') || 'nenhuma'}.`, { effort: e })
  },
}
