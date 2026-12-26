// A board as the files that travel between the person's machines, and back. Pure; daemon only (the record's door has zod).
//
//   registros/<id>/entregas/<machine>.json   the deliveries to the agents of that machine: only it writes the file
//   registros/<id>/partes/filtro.json        the filter
//                         mesa.json          the desk the board is pinned to (`pin`)
//                         nome.json          the name; `removed` when the person removed the board
//                         ordem.json         the board's own order of the list
//                         vista.json         how it is looked at: view, grp, kn, look, moments
//   registros/<id>/registro.json             written last: the board is whole
//
// `fold`, `rev` and `updated` stay on each machine. What is of one machine travels by name and is told apart on arrival
// (away-refs.ts): a desk by its name, a folder by its last name, an agent by id, machine and name.
import { createHash } from 'node:crypto'
import { render, same } from '../../app/shared/records/json.ts'
import { agentRef, awayAgent, far, farName } from './away-refs.ts'
import { DRAWER_DESKS, HERE, NONE } from './desk-rules.ts'
import { dirName } from './filter-rules.ts'
import { handAway, ownHands, type Hand } from './hand-rules.ts'
import { NAME_MAX, readBoard, type BoardRecord } from './schema.ts'

/** What this machine knows of what a board names. */
export interface Place {
  machine: string
  desks(): readonly { id: string; name: string }[]
  /** The name of a desk of this machine: the one it has, or had before it was closed. */
  deskName(id: string): string | undefined
  agentName(slot: string): string | undefined
}

type Raw = Record<string, unknown>
export const PARTS = ['filtro', 'mesa', 'nome', 'ordem', 'vista'] as const
export type PartName = (typeof PARTS)[number]
type Parts = Record<PartName, Raw>
type Files = ReadonlyMap<string, Uint8Array>

const RECORD = 'registro.json'
const partPath = (p: PartName): string => `partes/${p}.json`
const HANDS = 'entregas/'
const VERSION = 1

const bytes = (v: Raw): Uint8Array => new TextEncoder().encode(render({ ...v, v: VERSION }))
const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)]
const digest = (text: string): string => createHash('sha256').update(text).digest('hex')

// ---- desks, folders and agents, on their way out and in -------------------------------------------

/** The same on every machine: they are places of the tether, not desks the person made. */
const EVERYWHERE: ReadonlySet<string> = new Set([HERE, NONE, ...DRAWER_DESKS])
/** The person and the tether are one everywhere. */
const NO_PANE: ReadonlySet<string> = new Set(['user', 'tether'])

/** A name that reads as something else goes marked, and comes back whole. */
const nameOut = (name: string): string => (EVERYWHERE.has(name) || farName(name) !== undefined ? far(name) : name)
function deskOut(d: string, here: Place): string {
  if (EVERYWHERE.has(d)) return d
  // A desk nobody can name any more goes with its machine, and is only found again there.
  return nameOut(farName(d) ?? (here.deskName(d) || `${d}@${here.machine}`))
}
/** The desks of this machine that a name means, or the name kept. `mine`: the ones the board has here; two of one name are not guessed. */
function deskIn(v: string, mine: readonly string[], here: Place): string[] {
  if (EVERYWHERE.has(v)) return [v]
  const name = farName(v) ?? v
  const own = `@${here.machine}`
  if (name.endsWith(own)) return [name.slice(0, -own.length)]
  const now = here.desks().filter((d) => d.name === name).map((d) => d.id)
  const kept = mine.filter((id) => now.includes(id))
  return kept.length > 0 ? kept : now.length === 1 ? now : [far(name)]
}

const agentOut = (slot: string, here: Place): unknown => {
  if (NO_PANE.has(slot)) return slot
  const r = agentRef(slot) ?? { id: slot, machine: here.machine, name: here.agentName(slot) ?? '' }
  return { id: r.id, maquina: r.machine, nome: r.name }
}
function agentIn(v: unknown, here: Place): unknown {
  const r = v as { id?: unknown; maquina?: unknown; nome?: unknown } | null
  if (typeof r !== 'object' || r === null || typeof r.id !== 'string' || typeof r.maquina !== 'string') return v
  return r.maquina === here.machine ? r.id : awayAgent({ id: r.id, machine: r.maquina, name: typeof r.nome === 'string' ? r.nome : '' })
}

const handIn = (h: Hand, machine: string): Hand => {
  const away = (slot: string, name: string): string => (NO_PANE.has(slot) || agentRef(slot) ? slot : awayAgent({ id: slot, machine, name }))
  return { ...h, agent: away(h.agent, h.name), moved: h.moved.map((m) => ({ ...m, ...(m.from ? { from: away(m.from, '') } : {}) })) }
}
const handOut = (h: Hand, machine: string): Hand => {
  const back = (slot: string): string => { const r = agentRef(slot); return r?.machine === machine ? r.id : slot }
  return { ...h, agent: back(h.agent), moved: h.moved.map((m) => ({ ...m, ...(m.from ? { from: back(m.from) } : {}) })) }
}

