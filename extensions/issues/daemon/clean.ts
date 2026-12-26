// `clean`: the owner gives back the folders and files of its issue. In order: what the arguments mean, refused before anything
// happens; the files to keep, attached one by one; the removal, in a process of its own (clean-run.ts); whose is what still holds a
// folder; and one write that ends the entries. An error in one target is that target's result and the others go on. Beyond a while the
// verb answers that the work goes on, and the outcome reaches the owner as a notice.
import { isAbsolute, resolve } from 'node:path'
import { slotIsLive } from '../../../app/shared/agent-info.ts'
import type { VerbResult } from '../../../src/daemon/ext-api.ts'
import { ok } from '../../channels/daemon/verbs/common.ts'
import { addressRefusal, type Others } from '../clean/guards.ts'
import type { Result } from '../clean/remove.ts'
import { cut, IssueError, quoted, USER, type Who } from '../rules.ts'
import type { ArgsOf, Issue, ItemsDoc, Summary, Used } from '../schema.ts'
import { covers, endUsed, isPathKind, localPath, type UsedEnd } from '../used-rules.ts'
import { AWAY, issueNo, issueRef, issueThe, usedKind, usedState } from '../words.ts'
import { ownersOf } from './clean-holders.ts'
import type { Cleaner } from './clean-run.ts'
import { failureWords, heldWords, NOT_KNOWN, recordWords, refusalWords, type Reason } from './clean-words.ts'
import { actOnItems, attachAny, resolveIssue, type IssuesCtx } from './ops.ts'
import type { IssueVerbDef } from './verbs.ts'

type CleanArgs = ArgsOf<'clean'>
const named = (u: Pick<Used, 'id' | 'text'>): string => `${u.id} ${quoted(u.text)}`
const things = (n: number): string => `${n} ${n === 1 ? 'coisa' : 'coisas'}`

// ---- what is asked ---------------------------------------------------------------------------

/** A closed issue with something in use here was closed on another machine, and it is still cleaned on this one. */
function guardOwner(issue: Issue, doc: ItemsDoc, by: Who): void {
  const no = issueThe(issue)
  if (issue.away?.owner) throw new IssueError('not-owner', `o dono da ${no}, ${issue.ownerName ?? issue.owner}, ${AWAY.agent}; para limpar o que ela usa aqui, fique com ela antes, com \`set\` e owner`)
  if (by.id === USER || issue.owner === undefined || by.id !== issue.owner) throw new IssueError('not-owner', `só o dono limpa o que a ${no} usa na máquina${issue.owner === undefined ? ', e ela está sem dono; dê-a a um agente com `set` e owner' : `, e é ${issue.ownerName ?? issue.owner}; fale com ele`}`)
  if (issue.closedAt !== undefined && !doc.used.some((u) => u.state === 'in-use')) throw new IssueError('bad-state', `${no} está fechada e não tem mais nada em uso; reabra com \`reopen\` se ainda há o que devolver`)
}

/** The entries in use a call means. */
function chosen(doc: ItemsDoc, a: CleanArgs): Used[] {
  const given = [a.ids && 'ids', a.milestone !== undefined && 'milestone', a.all && 'all'].filter(Boolean)
  if (given.length !== 1) throw new IssueError('bad-arg', `clean: diga o que limpar, só por um destes: ids (["u3"]), milestone (o id do marco, como "p3") ou all: true${given.length === 0 ? '' : `; vieram ${given.join(' e ')}`}`)
  const inUse = doc.used.filter((u) => u.state === 'in-use')
  if (a.ids) {
    return [...new Set(a.ids)].map((id) => {
      const u = doc.used.find((x) => x.id === id)
      if (!u) throw new IssueError('no-item', `${id} não está entre o que esta issue usa; veja os ids com \`read\` e \`section\` used`)
      if (u.state !== 'in-use') throw new IssueError('settled', `${named(u)} não está mais em uso (${usedState(u.state)})${u.state === 'left' ? '; para limpá-lo, traga-o de volta antes, com `resource`, ids e state in-use' : ''}`)
      return u
    })
  }
  if (a.milestone === undefined) return inUse
  const until = inUse.filter((u) => u.until.milestone === a.milestone)
  if (until.length === 0 && !doc.plan.some((p) => p.id === a.milestone) && !doc.used.some((u) => u.until.milestone === a.milestone)) throw new IssueError('no-item', `milestone: ${a.milestone} não existe no plano desta issue e nada em uso serve até ele; veja os ids com \`read\``)
  return until
}

