// The polite-pause menu model, pure (the DOM lives in main.ts). Colours: blue = in progress, green = stopped,
// grey = queued. Orange is reserved for attention and is never used here.
import type { PauseBatch, PauseEntry, PauseEntryState } from '../../src/daemon/pause.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
// Type-only import: src/daemon/pause.ts reaches node:fs, which the renderer bundle cannot resolve, so the label rule
// is mirrored below (the unit test pins it to derivedLabel).

/** `unconfirmed`: no longer waited for, but nothing proves it stopped. It has the plain grey, never the green of a stop. */
export type PauseTone = 'progress' | 'stopped' | 'unconfirmed' | 'queued' | 'gone'

const IN_PROGRESS = new Set(['listening', 'delivered', 'preparing'])
/** No longer waited for; whether the stop is confirmed is `isUnconfirmed`'s to say. */
const STOPPED = new Set(['stopped', 'stopped-silent'])

/** Out of the wait without a proof that it stopped (any mark, a reason this version does not know included). */
export function isUnconfirmed(e: PauseEntry): boolean {
  return STOPPED.has(e.state) && e.unconfirmed !== undefined
}

const UNCONFIRMED_LABEL = 'Não deu para confirmar'

/** Shown apart from the state of an entry that is not waited for and has no note. */
const NO_NOTE_TEXT = 'Sem nota registrada. Veja a conversa na guia.'

/** The note of an entry, or that there is none once it is not waited for; undefined while it is and has none. */
export function noteText(e: PauseEntry): string | undefined {
  return e.note || (STOPPED.has(e.state) || isNotePending(e) ? NO_NOTE_TEXT : undefined)
}

function unconfirmedLabel(e: PauseEntry): string {
  switch (e.unconfirmed) {
    case 'turn': return `${UNCONFIRMED_LABEL}: ${e.note ? 'a nota chegou, mas o fim do turno ainda não' : 'o agente voltou a trabalhar e o fim do turno ainda não chegou'}`
    case 'background': return `${UNCONFIRMED_LABEL}: não dá para saber se ainda há agentes ou comandos de fundo`
    case 'interrupted': return `${UNCONFIRMED_LABEL}: a interrupção foi enviada, mas a parada não foi confirmada`
    case 'exit': return `${UNCONFIRMED_LABEL}: o tether não viu o processo desta guia terminar`
    default: return UNCONFIRMED_LABEL
  }
}

/** Entries that still take part in the pause (removed ones are out of the batch). */
export function activeEntries(batch: PauseBatch): PauseEntry[] {
  return batch.entries.filter(e => e.state !== 'removed')
}

/** A slot that was not resumed is out of the pause (nothing holds it); its entry stays only for the note and the reason. */
export function isNotePending(e: PauseEntry): boolean {
  return e.state === 'resume-skipped'
}

/** Nobody is in the pause any more: the batch is there only for the notes of who was not resumed. */
export function notesOnly(batch: PauseBatch): boolean {
  return batch.state !== 'closed' && batch.entries.some(isNotePending)
    && batch.entries.every(e => isNotePending(e) || e.state === 'removed' || e.state === 'resumed')
}

/** The slot's entry as the popup shows it: not a removed one, and only the pending notes once nobody is in the pause. */
export function shownEntry(batch: PauseBatch, slotId: string): PauseEntry | undefined {
  const e = batch.entries.find(x => x.slotId === slotId && x.state !== 'removed')
  return e && notesOnly(batch) && !isNotePending(e) ? undefined : e
}

/**
 * The batch's entries on screen, in display order and each in one block only: who is in the pause, and who left it without
 * being resumed (shown also when only they are left). The popup and the menu both draw from here.
 */
export function pauseBlocks(batch: PauseBatch | null | undefined): { inPause: PauseEntry[]; left: PauseEntry[] } {
  if (!batch || batch.state === 'closed') return { inPause: [], left: [] }
  const entries = orderedEntries(batch)
  return { inPause: hasBatch(batch) ? entries.filter(e => !isNotePending(e)) : [], left: entries.filter(isNotePending) }
}

