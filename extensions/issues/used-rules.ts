// The rules of what the issue uses on the machine (ids u1, u2… of items.json): whatever its owner raised for it, linked here so that
// it is given back at the end. Folders come first: a linked folder covers everything inside it, so a loose file (or a folder) enters
// only when no linked folder has it, and linking a folder takes in the entries it covers. Only the issue's owner writes the list,
// with the verb `resource`; the one exception is the person closing with no agent left to clean (closeUsed). Nothing here touches the
// machine: linking raises nothing, and unlinking or ending an entry removes nothing.
import { oneLine } from '../../app/shared/records/ids.ts'
import { isSecretName } from '../channels/attachments.ts'
import { commit, openDraft, record, type ActResult, type Draft } from './plan-rules.ts'
import { derivePlan, type PlanView } from './plan-walk.ts'
import { cut, IssueError, ITEM_MARK, itemId, LIMITS, longText, quoted, touched, USER, wantLine, type Stamp } from './rules.ts'
import type { ActivityEntry, ArgsOf, Issue, ItemsDoc, Used } from './schema.ts'
import { ownerHere } from './away-rules.ts'
import { AWAY, issueThe, usedKind, usedState } from './words.ts'

export const USED_LIMITS = { /** Characters of the kind: a word or two. */ kind: 40, where: 500, /** Entries in use at once. */ inUse: 100 } as const

type NewUsed = Extract<NonNullable<ArgsOf<'resource'>['add']>, readonly unknown[]>[number]
type UsedArgs = Omit<ArgsOf<'resource'>, 'issue'>
/** The issue as a refusal names it and its owner; by its id while it has no number. */
type Named = Pick<Issue, 'number' | 'owner' | 'ownerName' | 'away'> & { id?: string }
/** What a call did, with the entries a newly linked folder took in (they left the list). */
export interface UsedResult extends ActResult { tookIn: { id: string; text: string; into: string }[] }

// ---- kinds and addresses ---------------------------------------------------------------------

const KIND: Readonly<Record<string, string>> = { pasta: 'folder', arquivo: 'file' }

/** The kind as it is kept: a free word, lower-cased; the Portuguese for folder and file are the same two kinds. */
export function kindOfUsed(raw: string): string {
  const kind = wantLine(raw, 'kind', USED_LIMITS.kind).toLowerCase()
  return Object.hasOwn(KIND, kind) ? KIND[kind]! : kind
}

/** A kind with a path on the disk, whose undoing is the tether's own. */
export const isPathKind = (kind: string): boolean => kind === 'folder' || kind === 'file'

