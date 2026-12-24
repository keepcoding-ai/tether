// The ronda: tether's own clock that nudges an idle agent, one per slot. The agent assembles it (interval, an extra
// nudge, a stop criterion) through `tether ronda`; tetherd keeps it in <home>/slots/<id>.ronda.json (so it survives the
// agent's restart and the daemon's) and, when it is due and the agent is idle, sends the nudge through the ronda's channel
// (ronda-channel.ts): a message the agent's CLI takes as a turn of its own, never keys typed into the terminal, so the user's
// draft is never touched. Pure model here; the file is written by the daemon's slot store and the timer lives in server.ts.

export interface Ronda {
  v: 1
  intervalMs: number
  /** Extra text appended to the default nudge (assembled by the agent). */
  nudge?: string
  /** Stop criterion: with one, `off` asks the agent whether it was met before switching off (unless forced). */
  criterion?: string
  /** Which of the two texts the person put from afar (the remote device), not the agent: the channel says so. A text set locally later clears its mark. */
  setBy?: { nudge?: 'remote'; criterion?: 'remote' }
  createdAt: string
  /** ISO: when the next nudge is due. */
  nextAt: string
  /** ISO: the last nudge typed. */
  lastAt?: string
}

export const RONDA_DEFAULT_INTERVAL = '20m'
export const RONDA_DEFAULT_NUDGE = '[ronda] Ronda de rotina. Olhe para o seu trabalho e para os seus subagentes, e siga. Se o trabalho já acabou, diga isso e desligue esta ronda.'
/** Seconds are for tests only: the daemon accepts them when TETHER_RONDA_TEST_SECONDS=1 (never in the skill). */
export const ENV_RONDA_TEST_SECONDS = 'TETHER_RONDA_TEST_SECONDS'
const MIN_MS = 60_000
const MAX_MS = 24 * 60 * 60_000
const TEXT_MAX = 500

export class RondaError extends Error {}

