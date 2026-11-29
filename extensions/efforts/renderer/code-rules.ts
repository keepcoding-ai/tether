// The pure rules of the code on the screen: the words of a repository's line (what git said, in the person's language), the sign
// on a card, the reminder at "Concluir", and the arguments of the acts. No DOM here and no I/O. What git says arrives as the
// daemon's `CodeState`; a state the daemon has not answered yet is drawn from the effort's own reference.
import type { CodeRef } from '../code-rules.ts'
import { placeText } from '../code-rules.ts'
import type { CodeState } from '../daemon/git.ts'
import { linkHref } from './effort-rules.ts'

export type { CodeState }

/** The delivery branch as the line names it: the one git measured against, else the effort's, else "padrão". */
export const deliveryName = (s: Pick<CodeState, 'deliveryBranch' | 'delivery'>): string => s.deliveryBranch ?? s.delivery ?? 'padrão'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** The head of a line: `tether · agent/x → develop`. */
export function codeHead(s: Pick<CodeState, 'repo' | 'branch' | 'deliveryBranch' | 'delivery'>): string {
  return `${placeText(s.repo)} · ${s.branch} → ${deliveryName(s)}`
}

/** What a line says after the head, one phrase per fact; the order is the person's reading order. */
export function codeBits(s: CodeState): string[] {
  if (s.missing) return ['não está nesta máquina']
  if (s.branchGone) return ['ramo sumiu']
  const bits: string[] = []
  if (s.deliveryGone) bits.push('ramo de entrega sumiu')
  const to = deliveryName(s)
  if (s.merged) bits.push(s.mergedBy === 'patches' ? `no ${to} por cherry-pick` : `no ${to}`)
  else if (s.ahead !== undefined && s.ahead > 0) bits.push(`${s.ahead} à frente`)
  if (s.pushed === true) bits.push(s.toPush ? `${s.toPush} a enviar` : 'enviado')
  else if (s.pushed === false) bits.push('sem push')
  if (s.worktree) bits.push(s.worktree.dirty ? plural(s.worktree.changes, 'alteração', 'alterações') : 'worktree limpo')
  return bits
}

/** The whole line of a repository. */
export const codeLine = (s: CodeState): string => [codeHead(s), ...codeBits(s)].join(' · ')

/** A repository the effort keeps, as a state not read yet: the head and "lendo…". */
export function pendingState(c: CodeRef): CodeState {
  return { repo: c.repo, branch: c.branch, ...(c.delivery ? { delivery: c.delivery } : {}), ...(c.pr ? { pr: c.pr } : {}) }
}

/** The states in the order of the effort's references: each reference with what git said, or not read yet. */
export function alignStates(refs: readonly CodeRef[], states: readonly CodeState[] | undefined): { state: CodeState; read: boolean }[] {
  const key = (r: { place: string; rel: string }): string => `${r.place}:${r.rel}`
  const byKey = new Map((states ?? []).map(s => [`${key(s.repo)}\u0000${s.branch}`, s]))
  return refs.map(c => {
    const s = byKey.get(`${key(c.repo)}\u0000${c.branch}`)
    return s ? { state: { ...s, ...(c.delivery ? { delivery: c.delivery } : {}), ...(c.pr ? { pr: c.pr } : {}) }, read: true } : { state: pendingState(c), read: false }
  })
}

// ---- the sign on a card ------------------------------------------------------------------------------

export type SignalKind = 'ready' | 'unsent'
export interface CodeSignal { kind: SignalKind; text: string; detail: string }

export const SIGNAL_TEXT: Readonly<Record<SignalKind, string>> = { ready: 'pronto, não entregue', unsent: 'não enviado' }

const readable = (s: CodeState): boolean => !s.missing && !s.branchGone
/** Commits that are not in the delivery branch. */
const undelivered = (s: CodeState): boolean => readable(s) && s.merged !== true && s.ahead !== undefined && s.ahead > 0
/** Work that exists only here: no copy at the remote, or commits the remote does not have. A delivered branch needs no copy. */
const unsent = (s: CodeState): boolean => readable(s) && s.merged !== true && (s.pushed === false || (s.toPush ?? 0) > 0)

/**
 * What a card says at a glance, of all the effort's repositories: "pronto, não entregue" (commits ahead, not in the delivery
 * branch) outranks "não enviado" (not at the remote). Nothing when everything is delivered, or nothing could be read.
 */
