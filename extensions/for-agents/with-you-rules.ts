// The pane that stays with the person ("D ajustada"), as pure rules: no imports of either host, no clock, no timer. The daemon
// (daemon/with-you.ts) keeps one scheduler and asks these rules what is due; the renderer draws the banner and the "Comigo"
// indicator from the same data.
//
// The story the rules tell:
//   1. Typing into a commanded pane takes it (unchanged: ownership.ts `takesByTyping`).
//   2. While the person holds it and does not touch it (key, click or scroll in that pane) for `nudgeMs`, the owner gets ONE
//      nudge. It re-arms only when she touches the pane again and goes quiet again.
//   3. Once she has been quiet that long, the owner may ask for the pane back (`agents request`). She answers on the pane:
//      "Devolver" (it goes back), "Ainda preciso" or typing (she keeps it, and no nudge or request until she touches it again
//      and goes quiet again). No answer in `answerMs`: it goes back, but never while her box holds unsent text.
//   4. "Pegar para mim" (`Hand.keep`) locks it to her: no nudge, no request.
//   5. Off (`nudgeMs` undefined) is today's behavior: no nudge, no request.
import type { Effective, Hand, OwnerId } from './rules.ts'

// ---- the settings ------------------------------------------------------------------------------------------------------------

/** `extensions.for-agents.withYouNudge`: seconds of quiet before the owner is nudged; 'off' turns the whole feature off. */
export const NUDGE_KEY = 'withYouNudge'
export const NUDGE_CHOICES = ['off', '10', '20', '30', '60', '120'] as const
export const NUDGE_LABELS = ['Desligado (como antes)', '10 s', '20 s', '30 s', '60 s', '2 min'] as const
export const NUDGE_DEFAULT = '30'

/** `extensions.for-agents.withYouAnswer`: seconds the person has to answer a request; 'off' = the request waits for her. */
export const ANSWER_KEY = 'withYouAnswer'
export const ANSWER_CHOICES = ['off', '10', '20', '30', '60'] as const
export const ANSWER_LABELS = ['Sem prazo (espera você responder)', '10 s', '20 s', '30 s', '60 s'] as const
export const ANSWER_DEFAULT = '20'

/** With unsent text in the box at the deadline, the request looks again after this long. */
export const UNSENT_RECHECK_MS = 2_000

export interface WithYouConfig {
  /** Quiet before the nudge; undefined = the feature is off (today's behavior). */
  nudgeMs?: number
  /** The answer window of a request; undefined = no deadline (it waits for her answer). */
  answerMs?: number
}

function seconds(v: unknown, fallback: string): number | undefined {
  const raw = typeof v === 'string' || typeof v === 'number' ? String(v) : fallback
  if (raw === 'off') return undefined
  const n = Number(raw)
  if (Number.isFinite(n) && n > 0) return n * 1000
  return raw === fallback ? undefined : seconds(fallback, fallback)
}

/** The two settings as values (an unknown value reads as the default). */
export function configOf(nudge: unknown, answer: unknown): WithYouConfig {
  const nudgeMs = seconds(nudge, NUDGE_DEFAULT)
  if (nudgeMs === undefined) return {}
  const answerMs = seconds(answer, ANSWER_DEFAULT)
  return answerMs === undefined ? { nudgeMs } : { nudgeMs, answerMs }
}

// ---- which panes are watched -------------------------------------------------------------------------------------------------

/**
 * Whether the person's hold on a pane is one the feature watches: an owner commands it from outside (not the agent's own pane),
 * and the pane's OWN hand says she took it (by typing or from the menu) without "Pegar para mim". A paused pane and a pane held
 * through its desk are deliberate gestures and are left alone, as today.
 */
export function watched(eff: Effective, paneHand: Hand | undefined): boolean {
  return eff.commander !== undefined && eff.via !== 'self' && eff.hand === 'user' && paneHand?.why === 'taken' && !paneHand.keep
}

// ---- the quiet period and the nudge ------------------------------------------------------------------------------------------