// ---- the board in parts --------------------------------------------------------------------------

export function partsOf(b: BoardRecord, here: Place): Parts {
  const { agent, desk, dir, ...rest } = b.filter
  return {
    filtro: {
      ...rest,
      ...(agent ? { agent: { ...agent, v: agent.v.map((a) => agentOut(a, here)) } } : {}),
      ...(desk ? { desk: unique(desk.map((d) => deskOut(d, here))) } : {}),
      ...(dir ? { dir: unique(dir.map(dirName)) } : {}),
    },
    mesa: { pin: b.pinDesk === undefined ? undefined : deskOut(b.pinDesk, here) },
    nome: { name: b.name },
    ordem: { order: b.order },
    vista: { grp: b.grp, kn: b.kn, look: b.look, moments: b.moments, view: b.view },
  }
}
/** The deliveries by the machine they are of, each as that machine says them. */
function handsOf(b: BoardRecord, here: Place): Map<string, Hand[]> {
  const out = new Map<string, Hand[]>()
  for (const h of b.hands ?? []) {
    const machine = agentRef(h.agent)?.machine ?? here.machine
    out.set(machine, [...out.get(machine) ?? [], handOut(h, machine)])
  }
  return out
}

/** What a part says: the name of an agent is only how it is shown, and changes by itself all the time. */
function meaning(part: Raw): Raw {
  const { v: _, ...rest } = part
  const agent = rest.agent as { v?: unknown } | undefined
  if (!Array.isArray(agent?.v)) return rest
  return { ...rest, agent: { ...agent, v: agent.v.map((a: unknown) => { if (typeof a !== 'object' || a === null) return a; const { nome: _n, ...who } = a as Raw; return who }) } }
}
const partSaid = (part: Raw): string => render(meaning(part))
/** What of a board travels: the same text on every machine that has the same board. */
export function saidOf(b: BoardRecord, here: Place): string {
  return render({ ...Object.fromEntries(Object.entries(partsOf(b, here)).map(([k, p]) => [k, meaning(p)])), entregas: Object.fromEntries(handsOf(b, here)) })
}
export type PartHashes = Record<PartName, string>
export function hashesOf(b: BoardRecord, here: Place): PartHashes {
  const parts = partsOf(b, here)
  return Object.fromEntries(PARTS.map((p) => [p, digest(partSaid(parts[p])).slice(0, 22)])) as PartHashes
}

