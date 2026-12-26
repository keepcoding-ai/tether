// Two versions of one part of an issue, changed on two machines: the one that stands in the folder, and the one written on this
// machine that lost. What of it is settled by a rule, what is for the person to choose, how it is shown to her, and the part her
// choice leaves. Pure: texts in, texts out; the disk is daemon/synced/conflicts.ts.
//
// By rule: the same but for who and when; removed on both; a step that is only in another place of the plan (the folder's stands);
// a pause or a change of the vision seen on one side (it is seen); when the issue started (the earliest). Everything else is hers, also a part removed on one side only.
import { differences, descriptionTexts, kindOfPart, knownKeys, placeWords, visionBody, type Around, type ConflictField, type ConflictKind, type Part } from './conflict-words.ts'
import { whenWords } from './hold-view.ts'
import { BLOCK_MAX } from './item-rules.ts'
import { render, same } from '../../app/shared/records/json.ts'
import { idOfPath, keptBlock, RECORD, RULES, STATE, TEXT, VISION, type PartProblem } from './parts-rules.ts'
import { byId, entryOf, IssueError, ITEM_ID_RE, touched, type Stamp } from './rules.ts'
import type { ActivityEntry, CHOICES } from './schema.ts'
import { swapDescription, swapVisionText, visionPieces, visionText } from './vision-rules.ts'

export type { ConflictField, ConflictKind }

/** Who wrote a version and when; `removed`: the word for a part taken away ("Removida"), absent when it is there. */
export interface ConflictSide {
  who: string
  /** Absent when no part says it. */
  when?: string
  machine: 'this' | 'other'
  removed?: string
}

export type Choice = (typeof CHOICES)[number]

/** One choice that waits for the person, with all a screen needs to draw it. Every text is hers to read as it is. */
export interface Conflict {
  /** Names it for the choice; the same one until it is made. */
  id: string
  kind: ConflictKind
  /** The item it is about, when it is one. */
  item?: string
  /** "A pergunta q1". */
  label: string
  /** The text of the item, or of what it is attached to, to know it by. */
  about?: string
  /** When this machine's version lost. */
  at: string
  standing: ConflictSide
  written: ConflictSide
  /** Only what differs. Of a removed side, what it said before it was removed. */
  fields: ConflictField[]
  /** What can be chosen now; empty: nothing until `problem` is solved. */
  choices: Choice[]
  /** The two texts to join by hand, when `join` is one of the choices. */
  join?: { standing: string; written: string }
  /** Why one of the versions cannot be shown: it was made by a newer tether, or cannot be read. */
  problem?: { side: 'standing' | 'written'; kind: PartProblem['kind']; why: string }
  /** What she must know of the file of an attachment that is not here, and why it cannot come back when that is so. */
  note?: string
  /** What she was shown of the folder; it goes back with the choice. */
  shown: string
  /** Other versions of the same part that wait for their turn after this one. */
  more: number
}

const parse = (text: string): Part => JSON.parse(text) as Part
const without = (part: Part, ...keys: string[]): Part => Object.fromEntries(Object.entries(part).filter(([k]) => !keys.includes(k)))
const isRemoved = (part: Part | undefined): boolean => part === undefined || part.removed !== undefined
/** What a version says, without what is only who and when of the writing, or is kept whichever is chosen. */
const saidBy = (part: Part): Part => without(part, 'v', 'updated', 'updatedBy', 'updatedByName', 'gone', 'piso', 'updatedIn', 'antes')

/** Whether the two are one version to the person: the same, or removed on both. */
export function alike(a: string | undefined, b: string): boolean {
  if (a === b) return true
  const [x, y] = [a === undefined ? undefined : parse(a), parse(b)]
  return x === undefined ? isRemoved(y) : (isRemoved(x) && isRemoved(y)) || same(saidBy(x), saidBy(y))
}

// ---- by rule ---------------------------------------------------------------------------------

/** `ask`: it is for the person. `write`: what the folder's version becomes first. `said`: a line of the activity. */
export interface Ruled { ask: boolean; write?: string; said?: { text: string; item?: string } }