/** What the daemon keeps per watched pane, in memory. */
export interface Quiet {
  /** When the person last touched the pane (ms epoch); the hold's start counts as a touch. */
  lastTouch: number
  /** The owner was nudged in this quiet period. */
  nudged: boolean
  /** She answered "Ainda preciso" (or typed over a request) in this quiet period: no request until she touches it again. */
  kept: boolean
}

export function startQuiet(now: number): Quiet {
  return { lastTouch: now, nudged: false, kept: false }
}

/** A key, click or scroll of hers in the pane: a new quiet period starts (nudge and request re-armed). */
export function touched(_q: Quiet, now: number): Quiet {
  return { lastTouch: now, nudged: false, kept: false }
}

/** When the nudge of this quiet period is due; undefined when off, already sent, or she said she still needs it. */
export function nudgeAt(q: Quiet, cfg: WithYouConfig): number | undefined {
  if (cfg.nudgeMs === undefined || q.nudged || q.kept) return undefined
  return q.lastTouch + cfg.nudgeMs
}

/** Whether the one nudge of this quiet period goes now (a request already open makes it moot). */
export function nudgeDue(q: Quiet, cfg: WithYouConfig, now: number, asked: boolean): boolean {
  const at = nudgeAt(q, cfg)
  return at !== undefined && !asked && now >= at
}

export function afterNudge(q: Quiet): Quiet {
  return { ...q, nudged: true }
}

/** The nudge's text: what happened, and the tool to ask with. */
export function nudgeText(paneId: string, name: string, desk: string, quietMs: number): string {
  const s = Math.round(quietMs / 1000)
  return [
    `parada com a pessoa · guia ${paneId} · mesa ${desk}`,
    `A guia ${name} está parada com a pessoa há ${s} s. Se precisar dela, peça: agents request ${paneId} (ela responde na guia).`,
  ].join('\n')
}

// ---- the request -------------------------------------------------------------------------------------------------------------

/** Key 'ask' on the pane object: an owner's open request to have the pane back. */
export interface Ask {
  by: OwnerId
  at: string
  /** When it goes back with no answer (ISO); absent: no deadline. */
  until?: string
  /** The person's answer, written by the app; the daemon then closes the request. */
  answer?: 'keep'
}

/** Why a request is refused. */
export type AskRefusal = 'off' | 'kept' | 'paused' | 'in-use'

/** The pane's state as a request sees it. */
export type AskTarget =
  /** The hand is with the owner already. */
  | { state: 'owner' }
  | { state: 'user'; hand: Hand | undefined; quiet: Quiet | undefined }

/**
 * Whether an owner may ask for the pane now. Off refuses; a pane she locked ("Pegar para mim"), paused, or holds through its
 * desk is not asked; a pane she touched within `nudgeMs`, or whose last request she answered "Ainda preciso" without touching
 * it since, is `in-use`.
 */
export function mayAsk(t: AskTarget, cfg: WithYouConfig, now: number): AskRefusal | 'yours' | undefined {
  if (cfg.nudgeMs === undefined) return 'off'
  if (t.state === 'owner') return 'yours'
  if (!t.hand) return 'kept'
  if (t.hand.why === 'paused') return 'paused'
  if (t.hand.keep) return 'kept'
  const q = t.quiet
  if (q && (q.kept || now - q.lastTouch < cfg.nudgeMs)) return 'in-use'
  return undefined
}

/** The request an owner opens at `now`. */
export function openAsk(by: OwnerId, now: number, cfg: WithYouConfig): Ask {
  const at = new Date(now).toISOString()
  return cfg.answerMs === undefined ? { by, at } : { by, at, until: new Date(now + cfg.answerMs).toISOString() }
}

/** What happens to an open request now. */
export type AskStep =
  /** The pane goes back to the owner: she gave it ('answered') or did not answer in time ('timeout'). */
  | { do: 'give'; why: 'answered' | 'timeout' }
  /** She keeps it: she answered "Ainda preciso", typed in it, or locked it. */
  | { do: 'keep'; why: 'answered' | 'typed' | 'locked' }
  /** Nothing yet: look again at `at` (undefined: only an answer moves it). */
  | { do: 'wait'; at?: number }