/** `20m`, `20min`, `1h`, `1h30m`; `45s` only with allowSeconds. Throws RondaError with a Portuguese message. */
export function parseInterval(raw: string, allowSeconds = false): number {
  const s = raw.trim().toLowerCase().replace(/\s+/g, '')
  const m = /^(?:(\d+)(?:h|hr|hrs))?(?:(\d+)(?:m|min|mins))?(?:(\d+)(?:s|seg))?$/.exec(s)
  if (!s || !m || (!m[1] && !m[2] && !m[3])) throw new RondaError(`intervalo inválido: "${raw}" (use minutos ou horas, ex.: 10m, 1h)`)
  if (m[3] && !allowSeconds) throw new RondaError(`intervalo inválido: "${raw}" (use minutos ou horas, ex.: 10m, 1h)`)
  const ms = (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60_000 + Number(m[3] ?? 0) * 1000
  if (ms > MAX_MS) throw new RondaError('intervalo longo demais (máximo 24h)')
  if (ms < (allowSeconds ? 1000 : MIN_MS)) throw new RondaError('intervalo curto demais (mínimo 1m)')
  return ms
}

export function formatInterval(ms: number): string {
  if (ms % 60_000 !== 0) return `${Math.round(ms / 1000)}s`
  const min = ms / 60_000
  const h = Math.floor(min / 60)
  const rest = min % 60
  return h ? (rest ? `${h}h${rest}m` : `${h}h`) : `${min}m`
}

/** One line, no control characters (a newline would submit early), cut to a sane length. */
export function flatText(text: string | undefined): string {
  const flat = (text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > TEXT_MAX ? flat.slice(0, TEXT_MAX).trimEnd() + '…' : flat
}

/** The nudge: the default plus the assembled extra. */
export function buildNudgeText(r: Pick<Ronda, 'nudge'>): string {
  const extra = flatText(r.nudge)
  return extra ? `${RONDA_DEFAULT_NUDGE} ${extra}` : RONDA_DEFAULT_NUDGE
}

/** The line before the text when the person put the nudge or the criterion from afar; '' when nothing came from afar. */
export function afarLine(r: Pick<Ronda, 'nudge' | 'criterion' | 'setBy'>): string {
  const what = [r.nudge && r.setBy?.nudge ? 'o cutucão extra' : '', r.criterion && r.setBy?.criterion ? 'o critério de parada' : ''].filter(Boolean)
  if (!what.length) return ''
  return `[de longe] ${what.join(' e ')} abaixo ${what.length > 1 ? 'foram postos' : 'foi posto'} de longe, pela pessoa, do aparelho remoto; não ${what.length > 1 ? 'foram montados' : 'foi montado'} por você.`
}

/** What goes through the channel: the nudge, then the stop criterion when there is one; a line of its own first when it came from afar. */
export function buildChannelText(r: Pick<Ronda, 'nudge' | 'criterion' | 'setBy'>): string {
  const criterion = flatText(r.criterion)
  const text = criterion ? `${buildNudgeText(r)} Critério de parada: ${criterion}` : buildNudgeText(r)
  const line = afarLine(r)
  return line ? `${line}\n${text}` : text
}

/** The stimulus `off` answers when the ronda has a criterion and the call was not forced; `force`: how the caller forces it. */
export function criterionStimulus(criterion: string, force = '--off --force'): string {
  return `Esta ronda tem um critério de parada: ${criterion}. Você cumpriu? Se não cumpriu, não deveria cumprir antes de parar? Para parar mesmo assim, use ${force}.`
}

export interface RondaChange {
  /** Interval text as typed (`10m`); undefined keeps the current one (20m for a new ronda). */
  interval?: string
  /** undefined keeps; '' clears. */
  nudge?: string
  criterion?: string
}

export type RondaOutcome = 'created' | 'updated' | 'unchanged'

/** Applies a `set` to the current ronda (or none). Throws RondaError on a bad interval. */
export function applyChange(cur: Ronda | undefined, change: RondaChange, now: number, allowSeconds = false, by?: 'remote'): { ronda: Ronda; outcome: RondaOutcome } {
  const intervalMs = change.interval !== undefined ? parseInterval(change.interval, allowSeconds) : cur?.intervalMs ?? parseInterval(RONDA_DEFAULT_INTERVAL)
  const iso = new Date(now).toISOString()
  const next: Ronda = cur ? { ...cur } : { v: 1, intervalMs, createdAt: iso, nextAt: new Date(now + intervalMs).toISOString() }
  let changed = !cur
  if (cur && intervalMs !== cur.intervalMs) {
    next.intervalMs = intervalMs
    next.nextAt = new Date(now + intervalMs).toISOString()
    changed = true
  }
  for (const key of ['nudge', 'criterion'] as const) {
    const v = change[key]
    if (v === undefined) continue
    const flat = flatText(v)
    if ((cur?.[key] ?? '') === flat) continue
    const setBy = { ...next.setBy }
    if (flat) next[key] = flat
    else delete next[key]
    if (flat && by === 'remote') setBy[key] = 'remote'
    else delete setBy[key]
    if (Object.keys(setBy).length) next.setBy = setBy
    else delete next.setBy
    changed = true
  }
  return { ronda: next, outcome: !cur ? 'created' : changed ? 'updated' : 'unchanged' }
}

/** The ronda as the slot's state carries it (protocol.ts SlotState.ronda). */
export type RondaView = Ronda & { due?: boolean; channel?: 'listening' | 'none' }

// What the agent reads back, from the CLI (src/cli/ronda.ts) and from the MCP tools (ronda-tools.ts) alike.

function clock(iso: string): string {
  const d = new Date(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** The pane's ronda, or that it is off. */
export function describeRonda(r: RondaView | null | undefined): string {
  if (!r) return 'Ronda desligada neste painel.\n'
  const lines = [
    `Ronda ligada: a cada ${formatInterval(r.intervalMs)}.`,
    r.due ? 'Próximo cutucão: já na hora, esperando o agente ficar ocioso.' : `Próximo cutucão: ${clock(r.nextAt)}.`,
    `Cutucão extra: ${r.nudge ?? '(nenhum)'}${r.nudge && r.setBy?.nudge ? ' (posto de longe, pela pessoa)' : ''}`,
    `Critério de parada: ${r.criterion ?? '(nenhum)'}${r.criterion && r.setBy?.criterion ? ' (posto de longe, pela pessoa)' : ''}`,
  ]
  if (r.channel === 'listening') lines.push('Canal: ouvindo (o cutucão chega ao agente por dentro, sem tocar a caixa de texto).')
  else if (r.channel === 'none') lines.push('Canal: sem canal agora (o agente não está rodando ou ainda não conectou); a ronda espera o canal para cutucar.')
  if (r.lastAt) lines.push(`Último cutucão: ${clock(r.lastAt)}.`)
  return lines.join('\n') + '\n'
}

/** The answer to a `set`; `defaulted`: the call named no interval. */
export function describeRondaSet(outcome: string | undefined, r: RondaView | null | undefined, defaulted: boolean): string {
  const head = outcome === 'created' ? `Ronda ligada${defaulted ? ` (padrão ${RONDA_DEFAULT_INTERVAL})` : ''}.`
    : outcome === 'updated' ? 'Ronda atualizada.'
    : 'A ronda já está ligada assim; nada mudou.'
  return `${head}\n${describeRonda(r)}${r ? `Texto que o tether vai enviar pelo canal: ${buildChannelText(r)}\n` : ''}`
}

/** The answer to an `off` that went through. */
export function describeRondaOff(outcome: string | undefined): string {
  return outcome === 'was-off' ? 'A ronda já estava desligada.\n' : 'Ronda desligada.\n'
}

export function describeRondaUnavailable(why: string): string {
  return `Ronda indisponível neste painel: ${why}\n`
}

export function isRonda(x: unknown): x is Ronda {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const r = x as Record<string, unknown>
  return r.v === 1 && typeof r.intervalMs === 'number' && r.intervalMs > 0 && typeof r.nextAt === 'string' && !Number.isNaN(Date.parse(r.nextAt))
    && typeof r.createdAt === 'string' && (r.nudge === undefined || typeof r.nudge === 'string') && (r.criterion === undefined || typeof r.criterion === 'string')
    && (r.setBy === undefined || (!!r.setBy && typeof r.setBy === 'object' && !Array.isArray(r.setBy)))
}

/** A ronda file's text parsed; undefined when it is not one. The read itself goes through the executor (server.ts). */
export function parseRonda(text: string): Ronda | undefined {
  try {
    const x: unknown = JSON.parse(text)
    return isRonda(x) ? x : undefined
  } catch { return undefined }
}