/** The files to keep, by the entry each one is in; one that is in none is a wrong argument. */
function keepsOf(targets: readonly Used[], keep: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const raw of keep) {
    let path: string
    try { path = localPath(raw) } catch (e) { throw e instanceof IssueError ? new IssueError(e.code, `keep: ${e.message.replace(/^where: /, '')}`) : e }
    const u = targets.find((t) => (t.kind === 'folder' ? covers(t.where, path) : t.where.toLowerCase() === path.toLowerCase()))
    if (!u) throw new IssueError('bad-arg', `keep: ${path} não está em nada do que esta chamada limpa${targets.length === 0 ? '' : ` (${targets.slice(0, 5).map((t) => t.where).join(', ')}${targets.length > 5 ? '…' : ''})`}; nada foi feito. Para guardar um arquivo de fora, use \`attach\``)
    const had = out.get(u.id) ?? []
    if (!had.some((p) => p.toLowerCase() === path.toLowerCase())) out.set(u.id, [...had, path])
  }
  return out
}

// ---- the places the engine must keep ---------------------------------------------------------

/** The folder of every live pane, and of every pane on the desks, asleep ones too: they come back to it. */
function panesPlaces(ctx: IssuesCtx): string[] {
  const map = ctx.desks?.map()
  const onDesks = new Set([...map?.desks ?? [], ...map?.drawers ?? [], { panes: map?.drawer ?? [] }].flatMap((d) => d.panes.map((p) => p.id)))
  const all = ctx.slots.list().filter((s) => slotIsLive(s) || onDesks.has(s.slotId)).flatMap((s) => [s.cwd, s.folder])
  // The engine refuses to work at all with a place it cannot read; one that is no path keeps nothing.
  return [...new Set(all.filter((p): p is string => typeof p === 'string' && isAbsolute(p)).map((p) => resolve(p)))].filter((p) => !['relative', 'bad-name'].includes(addressRefusal(p)?.code ?? ''))
}

/** What the other issues have in use here, the paused ones included, and the closed ones: closed on another machine, one may still use things here. */
async function othersOf(ctx: IssuesCtx, mine: string): Promise<Others[]> {
  const found = new Map<string, Summary>()
  for (const pause of [undefined, 'any' as const]) {
    let cursor: string | undefined
    do {
      const page = await ctx.store.list({ limit: 200, closed: true, ...(pause ? { pause } : {}), ...(cursor ? { cursor } : {}) })
      for (const s of page.issues) if (s.used !== undefined && s.id !== mine) found.set(s.id, s)
      cursor = page.next
    } while (cursor)
  }
  const out: Others[] = []
  for (const s of found.values()) {
    const { doc } = await ctx.store.get(s.id)
    const whose = `${issueThe(s)}${s.ownerName ? `, de ${s.ownerName}` : ''}`
    out.push(...doc.used.filter((u) => u.state === 'in-use' && isPathKind(u.kind)).map((u) => ({ path: u.where, whose })))
  }
  return out
}

// ---- the job ---------------------------------------------------------------------------------

/** What became of one target. */
interface Done {
  used: Used
  end?: UsedEnd
  /** Why it was not removed, and the way out. */
  reason?: Reason
  /** What was removed besides, or did not follow. */
  notes: string[]
  /** The attachments that came out of it. */
  kept: string[]
  result?: Result
}
interface Outcome { issue: Issue; rev: number; done: Done[]; acted: boolean; /** The machine changed and the record did not. */ unsaved?: string }

const cleaned = (done: readonly Done[]): number => done.filter((d) => d.end?.state === 'clean' || d.end?.state === 'kept').length
const countWords = (done: readonly Done[]): string => `limpou ${cleaned(done)} de ${done.length}`

/** Attaches what is to be kept of one target; the first refusal stops, and the target stays. */
async function keepFiles(ctx: IssuesCtx, by: Who, id: string, d: Done, paths: readonly string[]): Promise<boolean> {
  for (const path of paths) {
    try { d.kept.push((await attachAny(ctx, by, { issue: id, path })).name) } catch (e) {
      d.reason = { why: `não foi removido porque ${path} não pôde ser guardado: ${(e as Error).message}`, way: 'resolva isso, ou peça de novo sem esse arquivo em keep' }
      return false
    }
  }
  return true
}