/** A version with what holds whichever is chosen: what was seen on one machine is seen, and an issue started when it first did. `false` (taken back to planning) is no date: somebody decided it. */
function withSeen(path: string, standing: Part, written: Part): Part {
  if (path === STATE) {
    const [a, b] = [standing.pause as Part | undefined, written.pause as Part | undefined]
    const seen = a && b && a.seen === undefined && b.seen === true && same(a, without(b, 'seen'))
    const [mine, other] = [standing.started, written.started]
    const earlier = typeof other === 'string' && (mine === undefined || (typeof mine === 'string' && Date.parse(other) < Date.parse(mine)))
    if (seen || earlier) return { ...standing, ...(seen ? { pause: { ...a, seen: true } } : {}), ...(earlier ? { started: other } : {}) }
  }
  if (path === VISION && standing.visionChange !== undefined && written.visionChange === undefined && standing.text === written.text) return without(standing, 'visionChange')
  return standing
}

/** What a rule makes of two versions that can both be read. */
export function ruled(path: string, standing: string | undefined, written: string, around: Around): Ruled {
  if (alike(standing, written)) return { ask: false }
  if (standing === undefined) return { ask: true }
  const [was, b] = [parse(standing), parse(written)]
  const a = withSeen(path, was, b)
  // The mark of the other way round: seen in the folder, not in the version that lost.
  const lost = withSeen(path, b, a)
  const write = a === was ? {} : { write: render({ ...a }) }
  if (same(saidBy(a), saidBy(lost))) return { ask: false, ...write }
  const id = idOfPath(path)
  if (kindOfPart(path, around).kind === 'step' && same(without(saidBy(a), 'order', 'parent'), without(saidBy(lost), 'order', 'parent'))) {
    return { ask: false, said: { text: `o passo ${id} "${String(a.text)}" foi posto em dois lugares do plano, um em cada máquina: ficou ${placeWords(id!, a, around)}; o outro lugar, dado por ${author(lost)}, era ${placeWords(id!, lost, around)}`, item: id! } }
  }
  return { ask: true, ...write }
}

/** What a rule that settles a block would drop: the text of the version that lost, taken out on both sides after it was changed on each. */
export function keptByRule(path: string, standing: string | undefined, written: string): [path: string, text: string] | undefined {
  if (!path.startsWith('blocos/')) return undefined
  const lost = parse(written)
  return standing !== undefined && parse(standing).text === lost.text ? undefined : keptBlock(path, lost)
}

/** The version that lost as it is shown and taken: with what the folder's settles in it. Both can be read. */
export const reconciled = (path: string, standing: string | undefined, written: string): string => {
  if (standing === undefined) return written
  const b = parse(written)
  const now = withSeen(path, b, parse(standing))
  return now === b ? written : render({ ...now })
}

// ---- for the person --------------------------------------------------------------------------

const nameOf = (part: Part): string => [part.updatedByName, part.updatedBy, part.byName, part.by].find((v): v is string => typeof v === 'string' && v !== '') ?? 'alguém'
const author = (part: Part): string => `${nameOf(part)}${typeof part.updated === 'string' ? ` em ${whenWords(part.updated)}` : ''}`
/** What two texts may be joined of, by path. */
const isLong = (path: string): boolean => path === VISION || path === TEXT || path.startsWith('blocos/')

function joinOf(path: string, a: Part, b: Part): Conflict['join'] {
  if (!isLong(path) || isRemoved(a) || isRemoved(b)) return undefined
  const [standing, written] = path === TEXT ? descriptionTexts(a, b).texts.map((t) => t.trim()) as [string, string] : [a, b].map((p) => (path === VISION ? visionBody(String(p.text ?? '')) : String(p.text ?? ''))) as [string, string]
  return standing === written ? undefined : { standing, written }
}

export interface Versions {
  id: string; path: string; at: string; more: number; shown: string
  standing: string | undefined
  /** Absent when it cannot be read as text. */
  written: string | undefined
  problem?: Conflict['problem']
  /** Which machine wrote the version of the folder. */
  machine: ConflictSide['machine']
  /** An attachment removed on one side whose file is nowhere on this machine. */
  noFile?: true
}

/** The part when its text is one, whatever it holds: enough for who and when. */
function loose(text: string | undefined): Part {
  try { const v: unknown = JSON.parse(text ?? ''); return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Part : {} } catch { return {} }
}