/** The button that clears those who left, once only they are there: it speaks of notes only when there is one. */
export function closeLeft(batch: PauseBatch): { label: string; title: string } {
  return batch.entries.some(e => isNotePending(e) && e.note)
    ? { label: 'Fechar as notas', title: 'Tirar estas notas da tela: nenhuma sessão está na pausa' }
    : { label: 'Fechar a lista', title: 'Tirar esta lista da tela: nenhuma sessão está na pausa' }
}

/** "Retome na própria guia. Não está mais na pausa.": why it was not resumed, whatever the reason (the daemon's mirror). */
export function notResumedText(e: PauseEntry): string {
  return `${e.skipReason?.replace(/[.:\s]+$/, '') || 'Não retomado'}. Não está mais na pausa.`
}

/** True for every reason (asleep, told, not told, unknown): it never says to resume one that may be back at work. */
function notesOnlyText(batch: PauseBatch): string {
  const n = batch.entries.filter(isNotePending).length
  return n === 1 ? '1 agente saiu da pausa: veja a guia' : `${n} agentes saíram da pausa: veja cada guia`
}

// ---------- what a new pause would throw away ----------

/** What the client knows of a slot that the daemon's choice looks at (Server.pauseStart without a list). */
export type PauseCandidate = Pick<SlotState, 'slotId' | 'status'> & Partial<Pick<SlotState, 'kind' | 'turn' | 'want' | 'pid'>>

export interface PauseLoss {
  /** Entries that left the pause and would go: with a note, and without one (only the reason). */
  notes: number
  bare: number
  /** In doubt whether the daemon would take some slot: no more than these, maybe fewer. */
  upTo: boolean
  /** Which ones: the slot and when its entry left, so another note of the same slot is another one. */
  keys: string[]
}

/** The slot a key of PauseLoss is about. */
const slotOfKey = (key: string): string => key.slice(0, key.lastIndexOf(' '))

/**
 * What a pause-start without a list, sent now, would throw away of those who left the pause. The daemon takes every agent
 * mid-turn with a process, not asleep, not suspended and not already in the pause. With nobody left in the pause the batch is
 * replaced and all of them go, if it takes anyone (else it refuses). Otherwise only the entries of the slots it takes again
 * are replaced. A live slot whose process the client does not see (`pid`) counts, as "up to".
 */
export function pauseStartLoss(batch: PauseBatch | null | undefined, slots: Iterable<PauseCandidate>): PauseLoss {
  const none: PauseLoss = { notes: 0, bare: 0, upTo: false, keys: [] }
  const { left } = pauseBlocks(batch)
  if (!batch || left.length === 0) return none
  const taken = new Set(batch.entries.filter(e => !OUT_OF_PAUSE.has(e.state)).map(e => e.slotId))
  const sure = new Map<string, boolean>()
  for (const s of slots) {
    if (s.turn !== 'busy' || s.kind === 'shell' || s.want === 'asleep' || s.want === 'suspended' || taken.has(s.slotId)) continue
    if (s.pid !== undefined) sure.set(s.slotId, true)
    else if (s.status === 'running' || s.status === 'starting' || s.status === 'queued') sure.set(s.slotId, false)
  }
  if (sure.size === 0) return none
  const alone = notesOnly(batch)
  const gone = alone ? left : left.filter(e => sure.has(e.slotId))
  const notes = gone.filter(e => e.note).length
  return {
    notes,
    bare: gone.length - notes,
    upTo: alone ? ![...sure.values()].includes(true) : gone.some(e => sure.get(e.slotId) === false),
    keys: gone.map(e => `${e.slotId} ${e.since}`),
  }
}

/** "Descarta até 2 notas e 1 aviso sem nota da lista de quem saiu da pausa."; empty when nothing goes. */
export function lossText(loss: PauseLoss): string {
  const what: string[] = []
  if (loss.notes > 0) what.push(loss.notes === 1 ? '1 nota' : `${loss.notes} notas`)
  if (loss.bare > 0) what.push(loss.bare === 1 ? '1 aviso sem nota' : `${loss.bare} avisos sem nota`)
  return what.length === 0 ? '' : `Descarta ${loss.upTo ? 'até ' : ''}${what.join(' e ')} da lista de quem saiu da pausa.`
}