/** What the engine said of a target, in the terms of the issue. */
function conclude(d: Done, r: Result | undefined, held: ReturnType<typeof heldWords> | undefined, whole: boolean): void {
  if (!r) { d.reason = NOT_KNOWN; return }
  d.result = r
  switch (r.result) {
    case 'removed': case 'gone': {
      d.end = whole ? { id: d.used.id, state: 'kept', file: d.kept[0]! } : { id: d.used.id, state: 'clean' }
      if (r.result === 'gone') { d.notes.push('já não existia'); return }
      if (r.links > 0) d.notes.push(`${r.links === 1 ? '1 link desfeito' : `${r.links} links desfeitos`}, sem tocar no que há do outro lado`)
      const stuck = r.records.filter((x) => !x.off)
      d.notes.push(...stuck.map(recordWords))
      return
    }
    case 'refused': d.reason = refusalWords(r.code, r.facts); return
    case 'held':
      d.reason = held!.reason
      if (held!.left !== undefined) d.end = { id: d.used.id, state: 'left', left: held!.left }
      return
    case 'failed': {
      const f = failureWords(r)
      d.reason = held && (r.holders?.length ?? 0) > 0 ? { why: `${f.why}; ${held.reason.why}`, way: f.way } : f
    }
  }
}

async function work(ctx: IssuesCtx, cleaner: Cleaner, by: Who, id: string, asked: readonly Used[], keeps: ReadonlyMap<string, string[]>): Promise<Outcome> {
  // The line may have taken long: what is true now is what counts.
  const { issue, doc } = await ctx.store.get(id)
  guardOwner(issue, doc, by)
  const done = asked.map((used): Done => ({ used, notes: [], kept: [] }))
  const ready: Done[] = []
  for (const d of done) {
    const now = doc.used.find((u) => u.id === d.used.id)
    if (now?.state !== 'in-use' || now.where !== d.used.where || now.kind !== d.used.kind) { d.reason = { why: 'mudou na lista enquanto esperava a vez, e nada foi feito', way: 'veja como está com issues_read, section used' }; continue }
    if (await keepFiles(ctx, by, id, d, keeps.get(d.used.id) ?? [])) ready.push(d)
  }
  const results = ready.length === 0 ? new Map<string, Result>() : await cleaner.remove({
    targets: ready.map((d) => ({ id: d.used.id, path: d.used.where, kind: d.used.kind as 'folder' | 'file', notBefore: Date.parse(issue.created) })),
    options: { home: cleaner.home, tetherHome: cleaner.tetherHome, protected: panesPlaces(ctx), others: await othersOf(ctx, id) },
  })
  const holding = [...results.values()].flatMap((r) => ('holders' in r && r.holders ? r.holders : []))
  const owners = await ownersOf(holding, ctx.slots.list())
  for (const d of ready) {
    const r = results.get(d.used.id)
    const own = r && 'holders' in r ? [...new Set((r.holders ?? []).map((h) => h.pid))].map((pid) => owners.get(pid)!) : undefined
    conclude(d, r, own && r && 'blind' in r ? heldWords(own, r.blind, by.id) : undefined, d.used.kind === 'file' && d.kept.length > 0)
  }
  const ends = done.flatMap((d) => (d.end ? [d.end] : []))
  const same = { issue, rev: doc.rev, done, acted: false }
  if (ends.length === 0) return same
  try {
    const stay = done.filter((d) => !d.end).map((d) => named(d.used))
    const o = await actOnItems(ctx, by, id, (cur, stamp) => {
      const r = endUsed(cur, stamp, ends.filter((e) => cur.used.some((u) => u.id === e.id && u.where === done.find((d) => d.used.id === e.id)!.used.where)))
      return { ...r, entries: r.entries.map((e) => ({ ...e, text: cut(`${countWords(done)}${stay.length > 0 ? ` (segue em uso: ${stay.join(', ')})` : ''}: ${e.text}`, 1000) })) }
    })
    return { issue, rev: o.rev, done, acted: o.acted }
  } catch (e) { return { ...same, unsaved: (e as Error).message } }
}

// ---- what it answers -------------------------------------------------------------------------

