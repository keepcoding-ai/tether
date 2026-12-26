// The verbs of an effort's code: take a repository (and the branch the work is on), change it, drop it, and read what git says
// about it now. The tether only shows: nothing here merges, pushes, deletes a worktree or switches a branch.
import type { PlaceRef } from '../../../../src/core/sync/places-core.ts'
import { codeLabel, placeText } from '../../code-rules.ts'
import { addCode, codeMany, codeOf, codeProbe, CODE_MANY_MAX, removeCode, setCode } from '../ops.ts'
import type { CodeState } from '../git.ts'
import { authorOfCaller, clearable, EFFORT_PROP, ok, optFlag, optStrings, refuse, wantString, type EffortVerbDef } from './common.ts'

const REPO_PROP = { type: 'string', description: 'The repository: an absolute folder of it (a worktree of it works too: the repository is the main one) or a place (`tether`, `home:code/x`). It is kept as a place, never as a path.' }
const BRANCH_PROP = { type: 'string', description: 'The branch the work is on.' }
const DELIVERY_PROP = { type: 'string', description: "The branch the work is delivered to. Without it: the repository's default (origin's HEAD, else develop, main, master). \"\" goes back to the default." }
const PR_PROP = { type: 'string', description: 'The address of the pull request, only an address. "" clears it.' }
const FRESH_PROP = { type: 'boolean', description: 'Read git again even if it was read in the last 30 seconds.' }

/** `repo` as the screen or a verb gives it: a text, or a place `{ place, rel }`. */
export function repoArg(args: Record<string, unknown>): string | PlaceRef {
  const v = args.repo
  if (typeof v === 'string' && v.trim() !== '') return v.trim()
  if (v !== null && typeof v === 'object' && typeof (v as PlaceRef).place === 'string') return { place: (v as PlaceRef).place, rel: typeof (v as PlaceRef).rel === 'string' ? (v as PlaceRef).rel : '' }
  return refuse('bad-request', 'repo: esperava um caminho, um lugar (texto) ou { place, rel }')
}

/** One repository in a line for people. */
export function stateLine(s: CodeState): string {
  const head = `${placeText(s.repo)} · ${s.branch} → ${s.deliveryBranch ?? s.delivery ?? 'sem ramo de entrega'}`
  if (s.missing) return `${head} · repositório não está nesta máquina`
  if (s.branchGone) return `${head} · o ramo não existe aqui nem no remoto`
  const bits: string[] = []
  if (s.ahead !== undefined) bits.push(s.merged ? (s.mergedBy === 'patches' ? 'já entregue (mesmas mudanças, outros hashes)' : s.ahead === 0 ? 'nada à frente' : 'entregue') : `${s.ahead} commit${s.ahead === 1 ? '' : 's'} à frente`)
  bits.push(s.pushed ? (s.toPush ? `${s.toPush} para enviar` : 'enviado') : 'sem push')
  if (s.worktree) bits.push(s.worktree.dirty ? `worktree com ${s.worktree.changes} alteração(ões)` : 'worktree limpo')
  return `${head} · ${bits.join(' · ')}`
}

export const codeAddVerb: EffortVerbDef = {
  name: 'code-add',
  beings: 'total',
  houseEffect: 'The effort shows the repository to everyone.',
  houseTargets: ['effort', 'repo'],
  needsProof: true,
  description: 'Give an effort a repository of its work: `repo`, the `branch` the work is on, and optionally the `delivery` branch and the pull request address `pr`. The repository is kept as a place (never an absolute path). One branch per repository; an effort may have several repositories.',
  help: 'Põe um repositório e o ramo do trabalho num effort (--repo, --branch, --delivery, --pr).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, repo: REPO_PROP, branch: BRANCH_PROP, delivery: DELIVERY_PROP, pr: PR_PROP }, required: ['effort', 'repo', 'branch'] },
  positional: ['effort', 'repo', 'branch'],
  async run(ctx, caller, args) {
    const delivery = clearable(args, 'delivery')
    const pr = clearable(args, 'pr')
    const e = await addCode(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), {
      repo: repoArg(args), branch: wantString(args, 'branch'),
      ...(delivery ? { delivery } : {}), ...(pr ? { pr } : {}),
    })
    return ok(`Código de ${e.id}: ${(e.code ?? []).map(codeLabel).join(' | ')}.`, { effort: e })
  },
}