/** A folder's or a file's path as it is kept: drive in upper case, `/` between the parts, none at the end. Its letter case and inner spaces stay as written. */
export function localPath(raw: string): string {
  const text = raw.trim()
  const bad = (why: string): IssueError => new IssueError('bad-path', `where: "${cut(text, 120)}" ${why}; use o caminho absoluto de uma pasta ou de um arquivo desta máquina, como C:/trabalho/teste`)
  if (text === '') throw new IssueError('empty-text', 'where: está vazio; diga o caminho absoluto, como C:/trabalho/teste')
  if (text.length > USED_LIMITS.where) throw new IssueError('long-text', `where: tem ${text.length} caracteres e o máximo é ${USED_LIMITS.where}`)
  const slashed = text.replace(/\\/g, '/')
  if (slashed.startsWith('//')) throw bad('é um caminho de rede ou de dispositivo')
  if (!/^[a-z]:\//i.test(slashed)) throw bad('não é um caminho absoluto com a letra do disco')
  const parts = slashed.slice(3).split('/').filter((p) => p !== '')
  if (parts.length === 0) throw bad('é a raiz de um disco inteiro')
  for (const p of parts) {
    // Windows drops a dot or a space at the end of a name, so such a name (and `.`, `..`) is another path than the one written.
    if (/[. ]$/.test(p)) throw bad(`tem "${p}", que não diz um lugar exato`)
    // eslint-disable-next-line no-control-regex
    if (/[<>:"|?*\x00-\x1f]/.test(p)) throw bad(`tem "${cut(p, 40)}", que não é nome de pasta nem de arquivo`)
  }
  return `${slashed[0]!.toUpperCase()}:/${parts.join('/')}`
}

/** Whether the folder `folder` is `path` or has it inside. Both as `localPath` gives them. */
export function covers(folder: string, path: string): boolean {
  const f = folder.toLowerCase()
  const p = path.toLowerCase()
  return p === f || p.startsWith(`${f}/`)
}

function wantWhere(kind: string, raw: string): string {
  if (!isPathKind(kind)) return wantLine(raw, 'where', USED_LIMITS.where)
  const path = localPath(raw)
  if (kind === 'file' && isSecretName(path)) {
    throw new IssueError('secret-file', 'arquivo com nome de segredo (.env, chaves, certificados, credenciais) não é vinculado; guarde-o fora da issue e diga onde ele está, sem o conteúdo')
  }
  return path
}

// ---- the fields ------------------------------------------------------------------------------

/** How it is undone; only a folder and a file may leave it out. */
function wantUndo(kind: string, raw: string | undefined): string | undefined {
  const undo = longText(raw, 'undo')
  if (undo === undefined && !isPathKind(kind)) throw new IssueError('empty-text', `undo: diga como se desfaz (${kind}); só pasta e arquivo dispensam, porque o tether sabe desfazê-los`)
  return undo
}

const PLAN_ID_RE = new RegExp(`^p[1-9]\\d*${ITEM_MARK}$`)

/** Until when it serves: an id of the plan is a milestone, which must exist and not be done; anything else is words. */
function wantUntil(d: Draft, raw: string): Used['until'] {
  const text = wantLine(raw, 'until')
  if (!PLAN_ID_RE.test(text)) return { words: text }
  const at = d.view.at.get(text)
  if (at === undefined) throw new IssueError('no-item', `until: ${text} não existe no plano desta issue; veja os ids com \`read\`, ou diga em palavras até quando serve`)
  const node = d.view.nodes[at]!
  if (node.state === 'done') throw new IssueError('bad-state', `until: ${text} ${quoted(node.item.text)} já está feito; diga um item do plano ainda por fazer, ou em palavras até quando serve`)
  return { milestone: text }
}

// ---- the list --------------------------------------------------------------------------------

const inUse = (doc: ItemsDoc): Used[] => doc.used.filter((u) => u.state === 'in-use')
const named = (u: Used): string => `${u.id} ${quoted(u.text)}`
const placed = (u: Used): string => `${named(u)} (${usedKind(u.kind)}, ${u.where})`

/** Refuses an address that is already linked, by itself or by a folder; `self` is the entry being changed. */
function guardPlace(d: Draft, kind: string, where: string, self?: string): void {
  for (const u of d.doc.used) {
    if (u.id === self || u.state !== 'in-use') continue
    if (u.kind === kind && (isPathKind(kind) ? u.where.toLowerCase() === where.toLowerCase() : u.where === where)) {
      throw new IssueError('already-used', `where: ${where} já está vinculado, é ${named(u)}; mude esse com ids se algo nele mudou`)
    }
    if (u.kind === 'folder' && isPathKind(kind) && covers(u.where, where)) {
      throw new IssueError('already-used', `where: ${where} está dentro da pasta ${u.where}, já vinculada como ${named(u)}; a pasta cobre tudo o que há nela, não é preciso vincular`)
    }
  }
}

/** The entries in use that the folder `into` covers leave the list: the folder answers for them now. */
function takeIn(d: Draft, into: Used, taken: UsedResult['tookIn']): void {
  if (into.kind !== 'folder') return
  const inside = d.doc.used.filter((u) => u.id !== into.id && u.state === 'in-use' && isPathKind(u.kind) && covers(into.where, u.where))
  for (const u of inside) taken.push({ id: u.id, text: u.text, into: into.id })
  dropUsed(d, new Set(inside.map((u) => u.id)))
}

function dropUsed(d: Draft, ids: ReadonlySet<string>): void {
  if (ids.size === 0) return
  d.doc.used = d.doc.used.filter((u) => !ids.has(u.id))
  for (const id of ids) {
    d.touched.delete(id)
    // One born in this same call was never in the document: nobody has to hear that it left.
    if (d.before.used.some((u) => u.id === id)) d.removed.push(id)
  }
}

function addUsed(d: Draft, a: NewUsed, taken: UsedResult['tookIn']): string {
  const { stamp } = d
  const text = wantLine(a.what, 'what')
  const kind = kindOfUsed(a.kind)
  const where = wantWhere(kind, a.where)
  const undo = wantUndo(kind, a.undo)
  const until = wantUntil(d, a.until)
  const why = longText(a.why, 'why')
  guardPlace(d, kind, where)
  const entry: Used = {
    id: itemId('u', d.doc.next++, stamp.mark), text, ...(why ? { why } : {}), at: stamp.at, by: stamp.by, byName: stamp.byName, ...touched(stamp),
    kind, where, ...(undo ? { undo } : {}), until, state: 'in-use',
  }
  d.doc.used.push(entry)
  d.touched.add(entry.id)
  takeIn(d, entry, taken)
  guardCount(d)
  return entry.id
}

function guardCount(d: Draft): void {
  if (inUse(d.doc).length > USED_LIMITS.inUse) throw new IssueError('too-many', `a issue já tem ${USED_LIMITS.inUse} coisas em uso, o máximo; junte arquivos numa pasta sua e vincule só a pasta`)
}

function usedAt(d: Draft, id: string): Used {
  const u = d.doc.used.find((x) => x.id === id)
  if (!u) throw new IssueError('no-item', `${id} não está entre o que esta issue usa; veja os ids com \`read\` e \`section\` used`)
  return u
}

/** The entry of an id, still in use: what ended is the issue's memory. */
function inUseAt(d: Draft, id: string): Used {
  const u = usedAt(d, id)
  if (u.state !== 'in-use') throw new IssueError('settled', `${named(u)} não está mais em uso (${usedState(u.state)}) e fica como está${u.state === 'left' ? '; para voltar a ele use state in-use' : ''}`)
  return u
}

function editUsed(d: Draft, id: string, f: Pick<UsedArgs, 'what' | 'undo' | 'until' | 'where'>, taken: UsedResult['tookIn']): string[] {
  const was = inUseAt(d, id)
  const next: Used = { ...was }
  const edits: string[] = []
  if (f.what !== undefined) {
    next.text = wantLine(f.what, 'what')
    if (next.text !== was.text) edits.push(`mudou ${named(was)} para ${quoted(next.text)}`)
  }
  if (f.where !== undefined) {
    next.where = wantWhere(was.kind, f.where)
    if (next.where !== was.where) { guardPlace(d, was.kind, next.where, id); edits.push(`mudou o lugar de ${named(next)} de ${was.where} para ${next.where}`) }
  }
  if (f.undo !== undefined) {
    const undo = wantUndo(was.kind, f.undo)
    if (undo !== was.undo) {
      if (undo) next.undo = undo; else delete next.undo
      edits.push(`${undo ? 'mudou' : 'tirou'} como se desfaz ${named(next)}`)
    }
  }
  if (f.until !== undefined) {
    const until = wantUntil(d, f.until)
    if (until.milestone !== was.until.milestone || until.words !== was.until.words) {
      next.until = until
      edits.push(`mudou até quando serve ${named(next)}: ${until.milestone ?? until.words}`)
    }
  }
  if (edits.length === 0) return edits
  Object.assign(next, touched(d.stamp))
  d.doc.used = d.doc.used.map((u) => (u.id === id ? next : u))
  d.touched.add(id)
  if (next.where !== was.where) takeIn(d, next, taken)
  return edits
}

// ---- how an entry ends -----------------------------------------------------------------------

/** How one entry in use ends: undone, kept as an attachment (`file`), or left on the machine with the reason. */
export interface UsedEnd { id: string; state: 'clean' | 'kept' | 'left'; left?: string; file?: string }

const ENDED: Readonly<Record<UsedEnd['state'], string>> = { clean: 'limpou', kept: 'guardou na issue', left: 'deixou na máquina' }

/** Puts an entry of the draft in place of the one of the same id. */
function putUsed(d: Draft, next: Used): void {
  d.doc.used = d.doc.used.map((u) => (u.id === next.id ? next : u))
  d.touched.add(next.id)
}

/** Ends what is still in use and says all of it in one entry, each one named; what already ended is skipped. */
function endAll(d: Draft, ends: readonly UsedEnd[]): void {
  const { stamp } = d
  const said = ends.flatMap((e) => {
    const u = d.doc.used.find((x) => x.id === e.id && x.state === 'in-use')
    if (!u) return []
    const left = e.state === 'left' ? longText(e.left, 'left') : undefined
    if (e.state === 'left' && left === undefined) throw new IssueError('empty-text', `left: diga por que ${named(u)} fica na máquina`)
    putUsed(d, { ...u, ...touched(stamp), state: e.state, endedAt: stamp.at, endedBy: stamp.by, endedByName: stamp.byName, ...(left ? { left } : {}), ...(e.state === 'kept' && e.file ? { file: e.file } : {}) })
    return [`${ENDED[e.state]} ${named(u)}${left ? `: ${cut(oneLine(left), 200)}` : ''}${e.state === 'kept' && e.file ? ` (anexo ${e.file})` : ''}`]
  })
  if (said.length > 0) record(d, 'end-used', said.join('; '))
}

/** Records how entries ended, in one write and one line of the activity. Who may do it is the caller's to check. */
export function endUsed(doc: ItemsDoc, stamp: Stamp, ends: readonly UsedEnd[]): ActResult {
  const d = openDraft(doc, stamp)
  endAll(d, ends)
  return commit(d)
}

/** The owner says how entries ended, or brings back what was left. */
function setUsedState(d: Draft, ids: readonly string[], state: NonNullable<UsedArgs['state']>, left: string | undefined, taken: UsedResult['tookIn']): void {
  if (state !== 'left' && left !== undefined) throw new IssueError('bad-arg', `resource: left é o porquê de algo ficar na máquina e só vai com state left, não com ${state}`)
  if (state !== 'in-use') {
    const targets = ids.map((id) => inUseAt(d, id))
    const paths = state === 'clean' ? targets.filter((u) => isPathKind(u.kind)) : []
    if (paths.length > 0) throw new IssueError('bad-state', `state clean não vale para pasta nem arquivo: ${some(paths.map(placed))}; quem os remove é o tether, com \`issues_clean\`. Se não der para remover, use state left e diga em left o porquê`)
    return endAll(d, ids.map((id) => ({ id, state, ...(left === undefined ? {} : { left }) })))
  }
  const back: Used[] = []
  for (const id of ids) {
    const was = usedAt(d, id)
    if (was.state === 'in-use') continue
    if (was.state !== 'left') throw new IssueError('settled', `${named(was)} já foi encerrado (${usedState(was.state)}) e não volta; se levantou outro, vincule-o com add`)
    // Its place may have been linked again meanwhile, by itself or by a folder.
    guardPlace(d, was.kind, was.where, id)
    const { endedAt: _at, endedBy: _by, endedByName: _name, left: _left, ...rest } = was
    const next: Used = { ...rest, ...touched(d.stamp), state: 'in-use' }
    putUsed(d, next)
    takeIn(d, next, taken)
    back.push(next)
  }
  guardCount(d)
  if (back.length > 0) record(d, 'reuse', `voltou a contar como em uso ${some(back.map(placed))}${tookWords(taken)}`)
}

// ---- the milestone asks back -----------------------------------------------------------------

/** A plan item that ended (done, or taken out of the plan) with entries in use that served until it. */
export interface EndedMilestone { id: string; text: string; how: 'done' | 'gone'; used: Used[] }

/** The milestone an entry in use serves until is done, or left the plan. */
export function outlived(u: Used, view: PlanView): boolean {
  if (u.state !== 'in-use' || u.until.milestone === undefined) return false
  const at = view.at.get(u.until.milestone)
  return at === undefined || view.nodes[at]!.state === 'done'
}

/** The milestones an act ended, by its own state, by its children's or by leaving the plan, that still have something in use for them. */
export function endedMilestones(before: ItemsDoc, after: ItemsDoc): EndedMilestone[] {
  if (before === after || !after.used.some((u) => u.state === 'in-use' && u.until.milestone !== undefined)) return []
  const was = derivePlan(before.plan)
  const now = derivePlan(after.plan)
  const out = new Map<string, EndedMilestone>()
  for (const u of after.used) {
    if (!outlived(u, now)) continue
    const id = u.until.milestone!
    const node = was.nodes[was.at.get(id) ?? -1]
    const gone = !now.at.has(id)
    if (!node || (!gone && node.state === 'done')) continue
    const m = out.get(id) ?? { id, text: node.item.text, how: gone ? 'gone' as const : 'done' as const, used: [] }
    m.used.push(u)
    out.set(id, m)
  }
  return [...out.values()]
}

/** The same for what another machine did, of which only the lines are known: a milestone with something in use here that ended, and one of the lines says how. */
export function endedByLines(doc: ItemsDoc, entries: readonly Pick<ActivityEntry, 'act' | 'item' | 'text'>[]): EndedMilestone[] {
  const view = derivePlan(doc.plan)
  const out = new Map<string, EndedMilestone>()
  const inside = (id: string | undefined, milestone: string): boolean => {
    for (let at = id; at !== undefined; at = doc.plan.find((x) => x.id === at)?.parent) if (at === milestone) return true
    return false
  }
  for (const u of doc.used) {
    if (!outlived(u, view)) continue
    const id = u.until.milestone!
    const node = view.nodes[view.at.get(id) ?? -1]
    const names = new RegExp(`(?<![\\w-])${id}(?![\\w-])`)
    if (!entries.some((e) => (node ? e.act === 'state' && inside(e.item, id) : e.item === id || names.test(e.text)))) continue
    const m = out.get(id) ?? { id, text: node?.item.text ?? id, how: node ? 'done' as const : 'gone' as const, used: [] }
    m.used.push(u)
    out.set(id, m)
  }
  return [...out.values()]
}

/** What to do with entries still in use, for the agent that cleans. */
function cleanWords(used: readonly Used[]): string {
  const ways = [
    ...(used.some((u) => isPathKind(u.kind)) ? ['pasta e arquivo saem com `issues_clean`'] : []),
    ...(used.some((u) => !isPathKind(u.kind)) ? [`${used.some((u) => isPathKind(u.kind)) ? 'o resto' : 'isso'} você desfaz e diz com \`issues_resource\`, ids e state clean`] : []),
    'o que não der para remover fica com state left e o porquê em left',
  ]
  return ways.join('; ')
}

/** What the ended milestones ask back, in one line; undefined when nothing does. */
export function endedWords(ended: readonly EndedMilestone[]): string | undefined {
  if (ended.length === 0) return undefined
  const each = ended.slice(0, LISTED).map((m) => `o marco ${m.id} ${quoted(m.text)} ${m.how === 'done' ? 'terminou' : 'saiu do plano'} e só a ele ${m.used.length === 1 ? 'servia' : 'serviam'} ${some(m.used.map(placed))}`)
  const more = ended.length > LISTED ? `; e mais ${ended.length - LISTED} marcos` : ''
  return `${each.join('; ')}${more}. Devolva agora: ${cleanWords(ended.flatMap((m) => m.used))}; se ainda precisa de algo, dê outro until a ele.`
}

// ---- closing ---------------------------------------------------------------------------------

/** What a closing made on another machine leaves to clean on this one; undefined when nothing is in use. */
export function closedInUseWords(doc: ItemsDoc): string | undefined {
  const used = inUse(doc)
  return used.length === 0 ? undefined : `foi fechada em outra máquina, e nesta ${used.length === 1 ? 'segue' : 'seguem'} em uso ${some(used.map(placed))}. Devolva agora: ${cleanWords(used)}`
}

export const NO_AGENT_LEFT = 'sem agente para limpar'

/**
 * Closing gives the machine back first: refused while something is in use. Only the person closes over it, and only when no agent is
 * left to clean (`ownerThere` false): what was in use then ends as `left`, and that is what comes back. Undefined: nothing was in use.
 */
export function closeUsed(doc: ItemsDoc, issue: Named, stamp: Stamp, ownerThere: boolean): ActResult | undefined {
  const used = inUse(doc)
  if (used.length === 0) return undefined
  if (stamp.by === USER && !ownerThere) return endUsed(doc, stamp, used.map((u) => ({ id: u.id, state: 'left', left: NO_AGENT_LEFT })))
  const owner = issue.ownerName || issue.owner
  const next = stamp.by === ownerHere(issue) ? `Antes de fechar, devolva: ${cleanWords(used)}`
    : ownerThere ? `Quem limpa é o dono, ${owner}; fale com ele e feche depois`
      : `${owner === undefined ? 'A issue está sem dono' : `O dono, ${owner}, ${issue.away?.owner ? AWAY.agent : 'não existe mais'}`}: fique com ela antes, com \`set\` e owner, limpe e então feche`
  throw new IssueError('in-use', `${issueThe(issue)} não fecha com ${used.length} ${used.length === 1 ? 'coisa' : 'coisas'} em uso na máquina: ${some(used.map(placed))}. ${next}`)
}

// ---- the verb --------------------------------------------------------------------------------

/**
 * Only the owner writes what the issue uses, and only while it is open. `ending`: it says how something ended,
 * which a closed issue still takes: closed on another machine, it may have things in use on this one.
 */
function guardOwner(issue: Named & Pick<Issue, 'closedAt'>, stamp: Stamp, ending: boolean): void {
  const no = issueThe(issue)
  if (issue.owner === undefined) throw new IssueError('not-owner', `a ${no} está sem dono, e só o dono vincula o que ela usa; dê a issue a um agente com \`set\` e owner`)
  if (issue.away?.owner) throw new IssueError('not-owner', `o dono da ${no}, ${issue.ownerName ?? issue.owner}, ${AWAY.agent}; para cuidar do que ela usa aqui, fique com ela antes, com \`set\` e owner`)
  if (stamp.by === USER || stamp.by !== issue.owner) throw new IssueError('not-owner', `só o dono da ${no}, ${issue.ownerName ?? issue.owner}, vincula, muda ou tira o que ela usa; fale com ele`)
  if (issue.closedAt !== undefined && !ending) throw new IssueError('bad-state', `${no} está fechada e o que ela usa não muda; reabra com \`reopen\` se ainda há o que fazer`)
}

const LISTED = 5
const some = (words: readonly string[]): string => `${words.slice(0, LISTED).join('; ')}${words.length > LISTED ? `; e mais ${words.length - LISTED}` : ''}`
const tookWords = (taken: UsedResult['tookIn']): string => (taken.length === 0 ? '' : `; já estão na pasta e saíram da lista: ${some(taken.map((t) => `${t.id} ${quoted(t.text)}`))}`)

/** One call of the verb `resource`: link one or several, change some, say how some ended, or unlink some. Whole or nothing. */
export function applyUsed(doc: ItemsDoc, args: UsedArgs, stamp: Stamp, issue: Named & Pick<Issue, 'closedAt'>): UsedResult {
  guardOwner(issue, stamp, args.state !== undefined && args.state !== 'in-use')
  const { add, ids, remove, ...fields } = args
  const given = Object.entries(fields).filter(([, v]) => v !== undefined).map(([k]) => k)
  const d = openDraft(doc, stamp)
  const taken: UsedResult['tookIn'] = []
  if (add !== undefined) {
    if (ids || remove || given.length > 0) throw new IssueError('bad-arg', `resource: add vem sozinho; tire ${[...(ids ? ['ids'] : []), ...(remove ? ['remove'] : []), ...given].join(', ')}`)
    const list = Array.isArray(add) ? add : [add]
    const born = list.map((a, i) => {
      try { return addUsed(d, a, taken) } catch (e) {
        if (!(e instanceof IssueError) || list.length === 1) throw e
        throw new IssueError(e.code, `add[${i}] ${quoted(a.what)}: ${e.message}. Nada foi vinculado`)
      }
    })
    const kept = d.doc.used.filter((u) => born.includes(u.id))
    // What came and was taken in within the same call never reached the list, but whoever sent it hears where it went.
    record(d, 'use', `vinculou ${some(kept.map(placed))}${tookWords(taken)}`)
    return { ...commit(d), tookIn: taken }
  }
  if (!ids) throw new IssueError('bad-arg', 'resource: falta add (o que vincular) ou ids (o que mudar ou tirar, como ["u3"])')
  const targets = [...new Set(ids)]
  if (remove) {
    if (given.length > 0) throw new IssueError('bad-arg', `resource: remove vem só com ids; tire ${given.join(', ')}`)
    const gone = targets.map((id) => inUseAt(d, id))
    dropUsed(d, new Set(targets))
    record(d, 'unuse', `tirou da lista do que a issue usa ${some(gone.map(placed))}`)
    return { ...commit(d), tookIn: taken }
  }
  if (given.length === 0) throw new IssueError('bad-arg', 'resource: ids vieram sem nada a mudar; diga what, where, undo, until, state ou remove')
  if (fields.state !== undefined) {
    const others = given.filter((k) => k !== 'state' && k !== 'left')
    if (others.length > 0) throw new IssueError('bad-arg', `resource: state vem só com ids (e left, o porquê); tire ${others.join(', ')}`)
    setUsedState(d, targets, fields.state, fields.left, taken)
    return { ...commit(d), tookIn: taken }
  }
  if (fields.left !== undefined) throw new IssueError('bad-arg', 'resource: left é o porquê de algo ficar na máquina e vem com state left')
  if (targets.length > 1 && (fields.what !== undefined || fields.where !== undefined)) throw new IssueError('bad-arg', 'resource: what e where são de um só; mande um id por vez')
  const edits = targets.flatMap((id) => editUsed(d, id, fields, taken))
  if (edits.length > 0) record(d, 'edit-used', `${some(edits)}${tookWords(taken)}`)
  return { ...commit(d), tookIn: taken }
}
