// The broadcast's screen (`!`, P8b), the pure part: whom the next message reaches (the packs, their own header below), the rows of the
// box "Quem recebe", the view of the owner's message (n/m, "leram", the mechanical breakdown,
// the three waves, the boxes to mark), the list of a quick question, the identity's state and the create flow's words. No DOM, no
// daemon. Nothing here reads a reply's text but to show its first line as written: a reply is never grouped nor interpreted.
import type { RoundCounts, RoundMember, RoundState } from '../broadcast.ts'
import { type BroadcastTarget, type Line, type TargetFrom, type TargetState } from '../rules.ts'
import type { PickItem, PickPageQuery, PickTag } from '../../../app/renderer/ext-api.ts'
import { compareNamed } from './names.ts'
import { roomNameProblem } from './texts.ts'

/** An agent as the broadcast's screen reads it: one walk over the tree per gesture (never per row). */
export interface BroadcastAgent {
  id: string
  name: string
  kind: string
  desk?: { id: string; name: string }
  /** As a target filter reads it (rules.ts TargetState); absent: its process ended. */
  state?: TargetState
}

/** What marking a box of an earlier message selects: the voters of an option, who replied, who did not. */
export type PackWhat = 'option' | 'replied' | 'notReplied'

/** One seal of the target row. Seals of one kind add up (OR); kinds narrow together (AND), as the daemon resolves them. */
export type Seal =
  | { kind: 'desk'; id: string; name: string }
  | { kind: 'state'; state: TargetState }
  | { kind: 'name'; id: string; name: string }
  | { kind: 'pack'; seq: number; what: PackWhat; n?: number; label: string }
  /** The agents the person adjusted in the box, by hand: alone, the whole target. */
  | { kind: 'chosen'; ids: string[] }

export const STATE_WORDS: Readonly<Record<TargetState, string>> = { live: 'ativos', suspended: 'suspensos', asleep: 'hibernados' }

export const BROADCAST_TEXT = {
  glyph: '!',
  seal: 'broadcast',
  everyone: 'todos os agentes',
  agents: (n: number | undefined): string => (n === undefined ? '… agentes' : `${n} ${n === 1 ? 'agente' : 'agentes'}`),
  addSeal: 'selo',
  /** The seal of the chooser's "Criar broadcast…" row. */
  newSeal: 'novo',
  addSealTitle: 'Acrescentar um selo ao alvo: mesa, estado ou agente',
  sumTitle: 'Ver e ajustar o alvo na caixa',
  sealTitle: 'Ver na caixa',
  sealOff: (label: string): string => `Tirar o selo ${label}`,
  kinds: { question: 'Pergunta', quick: 'Pergunta rápida', poll: 'Enquete' },
  kindLabel: 'Tipo',
  modes: { closed: 'fechado', open: 'aberto' },
  modeLabel: 'Respostas',
  modeDefault: ' (padrão)',
  hint: {
    question: 'Cada um responde ao dono com o texto que quiser; a resposta aparece inteira, sem filtrar nem interpretar.',
    quick: 'Cada um responde em UMA linha. O broadcast lista as respostas, uma por agente, exatamente como vieram, sem agrupar nem resumir.',
    poll: 'Cada um escolhe uma opção. A sala conta os votos por opção, e cada opção pode virar o alvo da próxima mensagem.',
    closed: 'No modo fechado, cada um vê só a própria resposta.',
    open: 'No modo aberto, todos recebem as respostas de todos, num resumo único quando a rodada fecha.',
  },
  quickAsk: 'responda em uma linha',
  replied: 'responderam',
  read: (x: number, m: number): string => `leram: ${x}/${m}`,
  readHint: 'leu, sem resposta + pensando + respondeu',
  kindTag: { message: 'pergunta', quick: 'pergunta rápida', poll: 'enquete' },
  tallyHead: 'marque para mandar a próxima só a eles',
  notReplied: 'não responderam',
  voted: 'votaram',
  open: 'rodada aberta',
  closeRound: 'Fechar rodada',
  closed: 'rodada fechada',
  closedOpenMode: 'o resumo das respostas saiu para cada um, uma vez só',
  missing: (n: number): string => `${n} sem resposta: marque "não responderam" para ir atrás deles`,
  rollReplied: (n: number): string => `responderam · ${n}`,
  rollMissing: (n: number): string => `sem resposta · ${n}`,
  more: '… ver inteira',
  less: 'recolher',
  desk: (name: string): string => `mesa ${name}`,
  noDesk: 'sem mesa',
  backToSleep: 'voltou a dormir',
  boxTitle: (name: string): string => `Alvo da próxima mensagem em !${name}`,
  boxUse: 'Usar',
  boxUseHint: 'usa',
  boxPlaceholder: 'Buscar agente',
  boxEmpty: 'Nenhum agente com esses filtros.',
  /** The inline row the "+ selo" opens under the seals: its two labels and the words of the state chips. */
  sealRow: { desk: 'mesa', state: 'estado', states: { live: 'ativo', suspended: 'suspenso', asleep: 'hibernando' } as Readonly<Record<TargetState, string>> },
  chosen: (n: number): string => `escolhidos · ${n}`,
  wave: STATE_WORDS,
} as const

/** The chooser's "Criar broadcast…" row (section Novo), with the "novo" seal beside its name. */
export const NEW_BROADCAST_ROW = { id: 'new-broadcast', name: 'Criar broadcast…', hint: 'um dono fala; cada mensagem escolhe quem atinge', icon: 'plus', section: { label: 'Novo', icon: 'plus' }, seal: BROADCAST_TEXT.newSeal, keywords: ['broadcast', 'criar', 'novo', 'todos', 'aviso'], button: { verb: 'create' as const, name: 'broadcast…' } }