export function signalOf(states: readonly CodeState[] | undefined): CodeSignal | undefined {
  if (!states || states.length === 0) return undefined
  const ready = states.filter(undelivered)
  const kind: SignalKind | undefined = ready.length > 0 ? 'ready' : states.some(unsent) ? 'unsent' : undefined
  if (!kind) return undefined
  const lines = (kind === 'ready' ? ready : states.filter(unsent)).map(s => {
    const bits = kind === 'ready'
      ? [`${s.ahead} à frente de ${deliveryName(s)}`, ...(unsent(s) ? [s.pushed === false ? 'sem push' : `${s.toPush} a enviar`] : [])]
      : [s.pushed === false ? 'sem push' : `${s.toPush} a enviar`]
    return `${placeText(s.repo)} · ${s.branch}: ${bits.join(', ')}`
  })
  return { kind, text: SIGNAL_TEXT[kind], detail: lines.join('\n') }
}

/** What a card's node depends on, as one string (the card is rebuilt only when it changes). */
export const signalKey = (g: CodeSignal | undefined): string => (g ? `${g.kind}|${g.detail}` : '')

// ---- the reminder at "Concluir" ----------------------------------------------------------------------

/** What is left over when the effort is concluded, one phrase each; empty = nothing to remind. */
export function leftovers(states: readonly CodeState[] | undefined): string[] {
  const out: string[] = []
  for (const s of states ?? []) {
    if (!readable(s)) continue
    const name = `${placeText(s.repo)} · ${s.branch}`
    if (undelivered(s)) out.push(`${name}: ramo não mesclado em ${deliveryName(s)} (${s.ahead} à frente)`)
    if (unsent(s)) out.push(`${name}: ${s.pushed === false ? 'sem push' : `${s.toPush} a enviar`}`)
    if (s.worktree?.dirty) out.push(`${name}: worktree com ${plural(s.worktree.changes, 'alteração', 'alterações')} em ${s.worktree.path}`)
    else if (s.worktree && s.merged !== true) out.push(`${name}: worktree aberto em ${s.worktree.path}`)
  }
  return out
}

/** The short reminder beside "Concluir" (undefined when nothing is left). */
export function concludeReminder(states: readonly CodeState[] | undefined): string | undefined {
  const l = leftovers(states)
  return l.length === 0 ? undefined : `Sobrou: ${l.join('; ')}.`
}

// ---- the acts ----------------------------------------------------------------------------------------

/** The address of a pull request that may be opened (http or https only); undefined for anything else. */
export const prHref = (pr: string | undefined): string | undefined => linkHref(pr)

/** "+ Repositório": the arguments of `code_add` (undefined while the folder or the branch is empty). */
export function addArgs(effort: string, folder: string, branch: string, delivery: string, pr = ''): Record<string, unknown> | undefined {
  const repo = folder.trim()
  const b = branch.trim()
  if (repo === '' || b === '') return undefined
  const d = delivery.trim()
  const p = pr.trim()
  return { effort, repo, branch: b, ...(d !== '' ? { delivery: d } : {}), ...(p !== '' ? { pr: p } : {}) }
}

/** The words of a missing field when "Adicionar" is pressed. */
export function addMissing(folder: string, branch: string): string | undefined {
  if (folder.trim() === '') return 'Escolha a pasta do repositório.'
  if (branch.trim() === '') return 'Diga o ramo do trabalho.'
  return undefined
}

/**
 * "Trocar": the arguments of `code_set` with only what changed; `""` clears the delivery branch or the pull request.
 * undefined = nothing changed.
 */
export function setArgs(effort: string, c: CodeRef, draft: { branch: string; delivery: string; pr: string }): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = { effort, repo: { place: c.repo.place, rel: c.repo.rel } }
  const branch = draft.branch.trim()
  const delivery = draft.delivery.trim()
  const pr = draft.pr.trim()
  let changed = false
  if (branch !== '' && branch !== c.branch) { out.branch = branch; changed = true }
  if (delivery !== (c.delivery ?? '')) { out.delivery = delivery; changed = true }
  if (pr !== (c.pr ?? '')) { out.pr = pr; changed = true }
  return changed ? out : undefined
}

export const removeArgs = (effort: string, c: CodeRef): Record<string, unknown> => ({ effort, repo: { place: c.repo.place, rel: c.repo.rel } })

/** The folder a terminal opens in: the worktree where the branch is open, else the repository. */
export const terminalFolder = (s: Pick<CodeState, 'path' | 'worktree'>): string | undefined => s.worktree?.path ?? s.path

/** How many repositories at most are asked for at once for the cards in view (the daemon's own limit). */
export const CODE_BATCH = 50
