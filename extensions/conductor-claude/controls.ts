// Claude Code's controls (tether for agents, the chat's model / effort / mode / fast): what the person changes from the Direto,
// read from what Claude itself writes and changed the way she would change it in the terminal.
//   - model and effort: read from the status line's file (<home>/context/<slot>.json, src/report/claude-statusline.mjs);
//     changed by `/model <alias>` and `/effort <level>` (the conductor's `command`);
//   - mode: read from the footer under the prompt box (screen.ts `modeOfFooter`); changed by shift+tab, one press at a time,
//     until the footer shows it, never more than one full turn of the cycle;
//   - fast: read from the transcript's last assistant message (`message.usage.speed`); changed by `/fast`, a toggle, typed
//     only when the wanted state differs from the current one.
// A typed command is watched until something says what came of it (`watch`): the value in the status line's file, Claude's own
// line ("Set model to …", "Kept model as …": under the command in the conversation, or for a moment in the footer while a turn
// runs), a question it opened ("Switch model?": left open, the person answers it and `follow` reads the end), or a notice with no
// choice (`/fast` without usage credits: closed with esc, the change refused with what it said; a notice not known here is left to
// the person like a question). Silence is `unconfirmed`.
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { ConductError, type AgentControl, type AgentControls, type ConductorContext, type ControlOption, type ControlOutcome, type ControlReading, type Proven, type ScreenText } from '../for-agents/conductor-api.ts'
import { footerRows, modeOfFooter, panelOf, readClaudeText, type ClaudeMode, type ClaudePanel, type Seen } from './screen.ts'

export const MODEL_OPTIONS = [
  { value: 'opus', label: 'Opus', tone: 'strong', description: 'Para trabalho complexo e o do dia a dia' },
  { value: 'sonnet', label: 'Sonnet', description: 'O mais eficiente para tarefas simples' },
  { value: 'haiku', label: 'Haiku', description: 'O mais rápido, para respostas curtas' },
  { value: 'fable', label: 'Fable', tone: 'max', description: 'Para os desafios mais difíceis' },
] as const

// No tone: color is for alerts, and effort is only how much the model thinks.
export const EFFORT_OPTIONS = [
  { value: 'low', label: 'Baixo', level: 1, description: 'Responde logo, pensa pouco' },
  { value: 'medium', label: 'Médio', level: 2, description: 'O equilíbrio de sempre' },
  { value: 'high', label: 'Alto', level: 3, description: 'Pensa mais antes de agir' },
  { value: 'xhigh', label: 'Muito alto', level: 4, description: 'Para problemas difíceis' },
  { value: 'max', label: 'Máximo', level: 5, description: 'Tudo o que ele tem; mais lento e caro' },
] as const

export const MODE_OPTIONS: readonly (ControlOption & { value: ClaudeMode })[] = [
  { value: 'default', label: 'Perguntar', icon: 'shield-warning', description: 'Pede licença antes de mexer em arquivos ou rodar comandos' },
  { value: 'acceptEdits', label: 'Aceitar edições', icon: 'pencil-simple', description: 'Edita arquivos sem perguntar; comandos ainda pedem licença' },
  { value: 'plan', label: 'Planejar', icon: 'clipboard-text', description: 'Só lê e planeja; não muda nada até você aprovar' },
  { value: 'auto', label: 'Automático', icon: 'arrows-clockwise', description: 'Decide sozinho o que é seguro e pergunta só o arriscado' },
  { value: 'bypassPermissions', label: 'Sem permissões', icon: 'warning', tone: 'warn', description: 'Faz tudo sem perguntar' },
]

