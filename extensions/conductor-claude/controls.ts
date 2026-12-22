// Claude Code's controls (tether for agents, the chat's model / effort / mode / fast): what the person changes from the Direto,
// read from what Claude itself writes and changed the way she would change it in the terminal.
//   - model and effort: read from the status line's file (<home>/context/<slot>.json, src/report/claude-statusline.mjs);
//     changed by `/model <alias>` and `/effort <level>` (the conductor's `command`);
//   - mode: read from the footer under the prompt box (screen.ts `modeOfFooter`); changed by shift+tab, one press at a time,
//     until the footer shows it, never more than one full turn of the cycle;
//   - fast: read from the transcript's last assistant message (`message.usage.speed`); changed by `/fast`, a toggle, typed
//     only when the wanted state differs from the current one.
// A typed command may open a panel in place of the box instead of doing its work (`/fast` without usage credits): the panel
// is closed with esc and the change refused as `unavailable`, with what the panel said (`guardPanel`).
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { ConductError, type AgentControl, type AgentControls, type ConductorContext, type ControlReading, type Proven } from '../for-agents/conductor-api.ts'
import { modeOfFooter, panelOf, readClaudeText, type ClaudeMode, type ClaudePanel } from './screen.ts'

export const MODEL_OPTIONS = [
  { value: 'opus', label: 'Opus', tone: 'strong' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
  { value: 'fable', label: 'Fable', tone: 'max' },
] as const

export const EFFORT_OPTIONS = [
  { value: 'low', label: 'Baixo' },
  { value: 'medium', label: 'Médio' },
  { value: 'high', label: 'Alto', tone: 'strong' },
  { value: 'xhigh', label: 'Muito alto', tone: 'strong' },
  { value: 'max', label: 'Máximo', tone: 'max' },
] as const

export const MODE_OPTIONS: readonly { value: ClaudeMode; label: string }[] = [
  { value: 'default', label: 'Perguntar' },
  { value: 'acceptEdits', label: 'Aceitar edições' },
  { value: 'plan', label: 'Planejar' },
  { value: 'auto', label: 'Automático' },
  { value: 'bypassPermissions', label: 'Sem permissões' },
]

export const CLAUDE_CONTROLS: readonly AgentControl[] = [
  { id: 'model', label: 'Modelo', kind: 'choice', options: MODEL_OPTIONS },
  { id: 'effort', label: 'Esforço', kind: 'choice', options: EFFORT_OPTIONS },
  { id: 'mode', label: 'Modo', kind: 'choice', options: MODE_OPTIONS },
  { id: 'fast', label: 'Rápido', kind: 'toggle', mark: '⚡' },
]

/** The model alias whose name the model's id or display name contains (case-insensitive); undefined when none does. */
export function modelAlias(id: string | undefined, display: string | undefined): string | undefined {
  const probe = `${id ?? ''} ${display ?? ''}`.toLowerCase()
  return MODEL_OPTIONS.find((o) => probe.includes(o.value))?.value
}

/** The fast state the transcript's last assistant message with a usage says: 'fast' true, 'standard' false, else undefined. */
export function fastOfTranscriptTail(tail: string): boolean | undefined {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (!line.startsWith('{')) continue
    let o: { type?: unknown; message?: { usage?: { speed?: unknown } } }
    try { o = JSON.parse(line) as typeof o } catch { continue }
    if (o.type !== 'assistant' || !o.message || typeof o.message !== 'object') continue
    const usage = o.message.usage
    if (!usage || typeof usage !== 'object') continue
    if (usage.speed === 'fast') return true
    if (usage.speed === 'standard') return false
    return undefined
  }
  return undefined
}

const TAIL_BYTES = 64 * 1024

