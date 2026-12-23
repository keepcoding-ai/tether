// The broadcast's screen (`!`, P8b), the pure part: the seals of the next message's target (filters and packs of an earlier
// round), the target they send and the agents they reach, the view of the owner's message (n/m, "leram", the mechanical breakdown,
// the three waves, the boxes to mark), the list of a quick question, the identity's state and the create flow's words. No DOM, no
// daemon. Nothing here reads a reply's text but to show its first line as written: a reply is never grouped nor interpreted.
import type { RoundCounts, RoundMember, RoundState } from '../broadcast.ts'
import { type BroadcastTarget, type Line, type TargetState } from '../rules.ts'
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

export const STATE_WORDS: Readonly<Record<TargetState, string>> = { live: 'vivos', suspended: 'suspensos', asleep: 'hibernados' }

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
  sealRow: { desk: 'mesa', state: 'estado', states: { live: 'vivo', suspended: 'suspenso', asleep: 'hibernando' } as Readonly<Record<TargetState, string>> },
  chosen: (n: number): string => `escolhidos · ${n}`,
  wave: { live: '1 · vivos', suspended: '2 · suspensos', asleep: '3 · hibernados' },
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

/** The texts that name a channel and no other in the chooser: its `#name` or `!name` typed whole puts it first. */
export const channelExact = (c: { name: string; kind?: 'broadcast' }): string[] => [channelLabel(c)]

// ---------- the seals ----------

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
    const from: NonNullable<BroadcastTarget['from']> = { seq: packs[0]!.seq }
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

/** The seals a sent message shows (from the filter it was said with); a target by names alone is one seal with their count. */
export function sealsOfSpec(spec: BroadcastTarget | undefined, deskName: (id: string) => string | undefined): string[] {
  if (!spec) return []
  const out: string[] = []
  if (spec.from) {
    const f = spec.from
    for (const n of f.options ?? []) out.push(`msg ${f.seq} · opção ${n}`)
    if (f.replied) out.push(packLabel(f.seq, 'replied'))
    if (f.notReplied) out.push(packLabel(f.seq, 'notReplied'))
    if (!f.options && !f.replied && !f.notReplied) out.push(`msg ${f.seq} · alvo`)
  }
  for (const d of spec.desks ?? []) out.push(BROADCAST_TEXT.desk(deskName(d) ?? d))
  for (const s of spec.states ?? []) out.push(STATE_WORDS[s])
  if (spec.names?.length) out.push(spec.names.length <= 2 ? spec.names.join(', ') : `${spec.names.length} por nome`)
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

/** The three waves from the round's targets: who ran (wave 1), who was suspended (2), who was hibernated (3) when it opened. */
export function wavesOf(members: ReadonlyArray<Pick<RoundMember, 'state' | 'prev' | 'wake'>>): WaveBar[] {
  return WAVES.map(wave => {
    const of = members.filter(m => (m.prev === undefined ? 'live' : m.prev) === wave)
    const got = of.filter(m => m.state !== 'queued').length
    const status = of.length === 0 ? 'vazia' : of.some(m => m.wake === 'waking') ? 'acordando' : got === of.length ? 'entregue' : got === 0 ? 'na fila' : 'entregando'
    return { wave, label: BROADCAST_TEXT.wave[wave], got, tot: of.length, status }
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
export const DOT_TEXT: Readonly<Record<IdentityDot, string>> = { vivo: 'vivo', suspenso: 'suspenso', hibernando: 'hibernando', acordado: 'acordado agora' }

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