/** The choice as the person sees it. */
export function conflictOf(v: Versions, around: Around): Conflict {
  const { kind, item, label, gender } = kindOfPart(v.path, around)
  const [a, b] = [loose(v.standing), loose(v.written)]
  const side = (part: Part, text: string | undefined, machine: ConflictSide['machine']): ConflictSide => ({
    who: nameOf(part), ...(typeof part.updated === 'string' ? { when: part.updated } : {}), machine,
    ...(isRemoved(text === undefined ? undefined : part) ? { removed: gender === 'f' ? 'Removida' : 'Removido' } : {}),
  })
  const all = v.problem ? [] : differences(v.path, a, b, around)
  const loud = all.filter((f) => !f.quiet)
  const oneGone = isRemoved(v.standing === undefined ? undefined : a) !== isRemoved(b)
  const fields = (loud.length > 0 || oneGone ? loud : all).map(({ label: l, standing, written }) => ({ label: l, standing, written }))
  const join = v.problem || v.standing === undefined ? undefined : joinOf(v.path, a, b)
  const about = item === undefined ? undefined : kind === 'block' ? around.textOf(item) : [a.text, b.text].find((t): t is string => typeof t === 'string')
  // An entry never comes back without its file. One that stands in the folder already is not made worse by staying.
  const lostFile = v.noFile && !v.problem
  const dead = lostFile && !isRemoved(b)
  const note = !lostFile ? undefined : dead
    ? 'O arquivo deste anexo não está mais na pasta da issue, e não há cópia dele nesta máquina; por isso não dá para trazer o anexo de volta. Se o arquivo ainda estiver a caminho de outra máquina, a opção aparece quando ele chegar.'
    : 'O arquivo deste anexo não está na pasta da issue, e não há cópia dele nesta máquina: se o anexo ficar, ele não abre enquanto o arquivo não chegar.'
  return {
    id: v.id, kind, ...(item === undefined ? {} : { item }), label, ...(about === undefined ? {} : { about }), at: v.at,
    standing: side(a, v.standing, v.machine), written: v.written === undefined ? { who: 'alguém', machine: 'this' } : side(b, v.written, 'this'),
    fields, choices: v.problem ? (v.problem.side === 'standing' ? [] : ['keep']) : dead ? ['keep'] : join ? ['keep', 'take', 'join'] : ['keep', 'take'],
    ...(join ? { join } : {}), ...(v.problem ? { problem: v.problem } : {}), ...(note ? { note } : {}), shown: v.shown, more: v.more,
  }
}

// ---- the choice ------------------------------------------------------------------------------

const idsIn = (path: string, part: Part | undefined): string[] => {
  const list = part?.[path === RULES ? 'rules' : 'passlist']
  return Array.isArray(list) ? list.flatMap((i: unknown) => { const id = (i as { id?: unknown } | null)?.id; return typeof id === 'string' ? [id] : [] }) : []
}
const goneOf = (part: Part | undefined): string[] => (Array.isArray(part?.gone) ? part.gone.filter((i): i is string => typeof i === 'string') : [])

/** `base` as the part to write, signed; what the format promises is kept from both: the ids taken off a list, the floor of the ids, and what only a newer tether understands. */
function part(path: string, base: Part, other: Part | undefined, stamp: Stamp): Part {
  const known = knownKeys(path)
  const strange = Object.fromEntries(Object.entries(other ?? {}).filter(([k]) => !known.has(k)))
  const live = new Set(idsIn(path, base))
  const gone = [...new Set([...goneOf(base), ...goneOf(other), ...idsIn(path, other)])].filter((id) => !live.has(id)).sort(byId)
  const floor = path === RECORD ? Math.max(...[base.piso, other?.piso].filter((n): n is number => typeof n === 'number'), 1) : undefined
  return { ...strange, ...without(base, 'gone'), ...(gone.length > 0 ? { gone } : {}), ...(floor === undefined ? {} : { piso: floor }), ...touched(stamp) }
}

/** The description's piece after a vision needs a title of its own, or the vision would take it for its text. */
function below(vision: string, after: string): string {
  return vision.trim() === '' || after.trim() === '' ? after : visionPieces(swapDescription(vision, after)).after
}

const STANDING = 'a que estava valendo'

/** What a version said, in words, for whoever looks for it later. */
function recalled(path: string, which: 'standing' | 'written', standing: string | undefined, written: string, around: Around): string {
  const [a, b] = [standing === undefined ? { removed: true } : parse(standing), parse(written)]
  const own = which === 'standing' ? a : b
  const said = differences(path, a, b, around).map((f) => `${f.label}: ${f[which]}`)
  return [...isRemoved(own) ? [`estava ${kindOfPart(path, around).gender === 'f' ? 'removida' : 'removido'}`] : [], ...said].join('\n')
}