export interface AskFacts {
  now: number
  /** The pane's own hand now (undefined: she gave it back). */
  hand: Hand | undefined
  /** Unsent text in the pane's box (the delivery's interlock: a draft of hers, or her typing still settling). */
  unsent: boolean
  /** She typed in the pane after the request opened. */
  typed?: boolean
}

export function askStep(ask: Ask, f: AskFacts): AskStep {
  if (!f.hand) return { do: 'give', why: 'answered' }
  if (f.hand.keep) return { do: 'keep', why: 'locked' }
  if (ask.answer === 'keep') return { do: 'keep', why: 'answered' }
  if (f.typed) return { do: 'keep', why: 'typed' }
  if (ask.until === undefined) return { do: 'wait' }
  const until = Date.parse(ask.until)
  if (!Number.isFinite(until)) return { do: 'wait' }
  if (f.now < until) return { do: 'wait', at: until }
  if (f.unsent) return { do: 'wait', at: f.now + UNSENT_RECHECK_MS }
  return { do: 'give', why: 'timeout' }
}

/** After "Ainda preciso" (or a lock): the quiet period stays, but nothing more is due until she touches the pane. */
export function afterKeep(q: Quiet): Quiet {
  return { ...q, nudged: true, kept: true }
}

/** The outcome as the owner reads it (one notice). */
export function outcomeText(step: Exclude<AskStep, { do: 'wait' }>, name: string, answerMs: number | undefined): string {
  if (step.do === 'give') {
    return step.why === 'timeout'
      ? `a guia ${name} voltou para você: a pessoa não respondeu ao pedido em ${Math.round((answerMs ?? 0) / 1000)} s`
      : `a pessoa devolveu a guia ${name} (respondeu ao seu pedido)`
  }
  if (step.why === 'locked') return `a pessoa pegou a guia ${name} para ela: espere que ela devolva`
  return `a pessoa ainda precisa da guia ${name}${step.why === 'typed' ? ' (voltou a usá-la)' : ''}: ela continua com a pessoa; o tether avisa de novo quando ela parar`
}

/** Whether a stored value is an Ask. */
export function asAsk(v: unknown): Ask | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  if (typeof o.by !== 'string' || !o.by || typeof o.at !== 'string') return undefined
  return o as unknown as Ask
}

// ---- the "Comigo" indicator ---------------------------------------------------------------------------------------------------

export interface HeldRow { paneId: string; owner: OwnerId; since: string; keep: boolean; asked: boolean }

/** The panes she holds now that an owner commands from outside, oldest first; whether any of them is being asked for. */
export function heldRows(panes: Iterable<{ id: string; eff: Effective; hand: Hand | undefined; ask: Ask | undefined }>): { rows: HeldRow[]; asking: boolean } {
  const rows: HeldRow[] = []
  for (const p of panes) {
    if (p.eff.commander === undefined || p.eff.via === 'self' || p.eff.hand !== 'user' || p.eff.handWhy !== 'taken' || !p.hand) continue
    rows.push({ paneId: p.id, owner: p.eff.commander, since: p.hand.since, keep: p.hand.keep === true, asked: p.ask !== undefined })
  }
  rows.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0))
  return { rows, asking: rows.some(r => r.asked) }
}

/** The banner's words on a pane ("D"): the request with its countdown, or the hold with its two buttons. */
export function bannerText(s: { owner: string; ask?: Ask | undefined; keep: boolean; now: number }): string {
  if (s.ask) {
    if (s.ask.until === undefined) return `${s.owner} pede esta guia de volta.`
    const left = Math.max(0, Math.ceil((Date.parse(s.ask.until) - s.now) / 1000))
    return `${s.owner} pede esta guia de volta. ${left} s para responder; sem resposta ela volta ao regente.`
  }
  return s.keep ? `Com você até devolver: ${s.owner} não pede.` : `Com você. ${s.owner} pode pedir de volta quando ela ficar parada.`
}