/**
 * The answer to an offer that said `said` would go, with what would go `now`: the pause starts only if nothing beyond what
 * was said goes; else the popup opens, on the first one, and nothing starts.
 */
export function pauseFirstStep(choice: 'pause-first' | 'see-first', said: PauseLoss, now: PauseLoss): { act: 'start' | 'show'; slotId?: string; notice?: string } {
  if (choice === 'see-first') {
    const first = said.keys[0]
    return first === undefined ? { act: 'show' } : { act: 'show', slotId: slotOfKey(first) }
  }
  const unsaid = now.keys.find(k => !said.keys.includes(k))
  if (unsaid === undefined) return { act: 'start' }
  return { act: 'show', slotId: slotOfKey(unsaid), notice: 'A pausa não foi pedida: ela descartaria mais do que o aviso dizia. Veja antes quem saiu da pausa.' }
}

export function stateTone(state: PauseEntryState): PauseTone {
  if (IN_PROGRESS.has(state)) return 'progress'
  if (STOPPED.has(state) || state === 'resumed') return 'stopped'
  if (state === 'queued') return 'queued'
  return 'gone'
}

export function entryTone(e: PauseEntry): PauseTone {
  return isUnconfirmed(e) ? 'unconfirmed' : stateTone(e.state)
}

/** CSS variable of the tone. */
export function toneColor(t: PauseTone): string {
  return t === 'progress' ? 'var(--accent)' : t === 'stopped' ? 'var(--ok)' : 'var(--fg-dim)'
}

const RANK: Record<PauseTone, number> = { progress: 0, queued: 1, unconfirmed: 2, stopped: 3, gone: 4 }

/** Rows in display order: in progress, queued, not confirmed, stopped (stable inside each group); removed entries are left out. */
export function orderedEntries(batch: PauseBatch): PauseEntry[] {
  return activeEntries(batch)
    .map((e, i) => ({ e, i }))
    .sort((a, b) => RANK[entryTone(a.e)] - RANK[entryTone(b.e)] || a.i - b.i)
    .map(x => x.e)
}

/** Stopped (confirmed) over total, among the active entries that were not left out of the resume. */
export function counter(batch: PauseBatch | null | undefined): { stopped: number; total: number } {
  if (!batch) return { stopped: 0, total: 0 }
  const act = activeEntries(batch).filter(e => !isNotePending(e))
  return { stopped: act.filter(e => entryTone(e) === 'stopped').length, total: act.length }
}

/** How many are not waited for and could not be confirmed: in the counter's total, never among its stopped. */
function unconfirmedCount(batch: PauseBatch): number {
  return batch.entries.filter(isUnconfirmed).length
}

/** Whether there is a pause (the button opens the menu instead of starting one). A batch with only notes left is not one. */
export function hasBatch(batch: PauseBatch | null | undefined): batch is PauseBatch {
  return !!batch && batch.state !== 'closed' && !notesOnly(batch)
}

/** Text beside the pause icon: empty with no batch, "2/5" with one. */
export function counterText(batch: PauseBatch | null | undefined): string {
  if (!hasBatch(batch)) return ''
  const c = counter(batch)
  return `${c.stopped}/${c.total}`
}

export function buttonTitle(batch: PauseBatch | null | undefined): string {
  if (!hasBatch(batch)) return 'Pausar com gentileza: pede a cada agente em andamento que pare no seu passo'
  const c = counter(batch)
  if (batch.state === 'resuming') return c.total === 1 ? 'Retomando o agente' : `Retomando os agentes (${c.total})`
  if (c.total > 0 && c.stopped === c.total) return c.total === 1 ? 'Pausa pronta: o agente parou' : `Pausa pronta: ${c.stopped} de ${c.total} pararam`
  const unsure = unconfirmedCount(batch)
  if (unsure > 0) {
    if (c.total === 1) return 'Pausa: não deu para confirmar se o agente parou'
    return `${c.stopped + unsure === c.total ? 'Pausa' : 'Pausa em andamento'}: ${c.stopped} de ${c.total} pararam; não deu para confirmar ${unsure}`
  }
  return c.total === 1 ? 'Pausa em andamento: o agente ainda não parou' : `Pausa em andamento: ${c.stopped} de ${c.total} pararam`
}

