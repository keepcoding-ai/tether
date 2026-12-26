// The verbs of what is said in an effort: a decision opened for the person (ask) and its answer, a note, and the Activity.
import { activityOf, answerDecision, askDecision, editDecision, noteEffort, unanswerDecision } from '../ops.ts'
import { authorOfCaller, EFFORT_PROP, ok, optInt, optString, optStrings, refuse, wantString, type EffortVerbDef } from './common.ts'

export const askVerb: EffortVerbDef = {
  name: 'ask',
  beings: true,
  houseEffect: 'The question waits on the person\'s screen.',
  houseTargets: ['effort'],
  needsProof: true,
  description: 'Open a decision for the person in an effort: `question`, and `options` when it is a choice. She answers it on her screen (or anyone with `answer`).',
  help: 'Abre uma decisão para a pessoa (--options A --options B).',
  input: {
    type: 'object',
    properties: { effort: EFFORT_PROP, question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
    required: ['effort', 'question'],
  },
  positional: ['effort', 'question'],
  async run(ctx, caller, args) {
    const options = optStrings(args, 'options')
    const d = await askDecision(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'question'), options)
    return ok(`Decisão ${d.id} aberta: ${d.question}${d.options ? ` (${d.options.map((o, i) => `${i}: ${o}`).join(', ')})` : ''}.`, { decision: d })
  },
}

export const answerVerb: EffortVerbDef = {
  name: 'answer',
  beings: true,
  houseEffect: 'The question ends for everyone, and who asked is told.',
  houseTargets: ['effort', 'decision'],
  needsProof: true,
  description: 'Answer an open decision of an effort (`decision`: its id, `d1`…): a free `answer`, or `choice` (the option\'s index, 0 for the first). `rev` (optional): the decision\'s revision you read; if it was edited since, the answer is refused (`decision-changed`).',
  help: 'Responde uma decisão (<decisão> <resposta> ou --choice N, 0 é a primeira; --rev N recusa se a pergunta mudou).',
  input: {
    type: 'object',
    properties: { effort: EFFORT_PROP, decision: { type: 'string' }, answer: { type: 'string' }, choice: { type: 'integer' }, rev: { type: 'integer' } },
    required: ['effort', 'decision'],
  },
  positional: ['effort', 'decision', 'answer'],
  async run(ctx, caller, args) {
    const answer = optString(args, 'answer')
    const choice = optInt(args, 'choice')
    const rev = optInt(args, 'rev')
    if (answer === undefined && choice === undefined) refuse('bad-answer', 'diga a resposta (answer) ou a opção (choice)')
    const d = await answerDecision(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'decision'), {
      ...(answer !== undefined ? { answer } : {}), ...(choice !== undefined ? { choice } : {}), ...(rev !== undefined ? { rev } : {}),
    })
    return ok(`Decisão ${d.id} respondida: ${d.answer}.`, { decision: d })
  },
}

/** `options` for an edit: absent keeps them; a list (even `[]`, or `""` on the command line) replaces them all. */
export function editOptionsOf(args: Record<string, unknown>): string[] | undefined {
  return args.options === '' ? [] : optStrings(args, 'options')
}

export const editDecisionVerb: EffortVerbDef = {
  name: 'edit-decision',
  beings: true,
  houseEffect: 'The question changes for everyone, and who asked is told.',
  houseTargets: ['effort', 'decision'],
  needsProof: true,
  description: 'Edit an OPEN decision of an effort (`decision`: its id, `d1`…): a new `question` and/or `options` (the whole list replaces the old one; `[]` removes it). What you omit stays. The old text stays in the Activity. `rev` (optional): the revision you read; if it changed, the edit is refused (`decision-changed`).',
  help: 'Edita uma decisão aberta (<decisão> <pergunta>, --options A --options B troca a lista, --options "" a remove, --rev N).',
  input: {
    type: 'object',
    properties: { effort: EFFORT_PROP, decision: { type: 'string' }, question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, rev: { type: 'integer' } },
    required: ['effort', 'decision'],
  },
  positional: ['effort', 'decision', 'question'],
  async run(ctx, caller, args) {
    const question = optString(args, 'question')
    const options = editOptionsOf(args)
    const rev = optInt(args, 'rev')
    const d = await editDecision(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'decision'), {
      ...(question !== undefined ? { question } : {}), ...(options !== undefined ? { options } : {}), ...(rev !== undefined ? { rev } : {}),
    })
    return ok(`Decisão ${d.id} editada: ${d.question}${d.options ? ` (${d.options.map((o, i) => `${i}: ${o}`).join(', ')})` : ''}.`, { decision: d })
  },
}

export const unanswerVerb: EffortVerbDef = {
  name: 'unanswer',
  beings: true,
  houseEffect: 'The question is open again for everyone, and who asked is told.',
  houseTargets: ['effort', 'decision'],
  needsProof: true,
  description: 'Take back the answer of a decision (`decision`: its id, `d1`…): it is open again for the person, and the old answer stays in the Activity.',
  help: 'Reabre uma decisão respondida (<decisão>).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, decision: { type: 'string' } }, required: ['effort', 'decision'] },
  positional: ['effort', 'decision'],
  async run(ctx, caller, args) {
    const d = await unanswerDecision(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'decision'))
    return ok(`Decisão ${d.id} reaberta: ${d.question}.`, { decision: d })
  },
}

export const noteVerb: EffortVerbDef = {
  name: 'note',
  beings: true,
  houseEffect: 'The note stays in the activity of the effort, for everyone.',
  houseTargets: ['effort'],
  needsProof: true,
  description: "Write a note into an effort's Activity: what whoever takes it over later needs to know.",
  help: 'Anota na atividade de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, text: { type: 'string' } }, required: ['effort', 'text'] },
  positional: ['effort', 'text'],
  async run(ctx, caller, args) {
    const entry = await noteEffort(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), wantString(args, 'text'))
    return ok('Anotado.', { entry })
  },
}

export const activityVerb: EffortVerbDef = {
  name: 'activity',
  beings: true,
  needsProof: false,
  description: "Read an effort's Activity, newest first: every change and note with who did it and when. Older pages: pass the last entry's `n` as `before`.",
  help: 'Lê a atividade de um effort (--limit, --before).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, limit: { type: 'integer' }, before: { type: 'integer' } }, required: ['effort'] },
  positional: ['effort'],
  async run(ctx, _caller, args) {
    const limit = optInt(args, 'limit')
    const before = optInt(args, 'before')
    const entries = await activityOf(ctx, wantString(args, 'effort'), { ...(limit !== undefined ? { limit } : {}), ...(before !== undefined ? { before } : {}) })
    const text = entries.length
      ? entries.map((a) => `${a.n} ${a.at} ${a.byName}: ${a.kind === 'note' ? a.text : `${a.field}${a.from !== undefined ? ` ${a.from}` : ''}${a.to !== undefined ? ` → ${a.to}` : ''}`}`).join('\n')
      : 'Nada na atividade.'
    return ok(text, { entries })
  },
}