export const codeSetVerb: EffortVerbDef = {
  name: 'code-set',
  beings: 'total',
  houseEffect: 'The branch the effort shows changes for everyone.',
  houseTargets: ['effort', 'repo'],
  needsProof: true,
  description: 'Change what an effort keeps of one of its repositories (`repo`: a folder of it or its place): the `branch`, the `delivery` branch ("" = the default) or the `pr` address ("" clears).',
  help: 'Muda o ramo, a entrega ou o pedido de merge de um repositório do effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, repo: REPO_PROP, branch: BRANCH_PROP, delivery: DELIVERY_PROP, pr: PR_PROP }, required: ['effort', 'repo'] },
  positional: ['effort', 'repo'],
  async run(ctx, caller, args) {
    const e = await setCode(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), {
      repo: repoArg(args),
      ...(args.branch !== undefined ? { branch: wantString(args, 'branch') } : {}),
      ...(clearable(args, 'delivery') !== undefined ? { delivery: clearable(args, 'delivery') } : {}),
      ...(clearable(args, 'pr') !== undefined ? { pr: clearable(args, 'pr') } : {}),
    })
    return ok(`Código de ${e.id}: ${(e.code ?? []).map(codeLabel).join(' | ')}.`, { effort: e })
  },
}

export const codeRemoveVerb: EffortVerbDef = {
  name: 'code-remove',
  beings: 'total',
  houseEffect: 'The effort no longer shows the repository.',
  houseTargets: ['effort', 'repo'],
  needsProof: true,
  description: "Take a repository out of an effort (`repo`: a folder of it or its place). Nothing in the repository is touched.",
  help: 'Tira um repositório de um effort.',
  input: { type: 'object', properties: { effort: EFFORT_PROP, repo: REPO_PROP }, required: ['effort', 'repo'] },
  positional: ['effort', 'repo'],
  async run(ctx, caller, args) {
    const e = await removeCode(ctx, authorOfCaller(ctx, caller), wantString(args, 'effort'), repoArg(args))
    return ok(`Código de ${e.id}: ${(e.code ?? []).map(codeLabel).join(' | ') || 'nenhum'}.`, { effort: e })
  },
}

export const codeVerb: EffortVerbDef = {
  name: 'code',
  beings: true,
  needsProof: false,
  description: 'What git says now about the code of an effort, per repository: commits ahead of the delivery branch (how many, and the subjects of the first 20), already merged there (by history or by patches, for a cherry-pick), pushed to origin (and how many to push or pull), and where the branch is open on this machine (worktree path, uncommitted changes). Read when asked, never stored. A repository that is not on this machine comes back `missing`.',
  help: 'Mostra o estado do código de um effort lido do git agora (--fresh pula o cache de 30 s).',
  input: { type: 'object', properties: { effort: EFFORT_PROP, fresh: FRESH_PROP }, required: ['effort'] },
  positional: ['effort'],
  async run(ctx, _caller, args) {
    const r = await codeOf(ctx, wantString(args, 'effort'), optFlag(args, 'fresh'))
    return ok(r.code.length ? r.code.map(stateLine).join('\n') : 'Este effort não tem código.', r)
  },
}

export const codeManyVerb: EffortVerbDef = {
  name: 'code-many',
  beings: true,
  needsProof: false,
  description: `The same as \`code\` for several efforts at once (\`efforts\`: ids, at most ${CODE_MANY_MAX}), for the cards in view. An id that is not an effort comes back in \`unknown\`.`,
  help: 'O estado do código de vários efforts de uma vez (ids).',
  input: { type: 'object', properties: { efforts: { type: 'array', items: { type: 'string' }, description: `Effort ids, at most ${CODE_MANY_MAX}.` }, fresh: FRESH_PROP }, required: ['efforts'] },
  async run(ctx, _caller, args) {
    const ids = optStrings(args, 'efforts')
    if (!ids) refuse('bad-request', 'efforts: esperava uma lista de ids')
    const r = await codeMany(ctx, ids, optFlag(args, 'fresh'))
    const text = r.efforts.map((e) => `${e.id}: ${e.code.length ? e.code.map(stateLine).join(' | ') : 'sem código'}`).join('\n')
    return ok(text || 'Nenhum effort.', r)
  },
}

export const codeProbeVerb: EffortVerbDef = {
  name: 'code-probe',
  beings: 'total',
  needsProof: false,
  description: 'Ask git about a folder (`path`, absolute): is it inside a repository (`repo`) and which branch is it on now (`branch`, absent when HEAD is detached). A folder that is no repository answers `repo: false`, not an error. Reads only.',
  help: 'Diz se uma pasta é repositório git e em que ramo ela está.',
  input: { type: 'object', properties: { path: { type: 'string', description: 'An absolute folder of this machine.' } }, required: ['path'] },
  positional: ['path'],
  async run(ctx, _caller, args) {
    const r = await codeProbe(ctx, wantString(args, 'path'))
    return ok(r.repo ? (r.branch ? `Repositório, no ramo ${r.branch}.` : 'Repositório, sem ramo (HEAD solto).') : 'Não é um repositório git.', r)
  },
}