export const CLAUDE_CONTROLS: readonly AgentControl[] = [
  { id: 'model', label: 'Modelo', kind: 'choice', options: MODEL_OPTIONS },
  { id: 'effort', label: 'Esforço', kind: 'choice', options: EFFORT_OPTIONS },
  { id: 'mode', label: 'Modo', kind: 'choice', options: MODE_OPTIONS },
  { id: 'fast', label: 'Rápido', kind: 'toggle', mark: '⚡', icon: 'lightning' },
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

/** The name of the model in use, as the status line last wrote it ("Opus 5.5"). */
export async function currentModel(ctx: ConductorContext): Promise<string | undefined> {
  return str((await readStatus(ctx))?.model?.display_name)
}

export interface ModeTiming {
  /** How long one shift+tab has to change the footer. */
  stepMs: number
  pollMs: number
  /** The most presses: one full turn of the cycle. */
  presses: number
  sleep: (ms: number) => Promise<void>
}

export const MODE_TIMING: ModeTiming = { stepMs: 1500, pollMs: 100, presses: 6, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

export interface ChangeTiming {
  /** How long a typed command (or an answered question) has to show what came of it. */
  settleMs: number
  /** How long one esc has to close a notice. */
  closeMs: number
  /** After a question closed: how long a "Kept …" waits for proof that the change took before it counts. */
  keptMs: number
  pollMs: number
  sleep: (ms: number) => Promise<void>
}

export const CHANGE_TIMING: ChangeTiming = { settleMs: 3000, closeMs: 1500, keptMs: 1500, pollMs: 100, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

/** The screen one line per row (Claude pads its rows to the last column: joined, its rules stick to the rows under them). */
const rowsOf = (s: { screen: string[]; rowText?: string[] }): string[] => s.rowText ?? s.screen

/** The notices this module may close with esc: what a command of its own opens, by the control. */
const KNOWN_NOTICE: Readonly<Record<string, RegExp>> = { fast: /\bfast mode\b/i }
const isKnownNotice = (id: string, panel: ClaudePanel): boolean => !panel.choice && KNOWN_NOTICE[id]?.test(panel.lines[0] ?? '') === true

/** The refusal of a change a panel stood in for, in Portuguese: what Claude said, in its words when it is not known here. */
export function panelReason(id: string, panel: ClaudePanel): string {
  const all = panel.lines.join(' ')
  if (id === 'fast' && /usage credits/i.test(all)) return 'o modo rápido pede créditos de uso'
  const says = panel.says.length > 120 ? `${panel.says.slice(0, 119)}…` : panel.says
  return says ? `o Claude abriu um painel em vez de mudar: "${says}"` : 'o Claude abriu um painel em vez de mudar'
}

/**
 * Closes a notice with esc and refuses the change as `unavailable` with what it said. The notice is read again right before every
 * esc: with it gone, an esc would interrupt a running turn (or, twice on an empty box, open the rewind). Above a running turn
 * one esc is all: a frozen screen could hide that the first one already closed it.
 */
export async function closeNotice(ctx: ConductorContext, id: string, panel: ClaudePanel, t: ChangeTiming = CHANGE_TIMING): Promise<never> {
  const shown = async (): Promise<ClaudePanel | undefined> => {
    const p = panelOf(rowsOf(await ctx.screen()))
    return p && !p.choice && p.lines[0] === panel.lines[0] ? p : undefined
  }
  let presses = 0
  let open = await shown()
  while (open && presses < (open.over ? 1 : 2)) {
    await ctx.keys(['esc'])
    presses++
    const until = Date.now() + t.closeMs
    while ((open = await shown()) && Date.now() < until) await t.sleep(t.pollMs)
  }
  ctx.log(`controle ${id}: o Claude abriu um painel ("${panel.says.slice(0, 80)}"); ${presses} esc, ${open ? 'não fechou' : 'fechado'}`)
  const reason = panelReason(id, panel)
  throw new ConductError('unavailable', open ? `${reason}; o painel pode ter ficado aberto no terminal` : reason)
}

// ---- what came of a change ------------------------------------------------------------------------------------------------------

type TypedControl = 'model' | 'effort' | 'fast'
/** One line of Claude's about a setting: the value it names (undefined when cut or not known here), and whether it was kept. */
interface Told { id: TypedControl; value: string | boolean | undefined; kept: boolean; text: string }

const RESULT = /(Set|Kept) model (?:to|as) ([^\n]{1,40})|Set effort level to (\w+)|Fast mode (ON|OFF)\b/g

/** The last such line in a text. */
function toldIn(text: string): Told | undefined {
  const m = [...text.matchAll(RESULT)].at(-1)
  if (!m) return undefined
  const line = m[0].trim()
  if (m[1]) return { id: 'model', value: modelAlias(undefined, m[2]!.split(/\s/)[0]) ?? modelAlias(undefined, m[2]), kept: m[1] === 'Kept', text: line }
  if (m[3]) return { id: 'effort', value: m[3].toLowerCase(), kept: false, text: line }
  return { id: 'fast', value: m[4] === 'ON', kept: false, text: line }
}

const COMMAND_ROW = /^❯[ \u00a0]\/(?:model|effort|fast)\b/

interface Look {
  seen: Seen
  panel: ClaudePanel | undefined
  /** What each of these commands in the conversation answered (`❯ /model x` and its `⎿` row), oldest first. */
  told: Told[]
  /** The last of them with nothing said by the agent after it: newer than the status line and the transcript. */
  latest: Told | undefined
  /** What the footer says for a moment while a turn runs. */
  flash: Told | undefined
  /** The footer could be read (a missing `flash` then means it left). */
  foot: boolean
}

function lookOf(s: ScreenText): Look {
  const rows = rowsOf(s)
  const told: Told[] = []
  let latest: Told | undefined
  const all = [...s.history, ...rows]
  all.forEach((row, i) => {
    if (row.startsWith('●')) { latest = undefined; return }
    if (!COMMAND_ROW.test(row)) return
    // Claude pads the command's row to the last column, so the history may have the answer joined to it.
    const said = row.includes('⎿') ? row.slice(row.indexOf('⎿')) : /^\s*⎿/.test(all[i + 1] ?? '') ? all[i + 1]! : ''
    const hit = toldIn(said)
    if (hit) { told.push(hit); latest = hit }
  })
  const foot = footerRows(rows)
  return { seen: readClaudeText(s), panel: panelOf(rows), told, latest, flash: foot ? toldIn(foot.map((r) => r.trim()).join(' ')) : undefined, foot: foot !== undefined }
}

/** What was there before the change: only what is new after it is proof. */
interface Before { told: number; flash: string | undefined; status: string | undefined; running: boolean }

/**
 * The request on the screen that a change opened, by a key that outlives its redraws (a picker's rows change under the cursor; its
 * title does not). In the middle of a turn a request in place of the box is the agent's own; a command's is drawn above the box.
 */
function questionOf(l: Look, before: Before): string | undefined {
  if (!('card' in l.seen) || (before.running && l.panel?.over !== true)) return undefined
  return [l.seen.card.title, ...l.seen.card.options.map((o) => o.label)].join('\n').replace(/[^\S\n]+/g, '')
}

/** Claude's "Kept model as Haiku 5.5", in Portuguese; undefined when the name is cut or not there. */
function keptReason(l: Look): string | undefined {
  const told = l.flash?.kept ? l.flash : l.told.at(-1)
  const name = told?.kept ? /^Kept model as (\S+(?: [\d.]+)?)/.exec(told.text)?.[1] : undefined
  return name && !name.includes('…') ? `Continuou no ${name}` : undefined
}

const DONE: ControlOutcome = { value: undefined, proven: true }

export interface ClaudeControlsDeps {
  /** The conductor's `command` act (`/model opus`). */
  command(ctx: ConductorContext, name: string, args?: string): Promise<Proven<void>>
  /** Throws `busy` with a card on the screen (the conductor's `refuseOverCard`). */
  refuseOverCard(ctx: ConductorContext, what: string): Promise<void>
  readTail?: (file: string) => Promise<string | undefined>
  modeTiming?: ModeTiming
  changeTiming?: ChangeTiming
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
  const t = deps.changeTiming ?? CHANGE_TIMING

  const statusValue = async (ctx: ConductorContext, id: TypedControl): Promise<string | undefined> => {
    if (id === 'fast') return undefined
    const status = await readStatus(ctx)
    return id === 'model' ? modelAlias(str(status?.model?.id), str(status?.model?.display_name)) : str(status?.effort?.level)
  }

  /** What says now that the change took (`applied`) or not (`kept`); undefined: nothing yet. */
  const verdict = async (ctx: ConductorContext, id: TypedControl, want: string | boolean, before: Before, l: Look): Promise<'applied' | 'kept' | undefined> => {
    const fresh = l.told.slice(before.told)
    // A flash with the words it had before the command cannot be told new (an old flash that left and came back): the status file decides.
    if (l.flash && l.flash.text !== before.flash) fresh.push(l.flash)
    const last = fresh.filter((x) => x.id === id).at(-1)
    if (last && !last.kept && last.value === want) return 'applied'
    if (before.status !== want && (await statusValue(ctx, id)) === want) return 'applied'
    // Only a candidate: a "Kept …" may be the leftover of an earlier change; the callers say when it counts.
    return last?.kept || (l.flash?.id === id && l.flash.kept) ? 'kept' : undefined
  }

  const unconfirmed = (id: TypedControl, want: string | boolean, l: Look): ControlOutcome => {
    const told = l.flash ?? l.latest
    const other = id === 'fast' && told?.id === 'fast' && told.value === !want
    return { value: undefined, proven: false, state: 'unconfirmed', ...(other ? { reason: `o modo rápido ficou ${want ? 'desligado' : 'ligado'}` } : {}) }
  }

  const settled = (state: 'applied' | 'kept', l: Look): ControlOutcome => {
    const reason = state === 'kept' ? keptReason(l) : undefined
    return { value: undefined, proven: true, state, ...(reason ? { reason } : {}) }
  }

  /** The end of a question the change opened: undefined while it is still there. */
  const follow = async (ctx: ConductorContext, id: TypedControl, want: string | boolean, before: Before, key: string): Promise<ControlOutcome | undefined> => {
    const start = Date.now()
    for (;;) {
      const l = lookOf(await ctx.screen())
      const state = await verdict(ctx, id, want, before, l)
      const asked = questionOf(l, before)
      if (asked === key) return undefined
      if (state === 'applied') return settled(state, l)
      // The answer led to another question of the same command (a picker that then confirms).
      if (asked !== undefined) return { value: undefined, proven: true, state: 'asks', follow: (c) => follow(c, id, want, before, asked) }
      const past = Date.now() - start
      // "Kept …" counts only after it had `keptMs` to be outdone by proof that the change took (a stale one must not win).
      if (state === 'kept' && past >= t.keptMs) return settled('kept', l)
      if (past >= t.settleMs) return unconfirmed(id, want, l)
      await t.sleep(t.pollMs)
    }
  }

  /** After the command was typed: the first thing that says what came of it, within `settleMs`. */
  const watch = async (ctx: ConductorContext, id: TypedControl, want: string | boolean, before: Before): Promise<ControlOutcome> => {
    const end = Date.now() + t.settleMs
    for (;;) {
      const l = lookOf(await ctx.screen())
      const state = await verdict(ctx, id, want, before, l)
      // "Kept …" is said only after a question or picker closed: before any question it is never the verdict.
      if (state === 'applied') return settled(state, l)
      const asked = questionOf(l, before)
      if (asked !== undefined && l.panel && isKnownNotice(id, l.panel)) return closeNotice(ctx, id, l.panel, t)
      if (asked !== undefined) return { value: undefined, proven: true, state: 'asks', follow: (c) => follow(c, id, want, before, asked) }
      if (Date.now() >= end) return unconfirmed(id, want, l)
      await t.sleep(t.pollMs)
    }
  }

  /** Types `/name args` when the value is not already the wanted one, and watches what comes of it. */
  const change = async (ctx: ConductorContext, id: TypedControl, want: string | boolean, args?: string): Promise<ControlOutcome> => {
    await deps.refuseOverCard(ctx, `mudar ${id === 'model' ? 'o modelo' : id === 'effort' ? 'o esforço' : 'o modo rápido'}`)
    const l = lookOf(await ctx.screen())
    if (l.panel) throw new ConductError('busy', `há um painel aberto na tela desta guia (${l.panel.lines[0] ?? ''}): feche-o no terminal antes`)
    const status = await statusValue(ctx, id)
    const told = [l.flash, l.latest].find((x) => x?.id === id && x.value !== undefined)?.value
    if ((told ?? status ?? (id === 'fast' ? await fastNow(ctx) : undefined)) === want) return DONE
    const before: Before = { told: l.told.length, flash: l.flash?.text, status, running: l.seen.kind === 'busy' }
    const r = await deps.command(ctx, id, args)
    // A panel that took the box's place may read as a command that did not go.
    if (r.unsent && !panelOf(rowsOf(await ctx.screen()))) return r
    return watch(ctx, id, want, before)
  }

  const fastNow = async (ctx: ConductorContext): Promise<boolean | undefined> => {
    const transcript = str((await readStatus(ctx))?.transcript_path)
    const tail = transcript ? await readTail(transcript).catch(() => undefined) : undefined
    return tail === undefined ? undefined : fastOfTranscriptTail(tail)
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
      try {
        const fast = await fastNow(ctx)
        if (fast !== undefined) out.fast = { value: fast }
      } catch { /* unknown */ }
      return out
    },

    async apply(ctx, id, value): Promise<ControlOutcome> {
      switch (id) {
        case 'model':
        case 'effort':
          if (typeof value !== 'string') throw new ConductError('bad-request', `${id}: um valor da lista`)
          return change(ctx, id, value, value)
        case 'mode': {
          if (typeof value !== 'string' || !MODE_OPTIONS.some((o) => o.value === value)) throw new ConductError('bad-request', 'mode: um modo da lista')
          await deps.refuseOverCard(ctx, 'mudar o modo')
          return cycleToMode(ctx, value as ClaudeMode, deps.modeTiming)
        }
        case 'fast':
          if (typeof value !== 'boolean') throw new ConductError('bad-request', 'fast: ligado ou desligado')
          // A toggle: typed only when the state known is not the wanted one.
          return change(ctx, id, value)
        default:
          throw new ConductError('bad-request', `não há o controle ${id}`)
      }
    },
  }
  return controls
}
