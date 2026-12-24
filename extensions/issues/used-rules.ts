// The rules of what the issue uses on the machine (ids u1, u2… of items.json): whatever its owner raised for it, linked here so that
// it is given back at the end. Folders come first: a linked folder covers everything inside it, so a loose file (or a folder) enters
// only when no linked folder has it, and linking a folder takes in the entries it covers. Only the issue's owner writes the list,
// with the verb `resource`. Nothing here touches the machine: linking raises nothing and unlinking removes nothing.
import { isSecretName } from '../channels/attachments.ts'
import { commit, openDraft, record, type ActResult, type Draft } from './plan-rules.ts'
import { cut, IssueError, LIMITS, longText, quoted, touched, USER, wantLine, type Stamp } from './rules.ts'
import type { ArgsOf, Issue, ItemsDoc, Used } from './schema.ts'
import { issueNo, usedKind, usedState } from './words.ts'

export const USED_LIMITS = { /** Characters of the kind: a word or two. */ kind: 40, where: 500, /** Entries in use at once. */ inUse: 100 } as const

type NewUsed = Extract<NonNullable<ArgsOf<'resource'>['add']>, readonly unknown[]>[number]
type UsedArgs = Omit<ArgsOf<'resource'>, 'issue'>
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

/** Until when it serves: an id of the plan is a milestone, which must exist and not be done; anything else is words. */
function wantUntil(d: Draft, raw: string): Used['until'] {
  const text = wantLine(raw, 'until')
  if (!/^p[1-9]\d*$/.test(text)) return { words: text }
  const at = d.view.at.get(text)
  if (at === undefined) throw new IssueError('no-item', `until: ${text} não existe no plano desta issue; veja os ids com \`read\`, ou diga em palavras até quando serve`)
  const node = d.view.nodes[at]!
  if (node.state === 'done') throw new IssueError('bad-state', `until: ${text} ${quoted(node.item.text)} já está feito; diga um item do plano ainda por fazer, ou em palavras até quando serve`)
  return { milestone: text }
}

// ---- the list --------------------------------------------------------------------------------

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
    id: `u${d.doc.next++}`, text, ...(why ? { why } : {}), at: stamp.at, by: stamp.by, byName: stamp.byName, ...touched(stamp),
    kind, where, ...(undo ? { undo } : {}), until, state: 'in-use',
  }
  d.doc.used.push(entry)
  d.touched.add(entry.id)
  takeIn(d, entry, taken)
  if (d.doc.used.filter((u) => u.state === 'in-use').length > USED_LIMITS.inUse) {
    throw new IssueError('too-many', `a issue já tem ${USED_LIMITS.inUse} coisas em uso, o máximo; junte arquivos numa pasta sua e vincule só a pasta`)
  }
  return entry.id
}

/** The entry of an id, still in use: what ended is the issue's memory. */
function inUseAt(d: Draft, id: string): Used {
  const u = d.doc.used.find((x) => x.id === id)
  if (!u) throw new IssueError('no-item', `${id} não está entre o que esta issue usa; veja os ids com \`read\` e \`section\` used`)
  if (u.state !== 'in-use') throw new IssueError('settled', `${named(u)} não está mais em uso (${usedState(u.state)}) e fica como está`)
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

// ---- the verb --------------------------------------------------------------------------------

/** Only the owner writes what the issue uses, and only while it is open. */
function guardOwner(issue: Pick<Issue, 'number' | 'owner' | 'ownerName' | 'closedAt'>, stamp: Stamp): void {
  const no = issueNo(issue.number)
  if (issue.owner === undefined) throw new IssueError('not-owner', `a ${no} está sem dono, e só o dono vincula o que ela usa; dê a issue a um agente com \`set\` e owner`)
  if (stamp.by === USER || stamp.by !== issue.owner) throw new IssueError('not-owner', `só o dono da ${no}, ${issue.ownerName ?? issue.owner}, vincula, muda ou tira o que ela usa; fale com ele`)
  if (issue.closedAt !== undefined) throw new IssueError('bad-state', `${no} está fechada e o que ela usa não muda; reabra com \`reopen\` se ainda há o que fazer`)
}

const LISTED = 5
const some = (words: readonly string[]): string => `${words.slice(0, LISTED).join('; ')}${words.length > LISTED ? `; e mais ${words.length - LISTED}` : ''}`
const tookWords = (taken: UsedResult['tookIn']): string => (taken.length === 0 ? '' : `; já estão na pasta e saíram da lista: ${some(taken.map((t) => `${t.id} ${quoted(t.text)}`))}`)

/** One call of the verb `resource`: link one or several, change some, or unlink some. Whole or nothing. */
export function applyUsed(doc: ItemsDoc, args: UsedArgs, stamp: Stamp, issue: Pick<Issue, 'number' | 'owner' | 'ownerName' | 'closedAt'>): UsedResult {
  guardOwner(issue, stamp)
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
  if (given.length === 0) throw new IssueError('bad-arg', 'resource: ids vieram sem nada a mudar; diga what, where, undo, until ou remove')
  if (targets.length > 1 && (fields.what !== undefined || fields.where !== undefined)) throw new IssueError('bad-arg', 'resource: what e where são de um só; mande um id por vez')
  const edits = targets.flatMap((id) => editUsed(d, id, fields, taken))
  if (edits.length > 0) record(d, 'edit-used', `${some(edits)}${tookWords(taken)}`)
  return { ...commit(d), tookIn: taken }
}