function parse(files: Files, path: string): Raw | undefined {
  const b = files.get(path)
  if (!b) return undefined
  const v = JSON.parse(new TextDecoder().decode(b)) as Raw | null
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${path} não é um objeto`)
  if (typeof v.v === 'number' && v.v > VERSION) throw new Error(`${path} foi escrito por um tether mais novo; atualize o desta máquina`)
  return v
}

/** The files that say `b`, in the order to be written. A part that already says it stays byte for byte. */
export function filesOf(b: BoardRecord, there: Files, here: Place): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>()
  const put = (path: string, value: Raw): void => {
    const was = parse(there, path)
    out.set(path, was && partSaid(was) === partSaid(value) ? there.get(path)! : bytes(value))
  }
  const own = handsOf(b, here).get(here.machine) ?? []
  const mine = `${HANDS}${here.machine}.json`
  if (own.length > 0 || there.has(mine)) put(mine, { hands: own })
  const parts = partsOf(b, here)
  for (const p of PARTS) put(partPath(p), parts[p])
  out.set(RECORD, there.get(RECORD) ?? bytes({ created: b.created, id: b.id, maquina: here.machine }))
  return out
}
/** The files of a board the person removed: only the name's says it. One that never travelled has nothing to say. */
export function filesOfRemoved(there: Files, at: string): Map<string, Uint8Array> {
  const name = parse(there, partPath('nome'))
  return new Map(name && !name.removed ? [[partPath('nome'), bytes({ ...name, removed: at })]] : [])
}

/** The board the files say, with what `mine` (the one of this machine) keeps for itself. `waiting`: they did not all arrive. */
export function boardOf(id: string, files: Files, mine: BoardRecord | undefined, here: Place, now: string): BoardRecord | 'removed' | 'waiting' {
  const [record, name] = [parse(files, RECORD), parse(files, partPath('nome'))]
  if (!record || !name) return 'waiting'
  if (name.removed) return 'removed'
  const [filter, desks, order, view] = (['filtro', 'mesa', 'ordem', 'vista'] as const).map((p) => parse(files, partPath(p)))
  if (!filter || !desks || !order || !view) return 'waiting'
  const { v: _, agent, desk, dir, ...rest } = filter
  const { pin } = desks
  const texts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((t): t is string => typeof t === 'string') : [])
  const who = agent as { v?: unknown } | undefined
  const hands = [...files.keys()].filter((p) => p.startsWith(HANDS)).sort().map((p) => {
    const machine = p.slice(HANDS.length, -'.json'.length)
    const list = (parse(files, p)!.hands ?? []) as Hand[]
    return { own: machine === here.machine, list: machine === here.machine ? list : list.map((h) => handIn(h, machine)) }
  }).sort((a, b) => Number(b.own) - Number(a.own)).flatMap((h) => h.list)
  const { grp, kn, look, moments } = view
  return readBoard(JSON.stringify({
    version: 1, id, name: name.name, view: view.view,
    filter: {
      ...rest,
      ...(who ? { agent: { ...who, v: Array.isArray(who.v) ? who.v.map((a) => agentIn(a, here)) : who.v } } : {}),
      ...(desk === undefined ? {} : { desk: unique(texts(desk).flatMap((d) => deskIn(d, mine?.filter.desk ?? [], here))) }),
      ...(dir === undefined ? {} : { dir: unique(texts(dir).flatMap((d) => { const own = (mine?.filter.dir ?? []).filter((p) => farName(p) === undefined && dirName(p) === d); return own.length > 0 ? own : [far(d)] })) }),
    },
    grp, kn, look, moments, order: order.order, fold: mine?.fold,
    ...(hands.length > 0 ? { hands } : {}),
    ...(typeof pin === 'string' ? { pinDesk: deskIn(pin, mine?.pinDesk ? [mine.pinDesk] : [], here)[0] } : {}),
    created: record.created, updated: now, rev: (mine?.rev ?? 0) + 1,
  }), `registros/${id}`)
}

/** The board with the desks that came by name only and exist here now (once); undefined when there is none. */
export function healed(b: BoardRecord, here: Place): BoardRecord | undefined {
  const heal = (d: string): string => (farName(d) === undefined ? d : deskIn(d, [], here)[0]!)
  const desk = b.filter.desk && unique(b.filter.desk.map(heal))
  const pinDesk = b.pinDesk === undefined ? undefined : heal(b.pinDesk)
  if (same(desk, b.filter.desk) && pinDesk === b.pinDesk) return undefined
  return { ...b, filter: { ...b.filter, ...(desk ? { desk } : {}) }, ...(pinDesk === undefined ? {} : { pinDesk }), rev: b.rev + 1 }
}

// ---- both machines changed it -------------------------------------------------------------------

/** "Meu dia (outra versão)", within what a name may hold. */
export function otherName(name: string): string {
  const tail = ' (outra versão)'
  return `${name.slice(0, NAME_MAX - tail.length).trimEnd()}${tail}`
}
/** The board made of a version that lost its name or its filter. The id comes from what was lost, so whoever finds it lost again makes no second one. The deliveries stay with the board they were made in. */
export function besideOf(lost: BoardRecord, here: Place): BoardRecord {
  const { hands: _, ...rest } = lost
  const { nome, filtro } = partsOf(lost, here)
  const id = `b_${BigInt(`0x${digest([lost.id, partSaid(nome), partSaid(filtro)].join('\0')).slice(0, 24)}`).toString(36).padStart(7, '0').slice(-7)}`
  return { ...rest, id, name: otherName(lost.name), rev: 1 }
}
/** The parts whose loss makes another board; how it is looked at, its order and its desk are made again with a gesture. */
const KEPT_PARTS = ['nome', 'filtro'] as const
/** Whether `ours` lost a name or a filter to `theirs`. */
export const losesTo = (ours: BoardRecord, theirs: BoardRecord, here: Place): boolean => {
  const [a, b] = [hashesOf(ours, here), hashesOf(theirs, here)]
  return KEPT_PARTS.some((p) => a[p] !== b[p])
}
/** Whether the name or the filter changed since `base`; with no base nobody knows, and it did. */
export const keptPartsChanged = (b: BoardRecord, base: PartHashes | undefined, here: Place): boolean => {
  const now = hashesOf(b, here)
  return KEPT_PARTS.some((p) => now[p] !== base?.[p])
}

/**
 * The working copy and the files both changed since `base` (what each part was when they last said the same): each part comes from
 * the side that changed it, and from the files when both did. `lost`: a name or a filter of ours gave way. The deliveries of this
 * machine are always ours, the others always theirs.
 */
export function mergeBoards(ours: BoardRecord, theirs: BoardRecord, base: PartHashes | undefined, here: Place): { board: BoardRecord; lost: boolean } {
  const [t, v] = [hashesOf(ours, here), hashesOf(theirs, here)]
  const from = (p: PartName): BoardRecord => (t[p] === v[p] || v[p] === base?.[p] ? ours : theirs)
  const lost = KEPT_PARTS.some((p) => from(p) === theirs && t[p] !== base?.[p])
  const look = from('vista')
  const hands = [...ownHands(ours.hands ?? []), ...(theirs.hands ?? []).filter(handAway)]
  const board = {
    ...ours, name: from('nome').name, filter: from('filtro').filter, pinDesk: from('mesa').pinDesk, order: from('ordem').order,
    view: look.view, grp: look.grp, kn: look.kn, look: look.look, moments: look.moments,
    hands: hands.length > 0 ? hands : undefined, updated: theirs.updated, rev: ours.rev + 1,
  }
  return { board: readBoard(JSON.stringify(board), `registros/${ours.id}`), lost }
}