function line(d: Done): string {
  const at = `${named(d.used)} (${usedKind(d.used.kind)}, ${d.used.where})`
  const kept = d.kept.length === 0 ? '' : d.end?.state === 'kept' ? '' : `; guardado na issue: ${d.kept.join(', ')}${d.end ? '' : ' (já é anexo: ao repetir, tire-o de keep)'}`
  const notes = d.notes.length > 0 ? ` (${d.notes.join('; ')})` : ''
  if (d.end?.state === 'clean') return `${at}: limpo${notes}${kept}.`
  if (d.end?.state === 'kept') return `${at}: guardado na issue como ${d.end.file} e removido da máquina${notes}.`
  if (d.end?.state === 'left') return `${at}: deixado para trás, ${d.reason!.why}; ${d.reason!.way}${kept}.`
  return `${at}: segue em uso. ${d.reason!.why[0]!.toUpperCase()}${d.reason!.why.slice(1)}. Saída: ${d.reason!.way}${kept}.`
}

/** The kinds the tether does not undo: each with how it is undone, and the gesture that says so. */
function restLines(no: string, rest: readonly Used[]): string[] {
  if (rest.length === 0) return []
  return [
    `Não toquei em ${things(rest.length)} que só você sabe desfazer:`,
    ...rest.map((u) => `${named(u)} (${usedKind(u.kind)}, ${u.where}): ${u.undo ?? 'desfaça como levantou'}`),
    `Depois de desfazer, diga: issues_resource ${JSON.stringify({ issue: no, ids: rest.map((u) => u.id), state: 'clean' })}`,
  ]
}

const restData = (rest: readonly Used[]): Record<string, unknown>[] => rest.map((u) => ({ id: u.id, kind: u.kind, where: u.where, ...(u.undo ? { undo: u.undo } : {}) }))
function resultData(d: Done): Record<string, unknown> {
  const { result: r } = d
  return {
    state: d.end?.state ?? 'in-use', where: d.used.where, result: r?.result ?? (d.reason === NOT_KNOWN ? 'not-known' : 'not-asked'),
    ...(r?.result === 'refused' ? { code: r.code, facts: r.facts } : {}), ...(r?.result === 'failed' ? { stage: r.stage, errno: r.errno, at: r.at, leftCount: r.leftCount } : {}),
    ...(r && 'holders' in r && r.holders ? { holders: r.holders, blind: r.blind } : {}),
    ...(d.reason ? { why: d.reason.why, way: d.reason.way } : {}), ...(d.end?.file ? { file: d.end.file } : {}), ...(d.kept.length > 0 ? { kept: d.kept } : {}),
  }
}

function answer(o: Outcome, rest: readonly Used[]): VerbResult {
  const no = issueNo(o.issue.number)
  return ok([
    `${no} (${o.issue.id}) · rev ${o.rev}: ${countWords(o.done)}.`,
    ...(o.unsaved === undefined ? [] : [`Atenção: a máquina ficou como está dito abaixo, mas a issue não guardou: ${o.unsaved} Limpe de novo depois: o que já saiu conta como limpo.`]),
    ...o.done.map(line), ...restLines(issueRef(o.issue), rest),
  ].join('\n'), {
    issue: o.issue.id, number: o.issue.number, rev: o.rev, acted: o.acted, cleaned: cleaned(o.done), total: o.done.length,
    results: Object.fromEntries(o.done.map((d) => [d.used.id, resultData(d)])), ...(rest.length > 0 ? { notTouched: restData(rest) } : {}), ...(o.unsaved === undefined ? {} : { unsaved: true }),
  })
}

/** The outcome that came after the answer, told to who owns the issue now, from the tether: an entry of the notices only, never of the activity. */
async function tellLate(ctx: IssuesCtx, id: string, text: string): Promise<void> {
  const { issue } = await ctx.store.get(id)
  ctx.notifier.tell(issue, [{ at: new Date().toISOString(), by: USER, byName: 'tether', act: 'describe', text }])
}
function lateWords(o: Outcome): string {
  const stay = o.done.filter((d) => !d.end || d.end.state === 'left')
  // Each reason short: a notice is cut, and the whole list is in the issue.
  return `terminou a limpeza que você pediu: ${countWords(o.done)}${o.unsaved === undefined ? '' : ', mas a issue não guardou o resultado; limpe de novo'}${stay.length === 0 ? '' : `. ${stay.map((d) => `${named(d.used)} ${d.end ? 'ficou para trás' : 'segue em uso'}: ${cut(d.reason!.why, 160)}`).join('; ')}`}`
}

// ---- the operation ---------------------------------------------------------------------------