export interface Chosen {
  /** The parts to write, in order; none when the folder's version stays. */
  write: Map<string, string>
  entry: ActivityEntry
}

/**
 * What the choice leaves. `texts`: the parts of the folder. The version that goes is told whole in the activity: the folder's own,
 * once written over, is in no trash.
 */
export function chosen(o: { path: string; choice: Choice; text?: string; standing: string | undefined; written: string | undefined; texts: ReadonlyMap<string, string>; why?: string }, around: Around, stamp: Stamp): Chosen {
  const { path, choice, standing } = o
  const { label, item } = kindOfPart(path, around)
  // Every label begins with its article: "O passo p1" -> "do passo p1".
  const ofIt = `d${label.charAt(0).toLowerCase()}${label.slice(1)}`
  const line = (text: string): ActivityEntry => entryOf(stamp, 'choose', text, item !== undefined && ITEM_ID_RE.test(item) ? item : undefined)
  const write = new Map<string, string>()
  if (o.why !== undefined || o.written === undefined) return { write, entry: line(`escolheu entre duas versões ${ofIt}: ficou ${STANDING}; a outra não pôde ser lida (${o.why ?? 'não é um texto'}) e está guardada na lixeira da máquina onde foi escrita`) }
  const written = o.written
  const [a, b] = [standing === undefined ? undefined : parse(standing), parse(written)]
  const [byA, byB] = [a === undefined ? 'outra máquina' : author(a), author(b)]
  const recall = (which: 'standing' | 'written'): string => recalled(path, which, standing, written, around)
  if (choice === 'keep') return { write, entry: line(`escolheu entre duas versões ${ofIt}: ficou ${STANDING}, de ${byA}. A outra, de ${byB}, dizia:\n${recall('written')}`) }

  let next: Part
  if (choice === 'take') next = part(path, path === VISION ? without(b, 'visionChange') : b, a, stamp)
  else next = joined(path, a!, b, o.text ?? '', stamp)
  // The vision and the text under it are two parts of one description: either one changed may need a title between them.
  const vision = path === VISION ? String(next.removed === undefined ? next.text ?? '' : '') : String(loose(o.texts.get(VISION)).text ?? '')
  if (path === TEXT) next = { ...next, after: below(vision, String(next.after ?? '')) }
  if (path === VISION && o.texts.has(TEXT)) {
    const under = loose(o.texts.get(TEXT))
    const after = below(vision, String(under.after ?? ''))
    if (after !== String(under.after ?? '')) write.set(TEXT, render({ ...under, after, ...touched(stamp) }))
  }
  const kept = keptBlock(path, a)
  if (kept && !o.texts.has(kept[0])) write.set(...kept)
  write.set(path, render({ ...next }))
  return { write, entry: line(choice === 'take'
    ? `escolheu entre duas versões ${ofIt}: ficou a de ${byB}, no lugar da que estava valendo, de ${byA}, que dizia:\n${recall('standing')}`
    : `juntou num texto novo duas versões ${ofIt}. A que estava valendo, de ${byA}, dizia:\n${recall('standing')}\nA outra, de ${byB}, dizia:\n${recall('written')}`) }
}

/** The folder's part with the text the person wrote from both. */
function joined(path: string, a: Part, b: Part, raw: string, stamp: Stamp): Part {
  const text = raw.replace(/\r\n/g, '\n')
  if (text.trim() === '') throw new IssueError('empty-text', 'o texto juntado está vazio; escreva o que fica das duas, ou escolha uma delas. Nada foi gravado.')
  if (text.length > BLOCK_MAX) throw new IssueError('long-text', `o texto juntado tem ${text.length} caracteres e o máximo é ${BLOCK_MAX}; encurte-o. Nada foi gravado.`)
  const next = part(path, a, b, stamp)
  if (path === VISION) {
    const block = visionText(text) === undefined ? `## Visão\n\n${text.trim()}` : text.trim()
    return { ...without(next, 'visionChange'), text: swapVisionText(String(a.text ?? ''), block) }
  }
  if (path !== TEXT) return { ...next, text }
  if (visionText(text) !== undefined) throw new IssueError('bad-arg', 'o texto juntado da descrição traz um título "## Visão"; a visão é outra parte da issue, tire-a daqui. Nada foi gravado.')
  const { of } = descriptionTexts(a, b)
  return of === 'before' ? { ...next, before: `${text.trimEnd()}\n\n` } : { ...next, ...(of === 'both' ? { before: '' } : {}), after: text }
}