/** The last `bytes` of a file (its first line may be cut: the parser skips what does not parse); undefined when unreadable. */
async function readFileTail(file: string, bytes = TAIL_BYTES): Promise<string | undefined> {
  let fh: Awaited<ReturnType<typeof open>> | undefined
  try {
    fh = await open(file, 'r')
    const { size } = await fh.stat()
    const start = Math.max(0, size - bytes)
    const buf = Buffer.alloc(size - start)
    await fh.read(buf, 0, buf.length, start)
    return buf.toString('utf8')
  } catch {
    return undefined
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

interface StatusFile { transcript_path?: unknown; model?: { id?: unknown; display_name?: unknown }; effort?: { level?: unknown } }

async function readStatus(ctx: ConductorContext): Promise<StatusFile | undefined> {
  const slotId = ctx.target.slot?.slotId ?? ctx.target.paneId
  if (/[\\/]|\.\./.test(slotId)) return undefined
  const raw = await ctx.io.tryReadText(join(ctx.home, 'context', `${slotId}.json`)).catch(() => undefined)
  if (!raw) return undefined
  try {
    const o = JSON.parse(raw) as unknown
    return o && typeof o === 'object' && !Array.isArray(o) ? o as StatusFile : undefined
  } catch { return undefined }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

export interface ModeTiming {
  /** How long one shift+tab has to change the footer. */
  stepMs: number
  pollMs: number
  /** The most presses: one full turn of the cycle. */
  presses: number
  sleep: (ms: number) => Promise<void>
}

export const MODE_TIMING: ModeTiming = { stepMs: 1500, pollMs: 100, presses: 6, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

export interface PanelTiming {
  /** How long the screen is watched after a typed command for a panel it may open. */
  settleMs: number
  /** How long one esc has to close the panel and bring the box back. */
  closeMs: number
  pollMs: number
  sleep: (ms: number) => Promise<void>
}

export const PANEL_TIMING: PanelTiming = { settleMs: 700, closeMs: 1500, pollMs: 100, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

/** The screen one line per row (Claude pads its rows to the last column: joined, its rules stick to the rows under them). */
const rowsOf = (s: { screen: string[]; rowText?: string[] }): string[] => s.rowText ?? s.screen

/** The refusal of a change a panel stood in for, in Portuguese: what Claude said, in its words when it is not known here. */
export function panelReason(id: string, panel: ClaudePanel): string {
  const all = panel.lines.join(' ')
  if (id === 'fast' && /usage credits/i.test(all)) return 'o modo rápido pede créditos de uso'
  const says = panel.says.length > 120 ? `${panel.says.slice(0, 119)}…` : panel.says
  return says ? `o Claude abriu um painel em vez de mudar: "${says}"` : 'o Claude abriu um painel em vez de mudar'
}

/**
 * After a typed command: watches the screen for `settleMs`; a panel in place of the box is closed with esc (a second esc only
 * while the panel still shows) and the change refused as `unavailable` with what the panel said. No panel: returns.
 */
export async function guardPanel(ctx: ConductorContext, id: string, t: PanelTiming = PANEL_TIMING): Promise<void> {
  let panel: ClaudePanel | undefined
  const end = Date.now() + t.settleMs
  for (;;) {
    panel = panelOf(rowsOf(await ctx.screen()))
    if (panel || Date.now() >= end) break
    await t.sleep(t.pollMs)
  }
  if (!panel) return
  let back = false
  let gone = false
  for (let esc = 0; esc < 2 && !back && !gone; esc++) {
    await ctx.keys(['esc'])
    const until = Date.now() + t.closeMs
    for (;;) {
      const s = await ctx.screen()
      gone = panelOf(rowsOf(s)) === undefined
      if (gone && readClaudeText(s).kind === 'idle') { back = true; break }
      if (Date.now() >= until) break
      await t.sleep(t.pollMs)
    }
  }
  ctx.log(`controle ${id}: o Claude abriu um painel ("${panel.says.slice(0, 80)}"); esc ${back ? 'fechou, caixa de volta' : gone ? 'fechou, caixa ilegível' : 'não fechou'}`)
  const reason = panelReason(id, panel)
  throw new ConductError('unavailable', back ? reason : `${reason}; o painel pode ter ficado aberto no terminal`)
}

export interface ClaudeControlsDeps {
  /** The conductor's `command` act (`/model opus`). */
  command(ctx: ConductorContext, name: string, args?: string): Promise<Proven<void>>
  /** Throws `busy` with a card on the screen (the conductor's `refuseOverCard`). */
  refuseOverCard(ctx: ConductorContext, what: string): Promise<void>
  readTail?: (file: string) => Promise<string | undefined>
  modeTiming?: ModeTiming
  panelTiming?: PanelTiming
}

const modeLabel = (m: string): string => MODE_OPTIONS.find((o) => o.value === m)?.label ?? m

/** The mode the footer shows, read by the rows: in the joined screen the bottom rule sticks to the row under it and no footer is found. */
async function footerMode(ctx: ConductorContext): Promise<ClaudeMode | undefined> {
  return modeOfFooter(rowsOf(await ctx.screen()))
}

/**
 * shift+tab until the footer shows `want`: after each press the footer is read until it changes (or `stepMs` passes). Back at
 * the mode it started from, or after `presses`, the mode is not in this agent's cycle: `unavailable`.
 */
export async function cycleToMode(ctx: ConductorContext, want: ClaudeMode, t: ModeTiming = MODE_TIMING): Promise<Proven<void>> {
  const start = await footerMode(ctx)
  if (start === want) return { value: undefined, proven: true }
  let now = start
  for (let n = 0; n < t.presses; n++) {
    const before = now
    await ctx.keys(['shift+tab'])
    const end = Date.now() + t.stepMs
    for (;;) {
      now = await footerMode(ctx)
      if (now !== before || Date.now() >= end) break
      await t.sleep(t.pollMs)
    }
    if (now === want) return { value: undefined, proven: true }
    if (start !== undefined && now === start) break
  }
  ctx.log(`modo: ${want} não apareceu no rodapé depois de um ciclo (ficou em ${now ?? 'ilegível'})`)
  throw new ConductError('unavailable', `o modo ${modeLabel(want)} não está no ciclo deste agente`)
}

export function claudeControls(deps: ClaudeControlsDeps): AgentControls {
  const readTail = deps.readTail ?? ((f: string) => readFileTail(f))
  /** A typed command's answer, once no panel stands in place of the box (`guardPanel`). */
  const guarded = async (ctx: ConductorContext, id: string, r: Proven<void>): Promise<Proven<void>> => {
    await guardPanel(ctx, id, deps.panelTiming)
    return r
  }
  const controls: AgentControls = {
    list: CLAUDE_CONTROLS,

    async read(ctx): Promise<Record<string, ControlReading | undefined>> {
      const out: Record<string, ControlReading | undefined> = {}
      let status: StatusFile | undefined
      try { status = await readStatus(ctx) } catch { status = undefined }
      const id = str(status?.model?.id)
      const display = str(status?.model?.display_name)
      if (id || display) {
        const alias = modelAlias(id, display)
        const name = display ?? id
        out.model = { ...(alias ? { value: alias } : {}), ...(name ? { display: name } : {}) }
      }
      const level = str(status?.effort?.level)
      if (level && EFFORT_OPTIONS.some((o) => o.value === level)) out.effort = { value: level }
      try {
        const mode = await footerMode(ctx)
        if (mode) out.mode = { value: mode }
      } catch { /* the screen could not be read: the mode is unknown */ }
      const transcript = str(status?.transcript_path)
      if (transcript) {
        try {
          const tail = await readTail(transcript)
          const fast = tail === undefined ? undefined : fastOfTranscriptTail(tail)
          if (fast !== undefined) out.fast = { value: fast }
        } catch { /* unknown */ }
      }
      return out
    },

    async apply(ctx, id, value): Promise<Proven<void>> {
      switch (id) {
        case 'model':
        case 'effort':
          if (typeof value !== 'string') throw new ConductError('bad-request', `${id}: um valor da lista`)
          return guarded(ctx, id, await deps.command(ctx, id, value))
        case 'mode': {
          if (typeof value !== 'string' || !MODE_OPTIONS.some((o) => o.value === value)) throw new ConductError('bad-request', 'mode: um modo da lista')
          await deps.refuseOverCard(ctx, 'mudar o modo')
          return cycleToMode(ctx, value as ClaudeMode, deps.modeTiming)
        }
        case 'fast': {
          if (typeof value !== 'boolean') throw new ConductError('bad-request', 'fast: ligado ou desligado')
          const now = (await controls.read(ctx)).fast?.value
          if (now === value) return { value: undefined, proven: true }
          const r = await guarded(ctx, id, await deps.command(ctx, 'fast'))
          // Unknown before: /fast toggles, so the result is not known to be the wanted one.
          return now === undefined ? { ...r, proven: false } : r
        }
        default:
          throw new ConductError('bad-request', `não há o controle ${id}`)
      }
    },
  }
  return controls
}