export async function cleanMachine(ctx: IssuesCtx, by: Who, a: CleanArgs): Promise<VerbResult> {
  const { id } = await resolveIssue(ctx, a.issue)
  const { issue, doc } = await ctx.store.get(id)
  guardOwner(issue, doc, by)
  const picked = chosen(doc, a)
  const targets = picked.filter((u) => isPathKind(u.kind))
  const rest = picked.filter((u) => !isPathKind(u.kind))
  const keeps = keepsOf(targets, a.keep ?? [])
  const no = issueNo(issue.number)
  if (targets.length === 0) {
    return ok([`${no} (${issue.id}) · rev ${doc.rev}: nenhuma pasta nem arquivo a limpar aqui.`, ...restLines(issueRef(issue), rest)].join('\n'),
      { issue: issue.id, number: issue.number, rev: doc.rev, acted: false, cleaned: 0, total: 0, results: {}, ...(rest.length > 0 ? { notTouched: restData(rest) } : {}) })
  }
  const { cleaner } = ctx
  if (!cleaner) throw new IssueError('bad-state', 'a limpeza não está ligada neste tether; nada foi feito')

  let late = false
  const key = (uid: string): string => `${id}/${uid}`
  const busy = (held: string[]): IssueError => new IssueError('bad-state', `${targets.filter((u) => held.includes(key(u.id))).map(named).join(', ')} já está sendo limpo; nada desta chamada foi feito. O resultado chega a quem pediu; os outros, peça sem ele`)
  const job = cleaner.queue(targets.map((u) => key(u.id)), busy, () => work(ctx, cleaner, by, id, targets, keeps))
  let timer: NodeJS.Timeout | undefined
  const waited = new Promise<undefined>((r) => { timer = setTimeout(() => { late = true; r(undefined) }, cleaner.answerMs) })
  job.then((o) => (late ? tellLate(ctx, id, lateWords(o)) : undefined), (e: unknown) => (late ? tellLate(ctx, id, `não fez a limpeza que você pediu: ${(e as Error).message}`) : undefined))
    .catch((e: unknown) => cleaner.log(`limpeza da ${issueThe(issue)}: o aviso do resultado falhou: ${(e as Error).message}`))
  try {
    const o = await Promise.race([job, waited])
    if (o) return answer(o, rest)
  } finally { clearTimeout(timer) }
  return ok([
    `${no} (${issue.id}): limpeza em andamento, ${targets.length === 1 ? '1 alvo' : `${targets.length} alvos`}: ${targets.slice(0, 8).map(named).join(', ')}${targets.length > 8 ? ` e mais ${targets.length - 8}` : ''}. O resultado chega a você por um aviso; siga com outra coisa e não peça estes de novo até lá.`,
    ...restLines(issueRef(issue), rest),
  ].join('\n'), { issue: issue.id, number: issue.number, rev: doc.rev, acted: false, running: targets.map((u) => u.id), ...(rest.length > 0 ? { notTouched: restData(rest) } : {}) })
}

export const CLEAN_VERB: IssueVerbDef<'clean'> = {
  name: 'clean',
  needsProof: true,
  description: 'Give the machine back: tether removes the folders and files linked to the issue with `issues_resource`. Only the issue\'s owner does it, at the end of each milestone and before closing. Say what with exactly one of `ids`, `milestone` (what is in use until that plan item) or `all: true`. `keep` names files, inside what is being cleaned, that belong to the issue: each becomes an attachment before anything is removed, and what holds one that cannot be attached is not removed. Links inside a folder are undone first, so nothing outside it is touched; an error in one never stops the others. It never ends a process: when one holds a folder the answer says which and whose; if it is yours, end it and clean again; what another agent holds is left behind with the reason. Work git has not saved, folders older than the issue and the folders of live panes are refused, with the way out. Kinds other than folder and file are not touched: the answer lists them with how to undo each. A long removal answers that it goes on, and the outcome comes to you as a notice.',
  help: 'Remove da máquina as pastas e os arquivos que a issue usa: <issue> <ids...>, ou <issue> --milestone p3, ou <issue> --all (--keep <arquivo> guarda antes como anexo; pode repetir).',
  docs: {
    issue: 'The issue: its number (`12`, `#12`), its id (`i_ab12cd3`) or a `tether://issue/…` link.', ids: 'The entries to clean, as `read` with `section: "used"` shows them: u1, u2…', milestone: 'An id of the plan (`p3`): everything in use until it.',
    all: 'true: everything the issue has in use.', keep: 'Absolute paths of files to keep as attachments first, each inside a folder being cleaned, or a file being cleaned itself.',
  },
  positional: ['issue', 'ids'],
  run: (ctx, by, a) => cleanMachine(ctx, by, a),
}