/** Resume is enabled when there is something to resume and nobody is waited for, confirmed or not: no agent gets stuck in the pause. */
export function canResume(batch: PauseBatch | null | undefined): boolean {
  if (!hasBatch(batch) || batch.state === 'resuming') return false
  const act = activeEntries(batch).filter(e => e.state !== 'resumed' && e.state !== 'resume-skipped')
  return act.length > 0 && act.every(e => STOPPED.has(e.state))
}

/** The plain-language state label ("Ainda finalizando" after 5 minutes). */
const STILL_FINISHING_MS = 5 * 60 * 1000

export function entryLabel(e: PauseEntry, now: number): string {
  // Same precedence as the daemon's derivedLabel: the missing proof, the interrupt, then the live-only notes, then the plain state.
  if (isUnconfirmed(e)) return unconfirmedLabel(e)
  if (e.state === 'stopped-silent' && e.interruptedAt !== undefined) return 'Interrompido no prazo'
  if (e.state === 'listening' || e.state === 'delivered' || e.state === 'preparing') {
    if (e.withUser) return 'Com você'
    if (e.background !== undefined && e.background > 0) return 'Fechando agentes de fundo'
    if (e.more) return 'Pediu mais tempo'
  }
  switch (e.state) {
    case 'queued': return 'Na fila'
    case 'listening': return 'Pedido enviado'
    case 'delivered':
    case 'preparing':
      if (now - Date.parse(e.since) >= STILL_FINISHING_MS) return 'Ainda finalizando'
      return e.state === 'delivered' ? 'Pedido recebido' : 'Preparando para parar'
    case 'stopped':
    case 'stopped-silent': return 'Parou'
    case 'removed': return 'Fora do lote'
    case 'resumed': return 'Retomado'
    case 'resume-skipped': return 'Não retomado'
  }
}

/**
 * The line beside the name: what the agent said while in progress, the note of a confirmed stop, else the label. Out of the
 * wait the state and the note (or that there is none) both show: neither hides the other.
 */
export function entryText(e: PauseEntry, now: number): string {
  if (e.state === 'stopped' && e.note && !isUnconfirmed(e)) return e.note
  if (STOPPED.has(e.state)) return `${entryLabel(e, now)}. ${noteText(e)}`
  if (isNotePending(e)) return e.note ? notResumedText(e) : `${notResumedText(e)} ${NO_NOTE_TEXT}`
  if (e.phrase && entryTone(e) === 'progress') return e.phrase
  return entryLabel(e, now)
}

/** Header summary of the menu. */
export function summaryText(batch: PauseBatch, now: number): string {
  if (notesOnly(batch)) return `${notesOnlyText(batch)}.`
  const c = counter(batch)
  if (batch.state === 'resuming') return 'Retomando os agentes, um passo de cada vez'
  if (c.total === 0) return 'Ninguém na pausa'
  if (c.stopped === c.total) return c.total === 1 ? 'O agente parou. Pronto para retomar quando quiser.' : `Os ${c.total} agentes pararam. Prontos para retomar quando quiser.`
  const unsure = unconfirmedCount(batch)
  if (unsure > 0 && c.stopped + unsure === c.total) return c.total === 1 ? 'Não deu para confirmar se o agente parou.' : `${c.stopped} de ${c.total} pararam. Não deu para confirmar ${unsure}.`
  const finishing = activeEntries(batch).filter(e => entryLabel(e, now) === 'Ainda finalizando').length
  const base = `${c.stopped} de ${c.total} pararam, ${unsure > 0 ? `não deu para confirmar ${unsure}, ` : ''}os outros estão terminando o passo`
  return finishing > 0 ? `${base} (${finishing} ainda finalizando)` : base
}