/** The words of the create flow ("Criar broadcast…"): the name with the `!` and the rules of the room. */
export const BROADCAST_NAME_PICK = {
  title: 'Criar broadcast',
  placeholder: 'nome do broadcast (ex.: todos)',
  empty: 'Regras próprias: ninguém fala com ninguém, ninguém fala sem ser perguntado, quem dorme volta a dormir. A sala não tem membros fixos: cada mensagem escolhe quem atinge, por filtro (mesa, estado, nomes) ou pelo resultado de uma mensagem anterior.',
} as const

/** The row "Criar !nome" the typed text makes (one leading `!` or `#` dropped); the daemon judges the name. */
export function broadcastCreateRow(query: string): PickItem<string> | undefined {
  const name = query.trim().replace(/^[!#]/, '')
  if (name === '') return undefined
  return {
    value: name, label: `Criar !${name}`, icon: 'plus',
    detail: roomNameProblem(name) ?? 'um dono fala; cada mensagem escolhe quem atinge',
  }
}

/** The name a channel shows: `!nome` for a broadcast, `#nome` for the rest. */
export const channelLabel = (c: { name: string; kind?: 'broadcast' }): string => `${c.kind === 'broadcast' ? '!' : '#'}${c.name}`

// ---------- the seals (the model before the packs, below; still what broadcast-view.ts and channel-pane.ts draw) ----------

export const sealKey = (s: Seal): string =>
  s.kind === 'desk' ? `desk:${s.id}` : s.kind === 'state' ? `state:${s.state}` : s.kind === 'name' ? `name:${s.id}`
    : s.kind === 'pack' ? `pack:${s.seq}:${s.what}${s.n !== undefined ? `:${s.n}` : ''}` : 'chosen'

export function sealLabel(s: Seal): string {
  if (s.kind === 'desk') return BROADCAST_TEXT.desk(s.name)
  if (s.kind === 'state') return STATE_WORDS[s.state]
  if (s.kind === 'name') return s.name
  if (s.kind === 'pack') return s.label
  return BROADCAST_TEXT.chosen(s.ids.length)
}

/** A pack seal's label: "msg 12 · sim", "msg 12 · responderam", "msg 12 · não responderam". */
export function packLabel(seq: number, what: PackWhat, option?: string, poll = false): string {
  const t = what === 'option' ? option ?? '' : what === 'replied' ? (poll ? BROADCAST_TEXT.voted : BROADCAST_TEXT.replied) : BROADCAST_TEXT.notReplied
  return `msg ${seq} · ${t}`
}

/** Adds a seal (one of each key); a seal by hand ("chosen") is the whole target, so a new filter starts over from the filters. */
export function addSeal(seals: readonly Seal[], s: Seal): Seal[] {
  const kept = seals.filter(x => x.kind !== 'chosen' && sealKey(x) !== sealKey(s))
  return s.kind === 'chosen' ? [s] : [...kept, s]
}

export const removeSeal = (seals: readonly Seal[], key: string): Seal[] => seals.filter(s => sealKey(s) !== key)

/** A chip of the "+ selo" row: on, its seal goes; off, it comes (as `addSeal`). */
export const toggleSeal = (seals: readonly Seal[], s: Seal): Seal[] => (seals.some(x => sealKey(x) === sealKey(s)) ? removeSeal(seals, sealKey(s)) : addSeal(seals, s))

/** The desks of the "+ selo" row: each desk of the agents once, in the agents' order. */
export function desksOf(agents: readonly BroadcastAgent[]): Array<{ id: string; name: string }> {
  const out = new Map<string, string>()
  for (const a of agents) if (a.desk && !out.has(a.desk.id)) out.set(a.desk.id, a.desk.name)
  return [...out].map(([id, name]) => ({ id, name }))
}

/**
 * Marking a box under an earlier message: on, its pack becomes a seal (the packs of another message go: a target comes from one
 * round, as the daemon's `from`); off, the seal goes. The other filters stay.
 */
export function toggleTally(seals: readonly Seal[], pack: Extract<Seal, { kind: 'pack' }>): Seal[] {
  const key = sealKey(pack)
  if (seals.some(s => sealKey(s) === key)) return removeSeal(seals, key)
  return [...seals.filter(s => s.kind !== 'chosen' && !(s.kind === 'pack' && s.seq !== pack.seq)), pack]
}

/** Whether a box under message `seq` is marked. */
export const tallyOn = (seals: readonly Seal[], seq: number, what: PackWhat, n?: number): boolean =>
  seals.some(s => s.kind === 'pack' && s.seq === seq && s.what === what && s.n === n)

/** The target the daemon resolves (`say`/`poll` `target`): the seals as filters; a seal by hand goes as the names. `{}` is everyone. */
export function specOf(seals: readonly Seal[]): BroadcastTarget {
  const chosen = seals.find((s): s is Extract<Seal, { kind: 'chosen' }> => s.kind === 'chosen')
  if (chosen) return { names: [...chosen.ids] }
  const out: BroadcastTarget = {}
  const desks = seals.flatMap(s => (s.kind === 'desk' ? [s.id] : []))
  const states = seals.flatMap(s => (s.kind === 'state' ? [s.state] : []))
  const names = seals.flatMap(s => (s.kind === 'name' ? [s.id] : []))
  const packs = seals.filter((s): s is Extract<Seal, { kind: 'pack' }> => s.kind === 'pack')
  if (desks.length) out.desks = desks
  if (states.length) out.states = states
  if (names.length) out.names = names
  if (packs.length) {
    const from: TargetFrom = { seq: packs[0]!.seq }
    const options = packs.flatMap(p => (p.what === 'option' && p.n !== undefined ? [p.n] : []))
    if (options.length) from.options = options
    if (packs.some(p => p.what === 'replied')) from.replied = true
    if (packs.some(p => p.what === 'notReplied')) from.notReplied = true
    out.from = from
  }
  return out
}

/**
 * The agents the seals reach, in the agents' order (the count of "N agentes" and the marks of the box). `packIds` gives the agents
 * of a pack; undefined while they are not known yet (the answer is then undefined: the count waits).
 */
export function resolveSeals(seals: readonly Seal[], agents: readonly BroadcastAgent[], packIds: (p: Extract<Seal, { kind: 'pack' }>) => ReadonlySet<string> | undefined): string[] | undefined {
  const chosen = seals.find((s): s is Extract<Seal, { kind: 'chosen' }> => s.kind === 'chosen')
  if (chosen) { const set = new Set(chosen.ids); return agents.filter(a => set.has(a.id)).map(a => a.id) }
  const desks = new Set(seals.flatMap(s => (s.kind === 'desk' ? [s.id] : [])))
  const states = new Set(seals.flatMap(s => (s.kind === 'state' ? [s.state] : [])))
  const names = new Set(seals.flatMap(s => (s.kind === 'name' ? [s.id] : [])))
  let from: Set<string> | undefined
  for (const p of seals) {
    if (p.kind !== 'pack') continue
    const ids = packIds(p)
    if (!ids) return undefined
    from ??= new Set()
    for (const id of ids) from.add(id)
  }
  return agents.filter(a => (desks.size === 0 || (a.desk !== undefined && desks.has(a.desk.id)))
    && (states.size === 0 || (a.state !== undefined && states.has(a.state)))
    && (names.size === 0 || names.has(a.id))
    && (from === undefined || from.has(a.id))).map(a => a.id)
}

// ---------- the packs: whom the next message reaches ----------
//
// The model of the target row and of the box "Quem recebe". One immutable, JSON-safe value (`Packs`, what the draft keeps) and pure
// functions over it; a gesture makes a new value and everything on the screen is derived from it again:
//   freshPacks() -> togglePack / toggleAgent / giveBack / dropPlus / dropAsleep / includeAsleep / chaseMissing -> Packs
//   resolvePacks(packs, agents, roundIds) -> Reach: who receives, the exceptions, the facts of the warnings, the counts of the chips
//   specOfPacks(packs) -> the daemon's target (undefined: nobody, there is nothing to send)
//   warningsOf(reach), packRows(...), listRows(...), roundGroups(...) -> what to draw, words included (PACK_TEXT has the others)
// `agents` comes from one walk of the tree per gesture, WITHOUT the broadcast's owner (the daemon never reaches it). `roundIds` gives
// the agents of a group of an earlier message, or undefined while its round is not read: the reach is then undefined and the screen waits.

/** A group of an earlier message: who received it, who replied, who did not, the voters of an option. */
export type RoundWhat = PackWhat | 'received'
/** `label`: the group's own words ("faltam", an option's text), made by `roundPack`. */
export interface RoundPack { seq: number; what: RoundWhat; n?: number; label: string }

export interface Packs {
  /** Always one dimension of the target: with none on, the packs reach nobody. */
  states: readonly TargetState[]
  /** None: every desk, and agents with no desk too. */
  desks: ReadonlyArray<{ id: string; name: string }>
  /** None: no earlier message narrows the target. */
  rounds: readonly RoundPack[]
  /** Ids taken out by hand. Kept while the packs change: they count again when the packs bring the agent back. */
  minus: readonly string[]
  /** Ids put in by hand, whatever the packs reach. */
  plus: readonly string[]
}

/** One pack, as the row and the box toggle it. */
export type Pack =
  | { kind: 'state'; state: TargetState }
  | { kind: 'desk'; id: string; name: string }
  | { kind: 'round'; round: RoundPack }

export type RoundIds = (p: RoundPack) => ReadonlySet<string> | undefined

/** `n` of `of`: how many a pack brings now, given the packs of the other kinds, of how many it has. */
export interface PackCount { n: number; of: number }

export interface Reach {
  /** Who receives, in the agents' order. */
  ids: string[]
  /** Taken out by hand among those the packs bring ("menos N"). */
  minus: string[]
  /** Put in by hand and not brought by the packs ("mais N"). */
  plus: string[]
  /** The hibernated among `ids`: the message wakes them. */
  asleep: string[]
  /** The hibernated of the chosen groups that stay out only because "hibernados" is off. */
  leftOut: number
  states: Record<TargetState, PackCount>
  /** Every desk of the agents, by id, in the agents' order. */
  desks: Map<string, PackCount & { name: string }>
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many)

export const PACK_TEXT = {
  goes: (n: number | undefined): string => (n === undefined ? '… vão receber' : n === 0 ? 'ninguém vai receber' : `${n} ${plural(n, 'vai', 'vão')} receber`),
  /** The total of the target row; with nobody it still opens the list. */
  sum: (n: number | undefined): string => (n === 0 ? 'ver a lista' : PACK_TEXT.goes(n)),
  sumTitle: 'Ver e ajustar quem recebe',
  minus: (n: number): string => `menos ${n}`,
  plus: (n: number): string => `mais ${n}`,
  giveBack: (n: number): string => plural(n, 'Devolver o que você tirou', `Devolver os ${n}`),
  dropPlus: 'Tirar quem você pôs à mão',
  dropDesk: (name: string): string => `Tirar a mesa ${name}`,
  dropRound: (p: RoundPack): string => `Tirar ${roundLabel(p)}`,
  addDesks: 'mesas',
  addDesksTitle: 'Escolher mesas',
  nobody: 'Ninguém vai receber: marque um estado.',
  nobodyLeft: 'Ninguém vai receber: você tirou todos.',
  asleep: (n: number): string => plural(n, '1 hibernado será acordado para receber e volta a dormir depois.', `${n} hibernados serão acordados para receber e voltam a dormir depois.`),
  dropAsleep: (n: number): string => plural(n, 'Tirar o hibernado', 'Tirar os hibernados'),
  leftOut: (n: number): string => plural(n, '1 desse grupo está hibernado e fica de fora.', `${n} desse grupo estão hibernados e ficam de fora.`),
  includeAsleep: (n: number): string => plural(n, 'Incluir', `Incluir os ${n}`),
  received: 'receberam',
  missing: 'faltam',
  wholeTarget: 'alvo',
  chase: (n: number): string => plural(n, 'Falar só com quem falta', `Falar só com os ${n} que faltam`),
  box: {
    title: 'Quem recebe',
    placeholder: 'Buscar mesa ou agente',
    hint: 'Espaço marca · Tab troca de coluna · Enter confirma · Esc deixa como estava',
    packs: 'Pacotes',
    list: (n: number): string => `Vão receber · ${n}`,
    done: (n: number | undefined): string => `Pronto · ${PACK_TEXT.goes(n)}`,
    states: 'Estado',
    desks: (on: number): string => (on === 0 ? 'Mesas · sem marcar, valem todas' : `Mesas · ${on} ${plural(on, 'marcada', 'marcadas')}`),
    rounds: 'Mensagens anteriores',
    takenOut: 'você tirou',
    putIn: 'posto à mão',
    outside: (n: number): string => `Fora dos pacotes · ${n}`,
    empty: 'Ninguém.',
    noMatch: 'Nada com esse nome.',
  },
}

export const freshPacks = (): Packs => ({ states: ['live'], desks: [], rounds: [], minus: [], plus: [] })

const roundWord = (what: RoundWhat, poll: boolean): string =>
  what === 'received' ? PACK_TEXT.received : what === 'replied' ? (poll ? BROADCAST_TEXT.voted : BROADCAST_TEXT.replied) : PACK_TEXT.missing

/** A group of message `seq`. `option`: the option's number and text, for `what: 'option'`. */
export function roundPack(seq: number, what: RoundWhat, o: { poll?: boolean; option?: { n: number; text: string } } = {}): RoundPack {
  return what === 'option'
    ? { seq, what, ...(o.option ? { n: o.option.n } : {}), label: o.option?.text ?? '' }
    : { seq, what, label: roundWord(what, o.poll === true) }
}

/** "msg 12 · faltam", "msg 12 · sim". */
export const roundLabel = (p: Pick<RoundPack, 'seq' | 'label'>): string => `msg ${p.seq} · ${p.label}`

/** The agents of a group, from the round's targets (an option's voters come from the poll, not from here). */
export const roundMembers = (what: Exclude<RoundWhat, 'option'>, members: ReadonlyArray<{ id: string; state: RoundState }>): Set<string> =>
  new Set(members.filter(m => (what === 'received' ? m.state !== 'queued' : (m.state === 'replied') === (what === 'replied'))).map(m => m.id))

/** A pack's stable name: "state:live", "desk:<id>", "round:12:option:1". */
export const packKey = (p: Pack): string =>
  p.kind === 'state' ? `state:${p.state}` : p.kind === 'desk' ? `desk:${p.id}`
    : `round:${p.round.seq}:${p.round.what}${p.round.n !== undefined ? `:${p.round.n}` : ''}`

const roundKey = (round: RoundPack): string => packKey({ kind: 'round', round })

export function packOn(packs: Packs, p: Pack): boolean {
  if (p.kind === 'state') return packs.states.includes(p.state)
  if (p.kind === 'desk') return packs.desks.some(d => d.id === p.id)
  const key = roundKey(p.round)
  return packs.rounds.some(r => roundKey(r) === key)
}

/** Turns a pack on or off. The exceptions and the hand additions stay. */
export function togglePack(packs: Packs, p: Pack): Packs {
  const on = packOn(packs, p)
  if (p.kind === 'state') return { ...packs, states: WAVES.filter(s => (s === p.state ? !on : packs.states.includes(s))) }
  if (p.kind === 'desk') return { ...packs, desks: on ? packs.desks.filter(d => d.id !== p.id) : [...packs.desks, { id: p.id, name: p.name }] }
  const key = roundKey(p.round)
  return { ...packs, rounds: on ? packs.rounds.filter(r => roundKey(r) !== key) : [...packs.rounds, p.round] }
}

/** The agents of the chosen groups together; `all` when none is chosen, undefined while one is not known. */
function roundUnion(packs: Packs, roundIds: RoundIds): ReadonlySet<string> | 'all' | undefined {
  if (packs.rounds.length === 0) return 'all'
  const out = new Set<string>()
  for (const p of packs.rounds) {
    const ids = roundIds(p)
    if (!ids) return undefined
    for (const id of ids) out.add(id)
  }
  return out
}

/** Who the packs reach now and every number the row and the box show, in one walk of the agents. The same agents the daemon resolves. */
export function resolvePacks(packs: Packs, agents: readonly BroadcastAgent[], roundIds: RoundIds): Reach | undefined {
  const from = roundUnion(packs, roundIds)
  if (!from) return undefined
  const states = new Set(packs.states), desks = new Set(packs.desks.map(d => d.id))
  const minus = new Set(packs.minus), plus = new Set(packs.plus)
  const count = (): PackCount => ({ n: 0, of: 0 })
  const out: Reach = { ids: [], minus: [], plus: [], asleep: [], leftOut: 0, states: { live: count(), suspended: count(), asleep: count() }, desks: new Map() }
  for (const a of agents) {
    const inState = a.state !== undefined && states.has(a.state)
    const inDesk = desks.size === 0 || (a.desk !== undefined && desks.has(a.desk.id))
    const inRound = from === 'all' || from.has(a.id)
    if (a.state) {
      out.states[a.state].of++
      if (inDesk && inRound) out.states[a.state].n++
    }
    if (a.desk) {
      let d = out.desks.get(a.desk.id)
      if (!d) out.desks.set(a.desk.id, d = { name: a.desk.name, ...count() })
      d.of++
      if (inState && inRound) d.n++
    }
    const brought = inState && inDesk && inRound
    if (minus.has(a.id)) { if (brought) out.minus.push(a.id); continue }
    if (brought || plus.has(a.id)) {
      out.ids.push(a.id)
      if (!brought) out.plus.push(a.id)
      if (a.state === 'asleep') out.asleep.push(a.id)
    } else if (from !== 'all' && a.state === 'asleep' && inDesk && inRound) out.leftOut++
  }
  return out
}

/** The mark of one agent in the list: taken out, given back, put in by hand or dropped, by where it stands in `reach`. */
export function toggleAgent(packs: Packs, reach: Reach, id: string): Packs {
  const minus = packs.minus.filter(x => x !== id), plus = packs.plus.filter(x => x !== id)
  if (reach.minus.includes(id)) return { ...packs, minus, plus }
  if (reach.plus.includes(id)) return { ...packs, minus, plus }
  return reach.ids.includes(id) ? { ...packs, minus: [...minus, id], plus } : { ...packs, minus, plus: [...plus, id] }
}

/** Every agent taken out by hand comes back. */
export const giveBack = (packs: Packs): Packs => ({ ...packs, minus: [] })
/** Every agent put in by hand goes. */
export const dropPlus = (packs: Packs): Packs => ({ ...packs, plus: [] })

/** No hibernated agent receives: the pack goes off and the hibernated put in by hand go. */
export function dropAsleep(packs: Packs, reach: Reach): Packs {
  const asleep = new Set(reach.asleep)
  return { ...packs, states: packs.states.filter(s => s !== 'asleep'), plus: packs.plus.filter(id => !asleep.has(id)) }
}

/** The hibernated of the chosen desks and groups come in. */
export const includeAsleep = (packs: Packs): Packs => (packs.states.includes('asleep') ? packs : togglePack(packs, { kind: 'state', state: 'asleep' }))

/**
 * "Falar só com quem falta": a new target, the group of who has not replied to `seq` (`ids`, live as any pack), with the states
 * those agents are in but never the hibernated. `leftOut`: how many of them stay out for being hibernated.
 */
export function chaseMissing(seq: number, ids: ReadonlySet<string>, agents: readonly BroadcastAgent[]): { packs: Packs; leftOut: number } {
  const found = new Set<TargetState>()
  let leftOut = 0
  for (const a of agents) {
    if (!a.state || !ids.has(a.id)) continue
    if (a.state === 'asleep') leftOut++
    else found.add(a.state)
  }
  return { packs: { ...freshPacks(), states: WAVES.filter(s => found.has(s)), rounds: [roundPack(seq, 'notReplied')] }, leftOut }
}

/**
 * The target the daemon resolves, the states always written. With no state on the packs reach nobody, so only the hand additions
 * go; with none of them either there is no target: undefined, and nothing may be sent (`{}` would reach the live agents).
 */
export function specOfPacks(packs: Packs): BroadcastTarget | undefined {
  const byHand = { ...(packs.minus.length ? { except: [...packs.minus] } : {}), ...(packs.plus.length ? { plus: [...packs.plus] } : {}) }
  if (packs.states.length === 0) return packs.plus.length ? byHand : undefined
  const bySeq = new Map<number, TargetFrom>()
  for (const p of packs.rounds) {
    let f = bySeq.get(p.seq)
    if (!f) bySeq.set(p.seq, f = { seq: p.seq })
    if (p.what === 'option') { if (p.n !== undefined) (f.options ??= []).push(p.n) } else f[p.what] = true
  }
  const from = [...bySeq.values()]
  return {
    states: [...packs.states],
    ...(packs.desks.length ? { desks: packs.desks.map(d => d.id) } : {}),
    ...(from.length ? { from: from.length === 1 ? from[0]! : from } : {}),
    ...byHand,
  }
}

/** A line under the target row: what will happen that the packs alone do not say, and the gesture that changes it. */
export interface PackWarning { kind: 'nobody' | 'asleep' | 'leftOut'; text: string; action?: { act: 'dropAsleep' | 'includeAsleep'; label: string } }

export function warningsOf(r: Reach): PackWarning[] {
  const out: PackWarning[] = []
  if (r.ids.length === 0) out.push({ kind: 'nobody', text: r.minus.length ? PACK_TEXT.nobodyLeft : PACK_TEXT.nobody })
  if (r.asleep.length) out.push({ kind: 'asleep', text: PACK_TEXT.asleep(r.asleep.length), action: { act: 'dropAsleep', label: PACK_TEXT.dropAsleep(r.asleep.length) } })
  if (r.leftOut) out.push({ kind: 'leftOut', text: PACK_TEXT.leftOut(r.leftOut), action: { act: 'includeAsleep', label: PACK_TEXT.includeAsleep(r.leftOut) } })
  return out
}

/** A group under the owner's message: a pack ready to toggle, and how many it holds (undefined while not known). */
export interface RoundGroup extends RoundPack { count: number | undefined }

/** The groups of an owner's message: receberam, a poll's options, responderam (votaram), faltam. The box offers the same ones. */
export function roundGroups(o: { seq: number; poll?: ReadonlyArray<{ n: number; text: string; voters: readonly string[] }>; counts: RoundCounts | undefined }): RoundGroup[] {
  const c = o.counts, poll = o.poll !== undefined
  return [
    { ...roundPack(o.seq, 'received'), count: c?.delivered },
    ...(o.poll ?? []).map(p => ({ ...roundPack(o.seq, 'option', { option: p }), count: p.voters.length })),
    { ...roundPack(o.seq, 'replied', { poll }), count: c?.replied },
    { ...roundPack(o.seq, 'notReplied'), count: c ? c.targets - c.replied : undefined },
  ]
}

// ---------- the box "Quem recebe": its rows ----------
//
// Both columns are drawn from the box's own copy of the packs. The search narrows the rows and never touches a mark.

/** The text as the search compares it: no accents, no case. */
export const foldText = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export interface HeadRow { kind: 'head'; text: string }
/** A pack of the left column. `count`: "4", "3 de 7", or "…" while its round is not read. */
export interface PackRow { kind: 'pack'; key: string; pack: Pack; on: boolean; label: string; count: string }
/** An agent of the right column. `by`: a mark made by hand; `detail`: the words beside the name. */
export interface AgentRow { kind: 'agent'; key: string; agent: BroadcastAgent; on: boolean; by?: 'minus' | 'plus'; detail?: string }
export interface GiveBackRow { kind: 'giveBack'; key: 'giveBack'; label: string }

const ofWords = (n: number, of: number): string => (n === of ? String(of) : `${n} de ${of}`)

/** The left column: the states, the desks, the groups of the earlier messages (`groups`, in the order to show: the newest message first). */
export function packRows(packs: Packs, agents: readonly BroadcastAgent[], reach: Reach | undefined, groups: readonly RoundPack[], roundIds: RoundIds, query = ''): Array<HeadRow | PackRow> {
  const q = foldText(query.trim())
  const rows: Array<HeadRow | PackRow> = []
  const section = (head: string, items: PackRow[]): void => { if (items.length) rows.push({ kind: 'head', text: head }, ...items) }
  const row = (pack: Pack, label: string, count: string): PackRow => ({ kind: 'pack', key: packKey(pack), pack, on: packOn(packs, pack), label, count })
  const hit = (label: string): boolean => foldText(label).includes(q)

  section(PACK_TEXT.box.states, WAVES.filter(s => hit(STATE_WORDS[s])).map(state => {
    const c = reach?.states[state]
    return row({ kind: 'state', state }, STATE_WORDS[state], c ? ofWords(c.n, c.of) : '…')
  }))
  // A chosen desk with no agent left still shows, so that it can be turned off.
  const names = new Map([...packs.desks, ...desksOf(agents)].map(d => [d.id, d.name]))
  const desks = [...names].map(([id, name]) => ({ id, name })).filter(d => hit(d.name)).sort(compareNamed)
  section(PACK_TEXT.box.desks(packs.desks.length), desks.map(d => {
    const c = reach ? reach.desks.get(d.id) ?? { n: 0, of: 0 } : undefined
    return row({ kind: 'desk', ...d }, d.name, c ? `${c.n} de ${c.of}` : '…')
  }))
  const shown = groups.filter(p => hit(roundLabel(p)))
  if (shown.length) {
    const states = new Set(packs.states), chosen = new Set(packs.desks.map(d => d.id))
    const pass = new Set(agents.filter(a => a.state !== undefined && states.has(a.state) && (chosen.size === 0 || (a.desk !== undefined && chosen.has(a.desk.id)))).map(a => a.id))
    section(PACK_TEXT.box.rounds, shown.map(({ seq, what, n, label }) => {
      const round: RoundPack = { seq, what, ...(n !== undefined ? { n } : {}), label }
      const ids = roundIds(round)
      let k = 0
      for (const id of ids ?? []) if (pass.has(id)) k++
      return row({ kind: 'round', round }, roundLabel(round), ids ? ofWords(k, ids.size) : '…')
    }))
  }
  return rows
}

const byDesk = (a: BroadcastAgent, b: BroadcastAgent): number =>
  (a.desk ? 0 : 1) - (b.desk ? 0 : 1) || (a.desk && b.desk ? compareNamed(a.desk, b.desk) : 0) || compareNamed(a, b)

/**
 * The right column: "Devolver", who receives and who was taken out by hand, by desk; with a search also the matching agents the
 * packs do not bring ("Fora dos pacotes"), which a mark puts in by hand. The search reads the agent's and the desk's names.
 */
export function listRows(agents: readonly BroadcastAgent[], reach: Reach, query = ''): Array<HeadRow | GiveBackRow | AgentRow> {
  const q = foldText(query.trim())
  const ids = new Set(reach.ids), minus = new Set(reach.minus), plus = new Set(reach.plus)
  const rows: Array<HeadRow | GiveBackRow | AgentRow> = []
  if (minus.size) rows.push({ kind: 'giveBack', key: 'giveBack', label: PACK_TEXT.giveBack(minus.size) })
  const found = agents.filter(a => q === '' || foldText(a.name).includes(q) || (a.desk !== undefined && foldText(a.desk.name).includes(q)))
  let last: string | undefined
  for (const a of found.filter(x => ids.has(x.id) || minus.has(x.id)).sort(byDesk)) {
    const desk = a.desk?.id ?? ''
    if (desk !== last) rows.push({ kind: 'head', text: a.desk?.name ?? BROADCAST_TEXT.noDesk })
    last = desk
    const by = minus.has(a.id) ? 'minus' as const : plus.has(a.id) ? 'plus' as const : undefined
    rows.push({ kind: 'agent', key: a.id, agent: a, on: by !== 'minus', ...(by ? { by, detail: by === 'minus' ? PACK_TEXT.box.takenOut : PACK_TEXT.box.putIn } : {}) })
  }
  const outside = q === '' ? [] : found.filter(a => !ids.has(a.id) && !minus.has(a.id)).sort(byDesk)
  if (outside.length) {
    rows.push({ kind: 'head', text: PACK_TEXT.box.outside(outside.length) })
    for (const a of outside) rows.push({ kind: 'agent', key: a.id, agent: a, on: false, detail: a.desk?.name ?? BROADCAST_TEXT.noDesk })
  }
  return rows
}

/**
 * The seals a sent message shows, from the filter it was said with: states, desks, groups, names, "menos N", "mais N". A line whose
 * filter is `{}` was said when that meant every agent, and says so. `roundWords` gives a group's words (an option's text, "votaram").
 */
export function sealsOfSpec(spec: BroadcastTarget | undefined, deskName: (id: string) => string | undefined, roundWords?: (seq: number, what: RoundWhat, n?: number) => string | undefined): string[] {
  if (!spec) return []
  const out: string[] = [...(spec.states ?? []).map(s => STATE_WORDS[s]), ...(spec.desks ?? []).map(d => BROADCAST_TEXT.desk(deskName(d) ?? d))]
  for (const f of spec.from === undefined ? [] : Array.isArray(spec.from) ? spec.from : [spec.from]) {
    const seal = (what: RoundWhat, fallback: string, n?: number): void => { out.push(roundLabel({ seq: f.seq, label: roundWords?.(f.seq, what, n) ?? fallback })) }
    const kinds = (['received', 'replied', 'notReplied'] as const).filter(k => f[k])
    for (const n of f.options ?? []) seal('option', `opção ${n}`, n)
    for (const k of kinds) seal(k, roundWord(k, false))
    if (!f.options?.length && kinds.length === 0) out.push(roundLabel({ seq: f.seq, label: PACK_TEXT.wholeTarget }))
  }
  if (spec.names?.length) out.push(spec.names.length <= 2 ? spec.names.join(', ') : `${spec.names.length} por nome`)
  if (spec.except?.length) out.push(PACK_TEXT.minus(spec.except.length))
  if (spec.plus?.length) out.push(PACK_TEXT.plus(spec.plus.length))
  return out.length ? out : [BROADCAST_TEXT.everyone]
}

// ---------- the owner's message ----------

/** "9 respondeu · 1 leu, sem resposta · 1 pensando · 1 recebeu · 1 não recebeu": each target counted once, at the state it is in. */
export function breakdownOf(c: RoundCounts): string {
  const parts: Array<[number, string]> = [
    [c.replied, 'respondeu'], [c.read - c.thinking, 'leu, sem resposta'], [c.thinking - c.replied, 'pensando'],
    [c.delivered - c.read, 'recebeu'], [c.targets - c.delivered, 'não recebeu'],
  ]
  return parts.filter(([n]) => n > 0).map(([n, t]) => `${n} ${t}`).join(' · ')
}

export type WaveKey = TargetState
export const WAVES: readonly WaveKey[] = ['live', 'suspended', 'asleep']

/** One wave's bar: how many of its targets got the message (delivered or past it), of how many. */
export interface WaveBar { wave: WaveKey; label: string; got: number; tot: number; status: string }

/** The waves from the round's targets, in their order: who ran, who was suspended, who was hibernated when it opened. An empty wave has no bar. */
export function wavesOf(members: ReadonlyArray<Pick<RoundMember, 'state' | 'prev' | 'wake'>>): WaveBar[] {
  return WAVES.flatMap(wave => {
    const of = members.filter(m => (m.prev === undefined ? 'live' : m.prev) === wave)
    if (of.length === 0) return []
    const got = of.filter(m => m.state !== 'queued').length
    const status = of.some(m => m.wake === 'waking') ? 'acordando' : got === of.length ? 'entregue' : got === 0 ? 'na fila' : 'entregando'
    return [{ wave, label: BROADCAST_TEXT.wave[wave], got, tot: of.length, status }]
  })
}

/** The head of the owner's message: n/m, "leram x/m", the breakdown, and the waves when the targets are known. */
export interface OwnerView {
  n: number
  m: number
  read: number
  breakdown: string
  waves?: WaveBar[]
}

export function ownerView(targets: number, counts: RoundCounts | undefined, members?: ReadonlyArray<Pick<RoundMember, 'state' | 'prev' | 'wake'>>): OwnerView {
  const c = counts ?? { targets, delivered: 0, read: 0, thinking: 0, replied: 0 }
  return { n: c.replied, m: c.targets, read: c.read, breakdown: breakdownOf(c), ...(members ? { waves: wavesOf(members) } : {}) }
}

/** A box under the owner's message: its pack, its words, and how many it holds (undefined while not known). */
export interface TallyRow { what: PackWhat; n?: number; label: string; count: number | undefined; ids?: readonly string[] }

/**
 * The boxes to mark: a poll's options (their voters) and "não responderam"; a question's "responderam" and "não responderam".
 * Counting votes per option is mechanical (a poll has structured answers); a question's replies are only counted, never read.
 */
export function tallyRows(o: { poll?: ReadonlyArray<{ n: number; text: string; voters: readonly string[] }>; counts: RoundCounts | undefined; targets: number }): TallyRow[] {
  const replied = o.counts?.replied ?? 0
  const targets = o.counts?.targets ?? o.targets
  if (o.poll) return [
    ...o.poll.map(p => ({ what: 'option' as const, n: p.n, label: p.text, count: p.voters.length, ids: p.voters })),
    { what: 'notReplied', label: BROADCAST_TEXT.notReplied, count: targets - replied },
  ]
  return [
    { what: 'replied', label: BROADCAST_TEXT.replied, count: replied },
    { what: 'notReplied', label: BROADCAST_TEXT.notReplied, count: targets - replied },
  ]
}

// ---------- the identity's state ----------

/** The dot on an identity: running, suspended, hibernated, or woken by the tether and working now (it pulses). */
export type IdentityDot = 'vivo' | 'suspenso' | 'hibernando' | 'acordado'

const DOT_OF: Readonly<Record<TargetState, IdentityDot>> = { live: 'vivo', suspended: 'suspenso', asleep: 'hibernando' }
export const DOT_TEXT: Readonly<Record<IdentityDot, string>> = { vivo: 'ativo', suspenso: 'suspenso', hibernando: 'hibernando', acordado: 'acordado agora' }

export const dotOf = (state: TargetState | undefined): IdentityDot | undefined => (state ? DOT_OF[state] : undefined)

/**
 * A round's target: while the tether keeps it awake for the round, live and pulsing; once put back, the state it went back to
 * (and the words "voltou a dormir"); otherwise its state now.
 */
export function roundDot(m: Pick<RoundMember, 'prev' | 'wake'>, now: TargetState | undefined): { dot: IdentityDot | undefined; back: boolean } {
  if (m.wake === 'waking') return { dot: 'acordado', back: false }
  if (m.wake === 'back') return { dot: dotOf(now ?? m.prev), back: true }
  return { dot: dotOf(now ?? m.prev), back: false }
}

// ---------- the quick question's list ----------

/** The first line written (blank lines skipped), and whether there is more after it. As written: never trimmed of meaning. */
export function firstLine(text: string): { line: string; more: boolean } {
  const lines = text.split('\n').filter(l => l.trim() !== '')
  return { line: lines[0] ?? '', more: lines.length > 1 }
}

export interface QuickRow {
  id: string
  name: string
  desk?: string
  dot?: IdentityDot
  back: boolean
  state: RoundState
  /** The reply shown (its first one): its seq, its first line and whether "ver inteira" opens more. */
  reply?: { seq: number; line: string; more: boolean }
}

/**
 * One row per target of a quick question: who replied first (in the order of their replies), then the rest by how far they got.
 * `lineOf` gives a reply's line when the pane holds it.
 */
export function quickRows(members: ReadonlyArray<{ id: string } & RoundMember>, agents: ReadonlyMap<string, BroadcastAgent>, lineOf: (seq: number) => Line | undefined): { replied: QuickRow[]; missing: QuickRow[] } {
  const rows = members.map((m): QuickRow => {
    const a = agents.get(m.id)
    const d = roundDot(m, a?.state)
    const seq = m.replies?.[0]
    const l = seq !== undefined ? lineOf(seq) : undefined
    const f = l ? firstLine(l.body) : undefined
    return {
      id: m.id, name: a?.name ?? m.name, ...(a?.desk ? { desk: a.desk.name } : {}), ...(d.dot ? { dot: d.dot } : {}), back: d.back, state: m.state,
      ...(seq !== undefined && f ? { reply: { seq, line: f.line, more: f.more || (l?.files?.length ?? 0) > 0 } } : {}),
    }
  })
  const firstSeq = (r: QuickRow): number => r.reply?.seq ?? Number.MAX_SAFE_INTEGER
  const replied = rows.filter(r => r.state === 'replied').sort((a, b) => firstSeq(a) - firstSeq(b))
  const order: readonly RoundState[] = ['thinking', 'read', 'delivered', 'queued']
  const missing = rows.filter(r => r.state !== 'replied').sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || compareNamed(a, b))
  return { replied, missing }
}

/** The seal of a target's state in the quick list ("✓ respondeu", "pensando", "leu, sem resposta"...). */
export const STATE_SEAL: Readonly<Record<RoundState, string>> = {
  replied: 'respondeu', thinking: 'pensando', read: 'leu, sem resposta', delivered: 'recebeu', queued: 'não recebeu',
}

/** The lines a quick question's replies are: kept out of the timeline (they are the list under the owner's message). */
export function quickReplySeqs(lines: readonly Line[]): Set<number> {
  const quick = new Set<number>()
  const out = new Set<number>()
  for (const l of lines) {
    if (l.quick === true && l.target) quick.add(l.seq)
    else if (l.kind === 'message' && l.replyTo !== undefined && quick.has(l.replyTo) && !l.target) out.add(l.seq)
  }
  return out
}

// ---------- the box of the target ----------

const DESK_TAG = 'desk:'
const STATE_TAG = 'state:'
const PACK_TAG = 'pack:'

/** A pack offered as a chip in the target's box: "msg 12 · sim · 10". */
export interface BoxPack { key: string; label: string; ids: readonly string[] }

export const packTagId = (key: string): string => PACK_TAG + key

/** The chips of the target's box: the desks, the three states and the packs (alternatives inside each group). */
export function targetTags(agents: readonly BroadcastAgent[], packs: readonly BoxPack[]): PickTag[] {
  const desks = new Map<string, string>()
  for (const a of agents) if (a.desk && !desks.has(a.desk.id)) desks.set(a.desk.id, a.desk.name)
  return [
    ...[...desks].map(([id, name]) => ({ id: DESK_TAG + id, label: name, group: 'Mesa' })),
    ...WAVES.map(s => ({ id: STATE_TAG + s, label: STATE_WORDS[s], group: 'Estado' })),
    ...packs.map(p => ({ id: packTagId(p.key), label: `${p.label} · ${p.ids.length}`, group: 'Pacote' })),
  ]
}

/** A page of the target's box, from the agents read once per opening: the chips and the text filter; by desk, then by name. */
export function targetPage(agents: readonly BroadcastAgent[], packs: readonly BoxPack[], q: PickPageQuery, limit = 50): { items: BroadcastAgent[]; next?: string } {
  const desks = q.tags.filter(t => t.startsWith(DESK_TAG)).map(t => t.slice(DESK_TAG.length))
  const states = q.tags.filter(t => t.startsWith(STATE_TAG)).map(t => t.slice(STATE_TAG.length))
  const packIds = q.tags.filter(t => t.startsWith(PACK_TAG)).map(t => packs.find(p => packTagId(p.key) === t)).filter((p): p is BoxPack => p !== undefined)
  const inPack = packIds.length ? new Set(packIds.flatMap(p => p.ids)) : undefined
  const text = q.query.trim().toLowerCase()
  const kept = agents.filter(a => (desks.length === 0 || (a.desk !== undefined && desks.includes(a.desk.id)))
    && (states.length === 0 || (a.state !== undefined && states.includes(a.state)))
    && (!inPack || inPack.has(a.id))
    && (text === '' || a.name.toLowerCase().includes(text) || a.id.toLowerCase().includes(text) || (a.desk?.name.toLowerCase().includes(text) ?? false)))
  const sorted = [...kept].sort((a, b) => (a.desk?.name ?? '￿').localeCompare(b.desk?.name ?? '￿') || compareNamed(a, b))
  const at = q.cursor !== undefined ? Math.max(0, Number.parseInt(q.cursor, 10) || 0) : 0
  const items = sorted.slice(at, at + limit)
  return { items, ...(at + limit < sorted.length ? { next: String(at + limit) } : {}) }
}

/**
 * The agents a broadcast has reached: the distinct ids of every message's target (`Line.target.ids`), all the waves of the room added up.
 * The room has no members of its own, so this is the number its header shows. A line with no target (a reply, a reaction) adds nothing.
 */
export function reachedAgents(lines: readonly { readonly target?: { readonly ids: readonly string[] } | undefined }[]): number {
  const ids = new Set<string>()
  for (const l of lines) for (const id of l.target?.ids ?? []) ids.add(id)
  return ids.size
}

/** "1 agente" / "3 agentes": what the header of a broadcast counts, in place of the members. */
export const agentsCount = (n: number): string => (n === 1 ? '1 agente' : `${n} agentes`)