/** Gentle message when pause-start finds no agent mid-turn. */
/** The menu's start button without a batch: how many are mid-turn decides its text and whether it works. */
export function pauseAction(slots: Iterable<{ turn?: string }>, batch: PauseBatch | null | undefined): { label: string; n: number; enabled: boolean } {
  let n = 0
  for (const s of slots) if (s.turn === 'busy') n++
  if (hasBatch(batch)) return { label: '', n, enabled: false }
  return n === 0
    ? { label: 'Ninguém em andamento agora', n, enabled: false }
    : { label: n === 1 ? 'Pedir pausa ao agente em andamento' : `Pedir pausa aos ${n} em andamento`, n, enabled: true }
}

// ---------- management popup ("Acompanhar…") ----------

/** The popup's four tiers, by the width of the window it lives in: phone, narrow, desktop, wide (TV). */
export type PauseTier = 'phone' | 'narrow' | 'desktop' | 'wide'

export function tierOf(width: number): PauseTier {
  if (width < 768) return 'phone'
  if (width < 1280) return 'narrow'
  if (width < 2560) return 'desktop'
  return 'wide'
}

/** The plain label of a state, without the clock ("Ainda finalizando" is entryLabel's, for the current state only). */
export function stateLabel(state: PauseEntryState): string {
  switch (state) {
    case 'queued': return 'Na fila'
    case 'listening': return 'Pedido enviado'
    case 'delivered': return 'Pedido recebido'
    case 'preparing': return 'Preparando para parar'
    case 'stopped':
    case 'stopped-silent': return 'Parou'
    case 'removed': return 'Fora do lote'
    case 'resumed': return 'Retomado'
    case 'resume-skipped': return 'Não retomado'
  }
}

/** "12 s", "3 min 05 s", "1 h 05 min", "2 d 03 h". Negative or invalid spans read as zero. */
export function formatElapsed(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0
  const two = (n: number): string => String(n).padStart(2, '0')
  if (total < 60) return `${total} s`
  const min = Math.floor(total / 60)
  if (total < 3600) return `${min} min ${two(total % 60)} s`
  const h = Math.floor(total / 3600)
  if (total < 86_400) return `${h} h ${two(min % 60)} min`
  return `${Math.floor(total / 86_400)} d ${two(h % 24)} h`
}

/** Local wall-clock time, "09:05:07"; empty for an invalid date. */
export function formatClock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

export interface TimelineItem {
  state: PauseEntryState
  label: string
  tone: PauseTone
  /** ISO time the entry reached this state. */
  at: string
  clock: string
  /** How long it stayed here; for the last item, how long it has been here so far. */
  durationMs: number
  /** The last item: its span is still running. */
  current: boolean
  /** "há 4 min 12 s" for the current item, "durou 1 min 03 s" for the ones left behind. */
  spanText: string
}

/** The state history of an entry, oldest first, with the time spent in each state. An empty history is rebuilt from `state`/`since`. */
export function timeline(e: PauseEntry, now: number): TimelineItem[] {
  const raw = e.history.length > 0 ? e.history : [{ state: e.state, at: e.since }]
  return raw.map((h, i) => {
    const current = i === raw.length - 1
    const start = Date.parse(h.at)
    const end = current ? now : Date.parse(raw[i + 1]!.at)
    const durationMs = Math.max(0, end - start)
    const span = durationMs < 1000 && !current ? 'menos de 1 s' : formatElapsed(durationMs)
    // The mark is the entry's, not each step's: while it is there, no stop of its history is shown as one.
    const unsure = STOPPED.has(h.state) && e.unconfirmed !== undefined
    return {
      state: h.state,
      label: current ? entryLabel(e, now) : unsure ? UNCONFIRMED_LABEL : stateLabel(h.state),
      tone: unsure ? 'unconfirmed' : stateTone(h.state),
      at: h.at,
      clock: formatClock(h.at),
      durationMs,
      current,
      spanText: current ? `há ${span}` : `durou ${span}`,
    }
  })
}

/** The entry to show on the right: the chosen one while it is still in the pause, else the first row on screen. */
export function resolveSelection(batch: PauseBatch | null | undefined, slotId: string | undefined): string | undefined {
  if (!batch) return undefined
  const rows = orderedEntries(batch)
  if (slotId && rows.some(e => e.slotId === slotId)) return slotId
  return rows[0]?.slotId
}

/** Footer line: "3 de 5 já pararam". */
export function followSummary(batch: PauseBatch | null | undefined): string {
  if (batch && notesOnly(batch)) return notesOnlyText(batch)
  if (!hasBatch(batch)) return 'Nenhuma pausa em andamento'
  const c = counter(batch)
  if (batch.state === 'resuming') return 'Retomando os agentes, um passo de cada vez'
  if (c.total === 0) return 'Ninguém na pausa'
  const unsure = unconfirmedCount(batch)
  return `${c.stopped} de ${c.total} ${c.total === 1 ? 'já parou' : 'já pararam'}${unsure > 0 ? ` · não deu para confirmar ${unsure}` : ''}`
}

/** How long the pause has been going, "Pausa há 4 min 12 s". */
export function batchElapsedText(batch: PauseBatch, now: number): string {
  return `Pausa há ${formatElapsed(now - Date.parse(batch.createdAt))}`
}

/** Whether "Tirar da fila" makes sense for the entry. */
export function canRemoveEntry(batch: PauseBatch, e: PauseEntry): boolean {
  return batch.state !== 'resuming' && e.state !== 'resumed' && e.state !== 'resume-skipped'
}

// ---------- per-agent state (Bancada card, session management) ----------

// Local extension of the daemon entry with fields it is gaining now; this goes away once the daemon type has them.
type PauseMore = NonNullable<PauseEntry['more']> & { answer?: 'accepted' | 'denied' }
type PauseEntryExt = Omit<PauseEntry, 'more'> & { more?: PauseMore; wakingAt?: string; rewoken?: boolean }

/** `unconfirmed`: no longer waited for, and nothing proves it stopped (the label says why). It is neither `stopped` nor `asleep`. */
export type AgentPauseKind = 'none' | 'stopping' | 'asked-more' | 'stopped' | 'unconfirmed' | 'asleep' | 'waking'

export interface AgentPauseState {
  kind: AgentPauseKind
  label: string
  /** ISO deadline, live entries only. */
  deadlineAt?: string
  moreMinutes?: number
  moreReason?: string
  moreAnswer?: 'accepted' | 'denied'
  note?: string
}

const OUT_OF_PAUSE = new Set(['removed', 'resumed', 'resume-skipped'])

/** What one agent is doing in the polite pause, for screens that only paint. The first matching rule wins. */
export function agentPauseState(batch: PauseBatch | null | undefined, slotId: string, now: number): AgentPauseState {
  void now
  const none: AgentPauseState = { kind: 'none', label: '' }
  if (!batch || batch.state === 'closed') return none
  const e = batch.entries.find(x => x.slotId === slotId) as PauseEntryExt | undefined
  if (!e || OUT_OF_PAUSE.has(e.state)) return none
  const out: AgentPauseState = { kind: 'stopping', label: '' }
  if (e.more) {
    out.moreMinutes = e.more.minutes
    if (e.more.reason !== undefined) out.moreReason = e.more.reason
    if (e.more.answer !== undefined) out.moreAnswer = e.more.answer
  }
  if (e.note) out.note = e.note
  if (e.wakingAt) return { ...out, kind: 'waking', label: 'acordando…' }
  if (isUnconfirmed(e)) return { ...out, kind: 'unconfirmed', label: unconfirmedLabel(e) }
  if (STOPPED.has(e.state)) return e.releasedAt ? { ...out, kind: 'asleep', label: 'dormindo' } : { ...out, kind: 'stopped', label: 'parado' }
  if (e.deadlineAt !== undefined) out.deadlineAt = e.deadlineAt
  if (e.more && e.more.answer === undefined) return { ...out, kind: 'asked-more', label: `parando… pediu mais ${e.more.minutes} min` }
  return { ...out, label: 'parando…' }
}

/** How many entries are in the pause for some agent (the "Em pausa" count). */
export function pausedCount(batch: PauseBatch | null | undefined): number {
  if (!batch) return 0
  return batch.entries.filter(e => agentPauseState(batch, e.slotId, 0).kind !== 'none').length
}
